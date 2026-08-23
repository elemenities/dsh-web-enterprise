/**
 * Remote gateways over the local auth service: the `authAdmin` namespace
 * (users, roles, and every group — permission-gated per method) and the
 * `groups` namespace (a member's own group lifecycle). Every method reads
 * the request's principal through the auth scope; an unauthenticated call
 * fails closed before touching the domain.
 * @module @duiba/dsh-host-auth-local/src/remote
 */
import type { Context } from '@deepseek-ai/cordis';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { AdminUserView, GroupView, RoleView } from './types.ts';
/** Administration surface: users, roles, all groups. */
export declare class AuthAdminGateway extends TypertRemoteService {
    static inject: string[];
    constructor(ctx: Context);
    /**
     * List every user without credential material.
     * @returns the administration views after `users.manage` authorization.
     */
    users(): AdminUserView[];
    /**
     * Create one user with an initial password and roles.
     * @param username - the unique login name.
     * @param displayName - the name shown in browser surfaces.
     * @param password - the initial plaintext password, never returned.
     * @param roles - the complete initial role-id set.
     * @returns the created user without credential material.
     */
    createUser(username: string, displayName: string, password: string, roles: string[]): Promise<AdminUserView>;
    /**
     * Update one user's display name, roles, or enabled state.
     * @param userId - the target user id.
     * @param patch - fields to replace; omitted fields remain unchanged.
     * @returns the updated user view.
     */
    updateUser(userId: string, patch: {
        displayName?: string;
        roles?: string[];
        disabled?: boolean;
    }): Promise<AdminUserView>;
    /**
     * Reset another user's password and revoke all of their login sessions.
     * @param userId - the target user id; self-targeting is rejected.
     * @param password - the replacement plaintext password, never returned.
     */
    setUserPassword(userId: string, password: string): Promise<void>;
    /**
     * Delete another user after revoking sessions and removing memberships.
     * @param userId - the target user id; self-targeting is rejected.
     */
    deleteUser(userId: string): Promise<void>;
    /**
     * Change the acting user's password and revoke every login session.
     * @param current - the current plaintext password for verification.
     * @param next - the replacement plaintext password, never returned.
     */
    changeOwnPassword(current: string, next: string): Promise<void>;
    /**
     * List every role.
     * @returns built-in and custom role views.
     */
    roles(): RoleView[];
    /**
     * List every permission accepted by role mutations.
     * @returns the closed permission identifier catalog.
     */
    permissions(): string[];
    /**
     * Create one custom role.
     * @param label - the display label.
     * @param permissions - the complete permission set.
     * @returns the created role view.
     */
    createRole(label: string, permissions: string[]): Promise<RoleView>;
    /**
     * Update one role's label or permissions.
     * @param roleId - the target role id.
     * @param patch - fields to replace; omitted fields remain unchanged.
     * @returns the updated role view.
     */
    updateRole(roleId: string, patch: {
        label?: string;
        permissions?: string[];
    }): Promise<RoleView>;
    /**
     * Delete one unreferenced custom role.
     * @param roleId - the target role id; built-in roles are rejected.
     */
    deleteRole(roleId: string): Promise<void>;
    /**
     * List every group for administration.
     * @returns all group views after `group.manage.any` authorization.
     */
    allGroups(): GroupView[];
    /**
     * Delete one group after administrator authorization.
     * @param groupId - the target group id.
     */
    deleteGroup(groupId: string): Promise<void>;
}
/** A member's own group lifecycle. */
export declare class GroupsGateway extends TypertRemoteService {
    static inject: string[];
    constructor(ctx: Context);
    /**
     * List groups containing the acting user.
     * @returns the acting user's group views.
     */
    myGroups(): GroupView[];
    /**
     * Create one group owned by the acting user.
     * @param name - the non-empty group name.
     * @returns the created group with the owner as its first member.
     */
    createGroup(name: string): Promise<GroupView>;
    /**
     * Rename a group managed by its owner or an administrator.
     * @param groupId - the target group id.
     * @param name - the replacement non-empty name.
     * @returns the updated group view.
     */
    renameGroup(groupId: string, name: string): Promise<GroupView>;
    /**
     * Add one user to a group managed by the actor.
     * @param groupId - the target group id.
     * @param username - the existing user's login name.
     * @returns the updated group view.
     */
    addMember(groupId: string, username: string): Promise<GroupView>;
    /**
     * Remove one non-owner member from a group managed by the actor.
     * @param groupId - the target group id.
     * @param username - the existing member's login name.
     * @returns the updated group view.
     */
    removeMember(groupId: string, username: string): Promise<GroupView>;
}
//# sourceMappingURL=remote.d.ts.map