import { allowsChildLedger, nonemptyId, resolveHistoryAddress } from "./stream-access.js";
import { READ_DENIAL } from "./session-mutations.js";

// No namespace grants. The account and group services enforce their own
// per-action permissions; this list only permits reaching those exact actions.
const operations = new Set([
	"authAdmin/users",
	"authAdmin/createUser",
	"authAdmin/updateUser",
	"authAdmin/setUserPassword",
	"authAdmin/deleteUser",
	"authAdmin/changeOwnPassword",
	"authAdmin/roles",
	"authAdmin/permissions",
	"authAdmin/createRole",
	"authAdmin/updateRole",
	"authAdmin/deleteRole",
	"authAdmin/allGroups",
	"authAdmin/deleteGroup",
	"authGroups/myGroups",
	"authGroups/createGroup",
	"authGroups/renameGroup",
	"authGroups/addMember",
	"authGroups/removeMember",
	"sessionAccessRemote/myShares",
	"sessionAccessRemote/library",
	"sessionAccessRemote/workspaceCreationScopes",
	"sessionAccessRemote/beginWorkspaceCreation",
	"sessionAccessRemote/cancelWorkspaceCreation",
	"directoryPicker/list",
	"directoryPicker/pick",
	"directoryPicker/createDirectory",
	"session/list",
	"session/state",
	"session/wait",
	"session/projections",
	"session/page",
	"session/events",
	"sessionStatus/mark",
	"userQuestions/answer",
	"dynamicCordisRunner/inventory",
	"$events/result",
]);

export function isGenericRpc(endpoint) {
	return operations.has(endpoint);
}

// Called by the registered policy, at dispatch, and again through delivery.
// History reads require the parent grant AND no conflicting child ledger.
export function genericDecision(access, principal, endpoint, args) {
	if (!principal || !isGenericRpc(endpoint)) return;
	switch (endpoint) {
		case "session/page":
		case "session/events": {
			const target = resolveHistoryAddress(args.request?.address);
			return target &&
				access.canRead(principal, target.authorityId) === true &&
				(target.logId === target.authorityId || allowsChildLedger(access, principal, target.logId))
				? true
				: READ_DENIAL;
		}
		case "session/state":
		case "session/wait":
		case "session/projections":
		case "sessionStatus/mark": {
			const id = nonemptyId(endpoint === "sessionStatus/mark" ? args.sessionId : args.request?.sessionId);
			return id && access.canRead(principal, id) === true ? true : READ_DENIAL;
		}
		case "userQuestions/answer":
			return nonemptyId(args.agentId) && access.canWrite(principal, args.agentId) === true
				? true
				: { code: "session-not-writable", message: "Only the Session creator may answer this request." };
		default:
			return true;
	}
}

export function visibleResult(providers, principal, endpoint, value) {
	const access = providers.sessionAccess;
	switch (endpoint) {
		case "session/list":
			return value.items.every((row) => access.canRead(principal, row.sessionId));
		case "dynamicCordisRunner/inventory":
			return value.every((row) => access.canRead(principal, row.agentId));
		case "sessionAccessRemote/myShares":
		case "sessionAccessRemote/library":
			return value.every((row) => access.canRead(principal, row.sessionId));
		case "sessionAccessRemote/workspaceCreationScopes":
			return value.every((row) => access.canCreateWorkspace(principal, row.scopeId));
		case "authGroups/myGroups": {
			const groups = providers.authDirectory.listGroupsOf(principal.userId);
			return value.every((row) => groups.some((group) => group.groupId === row.groupId));
		}
		default:
			return true;
	}
}
