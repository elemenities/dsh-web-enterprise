//#region lib/types/invariant.js
/** Package-owned invariant companion. @module @deepseek-ai/dsh-auth/invariant */
const PACKAGE_NAME = "@deepseek-ai/dsh-auth";
/** Cordis companion plugin name. */
const name = "auth-invariant";
/** Service required before the companion can reserve package ownership. */
const inject = ["invariants"];
/**
* No runtime invariant: the definition owns no event stream or mutable
* public relation — principal propagation and policy consultation are
* request-scoped behavior owned by the mounting provider, whose own
* companion checks its durable relations.
*/
const install = () => {};
/** Register this package's invariant companion. */
const apply = (ctx) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install));
//#endregion
export { apply, inject, name };
