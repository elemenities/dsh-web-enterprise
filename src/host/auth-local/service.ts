// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * The local-accounts auth provider: owns the `auth` storage domain (users,
 * roles, groups, login sessions), resolves cookie tokens into principals,
 * and seeds the bootstrap admin. HTTP mounting (login routes, transport
 * middleware) lives in `./http.ts`; this service is transport-free so the
 * seam stays provider-swappable.
 * @module @duiba/dsh-host-auth-local/src/service
 */

import { createHash, randomBytes } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import type { Domain, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { AuthService } from '@duiba/dsh-auth'
import type { GroupId, Principal, RoleId, UserId } from '@duiba/dsh-auth'
import { BUILT_IN_ROLE_PERMISSIONS } from './permissions.ts'
import { authDomainSpec } from './spec.ts'
import type { AuthSessionRecord, GroupRecord, RoleRecord, UserRecord } from './spec.ts'
import { hashPassword, verifyPassword } from './password.ts'
import { AdminError } from './admin.ts'
import type { AdminUserView, GroupView, RoleView } from './types.ts'
import { MIN_PASSWORD_LENGTH } from './config.ts'
import type { Config } from './config.ts'

/** Login failures before one key locks, and the lock duration. Fixed: brute-force thresholds are security invariants. */
const LOGIN_FAILURES_BEFORE_LOCK = 10
const LOGIN_LOCK_MS = 15 * 60_000
/** How much idle time must pass before `lastSeenAt` is rewritten (write-throttle). */
const TOUCH_THRESHOLD_MS = 60 * 60_000

/** Built-in role ids: stable record keys, not generated uuids. */
const ADMIN_ROLE_ID = 'admin' as RoleId
const MEMBER_ROLE_ID = 'member' as RoleId

/** One in-memory login rate-limit bucket. */
interface LoginBucket {
  failures: number
  lockedUntil: number
}

/**
 * Credential check outcome: either a minted session, or a typed failure a
 * stable wire code names.
 */
export type LoginOutcome =
  | { ok: true; token: string; expiresAt: string; maxAgeSeconds: number; principal: Principal }
  | { ok: false; code: 'invalid-credentials' | 'rate-limited' }

function nowIso(): string {
  return new Date().toISOString()
}

function sha256Hex(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/**
 * The local `ctx.auth` provider. Singleton per process: exactly one writer
 * owns the `auth` domain (the storage-domain single-open rule).
 */
export class LocalAuthService extends AuthService {
  static inject = ['storageDomain']

  private domain!: Domain<typeof authDomainSpec>
  private users!: KvTable<UserId, UserRecord>
  private roles!: KvTable<RoleId, RoleRecord>
  private groups!: KvTable<GroupId, GroupRecord>
  private authSessions!: KvTable<string, AuthSessionRecord>
  private readonly loginBuckets = new Map<string, LoginBucket>()
  private sweeper: ReturnType<typeof setInterval> | undefined
  /**
   * Bootstrap-seeding settlement, created in the constructor so consumers
   * capturing the instance at provide time (before init assigns the domain
   * tables) still await full readiness.
   */
  private settleReady!: () => void
  private readonly ready: Promise<void>

  constructor(ctx: Context, private config: Config) {
    super(ctx, 'auth')
    this.ready = new Promise<void>((resolve) => { this.settleReady = resolve })
  }

  /**
   * Open the domain, start the expiry sweeper, and kick off bootstrap
   * seeding off the activation critical path. Seeding runs scrypt and domain
   * writes whose latency must not delay the `auth` service becoming visible:
   * the enterprise composition pins the webserver row on `auth`, and the
   * boot activation audit fails a tree whose provider is still mid-init.
   * `ready` captures the seeding promise; every credential-reading entry
   * point awaits it, so a login racing the seed observes either a complete
   * users table or a typed failure — never a half-seeded domain.
   */
  protected async [Service.init](): Promise<void> {
    this.domain = await this.ctx.storageDomain.open(authDomainSpec)
    this.ctx.effect(() => () => { void this.domain.close() }, 'auth-local.domainClose')
    this.users = this.domain.table('users')
    this.roles = this.domain.table('roles')
    this.groups = this.domain.table('groups')
    this.authSessions = this.domain.table('login_sessions')

    // Seeding failures must not surface as unhandled rejections once the
    // fiber is already active: log and settle; a failed seed leaves the
    // users table empty and every login fails closed until the operator
    // intervenes (the domain's `seeded` flag stays false, so a restart
    // re-attempts the seed).
    // Seeding runs off the activation critical path (scrypt and domain
    // writes must not delay the auth service becoming visible), settling
    // the deferred every credential path awaits.
    void this.seedBootstrapAdmin()
      .catch((error: unknown) => {
        this.ctx.logger.error(
          'auth-local: bootstrap seeding failed: %s',
          error instanceof Error ? error.message : String(error),
        )
      })
      .then(() => { this.settleReady() })

    // Expired sessions are inert for admission; the sweeper only reclaims rows.
    this.sweeper = setInterval(() => { void this.sweepExpired() }, 60 * 60_000)
    this.sweeper.unref()
    this.ctx.effect(() => () => {
      if (this.sweeper !== undefined) clearInterval(this.sweeper)
      this.loginBuckets.clear()
    }, 'auth-local.sweeper')
  }

  /**
   * Resolve a session cookie token into its principal. Unknown, expired, or
   * revoked tokens, and tokens of deleted or disabled users, all resolve
   * `undefined` — admission fails closed.
   * @param token - the raw cookie token value.
   * @returns the principal, or `undefined`.
   */
  override async resolveToken(token: string): Promise<Principal | undefined> {
    await this.ready
    const hash = sha256Hex(token)
    const record = this.authSessions.get(hash)
    if (record === undefined) return undefined
    const now = Date.now()
    if (Date.parse(record.expiresAt) <= now) return undefined
    const idleMs = this.config.sessionIdleSeconds * 1000
    if (now - Date.parse(record.lastSeenAt) > idleMs) return undefined
    const user = this.users.get(record.userId)
    if (user === undefined || user.disabled) return undefined
    void this.maybeTouch(hash, record, now)
    return this.principalOf(record.userId, user)
  }

  /**
   * Verify credentials and mint one login session.
   * @param username - the claimed login name.
   * @param password - the claimed plaintext password.
   * @param remoteAddress - rate-limit key component.
   * @returns the minted session, or a typed failure.
   */
  async login(username: string, password: string, remoteAddress: string): Promise<LoginOutcome> {
    await this.ready
    const key = `${username}@${remoteAddress}`
    const bucket = this.loginBuckets.get(key)
    const now = Date.now()
    if (bucket !== undefined && bucket.lockedUntil > now) {
      return { ok: false, code: 'rate-limited' }
    }
    const found = this.findByUsername(username)
    // Uniform failure: unknown username and wrong password are indistinguishable.
    if (found === undefined
      || found.record.disabled
      || !(await verifyPassword(password, found.record.passwordHash))) {
      this.recordFailure(key, bucket, now)
      return { ok: false, code: 'invalid-credentials' }
    }
    if (bucket !== undefined) this.loginBuckets.delete(key)
    const token = randomBytes(32).toString('base64url')
    const expiresAtMs = now + this.config.sessionAbsoluteSeconds * 1000
    const stamp = nowIso()
    const expiresAt = new Date(expiresAtMs).toISOString()
    await this.authSessions.put(sha256Hex(token), {
      userId: found.userId,
      createdAt: stamp,
      lastSeenAt: stamp,
      expiresAt,
    })
    return {
      ok: true,
      token,
      expiresAt,
      maxAgeSeconds: Math.min(this.config.sessionIdleSeconds, this.config.sessionAbsoluteSeconds),
      principal: this.principalOf(found.userId, found.record),
    }
  }

  /**
   * Revoke one session by its raw token. Unknown tokens succeed silently —
   * logout is idempotent.
   * @param token - the raw cookie token value.
   */
  async logout(token: string): Promise<void> {
    await this.authSessions.delete(sha256Hex(token))
  }

  // ── Administration operations ────────────────────────────────────────────
  // Permission checks belong to the Remote gateways; these methods assume an
  // authorized caller and enforce only the self-protection invariants.

  /**
   * List every user as management surfaces display them.
   * @returns user views without credential material, newest first.
   */
  listUsers(): AdminUserView[] {
    return [...this.users.entries()]
      .map(([userId, record]) => this.userView(userId, record))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  /**
   * Create one user. Login names are unique; the write path's domain write
   * chain makes the scan-and-put race-free within this process.
   * @param username - the unique login name.
   * @param displayName - the name shown in browser surfaces.
   * @param password - the initial plaintext password, stored only as a hash.
   * @param roles - the complete initial role-id set.
   * @returns the created user without credential material.
   */
  async createUser(username: string, displayName: string, password: string, roles: RoleId[]): Promise<AdminUserView> {
    if (username.trim() === '') throw new AdminError('empty-name', 'Username must not be empty.')
    if (!LocalAuthService.acceptablePassword(password)) {
      throw new AdminError('weak-password', 'Password is shorter than the required minimum length.')
    }
    this.requireRoles(roles)
    if (roles.includes(ADMIN_ROLE_ID)) {
      throw new AdminError('single-admin', 'The system administrator account already exists.')
    }
    if (this.findByUsername(username) !== undefined) {
      throw new AdminError('username-exists', `Username "${username}" is already taken.`)
    }
    const userId = newUserId()
    const stamp = nowIso()
    await this.users.put(userId, {
      username,
      displayName,
      passwordHash: await hashPassword(password),
      roles,
      disabled: false,
      createdAt: stamp,
      updatedAt: stamp,
    })
    return this.userView(userId, this.requireUser(userId))
  }

  /**
   * Update one user's profile, roles, or enabled state. Self-targeting
   * disablement and stripping the last user-management capability are both
   * refused, so an administrator cannot lock the deployment out.
   * @param userId - the target user id.
   * @param patch - fields to replace; omitted fields remain unchanged.
   * @param actorUserId - the administrator performing the mutation.
   * @returns the updated user view.
   */
  async updateUser(
    userId: UserId,
    patch: { displayName?: string; roles?: RoleId[]; disabled?: boolean },
    actorUserId: UserId,
  ): Promise<AdminUserView> {
    const current = this.requireUser(userId)
    if (patch.roles !== undefined) this.requireRoles(patch.roles)
    if (patch.roles?.includes(ADMIN_ROLE_ID) === true && !current.roles.includes(ADMIN_ROLE_ID)) {
      throw new AdminError('single-admin', 'The system administrator account already exists.')
    }
    if (current.roles.includes(ADMIN_ROLE_ID) && patch.roles !== undefined && !patch.roles.includes(ADMIN_ROLE_ID)) {
      throw new AdminError('last-admin', 'The system administrator role cannot be removed.')
    }
    if (userId === actorUserId && patch.disabled === true) {
      throw new AdminError('self-target', 'An administrator cannot disable their own account.')
    }
    const nextDisabled = patch.disabled ?? current.disabled
    const nextRoles = patch.roles ?? current.roles
    const wasManager = this.isManager(current)
    const willBeManager = this.isManager({ ...current, roles: nextRoles, disabled: nextDisabled })
    if (wasManager && !willBeManager) this.assertNotLastManager(userId, current)
    const record: UserRecord = {
      ...current,
      displayName: patch.displayName ?? current.displayName,
      roles: nextRoles,
      disabled: nextDisabled,
      updatedAt: nowIso(),
    }
    await this.users.put(userId, record)
    if (nextDisabled && !current.disabled) await this.revokeUserSessions(userId)
    return this.userView(userId, record)
  }

  /**
   * Reset one user's password. Administrators reset others; an actor's own
   * password goes through {@link changeOwnPassword} (which verifies the
   * current one), so this path refuses self-targets. All of the target's
   * sessions are revoked.
   * @param userId - the target user id.
   * @param password - the replacement plaintext password, stored only as a hash.
   * @param actorUserId - the administrator performing the reset.
   */
  async setUserPassword(userId: UserId, password: string, actorUserId: UserId): Promise<void> {
    if (userId === actorUserId) {
      throw new AdminError('self-target', 'Use change-own-password to update your own password.')
    }
    this.requireUser(userId)
    if (!LocalAuthService.acceptablePassword(password)) {
      throw new AdminError('weak-password', 'Password is shorter than the required minimum length.')
    }
    const passwordHash = await hashPassword(password)
    await this.users.update(userId, record => ({ ...record, passwordHash, updatedAt: nowIso() }))
    await this.revokeUserSessions(userId)
  }

  /**
   * Delete one user, revoke their sessions, and drop them from every group.
   * @param userId - the target user id.
   * @param actorUserId - the administrator performing the deletion.
   */
  async deleteUser(userId: UserId, actorUserId: UserId): Promise<void> {
    if (userId === actorUserId) {
      throw new AdminError('self-target', 'An administrator cannot delete their own account.')
    }
    const current = this.requireUser(userId)
    this.assertNotLastManager(userId, current)
    for (const [groupId, group] of this.groups.entries()) {
      if (!group.memberIds.includes(userId)) continue
      const memberIds = group.memberIds.filter(id => id !== userId)
      if (group.ownerId === userId) {
        // Owner deletion would orphan the group; admin may delete the group itself first.
        throw new AdminError('owner-member', `User owns group "${group.name}"; delete or transfer the group first.`)
      }
      await this.groups.put(groupId, { ...group, memberIds, updatedAt: nowIso() })
    }
    await this.revokeUserSessions(userId)
    await this.users.delete(userId)
  }

  /**
   * Change the acting user's own password: verifies the current one first,
   * then revokes every session of that user. The current session is revoked
   * too — the RPC layer cannot see the raw cookie, and a password change
   * ending every session (current included) is the fail-safe shape; the
   * client lands on the login page and signs in with the new password.
   * @param current - the current plaintext password for verification.
   * @param next - the replacement plaintext password, stored only as a hash.
   * @param actorUserId - the user changing their own password.
   */
  async changeOwnPassword(current: string, next: string, actorUserId: UserId): Promise<void> {
    const found = this.requireUser(actorUserId)
    if (!(await verifyPassword(current, found.passwordHash))) {
      throw new AdminError('invalid-credentials', 'Current password is incorrect.')
    }
    if (!LocalAuthService.acceptablePassword(next)) {
      throw new AdminError('weak-password', 'Password is shorter than the required minimum length.')
    }
    const passwordHash = await hashPassword(next)
    await this.users.update(actorUserId, record => ({ ...record, passwordHash, updatedAt: nowIso() }))
    await this.revokeUserSessions(actorUserId)
  }

  /**
   * List every role.
   * @returns built-in and custom role views.
   */
  listRoles(): RoleView[] {
    return [...this.roles.entries()].map(([roleId, record]) => ({ roleId, ...viewOfRole(record) }))
  }

  /**
   * Create one custom role.
   * @param label - the display label.
   * @param permissions - the complete validated permission set.
   * @returns the created role view.
   */
  async createRole(label: string, permissions: string[]): Promise<RoleView> {
    if (label.trim() === '') throw new AdminError('empty-name', 'Role label must not be empty.')
    this.requirePermissions(permissions)
    if (permissions.includes('admin.access')) {
      throw new AdminError('single-admin', 'Only the built-in administrator role may grant administrator identity.')
    }
    const roleId = newRoleId()
    await this.roles.put(roleId, { label, permissions, builtIn: false })
    return { roleId, ...viewOfRole(this.requireRole(roleId)) }
  }

  /**
   * Update one role's label or permissions. Built-in permissions remain fixed.
   * @param roleId - the target role id.
   * @param patch - fields to replace; omitted fields remain unchanged.
   * @returns the updated role view.
   */
  async updateRole(roleId: RoleId, patch: { label?: string; permissions?: string[] }): Promise<RoleView> {
    const current = this.requireRole(roleId)
    if (patch.permissions !== undefined) this.requirePermissions(patch.permissions)
    if (!this.requireRole(roleId).builtIn && patch.permissions?.includes('admin.access') === true) {
      throw new AdminError('single-admin', 'Only the built-in administrator role may grant administrator identity.')
    }
    if (patch.label !== undefined && patch.label.trim() === '') {
      throw new AdminError('empty-name', 'Role label must not be empty.')
    }
    if (current.builtIn && patch.permissions !== undefined) {
      throw new AdminError('builtin-role', 'Built-in role permissions are fixed.')
    }
    const record: RoleRecord = {
      label: patch.label ?? current.label,
      permissions: patch.permissions ?? current.permissions,
      builtIn: current.builtIn,
    }
    await this.roles.put(roleId, record)
    return { roleId, ...viewOfRole(record) }
  }

  /**
   * Delete one custom role; built-in and referenced roles are refused.
   * @param roleId - the target role id.
   */
  async deleteRole(roleId: RoleId): Promise<void> {
    const current = this.requireRole(roleId)
    if (current.builtIn) throw new AdminError('builtin-role', 'Built-in roles cannot be deleted.')
    for (const [, record] of this.users.entries()) {
      if (record.roles.includes(roleId)) {
        throw new AdminError('role-in-use', `Role is still assigned to user "${record.username}".`)
      }
    }
    await this.roles.delete(roleId)
  }

  /**
   * List every group for administration.
   * @returns all group views ordered by creation time.
   */
  listAllGroups(): GroupView[] {
    return [...this.groups.entries()]
      .map(([groupId, record]) => viewOfGroup(groupId, record))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  /**
   * List groups containing one user.
   * @param userId - the member whose groups to find.
   * @returns matching group views.
   */
  listGroupsOf(userId: UserId): GroupView[] {
    return this.listAllGroups().filter(group => group.memberIds.includes(userId))
  }

  /**
   * Create one group owned by the creator, who becomes its first member.
   * `group.create` is the permission; ownership (not a permission) is what
   * later authorizes membership management.
   * @param name - the non-empty group name.
   * @param ownerId - the creator and initial member.
   * @returns the created group view.
   */
  async createGroup(name: string, ownerId: UserId): Promise<GroupView> {
    if (name.trim() === '') throw new AdminError('empty-name', 'Group name must not be empty.')
    this.requireUser(ownerId)
    const groupId = newGroupId()
    const stamp = nowIso()
    const record: GroupRecord = { name, ownerId, memberIds: [ownerId], createdAt: stamp, updatedAt: stamp }
    await this.groups.put(groupId, record)
    return viewOfGroup(groupId, record)
  }

  /**
   * Rename one group. The group owner or a `group.manage.any` holder may.
   * @param groupId - the target group id.
   * @param name - the replacement non-empty name.
   * @param requester - the acting principal used for authorization.
   * @returns the updated group view.
   */
  async renameGroup(groupId: GroupId, name: string, requester: Principal): Promise<GroupView> {
    const group = this.requireGroup(groupId)
    assertGroupManager(group, requester)
    if (name.trim() === '') throw new AdminError('empty-name', 'Group name must not be empty.')
    const record = { ...group, name, updatedAt: nowIso() }
    await this.groups.put(groupId, record)
    return viewOfGroup(groupId, record)
  }

  /**
   * Add one member. The group owner or a `group.manage.any` holder may; the
   * target user must exist.
   * @param groupId - the target group id.
   * @param userId - the existing user to add.
   * @param requester - the acting principal used for authorization.
   * @returns the updated group view.
   */
  async addMember(groupId: GroupId, userId: UserId, requester: Principal): Promise<GroupView> {
    const group = this.requireGroup(groupId)
    assertGroupManager(group, requester)
    this.requireUser(userId)
    if (group.memberIds.includes(userId)) return viewOfGroup(groupId, group)
    const record = { ...group, memberIds: [...group.memberIds, userId], updatedAt: nowIso() }
    await this.groups.put(groupId, record)
    return viewOfGroup(groupId, record)
  }

  /**
   * Remove one member. The group owner cannot be removed from their own
   * group — delete the group instead; a member may not remove themselves
   * here either (leaving is the dedicated verb and allowed to the owner's
   * members only via their own action, implemented by the gateway calling
   * this with the requester matching the member).
   * @param groupId - the target group id.
   * @param userId - the non-owner member to remove.
   * @param requester - the acting principal used for authorization.
   * @returns the updated group view.
   */
  async removeMember(groupId: GroupId, userId: UserId, requester: Principal): Promise<GroupView> {
    const group = this.requireGroup(groupId)
    assertGroupManager(group, requester)
    if (userId === group.ownerId) {
      throw new AdminError('owner-member', 'The group owner cannot be removed; delete the group instead.')
    }
    if (!group.memberIds.includes(userId)) return viewOfGroup(groupId, group)
    const record = { ...group, memberIds: group.memberIds.filter(id => id !== userId), updatedAt: nowIso() }
    await this.groups.put(groupId, record)
    return viewOfGroup(groupId, record)
  }

  /**
   * Delete one group after administration authorization.
   * @param groupId - the target group id.
   */
  async deleteGroup(groupId: GroupId): Promise<void> {
    this.requireGroup(groupId)
    await this.groups.delete(groupId)
  }

  /**
   * Revoke every login session of one user.
   * @param userId - the user whose sessions to revoke.
   * @returns how many sessions were revoked.
   */
  async revokeUserSessions(userId: UserId): Promise<number> {
    let revoked = 0
    for (const [hash, record] of this.authSessions.entries()) {
      if (record.userId === userId) {
        await this.authSessions.delete(hash)
        revoked += 1
      }
    }
    return revoked
  }

  /**
   * Resolve a login name for invitation pickers.
   * @param username - the exact login name.
   * @returns the matching user id, or `undefined`.
   */
  userIdOf(username: string): UserId | undefined {
    return this.findByUsername(username)?.userId
  }

  private userView(userId: UserId, record: UserRecord): AdminUserView {
    return {
      userId,
      username: record.username,
      displayName: record.displayName,
      roles: [...record.roles],
      disabled: record.disabled,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  }

  private requireUser(userId: UserId): UserRecord {
    const record = this.users.get(userId)
    if (record === undefined) throw new AdminError('missing-user', 'No such user.')
    return record
  }

  private requireRole(roleId: RoleId): RoleRecord {
    const record = this.roles.get(roleId)
    if (record === undefined) throw new AdminError('missing-role', 'No such role.')
    return record
  }

  private requireGroup(groupId: GroupId): GroupRecord {
    const record = this.groups.get(groupId)
    if (record === undefined) throw new AdminError('missing-group', 'No such group.')
    return record
  }

  private requireRoles(roleIds: readonly RoleId[]): void {
    for (const roleId of roleIds) this.requireRole(roleId)
  }

  private requirePermissions(permissions: readonly string[]): void {
    const known = new Set(this.listRoles().flatMap(role => role.permissions))
    for (const permission of permissions) {
      if (!known.has(permission)) {
        throw new AdminError('invalid-permissions', `Unknown permission "${permission}".`)
      }
    }
  }

  /** Whether one user record currently holds the user-management capability. */
  private isManager(record: UserRecord): boolean {
    return this.principalOfPlaceholder(record).includes('users.manage')
  }

  /** Permission union of one record without building a full principal. */
  private principalOfPlaceholder(record: UserRecord): string[] {
    const permissions = new Set<string>()
    for (const roleId of record.roles) {
      const role = this.roles.get(roleId)
      if (role === undefined) continue
      for (const permission of role.permissions) permissions.add(permission)
    }
    return [...permissions]
  }

  /**
   * Refuse an operation that would leave no enabled user-management-capable
   * account: count the others first.
   */
  private assertNotLastManager(userId: UserId, record: UserRecord): void {
    if (!this.isManager(record) || record.disabled) return
    for (const [otherId, other] of this.users.entries()) {
      if (otherId === userId || other.disabled) continue
      if (this.isManager(other)) return
    }
    throw new AdminError('last-admin', 'This is the last account with user-management capability; the operation is refused.')
  }

  /**
   * Settlement of bootstrap seeding. Administrative callers (and tests)
   * await this before reading or writing the users table, so a deployment
   * racing its first boot never observes a half-seeded domain.
   * @returns resolution after seeding settled (successfully or logged).
   */
  whenReady(): Promise<void> {
    return this.ready
  }

  /**
   * Whether a plaintext is acceptable as a password.
   * @param password - the candidate.
   * @returns true when it meets the fixed minimum length.
   */
  static acceptablePassword(password: string): boolean {
    return password.length >= MIN_PASSWORD_LENGTH
  }

  /**
   * Hash one plaintext for storage in reset and bootstrap paths.
   * @param password - the plaintext password.
   * @returns the encoded scrypt hash.
   */
  static hash(password: string): Promise<string> {
    return hashPassword(password)
  }

  /** Materialize the read-side principal of one user record. */
  private principalOf(userId: UserId, user: UserRecord): Principal {
    const permissions = new Set<string>()
    for (const roleId of user.roles) {
      const role = this.roles.get(roleId)
      if (role === undefined) continue
      for (const permission of role.permissions) permissions.add(permission)
    }
    return {
      userId,
      username: user.username,
      displayName: user.displayName,
      roles: [...user.roles],
      permissions: [...permissions],
    }
  }

  /** Find one user by login name (the write path keeps usernames unique). */
  private findByUsername(username: string): { userId: UserId; record: UserRecord } | undefined {
    for (const [userId, record] of this.users.entries()) {
      if (record.username === username) return { userId, record }
    }
    return undefined
  }

  private recordFailure(key: string, bucket: LoginBucket | undefined, now: number): void {
    const next = bucket ?? { failures: 0, lockedUntil: 0 }
    next.failures += 1
    if (next.failures >= LOGIN_FAILURES_BEFORE_LOCK) {
      next.lockedUntil = now + LOGIN_LOCK_MS
      next.failures = 0
    }
    this.loginBuckets.set(key, next)
  }

  /** Rewrite `lastSeenAt` at most once per threshold window; admission never awaits it. */
  private async maybeTouch(hash: string, record: AuthSessionRecord, now: number): Promise<void> {
    if (now - Date.parse(record.lastSeenAt) < TOUCH_THRESHOLD_MS) return
    try {
      await this.authSessions.update(hash, current => ({ ...current, lastSeenAt: nowIso() }))
    } catch {
      // A concurrent logout deleted the row: nothing to keep alive.
    }
  }

  private async sweepExpired(): Promise<void> {
    const now = Date.now()
    for (const [hash, record] of this.authSessions.entries()) {
      if (Date.parse(record.expiresAt) <= now) await this.authSessions.delete(hash)
    }
  }

  /**
   * Seed built-in roles and the first admin exactly once per domain. After
   * the first seeding an empty users table is an operational accident to
   * warn about, never an invitation to re-create an admin.
   */
  private async seedBootstrapAdmin(): Promise<void> {
    if (this.roles.get(ADMIN_ROLE_ID) === undefined) {
      await this.roles.put(ADMIN_ROLE_ID, { label: 'Administrator', permissions: [...BUILT_IN_ROLE_PERMISSIONS.admin], builtIn: true })
    }
    if (this.roles.get(MEMBER_ROLE_ID) === undefined) {
      await this.roles.put(MEMBER_ROLE_ID, { label: 'Member', permissions: [...BUILT_IN_ROLE_PERMISSIONS.member], builtIn: true })
    }
    if (this.users.size !== 0) return
    if (this.domain.global.get().seeded) {
      this.ctx.logger.warn('auth-local: users table is empty but the domain is already seeded — no admin re-created; use another admin account or reset the auth storage')
      return
    }
    const password = this.config.bootstrapAdminPassword ?? randomBytes(9).toString('base64url')
    const passwordHash = await hashPassword(password)
    const stamp = nowIso()
    await this.users.put(randomBytes(16).toString('hex') as UserId, {
      username: 'admin',
      displayName: 'Administrator',
      passwordHash,
      roles: [ADMIN_ROLE_ID],
      disabled: false,
      createdAt: stamp,
      updatedAt: stamp,
    })
    await this.domain.global.set({ seeded: true })
    if (this.config.bootstrapAdminPassword === undefined) {
      this.ctx.logger.info('auth-local: bootstrap admin created — username "admin", one-time password %s', password)
    } else {
      this.ctx.logger.info('auth-local: bootstrap admin created — username "admin"')
    }
  }
}

function newUserId(): UserId {
  return `u-${randomBytes(12).toString('hex')}` as UserId
}

function newRoleId(): RoleId {
  return `r-${randomBytes(12).toString('hex')}` as RoleId
}

function newGroupId(): GroupId {
  return `g-${randomBytes(12).toString('hex')}` as GroupId
}

function viewOfRole(record: RoleRecord): { label: string; permissions: string[]; builtIn: boolean } {
  return { label: record.label, permissions: [...record.permissions], builtIn: record.builtIn }
}

function viewOfGroup(groupId: GroupId, record: GroupRecord): GroupView {
  return {
    groupId,
    name: record.name,
    ownerId: record.ownerId,
    memberIds: [...record.memberIds],
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

/**
 * Whether the requester may manage one group: its owner, or any holder of
 * `group.manage.any`.
 */
function assertGroupManager(group: GroupRecord, requester: Principal): void {
  if (requester.userId === group.ownerId) return
  if (requester.permissions.includes('group.manage.any')) return
  throw new AdminError('not-group-owner', 'Only the group owner or an administrator may manage this group.')
}
