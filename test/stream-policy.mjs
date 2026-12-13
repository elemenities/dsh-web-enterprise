import assert from "node:assert/strict";
import { test } from "node:test";
import { Context } from "@deepseek-ai/cordis";
import { EnterpriseSessionAccessService } from "../lib/host/session-access.js";
import { authorizeOpen, projectEmit, projectItem, StreamDenied } from "../lib/host/stream-access.js";

const owner = { userId: "owner", roles: ["member"] };
const reader = { userId: "reader", roles: ["member"] };
const admin = { userId: "admin", roles: ["admin"] };
const root = { kind: "session", sessionId: "shared" };
const child = { kind: "subagent", parentSessionId: "shared", childSessionId: "child", mode: "unknown" };

// Exercise the same ledger and directory predicates as HTTP, with a fresh authority per test.
function fixture() {
	const access = new EnterpriseSessionAccessService(new Context(), { personalWorkspaceRoot: "/personal" });
	const members = new Set([owner.userId, reader.userId]);
	const groups = [{ groupId: "group", ownerId: owner.userId }];
	access.setDirectoryResolver({ groupsOf: id => members.has(id) ? groups : [], allGroups: () => groups });
	access.workspaces = new Map([
		["team", { kind: "group", groupId: "group" }],
		["home", { kind: "personal", ownerId: reader.userId }],
		["other", { kind: "personal", ownerId: owner.userId }],
	]);
	access.sessions = new Map([
		["shared", { visibility: "group-shared", groupId: "group", ownerId: owner.userId }],
		["mine", { visibility: "personal-private", ownerId: reader.userId }],
		["private", { visibility: "personal-private", ownerId: owner.userId }],
	]);
	return { access, members };
}

function stream(access, endpoint, args = {}, principal = reader) {
	const policy = authorizeOpen(access, principal, endpoint, { args });
	assert.ok(policy, `expected admission to ${endpoint}`);
	return frame => projectItem(policy, access, principal, frame);
}

function follow(access, address = root, options = {}, principal = reader) {
	return stream(access, "session/follow", { request: { address, ...options } }, principal);
}

test("stream opens require an audited endpoint and an own, exact args envelope", () => {
	const { access } = fixture();
	for (const endpoint of ["workspace/follow", "session/control", "sessionStatus/follow", "remoteAccess/follow", "$events"]) {
		assert.ok(authorizeOpen(access, reader, endpoint, { args: {} }), endpoint);
		for (const payload of [undefined, null, {}, [], Object.create({ args: {} }), { args: [] }, { args: null },
			{ args: { sessionId: "shared" } }, { args: {}, principal: owner }, { args: { ["__proto__"]: {} } }]) {
			assert.equal(authorizeOpen(access, reader, endpoint, payload), undefined, endpoint);
		}
	}
	for (const endpoint of ["session/observeEvent", "session/observeState", "session/observeProjections", "terminal/attach",
		"plugin/hmr", "file/follow", "job/follow", "device/follow", "account/follow", "extension/watch", "__proto__"]) {
		for (const args of [{}, { request: { address: root } }]) {
			assert.equal(authorizeOpen(access, owner, endpoint, { args }), undefined, endpoint);
		}
	}
});

test("session/follow denies ambiguous, inherited, missing and inaccessible targets before dispatch", () => {
	const { access } = fixture();
	const deny = args => assert.equal(authorizeOpen(access, reader, "session/follow", { args }), undefined);
	for (const args of [{}, { sessionId: "shared" }, { address: root }, { request: { sessionId: "shared" } },
		{ request: { address: root }, sessionId: "private" }, { request: Object.create({ address: root }) }]) deny(args);
	for (const address of [null, {}, Object.create(root), { kind: "session" }, { ...root, sessionId: " " },
		{ ...root, sessionId: "private" }, { ...root, sessionId: "child" }, { ...root, kind: "fork" },
		{ ...root, childSessionId: "child" }, { ...child, sessionId: "shared" }, { ...child, mode: "external" },
		{ ...child, childSessionId: "shared" }, { ...child, parentSessionId: "private", childSessionId: "mine" },
		{ ...child, childSessionId: "private" }, { ...child, childSessionId: "\t" }, { ...child, parentSessionId: "" }]) {
		deny({ request: { address } });
	}
	for (const key of Object.keys(child)) {
		const address = { ...child };
		delete address[key];
		deny({ request: { address } });
	}
	for (const extra of [{ sessionId: "private" }, { throughSeq: 0 }, { activate: 1 }, { assistantStream: false },
		{ turnWindow: { minTurns: 1 } }, { turnWindow: { minMessages: 2, minTurns: 1, sessionId: "private" } }]) {
		deny({ request: { address: root, ...extra } });
	}
});

test("promotion is stripped before dispatch for readers, auditors and children without losing history options", () => {
	const { access } = fixture();
	for (const [principal, address, activate] of [[reader, root, false], [admin, root, false], [owner, root, true], [owner, child, false]]) {
		const passive = { address, maxMessages: 8, turnWindow: { minMessages: 2, minTurns: 1 }, assistantStream: true };
		const request = Object.freeze({ ...passive, activate: true });
		const policy = authorizeOpen(access, principal, "session/follow", { args: { request } });
		assert.deepEqual(policy.payload, { args: { request: activate ? request : passive } });
	}
});

function entry(seq, type, data) {
	return { type: "event", event: { type, seq, time: 123, data } };
}

function snapshot(id = "shared", records = [], values = {}) {
	const cursor = records.at(-1)?.event.seq ?? -1;
	return {
		type: "snapshot", header: { id, version: 4, createdAt: 123, isSeeded: false },
		cursor, records, hasMore: false, projections: { asOfSeq: cursor, values },
	};
}

function childSnapshot(mode = "one-shot") {
	const descriptor = { mode, label: "child" };
	const frame = snapshot("child", [entry(0, "subagent/descriptor", descriptor)], { subagent: { ...descriptor, seq: 0 } });
	Object.assign(frame.header, { origin: "subagent", parentSession: "shared" });
	return frame;
}

test("child visits bind the parent, child log and descriptor; a later private assignment vetoes delivery", () => {
	const { access } = fixture();
	for (const mode of ["one-shot", "continuable", "unknown"]) {
		const project = follow(access, { ...child, mode });
		const frame = childSnapshot(mode === "unknown" ? "continuable" : mode);
		assert.deepEqual(project(frame), frame);
	}
	const valid = childSnapshot();
	for (const patch of [{ id: "shared" }, { parentSession: "mine" }, { origin: "side" }]) {
		const project = follow(access, child);
		assert.throws(() => project({ ...valid, header: { ...valid.header, ...patch } }), StreamDenied);
	}
	for (const subagent of [null, { mode: "unknown", seq: 0 }, { mode: "continuable", label: "other", seq: 0 }]) {
		const project = follow(access, { ...child, mode: "one-shot" });
		assert.throws(() => project({ ...valid, projections: { asOfSeq: 0, values: { subagent } } }), StreamDenied);
	}
	const project = follow(access, child);
	project(valid);
	access.sessions.set("child", access.sessions.get("private"));
	assert.throws(() => project(entry(1, "session/title", { title: "unavailable" })), StreamDenied);
});

test("root journals reject substituted snapshots, foreign forks and revoked access before and after the cut", () => {
	const { access, members } = fixture();
	const cut = snapshot();
	for (const patch of [{ id: "mine" }, { origin: "subagent", parentSession: "mine" }, { origin: "side", parentSession: "private" }]) {
		const project = follow(access);
		assert.throws(() => project({ ...cut, header: { ...cut.header, ...patch } }), StreamDenied);
	}
	const fork = follow(access);
	const readableFork = { ...cut, header: { ...cut.header, origin: "rewind", parentSession: "mine", isSeeded: true } };
	assert.deepEqual(fork(readableFork), readableFork);
	access.sessions.delete("mine");
	const event = entry(0, "session/title", { title: "update" });
	assert.throws(() => fork(event), StreamDenied);
	const opening = follow(access);
	const running = follow(access);
	assert.deepEqual(running(cut), cut);
	members.delete(reader.userId);
	assert.throws(() => opening(cut), StreamDenied);
	assert.throws(() => running(event), StreamDenied);
});

test("history and live assistant frames preserve cuts, order and opaque content without discovering nested targets", () => {
	const { access } = fixture();
	const project = follow(access, root, { assistantStream: true });
	const message = entry(4, "user/message", { content: "private", metadata: { sessionId: "private" } });
	message.event.surfaceOp = "append";
	const cut = { ...snapshot("shared", [message], { title: "visible" }), hasMore: true, assistantStream: { revision: 8 } };
	const attemptId = "attempt";
	const assistant = frame => ({ type: "assistant-stream", frame: { attemptId, ...frame } });
	const frames = [cut,
		assistant({ type: "start", revision: 9, startedAfterSeq: 4, turn: 1, step: 1 }),
		assistant({ type: "chunk", revision: 10, index: 0, time: 124, chunk: { sessionId: "private" } }),
		entry(5, "session/title", { title: "updated" }),
		assistant({ type: "end", revision: 11, index: 1, outcome: { kind: "abandoned" } }),
	];
	assert.deepEqual(frames.map(project), frames);
	assert.throws(() => project(assistant({ type: "replace", revision: 12 })), StreamDenied);
	const unrequested = follow(access);
	unrequested(snapshot());
	assert.throws(() => unrequested(frames[1]), StreamDenied);
	for (const first of [frames[1], frames[3], cut]) assert.throws(() => follow(access)(first), StreamDenied);
	const repeated = follow(access);
	repeated(snapshot());
	assert.throws(() => repeated(snapshot()), StreamDenied);
});

test("catalog journal entries are delivered intact or stop the journal, never silently skipped", () => {
	const { access } = fixture();
	const catalog = (seq, childId) => entry(seq, "subagent/catalog", { version: 1, childId, childCreatedAt: 123, mode: "unknown" });
	const first = catalog(0, "child");
	const hidden = catalog(1, "private");
	const project = follow(access);
	project(snapshot());
	assert.deepEqual(project(first), first);
	assert.throws(() => project(hidden), StreamDenied);
	assert.throws(() => follow(access)(snapshot("shared", [first, hidden])), StreamDenied);
});

function row(workspaceId, ...sessionIds) {
	const time = "2026-01-01T00:00:00Z";
	return { workspaceId, path: `/${workspaceId}`, title: workspaceId, createdAt: time, updatedAt: time, sessionIds };
}

function workspaces(items, archivedSessionIds = [], pinnedSessionIds = [], type = "baseline") {
	return { type, value: { items, archivedSessionIds, pinnedSessionIds } };
}

test("workspace baseline and increments independently filter rows, nested sessions, order, archives and pins", () => {
	const { access } = fixture();
	const project = stream(access, "workspace/follow");
	const input = workspaces([
		row("other", "private"), { ...row("team", "private", "shared", "unowned"), extension: "secret" }, row("home", "mine"), row("unassigned"),
	], ["private", "mine"], ["shared", "private"]);
	const original = structuredClone(input);
	assert.deepEqual(project(input), workspaces([row("team", "shared"), row("home", "mine")], ["mine"], ["shared"]));
	assert.deepEqual(input, original);
	assert.equal(project({ type: "upsert", workspace: row("other", "private") }), undefined);
	assert.deepEqual(project({ type: "upsert", workspace: row("team", "private", "shared") }), { type: "upsert", workspace: row("team", "shared") });
	for (const [type, key, hidden, visible] of [
		["order", "workspaceIds", "other", ["home", "team"]],
		["archived", "archivedSessionIds", "private", ["shared", "mine"]],
		["pinned", "pinnedSessionIds", "private", ["mine", "shared"]],
	]) {
		assert.deepEqual(project({ type, [key]: [hidden, ...visible] }), { type, [key]: visible });
		assert.equal(project({ type, [key]: [...visible, hidden] }), undefined, "a hidden-only change must not signal activity");
	}
});

test("workspace replacements reset delivered identities, permit regrant and only forward real removes once", () => {
	const { access, members } = fixture();
	const project = stream(access, "workspace/follow");
	const team = row("team", "shared");
	const removal = { type: "remove", workspaceId: "team" };
	project(workspaces([team]));
	assert.equal(project({ type: "remove", workspaceId: "other" }), undefined);
	members.delete(reader.userId);
	const replacement = workspaces([team], ["shared"], ["shared"], "replace");
	assert.deepEqual(project(replacement), workspaces([], [], [], "replace"));
	assert.equal(project(removal), undefined);
	members.add(reader.userId);
	assert.deepEqual(project(replacement), replacement);
	access.workspaces.delete("team");
	assert.deepEqual(project(removal), removal);
	assert.equal(project(removal), undefined);
});

function control(projections) {
	return { type: "baseline", value: { projections } };
}

function emit(event, ...args) {
	return { type: "emit", event, args };
}

const summary = { sessionId: "shared", updatedAt: 123, running: false, agentAvailable: true, blank: false };

test("control, journal and added summaries share a projection boundary without granting access from catalogs", () => {
	const { access } = fixture();
	const catalog = [
		{ id: "child", mode: "continuable", label: "task", name: "helper", createdAt: 1 },
		{ id: "external", mode: "external", createdAt: 2 },
		{ id: "mine", mode: "one-shot", createdAt: 3 },
		{ id: "old", mode: "unknown", createdAt: 4 },
	];
	const safe = { title: "title", goal: null, todos: [], subagentCatalog: catalog };
	const mixed = { ...safe, team: "secret", extension: "secret", ["__proto__"]: "secret", subagentCatalog: [
		{ id: "private", mode: "one-shot", createdAt: 0 }, { ...catalog[0], extension: "secret" }, ...catalog.slice(1),
		{ id: " ", mode: "unknown" }, { id: "invalid", mode: "future" },
	] };
	const original = structuredClone(mixed);
	const block = { asOfSeq: 5, values: mixed };
	const filtered = { asOfSeq: 5, values: safe };
	access.sessions.set("__proto__", access.sessions.get("mine"));
	const project = stream(access, "session/control");
	assert.deepEqual(project(control({ shared: block, private: block, unowned: block, ["__proto__"]: block })),
		control({ shared: filtered, ["__proto__"]: filtered }));
	const cut = snapshot("shared", [entry(5, "session/title", { title: "title" })], mixed);
	assert.deepEqual(follow(access)(cut), { ...cut, projections: filtered });
	for (const kind of ["cached", "sequenced"]) {
		const added = emit("api-session/added", { ...summary, projections: { kind, ...block } });
		assert.deepEqual(projectEmit(access, reader, added), emit("api-session/added", { ...summary, projections: { kind, ...filtered } }));
	}
	assert.deepEqual(mixed, original);
	assert.equal(authorizeOpen(access, reader, "session/follow", { args: { request: { address: { ...root, sessionId: "child" } } } }), undefined);
});

test("control deltas preserve order, nulls and sequence, omitting only unreadable or empty changes", () => {
	const { access, members } = fixture();
	const project = stream(access, "session/control");
	assert.deepEqual(project(control({ private: { asOfSeq: -1, values: {} } })), control({}));
	const changes = [{ key: "title", val: "new" }, { key: "subagentCatalog", val: [] }, { key: "conversationContinuation", val: null }];
	const update = { type: "projection", sessionId: "shared", seq: 17, changes };
	const unknown = [{ key: "team", val: "secret" }, { key: "__proto__", val: "secret" }];
	assert.deepEqual(project({ ...update, changes: [changes[0], ...unknown,
		{ key: "subagentCatalog", val: [{ id: "private", mode: "unknown" }] }, changes[2]] }), update);
	assert.equal(project({ ...update, seq: 18, changes: unknown }), undefined);
	assert.equal(project({ ...update, sessionId: "private" }), undefined);
	members.delete(reader.userId);
	assert.equal(project({ ...update, seq: 19 }), undefined);
});

test("status follows project native read state only, including an empty baseline and later loss of access", () => {
	const { access, members } = fixture();
	const project = stream(access, "sessionStatus/follow");
	const state = { sessionId: "shared", completedTurn: 2, failed: true, readTurn: 1, manualUnread: false };
	const hidden = { ...state, sessionId: "private" };
	const baseline = items => ({ type: "baseline", items });
	assert.deepEqual(project(baseline([hidden, { ...state, extension: "secret" }])), baseline([state]));
	assert.deepEqual(stream(access, "sessionStatus/follow")(baseline([hidden])), baseline([]));
	const changed = { type: "changed", state: { ...state, manualUnread: true } };
	assert.deepEqual(project(changed), changed);
	assert.equal(project({ ...changed, state: hidden }), undefined);
	members.delete(reader.userId);
	assert.equal(project(changed), undefined);
});

test("aggregate generations require one opening baseline and reject malformed or unclassified changes", () => {
	const { access } = fixture();
	for (const [endpoint, baseline, malformed, change] of [
		["workspace/follow", workspaces([]), workspaces([], [null]), { type: "upsert", workspace: { workspaceId: "team" } }],
		["session/control", control({}), control({ shared: { asOfSeq: 1, values: [] } }), { type: "projection", sessionId: "shared", seq: 1, changes: [{ key: "title" }] }],
		["sessionStatus/follow", { type: "baseline", items: [] }, { type: "baseline", items: {} }, { type: "changed", state: { sessionId: "shared" } }],
		["remoteAccess/follow", { type: "baseline", owner: true }, { type: "baseline", owner: true, grants: [] }, { type: "upsert", grant: {} }],
	]) {
		assert.throws(() => stream(access, endpoint)(malformed), StreamDenied, endpoint);
		assert.throws(() => stream(access, endpoint)(change), StreamDenied, endpoint);
		for (const bad of [baseline, change, { type: "unknown" }]) {
			const project = stream(access, endpoint);
			assert.deepEqual(project(baseline), baseline);
			assert.throws(() => project(bad), StreamDenied, endpoint);
		}
	}
	assert.throws(() => stream(access, "remoteAccess/follow")({ type: "baseline", owner: false, grants: [] }), StreamDenied);
});

test("timed question claims need an exact call and a current writer at both admission and delivery", () => {
	const { access, members } = fixture();
	const endpoint = "userQuestions/attachWait";
	const args = { agentId: "shared", callId: "call" };
	for (const principal of [reader, admin]) assert.equal(authorizeOpen(access, principal, endpoint, { args }), undefined);
	for (const invalid of [{ request: args }, { agentId: "shared" }, { ...args, callId: " " }, { ...args, agentId: "" }, { ...args, sessionId: "mine" }]) {
		assert.equal(authorizeOpen(access, owner, endpoint, { args: invalid }), undefined);
	}
	const claim = () => stream(access, endpoint, args, owner);
	const remaining = { remainingMs: 123 };
	const project = claim();
	assert.deepEqual(project(remaining), remaining);
	assert.throws(() => project(remaining), StreamDenied);
	for (const bad of [{ remainingMs: -1 }, { ...remaining, agentId: "mine" }]) assert.throws(() => claim()(bad), StreamDenied);
	const pending = claim();
	members.delete(owner.userId);
	assert.throws(() => pending(remaining), StreamDenied);
});

test("scoped emits check the direct id, exact argument types and current visibility", () => {
	const { access, members } = fixture();
	const project = frame => projectEmit(access, reader, frame);
	for (const [event, ...args] of [["api-session/removed"], ["api-session/status", false], ["api-session/activity", 0],
		["api-session/error", "message"], ["agent-preset/selected", "preset"]]) {
		const frame = emit(event, "shared", ...args);
		assert.deepEqual(project(frame), frame);
		assert.equal(project(emit(event, "private", ...args)), undefined);
		assert.equal(project(emit(event, "shared", ...args, "extra")), undefined);
		assert.equal(project(emit(event, "shared", {})), undefined);
	}
	const goal = { id: "id", revision: 1, activation: "armed" };
	for (const detail of [{ sessionId: "shared" }, { sessionId: "shared", goal }]) {
		const frame = emit("goal/activation-changed", detail);
		assert.deepEqual(project(frame), frame);
		assert.equal(project(emit(frame.event, { ...detail, sessionId: "private" })), undefined);
	}
	const added = emit("api-session/added", { ...summary, parentSessionId: "mine" });
	assert.deepEqual(project(added), added);
	for (const frame of [emit("api-session/added", { ...summary, parentSessionId: "private" }),
		emit("api-session/added", { ...summary, sessionId: "private" }), emit("api-session/added", { ...summary, projections: { kind: "cached" } }),
		emit("api-session/added", summary, summary), emit("goal/activation-changed", { sessionId: "shared", goal: {} }),
		emit("api-session/status", "shared"), emit("api-session/error", { sessionId: "shared" }, "error")]) {
		assert.equal(project(frame), undefined);
	}
	members.delete(reader.userId);
	assert.equal(project(added), undefined);
	assert.equal(project(emit("api-session/error", "shared", "error")), undefined);
});

test("only payload-free global invalidations cross the event boundary; other names do not infer scope", () => {
	const { access } = fixture();
	for (const event of ["commands/change", "permission-presets/catalog-changed", "llm/adapters-updated", "web/providers-changed"]) {
		assert.deepEqual(projectEmit(access, reader, emit(event)), emit(event));
		assert.equal(projectEmit(access, reader, emit(event, "private")), undefined);
	}
	for (const event of ["credentials/changed", "config/changed", "log", "dynamic-cordis/event", "api-session/extension", "approval/request"]) {
		assert.equal(projectEmit(access, reader, emit(event)), undefined);
		assert.equal(projectEmit(access, reader, emit(event, "shared", "message")), undefined);
	}
});
