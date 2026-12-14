import { LocalAuthService } from "./auth/service.js";
import { LocalAuthDirectoryProvider } from "./auth/directory.js";
import { AuthAdminGateway, GroupsGateway } from "./auth/gateways.js";
import { mountAuthHttp } from "./auth/http.js";
import { AUTH_COOKIE_NAME, buildClearCookie, buildSessionCookie, readCookie } from "./auth/cookie.js";
import { BUILT_IN_ROLE_PERMISSIONS, PERMISSIONS, can } from "./auth/permissions.js";
import { Config } from "./auth/config.js";
import { authDomainSpec } from "./auth/domain.js";
import { hashPassword, verifyPassword } from "./auth/password.js";
import { renderLoginPage } from "./auth/login-page.js";

/**
 * Local-accounts auth provider plugin: mounts the `ctx.auth` service over
 * the auth storage domain, and — once the webserver exists — the transport
 * middleware, the `/api/auth/*` endpoints, and the `/login` page. The
 * enterprise bundle additionally pins the webserver row on the `auth`
 * service so listening cannot precede admission control.
 * @module @duiba/dsh-host-auth-local
 */
// Do not shadow the reflected `name` argument on the group Remotes.
const pluginName = "host-auth-local";

/** The auth domain is the startup prerequisite; the webserver is awaited dynamically below. */
const inject = ["storageDomain"];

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
function apply(ctx, config) {
	const provider = ctx.plugin(LocalAuthService, config);
	ctx.inject(["auth"], (remoteCtx) => {
		remoteCtx.plugin(LocalAuthDirectoryProvider);
		remoteCtx.plugin(AuthAdminGateway);
		remoteCtx.plugin(GroupsGateway);
	});
	ctx.inject(["auth", "webServer"], (httpCtx) => {
		const service = httpCtx.get("auth");
		if (service === undefined || !(service instanceof LocalAuthService))
			throw new Error("host-auth-local: another provider already owns ctx.auth");
		httpCtx.on("webserver/entry-url", (baseUrl, entries) => {
			entries.push({ label: "dsh web", url: new URL("/login", baseUrl).href, open: true });
		});
		return mountAuthHttp(httpCtx, service);
	});
	return Promise.resolve(provider).then(() => {});
}

export {
	AUTH_COOKIE_NAME,
	AuthAdminGateway,
	BUILT_IN_ROLE_PERMISSIONS,
	Config,
	GroupsGateway,
	LocalAuthDirectoryProvider,
	LocalAuthService,
	PERMISSIONS,
	apply,
	authDomainSpec,
	buildClearCookie,
	buildSessionCookie,
	can,
	hashPassword,
	inject,
	pluginName as name,
	readCookie,
	renderLoginPage,
	verifyPassword,
};
