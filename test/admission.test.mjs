// test/admission.test.mjs
// Admission-decision tests for the rc.1 webserver/authorize seam: the
// enterprise authorizer's fail-closed decisions and the cached-Peer
// lifecycle (generation tombstones, revocation, re-admission).
// The carrier module imports @deepseek-ai/* peers, so these tests require
// the installed dsh runtime to be resolvable (same gate as smoke.test.mjs).
import { test } from "node:test";
import assert from "node:assert";
import { targets, invalidTargets } from "./unary-targets.mjs";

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
	return { headers, url: new URL(`http://127.0.0.1:3080${pathname}`), transport: "http", socket: { remoteAddress: "127.0.0.1" } };
}

const LOOPBACK = { host: "127.0.0.1:3080" };

test("local accounts reserve only an exact username until storage succeeds or fails", async t => {
	if (!await runtimeAvailable(t)) return;
	const { Context } = await import("@deepseek-ai/cordis");
	const { LocalAuthService } = await import("../lib/host/auth-local.js");
	const auth = new LocalAuthService(new Context(), {});
	auth.users = new Map();
	auth.roles = new Map([["member", {}]]);
	const started = Promise.withResolvers(), release = Promise.withResolvers();
	let fail = true;
	auth.users.put = async (id, record) => {
		if (record.username === "One") {
			started.resolve();
			await release.promise;
		}
		if (record.username === "retry" && fail) throw new Error("storage failed");
		auth.users.set(id, record);
	};
	const create = name => auth.createUser(name, name, "test-only-password", ["member"]);
	const first = create("One");
	const duplicate = { code: "username-exists" };
	await assert.rejects(create("One"), duplicate);
	await started.promise;
	await assert.rejects(create("One"), duplicate);
	assert.equal((await create("one")).username, "one");
	release.resolve();
	assert.equal((await first).username, "One");
	await assert.rejects(create("One"), duplicate);
	await assert.rejects(create("retry"), /storage failed/);
	fail = false;
	assert.equal((await create("retry")).username, "retry");
	assert.equal(auth.listUsers().filter(user => user.username === "One").length, 1);
});

test("auth service failures are private and cannot clear a cookie or detach a failing promise", async t => {
	if (!await runtimeAvailable(t)) return;
	const { Context } = await import("@deepseek-ai/cordis");
	const { apply } = await import("../lib/host/auth-local.js");
	const ctx = new Context();
	const routes = new Map();
	const tables = new Map(["users", "roles", "groups", "login_sessions"].map(name => [name, new Map()]));
	for (const table of tables.values()) table.put = async (id, row) => { table.set(id, row); };
	ctx.provide("storageDomain", { open: async () => ({
		table: name => tables.get(name), global: { get: () => ({}), set: async () => {} }, close() {},
	}) });
	const mounted = Promise.withResolvers();
	ctx.provide("webServer", { register(route) {
		routes.set(route.path, route);
		if (routes.has("/login") && routes.has("/api/auth")) mounted.resolve();
		return () => routes.delete(route.path);
	} });
	const fiber = ctx.plugin(apply, { bootstrapAdminPassword: "test-only-password" });
	t.after(() => fiber.dispose());
	await mounted.promise;
	const auth = ctx.get("auth");
	await auth.whenReady();
	let lookups = 0;
	auth.resolveToken = async () => { lookups++; throw new Error("private-sentinel"); };
	async function run(url, method, headersSent = false) {
		const req = { method, url, socket: { remoteAddress: "127.0.0.1" }, headers: { ...LOOPBACK, cookie: "dsh_session=probe" } };
		const headers = new Headers();
		const res = {
			headersSent, headers,
			setHeader(name, value) { headers.set(name, value); },
			writeHead(status, fields) { this.status = status; for (const [key, value] of Object.entries(fields)) headers.set(key, value); },
			end(body) { this.body = body; }, destroy() { this.destroyed = true; },
		};
		await routes.get(url === "/login" ? url : "/api/auth").handler(req, res);
		assert.equal(headers.get("cache-control"), "private, no-store");
		assert.equal(headers.has("set-cookie"), false);
		return res;
	}
	assert.equal((await run("/login", "POST")).status, 405);
	assert.equal(lookups, 0);
	const head = await run("/login", "HEAD");
	assert.equal(head.status, 503);
	assert.equal(head.body, undefined);
	assert.equal((await run("/api/auth/session", "GET", true)).destroyed, true);
	auth.resolveToken = async () => undefined;
	auth.logout = async () => { throw new Error("private-sentinel"); };
	const failed = await run("/api/auth/logout", "POST");
	assert.equal(failed.status, 503);
	assert.deepEqual(JSON.parse(failed.body), { code: "unavailable", message: "Authentication unavailable." });
});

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

test("admission: only exact public exceptions under anonymous HTTP skip credentials", async (t) => {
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
	const stale = { ...LOOPBACK, cookie: "dsh_session=stale" };
	for (const path of ["/login", "/favicon.svg", "/api/auth", "/api/auth/login"]) {
		assert.deepEqual(authorize(requestOf(stale, path), "anonymous"), { kind: "allow" });
		assert.deepEqual(authorize(requestOf(LOOPBACK, path), "required"), { kind: "deny", status: 401 });
	}
	assert.equal(syncCalls, 0);
	for (const path of ["/login/", "/%6cogin", "/favicon.svg.map", "/plugins", "/plugins/a.js", "/index.html",
		"/api/authentic", "/api%2fauth", "/chunks/b.js.map", "/assets/a.js", "/unknown"]) {
		assert.deepEqual(authorize(requestOf(stale, path), "anonymous"), { kind: "deny", status: 401 });
		assert.deepEqual(authorize(requestOf({ ...stale, origin: "https://elsewhere.invalid" }, path), "anonymous"), { kind: "deny", status: 403 });
	}
	assert.equal(syncCalls, 11);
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
	const request = requestOf({ host: "app.internal:3080", cookie: "dsh_session=tok" });
	assert.deepEqual(authorize(request, "required"), { kind: "deny", status: 403 });
	request.socket = { encrypted: true, remoteAddress: "192.0.2.1" };
	const decision = authorize(request, "required");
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

test("resource seats withdraw with connection; request middleware delegates once and restores writeHead", async t => {
	if (!await runtimeAvailable(t)) return;
	const { Context } = await import("@deepseek-ai/cordis");
	const { apply } = await import(PLUGIN);
	const ctx = new Context();
	ctx.provide("webServer", { register: () => () => {} });
	let serving = false;
	const points = [];
	const admission = () => ctx.bail("webserver/authorize", requestOf(LOOPBACK, "/plugins/client.js"), "anonymous");
	const seats = ctx.inject(["connection"], scope => {
		serving = true;
		points.push(admission()?.status);
		scope.effect(() => () => {
			points.push(admission()?.status);
			serving = false;
		});
	});
	t.after(() => seats.dispose());
	async function exchange(url, method, status, fields, reason = false) {
		let writes = 0, calls = 0, received;
		const res = { writeHead(code, ...args) {
			writes++;
			assert.equal(this, res);
			assert.equal(status, code);
			if (reason) assert.equal(args.shift(), "OK");
			[received] = args;
			return this;
		} };
		const original = res.writeHead;
		await ctx.waterfall("webserver/request", { url, method }, res, async () => {
			calls++;
			assert.equal(reason ? res.writeHead(status, "OK", fields) : res.writeHead(status, fields), res);
		});
		assert.equal(writes, 1);
		assert.equal(calls, 1);
		assert.equal(res.writeHead, original);
		return received;
	}
	const fields = { "cache-Control": "public", "Content-Encoding": "gzip", etag: "validator" };
	for (let cycle = 0; cycle < 2; cycle++) {
		const carrier = ctx.plugin(apply, { trustedHosts: [] });
		await carrier;
		await new Promise(resolve => setImmediate(resolve));
		assert.ok(serving);
		assert.equal(admission()?.status, 401);
		for (const url of ["/", "/index.html", "/%69ndex.html", "/assets/x.js", "/plugins/??x", "/missing"]) {
			for (const method of ["GET", "HEAD"]) {
				assert.deepEqual(await exchange(url, method, 304, fields, true),
					{ "Cache-Control": "private, no-store", "Content-Encoding": "gzip", etag: "validator" });
			}
		}
		assert.deepEqual(await exchange("/", "GET", 200, ["Cache-Control", "public", "etag", "v"]), ["etag", "v", "Cache-Control", "private, no-store"]);
		for (const url of ["/oauth/callback?code=private", "/mcp/oauth/callback/x?state=private"]) {
			const res = { writeHead(code, headers) { this.code = code; this.headers = headers; }, end(body) { this.body = body; } };
			await ctx.waterfall("webserver/request", { url, method: "GET" }, res, () => assert.fail("callback fell through"));
			assert.equal(res.code, 403);
			assert.deepEqual(res.headers, { "Cache-Control": "private, no-store" });
			assert.equal(res.body, undefined);
		}
		for (const path of ["/api", "/api/test", "/login", "/favicon.svg", "/open-in-app/open"]) {
			assert.equal(await exchange(path, "GET", 200, fields), fields);
		}
		assert.equal(await exchange("/", "POST", 405, fields), fields);
		const res = { writeHead() {} };
		const original = res.writeHead;
		await assert.rejects(ctx.waterfall("webserver/request", { url: "/", method: "GET" }, res, async () => { throw new Error("stop"); }), /stop/);
		assert.equal(res.writeHead, original);
		await carrier.dispose();
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(serving, false);
		assert.equal(admission(), undefined);
		assert.equal(await exchange("/", "GET", 200, fields), fields);
	}
	assert.deepEqual(points, [401, 401, 401, 401]);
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
	const { AuthService } = await import("../lib/core/auth.js");
	const auth = new AuthService(new Context());
	ctx.provide("auth", {
		registerPolicy: policy => auth.registerPolicy(policy),
		currentPrincipal: () => ({ userId: "reader", roles: ["member"] }),
		registerEventAnswerPolicy() { return () => {}; },
		onSessionsRevoked() { return () => {}; },
	});
	ctx.provide("storageDomain", { open: async () => ({ table: () => new Map(), close: () => {} }) });
	ctx.provide("agents", { list: () => [] });
	ctx.provide("tools", { guard(fn) { this.checkGuards = fn; } });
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
	const policy = (endpoint, args, principal) => auth.withPrincipal(principal, () => auth.authorizeRpc(endpoint, args));
	return { ctx, policy, access: ctx.get("sessionAccess"), mod };
}

test("RPC authorization requires an explicit grant, a live policy set and no veto", async t => {
	if (!await runtimeAvailable(t)) return;
	const { Context } = await import("@deepseek-ai/cordis");
	const { AuthService } = await import("../lib/core/auth.js");
	const auth = new AuthService(new Context());
	const decide = () => auth.withPrincipal({ userId: "owner" }, () => auth.authorizeRpc("session/list", {}));
	assert.equal((await decide()).code, "forbidden");
	auth.registerPolicy(() => undefined);
	assert.equal((await decide()).code, "forbidden");
	const remove = auth.registerPolicy(() => true);
	assert.equal(await decide(), undefined);
	assert.equal((await auth.authorizeRpc("session/list", {})).code, "forbidden");
	const veto = auth.registerPolicy(() => ({ code: "restricted", message: "Restricted." }));
	assert.equal((await decide()).code, "restricted");
	veto();
	auth.registerPolicy(async () => {
		remove();
		auth.registerPolicy(() => true);
	});
	assert.equal((await decide()).code, "session-unavailable");
	const { policy } = await accessFixture();
	for (const name of ["session/search", "session/obsolete", "authAdmin/obsolete", "settings/write", "newHost/read"]) {
		assert.equal((await policy(name, {}, { userId: "admin", roles: ["admin"] })).code, "forbidden");
	}
});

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

test("each governed rc.1 method binds only its own canonical target and current authority", async t => {
	if (!await runtimeAvailable(t)) return;
	const { access, owner, policy, members } = await mutationFixture();
	const reader = { userId: "reader", roles: ["member"] };
	const outsider = { userId: "outsider", roles: [], permissions: ["session.read.shared", "session.read.all"] };
	const admin = { userId: "admin", roles: ["admin"] };
	access.workspaces.set("w", { kind: "group", groupId: "group" });
	access.workspaces.set("personal", { kind: "personal", ownerId: "owner" });
	access.workspaceRegistry().get = id => ({ sessionIds: id === "w" ? ["shared"] : ["mine"] });
	for (const [endpoint, build, read] of targets) {
		const denial = read ? "session-not-readable" : "not-session-owner";
		const check = async (principal, args, allowed = false) => {
			assert.equal((await policy(endpoint, args, principal))?.code, allowed ? undefined : denial, endpoint);
		};
		const valid = build("shared");
		for (const args of [...invalidTargets(build), Object.create(valid)]) await check(owner, args);
		if (valid.request?.sessionId) await check(owner, { request: Object.create(valid.request) });
		await check(owner, build("mine"), true);
		await check(owner, valid, true);
		await check(outsider, valid);
		for (const other of [reader, admin]) {
			await check(other, valid, read);
			await check(other, build("mine"));
		}
		members.delete("owner");
		await check(owner, valid);
		members.add("owner");
		await check(owner, valid, true);
	}
});

test("workspace policy checks both management anchors and exact creation scope", async t => {
	if (!await runtimeAvailable(t)) return;
	const { access, owner, policy } = await mutationFixture();
	access.workspaces.set("w", { kind: "group", groupId: "group" });
	for (const endpoint of ["workspace/rename", "workspace/delete", "workspace/insertBefore"]) {
		assert.equal(await policy(endpoint, { request: { workspaceId: "w" } }, owner), undefined);
		for (const args of [{}, { workspaceId: "w" }, { request: { workspaceId: "w", beforeWorkspaceId: "hidden" } }]) {
			assert.equal((await policy(endpoint, args, owner)).code, "workspace-read-only");
		}
	}
	for (const args of [{ scopeId: "group" }, { request: { scopeId: "group" } }]) {
		assert.equal(await policy("workspace/create", args, owner), undefined);
		access.failWorkspaceCreation(owner);
	}
	for (const args of [{ scopeId: "group", request: {} }, { request: { scopeId: 7 } }, { args: { scopeId: "group" } }]) {
		assert.equal((await policy("workspace/create", args, owner)).code, "workspace-read-only");
	}
});

test("command and skill directories follow current session read access", async t => {
	if (!await runtimeAvailable(t)) return;
	const { policy, owner, members } = await mutationFixture();
	const reader = { userId: "reader", roles: ["member"] };
	const admin = { userId: "admin", roles: ["admin"] };
	const outsider = { userId: "outsider", roles: ["member"] };
	const check = async (sessionId, principal, readable) => {
		const args = { request: { sessionId } };
		for (const [endpoint, payload] of [
			["commands/list", { agentId: sessionId }],
			["skills/list", args],
		]) {
			const decision = await policy(endpoint, payload, principal);
			assert.ok(readable ? decision === undefined : decision?.code === "session-not-readable", endpoint);
		}
	};
	for (const principal of [owner, reader, admin]) await check("shared", principal, true);
	await check("shared", outsider, false);
	await check("mine", owner, true);
	for (const principal of [reader, admin, outsider]) await check("mine", principal, false);
	members.delete("reader");
	await check("shared", reader, false);
	members.add("reader");
	await check("shared", reader, true);
});

test("commands/execute policy requires the current session writer without executing a command", async t => {
	if (!await runtimeAvailable(t)) return;
	const { policy, owner, members } = await mutationFixture();
	const args = { agentId: "shared", line: "/unused", submittedAttachments: [] };
	const decide = principal => policy("commands/execute", args, principal);
	assert.strictEqual(await decide(owner), undefined);
	for (const userId of ["reader", "admin", "outsider"]) {
		const principal = { userId, roles: [userId === "admin" ? "admin" : "member"] };
		assert.ok((await decide(principal))?.code === "not-session-owner");
	}
	members.delete("owner");
	assert.ok((await decide(owner))?.code === "not-session-owner");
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

test("ownership tickets survive revocation, not as grants, and competing commits cannot replace a child", async t => {
	if (!await runtimeAvailable(t)) return;
	const { access, owner, members } = await mutationFixture();
	const started = Promise.withResolvers(), finish = Promise.withResolvers();
	let puts = 0;
	access.sessions.put = async (id, row) => {
		if (id === "group-child") {
			puts++;
			started.resolve();
			await finish.promise;
		}
		access.sessions.set(id, row);
	};
	const mine = access.prepareFork(owner, "mine");
	await access.commitOwnership(mine, "private-child");
	const personal = access.sessions.get("private-child");
	assert.strictEqual(personal.ownerId, "owner");
	assert.strictEqual(personal.visibility, "personal-private");
	assert.strictEqual(Object.hasOwn(personal, "groupId"), false);

	access.workspaces.set("w", { kind: "group", groupId: "group" });
	const ticket = access.prepareCreation(owner, "w");
	assert.ok(Object.isFrozen(ticket));
	assert.deepEqual(ticket, access.prepareFork(owner, "shared"));
	members.delete("owner");
	assert.equal(access.prepareFork(owner, "shared"), undefined);
	assert.equal(access.prepareCreation(owner, "w"), undefined);
	const commit = access.commitOwnership(ticket, "group-child");
	await started.promise;
	const duplicate = access.commitOwnership(ticket, "group-child");
	const conflict = assert.rejects(access.commitOwnership(mine, "group-child"), /session-access-conflict/);
	finish.resolve();
	await Promise.all([commit, duplicate, conflict]);
	assert.equal(puts, 1);
	const shared = access.sessions.get("group-child");
	assert.strictEqual(shared.ownerId, "owner");
	assert.strictEqual(shared.visibility, "group-shared");
	assert.strictEqual(shared.groupId, "group");

	await access.commitOwnership(ticket, "group-child");
	assert.equal(shared, access.sessions.get("group-child"));
	assert.ok(Number.isFinite(Date.parse(shared.createdAt)));
	await assert.rejects(access.commitOwnership(ticket, "foreign"), /session-access-conflict/);
	assert.deepStrictEqual(access.sessions.get("foreign"), { visibility: "personal-private", ownerId: "reader" });
	const legacy = { ...owner, permissions: ["session.read.shared", "session.read.all"] };
	assert.deepEqual(access.myShares(legacy), []);
	assert.equal(access.canRead(legacy, "group-child"), false);
	assert.equal(access.canRead({ userId: "reader", roles: [], permissions: [] }, "group-child"), true);
	assert.equal(access.canRead({ userId: "admin", roles: ["admin"] }, "group-child"), true);
	assert.ok(access.myShares({ ...owner, roles: ["admin"] }).every(row => !row.writable));
	members.add("owner");
	assert.deepEqual(access.myShares(owner).map(row => [row.sessionId, row.writable]), [["shared", true], ["group-child", true]]);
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

const imageDenial = { code: "session-not-readable", message: "This session is not available to the current account." };
const plainImage = {
	attachmentId: `sha256:${"a7".repeat(32)}`,
	mediaType: "image/png", bytes: 1781, width: 160, height: 96,
};
const journalImage = { ...plainImage, name: "journal-probe.png", originalDimensions: { width: 800, height: 480 } };

test("session/attachment admits current readers, not just writers or administrators", async t => {
	if (!await runtimeAvailable(t)) return;
	const { policy, owner, members } = await mutationFixture();
	const reader = { userId: "reader", roles: ["member"] };
	const admin = { userId: "admin", roles: ["admin"] };
	const outsider = { userId: "outsider", roles: ["member"] };
	const decide = (sessionId, principal) => policy("session/attachment", { request: { sessionId, attachment: journalImage } }, principal);
	assert.deepStrictEqual(await decide("mine", undefined), { code: "unauthenticated", message: "Sign in first." });
	assert.strictEqual(await decide("mine", owner), undefined);
	assert.strictEqual(await decide("admin-home", admin), undefined);
	assert.deepStrictEqual(await decide("mine", admin), imageDenial);
	assert.deepStrictEqual(await decide("unknown", owner), imageDenial);
	assert.deepStrictEqual(await decide("shared", outsider), imageDenial);
	for (const principal of [owner, reader, admin]) assert.strictEqual(await decide("shared", principal), undefined);
	for (const principal of [reader, owner]) {
		members.delete(principal.userId);
		assert.deepStrictEqual(await decide("shared", principal), imageDenial);
		members.add(principal.userId);
		assert.strictEqual(await decide("shared", principal), undefined);
	}
});

test("session/attachment requires one named request and a complete rc.1 image reference", async t => {
	if (!await runtimeAvailable(t)) return;
	const { policy, owner } = await mutationFixture();
	const decide = args => policy("session/attachment", args, owner);
	const request = { sessionId: "mine", attachment: journalImage };
	const args = { request };
	assert.strictEqual(await decide(args), undefined);
	for (const mediaType of ["image/png", "image/jpeg", "image/webp", "image/gif"]) {
		assert.strictEqual(await decide({ request: { ...request, attachment: { ...plainImage, mediaType } } }), undefined);
	}
	const invalid = [
		undefined, null, 1, "", {}, [], Object.assign([], args), Object.create(args),
		{ request: null }, { request: "mine" }, { request: [] }, { request: Object.assign([], request) },
		{ request: Object.create(request) }, { request: {} }, { request: { sessionId: "mine" } },
		{ request: { attachment: journalImage } }, { request: { agentId: "mine", attachment: journalImage } },
		...[null, "", " \t", 1, false, ["mine"], {}, " mine "].map(sessionId => ({ request: { ...request, sessionId } })),
		request, { args }, { payload: args }, { payload: { args } }, { result: { value: args } },
		{ request: { sessionId: "mine", attachmentId: journalImage.attachmentId } },
		{ sessionId: "mine", request: { ...request, sessionId: "foreign" } },
		{ sessionId: "foreign", request }, { request, args }, { request, [Symbol()]: 1 },
	];
	for (const bad of invalid) assert.deepStrictEqual(await decide(bad), imageDenial);
	const malformed = [
		null, [], "image", journalImage.attachmentId, { attachmentId: journalImage.attachmentId },
		Object.create(journalImage), Object.assign([], journalImage), { ...journalImage, extra: "ignored?" },
		...[1, "sha256:12", `sha256:${"A".repeat(64)}`, `sha256:${"g".repeat(64)}`, "a".repeat(64)].map(attachmentId => ({ ...journalImage, attachmentId })),
		{ ...journalImage, mediaType: "image/svg+xml" }, { ...journalImage, mediaType: ["image/png"] },
		...[null, undefined, 4].map(name => ({ ...journalImage, name })),
		...[null, undefined, [], { width: 800 }, { height: 480 }, { ...journalImage.originalDimensions, orientation: 1 },
			Object.create(journalImage.originalDimensions)].map(originalDimensions => ({ ...journalImage, originalDimensions })),
	];
	for (const key of Object.keys(plainImage)) {
		const partial = { ...journalImage };
		delete partial[key];
		malformed.push(partial);
	}
	for (const key of ["bytes", "width", "height"]) {
		for (const value of [0, -1, 0.5, "10", Number.MAX_SAFE_INTEGER + 1]) {
			malformed.push({ ...journalImage, [key]: value });
			if (key !== "bytes") malformed.push({ ...journalImage, originalDimensions: { ...journalImage.originalDimensions, [key]: value } });
		}
	}
	for (const attachment of malformed) assert.deepStrictEqual(await decide({ request: { ...request, attachment } }), imageDenial);
});

function imageEvent(attachment = journalImage, seq = 0) {
	return { seq, type: "user/message", data: { content: [{ type: "image", attachment }] } };
}

// Assert the lease protocol outside the provider: an internal assertion failure
// must not be mistaken for an expected 503 from the authorization boundary.
async function expectHistory(expected, events, {
	ref = journalImage, cut, ranges = events.length ? [[0, events.length]] : [],
	signal = new AbortController().signal, check = () => undefined, acquire, read, dispose, beforeQuery = false,
} = {}) {
	const { checkImageHistory } = await import("../lib/host/session-attachments.js");
	const calls = [], reads = [];
	let leases = 0, releases = 0, snapshots = 0;
	const query = {
		async observeSession(id, options) {
			calls.push({ id, options });
			acquire?.();
			leases++;
			return {
				source: "live", header: { id: "shared" }, cursor: events.length - 1, inheritedEventCount: 0, ...cut,
				get events() { snapshots++; return events; },
				data: {
					async readEvents(from, to) {
						reads.push([from, to]);
						return read ? read(from, to) : events.slice(from, to);
					},
				},
				[Symbol.dispose]() { releases++; dispose?.(); },
			};
		},
	};
	assert.strictEqual(await checkImageHistory(query, "shared", ref, signal, check), expected);
	assert.deepStrictEqual(calls, beforeQuery ? [] : [{ id: "shared", options: { projectionMode: "none", signal } }]);
	if (!beforeQuery) assert.strictEqual(calls[0].options.signal, signal);
	assert.deepStrictEqual(reads, ranges);
	assert.strictEqual(releases, leases);
	assert.strictEqual(snapshots, 0);
}

test("image history recognizes only declared content fields and completed assistant stream blocks", async t => {
	if (!await runtimeAvailable(t)) return;
	const block = { type: "image", attachment: journalImage };
	const content = [{ type: "text", text: "before" }, block];
	const message = { content };
	const stream = [{ type: "chunk", chunk: { type: "block-end", block } }];
	for (const [type, data] of [
		["user/message", { content: [{ ...block, offloaded: true }] }],
		["tool/ptc-dispatch", { content }],
		...["system/message", "developer/message", "tool/result", "team/message/queued", "assistant/message"].map(type => [type, { message }]),
		["agent/inbox/spliced", { inserted: [{ content: [] }, message] }],
		["compaction/summary", { summary: content }], ["compaction/summary", { rawOutput: content }],
		["assistant/message", { stream }], ["assistant/attempt", { stream }],
	]) await expectHistory(undefined, [{ seq: 0, type, data }]);
	const decoys = [
		["other/event", { content, message, stream }],
		["user/message", { message, metadata: block, content: [
			{ type: "text", text: JSON.stringify(block) }, { type: "file", attachment: journalImage },
			{ type: "tool-call", arguments: { content } }, { nested: block }, { type: "image", attachment: journalImage.attachmentId },
		] }],
		["tool/result", { content, message: { content: block } }],
		["assistant/attempt", { message, stream: [
			{ type: "chunk", chunk: { type: "block-start", block } },
			{ type: "other", chunk: { type: "block-end", block } },
			{ type: "chunk", chunk: { type: "block-end", content } },
		] }],
	];
	await expectHistory(403, decoys.map(([type, data], seq) => ({ seq, type, data })));
});

test("history compares full references, including optional fields, without digest deduplication", async t => {
	if (!await runtimeAvailable(t)) return;
	const reordered = { originalDimensions: { height: 480, width: 800 }, name: journalImage.name, ...plainImage };
	const renamed = { ...journalImage, name: "another.png" };
	await expectHistory(undefined, [imageEvent(renamed), imageEvent(reordered, 1)]);
	await expectHistory(undefined, [imageEvent(plainImage)], { ref: { ...plainImage } });
	for (const changed of [
		{ attachmentId: `sha256:${"c3".repeat(32)}` }, { mediaType: "image/jpeg" }, { bytes: 1782 },
		{ width: 161 }, { height: 97 }, { name: "" }, { name: null }, { name: "another.png" },
		{ originalDimensions: null }, { originalDimensions: { width: 801, height: 480 } },
		{ originalDimensions: { width: 800, height: 481 } }, { unrecognized: true },
	]) await expectHistory(403, [imageEvent({ ...journalImage, ...changed })]);
	for (const extra of [{ name: "" }, { originalDimensions: journalImage.originalDimensions }]) {
		const decorated = { ...plainImage, ...extra };
		await expectHistory(403, [imageEvent(decorated)], { ref: plainImage });
		await expectHistory(403, [imageEvent(plainImage)], { ref: decorated });
	}
});

test("image history reads the inherited prefix and stops at a match or the fixed journal cut", async t => {
	if (!await runtimeAvailable(t)) return;
	await expectHistory(403, []);
	const events = Array.from({ length: 259 }, (_, seq) => ({ seq, type: "user/message", data: { content: [] } }));
	events[128] = imageEvent(journalImage, 128);
	await expectHistory(undefined, events, { ranges: [[0, 128], [128, 256]] });
	await expectHistory(403, events, { cut: { cursor: 127 }, ranges: [[0, 128]] });
	await expectHistory(403, events, { cut: { source: "prepared", persistedEventCount: 128 }, ranges: [[0, 128]] });
	await expectHistory(403, events, { cut: { source: "prepared", persistedEventCount: 0 }, ranges: [] });
	await expectHistory(undefined, events, { cut: { source: "prepared", persistedEventCount: 129 }, ranges: [[0, 128], [128, 129]] });
	events[127] = imageEvent(journalImage, 127);
	await expectHistory(undefined, events, { ranges: [[0, 128]] });
	// Only the inherited row matches, not the fork's own suffix.
	await expectHistory(undefined, [imageEvent(), events[1]], { cut: { inheritedEventCount: 1 } });
	// The target has a different image. Neither another log nor an unjournaled object grants access.
	const staged = { ...plainImage, attachmentId: `sha256:${"4f".repeat(32)}` };
	await expectHistory(403, events, { ref: staged, ranges: [[0, 128], [128, 256], [256, 259]] });
});

test("an invalid observation cut or noncontiguous page cannot prove a reference", async t => {
	if (!await runtimeAvailable(t)) return;
	const invalid = [-1, -0, 0.5, "0", null, Number.MAX_SAFE_INTEGER + 1];
	for (const cut of [
		{ header: { id: "another-log" } }, { source: undefined }, { source: "prepared" },
		...[-2, -0, 0.5, "0", null, undefined, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1].map(cursor => ({ cursor })),
		...[...invalid, 2].map(persistedEventCount => ({ source: "prepared", persistedEventCount })),
		...[...invalid, 2].map(inheritedEventCount => ({ inheritedEventCount })),
	]) await expectHistory(503, [imageEvent()], { cut, ranges: [] });
	const first = imageEvent(), next = imageEvent(journalImage, 1);
	for (const page of [
		null, { 0: first, 1: next, length: 2 }, [first], [first, next, next], [first, ,], [first, null],
		[first, first], [next, first], [first, { seq: 2 }], [first, Object.create(next)], [first, {}],
		[{ ...first, seq: -0 }, next], [first, { seq: "1" }],
	]) await expectHistory(503, [first, next], { read: () => page });
});

test("image history rechecks authority on cancellation and failure, and releases every acquired lease", async t => {
	if (!await runtimeAvailable(t)) return;
	const events = [imageEvent()];
	const missing = () => { throw Object.assign(new Error("missing"), { code: "SESSION_QUERY_SESSION_NOT_FOUND" }); };
	const fail = () => { throw new Error("private storage detail"); };
	await expectHistory(403, events, { acquire: missing, ranges: [] });
	await expectHistory(503, events, { acquire: fail, ranges: [] });
	await expectHistory(503, events, { acquire() { throw new DOMException("interrupted", "AbortError"); }, ranges: [] });
	for (const failure of [missing, fail]) {
		await expectHistory(503, events, { read: failure });
		await expectHistory(503, events, { dispose: failure });
	}
	await expectHistory(503, events, { signal: AbortSignal.abort(), beforeQuery: true, ranges: [] });
	for (const status of [401, 403, 503]) {
		let denied;
		const check = () => denied;
		const revoke = () => { denied = status; };
		const revokeAndFail = () => { revoke(); fail(); };
		for (const operation of [revoke, revokeAndFail]) {
			denied = undefined;
			await expectHistory(status, events, { check, acquire: operation, ranges: [] });
			denied = undefined;
			await expectHistory(status, events, { check, read() { operation(); return events; } });
		}
		denied = undefined;
		await expectHistory(status, events, { check, dispose: revokeAndFail });
		await expectHistory(status, events, { check, beforeQuery: true, ranges: [] });
	}
	const acquiring = new AbortController();
	await expectHistory(503, events, { signal: acquiring.signal, acquire: () => acquiring.abort(), ranges: [] });
	const paging = new AbortController();
	await expectHistory(503, events, { signal: paging.signal, read() { paging.abort(); return events; } });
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
		const marked = await mark({ sessionId: "shared" });
		const answered = await answer({ agentId: "shared" });
		assert.ok(userId === "outsider" ? marked?.code === "session-not-readable" : marked === undefined);
		assert.ok(userId === "owner" ? answered === undefined : answered?.code === "session-not-writable");
		for (const args of [
			{}, { request: { agentId: "shared", sessionId: "shared" } }, { agentId: " ", sessionId: " " },
			{ agentId: 1, sessionId: 1 },
			{ agentId: "foreign", sessionId: "foreign", request: { agentId: "shared", sessionId: "shared" } },
		]) {
			assert.equal((await mark(args))?.code, "session-not-readable");
			assert.equal((await answer(args))?.code, "session-not-writable");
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

for (const workspaceReservation of [undefined, "picker"]) {
	test(`workspace reservation ${workspaceReservation ?? "headerless"} expires at exactly five minutes, never during dispatch`, async t => {
		if (!await runtimeAvailable(t)) return;
		const { access } = await accessFixture();
		t.mock.timers.enable({ apis: ["Date"] });
		const principal = { userId: "owner", roles: ["member"], workspaceReservation };
		const other = { ...principal, workspaceReservation: workspaceReservation ? undefined : "other" };
		access.beginWorkspaceCreation(principal, "group");
		t.mock.timers.tick(299999);
		access.cancelWorkspaceCreation(other);
		assert.equal(access.admitWorkspaceCreation(principal, "group"), false);
		assert.equal(access.admitWorkspaceCreation(principal), true);
		t.mock.timers.tick(300001);
		access.cancelWorkspaceCreation(principal);
		assert.throws(() => access.beginWorkspaceCreation(other, "group"), /in-progress/);
		access.failWorkspaceCreation(principal);
		access.beginWorkspaceCreation(principal, "group");
		t.mock.timers.tick(300000);
		assert.equal(access.admitWorkspaceCreation(principal), false);
		access.beginWorkspaceCreation(principal, "group");
		t.mock.timers.tick(300000);
		assert.equal(access.admitWorkspaceCreation(other, "group"), true);
	});
}

test("concurrent path resolution cannot overwrite or roll back another group's assignment", async t => {
	if (!await runtimeAvailable(t)) return;
	const { access, owner } = await mutationFixture();
	const reader = { userId: "reader", roles: ["member"] };
	access.setDirectoryResolver({ groupsOf: id => [{ groupId: id }] });
	const registry = access.workspaceRegistry();
	const deleted = [];
	registry.get = id => deleted.includes(id) ? undefined : { id };
	registry.delete = async id => { deleted.push(id); };
	const started = Promise.withResolvers(), finish = Promise.withResolvers();
	let puts = 0;
	access.workspaces.put = async (id, value) => {
		puts++;
		started.resolve();
		await finish.promise;
		access.workspaces.set(id, value);
	};
	assert.ok(access.admitWorkspaceCreation(owner, "owner"));
	assert.ok(access.admitWorkspaceCreation(reader, "reader"));
	const first = access.completeWorkspaceCreation(owner, "w", false);
	await started.promise;
	const conflict = assert.rejects(access.completeWorkspaceCreation(reader, "w", true), /workspace-group-conflict/);
	finish.resolve();
	await Promise.all([first, conflict]);
	assert.equal(access.workspaces.get("w").groupId, "owner");
	assert.equal(puts, 1);
	assert.deepEqual(deleted, []);
	access.workspaces.put = async () => { throw new Error("unavailable"); };
	assert.ok(access.admitWorkspaceCreation(reader, "reader"));
	await assert.rejects(access.completeWorkspaceCreation(reader, "new", true), /unavailable/);
	assert.deepEqual(deleted, ["new"]);
	assert.ok(access.admitWorkspaceCreation(owner, "owner"));
	await assert.rejects(access.completeWorkspaceCreation(owner, "new", false), /workspace-not-found/);
});

test("workspace dispatch failure releases only the admitted request", async t => {
	if (!await runtimeAvailable(t)) return;
	const { Context } = await import("@deepseek-ai/cordis");
	const { Readable } = await import("node:stream");
	const { apply } = await import(PLUGIN);
	const ctx = new Context();
	let route, releases = 0, rejection, active, revoke;
	const principal = { userId: "owner", roles: ["member"] };
	ctx.provide("webServer", { register(r) { route = r; return () => {}; } });
	ctx.provide("auth", {
		resolveToken: async () => principal, streamPrincipalReader: () => () => principal,
		withPrincipal: (caller, fn) => { if (!rejection) active = caller; return fn(); },
		onSessionsRevoked: () => () => {}, authorizeRpc: async () => {
			if (revoke) ctx.connection.disposePeerFor("owner");
			return rejection;
		},
	});
	ctx.provide("authDirectory", {});
	ctx.provide("typertGateway", { invoke() { throw new Error("registry offline"); } });
	ctx.provide("sessionAccess", {
		canCreateWorkspace: () => true,
		currentWorkspaceCreation: () => ({ caller: active, state: "dispatching", scopeId: "group" }),
		failWorkspaceCreation(caller) { if (caller === active) releases++; },
	});
	await ctx.plugin(apply, { trustedHosts: [] });
	async function create() {
		const req = Object.assign(Readable.from([Buffer.from("{}")]), {
			method: "POST", url: "/api/workspace/create", socket: { remoteAddress: "127.0.0.1" }, headers: { ...LOOPBACK, cookie: "dsh_session=test" },
		});
		let status;
		await route.handler(req, { on() {}, writeHead(code) { status = code; }, write() { return true; }, end() {} });
		return status;
	}
	rejection = { code: "workspace-read-only", message: "not admitted" };
	assert.equal(await create(), 403);
	assert.equal(releases, 0);
	rejection = undefined;
	assert.equal(await create(), 200); // Correlated native failure.
	assert.equal(releases, 1);
	revoke = true;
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
	ctx.auth.streamPrincipalReader = () => () => ({ userId: "owner" });
	ctx.provide("authDirectory", {});
	ctx.provide("sessionAccess", {
		prepareCreation: () => Object.freeze({ ownerId: "owner", visibility: "personal-private" }),
		async commitOwnership() { started.resolve(); await finish.promise; },
		canWrite: () => true,
	});
	ctx.provide("typertGateway", { async invoke() {
		if (++count === 2) throw new Error("creation failed");
		return { sessionId: "shared-id" };
	} });
	await ctx.plugin(apply, { trustedHosts: [] });
	async function create() {
		const args = { request: { sessionId: "shared-id", workspaceId: "w" } };
		const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ payload: { args } }))]), {
			method: "POST", url: "/api/session/create", socket: { remoteAddress: "127.0.0.1" }, headers: { ...LOOPBACK, cookie: "dsh_session=test" },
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
