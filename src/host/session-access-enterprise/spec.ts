// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * The session-access domain declaration: one ownership ledger row per
 * session, keyed by session id. A sidecar account — the session log itself
 * never changes shape for sharing.
 * @module @duiba/dsh-host-session-access-enterprise/src/spec
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

/**
 * One ledger row: who created the session and where it is shared. Ids store
 * as plain strings at the durable boundary; the read-side service brands
 * them where a typed consumer needs it.
 */
export const ownershipRecord = z.discriminatedUnion('visibility', [
  z.object({
    /** The only account allowed to read or mutate this Personal Session. */
    ownerId: z.string(),
    visibility: z.literal('personal-private'),
    createdAt: z.string(),
  }),
  z.object({
    /** The only account allowed to mutate this Session. */
    ownerId: z.string(),
    /** The group supplying this Session's shared visibility scope. */
    groupId: z.string(),
    visibility: z.literal('group-shared'),
    createdAt: z.string(),
  }),
])

/** One stored ownership row. */
export type OwnershipRecord = z.infer<typeof ownershipRecord>

/** One immutable Workspace-to-group assignment. */
export const workspaceAccessRecord = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('personal'),
    ownerId: z.string(),
    assignedAt: z.string(),
  }),
  z.object({
    kind: z.literal('group'),
    groupId: z.string(),
    assignedAt: z.string(),
    assignedBy: z.string(),
  }),
])

/** One stored Workspace-to-group assignment. */
export type WorkspaceAccessRecord = z.infer<typeof workspaceAccessRecord>

/** The session-access domain spec. */
export const sessionAccessDomainSpec = defineDomain({
  name: 'session_access',
  version: 3,
  tables: {
    session_owners: domainTable<string, OwnershipRecord>(ownershipRecord),
    workspace_access: domainTable<string, WorkspaceAccessRecord>(workspaceAccessRecord),
  },
})
