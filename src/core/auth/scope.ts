// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * Request-scoped principal propagation. The auth provider's transport
 * middleware resolves the session cookie into a Principal and runs the rest
 * of the request inside {@link withPrincipal}; host services read it through
 * `ctx.auth.currentPrincipal()`. Same-process tests inject a principal
 * explicitly instead of forging cookies.
 *
 * An AsyncLocalStorage rather than a threaded parameter: the identity is an
 * environment fact of the whole request (the same shape as the harness's
 * initiator scope), and threading it through the RPC dispatch chain would
 * touch Connection, Gateway, and every Remote signature for no behavioral
 * gain. The read surface stays one method with a fixed `undefined`-means-
 * unauthenticated contract.
 * @module @duiba/dsh-auth/src/scope
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import type { Principal } from './types.ts'

const authScope = new AsyncLocalStorage<Principal>()

/**
 * The principal of the current request, when authenticated.
 * @returns the principal, or `undefined` outside an authenticated request.
 */
export function currentPrincipal(): Principal | undefined {
  return authScope.getStore()
}

/**
 * Run `fn` as one authenticated principal. The transport middleware's entry
 * point and the test-injection path; a reentrant call shadows the outer
 * principal for `fn`'s duration only.
 * @param principal - the identity to establish.
 * @param fn - the body to run under it.
 * @returns whatever `fn` returns.
 */
export function withPrincipal<T>(principal: Principal, fn: () => T): T {
  return authScope.run(principal, fn)
}
