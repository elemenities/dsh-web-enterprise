// test/admission.test.mjs
// Admission-decision tests for the rc.1 webserver/authorize seam: the
// enterprise authorizer's fail-closed decisions and the cached-Peer
// lifecycle (generation tombstones, revocation, re-admission).
// The carrier module imports @deepseek-ai/* peers, so these tests require
// the installed dsh runtime to be resolvable (same gate as smoke.test.mjs).
import { test } from "node:test";
import assert from "node:assert";

const PLUGIN = "../lib/host/connection-enterprise.js";

async function runtimeAvailable(t) {
	try {
		await import.meta.resolve("@deepseek-ai/cordis");
		return true;
	} catch (error) {
		if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
		t.skip("no installed dsh runtime resolvable from this checkout (expected outside a dsh profile)");
		return false;
	}
}

function contextWith(provided) {
	return { get: (key) => provided.get(key) };
}

function requestOf(headers, pathname = "/api/session/list") {
	return { headers, url: new URL(`http://127.0.0.1:3080${pathname}`), transport: "http" };
}

const LOOPBACK = { host: "127.0.0.1:3080" };

test("admission: untrusted Host denies 403 before any session lookup", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	let syncCalls = 0;
	const authorize = createEnterpriseAuthorizer(
		contextWith(new Map([
			["auth", { resolveTokenSync: () => { syncCalls += 1; return { userId: "u1" }; } }],
			["connection", { peerForPrincipal: (p) => ({ principal: p }), generationOf: () => 0 }],
		])),
		[],
	);
	const decision = authorize(requestOf({ ...LOOPBACK, host: "evil.example.com" }), "required");
	assert.deepStrictEqual(decision, { kind: "deny", status: 403 });
	assert.strictEqual(syncCalls, 0, "untrusted source must not reach session state");
});

test("admission: loopback without session cookie denies 401", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	let syncCalls = 0;
	const authorize = createEnterpriseAuthorizer(
		contextWith(new Map([
			["auth", { resolveTokenSync: () => { syncCalls += 1; return { userId: "u1" }; } }],
			["connection", { peerForPrincipal: (p) => ({ principal: p }), generationOf: () => 0 }],
		])),
		[],
	);
	const decision = authorize(requestOf(LOOPBACK), "required");
	assert.deepStrictEqual(decision, { kind: "deny", status: 401 });
	assert.strictEqual(syncCalls, 0, "no cookie must not consult the session store");
});

test("admission: valid session admits the principal's cached Peer", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	const principal = { userId: "u1", username: "admin", roles: ["admin"], permissions: ["*"] };
	const peer = { tag: "peer-for-u1" };
	let askedFor;
	let askedGeneration;
	const authorize = createEnterpriseAuthorizer(
		contextWith(new Map([
			["auth", { resolveTokenSync: (token) => token === "tok" ? principal : void 0 }],
			["connection", {
				peerForPrincipal: (p, generation) => { askedFor = p; askedGeneration = generation; return peer; },
				generationOf: () => 7,
			}],
		])),
		[],
	);
	const decision = authorize(requestOf({ ...LOOPBACK, cookie: "other=1; dsh_session=tok" }), "required");
	assert.deepStrictEqual(decision, { kind: "allow", peer });
	assert.strictEqual(askedFor, principal, "the admitted Peer must speak for the resolved principal");
	assert.strictEqual(askedGeneration, 7, "admission must stamp the current cache generation");
});

test("admission: revoked/expired session (undefined resolution) denies 401", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	const authorize = createEnterpriseAuthorizer(
		contextWith(new Map([
			["auth", { resolveTokenSync: () => void 0 }],
			["connection", { peerForPrincipal: () => { throw new Error("must not mint a Peer for an unresolved session"); }, generationOf: () => 0 }],
		])),
		[],
	);
	const decision = authorize(requestOf({ ...LOOPBACK, cookie: "dsh_session=stale" }), "required");
	assert.deepStrictEqual(decision, { kind: "deny", status: 401 });
});

test("admission: missing auth service fails closed 401", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	const authorize = createEnterpriseAuthorizer(
		contextWith(new Map([
			["connection", { peerForPrincipal: () => { throw new Error("must not mint a Peer without auth"); }, generationOf: () => 0 }],
		])),
		[],
	);
	const decision = authorize(requestOf({ ...LOOPBACK, cookie: "dsh_session=tok" }), "required");
	assert.deepStrictEqual(decision, { kind: "deny", status: 401 });
});

test("admission: missing connection service fails closed 503, not fallthrough", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	const authorize = createEnterpriseAuthorizer(
		contextWith(new Map([["auth", { resolveTokenSync: () => ({ userId: "u1" }) }]])),
		[],
	);
	const decision = authorize(requestOf({ ...LOOPBACK, cookie: "dsh_session=tok" }), "required");
	assert.deepStrictEqual(decision, { kind: "deny", status: 503 });
});

test("admission: stale generation (revoked after resolution) denies 401", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	const authorize = createEnterpriseAuthorizer(
		contextWith(new Map([
			["auth", { resolveTokenSync: () => ({ userId: "u1" }) }],
			["connection", { peerForPrincipal: () => void 0, generationOf: () => 3 }],
		])),
		[],
	);
	const decision = authorize(requestOf({ ...LOOPBACK, cookie: "dsh_session=tok" }), "required");
	assert.deepStrictEqual(decision, { kind: "deny", status: 401 });
});

test("admission: anonymous policy skips credential verification", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	let syncCalls = 0;
	const authorize = createEnterpriseAuthorizer(
		contextWith(new Map([
			["auth", { resolveTokenSync: () => { syncCalls += 1; return void 0; } }],
			["connection", { peerForPrincipal: () => ({}), generationOf: () => 0 }],
		])),
		[],
	);
	const decision = authorize(requestOf(LOOPBACK, "/some-asset"), "anonymous");
	assert.deepStrictEqual(decision, { kind: "allow" });
	assert.strictEqual(syncCalls, 0, "anonymous routes must not consult sessions");
});

test("admission: cross-site request is denied by the trust fence", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	const authorize = createEnterpriseAuthorizer(
		contextWith(new Map([
			["auth", { resolveTokenSync: () => ({ userId: "u1" }) }],
			["connection", { peerForPrincipal: () => ({}), generationOf: () => 0 }],
		])),
		[],
	);
	const decision = authorize(requestOf({ ...LOOPBACK, origin: "http://evil.example.com", "sec-fetch-site": "cross-site" }), "required");
	assert.deepStrictEqual(decision, { kind: "deny", status: 403 });
});

test("admission: configured trustedHosts extend the fence beyond loopback", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	const authorize = createEnterpriseAuthorizer(
		contextWith(new Map([
			["auth", { resolveTokenSync: (token) => token === "tok" ? { userId: "u1" } : void 0 }],
			["connection", { peerForPrincipal: (p) => ({ principal: p }), generationOf: () => 0 }],
		])),
		["app.internal:3080"],
	);
	const decision = authorize(requestOf({ host: "app.internal:3080", cookie: "dsh_session=tok" }), "required");
	assert.strictEqual(decision.kind, "allow", "trusted host with valid session must be admitted");
});

test("admission: Origin mismatch on a trusted host is denied", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	const authorize = createEnterpriseAuthorizer(
		contextWith(new Map([
			["auth", { resolveTokenSync: () => ({ userId: "u1" }) }],
			["connection", { peerForPrincipal: () => ({}), generationOf: () => 0 }],
		])),
		["app.internal:3080"],
	);
	const decision = authorize(requestOf({ host: "app.internal:3080", origin: "http://other.internal:3080" }), "required");
	assert.deepStrictEqual(decision, { kind: "deny", status: 403 });
});

test("peer cache: full lifecycle through the real service (mint, revoke, re-admit)", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { Context } = await import("@deepseek-ai/cordis");
	const { apply } = await import(PLUGIN);
	const ctx = new Context();
	ctx.provide("webServer", { register: () => () => {} });
	// apply() mounts the connection service through ctx.plugin(); await the
	// fiber so the service is provided before the assertions run.
	await ctx.plugin(apply, { trustedHosts: [] });
	const connection = ctx.get("connection");
	assert.ok(connection, "carrier must provide the connection service");

	const principal = { userId: "u1", username: "alice" };
	const peerA = connection.peerForPrincipal(principal, connection.generationOf("u1"));
	assert.ok(peerA, "first admission mints a Peer");
	assert.strictEqual(connection.peerForPrincipal(principal, connection.generationOf("u1")), peerA, "repeat admission reuses the Peer");

	// Revocation: dispose + tombstone.
	connection.disposePeerFor("u1");
	assert.strictEqual(connection.generationOf("u1"), 1, "revocation bumps the generation");
	assert.ok(connection.isRevoked("u1"), "revocation is recorded");
	// An in-flight request carrying the old generation cannot remint.
	assert.strictEqual(connection.peerForPrincipal(principal, 0), void 0, "stale generation must not revive a revoked Peer");

	// A fresh login (new generation) mints normally.
	const freshGeneration = connection.generationOf("u1");
	const peerB = connection.peerForPrincipal(principal, freshGeneration);
	assert.ok(peerB, "re-admission after fresh login mints a Peer");
	assert.notStrictEqual(peerB, peerA, "the revoked Peer is not reused");
	assert.ok(!connection.isRevoked("u1"), "successful re-admission clears the revocation");

	// Unknown user with no cache entry: generation 0, mints on demand.
	const stranger = { userId: "u2" };
	assert.strictEqual(connection.generationOf("u2"), 0);
	assert.ok(connection.peerForPrincipal(stranger, 0));
});

test("peer cache: revocation with no live Peer still blocks later minting at old generation", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { Context } = await import("@deepseek-ai/cordis");
	const { apply } = await import(PLUGIN);
	const ctx = new Context();
	ctx.provide("webServer", { register: () => () => {} });
	await ctx.plugin(apply, { trustedHosts: [] });
	const connection = ctx.get("connection");
	// Revoke before any Peer existed (e.g. revoke racing first login).
	connection.disposePeerFor("u9");
	assert.strictEqual(connection.generationOf("u9"), 1);
	assert.strictEqual(connection.peerForPrincipal({ userId: "u9" }, 0), void 0, "generation-0 mint after revoke is refused");
	assert.ok(connection.peerForPrincipal({ userId: "u9" }, 1), "generation-1 mint after revoke succeeds");
});

test("fetch routes: upload target passes the enterprise write decision", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { authorizeFetchRoute } = await import(PLUGIN);
	const route = {
		path: "/api/session/uploadFileBinary",
		methods: ["POST"],
		fetch: () => { called = true; return new Response("ok"); },
	};
	let called = false;
	const request = { url: "http://127.0.0.1:3080/api/session/uploadFileBinary?sessionId=s1", method: "POST" };

	// Denied target: 403, route never dispatched.
	let denied = contextWith(new Map([["sessionAccess", { canWrite: (p, id) => p.userId === "owner" && id === "s1" }]]));
	let response = await authorizeFetchRoute(denied, request, { userId: "attacker" }, route);
	assert.strictEqual(response.status, 403);
	assert.strictEqual(called, false, "denied upload must not reach the route handler");

	// Allowed target: dispatched.
	let allowed = contextWith(new Map([["sessionAccess", { canWrite: (p, id) => p.userId === "owner" && id === "s1" }]]));
	response = await authorizeFetchRoute(allowed, request, { userId: "owner" }, route);
	assert.strictEqual(response.status, 200);
	assert.strictEqual(called, true, "allowed upload reaches the route handler");

	// No sessionId in the query: dispatched unchanged (handler validates).
	called = false;
	const noTarget = { url: "http://127.0.0.1:3080/api/session/uploadFileBinary", method: "POST" };
	response = await authorizeFetchRoute(allowed, noTarget, { userId: "attacker" }, route);
	assert.strictEqual(response.status, 200);
	assert.strictEqual(called, true, "targetless upload dispatches for handler-side validation");

	// No sessionAccess service: dispatched unchanged (fail-open only when the
	// visibility service is absent — the carrier's own fence still applies).
	response = await authorizeFetchRoute(contextWith(new Map()), request, { userId: "attacker" }, route);
	assert.strictEqual(response.status, 200);

	// Duplicate sessionId: rejected before dispatch. Handlers parse the query
	// with Object.fromEntries (last value wins); authorizing the first value
	// would split-brick the target (e.g. the session-log export route).
	called = false;
	const duplicated = { url: "http://127.0.0.1:3080/api/session/uploadFileBinary?sessionId=s1&sessionId=s2", method: "POST" };
	response = await authorizeFetchRoute(allowed, duplicated, { userId: "owner" }, route);
	assert.strictEqual(response.status, 403);
	assert.strictEqual(called, false, "duplicate sessionId must not reach the route handler");
});
test("event answers: settlement refuses a principal who cannot read the target", async (t) => {
	if (!await runtimeAvailable(t)) return;
	const { Context } = await import("@deepseek-ai/cordis");
	const { AuthService } = await import("../lib/core/auth.js");
	const ctx = new Context();
	const auth = new AuthService(ctx);
	// Mirrors the session-access policy: only the sole writer settles.
	auth.registerEventAnswerPolicy((event, principal) => {
		if (principal.userId === "owner" && String(event.agentId) === "s1") return void 0;
		return { code: "session-not-writable", message: "Only the Session creator may answer this request." };
	});
	const verdict = await auth.authorizeEventAnswer({ event: "approval/request", agentId: "s1" }, { userId: "attacker" });
	assert.strictEqual(verdict?.code, "session-not-writable");
	const admitted = await auth.authorizeEventAnswer({ event: "approval/request", agentId: "s1" }, { userId: "owner" });
	assert.strictEqual(admitted, void 0);
	// Fail-closed gate: no registered policy is a refusal, never an admission.
	const bare = new AuthService(new Context());
	const refused = await bare.authorizeEventAnswerAll([{ event: "approval/request", agentId: "s1" }], { userId: "owner" });
	assert.strictEqual(refused?.code, "session-not-readable");
	// With the policy registered, the gate admits the writable target and
	// refuses the non-writable one (read-only members included).
	const gateAdmitted = await auth.authorizeEventAnswerAll([{ event: "approval/request", agentId: "s1" }], { userId: "owner" });
	assert.strictEqual(gateAdmitted, void 0);
	const gateRefused = await auth.authorizeEventAnswerAll([{ event: "approval/request", agentId: "s2" }], { userId: "owner" });
	assert.strictEqual(gateRefused?.code, "session-not-writable");
	// Mixed targets: one unreadable candidate blocks the whole decision.
	const mixed = await auth.authorizeEventAnswerAll([{ event: "approval/request", agentId: "s1" }, { event: "user-questions/request", agentId: "s2" }], { userId: "owner" });
	assert.strictEqual(mixed?.code, "session-not-writable");
	// Disposal through the REAL disposer during the final await: the decision
	// must not survive, and the generation counter must catch it.
	const disposing = new AuthService(new Context());
	let dispose;
	const disposeDisposer = disposing.registerEventAnswerPolicy(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
		dispose();
		return void 0;
	});
	dispose = disposeDisposer;
	const stale = await disposing.authorizeEventAnswerAll([{ event: "approval/request", agentId: "s1" }], { userId: "owner" });
	assert.strictEqual(stale?.code, "session-not-readable");
	// Same-count replacement DURING an outstanding decision, using the real
	// disposers: one policy is swapped for another at the same count, so the
	// generation counter (not the length) must catch it.
	const swapped = new AuthService(new Context());
	const keep = swapped.registerEventAnswerPolicy(() => void 0);
	const drop = swapped.registerEventAnswerPolicy(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
		const replacement = swapped.registerEventAnswerPolicy(() => ({ code: "session-not-writable", message: "replaced" }));
		drop();
		return void 0;
	});
	const replaced = await swapped.authorizeEventAnswerAll([{ event: "approval/request", agentId: "s1" }], { userId: "owner" });
	assert.strictEqual(replaced?.code, "session-not-readable");
	// The swapped-in policy is live afterwards at the same count.
	assert.strictEqual(swapped.eventAnswerPolicies.length, 2);
});

test("rpc authorization: rc.1 named request arguments are resolved", async (t) => {
	if (!await runtimeAvailable(t)) return;
	// rc.1 session RPCs carry one named `request` parameter: the wire args are
	// {request: {...}}. The policy must resolve targets from that object, not
	// fail open on a flat scan. Mount the real provider through a plugin fiber
	// (its init effects register the policies on the fiber tick).
	const { Context } = await import("@deepseek-ai/cordis");
	const mod = await import("../lib/host/session-access.js");
	const ctx = new Context();
	const captured = [];
	ctx.provide("auth", {
		registerPolicy(policy) { captured.push(policy); return () => {}; },
		registerEventAnswerPolicy() { return () => {}; },
		onSessionsRevoked() { return () => {}; },
	});
	ctx.provide("storageDomain", { open: async () => ({ table: () => new Map(), close: () => {} }) });
	ctx.provide("workspaceRegistry", { get: () => void 0, archivedSessionIds: [], resolveByPath: async () => void 0, create: async () => ({ id: "ws1" }) });
	ctx.provide("authDirectory", { listGroupsOf: () => [], listAllGroups: () => [], listUsers: () => [] });
	// The provider (not the bare service) assembles the policies in its init.
	// ctx.plugin returns a thenable fiber; await it so the init effects run.
	await ctx.plugin(mod.default, { personalWorkspaceRoot: "/tmp/dsh-rc1-probe/personal" });
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.ok(captured.length > 0, "session-access must register its RPC policy");
	const policy = captured[captured.length - 1];
	const decision = await policy("session/rename", { request: { sessionId: "s1", title: "x" } }, { userId: "attacker" });
	assert.strictEqual(decision?.code, "not-session-owner");
	// Flat legacy shape still resolves (older carriers).
	const flat = await policy("session/rename", { sessionId: "s1", title: "x" }, { userId: "attacker" });
	assert.strictEqual(flat?.code, "not-session-owner");
});
