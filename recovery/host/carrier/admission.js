import { isSessionTransport } from "./trust.js";
import { readSessionCookie } from "./routes.js";
import { REMOTE_STREAM_MUX_PATH } from "@deepseek-ai/dsh-api-gateway/stream-protocol";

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
		const headers =
			request.headers instanceof Headers ? Object.fromEntries(request.headers.entries()) : request.headers;
		if (!isSessionTransport({ headers, socket: request.socket }, trustedHosts))
			return { kind: "deny", status: 403 };
		const { pathname } = request.url;
		const blocked = pathname === "/open-in-app" || pathname.startsWith("/open-in-app/");
		if (policy === "anonymous") {
			if (blocked) return { kind: "deny", status: 403 };
			if (
				request.transport === "http" &&
				(pathname === "/login" ||
					pathname === "/api/auth" ||
					pathname.startsWith("/api/auth/") ||
					pathname === "/favicon.svg")
			)
				return { kind: "allow" };
		}
		const token = readSessionCookie(headers["cookie"] ?? headers["Cookie"]);
		if (token === undefined) return { kind: "deny", status: 401 };
		try {
			const principal = ctx.get("auth")?.resolveTokenSync(token);
			if (principal === undefined) return { kind: "deny", status: 401 };
			const connection = ctx.get("connection");
			if (!connection) return { kind: "deny", status: 503 };
			const peer = connection.peerForPrincipal(principal, connection.generationOf(principal.userId));
			if (peer === undefined) return { kind: "deny", status: 401 };
			if (!ctx.get("sessionAccess")) return { kind: "deny", status: 503 };
			if (blocked) return { kind: "deny", status: 403 };
			if (
				request.transport === "upgrade" &&
				pathname === REMOTE_STREAM_MUX_PATH &&
				!mux?.admit(request.socket, token, peer)
			) {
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
	const { pathname } = new URL(req.url ?? "/", "http://x");
	// These retired callback paths must not fall through to the SPA or echo
	// query data. Their providers are separately withdrawn by the profile.
	if (
		pathname === "/oauth/callback" ||
		pathname === "/mcp/oauth/callback" ||
		pathname.startsWith("/mcp/oauth/callback/")
	) {
		res.writeHead(403, { "Cache-Control": "private, no-store" });
		res.end();
		return;
	}
	if (req.method !== "GET" && req.method !== "HEAD") return next();
	if (
		pathname === "/api" ||
		pathname.startsWith("/api/") ||
		pathname === "/login" ||
		pathname === "/favicon.svg" ||
		pathname === "/open-in-app" ||
		pathname.startsWith("/open-in-app/")
	)
		return next();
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

export { createEnterpriseAuthorizer, privateResources };
