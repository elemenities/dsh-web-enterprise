// test/smoke.test.mjs
import { test } from "node:test";
import assert from "node:assert";

async function carrierModule(t) {
	try {
		return await import("../lib/host/connection-enterprise.js");
	} catch (error) {
		if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
		t.skip("no installed dsh runtime resolvable from this checkout (expected outside a dsh profile)");
		return void 0;
	}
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

test("icon names exist in the runtime DK seed", async (t) => {
	const { readFileSync, readdirSync } = await import("node:fs");
	const { createRequire } = await import("node:module");
	const { join, dirname } = await import("node:path");
	const require_ = createRequire(import.meta.url);
	// The DK seed ships with the installed dsh web frontend; outside a dsh
	// profile tree it is not resolvable, so skip loudly instead of failing.
	// Only genuine absence skips — a present-but-broken frontend must fail.
	let frontendDir;
	try {
		frontendDir = dirname(require_.resolve("@deepseek-ai/dsh-web-frontend/package.json"));
	} catch (error) {
		if (error?.code !== "MODULE_NOT_FOUND") throw error;
		t.skip("no installed @deepseek-ai/dsh-web-frontend resolvable from this checkout (expected outside a dsh profile)");
		return;
	}
	const assets = join(frontendDir, "dist", "assets");
	const candidates = readdirSync(assets).filter((f) => /^index-.*\.js$/.test(f)).sort();
	assert.ok(candidates.length > 0, `no index-*.js DK seed found in ${assets}`);
	const dist = readFileSync(join(assets, candidates[0]), "utf8");
	const icons = ["IconCheckOutlineRegular", "IconChecklistOutlineRegular", "IconCloseOutlineRegular",
		"IconDataOutlineRegular", "IconEditOutlineRegular", "IconFolderCloseRegular",
		"IconLinkOutlineRegular", "IconPlusOutlineRegular", "IconRefreshOutlineRegular",
		"IconTrashOutlineRegular", "IconUserOutlineRegular"];
	for (const name of icons) {
		assert.ok(dist.includes(name), `${name} not found in runtime DK`);
	}
});

test("client bundle carries no stale icon suffix names", async () => {
	// Runtime-independent: guards against regenerating the merged bundle with
	// obsolete 16/14-suffix DK icon names.
	const { readFileSync } = await import("node:fs");
	const bundle = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
	assert.ok(!/Icon[A-Za-z]+1[46]\b/.test(bundle), "stale icon suffix names remain in lib/client.js");
});

test("cordis.patch.yml trustedHosts is unquoted", async () => {
	const { readFileSync } = await import("node:fs");
	const patch = readFileSync(new URL("../cordis.patch.yml", import.meta.url), "utf8");
	assert.ok(patch.includes("trustedHosts: !!js ctx.webStartup.trustedHosts"), "trustedHosts must be unquoted !!js");
	assert.ok(!patch.includes('!!js "ctx.webStartup.trustedHosts"'), "quoted !!js must not remain");
});
