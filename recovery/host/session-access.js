import { EnterpriseSessionAccessService } from "./access/ownership.js";
import z from "@deepseek-ai/schemastery";
import { Service } from "@deepseek-ai/cordis";
import { nonemptyId } from "./stream-access.js";
import {
	unaryTargetRule,
	unaryTarget,
	READ_DENIAL,
	canMoveSession,
	creationWorkspace,
	WORKSPACE_REQUIRED,
	workspaceCreateScope,
	canManageTarget,
	WORKSPACE_DENIAL,
} from "./session-mutations.js";
import { isGenericRpc, genericDecision } from "./rpc-access.js";
import { isWebSettingsOperation } from "./web-settings.js";
import { ATTACHMENT_RPC, attachmentRequest, ATTACHMENT_DENIAL } from "./session-attachments.js";
import { SessionAccessGateway } from "./access/gateway.js";
import { SessionAccessService } from "../core/session-access.js";
import { sessionAccessDomainSpec } from "./access/domain.js";

/**
 * The session-access plugin: mounts the visibility service, wires the auth
 * provider's group-membership resolver into it, and registers the session
 * authorization policy on the auth seam. Session lists filter their result
 * rows; target reads require visibility, while every mutation requires the
 * acting principal to be the Session's sole creator.
 * @module @duiba/dsh-host-session-access-enterprise
 */
// rc.1 mounts plugin_manager inside multiple native presets. Their nested
// rows are not patch targets. Mask inherited tools and veto dispatch even
// for explicit agent-local definitions, stale calls and programmatic tools.
function restrictProfileChanges(ctx) {
	const deny = ["plugin_manager"];
	ctx.tools.guard(({ name }) =>
		name === "plugin_manager"
			? {
					reason: "Profile changes are unavailable in the enterprise web runtime.",
					info: { name: "AccessError", code: "PROFILE_CHANGE_DENIED" },
				}
			: undefined,
	);
	const masks = new Map();
	function restrict(agent) {
		if (!masks.has(agent)) masks.set(agent, agent.ctx.tools.restrict({ deny }));
	}
	ctx.on("agent/created", ({ agent }) => restrict(agent), { global: true });
	ctx.on(
		"agent/disposed",
		({ agent }) => {
			masks.get(agent)?.();
			masks.delete(agent);
		},
		{ global: true },
	);
	ctx.effect(
		() => () => {
			for (const dispose of masks.values()) dispose();
			masks.clear();
		},
		"session-access: agent tool restrictions",
	);
	for (const agent of ctx.agents.list()) restrict(agent);
}

/** Enterprise Session-access provider and its host-side policy assembly. */
class EnterpriseSessionAccessProvider extends EnterpriseSessionAccessService {
	static inject = ["agents", "tools", "storageDomain", "auth", "workspaceRegistry"];
	static Config = z.object({ personalWorkspaceRoot: z.string().required() });
	/** Open the authority domain before exposing its policies and Remote service. */
	async [Service.init]() {
		await super[Service.init]();
		restrictProfileChanges(this.ctx);
		this.ctx.inject(["authDirectory"], (directoryCtx) => {
			const directory = directoryCtx.authDirectory;
			this.setDirectoryResolver({
				groupsOf: (userId) => directory.listGroupsOf(userId),
				allGroups: () => directory.listAllGroups(),
			});
			Promise.all(
				directory.listUsers().map((user) => this.ensurePersonalWorkspace(String(user.userId))),
			).catch((error) => {
				this.ctx.logger.error(
					"session-access: Personal Workspace provisioning failed: %s",
					error instanceof Error ? error.message : String(error),
				);
			});
		});
		// Forwarded-event answers (approval/question) settle through the gateway's
		// interceptor dispatch, which checks Peer identity but not enterprise
		// session access: every answering owner stream receives every pending
		// waterfall. This policy binds settlement to the event's target Session
		// (the Agent identity IS the sessionId) using the same visibility rules
		// as every other read.
		this.ctx.effect(
			() =>
				this.ctx.auth.registerEventAnswerPolicy((event, principal) => {
					if (principal === undefined)
						return {
							code: "unauthenticated",
							message: "Sign in first.",
						};
					// Approvals and questions are consequential writes: only the sole
					// writer of the target Session may settle them. Group readers and
					// auditing administrators see the Session but may not answer.
					if (this.canWrite(principal, String(event.agentId))) return undefined;
					return {
						code: "session-not-writable",
						message: "Only the Session creator may answer this request.",
					};
				}),
			"session-access: event answer authorization",
		);
		this.ctx.effect(
			() =>
				this.ctx.auth.registerPolicy(async (endpoint, payload, principal) => {
					// Unlike optional discovery methods these take mandatory, direct
					// targets. Never authorize a nested alias that Harness won't use.
					if (endpoint === "fileUploads/upload") {
						const id = nonemptyId(payload?.agentId);
						if (!id || !principal)
							return {
								code: "not-session-owner",
								message: "Only the Session creator may modify this Session.",
							};
						return decideSessionWrite(this, id, principal) ?? true;
					}
					const rule = unaryTargetRule(endpoint);
					if (principal === undefined)
						return {
							code: "unauthenticated",
							message: "Sign in first.",
						};
					if (isGenericRpc(endpoint)) return genericDecision(this, principal, endpoint, payload);
					if (isWebSettingsOperation(endpoint)) return true;
					if (endpoint === ATTACHMENT_RPC) {
						const request = attachmentRequest(payload);
						if (request && this.canRead(principal, request.sessionId) === true) return true;
						return ATTACHMENT_DENIAL;
					}
					if (rule) {
						const id = unaryTarget(rule, payload);
						if (rule.permission === "canRead")
							return id && this.canRead(principal, id) ? true : READ_DENIAL;
						const denial = decideSessionWrite(this, id, principal);
						if (denial) return denial;
						if (
							endpoint === "workspace/insertSessionBefore" &&
							!canMoveSession(this, principal, payload.request)
						) {
							return decideSessionWrite(this, undefined, principal);
						}
						return true;
					}
					if (endpoint === "session/create") {
						const workspaceId = creationWorkspace(payload);
						if (!workspaceId) return WORKSPACE_REQUIRED;
						const workspace = this.visibleWorkspace(principal, workspaceId);
						if (workspace !== undefined && !workspace.readOnly) {
							const sessionId = payload?.request?.sessionId;
							if (sessionId === undefined) return true;
							return (await this.authorizeNamedCreation(principal, workspace, sessionId)) ?? true;
						}
						if (workspace !== undefined)
							return {
								code: "workspace-read-only",
								message: "This Workspace is read-only for the current account.",
							};
						return {
							code: "workspace-not-readable",
							message: "This Workspace is not available to the current account.",
						};
					}
					if (endpoint === "workspace/create") {
						const scopeId = workspaceCreateScope(payload);
						if (scopeId !== null && this.admitWorkspaceCreation(principal, scopeId)) return true;
						return {
							code: "workspace-read-only",
							message: "Select a writable scope for this Workspace.",
						};
					}
					if (endpoint.startsWith("workspace/")) {
						return canManageTarget(this, principal, endpoint, payload) ? true : WORKSPACE_DENIAL;
					}
				}),
			"session-access: RPC authorization",
		);
		this.ctx.plugin(SessionAccessGateway);
	}
}

/**
 * Decide one mutation after its target Session has been extracted.
 */
function decideSessionWrite(access, sessionId, principal) {
	if (sessionId !== undefined && access.canWrite(principal, sessionId)) return undefined;
	return {
		code: "not-session-owner",
		message: "Only the Session creator may modify this Session.",
	};
}

export {
	EnterpriseSessionAccessService,
	SessionAccessGateway,
	SessionAccessService,
	EnterpriseSessionAccessProvider as default,
	sessionAccessDomainSpec,
};
