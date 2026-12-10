// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * Public identity vocabulary of the auth capability: branded ids and the
 * `Principal` a request carries. Types only — no runtime code — so both the
 * browser bundles and host services can depend on this subpath.
 * @module @duiba/dsh-auth/src/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'

/** Identifies one user record (a generated uuid). */
export type UserId = Branded<'AuthUserId'>

/** Identifies one role record (a generated uuid, or a built-in role key). */
export type RoleId = Branded<'AuthRoleId'>

/** Identifies one authorization group. */
export type GroupId = Branded<'AuthGroupId'>

/**
 * The authenticated identity of one in-flight request. Produced by the auth
 * provider at the transport fence and read through `ctx.auth.currentPrincipal()`;
 * `permissions` is the union over `roles`, materialized at login (or session
 * refresh) time by the provider.
 */
export interface Principal {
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

/** Wire shape of one session-cookie token check (used by the login page flow). */
export interface SessionInfo {
  /** Whether the request carried a valid, unexpired session cookie. */
  readonly authenticated: boolean
  /** The principal, present only when authenticated. */
  readonly principal?: Principal
}

/** One user exposed by an authentication directory. */
export interface AuthDirectoryUser {
  /** Stable user record id. */
  readonly userId: UserId
  /** Name shown in browser surfaces; absent when the directory records none. */
  readonly displayName?: string
}

/** One group exposed by an authentication directory. */
export interface AuthDirectoryGroup {
  /** Stable group record id. */
  readonly groupId: GroupId
  /** Human-facing group name. */
  readonly name: string
  /** User that owns membership administration. */
  readonly ownerId: UserId
}
