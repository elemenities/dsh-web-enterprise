/** Local account roles and their accepted permission identifiers. */
import type { Principal } from '@duiba/dsh-auth';
/** Permissions accepted by the local administration and sharing Providers. */
export declare const PERMISSIONS: readonly ["admin.access", "users.manage", "roles.manage", "group.create", "group.manage.any", "session.read.shared", "session.read.all"];
/** One local permission identifier. */
export type Permission = typeof PERMISSIONS[number];
/** Permission sets seeded for the two built-in local roles. */
export declare const BUILT_IN_ROLE_PERMISSIONS: Readonly<Record<'admin' | 'member', readonly Permission[]>>;
/**
 * Decide whether a principal holds one local permission.
 * @param principal - authenticated identity, when present.
 * @param permission - permission to test.
 * @returns whether the permission is present.
 */
export declare function can(principal: Principal | undefined, permission: Permission): boolean;
//# sourceMappingURL=permissions.d.ts.map