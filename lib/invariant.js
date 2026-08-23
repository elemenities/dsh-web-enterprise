//#region lib/types/invariant.js
/**
* Package-owned invariant companion for `@duiba/dsh-web-enterprise`.
* @module @duiba/dsh-web-enterprise/invariant
*/
const PACKAGE_NAME = "@duiba/dsh-web-enterprise";
/** Cordis companion plugin name. */
const name = "web-enterprise-bundle-invariant";
/** Service required before the companion can register. */
const inject = ["invariants"];
const install = () => {};
/**
* Register this package's invariant companion.
* @param ctx - Cordis context carrying the invariant service.
* @returns the installed registration's disposer after setup succeeds.
*/
const apply = (ctx) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install));
//#endregion
export { apply, inject, name };
