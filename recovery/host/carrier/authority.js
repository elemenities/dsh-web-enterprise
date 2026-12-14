import { FETCH_RULES } from "./routes.js";
import { nonemptyId } from "../stream-access.js";
import { providerOf } from "../stream-authority.js";
import { RpcId } from "@deepseek-ai/dsh-client-connection";
import { randomUUID } from "node:crypto";

function fetchTarget(url, method) {
	const rule = FETCH_RULES.get(url.pathname);
	if (!rule?.methods.includes(method)) return;
	const remaining = new Set(rule.keys);
	for (const [key, value] of url.searchParams) {
		if (!remaining.delete(key) || (key === "includeDescendants" && value !== "false")) return;
	}
	return nonemptyId(url.searchParams.get("sessionId"));
}

const POLICY_GENERATION = Symbol("rpcPolicyGeneration");

function loginProviders(ctx, connection) {
	const auth = providerOf(ctx.get("auth"));
	return {
		auth,
		[POLICY_GENERATION]: auth?.rpcPolicyGeneration,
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
	if (providers.auth?.rpcPolicyGeneration !== providers[POLICY_GENERATION]) return false;
	for (const name in providers) {
		if (!providers[name] || providerOf(ctx.get(name)) !== providers[name]) return false;
	}
	if (providers.typertGateway && typeof providers.typertGateway.invoke !== "function") return false;
	return (
		!providers.sessionQuery ||
		(typeof providers.sessionQuery.observeSession === "function" &&
			typeof providers.attachments.readImage === "function")
	);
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
	return Response.json({
		type: "server-response",
		rpcId: RpcId(typeof rpcId === "string" ? rpcId : randomUUID()),
		result,
	});
}

function sameGrants(previous, current) {
	return (
		previous === current ||
		(previous?.length === current?.length && previous.every((entry, index) => entry === current[index]))
	);
}

export {
	loginStatus,
	sameGrants,
	gatewayFailure,
	rpcResponse,
	sessionCheck,
	sessionProviders,
	currentProviders,
	fetchTarget,
	loginProviders,
};
