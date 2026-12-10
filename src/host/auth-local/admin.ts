// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * The typed administration failure. Wire views and failure codes live in
 * `./types.ts` (client-safe); this module carries the runtime error class.
 * @module @duiba/dsh-host-auth-local/src/admin
 */

import type { AdminErrorCode } from './types.ts'

/** A typed administration failure with a stable wire code. */
export class AdminError extends Error {
  constructor(readonly code: AdminErrorCode, message: string) {
    super(message)
    this.name = 'AdminError'
  }
}
