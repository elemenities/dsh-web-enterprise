/** Host HTTP bridge for browser-client RPC — enterprise admission-control carrier. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-attachment'
// enterprise: Type-only activations. `dsh-auth` resolves `ctx.get('auth')` for
// the authentication fence and the pre-dispatch RPC authorization policies;
// `dsh-session-access` resolves `ctx.get('sessionAccess')` for the index-read
// visibility projection and the ownership ledger hooks.
import type {} from '@duiba/dsh-auth'
import type { Principal } from '@duiba/dsh-auth/types'
import type { SessionAccessService } from '@duiba/dsh-session-access'
import type {
  HostFrame, MuxFrame, RpcRequest, SessionSearchItem, SessionSummary, WorkspaceView,
} from '@deepseek-ai/dsh-host-apiproxy/api'
// Activates the webServer Context merge used below.
import type { WebRoute, WebUpgradeRoute } from '@deepseek-ai/dsh-host-webserver'
import { toFetchHandler } from '@deepseek-ai/dsh-host-apiproxy'
import { API_PATH, HOST_EVENTS_PATH, MUX_EVENTS_PATH } from './api-path.ts'
import { bridge, DEFAULT_MAX_REQUEST_BODY_BYTES } from './http-bridge.ts'
import type { FetchHandler } from './http-bridge.ts'
import { assertTrustedAuthority, isTrustedApiRequest } from './api-request-trust.ts'
import { HostConnectionService } from './rpc-host.ts'
import { rejectWebSocketUpgrade, WebSocketDownlinks } from './websocket-downlink.ts'

export type {
  ConnectionRpcAuthority,
  ConnectionRpcEndpointMatcher,
  ConnectionRpcHandler,
  ConnectionRpcHandlerOptions,
  HostConnectionHandle,
  HostConnectionRpc,
} from './rpc.ts'
export { HostConnectionService } from './rpc-host.ts'

// enterprise: The trust fence answers one narrow question other host plugins
// need when they register their own /api-adjacent endpoints (the auth login
// route): does this request carry our Host authority and same-origin browser
// marks?
export { assertTrustedAuthority, isTrustedApiRequest } from './api-request-trust.ts'

export { API_PATH, HOST_EVENTS_PATH, MUX_EVENTS_PATH } from './api-path.ts'

/** Stable Cordis plugin name. */
export const name = 'client-connection-enterprise'

/**
 * enterprise: Session-cookie name carrying the auth token. Wire contract
 * shared with `@duiba/dsh-host-auth-local`'s `AUTH_COOKIE_NAME`; both
 * sides must rename together.
 */
const AUTH_COOKIE_NAME = 'dsh_session'

/** Headroom for RPC JSON fields around aggregate base64 image payloads. */
const REQUEST_ENVELOPE_HEADROOM_BYTES = 1024 * 1024

function assertImageBodyCapacity(ctx: Context, maxRequestBodyBytes: number): void {
  const attachments = ctx.get('attachments')
  if (attachments === undefined) return
  const requiredImageBodyBytes = Math.ceil(
    attachments.imageLimits.maxMessageImageBytes * 4 / 3,
  ) + REQUEST_ENVELOPE_HEADROOM_BYTES
  if (maxRequestBodyBytes < requiredImageBodyBytes) {
    throw new Error(
      `client-connection-enterprise maxRequestBodyBytes (${String(maxRequestBodyBytes)}) must be at least `
      + `${String(requiredImageBodyBytes)} for the configured aggregate image limit`,
    )
  }
}

/** Services required before providing Connection; API Proxy is an optional `/api` fallback. */
export const inject = ['webServer']

/** Plugin config: the deployment's non-loopback serving authorities. */
export interface ConnectionConfig {
  /**
   * Authorities this deployment serves beyond loopback: exact `host:port`, or
   * port-less `host` matching any port. The /api trust fence refuses any
   * request whose Host is neither loopback nor listed here, so a
   * non-loopback (`0.0.0.0`) deployment must declare the names it is reached
   * by (the dsh CLI derives the machine's LAN IP literals itself). An entry
   * that is not a bare, canonical authority fails the plugin load.
   */
  trustedHosts?: string[]
  /** Maximum buffered JSON body for every `/api` request. */
  maxRequestBodyBytes?: number
}

export const Config: z<ConnectionConfig> = z.object({
  trustedHosts: z.array(String).default([]),
  maxRequestBodyBytes: z.natural().min(1).default(DEFAULT_MAX_REQUEST_BODY_BYTES),
})

/**
 * Methods gated to loopback even on a trusted-host deployment. Native dialogs
 * act on the host machine; the settings and credential domains mutate the
 * user's configuration and secret store, and READING them is equally
 * privileged — `settings.describe` returns every exposed namespace's
 * configuration and `credentials.describe` reports whether an arbitrary
 * environment-variable name is configured and where from, which is
 * reconnaissance no anonymous caller should have. `trustedHosts` is a
 * DNS-rebinding fence, explicitly not authentication, so the whole
 * configuration plane stays loopback-same-origin until a real authentication
 * layer exists. `llm.discoverModels` belongs to that plane on both counts: it
 * carries a draft credential, and it makes the HOST issue a GET to a URL the
 * caller chose and reports back the status or the parsed body — an anonymous
 * LAN caller would have a probe for whatever the host can reach and the
 * browser cannot.
 *
 * The model catalog (`llm.providers`, `llm.models`) is deliberately NOT here:
 * it carries provider ids, display names, and model lists — no endpoints,
 * keys, or key state — and a LAN client's model picker legitimately needs it.
 */
const PRIVILEGED_METHODS = new Set([
  // A preset composition names the plugins a session runs, so reading one is
  // reconnaissance; copy and remove rearrange what the deployment offers, and
  // openDocument drives the host desktop — all more than the roster beside
  // them. (Authoring is copy-only, so no method here accepts composition text
  // or a path; the pin is about who may manage the roster at all.)
  //
  // CHOOSING one is not pinned, and `agentPreset.list` is not either. Picking a
  // preset looks like escalation — one of them mounts the toolset that edits the
  // live runtime — but `session.create` already takes an `agentPreset`, so
  // pinning only the switch would leave the same capability one method over.
  // The deeper reason is that the capability is not the preset's to grant: the
  // deployment's own default already carries `bash` and the filesystem tools, so
  // any caller that may start a session at all can already run commands as this
  // process. Pinning the switch would be a fence beside an open gate.
  'agentPreset.read',
  'agentPreset.copy',
  'agentPreset.openDocument',
  'agentPreset.remove',
  'host.pickDirectory',
  'host.openPath',
  'settings.describe',
  'settings.openDocument',
  'settings.update',
  'settings.replace',
  'settings.mutate',
  'credentials.describe',
  'credentials.set',
  'credentials.unset',
  'llm.discoverModels',
])

/**
 * enterprise: Index-read methods whose response rows are filtered to the
 * caller's visible Sessions and Workspaces and enriched with per-caller
 * access fields (`scopeId`/`readOnly`/`writable`/`scopes`). Every other
 * method passes through unmodified once authorized. `dynamicCordisRunner/
 * inventory` is the stock no-argument Plugin roster: its rows are filtered by
 * each row's owning Session instead of being enriched.
 */
const ENTERPRISE_INDEX_READS = new Set([
  'workspace.list', 'session.list', 'session.search', 'dynamicCordisRunner/inventory',
])

/** One decoded RPC wire body: `{ rpcId, result }` with the success branch's value object. */
interface DecodedEnvelope {
  rpcId: string
  value: Record<string, unknown>
}

/** Enterprise extension used only for the standard Workspace-create adoption transaction. */
interface WorkspaceCreationAccess {
  completeWorkspaceCreation(principal: Principal, workspaceId: string, created: boolean): Promise<unknown>
  cancelWorkspaceCreation(principal: Principal): void
}

/** Narrow the generic access Service to the Enterprise Workspace-create extension. */
function workspaceCreationAccess(access: SessionAccessService): WorkspaceCreationAccess | undefined {
  const candidate = access as SessionAccessService & Partial<WorkspaceCreationAccess>
  return typeof candidate.completeWorkspaceCreation === 'function'
    && typeof candidate.cancelWorkspaceCreation === 'function'
    ? candidate as SessionAccessService & WorkspaceCreationAccess
    : undefined
}

/** Decode the standard Workspace-create result without consuming the response returned to the client. */
async function workspaceCreateResult(response: Response): Promise<
  | { ok: true; workspaceId: string; created: boolean }
  | { ok: false }
  | undefined
> {
  let body: unknown
  try {
    body = await response.clone().json()
  } catch {
    return undefined
  }
  if (body === null || typeof body !== 'object') return undefined
  const result = (body as { result?: unknown }).result
  if (result === null || typeof result !== 'object') return undefined
  const record = result as { ok?: unknown; value?: unknown }
  if (record.ok === false) return { ok: false }
  if (record.ok !== true || record.value === null || typeof record.value !== 'object') return undefined
  const value = record.value as { workspace?: unknown; created?: unknown }
  if (value.workspace === null || typeof value.workspace !== 'object' || typeof value.created !== 'boolean') return undefined
  const workspaceId = (value.workspace as { workspaceId?: unknown }).workspaceId
  return typeof workspaceId === 'string' ? { ok: true, workspaceId, created: value.created } : undefined
}

/**
 * Read one response body as text and parse the success-branch envelope.
 * The original body stream is always consumed, so every caller re-serializes
 * from the returned parts instead of passing the response through.
 * @param response - dispatch response whose body is consumed.
 * @returns the rpcId and value object, or `undefined` when the body is not a
 * well-formed success envelope.
 */
async function readSuccessEnvelope(response: Response): Promise<DecodedEnvelope | undefined> {
  const text = await response.text()
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof body !== 'object' || body === null) return undefined
  const { rpcId, result } = body as { rpcId?: unknown; result?: unknown }
  if (typeof rpcId !== 'string' || typeof result !== 'object' || result === null) return undefined
  const record = result as { ok?: unknown; value?: unknown }
  if (record.ok !== true || typeof record.value !== 'object' || record.value === null) return undefined
  return { rpcId, value: record.value as Record<string, unknown> }
}

/** Re-serialize one rewritten envelope as a full wire response with the source status headers. */
function encodeEnvelope(rpcId: string, value: Record<string, unknown>, source: Response): Response {
  return new Response(JSON.stringify({ type: 'server-response', rpcId, result: { ok: true, value } }), {
    status: source.status,
    headers: source.headers,
  })
}

/**
 * enterprise: Project one index-read response onto the caller's visibility.
 * Workspace rows are filtered through the access provider's assignment ledger
 * and enriched with `scopeId`/`readOnly`, the scope roster rides along as
 * `scopes`, archived ids drop hidden sessions, and session rows gain
 * `scopeId`/`writable`. A malformed or error envelope passes through
 * untouched; the provider being absent never reaches this function.
 * @param access - mounted access provider.
 * @param principal - authenticated caller.
 * @param method - index-read RPC method name.
 * @param response - successful dispatch response (body consumed).
 * @returns the re-serialized projected response.
 */
async function projectIndexRead(
  access: SessionAccessService,
  principal: Principal,
  method: string,
  response: Response,
): Promise<Response> {
  const envelope = await readSuccessEnvelope(response)
  if (envelope === undefined) {
    return new Response(await response.text(), { status: response.status, headers: response.headers })
  }
  if (method === 'dynamicCordisRunner/inventory') {
    // The stock roster is a bare array of rows, each carrying its owning
    // Session: drop the rows whose Session the caller cannot read.
    const rows = envelope.value as unknown as Array<{ agentId: string }>
    const next = rows.filter(row => access.canRead(principal, row.agentId))
    return encodeEnvelope(envelope.rpcId, next as unknown as Record<string, unknown>, response)
  }
  if (method === 'workspace.list') {
    const value = envelope.value as { items: WorkspaceView[]; archivedSessionIds: string[] }
    const visible = new Map(
      access.filterWorkspaces(principal, value.items.map(row => row.workspaceId))
        .map(view => [view.workspaceId, view]),
    )
    const next: Record<string, unknown> = {
      items: value.items.flatMap((row) => {
        const view = visible.get(row.workspaceId)
        return view === undefined ? [] : [{ ...row, scopeId: view.scopeId, readOnly: view.readOnly }]
      }),
      archivedSessionIds: value.archivedSessionIds.filter(id => access.canRead(principal, id)),
      scopes: access.workspaceScopes(principal),
    }
    return encodeEnvelope(envelope.rpcId, next, response)
  }
  // session.list and session.search share the row shape the access filter
  // accepts: rows keyed by sessionId, enriched in caller order.
  const value = envelope.value as { items: (SessionSummary | SessionSearchItem)[] }
  return encodeEnvelope(envelope.rpcId, { ...value, items: access.filterRows(principal, value.items) }, response)
}

/**
 * Mounts the API gateway under the browser transport prefix with enterprise
 * admission control. Every request on the prefix passes the browser-trust
 * fence first (DNS-rebinding and cross-site defense —
 * [api-request-trust](./api-request-trust.ts)); privileged methods
 * additionally pass it with an empty trust list, which pins them to loopback.
 * enterprise: beyond the trust fence, every RPC request is authenticated by
 * the session cookie and authorized by the registered Host policies before
 * the shared channel selects a generated Remote interceptor or the native API
 * dispatcher; index-read responses are projected onto the caller's
 * visibility. With no auth service mounted the carrier fails closed: every
 * RPC answers 401 rather than dispatching anonymously.
 * @param ctx - Host plugin context.
 * @param config - resolved plugin config (schema defaults applied).
 */
export function apply(ctx: Context, config?: ConnectionConfig): void {
  // The Loader resolves schema defaults; hand-built test contexts may pass none.
  const trustedHosts = config?.trustedHosts ?? []
  const maxRequestBodyBytes = config?.maxRequestBodyBytes ?? DEFAULT_MAX_REQUEST_BODY_BYTES
  // Config boundary: a malformed entry fails the load loudly here rather than
  // silently authorizing its hostname prefix at request time.
  for (const entry of trustedHosts) assertTrustedAuthority(entry)
  if (ctx.get('apiProxy') !== undefined) assertImageBodyCapacity(ctx, maxRequestBodyBytes)
  const connection = new HostConnectionService(ctx, trustedHosts)
  const dispatch = connection.createSharedFetchHandler(API_PATH, {
    async fetch(request) {
      const pathname = new URL(request.url).pathname
      if (request.method === 'GET' && (pathname === MUX_EVENTS_PATH || pathname === HOST_EVENTS_PATH)) {
        return new Response('upgrade required', {
          status: 426,
          headers: { connection: 'Upgrade', upgrade: 'websocket' },
        })
      }
      const apiProxy = ctx.get('apiProxy')
      if (apiProxy === undefined) return new Response('not found', { status: 404 })
      return toFetchHandler(apiProxy).fetch(request)
    },
  })
  const fetchHandler: FetchHandler = {
    async fetch(request) {
      const requestUrl = new URL(request.url)
      const pathname = requestUrl.pathname
      const method = pathname.startsWith(`${API_PATH}/`)
        ? pathname.slice(API_PATH.length + 1)
        : undefined
      if (method !== undefined
        && PRIVILEGED_METHODS.has(method)
        && !isTrustedApiRequest(request, [])) {
        return new Response('forbidden', { status: 403 })
      }
      // enterprise: Authentication fence. The auth service is optional at the
      // composition level but mandatory at request time — an anonymous caller
      // gets 401 instead of a single-user dispatch, so removing the auth
      // provider can never silently reopen the carrier.
      const auth = ctx.get('auth')
      const token = readSessionCookie(request.headers.get('cookie') ?? undefined)
      const principal = auth !== undefined && token !== undefined
        ? await auth.resolveToken(token)
        : undefined
      if (auth === undefined || principal === undefined) {
        return new Response(JSON.stringify({ code: 'unauthenticated', message: 'authentication required' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      }
      // enterprise: Authorization and dispatch run inside the principal scope
      // so registered policies and downstream services observe the same
      // request identity through `currentPrincipal()`.
      return auth.withPrincipal(principal, async () => {
        let payload: unknown
        if (method !== undefined) {
          // Authorization runs before the shared channel chooses a generated
          // Remote interceptor or the native API fallback. Policies therefore
          // cover both dispatch families with the same decoded wire body,
          // which the ledger hooks below reuse instead of re-reading the
          // consumed stream.
          if (request.method === 'POST') {
            try {
              payload = await request.clone().json()
            } catch {
              payload = undefined
            }
          } else if (method === 'session.export') {
            payload = Object.fromEntries(requestUrl.searchParams)
          }
          if (method === 'workspace.list' || method === 'session.list' || method === 'session.search') {
            await ctx.get('sessionAccess')?.prepareWorkspaceList(principal)
          }
          const rejection = await auth.authorizeRpc(method, payload)
          if (rejection !== undefined) {
            return new Response(JSON.stringify({ code: rejection.code, message: rejection.message }), {
              status: 403,
              headers: { 'content-type': 'application/json' },
            })
          }
        }
        let response: Response
        try {
          response = await dispatch.fetch(request)
        } catch (error) {
          if (method === 'workspace.create') {
            const access = ctx.get('sessionAccess')
            if (access !== undefined) workspaceCreationAccess(access)?.cancelWorkspaceCreation(principal)
          }
          throw error
        }
        const access = ctx.get('sessionAccess')
        if (access === undefined || method === undefined) return response
        if (method === 'workspace.create') {
          const creation = workspaceCreationAccess(access)
          if (creation === undefined) return response
          if (!response.ok) {
            creation.cancelWorkspaceCreation(principal)
            return response
          }
          const result = await workspaceCreateResult(response)
          if (result?.ok === false) {
            creation.cancelWorkspaceCreation(principal)
            return response
          }
          if (result === undefined) {
            creation.cancelWorkspaceCreation(principal)
            throw new Error('workspace.create returned an invalid success envelope')
          }
          await creation.completeWorkspaceCreation(principal, result.workspaceId, result.created)
          return response
        }
        if (!response.ok) return response
        // enterprise: Ownership ledger hooks. A create or fork that dispatched
        // successfully records its owner after the fact; a ledger failure
        // fails the request loudly (the session exists but stays invisible
        // until an operator resolves the storage fault).
        if (method === 'session.create' || method === 'session.fork') {
          const envelope = await readSuccessEnvelope(response)
          if (envelope === undefined) {
            return new Response(await response.text(), { status: response.status, headers: response.headers })
          }
          // The wire body is the full client-request envelope; the ledger
          // fields live on its business payload.
          const outer = (payload ?? {}) as Record<string, unknown>
          const requestRecord = typeof outer.payload === 'object' && outer.payload !== null
            ? outer.payload as Record<string, unknown>
            : outer
          const sessionId = envelope.value.sessionId
          if (typeof sessionId === 'string') {
            if (method === 'session.create') {
              const workspaceId = requestRecord.workspaceId
              if (typeof workspaceId === 'string') {
                await access.recordCreatedSession(principal, sessionId, workspaceId)
              }
            } else {
              const sourceSessionId = requestRecord.sessionId
              if (typeof sourceSessionId === 'string') {
                await access.recordFork(principal, sourceSessionId, sessionId)
              }
            }
          }
          return encodeEnvelope(envelope.rpcId, envelope.value, response)
        }
        if (ENTERPRISE_INDEX_READS.has(method)) return projectIndexRead(access, principal, method, response)
        return response
      })
    },
  }
  const route: WebRoute = {
    kind: 'prefix',
    path: API_PATH,
    handler: async (req, res) => {
      if (!isTrustedApiRequest(req, trustedHosts)) {
        res.writeHead(403)
        res.end('forbidden')
        return
      }
      await bridge(req, res, fetchHandler, maxRequestBodyBytes)
    },
  }
  ctx.effect(() => ctx.webServer.register(route), 'client-connection-enterprise: /api route')
  ctx.inject(['apiProxy'], (apiCtx) => {
    assertImageBodyCapacity(apiCtx, maxRequestBodyBytes)
    const downlinks = new WebSocketDownlinks(apiCtx.apiProxy, {
      authenticate: async (req) => {
        const nodeAuth = ctx.get('auth')
        const nodeToken = readNodeCookie(req.headers.cookie)
        return nodeAuth !== undefined && nodeToken !== undefined
          ? nodeAuth.resolveToken(nodeToken)
          : undefined
      },
      project: (principal, frame) => {
        const access = ctx.get('sessionAccess')
        return access === undefined ? frame : projectDownlinkFrame(access, principal, frame)
      },
    })
    const registerDownlink = (
      path: string,
      handle: WebUpgradeRoute['handler'],
    ): void => {
      apiCtx.effect(() => apiCtx.webServer.registerUpgrade({
        path,
        handler: (req, socket, head) => {
          if (!isTrustedApiRequest(req, trustedHosts)) {
            rejectWebSocketUpgrade(socket)
            return
          }
          return handle(req, socket, head)
        },
      }), `client-connection-enterprise: ${path} WebSocket`)
    }
    apiCtx.effect(() => () => downlinks.close(), 'client-connection-enterprise: WebSocket downlinks')
    registerDownlink(MUX_EVENTS_PATH, (req, socket, head) => { downlinks.handleMux(req, socket, head) })
    registerDownlink(HOST_EVENTS_PATH, (req, socket, head) => { downlinks.handleHost(req, socket, head) })
  })
}

/**
 * Read the session token from a fetch `Cookie` header.
 * @param header - raw Cookie header value, or `undefined` when absent.
 * @returns the session token, or `undefined` when the cookie is absent.
 */
function readSessionCookie(header: string | undefined): string | undefined {
  if (header === undefined) return undefined
  for (const pair of header.split(';')) {
    const eq = pair.indexOf('=')
    if (eq === -1) continue
    if (pair.slice(0, eq).trim() === AUTH_COOKIE_NAME) return pair.slice(eq + 1).trim()
  }
  return undefined
}

/** Node-side alias: upgrade requests carry the same raw header string. */
function readNodeCookie(header: string | undefined): string | undefined {
  return readSessionCookie(header)
}

/** One server-to-browser frame as the downlink pump sees it: an rpcId plus the typed payload. */
interface DownlinkFrame {
  payload: MuxFrame | HostFrame
}

/** Project Workspace snapshots and Session increments onto one principal's visibility. */
function projectDownlinkFrame(
  access: SessionAccessService,
  principal: Principal,
  frame: RpcRequest<MuxFrame | HostFrame>,
): RpcRequest<MuxFrame | HostFrame> | undefined {
  const payload = frame.payload
  if (payload.type === 'host/workspace-changed') {
    const view = access.visibleWorkspace(principal, payload.workspace.workspaceId)
    if (view === undefined) return undefined
    const workspace = {
      ...payload.workspace,
      scopeId: view.scopeId,
      readOnly: view.readOnly,
    }
    return { ...frame, payload: { ...payload, workspace } }
  }
  if (payload.type === 'host/workspace-removed') {
    return access.visibleWorkspace(principal, payload.workspaceId) === undefined ? undefined : frame
  }
  if (payload.type === 'host/workspace-order-changed') {
    const visible = new Set(
      access.filterWorkspaces(principal, payload.workspaceIds).map(view => view.workspaceId),
    )
    return {
      ...frame,
      payload: { ...payload, workspaceIds: payload.workspaceIds.filter(id => visible.has(id)) },
    }
  }
  if (payload.type === 'host/archived-sessions-changed') {
    return {
      ...frame,
      payload: {
        ...payload,
        archivedSessionIds: payload.archivedSessionIds.filter(id => access.canRead(principal, id)),
      },
    }
  }
  const sessionId = frameSessionId(frame)
  if (sessionId === undefined) return frame
  // Actionable frames (approvals, questions) reach writable sessions only;
  // every other frame reaches readable ones.
  const admitted = frameIsActionable(frame)
    ? access.canWrite(principal, sessionId)
    : access.canRead(principal, sessionId)
  return admitted ? frame : undefined
}

/** Extract the owning session id from one downlink frame, when the frame carries one. */
function frameSessionId(frame: DownlinkFrame): string | undefined {
  return 'sessionId' in frame.payload ? String(frame.payload.sessionId) : undefined
}

/** Whether one frame demands an answer from the receiving user. */
function frameIsActionable(frame: DownlinkFrame): boolean {
  const type = frame.payload.type
  return type === 'approval/requested' || type === 'question/requested'
}
