/** Server-side admission and synchronous, per-delivery projections for the rc.1 mux. */
export class StreamDenied extends Error {}

function requireFrame(condition) {
	if (!condition) throw new StreamDenied();
}

function record(value) {
	if (value === null || typeof value !== "object") return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/**
 * @param {unknown} value
 * @param {readonly string[]} required
 * @param {readonly string[]} [optional]
 * @returns {value is Record<string, unknown>}
 */
export function shape(value, required, optional = []) {
	return (
		record(value) &&
		required.every((key) => Object.hasOwn(value, key)) &&
		Reflect.ownKeys(value).every((key) => required.includes(key) || optional.includes(key))
	);
}

/** @param {unknown} value */
export function nonemptyId(value) {
	return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function childMode(mode) {
	return mode === "one-shot" || mode === "continuable" || mode === "unknown";
}

/** Only the parent authorizes a child address. Harness proves direct lineage and mode. */
export function resolveHistoryAddress(address) {
	if (shape(address, ["kind", "sessionId"]) && address.kind === "session" && nonemptyId(address.sessionId)) {
		return { authorityId: address.sessionId, logId: address.sessionId };
	}
	if (
		shape(address, ["kind", "parentSessionId", "childSessionId", "mode"]) &&
		address.kind === "subagent" &&
		nonemptyId(address.parentSessionId) &&
		nonemptyId(address.childSessionId) &&
		address.parentSessionId !== address.childSessionId &&
		childMode(address.mode)
	) {
		return { authorityId: address.parentSessionId, logId: address.childSessionId };
	}
}

/** A separate ownership record is a veto, never a substitute for the parent proof. */
export function allowsChildLedger(access, principal, id) {
	return access.shareView(id) === undefined || access.canRead(principal, id);
}

function canFollow(access, principal, { authorityId, logId }) {
	return (
		access.canRead(principal, authorityId) &&
		(authorityId === logId || allowsChildLedger(access, principal, logId))
	);
}

function followRequest(request) {
	if (!shape(request, ["address"], ["maxMessages", "turnWindow", "activate", "assistantStream"])) return false;
	if (Object.hasOwn(request, "activate") && typeof request.activate !== "boolean") return false;
	if (Object.hasOwn(request, "assistantStream") && request.assistantStream !== true) return false;
	if (Object.hasOwn(request, "maxMessages") && typeof request.maxMessages !== "number") return false;
	if (!Object.hasOwn(request, "turnWindow")) return true;
	const window = request.turnWindow;
	return (
		shape(window, ["minMessages", "minTurns"]) &&
		typeof window.minMessages === "number" &&
		typeof window.minTurns === "number"
	);
}

/** Bind a logical stream to exactly the payload that will be dispatched. */
export function authorizeOpen(access, principal, endpoint, payload) {
	if (!principal || !shape(payload, ["args"])) return;
	const { args } = payload;
	switch (endpoint) {
		case "workspace/follow":
		case "session/control":
		case "sessionStatus/follow":
		case "remoteAccess/follow":
		case "$events":
			if (shape(args, [])) return { endpoint, payload, started: false };
			return;
		case "userQuestions/attachWait":
			if (
				shape(args, ["agentId", "callId"]) &&
				nonemptyId(args.agentId) &&
				nonemptyId(args.callId) &&
				access.canWrite(principal, args.agentId)
			)
				return { endpoint, payload, started: false, agentId: args.agentId };
			return;
		case "session/follow": {
			if (!shape(args, ["request"]) || !followRequest(args.request)) return;
			const target = resolveHistoryAddress(args.request.address);
			if (!target || !canFollow(access, principal, target)) return;
			// Promotion can happen before the first yield, so strip it before opening the source.
			const request = { ...args.request, address: { ...args.request.address } };
			if (
				request.activate === true &&
				(target.authorityId !== target.logId || !access.canWrite(principal, target.logId))
			) {
				delete request.activate;
			}
			return { endpoint, payload: { args: { request } }, started: false, ...target };
		}
	}
}

function sequence(value) {
	return Number.isSafeInteger(value) && value >= -1;
}

const sessionKeys = new Set([
	"conversationContinuation",
	"imageLimits",
	"inbox",
	"modelSelection",
	"goal",
	"actionCards",
	"permissions",
	"userQuestions",
	"tokenUsage",
	"contextPressure",
	"contextBreakdown",
	"plan",
	"agentPreset",
	"agentPresetSelectable",
	"sessionListMetadata",
	"sessionStats",
	"title",
	"turnOutline",
	"workingDirectory",
	"workingDirectoryHost",
	"subagentTiming",
	"subagent",
	"todos",
]);

/** Session-owned values are opaque. Only the catalog carries independent discovery identities. */
function projectionValue(access, principal, key, val) {
	if (sessionKeys.has(key)) return val;
	if (key !== "subagentCatalog") return;
	requireFrame(Array.isArray(val));
	const catalog = [];
	for (const entry of val) {
		if (
			!record(entry) ||
			!nonemptyId(entry.id) ||
			!(childMode(entry.mode) || entry.mode === "external") ||
			!allowsChildLedger(access, principal, entry.id)
		)
			continue;
		const fact = { id: entry.id, mode: entry.mode };
		if (Number.isSafeInteger(entry.createdAt)) fact.createdAt = entry.createdAt;
		if (typeof entry.label === "string") fact.label = entry.label;
		if (typeof entry.name === "string") fact.name = entry.name;
		catalog.push(fact);
	}
	return catalog;
}

function projectBlock(access, principal, block) {
	requireFrame(record(block) && sequence(block.asOfSeq) && record(block.values));
	const values = {};
	for (const [key, val] of Object.entries(block.values)) {
		const projected = projectionValue(access, principal, key, val);
		if (projected !== undefined) values[key] = projected;
	}
	return { asOfSeq: block.asOfSeq, values };
}

function projectControl(access, principal, frame) {
	if (frame.type === "baseline") {
		const source = frame.value?.projections;
		requireFrame(record(frame.value) && record(source));
		const entries = [];
		for (const [id, block] of Object.entries(source)) {
			requireFrame(nonemptyId(id));
			if (access.canRead(principal, id)) entries.push([id, projectBlock(access, principal, block)]);
		}
		return { type: "baseline", value: { projections: Object.fromEntries(entries) } };
	}
	const { sessionId, seq } = frame;
	requireFrame(
		frame.type === "projection" && nonemptyId(sessionId) && sequence(seq) && Array.isArray(frame.changes),
	);
	if (!access.canRead(principal, sessionId)) return;
	const changes = [];
	for (const change of frame.changes) {
		requireFrame(record(change) && nonemptyId(change.key) && Object.hasOwn(change, "val"));
		const val = projectionValue(access, principal, change.key, change.val);
		if (val !== undefined) changes.push({ key: change.key, val });
	}
	if (changes.length) return { type: "projection", sessionId, seq, changes };
}

function ids(value) {
	requireFrame(Array.isArray(value));
	for (const id of value) requireFrame(nonemptyId(id));
	return value;
}

function readableIds(access, principal, list) {
	return ids(list).filter((id) => access.canRead(principal, id));
}

function workspaceRow(access, principal, row) {
	const { workspaceId, path, title, createdAt, updatedAt } = row;
	requireFrame(
		typeof path === "string" &&
			typeof title === "string" &&
			typeof createdAt === "string" &&
			typeof updatedAt === "string",
	);
	return {
		workspaceId,
		path,
		title,
		createdAt,
		updatedAt,
		sessionIds: readableIds(access, principal, row.sessionIds),
	};
}

function visibleIds(access, principal, list) {
	return access.filterWorkspaces(principal, list).map((view) => view.workspaceId);
}

/** Project a single native receipt, without reading or changing any stream baseline. */
export function projectWorkspaceResult(access, principal, method, value) {
	if (!record(value)) return;
	try {
		switch (method) {
			case "workspace/create":
			case "workspace/rename":
			case "workspace/insertSessionBefore": {
				const row = value.workspace;
				if (
					!record(row) ||
					!nonemptyId(row.workspaceId) ||
					!access.visibleWorkspace(principal, row.workspaceId)
				)
					return;
				if (method === "workspace/create" && typeof value.created !== "boolean") return;
				const workspace = workspaceRow(access, principal, row);
				return method === "workspace/create" ? { workspace, created: value.created } : { workspace };
			}
			case "workspace/delete":
				if (value.deleted === true) return { deleted: true };
				return;
			case "workspace/insertBefore":
				return { workspaceIds: visibleIds(access, principal, ids(value.workspaceIds)) };
			case "workspace/archiveSession":
			case "workspace/unarchiveSession":
				return { archivedSessionIds: readableIds(access, principal, value.archivedSessionIds) };
			case "workspace/pinSession":
			case "workspace/unpinSession":
				return { pinnedSessionIds: readableIds(access, principal, value.pinnedSessionIds) };
		}
	} catch (error) {
		if (!(error instanceof StreamDenied)) throw error;
	}
}

function listChange(policy, type, key, list) {
	const previous = policy[key];
	if (previous.length === list.length && previous.every((id, index) => list[index] === id)) return;
	policy[key] = list;
	return { type, [key]: list };
}

function projectWorkspace(policy, access, principal, frame) {
	const { type } = frame;
	switch (type) {
		case "baseline":
		case "replace": {
			const { value } = frame;
			requireFrame(record(value) && Array.isArray(value.items));
			const candidates = value.items.map((row) => {
				requireFrame(record(row) && nonemptyId(row.workspaceId));
				return row.workspaceId;
			});
			policy.workspaceIds = visibleIds(access, principal, candidates);
			policy.delivered = new Set(policy.workspaceIds);
			const items = [];
			for (const row of value.items) {
				if (policy.delivered.has(row.workspaceId)) items.push(workspaceRow(access, principal, row));
			}
			policy.archivedSessionIds = readableIds(access, principal, value.archivedSessionIds);
			policy.pinnedSessionIds = readableIds(access, principal, value.pinnedSessionIds);
			return {
				type,
				value: {
					items,
					archivedSessionIds: policy.archivedSessionIds,
					pinnedSessionIds: policy.pinnedSessionIds,
				},
			};
		}
		case "upsert": {
			const row = frame.workspace;
			requireFrame(record(row) && nonemptyId(row.workspaceId));
			if (!access.visibleWorkspace(principal, row.workspaceId)) return;
			const workspace = workspaceRow(access, principal, row);
			policy.delivered.add(row.workspaceId);
			return { type, workspace };
		}
		case "remove":
			requireFrame(nonemptyId(frame.workspaceId));
			if (policy.delivered.delete(frame.workspaceId)) return { type, workspaceId: frame.workspaceId };
			return;
		case "order":
			return listChange(
				policy,
				type,
				"workspaceIds",
				visibleIds(access, principal, ids(frame.workspaceIds)),
			);
		case "archived":
			return listChange(
				policy,
				type,
				"archivedSessionIds",
				readableIds(access, principal, frame.archivedSessionIds),
			);
		case "pinned":
			return listChange(
				policy,
				type,
				"pinnedSessionIds",
				readableIds(access, principal, frame.pinnedSessionIds),
			);
		default:
			throw new StreamDenied();
	}
}

function statusRecord(access, principal, state) {
	requireFrame(record(state) && nonemptyId(state.sessionId));
	const { sessionId, completedTurn, failed, readTurn, manualUnread } = state;
	if (!access.canRead(principal, sessionId)) return;
	requireFrame(
		Number.isSafeInteger(completedTurn) &&
			Number.isSafeInteger(readTurn) &&
			typeof failed === "boolean" &&
			typeof manualUnread === "boolean",
	);
	return { sessionId, completedTurn, failed, readTurn, manualUnread };
}

function projectStatus(access, principal, frame) {
	if (frame.type === "baseline") {
		requireFrame(Array.isArray(frame.items));
		const items = [];
		for (const record of frame.items) {
			const state = statusRecord(access, principal, record);
			if (state) items.push(state);
		}
		return { type: "baseline", items };
	}
	requireFrame(frame.type === "changed");
	const state = statusRecord(access, principal, frame.state);
	if (state) return { type: "changed", state };
}

/** A denied catalog entry invalidates the entire cut: never make a gap by dropping a record. */
function checkEntry(access, principal, entry) {
	requireFrame(shape(entry, ["type", "event"]) && entry.type === "event");
	const { event } = entry;
	requireFrame(
		shape(event, ["type", "seq", "time", "data"], ["ignorable", "surfaceOp", "sourceEventSeqs"]) &&
			nonemptyId(event.type) &&
			Number.isSafeInteger(event.seq) &&
			event.seq >= 0 &&
			Number.isFinite(event.time),
	);
	if (event.type === "subagent/catalog") {
		requireFrame(
			record(event.data) &&
				nonemptyId(event.data.childId) &&
				allowsChildLedger(access, principal, event.data.childId),
		);
	}
}

function checkLineage(policy, access, principal, header, projections) {
	requireFrame(
		shape(
			header,
			["id"],
			[
				"version",
				"createdAt",
				"cwd",
				"parentSession",
				"isSeeded",
				"origin",
				"delegationDepth",
				"agentPreset",
			],
		) && header.id === policy.logId,
	);
	if (policy.authorityId !== policy.logId) {
		// Harness also verifies that the descriptor is in the child's own, non-inherited suffix.
		const descriptor = projections.values.subagent;
		const { mode } = policy.payload.args.request.address;
		requireFrame(
			header.origin === "subagent" &&
				header.parentSession === policy.authorityId &&
				record(descriptor) &&
				Number.isSafeInteger(descriptor.seq) &&
				descriptor.seq >= 0 &&
				(descriptor.mode === "one-shot" || descriptor.mode === "continuable") &&
				(mode === "unknown" || mode === descriptor.mode),
		);
	} else {
		requireFrame(header.origin === undefined || header.origin === "side" || header.origin === "rewind");
		if (header.parentSession !== undefined || header.origin !== undefined) {
			requireFrame(
				nonemptyId(header.parentSession) &&
					header.parentSession !== policy.logId &&
					access.canRead(principal, header.parentSession),
			);
			policy.parentId = header.parentSession;
		}
	}
}

function projectHistory(policy, access, principal, frame) {
	requireFrame(canFollow(access, principal, policy));
	const { request } = policy.payload.args;
	if (request.activate === true) requireFrame(access.canWrite(principal, policy.logId));
	if (!policy.started) {
		requireFrame(
			shape(frame, ["type", "header", "cursor", "records", "hasMore", "projections"], ["assistantStream"]) &&
				frame.type === "snapshot" &&
				sequence(frame.cursor) &&
				Array.isArray(frame.records) &&
				typeof frame.hasMore === "boolean",
		);
		if (request.assistantStream) {
			requireFrame(
				shape(frame.assistantStream, ["revision"], ["activeAttempt"]) &&
					Number.isSafeInteger(frame.assistantStream.revision),
			);
		} else requireFrame(!Object.hasOwn(frame, "assistantStream"));
		const projections = projectBlock(access, principal, frame.projections);
		checkLineage(policy, access, principal, frame.header, projections);
		for (const entry of frame.records) checkEntry(access, principal, entry);
		return { ...frame, projections };
	}
	if (policy.parentId !== undefined) requireFrame(access.canRead(principal, policy.parentId));
	if (frame.type === "event") checkEntry(access, principal, frame);
	else {
		requireFrame(
			request.assistantStream && shape(frame, ["type", "frame"]) && frame.type === "assistant-stream",
		);
		const assistant = frame.frame;
		requireFrame(
			record(assistant) &&
				(assistant.type === "start" || assistant.type === "chunk" || assistant.type === "end") &&
				Number.isSafeInteger(assistant.revision) &&
				!Object.hasOwn(assistant, "sessionId"),
		);
	}
	return frame;
}

/** Called only at the send boundary; state describes this subscription, not a cached grant. */
export function projectItem(policy, access, principal, value) {
	requireFrame(principal && record(value));
	if (policy.endpoint !== "session/follow" && policy.endpoint !== "userQuestions/attachWait") {
		requireFrame((value.type === "baseline") === !policy.started);
	}
	let item;
	switch (policy.endpoint) {
		case "workspace/follow":
			item = projectWorkspace(policy, access, principal, value);
			break;
		case "session/control":
			item = projectControl(access, principal, value);
			break;
		case "sessionStatus/follow":
			item = projectStatus(access, principal, value);
			break;
		case "session/follow":
			item = projectHistory(policy, access, principal, value);
			break;
		case "remoteAccess/follow":
			requireFrame(!policy.started && shape(value, ["type", "owner"]) && value.owner === true);
			item = value;
			break;
		case "userQuestions/attachWait":
			requireFrame(
				!policy.started &&
					access.canWrite(principal, policy.agentId) &&
					shape(value, ["remainingMs"]) &&
					Number.isSafeInteger(value.remainingMs) &&
					value.remainingMs >= 0,
			);
			item = value;
			break;
		default:
			throw new StreamDenied();
	}
	policy.started = true;
	return item;
}

function projectSummary(access, principal, summary) {
	if (
		!shape(
			summary,
			["sessionId", "updatedAt", "agentAvailable", "running", "blank"],
			["formatStatus", "parentSessionId", "origin", "cwd", "projections"],
		) ||
		!nonemptyId(summary.sessionId) ||
		!access.canRead(principal, summary.sessionId) ||
		!Number.isFinite(summary.updatedAt) ||
		typeof summary.agentAvailable !== "boolean" ||
		typeof summary.running !== "boolean" ||
		typeof summary.blank !== "boolean"
	)
		return;
	if (
		summary.parentSessionId !== undefined &&
		(!nonemptyId(summary.parentSessionId) || !access.canRead(principal, summary.parentSessionId))
	)
		return;
	if (
		summary.origin !== undefined &&
		summary.origin !== "subagent" &&
		summary.origin !== "side" &&
		summary.origin !== "rewind"
	)
		return;
	if (
		summary.formatStatus !== undefined &&
		summary.formatStatus !== "current" &&
		summary.formatStatus !== "migration-required"
	)
		return;
	if (summary.cwd !== undefined && typeof summary.cwd !== "string") return;
	if (summary.projections === undefined) return summary;
	const kind = summary.projections?.kind;
	if (kind !== "cached" && kind !== "sequenced") return;
	try {
		return { ...summary, projections: { kind, ...projectBlock(access, principal, summary.projections) } };
	} catch (error) {
		if (!(error instanceof StreamDenied)) throw error;
	}
}

/** Only these rc.1 notifications have a verified scope or are payload-free invalidations. */
export function projectEmit(access, principal, frame) {
	if (
		!principal ||
		!shape(frame, ["type", "event", "args"]) ||
		frame.type !== "emit" ||
		!Array.isArray(frame.args)
	)
		return;
	const { event, args } = frame;
	const [first, second] = args;
	switch (event) {
		case "commands/change":
		case "permission-presets/catalog-changed":
		case "llm/adapters-updated":
		case "web/providers-changed":
			return args.length === 0 ? frame : undefined;
		case "api-session/added": {
			if (args.length !== 1) return;
			const summary = projectSummary(access, principal, first);
			if (summary) return { type: "emit", event, args: [summary] };
			return;
		}
		case "goal/activation-changed": {
			if (args.length !== 1 || !shape(first, ["sessionId"], ["goal"]) || !nonemptyId(first.sessionId))
				return;
			const { goal } = first;
			if (
				goal !== undefined &&
				(!shape(goal, ["id", "revision", "activation"]) ||
					!nonemptyId(goal.id) ||
					!Number.isSafeInteger(goal.revision) ||
					(goal.activation !== "armed" && goal.activation !== "disarmed"))
			)
				return;
			if (access.canRead(principal, first.sessionId)) return frame;
			return;
		}
		case "api-session/removed":
			if (args.length !== 1) return;
			break;
		case "api-session/status":
			if (args.length !== 2 || typeof second !== "boolean") return;
			break;
		case "api-session/activity":
			if (args.length !== 2 || !Number.isFinite(second)) return;
			break;
		case "api-session/error":
		case "agent-preset/selected":
			if (args.length !== 2 || typeof second !== "string") return;
			break;
		default:
			return;
	}
	if (nonemptyId(first) && access.canRead(principal, first)) return frame;
}
