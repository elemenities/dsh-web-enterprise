import { serverResponseSchema } from "./envelope.js";
import { RpcId } from "./rpc.js";
import { randomUuid } from "./random-uuid.js";

/** Browser caller for generic Connection unary RPC channels. */
const INTERNAL_BASE = "http://dsh.internal";

const CHANNEL_PATTERN = /^\/[A-Za-z0-9._~-]+$/;

const ENDPOINT_SEGMENT_PATTERN = /^[A-Za-z0-9_$.-]+$/;

/**
 * Create the browser-backed generic RPC caller.
 * @returns caller that owns request correlation and response-envelope validation.
 */
function createWebConnectionRpc() {
	// The native picker hands off a path, not a completion promise. Bind cleanup
	// to the actual POST so a transport failure cannot strand a ready reservation.
	let reservation;
	async function post(channel, endpoint, payload, signal, rpcId, attempt) {
		assertTarget(channel, endpoint);
		// Title matches stay in the local sidebar. Do not transmit a content
		// query until the Host can scope results before applying its limit.
		if (channel === "/api" && endpoint === "session/search") {
			throw new Error("Session content search is disabled.");
		}
		const message = {
			type: "client-request",
			rpcId,
			method: endpoint,
			payload,
		};
		const headers = { "content-type": "application/json" };
		if (attempt) headers["x-dsh-workspace-reservation"] = attempt;
		const response = await globalThis.fetch(new URL(`${channel}/${endpoint}`, resolveBase()), {
			method: "POST",
			headers,
			body: JSON.stringify(message),
			signal,
		});
		if (!response.ok) throw new Error(`transport failure for ${channel}/${endpoint}: HTTP ${response.status}`);
		const full = serverResponseSchema.parse(await response.json());
		if (full.rpcId !== rpcId)
			throw new Error(`rpcId mismatch for ${endpoint}: sent ${rpcId}, got ${full.rpcId}`);
		return full.result;
	}
	const cancel = "sessionAccessRemote/cancelWorkspaceCreation";
	return {
		async call(channel, endpoint, payload, signal) {
			const rpcId = RpcId(randomUuid());
			const begin = endpoint === "sessionAccessRemote/beginWorkspaceCreation";
			const finish = endpoint === cancel || endpoint === "workspace/create";
			const attempt = begin ? rpcId : finish ? reservation : undefined;
			if (finish) reservation = undefined;
			try {
				const result = await post(channel, endpoint, payload, signal, rpcId, attempt);
				if (begin && result.ok) reservation = attempt;
				return result;
			} catch (error) {
				// A lost begin response can leave a ready reservation too. Never
				// use an aborted request signal or a later picker's reservation.
				if (attempt && endpoint !== cancel)
					await post(channel, cancel, { args: {} }, undefined, RpcId(randomUuid()), attempt);
				throw error;
			}
		},
	};
}

function resolveBase() {
	const location = globalThis.location;
	return location?.origin !== undefined && location.origin !== "null" ? location.origin : INTERNAL_BASE;
}

function assertTarget(channel, endpoint) {
	const segments = endpoint.split("/");
	if (
		!CHANNEL_PATTERN.test(channel) ||
		segments.some(
			(segment) =>
				segment === "" || segment === "." || segment === ".." || !ENDPOINT_SEGMENT_PATTERN.test(segment),
		)
	)
		throw new Error(`connection: invalid RPC target ${JSON.stringify(`${channel}/${endpoint}`)}`);
}

export { createWebConnectionRpc };
