import { Service } from "@deepseek-ai/cordis";
import { AsyncLocalStorage } from "node:async_hooks";
//#region lib/types/scope.js
/**
* Request-scoped principal propagation. The auth provider's transport
* middleware resolves the session cookie into a Principal and runs the rest
* of the request inside {@link withPrincipal}; host services read it through
* `ctx.auth.currentPrincipal()`. Same-process tests inject a principal
* explicitly instead of forging cookies.
*
* An AsyncLocalStorage rather than a threaded parameter: the identity is an
* environment fact of the whole request (the same shape as the harness's
* initiator scope), and threading it through the RPC dispatch chain would
* touch Connection, Gateway, and every Remote signature for no behavioral
* gain. The read surface stays one method with a fixed `undefined`-means-
* unauthenticated contract.
* @module @deepseek-ai/dsh-auth/src/scope
*/
const authScope = new AsyncLocalStorage();
/**
* The principal of the current request, when authenticated.
* @returns the principal, or `undefined` outside an authenticated request.
*/
function currentPrincipal() {
	return authScope.getStore();
}
/**
* Run `fn` as one authenticated principal. The transport middleware's entry
* point and the test-injection path; a reentrant call shadows the outer
* principal for `fn`'s duration only.
* @param principal - the identity to establish.
* @param fn - the body to run under it.
* @returns whatever `fn` returns.
*/
function withPrincipal(principal, fn) {
	return authScope.run(principal, fn);
}
//#endregion
//#region lib/types/index.js
/**
* The auth capability Service Definition: the `ctx.auth` contract a provider
* implements (login/session/token resolution), request-scoped principal
* reads, the optional identity-directory contract, and the composable RPC
* authorization seam the `/api` carrier consults. Host-side only — client
* code depends on `./types` instead.
* @module @deepseek-ai/dsh-auth
*/
/**
* The auth service contract. The definition implements everything derivable
* from the request scope (principal reads, policy registration, `authorizeRpc`
* consultation); the provider owns credential verification and login-session
* storage through {@link resolveToken}.
*/
var AuthService = class extends Service {
	constructor(ctx, name = "auth") {
		super(ctx, name);
	}
	/**
	* The authenticated identity of the current request.
	* @returns the principal, or `undefined` when the request is unauthenticated.
	*/
	currentPrincipal() {
		return currentPrincipal();
	}
	/**
	* Run a body as one principal — the transport middleware's entry point and
	* the test-injection path.
	* @param principal - the identity to establish.
	* @param fn - the body to run under it.
	* @returns whatever `fn` returns.
	*/
	withPrincipal(principal, fn) {
		return withPrincipal(principal, fn);
	}
	policies = [];
	/**
	* Register one RPC authorization policy. The disposer unregisters it.
	* @param policy - the policy body.
	* @returns the disposer removing the policy.
	*/
	registerPolicy(policy) {
		this.policies.push(policy);
		return () => {
			const at = this.policies.indexOf(policy);
			if (at !== -1) this.policies.splice(at, 1);
		};
	}
	/**
	* Consult every registered policy for one `/api` call.
	* @param endpoint - the RPC method name (e.g. `sessions.prompt`).
	* @param payload - the decoded request payload.
	* @returns the first rejection, or `undefined` when every policy abstains.
	*/
	async authorizeRpc(endpoint, payload) {
		const principal = this.currentPrincipal();
		for (const policy of [...this.policies]) {
			const rejection = await policy(endpoint, payload, principal);
			if (rejection !== void 0) return rejection;
		}
	}
};
/** Provider-neutral user and group directory consumed by access policies. */
var AuthDirectoryService = class extends Service {
	constructor(ctx) {
		super(ctx, "authDirectory");
	}
};
//#endregion
export { AuthDirectoryService, AuthService, AuthService as default, currentPrincipal, withPrincipal };
