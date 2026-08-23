/** Browser identity controller owned by one Enterprise plugin instance. */
/** Owns identity polling and publishes stable snapshots to slot-bound hooks. */
export class IdentityController {
    request;
    signedOut;
    state = { status: 'loading', principal: undefined };
    listeners = new Set();
    /** Stable observable consumed through the slot renderer's injected hook. */
    store = {
        getSnapshot: () => this.state,
        subscribe: (listener) => {
            this.listeners.add(listener);
            return () => { this.listeners.delete(listener); };
        },
    };
    constructor(request, signedOut) {
        this.request = request;
        this.signedOut = signedOut;
    }
    /** Refresh the current account and redirect when the login session is absent. */
    async load() {
        let next;
        try {
            const response = await this.request('/api/auth/session', { headers: { accept: 'application/json' } });
            if (!response.ok)
                throw new Error(`session probe: ${String(response.status)}`);
            const body = await response.json();
            next = body.authenticated && body.principal !== undefined
                ? { status: 'authenticated', principal: body.principal }
                : { status: 'signed-out', principal: undefined };
        }
        catch {
            next = { status: 'signed-out', principal: undefined };
        }
        this.publish(next);
        if (next.status === 'signed-out')
            this.signedOut();
    }
    publish(next) {
        this.state = next;
        for (const listener of [...this.listeners])
            listener();
    }
}
/**
 * Check whether the current principal has one permission.
 * @param state - current identity snapshot.
 * @param permission - permission key to test.
 * @returns whether the principal carries the permission.
 */
export function identityCan(state, permission) {
    return state.principal?.permissions.includes(permission) ?? false;
}
//# sourceMappingURL=identity.js.map