// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * The session-access plugin: mounts the visibility service, wires the auth
 * provider's group-membership resolver into it, and registers the session
 * authorization policy on the auth seam. List and search filter their result
 * rows; target reads require visibility, while every mutation requires the
 * acting principal to be the Session's sole creator.
 * @module @duiba/dsh-host-session-access-enterprise
 */

import { Service } from '@deepseek-ai/cordis'
import type { Principal, UserId } from '@duiba/dsh-auth'
import type { SessionAccessService } from '@duiba/dsh-session-access'
import z from '@deepseek-ai/schemastery'
import type { Config } from './config.ts'
import { EnterpriseSessionAccessService } from './service.ts'
import { SessionAccessGateway } from './remote.ts'

export { SessionAccessService } from '@duiba/dsh-session-access'
export type {
  AccessFilterRow, SessionAccessFields,
  WorkspaceAccessView, WorkspaceScopeView,
} from '@duiba/dsh-session-access'
export type { SessionShareView, SharedSessionRow } from './types.ts'
export { EnterpriseSessionAccessService } from './service.ts'
export { SessionAccessGateway } from './remote.ts'
export { sessionAccessDomainSpec } from './spec.ts'
export type { OwnershipRecord } from './spec.ts'
export type { Config } from './config.ts'

/** Session index reads perform their own per-row filtering. */
const SESSION_INDEX_READS = new Set(['session.list', 'session.search'])

/** Reads whose payload names the Session that must be visible. */
const SESSION_TARGET_READS = new Set([
  'sessionAccessRemote/sessionAccess',
  'session.history',
  'session.models',
  'session.attachment',
  'session.export',
  'skill.list',
  'commands/list',
  'messageFeedback/list',
  'dynamicCordisRunner/getClientCode',
  'subagent.list',
  'subagent.history',
])

/** Non-session domains whose operation mutates one named Session. */
const SESSION_TARGET_WRITES = new Set([
  'agentPreset.select',
  'commands/execute',
  'goals/create',
  'goals/edit',
  'goals/pause',
  'goals/resume',
  'goals/complete',
  'goals/clear',
  'goal.create',
  'goal.edit',
  'goal.pause',
  'goal.resume',
  'goal.complete',
  'goal.clear',
  'messageFeedback/put',
  'messageFeedback/delete',
  'dynamicCordisRunner/reportClientGuardFailure',
  'dynamicCordisRunner/reportRenderFailure',
  'dynamicCordisRunner/resolveInspectQuery',
  'dynamicCordisRunner/resolveRequestRun',
  'dynamicCordisRunner/runHostHalf',
  'dynamicCordisRunner/settleUserRun',
  'dynamicCordisRunner/stopFromPanel',
  'dynamicCordisRunner/undefineFromPanel',
  'dynamicCordisRunner/invoke',
  'workspace.insertSessionBefore',
  'workspace.archiveSession',
  'subagent.prompt',
  'subagent.interrupt',
])

/** Enterprise Session-access provider and its host-side policy assembly. */
export default class EnterpriseSessionAccessProvider extends EnterpriseSessionAccessService {
  // The access service itself needs only the ledger domain, the auth seam it
  // registers policies on, and the Workspace registry. The auth directory is
  // a later settler (its provider mounts off the auth service's own dynamic
  // injection and its init awaits bootstrap seeding), so the group resolver
  // wiring and Personal Workspace provisioning attach through a dynamic
  // injection below — a static wait here would suspend this entry past the
  // boot activation audit.
  static override inject = ['storageDomain', 'auth', 'workspaceRegistry']

  static Config: z<Config> = z.object({
    personalWorkspaceRoot: z.string().required(),
  })

  /** Open the authority domain before exposing its policies and Remote service. */
  protected override async [Service.init](): Promise<void> {
    await super[Service.init]()

    this.ctx.inject(['authDirectory'], (directoryCtx) => {
      const directory = directoryCtx.authDirectory
      this.setDirectoryResolver({
        groupsOf: (userId: string) => directory.listGroupsOf(userId as UserId),
        allGroups: () => directory.listAllGroups(),
      })
      void Promise.all(directory.listUsers().map(user => this.ensurePersonalWorkspace(String(user.userId))))
        .catch((error: unknown) => {
          this.ctx.logger.error(
            'session-access: Personal Workspace provisioning failed: %s',
            error instanceof Error ? error.message : String(error),
          )
        })
    })
    this.ctx.effect(() => this.ctx.auth.registerPolicy((endpoint, payload, principal) => {
      const controlled = endpoint.startsWith('session.')
        || endpoint.startsWith('workspace.')
        || SESSION_TARGET_READS.has(endpoint)
        || SESSION_TARGET_WRITES.has(endpoint)
        || endpoint === 'dynamicCordisRunner/inventory'
        || endpoint === 'respond'
      if (!controlled) return undefined
      if (principal === undefined) {
        return { code: 'unauthenticated', message: 'Sign in first.' }
      }
      if (SESSION_INDEX_READS.has(endpoint)) return undefined
      if (endpoint === 'dynamicCordisRunner/inventory') {
        // The stock Remote takes no arguments, so there is nothing to decide
        // here: the enterprise connection carrier filters the response rows
        // down to the caller's readable Sessions instead.
        return undefined
      }
      if (endpoint === 'session.create') {
        const workspaceId = fieldOf(payload, 'workspaceId')
        if (workspaceId === undefined) {
          return { code: 'workspace-required', message: 'Select a Workspace before creating a Session.' }
        }
        const workspace = this.visibleWorkspace(principal, workspaceId)
        if (workspace !== undefined && !workspace.readOnly) return undefined
        if (workspace !== undefined) {
          return { code: 'workspace-read-only', message: 'This Workspace is read-only for the current account.' }
        }
        return { code: 'workspace-not-readable', message: 'This Workspace is not available to the current account.' }
      }
      if (SESSION_TARGET_WRITES.has(endpoint)) {
        const sessionId = targetSessionId(endpoint, payload)
        if (sessionId === undefined) return undefined
        return decideSessionWrite(this, sessionId, principal)
      }
      if (endpoint.startsWith('workspace.')) {
        if (endpoint === 'workspace.list') return undefined
        if (endpoint === 'workspace.create') {
          const scopeId = fieldOf(payload, 'scopeId')
          if (this.admitWorkspaceCreation(principal, scopeId)) return undefined
          return { code: 'workspace-read-only', message: 'Select a writable scope for this Workspace.' }
        }
        const workspaceId = fieldOf(payload, 'workspaceId')
        if (workspaceId !== undefined && this.canManageWorkspace(principal, workspaceId)) return undefined
        return { code: 'workspace-read-only', message: 'Only the group owner may change this Workspace.' }
      }
      const sessionId = targetSessionId(endpoint, payload)
      if (sessionId === undefined) return undefined
      if (SESSION_TARGET_READS.has(endpoint)) {
        if (endpoint === 'session.export' && includeDescendantsOf(payload)) {
          return decideSessionWrite(this, sessionId, principal)
        }
        if (this.canRead(principal, sessionId)) return undefined
        return {
          code: 'session-not-readable',
          message: 'This session is not available to the current account.',
        }
      }
      return decideSessionWrite(this, sessionId, principal)
    }), 'session-access: RPC authorization')

    void this.ctx.plugin(SessionAccessGateway)
  }
}

/**
 * Decide one mutation after its target Session has been extracted.
 */
function decideSessionWrite(
  access: SessionAccessService,
  sessionId: string,
  principal: Principal,
): { code: string; message: string } | undefined {
  if (access.canWrite(principal, sessionId)) return undefined
  return {
    code: 'not-session-owner',
    message: 'Only the Session creator may modify this Session.',
  }
}

/** Extract one string field from either a business payload or its RPC envelope. */
function fieldOf(payload: unknown, field: string): string | undefined {
  for (const record of rpcBodies(payload)) {
    if (typeof record[field] === 'string') return record[field]
  }
  return undefined
}

/** Extract a nested string field from either a business payload or its RPC envelope. */
function nestedFieldOf(payload: unknown, parent: string, field: string): string | undefined {
  for (const record of rpcBodies(payload)) {
    const nested = record[parent]
    if (nested !== null && typeof nested === 'object') {
      const value = (nested as Record<string, unknown>)[field]
      if (typeof value === 'string') return value
    }
  }
  return undefined
}

/** Enumerate the business payload positions accepted by both auth call sites. */
function rpcBodies(payload: unknown): Record<string, unknown>[] {
  if (payload === null || typeof payload !== 'object') return []
  const bodies: Record<string, unknown>[] = []
  const pending = [payload as Record<string, unknown>]
  while (pending.length > 0) {
    const record = pending.shift()
    if (record === undefined) break
    bodies.push(record)
    for (const field of ['payload', 'args'] as const) {
      const nested = record[field]
      if (nested !== null && typeof nested === 'object') pending.push(nested as Record<string, unknown>)
    }
    if (record.result !== null && typeof record.result === 'object') {
      const value = (record.result as Record<string, unknown>).value
      if (value !== null && typeof value === 'object') pending.push(value as Record<string, unknown>)
    }
  }
  return bodies
}

/** Resolve the authorization Session for each controlled RPC family. */
function targetSessionId(endpoint: string, payload: unknown): string | undefined {
  if (endpoint.startsWith('subagent.')) return fieldOf(payload, 'parentSessionId')
  if (endpoint.startsWith('commands/')
    || endpoint.startsWith('goals/')
    || endpoint.startsWith('dynamicCordisRunner/')) {
    return fieldOf(payload, 'agentId')
  }
  if (endpoint.startsWith('messageFeedback/')) return nestedFieldOf(payload, 'request', 'sessionId')
  return fieldOf(payload, 'sessionId')
}

/** Whether a Session export asks to traverse descendant logs. */
function includeDescendantsOf(payload: unknown): boolean {
  if (payload === null || typeof payload !== 'object') return false
  const record = payload as Record<string, unknown>
  if (record.includeDescendants === true || record.includeDescendants === 'true') return true
  if (record.payload === null || typeof record.payload !== 'object') return false
  const nested = (record.payload as Record<string, unknown>).includeDescendants
  return nested === true || nested === 'true'
}
