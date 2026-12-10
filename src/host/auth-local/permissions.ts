// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/** Local account roles and their accepted permission identifiers. */

import type { Principal } from '@duiba/dsh-auth'

/** Permissions accepted by the local administration and sharing Providers. */
export const PERMISSIONS = [
  'admin.access',
  'users.manage',
  'roles.manage',
  'group.create',
  'group.manage.any',
  'session.read.shared',
  'session.read.all',
] as const

/** One local permission identifier. */
export type Permission = typeof PERMISSIONS[number]

/** Permission sets seeded for the two built-in local roles. */
export const BUILT_IN_ROLE_PERMISSIONS: Readonly<Record<'admin' | 'member', readonly Permission[]>> = {
  admin: PERMISSIONS,
  member: ['group.create', 'session.read.shared'],
}

/**
 * Decide whether a principal holds one local permission.
 * @param principal - authenticated identity, when present.
 * @param permission - permission to test.
 * @returns whether the permission is present.
 */
export function can(principal: Principal | undefined, permission: Permission): boolean {
  return principal?.permissions.includes(permission) ?? false
}
