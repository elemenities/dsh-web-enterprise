import { nonemptyId } from "./stream-access.js";

const SESSION_MUTATIONS = new Set([
	"session/rename",
	"session/fork",
	"session/selectModel",
	"session/prompt",
	"session/updateQueue",
	"session/cancel",
]);

export function isSessionMutation(method) {
	return SESSION_MUTATIONS.has(method);
}

function hasField(value, key) {
	return value !== null && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, key);
}

/** Only the named request in the already unwrapped business arguments selects the source. */
export function mutationTarget(args) {
	if (!hasField(args, "request")) return;
	const { request } = args;
	if (hasField(request, "sessionId")) return nonemptyId(request.sessionId);
}
