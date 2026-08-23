/** Browser identity controller owned by one Enterprise plugin instance. */
import type { Principal } from '@duiba/dsh-api-enterprise-remotes/client';
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots';
/** The identity snapshot rendered by Enterprise surfaces. */
export interface IdentityState {
    readonly status: 'loading' | 'authenticated' | 'signed-out';
    readonly principal: Principal | undefined;
}
/** Owns identity polling and publishes stable snapshots to slot-bound hooks. */
export declare class IdentityController {
    private readonly request;
    private readonly signedOut;
    private state;
    private readonly listeners;
    /** Stable observable consumed through the slot renderer's injected hook. */
    readonly store: HostObservable<IdentityState>;
    constructor(request: typeof globalThis.fetch, signedOut: () => void);
    /** Refresh the current account and redirect when the login session is absent. */
    load(): Promise<void>;
    private publish;
}
/**
 * Check whether the current principal has one permission.
 * @param state - current identity snapshot.
 * @param permission - permission key to test.
 * @returns whether the principal carries the permission.
 */
export declare function identityCan(state: IdentityState, permission: string): boolean;
//# sourceMappingURL=identity.d.ts.map