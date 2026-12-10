// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * The auth HTTP surface: the self-serve `/api/auth/*` endpoints and the
 * `/login` page. The transport admission fence itself (unauthenticated `/api`
 * requests answered 401, upgrade sockets without a principal rejected,
 * request-scoped principals around RPC dispatch) lives in the enterprise
 * connection carrier; this package owns only its own routes, so the
 * composition — not this package — orders startup.
 * @module @duiba/dsh-host-auth-local/src/http
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
// Activates the webServer Context merge used below.
import type {} from '@deepseek-ai/dsh-host-webserver'
import { isTrustedApiRequest } from '@duiba/dsh-client-connection-enterprise'
import type { Principal } from '@duiba/dsh-auth'
import { AUTH_COOKIE_NAME, buildClearCookie, buildSessionCookie, readCookie } from './cookie.ts'
import { renderLoginPage } from './login-page.ts'
import type { LocalAuthService } from './service.ts'

/** The self-serve API prefix; a longer prefix than `/api`, so it claims its subtree first. */
const AUTH_API_PREFIX = '/api/auth'
/** Largest accepted login body. */
const MAX_LOGIN_BODY_BYTES = 4096

/**
 * Mount the whole HTTP surface. Registers the `/api/auth` prefix route and
 * the `/login` page route; every registration is an effect under the calling
 * fiber.
 * @param ctx - context carrying `webServer` and the `auth` service.
 * @param service - the local auth service instance.
 * @returns the disposer removing every registration.
 */
export function mountAuthHttp(ctx: Context, service: LocalAuthService): () => void {
  const disposeApi = ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: AUTH_API_PREFIX,
    handler: (req, res) => void withRequestPrincipal(service, req, () => handleAuthApi(req, res, service)),
  }), 'auth-local: /api/auth route')
  const disposeLoginPage = ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/login',
    handler: (req, res) => { void withRequestPrincipal(service, req, () => { handleLoginPage(req, res, service) }) },
  }), 'auth-local: /login route')
  return () => {
    void disposeLoginPage()
    void disposeApi()
  }
}

/**
 * Run one route handler inside the request's principal scope when the cookie
 * carries a valid session, so `currentPrincipal()` observes the caller.
 * Unauthenticated requests run unscoped — exactly the state the handlers
 * must then report.
 */
async function withRequestPrincipal<T>(
  service: LocalAuthService,
  req: IncomingMessage,
  fn: () => T | Promise<T>,
): Promise<T> {
  const principal = await principalOfRequest(service, req)
  return principal === undefined ? fn() : service.withPrincipal(principal, fn)
}

/** Resolve the request's cookie into a principal, when it carries a valid one. */
async function principalOfRequest(service: LocalAuthService, req: IncomingMessage): Promise<Principal | undefined> {
  const token = readCookie(req.headers.cookie, AUTH_COOKIE_NAME)
  if (token === undefined) return undefined
  return service.resolveToken(token)
}

/** Serve the `/api/auth` subtree: `login`, `logout`, `session`. */
async function handleAuthApi(
  req: IncomingMessage,
  res: ServerResponse,
  service: LocalAuthService,
): Promise<void> {
  // Same fence the /api carrier applies: our Host authority, same-origin
  // browser marks. Without it a cross-site page could POST a login.
  if (!isTrustedApiRequest(req, [])) {
    sendJson(res, 403, { code: 'forbidden', message: 'Request origin is not trusted.' })
    return
  }
  /* v8 ignore next -- `?? '/'` arm: node:http always sets url on server requests. */
  const pathname = new URL(req.url ?? '/', 'http://x').pathname
  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const body = await readJsonBody(req, res)
    if (body === undefined) return
    const username = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).username : undefined
    const password = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).password : undefined
    if (typeof username !== 'string' || typeof password !== 'string') {
      sendJson(res, 400, { code: 'invalid-request', message: 'username and password are required.' })
      return
    }
    const remoteAddress = req.socket.remoteAddress ?? 'unknown'
    const outcome = await service.login(username, password, remoteAddress)
    if (!outcome.ok) {
      const status = outcome.code === 'rate-limited' ? 429 : 401
      sendJson(res, status, { code: outcome.code, message: outcome.code === 'rate-limited' ? 'Too many failed attempts. Try again later.' : 'Invalid username or password.' })
      return
    }
    res.writeHead(200, {
      'content-type': 'application/json',
      'set-cookie': buildSessionCookie(outcome.token, outcome.maxAgeSeconds),
    })
    res.end(JSON.stringify({ authenticated: true, principal: outcome.principal, expiresAt: outcome.expiresAt }))
    return
  }
  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const token = readCookie(req.headers.cookie, AUTH_COOKIE_NAME)
    if (token !== undefined) await service.logout(token)
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': buildClearCookie() })
    res.end(JSON.stringify({ authenticated: false }))
    return
  }
  if (pathname === '/api/auth/session' && req.method === 'GET') {
    const principal = service.currentPrincipal()
    sendJson(res, 200, principal === undefined ? { authenticated: false } : { authenticated: true, principal })
    return
  }
  if (pathname === '/api/auth/login' || pathname === '/api/auth/logout' || pathname === '/api/auth/session') {
    sendJson(res, 405, { code: 'method-not-allowed', message: 'Unsupported method for this endpoint.' })
    return
  }
  sendJson(res, 404, { code: 'not-found', message: 'Unknown auth endpoint.' })
}

/** Serve the `/login` page; an authenticated visitor bounces to the app. */
function handleLoginPage(req: IncomingMessage, res: ServerResponse, service: LocalAuthService): void {
  if (service.currentPrincipal() !== undefined) {
    res.writeHead(302, { location: '/' })
    res.end()
    return
  }
  /* v8 ignore next -- `?? '/'` arm: node:http always sets url on server requests. */
  const query = new URL(req.url ?? '/', 'http://x').searchParams
  const error = query.get('error') ?? undefined
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(renderLoginPage(error === '' ? undefined : error))
}

/** Read one bounded JSON body; answers the response itself on failure. */
async function readJsonBody(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_LOGIN_BODY_BYTES) {
      sendJson(res, 413, { code: 'payload-too-large', message: 'Login body exceeds the accepted size.' })
      return undefined
    }
    chunks.push(chunk as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    sendJson(res, 400, { code: 'invalid-json', message: 'Request body is not valid JSON.' })
    return undefined
  }
}

/** Write one JSON response. */
function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
