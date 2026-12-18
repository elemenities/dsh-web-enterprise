import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { ApiError, submission, type Snapshot } from '../../../packages/contracts/chat.js'
import { Refusal } from '../auth/authority.js'
import { confirmation, preferences, proposal } from '../../../packages/contracts/admin.js'
import type { Administration } from '../rbac/admin.js'
import type { Caller, Chat } from '../conversation/chat.js'
import { temporarySend, type TemporaryView } from '../../../packages/contracts/temporary.js'
import type { Temporary } from '../conversation/temporary.js'
import { projectChange, projectCreate, upload, removeFile, saveArtifact, workSend, answer } from '../../../packages/contracts/projects.js'
import type { Work } from '../conversation/work.js'

const cancel = z.strictObject({ attempt: z.uuid() })
const title = z.string().trim().max(100).regex(/^[^\p{Cc}]*$/u)
const search = z.strictObject({ q: title, archived: z.boolean(), after: z.uuid().optional() })
const rename = z.strictObject({ title: title.min(1) })
const archive = z.strictObject({ archived: z.boolean() })
const remove = z.strictObject({ confirm: z.uuid() })
const temporaryEmpty = z.strictObject({})
const readers = new Map<AbortSignal, number>()
const invalid = () => new ApiError(400, 'invalid_request')
const denied = () => new ApiError(403, 'denied')
async function temporaryRoute(req: IncomingMessage, who: Caller, temporary: Temporary, raw: string): Promise<TemporaryView | undefined> {
  if (req.headers['last-event-id'] !== undefined || raw.includes('?')) throw new ApiError(409, 'stale_cursor')
  const match = /^\/api\/v1\/temporary(?:\/([a-f0-9-]{36})(?:\/(messages|stop))?)?$/.exec(raw)
  if (!match) throw denied()
  const [, id, kind] = match
  if (id && !z.uuid().safeParse(id).success) throw denied()
  if (req.method === 'GET' && !kind) return temporary.read(who, id)
  if (req.method !== 'POST') throw denied()
  if (!id) {
    await body(req, temporaryEmpty)
    return temporary.open(who)
  }
  if (!kind) throw denied()
  temporary.read(who, id)
  if (kind === 'messages') {
    if (!temporary.available) throw new ApiError(503, 'runtime_unavailable')
    const input = await body(req, temporarySend)
    return temporary.send(who, id, input)
  }
  await body(req, temporaryEmpty)
  temporary.stop(who, id)
  return undefined
}

async function body<T>(req: IncomingMessage, schema: z.ZodType<T>, limit = 24_576): Promise<T> {
  const length = Number(req.headers['content-length'])
  if (!length || req.headers['content-type'] !== 'application/json' || req.headers['transfer-encoding']) throw invalid()
  if (length > limit) throw new ApiError(413, 'too_large')
  req.setTimeout(5000, () => req.destroy())
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  try {
    for await (const chunk of req) text += decoder.decode(chunk, { stream: true })
    return schema.parse(JSON.parse(text + decoder.decode()))
  } catch { throw invalid() }
}

function presentation(id: string, turn: { view: Snapshot; attempt: string }) {
  return { id, attempt: turn.attempt, ...turn.view }
}

// Each event replaces the current view. A reconnect never appends a replayed
// delta. The cursor binds both the conversation and its submission attempt.
async function stream(req: IncomingMessage, res: ServerResponse, who: Caller, id: string,
  turn: { view: Snapshot; attempt: string }) {
  const last = req.headers['last-event-id']
  const prefix = `${id}:${turn.attempt}:`
  if (last !== undefined) {
    const match = typeof last === 'string' && last.startsWith(prefix) &&
      /^(\d{1,4}):(\d{1,4}):(running|completed|aborted|failed)$/.exec(last.slice(prefix.length))
    if (!match || Number(match[1]) > turn.view.cursor || Number(match[2]) > 8192) throw new ApiError(409, 'stale_cursor')
  }
  who.access()
  who.audit('chat.events', 200, id)
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  let sent = last
  while (!res.destroyed) {
    try { who.access() } catch {
      res.end('data: {"status":"denied"}\n\n')
      return
    }
    const { cursor, draft, status } = turn.view
    const key = `${prefix}${cursor}:${draft.length}:${status}`
    if (sent !== key) {
      const data = JSON.stringify(presentation(id, turn))
      if (!res.write(`id: ${key}\ndata: ${data}\n\n`)) {
        try { await once(res, 'drain', { signal: AbortSignal.timeout(1000) }) }
        catch { res.destroy(); return }
      }
      sent = key
    }
    if (status !== 'running') { res.end(); return }
    await delay(30)
  }
}

async function workRoute(req: IncomingMessage, who: Caller, work: Work, url: string) {
  const get = req.method === 'GET'
  if (!get && req.method !== 'POST') throw denied()
  const { projects } = work
  const project = /^\/api\/v1\/projects(?:\/([a-f0-9-]{36})(?:\/(work|artifacts|files)(?:\/([a-f0-9-]{36}))?)?)?$/.exec(url)
  const turn = /^\/api\/v1\/work(?:\/([a-f0-9-]{36})(?:\/(messages|answer|cancel))?)?$/.exec(url)
  const id = project?.[1] ?? turn?.[1]
  const file = project?.[3]
  if ((id && !z.uuid().safeParse(id).success) || (file && !z.uuid().safeParse(file).success)) throw denied()
  if (project) {
    if (!id) return get ? projects.list(who) : projects.create(who, (await body(req, projectCreate)).name)
    if (project[2] === 'files') {
      if (get) return file ? projects.download(who, id, file) : projects.files(who, id)
      if (file) {
        const { version, confirm } = await body(req, removeFile)
        if (confirm !== file) throw invalid()
        return projects.remove(who, id, version, file)
      }
      const { version, name, text } = await body(req, upload, 65_536)
      return projects.put(who, id, version, name, text)
    }
    if (file) throw denied()
    if (!project[2]) return get ? projects.detail(who, id) : projects.change(who, id, await body(req, projectChange))
    if (project[2] === 'work' && get) return work.list(who, id)
    if (project[2] === 'artifacts' && !get) return work.artifact(who, id, await body(req, saveArtifact))
  }
  if (turn) {
    if (get && !turn[2]) return id ? work.read(who, id) : work.list(who)
    if (!get && (!id || turn[2] === 'messages')) return work.send(who, id, await body(req, workSend))
    if (!get && id && turn[2] === 'answer') return work.respond(who, id, await body(req, answer))
    if (!get && id && turn[2] === 'cancel') return work.respond(who, id, await body(req, cancel))
  }
  throw denied()
}

export async function dispatch(req: IncomingMessage, res: ServerResponse, chat: Chat | undefined,
  admin: Administration | undefined, caller: (request: string) => Caller) {
  const request = randomUUID()
  res.setHeader('X-Request-Id', request)
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  const json = (status: number, value: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
  let who: Caller | undefined
  let action = 'chat.request'
  let resource = ''
  try {
    who = caller(request)
    const access = who.access()
    const url = req.url ?? ''
    if (/^\/api\/v1\/temporary(?:[/?]|$)/.test(url)) {
      if (!chat?.temporary) throw denied()
      action = 'temporary.request'
      if (!access.grants.has('chat.temporary.create')) throw denied()
      const value = await temporaryRoute(req, who, chat.temporary, url)
      who.access()
      const status = value === undefined ? 204 : req.method === 'POST' && url.endsWith('/messages') ? 202 : 200
      who.audit(action, status, '')
      if (status === 204) res.writeHead(status).end()
      else json(status, value)
      return
    }
    if (chat?.work && /^\/api\/v1\/(?:projects|work)(?:\/|$)/.test(url)) {
      action = url.startsWith('/api/v1/projects') ? 'project.request' : 'work.request'
      const value = await workRoute(req, who, chat.work, url)
      who.access()
      const status = value === undefined ? 204 : req.method === 'POST' &&
        (url === '/api/v1/work' || url.endsWith('/messages')) ? 202 : 200
      who.audit(action, status, '')
      if (status === 204) res.writeHead(status).end()
      else json(status, value)
      return
    }
    if (admin && (url.startsWith('/api/v1/admin/') || url === '/api/v1/preferences')) {
      action = 'admin.request'
      let value: unknown
      switch (`${req.method} ${url}`) {
        case 'GET /api/v1/admin/policy':
          action = 'admin.policy'
          value = admin.view(who)
          break
        case 'GET /api/v1/admin/audit':
          action = 'admin.audit'
          value = admin.audit(who)
          break
        case 'POST /api/v1/admin/preview':
          action = 'admin.preview'
          value = admin.preview(who, await body(req, proposal, 1024 * 1024))
          break
        case 'POST /api/v1/admin/apply':
          action = 'admin.apply'
          admin.apply(who, await body(req, confirmation))
          // A successful commit has already invalidated this Peer.
          res.writeHead(204).end()
          return
        case 'GET /api/v1/preferences':
          action = 'preferences.read'
          value = admin.settings(who)
          break
        case 'POST /api/v1/preferences':
          action = 'preferences.update'
          value = admin.settings(who, await body(req, preferences))
          break
        default: throw denied()
      }
      who.access()
      who.audit(action, 200, '')
      json(200, value)
      return
    }
    const list = /^\/api\/v1\/conversations(?:\?after=([a-f0-9-]{36}))?$/.exec(url)
    const item = /^\/api\/v1\/conversations\/([a-f0-9-]{36})\/(messages|cancel|history|events|rename|archive|delete)$/.exec(url)
    const searching = req.method === 'POST' && url === '/api/v1/conversations/search'
    if ((!list && !item && !searching) || (list?.[1] && !z.uuid().safeParse(list[1]).success) ||
        (item && !z.uuid().safeParse(item[1]).success)) throw denied()
    if (!chat) throw new ApiError(503, 'runtime_unavailable')
    const id = item?.[1]
    const method = item?.[2]
    let result: unknown
    let status = 200
    if (req.method === 'GET' && list) {
      action = 'chat.list'
      result = chat.list(who, { q: '', archived: false, after: list[1] })
    } else if (searching) {
      action = 'chat.search'
      result = chat.list(who, await body(req, search))
    } else if (id && req.method === 'POST' && (method === 'rename' || method === 'archive' || method === 'delete')) {
      action = 'chat.' + method
      const change = method === 'rename' ? await body(req, rename)
        : method === 'archive' ? await body(req, archive) : await body(req, remove)
      chat.change(who, id, change)
      resource = id
      status = 204
    } else if (req.method === 'POST' && (url === '/api/v1/conversations' || method === 'messages')) {
      action = 'chat.send'
      const receipt = await chat.send(who, id, await body(req, submission))
      resource = receipt.id
      result = receipt
      status = 202
    } else if (id && req.method === 'POST' && method === 'cancel') {
      action = 'chat.stop'
      chat.cancel(who, id, (await body(req, cancel)).attempt)
      resource = id
      status = 204
    } else if (id && req.method === 'GET' && (method === 'history' || method === 'events')) {
      action = 'chat.' + method
      const turn = await chat.read(who, id)
      resource = id
      if (method === 'events') {
        const { signal } = who
        const count = readers.get(signal) ?? 0
        if (count >= 4 || readers.size >= 64) throw new ApiError(429, 'busy')
        readers.set(signal, count + 1)
        try { await stream(req, res, who, id, turn) }
        finally {
          const remaining = readers.get(signal)! - 1
          if (remaining) readers.set(signal, remaining)
          else readers.delete(signal)
        }
        return
      }
      result = { ...presentation(id, turn), ...chat.metadata(who, id) }
    } else throw denied()
    who.access()
    who.audit(action, status, resource)
    if (status === 204) res.writeHead(204).end()
    else json(status, result)
  } catch (error) {
    let failure = error instanceof ApiError ? error : error instanceof Refusal && error.status === 401
      ? new ApiError(401, 'unauthenticated') : new ApiError(503, 'unavailable')
    try { who?.audit(action, failure.status, resource) } catch { failure = new ApiError(503, 'unavailable') }
    if (res.headersSent) res.destroy()
    else json(failure.status, { version: 1, code: failure.code, request })
  }
}
