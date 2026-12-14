import { SessionLogOffset, SessionSeq } from "@deepseek-ai/dsh-session";
import { nonemptyId, shape } from "./stream-access.js";

export const ATTACHMENT_RPC = "session/attachment";
export const ATTACHMENT_DENIAL = Object.freeze({
	code: "session-not-readable",
	message: "This session is not available to the current account.",
});

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const IMAGE_FIELDS = ["attachmentId", "mediaType", "bytes", "width", "height"];
const DISPLAY_FIELDS = ["name", "originalDimensions"];

function positive(value) {
	return Number.isSafeInteger(value) && value > 0;
}

function imageRef(ref) {
	if (
		!shape(ref, IMAGE_FIELDS, DISPLAY_FIELDS) ||
		typeof ref.attachmentId !== "string" ||
		!/^sha256:[a-f0-9]{64}$/.test(ref.attachmentId) ||
		!IMAGE_TYPES.has(ref.mediaType) ||
		!positive(ref.bytes) ||
		!positive(ref.width) ||
		!positive(ref.height)
	)
		return false;
	if (Object.hasOwn(ref, "name") && typeof ref.name !== "string") return false;
	if (!Object.hasOwn(ref, "originalDimensions")) return true;
	const dimensions = ref.originalDimensions;
	return shape(dimensions, ["width", "height"]) && positive(dimensions.width) && positive(dimensions.height);
}

/** Only the gateway's single named argument, after the carrier unwraps the envelope. */
export function attachmentRequest(args) {
	if (!shape(args, ["request"])) return;
	const { request } = args;
	if (
		shape(request, ["sessionId", "attachment"]) &&
		nonemptyId(request.sessionId) &&
		imageRef(request.attachment)
	)
		return request;
}

/** The store verifies intrinsic fields but echoes the display fields supplied by the caller. */
export function sameImageRef(left, right) {
	if (left?.attachmentId !== right?.attachmentId || !imageRef(left) || !imageRef(right)) return false;
	return (
		left.mediaType === right.mediaType &&
		left.bytes === right.bytes &&
		left.width === right.width &&
		left.height === right.height &&
		Object.hasOwn(left, "name") === Object.hasOwn(right, "name") &&
		left.name === right.name &&
		Object.hasOwn(left, "originalDimensions") === Object.hasOwn(right, "originalDimensions") &&
		left.originalDimensions?.width === right.originalDimensions?.width &&
		left.originalDimensions?.height === right.originalDimensions?.height
	);
}

function blockMatches(block, ref) {
	return (
		block?.type === "image" &&
		!Array.isArray(block) &&
		Object.hasOwn(block, "type") &&
		Object.hasOwn(block, "attachment") &&
		sameImageRef(block.attachment, ref)
	);
}

function contentHasImage(blocks, ref) {
	if (!Array.isArray(blocks)) return false;
	for (const block of blocks) if (blockMatches(block, ref)) return true;
	return false;
}

// Match the rc.1 exporter's declared carriers, but never deduplicate by digest.
function eventHasImage({ type, data }, ref) {
	if (!data || typeof data !== "object" || Array.isArray(data)) return false;
	switch (type) {
		case "user/message":
		case "tool/ptc-dispatch":
			return contentHasImage(data.content, ref);
		case "system/message":
		case "developer/message":
		case "tool/result":
		case "team/message/queued":
			return contentHasImage(data.message?.content, ref);
		case "agent/inbox/spliced":
			if (!Array.isArray(data.inserted)) return false;
			for (const message of data.inserted) if (contentHasImage(message?.content, ref)) return true;
			return false;
		case "compaction/summary":
			return contentHasImage(data.summary, ref) || contentHasImage(data.rawOutput, ref);
		case "assistant/message":
			if (contentHasImage(data.message?.content, ref)) return true;
			break;
		case "assistant/attempt":
			break;
		default:
			return false;
	}
	if (!Array.isArray(data.stream)) return false;
	for (const item of data.stream) {
		if (item?.type === "chunk" && item.chunk?.type === "block-end" && blockMatches(item.chunk.block, ref))
			return true;
	}
	return false;
}

function historyEnd(observation) {
	const { source, cursor, persistedEventCount, inheritedEventCount } = observation;
	if (source !== "live" && source !== "prepared") return;
	// The native brands reject invalid offsets, including negative zero.
	const length = cursor === -1 ? 0 : SessionLogOffset(SessionSeq(cursor) + 1);
	// A cold preparation may append in-memory interrupted-turn repairs.
	if (source === "prepared" && persistedEventCount === undefined) return;
	const end = persistedEventCount === undefined ? length : SessionLogOffset(persistedEventCount);
	if (end > length || (inheritedEventCount !== undefined && SessionLogOffset(inheritedEventCount) > end)) return;
	return end;
}

function completePage(events, from, to) {
	if (!Array.isArray(events) || events.length !== to - from) return false;
	for (let i = 0; i < events.length; i++) {
		const event = events[i];
		if (
			!Object.hasOwn(events, i) ||
			!event ||
			typeof event !== "object" ||
			Array.isArray(event) ||
			!Object.hasOwn(event, "seq") ||
			!Object.is(event.seq, from + i)
		)
			return false;
	}
	return true;
}

/** Search one logical log, including the inherited prefix, only up to the observed cut. */
export async function checkImageHistory(query, sessionId, ref, signal, check) {
	const denial = () => check() ?? (signal.aborted ? 503 : undefined);
	let status = denial();
	if (status) return status;
	let observation;
	try {
		observation = await query.observeSession(sessionId, { projectionMode: "none", signal });
		try {
			status = denial();
			if (status) return status;
			if (observation.header.id !== sessionId) return 503;
			const end = historyEnd(observation);
			if (end === undefined) return 503;
			for (let from = 0; from < end; from += 128) {
				const to = Math.min(from + 128, end);
				const events = await observation.data.readEvents(SessionLogOffset(from), SessionLogOffset(to));
				status = denial();
				if (status) return status;
				// Even a matching first row cannot rescue an incomplete or shifted page.
				if (!completePage(events, from, to)) return 503;
				for (const event of events) if (eventHasImage(event, ref)) return;
			}
			return 403;
		} finally {
			observation[Symbol.dispose]();
		}
	} catch (error) {
		return (
			denial() ??
			(observation === undefined && error?.code === "SESSION_QUERY_SESSION_NOT_FOUND" ? 403 : 503)
		);
	}
}
