/**
 * Enterprise /api carrier: local-accounts authentication fence, pre-dispatch
 * RPC authorization, index-read visibility projection, and per-principal
 * stream filtering. Replaces the stock connection row for enterprise
 * deployments; the stock row is disabled in cordis.patch.yml.
 *
 * The carrier owns the /api prefix route, provides a minimal `connection`
 * service for downstream packages, and delegates RPC dispatch to the Typert
 * Gateway's public `invoke()` method.
 * @module @duiba/dsh-web-enterprise/host/connection-enterprise
 */
import { Service } from "@deepseek-ai/cordis";
import { RpcId, clientRequestSchema, API_PATH, Peer } from "@deepseek-ai/dsh-client-connection";
import { randomUUID } from "node:crypto";
import z from "@deepseek-ai/schemastery";

//#region lib/types/api-request-trust.js
function header(headers, name) {
	if (headers instanceof Headers) return headers.get(name) ?? void 0;
	const value = headers[name];
	return typeof value === "string" ? value : void 0;
}
function parseAuthority(authority) {
	try {
		return new URL(`http://${authority}`);
	} catch {
		return;
	}
}
function isLoopbackHostname(hostname) {
	if (hostname === "localhost" || hostname === "[::1]") return true;
	const parts = hostname.split(".");
	return parts.length === 4 && parts[0] === "127" && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}
function canonicalAuthority(entry, entryUrl) {
	const port = entryUrl.port !== "" ? entryUrl.port : new URL(`https://${entry}`).port;
	return port === "" ? entryUrl.hostname : `${entryUrl.hostname}:${port}`;
}
function assertTrustedAuthority(entry) {
	const entryUrl = parseAuthority(entry);
	if (entryUrl !== void 0 && canonicalAuthority(entry, entryUrl) === entry.toLowerCase()) return;
	throw new Error(`client-connection: trustedHosts entry ${JSON.stringify(entry)} is not a bare host[:port] authority`);
}
function isTrustedAuthority(hostUrl, trustedHosts) {
	return trustedHosts.some((entry) => {
		const entryUrl = parseAuthority(entry);
		if (entryUrl === void 0) return false;
		return canonicalAuthority(entry, entryUrl) === entryUrl.hostname ? entryUrl.hostname === hostUrl.hostname : entryUrl.host === hostUrl.host;
	});
}
function isTrustedApiRequest(request, trustedHosts) {
	const host = header(request.headers, "host");
	if (host === void 0) return false;
	const hostUrl = parseAuthority(host);
	if (hostUrl === void 0) return false;
	if (!isLoopbackHostname(hostUrl.hostname) && !isTrustedAuthority(hostUrl, trustedHosts)) return false;
	if (header(request.headers, "sec-fetch-site") === "cross-site") return false;
	const origin = header(request.headers, "origin");
	if (origin === void 0) return true;
	try {
		return new URL(origin).host === hostUrl.host;
	} catch {
		return false;
	}
}
//#endregion

//#region lib/types/index.js
/** Stable Cordis plugin name. */
const name = "client-connection-enterprise";

/**
 * enterprise: Session-cookie name carrying the auth token.
 */
const AUTH_COOKIE_NAME = "dsh_session";

/** Headroom for RPC JSON fields around aggregate base64 image payloads. */
const REQUEST_ENVELOPE_HEADROOM_BYTES = 1024 * 1024;

const DEFAULT_MAX_REQUEST_BODY_BYTES = 300 * 1024 * 1024;

function assertImageBodyCapacity(ctx, maxRequestBodyBytes) {
	const attachments = ctx.get("attachments");
	if (attachments === void 0) return;
	const requiredImageBodyBytes = Math.ceil(attachments.imageLimits.maxMessageImageBytes * 4 / 3) + REQUEST_ENVELOPE_HEADROOM_BYTES;
	if (maxRequestBodyBytes < requiredImageBodyBytes) {
		throw new Error(`client-connection-enterprise maxRequestBodyBytes (${String(maxRequestBodyBytes)}) must be at least ${String(requiredImageBodyBytes)} for the configured aggregate image limit`);
	}
}

/** Services required before providing Connection. */
const inject = ["webServer"];

/** Plugin config: the deployment's non-loopback serving authorities. */
const Config = z.object({
	trustedHosts: z.array(String).default([]),
	maxRequestBodyBytes: z.natural().min(1).default(DEFAULT_MAX_REQUEST_BODY_BYTES)
});

/**
 * enterprise: Methods gated to loopback even on a trusted-host deployment.
 */
const PRIVILEGED_METHODS = new Set([
	"directoryPicker/pick",
	"directoryPicker/list",
	"directoryPicker/createDirectory",
	"session/openWorkspacePath",
	"settings/openSettingsDocument",
]);

/**
 * enterprise: Index-read methods whose response rows are filtered.
 */
const ENTERPRISE_INDEX_READS = new Set([
	"session/list",
	"session/search",
	"dynamicCordisRunner/inventory",
]);

/** Narrow the generic access Service to the Enterprise Workspace-create extension. */
function workspaceCreationAccess(access) {
	const candidate = access;
	return typeof candidate.completeWorkspaceCreation === "function" && typeof candidate.cancelWorkspaceCreation === "function" ? candidate : void 0;
}

/** Decode the standard Workspace-create result. */
async function workspaceCreateResult(response) {
	let body;
	try { body = await response.clone().json(); } catch { return; }
	if (body === null || typeof body !== "object") return void 0;
	const result = body.result;
	if (result === null || typeof result !== "object") return void 0;
	const record = result;
	if (record.ok === false) return { ok: false };
	if (record.ok !== true || record.value === null || typeof record.value !== "object") return void 0;
	const value = record.value;
	if (value.workspace === null || typeof value.workspace !== "object" || typeof value.created !== "boolean") return void 0;
	const workspaceId = value.workspace.workspaceId;
	return typeof workspaceId === "string" ? { ok: true, workspaceId, created: value.created } : void 0;
}

/** Read one response body as text and parse the success-branch envelope.
 * Returns the raw text alongside the parsed envelope so callers can reuse it
 * without re-reading the (now consumed) response body. */
async function readSuccessEnvelope(response) {
	const text = await response.text();
	let body;
	try { body = JSON.parse(text); } catch { return { text }; }
	if (typeof body !== "object" || body === null) return { text };
	const { rpcId, result } = body;
	if (typeof rpcId !== "string" || typeof result !== "object" || result === null) return { text };
	const record = result;
	if (record.ok !== true || typeof record.value !== "object" || record.value === null) return { text };
	return { text, rpcId, value: record.value };
}

/** Re-serialize one rewritten envelope as a full wire response. */
function encodeEnvelope(rpcId, value, source) {
	return new Response(JSON.stringify({
		type: "server-response",
		rpcId,
		result: { ok: true, value }
	}), {
		status: source.status,
		headers: { "content-type": "application/json" }
	});
}

/**
 * enterprise: Project one index-read response onto the caller's visibility.
 */
async function projectIndexRead(access, principal, method, response) {
	const envelope = await readSuccessEnvelope(response);
	if (envelope.rpcId === void 0) return new Response(envelope.text, {
		status: response.status,
		headers: response.headers
	});
	if (method === "dynamicCordisRunner/inventory") {
		const next = envelope.value.filter((row) => access.canRead(principal, row.agentId));
		return encodeEnvelope(envelope.rpcId, next, response);
	}
	const value = envelope.value;
	if (value === null || typeof value !== "object" || !Array.isArray(value.items)) return new Response(envelope.text, {
		status: response.status,
		headers: response.headers
	});
	return encodeEnvelope(envelope.rpcId, {
		...value,
		items: access.filterRows(principal, value.items)
	}, response);
}

/**
 * enterprise: Cancel a pending workspace creation after a gateway failure.
 */
function workspaceCreationFailure(access, principal) {
	const creation = workspaceCreationAccess(access);
	if (creation !== void 0) creation.cancelWorkspaceCreation(principal);
}

/**
 * enterprise: Complete or cancel a pending workspace creation from the
 * success-path response envelope. Returns the original response unchanged
 * when no creation bookkeeping is required.
 */
async function completeWorkspaceCreation(access, principal, response) {
	const creation = workspaceCreationAccess(access);
	if (creation === void 0) return response;
	if (!response.ok) { creation.cancelWorkspaceCreation(principal); return response; }
	const result = await workspaceCreateResult(response);
	if (result?.ok === false) { creation.cancelWorkspaceCreation(principal); return response; }
	if (result === void 0) {
		creation.cancelWorkspaceCreation(principal);
		throw new Error("workspace/create returned an invalid success envelope");
	}
	await creation.completeWorkspaceCreation(principal, result.workspaceId, result.created);
	return response;
}

/**
 * enterprise: Record session creation/fork ledger entries from the success
 * envelope, then re-encode the (possibly rewritten) envelope.
 */
async function recordSessionLedger(access, principal, method, payload, response) {
	const envelope = await readSuccessEnvelope(response);
	if (envelope.rpcId === void 0) return new Response(envelope.text, {
		status: response.status,
		headers: response.headers
	});
	const outer = payload ?? {};
	const requestRecord = typeof outer.payload === "object" && outer.payload !== null ? outer.payload : outer;
	const sessionId = envelope.value.sessionId;
	if (typeof sessionId === "string") if (method === "session/create") {
		const workspaceId = requestRecord.workspaceId;
		if (typeof workspaceId === "string") await access.recordCreatedSession(principal, sessionId, workspaceId);
	} else {
		const sourceSessionId = requestRecord.sessionId;
		if (typeof sourceSessionId === "string") await access.recordFork(principal, sourceSessionId, sessionId);
	}
	return encodeEnvelope(envelope.rpcId, envelope.value, response);
}

/** Read the session token from a Cookie header. */
function readSessionCookie(header) {
	if (header === void 0) return void 0;
	for (const part of header.split(";")) {
		const eq = part.indexOf("=");
		if (eq < 0) continue;
		const key = part.slice(0, eq).trim();
		if (key === AUTH_COOKIE_NAME) return part.slice(eq + 1).trim();
	}
	return void 0;
}

/**
 * Bridge one node:http request to the fetch-shaped handler.
 */
async function bridge(req, res, apiHandler, maxRequestBodyBytes = DEFAULT_MAX_REQUEST_BODY_BYTES) {
	const abort = new AbortController();
	res.on("close", () => { if (!res.writableEnded) abort.abort(); });
	const declaredLength = req.headers["content-length"];
	if (declaredLength !== void 0 && Number(declaredLength) > maxRequestBodyBytes) {
		res.writeHead(413, { connection: "close" });
		res.end();
		req.destroy();
		return;
	}
	const chunks = [];
	let received = 0;
	for await (const chunk of req) {
		const buffer = chunk;
		received += buffer.byteLength;
		if (received > maxRequestBodyBytes) {
			res.writeHead(413, { connection: "close" });
			res.end();
			req.destroy();
			return;
		}
		chunks.push(buffer);
	}
	const request = new Request(new URL(req.url ?? "/", "http://dsh.internal"), {
		method: req.method ?? "GET",
		headers: Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === "string")),
		...chunks.length > 0 ? { body: Buffer.concat(chunks) } : {},
		signal: abort.signal
	});
	const response = await apiHandler.fetch(request);
	res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
	if (response.body === null) { res.end(); return; }
	for await (const chunk of response.body) if (!res.write(chunk)) await new Promise((resolve) => {
		const done = () => { res.off("drain", done); res.off("close", done); resolve(); };
		res.once("drain", done);
		res.once("close", done);
	});
	res.end();
}

/**
 * Minimal connection service for downstream packages that inject `connection`.
 * Provides `fetch.register`, `rpc.intercept`, `allowsRemoteAuthorities`,
 * `requestRejection`, and `admit` — the surface consumed by file-upload,
 * session-log-export, directory-picker, and open-in-app.
 */
class EnterpriseConnectionService extends Service {
	constructor(ctx, trustedHosts) {
		super(ctx, "connection");
		this._trustedHosts = trustedHosts;
		this._fetchRoutes = new Map();
		this._interceptors = new Map();
		this._browserPeer = new Peer(ctx, { principal: { kind: "owner" } });
	}

	get allowsRemoteAuthorities() {
		return this._trustedHosts.length > 0;
	}

	get fetch() {
		const self = this;
		return {
			register(route) {
				self._fetchRoutes.set(route.path, route);
				return () => { self._fetchRoutes.delete(route.path); };
			}
		};
	}

	get rpc() {
		const self = this;
		return {
			handle(channel, handler) {
				// Channel registration: not used by downstream packages in practice.
				return () => {};
			},
			intercept(channel, matches, handler) {
				self._interceptors.set(channel, { matches, handler });
				return () => { self._interceptors.delete(channel); };
			}
		};
	}

	get browserPeer() {
		return this._browserPeer;
	}

	requestRejection(request) {
		if (!isTrustedApiRequest(request, this._trustedHosts)) return 403;
		return void 0;
	}

	admit(request) {
		if (!isTrustedApiRequest(request, this._trustedHosts)) return { rejection: 403 };
		return { peer: this._browserPeer };
	}

	/**
	 * Look up an exact fetch route by pathname and method. Returns the route
	 * when it matches, otherwise undefined.
	 * @param pathname - URL pathname.
	 * @param method - HTTP method.
	 * @returns matching route or undefined.
	 */
	matchFetchRoute(pathname, method) {
		const route = this._fetchRoutes.get(pathname);
		return route !== void 0 && route.methods.includes(method) ? route : void 0;
	}

	createPeer(options) {
		return new Peer(this.ctx, options);
	}

	admitConnection(request) {
		const admission = this.admit(request);
		if ("rejection" in admission) return admission;
		return { peer: admission.peer, release: () => Promise.resolve() };
	}

	createSharedFetchHandler(channel) {
		const self = this;
		return {
			requestBodyMode: () => "buffered",
			async fetch(request) {
				const pathname = new URL(request.url).pathname;
				// Check exact fetch routes first.
				const route = self.matchFetchRoute(pathname, request.method);
				if (route !== void 0) return route.fetch(request);
				// Check RPC interceptors.
				const endpoint = pathname.startsWith(channel + "/") ? pathname.slice(channel.length + 1) : void 0;
				if (endpoint !== void 0) {
					for (const [, interceptor] of self._interceptors) {
						if (interceptor.matches(endpoint)) {
							return interceptor.fetchHandler
								? interceptor.fetchHandler.fetch(request)
								: new Response("not found", { status: 404 });
						}
					}
				}
				return new Response("not found", { status: 404 });
			}
		};
	}
}

/**
 * Mounts the API carrier with enterprise admission control.
 * @param ctx - host plugin context.
 * @param config - resolved plugin config.
 */
function apply(ctx, config) {
	const trustedHosts = config?.trustedHosts ?? [];
	const maxRequestBodyBytes = config?.maxRequestBodyBytes ?? DEFAULT_MAX_REQUEST_BODY_BYTES;
	for (const entry of trustedHosts) assertTrustedAuthority(entry);
	if (ctx.get("attachments") !== void 0) assertImageBodyCapacity(ctx, maxRequestBodyBytes);

	// Provide the connection service for downstream packages.
	void ctx.plugin(EnterpriseConnectionService, trustedHosts);

	/** Resolve the enterprise principal from the dsh_session cookie. */
	async function resolvePrincipal(request) {
		const auth = ctx.get("auth");
		if (auth === void 0) return void 0;
		const headers = request.headers instanceof Headers
			? Object.fromEntries(request.headers.entries())
			: request.headers;
		const token = readSessionCookie(headers["cookie"] ?? headers["Cookie"]);
		if (token === void 0) return void 0;
		return await auth.resolveToken(token);
	}

	/** Create the fetch handler that dispatches through the gateway. */
	const fetchHandler = {
		async fetch(request) {
			const requestUrl = new URL(request.url);
			const pathname = requestUrl.pathname;
			const method = pathname.startsWith("/api/") ? pathname.slice(5) : void 0;

			// Loopback gate for privileged methods.
			if (method !== void 0 && PRIVILEGED_METHODS.has(method) && !isTrustedApiRequest(request, [])) {
				return new Response("forbidden", { status: 403 });
			}
			// Consult exact fetch routes registered by downstream packages BEFORE RPC dispatch.
			// dsh-client-file-upload registers /api/session/uploadFileBinary (streaming),
			// session-controller media-references register their own routes.
			const connectionService = ctx.get("connection");
			if (connectionService !== void 0 && connectionService.matchFetchRoute !== void 0) {
				const route = connectionService.matchFetchRoute(pathname, request.method);
				if (route !== void 0) return route.fetch(request);
			}

			// Resolve the enterprise principal.
			const principal = await resolvePrincipal(request);
			const auth = ctx.get("auth");
			if (auth === void 0 || principal === void 0) {
				return new Response(JSON.stringify({
					code: "unauthenticated",
					message: "authentication required"
				}), { status: 401, headers: { "content-type": "application/json" } });
			}

			// Run dispatch inside the auth principal scope so ctx.auth.currentPrincipal() works.
			return await auth.withPrincipal(principal, async () => {
				let payload;
				if (request.method === "POST") {
					try { payload = await request.clone().json(); } catch { payload = void 0; }
				}

				if (method !== void 0) {
					if (method === "session/list" || method === "session/search") {
						await ctx.get("sessionAccess")?.prepareWorkspaceList(principal);
					}
					const rejection = await auth.authorizeRpc(method, payload);
					if (rejection !== void 0) return new Response(JSON.stringify({
						code: rejection.code,
						message: rejection.message
					}), { status: 403, headers: { "content-type": "application/json" } });
				}

				// Dispatch through the gateway's public invoke() with an enterprise Peer.
				const gateway = ctx.get("typertGateway");
				if (gateway === void 0 || method === void 0) {
					return new Response("not found", { status: 404 });
				}

				// Parse the endpoint into namespace/method.
				const slashAt = method.indexOf("/");
				if (slashAt < 0) {
					return new Response("not found", { status: 404 });
				}
				const namespace = method.slice(0, slashAt);
				const methodName = method.slice(slashAt + 1);

				// Create an enterprise Peer for this request.
				const peer = new Peer(ctx, { principal: { kind: "owner", ...principal }, interactions: "answer" });

				let response;
				try {
					// The runtime client sends {type, rpcId, method, payload:{args:{...}}}; unwrap one more level
					// so gateway.invoke receives the business args object, not the wrapper.
					const envelope = (payload !== null && typeof payload === "object" && "payload" in payload && payload.payload !== null && typeof payload.payload === "object")
						? payload.payload
						: (payload !== null && typeof payload === "object" ? payload : {});
					const args = (envelope !== null && typeof envelope === "object" && "args" in envelope && envelope.args !== null && typeof envelope.args === "object")
						? envelope.args
						: envelope;

					const result = await gateway.invoke({
						namespace,
						method: methodName,
						args,
						peer,
						signal: request.signal,
					});

					const rpcId = RpcId(typeof payload?.rpcId === "string" ? payload.rpcId : randomUUID());
					response = new Response(JSON.stringify({
						type: "server-response",
						rpcId,
						result: { ok: true, value: result }
					}), { status: 200, headers: { "content-type": "application/json" } });
				} catch (error) {
					if (method === "workspace/create") {
						const access = ctx.get("sessionAccess");
						if (access !== void 0) workspaceCreationFailure(access, principal);
					}
					const rpcId = RpcId(typeof payload?.rpcId === "string" ? payload.rpcId : randomUUID());
					const code = error?.code ?? "gateway/internal";
					const message = error instanceof Error ? error.message : String(error);
					response = new Response(JSON.stringify({
						type: "server-response",
						rpcId,
						result: { ok: false, error: { code, message, details: {} } }
					}), { status: 200, headers: { "content-type": "application/json" } });
				}
				// Dispose the per-request Peer: it is request-scoped, and its scope fiber
				// would otherwise leak under the plugin context.
				await peer.dispose();

				const access = ctx.get("sessionAccess");
				if (access === void 0 || method === void 0) return response;

				if (method === "workspace/create") return completeWorkspaceCreation(access, principal, response);

				if (!response.ok) return response;

				if (method === "session/create" || method === "session/fork") return recordSessionLedger(access, principal, method, payload, response);

				if (ENTERPRISE_INDEX_READS.has(method)) return projectIndexRead(access, principal, method, response);
				return response;
			});
		}
	};

	// Register the /api prefix route.
	const route = {
		kind: "prefix",
		path: API_PATH,
		handler: async (req, res) => {
			if (!isTrustedApiRequest(req, trustedHosts)) {
				res.writeHead(403);
				res.end("forbidden");
				return;
			}
			await bridge(req, res, fetchHandler, maxRequestBodyBytes);
		}
	};
	ctx.effect(() => ctx.webServer.register(route), "client-connection-enterprise: /api route");
}
//#endregion

export { API_PATH, Config, apply, assertTrustedAuthority, inject, isTrustedApiRequest, name };