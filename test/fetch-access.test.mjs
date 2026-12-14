import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { test } from "node:test";
import { Context, symbols } from "@deepseek-ai/cordis";
import { RemoteError } from "@deepseek-ai/dsh-typert-protocol";
import { AuthService, currentPrincipal, withPrincipal } from "../lib/core/auth.js";
import { apply } from "../lib/host/connection-enterprise.js";
import { EnterpriseSessionAccessService } from "../lib/host/session-access.js";
import { targets, invalidTargets } from "./unary-targets.mjs";

const binary = "/api/session/uploadFileBinary";
const markdown = "/api/session.markdown";
const zip = "/api/session.export";
const encoded = "/api/fileUploads/upload";
const target = "?sessionId=shared";
const operations = [[binary, ["POST"]], [markdown, ["GET", "HEAD"]], [zip, ["GET", "HEAD"]]];
const host = "127.0.0.1:3080";
const trustedHost = "app.internal:3080";
const attachment = { "content-type": "application/zip", "content-disposition": "attachment; filename=secret.zip" };
const receipt = { receiptId: "secret-receipt", file: { bytes: 1 } };
const args = { agentId: "shared", request: { data: "YQ==", name: "a.txt" } };
const envelope = { type: "client-request", method: "fileUploads/upload", rpcId: "upload-1", payload: { args } };

function gate() {
	const started = Promise.withResolvers(), finish = Promise.withResolvers();
	return {
		pause() { started.resolve(); return finish.promise; },
		started: started.promise, release: finish.resolve,
	};
}

// The registered /api handler needs the Node response's close/drain semantics.
// Keep the bytes actually written, including any illegal HEAD body.
class Reply extends EventEmitter {
	chunks = [];
	destroyed = false;
	writableEnded = false;
	writeHead(status, headers) {
		assert.equal(this.status, undefined, "headers already sent");
		this.status = status;
		this.headers = new Headers(headers);
	}
	write(chunk) {
		assert.equal(this.destroyed || this.writableEnded, false);
		this.chunks.push(Buffer.from(chunk));
		return true;
	}
	end(chunk) {
		if (chunk !== undefined) this.write(chunk);
		this.writableEnded = true;
	}
	destroy() {
		this.destroyed = true;
		this.emit("close");
	}
}

async function fixture(t, trustedHosts = [], sessionAccess) {
	const ctx = new Context();
	const owner = { userId: "owner", roles: ["member"] };
	const accounts = new Map([["owner", owner], ["reader", { userId: "reader", roles: ["member"] }],
		["admin", { userId: "admin", roles: ["admin"] }]]);
	const grants = new Map([["shared", "owner"], ["admin-home", "admin"]]);
	const calls = { resolve: [], policy: [], native: [], gateway: [], matches: [], lookups: [] };
	const auth = new AuthService(new Context());
	auth.registerPolicy((endpoint, args, principal) => { calls.policy.push({ endpoint, args, principal }); return true; });
	const providers = {
		auth: {
			async resolveToken(token) { calls.resolve.push(token); return accounts.get(token); },
			streamPrincipalReader: token => () => accounts.get(token),
			withPrincipal,
			onSessionsRevoked: listener => auth.onSessionsRevoked(listener),
			authorizeRpc: (endpoint, args) => auth.authorizeRpc(endpoint, args),
			get rpcPolicyGeneration() { return auth.rpcPolicyGeneration; },
		},
		authDirectory: { listGroupsOf: () => [] },
		sessionAccess: sessionAccess ?? { canWrite: (principal, id) => grants.get(id) === principal.userId },
		typertGateway: { invoke(invocation) { calls.gateway.push(invocation); return receipt; } },
	};
	let route;
	ctx.provide("webServer", { register(value) { route = value; return () => { route = undefined; }; } });
	const release = {};
	for (const [key, provider] of Object.entries(providers)) release[key] = ctx.provide(key, provider);
	const carrier = ctx.plugin(apply, { trustedHosts, maxRequestBodyBytes: 1024 });
	await carrier;
	t.after(() => carrier.dispose());
	const connection = ctx.get("connection");
	function admit(token) {
		const principal = accounts.get(token);
		return connection.peerForPrincipal(principal, connection.generationOf(principal.userId));
	}
	const peer = admit("owner");
	const shared = connection.createSharedFetchHandler("/api");
	function register(path, methods, handler = () => new Response("secret-native")) {
		return connection.fetch.register({ path, methods, requestBody: "buffered", fetch(request) {
			calls.native.push({ request, principal: currentPrincipal() });
			return handler(request);
		} });
	}
	function request(url, method, options) {
		const { body, headers, peer: admitted, signal } = { peer, ...options };
		return { url, method, body, peer: admitted, signal, headers: { host, cookie: "dsh_session=owner", ...headers } };
	}
	async function mounted(url, method, options) {
		const { headers, body, peer } = request(url, method, options);
		const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), {
			url, method, headers, socket: { remoteAddress: options?.remoteAddress ?? "127.0.0.1", encrypted: headers.host === trustedHost },
		});
		const reply = options?.reply ?? new Reply();
		await route.handler(req, reply, peer);
		if (reply.destroyed) return;
		assert.ok(reply.writableEnded, "HTTP response must terminate");
		return new Response(reply.chunks.length ? Buffer.concat(reply.chunks) : null, { status: reply.status, headers: reply.headers });
	}
	function direct(url, method, options) {
		const { headers, body, peer, signal } = request(url, method, options);
		return shared.fetch(new Request(`http://${host}${url}`, { headers, method, body, signal }), peer);
	}
	function upload(payload = envelope, options = {}) {
		return mounted(options.url ?? encoded, options.method ?? "POST", {
			body: JSON.stringify(payload), ...options, headers: { "content-type": "application/json", ...options.headers },
		});
	}
	function watchRoutes() {
		const service = connection[symbols.original] ?? connection;
		const lookup = service.fetchRoute;
		t.mock.method(service, "fetchRoute", function (path) {
			calls.lookups.push(path);
			return lookup.call(this, path);
		});
		t.after(connection.rpc.intercept("/api", endpoint => {
			calls.matches.push(endpoint);
			return true;
		}, () => assert.fail("unexpected interceptor dispatch")));
	}
	async function replace(key) {
		await release[key]();
		ctx.provide(key, { ...providers[key] });
	}
	return { ctx, connection, register, accounts, grants, auth, providers, release, calls, admit, peer, mounted, direct, upload,
		watchRoutes, replace };
}

const codes = { 400: "bad-request", 401: "unauthenticated", 403: "forbidden", 404: "not-found",
	415: "unsupported-media-type", 500: "internal", 503: "unavailable" };
async function refused(response, status, method = "POST", code = codes[status], expectedMessage) {
	assert.equal(response.status, status);
	assert.equal(response.headers.get("cache-control"), "private, no-store");
	for (const key of ["content-disposition", "location", "x-native"]) assert.equal(response.headers.get(key), null);
	assert.doesNotMatch(response.headers.get("content-type") ?? "", /zip|markdown/);
	if (method === "HEAD") return assert.equal(response.body, null);
	const body = await response.json();
	if (code === "forbidden") expectedMessage ??= "Request refused.";
	assert.deepEqual(body, { code, message: expectedMessage ?? body.message });
	assert.ok(body.message);
	assert.doesNotMatch(body.message, /secret|shared|receipt|stack/i);
}

function noRouting(calls) {
	assert.deepEqual(calls.lookups, []);
	assert.deepEqual(calls.matches, []);
	assert.deepEqual(calls.native, []);
}

function noDispatch(calls) {
	noRouting(calls);
	assert.deepEqual(calls.policy, []);
	assert.deepEqual(calls.gateway, []);
}

const describe = "settings/describe", credentials = "credentials/describe", catalog = "models/catalog";
const mutate = "settings/mutate", notice = "ui-settings-general", version = "2026-09-28.1";
const displays = ["agentPresets/list", "permissionPresets/catalog", "llm/listProviders", "llm/listConfigurableProviders", "web/listProviders"];
const reviewed = [describe, credentials, catalog, mutate, ...displays];
const noticeOp = { op: "set", path: ["welcomeNoticeVersion"], value: version };
const noticeArgs = { ns: notice, ops: [noticeOp], expectedRevision: 7 };
const settingsWire = (method, args) => ({ type: "client-request", rpcId: "m9", method, payload: { args } });

const pluginFamilies = Object.entries({
	pluginManager: ["listBundles", "listPlugins", "listVersionExemptions", "registries", "inspect", "listVersions",
		"readBundleDetail", "waitForInstall", "setVersionExemption", "setPluginEnabled", "setBundleEnabled",
		"installBundle", "updateBundle", "removeBundle", "cancelInstall"],
	pluginInventory: ["list"],
	pluginRegistryProbe: ["fastest"],
	actionCards: ["act"],
	pluginRecommendations: ["describe"],
});
const referenceFamilies = Object.entries({
	sessionReferenceResolver: ["candidates"],
	fileReferences: ["list"],
});
const boundRefusals = ["workspace/archiveAllSessions", "workspace/initializeDefault", "agentPresets/read",
	"deviceHub/list", "deviceHub/requestLogout", "llm/discoverModels"];
const hostFamilies = [...pluginFamilies, ...referenceFamilies, ...Object.entries({
	officeKit: ["generation", "render"],
	subagents: ["prompt", "interruptByUser", "selectModelByUser"],
	job: ["list", "kill"],
	dynamicCordisRunner: ["stopFromPanel", "undefineFromPanel", "getClientCode", "reportClientGuardFailure",
		"reportRenderFailure", "resolveInspectQuery", "runHostHalf", "settleUserRun", "resolveRequestRun", "invoke", "syncInspectManifest"],
	deepseekChatImport: ["limits"],
	schedule: ["catalog", "history", "create", "edit", "run", "deleteInactive", "deliveryLimits", "list", "view"],
	account: ["getState", "getProfile", "getBalance", "hasRunningAccountTasks", "startSignIn", "cancelSignIn", "signOut",
		"getNotifications", "getNotificationContent", "reportNotificationEvent"],
	connectorAccounts: ["start", "cancel"],
	mcpManager: ["probe", "restart"],
	messageFeedback: ["list", "put", "delete"],
	sessionFeedback: ["record"],
})];
const hostRpcs = [...boundRefusals, ...hostFamilies.flatMap(([ns, methods]) => methods.map(method => `${ns}/${method}`))];
const referenceRpcs = referenceFamilies.map(([ns, [method]]) => `${ns}/${method}`);
const hostSiblings = [...hostFamilies.map(([ns, [method]]) => `${ns}Other/${method}`), ...boundRefusals.map(id => `${id}Other`),
	"deviceHub/reportBrowserDetails", "deviceHub/reportRecognition"];

test("host endpoints refuse every web account before Fetch, RPC policy or interceptors", async t => {
	const f = await fixture(t, [trustedHost]);
	f.watchRoutes();
	const endpoints = [
		"terminal/environment", "terminal/shells", "terminal/list", "terminal/create", "terminal/rename",
		"terminal/handBack", "terminal/close", "terminal/unknown", "terminal/", "terminal/nested/verb",
		"workspaceFiles/read", "workspaceFiles/readBytes", "workspaceFiles/stat", "workspaceFiles/list",
		"workspaceFiles/search", "workspaceFiles/unknown",
		"desktopFiles/canOpen", "desktopFiles/applications", "desktopFiles/open", "desktopFiles/unknown",
		"session/openWorkspacePath", "settings/openSettingsDocument", "settings/openSettingsDocumentOther",
		"settings/update", "settings/replace", "credentials/set", "credentials/unset", "models/initializeDefaultModel",
		...hostRpcs,
		...["settings", "credentials", "models", ...hostFamilies.map(([ns]) => ns)]
			.flatMap(ns => [`${ns}/`, `${ns}/unknown`, `${ns}/nested/verb`]),
	];
	const blocked = (response, verb) => refused(response, 403, verb);
	const verbs = ["GET", "HEAD", "POST"];
	for (const endpoint of ["settings/update", "credentials/set", "models/initializeDefaultModel", ...reviewed, ...boundRefusals]) {
		f.register(`/api/${endpoint}`, verbs);
	}
	const sharedCarriers = ["/api", "/other"].map(channel => {
		const shared = f.connection.createSharedFetchHandler(channel);
		const send = (path, method, { headers, body, peer }) =>
			shared.fetch(new Request(`http://${headers.host}${path}`, { headers, method, body }), peer);
		return [channel, send];
	});
	const carriers = [...sharedCarriers, ["/api", f.mounted]];
	const wire = (method, args) => JSON.stringify({ ...envelope, method, payload: { args } });
	for (const id of ["owner", "reader", "admin"]) {
		const request = { sessionId: id === "admin" ? "admin-home" : "shared" };
		const body = wire("session/list", { request });
		const card = { agentId: request.sessionId, cardId: `card-${id}` };
		const cardBodies = ["enable", "approve", "create", "restore", "undo", "cancel", "dismiss", "unknown", undefined]
			.flatMap(verb => [
				wire("actionCards/act", { ...card, verb }),
				JSON.stringify({ agentId: "foreign", cardId: "other", verb, payload: { slot: "sidebar" } }),
			]);
		for (const authority of [host, trustedHost]) {
			const options = { peer: f.admit(id), headers: { host: authority, cookie: `dsh_session=${id}` } };
			for (const [channel, send] of carriers) {
				for (const endpoint of endpoints) {
					const path = `${channel}/${endpoint}`;
					await blocked(await send(path, "POST", { ...options, body }));
					await blocked(await send(`${path}?method=session/search&sessionId=foreign`, "POST", { ...options, body }));
				}
				for (const endpoint of hostRpcs) {
					const path = `${channel}/${endpoint}`;
					for (const verb of ["GET", "HEAD", "PUT", "DELETE"]) await blocked(await send(path, verb, options), verb);
					await blocked(await send(path, "POST", { ...options, body: "{" }));
					if (referenceRpcs.includes(endpoint)) {
						const conflict = wire("session/list", { agentId: request.sessionId, query: "" });
						await blocked(await send(`${path}?method=session/search&agentId=foreign&query=m11-synthetic`, "POST",
							{ ...options, body: conflict }));
						for (const query of ["", "m11-synthetic"]) {
							const args = { agentId: request.sessionId, query };
							for (const body of [JSON.stringify(args), wire(endpoint, args)]) {
								await blocked(await send(path, "POST", { ...options, body }));
							}
						}
						continue;
					}
					const args = endpoint === "pluginManager/listBundles" ? { options: {} } :
						endpoint === "pluginRecommendations/describe" ? card : {};
					for (const body of endpoint === "actionCards/act" ? cardBodies : [JSON.stringify(args), wire(endpoint, args)]) {
						await blocked(await send(path, "POST", { ...options, body }));
					}
				}
				for (const endpoint of reviewed) {
					const path = `${channel}/${endpoint}`;
					for (const verb of ["GET", "HEAD", "PUT", "DELETE"]) await blocked(await send(path, verb, options), verb);
					const args = endpoint === mutate ? noticeArgs : endpoint === credentials ? { refs: [] } : {};
					const post = { ...options, body: JSON.stringify(settingsWire(endpoint, args)) };
					for (const query of ["?", "?method=settings/describe"]) await blocked(await send(path + query, "POST", post));
					if (send !== f.mounted) await blocked(await send(path, "POST", post));
				}
				await blocked(await send(`${channel}/terminal/list`, "POST", { ...options, body: "{" }));
				await blocked(await send(`${channel}/desktopFiles/open`, "HEAD", options), "HEAD");
			}
		}
	}
	for (const [channel, send] of sharedCarriers) {
		for (const endpoint of ["terminal/list", ...hostRpcs]) {
			await blocked(await send(`${channel}/${endpoint}`, "GET", { headers: { host } }), "GET");
		}
		for (const endpoint of referenceRpcs) {
			const body = wire(endpoint, { agentId: "shared", query: "" });
			await blocked(await send(`${channel}/${endpoint}`, "POST", { headers: { host }, body }));
		}
		for (const endpoint of [...reviewed, "settings/update", "credentials/set", "models/initializeDefaultModel"]) {
			const body = JSON.stringify(settingsWire(endpoint, endpoint === mutate ? noticeArgs : {}));
			await blocked(await send(`${channel}/${endpoint}`, "POST", {
				headers: { host, cookie: "dsh_session=owner" }, body, peer: f.peer,
			}));
		}
	}

	// A registered but unreviewed Fetch operation would also refuse, but only after resolving the login.
	for (const [ns, [method]] of [["terminal", ["list"]], ...hostFamilies]) {
		const path = `/api/${ns}/${method}`;
		f.register(path, verbs);
		for (const send of [f.direct, f.mounted]) {
			for (const verb of verbs) await blocked(await send(path, verb), verb);
		}
	}
	noDispatch(f.calls);
	assert.deepEqual(f.calls.resolve, []);

	for (const endpoint of ["terminalOther/list", ...hostSiblings]) {
		const path = `/api/${endpoint}`;
		assert.equal((await f.direct(path, "POST")).status, 404);
		assert.deepEqual(f.calls.lookups.splice(0), [path]);
		assert.deepEqual(f.calls.matches, []);
	}
	noDispatch(f.calls);
});

test("mounted picker needs a loopback peer and authority; unreviewed siblings never dispatch", async t => {
	const f = await fixture(t, [trustedHost]);
	const picker = ["directoryPicker/pick", "directoryPicker/list", "directoryPicker/createDirectory"];
	const args = { request: { sessionId: "shared" } };
	const post = (endpoint, host, method = "terminal/list") => f.mounted(`/api/${endpoint}`, "POST", {
		headers: { host }, body: JSON.stringify({ ...envelope, method, payload: { args } }),
	});
	for (const endpoint of picker) {
		const response = await post(endpoint, trustedHost);
		assert.equal(response.status, 403);
		assert.equal(await response.text(), "forbidden");
		const remote = await f.mounted(`/api/${endpoint}`, "POST", {
			remoteAddress: "192.0.2.1", headers: { host, "x-forwarded-for": "127.0.0.1" }, body: "{}",
		});
		assert.equal(remote.status, 403);
	}
	noDispatch(f.calls);
	assert.deepEqual(f.calls.resolve, []);

	async function allowed(endpoint, authority, method) {
		const response = await post(endpoint, authority, method);
		assert.equal(response.status, 200);
		assert.deepEqual((await response.json()).result, { ok: true, value: receipt });
		assert.deepEqual(f.calls.policy.shift(), { endpoint, args, principal: f.accounts.get("owner") });
		const invocation = f.calls.gateway.shift();
		assert.equal(`${invocation.namespace}/${invocation.method}`, endpoint);
		assert.deepEqual(invocation.args, args);
		assert.equal(invocation.peer, f.peer);
	}
	for (const endpoint of picker) await allowed(endpoint, host);
	for (const endpoint of ["terminalOther/list", "settingsOther/openSettingsDocument", ...hostSiblings,
		"session/observeSession", "session/search", "authAdmin/future", "sessionAccessRemote/future"]) {
		await refused(await post(endpoint, trustedHost, "session/list"), 403);
	}
	noDispatch(f.calls);
});

test("history, status, question and administration calls recheck authority after policy and gateway waits", async t => {
	for (const [endpoint, args] of [
		["session/events", { request: { address: { kind: "session", sessionId: "shared" } } }],
		["session/page", { request: { address: { kind: "subagent", parentSessionId: "shared", childSessionId: "child", mode: "unknown" } } }],
		["session/wait", { request: { sessionId: "shared" } }],
		["sessionStatus/mark", { sessionId: "shared" }],
		["userQuestions/answer", { agentId: "shared", callId: "pending", answer: "yes" }],
		["authAdmin/users", {}],
	]) {
		for (const phase of ["policy", "success", "error", "provider"]) {
			const f = await fixture(t);
			const barrier = gate();
			f.providers.sessionAccess.canRead = (principal, id) => f.grants.get(id) === principal.userId;
			f.providers.sessionAccess.shareView = id => f.grants.get(id);
			if (phase === "policy") f.auth.registerPolicy(barrier.pause);
			f.providers.typertGateway.invoke = async call => {
				f.calls.gateway.push(call);
				await barrier.pause();
				if (phase === "error") throw new Error("secret");
				return receipt;
			};
			const pending = f.mounted(`/api/${endpoint}`, "POST", { body: JSON.stringify(settingsWire(endpoint, args)) });
			await barrier.started;
			if (phase === "provider") await f.replace("authDirectory");
			else if (endpoint === "authAdmin/users") f.accounts.set("owner", { userId: "owner", roles: [] });
			else if (endpoint === "session/page") f.grants.set("child", "other");
			else f.grants.delete("shared");
			barrier.release();
			await refused(await pending, phase === "provider" ? 503 : 403);
			assert.equal(f.calls.gateway.length, phase === "policy" ? 0 : 1);
		}
	}
});

test("session list projects current rows only; no native paging metadata or malformed envelope escapes", async t => {
	const f = await fixture(t);
	const access = f.providers.sessionAccess;
	access.prepareWorkspaceList = async () => {};
	access.canRead = (_, id) => id === "shared";
	access.filterRows = (p, rows) => rows.filter(row => access.canRead(p, row.sessionId));
	const list = () => f.mounted("/api/session/list", "POST", { body: JSON.stringify(settingsWire("session/list", {})) });
	const row = { sessionId: "shared" };
	f.providers.typertGateway.invoke = () => ({ items: [row, { sessionId: "foreign" }], hasMore: true, total: 12 });
	assert.deepEqual((await (await list()).json()).result.value, { items: [row] });
	f.providers.typertGateway.invoke = () => ({ secret: "malformed" });
	await refused(await list(), 503);
});

test("mounted dynamic inventory preserves readable rows in order and rechecks membership", async t => {
	const f = await fixture(t);
	const endpoint = "dynamicCordisRunner/inventory";
	const readable = { owner: new Set(["mine", "shared"]), reader: new Set(["shared", "theirs"]) };
	f.providers.sessionAccess.canRead = (principal, id) => readable[principal.userId].has(id);
	const rows = frozen([
		{ pluginId: "first", agentId: "mine", packages: [] },
		{ pluginId: "second", agentId: "shared", packages: [] },
		{ pluginId: "third", agentId: "theirs", packages: [] },
	]);
	f.providers.typertGateway.invoke = invocation => {
		f.calls.gateway.push(invocation);
		return rows;
	};

	async function inventory(user, rpcId, expected) {
		const peer = f.admit(user);
		const response = await f.mounted(`/api/${endpoint}`, "POST", {
			peer, headers: { cookie: `dsh_session=${user}`, "content-type": "application/json" },
			body: JSON.stringify({ type: "client-request", method: endpoint, rpcId, payload: { args: {} } }),
		});
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { type: "server-response", rpcId, result: { ok: true, value: expected } });
		assert.deepEqual(f.calls.policy.splice(0), [{ endpoint, args: {}, principal: f.accounts.get(user) }]);
		assert.equal(f.calls.gateway.length, 1);
		const invocation = f.calls.gateway.shift();
		assert.equal(invocation.namespace, "dynamicCordisRunner");
		assert.equal(invocation.method, "inventory");
		assert.deepEqual(invocation.args, {});
		assert.equal(invocation.peer, peer);
	}
	await inventory("owner", "inventory-1", [rows[0], rows[1]]);
	await inventory("reader", "inventory-2", [rows[1], rows[2]]);
	readable.reader.delete("shared");
	await inventory("reader", "inventory-3", [rows[2]]);
});

// These are already redacted native outputs. The web projection must not edit
// them, even when a different Peer has acknowledged the same notice.
function frozen(value) {
	if (value && typeof value === "object") {
		for (const item of Object.values(value)) frozen(item);
		Object.freeze(value);
	}
	return value;
}

const otherRow = frozen({ ns: "fixture", revision: 4, value: { label: "visible" }, secrets: [{ path: ["token"], set: true }] });
const webRow = { ns: notice, revision: 7, schema: { type: "object" }, secrets: [],
	value: { locale: "en" }, base: { locale: "zh" }, user: { locale: "en" } };
const acknowledgedRow = { ...webRow, value: { ...webRow.value, welcomeNoticeVersion: version } };
const nativeRow = frozen({ ...acknowledgedRow, base: { ...webRow.base, welcomeNoticeVersion: "old" },
	user: { ...webRow.user, welcomeNoticeVersion: version } });
const nativeDescription = frozen({ writable: true, hasDocument: true, namespaces: [otherRow, nativeRow], path: "secret-path" });
const webDescription = (row = webRow) => ({ writable: false, hasDocument: false, namespaces: [otherRow, row] });
const nativeCredentials = frozen({
	["__proto__"]: { configured: true, writable: true, source: "file", masked: "secret-preview" },
	constructor: { configured: false, writable: true },
});
const nativeCatalog = frozen({
	default: { provider: "local", model: "fixture", reasoningEffort: "low" }, routableProviders: ["local"],
	groups: [{ id: "local", name: "Local", models: [{ id: "fixture", name: "Fixture" }] }],
	failures: [{ id: "other", name: "Other", message: "secret diagnostic", cause: "secret stack" }],
});

async function settingsFixture(t) {
	const f = await fixture(t, [trustedHost]);
	f.watchRoutes();
	for (const path of reviewed) f.register(`/api/${path}`, ["POST"]);
	const native = { [describe]: nativeDescription, [credentials]: nativeCredentials, [catalog]: nativeCatalog };
	const hooks = {};
	f.providers.typertGateway.invoke = async invocation => {
		f.calls.gateway.push({ ...invocation, principal: currentPrincipal() });
		if (hooks.invoke) await hooks.invoke();
		if (hooks.failure) throw hooks.failure;
		return native[`${invocation.namespace}/${invocation.method}`];
	};
	function post(endpoint, args = {}, { user = "owner", wire = settingsWire(endpoint, args), headers, ...options } = {}) {
		return f.mounted(`/api/${endpoint}`, "POST", {
			peer: f.admit(user), body: JSON.stringify(wire), ...options,
			headers: { "content-type": "application/json", cookie: `dsh_session=${user}`, ...headers },
		});
	}
	t.after(() => {
		noRouting(f.calls);
		for (const call of f.calls.gateway) assert.ok([describe, credentials, catalog, ...displays].includes(`${call.namespace}/${call.method}`),
			"configuration writes must never reach the gateway");
	});
	return { ...f, native, hooks, post };
}

async function settingsResult(response, result, rpcId = "m9") {
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "private, no-store");
	const body = await response.json();
	if (rpcId === null) assert.ok(typeof body.rpcId === "string" && body.rpcId.length > 0);
	assert.deepEqual(body, { type: "server-response", rpcId: rpcId ?? body.rpcId, result });
}

function settingsSuccess(response, value, rpcId) {
	return settingsResult(response, { ok: true, value }, rpcId);
}

test("mounted discovery projects native reads under the live login, not Fetch, body method or session authority", async t => {
	const f = await settingsFixture(t);
	await f.release.authDirectory();
	f.grants.clear();
	const configured = { ["__proto__"]: { configured: true, writable: false }, constructor: { configured: false, writable: false } };
	const models = { ...nativeCatalog, failures: [{ id: "other", name: "Other", message: "Provider unavailable." }] };
	for (const [endpoint, args, expected] of [
		[describe, {}, webDescription()], [credentials, { refs: Object.keys(configured) }, configured], [catalog, {}, models],
	]) {
		for (const user of ["owner", "reader", "admin"]) {
			const direct = user === "reader";
			const headers = { host: user === "owner" ? host : trustedHost };
			const wire = direct ? args : { ...settingsWire("credentials/set", args), rpcId: `${user}-${endpoint}` };
			await settingsSuccess(await f.post(endpoint, args, { wire, user, headers }), expected, direct ? null : wire.rpcId);
			assert.deepEqual(f.calls.resolve.splice(0), [user]);
			const policy = f.calls.policy.shift();
			assert.deepEqual(policy, { endpoint, args, principal: f.accounts.get(user) });
			const call = f.calls.gateway.shift();
			assert.equal(`${call.namespace}/${call.method}`, endpoint);
			assert.equal(call.args, policy.args);
			assert.equal(call.principal, policy.principal);
			assert.equal(call.peer, f.admit(user));
			assert.equal(call.signal.aborted, false);
			noDispatch(f.calls);
		}
	}
	f.native[credentials] = Object.create({ inherited: { configured: true } });
	await settingsSuccess(await f.post(credentials, { refs: [] }), {});
	await settingsSuccess(await f.post(catalog, {}, { peer: undefined }), models);
	assert.equal(f.calls.gateway.at(-1).peer, f.peer);
});

test("display catalogs strip deployment fields, preserve order and reject an entire malformed list", async t => {
	const f = await settingsFixture(t);
	const leak = { description: "secret", nativeAuth: "secret", url: "secret", path: "secret", envKey: "secret" };
	const option = { value: "local", name: "Local" };
	const provider = { id: "b", name: "Beta" };
	const configurable = { provider: "b", displayName: "Beta", settingsNs: "b", settingsPath: ["provider", "b"], declared: false };
	const cases = [
		["agentPresets/list", rows => ({ presets: rows }), { ...provider, order: 0, isDefault: false, broken: "secret" },
			{ ...provider, order: 0, isDefault: false, broken: "Preset unavailable." }, { id: "a", isDefault: true }, { isDefault: 1 }],
		["permissionPresets/catalog", rows => ({ options: rows, defaultOptions: rows, defaultPreset: "local" }),
			option, option, { value: "other", name: "Other" }, { name: null }],
		["llm/listProviders", rows => rows, provider, provider, { id: "a", name: "Alpha" }, { name: 7 }],
		["llm/listConfigurableProviders", rows => rows, configurable, configurable,
			{ provider: "a", displayName: "Alpha", settingsNs: "a", settingsPath: [] }, { settingsPath: ["x", 1] }],
		["web/listProviders", rows => ({ search: rows, fetch: rows }), { id: "b", title: "Beta" }, { id: "b", title: "Beta" },
			{ id: "a" }, { title: false }],
	];
	for (const [method, wrap, row, expected, second, invalid] of cases) {
		await refused(await f.post(method, { agentId: "shared" }), 403);
		f.native[method] = wrap([{ ...row, ...leak }, second]);
		if (!Array.isArray(f.native[method])) Object.assign(f.native[method], leak);
		await settingsSuccess(await f.post(method), wrap([expected, second]));
		f.native[method] = wrap([]);
		await settingsSuccess(await f.post(method, {}, { user: "admin" }), wrap([]));
		f.native[method] = wrap([row, { ...row, ...invalid }]);
		await refused(await f.post(method), 503);
		f.hooks.failure = new RemoteError("gateway/internal", "secret", {});
		await refused(await f.post(method), 503);
		f.hooks.failure = undefined;
	}
});

for (const endpoint of displays) {
	test(`${endpoint}: display data requires the current login and provider at delivery`, async t => {
		for (const replace of [false, true]) {
			const f = await settingsFixture(t);
			await refused(await pauseSettings(f, endpoint, "native", () =>
				replace ? f.replace("typertGateway") : f.accounts.delete("owner")), replace ? 503 : 401);
		}
	});
}

test("configuration requests require the current admitted Peer and a usable gateway before policy", async t => {
	const f = await settingsFixture(t);
	for (const endpoint of reviewed) {
		const post = options => f.post(endpoint, endpoint === mutate ? noticeArgs : {}, options);
		for (const cookie of ["", "dsh_session=missing"]) await refused(await post({ headers: { cookie } }), 401);
		for (const peer of [f.connection.browserPeer, f.admit("reader")]) await refused(await post({ peer }), 401);
		await refused(await post({ body: "{" }), endpoint === mutate ? 403 : 400);
		assert.equal((await post({ body: "x".repeat(1025) })).status, 413);
	}
	f.connection.disposePeerFor("owner");
	await refused(await f.post(describe, {}, { peer: f.peer }), 401);
	delete f.providers.typertGateway.invoke;
	await refused(await f.post(describe), 503);
	await f.release.typertGateway();
	await refused(await f.post(mutate, noticeArgs), 503);
	noDispatch(f.calls);
});

test("native configuration failures are correlated and opaque; unknown failures are unavailable", async t => {
	const f = await settingsFixture(t);
	for (const code of ["gateway/bad-request", "gateway/input-invalid", "gateway/arguments-invalid", "gateway/internal"]) {
		f.hooks.failure = new RemoteError(code, "secret native message", { cause: "secret" });
		const error = code === "gateway/internal" ? { code, message: "Request refused.", details: {} }
			: { code: "gateway/bad-request", message: "Invalid request.", details: {} };
		const args = { refs: ["invalid name"] };
		await settingsResult(await f.post(credentials, args), { ok: false, error });
		assert.deepEqual(f.calls.gateway.at(-1).args, args);
	}
	for (const failure of [new RemoteError("settings/rejected", "secret", { ns: notice }),
		Object.assign(new Error("secret"), { code: "gateway/bad-request" }), new Error("secret")]) {
		f.hooks.failure = failure;
		await refused(await f.post(catalog), 503);
		await refused(await f.post(mutate, noticeArgs), 503);
	}
	delete f.hooks.failure;
	await settingsSuccess(await f.post(describe), webDescription());
});

test("invalid native configuration cannot bypass projection or acknowledge a notice", async t => {
	const f = await settingsFixture(t);
	for (const value of [null, [], { valid: { configured: false }, another: null }, { ref: { configured: 1 } }, { ref: {} }]) {
		f.native[credentials] = value;
		await refused(await f.post(credentials), 503);
	}
	for (const patch of [{ default: null }, { default: { provider: "fixture", model: 1 } }, { default: { model: "fixture" } },
		{ groups: {} }, { routableProviders: null }, { failures: {} }, { failures: [null] }, { failures: [{ id: "a" }] }]) {
		f.native[catalog] = { ...nativeCatalog, ...patch };
		await refused(await f.post(catalog), 503);
	}
	for (const namespaces of [null, {}, [null], [{ ns: 1 }], [nativeRow, nativeRow],
		...[{ value: [] }, { value: undefined }, { base: null }, { user: "secret" }, { revision: -1 }, { revision: 0.5 },
			{ revision: 2 ** 53 }, { revision: undefined }].map(patch => [{ ...nativeRow, ...patch }])]) {
		f.native[describe] = { namespaces };
		await refused(await f.post(describe), 503);
		await refused(await f.post(mutate, noticeArgs), 503);
	}
	f.native[describe] = { namespaces: [otherRow] };
	await settingsSuccess(await f.post(describe), { writable: false, hasDocument: false, namespaces: [otherRow] });
	await refused(await f.post(mutate, noticeArgs), 503);
	f.native[describe] = nativeDescription;
	await settingsSuccess(await f.post(describe), webDescription());
});

test("Continue rejects every alternate envelope, operation and target before policy", async t => {
	const f = await settingsFixture(t);
	const wire = settingsWire(mutate, noticeArgs);
	for (const invalid of [null, [], noticeArgs, { args: noticeArgs }, { payload: wire.payload },
		{ ...wire, type: undefined }, { ...wire, type: "server-response" }, { ...wire, method: undefined },
		{ ...wire, method: describe }, { ...wire, rpcId: undefined }, { ...wire, rpcId: 1 },
		{ ...wire, args: noticeArgs }, { ...wire, payload: noticeArgs }, { ...wire, payload: { ...wire.payload, ns: notice } },
		{ ...wire, payload: {} }, { ...wire, payload: null }, { ...wire, payload: { args: null } },
		{ ...wire, payload: { args: [] } }, { ...wire, payload: { args: { args: noticeArgs } } }]) {
		await refused(await f.post(mutate, {}, { wire: invalid }), 403);
	}
	const badOps = [
		undefined, null, {}, [], [null], [noticeOp, noticeOp], [noticeOp, { ...noticeOp, path: ["theme"] }],
		...[{ op: undefined }, { op: "unset" }, { value: undefined }, { value: "2026-09-28.2" }, { value: true },
			{ ns: notice }, { path: undefined }, { path: "welcomeNoticeVersion" }, { path: [] }, { path: ["theme"] },
			{ path: ["welcomeNoticeVersion", "child"] }].map(patch => [{ ...noticeOp, ...patch }]),
	];
	for (const patch of [{ ns: undefined }, { ns: "other" }, { namespace: notice }, { sessionId: "shared" },
		{ ["__proto__"]: {} }, ...badOps.map(ops => ({ ops })),
		...[undefined, -1, 2 ** 53, 1.5, "7", null, false].map(expectedRevision => ({ expectedRevision }))]) {
		await refused(await f.post(mutate, { ...noticeArgs, ...patch }, { user: "admin" }), 403);
	}
	noDispatch(f.calls);
	await settingsSuccess(await f.post(describe, {}, { user: "admin" }), webDescription());
});

test("Continue conflicts and retries use the current revision, a local Peer and only the native describe method", async t => {
	const f = await settingsFixture(t);
	await settingsResult(await f.post(mutate, { ...noticeArgs, expectedRevision: 6 }), { ok: false, error: {
		code: "settings/conflict", message: "Settings changed. Please try again.", details: { ns: notice, expected: 6, actual: 7 },
	} });
	await settingsSuccess(await f.post(describe), webDescription());
	for (const args of [{ expectedRevision: 7, ops: [noticeOp], ns: notice }, noticeArgs]) {
		const before = f.calls.gateway.length;
		await settingsSuccess(await f.post(mutate, args), acknowledgedRow);
		const principal = f.accounts.get("owner");
		assert.deepEqual(f.calls.policy.slice(-2), [{ endpoint: mutate, args, principal }, { endpoint: describe, args: {}, principal }]);
		assert.equal(f.calls.gateway.length, before + 1);
		const invocation = f.calls.gateway.at(-1);
		assert.equal(`${invocation.namespace}/${invocation.method}`, describe);
		assert.equal(invocation.peer, f.peer);
		assert.equal(invocation.args, f.calls.policy.at(-1).args);
		assert.ok(Object.isFrozen(invocation.args));
	}
	f.accounts.set("other-tab", f.accounts.get("owner"));
	await settingsSuccess(await f.post(describe, {}, { user: "other-tab" }), webDescription(acknowledgedRow));
	await settingsSuccess(await f.post(describe, {}, { user: "reader" }), webDescription());
	f.auth.notifySessionsRevoked("owner");
	assert.notEqual(f.admit("owner"), f.peer);
	await settingsSuccess(await f.post(describe), webDescription());
	const row = { ns: notice, value: {}, revision: 0 };
	f.native[describe] = { namespaces: [row] };
	await settingsSuccess(await f.post(mutate, { ...noticeArgs, expectedRevision: 0 }, { user: "admin" }),
		{ ...row, value: { welcomeNoticeVersion: version } });
});

test("independent policies can veto either Continue step or discovery; exceptions never grant access", async t => {
	const f = await settingsFixture(t);
	const denial = { code: "restricted", message: "Access restricted." };
	for (const [method, stop] of [[mutate, mutate], [mutate, describe], [credentials, credentials]]) {
		for (const throws of [false, true]) {
			const dispose = f.auth.registerPolicy(endpoint => {
				if (endpoint !== stop) return;
				if (throws) throw new Error("secret policy");
				return denial;
			});
			const response = await f.post(method, method === mutate ? noticeArgs : { refs: [] });
			if (throws) await refused(response, 503);
			else await refused(response, 403, "POST", denial.code, denial.message);
			assert.deepEqual(f.calls.policy.splice(0).map(call => call.endpoint), method === stop ? [method] : [method, stop]);
			dispose();
		}
	}
	assert.deepEqual(f.calls.gateway, []);
	await settingsSuccess(await f.post(describe), webDescription());
});

async function pauseSettings(f, endpoint, phase, change, reply = new Reply()) {
	const barrier = phase === "headers" ? beforeHeaders(f) : gate();
	if (phase === "login") {
		const resolve = f.providers.auth.resolveToken;
		f.providers.auth.resolveToken = async token => {
			const principal = await resolve(token);
			await barrier.pause();
			return principal;
		};
	} else if (phase === "native") f.hooks.invoke = barrier.pause;
	else if (phase !== "headers") f.auth.registerPolicy(method => method === phase ? barrier.pause() : undefined);
	const pending = f.post(endpoint, endpoint === mutate ? noticeArgs : {}, { reply });
	try {
		assert.equal(await Promise.race([barrier.started, pending.then(() => "finished")]), undefined, `must reach ${phase}`);
		assert.equal(reply.status, undefined);
		assert.equal(f.calls.gateway.length, phase === "native" || phase === "headers" ? 1 : 0);
		await change(f, f.calls.policy[0]?.args);
	} finally {
		barrier.release();
	}
	return pending;
}

for (const [phase, cause, change] of [
	[mutate, "revision", args => { args.expectedRevision++; }],
	[mutate, "operation count", args => { args.ops.push(noticeOp); }],
	[describe, "target path", args => { args.ops[0].path[0] = "theme"; }],
	[describe, "revision", args => { args.expectedRevision = 0; }],
]) {
	test(`Continue revalidates the ${cause} after ${phase} policy`, async t => {
		const f = await settingsFixture(t);
		await refused(await pauseSettings(f, mutate, phase, (_, args) => change(args)), 403);
		assert.deepEqual(f.calls.gateway, []);
		await settingsSuccess(await f.post(describe), webDescription());
	});
}

test("once describe starts, retained policy arguments cannot redirect Continue or alter the revision", async t => {
	const f = await settingsFixture(t);
	const response = await pauseSettings(f, mutate, "native", (_, args) => {
		Reflect.set(args, "expectedRevision", 8);
		Reflect.set(args.ops[0].path, 0, "theme");
		Reflect.set(args.ops[0], "value", "not-the-notice");
	});
	await settingsSuccess(response, acknowledgedRow);
	await settingsSuccess(await f.post(describe), webDescription(acknowledgedRow));
});

test("a login lost on entering the request scope is rejected before configuration policy", async t => {
	const f = await settingsFixture(t);
	f.providers.auth.withPrincipal = (principal, run) => {
		f.accounts.delete("owner");
		return withPrincipal(principal, run);
	};
	await refused(await f.post(mutate, noticeArgs), 401);
	noDispatch(f.calls);
});

const expireOwner = f => f.accounts.delete("owner");
const replaceOwner = f => {
	f.connection.disposePeerFor("owner");
	assert.notEqual(f.admit("owner"), f.peer);
};
for (const [endpoint, phase, cause, status, change] of [
	[describe, "login", "replaced Peer", 401, replaceOwner],
	[describe, "login", "changed gateway", 503, f => f.replace("typertGateway")],
	[mutate, mutate, "expired login", 401, expireOwner],
	[mutate, describe, "replaced Peer", 401, replaceOwner],
	[mutate, describe, "changed session access", 503, f => f.replace("sessionAccess")],
	[catalog, catalog, "changed auth", 503, f => f.replace("auth")],
	[mutate, "native", "expired login", 401, expireOwner],
	[mutate, "native", "changed gateway", 503, f => f.replace("typertGateway")],
	[describe, "native", "replaced Peer", 401, replaceOwner],
	[catalog, "native", "uncallable gateway", 503, f => { delete f.providers.typertGateway.invoke; }],
	[describe, "headers", "expired login", 401, expireOwner],
	[describe, "headers", "changed gateway", 503, f => f.replace("typertGateway")],
]) {
	test(`${endpoint}: ${cause} during ${phase} suppresses dispatch or delivery`, async t => {
		const f = await settingsFixture(t), owner = f.accounts.get("owner");
		await refused(await pauseSettings(f, endpoint, phase, change), status);
		assert.equal(f.calls.gateway.length, phase === "native" || phase === "headers" ? 1 : 0);
		if (phase === "login") noDispatch(f.calls);
		if (phase === mutate) assert.deepEqual(f.calls.policy.map(call => call.endpoint), [mutate]);
		if (phase === "native" && change === replaceOwner) assert.ok(f.calls.gateway[0].signal.aborted);
		if (endpoint === mutate) {
			f.accounts.set("owner", owner);
			await settingsSuccess(await f.post(describe), webDescription());
		}
	});
}

test("a stale policy rejection cannot replace the live login failure", async t => {
	const f = await settingsFixture(t);
	f.auth.registerPolicy(() => {
		expireOwner(f);
		return { code: "restricted", message: "Access restricted." };
	});
	await refused(await f.post(describe), 401);
	assert.deepEqual(f.calls.gateway, []);
});

test("a lost login suppresses native errors", async t => {
	const f = await settingsFixture(t);
	f.hooks.failure = new RemoteError("gateway/internal", "secret", {});
	await refused(await pauseSettings(f, describe, "native", expireOwner), 401);
});

test("a disconnected Continue cannot acknowledge", async t => {
	const f = await settingsFixture(t), reply = new Reply();
	assert.equal(await pauseSettings(f, mutate, "native", () => reply.destroy(), reply), undefined);
	assert.ok(f.calls.gateway[0].signal.aborted);
	assert.equal(reply.status, undefined);
	assert.deepEqual(reply.chunks, []);
	await settingsSuccess(await f.post(describe), webDescription());
});

test("revocation after configuration headers destroys the response without exposing bytes", async t => {
	const f = await settingsFixture(t), reply = new Reply();
	reply.writeHead = (status, headers) => {
		Reply.prototype.writeHead.call(reply, status, headers);
		expireOwner(f);
	};
	await f.post(describe, {}, { reply });
	assert.equal(reply.status, 200);
	assert.equal(reply.headers.get("cache-control"), "private, no-store");
	assert.deepEqual(reply.chunks, []);
	assert.ok(reply.destroyed);
	assert.equal(reply.writableEnded, false);
});

test("exact registrations reject malformed descriptors and cannot shadow encoded uploads", async t => {
	const { connection } = await fixture(t);
	const valid = { path: "/api/jobs/$Task_1.v4-x", methods: ["GET"], requestBody: "streaming", fetch: () => new Response() };
	for (const patch of [
		...["/api", "/api/", "/api//x", "/api/x/", "/api/./x", "/api/x/..", "/api/x?q", "/api/x#f",
			"/api/x%2Fy", "/api/x y", "/api/x\\y", "/other/x", "api/x", encoded].map(path => ({ path })),
		...[["GET", "GET"], [], ["PUT"], ["post"]].map(methods => ({ methods })),
		{ requestBody: "raw" }, { requestBody: undefined }, { fetch: undefined },
	]) assert.throws(() => connection.fetch.register({ ...valid, ...patch }), /connection:/);
	const dispose = connection.fetch.register(valid);
	const pending = dispose();
	assert.ok(pending instanceof Promise);
	await pending;
	await dispose();
});

test("the registering fiber owns an immutable snapshot; stale disposal cannot erase a replacement", async t => {
	const { ctx, connection, mounted, direct, register } = await fixture(t);
	const descriptor = { path: zip, methods: ["GET"], requestBody: "buffered", fetch: () => new Response("original") };
	let dispose;
	const owner = ctx.inject(["connection"], scope => { dispose = scope.connection.fetch.register(descriptor); });
	await owner;
	assert.throws(() => register(zip, ["HEAD"]), /connection:/);
	descriptor.methods.push("HEAD");
	descriptor.path = markdown;
	descriptor.fetch = () => new Response("replaced");
	for (const send of [direct, mounted]) {
		assert.equal(await (await send(zip + target, "GET")).text(), "original");
		await refused(await send(zip + target, "HEAD"), 403, "HEAD");
	}
	await owner.dispose();
	await refused(await mounted(zip + target, "GET"), 404);
	register(zip, ["GET"]);
	const old = dispose();
	assert.ok(old instanceof Promise);
	await old;
	assert.equal(await (await direct(zip + target, "GET")).text(), "secret-native");
});

for (const dispatcher of ["direct", "mounted"]) {
	test(`${dispatcher}: reserved paths never fall through, and the operation table limits even broad registrations`, async t => {
		const f = await fixture(t), send = f[dispatcher];
		for (const [path, methods] of operations) {
			for (const verb of ["GET", "HEAD", "POST", "DELETE"]) {
				await refused(await send(path + target, verb), methods.includes(verb) ? 404 : 403, verb);
			}
			f.register(path, ["GET", "HEAD", "POST"]);
			for (const verb of ["GET", "HEAD", "POST", "DELETE"]) {
				if (!methods.includes(verb)) await refused(await send(path + target, verb), 403, verb);
			}
		}
		noDispatch(f.calls);
	});

	test(`${dispatcher}: unknown, optional and blocked handlers stay unreachable even to a writing administrator`, async t => {
		const f = await fixture(t), send = f[dispatcher];
		const admin = { peer: f.admit("admin"), headers: { cookie: "dsh_session=admin" } };
		for (const endpoint of ["file", "changes.summary", "changes.diff", "present.host", "plugin-manager/detail-file",
			"present.open", "changes.open", "deepseek-chat-import/archive", "deepseek-chat-import/account",
			"plugin-market/detail-file", "experimental-inspector/bootstrap", "liveshare.ownerCredential",
			"liveshare.ownerLoginStart", "liveshare.ownerLoginStatus", "liveshare.ownerLoginCancel", "future/$new.route"]) {
			const path = `/api/${endpoint}`;
			f.register(path, ["GET", "HEAD", "POST"]);
			for (const verb of ["GET", "HEAD", "POST"]) {
				await refused(await send(path + "?sessionId=admin-home", verb, admin), 403, verb);
			}
		}
		noDispatch(f.calls);
		f.register(markdown, ["GET"]);
		assert.equal(await (await send(markdown + "?sessionId=admin-home", "GET", admin)).text(), "secret-native");
	});

	test(`${dispatcher}: one direct writer target, no aliases, repeated keys or recursive exports`, async t => {
		const f = await fixture(t), send = f[dispatcher];
		const reader = { peer: f.admit("reader"), headers: { cookie: "dsh_session=reader" } };
		for (const [path, methods] of operations) {
			f.register(path, methods);
			for (const verb of methods) {
				const bad = ["", "?sessionId", "?sessionId=+%09", "?sessionId=+shared", "?sessionId=foreign",
					"?agentId=shared", `${target}&sessionId=shared`, `${target}&%73essionId=foreign`, `${target}&extra=`];
				if (path === binary) bad.push(`${target}&name=x&%6Eame=x`, `${target}&mediaType=a&mediaType=b`);
				else bad.push(`${target}&name=x`, `${target}&mediaType=image/png`);
				if (path === zip) {
					for (const flag of ["true", "0", "False", "false+", "", "false&includeDescendants=false", "false&includeDescendants=true"]) {
						bad.push(`${target}&includeDescendants=${flag}`);
					}
				} else bad.push(`${target}&includeDescendants=false`);
				for (const query of bad) await refused(await send(path + query, verb), 403, verb);
				await refused(await send(path + target, verb, reader), 403, verb);
			}
		}
		await refused(await send(`${binary}${target}&name=shot.png&mediaType=image%2Fpng`, "POST", {
			...reader, headers: { ...reader.headers, "content-type": "application/octet-stream" }, body: Buffer.of(137, 80, 78, 71),
		}), 403);
		noDispatch(f.calls);
	});

	test(`${dispatcher}: preserve the exact request, native validation and bytes under the login principal`, async t => {
		const f = await fixture(t), send = f[dispatcher];
		const bytes = Buffer.of(0, 1, 255);
		const query = "?%73essionId=%20a%2Bb%252F+&name=one+two&mediaType=image%2Fpng";
		f.grants.set(" a+b%2F ", "owner");
		f.register(binary, ["POST"], async request => {
			if (request.headers.get("content-type") !== "application/octet-stream") return new Response("native validation", { status: 415 });
			assert.equal(new URL(request.url).search, query);
			assert.equal(request.bodyUsed, false);
			return new Response(await request.arrayBuffer(), { status: 201 });
		});
		const response = await send(binary + query, "POST", { headers: { "content-type": "application/octet-stream" }, body: bytes });
		assert.equal(response.status, 201);
		assert.equal(response.headers.get("cache-control"), "private, no-store");
		assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
		const wrong = await send(binary + target, "POST", { headers: { "content-type": "text/plain" } });
		assert.equal(wrong.status, 415);
		assert.equal(await wrong.text(), "native validation");
		for (const path of [markdown, zip]) {
			const headers = path === zip ? attachment : { "content-type": "text/markdown" };
			f.register(path, ["GET", "HEAD"], () => new Response(bytes, { headers }));
			for (const verb of ["GET", "HEAD"]) {
				const result = await send(path + target + (path === zip ? "&includeDescendants=false" : ""), verb);
				assert.equal(result.status, 200);
				assert.equal(result.headers.get("cache-control"), "private, no-store");
				for (const [key, value] of Object.entries(headers)) assert.equal(result.headers.get(key), value);
				if (verb === "HEAD") assert.equal(result.body, null);
				else assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
			}
		}
		assert.deepEqual(f.calls.native.map(call => call.principal.userId), Array(6).fill("owner"));
		assert.deepEqual(f.calls.gateway, []);
	});

	test(`${dispatcher}: trust precedes login; only the current live Peer, not an owner lookalike, may dispatch`, async t => {
		const f = await fixture(t), send = f[dispatcher];
		f.register(binary, ["POST"]);
		const post = options => send(binary + target, "POST", options);
		assert.equal((await post({ headers: { origin: "https://elsewhere.invalid" } })).status, 403);
		assert.deepEqual(f.calls.resolve, []);
		for (const cookie of ["", "dsh_session=unknown"]) assert.equal((await post({ headers: { cookie } })).status, 401);
		const lookalike = f.connection.createPeer({ principal: { ...f.peer.principal } });
		for (const peer of [undefined, f.connection.browserPeer, f.admit("reader"), lookalike]) {
			await refused(await post({ peer }), 401);
		}
		await lookalike.dispose();
		f.accounts.set("guest", { userId: "guest", kind: "guest", roles: ["member"] });
		f.grants.set("guest-home", "guest");
		await refused(await send(`${binary}?sessionId=guest-home`, "POST", {
			peer: f.admit("guest"), headers: { cookie: "dsh_session=guest" },
		}), 401);
		const disposal = Promise.withResolvers(), dispose = f.peer.dispose.bind(f.peer);
		let disposed;
		f.peer.dispose = () => { disposed = disposal.promise.then(dispose); return disposed; };
		f.connection.disposePeerFor("owner");
		try {
			assert.equal(f.peer.signal.aborted, false);
			await refused(await post(), 401);
			assert.equal(f.connection.isRevoked("owner"), true, "dispatch must not remint a Peer");
			const fresh = f.admit("owner");
			await refused(await post(), 401);
			noDispatch(f.calls);
			assert.equal(await (await post({ peer: fresh })).text(), "secret-native");
			await fresh.dispose();
			await refused(await post({ peer: fresh }), 401);
			assert.equal(f.calls.native.length, 1);
		} finally {
			disposal.resolve();
			await disposed;
		}
	});

	test(`${dispatcher}: missing, throwing and non-boolean writer authority cannot dispatch`, async t => {
		const f = await fixture(t), send = f[dispatcher];
		f.register(binary, ["POST"]);
		const post = () => send(binary + target, "POST");
		f.providers.sessionAccess.canWrite = () => "true";
		await refused(await post(), 403);
		f.providers.sessionAccess.canWrite = () => { throw new Error("secret lookup"); };
		await refused(await post(), 503);
		await f.release.sessionAccess();
		await refused(await post(), 503);
		noDispatch(f.calls);
	});

	test(`${dispatcher}: route replacement while the handler is outstanding discards the original response`, async t => {
		const f = await fixture(t), barrier = gate();
		let cancelled = false;
		const dispose = f.register(zip, ["GET"], async () => {
			await barrier.pause();
			return new Response(new ReadableStream({ cancel() { cancelled = true; throw new Error("secret cancel"); } }), { headers: attachment });
		});
		const pending = f[dispatcher](zip + target, "GET");
		await barrier.started;
		await dispose();
		f.register(zip, ["GET"]);
		barrier.release();
		await refused(await pending, 503);
		assert.ok(cancelled);
		assert.equal(f.calls.native.length, 1);
	});

	test(`${dispatcher}: recheck writer access after HEAD cancellation before publishing metadata`, async t => {
		const f = await fixture(t), barrier = gate();
		f.register(zip, ["HEAD"], () => new Response(new ReadableStream({ cancel: barrier.pause }), { headers: attachment }));
		const pending = f[dispatcher](zip + target, "HEAD");
		await barrier.started;
		f.grants.delete("shared");
		barrier.release();
		await refused(await pending, 403, "HEAD");
	});
}

test("the body limit and GET/HEAD body rejection run before dispatch; unrelated RPCs are closed", async t => {
	const f = await fixture(t);
	f.register(zip, ["GET", "HEAD"]);
	for (const verb of ["GET", "HEAD"]) {
		await refused(await f.mounted(zip + target, verb, { body: "x" }), 400, verb);
		await refused(await f.mounted("/api/terminal/list", verb, { body: "x" }), 400, verb);
	}
	for (const verb of ["TRACE", "TRACK", "CONNECT"]) await refused(await f.mounted(zip + target, verb), 403, verb);
	for (const options of [{ body: Buffer.alloc(1025) }, { headers: { "content-length": "1025" } }]) {
		assert.equal((await f.mounted(binary + target, "POST", options)).status, 413);
		assert.equal((await f.mounted("/api/terminal/list", "POST", options)).status, 413);
	}
	noDispatch(f.calls);
	assert.deepEqual(f.calls.resolve, []);
	await f.release.authDirectory();
	const sibling = await f.mounted("/api/fileUploads/sibling", "POST", { peer: undefined, body: JSON.stringify({ payload: { args } }) });
	await refused(sibling, 403);
	noDispatch(f.calls);
});

const mutations = {
	rename: [{ title: "New title" }, { title: "New title", seq: 7 }],
	fork: [{ atSeq: 5, origin: "side", allowMigration: false }, { sessionId: "child" }],
	selectModel: [{ provider: "fixture", model: "local" }, { selected: { provider: "fixture", model: "local" } }],
	prompt: [{ requestId: "input", mode: "queue", content: [{ type: "text", text: "hello" }] }, { accepted: true }],
	updateQueue: [{ itemId: "item", action: { kind: "remove" } }, { accepted: true }],
	cancel: [{}, { accepted: true }],
};
const ownerDenial = { code: "not-session-owner", message: "Only the Session creator may modify this Session." };

function liveAccess() {
	const ctx = new Context();
	const members = new Set(["owner", "reader"]);
	const groups = [{ groupId: "group", ownerId: "owner" }];
	const access = new EnterpriseSessionAccessService(ctx, { personalWorkspaceRoot: "/tmp" });
	access.setDirectoryResolver({ groupsOf: id => members.has(id) ? groups : [], allGroups: () => groups });
	access.workspaces = new Map([["w", { kind: "group", groupId: "group" }], ["personal", { kind: "personal", ownerId: "owner" }],
		["other", { kind: "group", groupId: "group" }], ["hidden", { kind: "personal", ownerId: "outsider" }]]);
	const shared = { ownerId: "owner", visibility: "group-shared", groupId: "group" };
	access.sessions = new Map([["shared", shared], ["anchor", { ...shared, ownerId: "reader" }],
		["mine", { visibility: "personal-private", ownerId: "owner" }], ["foreign", { visibility: "personal-private", ownerId: "reader" }]]);
	access.sessions.put = async (id, row) => { access.sessions.set(id, row); };
	ctx.provide("workspaceRegistry", { get: id => id === "w" ? { sessionIds: ["shared", "anchor", "foreign"] }
		: id === "personal" ? { sessionIds: ["mine"] } : undefined });
	return { access, members };
}

const workspaceRow = { workspaceId: "w", sessionIds: ["anchor", "foreign", "shared"], title: "Group", path: "/group", createdAt: "time", updatedAt: "time" };

function boundPost(f, endpoint, args, user = "owner") {
	return f.mounted(`/api/${endpoint}`, "POST", {
		body: JSON.stringify({ ...settingsWire("other/claim", args), agentId: "foreign", sessionId: "foreign" }),
		headers: { cookie: `dsh_session=${user}` }, peer: f.admit(user),
	});
}

test("mounted unary targets bind the original Peer, recheck after policy and filter every workspace result", async t => {
	const { access, members } = liveAccess();
	const f = await fixture(t, [], access);
	f.accounts.set("outsider", { userId: "outsider", roles: [] });
	f.watchRoutes();
	let change;
	f.auth.registerPolicy(async (_, args) => { await Promise.resolve(); change?.(args); });
	f.providers.typertGateway.invoke = call => {
		f.calls.gateway.push(call);
		if (call.namespace !== "workspace") return;
		if (call.method === "insertSessionBefore") {
			return { workspace: { ...workspaceRow, workspaceId: call.args.request.workspaceId, secret: "discard" } };
		}
		const key = /pin/i.test(call.method) ? "pinnedSessionIds" : "archivedSessionIds";
		return { [key]: ["foreign", "anchor", "shared"], secret: "discard" };
	};
	for (const [endpoint, build, read] of targets) {
		const path = `/api/${endpoint}`;
		f.register(path, ["GET", "POST"]);
		const valid = build("shared");
		const body = JSON.stringify(settingsWire(endpoint, valid));
		for (const send of [f.direct, f.mounted]) {
			for (const verb of ["GET", "HEAD"]) await refused(await send(path, verb), 403, verb);
			await refused(await send(path + "?sessionId=shared", "POST", { body }), 403);
		}
		await refused(await f.direct(path, "POST", { body }), 403);
		const denial = read ? "session-not-readable" : "not-session-owner";
		const reject = async (args, user) => {
			await refused(await boundPost(f, endpoint, args, user), 403, "POST", denial);
			assert.equal(f.calls.gateway.length, 0, endpoint);
		};
		for (const args of invalidTargets(build)) await reject(args);
		await reject(valid, "outsider");
		for (const user of ["reader", "admin"]) {
			await reject(build("mine"), user);
			if (!read) await reject(valid, user);
		}
		change = args => Object.assign(args, build("mine"));
		await reject(valid);
		change = () => members.delete("owner");
		await reject(valid);
		members.add("owner");
		change = undefined;
		for (const user of read ? ["reader", "admin", "owner"] : ["owner"]) {
			const response = await boundPost(f, endpoint, valid, user);
			const key = /pin/i.test(endpoint) ? "pinnedSessionIds" : "archivedSessionIds";
			const value = endpoint === "workspace/insertSessionBefore" ? { workspace: { ...workspaceRow, sessionIds: ["anchor", "shared"] } }
				: endpoint.startsWith("workspace/") ? { [key]: ["anchor", "shared"] } : undefined;
			await settingsResult(response, value ? { ok: true, value } : { ok: true });
			const call = f.calls.gateway.shift();
			assert.equal(`${call.namespace}/${call.method}`, endpoint);
			assert.deepEqual(call.args, valid);
			assert.equal(call.peer, f.admit(user));
			assert.ok(Object.isFrozen(call.args) && Object.isFrozen(call.args.request));
		}
	}
	noRouting(f.calls);
});

test("workspace moves require a readable in-row anchor, and ordering removes hidden IDs even on assignment", async t => {
	const { access } = liveAccess();
	const f = await fixture(t, [], access);
	const post = (verb, request) => boundPost(f, `workspace/${verb}`, { request });
	const valid = { workspaceId: "w", sessionId: "shared", beforeSessionId: "anchor" };
	for (const change of [{ workspaceId: "other" }, { beforeSessionId: "mine" }, { beforeSessionId: "foreign" }, { beforeSessionId: "" }]) {
		await refused(await post("insertSessionBefore", { ...valid, ...change }), 403, "POST", "not-session-owner");
	}
	for (const request of [{ workspaceId: "w", beforeWorkspaceId: "hidden" }, { workspaceId: "personal" }, {}]) {
		await refused(await post("insertBefore", request), 403, "POST", "workspace-read-only");
	}
	const dispose = f.auth.registerPolicy((_, args) => { args.request.beforeSessionId = undefined; });
	await refused(await post("insertSessionBefore", valid), 403, "POST", "not-session-owner");
	dispose();
	assert.equal(f.calls.gateway.length, 0);
	let value = { workspaceIds: ["other", "hidden", "w", "personal"] };
	f.providers.typertGateway.invoke = () => value;
	await settingsSuccess(await post("insertBefore", { workspaceId: "w", beforeWorkspaceId: "other" }), { workspaceIds: ["other", "w", "personal"] });
	value = { workspace: workspaceRow, created: false };
	const projected = { workspace: { ...workspaceRow, sessionIds: ["anchor", "shared"] } };
	await settingsSuccess(await post("rename", { workspaceId: "w", title: "Group" }), projected);
	f.auth.registerPolicy((method, _, caller) => {
		if (method === "workspace/create") assert.ok(access.admitWorkspaceCreation(caller, "group"));
	});
	await settingsSuccess(await post("create", { path: "/group" }), { ...projected, created: false });
	value = { workspaceIds: ["w", 1] };
	await refused(await post("insertBefore", { workspaceId: "w" }), 503);
	value = { workspace: { ...workspaceRow, sessionIds: [null] } };
	await refused(await post("rename", { workspaceId: "w" }), 503);
	f.providers.typertGateway.invoke = () => { access.workspaces.delete("w"); return { deleted: true }; };
	await settingsSuccess(await post("delete", { workspaceId: "w" }), { deleted: true });
});

test("read authorization covers delayed successes, errors and gateway replacement", async t => {
	for (const failure of ["read loss", "lost error", "gateway"]) {
		const { access, members } = liveAccess();
		const f = await fixture(t, [], access);
		const barrier = gate();
		if (failure === "gateway") f.auth.registerPolicy(barrier.pause);
		f.providers.typertGateway.invoke = async call => {
			f.calls.gateway.push(call);
			await barrier.pause();
			if (failure === "lost error") throw new Error("secret");
			return receipt;
		};
		const pending = boundPost(f, "goals/get", { agentId: "shared" }, "reader");
		await barrier.started;
		if (failure === "gateway") await f.replace("typertGateway");
		else members.delete("reader");
		barrier.release();
		if (failure === "gateway") await refused(await pending, 503);
		else await refused(await pending, 403, "POST", "session-not-readable");
		assert.equal(f.calls.gateway.length, failure === "gateway" ? 0 : 1);
	}
});

for (const verb of ["create", "fork"]) {
	const request = verb === "create" ? { workspaceId: "w", sessionId: "requested" } : { sessionId: "shared", atSeq: 1 };
	const post = f => f.mounted(`/api/session/${verb}`, "POST", { body: JSON.stringify(settingsWire(`session/${verb}`, { request })) });
	for (const phase of ["policy", "gateway", "ledger"]) {
		for (const loss of ["membership", "login"]) {
			test(`session/${verb}: ${loss} lost at ${phase} cannot expose or orphan a native success`, async t => {
				const { access, members } = liveAccess();
				const f = await fixture(t, [], access), barrier = gate();
				if (phase === "policy") f.auth.registerPolicy(barrier.pause);
				f.providers.typertGateway.invoke = async invocation => {
					f.calls.gateway.push(invocation);
					if (phase === "gateway") await barrier.pause();
					return { sessionId: "actual" };
				};
				const put = access.sessions.put;
				access.sessions.put = async (id, row) => {
					if (phase === "ledger") await barrier.pause();
					await put(id, row);
				};
				const pending = post(f);
				try {
					assert.equal(await Promise.race([barrier.started, pending]), undefined);
					if (loss === "membership") members.delete("owner");
					else f.connection.disposePeerFor("owner");
				} finally { barrier.release(); }
				const status = loss === "membership" ? 403 : 401;
				await refused(await pending, status, "POST", status === 403 ? "not-session-owner" : "unauthenticated");
				assert.equal(access.sessions.has("requested"), false);
				if (phase === "policy") {
					assert.equal(f.calls.gateway.length, 0);
					assert.equal(access.sessions.has("actual"), false);
					return;
				}
				assert.equal(f.calls.gateway.length, 1);
				assert.deepEqual(access.shareView("actual"), { sessionId: "actual", ownerId: "owner", groupId: "group", visibility: "group-shared", writable: false });
				assert.equal(access.canRead(f.accounts.get("reader"), "actual"), true);
				assert.equal(access.canWrite(f.accounts.get("owner"), "actual"), loss !== "membership");
				members.add("owner");
				assert.equal(access.canWrite(f.accounts.get("owner"), "actual"), true);
			});
		}
	}
	test(`session/${verb}: attribution fails closed for invalid IDs, conflicting rows, storage failure and provider replacement`, async t => {
		const { access } = liveAccess();
		const f = await fixture(t, [], access);
		let value;
		f.providers.typertGateway.invoke = async () => value;
		for (const sessionId of [undefined, "", " ", 1, "foreign", ...verb === "fork" ? ["shared"] : []]) {
			value = { sessionId };
			await refused(await post(f), 503);
		}
		assert.equal(access.sessions.get("foreign").ownerId, "reader");
		const put = access.sessions.put;
		value = { sessionId: "actual" };
		access.sessions.put = async () => { throw new Error("secret store error"); };
		await refused(await post(f), 503);
		assert.equal(access.sessions.has("actual"), false);
		access.sessions.put = put;
		await settingsSuccess(await post(f), value);
		assert.equal(access.sessions.has("requested"), false);
		assert.equal(access.canWrite(f.accounts.get("owner"), "actual"), true);
		f.providers.typertGateway.invoke = async () => {
			await f.replace("sessionAccess");
			return { sessionId: "orphan" };
		};
		await refused(await post(f), 503);
		assert.equal(access.sessions.has("orphan"), false);
	});
}

async function mutationFixture(t) {
	const f = await fixture(t);
	const forks = [];
	const sources = new WeakMap();
	f.providers.sessionAccess.prepareFork = (principal, source) => {
		if (!f.providers.sessionAccess.canWrite(principal, source)) return;
		const ticket = Object.freeze({ ownerId: principal.userId, visibility: "personal-private" });
		sources.set(ticket, source);
		return ticket;
	};
	f.providers.sessionAccess.commitOwnership = async (ticket, child) => {
		forks.push([ticket.ownerId, sources.get(ticket), child]);
		f.grants.set(child, ticket.ownerId);
	};
	f.providers.typertGateway.invoke = invocation => {
		f.calls.gateway.push(invocation);
		return mutations[invocation.method][1];
	};
	function post(verb, args, { user = "owner", direct = false, ...options } = {}) {
		const method = `session/${verb}`;
		const payload = direct ? args : { type: "client-request", rpcId: "m7", method, payload: { args } };
		return f.mounted(`/api/${method}`, "POST", {
			body: JSON.stringify(payload), peer: f.admit(user),
			headers: { cookie: `dsh_session=${user}`, "content-type": "application/json" }, ...options,
		});
	}
	return { ...f, post, forks };
}

async function deniedMutation(f, response, denial = ownerDenial) {
	assert.equal(response.status, 403);
	assert.deepEqual(await response.json(), denial);
	assert.deepEqual(f.calls.gateway, []);
	assert.deepEqual(f.forks, []);
}

for (const [verb, [fields, value]] of Object.entries(mutations)) {
	test(`session/${verb}: dispatch the named request and bind its source to the original Peer`, async t => {
		const f = await mutationFixture(t);
		for (const [user, sessionId] of [["owner", "shared"], ["admin", "admin-home"]]) {
			for (const direct of [false, true]) {
				const request = { ...fields, sessionId };
				const args = direct ? { request } : { request, sessionId: "foreign", agentId: "foreign" };
				const response = await f.post(verb, args, { user, direct });
				assert.equal(response.status, 200);
				const body = await response.json();
				assert.equal(body.type, "server-response");
				if (direct) assert.ok(typeof body.rpcId === "string" && body.rpcId.length > 0);
				else assert.equal(body.rpcId, "m7");
				assert.deepEqual(body.result, { ok: true, value });
				const decision = f.calls.policy.shift();
				assert.equal(decision.endpoint, `session/${verb}`);
				assert.deepEqual(decision.args, args);
				const call = f.calls.gateway.shift();
				assert.equal(call.namespace, "session");
				assert.equal(call.method, verb);
				assert.equal(call.args, decision.args);
				assert.equal(call.peer, f.admit(user));
				assert.deepEqual(f.forks.splice(0), verb === "fork" ? [[user, sessionId, "child"]] : []);
				noDispatch(f.calls);
			}
		}
	});

	test(`session/${verb}: reject malformed, aliased and unauthorized sources before invocation`, async t => {
		const f = await mutationFixture(t);
		const request = { ...fields, sessionId: "shared" };
		for (const invalid of [
			{}, [], { request: null }, { request: [] }, { request: fields },
			...[null, "", " \t", 1, true, ["shared"], {}].map(sessionId => ({ request: { ...fields, sessionId } })),
			{ sessionId: "shared" }, { agentId: "shared" }, { request: { ...fields, agentId: "shared" } },
			{ args: { request } }, { payload: { args: { request } } }, { result: { value: request } },
		]) await deniedMutation(f, await f.post(verb, invalid));
		for (const body of ["", "{"]) await deniedMutation(f, await f.post(verb, {}, { body }));
		assert.deepEqual(f.calls.policy, []);
		for (const sessionId of [" shared ", "unknown", "admin-home"]) {
			await deniedMutation(f, await f.post(verb, { sessionId: "shared", request: { ...fields, sessionId } }));
		}
		for (const user of ["reader", "admin"]) await deniedMutation(f, await f.post(verb, { request }, { user }));
		const denial = { code: "other-policy", message: "Not permitted." };
		f.auth.registerPolicy(() => denial);
		await deniedMutation(f, await f.post(verb, { request }), denial);
	});

	for (const revoke of [false, true]) {
		test(`session/${verb}: ${revoke ? "revoked" : "retained"} writer after a later policy waits`, async t => {
			const f = await mutationFixture(t);
			const response = await duringPolicy(f, verb, () => {
				if (revoke) f.grants.delete("shared");
			});
			if (revoke) return deniedMutation(f, response);
			assert.equal(response.status, 200);
			assert.deepEqual((await response.json()).result, { ok: true, value });
			assert.equal(f.calls.gateway.length, 1);
			assert.deepEqual(f.forks, verb === "fork" ? [["owner", "shared", "child"]] : []);
		});
	}
}

async function duringPolicy(f, verb, change) {
	const barrier = gate(), decisions = [];
	f.auth.registerPolicy((endpoint, args, principal) => {
		const id = args.request.sessionId;
		const granted = f.providers.sessionAccess.canWrite(principal, id);
		decisions.push([endpoint, id, granted]);
		if (!granted) return ownerDenial;
	});
	f.auth.registerPolicy(barrier.pause);
	const pending = f.post(verb, { request: { ...mutations[verb][0], sessionId: "shared" } });
	try {
		assert.equal(await Promise.race([barrier.started, pending]), undefined, "must reach the later policy");
		assert.deepEqual(decisions, [[`session/${verb}`, "shared", true]]);
		assert.deepEqual(f.calls.gateway, []);
		await change(f.calls.policy[0].args);
	} finally {
		barrier.release();
	}
	return pending;
}

for (const [cause, status, change] of [
	["expired login", 401, f => f.accounts.delete("owner")],
	["replaced Peer", 401, f => { f.connection.disposePeerFor("owner"); assert.notEqual(f.admit("owner"), f.peer); }],
	["missing directory", 503, f => f.release.authDirectory()],
	["replaced directory", 503, async f => {
		await f.release.authDirectory();
		f.ctx.provide("authDirectory", { ...f.providers.authDirectory });
	}],
	["changed ID", 403, (_, args) => { args.request.sessionId = "second"; }],
	["changed request", 403, (_, args) => { args.request = { sessionId: "second" }; }],
	["missing ID", 403, (_, args) => { delete args.request.sessionId; }],
	["foreign ID", 403, (_, args) => { args.request.sessionId = "admin-home"; }],
]) {
	test(`session/fork: reject ${cause} during policy evaluation`, async t => {
		const f = await mutationFixture(t);
		f.grants.set("second", "owner");
		const response = await duringPolicy(f, "fork", args => change(f, args));
		if (status === 403) return deniedMutation(f, response);
		assert.equal(response.status, status);
		if (status === 503) assert.equal((await response.json()).code, "unavailable");
		assert.deepEqual(f.calls.gateway, []);
		assert.deepEqual(f.forks, []);
	});
}

test("session/fork: re-read roles even when the original Peer remains current", async t => {
	const f = await mutationFixture(t);
	const canWrite = f.providers.sessionAccess.canWrite;
	const roles = [];
	f.providers.sessionAccess.canWrite = (principal, id) => {
		roles.push(principal.roles);
		return canWrite(principal, id) && !principal.roles.includes("admin");
	};
	const response = await duringPolicy(f, "fork", () => {
		f.accounts.set("owner", { userId: "owner", roles: ["admin"] });
	});
	assert.ok(f.connection.isCurrentPeer("owner", f.peer));
	assert.deepEqual(roles.at(-1), ["admin"]);
	await deniedMutation(f, response);
});

test("session/fork: a provider swap during login stops before policy", async t => {
	const f = await mutationFixture(t), barrier = gate();
	const resolve = f.providers.auth.resolveToken;
	f.providers.auth.resolveToken = async token => { await barrier.pause(); return resolve(token); };
	const pending = f.post("fork", { request: { sessionId: "shared" } });
	try {
		await barrier.started;
		await f.release.sessionAccess();
		f.ctx.provide("sessionAccess", { ...f.providers.sessionAccess });
	} finally {
		barrier.release();
	}
	await refused(await pending, 503);
	noDispatch(f.calls);
	assert.deepEqual(f.forks, []);
});

test("session/fork: credentials must match the admitted Peer; authorization failures stay opaque", async t => {
	const f = await mutationFixture(t);
	const post = options => f.post("fork", { request: { sessionId: "shared" } }, options);
	// The mounted fixture supplies an owner cookie unless explicitly overridden.
	assert.equal((await post({ headers: { cookie: undefined } })).status, 401);
	assert.equal((await post({ headers: { cookie: "dsh_session=unknown" } })).status, 401);
	assert.equal((await post({ peer: f.admit("reader") })).status, 401);
	noDispatch(f.calls);
	const fail = () => { throw new Error("secret authorization failure"); };
	const dispose = f.auth.registerPolicy(fail);
	await refused(await post(), 503);
	dispose();
	f.providers.auth.streamPrincipalReader = () => fail;
	await refused(await post(), 503);
	f.providers.auth.streamPrincipalReader = fail;
	await refused(await post(), 503);
	f.providers.auth.resolveToken = fail;
	await refused(await post(), 503);
	assert.deepEqual(f.calls.gateway, []);
	assert.deepEqual(f.forks, []);
});

test("session/fork: the URL and source survive conflicting outer claims and asynchronous gateway consumption", async t => {
	const f = await mutationFixture(t), barrier = gate();
	f.grants.set("second", "owner");
	const invoke = f.providers.typertGateway.invoke;
	f.providers.typertGateway.invoke = async invocation => {
		await barrier.pause();
		return invoke(invocation);
	};
	const body = JSON.stringify({ method: "session/list", rpcId: "fork-1", sessionId: "second",
		payload: { args: { request: { sessionId: "shared" } } } });
	const pending = f.post("fork", {}, { body });
	try {
		await barrier.started;
		const { args } = f.calls.policy[0];
		Reflect.set(args, "request", { sessionId: "second" });
		Reflect.set(args.request, "sessionId", "second");
	} finally {
		barrier.release();
	}
	const response = await pending;
	assert.deepEqual(await response.json(), { type: "server-response", rpcId: "fork-1", result: { ok: true, value: { sessionId: "child" } } });
	assert.equal(f.calls.gateway[0].method, "fork");
	assert.equal(f.calls.gateway[0].args.request.sessionId, "shared");
	assert.deepEqual(f.forks, [["owner", "shared", "child"]]);
});

test("session/fork: native failures keep the gateway envelope and do not record a child", async t => {
	const f = await mutationFixture(t);
	f.providers.typertGateway.invoke = invocation => {
		f.calls.gateway.push(invocation);
		throw Object.assign(new Error("No completed turn."), { code: "session/fork-unavailable" });
	};
	const response = await f.post("fork", { request: { sessionId: "shared" } });
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { type: "server-response", rpcId: "m7",
		result: { ok: false, error: { code: "session/fork-unavailable", message: "No completed turn.", details: {} } } });
	assert.equal(f.calls.gateway.length, 1);
	assert.deepEqual(f.forks, []);
});

test("encoded uploads reject malformed envelopes and competing authorities before policy or storage", async t => {
	const f = await fixture(t);
	for (const method of ["GET", "HEAD", "PUT"]) await refused(await f.upload(envelope, { method, body: undefined }), 403, method);
	for (const query of ["?", target]) await refused(await f.upload(envelope, { url: encoded + query }), 403);
	await refused(await f.upload(envelope, { headers: { "content-type": "application/jsonp" } }), 415);
	await refused(await f.upload(envelope, { body: "{" }), 400);
	for (const invalid of [null, [], args, { ...envelope, type: "server-response" }, { ...envelope, rpcId: 1 },
		{ ...envelope, method: "session/uploadFileBinary" }, { ...envelope, method: undefined },
		{ ...envelope, sessionId: "shared" }, { ...envelope, payload: args }, { ...envelope, payload: { args, agentId: "shared" } },
	]) await refused(await f.upload(invalid), 403);
	const post = args => f.upload({ ...envelope, payload: { args } });
	for (const invalid of [null, [], { ...args, sessionId: "other" }, { ...args, agentId: "other", sessionId: "shared" },
		{ sessionId: "shared", request: args.request }, { request: { ...args.request, agentId: "shared" } },
		...[undefined, null, [], {}, { data: 1 }, { data: "YQ==", name: null }, { ...args.request, agentId: "other" },
			{ ...args.request, sessionId: "other" }].map(request => ({ ...args, request })),
	]) await refused(await post(invalid), 403);
	for (const agentId of [undefined, null, "", " \t", " shared ", ["shared"], 42, "other"]) {
		await refused(await post({ ...args, agentId }), 403, "POST", "not-session-owner");
	}
	await refused(await f.upload(envelope, { peer: f.admit("reader") }), 401);
	await refused(await f.upload(envelope, { peer: undefined }), 401);
	await refused(await f.upload(envelope, { peer: f.admit("reader"), headers: { cookie: "dsh_session=reader" } }), 403, "POST", "not-session-owner");
	assert.equal((await f.direct(encoded, "POST", { body: JSON.stringify(envelope) })).status, 404);
	noDispatch(f.calls);
});

test("encoded upload policy and gateway see the same arguments and Peer; preserve the native envelope", async t => {
	const f = await fixture(t);
	const response = await f.upload(envelope, { headers: { "content-type": "Application/JSON; charset=utf-8" } });
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "private, no-store");
	assert.deepEqual(await response.json(), { type: "server-response", rpcId: envelope.rpcId, result: { ok: true, value: receipt } });
	assert.deepEqual(f.calls.policy, [{ endpoint: envelope.method, args, principal: f.accounts.get("owner") }]);
	assert.equal(f.calls.gateway.length, 1);
	const invocation = f.calls.gateway[0];
	assert.equal(invocation.namespace, "fileUploads");
	assert.equal(invocation.method, "upload");
	assert.equal(invocation.args, f.calls.policy[0].args);
	assert.equal(invocation.peer, f.peer);
	const validation = { code: "session/attachment-invalid", message: "Invalid data.", details: { reason: "ATTACHMENT_INVALID" } };
	f.providers.typertGateway.invoke = () => { throw new RemoteError(validation.code, validation.message, validation.details); };
	const invalid = await f.upload({ ...envelope, payload: { args: { agentId: "shared", request: { data: "!" } } } });
	assert.deepEqual(await invalid.json(), { type: "server-response", rpcId: envelope.rpcId,
		result: { ok: false, error: validation } });
	for (const error of [new Error("secret"), new RemoteError("gateway/internal", "secret", {})]) {
		f.providers.typertGateway.invoke = () => { throw error; };
		const result = (await (await f.upload()).json()).result;
		assert.deepEqual(result, { ok: false, error: { code: "gateway/internal", message: "Request refused.", details: {} } });
	}
});

test("encoded authorization errors are opaque and do not reach the gateway", async t => {
	const f = await fixture(t);
	const dispose = f.auth.registerPolicy(async () => { throw new Error("secret policy"); });
	await refused(await f.upload(), 503);
	dispose();
	f.providers.auth.streamPrincipalReader = () => () => { throw new Error("secret login"); };
	await refused(await f.upload(), 503);
	assert.deepEqual(f.calls.gateway, []);
});

test("encoded uploads preserve independent policy refusals and never treat abstention as a writer grant", async t => {
	const f = await fixture(t), barrier = gate();
	const denial = { code: "other-policy", message: "Not permitted." };
	const dispose = f.auth.registerPolicy(() => denial);
	const refusedByPolicy = await f.upload();
	assert.equal(refusedByPolicy.status, 403);
	assert.deepEqual(await refusedByPolicy.json(), denial);
	dispose();
	f.auth.registerPolicy(barrier.pause);
	const pending = f.upload();
	await barrier.started;
	f.grants.delete("shared");
	barrier.release();
	await refused(await pending, 403, "POST", "not-session-owner");
	assert.deepEqual(f.calls.gateway, []);
});

for (const dispatcher of ["direct", "mounted", "upload"]) {
	test(`${dispatcher}: a provider replacement during login resolution cannot authorize the stale request`, async t => {
		const f = await fixture(t), barrier = gate();
		const key = { direct: "auth", mounted: "sessionAccess", upload: "authDirectory" }[dispatcher];
		const resolve = f.providers.auth.resolveToken;
		f.providers.auth.resolveToken = async token => { await barrier.pause(); return resolve(token); };
		f.register(zip, ["GET"]);
		const pending = dispatcher === "upload" ? f.upload() : f[dispatcher](zip + target, "GET");
		await barrier.started;
		await f.release[key]();
		f.ctx.provide(key, { ...f.providers[key] });
		barrier.release();
		await refused(await pending, 503);
		noDispatch(f.calls);
	});
}

for (const throws of [false, true]) {
	test(`expired login discards a pending gateway ${throws ? "failure" : "receipt"}`, async t => {
		const f = await fixture(t), barrier = gate();
		f.providers.typertGateway.invoke = async () => {
			await barrier.pause();
			if (throws) throw new Error("secret failure");
			return receipt;
		};
		const pending = f.upload();
		await barrier.started;
		f.accounts.delete("owner");
		barrier.release();
		await refused(await pending, 401);
	});
}

test("a thrown handler is opaque and an expired grant takes precedence over the failure", async t => {
	const f = await fixture(t);
	let expire = false;
	f.register(markdown, ["GET"], async () => {
		if (expire) f.accounts.delete("owner");
		throw new Error("secret failure");
	});
	await refused(await f.direct(markdown + target, "GET"), 500);
	expire = true;
	await refused(await f.mounted(markdown + target, "GET"), 401);
});

test("the shared stream pulls on demand and rechecks fresh roles before every source read", async t => {
	const f = await fixture(t);
	let pulls = 0, cancelled = false;
	f.providers.sessionAccess.canWrite = principal => principal.roles.includes("member");
	const source = new ReadableStream({
		pull(controller) { pulls++; controller.enqueue(Buffer.of(pulls)); },
		cancel() { cancelled = true; },
	}, { highWaterMark: 0 });
	f.register(zip, ["GET"], () => new Response(source));
	const response = await f.direct(zip + target, "GET");
	assert.equal(pulls, 0);
	const reader = response.body.getReader();
	assert.deepEqual([...(await reader.read()).value], [1]);
	f.accounts.set("owner", { userId: "owner", roles: [] });
	await assert.rejects(reader.read());
	assert.equal(pulls, 1);
	assert.ok(cancelled);
	assert.equal(source.locked, false);
});

for (const cause of ["membership", "peer", "disconnect", "consumer"]) {
	test(`an outstanding shared read cannot deliver after ${cause} loss or cancellation`, async t => {
		const f = await fixture(t), abort = new AbortController(), barrier = gate();
		const cancelled = Promise.withResolvers();
		const source = new ReadableStream({
			async pull(controller) { await barrier.pause(); if (cause === "membership") controller.enqueue(Buffer.from("secret")); },
			cancel() { cancelled.resolve(); },
		}, { highWaterMark: 0 });
		f.register(zip, ["GET"], () => new Response(source));
		const response = await f.direct(zip + target, "GET", { signal: abort.signal });
		const reader = response.body.getReader();
		const pending = reader.read();
		const settled = cause === "consumer" ? pending : assert.rejects(pending);
		await barrier.started;
		if (cause === "membership") {
			f.grants.delete("shared");
			barrier.release();
		} else if (cause === "peer") await f.peer.dispose();
		else if (cause === "disconnect") abort.abort();
		else await reader.cancel();
		const result = await settled;
		if (cause === "consumer") assert.deepEqual(result, { done: true, value: undefined });
		await cancelled.promise;
		barrier.release();
		assert.equal(source.locked, false);
	});
}

function beforeHeaders(f) {
	const barrier = gate();
	f.providers.auth.withPrincipal = async (principal, run) => {
		const response = await withPrincipal(principal, run);
		await barrier.pause();
		return response;
	};
	return barrier;
}

const imageRef = {
	attachmentId: "sha256:" + "a".repeat(64), mediaType: "image/png", bytes: 3, width: 80, height: 40,
	name: "fixture.png", originalDimensions: { width: 160, height: 80 },
};
const imageArgs = { request: { sessionId: "shared", attachment: imageRef } };
const imageWire = {
	type: "client-request", rpcId: "image-1", method: "session/list", sessionId: "foreign",
	payload: { args: imageArgs },
};

async function imageFixture(t, match = 0) {
	const f = await fixture(t), peer = f.admit("reader");
	const readable = new Set(["shared", "second"]);
	const hooks = {}, observations = [], pages = [];
	const calls = f.calls;
	calls.disposed = 0;
	calls.storage = 0;
	f.providers.sessionAccess.canRead = (principal, id) => principal.userId === "reader" && readable.has(id);
	f.providers.attachments = { readImage() { calls.storage++; throw new Error("Only the gateway may read storage"); } };
	f.providers.sessionQuery = {
		async observeSession(id, options) {
			observations.push({ id, options });
			if (hooks.acquire) await hooks.acquire();
			return {
				source: "live", header: { id }, cursor: Math.max(0, match), inheritedEventCount: 0,
				data: {
					async readEvents(from, to) {
						pages.push([from, to]);
						if (from === 128 && hooks.page) await hooks.page();
						return Array.from({ length: to - from }, (_, i) => {
							const seq = from + i;
							return { seq, type: "user/message", data: { content: seq === match
								? [{ type: "image", attachment: imageRef }] : [] } };
						});
					},
				},
				[Symbol.dispose]() { calls.disposed++; },
			};
		},
	};
	for (const key of ["sessionQuery", "attachments"]) f.release[key] = f.ctx.provide(key, f.providers[key]);
	f.providers.typertGateway.invoke = async invocation => {
		calls.gateway.push(invocation);
		if (hooks.native) await hooks.native();
		if (hooks.failure) throw hooks.failure;
		return { attachment: invocation.args.request.attachment, data: "YWJj" };
	};
	function post(payload = imageWire, options = {}) {
		return f.mounted("/api/session/attachment", "POST", {
			peer, headers: { cookie: "dsh_session=reader", "content-type": "application/json" },
			body: JSON.stringify(payload), ...options,
		});
	}
	t.after(() => assert.equal(calls.storage, 0, "the carrier must not preflight the image store"));
	return { ...f, peer, readable, hooks, observations, pages, post };
}

function imageDenied(response) {
	return refused(response, 403, "POST", "session-not-readable", "This session is not available to the current account.");
}

async function imageSuccess(response, direct = false) {
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "private, no-store");
	const body = await response.json();
	if (direct) assert.ok(typeof body.rpcId === "string" && body.rpcId.length);
	assert.deepEqual(body, { type: "server-response", rpcId: direct ? body.rpcId : imageWire.rpcId,
		result: { ok: true, value: { attachment: imageRef, data: "YWJj" } } });
}

for (const direct of [false, true]) {
	test(`session/attachment: read-only caller, ${direct ? "direct args" : "wire with outer decoys"}`, async t => {
		const f = await imageFixture(t, 256);
		assert.equal(f.providers.sessionAccess.canWrite(f.accounts.get("reader"), "shared"), false);
		await imageSuccess(await f.post(direct ? imageArgs : imageWire), direct);
		assert.deepEqual(f.calls.resolve, ["reader"]);
		assert.deepEqual(f.calls.policy, [{ endpoint: "session/attachment", args: imageArgs, principal: f.accounts.get("reader") }]);
		assert.equal(f.calls.gateway.length, 1);
		const invocation = f.calls.gateway[0];
		assert.equal(invocation.namespace, "session");
		assert.equal(invocation.method, "attachment");
		assert.equal(invocation.args, f.calls.policy[0].args);
		assert.equal(invocation.peer, f.peer);
		assert.deepEqual(f.observations, [{ id: "shared", options: { projectionMode: "none", signal: invocation.signal } }]);
		assert.deepEqual(f.pages, [[0, 128], [128, 256], [256, 257]]);
		assert.equal(f.calls.disposed, 1);
	});
}

test("session/attachment: neither decoys nor a recording-only policy grant a missing or unreadable target", async t => {
	const f = await imageFixture(t);
	for (const args of [null, {}, imageArgs.request, { args: imageArgs }, { ...imageArgs, agentId: "shared" },
		{ request: { ...imageArgs.request, sessionId: "foreign" } },
		{ request: { sessionId: "shared", attachmentId: imageRef.attachmentId } }]) {
		await imageDenied(await f.post({ ...imageWire, sessionId: "shared", payload: { args } }));
	}
	f.providers.sessionAccess.canRead = () => "true";
	await imageDenied(await f.post());
	f.providers.sessionAccess.canRead = () => { throw new Error("secret membership"); };
	await refused(await f.post(), 503);
	assert.deepEqual(f.observations, []);
	assert.deepEqual(f.calls.gateway, []);
});

test("session/attachment: an independent denial or policy failure stops before history", async t => {
	const f = await imageFixture(t);
	const remove = f.auth.registerPolicy(() => ({ code: "restricted", message: "Access restricted." }));
	await refused(await f.post(), 403, "POST", "restricted", "Access restricted.");
	remove();
	f.auth.registerPolicy(() => { throw new Error("secret policy"); });
	await refused(await f.post(), 503);
	assert.deepEqual(f.observations, []);
	assert.deepEqual(f.calls.gateway, []);
});

test("session/attachment: private early refusals for missing login, wrong or expired Peer and unavailable services", async t => {
	const f = await imageFixture(t);
	for (const cookie of ["", "dsh_session=missing"]) await refused(await f.post(imageWire, { headers: { cookie } }), 401);
	await refused(await f.post(imageWire, { peer: f.admit("owner") }), 401);
	await f.peer.dispose();
	await refused(await f.post(), 401);
	await f.release.attachments();
	await refused(await f.post(), 503);
	assert.deepEqual(f.observations, []);
	noDispatch(f.calls);
});

for (const [key, method] of [["sessionQuery", "observeSession"], ["attachments", "readImage"], ["typertGateway", "invoke"]]) {
	test(`session/attachment: ${key} must provide ${method}`, async t => {
		const f = await imageFixture(t);
		delete f.providers[key][method];
		await refused(await f.post(), 503);
		assert.deepEqual(f.observations, []);
		assert.deepEqual(f.calls.gateway, []);
	});
}

test("session/attachment: a readable log must contain the image; query exceptions are not misses", async t => {
	const f = await imageFixture(t, -1);
	await imageDenied(await f.post());
	assert.deepEqual(f.pages, [[0, 1]]);
	assert.equal(f.observations.length, 1);
	assert.equal(f.calls.disposed, 1);
	f.hooks.acquire = () => { throw new Error("secret query"); };
	await refused(await f.post(), 503);
	assert.deepEqual(f.calls.gateway, []);
});

test("session/attachment: keep native failures correlated, not arbitrary infrastructure diagnostics", async t => {
	const f = await imageFixture(t);
	for (const [code, message, expected] of [
		["session/attachment-invalid", "Invalid image.", "Invalid image."],
		["gateway/internal", "secret backend", "Unable to read image attachment."],
	]) {
		f.hooks.failure = new RemoteError(code, message, { reason: "secret" });
		const response = await f.post();
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "private, no-store");
		assert.deepEqual(await response.json(), { type: "server-response", rpcId: imageWire.rpcId,
			result: { ok: false, error: { code, message: expected, details: {} } } });
	}
	f.hooks.failure = Object.assign(new Error("secret infrastructure"), { code: "session/attachment-invalid" });
	await refused(await f.post(), 503);
	assert.equal(f.calls.gateway.length, 3);
});

async function pauseImage(f, phase, change, reply = new Reply()) {
	const barrier = phase === "headers" ? beforeHeaders(f) : gate();
	if (phase === "login") {
		const resolve = f.providers.auth.resolveToken;
		f.providers.auth.resolveToken = async token => {
			const principal = await resolve(token);
			await barrier.pause();
			return principal;
		};
	} else if (phase === "policy") f.auth.registerPolicy(barrier.pause);
	else if (phase !== "headers") f.hooks[phase] = barrier.pause;
	const pending = f.post(imageWire, { reply });
	try {
		assert.equal(await Promise.race([barrier.started, pending.then(() => "finished")]), undefined, `must reach ${phase}`);
		assert.equal(f.providers.sessionAccess.canRead(f.accounts.get("reader"), "shared"), true);
		const dispatched = phase === "native" || phase === "headers";
		assert.equal(f.calls.gateway.length, dispatched ? 1 : 0);
		assert.equal(f.calls.disposed, dispatched ? 1 : 0);
		assert.equal(reply.status, undefined);
		await change(f, f.calls.policy[0]?.args);
	} finally {
		barrier.release();
	}
	return pending;
}

for (const [cause, change] of [
	["session substitution", args => { args.request.sessionId = "second"; }],
	["image substitution", args => { args.request.attachment = { ...imageRef, name: "renamed" }; }],
	["nested metadata change", args => { args.request.attachment.originalDimensions.height++; }],
]) {
	test(`session/attachment: reject ${cause} by a later policy`, async t => {
		const f = await imageFixture(t);
		await imageDenied(await pauseImage(f, "policy", (_, args) => change(args)));
		assert.deepEqual(f.observations, []);
		assert.deepEqual(f.calls.gateway, []);
	});
}

test("session/attachment: equivalent key order is valid; retained arguments cannot redirect a pending scan", async t => {
	const f = await imageFixture(t);
	f.auth.registerPolicy((_, args) => {
		args.request.attachment = Object.fromEntries(Object.entries(args.request.attachment).reverse());
	});
	const response = await pauseImage(f, "acquire", (_, args) => {
		assert.throws(() => { args.request.attachment.originalDimensions.width++; }, TypeError);
		assert.throws(() => { args.request.attachment.name = "another.png"; }, TypeError);
		assert.throws(() => { args.request.sessionId = "second"; }, TypeError);
		assert.throws(() => { args.request = {}; }, TypeError);
	});
	await imageSuccess(response);
	assert.deepEqual(f.calls.gateway[0].args, imageArgs);
});

const revokeReader = f => f.readable.delete("shared");
const expireReader = f => f.accounts.delete("reader");
function replaceReader(f) {
	f.connection.disposePeerFor("reader");
	assert.notEqual(f.admit("reader"), f.peer);
}
for (const [phase, cause, status, change] of [
	["login", "replaced Peer", 401, replaceReader],
	["login", "changed query", 503, f => f.replace("sessionQuery")],
	["policy", "expired login", 401, expireReader],
	["policy", "lost membership", 403, revokeReader],
	["policy", "changed directory", 503, f => f.replace("authDirectory")],
	["acquire", "lost membership", 403, revokeReader],
	["acquire", "replaced Peer", 401, replaceReader],
	["page", "lost membership", 403, revokeReader],
	["page", "expired login", 401, expireReader],
	["page", "changed query", 503, f => f.replace("sessionQuery")],
	["page", "changed store", 503, f => f.replace("attachments")],
	["page", "unavailable image reader", 503, f => { delete f.providers.attachments.readImage; }],
	["page", "changed gateway", 503, f => f.replace("typertGateway")],
	["native", "lost membership", 403, revokeReader],
	["native", "expired login", 401, expireReader],
	["native", "changed store", 503, f => f.replace("attachments")],
	["headers", "lost membership", 403, revokeReader],
	["headers", "replaced Peer", 401, replaceReader],
	["headers", "changed gateway", 503, f => f.replace("typertGateway")],
]) {
	test(`session/attachment: ${cause} during ${phase} suppresses delivery`, async t => {
		const f = await imageFixture(t, 256);
		const response = await pauseImage(f, phase, change);
		if (status === 403) await imageDenied(response);
		else await refused(response, status);
		const dispatched = phase === "native" || phase === "headers";
		assert.equal(f.calls.gateway.length, dispatched ? 1 : 0);
		const observed = dispatched || phase === "acquire" || phase === "page";
		assert.equal(f.observations.length, observed ? 1 : 0);
		assert.equal(f.calls.disposed, f.observations.length);
		if (!dispatched) assert.deepEqual(f.pages, phase === "page" ? [[0, 128], [128, 256]] : []);
	});
}

test("session/attachment: membership loss also suppresses an authorized native error", async t => {
	const f = await imageFixture(t);
	f.hooks.failure = new RemoteError("session/attachment-invalid", "secret image error", {});
	await imageDenied(await pauseImage(f, "native", revokeReader));
	assert.equal(f.calls.gateway.length, 1);
});

for (const phase of ["acquire", "page", "native"]) {
	test(`session/attachment: mounted disconnect during ${phase} releases the observation and writes nothing`, async t => {
		const f = await imageFixture(t, 256), reply = new Reply();
		assert.equal(await pauseImage(f, phase, () => reply.destroy(), reply), undefined);
		assert.ok(f.observations[0].options.signal.aborted);
		assert.equal(f.calls.disposed, 1);
		assert.equal(f.calls.gateway.length, phase === "native" ? 1 : 0);
		if (phase !== "native") assert.deepEqual(f.pages, phase === "page" ? [[0, 128], [128, 256]] : []);
		assert.equal(reply.status, undefined);
		assert.deepEqual(reply.chunks, []);
		assert.equal(reply.writableEnded, false);
	});
}

test("session/attachment: revocation after headers destroys the response before any image bytes", async t => {
	const f = await imageFixture(t), reply = new Reply();
	reply.writeHead = (status, headers) => {
		Reply.prototype.writeHead.call(reply, status, headers);
		revokeReader(f);
	};
	await f.post(imageWire, { reply });
	assert.equal(f.calls.gateway.length, 1);
	assert.equal(reply.status, 200);
	assert.equal(reply.headers.get("cache-control"), "private, no-store");
	assert.deepEqual(reply.chunks, []);
	assert.ok(reply.destroyed);
	assert.equal(reply.writableEnded, false);
});

test("a grant lost between dispatch and writeHead suppresses native headers and cancels the response", async t => {
	const f = await fixture(t), barrier = beforeHeaders(f);
	let cancelled = false;
	f.register(zip, ["GET"], () => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: attachment }));
	const pending = f.mounted(zip + target, "GET");
	await barrier.started;
	f.grants.delete("shared");
	barrier.release();
	await refused(await pending, 403);
	assert.ok(cancelled);
});

test("a pending encoded receipt loses its grant before writeHead, with no receipt bytes", async t => {
	const f = await fixture(t), barrier = beforeHeaders(f);
	const pending = f.upload();
	await barrier.started;
	assert.equal(f.calls.gateway.length, 1);
	f.grants.delete("shared");
	barrier.release();
	await refused(await pending, 403, "POST", "not-session-owner");
});

test("the HTTP bridge checks again between stream delivery and writing a chunk", async t => {
	const f = await fixture(t), reply = new Reply();
	let delivered = false, cancelled = false;
	f.providers.sessionAccess.canWrite = () => {
		// Revoke in the microtask between the post-read check and the HTTP consumer.
		if (delivered) queueMicrotask(() => f.grants.delete("shared"));
		return f.grants.has("shared");
	};
	f.register(zip, ["GET"], () => new Response(new ReadableStream({
		pull(controller) { delivered = true; controller.enqueue(Buffer.from("secret")); },
		cancel() { cancelled = true; },
	}, { highWaterMark: 0 }), { headers: attachment }));
	await f.mounted(zip + target, "GET", { reply });
	assert.equal(reply.status, 200);
	assert.deepEqual(reply.chunks, []);
	assert.equal(reply.writableEnded, false);
	assert.ok(reply.destroyed && cancelled);
});

test("disconnect during drain cancels the source without another read, write or normal end", async t => {
	const f = await fixture(t), reply = new Reply(), blocked = Promise.withResolvers();
	let pulls = 0, cancelled = false;
	const source = new ReadableStream({
		pull(controller) { pulls++; controller.enqueue(Buffer.of(pulls)); },
		cancel() { cancelled = true; },
	}, { highWaterMark: 0 });
	f.register(zip, ["GET"], () => new Response(source));
	reply.write = chunk => {
		Reply.prototype.write.call(reply, chunk);
		blocked.resolve();
		return false;
	};
	const pending = f.mounted(zip + target, "GET", { reply });
	await blocked.promise;
	reply.destroy();
	await pending;
	assert.equal(reply.listenerCount("drain"), 0);
	assert.equal(reply.writableEnded, false);
	assert.equal(pulls, 1);
	assert.deepEqual(reply.chunks, [Buffer.of(1)]);
	assert.ok(cancelled);
	assert.equal(source.locked, false);
});
