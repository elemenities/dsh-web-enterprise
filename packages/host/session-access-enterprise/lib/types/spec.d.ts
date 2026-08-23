/**
 * The session-access domain declaration: one ownership ledger row per
 * session, keyed by session id. A sidecar account — the session log itself
 * never changes shape for sharing.
 * @module @duiba/dsh-host-session-access-enterprise/src/spec
 */
import { z } from 'zod';
/**
 * One ledger row: who created the session and where it is shared. Ids store
 * as plain strings at the durable boundary; the read-side service brands
 * them where a typed consumer needs it.
 */
export declare const ownershipRecord: z.ZodDiscriminatedUnion<[z.ZodObject<{
    ownerId: z.ZodString;
    visibility: z.ZodLiteral<"personal-private">;
    createdAt: z.ZodString;
}, z.core.$strip>, z.ZodObject<{
    ownerId: z.ZodString;
    groupId: z.ZodString;
    visibility: z.ZodLiteral<"group-shared">;
    createdAt: z.ZodString;
}, z.core.$strip>], "visibility">;
/** One stored ownership row. */
export type OwnershipRecord = z.infer<typeof ownershipRecord>;
/** One immutable Workspace-to-group assignment. */
export declare const workspaceAccessRecord: z.ZodDiscriminatedUnion<[z.ZodObject<{
    kind: z.ZodLiteral<"personal">;
    ownerId: z.ZodString;
    assignedAt: z.ZodString;
}, z.core.$strip>, z.ZodObject<{
    kind: z.ZodLiteral<"group">;
    groupId: z.ZodString;
    assignedAt: z.ZodString;
    assignedBy: z.ZodString;
}, z.core.$strip>], "kind">;
/** One stored Workspace-to-group assignment. */
export type WorkspaceAccessRecord = z.infer<typeof workspaceAccessRecord>;
/** The session-access domain spec. */
export declare const sessionAccessDomainSpec: {
    name: string;
    version: number;
    tables: {
        session_owners: import("@deepseek-ai/dsh-storage-domain").DomainTableSpec<string, {
            ownerId: string;
            visibility: "personal-private";
            createdAt: string;
        } | {
            ownerId: string;
            groupId: string;
            visibility: "group-shared";
            createdAt: string;
        }>;
        workspace_access: import("@deepseek-ai/dsh-storage-domain").DomainTableSpec<string, {
            kind: "personal";
            ownerId: string;
            assignedAt: string;
        } | {
            kind: "group";
            groupId: string;
            assignedAt: string;
            assignedBy: string;
        }>;
    };
};
//# sourceMappingURL=spec.d.ts.map