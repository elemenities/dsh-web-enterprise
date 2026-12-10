// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/** Enterprise Personal Workspace and group-shared Session authorization. */

import { mkdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { GroupId, Principal, UserId } from '@duiba/dsh-auth'
import { SessionAccessService } from '@duiba/dsh-session-access'
import type {
  SessionAccessFields, WorkspaceAccessView, WorkspaceScopeView,
} from '@duiba/dsh-session-access'
import type { Domain, KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { Config } from './config.ts'
import { sessionAccessDomainSpec } from './spec.ts'
import type { OwnershipRecord, WorkspaceAccessRecord } from './spec.ts'
import type { SessionShareView, SharedSessionRow } from './types.ts'

interface AccessGroup {
  readonly groupId: GroupId
  readonly name: string
  readonly ownerId: UserId
}

interface DirectoryResolver {
  groupsOf(userId: string): readonly AccessGroup[]
  allGroups(): readonly AccessGroup[]
}

interface WorkspaceRegistryFace {
  resolveByPath(path: string): Promise<{ id: string } | undefined>
  create(path: string, title?: string): Promise<{ id: string }>
  delete(id: string): Promise<boolean>
  get(id: string): { id: string; sessionIds: readonly string[] } | undefined
}

interface PendingWorkspaceCreation {
  readonly scopeId: string
  state: 'ready' | 'dispatching'
}

const EMPTY_DIRECTORY: DirectoryResolver = { groupsOf: () => [], allGroups: () => [] }
const PERSONAL_SCOPE_ID = 'personal'

function scopeIdOf(record: OwnershipRecord | WorkspaceAccessRecord): string {
  if ('kind' in record) return record.kind === 'personal' ? PERSONAL_SCOPE_ID : record.groupId
  return record.visibility === 'personal-private' ? PERSONAL_SCOPE_ID : record.groupId
}

function isAdministrator(principal: Principal): boolean {
  return principal.roles.some(role => String(role) === 'admin')
}

/** Local persistent Provider for private user Workspaces and shared group Workspaces. */
export class EnterpriseSessionAccessService extends SessionAccessService {
  static inject = ['storageDomain', 'auth', 'authDirectory', 'workspaceRegistry']

  private domain!: Domain<typeof sessionAccessDomainSpec>
  private sessions!: KvTable<string, OwnershipRecord>
  private workspaces!: KvTable<string, WorkspaceAccessRecord>
  private directory: DirectoryResolver = EMPTY_DIRECTORY
  private readonly provisioning = new Map<string, Promise<WorkspaceAccessView>>()
  private readonly preparedUsers = new Set<string>()
  private readonly workspaceCreations = new Map<string, PendingWorkspaceCreation>()

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx)
    if (!isAbsolute(config.personalWorkspaceRoot)) {
      throw new Error('session-access: personalWorkspaceRoot must be an absolute path')
    }
  }

  /**
   * Install current user and group reads from the authentication provider.
   * @param resolver - current users, memberships, and complete group reads.
   */
  setDirectoryResolver(resolver: DirectoryResolver): void {
    this.directory = resolver
  }

  protected async [Service.init](): Promise<void> {
    this.domain = await this.ctx.storageDomain.open(sessionAccessDomainSpec)
    this.ctx.effect(() => () => { void this.domain.close() }, 'session-access.domainClose')
    this.sessions = this.domain.table('session_owners')
    this.workspaces = this.domain.table('workspace_access')
  }

  /**
   * Ensure one user has exactly one registered Personal Workspace.
   * @param userId - immutable authentication user id.
   * @returns the existing or newly provisioned Personal Workspace.
   */
  ensurePersonalWorkspace(userId: string): Promise<WorkspaceAccessView> {
    const pending = this.provisioning.get(userId)
    if (pending !== undefined) return pending
    const operation = this.provisionPersonalWorkspace(userId)
      .finally(() => { this.provisioning.delete(userId) })
    this.provisioning.set(userId, operation)
    return operation
  }

  private async provisionPersonalWorkspace(userId: string): Promise<WorkspaceAccessView> {
    const owned = [...this.workspaces.entries()].filter(([, record]) =>
      record.kind === 'personal' && record.ownerId === userId)
    if (owned.length > 1) {
      throw new Error(`[personal-workspace-conflict] User '${userId}' has more than one Personal Workspace.`)
    }
    const path = join(this.config.personalWorkspaceRoot, encodeURIComponent(userId))
    await mkdir(path, { recursive: true, mode: 0o700 })
    const registry = this.workspaceRegistry()
    const existingWorkspace = await registry.resolveByPath(path)
    const workspace = existingWorkspace ?? await registry.create(path, 'Personal Workspace')
    const prior = this.workspaces.get(workspace.id)
    if (prior !== undefined) {
      if (prior.kind !== 'personal' || prior.ownerId !== userId) {
        throw new Error('[personal-workspace-conflict] The Personal Workspace path is assigned to another scope.')
      }
      if (owned[0] !== undefined && owned[0][0] !== workspace.id) {
        throw new Error(`[personal-workspace-conflict] User '${userId}' has more than one Personal Workspace.`)
      }
      await this.adoptPersonalSessions(workspace.id, userId)
      return { workspaceId: workspace.id, scopeId: PERSONAL_SCOPE_ID, readOnly: false }
    }
    if (owned[0] !== undefined) {
      throw new Error(`[personal-workspace-conflict] User '${userId}' has a Personal Workspace at another path.`)
    }
    try {
      await this.workspaces.put(workspace.id, {
        kind: 'personal', ownerId: userId, assignedAt: new Date().toISOString(),
      })
    } catch (error) {
      if (existingWorkspace === undefined) await registry.delete(workspace.id)
      throw error
    }
    await this.adoptPersonalSessions(workspace.id, userId)
    return { workspaceId: workspace.id, scopeId: PERSONAL_SCOPE_ID, readOnly: false }
  }

  /** Provision and reconcile visible Personal Workspaces before projection. */
  async prepareWorkspaceList(principal: Principal): Promise<void> {
    if (this.preparedUsers.has(principal.userId)) return
    await this.ensurePersonalWorkspace(principal.userId)
    this.preparedUsers.add(principal.userId)
  }

  /**
   * Assign a new Workspace to exactly one group. Existing assignments are immutable.
   * @param principal - member assigning the Workspace.
   * @param workspaceId - Workspace registry id.
   * @param scopeId - permanent group scope identifier.
   * @returns the caller-visible group projection.
   */
  async assignWorkspace(principal: Principal, workspaceId: string, scopeId: string): Promise<WorkspaceAccessView> {
    if (isAdministrator(principal)) {
      throw new Error('[workspace-read-only] Administrators may only audit group Workspaces.')
    }
    if (scopeId === PERSONAL_SCOPE_ID) {
      throw new Error('[workspace-read-only] The Personal Workspace is provisioned automatically.')
    }
    const groupId = scopeId as GroupId
    const existing = this.workspaces.get(workspaceId)
    if (existing !== undefined) {
      if (existing.kind !== 'group' || existing.groupId !== groupId) {
        throw new Error('[workspace-group-conflict] A Workspace cannot move between access scopes.')
      }
      return this.workspaceView(principal, workspaceId, existing)
    }
    this.requireVisibleGroup(principal, groupId)
    await this.workspaces.put(workspaceId, {
      kind: 'group', groupId: String(groupId), assignedAt: new Date().toISOString(), assignedBy: principal.userId,
    })
    return { workspaceId, scopeId: String(groupId), readOnly: false }
  }

  /**
   * Remove a group assignment after its Workspace registry record is deleted.
   * @param workspaceId - removed Workspace registry id.
   */
  async removeWorkspace(workspaceId: string): Promise<void> {
    const record = this.workspaces.get(workspaceId)
    if (record?.kind === 'personal') {
      throw new Error('[personal-workspace-fixed] A Personal Workspace cannot be removed.')
    }
    await this.workspaces.delete(workspaceId)
  }

  /**
   * Resolve one Workspace when it is visible to the principal.
   * @param principal - viewing principal.
   * @param workspaceId - Workspace registry id.
   * @returns its access projection, or `undefined` when hidden.
   */
  visibleWorkspace(principal: Principal, workspaceId: string): WorkspaceAccessView | undefined {
    const record = this.workspaces.get(workspaceId)
    if (record === undefined) return undefined
    try {
      return this.workspaceView(principal, workspaceId, record)
    } catch {
      return undefined
    }
  }

  /**
   * List the principal's visible Workspace assignments in caller order.
   * @param principal - viewing principal.
   * @param workspaceIds - candidate Workspace ids.
   * @returns visible Personal and Group Workspace projections.
   */
  filterWorkspaces(principal: Principal, workspaceIds: readonly string[]): WorkspaceAccessView[] {
    const groups = isAdministrator(principal) ? this.directory.allGroups() : this.directory.groupsOf(principal.userId)
    const byId = new Map(groups.map(group => [String(group.groupId), group]))
    const out: WorkspaceAccessView[] = []
    for (const workspaceId of workspaceIds) {
      const record = this.workspaces.get(workspaceId)
      if (record?.kind === 'personal') {
        if (record.ownerId === principal.userId) {
          out.push({ workspaceId, scopeId: PERSONAL_SCOPE_ID, readOnly: false })
        }
        continue
      }
      const group = record === undefined ? undefined : byId.get(record.groupId)
      if (record === undefined || group === undefined) continue
      out.push({
        workspaceId, scopeId: String(group.groupId), readOnly: isAdministrator(principal),
      })
    }
    return out
  }

  /**
   * List every group the principal may select, including groups with no Workspace.
   * @param principal - viewing principal.
   * @returns visible groups with caller-specific read-only status.
   */
  workspaceScopes(principal: Principal): WorkspaceScopeView[] {
    const administrator = isAdministrator(principal)
    return [
      { scopeId: PERSONAL_SCOPE_ID, label: 'Personal Workspace', readOnly: false },
      ...(administrator ? this.directory.allGroups() : this.directory.groupsOf(principal.userId))
        .map(group => ({ scopeId: String(group.groupId), label: group.name, readOnly: administrator })),
    ]
  }

  /**
   * List the group scopes in which the principal may create a Workspace.
   * @param principal - acting principal.
   * @returns writable group scopes; Personal and administrator audit scopes are excluded.
   */
  workspaceCreationScopes(principal: Principal): WorkspaceScopeView[] {
    return this.workspaceScopes(principal).filter(scope => this.canCreateWorkspace(principal, scope.scopeId))
  }

  /**
   * Reserve one group for the next standard `workspace.create` request.
   * @param principal - acting principal.
   * @param scopeId - target group scope.
   */
  beginWorkspaceCreation(principal: Principal, scopeId: string): void {
    if (!this.canCreateWorkspace(principal, scopeId)) {
      throw new Error('[workspace-read-only] Select a writable group for this Workspace.')
    }
    if (this.workspaceCreations.has(principal.userId)) {
      throw new Error('[workspace-create-in-progress] Another Workspace creation is already in progress.')
    }
    this.workspaceCreations.set(principal.userId, { scopeId, state: 'ready' })
  }

  /**
   * Admit one Workspace create and make its reservation single-flight.
   * @param principal - acting principal.
   * @param scopeId - explicit group scope from a compatible client, or absent to use the reserved UI choice.
   * @returns whether the request owns a valid creation reservation.
   */
  admitWorkspaceCreation(principal: Principal, scopeId?: string): boolean {
    if (scopeId !== undefined) {
      if (!this.canCreateWorkspace(principal, scopeId) || this.workspaceCreations.has(principal.userId)) return false
      this.workspaceCreations.set(principal.userId, { scopeId, state: 'dispatching' })
      return true
    }
    const pending = this.workspaceCreations.get(principal.userId)
    if (pending?.state !== 'ready') return false
    if (!this.canCreateWorkspace(principal, pending.scopeId)) {
      this.workspaceCreations.delete(principal.userId)
      return false
    }
    pending.state = 'dispatching'
    return true
  }

  /**
   * Assign a successfully created Workspace to its reserved group.
   * @param principal - acting principal.
   * @param workspaceId - created or idempotently resolved Workspace id.
   * @param created - whether the standard registry created the record in this request.
   * @returns the caller-visible group projection.
   */
  async completeWorkspaceCreation(
    principal: Principal,
    workspaceId: string,
    created: boolean,
  ): Promise<WorkspaceAccessView> {
    const pending = this.workspaceCreations.get(principal.userId)
    if (pending?.state !== 'dispatching') {
      throw new Error('[workspace-create-reservation-missing] Workspace creation has no active group reservation.')
    }
    try {
      return await this.assignWorkspace(principal, workspaceId, pending.scopeId)
    } catch (error) {
      if (!created) throw error
      try {
        await this.workspaceRegistry().delete(workspaceId)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `Workspace '${workspaceId}' group assignment and registry rollback both failed`,
        )
      }
      throw error
    } finally {
      this.workspaceCreations.delete(principal.userId)
    }
  }

  /**
   * Cancel the acting principal's reserved or dispatching Workspace creation.
   * @param principal - principal that owns the pending creation.
   */
  cancelWorkspaceCreation(principal: Principal): void {
    this.workspaceCreations.delete(principal.userId)
  }

  /**
   * Check whether a non-administrator member may create a Workspace in one group.
   * @param principal - acting principal.
   * @param scopeId - target group scope identifier.
   * @returns whether creation is allowed.
   */
  canCreateWorkspace(principal: Principal, scopeId: string): boolean {
    if (isAdministrator(principal) || scopeId === PERSONAL_SCOPE_ID) return false
    try {
      this.requireVisibleGroup(principal, scopeId as GroupId)
      return true
    } catch {
      return false
    }
  }

  /**
   * Check whether the principal may change group Workspace registry metadata.
   * @param principal - acting principal.
   * @param workspaceId - target Workspace.
   * @returns whether the principal owns the assigned group.
   */
  canManageWorkspace(principal: Principal, workspaceId: string): boolean {
    const record = this.workspaces.get(workspaceId)
    if (record?.kind !== 'group' || isAdministrator(principal)) return false
    return this.directory.groupsOf(principal.userId)
      .find(candidate => String(candidate.groupId) === record.groupId)?.ownerId === principal.userId
  }

  /**
   * Record a newly created Session from its already-authorized Workspace.
   * @param principal - immutable Session creator.
   * @param sessionId - new Session id.
   * @param workspaceId - primary Workspace determining visibility.
   * @returns the fixed access record and caller write status.
   */
  async recordCreatedSession(principal: Principal, sessionId: string, workspaceId: string): Promise<SessionAccessFields> {
    const workspace = this.workspaces.get(workspaceId)
    if (workspace === undefined) throw new Error('[workspace-unassigned] Select an available Workspace first.')
    let record: OwnershipRecord
    if (workspace.kind === 'personal') {
      if (workspace.ownerId !== principal.userId) {
        throw new Error('[workspace-not-readable] This Personal Workspace belongs to another account.')
      }
      record = { ownerId: principal.userId, visibility: 'personal-private', createdAt: new Date().toISOString() }
    } else {
      if (isAdministrator(principal)) {
        throw new Error('[workspace-read-only] Administrators may not create Sessions in group Workspaces.')
      }
      this.requireVisibleGroup(principal, workspace.groupId as GroupId)
      record = {
        ownerId: principal.userId, groupId: workspace.groupId,
        visibility: 'group-shared', createdAt: new Date().toISOString(),
      }
    }
    const existing = this.sessions.get(sessionId)
    if (existing !== undefined) {
      const sameGroup = existing.visibility === 'personal-private'
        ? record.visibility === 'personal-private'
        : record.visibility === 'group-shared' && existing.groupId === record.groupId
      if (existing.ownerId !== record.ownerId || existing.visibility !== record.visibility || !sameGroup) {
        throw new Error('[session-access-conflict] The Session already has different access ownership.')
      }
      return this.requireSessionFields(principal, sessionId, existing)
    }
    await this.sessions.put(sessionId, record)
    return this.requireSessionFields(principal, sessionId, record)
  }

  /**
   * Remove a just-reserved Session record when creation fails before publication.
   * @param principal - principal that reserved the Session.
   * @param sessionId - failed Session id.
   */
  async rollbackCreatedSession(principal: Principal, sessionId: string): Promise<void> {
    if (this.sessions.get(sessionId)?.ownerId === principal.userId) await this.sessions.delete(sessionId)
  }

  /**
   * Give a fork the source Session's access scope with the forking creator as owner.
   * @param principal - source Session's sole writer.
   * @param sourceSessionId - visible source Session.
   * @param childSessionId - fork receiving the copied scope.
   */
  async recordFork(principal: Principal, sourceSessionId: string, childSessionId: string): Promise<void> {
    const source = this.sessions.get(sourceSessionId)
    if (source === undefined || !this.canWrite(principal, sourceSessionId)) {
      throw new Error('[not-session-owner] Only the Session creator may fork it.')
    }
    if (this.sessions.get(childSessionId) !== undefined) return
    await this.sessions.put(childSessionId, source.visibility === 'personal-private'
      ? { ownerId: principal.userId, visibility: source.visibility, createdAt: new Date().toISOString() }
      : {
        ownerId: principal.userId, groupId: source.groupId,
        visibility: source.visibility, createdAt: new Date().toISOString(),
      })
  }

  /**
   * Check whether one principal can see one Session.
   * @param principal - viewing principal; `undefined` fails closed.
   * @param sessionId - target Session.
   * @returns whether the Session is visible.
   */
  override canRead(principal: Principal | undefined, sessionId: string): boolean {
    if (principal === undefined) return false
    const record = this.sessions.get(sessionId)
    if (record === undefined) return false
    if (record.visibility === 'personal-private') {
      return record.ownerId === principal.userId
    }
    if (isAdministrator(principal)) return true
    return this.directory.groupsOf(principal.userId).some(group => String(group.groupId) === record.groupId)
  }

  /**
   * Check whether one principal is the Session's sole writer.
   * @param principal - acting principal; `undefined` fails closed.
   * @param sessionId - target Session.
   * @returns whether the principal may mutate it.
   */
  override canWrite(principal: Principal | undefined, sessionId: string): boolean {
    if (principal === undefined) return false
    const record = this.sessions.get(sessionId)
    if (record === undefined || record.ownerId !== principal.userId) return false
    if (record.visibility === 'personal-private') return true
    if (isAdministrator(principal)) return false
    return this.directory.groupsOf(principal.userId).some(group => String(group.groupId) === record.groupId)
  }

  /** Resolve the generic Consumer projection for one visible Session. */
  sessionFields(principal: Principal | undefined, sessionId: string): SessionAccessFields | undefined {
    const record = this.sessions.get(sessionId)
    if (record === undefined || !this.canRead(principal, sessionId)) return undefined
    return {
      scopeId: scopeIdOf(record),
      writable: this.canWrite(principal, sessionId),
    }
  }

  /**
   * Build group-shared library rows visible to one principal.
   * @param principal - member or read-all administrator.
   * @param sessions - titles and update times keyed by Session id.
   * @param nameOf - display-name resolver for creator ids.
   * @returns visible shared rows ordered by most recent update.
   */
  libraryRows(
    principal: Principal,
    sessions: ReadonlyMap<string, { title: string; updatedAt: string }>,
    nameOf: (ownerId: string) => string,
  ): SharedSessionRow[] {
    const administrator = isAdministrator(principal)
    const membership = new Set(this.directory.groupsOf(principal.userId).map(group => String(group.groupId)))
    const groupNames = new Map(this.directory.allGroups().map(group => [String(group.groupId), group.name]))
    const rows: SharedSessionRow[] = []
    for (const [sessionId, summary] of sessions) {
      const record = this.sessions.get(sessionId)
      if (record?.visibility !== 'group-shared') continue
      if (!administrator && !membership.has(record.groupId)) continue
      rows.push({
        sessionId, title: summary.title, updatedAt: summary.updatedAt,
        ownerName: nameOf(record.ownerId), groupId: record.groupId as GroupId,
        groupName: groupNames.get(record.groupId) ?? record.groupId,
      })
    }
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  /**
   * Read one Session's fixed ownership record without granting write access.
   * @param sessionId - target Session.
   * @returns the ownership view, or `undefined` when unrecorded.
   */
  shareView(sessionId: string): SessionShareView | undefined {
    const record = this.sessions.get(sessionId)
    if (record === undefined) return undefined
    return this.sessionView(undefined, sessionId, record)
  }

  /**
   * List group-shared Sessions created by one user.
   * @param userId - immutable creator id.
   * @returns the creator's group-shared Session views.
   */
  myShares(userId: string): SessionShareView[] {
    const out: SessionShareView[] = []
    for (const [sessionId, record] of this.sessions.entries()) {
      if (record.ownerId !== userId || record.visibility !== 'group-shared') continue
      out.push({
        sessionId, ownerId: record.ownerId, groupId: record.groupId as GroupId,
        visibility: record.visibility, writable: true,
      })
    }
    return out
  }

  private workspaceView(principal: Principal, workspaceId: string, record: WorkspaceAccessRecord): WorkspaceAccessView {
    if (record.kind === 'personal') {
      if (record.ownerId !== principal.userId) {
        throw new Error('[workspace-not-readable] This Personal Workspace belongs to another account.')
      }
      return { workspaceId, scopeId: PERSONAL_SCOPE_ID, readOnly: false }
    }
    const group = this.requireVisibleGroup(principal, record.groupId as GroupId)
    return {
      workspaceId, scopeId: String(group.groupId), readOnly: isAdministrator(principal),
    }
  }

  private requireVisibleGroup(principal: Principal, groupId: GroupId): AccessGroup {
    const groups = isAdministrator(principal) ? this.directory.allGroups() : this.directory.groupsOf(principal.userId)
    const group = groups.find(candidate => candidate.groupId === groupId)
    if (group === undefined) throw new Error('[group-not-readable] The selected group is not available to this account.')
    return group
  }

  private sessionView(principal: Principal | undefined, sessionId: string, record: OwnershipRecord): SessionShareView {
    const writable = principal !== undefined && this.canWrite(principal, sessionId)
    return record.visibility === 'personal-private'
      ? { sessionId, ownerId: record.ownerId, visibility: record.visibility, writable }
      : {
        sessionId, ownerId: record.ownerId, groupId: record.groupId as GroupId,
        visibility: record.visibility, writable,
      }
  }

  private requireSessionFields(
    principal: Principal,
    sessionId: string,
    record: OwnershipRecord,
  ): SessionAccessFields {
    return { scopeId: scopeIdOf(record), writable: this.canWrite(principal, sessionId) }
  }

  /** Assign unrecorded Sessions that the Workspace registry accounts to one Personal Workspace. */
  private async adoptPersonalSessions(workspaceId: string, ownerId: string): Promise<void> {
    const workspace = this.workspaceRegistry().get(workspaceId)
    if (workspace === undefined) {
      throw new Error(`[personal-workspace-conflict] Personal Workspace '${workspaceId}' is missing from the registry.`)
    }
    const createdAt = new Date().toISOString()
    for (const sessionId of workspace.sessionIds) {
      if (this.sessions.get(sessionId) !== undefined) continue
      await this.sessions.put(sessionId, { ownerId, visibility: 'personal-private', createdAt })
    }
  }

  private workspaceRegistry(): WorkspaceRegistryFace {
    const registry = this.ctx.get('workspaceRegistry') as WorkspaceRegistryFace | undefined
    if (registry === undefined) throw new Error('session-access: workspaceRegistry is unavailable')
    return registry
  }
}
