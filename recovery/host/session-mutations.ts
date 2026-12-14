import { nonemptyId, shape } from "./stream-access.js";

type Principal = { readonly userId: string };

/** Only fields this module actually consumes from the registry row. Membership is opaque. */
type RegistryRow = { readonly sessionIds: readonly unknown[] };

/** Structural slice of the session-access service used by these guards. */
type Access = {
	canRead(principal: Principal, sessionId: unknown): boolean;
	canManageWorkspace(principal: Principal, workspaceId: unknown): boolean;
	visibleWorkspace(
		principal: Principal,
		workspaceId: unknown,
	): { readonly readOnly: boolean } | undefined;
	workspaceRegistry(): { get(workspaceId: unknown): RegistryRow | undefined };
};

type Rule = {
	readonly permission: "canRead" | "canWrite";
	target(args: unknown): string | undefined;
};

function hasField(value: unknown, key: string): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, key);
}

/** Only the named request in the already unwrapped business arguments selects the source. */
export function mutationTarget(args: unknown): string | undefined {
	if (!hasField(args, "request")) return;
	const { request } = args;
	if (hasField(request, "sessionId")) return nonemptyId(request.sessionId);
}

// Validate the target position and permitted siblings, not the native method's
// business data. Only goal creation and editing take a request beside agentId.
const GOAL_FIELDS = ["objective", "maxGoalRounds"];
const REQUEST = ["request"];
const SESSION_ID = ["sessionId"];

function direct(permission: Rule["permission"], key: string, ...optional: string[]): Rule {
	const required = [key];
	return Object.freeze({
		permission,
		target(args: unknown): string | undefined {
			if (!shape(args, required, optional)) return;
			if (Object.hasOwn(args, "request") && !shape(args.request, [], GOAL_FIELDS)) return;
			return nonemptyId(args[key]);
		},
	});
}

function sessionRequest(permission: Rule["permission"], ...fields: string[]): Rule {
	return Object.freeze({
		permission,
		target(args: unknown): string | undefined {
			if (shape(args, REQUEST) && shape(args.request, SESSION_ID, fields)) return nonemptyId(args.request.sessionId);
		},
	});
}

const readAgent = direct("canRead", "agentId");
const readSession = sessionRequest("canRead");
const writeSession = sessionRequest("canWrite");
const changeGoal = direct("canWrite", "agentId", "ref");
const mutation = Object.freeze({ permission: "canWrite" as const, target: mutationTarget });

// Static string-keyed tables; own-key lookup keeps inherited keys out of the vocabulary.
const rules: Record<string, Rule> = {
	"sessionAccessRemote/sessionAccess": direct("canRead", "sessionId"),
	"commands/list": readAgent,
	"goals/get": readAgent,
	"agentPresets/composed": readAgent,
	"skills/list": readSession,

	"commands/execute": direct("canWrite", "agentId", "line", "submittedAttachments"),
	"goals/create": direct("canWrite", "agentId", "request"),
	"goals/edit": direct("canWrite", "agentId", "ref", "request"),
	"goals/pause": changeGoal,
	"goals/resume": changeGoal,
	"goals/complete": changeGoal,
	"goals/clear": changeGoal,
	"agentPresets/select": direct("canWrite", "agentId", "agentPreset"),
	"agentTeams/setEnabled": direct("canWrite", "agentId", "enabled"),
	"permissionPresets/set": sessionRequest("canWrite", "preset"),
	"workspace/insertSessionBefore": sessionRequest("canWrite", "workspaceId", "beforeSessionId"),
	"workspace/archiveSession": sessionRequest("canWrite", "stopActivity"),
	"workspace/unarchiveSession": writeSession,
	"workspace/pinSession": writeSession,
	"workspace/unpinSession": writeSession,

	"session/rename": mutation,
	"session/fork": mutation,
	"session/selectModel": mutation,
	"session/prompt": mutation,
	"session/updateQueue": mutation,
	"session/cancel": mutation,
};

export function unaryTargetRule(endpoint: unknown): Rule | undefined {
	return typeof endpoint === "string" && Object.hasOwn(rules, endpoint) ? rules[endpoint] : undefined;
}

export function unaryTarget(rule: Rule | undefined, args: unknown): string | undefined {
	return rule?.target(args);
}

export const READ_DENIAL = Object.freeze({ code: "session-not-readable", message: "This session is not available to the current account." });
export const WORKSPACE_DENIAL = Object.freeze({ code: "workspace-read-only", message: "Only the group owner may change this Workspace." });
export const WORKSPACE_REQUIRED = Object.freeze({ code: "workspace-required", message: "Select a Workspace before creating a Session." });

const management: Record<string, readonly string[]> = {
	"workspace/rename": ["title"],
	"workspace/delete": [],
	"workspace/insertBefore": ["beforeWorkspaceId"],
};

export function isBoundOperation(endpoint: unknown): boolean {
	return typeof endpoint === "string" && (Object.hasOwn(rules, endpoint) || Object.hasOwn(management, endpoint) ||
		endpoint === "session/create" || endpoint === "workspace/create");
}

export function creationWorkspace(args: unknown): string | undefined {
	if (shape(args, REQUEST) && hasField(args.request, "workspaceId")) return nonemptyId(args.request.workspaceId);
}

export function workspaceCreateScope(args: unknown): string | null | undefined {
	// undefined selects a ready reservation; null is an invalid or ambiguous scope.
	const request = shape(args, REQUEST) ? args.request : args;
	if (!shape(request, [], ["scopeId", "path"])) return null;
	if (Object.hasOwn(request, "scopeId")) return nonemptyId(request.scopeId) ?? null;
}

export function canManageTarget(access: Access, principal: Principal, endpoint: string, args: unknown): boolean {
	const optional = typeof endpoint === "string" && Object.hasOwn(management, endpoint) ? management[endpoint] : undefined;
	if (!optional || !shape(args, REQUEST) || !shape(args.request, ["workspaceId"], optional)) return false;
	const { workspaceId, beforeWorkspaceId } = args.request;
	return !!nonemptyId(workspaceId) && access.canManageWorkspace(principal, workspaceId) &&
		(beforeWorkspaceId === undefined || (!!nonemptyId(beforeWorkspaceId) && access.canManageWorkspace(principal, beforeWorkspaceId)));
}

// The caller already validated the envelope with the insertSessionBefore rule.
export function canMoveSession(access: Access, principal: Principal, request: Record<string, unknown>): boolean {
	const { workspaceId, sessionId, beforeSessionId } = request;
	if (!nonemptyId(workspaceId) || access.visibleWorkspace(principal, workspaceId)?.readOnly !== false) return false;
	const row = access.workspaceRegistry().get(workspaceId);
	return !!row?.sessionIds.includes(sessionId) && (beforeSessionId === undefined ||
		(!!nonemptyId(beforeSessionId) && row.sessionIds.includes(beforeSessionId) && access.canRead(principal, beforeSessionId)));
}