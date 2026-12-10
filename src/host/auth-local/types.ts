// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * Client-safe wire types of the auth administration surfaces: the views the
 * Remote gateways return (never a password hash) and the stable failure
 * codes. Types only — no runtime code — so browser bundles can depend on
 * this subpath.
 * @module @duiba/dsh-host-auth-local/src/types
 */

import type { GroupId, RoleId, UserId } from '@duiba/dsh-auth'

/** One user as management surfaces see it: never a password hash. */
export interface AdminUserView {
  readonly userId: UserId
  readonly username: string
  readonly displayName: string
  readonly roles: readonly RoleId[]
  readonly disabled: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

/** One role as management surfaces see it. */
export interface RoleView {
  readonly roleId: RoleId
  readonly label: string
  readonly permissions: readonly string[]
  readonly builtIn: boolean
}

/** One group as surfaces see it. */
export interface GroupView {
  readonly groupId: GroupId
  readonly name: string
  readonly ownerId: UserId
  readonly memberIds: readonly UserId[]
  readonly createdAt: string
  readonly updatedAt: string
}

/** Stable failure codes for administration operations. */
export type AdminErrorCode =
  | 'invalid-credentials'
  | 'username-exists'
  | 'missing-user'
  | 'missing-role'
  | 'missing-group'
  | 'weak-password'
  | 'last-admin'
  | 'self-target'
  | 'builtin-role'
  | 'role-in-use'
  | 'owner-member'
  | 'not-group-owner'
  | 'empty-name'
  | 'invalid-permissions'
  | 'single-admin'
