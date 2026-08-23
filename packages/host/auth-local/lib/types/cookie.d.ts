/**
 * Session-cookie helpers. One cookie name, HttpOnly + SameSite=Strict; no
 * `Secure` attribute because intranet deployments serve plain HTTP behind an
 * operator-managed boundary — deployments terminating TLS must strip/inject
 * the attribute at their proxy (documented in the package README) rather
 * than half-serve it here.
 * @module @duiba/dsh-host-auth-local/src/cookie
 */
/** The one cookie carrying the login-session token. */
export declare const AUTH_COOKIE_NAME = "dsh_session";
/**
 * Parse a `cookie` header into its pairs. Duplicate names keep the first
 * occurrence (RFC 6265 servers send one; a hostile duplicate cannot shadow
 * the real value this way).
 * @param header - the raw `cookie` header value, if present.
 * @param name - the cookie name to find.
 * @returns the first cookie by name.
 */
export declare function readCookie(header: string | undefined, name: string): string | undefined;
/**
 * Build the Set-Cookie value establishing one session.
 * @param token - the raw session token.
 * @param maxAgeSeconds - cookie lifetime in seconds.
 * @returns the `Set-Cookie` header value.
 */
export declare function buildSessionCookie(token: string, maxAgeSeconds: number): string;
/**
 * Build the Set-Cookie value clearing the session cookie.
 * @returns the expired `Set-Cookie` header value.
 */
export declare function buildClearCookie(): string;
//# sourceMappingURL=cookie.d.ts.map