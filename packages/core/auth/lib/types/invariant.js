/** Package-owned invariant companion. @module @duiba/dsh-auth/invariant */
const PACKAGE_NAME = '@duiba/dsh-auth';
/** Cordis companion plugin name. */
export const name = 'auth-invariant';
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants'];
/**
 * No runtime invariant: the definition owns no event stream or mutable
 * public relation — principal propagation and policy consultation are
 * request-scoped behavior owned by the mounting provider, whose own
 * companion checks its durable relations.
 */
const install = () => { };
/** Register this package's invariant companion. */
export const apply = (ctx) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install));
/* jscpd:ignore-end */
//# sourceMappingURL=invariant.js.map