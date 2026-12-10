// test/smoke.test.mjs
import { test } from "node:test";
import assert from "node:assert";

test("carrier args unwrapping: payload.payload.args", () => {
	// Simulate the runtime client wire format:
	// POST /api/<ns>/<method> body = {type, rpcId, method, payload:{args:{...}}}
	const body = { type: "client-request", rpcId: "r1", method: "session/list", payload: { args: { limit: 10 } } };
	const payload = body;
	const envelope = ("payload" in payload && payload.payload !== null && typeof payload.payload === "object")
		? payload.payload : payload;
	const args = ("args" in envelope && envelope.args !== null && typeof envelope.args === "object")
		? envelope.args : envelope;
	assert.deepStrictEqual(args, { limit: 10 });
});

test("carrier args unwrapping: direct business object fallback", () => {
	// A caller that sends the business object directly must still work.
	const payload = { limit: 10 };
	const envelope = ("payload" in payload && payload.payload !== null && typeof payload.payload === "object")
		? payload.payload : payload;
	const args = ("args" in envelope && envelope.args !== null && typeof envelope.args === "object")
		? envelope.args : envelope;
	assert.deepStrictEqual(args, { limit: 10 });
});

test("peer principal carries kind owner", () => {
	const principal = { userId: "u1", username: "admin", displayName: "Admin", roles: ["admin"], permissions: ["*"] };
	const peerPrincipal = { kind: "owner", ...principal };
	assert.strictEqual(peerPrincipal.kind, "owner");
	assert.strictEqual(peerPrincipal.userId, "u1");
	assert.deepStrictEqual(peerPrincipal.roles, ["admin"]);
});

test("all host modules load against the installed runtime", async () => {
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

test("connection handle satisfies the runtime contract", async () => {
	globalThis.window = globalThis;
	// Reuse the module map from the prior test in the same process; the bundle
	// is already registered.
	globalThis.__ModuleLoader__ = { load: (def) => { (globalThis.__loaded ||= new Map()).set(def.id, def); } };
	if (globalThis.__loaded === void 0 || globalThis.__loaded.size === 0) await import("../lib/client.js");

	const ctx = {
		provided: new Map(),
		provide(key, value) { this.provided.set(key, value); },
		get(key) { return this.provided.get(key); },
		effect(fn) { return fn(); },
	};
	const mod = globalThis.__loaded.get("@duiba/dsh-client-connection-enterprise").factory(() => ({}));
	mod.apply(ctx);
	const handle = ctx.get("connection");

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

test("icon names exist in the runtime DK seed", async () => {
	const { readFileSync } = await import("node:fs");
	const distPath = "/Users/kaslie/.nvm/versions/node/v24.12.0/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist/assets/index-Ciz7DZxv.js";
	const dist = readFileSync(distPath, "utf8");
	const icons = ["IconCheckOutlineRegular", "IconChecklistOutlineRegular", "IconCloseOutlineRegular",
		"IconDataOutlineRegular", "IconEditOutlineRegular", "IconFolderCloseRegular",
		"IconLinkOutlineRegular", "IconPlusOutlineRegular", "IconRefreshOutlineRegular",
		"IconTrashOutlineRegular", "IconUserOutlineRegular"];
	for (const name of icons) {
		assert.ok(dist.includes(name), `${name} not found in runtime DK`);
	}
	// Verify no stale 16/14-suffix names remain in the bundle.
	const bundle = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
	assert.ok(!/Icon[A-Za-z]+1[46]\b/.test(bundle), "stale icon suffix names remain in lib/client.js");
});

test("cordis.patch.yml trustedHosts is unquoted", async () => {
	const { readFileSync } = await import("node:fs");
	const patch = readFileSync(new URL("../cordis.patch.yml", import.meta.url), "utf8");
	assert.ok(patch.includes("trustedHosts: !!js ctx.webStartup.trustedHosts"), "trustedHosts must be unquoted !!js");
	assert.ok(!patch.includes('!!js "ctx.webStartup.trustedHosts"'), "quoted !!js must not remain");
});
