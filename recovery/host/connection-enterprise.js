import {
	DEFAULT_MAX_REQUEST_BODY_BYTES,
	assertImageBodyCapacity,
	Config,
	inject,
	name,
} from "./carrier/config.js";
import { assertTrustedAuthority, isTrustedApiRequest, isSessionTransport, loopbackPeer } from "./carrier/trust.js";
import { createEnterpriseMux } from "./enterprise-mux.js";
import { REMOTE_STREAM_MUX_PATH } from "@deepseek-ai/dsh-api-gateway/stream-protocol";
import { createEnterpriseAuthorizer, privateResources } from "./carrier/admission.js";
import {
	EnterpriseConnectionService,
	isBlockedHostEndpoint,
	PRIVILEGED_METHODS,
	ADMITTED_PEERS,
	FETCH_RULES,
	UPLOAD_RPC,
	readSessionCookie,
	businessArgsOf,
	bridge,
} from "./carrier/routes.js";
import { isWebSettingsEndpoint, isWebSettingsRequest } from "./web-settings.js";
import { isBoundOperation } from "./session-mutations.js";
import { isGenericRpc } from "./rpc-access.js";
import { refuse } from "./writer-response.js";
import { protectedRequest, resolvePrincipal, authorizeFetchRoute } from "./carrier/upload.js";
import { ATTACHMENT_RPC } from "./session-attachments.js";
import { loginProviders, sessionProviders, currentProviders } from "./carrier/authority.js";
import { providerOf } from "./stream-authority.js";
import { webSettingsRequest } from "./carrier/settings.js";
import { readAttachment } from "./carrier/attachments.js";
import { boundRequest } from "./carrier/bound.js";
import { genericRequest } from "./carrier/unary.js";
import { API_PATH } from "@deepseek-ai/dsh-client-connection";

/**
 * Mounts the API carrier with enterprise admission control.
 * @param ctx - host plugin context.
 * @param config - resolved plugin config.
 */
function apply(ctx, config) {
	const trustedHosts = config?.trustedHosts ?? [];
	const maxRequestBodyBytes = config?.maxRequestBodyBytes ?? DEFAULT_MAX_REQUEST_BODY_BYTES;
	for (const entry of trustedHosts) assertTrustedAuthority(entry);
	if (ctx.get("attachments") !== undefined) assertImageBodyCapacity(ctx, maxRequestBodyBytes);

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
		if (auth === undefined || connection === undefined) return;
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
			const method = pathname.startsWith("/api/") ? pathname.slice(5) : undefined;
			const settings = method !== undefined && isWebSettingsEndpoint(method);
			const bound = isBoundOperation(method);
			const generic = isGenericRpc(method);
			if (
				method !== undefined &&
				(isBlockedHostEndpoint(method) ||
					((bound || generic) && (request.method !== "POST" || requestUrl.href.includes("?"))) ||
					(settings && !isWebSettingsRequest(method, request, requestUrl)))
			)
				return refuse(403, request.method);

			// Loopback gate for privileged methods.
			if (method !== undefined && PRIVILEGED_METHODS.has(method) && !isTrustedApiRequest(request, [])) {
				return new Response("forbidden", { status: 403 });
			}

			const connectionService = ctx.get("connection");
			const admittedPeer = ADMITTED_PEERS.get(request);
			if (!settings && !bound && !generic) {
				const route = connectionService?.fetchRoute(pathname);
				if (route || FETCH_RULES.has(pathname) || method === UPLOAD_RPC) {
					return protectedRequest(ctx, connectionService, request, requestUrl, admittedPeer, route);
				}
			}

			const attachmentRead = method === ATTACHMENT_RPC;
			if (!bound && !attachmentRead && !settings && !generic) {
				return method?.includes("/")
					? refuse(403, request.method)
					: new Response("not found", { status: 404 });
			}
			const token = readSessionCookie(request.headers.get("cookie") ?? undefined);
			const unauthenticated = () => refuse(401, request.method);
			if (token === undefined) return unauthenticated();
			let providers, auth, principal, readPrincipal;
			try {
				providers = settings
					? loginProviders(ctx, connectionService)
					: sessionProviders(ctx, connectionService, attachmentRead);
				providers.typertGateway = providerOf(ctx.get("typertGateway"));
				auth = providers.auth;
				principal = await resolvePrincipal(auth, token);
				if (!currentProviders(ctx, providers)) return refuse(503, request.method);
				if (!principal) return unauthenticated();
				readPrincipal = auth.streamPrincipalReader(token);
			} catch {
				return refuse(503, request.method);
			}

			// Resolve the principal's Peer NOW, before any further await. When the
			// webserver admitted this request it hands the same Peer to the route
			// handler (ADMITTED_PEERS); reuse it so one request never mints a
			// second identity and a revocation during the resolution window
			// surfaces as an aborted admitted Peer. Without an admitted Peer
			// (runtimes pre-admission), stamp the current cache generation.
			let peer;
			if (admittedPeer !== undefined) {
				if (admittedPeer.signal.aborted) return unauthenticated();
				peer = admittedPeer;
			} else {
				const generation =
					connectionService === undefined ? 0 : connectionService.generationOf(principal.userId);
				peer =
					connectionService === undefined
						? undefined
						: connectionService.peerForPrincipal(principal, generation);
			}
			if (!connectionService.isCurrentPeer(principal.userId, peer)) return unauthenticated();
			// Correlate browser reservations without changing native gateway argument schemas.
			const reservation = request.headers.get("x-dsh-workspace-reservation");
			const caller =
				reservation === null && method !== "workspace/create"
					? principal
					: { ...principal, workspaceReservation: reservation ?? undefined };
			return await auth.withPrincipal(caller, async () => {
				let payload;
				if (request.method === "POST") {
					try {
						payload = await request.json();
					} catch {
						payload = undefined;
					}
				}
				const args = businessArgsOf(payload);
				const namedId = method === "session/create" ? args.request?.sessionId : undefined;
				if (typeof namedId !== "string") return dispatch(args, payload);
				if (pendingCreates.has(namedId)) {
					return refuse(403, request.method, false, {
						code: "session-create-in-progress",
						message: "Session creation in progress.",
					});
				}
				pendingCreates.add(namedId);
				try {
					return await dispatch(args, payload);
				} finally {
					pendingCreates.delete(namedId);
				}
			});

			async function dispatch(args, payload) {
				if (settings)
					return webSettingsRequest(
						ctx,
						request,
						method,
						payload,
						args,
						providers,
						readPrincipal,
						peer,
						acknowledged,
					);
				if (attachmentRead)
					return readAttachment(ctx, request, args, payload?.rpcId, providers, readPrincipal, peer);
				if (bound)
					return boundRequest(
						ctx,
						request,
						method,
						args,
						payload?.rpcId,
						providers,
						readPrincipal,
						peer,
						caller,
					);
				if (payload === undefined) return refuse(400, request.method);
				return genericRequest(
					ctx,
					request,
					method,
					payload,
					args,
					providers,
					readPrincipal,
					peer,
					principal,
					mux,
				);
			}
		},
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
			const endpoint = new URL(req.url ?? "/", "http://dsh.internal").pathname.slice(5);
			if (
				!isSessionTransport(req, trustedHosts) ||
				(PRIVILEGED_METHODS.has(endpoint) && !loopbackPeer(req.socket))
			) {
				res.writeHead(403);
				res.end("forbidden");
				return;
			}
			await bridge(req, res, fetchHandler, maxRequestBodyBytes, peer);
		},
	};
	ctx.effect(() => ctx.webServer.register(route), "client-connection-enterprise: /api route");
}

export {
	API_PATH,
	Config,
	apply,
	assertTrustedAuthority,
	authorizeFetchRoute,
	businessArgsOf,
	createEnterpriseAuthorizer,
	inject,
	isSessionTransport,
	isTrustedApiRequest,
	name,
};
