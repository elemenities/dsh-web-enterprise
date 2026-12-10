// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * The enterprise caller identity as the Harness principal vocabulary names it.
 *
 * Every Remote call an authenticated browser makes speaks for a Peer whose
 * `principal` is this value, so the Gateway's access decision, the
 * `enterprise` remote-access policy, and the Session ledger all name the
 * caller the same way. The auth provider mints it from the account record at
 * login and at every token resolution; nothing else constructs it.
 *
 * @module @duiba/dsh-auth/src/principal
 */

import type { Principal } from '@deepseek-ai/dsh-typert-protocol'
import type { RoleId, UserId } from './types.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** One signed-in enterprise account on this Host. */
    enterprise: EnterprisePrincipal
  }
}

/**
 * The authenticated identity of one in-flight request, as the Harness
 * principal vocabulary carries it.
 */
export interface EnterprisePrincipal {
  /** Discriminant the Gateway and the access policy read. */
  readonly kind: 'enterprise'
  /** Stable user record id. */
  readonly userId: UserId
  /** Unique login name. */
  readonly username: string
  /** Human-facing display name. */
  readonly displayName: string
  /** Assigned role ids. */
  readonly roles: readonly RoleId[]
  /** Union of permission strings over the assigned roles. */
  readonly permissions: readonly string[]
}

/**
 * The enterprise caller one principal names, when it names one.
 * @param principal - caller identity a Peer or a Remote invocation carries.
 * @returns the enterprise principal, or `undefined` for the owner.
 */
export function enterpriseOf(principal: Principal | undefined): EnterprisePrincipal | undefined {
  return principal?.kind === 'enterprise' ? principal : undefined
}

// DOCUMENTATION ONLY — lib/ is the source of truth.
// The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
//
// Runtime note: the committed runtime (dsh 0.2.2-rc.5) dispatches Remote calls
// through the slash-form `typertGateway` seam, whose gateway skips
// `remoteAccess` for owner peers and delivers waterfalls only to `answers`
// (owner) clients. The host carrier therefore mints per-request peers as
// `{ kind: "owner", ...enterprisePrincipal }` rather than `{ kind: "enterprise" }`.
// The `EnterprisePrincipal` shape below remains the documentation of the
// enterprise identity vocabulary; the runtime uses the owner kind with the
// enterprise fields spread in.
