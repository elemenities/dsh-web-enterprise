import { isSessionTransport } from "../connection-enterprise.js";
import { readCookie, AUTH_COOKIE_NAME, buildSessionCookie, buildClearCookie } from "./cookie.js";
import { ADMIN_ROLE_ID, sha256Hex } from "./service.js";
import { renderLoginPage } from "./login-page.js";

/**
 * The auth HTTP surface: the self-serve `/api/auth/*` endpoints and the
 * `/login` page. The transport admission fence itself (unauthenticated `/api`
 * requests answered 401, upgrade sockets without a principal rejected,
 * request-scoped principals around RPC dispatch) lives in the enterprise
 * connection carrier; this package owns only its own routes, so the
 * composition — not this package — orders startup.
 * @module @duiba/dsh-host-auth-local/src/http
 */
/** The self-serve API prefix; a longer prefix than `/api`, so it claims its subtree first. */
const AUTH_API_PREFIX = "/api/auth";

/** Largest accepted login body. */
const MAX_LOGIN_BODY_BYTES = 4096;

/**
 * Mount the whole HTTP surface. Registers the `/api/auth` prefix route and
 * the `/login` page route; every registration is an effect under the calling
 * fiber.
 * @param ctx - context carrying `webServer` and the `auth` service.
 * @param service - the local auth service instance.
 * @returns the disposer removing every registration.
 */
function mountAuthHttp(ctx, service) {
	// rc.1's WebServer defaults every route to `auth: 'required'` and admits
	// through webserver/authorize before the handler runs; without an explicit
	// anonymous policy the admission layer would 401 these routes before the
	// credential check or login page ever runs. Both handlers keep their own
	// loopback authority fence even when the web profile trusts another host.
	function handler(page) {
		return async (req, res) => {
			res.setHeader("Cache-Control", "private, no-store");
			if (page && req.method !== "GET" && req.method !== "HEAD") {
				res.writeHead(405, { Allow: "GET, HEAD" });
				res.end();
				return;
			}
			if (!isSessionTransport(req, [])) {
				sendJson(res, 403, {
					code: "forbidden",
					message: "Request origin is not trusted.",
				});
				return;
			}
			try {
				return await withRequestPrincipal(service, req, () =>
					page ? handleLoginPage(req, res, service) : handleAuthApi(req, res, service, ctx),
				);
			} catch {
				if (res.headersSent) return res.destroy();
				res.writeHead(503, { "content-type": "application/json" });
				res.end(
					req.method === "HEAD"
						? undefined
						: JSON.stringify({ code: "unavailable", message: "Authentication unavailable." }),
				);
			}
		};
	}
	const disposeApi = ctx.effect(
		() =>
			ctx.webServer.register({
				kind: "prefix",
				path: AUTH_API_PREFIX,
				auth: "anonymous",
				handler: handler(false),
			}),
		"auth-local: /api/auth route",
	);
	const disposeLoginPage = ctx.effect(
		() =>
			ctx.webServer.register({
				kind: "exact",
				path: "/login",
				auth: "anonymous",
				handler: handler(true),
			}),
		"auth-local: /login route",
	);
	return () => {
		disposeLoginPage();
		disposeApi();
	};
}

/**
 * Run one route handler inside the request's principal scope when the cookie
 * carries a valid session, so `currentPrincipal()` observes the caller.
 * Unauthenticated requests run unscoped — exactly the state the handlers
 * must then report.
 */
async function withRequestPrincipal(service, req, fn) {
	const principal = await principalOfRequest(service, req);
	return principal === undefined ? fn() : service.withPrincipal(principal, fn);
}

/** Resolve the request's cookie into a principal, when it carries a valid one. */
async function principalOfRequest(service, req) {
	const token = readCookie(req.headers.cookie, AUTH_COOKIE_NAME);
	if (token === undefined) return undefined;
	return service.resolveToken(token);
}

/** Serve the `/api/auth` subtree: `login`, `logout`, `session`. */
async function handleAuthApi(req, res, service, ctx) {
	/* v8 ignore next -- `?? '/'` arm: node:http always sets url on server requests. */
	const pathname = new URL(req.url ?? "/", "http://x").pathname;
	if (pathname === "/api/auth/login" && req.method === "POST") {
		const body = await readJsonBody(req, res);
		if (body === undefined) return;
		const username = typeof body === "object" && body !== null ? body.username : undefined;
		const password = typeof body === "object" && body !== null ? body.password : undefined;
		if (typeof username !== "string" || typeof password !== "string") {
			sendJson(res, 400, {
				code: "invalid-request",
				message: "username and password are required.",
			});
			return;
		}
		const remoteAddress = req.socket.remoteAddress ?? "unknown";
		const outcome = await service.login(username, password, remoteAddress);
		if (!outcome.ok) {
			if (outcome.code === "unavailable")
				return sendJson(res, 503, { code: "unavailable", message: "Authentication unavailable." });
			sendJson(res, outcome.code === "rate-limited" ? 429 : 401, {
				code: outcome.code,
				message:
					outcome.code === "rate-limited"
						? "Too many failed attempts. Try again later."
						: "Invalid username or password.",
			});
			return;
		}
		res.writeHead(200, {
			"content-type": "application/json",
			"set-cookie": buildSessionCookie(outcome.token, outcome.maxAgeSeconds, req.socket.encrypted === true),
		});
		res.end(
			JSON.stringify({
				authenticated: true,
				principal: outcome.principal,
				expiresAt: outcome.expiresAt,
			}),
		);
		return;
	}
	if (pathname === "/api/auth/logout" && req.method === "POST") {
		const token = readCookie(req.headers.cookie, AUTH_COOKIE_NAME);
		if (token !== undefined) await service.logout(token);
		res.writeHead(200, {
			"content-type": "application/json",
			"set-cookie": buildClearCookie(req.socket.encrypted === true),
		});
		res.end(JSON.stringify({ authenticated: false }));
		return;
	}
	if (pathname === "/api/auth/session" && req.method === "GET") {
		const principal = service.currentPrincipal();
		if (principal?.roles.includes(ADMIN_ROLE_ID)) {
			const access = ctx.get("sessionAccess");
			if (access) {
				const groups = access
					.workspaceScopes(principal)
					.map((scope) => scope.scopeId)
					.filter((id) => id !== "personal")
					.sort();
				res.setHeader("X-DSH-Audit-Scopes", sha256Hex(JSON.stringify(groups)));
			}
		}
		sendJson(
			res,
			200,
			principal === undefined
				? { authenticated: false }
				: {
						authenticated: true,
						principal,
					},
		);
		return;
	}
	if (pathname === "/api/auth/login" || pathname === "/api/auth/logout" || pathname === "/api/auth/session") {
		sendJson(res, 405, {
			code: "method-not-allowed",
			message: "Unsupported method for this endpoint.",
		});
		return;
	}
	sendJson(res, 404, {
		code: "not-found",
		message: "Unknown auth endpoint.",
	});
}

/** Serve the `/login` page; an authenticated visitor bounces to the app. */
function handleLoginPage(req, res, service) {
	if (service.currentPrincipal() !== undefined) {
		res.writeHead(302, { location: "/" });
		res.end();
		return;
	}
	const error = new URL(req.url ?? "/", "http://x").searchParams.get("error") ?? undefined;
	res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
	res.end(req.method === "HEAD" ? undefined : renderLoginPage(error === "" ? undefined : error));
}

/** Read one bounded JSON body; answers the response itself on failure. */
async function readJsonBody(req, res) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > MAX_LOGIN_BODY_BYTES) {
			sendJson(res, 413, {
				code: "payload-too-large",
				message: "Login body exceeds the accepted size.",
			});
			return;
		}
		chunks.push(chunk);
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		sendJson(res, 400, {
			code: "invalid-json",
			message: "Request body is not valid JSON.",
		});
		return;
	}
}

/** Write one JSON response. */
function sendJson(res, status, body) {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(body));
}

export { mountAuthHttp };
