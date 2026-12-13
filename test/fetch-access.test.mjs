import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { test } from "node:test";
import { Context } from "@deepseek-ai/cordis";
import { RemoteError } from "@deepseek-ai/dsh-typert-protocol";
import { AuthService, currentPrincipal, withPrincipal } from "../lib/core/auth.js";
import { apply } from "../lib/host/connection-enterprise.js";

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

async function fixture(t, trustedHosts = []) {
	const ctx = new Context();
	const owner = { userId: "owner", roles: ["member"] };
	const accounts = new Map([["owner", owner], ["reader", { userId: "reader", roles: ["member"] }],
		["admin", { userId: "admin", roles: ["admin"] }]]);
	const grants = new Map([["shared", "owner"], ["admin-home", "admin"]]);
	const calls = { resolve: [], policy: [], native: [], gateway: [] };
	const auth = new AuthService(new Context());
	auth.registerPolicy((endpoint, args, principal) => { calls.policy.push({ endpoint, args, principal }); });
	const providers = {
		auth: {
			async resolveToken(token) { calls.resolve.push(token); return accounts.get(token); },
			streamPrincipalReader: token => () => accounts.get(token),
			withPrincipal,
			onSessionsRevoked: listener => auth.onSessionsRevoked(listener),
			authorizeRpc: (endpoint, args) => auth.authorizeRpc(endpoint, args),
		},
		authDirectory: { listGroupsOf: () => [] },
		sessionAccess: { canWrite: (principal, id) => grants.get(id) === principal.userId },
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
	const admit = id => connection.peerForPrincipal(accounts.get(id), connection.generationOf(id));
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
		const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), { url, method, headers });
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
	return { ctx, connection, register, accounts, grants, auth, providers, release, calls, admit, peer, mounted, direct, upload };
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
	assert.deepEqual(body, { code, message: expectedMessage ?? body.message });
	assert.ok(body.message);
	assert.doesNotMatch(body.message, /secret|shared|receipt|stack/i);
}

function noDispatch(calls) {
	assert.deepEqual(calls.native, []);
	assert.deepEqual(calls.policy, []);
	assert.deepEqual(calls.gateway, []);
}

test("host endpoints refuse every web account before Fetch, RPC policy or interceptors", async t => {
	const f = await fixture(t, [trustedHost]);
	const matches = [];
	t.after(f.connection.rpc.intercept("/api", endpoint => {
		matches.push(endpoint);
		return true;
	}, () => assert.fail("unexpected interceptor dispatch")));
	const endpoints = [
		"terminal/environment", "terminal/shells", "terminal/list", "terminal/create", "terminal/rename",
		"terminal/handBack", "terminal/close", "terminal/unknown", "terminal/", "terminal/nested/verb",
		"workspaceFiles/read", "workspaceFiles/readBytes", "workspaceFiles/stat", "workspaceFiles/list",
		"workspaceFiles/search", "workspaceFiles/unknown",
		"desktopFiles/canOpen", "desktopFiles/applications", "desktopFiles/open", "desktopFiles/unknown",
		"settings/openSettingsDocument", "session/openWorkspacePath",
	];
	const blocked = (response, verb) => refused(response, 403, verb, "forbidden", "Request refused.");
	for (const id of ["owner", "reader", "admin"]) {
		const request = { sessionId: id === "admin" ? "admin-home" : "shared" };
		const body = JSON.stringify({ ...envelope, method: "session/list", payload: { args: { request } } });
		for (const authority of [host, trustedHost]) {
			const options = { peer: f.admit(id), headers: { host: authority, cookie: `dsh_session=${id}` } };
			for (const send of [f.direct, f.mounted]) {
				for (const endpoint of endpoints) {
					await blocked(await send(`/api/${endpoint}?method=session/search&sessionId=foreign`, "POST", { ...options, body }));
				}
				await blocked(await send("/api/terminal/list", "POST", { ...options, body: "{" }));
				await blocked(await send("/api/desktopFiles/open", "HEAD", options), "HEAD");
			}
		}
	}
	for (const channel of ["/api", "/other"]) {
		const shared = f.connection.createSharedFetchHandler(channel);
		await blocked(await shared.fetch(new Request(`http://${host}${channel}/terminal/list`)), "GET");
	}

	// A registered but unreviewed Fetch operation would also refuse, but only after resolving the login.
	const path = "/api/terminal/list";
	const verbs = ["GET", "HEAD", "POST"];
	f.register(path, verbs);
	for (const send of [f.direct, f.mounted]) {
		for (const verb of verbs) await blocked(await send(path, verb), verb);
	}
	noDispatch(f.calls);
	assert.deepEqual(f.calls.resolve, []);
	assert.deepEqual(matches, []);

	assert.equal((await f.direct("/api/terminalOther/list", "POST")).status, 404);
	assert.deepEqual(matches, ["terminalOther/list"]);
	noDispatch(f.calls);
});

test("mounted picker stays loopback-only; ordinary siblings dispatch by URL, not body method", async t => {
	const f = await fixture(t, [trustedHost]);
	const picker = ["directoryPicker/pick", "directoryPicker/list", "directoryPicker/createDirectory"];
	const args = { request: { sessionId: "shared" } };
	const body = JSON.stringify({ ...envelope, method: "terminal/list", payload: { args } });
	const post = (endpoint, host) => f.mounted(`/api/${endpoint}`, "POST", { headers: { host }, body });
	for (const endpoint of picker) {
		const response = await post(endpoint, trustedHost);
		assert.equal(response.status, 403);
		assert.equal(await response.text(), "forbidden");
	}
	noDispatch(f.calls);
	assert.deepEqual(f.calls.resolve, []);

	async function allowed(endpoint, authority) {
		const response = await post(endpoint, authority);
		assert.equal(response.status, 200);
		assert.deepEqual((await response.json()).result, { ok: true, value: receipt });
		assert.deepEqual(f.calls.policy.shift(), { endpoint, args, principal: f.accounts.get("owner") });
		const invocation = f.calls.gateway.shift();
		assert.equal(`${invocation.namespace}/${invocation.method}`, endpoint);
		assert.deepEqual(invocation.args, args);
		assert.equal(invocation.peer, f.peer);
	}
	for (const endpoint of picker) await allowed(endpoint, host);
	await allowed("terminalOther/list", trustedHost);
	await allowed("settings/openSettingsDocumentOther", trustedHost);
	noDispatch(f.calls);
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

test("the body limit and GET/HEAD body rejection run before dispatch; unrelated RPCs keep the fallback", async t => {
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
	assert.deepEqual((await sibling.json()).result, { ok: true, value: receipt });
	assert.equal(f.calls.gateway[0].method, "sibling");
	assert.equal(f.calls.gateway[0].peer, f.peer);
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

async function mutationFixture(t) {
	const f = await fixture(t);
	const forks = [];
	f.providers.sessionAccess.recordFork = (principal, source, child) => forks.push([principal.userId, source, child]);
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
