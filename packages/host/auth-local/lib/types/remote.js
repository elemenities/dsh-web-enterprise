/**
 * Remote gateways over the local auth service: the `authAdmin` namespace
 * (users, roles, and every group — permission-gated per method) and the
 * `groups` namespace (a member's own group lifecycle). Every method reads
 * the request's principal through the auth scope; an unauthenticated call
 * fails closed before touching the domain.
 * @module @duiba/dsh-host-auth-local/src/remote
 */
var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
import { TypertRemoteService, Remote } from '@deepseek-ai/dsh-typert-protocol';
import { can, PERMISSIONS } from "./permissions.js";
import { AdminError } from "./admin.js";
import { LocalAuthService } from "./service.js";
/** Typed rejection carrying a stable wire code for the client surfaces. */
class AccessError extends Error {
    constructor(code, message) {
        super(`[${code}] ${message}`);
        this.name = 'AccessError';
    }
}
/** The provider under the seam, or a typed rejection when another provider owns it. */
function requireLocal(ctx) {
    const service = ctx.get('auth');
    if (service instanceof LocalAuthService)
        return service;
    throw new AccessError('wrong-provider', 'The mounted auth provider is not the local provider.');
}
/** The authenticated principal of the current request, or fail closed. */
function requirePrincipal(ctx) {
    const principal = ctx.auth.currentPrincipal();
    if (principal === undefined)
        throw new AccessError('unauthenticated', 'Sign in first.');
    return principal;
}
/** Require one permission of the current request. */
function requirePermission(ctx, permission) {
    const principal = requirePrincipal(ctx);
    if (!can(principal, permission)) {
        throw new AccessError('forbidden', `This action requires the "${permission}" permission.`);
    }
}
/** Re-throw an administration failure with its code for the wire. */
function forward(error) {
    if (error instanceof AdminError)
        throw new AccessError(error.code, error.message);
    throw error;
}
/** Administration surface: users, roles, all groups. */
let AuthAdminGateway = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _users_decorators;
    let _createUser_decorators;
    let _updateUser_decorators;
    let _setUserPassword_decorators;
    let _deleteUser_decorators;
    let _changeOwnPassword_decorators;
    let _roles_decorators;
    let _permissions_decorators;
    let _createRole_decorators;
    let _updateRole_decorators;
    let _deleteRole_decorators;
    let _allGroups_decorators;
    let _deleteGroup_decorators;
    return class AuthAdminGateway extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _users_decorators = [Remote('users')];
            _createUser_decorators = [Remote('createUser')];
            _updateUser_decorators = [Remote('updateUser')];
            _setUserPassword_decorators = [Remote('setUserPassword')];
            _deleteUser_decorators = [Remote('deleteUser')];
            _changeOwnPassword_decorators = [Remote('changeOwnPassword')];
            _roles_decorators = [Remote('roles')];
            _permissions_decorators = [Remote('permissions')];
            _createRole_decorators = [Remote('createRole')];
            _updateRole_decorators = [Remote('updateRole')];
            _deleteRole_decorators = [Remote('deleteRole')];
            _allGroups_decorators = [Remote('allGroups')];
            _deleteGroup_decorators = [Remote('deleteGroup')];
            __esDecorate(this, null, _users_decorators, { kind: "method", name: "users", static: false, private: false, access: { has: obj => "users" in obj, get: obj => obj.users }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _createUser_decorators, { kind: "method", name: "createUser", static: false, private: false, access: { has: obj => "createUser" in obj, get: obj => obj.createUser }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _updateUser_decorators, { kind: "method", name: "updateUser", static: false, private: false, access: { has: obj => "updateUser" in obj, get: obj => obj.updateUser }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _setUserPassword_decorators, { kind: "method", name: "setUserPassword", static: false, private: false, access: { has: obj => "setUserPassword" in obj, get: obj => obj.setUserPassword }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _deleteUser_decorators, { kind: "method", name: "deleteUser", static: false, private: false, access: { has: obj => "deleteUser" in obj, get: obj => obj.deleteUser }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _changeOwnPassword_decorators, { kind: "method", name: "changeOwnPassword", static: false, private: false, access: { has: obj => "changeOwnPassword" in obj, get: obj => obj.changeOwnPassword }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _roles_decorators, { kind: "method", name: "roles", static: false, private: false, access: { has: obj => "roles" in obj, get: obj => obj.roles }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _permissions_decorators, { kind: "method", name: "permissions", static: false, private: false, access: { has: obj => "permissions" in obj, get: obj => obj.permissions }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _createRole_decorators, { kind: "method", name: "createRole", static: false, private: false, access: { has: obj => "createRole" in obj, get: obj => obj.createRole }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _updateRole_decorators, { kind: "method", name: "updateRole", static: false, private: false, access: { has: obj => "updateRole" in obj, get: obj => obj.updateRole }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _deleteRole_decorators, { kind: "method", name: "deleteRole", static: false, private: false, access: { has: obj => "deleteRole" in obj, get: obj => obj.deleteRole }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _allGroups_decorators, { kind: "method", name: "allGroups", static: false, private: false, access: { has: obj => "allGroups" in obj, get: obj => obj.allGroups }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _deleteGroup_decorators, { kind: "method", name: "deleteGroup", static: false, private: false, access: { has: obj => "deleteGroup" in obj, get: obj => obj.deleteGroup }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        static inject = ['auth'];
        constructor(ctx) {
            super(ctx, 'authAdmin');
            __runInitializers(this, _instanceExtraInitializers);
        }
        /**
         * List every user without credential material.
         * @returns the administration views after `users.manage` authorization.
         */
        users() {
            requirePermission(this.ctx, 'users.manage');
            return requireLocal(this.ctx).listUsers();
        }
        /**
         * Create one user with an initial password and roles.
         * @param username - the unique login name.
         * @param displayName - the name shown in browser surfaces.
         * @param password - the initial plaintext password, never returned.
         * @param roles - the complete initial role-id set.
         * @returns the created user without credential material.
         */
        async createUser(username, displayName, password, roles) {
            requirePermission(this.ctx, 'users.manage');
            try {
                return await requireLocal(this.ctx).createUser(username, displayName, password, roles);
            }
            catch (error) {
                forward(error);
            }
        }
        /**
         * Update one user's display name, roles, or enabled state.
         * @param userId - the target user id.
         * @param patch - fields to replace; omitted fields remain unchanged.
         * @returns the updated user view.
         */
        async updateUser(userId, patch) {
            requirePermission(this.ctx, 'users.manage');
            const next = {};
            if (patch.displayName !== undefined)
                next.displayName = patch.displayName;
            if (patch.roles !== undefined)
                next.roles = [...patch.roles];
            if (patch.disabled !== undefined)
                next.disabled = patch.disabled;
            try {
                return await requireLocal(this.ctx).updateUser(userId, next, requirePrincipal(this.ctx).userId);
            }
            catch (error) {
                forward(error);
            }
        }
        /**
         * Reset another user's password and revoke all of their login sessions.
         * @param userId - the target user id; self-targeting is rejected.
         * @param password - the replacement plaintext password, never returned.
         */
        async setUserPassword(userId, password) {
            requirePermission(this.ctx, 'users.manage');
            try {
                await requireLocal(this.ctx).setUserPassword(userId, password, requirePrincipal(this.ctx).userId);
            }
            catch (error) {
                forward(error);
            }
        }
        /**
         * Delete another user after revoking sessions and removing memberships.
         * @param userId - the target user id; self-targeting is rejected.
         */
        async deleteUser(userId) {
            requirePermission(this.ctx, 'users.manage');
            try {
                await requireLocal(this.ctx).deleteUser(userId, requirePrincipal(this.ctx).userId);
            }
            catch (error) {
                forward(error);
            }
        }
        /**
         * Change the acting user's password and revoke every login session.
         * @param current - the current plaintext password for verification.
         * @param next - the replacement plaintext password, never returned.
         */
        async changeOwnPassword(current, next) {
            const principal = requirePrincipal(this.ctx);
            try {
                await requireLocal(this.ctx).changeOwnPassword(current, next, principal.userId);
            }
            catch (error) {
                forward(error);
            }
        }
        /**
         * List every role.
         * @returns built-in and custom role views.
         */
        roles() {
            requirePermission(this.ctx, 'users.manage');
            return requireLocal(this.ctx).listRoles();
        }
        /**
         * List every permission accepted by role mutations.
         * @returns the closed permission identifier catalog.
         */
        permissions() {
            requirePermission(this.ctx, 'roles.manage');
            return [...PERMISSIONS];
        }
        /**
         * Create one custom role.
         * @param label - the display label.
         * @param permissions - the complete permission set.
         * @returns the created role view.
         */
        async createRole(label, permissions) {
            requirePermission(this.ctx, 'roles.manage');
            try {
                return await requireLocal(this.ctx).createRole(label, permissions);
            }
            catch (error) {
                forward(error);
            }
        }
        /**
         * Update one role's label or permissions.
         * @param roleId - the target role id.
         * @param patch - fields to replace; omitted fields remain unchanged.
         * @returns the updated role view.
         */
        async updateRole(roleId, patch) {
            requirePermission(this.ctx, 'roles.manage');
            const next = {};
            if (patch.label !== undefined)
                next.label = patch.label;
            if (patch.permissions !== undefined)
                next.permissions = [...patch.permissions];
            try {
                return await requireLocal(this.ctx).updateRole(roleId, next);
            }
            catch (error) {
                forward(error);
            }
        }
        /**
         * Delete one unreferenced custom role.
         * @param roleId - the target role id; built-in roles are rejected.
         */
        async deleteRole(roleId) {
            requirePermission(this.ctx, 'roles.manage');
            try {
                await requireLocal(this.ctx).deleteRole(roleId);
            }
            catch (error) {
                forward(error);
            }
        }
        /**
         * List every group for administration.
         * @returns all group views after `group.manage.any` authorization.
         */
        allGroups() {
            requirePermission(this.ctx, 'group.manage.any');
            return requireLocal(this.ctx).listAllGroups();
        }
        /**
         * Delete one group after administrator authorization.
         * @param groupId - the target group id.
         */
        async deleteGroup(groupId) {
            requirePermission(this.ctx, 'group.manage.any');
            await requireLocal(this.ctx).deleteGroup(groupId);
        }
    };
})();
export { AuthAdminGateway };
/** A member's own group lifecycle. */
let GroupsGateway = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _myGroups_decorators;
    let _createGroup_decorators;
    let _renameGroup_decorators;
    let _addMember_decorators;
    let _removeMember_decorators;
    return class GroupsGateway extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _myGroups_decorators = [Remote('myGroups')];
            _createGroup_decorators = [Remote('createGroup')];
            _renameGroup_decorators = [Remote('renameGroup')];
            _addMember_decorators = [Remote('addMember')];
            _removeMember_decorators = [Remote('removeMember')];
            __esDecorate(this, null, _myGroups_decorators, { kind: "method", name: "myGroups", static: false, private: false, access: { has: obj => "myGroups" in obj, get: obj => obj.myGroups }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _createGroup_decorators, { kind: "method", name: "createGroup", static: false, private: false, access: { has: obj => "createGroup" in obj, get: obj => obj.createGroup }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _renameGroup_decorators, { kind: "method", name: "renameGroup", static: false, private: false, access: { has: obj => "renameGroup" in obj, get: obj => obj.renameGroup }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _addMember_decorators, { kind: "method", name: "addMember", static: false, private: false, access: { has: obj => "addMember" in obj, get: obj => obj.addMember }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _removeMember_decorators, { kind: "method", name: "removeMember", static: false, private: false, access: { has: obj => "removeMember" in obj, get: obj => obj.removeMember }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        static inject = ['auth'];
        constructor(ctx) {
            super(ctx, 'authGroups');
            __runInitializers(this, _instanceExtraInitializers);
        }
        /**
         * List groups containing the acting user.
         * @returns the acting user's group views.
         */
        myGroups() {
            const principal = requirePrincipal(this.ctx);
            return requireLocal(this.ctx).listGroupsOf(principal.userId);
        }
        /**
         * Create one group owned by the acting user.
         * @param name - the non-empty group name.
         * @returns the created group with the owner as its first member.
         */
        async createGroup(name) {
            const principal = requirePrincipal(this.ctx);
            requirePermission(this.ctx, 'group.create');
            try {
                return await requireLocal(this.ctx).createGroup(name, principal.userId);
            }
            catch (error) {
                forward(error);
            }
        }
        /**
         * Rename a group managed by its owner or an administrator.
         * @param groupId - the target group id.
         * @param name - the replacement non-empty name.
         * @returns the updated group view.
         */
        async renameGroup(groupId, name) {
            const principal = requirePrincipal(this.ctx);
            try {
                return await requireLocal(this.ctx).renameGroup(groupId, name, principal);
            }
            catch (error) {
                forward(error);
            }
        }
        /**
         * Add one user to a group managed by the actor.
         * @param groupId - the target group id.
         * @param username - the existing user's login name.
         * @returns the updated group view.
         */
        async addMember(groupId, username) {
            const principal = requirePrincipal(this.ctx);
            const service = requireLocal(this.ctx);
            const userId = service.userIdOf(username);
            if (userId === undefined)
                throw new AccessError('missing-user', `No user named "${username}".`);
            try {
                return await service.addMember(groupId, userId, principal);
            }
            catch (error) {
                forward(error);
            }
        }
        /**
         * Remove one non-owner member from a group managed by the actor.
         * @param groupId - the target group id.
         * @param username - the existing member's login name.
         * @returns the updated group view.
         */
        async removeMember(groupId, username) {
            const principal = requirePrincipal(this.ctx);
            const service = requireLocal(this.ctx);
            const userId = service.userIdOf(username);
            if (userId === undefined)
                throw new AccessError('missing-user', `No user named "${username}".`);
            try {
                return await service.removeMember(groupId, userId, principal);
            }
            catch (error) {
                forward(error);
            }
        }
    };
})();
export { GroupsGateway };
//# sourceMappingURL=remote.js.map