import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import type { WebAdmission } from '@deepseek-ai/dsh-host-webserver'
import { z } from 'zod'
import type { Availability, Identity } from '../../../packages/contracts/identity.js'
import { capabilities, userKey } from '../rbac/policy.js'
import { Administration } from '../rbac/admin.js'
import { Authority, opaque, Refusal } from './authority.js'
import { LocalLogin, oidc } from './providers.js'
import { ApiError } from '../../../packages/contracts/chat.js'
import { Broker } from '../../../packages/dsh-compat/broker.js'
import { Chat, available as chatAvailable } from '../conversation/chat.js'
import { dispatch } from '../http/api.js'
import { loginFailure, mountShell } from '../http/shell.js'

const routes = [
  ['GET', 'login', 'anonymous'], ['GET', 'callback', 'anonymous'], ['POST', 'local', 'anonymous'],
  ['GET', 'me', 'required'], ['GET', 'capabilities', 'required'], ['POST', 'logout', 'required'],
] as const
const prefix = '/api/v1/'
const disabled: Availability = { native: new Set(), environment: new Set(), temporary: false }
function csrf(req: IncomingMessage, expected: string) {
  const raw = req.headers['x-csrf']
  const proof = Buffer.from(typeof raw === 'string' ? raw : '')
  return proof.length === expected.length && timingSafeEqual(proof, Buffer.from(expected))
}
const field = (name: string, value: string, age: number) =>
  `__Host-${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`
function cookie(header: string | undefined, name: string) {
  const key = `__Host-${name}=`
  const parts = header?.split(';').map(s => s.trim()).filter(s => s.startsWith(key))
  if (!parts?.length) return ''
  if (parts.length !== 1) throw new Refusal(401)
  return parts[0]!.slice(key.length)
}
const credentials = z.strictObject({ username: z.string().min(1).max(255), password: z.string().min(1).max(1024) })
async function body(req: IncomingMessage) {
  if (req.headers['content-type'] !== 'application/json' || req.headers['transfer-encoding'] ||
      !req.headers['content-length'] || Number(req.headers['content-length']) > 4096) throw new Refusal(400)
  req.setTimeout(5000, () => req.destroy())
  let text = ''
  req.setEncoding('utf8')
  for await (const part of req) text += part
  try { return credentials.parse(JSON.parse(text)) } catch { throw new Refusal(400) }
}

export function mount(ctx: Context, path: string) {
  const origin = ctx.webServer.getOrigin()
  const host = new URL(origin).host
  const authority = new Authority(ctx, path)
  const local = new LocalLogin()
  const initial = authority.current()
  const secret = process.env.DSH_ENTERPRISE_OIDC_SECRET
  if (initial.oidc && !secret) throw new Refusal(503)
  const client = initial.oidc && secret ? oidc(initial.oidc, origin, secret) : undefined
  const shell = process.env.DSH_ENTERPRISE_SHELL === '1'
  if (shell) mountShell(ctx, authority)
  const root = process.env.DSH_ENTERPRISE_CHAT
  let chat: Chat | undefined
  if (root !== undefined) {
    try {
      chat = new Chat(new Broker(root), process.env.DSH_ENTERPRISE_PROJECTS === '1'
        ? tenant => authority.current().tenants.find(t => t.id === tenant)?.accounts
          .filter(a => !a.disabled).map(a => userKey(a.issuer, a.subject)) ?? []
        : undefined)
    }
    catch { ctx.logger.warn('enterprise: personal Chat unavailable') }
    ctx.effect(() => () => chat?.close(), 'enterprise: native Chat')
  }
  const base = chat?.work?.available ?? (chat ? chatAvailable : disabled)
  const temporary = chat?.temporary
  const content: Availability = temporary ? {
    native: new Set([...base.native, 'chat.temporary.create'] as const),
    environment: new Set([...base.environment, 'chat.temporary.create'] as const),
    get temporary() { return temporary.available },
  } : base
  const admin = process.env.DSH_ENTERPRISE_ADMIN === '1' ? new Administration(authority, path, content) : undefined
  if (admin) ctx.effect(() => () => admin.close(), 'enterprise: policy writer')
  if (root !== undefined || shell || admin) {
    ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: '/api/v1', auth: 'required',
      handler: (req, res, peer) => dispatch(req, res, chat, admin, request => {
        if (!peer || peer.principal.kind !== 'enterprise') throw new Refusal(401)
        const actor = peer.principal
        const token = cookie(req.headers.cookie, 'session')
        return {
          signal: peer.signal,
          audit: (action, status, id) => authority.audit(action, status, actor, request, id || undefined),
          access() {
            const session = authority.session(token)
            if (session.peer !== peer) throw new Refusal(401)
            if (req.method !== 'GET' && (req.headers.origin !== origin || !csrf(req, session.csrf))) throw new ApiError(403, 'denied')
            return session.access
          },
        }
      }),
    }), 'enterprise: authenticated API')
  }
  const available = admin?.available ?? content
  ctx.effect(() => {
    const timer = setInterval(() => authority.sweep(), 250)
    return () => { clearInterval(timer); authority.close() }
  }, 'enterprise: session lifetime')

  // rc.1 requires a live Peer before dispatch, not just a truthy token.
  ctx.on('webserver/authorize', (request, rule): WebAdmission => {
    const headers = request.headers
    if (request.transport !== 'http' || headers instanceof Headers || headers.host !== host ||
        (headers.origin !== undefined && headers.origin !== origin) || headers.forwarded !== undefined ||
        Object.keys(headers).some(k => k.startsWith('x-forwarded-'))) return { kind: 'deny', status: 403 }
    try {
      if (rule === 'anonymous') return { kind: 'allow' }
      const token = cookie(typeof headers.cookie === 'string' ? headers.cookie : undefined, 'session')
      return { kind: 'allow', peer: authority.session(token).peer }
    } catch (error) {
      const status = error instanceof Refusal && error.status === 401 ? 401 : 503
      try { authority.audit('admission', status) } catch { return { kind: 'deny', status: 503 } }
      return { kind: 'deny', status }
    }
  })

  async function handle(req: IncomingMessage, res: ServerResponse, peer: PeerScope | undefined, route: typeof routes[number]) {
    const [method, name, rule] = route
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const actor = peer?.principal.kind === 'enterprise' ? peer.principal : undefined
    try {
      const target = prefix + name
      if (req.method !== method || !req.url || (req.url !== target && !(name === 'callback' && req.url.startsWith(target + '?'))) ||
          (method === 'POST' && req.headers.origin !== origin)) throw new Refusal(403)
      const previous = cookie(req.headers.cookie, 'session')
      if (rule === 'required') {
        const session = authority.session(previous)
        if (!actor || !peer || session.peer !== peer) throw new Refusal(401)
        if (name === 'logout') {
          if (!csrf(req, session.csrf)) throw new Refusal(403)
          authority.revoke(previous)
          authority.audit(name, 204, actor)
          res.writeHead(204, { 'Set-Cookie': field('session', '', 0) }).end()
          return
        }
        const stream = name === 'capabilities' && req.headers.accept === 'text/event-stream'
        const value = name === 'me' ? { user: actor.user, name: session.access.name, csrf: session.csrf }
          : { actions: capabilities(session.access, available) }
        authority.audit(name, 200, actor)
        if (stream) {
          const stop = () => { res.end() }
          peer.signal.addEventListener('abort', stop, { once: true })
          res.once('close', () => peer.signal.removeEventListener('abort', stop))
          res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          res.write(`event: capabilities\ndata: ${JSON.stringify(value)}\n\n`)
        } else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
        return
      }

      const policy = authority.current()
      const generation = authority.generation
      let identity: Identity
      let deadline: number | undefined
      if (name === 'local') {
        if (!policy.local || req.headers['x-login'] !== 'local') throw new Refusal(403)
        const { username, password } = await body(req)
        const result = await local.verify(policy, username, password).catch(error => {
          if (error instanceof RangeError) throw new Refusal(429)
          throw error
        })
        if (!result) throw new Refusal(401)
        identity = result
      } else {
        if (!client) throw new Refusal(403)
        if (name === 'login') {
          const { url, transaction } = await client.begin()
          if (authority.current() !== policy || generation !== authority.generation) throw new Refusal(401)
          if (authority.pending.size >= 256) throw new Refusal(429)
          const key = opaque()
          authority.pending.set(key, { transaction, expires: Date.now() + 120_000 })
          authority.audit(name, 303)
          res.writeHead(303, { Location: url, 'Set-Cookie': field('login', key, 120) }).end()
          return
        }
        const key = cookie(req.headers.cookie, 'login')
        const pending = authority.pending.get(key)
        authority.pending.delete(key)
        if (!pending || pending.expires <= Date.now()) throw new Refusal(401)
        const result = await client.finish(new URL(req.url, origin), pending.transaction).catch(() => { throw new Refusal(401) })
        identity = result
        deadline = result.expires
      }
      if (generation !== authority.generation || res.destroyed) throw new Refusal(401)
      const issued = authority.issue(policy, identity, previous, deadline)
      const status = name === 'local' ? 204 : 303
      authority.audit(name, status, issued.principal)
      res.setHeader('Set-Cookie', [field('session', issued.token, issued.seconds), field('login', '', 0)])
      if (status === 303) res.setHeader('Location', '/')
      res.writeHead(status).end()
    } catch (error) {
      let status = error instanceof Refusal ? error.status : 503
      try { authority.audit(name, status, actor) } catch { status = 503 }
      if (res.headersSent) res.destroy()
      else if (shell && (name === 'callback' || name === 'login') && req.headers.accept?.includes('text/html')) {
        loginFailure(res, status)
      } else res.writeHead(status).end()
    }
  }
  for (const route of routes) {
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: prefix + route[1], auth: route[2],
      handler: (req, res, peer) => handle(req, res, peer, route) }), `enterprise: ${route[1]}`)
  }
}
