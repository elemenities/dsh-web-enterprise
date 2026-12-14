import { AUTH_COOKIE_NAME, DEFAULT_MAX_REQUEST_BODY_BYTES } from "./config.js";
import { sendResponse, refuse } from "../writer-response.js";
import { Service } from "@deepseek-ai/cordis";
import { Peer } from "@deepseek-ai/dsh-client-connection";
import { isTrustedApiRequest } from "./trust.js";
import { isWebSettingsEndpoint } from "../web-settings.js";
import { isBoundOperation } from "../session-mutations.js";
import { protectedRequest } from "./upload.js";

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
	"terminal",
	"workspaceFiles",
	"desktopFiles",
	"sessionReferenceResolver",
	"fileReferences",
	"pluginManager",
	"pluginInventory",
	"pluginRegistryProbe",
	"actionCards",
	"pluginRecommendations",
	"officeKit",
	"subagents",
	"job",
	"dynamicCordisRunner",
	"deepseekChatImport",
	"schedule",
	"account",
	"connectorAccounts",
	"mcpManager",
	"messageFeedback",
	"sessionFeedback",
]);

const blockedMethods = new Set([
	"session/openWorkspacePath",
	"workspace/archiveAllSessions",
	"workspace/initializeDefault",
	"agentPresets/read",
	"deviceHub/list",
	"deviceHub/requestLogout",
	"llm/discoverModels",
	"session/search",
]);

function isBlockedHostEndpoint(endpoint) {
	const at = endpoint.indexOf("/");
	return (
		blockedMethods.has(endpoint) ||
		(at >= 0 && endpoint !== "dynamicCordisRunner/inventory" && blockedFamilies.has(endpoint.slice(0, at)))
	);
}

/** Read the session token from a Cookie header. */
function readSessionCookie(header) {
	if (header === undefined) return undefined;
	for (const part of header.split(";")) {
		const eq = part.indexOf("=");
		if (eq < 0) continue;
		const key = part.slice(0, eq).trim();
		if (key === AUTH_COOKIE_NAME) return part.slice(eq + 1).trim();
	}
	return undefined;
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
	if (
		typeof path !== "string" ||
		!path.startsWith("/api/") ||
		path === `/api/${UPLOAD_RPC}` ||
		path
			.slice(5)
			.split("/")
			.some((part) => part === "." || part === ".." || !/^[A-Za-z0-9_$.-]+$/.test(part))
	) {
		throw new Error("connection: invalid or reserved exact Fetch path");
	}
	if (
		!Array.isArray(methods) ||
		!methods.length ||
		!["buffered", "streaming"].includes(requestBody) ||
		typeof fetch !== "function"
	) {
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
		return () => {
			if (routes.get(path) === record) routes.delete(path);
		};
	}, `client-connection-enterprise: ${path} Fetch route`);
	return async () => {
		await dispose();
	};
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
	const envelope =
		"payload" in payload && payload.payload !== null && typeof payload.payload === "object"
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
	res.on("close", () => {
		if (!res.writableEnded) abort.abort();
	});
	const declaredLength = req.headers["content-length"];
	if (declaredLength !== undefined && Number(declaredLength) > maxRequestBodyBytes) {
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
	if (method === "CONNECT" || method === "TRACE" || method === "TRACK")
		return sendResponse(res, refuse(403, method));
	if (received && (method === "GET" || method === "HEAD")) return sendResponse(res, refuse(400, method));
	const request = new Request(new URL(req.url ?? "/", "http://dsh.internal"), {
		method,
		headers: Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === "string")),
		body: received ? (chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, received)) : undefined,
		signal: abort.signal,
	});
	// Carry the admitted Peer out-of-band: Request has no field for it and
	// the fetch handler must not mint a second identity for this request.
	if (admittedPeer !== undefined) ADMITTED_PEERS.set(request, admittedPeer);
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
		if (entry !== undefined && entry.generation !== generation) return undefined;
		if (entry !== undefined && entry.peer !== undefined) return entry.peer;
		const peer = new Peer(this.ctx, { principal: { kind: "owner", ...principal }, interactions: "answer" });
		this._principalPeers.set(principal.userId, { peer, generation });
		this._revoked.delete(principal.userId);
		return peer;
	}

	// Eviction takes effect before asynchronous disposal aborts the Peer.
	isCurrentPeer(userId, peer) {
		return (
			!!peer &&
			this._principalPeers.get(userId)?.peer === peer &&
			peer.principal.kind === "owner" &&
			peer.principal.userId === userId &&
			!peer.signal.aborted
		);
	}

	/**
	 * The current cache generation for one user (0 before any revocation).
	 * @param userId - the user's id.
	 * @returns the generation an admission resolved against.
	 */
	generationOf(userId) {
		const entry = this._principalPeers.get(userId);
		return entry === undefined ? 0 : entry.generation;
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
		const generation = entry === undefined ? 1 : entry.generation + 1;
		this._principalPeers.set(userId, { peer: undefined, generation });
		this._revoked.add(userId);
		if (entry !== undefined && entry.peer !== undefined) void entry.peer.dispose();
	}

	get allowsRemoteAuthorities() {
		return this._trustedHosts.length > 0;
	}

	get fetch() {
		// Cordis binds this.ctx to the plugin reading the service.
		const owner = this.ctx;
		return { register: (route) => registerFetchRoute(owner, this._fetchRoutes, route) };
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
				return () => {
					self._interceptors.delete(channel);
				};
			},
		};
	}

	get browserPeer() {
		return this._browserPeer;
	}

	requestRejection(request) {
		if (!isTrustedApiRequest(request, this._trustedHosts)) return 403;
		return undefined;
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
				const endpoint = pathname.startsWith(channel + "/")
					? pathname.slice(channel.length + 1)
					: undefined;
				if (
					endpoint !== undefined &&
					(isBlockedHostEndpoint(endpoint) ||
						isWebSettingsEndpoint(endpoint) ||
						isBoundOperation(endpoint))
				) {
					return refuse(403, request.method);
				}
				const route = self.fetchRoute(pathname);
				if (route || FETCH_RULES.has(pathname)) {
					const rejection = self.requestRejection(request);
					if (rejection) return refuse(rejection, request.method);
					return protectedRequest(self._owner, self, request, url, peer, route);
				}
				// Only the admitted mounted handler can dispatch unary calls or
				// settle an event. Never probe arbitrary interceptors on a miss.
				return refuse(404, request.method);
			},
		};
	}
}

export {
	FETCH_RULES,
	readSessionCookie,
	UPLOAD_RPC,
	businessArgsOf,
	EnterpriseConnectionService,
	isBlockedHostEndpoint,
	PRIVILEGED_METHODS,
	ADMITTED_PEERS,
	bridge,
};
