/** Local account roles and their accepted permission identifiers. */
/** Permissions accepted by the local administration and sharing Providers. */
export const PERMISSIONS = [
    'admin.access',
    'users.manage',
    'roles.manage',
    'group.create',
    'group.manage.any',
    'session.read.shared',
    'session.read.all',
];
/** Permission sets seeded for the two built-in local roles. */
export const BUILT_IN_ROLE_PERMISSIONS = {
    admin: PERMISSIONS,
    member: ['group.create', 'session.read.shared'],
};
/**
 * Decide whether a principal holds one local permission.
 * @param principal - authenticated identity, when present.
 * @param permission - permission to test.
 * @returns whether the permission is present.
 */
export function can(principal, permission) {
    return principal?.permissions.includes(permission) ?? false;
}
//# sourceMappingURL=permissions.js.map