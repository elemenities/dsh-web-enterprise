/**
 * The session-access plugin: mounts the visibility service, wires the auth
 * provider's group-membership resolver into it, and registers the session
 * authorization policy on the auth seam. List and search filter their result
 * rows; target reads require visibility, while every mutation requires the
 * acting principal to be the Session's sole creator.
 * @module @duiba/dsh-host-session-access-enterprise
 */
import { Service } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import type { Config } from './config.ts';
import { EnterpriseSessionAccessService } from './service.ts';
export { SessionAccessService } from '@duiba/dsh-session-access';
export type { AccessFilterRow, SessionAccessFields, WorkspaceAccessView, WorkspaceScopeView, } from '@duiba/dsh-session-access';
export type { SessionShareView, SharedSessionRow } from './types.ts';
export { EnterpriseSessionAccessService } from './service.ts';
export { SessionAccessGateway } from './remote.ts';
export { sessionAccessDomainSpec } from './spec.ts';
export type { OwnershipRecord } from './spec.ts';
export type { Config } from './config.ts';
/** Enterprise Session-access provider and its host-side policy assembly. */
export default class EnterpriseSessionAccessProvider extends EnterpriseSessionAccessService {
    static inject: string[];
    static Config: z<Config>;
    /** Open the authority domain before exposing its policies and Remote service. */
    protected [Service.init](): Promise<void>;
}
//# sourceMappingURL=index.d.ts.map