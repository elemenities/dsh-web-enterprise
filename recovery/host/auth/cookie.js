/** The one cookie carrying the login-session token. */
const AUTH_COOKIE_NAME = "dsh_session";

/**
 * Parse a `cookie` header into its pairs. Duplicate names keep the first
 * occurrence (RFC 6265 servers send one; a hostile duplicate cannot shadow
 * the real value this way).
 * @param header - the raw `cookie` header value, if present.
 * @param name - the cookie name to find.
 * @returns the first cookie by name.
 */
function readCookie(header, name) {
	if (header === undefined) return undefined;
	for (const part of header.split(";")) {
		const eq = part.indexOf("=");
		if (eq === -1) continue;
		if (part.slice(0, eq).trim() !== name) continue;
		return part.slice(eq + 1).trim();
	}
}

/** Plain HTTP is opt-in only for a verified local development socket. */
function buildSessionCookie(token, maxAgeSeconds, secure = true) {
	return `${AUTH_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

function buildClearCookie(secure = true) {
	return buildSessionCookie("", 0, secure);
}

export { readCookie, AUTH_COOKIE_NAME, buildSessionCookie, buildClearCookie };
