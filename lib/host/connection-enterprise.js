/**
 * Enterprise /api carrier: local-accounts authentication fence, pre-dispatch
 * RPC authorization, index-read visibility projection, and per-principal
 * stream admission. Replaces the stock connection row for enterprise
 * deployments; the stock row is disabled in cordis.patch.yml.
 *
 * The carrier owns the /api prefix route, provides a minimal `connection`
 * service for downstream packages, and delegates RPC dispatch to the Typert
 * Gateway's public `invoke()` method.
 * @module @duiba/dsh-web-enterprise/host/connection-enterprise
 */
import { Service } from "@deepseek-ai/cordis";
import { REMOTE_STREAM_MUX_PATH, parseRemoteEventResult } from "@deepseek-ai/dsh-api-gateway/stream-protocol";
import { createEnterpriseMux } from "./enterprise-mux.js";
import { ATTACHMENT_DENIAL, ATTACHMENT_RPC, attachmentRequest, checkImageHistory, sameImageRef } from "./session-attachments.js";
import {
	READ_DENIAL, WORKSPACE_DENIAL, WORKSPACE_REQUIRED, canManageTarget, canMoveSession, creationWorkspace,
	isBoundOperation, unaryTarget, unaryTargetRule, workspaceCreateScope
} from "./session-mutations.js";
import { providerOf } from "./stream-authority.js";
import { nonemptyId, projectWorkspaceResult, shape } from "./stream-access.js";
import { NOTICE_NAMESPACE, isWebCatalog, isWebSettingsEndpoint, isWebSettingsRequest, noticeRevision, projectWebSettings } from "./web-settings.js";
import { protectResponse, refuse, sendResponse } from "./writer-response.js";
import { RpcId, API_PATH, Peer } from "@deepseek-ai/dsh-client-connection";
import { remoteErrorOf } from "@deepseek-ai/dsh-typert-protocol";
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
]);

// Neither loopback nor an admitted owner Peer grants web access to the host.
const blockedFamilies = new Set([
	"terminal", "workspaceFiles", "desktopFiles", "sessionReferenceResolver", "fileReferences",
	"pluginManager", "pluginInventory", "pluginRegistryProbe", "actionCards", "pluginRecommendations",
	"officeKit", "subagents", "job", "dynamicCordisRunner", "deepseekChatImport", "schedule",
	"account", "connectorAccounts", "mcpManager",
]);
const blockedMethods = new Set([
	"session/openWorkspacePath", "workspace/archiveAllSessions", "workspace/initializeDefault",
	"agentPresets/read", "deviceHub/list", "deviceHub/requestLogout", "llm/discoverModels",
]);
function isBlockedHostEndpoint(endpoint) {
	const at = endpoint.indexOf("/");
	return blockedMethods.has(endpoint) || (at >= 0 && endpoint !== "dynamicCordisRunner/inventory" &&
		blockedFamilies.has(endpoint.slice(0, at)));
}

/**
 * enterprise: Index-read methods whose response rows are filtered.
 */
const ENTERPRISE_INDEX_READS = new Set([
	"session/list",
	"session/search",
	"dynamicCordisRunner/inventory",
]);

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
 * Admitted-Peer side table: the webserver hands the route handler the Peer
 * it admitted; the fetch dispatcher reads it back so one request never
 * mints a second identity. WeakMap: entries die with the Request.
 */
const ADMITTED_PEERS = new WeakMap();

const UPLOAD_RPC = "fileUploads/upload";
const FETCH_RULES = new Map([
	["/api/session/uploadFileBinary", { methods: ["POST"], keys: ["sessionId", "name", "mediaType"] }],
	["/api/session.markdown", { methods: ["GET", "HEAD"], keys: ["sessionId"] }],
	["/api/session.export", { methods: ["GET", "HEAD"], keys: ["sessionId", "includeDescendants"] }],
]);

function registerFetchRoute(owner, routes, route) {
	const { path, methods, requestBody, fetch } = route ?? {};
	if (typeof path !== "string" || !path.startsWith("/api/") || path === `/api/${UPLOAD_RPC}` ||
		path.slice(5).split("/").some(part => part === "." || part === ".." || !/^[A-Za-z0-9_$.-]+$/.test(part))) {
		throw new Error("connection: invalid or reserved exact Fetch path");
	}
	if (!Array.isArray(methods) || !methods.length ||
		!["buffered", "streaming"].includes(requestBody) || typeof fetch !== "function") {
		throw new Error(`connection: invalid exact Fetch route ${path}`);
	}
	const record = { path, methods: new Set(methods), requestBody, fetch };
	if (record.methods.size !== methods.length) throw new Error(`connection: repeated method for ${path}`);
	for (const method of record.methods) {
		if (!["GET", "HEAD", "POST"].includes(method)) throw new Error(`connection: invalid method for ${path}`);
	}
	const dispose = owner.effect(() => {
		if (routes.has(path)) throw new Error(`connection: exact Fetch route ${path} is already registered`);
		routes.set(path, record);
		return () => { if (routes.get(path) === record) routes.delete(path); };
	}, `client-connection-enterprise: ${path} Fetch route`);
	return async () => { await dispose(); };
}

/**
 * Extract the business arguments from one decoded client-request body.
 * rc.1 sends {type, rpcId, method, payload:{args:{...}}}; the gateway's
 * remoteRequest() then requires payload to be exactly {args}. Authorization,
 * ledger recording, and gateway dispatch must all read the SAME object —
 * a breadth-first envelope scan would let a conflicting outer field
 * authorize a different session than the one dispatched.
 * @param payload - the decoded request body (may be undefined).
 * @returns the business args object, or an empty object when absent.
 */
function businessArgsOf(payload) {
	if (payload === null || typeof payload !== "object") return {};
	const envelope = "payload" in payload && payload.payload !== null && typeof payload.payload === "object"
		? payload.payload
		: payload;
	if (envelope === null || typeof envelope !== "object") return {};
	return "args" in envelope && envelope.args !== null && typeof envelope.args === "object"
		? envelope.args
		: envelope;
}

/**
 * Bridge one node:http request to the fetch-shaped handler.
 * @param req - the incoming request.
 * @param res - the outgoing response.
 * @param apiHandler - the fetch-shaped dispatcher.
 * @param maxRequestBodyBytes - body cap.
 * @param admittedPeer - the Peer the webserver admission layer admitted for
 *   this request (rc.1 passes it to route handlers); carried into the fetch
 *   request so dispatch reuses the admitted identity instead of reminting.
 */
async function bridge(req, res, apiHandler, maxRequestBodyBytes = DEFAULT_MAX_REQUEST_BODY_BYTES, admittedPeer) {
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
	if (res.destroyed) return;
	const method = (req.method ?? "GET").toUpperCase();
	// Fetch rejects these methods at construction, before route dispatch.
	if (method === "CONNECT" || method === "TRACE" || method === "TRACK") return sendResponse(res, refuse(403, method));
	if (received && (method === "GET" || method === "HEAD")) return sendResponse(res, refuse(400, method));
	const request = new Request(new URL(req.url ?? "/", "http://dsh.internal"), {
		method,
		headers: Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === "string")),
		body: received ? chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, received) : void 0,
		signal: abort.signal
	});
	// Carry the admitted Peer out-of-band: Request has no field for it and
	// the fetch handler must not mint a second identity for this request.
	if (admittedPeer !== void 0) ADMITTED_PEERS.set(request, admittedPeer);
	await sendResponse(res, await apiHandler.fetch(request));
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
		this._owner = ctx;
		this._trustedHosts = trustedHosts;
		this._fetchRoutes = new Map();
		this._interceptors = new Map();
		this._browserPeer = new Peer(ctx, { principal: { kind: "owner" } });
		/**
		 * One live Peer per userId: {peer, generation}. The webserver
		 * admission listener must return a Peer synchronously, so per-request
		 * Peers cannot be created there; the cache keeps a single live Peer per
		 * logged-in identity. The gateway's `$events/result` dispatch checks
		 * the SAME Peer object as the subscribed stream, so per-request Peers
		 * would break approval/question delivery on rc.1. Revocation bumps
		 * the user's generation: an in-flight request that resolved its
		 * principal before the revocation carries the old generation and is
		 * refused instead of reminting a live Peer; a later fresh login (new
		 * generation) mints normally. Entries are disposed with the service
		 * context.
		 */
		this._principalPeers = new Map();
		/** Revoked userIds, cleared on the user's next successful admission. */
		this._revoked = new Set();
	}

	/**
	 * The live Peer speaking for one principal, created on first use.
	 * @param principal - the resolved enterprise principal.
	 * @param generation - the principal's cache generation at resolution time.
	 * @returns the principal's Peer, or undefined when the principal was
	 *   revoked after resolution or the generation is stale — callers fail closed.
	 */
	peerForPrincipal(principal, generation) {
		const entry = this._principalPeers.get(principal.userId);
		if (entry !== void 0 && entry.generation !== generation) return void 0;
		if (entry !== void 0 && entry.peer !== void 0) return entry.peer;
		const peer = new Peer(this.ctx, { principal: { kind: "owner", ...principal }, interactions: "answer" });
		this._principalPeers.set(principal.userId, { peer, generation });
		this._revoked.delete(principal.userId);
		return peer;
	}

	// Eviction takes effect before asynchronous disposal aborts the Peer.
	isCurrentPeer(userId, peer) {
		return !!peer && this._principalPeers.get(userId)?.peer === peer &&
			peer.principal.kind === "owner" && peer.principal.userId === userId && !peer.signal.aborted;
	}

	/**
	 * The current cache generation for one user (0 before any revocation).
	 * @param userId - the user's id.
	 * @returns the generation an admission resolved against.
	 */
	generationOf(userId) {
		const entry = this._principalPeers.get(userId);
		return entry === void 0 ? 0 : entry.generation;
	}

	/**
	 * Whether one user is currently revoked (no live Peer until re-admission).
	 * @param userId - the user's id.
	 * @returns true while the revocation stands.
	 */
	isRevoked(userId) {
		return this._revoked.has(userId);
	}

	/**
	 * Evict and dispose one principal's Peer and bump the user's generation so
	 * no in-flight request can remint the revoked identity. Called on session
	 * revocation (logout, disable, delete, admin revoke) and session expiry.
	 * @param userId - the revoked user's id.
	 */
	disposePeerFor(userId) {
		const entry = this._principalPeers.get(userId);
		const generation = entry === void 0 ? 1 : entry.generation + 1;
		this._principalPeers.set(userId, { peer: void 0, generation });
		this._revoked.add(userId);
		if (entry !== void 0 && entry.peer !== void 0) void entry.peer.dispose();
	}

	get allowsRemoteAuthorities() {
		return this._trustedHosts.length > 0;
	}

	get fetch() {
		// Cordis binds this.ctx to the plugin reading the service.
		const owner = this.ctx;
		return { register: route => registerFetchRoute(owner, this._fetchRoutes, route) };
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

	// A claimed pathname is terminal even when the verb is unsupported.
	fetchRoute(pathname) {
		return this._fetchRoutes.get(pathname);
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
			async fetch(request, peer) {
				const url = new URL(request.url);
				const { pathname } = url;
				const endpoint = pathname.startsWith(channel + "/") ? pathname.slice(channel.length + 1) : void 0;
				if (endpoint !== void 0 && (isBlockedHostEndpoint(endpoint) || isWebSettingsEndpoint(endpoint) || isBoundOperation(endpoint))) {
					return refuse(403, request.method);
				}
				const route = self.fetchRoute(pathname);
				if (route || FETCH_RULES.has(pathname)) {
					const rejection = self.requestRejection(request);
					if (rejection) return refuse(rejection, request.method);
					return protectedRequest(self._owner, self, request, url, peer, route);
				}
				// Check RPC interceptors.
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
 * Dispatch one Remote event result (approval/question reply) through the
 * gateway's registered RPC interceptor. The interceptor's `$events/result`
 * branch checks that the Peer matches the subscribed stream's Peer; the
 * public gateway.invoke() path bypasses that check and can never complete a
 * forwarded event. The handler receives the wire payload as sent
 * ({args: {...}}) and returns the ConnectionRpcResult envelope.
 */
async function dispatchEventResult(mux, connection, method, body, request, peer, rpcId) {
	const respond = result => Response.json({ type: "server-response", rpcId, result });
	let parsed;
	try {
		const payload = body?.payload;
		if (body?.method !== method || !Object.hasOwn(payload, "args") || Object.keys(payload).length !== 1) {
			throw new TypeError();
		}
		parsed = parseRemoteEventResult(payload.args);
	} catch {
		return respond({ ok: false, error: { code: "gateway/bad-request", message: "Invalid event result.", details: {} } });
	}
	const interceptor = [...connection._interceptors.values()].find(candidate => candidate.matches(method));
	return respond(await mux.events.answer(parsed, peer, interceptor, request.signal));
}

function fetchTarget(url, method) {
	const rule = FETCH_RULES.get(url.pathname);
	if (!rule?.methods.includes(method)) return;
	const remaining = new Set(rule.keys);
	for (const [key, value] of url.searchParams) {
		if (!remaining.delete(key) || (key === "includeDescendants" && value !== "false")) return;
	}
	return nonemptyId(url.searchParams.get("sessionId"));
}

function loginProviders(ctx, connection) {
	return {
		auth: providerOf(ctx.get("auth")),
		connection: providerOf(connection),
		sessionAccess: providerOf(ctx.get("sessionAccess")),
	};
}

function sessionProviders(ctx, connection, attachmentRead = false) {
	const providers = {
		...loginProviders(ctx, connection),
		authDirectory: providerOf(ctx.get("authDirectory")),
	};
	if (attachmentRead) {
		providers.sessionQuery = providerOf(ctx.get("sessionQuery"));
		providers.attachments = providerOf(ctx.get("attachments"));
		providers.typertGateway = providerOf(ctx.get("typertGateway"));
	}
	return providers;
}

function currentProviders(ctx, providers) {
	for (const name in providers) {
		if (!providers[name] || providerOf(ctx.get(name)) !== providers[name]) return false;
	}
	if (providers.typertGateway && typeof providers.typertGateway.invoke !== "function") return false;
	return !providers.sessionQuery || (typeof providers.sessionQuery.observeSession === "function" &&
		typeof providers.attachments.readImage === "function");
}

// Only the digest-backed reader survives dispatch. Never cache a grant.
function loginStatus(ctx, providers, readPrincipal, peer) {
	try {
		if (!currentProviders(ctx, providers)) return 503;
		const fresh = readPrincipal();
		if (!fresh || !providers.connection.isCurrentPeer(fresh.userId, peer)) return 401;
		return fresh;
	} catch {
		return 503;
	}
}

function sessionCheck(ctx, providers, readPrincipal, peer, sessionId, permission, route) {
	return () => {
		const fresh = loginStatus(ctx, providers, readPrincipal, peer);
		if (typeof fresh === "number") return fresh;
		try {
			const { connection, sessionAccess } = providers;
			if (route && connection.fetchRoute(route.path) !== route) return 503;
			if (sessionAccess[permission](fresh, sessionId) !== true) return 403;
		} catch {
			return 503;
		}
	};
}

function gatewayFailure(error) {
	const code = error?.code ?? "gateway/internal";
	const message = error instanceof Error ? error.message : String(error);
	return { ok: false, error: { code, message, details: {} } };
}

function rpcResponse(rpcId, result) {
	return Response.json({ type: "server-response", rpcId: RpcId(typeof rpcId === "string" ? rpcId : randomUUID()), result });
}

function sameOwnership(left, right) {
	return left && right && left.ownerId === right.ownerId && left.visibility === right.visibility && left.groupId === right.groupId;
}

// Do not authorize a response just because the operation was allowed to start.
// A registry result can contain other sessions and workspaces, even on writes.
function workspaceReceiptVisible(access, principal, value) {
	if (value.workspaceIds) return access.filterWorkspaces(principal, value.workspaceIds).length === value.workspaceIds.length;
	if (value.workspace && !access.visibleWorkspace(principal, value.workspace.workspaceId)) return false;
	const ids = value.workspace?.sessionIds ?? value.archivedSessionIds ?? value.pinnedSessionIds;
	return !ids || ids.every(id => access.canRead(principal, id));
}

async function boundRequest(ctx, request, endpoint, args, rpcId, providers, readPrincipal, peer, caller) {
	const { method } = request;
	const { sessionAccess: access, auth, typertGateway: gateway } = providers;
	const rule = unaryTargetRule(endpoint);
	const target = unaryTarget(rule, args);
	const create = endpoint === "session/create";
	const fork = endpoint === "session/fork";
	const workspace = endpoint.startsWith("workspace/");
	const assign = endpoint === "workspace/create";
	const move = endpoint === "workspace/insertSessionBefore";
	const workspaceId = create ? creationWorkspace(args) : args.request?.workspaceId;
	const namedId = create ? args.request?.sessionId : undefined;
	const anchor = args.request?.beforeSessionId ?? args.request?.beforeWorkspaceId;
	const scope = assign ? workspaceCreateScope(args) : undefined;
	const path = assign ? (args.request ?? args).path : undefined;
	const policy = rule ? (rule.permission === "canRead" ? READ_DENIAL : undefined) : workspace ? WORKSPACE_DENIAL : undefined;
	const deny = status => refuse(status, method, !policy, status === 403 ? policy : undefined);
	if (rule && !target) return deny(403);
	if (create && !workspaceId) return refuse(403, method, false, WORKSPACE_REQUIRED);
	if ((namedId !== undefined && !nonemptyId(namedId)) || scope === null) return deny(403);
	const signal = AbortSignal.any([request.signal, peer.signal]);
	const sourceCheck = rule && sessionCheck(ctx, providers, readPrincipal, peer, target, rule.permission);
	let ticket, childCheck, result, reservation;
	function check() {
		const fresh = loginStatus(ctx, providers, readPrincipal, peer);
		if (typeof fresh === "number") return fresh;
		if (signal.aborted) return 401;
		try {
			if (sourceCheck) {
				const lost = sourceCheck();
				if (lost) return lost;
				if (move && !canMoveSession(access, fresh, args.request)) return 403;
			} else if (create) {
				if (!sameOwnership(ticket, access.prepareCreation(fresh, workspaceId))) return 403;
			} else if (assign) {
				if (!access.canCreateWorkspace(fresh, reservation.scopeId)) return 403;
			} else if (!(endpoint === "workspace/delete" && result?.ok) && !canManageTarget(access, fresh, endpoint, args)) return 403;
			if (childCheck) return childCheck();
			if (workspace && result?.ok && !workspaceReceiptVisible(access, fresh, result.value)) return 403;
		} catch {
			return 503;
		}
	}
	try {
		const original = create ? access.prepareCreation(caller, workspaceId) : fork ? access.prepareFork(caller, target) : undefined;
		const rejection = await auth.authorizeRpc(endpoint, args);
		if (rejection) return refuse(rejection.code === "session-unavailable" ? 503 : 403, method, false,
			rejection.code === "session-unavailable" ? undefined : rejection);
		if (assign) reservation = access.currentWorkspaceCreation(caller.userId);
		if (unaryTarget(rule, args) !== target || (create && (creationWorkspace(args) !== workspaceId || args.request.sessionId !== namedId)) ||
			(workspace && (args.request?.workspaceId !== workspaceId || (args.request?.beforeSessionId ?? args.request?.beforeWorkspaceId) !== anchor)) ||
			(assign && (workspaceCreateScope(args) !== scope || (args.request ?? args).path !== path ||
				reservation?.state !== "dispatching" || reservation.caller !== caller))) return deny(403);
		Object.freeze(args.request);
		Object.freeze(args);
		const fresh = loginStatus(ctx, providers, readPrincipal, peer);
		if (typeof fresh === "number") return deny(fresh);
		if (signal.aborted) return deny(401);
		if (create) {
			ticket = access.prepareCreation(fresh, workspaceId);
			if (!sameOwnership(original, ticket)) return deny(403);
		} else if (fork) {
			ticket = access.prepareFork(fresh, target);
			if (!sameOwnership(original, ticket)) return deny(403);
		} else {
			const lost = check();
			if (lost) return deny(lost);
		}
		const [namespace, operation] = endpoint.split("/");
		// scopeId is enterprise-only, including the compatible flat form.
		const native = assign ? Object.freeze({ request: Object.freeze({ path }) }) : args;
		let value;
		try {
			value = await gateway.invoke({ namespace, method: operation, args: native, peer, signal });
		} catch (error) {
			result = gatewayFailure(error);
		}
		if (!result && ticket) {
			// The native store is independent of the ledger. Do not skip attribution
			// on logout, membership loss or a disconnected response consumer.
			const id = nonemptyId(value?.sessionId);
			if (!id || (fork && id === target) || providerOf(ctx.get("sessionAccess")) !== access) return deny(503);
			await access.commitOwnership(ticket, id);
			childCheck = sessionCheck(ctx, providers, readPrincipal, peer, id, "canWrite");
		}
		if (!result && workspace) {
			if (assign) {
				if (!nonemptyId(value?.workspace?.workspaceId) || typeof value.created !== "boolean" ||
					providerOf(ctx.get("sessionAccess")) !== access) return deny(503);
				await access.completeWorkspaceCreation(caller, value.workspace.workspaceId, value.created);
			}
			const current = loginStatus(ctx, providers, readPrincipal, peer);
			if (typeof current === "number") return deny(current);
			value = projectWorkspaceResult(access, current, endpoint, value);
			if (!value || (value.workspace && !assign && value.workspace.workspaceId !== workspaceId)) return deny(503);
		}
		result ??= { ok: true, value };
		return protectResponse(rpcResponse(rpcId, result), check, method, signal, deny);
	} catch {
		return deny(503);
	} finally {
		if (assign) access.failWorkspaceCreation(caller);
	}
}

function resolvePrincipal(auth, token) {
	if (auth && token !== void 0) return auth.resolveToken(token);
}

// Both Fetch entry points require an already-admitted Peer. Only the mounted
// carrier also routes the encoded upload here, never through the Fetch registry.
async function protectedRequest(ctx, connection, request, url, peer, route) {
	const { method } = request;
	const token = readSessionCookie(request.headers.get("cookie") ?? void 0);
	if (token === void 0) return refuse(401, method);
	try {
		const providers = sessionProviders(ctx, connection);
		const { auth } = providers;
		if (!auth) return refuse(401, method);
		const principal = await resolvePrincipal(auth, token);
		if (!currentProviders(ctx, providers)) return refuse(503, method);
		if (!principal || !connection.isCurrentPeer(principal.userId, peer)) return refuse(401, method);
		const readPrincipal = auth.streamPrincipalReader(token);
		return await auth.withPrincipal(principal, () => {
			if (url.pathname === `/api/${UPLOAD_RPC}`) {
				return encodedUpload(ctx, request, url, providers, readPrincipal, peer);
			}
			return authorizeFetchRoute(ctx, request, principal, peer, route, { providers, readPrincipal, url });
		});
	} catch {
		// Auth service or policy failure is not a grant.
		return refuse(503, method);
	}
}

/** A registered path alone grants no permission, even to an administrator. */
async function authorizeFetchRoute(ctx, request, principal, peer, route, binding) {
	const { method } = request;
	const url = binding?.url ?? new URL(request.url);
	const providers = binding?.providers ?? sessionProviders(ctx, ctx.get("connection"));
	if (!FETCH_RULES.get(url.pathname)?.methods.includes(method)) return refuse(403, method);
	if (!route) return refuse(404, method);
	if (route.path !== url.pathname || !route.methods.has(method)) return refuse(403, method);
	const sessionId = fetchTarget(url, method);
	if (!sessionId) return refuse(403, method);
	let readPrincipal = binding?.readPrincipal;
	if (!binding) {
		const token = readSessionCookie(request.headers.get("cookie") ?? void 0);
		if (!token || !principal || !providers.auth) return refuse(401, method);
		if (!currentProviders(ctx, providers)) return refuse(503, method);
		if (!providers.connection.isCurrentPeer(principal.userId, peer)) return refuse(401, method);
		readPrincipal = providers.auth.streamPrincipalReader(token);
	}
	const check = sessionCheck(ctx, providers, readPrincipal, peer, sessionId, "canWrite", route);
	const signal = AbortSignal.any([request.signal, peer.signal]);
	const status = check();
	if (status || signal.aborted) return refuse(status ?? 401, method);
	let response;
	try {
		response = await route.fetch(request);
	} catch {
		return refuse(check() ?? 500, method);
	}
	return protectResponse(response, check, method, signal);
}

// Input is parsed JSON. For this RPC there is no flat or nested target fallback.
function fields(value, keys) {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		Object.keys(value).every(key => keys.includes(key));
}

async function encodedUpload(ctx, request, url, providers, readPrincipal, peer) {
	const { method } = request;
	// URL.search collapses an explicit empty query to the absent case.
	if (method !== "POST" || url.href.includes("?")) return refuse(403, method);
	if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
		return refuse(415, method);
	}
	let payload;
	try {
		payload = await request.json();
	} catch {
		return refuse(400, method);
	}
	if (!fields(payload, ["type", "rpcId", "method", "payload"]) || payload.type !== "client-request" ||
		typeof payload.rpcId !== "string" || payload.method !== UPLOAD_RPC ||
		!fields(payload.payload, ["args"]) || !fields(payload.payload.args, ["agentId", "request"])) {
		return refuse(403, method);
	}
	const args = businessArgsOf(payload);
	if (!fields(args.request, ["data", "name"]) || typeof args.request.data !== "string" ||
		(args.request.name !== void 0 && typeof args.request.name !== "string")) return refuse(403, method);
	const id = nonemptyId(args.agentId);
	if (!id) return refuse(403, method, true);

	// The direct Agent target cannot change while another policy is deciding.
	Object.freeze(args);
	const check = sessionCheck(ctx, providers, readPrincipal, peer, id, "canWrite");
	const signal = AbortSignal.any([request.signal, peer.signal]);
	let status = check();
	if (status || signal.aborted) return refuse(status ?? 401, method, true);
	const rejection = await providers.auth.authorizeRpc(UPLOAD_RPC, args);
	const gateway = ctx.get("typertGateway");
	status = check();
	if (status || signal.aborted) return refuse(status ?? 401, method, true);
	if (rejection) return refuse(403, method, false, rejection);
	if (!gateway) return refuse(404, method);
	let result;
	try {
		const value = await gateway.invoke({ namespace: "fileUploads", method: "upload", args, peer, signal });
		result = { ok: true, value };
	} catch (error) {
		// Only typed native validation failures carry public diagnostics.
		const remote = remoteErrorOf(error);
		result = { ok: false, error: remote && remote.code !== "gateway/internal"
			? { code: remote.code, message: remote.message, details: remote.details }
			: { code: "gateway/internal", message: "Request refused.", details: {} } };
	}
	status = check();
	if (status) return refuse(status, method, true);
	const response = Response.json({ type: "server-response", rpcId: RpcId(payload.rpcId), result });
	return protectResponse(response, check, method, signal, status => refuse(status, method, true));
}

function noticeRequest(payload, args) {
	if (fields(payload, ["type", "rpcId", "method", "payload"]) && payload.type === "client-request" &&
		typeof payload.rpcId === "string" && payload.method === "settings/mutate" &&
		fields(payload.payload, ["args"]) && payload.payload.args === args) return noticeRevision(args);
}

function webSettingsError(error) {
	const code = remoteErrorOf(error)?.code;
	if (code === "gateway/bad-request" || code === "gateway/input-invalid" || code === "gateway/arguments-invalid") {
		return { code: "gateway/bad-request", message: "Invalid request.", details: {} };
	}
	if (code === "gateway/internal") return { code, message: "Request refused.", details: {} };
}

async function webSettingsRequest(ctx, request, endpoint, payload, args, providers, readPrincipal, peer, acknowledged) {
	const { method } = request;
	const { auth, typertGateway } = providers;
	const signal = AbortSignal.any([request.signal, peer.signal]);
	function check() {
		const current = loginStatus(ctx, providers, readPrincipal, peer);
		if (typeof current === "number") return current;
		if (signal.aborted) return 401;
	}

	const status = check();
	if (status) return refuse(status, method);
	const notice = endpoint === "settings/mutate";
	if (payload === undefined) return refuse(notice ? 403 : 400, method);
	const catalog = isWebCatalog(endpoint);
	if (catalog) {
		if (!shape(args, []) || (payload !== args && payload?.payload?.args !== args && payload?.args !== args)) return refuse(403, method);
		Object.freeze(args);
	}
	const expected = notice ? noticeRequest(payload, args) : undefined;
	if (notice && expected === undefined) return refuse(403, method);

	// Continue must pass both policies, but the only native call is a read.
	const read = notice ? "settings/describe" : endpoint;
	const readArgs = notice ? Object.freeze({}) : args;
	let rejection;
	try {
		if (notice) {
			rejection = await auth.authorizeRpc(endpoint, args);
			const lost = check();
			if (lost) return refuse(lost, method);
			if (rejection !== undefined) return refuse(403, method, false, rejection);
			if (noticeRequest(payload, args) !== expected) return refuse(403, method);
		}
		rejection = await auth.authorizeRpc(read, readArgs);
	} catch {
		return refuse(check() ?? 503, method);
	}
	const lost = check();
	if (lost) return refuse(lost, method);
	if (rejection !== undefined) return refuse(403, method, false, rejection);
	if (notice && noticeRequest(payload, args) !== expected) return refuse(403, method);

	const [namespace, operation] = read.split("/");
	let value, result;
	try {
		value = await typertGateway.invoke({ namespace, method: operation, args: readArgs, peer, signal });
	} catch (error) {
		if (catalog) return refuse(check() ?? 503, method);
		const failure = webSettingsError(error);
		if (!failure) return refuse(check() ?? 503, method);
		result = { ok: false, error: failure };
	}
	const stale = check();
	if (stale) return refuse(stale, method);
	if (!result) {
		const view = projectWebSettings(read, value, notice || acknowledged.has(peer));
		if (!view) return refuse(503, method);
		if (notice) {
			const row = view.namespaces.find(row => row.ns === NOTICE_NAMESPACE);
			if (!row) return refuse(503, method);
			result = row.revision === expected ? { ok: true, value: row } : {
				ok: false, error: {
					code: "settings/conflict", message: "Settings changed. Please try again.",
					details: { ns: NOTICE_NAMESPACE, expected, actual: row.revision },
				},
			};
		} else result = { ok: true, value: view };
	}
	const response = Response.json({
		type: "server-response", rpcId: RpcId(typeof payload?.rpcId === "string" ? payload.rpcId : randomUUID()), result,
	});
	if (notice && result.ok) {
		const revoked = check();
		if (revoked) return refuse(revoked, method);
		acknowledged.add(peer);
	}
	return protectResponse(response, check, method, signal);
}

async function readAttachment(ctx, request, args, rpcId, providers, readPrincipal, peer) {
	const { method } = request;
	const deny = status => refuse(status, method, false, status === 403 ? ATTACHMENT_DENIAL : undefined);
	const target = attachmentRequest(args);
	if (!target) return deny(403);
	const { sessionId } = target;
	const ref = { ...target.attachment };
	if (ref.originalDimensions) ref.originalDimensions = { ...ref.originalDimensions };
	const { auth, sessionQuery, typertGateway } = providers;

	const signal = AbortSignal.any([request.signal, peer.signal]);
	const check = sessionCheck(ctx, providers, readPrincipal, peer, sessionId, "canRead");
	let rejection;
	try {
		rejection = await auth.authorizeRpc(ATTACHMENT_RPC, args);
	} catch {
		return deny(503);
	}
	if (rejection !== undefined) return refuse(403, method, false, rejection);

	// A later policy can await or retain the business object. Bind the complete
	// reference, including display metadata, from the decision through invoke.
	const current = attachmentRequest(args);
	if (current?.sessionId !== sessionId || !sameImageRef(current.attachment, ref)) return deny(403);
	if (current.attachment.originalDimensions) Object.freeze(current.attachment.originalDimensions);
	Object.freeze(current.attachment);
	Object.freeze(current);
	Object.freeze(args);

	const proof = await checkImageHistory(sessionQuery, sessionId, ref, signal, check);
	const status = check() ?? proof;
	if (status || signal.aborted) return deny(status ?? 401);
	let result;
	try {
		const value = await typertGateway.invoke({ namespace: "session", method: "attachment", args, peer, signal });
		result = { ok: true, value };
	} catch (error) {
		const remote = remoteErrorOf(error);
		if (remote?.code === "session/attachment-invalid" || remote?.code === "gateway/internal") {
			const message = remote.code === "gateway/internal" ? "Unable to read image attachment." : remote.message;
			result = { ok: false, error: { code: remote.code, message, details: {} } };
		}
	}
	const lost = check();
	if (lost || signal.aborted) return deny(lost ?? 401);
	if (!result) return deny(503);
	const response = Response.json({
		type: "server-response", rpcId: RpcId(typeof rpcId === "string" ? rpcId : randomUUID()), result,
	});
	return protectResponse(response, check, method, signal, deny);
}

/**
 * Build the synchronous webserver/authorize listener for this deployment.
 * Fails closed: untrusted source 403; no auth service or unresolved session
 * 401 (including the pre-seed window); success admits the principal's cached
 * Peer so stream and RPC dispatch share one identity.
 * @param ctx - host plugin context providing `auth` and `connection`.
 * @param trustedHosts - the deployment's non-loopback serving authorities.
 * @returns the bail listener `(request, policy) => WebAdmission | undefined`.
 */
function createEnterpriseAuthorizer(ctx, trustedHosts, mux) {
	return function authorizeEnterpriseRequest(request, policy) {
		const headers = request.headers instanceof Headers
			? Object.fromEntries(request.headers.entries())
			: request.headers;
		if (!isTrustedApiRequest({ headers }, trustedHosts)) return { kind: "deny", status: 403 };
		const { pathname } = request.url;
		const blocked = pathname === "/open-in-app" || pathname.startsWith("/open-in-app/");
		if (policy === "anonymous") {
			if (blocked) return { kind: "deny", status: 403 };
			if (request.transport === "http" && (pathname === "/login" || pathname === "/api/auth" ||
				pathname.startsWith("/api/auth/") || pathname === "/favicon.svg")) return { kind: "allow" };
		}
		const token = readSessionCookie(headers["cookie"] ?? headers["Cookie"]);
		if (token === void 0) return { kind: "deny", status: 401 };
		try {
			const principal = ctx.get("auth")?.resolveTokenSync(token);
			if (principal === void 0) return { kind: "deny", status: 401 };
			const connection = ctx.get("connection");
			if (!connection) return { kind: "deny", status: 503 };
			const peer = connection.peerForPrincipal(principal, connection.generationOf(principal.userId));
			if (peer === void 0) return { kind: "deny", status: 401 };
			if (!ctx.get("sessionAccess")) return { kind: "deny", status: 503 };
			if (blocked) return { kind: "deny", status: 403 };
			if (request.transport === "upgrade" && pathname === REMOTE_STREAM_MUX_PATH && !mux?.admit(request.socket, token, peer)) {
				return { kind: "deny", status: 503 };
			}
			return { kind: "allow", peer };
		} catch {
			return { kind: "deny", status: 503 };
		}
	};
}

// rc.1 writes the resource's headers directly in writeHead, overriding preset
// fields. Replace only this exchange's cache directive, including on a 304.
function privateHeaders(headers) {
	if (Array.isArray(headers)) {
		const out = [];
		for (let i = 0; i < headers.length; i += 2) {
			if (headers[i].toLowerCase() !== "cache-control") out.push(headers[i], headers[i + 1]);
		}
		out.push("Cache-Control", "private, no-store");
		return out;
	}
	const out = { ...headers };
	for (const key in out) if (key.toLowerCase() === "cache-control") delete out[key];
	out["Cache-Control"] = "private, no-store";
	return out;
}

async function privateResources(req, res, next) {
	if (req.method !== "GET" && req.method !== "HEAD") return next();
	const { pathname } = new URL(req.url ?? "/", "http://x");
	if (pathname === "/api" || pathname.startsWith("/api/") || pathname === "/login" || pathname === "/favicon.svg" ||
		pathname === "/open-in-app" || pathname.startsWith("/open-in-app/") || pathname === "/oauth/callback" ||
		pathname.startsWith("/mcp/oauth/callback/")) return next();
	const original = res.writeHead;
	const own = Object.hasOwn(res, "writeHead");
	res.writeHead = function (status, ...args) {
		const index = typeof args[0] === "string" ? 1 : 0;
		// WebServer itself owns admission errors, before any resource runs.
		if (!([401, 403, 503].includes(status) && args[index]?.["Cache-Control"] === "no-store")) {
			args[index] = privateHeaders(args[index]);
		}
		return original.call(this, status, ...args);
	};
	try {
		await next();
	} finally {
		if (own) res.writeHead = original;
		else delete res.writeHead;
	}
}

function accessUnavailable() {
	return Response.json({ code: "unavailable", message: "Session authorization unavailable." }, { status: 503 });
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

	// rc.1's WebServer admits every matched route through the synchronous
	// webserver/authorize bail event; without a listener, default-required
	// routes deny 503 before any handler runs. This carrier owns admission.
	const mux = createEnterpriseMux(ctx);
	// Keep this waterfall on the carrier itself. Losing an injected service
	// must never hand an admitted connection back to the stock owner mux.
	ctx.on("webserver/upgrade", async (req, socket, head, peer, next) => {
		if (new URL(req.url ?? "/", "http://x").pathname !== REMOTE_STREAM_MUX_PATH) return next();
		try {
			mux.upgrade(req, socket, head, peer);
		} catch {
			socket.destroy();
		}
	});
	ctx.on("webserver/authorize", createEnterpriseAuthorizer(ctx, trustedHosts, mux));
	ctx.effect(() => () => mux.close(), "client-connection-enterprise: stream mux");
	ctx.on("webserver/request", privateResources);
	// Cordis drains dependents before disposing the provider's own effects,
	// but disposes sibling effects concurrently. Keep the serving rows'
	// prerequisite and both admission hooks on this exact fiber.
	new EnterpriseConnectionService(ctx, trustedHosts);

	// Session revocation (logout, disable, delete, admin revoke, absolute
	// expiry) evicts the cached principal Peer so a revoked identity cannot
	// keep a live identity or an open mux stream. The subscription is an
	// effect of the inject fiber: it unloads with the carrier, releasing the
	// listener (a surviving auth service must not retain obsolete carriers).
	ctx.inject(["auth", "connection"], (fiberCtx) => {
		const auth = fiberCtx.get("auth");
		const connection = fiberCtx.get("connection");
		if (auth === void 0 || connection === void 0) return;
		fiberCtx.effect(() => auth.onSessionsRevoked((userId) => connection.disposePeerFor(userId)));
	});

	// The native per-ID queue ends before our ownership ledger is persisted.
	const pendingCreates = new Set();
	// Shared only by tabs using the same live account Peer. Eviction resets it.
	const acknowledged = new WeakSet();
	/** Create the fetch handler that dispatches through the gateway. */
	const fetchHandler = {
		async fetch(request) {
			const requestUrl = new URL(request.url);
			const pathname = requestUrl.pathname;
			const method = pathname.startsWith("/api/") ? pathname.slice(5) : void 0;
			const settings = method !== void 0 && isWebSettingsEndpoint(method);
			const bound = isBoundOperation(method);
			if (method !== void 0 && (isBlockedHostEndpoint(method) ||
				(bound && (request.method !== "POST" || requestUrl.href.includes("?"))) ||
				(settings && !isWebSettingsRequest(method, request, requestUrl)))) return refuse(403, request.method);

			// Loopback gate for privileged methods.
			if (method !== void 0 && PRIVILEGED_METHODS.has(method) && !isTrustedApiRequest(request, [])) {
				return new Response("forbidden", { status: 403 });
			}

			const connectionService = ctx.get("connection");
			const admittedPeer = ADMITTED_PEERS.get(request);
			if (!settings && !bound) {
				const route = connectionService?.fetchRoute(pathname);
				if (route || FETCH_RULES.has(pathname) || method === UPLOAD_RPC) {
					return protectedRequest(ctx, connectionService, request, requestUrl, admittedPeer, route);
				}
			}

			const attachmentRead = method === ATTACHMENT_RPC;
			const scoped = bound || attachmentRead || settings;
			const token = readSessionCookie(request.headers.get("cookie") ?? void 0);
			if (scoped && token === void 0) return refuse(401, request.method);
			let providers, auth, principal, readPrincipal;
			try {
				if (settings) {
					providers = { ...loginProviders(ctx, connectionService), typertGateway: providerOf(ctx.get("typertGateway")) };
				} else if (scoped) {
					providers = sessionProviders(ctx, connectionService, attachmentRead);
					if (bound) providers.typertGateway = providerOf(ctx.get("typertGateway"));
				}
				auth = scoped ? providers.auth : ctx.get("auth");
				principal = await resolvePrincipal(auth, token);
				if (scoped) {
					if (!currentProviders(ctx, providers)) return refuse(503, request.method);
					if (principal) readPrincipal = auth.streamPrincipalReader(token);
				}
			} catch (error) {
				if (!scoped) throw error;
				return refuse(503, request.method);
			}
			function unauthenticated() {
				if (scoped) return refuse(401, request.method);
				return Response.json({ code: "unauthenticated", message: "authentication required" }, { status: 401 });
			}
			if (auth === void 0 || principal === void 0) return unauthenticated();

			// Resolve the principal's Peer NOW, before any further await. When the
			// webserver admitted this request it hands the same Peer to the route
			// handler (ADMITTED_PEERS); reuse it so one request never mints a
			// second identity and a revocation during the resolution window
			// surfaces as an aborted admitted Peer. Without an admitted Peer
			// (runtimes pre-admission), stamp the current cache generation.
			let peer;
			if (admittedPeer !== void 0) {
				if (admittedPeer.signal.aborted) return unauthenticated();
				peer = admittedPeer;
			} else {
				const generation = connectionService === void 0 ? 0 : connectionService.generationOf(principal.userId);
				peer = connectionService === void 0 ? void 0 : connectionService.peerForPrincipal(principal, generation);
			}
			if (peer === void 0 || (scoped && !connectionService.isCurrentPeer(principal.userId, peer))) return unauthenticated();

			const access = ctx.get("sessionAccess");
			if (!access) return accessUnavailable();
			// Correlate browser reservations without changing native gateway argument schemas.
			const reservation = request.headers.get("x-dsh-workspace-reservation");
			const caller = reservation === null && method !== "workspace/create" ? principal :
				{ ...principal, workspaceReservation: reservation ?? undefined };
			return await auth.withPrincipal(caller, async () => {
				let payload;
				if (request.method === "POST") {
					try { payload = await request.json(); } catch { payload = void 0; }
				}
				const args = businessArgsOf(payload);
				const namedId = method === "session/create" ? args.request?.sessionId : void 0;
				if (typeof namedId !== "string") return dispatch(args, payload);
				if (pendingCreates.has(namedId)) {
					return refuse(403, request.method, false, { code: "session-create-in-progress", message: "Session creation in progress." });
				}
				pendingCreates.add(namedId);
				try {
					return await dispatch(args, payload);
				} finally {
					pendingCreates.delete(namedId);
				}
			});

			async function dispatch(args, payload) {
				if (settings) return webSettingsRequest(ctx, request, method, payload, args, providers, readPrincipal, peer, acknowledged);
				if (attachmentRead) return readAttachment(ctx, request, args, payload?.rpcId, providers, readPrincipal, peer);
				if (bound) return boundRequest(ctx, request, method, args, payload?.rpcId, providers, readPrincipal, peer, caller);
				if (method !== void 0) {
					if (method === "session/list" || method === "session/search") {
						await access.prepareWorkspaceList(principal);
					}
					const rejection = await auth.authorizeRpc(method, args);
					if (rejection !== void 0) return Response.json({ code: rejection.code, message: rejection.message }, { status: 403 });
					if (peer.signal.aborted || providerOf(ctx.get("sessionAccess")) !== providerOf(access)) {
						return peer.signal.aborted ? new Response("unauthenticated", { status: 401 }) : accessUnavailable();
					}
				}

				// Remote event results (approval/question replies) are owned by the
				// gateway's registered RPC interceptor, which checks Peer identity
				// against the subscribed stream; the public invoke() path bypasses
				// that dispatch and can never complete a forwarded event. Route the
				// endpoint through the interceptor with the admitted Peer.
				if (method === "$events/result") {
					return dispatchEventResult(mux, connectionService, method, payload, request, peer, RpcId(typeof payload?.rpcId === "string" ? payload.rpcId : randomUUID()));
				}

				// Dispatch through the gateway's public invoke() with an enterprise Peer.
				const gateway = ctx.get("typertGateway");
				if (gateway === void 0 || method === void 0) return new Response("not found", { status: 404 });

				// Parse the endpoint into namespace/method.
				const slashAt = method.indexOf("/");
				if (slashAt < 0) {
					return new Response("not found", { status: 404 });
				}
				const namespace = method.slice(0, slashAt);
				const methodName = method.slice(slashAt + 1);

				let result;
				try {
					const value = await gateway.invoke({ namespace, method: methodName, args, peer, signal: request.signal });
					result = { ok: true, value };
				} catch (error) {
					result = gatewayFailure(error);
				}
				if (providerOf(ctx.get("sessionAccess")) !== providerOf(access)) return accessUnavailable();
				const response = rpcResponse(payload?.rpcId, result);
				if (ENTERPRISE_INDEX_READS.has(method)) return projectIndexRead(access, principal, method, response);
				return response;
			}
		}
	};

	// Register the /api prefix route. Admission (trust fence + session) ran in
	// the webserver/authorize listener above; the route handler keeps its own
	// fence check as defense in depth for runtimes without the bail event.
	// rc.1 hands the admitted Peer to the handler — threaded into the fetch
	// request so dispatch reuses it instead of reminting.
	const route = {
		kind: "prefix",
		path: API_PATH,
		auth: "required",
		handler: async (req, res, peer) => {
			if (!isTrustedApiRequest(req, trustedHosts)) {
				res.writeHead(403);
				res.end("forbidden");
				return;
			}
			await bridge(req, res, fetchHandler, maxRequestBodyBytes, peer);
		}
	};
	ctx.effect(() => ctx.webServer.register(route), "client-connection-enterprise: /api route");
}
//#endregion

export { API_PATH, Config, apply, assertTrustedAuthority, authorizeFetchRoute, businessArgsOf, createEnterpriseAuthorizer, inject, isTrustedApiRequest, name };