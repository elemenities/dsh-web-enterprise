/** Package-owned invariant companion for the Session-access definition. */
const PACKAGE_NAME = '@duiba/dsh-session-access';
export const name = 'session-access-invariant';
export const inject = ['invariants'];
/** No runtime invariant: the selected provider owns the authoritative records. */
const install = () => { };
/** Register this package's invariant companion. */
export const apply = (ctx) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install));
/* jscpd:ignore-end */
//# sourceMappingURL=invariant.js.map