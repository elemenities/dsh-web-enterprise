/** Package-owned invariant companion. @module @duiba/dsh-host-auth-local/invariant */
const PACKAGE_NAME = '@duiba/dsh-host-auth-local';
/** Cordis companion plugin name. */
export const name = 'host-auth-local-invariant';
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants'];
/**
 * No runtime invariant: the auth domain's durable writes own admission
 * and login flows are request-scoped, and the storage-domain layer already
 * asserts record-shape consistency at its durable boundary.
 */
const install = () => { };
/** Register this package's invariant companion. */
export const apply = (ctx) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install));
/* jscpd:ignore-end */
//# sourceMappingURL=invariant.js.map