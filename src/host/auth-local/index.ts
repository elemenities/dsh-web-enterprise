// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * Local-accounts auth provider plugin: mounts the `ctx.auth` service over
 * the auth storage domain, and — once the webserver exists — the transport
 * middleware, the `/api/auth/*` endpoints, and the `/login` page. The
 * enterprise bundle additionally pins the webserver row on the `auth`
 * service so listening cannot precede admission control.
 * @module @duiba/dsh-host-auth-local
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Config } from './config.ts'
import { LocalAuthService } from './service.ts'
import { LocalAuthDirectoryProvider } from './directory.ts'
import { AuthAdminGateway, GroupsGateway } from './remote.ts'
import { mountAuthHttp } from './http.ts'

export { LocalAuthService } from './service.ts'
export { LocalAuthDirectoryProvider } from './directory.ts'
export type { LoginOutcome } from './service.ts'
export { AuthAdminGateway, GroupsGateway } from './remote.ts'
export { AUTH_COOKIE_NAME, buildClearCookie, buildSessionCookie, readCookie } from './cookie.ts'
export { hashPassword, verifyPassword } from './password.ts'
export { renderLoginPage } from './login-page.ts'
export { PERMISSIONS, BUILT_IN_ROLE_PERMISSIONS, can } from './permissions.ts'
export type { Permission } from './permissions.ts'
export { authDomainSpec } from './spec.ts'
export type { AuthSessionRecord, GroupRecord, RoleRecord, UserRecord } from './spec.ts'

export const name = 'host-auth-local'

/** The auth domain is the startup prerequisite; the webserver is awaited dynamically below. */
export const inject = ['storageDomain']

// The schema value and its Config interface share one name; the value export
// carries both across the module boundary.
export { Config } from './config.ts'

/**
 * Mount the provider, then the HTTP surface once both `auth` and `webServer`
 * services exist. The entry itself settles only after the provider fiber
 * does, so a boot that reports the tree active implies `ctx.auth` exists —
 * the webserver row pinned on `auth` then activates without a race. Mounting
 * the HTTP surface as a nested inject (rather than a static one) still avoids
 * a load deadlock: this plugin must not symmetrically wait on `webServer`
 * before providing `auth`.
 * @param ctx - the host plugin context.
 * @param config - validated plugin config.
 * @returns resolution after the provider fiber settled.
 */
export function apply(ctx: Context, config: Config): Promise<void> {
  const provider = ctx.plugin(LocalAuthService, config)
  ctx.inject(['auth'], (remoteCtx) => {
    void remoteCtx.plugin(LocalAuthDirectoryProvider)
    void remoteCtx.plugin(AuthAdminGateway)
    void remoteCtx.plugin(GroupsGateway)
  })
  ctx.inject(['auth', 'webServer'], (httpCtx) => {
    const service = httpCtx.get('auth') as LocalAuthService | undefined
    if (service === undefined || !(service instanceof LocalAuthService)) {
      throw new Error('host-auth-local: another provider already owns ctx.auth')
    }
    return mountAuthHttp(httpCtx, service)
  })
  return Promise.resolve(provider).then(() => {})
}
