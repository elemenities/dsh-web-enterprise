/** Enterprise Personal Workspace and group-shared Session authorization. */
import { Service, type Context } from '@deepseek-ai/cordis';
import type { GroupId, Principal, UserId } from '@duiba/dsh-auth';
import { SessionAccessService } from '@duiba/dsh-session-access';
import type { SessionAccessFields, WorkspaceAccessView, WorkspaceScopeView } from '@duiba/dsh-session-access';
import type { Config } from './config.ts';
import type { SessionShareView, SharedSessionRow } from './types.ts';
interface AccessGroup {
    readonly groupId: GroupId;
    readonly name: string;
    readonly ownerId: UserId;
}
interface DirectoryResolver {
    groupsOf(userId: string): readonly AccessGroup[];
    allGroups(): readonly AccessGroup[];
}
/** Local persistent Provider for private user Workspaces and shared group Workspaces. */
export declare class EnterpriseSessionAccessService extends SessionAccessService {
    private readonly config;
    static inject: string[];
    private domain;
    private sessions;
    private workspaces;
    private directory;
    private readonly provisioning;
    private readonly preparedUsers;
    private readonly workspaceCreations;
    constructor(ctx: Context, config: Config);
    /**
     * Install current user and group reads from the authentication provider.
     * @param resolver - current users, memberships, and complete group reads.
     */
    setDirectoryResolver(resolver: DirectoryResolver): void;
    protected [Service.init](): Promise<void>;
    /**
     * Ensure one user has exactly one registered Personal Workspace.
     * @param userId - immutable authentication user id.
     * @returns the existing or newly provisioned Personal Workspace.
     */
    ensurePersonalWorkspace(userId: string): Promise<WorkspaceAccessView>;
    private provisionPersonalWorkspace;
    /** Provision and reconcile visible Personal Workspaces before projection. */
    prepareWorkspaceList(principal: Principal): Promise<void>;
    /**
     * Assign a new Workspace to exactly one group. Existing assignments are immutable.
     * @param principal - member assigning the Workspace.
     * @param workspaceId - Workspace registry id.
     * @param scopeId - permanent group scope identifier.
     * @returns the caller-visible group projection.
     */
    assignWorkspace(principal: Principal, workspaceId: string, scopeId: string): Promise<WorkspaceAccessView>;
    /**
     * Remove a group assignment after its Workspace registry record is deleted.
     * @param workspaceId - removed Workspace registry id.
     */
    removeWorkspace(workspaceId: string): Promise<void>;
    /**
     * Resolve one Workspace when it is visible to the principal.
     * @param principal - viewing principal.
     * @param workspaceId - Workspace registry id.
     * @returns its access projection, or `undefined` when hidden.
     */
    visibleWorkspace(principal: Principal, workspaceId: string): WorkspaceAccessView | undefined;
    /**
     * List the principal's visible Workspace assignments in caller order.
     * @param principal - viewing principal.
     * @param workspaceIds - candidate Workspace ids.
     * @returns visible Personal and Group Workspace projections.
     */
    filterWorkspaces(principal: Principal, workspaceIds: readonly string[]): WorkspaceAccessView[];
    /**
     * List every group the principal may select, including groups with no Workspace.
     * @param principal - viewing principal.
     * @returns visible groups with caller-specific read-only status.
     */
    workspaceScopes(principal: Principal): WorkspaceScopeView[];
    /**
     * List the group scopes in which the principal may create a Workspace.
     * @param principal - acting principal.
     * @returns writable group scopes; Personal and administrator audit scopes are excluded.
     */
    workspaceCreationScopes(principal: Principal): WorkspaceScopeView[];
    /**
     * Reserve one group for the next standard `workspace.create` request.
     * @param principal - acting principal.
     * @param scopeId - target group scope.
     */
    beginWorkspaceCreation(principal: Principal, scopeId: string): void;
    /**
     * Admit one Workspace create and make its reservation single-flight.
     * @param principal - acting principal.
     * @param scopeId - explicit group scope from a compatible client, or absent to use the reserved UI choice.
     * @returns whether the request owns a valid creation reservation.
     */
    admitWorkspaceCreation(principal: Principal, scopeId?: string): boolean;
    /**
     * Assign a successfully created Workspace to its reserved group.
     * @param principal - acting principal.
     * @param workspaceId - created or idempotently resolved Workspace id.
     * @param created - whether the standard registry created the record in this request.
     * @returns the caller-visible group projection.
     */
    completeWorkspaceCreation(principal: Principal, workspaceId: string, created: boolean): Promise<WorkspaceAccessView>;
    /** Cancel the acting principal's reserved or dispatching Workspace creation. */
    cancelWorkspaceCreation(principal: Principal): void;
    /**
     * Check whether a non-administrator member may create a Workspace in one group.
     * @param principal - acting principal.
     * @param scopeId - target group scope identifier.
     * @returns whether creation is allowed.
     */
    canCreateWorkspace(principal: Principal, scopeId: string): boolean;
    /**
     * Check whether the principal may change group Workspace registry metadata.
     * @param principal - acting principal.
     * @param workspaceId - target Workspace.
     * @returns whether the principal owns the assigned group.
     */
    canManageWorkspace(principal: Principal, workspaceId: string): boolean;
    /**
     * Record a newly created Session from its already-authorized Workspace.
     * @param principal - immutable Session creator.
     * @param sessionId - new Session id.
     * @param workspaceId - primary Workspace determining visibility.
     * @returns the fixed access record and caller write status.
     */
    recordCreatedSession(principal: Principal, sessionId: string, workspaceId: string): Promise<SessionAccessFields>;
    /**
     * Remove a just-reserved Session record when creation fails before publication.
     * @param principal - principal that reserved the Session.
     * @param sessionId - failed Session id.
     */
    rollbackCreatedSession(principal: Principal, sessionId: string): Promise<void>;
    /**
     * Give a fork the source Session's access scope with the forking creator as owner.
     * @param principal - source Session's sole writer.
     * @param sourceSessionId - visible source Session.
     * @param childSessionId - fork receiving the copied scope.
     */
    recordFork(principal: Principal, sourceSessionId: string, childSessionId: string): Promise<void>;
    /**
     * Check whether one principal can see one Session.
     * @param principal - viewing principal; `undefined` fails closed.
     * @param sessionId - target Session.
     * @returns whether the Session is visible.
     */
    canRead(principal: Principal | undefined, sessionId: string): boolean;
    /**
     * Check whether one principal is the Session's sole writer.
     * @param principal - acting principal; `undefined` fails closed.
     * @param sessionId - target Session.
     * @returns whether the principal may mutate it.
     */
    canWrite(principal: Principal | undefined, sessionId: string): boolean;
    /** Resolve the generic Consumer projection for one visible Session. */
    sessionFields(principal: Principal | undefined, sessionId: string): SessionAccessFields | undefined;
    /**
     * Build group-shared library rows visible to one principal.
     * @param principal - member or read-all administrator.
     * @param sessions - titles and update times keyed by Session id.
     * @param nameOf - display-name resolver for creator ids.
     * @returns visible shared rows ordered by most recent update.
     */
    libraryRows(principal: Principal, sessions: ReadonlyMap<string, {
        title: string;
        updatedAt: string;
    }>, nameOf: (ownerId: string) => string): SharedSessionRow[];
    /**
     * Read one Session's fixed ownership record without granting write access.
     * @param sessionId - target Session.
     * @returns the ownership view, or `undefined` when unrecorded.
     */
    shareView(sessionId: string): SessionShareView | undefined;
    /**
     * List group-shared Sessions created by one user.
     * @param userId - immutable creator id.
     * @returns the creator's group-shared Session views.
     */
    myShares(userId: string): SessionShareView[];
    private workspaceView;
    private requireVisibleGroup;
    private sessionView;
    private requireSessionFields;
    /** Assign unrecorded Sessions that the Workspace registry accounts to one Personal Workspace. */
    private adoptPersonalSessions;
    private workspaceRegistry;
}
export {};
//# sourceMappingURL=service.d.ts.map