// test/smoke.test.mjs
import { test } from "node:test";
import assert from "node:assert";
import { EventEmitter, once } from "node:events";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { createServer } from "node:http";

async function carrierModule(t) {
	try {
		import.meta.resolve("@deepseek-ai/cordis");
	} catch (error) {
		if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
		t.skip("no installed dsh runtime resolvable from this checkout (expected outside a dsh profile)");
		return void 0;
	}
	return import("../lib/host/connection-enterprise.js");
}

test("carrier args unwrapping: payload.args (rc.1 wire format)", async (t) => {
	const mod = await carrierModule(t);
	if (mod === void 0) return;
	// The runtime client sends {type, rpcId, method, payload:{args:{...}}};
	// authorization, ledger, and gateway dispatch must all read payload.args.
	const body = { type: "client-request", rpcId: "r1", method: "session/create", payload: { args: { request: { workspaceId: "w1" } } } };
	assert.deepStrictEqual(mod.businessArgsOf(body), { request: { workspaceId: "w1" } });
});

test("carrier args unwrapping: direct business object fallback", async (t) => {
	const mod = await carrierModule(t);
	if (mod === void 0) return;
	// A caller that sends the business object directly must still work.
	assert.deepStrictEqual(mod.businessArgsOf({ limit: 10 }), { limit: 10 });
});

test("carrier args unwrapping: conflicting outer field cannot split-brick dispatch", async (t) => {
	const mod = await carrierModule(t);
	if (mod === void 0) return;
	// An outer sessionId must NOT override the args the gateway dispatches.
	const body = { type: "client-request", rpcId: "r1", method: "session/fork", sessionId: "victim", payload: { args: { request: { sessionId: "mine" } } } };
	assert.deepStrictEqual(mod.businessArgsOf(body), { request: { sessionId: "mine" } });
});

test("peer principal carries kind owner", () => {
	const principal = { userId: "u1", username: "admin", displayName: "Admin", roles: ["admin"], permissions: ["*"] };
	const peerPrincipal = { kind: "owner", ...principal };
	assert.strictEqual(peerPrincipal.kind, "owner");
	assert.strictEqual(peerPrincipal.userId, "u1");
	assert.deepStrictEqual(peerPrincipal.roles, ["admin"]);
});

test("all host modules load against the installed runtime", async (t) => {
	// The plugin resolves @deepseek-ai/* peers by walking up from lib/ to the
	// runtime tree (dsh symlinks this package under ~/.dsh/profiles/node_modules).
	// Without that installation there is nothing to resolve against: skip loudly
	// instead of failing, so the suite stays meaningful in a bare checkout.
	// Only a resolution failure counts as "absent runtime" — import and
	// evaluation failures (broken package, missing transitive dep) must fail.
	let runtimeResolvable = true;
	try {
		await import.meta.resolve("@deepseek-ai/cordis");
	} catch (error) {
		if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
		runtimeResolvable = false;
		t.skip("no installed dsh runtime resolvable from this checkout (expected outside a dsh profile)");
	}
	if (!runtimeResolvable) return;
	const modules = [
		"../lib/host/connection-enterprise.js",
		"../lib/host/auth-local.js",
		"../lib/host/session-access.js",
		"../lib/host/api-enterprise-remotes.js",
		"../lib/host/ui-enterprise.js",
		"../lib/core/auth.js",
		"../lib/core/session-access.js",
	];
	for (const m of modules) {
		const mod = await import(m);
		assert.ok(mod, `${m} should load`);
	}
});

test("client bundle loads and registers 4 modules", async () => {
	globalThis.window = globalThis;
	const loaded = [];
	globalThis.__ModuleLoader__ = { load: (def) => { loaded.push(def.id); (globalThis.__loaded ||= new Map()).set(def.id, def); } };
	await import("../lib/client.js");
	assert.deepStrictEqual(loaded, [
		"@duiba/dsh-client-connection-enterprise",
		"@duiba/dsh-api-enterprise-remotes",
		"@duiba/dsh-client-ui-enterprise",
		"@duiba/dsh-web-enterprise",
	]);
});

async function connectionHandle() {
	globalThis.window = globalThis;
	// Reuse the module map from the prior test in the same process; the bundle
	// is already registered.
	globalThis.__ModuleLoader__ = { load: (def) => { (globalThis.__loaded ||= new Map()).set(def.id, def); } };
	if (globalThis.__loaded === void 0 || globalThis.__loaded.size === 0) await import("../lib/client.js");

	const ctx = Object.assign(new EventEmitter(), {
		provided: new Map(),
		provide(key, value) { this.provided.set(key, value); },
		get(key) { return this.provided.get(key); },
		effect(fn) { return fn(); },
	});
	const mod = globalThis.__loaded.get("@duiba/dsh-client-connection-enterprise").factory(() => ({}));
	mod.apply(ctx);
	return ctx.get("connection");
}

test("disabled content search keeps the query in the browser", async t => {
	const handle = await connectionHandle();
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("search reached the network"));
	await assert.rejects(handle.rpc.call("/api", "session/search", { args: { request: { query: "private" } } }),
		/content search is disabled/);
	assert.equal(network.mock.callCount(), 0);
});

test("connection handle satisfies the runtime contract", async () => {
	const handle = await connectionHandle();
	assert.strictEqual(handle.interactions, "none", "no location → interactions none (test env has no location)");
	assert.strictEqual(typeof handle.generation?.getSnapshot, "function");
	assert.strictEqual(typeof handle.state?.getSnapshot, "function");
	assert.strictEqual(typeof handle.rpc?.call, "function");
	assert.strictEqual(typeof handle.openWebSocket, "function");
	assert.strictEqual(typeof handle.registerGenerationSource, "function");
	assert.strictEqual(typeof handle.reconnect, "function");
	assert.strictEqual(typeof handle.start, "function");

	// start() without a registered source must throw (stock semantics).
	assert.throws(() => handle.start({}), /no generation source is registered/);

	// Generation-source lifecycle.
	let sourceCalled = false;
	const source = (signal, ready) => {
		sourceCalled = true;
		ready({ home: "/tmp" });
		// Stay pending until abort: the stock controller treats a source end as
		// a lost connection and reconnects with backoff. A pending source keeps
		// the generation alive until the test stops the loop.
		return new Promise((resolve) => {
			signal.addEventListener("abort", () => resolve(), { once: true });
		});
	};
	const unregister = handle.registerGenerationSource(source);
	assert.throws(() => handle.registerGenerationSource(() => {}), /already registered/);

	let connectedHost = null;
	const loop = handle.start({ onConnected: (host) => { connectedHost = host; }, onStateChange: () => {} });
	await new Promise((r) => setTimeout(r, 100));
	assert.ok(sourceCalled, "generation source must be invoked by start()");
	assert.deepStrictEqual(connectedHost, { home: "/tmp" });
	assert.ok(handle.generation.getSnapshot() !== void 0, "generation snapshot must be published on connect");
	loop.stop();
	unregister();
});

// Exercise the shipped plugins in an isolated document. Drive the public
// connection and slot callbacks, never the controller's internal state.
const bundle = new Script(readFileSync(new URL("../lib/client.js", import.meta.url), "utf8"));
const turn = () => new Promise(resolve => setImmediate(resolve));
const guest = () => Response.json({ authenticated: false });

async function browserClient(t, { channel = true, admin = false, failBoot } = {}) {
	const modules = new Map(), slots = new Map(), effects = [];
	const requests = [], navigation = [], notifications = [], access = [];
	const events = new EventEmitter(), channels = new Set();
	const window = Object.assign(new EventTarget(), {
		__ModuleLoader__: { load: def => modules.set(def.id, def) },
		navigator: { onLine: true },
	});
	const document = Object.assign(new EventTarget(), {
		baseURI: "http://localhost/", visibilityState: "visible",
		// CSS for the test document is already present.
		querySelector: () => ({}),
	});
	const principal = { userId: "a", username: "one", roles: [admin ? "admin" : "member"], permissions: ["p"] };
	const f = {
		events, window, document, requests, navigation, notifications, access, principal, slots,
		groups: admin ? [] : ["first"],
		audit: admin ? "d".repeat(64) : undefined,
		session: () => Response.json({ authenticated: true, principal }, {
			headers: f.audit ? { "X-DSH-Audit-Scopes": f.audit } : {},
		}),
		scopes: () => ({ ok: true, value: f.groups.map(scopeId => ({ scopeId, label: scopeId, readOnly: false })) }),
		check: () => ({ ok: true, value: { writable: true } }),
		message(data) { for (const listener of channels) listener.onmessage?.({ data }); },
		dispose() {
			for (const dispose of effects.splice(0).reverse()) dispose();
			events.removeAllListeners();
		},
	};
	t.after(f.dispose);
	class Channel {
		constructor(name) { this.name = name; channels.add(this); }
		postMessage(data) { notifications.push([this.name, data]); }
		close() { channels.delete(this); }
	}
	bundle.runInNewContext({
		window, document, URL, AbortController, AbortSignal, setTimeout, clearTimeout,
		BroadcastChannel: channel ? Channel : undefined,
		__DSH_DIRECTORY_PICKER_BACKEND__: { kind: "browse" },
		location: { hostname: "localhost", reload: () => navigation.push("reload"), replace: path => navigation.push(path) },
		WebSocket: class extends EventTarget {
			end(code) { this.dispatchEvent(Object.assign(new Event("close"), { code })); }
		},
		fetch(path, options) {
			requests.push({ path, options });
			return path === "/api/auth/session" ? f.session() : f.logout();
		},
	});
	const blocks = new EventEmitter();
	const ctx = Object.assign(events, {
		effect(fn) { effects.push(fn()); },
		provide(key, value) { this[key] = value; },
		loader: {
			entries: () => [{ id: "picker", options: { name: "@deepseek-ai/dsh-host-directory-picker-auto" } }],
			remove(id) { f.removed = id; },
		},
		sessions: { list: {
			getSnapshot: () => ({ byId: { retained: { id: "retained", retainedBy: { mainView: 1 } } } }),
			subscribe(listener) { events.on("selection", listener); return () => events.off("selection", listener); },
		} },
		conversation: { blocks: {
			storeFor: () => ({
				getSnapshot: () => f.block,
				subscribe(listener) { blocks.on("change", listener); return () => blocks.off("change", listener); },
			}),
			set(_id, block) {
				if (f.block?.reason === block?.reason) return;
				f.block = block;
				blocks.emit("change");
			},
		} },
		remote: {
			authAdmin: { changeOwnPassword: () => f.password() },
			sessionAccessRemote: {
				workspaceCreationScopes() { access.push("scopes"); return f.scopes(); },
				sessionAccess(id) { access.push(id); return f.check(); },
			},
		},
		slots: {
			inject(_name, fn) { return fn(); },
			register(spec) {
				slots.set(spec.name, spec);
				return () => slots.delete(spec.name);
			},
		},
		inject(_keys, mount) {
			const remove = [];
			mount({ slots: { ...this.slots, inject: (name, fn) => remove.push(this.slots.inject(name, fn)) } });
			return { dispose() { for (const off of remove) off(); } };
		},
	});
	const plugin = name => modules.get(`@duiba/dsh-client-${name}-enterprise`).factory(() => ({}));
	plugin("connection").apply(ctx);
	f.handle = ctx.connection;
	let boot;
	const { session, scopes } = f;
	if (failBoot) f[failBoot] = () => { throw new Error("offline"); };
	plugin("ui").apply({ inject(_keys, mount) { boot = mount(ctx); } });
	await boot;
	Object.assign(f, { session, scopes });
	f.settings = slots.get("settings.section").inject();
	f.state = f.settings.hooks.identity.getSnapshot;
	f.pickers = () => [...slots.keys()].filter(name => name.endsWith(".directoryFlow"));
	if (failBoot) return f;
	assert.equal(f.state().status, "authenticated");
	assert.deepEqual(access, ["scopes", "retained"]);
	assert.equal(f.block, undefined);
	return f;
}

test("owned mux closes recheck a valid login; grants and reconnects reconcile exactly once", async t => {
	const f = await browserClient(t, { channel: false });
	const { handle, events, requests, access, navigation } = f;
	const attempts = new EventEmitter();
	const signals = [];
	events.on("enterprise/session-check", () => signals.push("check"));
	events.on("enterprise/scopes-changed", () => signals.push("recover"));
	let socket;
	const unregister = handle.registerGenerationSource((signal, ready) => {
		const ended = Promise.withResolvers();
		signal.addEventListener("abort", () => ended.resolve(), { once: true });
		attempts.emit("start", { ready, end: ended.resolve });
		return ended.promise;
	});
	// Gateway opens the first socket before Connection starts its owner.
	const open = () => handle.openWebSocket("/api/remote.mux");
	socket = open();
	const first = once(attempts, "start");
	const loop = handle.start({
		onConnected(host) {
			if (host.stop) loop.stop();
			attempts.emit("connected");
		},
		onReconnectRequested() { socket = open(); },
	}, { backoffBaseMs: 0 });
	t.after(unregister);
	const next = async attempt => {
		const start = once(attempts, "start");
		attempt.end();
		return (await start)[0];
	};
	const connect = async (attempt, stop = false) => {
		const connected = once(attempts, "connected");
		attempt.ready({ stop });
		await connected;
		await turn();
	};
	const [initial] = await first;
	await connect(initial);
	assert.deepEqual(signals, []);
	assert.equal(requests.length, 1);
	socket.end(1001);
	assert.ok(f.block);
	assert.deepEqual(f.pickers(), []);
	await turn();
	assert.deepEqual(signals, ["check"]);
	assert.equal(requests.length, 2);
	assert.equal(f.state().status, "authenticated");
	assert.deepEqual(navigation, []);
	const second = await next(initial);
	assert.ok(f.block, "starting a socket is not proof of access");
	await connect(second);
	assert.deepEqual(access, ["scopes", "retained", "scopes", "retained"]);
	assert.deepEqual(signals, ["check", "recover"]);
	assert.equal(f.block, undefined);
	const old = socket;
	socket = open();
	old.end(4003);
	f.groups.push("added");
	socket.end(4002);
	const third = await next(second);
	await connect(third);
	assert.deepEqual(signals, ["check", "recover", "check", "recover"]);
	assert.equal(f.pickers().length, 3);
	for (const name of f.pickers()) assert.deepEqual(f.slots.get(name).inject().scopes.map(row => row.scopeId), f.groups);
	const retired = socket;
	const fourth = await next(third);
	await connect(fourth, true);
	socket.end(4003);
	retired.end(4003);
	assert.deepEqual(signals, ["check", "recover", "check", "recover", "check"]);
	assert.deepEqual(navigation, []);
	assert.equal(handle.generation.getSnapshot(), undefined);
});

test("an unowned early grant reconciles on first readiness without losing the picker update", async t => {
	const f = await browserClient(t);
	f.groups.push("late");
	f.handle.openWebSocket("/api/remote.mux").end(4002);
	const unregister = f.handle.registerGenerationSource((signal, ready) => {
		ready({});
		return once(signal, "abort");
	});
	t.after(unregister);
	const recovered = once(f.events, "enterprise/scopes-changed");
	f.handle.start({ onConnected() {} });
	await recovered;
	await turn();
	assert.deepEqual(f.access, ["scopes", "retained", "scopes", "retained"]);
	for (const name of f.pickers()) assert.deepEqual(f.slots.get(name).inject().scopes.map(row => row.scopeId), f.groups);
});

test("failed boot removes the stock picker and recovery without a scope baseline purges retained rows", async t => {
	for (const failBoot of ["session", "scopes"]) {
		const f = await browserClient(t, { failBoot });
		assert.equal(f.removed, "picker");
		assert.equal(f.state().status, "unavailable");
		assert.deepEqual(f.pickers(), []);
		assert.ok(f.block);
		f.groups = [];
		f.events.emit("enterprise/scopes-changed");
		await turn();
		assert.deepEqual(f.navigation, ["reload"]);
	}
});

test("failed attempts before first readiness are not recoveries; a live 4003 purges once", async t => {
	const f = await browserClient(t);
	const { handle, events, navigation } = f;
	let first = true, socket, recoveries = 0;
	events.on("enterprise/scopes-changed", () => recoveries++);
	const unregister = handle.registerGenerationSource((signal, ready) => {
		if (first) {
			first = false;
			throw new Error("failed handshake");
		}
		socket = handle.openWebSocket("/api/remote.mux");
		ready({});
		return once(signal, "abort");
	});
	t.after(unregister);
	const ready = once(events, "ready");
	handle.start({ onConnected() { events.emit("ready"); } }, { backoffBaseMs: 0 });
	await ready;
	assert.equal(f.requests.length, 2, "a failed opening without close still triggers a probe");
	assert.equal(recoveries, 0);
	const stale = Promise.withResolvers();
	f.session = () => stale.promise;
	const probe = f.settings.loadIdentity();
	socket.end(4003);
	handle.openWebSocket("/api/remote.mux").end(4003);
	stale.resolve(guest());
	await probe;
	assert.deepEqual(navigation, ["reload"]);
});

test("identity validates session JSON, single-flights, and remembers the account through outages", async t => {
	const f = await browserClient(t);
	const { settings, requests, navigation, state, principal } = f;
	const stale = Promise.withResolvers();
	f.session = () => stale.promise;
	const probe = settings.loadIdentity();
	assert.equal(settings.loadIdentity(), probe);
	assert.equal(requests.length, 2);
	const { path, options } = requests.at(-1);
	assert.equal(path, "/api/auth/session");
	assert.equal(options.method, "GET");
	assert.equal(options.mode, "same-origin");
	assert.equal(options.credentials, "same-origin");
	assert.equal(options.redirect, "error");
	assert.equal(options.cache, "no-store");
	for (const response of [
		new Response("not JSON", { headers: { "content-type": "application/json" } }),
		new Response('{"authenticated":false}'),
		Response.json({ authenticated: false }, { status: 503 }),
		Response.json({ authenticated: false, principal }),
		Response.json({ authenticated: true }),
		...[{ userId: " " }, { username: "" }, { roles: [0] }, { permissions: {} }].map(patch =>
			Response.json({ authenticated: true, principal: { ...principal, ...patch } })),
	]) {
		f.session = () => response;
		await settings.retryIdentity();
		assert.equal(state().status, "unavailable");
		assert.equal(state().principal, undefined);
		assert.ok(f.block);
		assert.deepEqual(f.pickers(), []);
	}
	assert.ok(options.signal.aborted);
	stale.resolve(guest());
	await probe;
	assert.deepEqual(navigation, []);
	f.session = () => Response.json({ authenticated: true, principal: { ...principal, userId: "different" } });
	await settings.retryIdentity();
	assert.deepEqual(navigation, ["/"]);
	assert.notEqual(state().principal?.userId, "different");
});

test("socket probes coalesce without trusting stale sign-out; retry restores the retained composer", async t => {
	const f = await browserClient(t);
	const { events, settings, access, requests, navigation } = f;
	const old = Promise.withResolvers();
	const session = f.session;
	f.session = () => old.promise;
	events.emit("enterprise/session-check", true);
	events.emit("enterprise/session-check", true);
	events.emit("enterprise/session-check", true);
	assert.equal(requests.length, 2);
	f.session = session;
	old.resolve(guest());
	await turn();
	assert.equal(requests.length, 3);
	assert.ok(f.block);
	assert.deepEqual(navigation, []);
	const stale = Promise.withResolvers();
	f.check = () => stale.promise;
	events.emit("enterprise/scopes-changed");
	await turn();
	assert.deepEqual(access, ["scopes", "retained", "scopes", "retained"]);
	events.emit("enterprise/session-check", true);
	stale.resolve({ ok: true, value: { writable: true } });
	await turn();
	assert.ok(f.block, "a retired writable result cannot release the composer");
	const scopes = f.scopes;
	f.scopes = () => ({ ok: false });
	events.emit("enterprise/scopes-changed");
	await turn();
	assert.equal(f.state().status, "unavailable");
	assert.deepEqual(f.pickers(), []);
	assert.ok(f.block);
	f.scopes = scopes;
	f.check = () => { throw new Error("offline"); };
	await settings.retryIdentity();
	assert.equal(f.state().status, "unavailable");
	assert.deepEqual(f.pickers(), []);
	assert.ok(f.block);
	f.check = () => ({ ok: true, value: { writable: false } });
	await settings.retryIdentity();
	assert.equal(f.state().status, "authenticated");
	assert.match(f.block.reason, /只读/);
	assert.equal(f.pickers().length, 3);
	const delayed = Promise.withResolvers();
	f.scopes = () => delayed.promise;
	events.emit("enterprise/scopes-changed");
	await turn();
	events.emit("enterprise/session-check", true);
	delayed.resolve({ ok: true, value: [] });
	await turn();
	assert.deepEqual(navigation, []);
	assert.deepEqual(f.pickers(), []);
	f.scopes = scopes;
	f.groups = ["replaced"];
	events.emit("enterprise/scopes-changed");
	await turn();
	assert.deepEqual(navigation, ["reload"]);
});

test("identity purges lost permissions and roles as sets, and never treats a missing admin digest as empty", async t => {
	for (const field of ["permissions", "roles"]) {
		const f = await browserClient(t);
		f.principal[field].unshift("new");
		await f.settings.loadIdentity();
		f.principal[field].reverse();
		await f.settings.loadIdentity();
		assert.deepEqual(f.navigation, []);
		f.principal[field] = ["other"];
		await f.settings.loadIdentity();
		assert.deepEqual(f.navigation, ["reload"]);
	}
	const f = await browserClient(t, { admin: true });
	f.audit = undefined;
	f.events.emit("enterprise/scopes-changed");
	await turn();
	assert.equal(f.state().status, "unavailable");
	assert.deepEqual(f.navigation, []);
	f.audit = "a".repeat(64);
	await f.settings.retryIdentity();
	assert.deepEqual(f.navigation, ["reload"]);
});

test("logout rejects false successes, suspends other probes and drains a lost response", async t => {
	const f = await browserClient(t);
	const { requests, settings, navigation, notifications } = f;
	for (const response of [Response.json({ authenticated: false, extra: true }), Response.json({ authenticated: false }, { status: 503 })]) {
		f.logout = () => response;
		await assert.rejects(settings.signOut());
		assert.deepEqual(navigation, []);
		assert.deepEqual(notifications, []);
	}
	const pending = Promise.withResolvers();
	f.logout = () => pending.promise;
	const attempt = settings.signOut();
	const { path, options } = requests.at(-1);
	assert.equal(path, "/api/auth/logout");
	assert.equal(options.method, "POST");
	assert.equal(options.mode, "same-origin");
	assert.equal(options.cache, "no-store");
	assert.equal(options.redirect, "error");
	assert.equal(options.credentials, "same-origin");
	await assert.rejects(settings.signOut());
	f.message("changed");
	f.events.emit("enterprise/session-check", true);
	assert.equal(requests.length, 4);
	f.session = guest;
	pending.reject(new Error("connection lost"));
	await assert.rejects(attempt);
	await turn();
	assert.equal(requests.length, 5);
	assert.deepEqual(navigation, ["/login"]);
	assert.deepEqual(notifications, []);
});

test("revocation defers to a pending logout and purges immediately if logout fails", async t => {
	for (const ok of [true, false]) {
		const f = await browserClient(t);
		const reply = Promise.withResolvers();
		f.logout = () => reply.promise;
		const leave = f.settings.signOut();
		f.handle.openWebSocket("/api/remote.mux").end(4003);
		assert.deepEqual(f.navigation, []);
		reply.resolve(ok ? guest() : Response.error());
		if (ok) await leave;
		else await assert.rejects(leave);
		assert.deepEqual(f.navigation, [ok ? "/login" : "reload"]);
	}
});

test("confirmed logout and password change notify peers; only the latter waits for explicit login", async t => {
	const f = await browserClient(t);
	const stale = Promise.withResolvers();
	f.session = () => stale.promise;
	const probe = f.settings.loadIdentity();
	f.logout = guest;
	await f.settings.signOut();
	assert.ok(f.requests[1].options.signal.aborted);
	stale.resolve(guest());
	await probe;
	assert.deepEqual(f.navigation, ["/login"]);
	assert.deepEqual(f.notifications, [["dsh-enterprise-auth", "changed"]]);
	const peer = await browserClient(t);
	const change = () => peer.settings.api.changeOwnPassword("old", "new");
	peer.password = () => ({ ok: false });
	assert.equal((await change()).ok, false);
	await peer.settings.loadIdentity();
	assert.equal(peer.requests.length, 2);
	const result = Promise.withResolvers();
	peer.password = () => result.promise;
	const saved = change();
	peer.handle.openWebSocket("/api/remote.mux").end(4003);
	peer.events.emit("enterprise/session-check", true);
	peer.message("changed");
	result.resolve({ ok: true });
	await saved;
	peer.window.dispatchEvent(new Event("online"));
	assert.equal(peer.requests.length, 2);
	assert.equal(peer.state().status, "password-changed");
	assert.deepEqual(peer.notifications, [["dsh-enterprise-auth", "changed"]]);
	assert.deepEqual(peer.navigation, []);
	peer.settings.redirectToLogin();
	peer.settings.redirectToLogin();
	assert.deepEqual(peer.navigation, ["/login"]);
});

test("cross-tab notifications are only invalidations; browser fallback and disposal fence pending probes", async t => {
	const f = await browserClient(t);
	f.message("forged");
	assert.equal(f.requests.length, 1);
	f.message("changed");
	await turn();
	assert.equal(f.requests.length, 2);
	assert.equal(f.state().status, "authenticated");
	assert.deepEqual(f.navigation, []);
	const fallback = await browserClient(t, { channel: false });
	const { window, document, requests } = fallback;
	document.visibilityState = "hidden";
	document.dispatchEvent(new Event("visibilitychange"));
	window.dispatchEvent(new Event("pageshow"));
	assert.equal(requests.length, 1);
	document.visibilityState = "visible";
	document.dispatchEvent(new Event("visibilitychange"));
	window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
	assert.ok(requests[1].options.signal.aborted);
	const late = Promise.withResolvers();
	fallback.session = () => late.promise;
	window.dispatchEvent(new Event("online"));
	assert.ok(requests[2].options.signal.aborted);
	fallback.dispose();
	assert.ok(requests[3].options.signal.aborted);
	late.resolve(guest());
	window.dispatchEvent(new Event("online"));
	document.dispatchEvent(new Event("visibilitychange"));
	await turn();
	assert.equal(requests.length, 4);
	assert.deepEqual(fallback.navigation, []);
});

test("browser RPC preserves correlated rc.1 configuration errors and rejects invalid responses", async () => {
	const { rpc } = await connectionHandle();
	const location = Object.getOwnPropertyDescriptor(globalThis, "location");
	const conflict = {
		code: "settings/conflict", message: "Settings changed. Please try again.",
		details: { ns: "ui-settings-general", expected: 2, actual: 1 },
	};
	const args = {
		ns: conflict.details.ns, expectedRevision: 2,
		ops: [{ op: "set", path: ["welcomeNoticeVersion"], value: "2026-09-28.1" }],
	};
	let error = conflict, wrongId = false;
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		const { rpcId } = JSON.parse(body);
		res.setHeader("content-type", "application/json");
		res.end(JSON.stringify({ type: "server-response", rpcId: wrongId ? "unrelated" : rpcId, result: { ok: false, error } }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		globalThis.location = { origin: `http://127.0.0.1:${server.address().port}` };
		const mutate = () => rpc.call("/api", "settings/mutate", { args });
		assert.deepStrictEqual(await mutate(), { ok: false, error: conflict });
		error = { ...conflict, details: { ...conflict.details, actual: "1" } };
		await assert.rejects(mutate, err => Array.isArray(err.issues));
		error = conflict;
		wrongId = true;
		await assert.rejects(mutate, /rpcId mismatch/);
		wrongId = false;
		error = { code: "gateway/bad-request", message: "Invalid request.", details: {} };
		assert.deepStrictEqual(await rpc.call("/api", "credentials/describe", { args: { refs: ["invalid name"] } }), { ok: false, error });
		error = { code: "gateway/internal", message: "Request refused.", details: {} };
		assert.deepStrictEqual(await rpc.call("/api", "models/catalog", { args: {} }), { ok: false, error });
	} finally {
		if (location) Object.defineProperty(globalThis, "location", location);
		else delete globalThis.location;
		await new Promise(resolve => server.close(resolve));
	}
});

test("enterprise icons are exported by the rc.1 browser primitives", async (t) => {
	if (!await carrierModule(t)) return;
	const dist = readFileSync(new URL(import.meta.resolve("@deepseek-ai/dsh-client-ui-primitives/client")), "utf8");
	const icons = ["IconCheckOutlineRegular", "IconChecklistOutlineRegular", "IconCloseOutlineRegular",
		"IconDataOutlineRegular", "IconEditOutlineRegular", "IconFolderCloseRegular",
		"IconLinkOutlineRegular", "IconPlusOutlineRegular", "IconRefreshOutlineRegular",
		"IconTrashOutlineRegular", "IconUserOutlineRegular"];
	for (const name of icons) {
		assert.ok(dist.includes(`exports.${name}=`), `${name} missing from UI primitives`);
	}
});

test("client bundle carries no stale icon suffix names", async () => {
	// Runtime-independent: guards against regenerating the merged bundle with
	// obsolete 16/14-suffix DK icon names.
	const bundle = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
	assert.ok(!/Icon[A-Za-z]+1[46]\b/.test(bundle), "stale icon suffix names remain in lib/client.js");
});

test("cordis.patch.yml trustedHosts is unquoted", async () => {
	const patch = readFileSync(new URL("../cordis.patch.yml", import.meta.url), "utf8");
	assert.ok(patch.includes("trustedHosts: !!js ctx.webStartup.trustedHosts"), "trustedHosts must be unquoted !!js");
	assert.ok(!patch.includes('!!js "ctx.webStartup.trustedHosts"'), "quoted !!js must not remain");
});
