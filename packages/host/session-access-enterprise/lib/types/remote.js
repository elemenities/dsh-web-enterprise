/**
 * The Session library Remote surface: a member's own group-shared Sessions
 * and the group-scoped library rows. Group scope is fixed when a Session is
 * created. Each call reads the request principal and fails closed without one.
 * @module @duiba/dsh-host-session-access-enterprise/src/remote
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
import { EnterpriseSessionAccessService } from "./service.js";
/** Typed rejection carrying a stable wire code for the client surfaces. */
class ShareError extends Error {
    constructor(code, message) {
        super(`[${code}] ${message}`);
        this.name = 'ShareError';
    }
}
/** The authenticated principal of the current request, or fail closed. */
function requirePrincipal(ctx) {
    const principal = ctx.auth.currentPrincipal();
    if (principal === undefined)
        throw new ShareError('unauthenticated', 'Sign in first.');
    return principal;
}
/** The visibility authority, or a typed rejection when absent. */
function requireAccess(ctx) {
    const access = ctx.get('sessionAccess');
    if (!(access instanceof EnterpriseSessionAccessService)) {
        throw new ShareError('unavailable', 'The Enterprise Session-access Provider is not mounted in this deployment.');
    }
    return access;
}
/** Best-effort display title: the latest title event, else the first user text. */
function sessionTitle(events) {
    let title = '';
    let firstUser = '';
    for (const event of events) {
        if (event.type === 'session/title') {
            const value = event.data?.title;
            if (typeof value === 'string' && value !== '')
                title = value;
        }
        if (firstUser === '' && event.type === 'user/message') {
            const content = event.data?.content;
            if (typeof content === 'string')
                firstUser = content.slice(0, 48);
            else if (Array.isArray(content)) {
                const text = content.find(part => part?.type === 'text');
                if (typeof text?.text === 'string')
                    firstUser = text.text.slice(0, 48);
            }
        }
    }
    return title !== '' ? title : firstUser;
}
/** The sharing surface. The service key differs from the authority's: one is the RPC namespace, the other the Context service. */
let SessionAccessGateway = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _myShares_decorators;
    let _sessionAccess_decorators;
    let _workspaceCreationScopes_decorators;
    let _beginWorkspaceCreation_decorators;
    let _cancelWorkspaceCreation_decorators;
    let _library_decorators;
    return class SessionAccessGateway extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _myShares_decorators = [Remote('myShares')];
            _sessionAccess_decorators = [Remote('sessionAccess')];
            _workspaceCreationScopes_decorators = [Remote('workspaceCreationScopes')];
            _beginWorkspaceCreation_decorators = [Remote('beginWorkspaceCreation')];
            _cancelWorkspaceCreation_decorators = [Remote('cancelWorkspaceCreation')];
            _library_decorators = [Remote('library')];
            __esDecorate(this, null, _myShares_decorators, { kind: "method", name: "myShares", static: false, private: false, access: { has: obj => "myShares" in obj, get: obj => obj.myShares }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _sessionAccess_decorators, { kind: "method", name: "sessionAccess", static: false, private: false, access: { has: obj => "sessionAccess" in obj, get: obj => obj.sessionAccess }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _workspaceCreationScopes_decorators, { kind: "method", name: "workspaceCreationScopes", static: false, private: false, access: { has: obj => "workspaceCreationScopes" in obj, get: obj => obj.workspaceCreationScopes }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _beginWorkspaceCreation_decorators, { kind: "method", name: "beginWorkspaceCreation", static: false, private: false, access: { has: obj => "beginWorkspaceCreation" in obj, get: obj => obj.beginWorkspaceCreation }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _cancelWorkspaceCreation_decorators, { kind: "method", name: "cancelWorkspaceCreation", static: false, private: false, access: { has: obj => "cancelWorkspaceCreation" in obj, get: obj => obj.cancelWorkspaceCreation }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _library_decorators, { kind: "method", name: "library", static: false, private: false, access: { has: obj => "library" in obj, get: obj => obj.library }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        static inject = ['sessionAccess', 'auth', 'authDirectory', 'sessions'];
        constructor(ctx) {
            super(ctx, 'sessionAccessRemote');
            __runInitializers(this, _instanceExtraInitializers);
        }
        /**
         * List the acting user's currently shared sessions.
         * @returns each Session's fixed ownership and group view.
         */
        myShares() {
            const principal = requirePrincipal(this.ctx);
            return requireAccess(this.ctx).myShares(principal.userId);
        }
        /**
         * Resolve the acting principal's current access to one visible Session.
         * @param sessionId - target Session.
         * @returns the caller-specific scope and write decision.
         */
        sessionAccess(sessionId) {
            const principal = requirePrincipal(this.ctx);
            const fields = requireAccess(this.ctx).sessionFields(principal, sessionId);
            if (fields === undefined)
                throw new ShareError('not-found', 'Session not found.');
            return fields;
        }
        /**
         * List the group scopes available for a new Workspace.
         * @returns writable group scopes; Personal and administrator audit scopes are excluded.
         */
        workspaceCreationScopes() {
            const principal = requirePrincipal(this.ctx);
            return requireAccess(this.ctx).workspaceCreationScopes(principal);
        }
        /**
         * Reserve the selected group for the next standard Workspace create request.
         * @param scopeId - target writable group scope.
         */
        beginWorkspaceCreation(scopeId) {
            const principal = requirePrincipal(this.ctx);
            try {
                requireAccess(this.ctx).beginWorkspaceCreation(principal, scopeId);
            }
            catch (error) {
                throw new ShareError('workspace-create-rejected', error instanceof Error ? error.message : String(error));
            }
        }
        /** Cancel a reserved Workspace creation after directory selection is dismissed. */
        cancelWorkspaceCreation() {
            const principal = requirePrincipal(this.ctx);
            requireAccess(this.ctx).cancelWorkspaceCreation(principal);
        }
        /**
         * The library rows the acting user can browse: sessions shared into the
         * user's groups, each with its owner's display name. `feed` supplies the
         * visible summaries the caller already received from `session.list`
         * (titles and update times ride that payload, not a second read here).
         * @returns shared library rows ordered by most recent update.
         */
        async library() {
            const principal = requirePrincipal(this.ctx);
            const access = requireAccess(this.ctx);
            const persistence = this.ctx.get('sessionPersistence');
            const sessions = new Map();
            for (const session of this.ctx.sessions.list()) {
                sessions.set(session.id, {
                    title: sessionTitle(session.events),
                    updatedAt: new Date(session.events.at(-1)?.time ?? session.header.createdAt).toISOString(),
                });
            }
            if (persistence !== undefined) {
                for (const meta of await persistence.list()) {
                    if (sessions.has(meta.id))
                        continue;
                    sessions.set(meta.id, { title: '', updatedAt: new Date(meta.createdAt).toISOString() });
                }
            }
            const displayNames = new Map(this.ctx.authDirectory.listUsers()
                .filter(user => user.displayName !== undefined)
                .map(user => [user.userId, user.displayName]));
            const nameOf = (ownerId) => {
                if (ownerId === 'system')
                    return 'system';
                return displayNames.get(ownerId) ?? ownerId;
            };
            return access.libraryRows(principal, sessions, nameOf);
        }
    };
})();
export { SessionAccessGateway };
//# sourceMappingURL=remote.js.map