/**
 * Package-owned invariant companion for `@duiba/dsh-web-enterprise`.
 * @module @duiba/dsh-web-enterprise/invariant
 */
const PACKAGE_NAME = '@duiba/dsh-web-enterprise';
/** Cordis companion plugin name. */
export const name = 'web-enterprise-bundle-invariant';
/** Service required before the companion can register. */
export const inject = ['invariants'];
// No runtime invariant: the package is a static patch-list carrier (a YAML
// document of loader rows owned by other packages); it mounts no service,
// emits no events, and owns no mutable relation to check. Each inserted row's
// own package carries that row's invariants.
const install = () => { };
/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install));
/* jscpd:ignore-end */
//# sourceMappingURL=invariant.js.map