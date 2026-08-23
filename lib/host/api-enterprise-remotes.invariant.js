//#region lib/types/invariant.js
/** Package-owned invariant companion for the Enterprise Remote assembly. */
const PACKAGE_NAME = "@duiba/dsh-api-enterprise-remotes";
/** Cordis companion plugin name. */
const name = "api-enterprise-remotes-invariant";
/** Service required before the companion can reserve package ownership. */
const inject = ["invariants"];
/** No runtime invariant: Typert owns the generated namespace registrations. */
const install = () => {};
/** Register this package's invariant companion. */
const apply = (ctx) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install));
//#endregion
export { apply, inject, name };
