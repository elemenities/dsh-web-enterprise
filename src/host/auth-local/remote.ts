// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * Remote gateways over the local auth service: the `authAdmin` namespace
 * (users, roles, and every group — permission-gated per method) and the
 * `groups` namespace (a member's own group lifecycle). Every method reads
 * the request's principal through the auth scope; an unauthenticated call
 * fails closed before touching the domain.
 * @module @duiba/dsh-host-auth-local/src/remote
 */

import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService, Remote } from '@deepseek-ai/dsh-typert-protocol'
import type { Principal } from '@duiba/dsh-auth'
import { can, PERMISSIONS } from './permissions.ts'
import type { GroupId, RoleId, UserId } from '@duiba/dsh-auth'
import { AdminError } from './admin.ts'
import type { AdminUserView, GroupView, RoleView } from './types.ts'
import { LocalAuthService } from './service.ts'

/** Typed rejection carrying a stable wire code for the client surfaces. */
class AccessError extends Error {
  constructor(code: string, message: string) {
    super(`[${code}] ${message}`)
    this.name = 'AccessError'
  }
}

/** The provider under the seam, or a typed rejection when another provider owns it. */
function requireLocal(ctx: Context): LocalAuthService {
  const service = ctx.get('auth')
  if (service instanceof LocalAuthService) return service
  throw new AccessError('wrong-provider', 'The mounted auth provider is not the local provider.')
}

/** The authenticated principal of the current request, or fail closed. */
function requirePrincipal(ctx: Context): Principal {
  const principal = ctx.auth.currentPrincipal()
  if (principal === undefined) throw new AccessError('unauthenticated', 'Sign in first.')
  return principal
}

/** Require one permission of the current request. */
function requirePermission(ctx: Context, permission: Parameters<typeof can>[1]): void {
  const principal = requirePrincipal(ctx)
  if (!can(principal, permission)) {
    throw new AccessError('forbidden', `This action requires the "${permission}" permission.`)
  }
}

/** Re-throw an administration failure with its code for the wire. */
function forward(error: unknown): never {
  if (error instanceof AdminError) throw new AccessError(error.code, error.message)
  throw error
}

/** Administration surface: users, roles, all groups. */
export class AuthAdminGateway extends TypertRemoteService {
  static inject = ['auth']

  constructor(ctx: Context) {
    super(ctx, 'authAdmin')
  }

  /**
   * List every user without credential material.
   * @returns the administration views after `users.manage` authorization.
   */
  @Remote('users')
  users(): AdminUserView[] {
    requirePermission(this.ctx, 'users.manage')
    return requireLocal(this.ctx).listUsers()
  }

  /**
   * Create one user with an initial password and roles.
   * @param username - the unique login name.
   * @param displayName - the name shown in browser surfaces.
   * @param password - the initial plaintext password, never returned.
   * @param roles - the complete initial role-id set.
   * @returns the created user without credential material.
   */
  @Remote('createUser')
  async createUser(username: string, displayName: string, password: string, roles: string[]): Promise<AdminUserView> {
    requirePermission(this.ctx, 'users.manage')
    try {
      return await requireLocal(this.ctx).createUser(username, displayName, password, roles as RoleId[])
    } catch (error) { forward(error) }
  }

  /**
   * Update one user's display name, roles, or enabled state.
   * @param userId - the target user id.
   * @param patch - fields to replace; omitted fields remain unchanged.
   * @returns the updated user view.
   */
  @Remote('updateUser')
  async updateUser(userId: string, patch: { displayName?: string; roles?: string[]; disabled?: boolean }): Promise<AdminUserView> {
    requirePermission(this.ctx, 'users.manage')
    const next: { displayName?: string; roles?: RoleId[]; disabled?: boolean } = {}
    if (patch.displayName !== undefined) next.displayName = patch.displayName
    if (patch.roles !== undefined) next.roles = [...patch.roles] as RoleId[]
    if (patch.disabled !== undefined) next.disabled = patch.disabled
    try {
      return await requireLocal(this.ctx).updateUser(userId as UserId, next, requirePrincipal(this.ctx).userId)
    } catch (error) { forward(error) }
  }

  /**
   * Reset another user's password and revoke all of their login sessions.
   * @param userId - the target user id; self-targeting is rejected.
   * @param password - the replacement plaintext password, never returned.
   */
  @Remote('setUserPassword')
  async setUserPassword(userId: string, password: string): Promise<void> {
    requirePermission(this.ctx, 'users.manage')
    try {
      await requireLocal(this.ctx).setUserPassword(userId as UserId, password, requirePrincipal(this.ctx).userId)
    } catch (error) { forward(error) }
  }

  /**
   * Delete another user after revoking sessions and removing memberships.
   * @param userId - the target user id; self-targeting is rejected.
   */
  @Remote('deleteUser')
  async deleteUser(userId: string): Promise<void> {
    requirePermission(this.ctx, 'users.manage')
    try {
      await requireLocal(this.ctx).deleteUser(userId as UserId, requirePrincipal(this.ctx).userId)
    } catch (error) { forward(error) }
  }

  /**
   * Change the acting user's password and revoke every login session.
   * @param current - the current plaintext password for verification.
   * @param next - the replacement plaintext password, never returned.
   */
  @Remote('changeOwnPassword')
  async changeOwnPassword(current: string, next: string): Promise<void> {
    const principal = requirePrincipal(this.ctx)
    try {
      await requireLocal(this.ctx).changeOwnPassword(current, next, principal.userId)
    } catch (error) { forward(error) }
  }

  /**
   * List every role.
   * @returns built-in and custom role views.
   */
  @Remote('roles')
  roles(): RoleView[] {
    requirePermission(this.ctx, 'users.manage')
    return requireLocal(this.ctx).listRoles()
  }

  /**
   * List every permission accepted by role mutations.
   * @returns the closed permission identifier catalog.
   */
  @Remote('permissions')
  permissions(): string[] {
    requirePermission(this.ctx, 'roles.manage')
    return [...PERMISSIONS]
  }

  /**
   * Create one custom role.
   * @param label - the display label.
   * @param permissions - the complete permission set.
   * @returns the created role view.
   */
  @Remote('createRole')
  async createRole(label: string, permissions: string[]): Promise<RoleView> {
    requirePermission(this.ctx, 'roles.manage')
    try {
      return await requireLocal(this.ctx).createRole(label, permissions)
    } catch (error) { forward(error) }
  }

  /**
   * Update one role's label or permissions.
   * @param roleId - the target role id.
   * @param patch - fields to replace; omitted fields remain unchanged.
   * @returns the updated role view.
   */
  @Remote('updateRole')
  async updateRole(roleId: string, patch: { label?: string; permissions?: string[] }): Promise<RoleView> {
    requirePermission(this.ctx, 'roles.manage')
    const next: { label?: string; permissions?: string[] } = {}
    if (patch.label !== undefined) next.label = patch.label
    if (patch.permissions !== undefined) next.permissions = [...patch.permissions]
    try {
      return await requireLocal(this.ctx).updateRole(roleId as RoleId, next)
    } catch (error) { forward(error) }
  }

  /**
   * Delete one unreferenced custom role.
   * @param roleId - the target role id; built-in roles are rejected.
   */
  @Remote('deleteRole')
  async deleteRole(roleId: string): Promise<void> {
    requirePermission(this.ctx, 'roles.manage')
    try {
      await requireLocal(this.ctx).deleteRole(roleId as RoleId)
    } catch (error) { forward(error) }
  }

  /**
   * List every group for administration.
   * @returns all group views after `group.manage.any` authorization.
   */
  @Remote('allGroups')
  allGroups(): GroupView[] {
    requirePermission(this.ctx, 'group.manage.any')
    return requireLocal(this.ctx).listAllGroups()
  }

  /**
   * Delete one group after administrator authorization.
   * @param groupId - the target group id.
   */
  @Remote('deleteGroup')
  async deleteGroup(groupId: string): Promise<void> {
    requirePermission(this.ctx, 'group.manage.any')
    await requireLocal(this.ctx).deleteGroup(groupId as GroupId)
  }
}

/** A member's own group lifecycle. */
export class GroupsGateway extends TypertRemoteService {
  static inject = ['auth']

  constructor(ctx: Context) {
    super(ctx, 'authGroups')
  }

  /**
   * List groups containing the acting user.
   * @returns the acting user's group views.
   */
  @Remote('myGroups')
  myGroups(): GroupView[] {
    const principal = requirePrincipal(this.ctx)
    return requireLocal(this.ctx).listGroupsOf(principal.userId)
  }

  /**
   * Create one group owned by the acting user.
   * @param name - the non-empty group name.
   * @returns the created group with the owner as its first member.
   */
  @Remote('createGroup')
  async createGroup(name: string): Promise<GroupView> {
    const principal = requirePrincipal(this.ctx)
    requirePermission(this.ctx, 'group.create')
    try {
      return await requireLocal(this.ctx).createGroup(name, principal.userId)
    } catch (error) { forward(error) }
  }

  /**
   * Rename a group managed by its owner or an administrator.
   * @param groupId - the target group id.
   * @param name - the replacement non-empty name.
   * @returns the updated group view.
   */
  @Remote('renameGroup')
  async renameGroup(groupId: string, name: string): Promise<GroupView> {
    const principal = requirePrincipal(this.ctx)
    try {
      return await requireLocal(this.ctx).renameGroup(groupId as GroupId, name, principal)
    } catch (error) { forward(error) }
  }

  /**
   * Add one user to a group managed by the actor.
   * @param groupId - the target group id.
   * @param username - the existing user's login name.
   * @returns the updated group view.
   */
  @Remote('addMember')
  async addMember(groupId: string, username: string): Promise<GroupView> {
    const principal = requirePrincipal(this.ctx)
    const service = requireLocal(this.ctx)
    const userId = service.userIdOf(username)
    if (userId === undefined) throw new AccessError('missing-user', `No user named "${username}".`)
    try {
      return await service.addMember(groupId as GroupId, userId, principal)
    } catch (error) { forward(error) }
  }

  /**
   * Remove one non-owner member from a group managed by the actor.
   * @param groupId - the target group id.
   * @param username - the existing member's login name.
   * @returns the updated group view.
   */
  @Remote('removeMember')
  async removeMember(groupId: string, username: string): Promise<GroupView> {
    const principal = requirePrincipal(this.ctx)
    const service = requireLocal(this.ctx)
    const userId = service.userIdOf(username)
    if (userId === undefined) throw new AccessError('missing-user', `No user named "${username}".`)
    try {
      return await service.removeMember(groupId as GroupId, userId, principal)
    } catch (error) { forward(error) }
  }
}
