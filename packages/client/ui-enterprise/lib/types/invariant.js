/** Package-owned invariant companion. @module @duiba/dsh-client-ui-enterprise/invariant */
const PACKAGE_NAME = '@duiba/dsh-client-ui-enterprise';
/** Cordis companion plugin name. */
export const name = 'client-ui-enterprise-invariant';
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants'];
/**
 * No runtime invariant: the plugin owns transient identity and dialog state
 * only; Host auth and session-access companions cover durable relations.
 */
const install = () => { };
/** Register this package's invariant companion. */
export const apply = (ctx) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install));
/* jscpd:ignore-end */
//# sourceMappingURL=invariant.js.map