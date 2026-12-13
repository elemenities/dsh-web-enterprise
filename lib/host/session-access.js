import { Service } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { SessionAccessService, SessionAccessService as SessionAccessService$1 } from "../core/session-access.js";
import { z as z$1 } from "zod";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { isSessionMutation, mutationTarget } from "./session-mutations.js";
import { ATTACHMENT_DENIAL, ATTACHMENT_RPC, attachmentRequest } from "./session-attachments.js";
import { allowsChildLedger, nonemptyId, resolveHistoryAddress } from "./stream-access.js";
//#region lib/types/spec.js
/**
* The session-access domain declaration: one ownership ledger row per
* session, keyed by session id. A sidecar account — the session log itself
* never changes shape for sharing.
* @module @duiba/dsh-host-session-access-enterprise/src/spec
*/
/**
* One ledger row: who created the session and where it is shared. Ids store
* as plain strings at the durable boundary; the read-side service brands
* them where a typed consumer needs it.
*/
const ownershipRecord = z$1.discriminatedUnion("visibility", [z$1.object({
	/** The only account allowed to read or mutate this Personal Session. */
	ownerId: z$1.string(),
	visibility: z$1.literal("personal-private"),
	createdAt: z$1.string()
}), z$1.object({
	/** The only account allowed to mutate this Session. */
	ownerId: z$1.string(),
	/** The group supplying this Session's shared visibility scope. */
	groupId: z$1.string(),
	visibility: z$1.literal("group-shared"),
	createdAt: z$1.string()
})]);
/** One immutable Workspace-to-group assignment. */
const workspaceAccessRecord = z$1.discriminatedUnion("kind", [z$1.object({
	kind: z$1.literal("personal"),
	ownerId: z$1.string(),
	assignedAt: z$1.string()
}), z$1.object({
	kind: z$1.literal("group"),
	groupId: z$1.string(),
	assignedAt: z$1.string(),
	assignedBy: z$1.string()
})]);
/** The session-access domain spec. */
const sessionAccessDomainSpec = defineDomain({
	name: "session_access",
	version: 3,
	tables: {
		session_owners: domainTable(ownershipRecord),
		workspace_access: domainTable(workspaceAccessRecord)
	}
});
//#endregion
//#region lib/types/service.js
/** Enterprise Personal Workspace and group-shared Session authorization. */
const EMPTY_DIRECTORY = {
	groupsOf: () => [],
	allGroups: () => []
};
const PERSONAL_SCOPE_ID = "personal";
function scopeIdOf(record) {
	if ("kind" in record) return record.kind === "personal" ? PERSONAL_SCOPE_ID : record.groupId;
	return record.visibility === "personal-private" ? PERSONAL_SCOPE_ID : record.groupId;
}
function isAdministrator(principal) {
	return principal.roles.some((role) => String(role) === "admin");
}
/** Local persistent Provider for private user Workspaces and shared group Workspaces. */
var EnterpriseSessionAccessService = class extends SessionAccessService$1 {
	config;
	static inject = [
		"storageDomain",
		"auth",
		"authDirectory",
		"workspaceRegistry"
	];
	domain;
	sessions;
	workspaces;
	directory = EMPTY_DIRECTORY;
	provisioning = /* @__PURE__ */ new Map();
	preparedUsers = /* @__PURE__ */ new Set();
	workspaceCreations = /* @__PURE__ */ new Map();
	constructor(ctx, config) {
		super(ctx);
		this.config = config;
		if (!isAbsolute(config.personalWorkspaceRoot)) throw new Error("session-access: personalWorkspaceRoot must be an absolute path");
	}
	/**
	* Install current user and group reads from the authentication provider.
	* @param resolver - current users, memberships, and complete group reads.
	*/
	setDirectoryResolver(resolver) {
		this.directory = resolver;
	}
	async [Service.init]() {
		this.domain = await this.ctx.storageDomain.open(sessionAccessDomainSpec);
		this.ctx.effect(() => () => {
			this.domain.close();
		}, "session-access.domainClose");
		this.sessions = this.domain.table("session_owners");
		this.workspaces = this.domain.table("workspace_access");
	}
	/**
	* Ensure one user has exactly one registered Personal Workspace.
	* @param userId - immutable authentication user id.
	* @returns the existing or newly provisioned Personal Workspace.
	*/
	ensurePersonalWorkspace(userId) {
		const pending = this.provisioning.get(userId);
		if (pending !== void 0) return pending;
		const operation = this.provisionPersonalWorkspace(userId).finally(() => {
			this.provisioning.delete(userId);
		});
		this.provisioning.set(userId, operation);
		return operation;
	}
	async provisionPersonalWorkspace(userId) {
		const owned = [...this.workspaces.entries()].filter(([, record]) => record.kind === "personal" && record.ownerId === userId);
		if (owned.length > 1) throw new Error(`[personal-workspace-conflict] User '${userId}' has more than one Personal Workspace.`);
		const path = join(this.config.personalWorkspaceRoot, encodeURIComponent(userId));
		await mkdir(path, {
			recursive: true,
			mode: 448
		});
		const registry = this.workspaceRegistry();
		const existingWorkspace = await registry.resolveByPath(path);
		const workspace = existingWorkspace ?? await registry.create(path, "Personal Workspace");
		const prior = this.workspaces.get(workspace.id);
		if (prior !== void 0) {
			if (prior.kind !== "personal" || prior.ownerId !== userId) throw new Error("[personal-workspace-conflict] The Personal Workspace path is assigned to another scope.");
			if (owned[0] !== void 0 && owned[0][0] !== workspace.id) throw new Error(`[personal-workspace-conflict] User '${userId}' has more than one Personal Workspace.`);
			await this.adoptPersonalSessions(workspace.id, userId);
			return {
				workspaceId: workspace.id,
				scopeId: PERSONAL_SCOPE_ID,
				readOnly: false
			};
		}
		if (owned[0] !== void 0) throw new Error(`[personal-workspace-conflict] User '${userId}' has a Personal Workspace at another path.`);
		try {
			await this.workspaces.put(workspace.id, {
				kind: "personal",
				ownerId: userId,
				assignedAt: (/* @__PURE__ */ new Date()).toISOString()
			});
		} catch (error) {
			if (existingWorkspace === void 0) await registry.delete(workspace.id);
			throw error;
		}
		await this.adoptPersonalSessions(workspace.id, userId);
		return {
			workspaceId: workspace.id,
			scopeId: PERSONAL_SCOPE_ID,
			readOnly: false
		};
	}
	/** Provision and reconcile visible Personal Workspaces before projection. */
	async prepareWorkspaceList(principal) {
		if (this.preparedUsers.has(principal.userId)) return;
		await this.ensurePersonalWorkspace(principal.userId);
		this.preparedUsers.add(principal.userId);
	}
	/**
	* Assign a new Workspace to exactly one group. Existing assignments are immutable.
	* @param principal - member assigning the Workspace.
	* @param workspaceId - Workspace registry id.
	* @param scopeId - permanent group scope identifier.
	* @returns the caller-visible group projection.
	*/
	async assignWorkspace(principal, workspaceId, scopeId) {
		if (isAdministrator(principal)) throw new Error("[workspace-read-only] Administrators may only audit group Workspaces.");
		if (scopeId === PERSONAL_SCOPE_ID) throw new Error("[workspace-read-only] The Personal Workspace is provisioned automatically.");
		const groupId = scopeId;
		const existing = this.workspaces.get(workspaceId);
		if (existing !== void 0) {
			if (existing.kind !== "group" || existing.groupId !== groupId) throw new Error("[workspace-group-conflict] A Workspace cannot move between access scopes.");
			return this.workspaceView(principal, workspaceId, existing);
		}
		this.requireVisibleGroup(principal, groupId);
		await this.workspaces.put(workspaceId, {
			kind: "group",
			groupId: String(groupId),
			assignedAt: (/* @__PURE__ */ new Date()).toISOString(),
			assignedBy: principal.userId
		});
		return {
			workspaceId,
			scopeId: String(groupId),
			readOnly: false
		};
	}
	/**
	* Remove a group assignment after its Workspace registry record is deleted.
	* @param workspaceId - removed Workspace registry id.
	*/
	async removeWorkspace(workspaceId) {
		if (this.workspaces.get(workspaceId)?.kind === "personal") throw new Error("[personal-workspace-fixed] A Personal Workspace cannot be removed.");
		await this.workspaces.delete(workspaceId);
	}
	/**
	* Resolve one Workspace when it is visible to the principal.
	* @param principal - viewing principal.
	* @param workspaceId - Workspace registry id.
	* @returns its access projection, or `undefined` when hidden.
	*/
	visibleWorkspace(principal, workspaceId) {
		const record = this.workspaces.get(workspaceId);
		if (record === void 0) return void 0;
		try {
			return this.workspaceView(principal, workspaceId, record);
		} catch {
			return;
		}
	}
	/**
	* List the principal's visible Workspace assignments in caller order.
	* @param principal - viewing principal.
	* @param workspaceIds - candidate Workspace ids.
	* @returns visible Personal and Group Workspace projections.
	*/
	filterWorkspaces(principal, workspaceIds) {
		const groups = isAdministrator(principal) ? this.directory.allGroups() : this.directory.groupsOf(principal.userId);
		const byId = new Map(groups.map((group) => [String(group.groupId), group]));
		const out = [];
		for (const workspaceId of workspaceIds) {
			const record = this.workspaces.get(workspaceId);
			if (record?.kind === "personal") {
				if (record.ownerId === principal.userId) out.push({
					workspaceId,
					scopeId: PERSONAL_SCOPE_ID,
					readOnly: false
				});
				continue;
			}
			const group = record === void 0 ? void 0 : byId.get(record.groupId);
			if (record === void 0 || group === void 0) continue;
			out.push({
				workspaceId,
				scopeId: String(group.groupId),
				readOnly: isAdministrator(principal)
			});
		}
		return out;
	}
	/**
	* List every group the principal may select, including groups with no Workspace.
	* @param principal - viewing principal.
	* @returns visible groups with caller-specific read-only status.
	*/
	workspaceScopes(principal) {
		const administrator = isAdministrator(principal);
		return [{
			scopeId: PERSONAL_SCOPE_ID,
			label: "Personal Workspace",
			readOnly: false
		}, ...(administrator ? this.directory.allGroups() : this.directory.groupsOf(principal.userId)).map((group) => ({
			scopeId: String(group.groupId),
			label: group.name,
			readOnly: administrator
		}))];
	}
	/**
	* List the group scopes in which the principal may create a Workspace.
	* @param principal - acting principal.
	* @returns writable group scopes; Personal and administrator audit scopes are excluded.
	*/
	workspaceCreationScopes(principal) {
		return this.workspaceScopes(principal).filter((scope) => this.canCreateWorkspace(principal, scope.scopeId));
	}
	/**
	* Reserve one group for the next standard `workspace.create` request.
	* @param principal - acting principal.
	* @param scopeId - target group scope.
	*/
	beginWorkspaceCreation(principal, scopeId) {
		if (!this.canCreateWorkspace(principal, scopeId)) throw new Error("[workspace-read-only] Select a writable group for this Workspace.");
		// A forced page refresh loses the picker's correlation ID. Permit a
		// later picker to supersede an abandoned reservation, never a dispatch.
		const pending = this.workspaceCreations.get(principal.userId);
		if (pending && (pending.state !== "ready" || !pending.reservation || !principal.workspaceReservation
			|| pending.reservation === principal.workspaceReservation || Date.now() < pending.replaceAfter)) {
			throw new Error("[workspace-create-in-progress] Another Workspace creation is already in progress.");
		}
		this.workspaceCreations.set(principal.userId, {
			scopeId,
			reservation: principal.workspaceReservation,
			replaceAfter: Date.now() + 5 * 60_000,
			state: "ready"
		});
	}
	/**
	* Admit one Workspace create and make its reservation single-flight.
	* @param principal - acting principal.
	* @param scopeId - explicit group scope from a compatible client, or absent to use the reserved UI choice.
	* @returns whether the request owns a valid creation reservation.
	*/
	admitWorkspaceCreation(principal, scopeId) {
		if (scopeId !== void 0) {
			if (!this.canCreateWorkspace(principal, scopeId) || this.workspaceCreations.has(principal.userId)) return false;
			this.workspaceCreations.set(principal.userId, {
				scopeId,
				state: "dispatching"
			});
			return true;
		}
		const pending = this.workspaceCreations.get(principal.userId);
		if (pending?.state !== "ready" || pending.reservation !== principal.workspaceReservation) return false;
		if (!this.canCreateWorkspace(principal, pending.scopeId)) {
			this.workspaceCreations.delete(principal.userId);
			return false;
		}
		pending.state = "dispatching";
		return true;
	}
	/**
	* Assign a successfully created Workspace to its reserved group.
	* @param principal - acting principal.
	* @param workspaceId - created or idempotently resolved Workspace id.
	* @param created - whether the standard registry created the record in this request.
	* @returns the caller-visible group projection.
	*/
	async completeWorkspaceCreation(principal, workspaceId, created) {
		const pending = this.workspaceCreations.get(principal.userId);
		if (pending?.state !== "dispatching") throw new Error("[workspace-create-reservation-missing] Workspace creation has no active group reservation.");
		try {
			return await this.assignWorkspace(principal, workspaceId, pending.scopeId);
		} catch (error) {
			if (!created) throw error;
			try {
				await this.workspaceRegistry().delete(workspaceId);
			} catch (rollbackError) {
				throw new AggregateError([error, rollbackError], `Workspace '${workspaceId}' group assignment and registry rollback both failed`);
			}
			throw error;
		} finally {
			this.workspaceCreations.delete(principal.userId);
		}
	}
	/** A late picker cancellation must never tear down another attempt or an active dispatch. */
	cancelWorkspaceCreation(principal) {
		const pending = this.workspaceCreations.get(principal.userId);
		if (pending?.state === "ready" && pending.reservation === principal.workspaceReservation) {
			this.workspaceCreations.delete(principal.userId);
		}
	}
	/** Only the carrier that admitted a create may release a failed dispatch. */
	failWorkspaceCreation(principal) {
		if (this.workspaceCreations.get(principal.userId)?.state === "dispatching") this.workspaceCreations.delete(principal.userId);
	}
	/**
	* Check whether a non-administrator member may create a Workspace in one group.
	* @param principal - acting principal.
	* @param scopeId - target group scope identifier.
	* @returns whether creation is allowed.
	*/
	canCreateWorkspace(principal, scopeId) {
		if (isAdministrator(principal) || scopeId === PERSONAL_SCOPE_ID) return false;
		try {
			this.requireVisibleGroup(principal, scopeId);
			return true;
		} catch {
			return false;
		}
	}
	/**
	* Check whether the principal may change group Workspace registry metadata.
	* @param principal - acting principal.
	* @param workspaceId - target Workspace.
	* @returns whether the principal owns the assigned group.
	*/
	canManageWorkspace(principal, workspaceId) {
		const record = this.workspaces.get(workspaceId);
		if (record?.kind !== "group" || isAdministrator(principal)) return false;
		return this.directory.groupsOf(principal.userId).find((candidate) => String(candidate.groupId) === record.groupId)?.ownerId === principal.userId;
	}
	/** A named create may change a reusable blank Session before the gateway returns. */
	async authorizeNamedCreation(principal, workspace, sessionId) {
		const registry = this.workspaceRegistry();
		const denial = { code: "not-session-owner", message: "This Session cannot be reused in the selected Workspace." };
		if (!nonemptyId(sessionId)) return denial;
		const existing = this.sessions.get(sessionId);
		if (existing !== void 0) {
			if (scopeIdOf(existing) !== workspace.scopeId || !this.canWrite(principal, sessionId) ||
				!registry.get(workspace.workspaceId)?.sessionIds.includes(sessionId)) return denial;
			return;
		}
		// Absence from the enterprise ledger alone is not proof of a new ID.
		const live = this.ctx.get("sessions");
		const persistence = this.ctx.get("sessionPersistence");
		if (!live || !persistence || live.get(sessionId) || registry.archivedSessionIds.includes(sessionId) ||
			registry.list().some(row => row.sessionIds.includes(sessionId))) return denial;
		try {
			if (await persistence.stat(sessionId)) return denial;
		} catch {
			return { code: "session-unavailable", message: "Cannot verify Session ownership." };
		}
		const current = this.visibleWorkspace(principal, workspace.workspaceId);
		if (!current || current.readOnly || current.scopeId !== workspace.scopeId) return denial;
	}
	/**
	* Record a newly created Session from its already-authorized Workspace.
	* @param principal - immutable Session creator.
	* @param sessionId - new Session id.
	* @param workspaceId - primary Workspace determining visibility.
	* @returns the fixed access record and caller write status.
	*/
	async recordCreatedSession(principal, sessionId, workspaceId) {
		const workspace = this.workspaces.get(workspaceId);
		if (workspace === void 0) throw new Error("[workspace-unassigned] Select an available Workspace first.");
		let record;
		if (workspace.kind === "personal") {
			if (workspace.ownerId !== principal.userId) throw new Error("[workspace-not-readable] This Personal Workspace belongs to another account.");
			record = {
				ownerId: principal.userId,
				visibility: "personal-private",
				createdAt: (/* @__PURE__ */ new Date()).toISOString()
			};
		} else {
			if (isAdministrator(principal)) throw new Error("[workspace-read-only] Administrators may not create Sessions in group Workspaces.");
			this.requireVisibleGroup(principal, workspace.groupId);
			record = {
				ownerId: principal.userId,
				groupId: workspace.groupId,
				visibility: "group-shared",
				createdAt: (/* @__PURE__ */ new Date()).toISOString()
			};
		}
		const existing = this.sessions.get(sessionId);
		if (existing !== void 0) {
			const sameGroup = existing.visibility === "personal-private" ? record.visibility === "personal-private" : record.visibility === "group-shared" && existing.groupId === record.groupId;
			if (existing.ownerId !== record.ownerId || existing.visibility !== record.visibility || !sameGroup) throw new Error("[session-access-conflict] The Session already has different access ownership.");
			return this.requireSessionFields(principal, sessionId, existing);
		}
		await this.sessions.put(sessionId, record);
		return this.requireSessionFields(principal, sessionId, record);
	}
	/**
	* Remove a just-reserved Session record when creation fails before publication.
	* @param principal - principal that reserved the Session.
	* @param sessionId - failed Session id.
	*/
	async rollbackCreatedSession(principal, sessionId) {
		if (this.sessions.get(sessionId)?.ownerId === principal.userId) await this.sessions.delete(sessionId);
	}
	/**
	* Give a fork the source Session's access scope with the forking creator as owner.
	* @param principal - source Session's sole writer.
	* @param sourceSessionId - visible source Session.
	* @param childSessionId - fork receiving the copied scope.
	*/
	async recordFork(principal, sourceSessionId, childSessionId) {
		const source = this.sessions.get(sourceSessionId);
		if (source === void 0 || !this.canWrite(principal, sourceSessionId)) throw new Error("[not-session-owner] Only the Session creator may fork it.");
		if (this.sessions.get(childSessionId) !== void 0) return;
		await this.sessions.put(childSessionId, source.visibility === "personal-private" ? {
			ownerId: principal.userId,
			visibility: source.visibility,
			createdAt: (/* @__PURE__ */ new Date()).toISOString()
		} : {
			ownerId: principal.userId,
			groupId: source.groupId,
			visibility: source.visibility,
			createdAt: (/* @__PURE__ */ new Date()).toISOString()
		});
	}
	/**
	* Check whether one principal can see one Session.
	* @param principal - viewing principal; `undefined` fails closed.
	* @param sessionId - target Session.
	* @returns whether the Session is visible.
	*/
	canRead(principal, sessionId) {
		if (principal === void 0) return false;
		const record = this.sessions.get(sessionId);
		if (record === void 0) return false;
		if (record.visibility === "personal-private") return record.ownerId === principal.userId;
		if (isAdministrator(principal)) return true;
		return this.directory.groupsOf(principal.userId).some((group) => String(group.groupId) === record.groupId);
	}
	/**
	* Check whether one principal is the Session's sole writer.
	* @param principal - acting principal; `undefined` fails closed.
	* @param sessionId - target Session.
	* @returns whether the principal may mutate it.
	*/
	canWrite(principal, sessionId) {
		if (principal === void 0) return false;
		const record = this.sessions.get(sessionId);
		if (record === void 0 || record.ownerId !== principal.userId) return false;
		if (record.visibility === "personal-private") return true;
		if (isAdministrator(principal)) return false;
		return this.directory.groupsOf(principal.userId).some((group) => String(group.groupId) === record.groupId);
	}
	/** Resolve the generic Consumer projection for one visible Session. */
	sessionFields(principal, sessionId) {
		const record = this.sessions.get(sessionId);
		if (record === void 0 || !this.canRead(principal, sessionId)) return void 0;
		return {
			scopeId: scopeIdOf(record),
			writable: this.canWrite(principal, sessionId)
		};
	}
	/**
	* Build group-shared library rows visible to one principal.
	* @param principal - member or read-all administrator.
	* @param sessions - titles and update times keyed by Session id.
	* @param nameOf - display-name resolver for creator ids.
	* @returns visible shared rows ordered by most recent update.
	*/
	libraryRows(principal, sessions, nameOf) {
		const administrator = isAdministrator(principal);
		const membership = new Set(this.directory.groupsOf(principal.userId).map((group) => String(group.groupId)));
		const groupNames = new Map(this.directory.allGroups().map((group) => [String(group.groupId), group.name]));
		const rows = [];
		for (const [sessionId, summary] of sessions) {
			const record = this.sessions.get(sessionId);
			if (record?.visibility !== "group-shared") continue;
			if (!administrator && !membership.has(record.groupId)) continue;
			rows.push({
				sessionId,
				title: summary.title,
				updatedAt: summary.updatedAt,
				ownerName: nameOf(record.ownerId),
				groupId: record.groupId,
				groupName: groupNames.get(record.groupId) ?? record.groupId
			});
		}
		return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}
	/**
	* Read one Session's fixed ownership record without granting write access.
	* @param sessionId - target Session.
	* @returns the ownership view, or `undefined` when unrecorded.
	*/
	shareView(sessionId) {
		const record = this.sessions.get(sessionId);
		if (record === void 0) return void 0;
		return this.sessionView(void 0, sessionId, record);
	}
	/**
	* List group-shared Sessions created by one user.
	* @param userId - immutable creator id.
	* @returns the creator's group-shared Session views.
	*/
	myShares(userId) {
		const out = [];
		for (const [sessionId, record] of this.sessions.entries()) {
			if (record.ownerId !== userId || record.visibility !== "group-shared") continue;
			out.push({
				sessionId,
				ownerId: record.ownerId,
				groupId: record.groupId,
				visibility: record.visibility,
				writable: true
			});
		}
		return out;
	}
	workspaceView(principal, workspaceId, record) {
		if (record.kind === "personal") {
			if (record.ownerId !== principal.userId) throw new Error("[workspace-not-readable] This Personal Workspace belongs to another account.");
			return {
				workspaceId,
				scopeId: PERSONAL_SCOPE_ID,
				readOnly: false
			};
		}
		const group = this.requireVisibleGroup(principal, record.groupId);
		return {
			workspaceId,
			scopeId: String(group.groupId),
			readOnly: isAdministrator(principal)
		};
	}
	requireVisibleGroup(principal, groupId) {
		const group = (isAdministrator(principal) ? this.directory.allGroups() : this.directory.groupsOf(principal.userId)).find((candidate) => candidate.groupId === groupId);
		if (group === void 0) throw new Error("[group-not-readable] The selected group is not available to this account.");
		return group;
	}
	sessionView(principal, sessionId, record) {
		const writable = principal !== void 0 && this.canWrite(principal, sessionId);
		return record.visibility === "personal-private" ? {
			sessionId,
			ownerId: record.ownerId,
			visibility: record.visibility,
			writable
		} : {
			sessionId,
			ownerId: record.ownerId,
			groupId: record.groupId,
			visibility: record.visibility,
			writable
		};
	}
	requireSessionFields(principal, sessionId, record) {
		return {
			scopeId: scopeIdOf(record),
			writable: this.canWrite(principal, sessionId)
		};
	}
	/** Assign unrecorded Sessions that the Workspace registry accounts to one Personal Workspace. */
	async adoptPersonalSessions(workspaceId, ownerId) {
		const workspace = this.workspaceRegistry().get(workspaceId);
		if (workspace === void 0) throw new Error(`[personal-workspace-conflict] Personal Workspace '${workspaceId}' is missing from the registry.`);
		const createdAt = (/* @__PURE__ */ new Date()).toISOString();
		for (const sessionId of workspace.sessionIds) {
			if (this.sessions.get(sessionId) !== void 0) continue;
			await this.sessions.put(sessionId, {
				ownerId,
				visibility: "personal-private",
				createdAt
			});
		}
	}
	workspaceRegistry() {
		const registry = this.ctx.get("workspaceRegistry");
		if (registry === void 0) throw new Error("session-access: workspaceRegistry is unavailable");
		return registry;
	}
};
//#endregion
//#region lib/types/remote.js
/**
* The Session library Remote surface: a member's own group-shared Sessions
* and the group-scoped library rows. Group scope is fixed when a Session is
* created. Each call reads the request principal and fails closed without one.
* @module @duiba/dsh-host-session-access-enterprise/src/remote
*/
var __runInitializers = function(thisArg, initializers, value) {
	var useValue = arguments.length > 2;
	for (var i = 0; i < initializers.length; i++) value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
	return useValue ? value : void 0;
};
var __esDecorate = function(ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
	function accept(f) {
		if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected");
		return f;
	}
	var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
	var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
	var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
	var _, done = false;
	for (var i = decorators.length - 1; i >= 0; i--) {
		var context = {};
		for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
		for (var p in contextIn.access) context.access[p] = contextIn.access[p];
		context.addInitializer = function(f) {
			if (done) throw new TypeError("Cannot add initializers after decoration has completed");
			extraInitializers.push(accept(f || null));
		};
		var result = (0, decorators[i])(kind === "accessor" ? {
			get: descriptor.get,
			set: descriptor.set
		} : descriptor[key], context);
		if (kind === "accessor") {
			if (result === void 0) continue;
			if (result === null || typeof result !== "object") throw new TypeError("Object expected");
			if (_ = accept(result.get)) descriptor.get = _;
			if (_ = accept(result.set)) descriptor.set = _;
			if (_ = accept(result.init)) initializers.unshift(_);
		} else if (_ = accept(result)) if (kind === "field") initializers.unshift(_);
		else descriptor[key] = _;
	}
	if (target) Object.defineProperty(target, contextIn.name, descriptor);
	done = true;
};
/** Typed rejection carrying a stable wire code for the client surfaces. */
var ShareError = class extends Error {
	constructor(code, message) {
		super(`[${code}] ${message}`);
		this.name = "ShareError";
	}
};
/** The authenticated principal of the current request, or fail closed. */
function requirePrincipal(ctx) {
	const principal = ctx.auth.currentPrincipal();
	if (principal === void 0) throw new ShareError("unauthenticated", "Sign in first.");
	return principal;
}
/** The visibility authority, or a typed rejection when absent. */
function requireAccess(ctx) {
	const access = ctx.get("sessionAccess");
	if (!(access instanceof EnterpriseSessionAccessService)) throw new ShareError("unavailable", "The Enterprise Session-access Provider is not mounted in this deployment.");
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
			_myShares_decorators = [Remote("myShares")];
			_sessionAccess_decorators = [Remote("sessionAccess")];
			_workspaceCreationScopes_decorators = [Remote("workspaceCreationScopes")];
			_beginWorkspaceCreation_decorators = [Remote("beginWorkspaceCreation")];
			_cancelWorkspaceCreation_decorators = [Remote("cancelWorkspaceCreation")];
			_library_decorators = [Remote("library")];
			__esDecorate(this, null, _myShares_decorators, {
				kind: "method",
				name: "myShares",
				static: false,
				private: false,
				access: {
					has: (obj) => "myShares" in obj,
					get: (obj) => obj.myShares
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _sessionAccess_decorators, {
				kind: "method",
				name: "sessionAccess",
				static: false,
				private: false,
				access: {
					has: (obj) => "sessionAccess" in obj,
					get: (obj) => obj.sessionAccess
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _workspaceCreationScopes_decorators, {
				kind: "method",
				name: "workspaceCreationScopes",
				static: false,
				private: false,
				access: {
					has: (obj) => "workspaceCreationScopes" in obj,
					get: (obj) => obj.workspaceCreationScopes
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _beginWorkspaceCreation_decorators, {
				kind: "method",
				name: "beginWorkspaceCreation",
				static: false,
				private: false,
				access: {
					has: (obj) => "beginWorkspaceCreation" in obj,
					get: (obj) => obj.beginWorkspaceCreation
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _cancelWorkspaceCreation_decorators, {
				kind: "method",
				name: "cancelWorkspaceCreation",
				static: false,
				private: false,
				access: {
					has: (obj) => "cancelWorkspaceCreation" in obj,
					get: (obj) => obj.cancelWorkspaceCreation
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _library_decorators, {
				kind: "method",
				name: "library",
				static: false,
				private: false,
				access: {
					has: (obj) => "library" in obj,
					get: (obj) => obj.library
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			if (_metadata) Object.defineProperty(this, Symbol.metadata, {
				enumerable: true,
				configurable: true,
				writable: true,
				value: _metadata
			});
		}
		static inject = [
			"sessionAccess",
			"auth",
			"authDirectory",
			"sessions"
		];
		constructor(ctx) {
			super(ctx, "sessionAccessRemote");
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
			if (fields === void 0) throw new ShareError("not-found", "Session not found.");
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
			} catch (error) {
				throw new ShareError("workspace-create-rejected", error instanceof Error ? error.message : String(error));
			}
		}
		/** Cancel a reserved Workspace creation after directory selection is dismissed. */
		cancelWorkspaceCreation() {
			const principal = requirePrincipal(this.ctx);
			requireAccess(this.ctx).cancelWorkspaceCreation(principal);
		}
		/**
		* The library rows the acting user can browse: sessions shared into the
		* user's groups, preferring live titles over cold persistence snapshots.
		* @returns shared library rows ordered by most recent update.
		*/
		async library() {
			const principal = requirePrincipal(this.ctx);
			const access = requireAccess(this.ctx);
			const persistence = this.ctx.get("sessionPersistence");
			const sessions = /* @__PURE__ */ new Map();
			for (const session of this.ctx.sessions.list()) {
				if (access.sessions.get(session.id)?.visibility !== "group-shared" || !access.canRead(principal, session.id)) continue;
				const events = await session.readEvents();
				sessions.set(session.id, {
					title: sessionTitle(events),
					updatedAt: new Date(events.at(-1)?.time ?? session.header.createdAt).toISOString()
				});
			}
			if (persistence !== void 0) for (const { header } of await persistence.list()) {
				if (sessions.has(header.id)) continue;
				sessions.set(header.id, {
					title: "",
					updatedAt: new Date(header.createdAt).toISOString()
				});
			}
			const displayNames = new Map(this.ctx.authDirectory.listUsers().filter((user) => user.displayName !== void 0).map((user) => [user.userId, user.displayName]));
			const nameOf = (ownerId) => {
				if (ownerId === "system") return "system";
				return displayNames.get(ownerId) ?? ownerId;
			};
			return access.libraryRows(principal, sessions, nameOf);
		}
	};
})();
//#endregion
//#region lib/types/index.js
/**
* The session-access plugin: mounts the visibility service, wires the auth
* provider's group-membership resolver into it, and registers the session
* authorization policy on the auth seam. List and search filter their result
* rows; target reads require visibility, while every mutation requires the
* acting principal to be the Session's sole creator.
* @module @duiba/dsh-host-session-access-enterprise
*/
/** Session index reads perform their own per-row filtering. */
const SESSION_INDEX_READS = new Set(["session/list", "session/search"]);
/** These rc.1 reads require a target, unlike optional session-scoped discovery calls. */
const NATIVE_READS = new Set(["session/state", "session/wait", "session/projections", "session/page", "session/events"]);
const SESSION_TARGET_READS = new Set([
	...NATIVE_READS,
	"sessionAccessRemote/sessionAccess",
	"skills/list",
	"commands/list",
	"messageFeedback/list",
	"dynamicCordisRunner/getClientCode",
	"subagents/prompt",
]);
/** Non-session domains whose operation mutates one named Session. */
const SESSION_TARGET_WRITES = new Set([
	"agentPresets/select",
	"commands/execute",
	"goals/create",
	"goals/edit",
	"goals/pause",
	"goals/resume",
	"goals/complete",
	"goals/clear",
	"messageFeedback/put",
	"messageFeedback/delete",
	"dynamicCordisRunner/reportClientGuardFailure",
	"dynamicCordisRunner/reportRenderFailure",
	"dynamicCordisRunner/resolveInspectQuery",
	"dynamicCordisRunner/resolveRequestRun",
	"dynamicCordisRunner/runHostHalf",
	"dynamicCordisRunner/settleUserRun",
	"dynamicCordisRunner/stopFromPanel",
	"dynamicCordisRunner/undefineFromPanel",
	"dynamicCordisRunner/invoke",
	"workspace/insertSessionBefore",
	"workspace/archiveSession",
	"subagents/prompt",
	"subagents/interruptByUser",
]);
/** Enterprise Session-access provider and its host-side policy assembly. */
var EnterpriseSessionAccessProvider = class extends EnterpriseSessionAccessService {
	static inject = [
		"storageDomain",
		"auth",
		"workspaceRegistry"
	];
	static Config = z.object({ personalWorkspaceRoot: z.string().required() });
	/** Open the authority domain before exposing its policies and Remote service. */
	async [Service.init]() {
		await super[Service.init]();
		this.ctx.inject(["authDirectory"], (directoryCtx) => {
			const directory = directoryCtx.authDirectory;
			this.setDirectoryResolver({
				groupsOf: (userId) => directory.listGroupsOf(userId),
				allGroups: () => directory.listAllGroups()
			});
			Promise.all(directory.listUsers().map((user) => this.ensurePersonalWorkspace(String(user.userId)))).catch((error) => {
				this.ctx.logger.error("session-access: Personal Workspace provisioning failed: %s", error instanceof Error ? error.message : String(error));
			});
		});
		// Forwarded-event answers (approval/question) settle through the gateway's
		// interceptor dispatch, which checks Peer identity but not enterprise
		// session access: every answering owner stream receives every pending
		// waterfall. This policy binds settlement to the event's target Session
		// (the Agent identity IS the sessionId) using the same visibility rules
		// as every other read.
		this.ctx.effect(() => this.ctx.auth.registerEventAnswerPolicy((event, principal) => {
			if (principal === void 0) return {
				code: "unauthenticated",
				message: "Sign in first."
			};
			// Approvals and questions are consequential writes: only the sole
			// writer of the target Session may settle them. Group readers and
			// auditing administrators see the Session but may not answer.
			if (this.canWrite(principal, String(event.agentId))) return void 0;
			return {
				code: "session-not-writable",
				message: "Only the Session creator may answer this request."
			};
		}), "session-access: event answer authorization");
		this.ctx.effect(() => this.ctx.auth.registerPolicy((endpoint, payload, principal) => {
			// Unlike optional discovery methods these take mandatory, direct
			// targets. Never authorize a nested alias that Harness won't use.
			if (endpoint === "fileUploads/upload") {
				const id = nonemptyId(payload?.agentId);
				if (!id || !principal) return {
					code: "not-session-owner",
					message: "Only the Session creator may modify this Session."
				};
				return decideSessionWrite(this, id, principal);
			}
			if (endpoint === "sessionStatus/mark") {
				const id = nonemptyId(payload?.sessionId);
				if (id && this.canRead(principal, id)) return;
				return { code: "session-not-readable", message: "This session is not available to the current account." };
			}
			if (endpoint === "userQuestions/answer") {
				const id = nonemptyId(payload?.agentId);
				if (id && this.canWrite(principal, id)) return;
				return { code: "session-not-writable", message: "Only the Session creator may answer this request." };
			}
			if (!(endpoint.startsWith("session/") || endpoint.startsWith("workspace/") || SESSION_TARGET_READS.has(endpoint) || SESSION_TARGET_WRITES.has(endpoint) || endpoint === "dynamicCordisRunner/inventory")) return void 0;
			if (principal === void 0) return {
				code: "unauthenticated",
				message: "Sign in first."
			};
			if (endpoint === ATTACHMENT_RPC) {
				const request = attachmentRequest(payload);
				if (request && this.canRead(principal, request.sessionId) === true) return;
				return ATTACHMENT_DENIAL;
			}
			if (isSessionMutation(endpoint)) return decideSessionWrite(this, mutationTarget(payload), principal);
			if (SESSION_INDEX_READS.has(endpoint)) return void 0;
			if (endpoint === "dynamicCordisRunner/inventory") return;
			if (endpoint === "session/create") {
				const workspaceId = fieldOf(payload, "workspaceId");
				if (workspaceId === void 0) return {
					code: "workspace-required",
					message: "Select a Workspace before creating a Session."
				};
				const workspace = this.visibleWorkspace(principal, workspaceId);
				if (workspace !== void 0 && !workspace.readOnly) {
					const sessionId = payload?.request?.sessionId;
					if (sessionId === void 0) return;
					return this.authorizeNamedCreation(principal, workspace, sessionId);
				}
				if (workspace !== void 0) return {
					code: "workspace-read-only",
					message: "This Workspace is read-only for the current account."
				};
				return {
					code: "workspace-not-readable",
					message: "This Workspace is not available to the current account."
				};
			}
			if (SESSION_TARGET_WRITES.has(endpoint)) {
				const sessionId = targetSessionId(endpoint, payload);
				if (sessionId === void 0) return void 0;
				return decideSessionWrite(this, sessionId, principal);
			}
			if (endpoint.startsWith("workspace/")) {
				if (endpoint === "workspace/create") {
					const scopeId = fieldOf(payload, "scopeId");
					if (this.admitWorkspaceCreation(principal, scopeId)) return void 0;
					return {
						code: "workspace-read-only",
						message: "Select a writable scope for this Workspace."
					};
				}
				const workspaceId = fieldOf(payload, "workspaceId");
				if (workspaceId !== void 0 && this.canManageWorkspace(principal, workspaceId)) return void 0;
				return {
					code: "workspace-read-only",
					message: "Only the group owner may change this Workspace."
				};
			}
			const sessionId = targetSessionId(endpoint, payload, this, principal);
			if (sessionId === void 0 && !NATIVE_READS.has(endpoint)) return void 0;
			if (SESSION_TARGET_READS.has(endpoint)) {
				if (sessionId !== void 0 && this.canRead(principal, sessionId)) return void 0;
				return {
					code: "session-not-readable",
					message: "This session is not available to the current account."
				};
			}
			return decideSessionWrite(this, sessionId, principal);
		}), "session-access: RPC authorization");
		this.ctx.plugin(SessionAccessGateway);
	}
};
/**
* Decide one mutation after its target Session has been extracted.
*/
function decideSessionWrite(access, sessionId, principal) {
	if (sessionId !== void 0 && access.canWrite(principal, sessionId)) return void 0;
	return {
		code: "not-session-owner",
		message: "Only the Session creator may modify this Session."
	};
}
/** Extract one string field from the business arguments' request object. */
function fieldOf(payload, field) {
	// rc.1 session RPCs carry one named `request` parameter, so the business
	// args are {request: {...}}; read that object first. Flat payloads (older
	// carriers, direct calls) keep the envelope scan as a fallback.
	const args = payload !== null && typeof payload === "object" ? payload : {};
	const request = "request" in args ? args.request : void 0;
	if (request !== null && typeof request === "object" && typeof request[field] === "string") return request[field];
	for (const record of rpcBodies(payload)) if (typeof record[field] === "string") return record[field];
}
/** Extract a nested string field from the business arguments' request object. */
function nestedFieldOf(payload, parent, field) {
	const args = payload !== null && typeof payload === "object" ? payload : {};
	const request = "request" in args ? args.request : void 0;
	if (request !== null && typeof request === "object") {
		const nested = request[parent];
		if (nested !== null && typeof nested === "object" && typeof nested[field] === "string") return nested[field];
	}
	for (const record of rpcBodies(payload)) {
		const nested = record[parent];
		if (nested !== null && typeof nested === "object") {
			const value = nested[field];
			if (typeof value === "string") return value;
		}
	}
}
/** Enumerate the business payload positions accepted by both auth call sites. */
function rpcBodies(payload) {
	if (payload === null || typeof payload !== "object") return [];
	const bodies = [];
	const pending = [payload];
	while (pending.length > 0) {
		const record = pending.shift();
		if (record === void 0) break;
		bodies.push(record);
		for (const field of ["payload", "args"]) {
			const nested = record[field];
			if (nested !== null && typeof nested === "object") pending.push(nested);
		}
		if (record.result !== null && typeof record.result === "object") {
			const value = record.result.value;
			if (value !== null && typeof value === "object") pending.push(value);
		}
	}
	return bodies;
}
/** Resolve the authorization Session for each controlled RPC family. */
function targetSessionId(endpoint, payload, access, principal) {
	if (NATIVE_READS.has(endpoint)) {
		const request = payload?.request;
		if (endpoint !== "session/page" && endpoint !== "session/events") return nonemptyId(request?.sessionId);
		const target = resolveHistoryAddress(request?.address);
		if (!target || (target.authorityId !== target.logId && !allowsChildLedger(access, principal, target.logId))) return;
		return target.authorityId;
	}
	if (endpoint.startsWith("subagents/")) return fieldOf(payload, "parentSessionId");
	if (endpoint.startsWith("commands/") || endpoint.startsWith("goals/") || endpoint.startsWith("dynamicCordisRunner/")) return fieldOf(payload, "agentId");
	if (endpoint.startsWith("messageFeedback/")) return nestedFieldOf(payload, "request", "sessionId");
	return fieldOf(payload, "sessionId");
}
//#endregion
export { EnterpriseSessionAccessService, SessionAccessGateway, SessionAccessService, EnterpriseSessionAccessProvider as default, sessionAccessDomainSpec };
