/**
 * The local-accounts auth provider: owns the `auth` storage domain (users,
 * roles, groups, login sessions), resolves cookie tokens into principals,
 * and seeds the bootstrap admin. HTTP mounting (login routes, transport
 * middleware) lives in `./http.ts`; this service is transport-free so the
 * seam stays provider-swappable.
 * @module @duiba/dsh-host-auth-local/src/service
 */
import type { Context } from '@deepseek-ai/cordis';
import { Service } from '@deepseek-ai/cordis';
import { AuthService } from '@duiba/dsh-auth';
import type { GroupId, Principal, RoleId, UserId } from '@duiba/dsh-auth';
import type { AdminUserView, GroupView, RoleView } from './types.ts';
import type { Config } from './config.ts';
/**
 * Credential check outcome: either a minted session, or a typed failure a
 * stable wire code names.
 */
export type LoginOutcome = {
    ok: true;
    token: string;
    expiresAt: string;
    maxAgeSeconds: number;
    principal: Principal;
} | {
    ok: false;
    code: 'invalid-credentials' | 'rate-limited';
};
/**
 * The local `ctx.auth` provider. Singleton per process: exactly one writer
 * owns the `auth` domain (the storage-domain single-open rule).
 */
export declare class LocalAuthService extends AuthService {
    private config;
    static inject: string[];
    private domain;
    private users;
    private roles;
    private groups;
    private authSessions;
    private readonly loginBuckets;
    private sweeper;
    /**
     * Bootstrap-seeding settlement, created in the constructor so consumers
     * capturing the instance at provide time (before init assigns the domain
     * tables) still await full readiness.
     */
    private settleReady;
    private readonly ready;
    constructor(ctx: Context, config: Config);
    /**
     * Open the domain, start the expiry sweeper, and kick off bootstrap
     * seeding off the activation critical path. Seeding runs scrypt and domain
     * writes whose latency must not delay the `auth` service becoming visible:
     * the enterprise composition pins the webserver row on `auth`, and the
     * boot activation audit fails a tree whose provider is still mid-init.
     * `ready` captures the seeding promise; every credential-reading entry
     * point awaits it, so a login racing the seed observes either a complete
     * users table or a typed failure — never a half-seeded domain.
     */
    protected [Service.init](): Promise<void>;
    /**
     * Resolve a session cookie token into its principal. Unknown, expired, or
     * revoked tokens, and tokens of deleted or disabled users, all resolve
     * `undefined` — admission fails closed.
     * @param token - the raw cookie token value.
     * @returns the principal, or `undefined`.
     */
    resolveToken(token: string): Promise<Principal | undefined>;
    /**
     * Verify credentials and mint one login session.
     * @param username - the claimed login name.
     * @param password - the claimed plaintext password.
     * @param remoteAddress - rate-limit key component.
     * @returns the minted session, or a typed failure.
     */
    login(username: string, password: string, remoteAddress: string): Promise<LoginOutcome>;
    /**
     * Revoke one session by its raw token. Unknown tokens succeed silently —
     * logout is idempotent.
     * @param token - the raw cookie token value.
     */
    logout(token: string): Promise<void>;
    /**
     * List every user as management surfaces display them.
     * @returns user views without credential material, newest first.
     */
    listUsers(): AdminUserView[];
    /**
     * Create one user. Login names are unique; the write path's domain write
     * chain makes the scan-and-put race-free within this process.
     * @param username - the unique login name.
     * @param displayName - the name shown in browser surfaces.
     * @param password - the initial plaintext password, stored only as a hash.
     * @param roles - the complete initial role-id set.
     * @returns the created user without credential material.
     */
    createUser(username: string, displayName: string, password: string, roles: RoleId[]): Promise<AdminUserView>;
    /**
     * Update one user's profile, roles, or enabled state. Self-targeting
     * disablement and stripping the last user-management capability are both
     * refused, so an administrator cannot lock the deployment out.
     * @param userId - the target user id.
     * @param patch - fields to replace; omitted fields remain unchanged.
     * @param actorUserId - the administrator performing the mutation.
     * @returns the updated user view.
     */
    updateUser(userId: UserId, patch: {
        displayName?: string;
        roles?: RoleId[];
        disabled?: boolean;
    }, actorUserId: UserId): Promise<AdminUserView>;
    /**
     * Reset one user's password. Administrators reset others; an actor's own
     * password goes through {@link changeOwnPassword} (which verifies the
     * current one), so this path refuses self-targets. All of the target's
     * sessions are revoked.
     * @param userId - the target user id.
     * @param password - the replacement plaintext password, stored only as a hash.
     * @param actorUserId - the administrator performing the reset.
     */
    setUserPassword(userId: UserId, password: string, actorUserId: UserId): Promise<void>;
    /**
     * Delete one user, revoke their sessions, and drop them from every group.
     * @param userId - the target user id.
     * @param actorUserId - the administrator performing the deletion.
     */
    deleteUser(userId: UserId, actorUserId: UserId): Promise<void>;
    /**
     * Change the acting user's own password: verifies the current one first,
     * then revokes every session of that user. The current session is revoked
     * too — the RPC layer cannot see the raw cookie, and a password change
     * ending every session (current included) is the fail-safe shape; the
     * client lands on the login page and signs in with the new password.
     * @param current - the current plaintext password for verification.
     * @param next - the replacement plaintext password, stored only as a hash.
     * @param actorUserId - the user changing their own password.
     */
    changeOwnPassword(current: string, next: string, actorUserId: UserId): Promise<void>;
    /**
     * List every role.
     * @returns built-in and custom role views.
     */
    listRoles(): RoleView[];
    /**
     * Create one custom role.
     * @param label - the display label.
     * @param permissions - the complete validated permission set.
     * @returns the created role view.
     */
    createRole(label: string, permissions: string[]): Promise<RoleView>;
    /**
     * Update one role's label or permissions. Built-in permissions remain fixed.
     * @param roleId - the target role id.
     * @param patch - fields to replace; omitted fields remain unchanged.
     * @returns the updated role view.
     */
    updateRole(roleId: RoleId, patch: {
        label?: string;
        permissions?: string[];
    }): Promise<RoleView>;
    /**
     * Delete one custom role; built-in and referenced roles are refused.
     * @param roleId - the target role id.
     */
    deleteRole(roleId: RoleId): Promise<void>;
    /**
     * List every group for administration.
     * @returns all group views ordered by creation time.
     */
    listAllGroups(): GroupView[];
    /**
     * List groups containing one user.
     * @param userId - the member whose groups to find.
     * @returns matching group views.
     */
    listGroupsOf(userId: UserId): GroupView[];
    /**
     * Create one group owned by the creator, who becomes its first member.
     * `group.create` is the permission; ownership (not a permission) is what
     * later authorizes membership management.
     * @param name - the non-empty group name.
     * @param ownerId - the creator and initial member.
     * @returns the created group view.
     */
    createGroup(name: string, ownerId: UserId): Promise<GroupView>;
    /**
     * Rename one group. The group owner or a `group.manage.any` holder may.
     * @param groupId - the target group id.
     * @param name - the replacement non-empty name.
     * @param requester - the acting principal used for authorization.
     * @returns the updated group view.
     */
    renameGroup(groupId: GroupId, name: string, requester: Principal): Promise<GroupView>;
    /**
     * Add one member. The group owner or a `group.manage.any` holder may; the
     * target user must exist.
     * @param groupId - the target group id.
     * @param userId - the existing user to add.
     * @param requester - the acting principal used for authorization.
     * @returns the updated group view.
     */
    addMember(groupId: GroupId, userId: UserId, requester: Principal): Promise<GroupView>;
    /**
     * Remove one member. The group owner cannot be removed from their own
     * group — delete the group instead; a member may not remove themselves
     * here either (leaving is the dedicated verb and allowed to the owner's
     * members only via their own action, implemented by the gateway calling
     * this with the requester matching the member).
     * @param groupId - the target group id.
     * @param userId - the non-owner member to remove.
     * @param requester - the acting principal used for authorization.
     * @returns the updated group view.
     */
    removeMember(groupId: GroupId, userId: UserId, requester: Principal): Promise<GroupView>;
    /**
     * Delete one group after administration authorization.
     * @param groupId - the target group id.
     */
    deleteGroup(groupId: GroupId): Promise<void>;
    /**
     * Revoke every login session of one user.
     * @param userId - the user whose sessions to revoke.
     * @returns how many sessions were revoked.
     */
    revokeUserSessions(userId: UserId): Promise<number>;
    /**
     * Resolve a login name for invitation pickers.
     * @param username - the exact login name.
     * @returns the matching user id, or `undefined`.
     */
    userIdOf(username: string): UserId | undefined;
    private userView;
    private requireUser;
    private requireRole;
    private requireGroup;
    private requireRoles;
    private requirePermissions;
    /** Whether one user record currently holds the user-management capability. */
    private isManager;
    /** Permission union of one record without building a full principal. */
    private principalOfPlaceholder;
    /**
     * Refuse an operation that would leave no enabled user-management-capable
     * account: count the others first.
     */
    private assertNotLastManager;
    /**
     * Settlement of bootstrap seeding. Administrative callers (and tests)
     * await this before reading or writing the users table, so a deployment
     * racing its first boot never observes a half-seeded domain.
     * @returns resolution after seeding settled (successfully or logged).
     */
    whenReady(): Promise<void>;
    /**
     * Whether a plaintext is acceptable as a password.
     * @param password - the candidate.
     * @returns true when it meets the fixed minimum length.
     */
    static acceptablePassword(password: string): boolean;
    /**
     * Hash one plaintext for storage in reset and bootstrap paths.
     * @param password - the plaintext password.
     * @returns the encoded scrypt hash.
     */
    static hash(password: string): Promise<string>;
    /** Materialize the read-side principal of one user record. */
    private principalOf;
    /** Find one user by login name (the write path keeps usernames unique). */
    private findByUsername;
    private recordFailure;
    /** Rewrite `lastSeenAt` at most once per threshold window; admission never awaits it. */
    private maybeTouch;
    private sweepExpired;
    /**
     * Seed built-in roles and the first admin exactly once per domain. After
     * the first seeding an empty users table is an operational accident to
     * warn about, never an invitation to re-create an admin.
     */
    private seedBootstrapAdmin;
}
//# sourceMappingURL=service.d.ts.map