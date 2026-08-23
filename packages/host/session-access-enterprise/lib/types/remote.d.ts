/**
 * The Session library Remote surface: a member's own group-shared Sessions
 * and the group-scoped library rows. Group scope is fixed when a Session is
 * created. Each call reads the request principal and fails closed without one.
 * @module @duiba/dsh-host-session-access-enterprise/src/remote
 */
import type { Context } from '@deepseek-ai/cordis';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { SessionAccessFields, WorkspaceScopeView } from '@duiba/dsh-session-access';
import type { SessionShareView, SharedSessionRow } from './types.ts';
/** The sharing surface. The service key differs from the authority's: one is the RPC namespace, the other the Context service. */
export declare class SessionAccessGateway extends TypertRemoteService {
    static inject: string[];
    constructor(ctx: Context);
    /**
     * List the acting user's currently shared sessions.
     * @returns each Session's fixed ownership and group view.
     */
    myShares(): SessionShareView[];
    /**
     * Resolve the acting principal's current access to one visible Session.
     * @param sessionId - target Session.
     * @returns the caller-specific scope and write decision.
     */
    sessionAccess(sessionId: string): SessionAccessFields;
    /**
     * List the group scopes available for a new Workspace.
     * @returns writable group scopes; Personal and administrator audit scopes are excluded.
     */
    workspaceCreationScopes(): WorkspaceScopeView[];
    /**
     * Reserve the selected group for the next standard Workspace create request.
     * @param scopeId - target writable group scope.
     */
    beginWorkspaceCreation(scopeId: string): void;
    /** Cancel a reserved Workspace creation after directory selection is dismissed. */
    cancelWorkspaceCreation(): void;
    /**
     * The library rows the acting user can browse: sessions shared into the
     * user's groups, each with its owner's display name. `feed` supplies the
     * visible summaries the caller already received from `session.list`
     * (titles and update times ride that payload, not a second read here).
     * @returns shared library rows ordered by most recent update.
     */
    library(): Promise<SharedSessionRow[]>;
}
//# sourceMappingURL=remote.d.ts.map