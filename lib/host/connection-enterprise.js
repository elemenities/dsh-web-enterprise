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
import { RpcId, API_PATH, Peer } from "@deepseek-ai/dsh-client-connection";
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
	// rc.1 session RPCs carry one named `request` parameter: the business args
	// are {request: {workspaceId|sessionId, ...}}. Read the same shape the
	// authorization policy reads, so created/forked sessions always get their
	// ownership record.
	const requestRecord = businessArgsOf(payload);
	const request = "request" in requestRecord && requestRecord.request !== null && typeof requestRecord.request === "object"
		? requestRecord.request
		: requestRecord;
	const sessionId = envelope.value.sessionId;
	if (typeof sessionId === "string") if (method === "session/create") {
		const workspaceId = request.workspaceId;
		if (typeof workspaceId === "string") await access.recordCreatedSession(principal, sessionId, workspaceId);
	} else {
		const sourceSessionId = request.sessionId;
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
 * Admitted-Peer side table: the webserver hands the route handler the Peer
 * it admitted; the fetch dispatcher reads it back so one request never
 * mints a second identity. WeakMap: entries die with the Request.
 */
const ADMITTED_PEERS = new WeakMap();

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
	const request = new Request(new URL(req.url ?? "/", "http://dsh.internal"), {
		method: req.method ?? "GET",
		headers: Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === "string")),
		...chunks.length > 0 ? { body: Buffer.concat(chunks) } : {},
		signal: abort.signal
	});
	// Carry the admitted Peer out-of-band: Request has no field for it and
	// the fetch handler must not mint a second identity for this request.
	if (admittedPeer !== void 0) ADMITTED_PEERS.set(request, admittedPeer);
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
 * Dispatch one Remote event result (approval/question reply) through the
 * gateway's registered RPC interceptor. The interceptor's `$events/result`
 * branch checks that the Peer matches the subscribed stream's Peer; the
 * public gateway.invoke() path bypasses that check and can never complete a
 * forwarded event. The handler receives the wire payload as sent
 * ({args: {...}}) and returns the ConnectionRpcResult envelope.
 * @param ctx - host plugin context.
 * @param connection - the carrier's connection service (interceptor registry).
 * @param method - the endpoint name ($events/result).
 * @param payload - the decoded client request body.
 * @param request - the fetch request (signal source).
 * @param peer - the admitted Peer for this request.
 * @param rpcId - the request's RPC id for the response envelope.
 * @returns the wire response.
 */
async function dispatchEventResult(ctx, connection, method, body, request, peer, rpcId, principal) {
	const interceptor = connection === void 0 ? void 0 : [...connection._interceptors.values()].find((candidate) => candidate.matches(method));
	if (interceptor === void 0 || typeof interceptor.handler !== "function") {
		return new Response(JSON.stringify({
			type: "server-response",
			rpcId,
			result: { ok: false, error: { code: "gateway/internal", message: "no RPC interceptor registered for event results", details: {} } }
		}), { status: 200, headers: { "content-type": "application/json" } });
	}
	// The gateway's event-result parser requires the inner business payload
	// ({args: {...}}), not the client-request envelope; the envelope is only
	// the transport wrapper. Verify the wire method matches the endpoint.
	const envelope = body !== null && typeof body === "object" ? body : {};
	if (envelope.method !== method) {
		return new Response(JSON.stringify({
			type: "server-response",
			rpcId,
			result: { ok: false, error: { code: "gateway/bad-request", message: `method ${JSON.stringify(envelope.method)} does not match endpoint ${JSON.stringify(method)}`, details: {} } }
		}), { status: 200, headers: { "content-type": "application/json" } });
	}
	// Enterprise settlement check: the gateway's Peer-equality dispatch proves
	// the replier owns a stream that received the event, not that they may act
	// on the event's target Session, and rc.1 delivers every pending waterfall
	// to every answering owner stream. The public pending-event metadata
	// carries no eventId, so the target cannot be resolved from the gateway:
	// fail closed while any forwarded event is unsettled, unless the session
	// access provider is live and its policy admits the answer for every
	// candidate target. An empty pending table means the settlement no-ops at
	// the gateway anyway.
	const gateway = ctx.get("typertGateway");
	const auth = ctx.get("auth");
	const pending = gateway === void 0 ? [] : gateway.getPendingRemoteEvents();
	if (pending.length > 0) {
		// Fail closed unless the enterprise event-answer policies are live and
		// every one abstains for this principal. Zero registered policies (the
		// session-access provider unloaded, or never mounted) is a refusal, not
		// an admission.
		const policyGeneration = auth === void 0 ? -1 : auth.eventAnswerPolicyGeneration;
		const rejection = auth === void 0
			? { code: "session-not-readable", message: "Forwarded-event settlement is unavailable: no authorization provider is ready." }
			: await auth.authorizeEventAnswerAll(pending, principal);
		// Revalidate at dispatch: a provider disposed or replaced while the
		// authorization await was in flight must not admit on a stale decision.
		const stale = auth !== void 0 && auth.eventAnswerPolicyGeneration !== policyGeneration;
		if (rejection !== void 0 || stale) {
			const failure = rejection ?? { code: "session-not-readable", message: "Forwarded-event settlement is unavailable: the authorization provider changed mid-decision." };
			return new Response(JSON.stringify({
				type: "server-response",
				rpcId,
				result: { ok: false, error: { code: failure.code, message: failure.message, details: {} } }
			}), { status: 200, headers: { "content-type": "application/json" } });
		}
	}
	try {
		const result = await interceptor.handler(method, envelope.payload, request.signal, peer);
		return new Response(JSON.stringify({ type: "server-response", rpcId, result }), { status: 200, headers: { "content-type": "application/json" } });
	} catch (error) {
		const code = error?.code ?? "gateway/internal";
		const message = error instanceof Error ? error.message : String(error);
		return new Response(JSON.stringify({
			type: "server-response",
			rpcId,
			result: { ok: false, error: { code, message, details: {} } }
		}), { status: 200, headers: { "content-type": "application/json" } });
	}
}

/**
 * Authorize one exact fetch route against the enterprise session-access
 * policy before dispatch. Upload-style routes (e.g. dsh-client-file-upload's
 * /api/session/uploadFileBinary) take a target sessionId from the query
 * string; without this decision any authenticated user could stage uploads
 * against a session they cannot write. A route naming a sessionId must pass
 * the principal's write decision; a route with no resolvable target is
 * dispatched unchanged (its handler validates on its own terms).
 * @param ctx - host plugin context (sessionAccess lookup).
 * @param request - the authenticated fetch request.
 * @param principal - the resolved enterprise principal.
 * @param route - the matched exact fetch route.
 * @returns the route's response, or a 403 rejection.
 */
function authorizeFetchRoute(ctx, request, principal, route) {
	const access = ctx.get("sessionAccess");
	if (access === void 0 || typeof access.canWrite !== "function") return route.fetch(request);
	let target;
	try {
		// Handlers parse the query with Object.fromEntries (last value wins,
		// e.g. the session-log export route); URLSearchParams.get() would take
		// the first. Reject duplicates so authorization and dispatch read the
		// same target instead of split-bridding on ?sessionId=a&sessionId=b.
		const values = new URL(request.url).searchParams.getAll("sessionId");
		if (values.length > 1) {
			return new Response(JSON.stringify({
				code: "forbidden",
				message: "duplicate sessionId query parameters are not accepted"
			}), { status: 403, headers: { "content-type": "application/json" } });
		}
		target = values[0] ?? void 0;
	} catch {
		target = void 0;
	}
	if (target !== void 0 && !access.canWrite(principal, target)) {
		return new Response(JSON.stringify({
			code: "forbidden",
			message: "write access to the target session is required"
		}), { status: 403, headers: { "content-type": "application/json" } });
	}
	return route.fetch(request);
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
function createEnterpriseAuthorizer(ctx, trustedHosts) {
	return function authorizeEnterpriseRequest(request, policy) {
		const headers = request.headers instanceof Headers
			? Object.fromEntries(request.headers.entries())
			: request.headers;
		if (!isTrustedApiRequest({ headers }, trustedHosts)) return { kind: "deny", status: 403 };
		if (policy === "anonymous") return { kind: "allow" };
		const token = readSessionCookie(headers["cookie"] ?? headers["Cookie"]);
		const auth = ctx.get("auth");
		const connection = ctx.get("connection");
		const principal = token === void 0 || auth === void 0 ? void 0 : auth.resolveTokenSync(token);
		if (principal === void 0) return { kind: "deny", status: 401 };
		// Fail closed when the carrier is not mounted: a required route without
		// a decision would otherwise fall through to the webserver's 503 default.
		if (connection === void 0) return { kind: "deny", status: 503 };
		const peer = connection.peerForPrincipal(principal, connection.generationOf(principal.userId));
		if (peer === void 0) return { kind: "deny", status: 401 };
		return { kind: "allow", peer };
	};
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

	/**
	 * Resolve the enterprise principal from the dsh_session cookie.
	 * @param request - fetch-shaped request carrying the cookie header.
	 * @returns the principal, or undefined when absent/unauthenticated.
	 */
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

	// rc.1's WebServer admits every matched route through the synchronous
	// webserver/authorize bail event; without a listener, default-required
	// routes deny 503 before any handler runs. This carrier owns admission.
	ctx.on("webserver/authorize", createEnterpriseAuthorizer(ctx, trustedHosts));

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

			// Resolve the enterprise principal FIRST: every /api request, including
			// exact fetch routes (dsh-client-file-upload's /api/session/uploadFileBinary),
			// is behind the authentication fence. Routes dispatched before principal
			// resolution would be unauthenticated within the trust fence.
			const principal = await resolvePrincipal(request);
			const auth = ctx.get("auth");
			if (auth === void 0 || principal === void 0) {
				return new Response(JSON.stringify({
					code: "unauthenticated",
					message: "authentication required"
				}), { status: 401, headers: { "content-type": "application/json" } });
			}

			// Resolve the principal's Peer NOW, before any further await. When the
			// webserver admitted this request it hands the same Peer to the route
			// handler (ADMITTED_PEERS); reuse it so one request never mints a
			// second identity and a revocation during the resolution window
			// surfaces as an aborted admitted Peer. Without an admitted Peer
			// (runtimes pre-admission), stamp the current cache generation.
			const connectionService = ctx.get("connection");
			const admittedPeer = ADMITTED_PEERS.get(request);
			let peer;
			if (admittedPeer !== void 0) {
				if (admittedPeer.signal.aborted) {
					return new Response(JSON.stringify({
						code: "unauthenticated",
						message: "authentication required"
					}), { status: 401, headers: { "content-type": "application/json" } });
				}
				peer = admittedPeer;
			} else {
				const generation = connectionService === void 0 ? 0 : connectionService.generationOf(principal.userId);
				peer = connectionService === void 0 ? void 0 : connectionService.peerForPrincipal(principal, generation);
			}
			if (peer === void 0) {
				return new Response(JSON.stringify({
					code: "unauthenticated",
					message: "authentication required"
				}), { status: 401, headers: { "content-type": "application/json" } });
			}

			// Run dispatch inside the auth principal scope so ctx.auth.currentPrincipal() works.
			return await auth.withPrincipal(principal, async () => {
				// Authenticated exact fetch routes registered by downstream packages,
				// inside the principal scope: upload-style routes take a target
				// sessionId from the query string, so the enterprise write decision
				// must run before their handler.
				if (connectionService !== void 0 && connectionService.matchFetchRoute !== void 0) {
					const route = connectionService.matchFetchRoute(pathname, request.method);
					if (route !== void 0) return authorizeFetchRoute(ctx, request, principal, route);
				}
				let payload;
				if (request.method === "POST") {
					try { payload = await request.clone().json(); } catch { payload = void 0; }
				}

				if (method !== void 0) {
					if (method === "session/list" || method === "session/search") {
						await ctx.get("sessionAccess")?.prepareWorkspaceList(principal);
					}
					const rejection = await auth.authorizeRpc(method, businessArgsOf(payload));
					if (rejection !== void 0) return new Response(JSON.stringify({
						code: rejection.code,
						message: rejection.message
					}), { status: 403, headers: { "content-type": "application/json" } });
				}

				// Remote event results (approval/question replies) are owned by the
				// gateway's registered RPC interceptor, which checks Peer identity
				// against the subscribed stream; the public invoke() path bypasses
				// that dispatch and can never complete a forwarded event. Route the
				// endpoint through the interceptor with the admitted Peer.
				if (method === "$events/result") {
					return dispatchEventResult(ctx, connectionService, method, payload, request, peer, RpcId(typeof payload?.rpcId === "string" ? payload.rpcId : randomUUID()), principal);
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

				let response;
				try {
					// The SAME business-args object the policies authorized above.
					const args = businessArgsOf(payload);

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