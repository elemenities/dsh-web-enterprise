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
	rpcPolicyGeneration = 0;
	eventAnswerPolicies = [];
	/** Bumped on every event-answer policy registration or disposal. */
	eventAnswerPolicyGeneration = 0;
	/**
	* Session-revocation listeners, notified when one user's sessions are
	* revoked so carriers can drop cached per-principal state.
	*/
	revocationListeners = [];
	/**
	* Register one session-revocation listener. The disposer unregisters it.
	* @param listener - called with the revoked userId after revocation.
	* @returns the disposer removing the listener.
	*/
	onSessionsRevoked(listener) {
		this.revocationListeners.push(listener);
		return () => {
			const at = this.revocationListeners.indexOf(listener);
			if (at !== -1) this.revocationListeners.splice(at, 1);
		};
	}
	/**
	* Notify revocation listeners after one user's sessions are revoked.
	* @param userId - the user whose sessions were revoked.
	*/
	notifySessionsRevoked(userId) {
		for (const listener of [...this.revocationListeners]) listener(userId);
	}
	/**
	* Register one RPC authorization policy. The disposer unregisters it.
	* @param policy - return true to grant, undefined to abstain, or a refusal to veto.
	* @returns the disposer removing the policy.
	*/
	registerPolicy(policy) {
		this.policies.push(policy);
		this.rpcPolicyGeneration++;
		return () => {
			const at = this.policies.indexOf(policy);
			if (at !== -1) {
				this.policies.splice(at, 1);
				this.rpcPolicyGeneration++;
			}
		};
	}
	/**
	* Consult every registered policy for one `/api` call.
	* @param endpoint - the RPC method name (e.g. `sessions.prompt`).
	* @param payload - the decoded request payload.
	* @returns undefined only with an explicit grant, a principal and no veto.
	*/
	async authorizeRpc(endpoint, payload) {
		const principal = this.currentPrincipal();
		const generation = this.rpcPolicyGeneration;
		let granted = false;
		for (const policy of [...this.policies]) {
			const decision = await policy(endpoint, payload, principal);
			if (generation !== this.rpcPolicyGeneration) return { code: "session-unavailable", message: "Authorization changed." };
			if (decision === true) granted = true;
			else if (decision !== undefined) {
				if (typeof decision?.code === "string" && typeof decision.message === "string") return decision;
				return { code: "forbidden", message: "Request refused." };
			}
		}
		if (!principal || !granted) return { code: "forbidden", message: "Request refused." };
	}
	/**
	* Register one forwarded-event answer policy. The settlement path (the
	* gateway's interceptor dispatch) never passes through authorizeRpc, so
	* event answers get their own hook. The disposer unregisters it.
	* @param policy - receives the pending event's detached info (event,
	* agentId — the Agent identity IS the sessionId) and the answering
	* principal; returns a rejection or undefined to abstain.
	* @returns the disposer removing the policy.
	*/
	registerEventAnswerPolicy(policy) {
		this.eventAnswerPolicies.push(policy);
		this.eventAnswerPolicyGeneration += 1;
		return () => {
			const at = this.eventAnswerPolicies.indexOf(policy);
			if (at !== -1) this.eventAnswerPolicies.splice(at, 1);
			this.eventAnswerPolicyGeneration += 1;
		};
	}
	/**
	* Consult every registered event-answer policy for one settlement.
	* @param event - the pending event's detached info.
	* @param principal - the answering principal.
	* @returns the first rejection, or `undefined` when every policy abstains.
	*/
	async authorizeEventAnswer(event, principal) {
		for (const policy of [...this.eventAnswerPolicies]) {
			const rejection = await policy(event, principal);
			if (rejection !== void 0) return rejection;
		}
	}
	/**
	* Fail-closed settlement gate: with any forwarded event unsettled, refuse
	* unless at least one event-answer policy is registered and every policy
	* abstains. An empty policy list is a refusal (the enterprise provider
	* unloaded or never mounted), never an admission.
	* @param events - the gateway's unsettled-event metadata.
	* @param principal - the answering principal.
	* @returns a rejection, or `undefined` when settlement may proceed.
	*/
	async authorizeEventAnswerAll(events, principal) {
		// Snapshot once: a provider unloading mid-decision must not silently
		// shrink the policy set and admit the remaining candidates. The
		// generation counter catches disposal AND same-count replacement; it is
		// re-checked after every await, including the last one, so a decision
		// made on a stale provider set can never survive to dispatch.
		const policies = [...this.eventAnswerPolicies];
		const generation = this.eventAnswerPolicyGeneration;
		const stale = {
			code: "session-not-readable",
			message: "Forwarded-event settlement is unavailable: the authorization provider changed mid-decision."
		};
		if (policies.length === 0) {
			return {
				code: "session-not-readable",
				message: "Forwarded-event settlement is unavailable: no authorization provider is ready."
			};
		}
		for (const event of events) {
			if (this.eventAnswerPolicyGeneration !== generation) return stale;
			for (const policy of policies) {
				const rejection = await policy(event, principal);
				if (rejection !== void 0) return rejection;
				if (this.eventAnswerPolicyGeneration !== generation) return stale;
			}
		}
		return void 0;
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
