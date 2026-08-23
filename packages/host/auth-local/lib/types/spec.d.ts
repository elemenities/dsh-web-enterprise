/** Durable records owned by the local authentication Provider. */
import { z } from 'zod';
import type { GroupId, RoleId, UserId } from '@duiba/dsh-auth';
/** One stored local user. */
export declare const userRecord: z.ZodObject<{
    username: z.ZodString;
    displayName: z.ZodString;
    passwordHash: z.ZodString;
    roles: z.ZodArray<z.ZodPipe<z.ZodString, z.ZodTransform<RoleId, string>>>;
    disabled: z.ZodBoolean;
    createdAt: z.ZodString;
    updatedAt: z.ZodString;
}, z.core.$strip>;
/** One stored local user. */
export type UserRecord = z.infer<typeof userRecord>;
/** One stored local role. */
export declare const roleRecord: z.ZodObject<{
    label: z.ZodString;
    permissions: z.ZodArray<z.ZodString>;
    builtIn: z.ZodBoolean;
}, z.core.$strip>;
/** One stored local role. */
export type RoleRecord = z.infer<typeof roleRecord>;
/** One stored local group. */
export declare const groupRecord: z.ZodObject<{
    name: z.ZodString;
    ownerId: z.ZodPipe<z.ZodString, z.ZodTransform<UserId, string>>;
    memberIds: z.ZodArray<z.ZodPipe<z.ZodString, z.ZodTransform<UserId, string>>>;
    createdAt: z.ZodString;
    updatedAt: z.ZodString;
}, z.core.$strip>;
/** One stored local group. */
export type GroupRecord = z.infer<typeof groupRecord>;
/** One login session keyed by the digest of its bearer token. */
export declare const authSessionRecord: z.ZodObject<{
    userId: z.ZodPipe<z.ZodString, z.ZodTransform<UserId, string>>;
    createdAt: z.ZodString;
    lastSeenAt: z.ZodString;
    expiresAt: z.ZodString;
    userAgent: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
/** One stored login session. */
export type AuthSessionRecord = z.infer<typeof authSessionRecord>;
/** Local users, roles, groups, and login sessions. */
export declare const authDomainSpec: {
    name: string;
    version: number;
    global: {
        schema: z.ZodObject<{
            seeded: z.ZodBoolean;
        }, z.core.$strip>;
        initial: {
            seeded: boolean;
        };
    };
    tables: {
        users: import("@deepseek-ai/dsh-storage-domain").DomainTableSpec<UserId, {
            username: string;
            displayName: string;
            passwordHash: string;
            roles: RoleId[];
            disabled: boolean;
            createdAt: string;
            updatedAt: string;
        }>;
        roles: import("@deepseek-ai/dsh-storage-domain").DomainTableSpec<RoleId, {
            label: string;
            permissions: string[];
            builtIn: boolean;
        }>;
        groups: import("@deepseek-ai/dsh-storage-domain").DomainTableSpec<GroupId, {
            name: string;
            ownerId: UserId;
            memberIds: UserId[];
            createdAt: string;
            updatedAt: string;
        }>;
        login_sessions: import("@deepseek-ai/dsh-storage-domain").DomainTableSpec<string, {
            userId: UserId;
            createdAt: string;
            lastSeenAt: string;
            expiresAt: string;
            userAgent?: string | undefined;
        }>;
    };
};
//# sourceMappingURL=spec.d.ts.map