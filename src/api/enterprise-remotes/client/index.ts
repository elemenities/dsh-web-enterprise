// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/** Browser assembly of the Remote namespaces supplied by the Enterprise providers. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import authRemote from '@duiba/dsh-host-auth-local/remote'
import sessionAccessRemote from '@duiba/dsh-host-session-access-enterprise/remote'

export type {} from '@duiba/dsh-host-auth-local/remote'
export type {} from '@duiba/dsh-host-session-access-enterprise/remote'
export type { Principal } from '@duiba/dsh-auth/types'
export type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
export type { AdminUserView, GroupView, RoleView } from '@duiba/dsh-host-auth-local/types'
export type { SharedSessionRow } from '@duiba/dsh-host-session-access-enterprise/types'

/** Required service: the Client Remote contribution mount. */
export const inject = ['remote']

/**
 * Mount the Remote namespaces selected by the Enterprise bundle.
 * @param ctx - Client Cordis root carrying the Remote service.
 * @returns disposer after both generated contributions are mounted.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposers: Array<() => Promise<void>> = []
  try {
    disposers.push(await ctx.remote.$mount(authRemote))
    disposers.push(await ctx.remote.$mount(sessionAccessRemote))
  } catch (error) {
    for (const dispose of disposers.reverse()) await dispose()
    throw error
  }
  return async () => {
    for (const dispose of disposers.reverse()) await dispose()
  }
}
