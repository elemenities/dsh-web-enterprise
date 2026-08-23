/**
 * The auth capability Service Definition: the `ctx.auth` contract a provider
 * implements (login/session/token resolution), request-scoped principal
 * reads, the optional identity-directory contract, and the composable RPC
 * authorization seam the `/api` carrier consults. Host-side only — client
 * code depends on `./types` instead.
 * @module @duiba/dsh-auth
 */
import { Service } from '@deepseek-ai/cordis';
import { currentPrincipal, withPrincipal } from "./scope.js";
export { currentPrincipal, withPrincipal } from "./scope.js";
/**
 * The auth service contract. The definition implements everything derivable
 * from the request scope (principal reads, policy registration, `authorizeRpc`
 * consultation); the provider owns credential verification and login-session
 * storage through {@link resolveToken}.
 */
export class AuthService extends Service {
    constructor(ctx, name = 'auth') {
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
            if (at !== -1)
                this.policies.splice(at, 1);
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
            if (rejection !== undefined)
                return rejection;
        }
        return undefined;
    }
}
/** Provider-neutral user and group directory consumed by access policies. */
export class AuthDirectoryService extends Service {
    constructor(ctx) {
        super(ctx, 'authDirectory');
    }
}
export default AuthService;
//# sourceMappingURL=index.js.map