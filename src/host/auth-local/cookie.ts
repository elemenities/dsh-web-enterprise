// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * Session-cookie helpers. One cookie name, HttpOnly + SameSite=Strict; no
 * `Secure` attribute because intranet deployments serve plain HTTP behind an
 * operator-managed boundary — deployments terminating TLS must strip/inject
 * the attribute at their proxy (documented in the package README) rather
 * than half-serve it here.
 * @module @duiba/dsh-host-auth-local/src/cookie
 */

/** The one cookie carrying the login-session token. */
export const AUTH_COOKIE_NAME = 'dsh_session'

/**
 * Parse a `cookie` header into its pairs. Duplicate names keep the first
 * occurrence (RFC 6265 servers send one; a hostile duplicate cannot shadow
 * the real value this way).
 * @param header - the raw `cookie` header value, if present.
 * @param name - the cookie name to find.
 * @returns the first cookie by name.
 */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq).trim() !== name) continue
    return part.slice(eq + 1).trim()
  }
  return undefined
}

/**
 * Build the Set-Cookie value establishing one session.
 * @param token - the raw session token.
 * @param maxAgeSeconds - cookie lifetime in seconds.
 * @returns the `Set-Cookie` header value.
 */
export function buildSessionCookie(token: string, maxAgeSeconds: number): string {
  return `${AUTH_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}`
}

/**
 * Build the Set-Cookie value clearing the session cookie.
 * @returns the expired `Set-Cookie` header value.
 */
export function buildClearCookie(): string {
  return `${AUTH_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`
}
