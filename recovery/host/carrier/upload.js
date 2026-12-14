import { readSessionCookie, UPLOAD_RPC, FETCH_RULES, businessArgsOf } from "./routes.js";
import { refuse, protectResponse } from "../writer-response.js";
import { sessionProviders, currentProviders, fetchTarget, sessionCheck } from "./authority.js";
import { nonemptyId } from "../stream-access.js";
import { remoteErrorOf } from "@deepseek-ai/dsh-typert-protocol";
import { RpcId } from "@deepseek-ai/dsh-client-connection";

function resolvePrincipal(auth, token) {
	if (auth && token !== undefined) return auth.resolveToken(token);
}

// Both Fetch entry points require an already-admitted Peer. Only the mounted
// carrier also routes the encoded upload here, never through the Fetch registry.
async function protectedRequest(ctx, connection, request, url, peer, route) {
	const { method } = request;
	const token = readSessionCookie(request.headers.get("cookie") ?? undefined);
	if (token === undefined) return refuse(401, method);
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
		const token = readSessionCookie(request.headers.get("cookie") ?? undefined);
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
	return (
		value !== null &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		Object.keys(value).every((key) => keys.includes(key))
	);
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
	if (
		!fields(payload, ["type", "rpcId", "method", "payload"]) ||
		payload.type !== "client-request" ||
		typeof payload.rpcId !== "string" ||
		payload.method !== UPLOAD_RPC ||
		!fields(payload.payload, ["args"]) ||
		!fields(payload.payload.args, ["agentId", "request"])
	) {
		return refuse(403, method);
	}
	const args = businessArgsOf(payload);
	if (
		!fields(args.request, ["data", "name"]) ||
		typeof args.request.data !== "string" ||
		(args.request.name !== undefined && typeof args.request.name !== "string")
	)
		return refuse(403, method);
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
		result = {
			ok: false,
			error:
				remote && remote.code !== "gateway/internal"
					? { code: remote.code, message: remote.message, details: remote.details }
					: { code: "gateway/internal", message: "Request refused.", details: {} },
		};
	}
	status = check();
	if (status) return refuse(status, method, true);
	const response = Response.json({ type: "server-response", rpcId: RpcId(payload.rpcId), result });
	return protectResponse(response, check, method, signal, (status) => refuse(status, method, true));
}

export { protectedRequest, fields, resolvePrincipal, authorizeFetchRoute };
