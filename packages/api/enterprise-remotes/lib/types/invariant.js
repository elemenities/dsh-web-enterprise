/** Package-owned invariant companion for the Enterprise Remote assembly. */
const PACKAGE_NAME = '@duiba/dsh-api-enterprise-remotes';
/** Cordis companion plugin name. */
export const name = 'api-enterprise-remotes-invariant';
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants'];
/** No runtime invariant: Typert owns the generated namespace registrations. */
const install = () => { };
/** Register this package's invariant companion. */
export const apply = (ctx) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install));
/* jscpd:ignore-end */
//# sourceMappingURL=invariant.js.map