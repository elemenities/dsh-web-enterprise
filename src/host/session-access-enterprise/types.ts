// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/** Enterprise sharing projections owned by the local Session-access Provider. */

import type { GroupId } from '@duiba/dsh-auth'

/** One Session's immutable visibility and caller-specific write decision. */
export type SessionShareView = {
  readonly sessionId: string
  readonly ownerId: string
  readonly visibility: 'personal-private'
  readonly writable: boolean
} | {
  readonly sessionId: string
  readonly ownerId: string
  readonly groupId: GroupId
  readonly visibility: 'group-shared'
  readonly writable: boolean
}

/** One visible group-shared Session library row. */
export interface SharedSessionRow {
  readonly sessionId: string
  readonly title: string
  readonly updatedAt: string
  readonly ownerName: string
  readonly groupId: GroupId
  readonly groupName: string
}
