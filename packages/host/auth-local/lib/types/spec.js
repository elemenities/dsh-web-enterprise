/** Durable records owned by the local authentication Provider. */
import { z } from 'zod';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
const userId = z.string().transform(value => value);
const roleId = z.string().transform(value => value);
/** One stored local user. */
export const userRecord = z.object({
    username: z.string().min(1),
    displayName: z.string(),
    passwordHash: z.string(),
    roles: z.array(roleId),
    disabled: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
});
/** One stored local role. */
export const roleRecord = z.object({
    label: z.string().min(1),
    permissions: z.array(z.string()),
    builtIn: z.boolean(),
});
/** One stored local group. */
export const groupRecord = z.object({
    name: z.string().min(1),
    ownerId: userId,
    memberIds: z.array(userId),
    createdAt: z.string(),
    updatedAt: z.string(),
});
/** One login session keyed by the digest of its bearer token. */
export const authSessionRecord = z.object({
    userId,
    createdAt: z.string(),
    lastSeenAt: z.string(),
    expiresAt: z.string(),
    userAgent: z.string().optional(),
});
/** Local users, roles, groups, and login sessions. */
export const authDomainSpec = defineDomain({
    name: 'auth',
    version: 1,
    global: {
        schema: z.object({ seeded: z.boolean() }),
        initial: { seeded: false },
    },
    tables: {
        users: domainTable(userRecord),
        roles: domainTable(roleRecord),
        groups: domainTable(groupRecord),
        login_sessions: domainTable(authSessionRecord),
    },
});
//# sourceMappingURL=spec.js.map