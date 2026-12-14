// test/auth-smoke.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { Readable } from "node:stream";

const scryptAsync = promisify(scrypt);

test("scrypt password hashing round-trips", async () => {
	const password = "test-password-123";
	const salt = randomBytes(16);
	const hash = await scryptAsync(password, salt, 64);
	const verify = await scryptAsync(password, salt, 64);
	assert.ok(timingSafeEqual(hash, verify));
});

test("scrypt rejects wrong password", async () => {
	const salt = randomBytes(16);
	const hash = await scryptAsync("correct", salt, 64);
	const verify = await scryptAsync("wrong", salt, 64);
	assert.ok(!timingSafeEqual(hash, verify));
});

test("session token format", () => {
	const token = randomBytes(32).toString("hex");
	assert.strictEqual(token.length, 64);
	assert.match(token, /^[a-f0-9]+$/);
});

let runtime = true;
try { import.meta.resolve("@deepseek-ai/cordis"); } catch (error) {
	if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
	runtime = false;
}
const isolated = { skip: runtime ? false : "requires the isolated rc.1 runtime" };
const password = "synthetic-bootstrap-marker";
const loopback = { remoteAddress: "127.0.0.1" };
const remote = { remoteAddress: "192.0.2.1" };
const tls = { ...remote, encrypted: true };

function domain() {
	let global = { seeded: false };
	const tables = new Map();
	for (const name of ["users", "roles", "groups", "login_sessions"]) {
		const table = new Map();
		table.put = async (id, row) => table.set(id, row);
		table.update = async (id, change) => {
			const row = change(table.get(id));
			table.set(id, row);
			return row;
		};
		tables.set(name, table);
	}
	return { global: { get: () => global, set: async value => { global = value; } }, table: name => tables.get(name), close() {} };
}

async function mount(t, bootstrapAdminPassword, storage = domain()) {
	const { Context } = await import("@deepseek-ai/cordis");
	const { apply } = await import("../lib/host/auth-local.js");
	const ctx = new Context();
	const routes = new Map(), logs = [];
	ctx.provide("storageDomain", { open: async () => storage });
	const mounted = Promise.withResolvers();
	ctx.provide("webServer", { register(route) {
		routes.set(route.path, route);
		if (routes.has("/login") && routes.has("/api/auth")) mounted.resolve();
		return () => routes.delete(route.path);
	} });
	ctx.logger.exporter({ levels: { default: 3 }, export: ({ args }) => logs.push(args.join(" ")) });
	const fiber = ctx.plugin(apply, { bootstrapAdminPassword, sessionIdleSeconds: 60, sessionAbsoluteSeconds: 120 });
	t.after(() => fiber.dispose());
	await mounted.promise;
	const auth = ctx.get("auth");
	await auth.whenReady();
	async function request(operation, socket, headers = {}, secret = password) {
		const body = operation === "login" ? [Buffer.from(JSON.stringify({ username: "admin", password: secret }))] : [];
		const req = Object.assign(Readable.from(body), { url: `/api/auth/${operation}`, method: operation === "session" ? "GET" : "POST",
			socket, headers: { host: "127.0.0.1:3080", "content-type": "application/json", ...headers } });
		const res = {
			headers: new Headers(), setHeader(name, value) { this.headers.set(name, value); },
			writeHead(status, fields) {
				this.status = status;
				for (const [key, value] of Object.entries(fields)) this.headers.set(key, value);
			},
			end(payload) { this.body = JSON.parse(payload); },
		};
		await routes.get("/api/auth").handler(req, res);
		return res;
	}
	return { auth, request, logs, fiber };
}

test("a fresh or failed bootstrap cannot log a secret or admit an account", isolated, async t => {
	for (const secret of [undefined, "", "        ", "short", password]) {
		const storage = domain();
		if (secret === password) storage.global.set = async () => { throw new Error(password); };
		const { auth, logs, request } = await mount(t, secret, storage);
		const response = await request("login", loopback);
		assert.equal(response.status, 503);
		assert.equal(response.headers.has("set-cookie"), false);
		assert.equal(storage.global.get().seeded, false);
		if (secret !== password) assert.equal(auth.users.size, 0);
		assert.ok(logs.some(line => line.includes("bootstrap unavailable")));
		assert.ok(!JSON.stringify([logs, response.body]).includes(password));
	}
});

test("restart without bootstrap preserves the seeded login, hash, groups and role assignments", isolated, async t => {
	const storage = domain();
	const { auth, fiber, logs } = await mount(t, password, storage);
	const member = await auth.createUser("member1", "Member One", "member-password-1", ["member"]);
	const group = await auth.createGroup("team", member.userId);
	const hash = auth.users.get(member.userId).passwordHash;
	assert.match(hash, /^scrypt\$/);
	assert.ok(!logs.join(" ").includes(password));
	await fiber.dispose();
	const next = await mount(t, undefined, storage);
	assert.equal(next.auth.users.get(member.userId).passwordHash, hash);
	assert.deepEqual(next.auth.users.get(member.userId).roles, ["member"]);
	assert.deepEqual(next.auth.listGroupsOf(member.userId).map(row => row.groupId), [group.groupId]);
	assert.equal((await next.request("login", loopback)).status, 200);
	assert.equal((await next.auth.login("member1", "wrong", "local")).ok, false);
	assert.equal((await next.auth.login("member1", "member-password-1", "local")).ok, true);
});

test("TLS and loopback issue and expire cookies consistently; logout revokes the old login", isolated, async t => {
	const { request } = await mount(t, password);
	for (const socket of [loopback, tls]) {
		const suffix = socket.encrypted ? "; Secure" : "";
		const response = await request("login", socket);
		assert.equal(response.status, 200);
		const issued = response.headers.get("set-cookie");
		const cookie = issued.split(";")[0];
		assert.match(cookie, /^dsh_session=[A-Za-z0-9_-]{43}$/);
		assert.equal(issued, `${cookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=60${suffix}`);
		assert.equal((await request("session", socket, { cookie })).body.authenticated, true);
		const logout = await request("logout", socket, { cookie });
		assert.equal(logout.headers.get("set-cookie"), `dsh_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${suffix}`);
		assert.equal((await request("session", socket, { cookie })).body.authenticated, false);
	}
});

test("auth refuses nonlocal plaintext, proxy hints, cross-site origins and unknown sockets before token reads", isolated, async t => {
	const { auth, request } = await mount(t, password);
	const lookup = t.mock.method(auth, "resolveToken");
	for (const [socket, headers] of [[remote, {}], [remote, { host: "localhost" }], [undefined, {}],
		[loopback, { host: "untrusted.invalid" }], [loopback, { "sec-fetch-site": "cross-site" }],
		[loopback, { origin: "https://127.0.0.1:3080" }], [tls, { origin: "https://untrusted.invalid" }],
		...["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"].map(key => [loopback, { [key]: "https" }])]) {
		for (const op of ["login", "session", "logout"]) {
			const res = await request(op, socket, { ...headers, cookie: "dsh_session=untrusted" });
			assert.equal(res.status, 403);
			assert.equal(res.headers.has("set-cookie"), false);
		}
	}
	assert.equal(lookup.mock.callCount(), 0);
});

test("a delayed self-change cannot overwrite an admin reset or survive disablement", isolated, async t => {
	for (const action of ["reset", "disable"]) {
		const storage = domain();
		const { auth } = await mount(t, password, storage);
		const { userId } = await auth.createUser("member1", "Member", "first-password", ["member"]);
		const users = storage.table("users");
		const update = users.update;
		const reached = Promise.withResolvers(), release = Promise.withResolvers();
		users.update = async (id, change) => {
			users.update = update;
			reached.resolve();
			await release.promise;
			return update(id, change);
		};
		const pending = auth.changeOwnPassword("first-password", "stale-password", userId);
		await reached.promise;
		if (action === "reset") await auth.setUserPassword(userId, "admin-reset", "admin");
		else await auth.updateUser(userId, { disabled: true }, "admin");
		release.resolve();
		await assert.rejects(pending, { code: "invalid-credentials" });
		if (action === "disable") await auth.updateUser(userId, { disabled: false }, "admin");
		assert.equal((await auth.login("member1", "stale-password", "local")).ok, false);
		const expected = action === "reset" ? "admin-reset" : "first-password";
		assert.equal((await auth.login("member1", expected, "local")).ok, true);
	}
});

test("distinct logins expire independently; password rotation and disable revoke all tabs", isolated, async t => {
	const { auth } = await mount(t, password);
	const member = await auth.createUser("member1", "Member One", "first-password", ["member"]);
	const login = async secret => (await auth.login("member1", secret, "local")).token;
	const first = await login("first-password"), second = await login("first-password");
	assert.notEqual(first, second);
	const hash = createHash("sha256").update(first).digest("hex");
	auth.authSessions.get(hash).expiresAt = new Date(0).toISOString();
	assert.equal(await auth.resolveToken(first), undefined);
	assert.equal((await auth.resolveToken(second)).userId, member.userId);
	const third = await login("first-password");
	await auth.changeOwnPassword("first-password", "second-password", member.userId);
	for (const token of [second, third]) assert.equal(await auth.resolveToken(token), undefined);
	assert.equal(await login("first-password"), undefined);
	const next = await login("second-password");
	assert.ok(next);
	await auth.updateUser(member.userId, { disabled: true }, "admin");
	assert.equal(await auth.resolveToken(next), undefined);
	assert.equal(await login("second-password"), undefined);
});
