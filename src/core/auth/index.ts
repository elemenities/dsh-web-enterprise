// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * The auth capability Service Definition: the `ctx.auth` contract a provider
 * implements (login/session/token resolution), request-scoped principal
 * reads, the optional identity-directory contract, and the composable RPC
 * authorization seam the `/api` carrier consults. Host-side only — client
 * code depends on `./types` instead.
 * @module @duiba/dsh-auth
 */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { currentPrincipal, withPrincipal } from './scope.ts'
import type { AuthDirectoryGroup, AuthDirectoryUser, Principal, UserId } from './types.ts'

export type {
  AuthDirectoryGroup, AuthDirectoryUser, UserId, RoleId, GroupId, Principal, SessionInfo,
} from './types.ts'
export { currentPrincipal, withPrincipal } from './scope.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    auth: AuthService
    authDirectory: AuthDirectoryService
  }
}

/** One authorization denial: a stable code plus a human-readable reason. */
export interface RpcRejection {
  /** Stable machine-readable denial code. */
  readonly code: string
  /** Human-readable explanation carried to the caller. */
  readonly message: string
}

/**
 * One RPC authorization policy. Consulted on every `/api` method call with
 * the resolved principal; returning a rejection denies the call, returning
 * `undefined` abstains. Policies run in registration order and the first
 * rejection wins.
 */
export type RpcAuthPolicy = (
  endpoint: string,
  payload: unknown,
  principal: Principal | undefined,
) => RpcRejection | undefined | Promise<RpcRejection | undefined>

/**
 * The auth service contract. The definition implements everything derivable
 * from the request scope (principal reads, policy registration, `authorizeRpc`
 * consultation); the provider owns credential verification and login-session
 * storage through {@link resolveToken}.
 */
export abstract class AuthService extends Service {
  constructor(ctx: Context, name = 'auth') {
    super(ctx, name)
  }

  /**
   * The authenticated identity of the current request.
   * @returns the principal, or `undefined` when the request is unauthenticated.
   */
  currentPrincipal(): Principal | undefined {
    return currentPrincipal()
  }

  /**
   * Run a body as one principal — the transport middleware's entry point and
   * the test-injection path.
   * @param principal - the identity to establish.
   * @param fn - the body to run under it.
   * @returns whatever `fn` returns.
   */
  withPrincipal<T>(principal: Principal, fn: () => T): T {
    return withPrincipal(principal, fn)
  }

  /**
   * Resolve a session-cookie token into its principal. Called once per
   * request by the transport middleware, before the request enters the
   * principal scope.
   * @param token - the raw cookie token value.
   * @returns the principal, or `undefined` for an unknown, expired, or
   *   revoked token (fail closed).
   */
  abstract resolveToken(token: string): Promise<Principal | undefined>

  private readonly policies: RpcAuthPolicy[] = []

  /**
   * Register one RPC authorization policy. The disposer unregisters it.
   * @param policy - the policy body.
   * @returns the disposer removing the policy.
   */
  registerPolicy(policy: RpcAuthPolicy): () => void {
    this.policies.push(policy)
    return () => {
      const at = this.policies.indexOf(policy)
      if (at !== -1) this.policies.splice(at, 1)
    }
  }

  /**
   * Consult every registered policy for one `/api` call.
   * @param endpoint - the RPC method name (e.g. `sessions.prompt`).
   * @param payload - the decoded request payload.
   * @returns the first rejection, or `undefined` when every policy abstains.
   */
  async authorizeRpc(endpoint: string, payload: unknown): Promise<RpcRejection | undefined> {
    const principal = this.currentPrincipal()
    for (const policy of [...this.policies]) {
      const rejection = await policy(endpoint, payload, principal)
      if (rejection !== undefined) return rejection
    }
    return undefined
  }
}

/** Provider-neutral user and group directory consumed by access policies. */
export abstract class AuthDirectoryService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'authDirectory')
  }

  /**
   * List users known to the provider.
   * @returns stable user identifiers.
   */
  abstract listUsers(): readonly AuthDirectoryUser[]

  /**
   * List groups containing one user.
   * @param userId - user whose memberships are requested.
   * @returns groups containing the user.
   */
  abstract listGroupsOf(userId: UserId): readonly AuthDirectoryGroup[]

  /**
   * List every group visible to an administrative policy.
   * @returns all provider-owned groups.
   */
  abstract listAllGroups(): readonly AuthDirectoryGroup[]
}

export default AuthService
