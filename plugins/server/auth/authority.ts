import { randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { policySchema, type Access, type Identity, type Policy, type Principal, type Transaction } from '../../../packages/contracts/identity.js'
import { resolve } from '../rbac/policy.js'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap { enterprise: Principal }
}

export const opaque = () => randomBytes(32).toString('base64url')
export class Refusal extends Error {
  constructor(readonly status: 400 | 401 | 403 | 429 | 503) { super('request refused') }
}

type Session = { peer: Peer; access: Access; csrf: string; expires: number }
type Pending = { transaction: Transaction; expires: number }

// Operator-owned inputs. Never create an absent store, follow a final link,
// open a device or wait on a pipe. Deploy into a private parent directory.
function withFile<T>(path: string, flags: number, use: (fd: number) => T, limit = 1024 * 1024): T {
  if (!isAbsolute(path)) throw new Refusal(503)
  const fd = openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || stat.mode & 0o077 ||
        (flags === constants.O_RDONLY && stat.size > limit)) throw new Refusal(503)
    return use(fd)
  } finally { closeSync(fd) }
}

export class Authority {
  readonly pending = new Map<string, Pending>()
  readonly #sessions = new Map<string, Session>()
  #snapshot?: { bytes: Buffer; policy: Policy }
  #closed = false
  generation = 0

  constructor(private readonly ctx: Context, private readonly path: string) {
    this.current()
    this.audit('start', 200)
  }

  audit(action: string, status: number, actor?: Principal, request?: string, resource?: string) {
    try {
      withFile(`${this.path}.audit`, constants.O_APPEND | constants.O_WRONLY, fd => {
        if (action === 'check') return
        const line = Buffer.from(JSON.stringify({ time: Date.now(), action, status, actor: actor?.user,
          tenant: actor?.tenant, revision: this.#snapshot?.policy.revision, request, resource }) + '\n')
        if (writeSync(fd, line) !== line.length) throw new Refusal(503)
      })
    } catch {
      this.#invalidate()
      throw new Refusal(503)
    }
  }

  // Only the current tenant's administration decisions. Never project
  // resource identifiers, subjects, login activity or conversation counts.
  changes(tenant: string) {
    return withFile(`${this.path}.audit`, constants.O_RDONLY, fd => {
      const size = fstatSync(fd).size
      // Include the preceding byte to retain a complete first record when
      // the bounded window starts exactly on a line boundary.
      const limit = 128 * 1024
      const tail = Buffer.alloc(Math.min(size, limit + 1))
      if (readSync(fd, tail, 0, tail.length, size - tail.length) !== tail.length || tail.at(-1) !== 10) throw new Refusal(503)
      const start = size > limit ? tail.indexOf(10) + 1 : 0
      const lines = tail.toString('utf8', start).split('\n')
      lines.pop()
      return lines.map(line => JSON.parse(line)).filter(e => e.tenant === tenant && e.action.startsWith('admin.'))
        .slice(-100).reverse().map(({ time, action, status, revision }) => ({ time, action, status, revision }))
    }, Infinity)
  }

  // Single local writer under the administration lease. External policy
  // provisioning must be stopped during writes. Never replace a changed file.
  replace(base: Policy, candidate: Policy, preferencesOnly: boolean) {
    const policy = policySchema.parse(candidate)
    const bytes = Buffer.from(JSON.stringify(policy))
    if (bytes.length > 1024 * 1024) throw new Refusal(400)
    const temp = `${this.path}.${opaque()}`
    writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx', flush: true })
    try {
      if (base !== this.current()) throw new Refusal(401)
      renameSync(temp, this.path)
    } catch (error) {
      unlinkSync(temp)
      throw error
    }
    if (!preferencesOnly) this.#invalidate()
    this.#snapshot = { policy, bytes }
  }

  current(): Policy {
    if (this.#closed) throw new Refusal(503)
    try {
      const bytes = withFile(this.path, constants.O_RDONLY, fd => readFileSync(fd))
      if (!this.#snapshot?.bytes.equals(bytes)) {
        this.#invalidate()
        const policy = policySchema.parse(JSON.parse(bytes.toString('utf8')))
        const prior = this.#snapshot?.policy
        // Never send the process's existing client secret to a reconfigured IdP.
        if (prior && (policy.revision <= prior.revision || policy.oidc?.issuer !== prior.oidc?.issuer ||
            policy.oidc?.clientId !== prior.oidc?.clientId)) throw new Refusal(503)
        this.#snapshot = { bytes, policy }
        this.audit('policy', 200)
      }
      return this.#snapshot.policy
    } catch {
      this.#invalidate()
      throw new Refusal(503)
    }
  }

  // Invalidate the entire generation before accepting any changed policy.
  // The same check fences asynchronous provider responses and live Peers.
  issue(policy: Policy, identity: Identity, previous: string, deadline = Infinity) {
    if (policy !== this.current()) throw new Refusal(401)
    const access = resolve(policy, identity)
    if (!access) throw new Refusal(403)
    const now = Date.now()
    const expires = Math.min(deadline, now + policy.lifetimeSeconds * 1000)
    const seconds = Math.floor((expires - now) / 1000)
    if (seconds < 1) throw new Refusal(401)
    this.revoke(previous)
    if (this.#sessions.size >= 1024) throw new Refusal(429)
    const token = opaque()
    const peer = new Peer(this.ctx, { principal: access.principal, interactions: 'none' })
    this.#sessions.set(token, { access, peer, expires, csrf: opaque() })
    return { token, seconds, principal: access.principal }
  }

  session(token: string) {
    this.current()
    const session = this.#sessions.get(token)
    if (!session || session.peer.signal.aborted || Date.now() >= session.expires) {
      this.revoke(token)
      throw new Refusal(401)
    }
    return session
  }

  revoke(token: string) {
    const session = this.#sessions.get(token)
    if (!session) return
    this.#sessions.delete(token)
    void session.peer.dispose().catch(() => this.close())
  }

  sweep() {
    const now = Date.now()
    for (const [key, p] of this.pending) if (p.expires <= now) this.pending.delete(key)
    for (const [key, s] of this.#sessions) if (s.expires <= now) this.revoke(key)
    if (this.#sessions.size || this.pending.size) {
      try { this.current(); this.audit('check', 200) }
      catch { /* Both checks invalidate before refusing. No stale fallback. */ }
    }
  }

  #invalidate() {
    this.generation++
    this.pending.clear()
    for (const key of this.#sessions.keys()) this.revoke(key)
  }

  close() {
    this.#closed = true
    this.#invalidate()
  }
}
