import { EnterpriseSessionAccessService } from "./ownership.js";
import { TypertRemoteService, Remote } from "@deepseek-ai/dsh-typert-protocol";

/**
 * The Session library Remote surface: a member's own group-shared Sessions
 * and the group-scoped library rows. Group scope is fixed when a Session is
 * created. Each call reads the request principal and fails closed without one.
 * @module @duiba/dsh-host-session-access-enterprise/src/remote
 */
/** Typed rejection carrying a stable wire code for the client surfaces. */
class ShareError extends Error {
	constructor(code, message) {
		super(`[${code}] ${message}`);
		this.name = "ShareError";
	}
}

/** The authenticated principal of the current request, or fail closed. */
function requirePrincipal(ctx) {
	const principal = ctx.auth.currentPrincipal();
	if (principal === undefined) throw new ShareError("unauthenticated", "Sign in first.");
	return principal;
}

/** The visibility authority, or a typed rejection when absent. */
function requireAccess(ctx) {
	const access = ctx.get("sessionAccess");
	if (!(access instanceof EnterpriseSessionAccessService))
		throw new ShareError(
			"unavailable",
			"The Enterprise Session-access Provider is not mounted in this deployment.",
		);
	return access;
}

/** Best-effort display title: the latest title event, else the first user text. */
function sessionTitle(events) {
	let title = "";
	let firstUser = "";
	for (const event of events) {
		if (event.type === "session/title") {
			const value = event.data?.title;
			if (typeof value === "string" && value !== "") title = value;
		}
		if (firstUser === "" && event.type === "user/message") {
			const content = event.data?.content;
			if (typeof content === "string") firstUser = content.slice(0, 48);
			else if (Array.isArray(content)) {
				const text = content.find((part) => part?.type === "text");
				if (typeof text?.text === "string") firstUser = text.text.slice(0, 48);
			}
		}
	}
	return title !== "" ? title : firstUser;
}

/** The sharing surface. The service key differs from the authority's: one is the RPC namespace, the other the Context service. */
class SessionAccessGateway extends TypertRemoteService {
	static inject = ["sessionAccess", "auth", "authDirectory", "sessions"];
	constructor(ctx) {
		super(ctx, "sessionAccessRemote");
	}
	/**
	 * List the acting user's currently shared sessions.
	 * @returns each Session's fixed ownership and group view.
	 */
	@Remote("myShares")
	myShares() {
		const principal = requirePrincipal(this.ctx);
		return requireAccess(this.ctx).myShares(principal);
	}
	/**
	 * Resolve the acting principal's current access to one visible Session.
	 * @param sessionId - target Session.
	 * @returns the caller-specific scope and write decision.
	 */
	@Remote("sessionAccess")
	sessionAccess(sessionId) {
		const principal = requirePrincipal(this.ctx);
		const fields = requireAccess(this.ctx).sessionFields(principal, sessionId);
		if (fields === undefined) throw new ShareError("not-found", "Session not found.");
		return fields;
	}
	/**
	 * List the group scopes available for a new Workspace.
	 * @returns writable group scopes; Personal and administrator audit scopes are excluded.
	 */
	@Remote("workspaceCreationScopes")
	workspaceCreationScopes() {
		const principal = requirePrincipal(this.ctx);
		return requireAccess(this.ctx).workspaceCreationScopes(principal);
	}
	/**
	 * Reserve the selected group for the next standard Workspace create request.
	 * @param scopeId - target writable group scope.
	 */
	@Remote("beginWorkspaceCreation")
	beginWorkspaceCreation(scopeId) {
		const principal = requirePrincipal(this.ctx);
		try {
			requireAccess(this.ctx).beginWorkspaceCreation(principal, scopeId);
		} catch (error) {
			throw new ShareError(
				"workspace-create-rejected",
				error instanceof Error ? error.message : String(error),
			);
		}
	}
	/** Cancel a reserved Workspace creation after directory selection is dismissed. */
	@Remote("cancelWorkspaceCreation")
	cancelWorkspaceCreation() {
		const principal = requirePrincipal(this.ctx);
		requireAccess(this.ctx).cancelWorkspaceCreation(principal);
	}
	/**
	 * The library rows the acting user can browse: sessions shared into the
	 * user's groups, preferring live titles over cold persistence snapshots.
	 * @returns shared library rows ordered by most recent update.
	 */
	@Remote("library")
	async library() {
		const principal = requirePrincipal(this.ctx);
		const access = requireAccess(this.ctx);
		const persistence = this.ctx.get("sessionPersistence");
		const sessions = new Map();
		for (const session of this.ctx.sessions.list()) {
			if (
				access.sessions.get(session.id)?.visibility !== "group-shared" ||
				!access.canRead(principal, session.id)
			)
				continue;
			const events = await session.readEvents();
			sessions.set(session.id, {
				title: sessionTitle(events),
				updatedAt: new Date(events.at(-1)?.time ?? session.header.createdAt).toISOString(),
			});
		}
		if (persistence !== undefined)
			for (const { header } of await persistence.list()) {
				if (sessions.has(header.id)) continue;
				sessions.set(header.id, {
					title: "",
					updatedAt: new Date(header.createdAt).toISOString(),
				});
			}
		const displayNames = new Map(
			this.ctx.authDirectory
				.listUsers()
				.filter((user) => user.displayName !== undefined)
				.map((user) => [user.userId, user.displayName]),
		);
		const nameOf = (ownerId) => {
			if (ownerId === "system") return "system";
			return displayNames.get(ownerId) ?? ownerId;
		};
		return access.libraryRows(principal, sessions, nameOf);
	}
}

export { SessionAccessGateway };
