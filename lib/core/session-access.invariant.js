//#region lib/types/invariant.js
/** Package-owned invariant companion for the Session-access definition. */
const PACKAGE_NAME = "@deepseek-ai/dsh-session-access";
const name = "session-access-invariant";
const inject = ["invariants"];
/** No runtime invariant: the selected provider owns the authoritative records. */
const install = () => {};
/** Register this package's invariant companion. */
const apply = (ctx) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install));
//#endregion
export { apply, inject, name };
