/**
 * Local-accounts auth provider plugin: mounts the `ctx.auth` service over
 * the auth storage domain, and — once the webserver exists — the transport
 * middleware, the `/api/auth/*` endpoints, and the `/login` page. The
 * enterprise bundle additionally pins the webserver row on the `auth`
 * service so listening cannot precede admission control.
 * @module @duiba/dsh-host-auth-local
 */
import { LocalAuthService } from "./service.js";
import { LocalAuthDirectoryProvider } from "./directory.js";
import { AuthAdminGateway, GroupsGateway } from "./remote.js";
import { mountAuthHttp } from "./http.js";
export { LocalAuthService } from "./service.js";
export { LocalAuthDirectoryProvider } from "./directory.js";
export { AuthAdminGateway, GroupsGateway } from "./remote.js";
export { AUTH_COOKIE_NAME, buildClearCookie, buildSessionCookie, readCookie } from "./cookie.js";
export { hashPassword, verifyPassword } from "./password.js";
export { renderLoginPage } from "./login-page.js";
export { PERMISSIONS, BUILT_IN_ROLE_PERMISSIONS, can } from "./permissions.js";
export { authDomainSpec } from "./spec.js";
export const name = 'host-auth-local';
/** The auth domain is the startup prerequisite; the webserver is awaited dynamically below. */
export const inject = ['storageDomain'];
// The schema value and its Config interface share one name; the value export
// carries both across the module boundary.
export { Config } from "./config.js";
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
export function apply(ctx, config) {
    const provider = ctx.plugin(LocalAuthService, config);
    ctx.inject(['auth'], (remoteCtx) => {
        void remoteCtx.plugin(LocalAuthDirectoryProvider);
        void remoteCtx.plugin(AuthAdminGateway);
        void remoteCtx.plugin(GroupsGateway);
    });
    ctx.inject(['auth', 'webServer'], (httpCtx) => {
        const service = httpCtx.get('auth');
        if (service === undefined || !(service instanceof LocalAuthService)) {
            throw new Error('host-auth-local: another provider already owns ctx.auth');
        }
        return mountAuthHttp(httpCtx, service);
    });
    return Promise.resolve(provider).then(() => { });
}
//# sourceMappingURL=index.js.map