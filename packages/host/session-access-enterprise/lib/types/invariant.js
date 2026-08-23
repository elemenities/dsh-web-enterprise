/** Package-owned invariant companion. @module @duiba/dsh-host-session-access-enterprise/invariant */
const PACKAGE_NAME = '@duiba/dsh-host-session-access-enterprise';
/** Cordis companion plugin name. */
export const name = 'host-session-access-enterprise-invariant';
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants'];
/**
 * No runtime invariant: the domain's durable writes own visibility, which is
 * decided per request against the ledger, and the storage-domain layer
 * already asserts record-shape consistency at its durable boundary.
 */
const install = () => { };
/** Register this package's invariant companion. */
export const apply = (ctx) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install));
/* jscpd:ignore-end */
//# sourceMappingURL=invariant.js.map