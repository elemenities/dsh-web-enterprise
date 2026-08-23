/** Browser assembly of the Remote namespaces supplied by the Enterprise providers. */
import type { Context } from '@deepseek-ai/cordis';
export type {} from '@duiba/dsh-host-auth-local/remote';
export type {} from '@duiba/dsh-host-session-access-enterprise/remote';
export type { Principal } from '@duiba/dsh-auth/types';
export type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
export type { AdminUserView, GroupView, RoleView } from '@duiba/dsh-host-auth-local/types';
export type { SharedSessionRow } from '@duiba/dsh-host-session-access-enterprise/types';
/** Required service: the Client Remote contribution mount. */
export declare const inject: string[];
/**
 * Mount the Remote namespaces selected by the Enterprise bundle.
 * @param ctx - Client Cordis root carrying the Remote service.
 * @returns disposer after both generated contributions are mounted.
 */
export declare function apply(ctx: Context): Promise<() => Promise<void>>;
//# sourceMappingURL=index.d.ts.map