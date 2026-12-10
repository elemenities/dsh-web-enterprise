// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/** Session and Workspace access Service Definition. */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { Principal } from '@duiba/dsh-auth'
import type {
  AccessFilterRow, SessionAccessFields, WorkspaceAccessView, WorkspaceScopeView,
} from './types.ts'

export type {
  AccessFilterRow, SessionAccessFields, WorkspaceAccessView, WorkspaceScopeView,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionAccess: SessionAccessService
  }
}

/** Authorization contract implemented by a deployment-selected access provider. */
export abstract class SessionAccessService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'sessionAccess')
  }

  /**
   * Prepare Provider-owned Workspace state before a list projection.
   * @param principal - principal requesting the Workspace list.
   */
  abstract prepareWorkspaceList(principal: Principal): Promise<void>
  /**
   * Assign a Workspace to one Provider-owned scope.
   * @param principal - user assigning the Workspace.
   * @param workspaceId - Workspace registry id.
   * @param scopeId - opaque scope selected from {@link workspaceScopes}.
   * @returns the caller-visible Workspace access fields.
   */
  abstract assignWorkspace(principal: Principal, workspaceId: string, scopeId: string): Promise<WorkspaceAccessView>
  /**
   * Remove a deleted Workspace's Provider-owned assignment.
   * @param workspaceId - removed Workspace registry id.
   */
  abstract removeWorkspace(workspaceId: string): Promise<void>
  /**
   * Resolve a Workspace only when the principal may read it.
   * @param principal - viewing principal.
   * @param workspaceId - Workspace registry id.
   * @returns caller-specific access fields, or `undefined` when hidden.
   */
  abstract visibleWorkspace(principal: Principal, workspaceId: string): WorkspaceAccessView | undefined
  /**
   * Filter Workspace ids in caller order.
   * @param principal - viewing principal.
   * @param workspaceIds - candidate Workspace ids.
   * @returns visible Workspace access fields in input order.
   */
  abstract filterWorkspaces(principal: Principal, workspaceIds: readonly string[]): WorkspaceAccessView[]
  /**
   * List Workspace scopes visible to one principal.
   * @param principal - viewing principal.
   * @returns visible scopes with caller-specific read-only state.
   */
  abstract workspaceScopes(principal: Principal): WorkspaceScopeView[]
  /**
   * Decide whether a principal may create a Workspace in one scope.
   * @param principal - acting principal.
   * @param scopeId - opaque target scope.
   * @returns whether creation is allowed.
   */
  abstract canCreateWorkspace(principal: Principal, scopeId: string): boolean
  /**
   * Decide whether a principal may mutate Workspace registry metadata.
   * @param principal - acting principal.
   * @param workspaceId - target Workspace.
   * @returns whether mutation is allowed.
   */
  abstract canManageWorkspace(principal: Principal, workspaceId: string): boolean
  /**
   * Persist ownership for a newly created Session.
   * @param principal - immutable Session creator.
   * @param sessionId - new Session id.
   * @param workspaceId - already-authorized Workspace id.
   * @returns the created Session's caller-specific access fields.
   */
  abstract recordCreatedSession(principal: Principal, sessionId: string, workspaceId: string): Promise<SessionAccessFields>
  /**
   * Roll back ownership reserved by a failed Session creation.
   * @param principal - Session creator that reserved the record.
   * @param sessionId - failed Session id.
   */
  abstract rollbackCreatedSession(principal: Principal, sessionId: string): Promise<void>
  /**
   * Persist a fork's copied access scope.
   * @param principal - user creating the fork.
   * @param sourceSessionId - readable source Session.
   * @param childSessionId - new child Session.
   */
  abstract recordFork(principal: Principal, sourceSessionId: string, childSessionId: string): Promise<void>
  /**
   * Resolve caller-specific fields, or `undefined` when the Session is hidden.
   * @param principal - viewing principal, or `undefined` outside an authenticated request.
   * @param sessionId - target Session.
   * @returns caller-specific fields, or `undefined` when hidden.
   */
  abstract sessionFields(principal: Principal | undefined, sessionId: string): SessionAccessFields | undefined

  /**
   * Decide whether a principal may read one Session.
   * @param principal - viewing principal, or `undefined` outside an authenticated request.
   * @param sessionId - target Session.
   * @returns whether the Session is readable.
   */
  canRead(principal: Principal | undefined, sessionId: string): boolean {
    return this.sessionFields(principal, sessionId) !== undefined
  }

  /**
   * Decide whether a principal may mutate one Session.
   * @param principal - acting principal, or `undefined` outside an authenticated request.
   * @param sessionId - target Session.
   * @returns whether the Session is writable.
   */
  canWrite(principal: Principal | undefined, sessionId: string): boolean {
    return this.sessionFields(principal, sessionId)?.writable === true
  }
  /**
   * Filter Session rows and attach caller-specific access fields.
   * @param principal - viewing principal, or `undefined` outside an authenticated request.
   * @param rows - candidate rows in caller order.
   * @returns visible rows with access fields.
   */
  filterRows<T extends AccessFilterRow>(
    principal: Principal | undefined,
    rows: readonly T[],
  ): Array<T & SessionAccessFields> {
    return rows.flatMap((row) => {
      const fields = this.sessionFields(principal, row.sessionId)
      return fields === undefined ? [] : [{ ...row, ...fields }]
    })
  }
}

export default SessionAccessService
