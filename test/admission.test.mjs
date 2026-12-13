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
			["sessionAccess", {}],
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

test("admission: direct desktop launch routes are forbidden without masking earlier failures", async t => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	const principal = { userId: "u1", roles: ["admin"] };
	const peer = { tag: "peer-for-u1" };
	let syncCalls = 0;
	let generation = 7;
	const services = new Map([
		["auth", { resolveTokenSync(token) { syncCalls++; return token === "tok" ? principal : void 0; } }],
		["connection", {
			generationOf: () => 7,
			peerForPrincipal: (p, stamp) => p === principal && stamp === generation ? peer : void 0,
		}],
		["sessionAccess", {}],
	]);
	const authorize = createEnterpriseAuthorizer(contextWith(services), []);
	const login = { ...LOOPBACK, cookie: "dsh_session=tok" };
	const decide = (path, method, headers = login, policy = "required") =>
		authorize({ ...requestOf(headers, path), method }, policy);
	const deny = status => ({ kind: "deny", status });
	const open = "/open-in-app/open";
	const paths = ["/open-in-app", "/open-in-app/", "/open-in-app/apps?refresh=1",
		"/open-in-app/icon/acceptance", open, "/open-in-app/future/child?x=1"];
	for (const headers of [{ ...login, host: "evil.example.com" }, { ...login, origin: "https://evil.example.com" }]) {
		assert.deepStrictEqual(decide(open, "POST", headers), deny(403));
	}
	assert.deepStrictEqual(decide(open, "POST", LOOPBACK), deny(401));
	for (const path of ["/login", "/api/auth/session"]) {
		assert.deepStrictEqual(decide(path, "GET", login, "anonymous"), { kind: "allow" });
	}
	assert.strictEqual(syncCalls, 0);

	for (const path of paths) {
		for (const method of ["GET", "POST", "HEAD"]) {
			const before = syncCalls;
			assert.deepStrictEqual(decide(path, method, login, "anonymous"), deny(403));
			assert.strictEqual(syncCalls, before);
			assert.deepStrictEqual(decide(path, method), deny(403));
			assert.strictEqual(syncCalls, before + 1);
		}
	}
	assert.deepStrictEqual(decide("/open-in-app-other", "GET"), { kind: "allow", peer });
	assert.deepStrictEqual(decide(open, "POST", { ...LOOPBACK, cookie: "dsh_session=stale" }), deny(401));
	services.delete("sessionAccess");
	assert.deepStrictEqual(decide(open, "POST"), deny(503));
	generation++;
	assert.deepStrictEqual(decide(open, "POST"), deny(401));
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

test("admission: an unavailable login store denies without exposing its exception", async t => {
	if (!await runtimeAvailable(t)) return;
	const { createEnterpriseAuthorizer } = await import(PLUGIN);
	const auth = { resolveTokenSync() { throw new Error("private storage failure"); } };
	const authorize = createEnterpriseAuthorizer(contextWith(new Map([["auth", auth]])), []);
	assert.deepEqual(authorize(requestOf({ ...LOOPBACK, cookie: "dsh_session=tok" }), "required"), { kind: "deny", status: 503 });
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
			["sessionAccess", {}],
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

async function accessFixture() {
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
		currentPrincipal: () => ({ userId: "reader", roles: ["member"] }),
		registerEventAnswerPolicy() { return () => {}; },
		onSessionsRevoked() { return () => {}; },
	});
	ctx.provide("storageDomain", { open: async () => ({ table: () => new Map(), close: () => {} }) });
	ctx.provide("workspaceRegistry", { get: () => void 0, archivedSessionIds: [], resolveByPath: async () => void 0, create: async () => ({ id: "ws1" }) });
	ctx.provide("authDirectory", {
		listGroupsOf: id => id === "reader" || id === "owner" ? [{ groupId: "group" }] : [],
		listAllGroups: () => [{ groupId: "group", name: "Group" }],
		listUsers: () => [],
	});
	// The provider (not the bare service) assembles the policies in its init.
	// ctx.plugin returns a thenable fiber; await it so the init effects run.
	await ctx.plugin(mod.default, { personalWorkspaceRoot: "/tmp/dsh-rc1-probe/personal" });
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.ok(captured.length > 0, "session-access must register its RPC policy");
	return { ctx, policy: captured.at(-1), access: ctx.get("sessionAccess"), mod };
}

const mutationEndpoints = [
	"session/rename", "session/fork", "session/selectModel",
	"session/prompt", "session/updateQueue", "session/cancel",
];
const ownerRefusal = { code: "not-session-owner", message: "Only the Session creator may modify this Session." };

async function mutationFixture() {
	const { access, policy } = await accessFixture();
	const owner = { userId: "owner", roles: ["member"] };
	const members = new Set(["owner", "reader"]);
	const groups = [{ groupId: "group", ownerId: "owner" }];
	access.setDirectoryResolver({ groupsOf: id => members.has(id) ? groups : [], allGroups: () => groups });
	access.sessions.set("mine", { visibility: "personal-private", ownerId: "owner" });
	access.sessions.set("foreign", { visibility: "personal-private", ownerId: "reader" });
	access.sessions.set("admin-home", { visibility: "personal-private", ownerId: "admin" });
	access.sessions.set("shared", { visibility: "group-shared", ownerId: "owner", groupId: "group" });
	return { access, policy, owner, members };
}

test("rc.1 session mutations require the current sole writer of the source", async t => {
	if (!await runtimeAvailable(t)) return;
	const { policy, owner, members } = await mutationFixture();
	const admin = { userId: "admin", roles: ["admin"] };
	const reader = { userId: "reader", roles: ["member"] };
	const outsider = { userId: "outsider", roles: ["member"] };
	const unauthenticated = { code: "unauthenticated", message: "Sign in first." };
	const check = async (sessionId, principal, expected) => {
		for (const endpoint of mutationEndpoints) {
			const decision = await policy(endpoint, { request: { sessionId } }, principal);
			assert.deepStrictEqual(decision, expected, `${endpoint}: ${principal?.userId} on ${sessionId}`);
		}
	};
	await check("mine", undefined, unauthenticated);
	await check("unknown", owner, ownerRefusal);
	await check("mine", owner, undefined);
	await check("admin-home", admin, undefined);
	await check("mine", admin, ownerRefusal);
	await check("shared", owner, undefined);
	for (const principal of [reader, outsider, admin, { ...owner, roles: ["admin"] }]) {
		await check("shared", principal, ownerRefusal);
	}
	members.delete("owner");
	await check("shared", owner, ownerRefusal);
	await check("mine", owner, undefined);
});

test("rc.1 session mutations authorize only the own request.sessionId without aliases or normalization", async t => {
	if (!await runtimeAvailable(t)) return;
	const { policy, owner } = await mutationFixture();
	const request = { sessionId: "mine" };
	const invalid = [
		undefined, null, {}, [], Object.assign([], { request }), Object.create({ request }),
		{ request: null }, { request: [] }, { request: Object.assign([], request) },
		{ request: Object.create(request) }, { request: {} },
		...[null, "", " \t", 1, true, ["mine"], {}, " mine "].map(sessionId => ({ request: { sessionId } })),
		{ sessionId: "mine" }, { agentId: "mine" }, { request: { agentId: "mine" } },
		{ args: { request } }, { payload: { request } }, { result: { value: { request } } },
		{ result: { value: request } }, { sessionId: "mine", request: { sessionId: "foreign" } },
	];
	for (const endpoint of mutationEndpoints) {
		assert.strictEqual(await policy(endpoint, { request }, owner), undefined, endpoint);
		assert.strictEqual(await policy(endpoint, { sessionId: "foreign", request: { ...request, agentId: "foreign" } }, owner), undefined, endpoint);
		for (const args of invalid) {
			assert.deepStrictEqual(await policy(endpoint, args, owner), ownerRefusal, endpoint);
		}
	}
});

test("fork ledger inherits source scope, preserves existing children and rechecks membership", async t => {
	if (!await runtimeAvailable(t)) return;
	const { access, owner, members } = await mutationFixture();
	access.sessions.put = async (id, row) => { access.sessions.set(id, row); };

	await access.recordFork(owner, "mine", "private-child");
	const personal = access.sessions.get("private-child");
	assert.strictEqual(personal.ownerId, "owner");
	assert.strictEqual(personal.visibility, "personal-private");
	assert.strictEqual(Object.hasOwn(personal, "groupId"), false);

	await access.recordFork(owner, "shared", "group-child");
	const shared = access.sessions.get("group-child");
	assert.strictEqual(shared.ownerId, "owner");
	assert.strictEqual(shared.visibility, "group-shared");
	assert.strictEqual(shared.groupId, "group");

	await access.recordFork(owner, "shared", "foreign");
	assert.deepStrictEqual(access.sessions.get("foreign"), { visibility: "personal-private", ownerId: "reader" });

	members.delete("owner");
	await assert.rejects(access.recordFork(owner, "shared", "revoked-child"), /\[not-session-owner\]/);
	assert.strictEqual(access.sessions.has("revoked-child"), false);
});

test("rc.1 reads use the dispatched target, including direct-child history", async t => {
	if (!await runtimeAvailable(t)) return;
	const { policy, access } = await accessFixture();
	access.sessions.set("shared", { visibility: "group-shared", ownerId: "owner", groupId: "group" });
	const reader = { userId: "reader", roles: ["member"] };
	const outsider = { userId: "outsider", roles: ["member"] };
	for (const verb of ["state", "wait", "projections", "page", "events"]) {
		const history = verb === "page" || verb === "events";
		const decide = (request, principal = reader) => policy(`session/${verb}`, { sessionId: "shared", request }, principal);
		const valid = history ? { address: { kind: "session", sessionId: "shared" } } : { sessionId: "shared" };
		assert.equal(await decide(valid), undefined);
		assert.equal(await decide(valid, { userId: "admin", roles: ["admin"] }), undefined);
		assert.equal((await decide(valid, outsider)).code, "session-not-readable");
		for (const bad of [{}, { sessionId: "" }, { sessionId: "private" }]) {
			assert.equal((await decide(bad)).code, "session-not-readable");
		}
		if (!history) continue;
		const child = { kind: "subagent", parentSessionId: "shared", childSessionId: "child", mode: "unknown" };
		for (const mode of ["one-shot", "continuable", "unknown"]) assert.equal(await decide({ address: { ...child, mode } }), undefined);
		for (const fields of [{ mode: "other" }, { childSessionId: "" }, { parentSessionId: "private" }, { kind: "session", sessionId: "private" }]) {
			assert.equal((await decide({ sessionId: "shared", address: { ...child, ...fields } })).code, "session-not-readable");
		}
	}
	assert.equal((await policy("session/rename", { request: { sessionId: "shared" } }, reader)).code, "not-session-owner");
});

test("encoded uploads require the sole writer of the direct Agent target", async t => {
	if (!await runtimeAvailable(t)) return;
	const { policy, access } = await accessFixture();
	access.sessions.set("shared", { visibility: "group-shared", ownerId: "owner", groupId: "group" });
	const decide = (args, principal) => policy("fileUploads/upload", args, principal);
	const request = { data: "YQ==", name: "file.txt" };
	const args = { agentId: "shared", request };
	for (const userId of ["owner", "reader", "admin", "outsider"]) {
		const principal = { userId, roles: [userId === "admin" ? "admin" : "member"] };
		const decision = await decide(args, principal);
		if (userId === "owner") assert.equal(decision, undefined);
		else assert.equal(decision?.code, "not-session-owner", userId);
	}
	assert.equal((await decide(args, undefined))?.code, "not-session-owner");
	const owner = { userId: "owner", roles: ["member"] };
	for (const invalid of [
		undefined, {}, { request }, { sessionId: "shared", request },
		{ request: { ...request, agentId: "shared" } }, { args },
		{ agentId: "other", sessionId: "shared", request: { ...request, agentId: "shared" } },
		...[null, "", " \t", " shared ", ["shared"], 1].map(agentId => ({ agentId, request })),
	]) assert.equal((await decide(invalid, owner))?.code, "not-session-owner");
});

test("status acknowledgments require direct readable targets; question answers require the sole writer", async t => {
	if (!await runtimeAvailable(t)) return;
	const { policy, access } = await accessFixture();
	access.sessions.set("shared", { visibility: "group-shared", ownerId: "owner", groupId: "group" });
	for (const userId of ["owner", "reader", "admin", "outsider"]) {
		const principal = { userId, roles: [userId === "admin" ? "admin" : "member"] };
		const mark = args => policy("sessionStatus/mark", args, principal);
		const answer = args => policy("userQuestions/answer", args, principal);
		assert.equal((await mark({ sessionId: "shared" }))?.code, userId === "outsider" ? "session-not-readable" : undefined);
		assert.equal((await answer({ agentId: "shared" })) === undefined, userId === "owner");
		for (const args of [{}, { request: { agentId: "shared", sessionId: "shared" } }, { agentId: " ", sessionId: " " }]) {
			assert.equal((await mark(args))?.code, "session-not-readable");
			assert.ok((await answer(args))?.code);
		}
	}
});

test("named create authorizes only fresh IDs and same-workspace writer retries", async t => {
	if (!await runtimeAvailable(t)) return;
	const { ctx, access, policy } = await accessFixture();
	const workspace = { sessionIds: ["mine", "unowned"] };
	for (const id of ["w", "other"]) access.workspaces.set(id, { kind: "group", groupId: "group" });
	ctx.workspaceRegistry.get = id => id === "w" ? workspace : { sessionIds: [] };
	ctx.workspaceRegistry.list = () => [workspace];
	ctx.provide("sessions", { get: id => id === "live" ? {} : undefined });
	ctx.provide("sessionPersistence", { stat: async id => id === "cold" ? {} : undefined });
	access.sessions.set("mine", { ownerId: "owner", visibility: "group-shared", groupId: "group" });
	const create = (sessionId, userId = "owner", workspaceId = "w") =>
		policy("session/create", { request: { sessionId, workspaceId } }, { userId, roles: ["member"] });
	for (const id of [undefined, "fresh", "mine"]) assert.equal(await create(id), undefined);
	for (const id of ["", "unowned", "live", "cold"]) assert.equal((await create(id)).code, "not-session-owner");
	assert.equal((await create("mine", "reader")).code, "not-session-owner");
	assert.equal((await create("mine", "owner", "other")).code, "not-session-owner");
});

test("group membership revoked during a persistence lookup blocks a fresh named create", async t => {
	if (!await runtimeAvailable(t)) return;
	const { ctx, access, policy } = await accessFixture();
	access.workspaces.set("w", { kind: "group", groupId: "group" });
	ctx.workspaceRegistry.list = () => [];
	ctx.provide("sessions", { get: () => undefined });
	const lookup = Promise.withResolvers();
	ctx.provide("sessionPersistence", { stat: () => lookup.promise });
	const pending = policy("session/create", { request: { workspaceId: "w", sessionId: "new" } }, { userId: "reader", roles: ["member"] });
	access.setDirectoryResolver({ groupsOf: () => [], allGroups: () => [] });
	lookup.resolve();
	assert.equal((await pending).code, "not-session-owner");
});

test("a stale cancellation cannot consume a different workspace reservation or active dispatch", async t => {
	if (!await runtimeAvailable(t)) return;
	const { access } = await accessFixture();
	const first = { userId: "owner", roles: ["member"], workspaceReservation: "first" };
	const other = { ...first, workspaceReservation: "other" };
	access.beginWorkspaceCreation(first, "group");
	access.cancelWorkspaceCreation(other);
	assert.equal(access.admitWorkspaceCreation(other), false);
	assert.equal(access.admitWorkspaceCreation(first), true);
	access.cancelWorkspaceCreation(first);
	assert.throws(() => access.beginWorkspaceCreation(other, "group"), /in-progress/);
	access.failWorkspaceCreation(first);
	access.beginWorkspaceCreation(other, "group");
	access.cancelWorkspaceCreation(first);
	assert.equal(access.admitWorkspaceCreation(other), true);
});

test("a lost picker can be superseded after reload without invalidating an active workspace dispatch", async t => {
	if (!await runtimeAvailable(t)) return;
	const { access } = await accessFixture();
	t.mock.timers.enable({ apis: ["Date"] });
	const first = { userId: "owner", roles: ["member"], workspaceReservation: "before-reload" };
	const second = { ...first, workspaceReservation: "after-reload" };
	access.beginWorkspaceCreation(first, "group");
	assert.throws(() => access.beginWorkspaceCreation(second, "group"), /in-progress/);
	t.mock.timers.tick(5 * 60_000);
	access.beginWorkspaceCreation(second, "group");
	access.cancelWorkspaceCreation(first);
	assert.equal(access.admitWorkspaceCreation(first), false);
	assert.equal(access.admitWorkspaceCreation(second), true);
	t.mock.timers.tick(5 * 60_000);
	assert.throws(() => access.beginWorkspaceCreation(first, "group"), /in-progress/);
});

test("workspace dispatch failure releases only the admitted request", async t => {
	if (!await runtimeAvailable(t)) return;
	const { Context } = await import("@deepseek-ai/cordis");
	const { Readable } = await import("node:stream");
	const { apply } = await import(PLUGIN);
	const ctx = new Context();
	let route, releases = 0, rejection;
	ctx.provide("webServer", { register(r) { route = r; return () => {}; } });
	ctx.provide("auth", {
		resolveToken: async () => ({ userId: "owner" }), withPrincipal: (_, fn) => fn(),
		onSessionsRevoked: () => () => {}, authorizeRpc: async () => rejection,
	});
	ctx.provide("sessionAccess", { failWorkspaceCreation() { releases++; } });
	await ctx.plugin(apply, { trustedHosts: [] });
	async function create() {
		const req = Object.assign(Readable.from([Buffer.from("{}")]), {
			method: "POST", url: "/api/workspace/create", headers: { ...LOOPBACK, cookie: "dsh_session=test" },
		});
		let status;
		await route.handler(req, { on() {}, writeHead(code) { status = code; }, write() { return true; }, end() {} });
		return status;
	}
	rejection = { code: "workspace-read-only", message: "not admitted" };
	assert.equal(await create(), 403);
	assert.equal(releases, 0);
	rejection = undefined;
	assert.equal(await create(), 404);
	assert.equal(releases, 1);
	ctx.auth.authorizeRpc = () => { ctx.connection.disposePeerFor("owner"); };
	assert.equal(await create(), 401);
	assert.equal(releases, 2);
});

test("named create guard spans ledger commit and releases on gateway failure", async t => {
	if (!await runtimeAvailable(t)) return;
	const { Context } = await import("@deepseek-ai/cordis");
	const { Readable } = await import("node:stream");
	const { apply } = await import(PLUGIN);
	const ctx = new Context();
	const started = Promise.withResolvers(), finish = Promise.withResolvers();
	let route, count = 0;
	ctx.provide("webServer", { register(r) { route = r; return () => {}; } });
	ctx.provide("auth", {
		resolveToken: async () => ({ userId: "owner" }), withPrincipal: (_, fn) => fn(),
		onSessionsRevoked: () => () => {}, authorizeRpc: async () => undefined,
	});
	ctx.provide("sessionAccess", { async recordCreatedSession() { started.resolve(); await finish.promise; } });
	ctx.provide("typertGateway", { async invoke() {
		if (++count === 2) throw new Error("creation failed");
		return { sessionId: "shared-id" };
	} });
	await ctx.plugin(apply, { trustedHosts: [] });
	async function create() {
		const args = { request: { sessionId: "shared-id", workspaceId: "w" } };
		const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ payload: { args } }))]), {
			method: "POST", url: "/api/session/create", headers: { ...LOOPBACK, cookie: "dsh_session=test" },
		});
		let status, body = "";
		await route.handler(req, { on() {}, writeHead(code) { status = code; },
			write(chunk) { body += Buffer.from(chunk).toString(); return true; }, end() {} });
		return { status, body: JSON.parse(body) };
	}
	const first = create();
	await Promise.race([started.promise, first.then(() => assert.fail("did not reach ownership commit"))]);
	assert.equal((await create()).status, 403);
	assert.equal(count, 1);
	finish.resolve();
	assert.equal((await first).body.result.ok, true);
	assert.equal((await create()).body.result.ok, false);
	assert.equal((await create()).body.result.ok, true);
});

test("shared library prefers live rows, includes cold snapshots and surfaces storage errors", async t => {
	if (!await runtimeAvailable(t)) return;
	const { ctx, access, mod } = await accessFixture();
	const live = [], cold = [];
	ctx.provide("sessions", { list: () => live });
	ctx.provide("sessionPersistence", { list: async () => cold });
	const library = () => mod.SessionAccessGateway.prototype.library.call({ ctx });
	assert.deepEqual(await library(), []);
	for (const id of ["live", "cold", "hidden"]) {
		access.sessions.set(id, { visibility: "group-shared", ownerId: "owner", groupId: id === "hidden" ? "other" : "group" });
		cold.push({ header: { id, createdAt: 1000 }, revision: 1 });
	}
	live.push({ id: "live", readEvents: async () => [{ type: "session/title", data: { title: "Latest" }, time: 2000 }] });
	assert.deepEqual((await library()).map(({ sessionId, title, updatedAt }) => [sessionId, title, updatedAt]), [
		["live", "Latest", new Date(2000).toISOString()], ["cold", "", new Date(1000).toISOString()],
	]);
	ctx.get("sessionPersistence").list = async () => { throw new Error("storage offline"); };
	await assert.rejects(library, /storage offline/);
});
