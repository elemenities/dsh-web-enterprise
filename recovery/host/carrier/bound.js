import {
	unaryTargetRule,
	unaryTarget,
	creationWorkspace,
	workspaceCreateScope,
	READ_DENIAL,
	WORKSPACE_DENIAL,
	WORKSPACE_REQUIRED,
	canMoveSession,
	canManageTarget,
} from "../session-mutations.js";
import { refuse, protectResponse } from "../writer-response.js";
import { nonemptyId, projectWorkspaceResult } from "../stream-access.js";
import { sessionCheck, loginStatus, gatewayFailure, rpcResponse } from "./authority.js";
import { providerOf } from "../stream-authority.js";

function sameOwnership(left, right) {
	return (
		left &&
		right &&
		left.ownerId === right.ownerId &&
		left.visibility === right.visibility &&
		left.groupId === right.groupId
	);
}

// Do not authorize a response just because the operation was allowed to start.
// A registry result can contain other sessions and workspaces, even on writes.
function workspaceReceiptVisible(access, principal, value) {
	if (value.workspaceIds)
		return access.filterWorkspaces(principal, value.workspaceIds).length === value.workspaceIds.length;
	if (value.workspace && !access.visibleWorkspace(principal, value.workspace.workspaceId)) return false;
	const ids = value.workspace?.sessionIds ?? value.archivedSessionIds ?? value.pinnedSessionIds;
	return !ids || ids.every((id) => access.canRead(principal, id));
}

async function boundRequest(ctx, request, endpoint, args, rpcId, providers, readPrincipal, peer, caller) {
	const { method } = request;
	const { sessionAccess: access, auth, typertGateway: gateway } = providers;
	const rule = unaryTargetRule(endpoint);
	const target = unaryTarget(rule, args);
	const create = endpoint === "session/create";
	const fork = endpoint === "session/fork";
	const workspace = endpoint.startsWith("workspace/");
	const assign = endpoint === "workspace/create";
	const move = endpoint === "workspace/insertSessionBefore";
	const workspaceId = create ? creationWorkspace(args) : args.request?.workspaceId;
	const namedId = create ? args.request?.sessionId : undefined;
	const anchor = args.request?.beforeSessionId ?? args.request?.beforeWorkspaceId;
	const scope = assign ? workspaceCreateScope(args) : undefined;
	const path = assign ? (args.request ?? args).path : undefined;
	const policy = rule
		? rule.permission === "canRead"
			? READ_DENIAL
			: undefined
		: workspace
			? WORKSPACE_DENIAL
			: undefined;
	const deny = (status) => refuse(status, method, !policy, status === 403 ? policy : undefined);
	if (rule && !target) return deny(403);
	if (create && !workspaceId) return refuse(403, method, false, WORKSPACE_REQUIRED);
	if ((namedId !== undefined && !nonemptyId(namedId)) || scope === null) return deny(403);
	const signal = AbortSignal.any([request.signal, peer.signal]);
	const sourceCheck = rule && sessionCheck(ctx, providers, readPrincipal, peer, target, rule.permission);
	let ticket, childCheck, result, reservation;
	function check() {
		const fresh = loginStatus(ctx, providers, readPrincipal, peer);
		if (typeof fresh === "number") return fresh;
		if (signal.aborted) return 401;
		try {
			if (sourceCheck) {
				const lost = sourceCheck();
				if (lost) return lost;
				if (move && !canMoveSession(access, fresh, args.request)) return 403;
			} else if (create) {
				if (!sameOwnership(ticket, access.prepareCreation(fresh, workspaceId))) return 403;
			} else if (assign) {
				if (!access.canCreateWorkspace(fresh, reservation.scopeId)) return 403;
			} else if (
				!(endpoint === "workspace/delete" && result?.ok) &&
				!canManageTarget(access, fresh, endpoint, args)
			)
				return 403;
			if (childCheck) return childCheck();
			if (workspace && result?.ok && !workspaceReceiptVisible(access, fresh, result.value)) return 403;
		} catch {
			return 503;
		}
	}
	try {
		const original = create
			? access.prepareCreation(caller, workspaceId)
			: fork
				? access.prepareFork(caller, target)
				: undefined;
		const rejection = await auth.authorizeRpc(endpoint, args);
		if (rejection)
			return refuse(
				rejection.code === "session-unavailable" ? 503 : 403,
				method,
				false,
				rejection.code === "session-unavailable" ? undefined : rejection,
			);
		if (assign) reservation = access.currentWorkspaceCreation(caller.userId);
		if (
			unaryTarget(rule, args) !== target ||
			(create && (creationWorkspace(args) !== workspaceId || args.request.sessionId !== namedId)) ||
			(workspace &&
				(args.request?.workspaceId !== workspaceId ||
					(args.request?.beforeSessionId ?? args.request?.beforeWorkspaceId) !== anchor)) ||
			(assign &&
				(workspaceCreateScope(args) !== scope ||
					(args.request ?? args).path !== path ||
					reservation?.state !== "dispatching" ||
					reservation.caller !== caller))
		)
			return deny(403);
		Object.freeze(args.request);
		Object.freeze(args);
		const fresh = loginStatus(ctx, providers, readPrincipal, peer);
		if (typeof fresh === "number") return deny(fresh);
		if (signal.aborted) return deny(401);
		if (create) {
			ticket = access.prepareCreation(fresh, workspaceId);
			if (!sameOwnership(original, ticket)) return deny(403);
		} else if (fork) {
			ticket = access.prepareFork(fresh, target);
			if (!sameOwnership(original, ticket)) return deny(403);
		} else {
			const lost = check();
			if (lost) return deny(lost);
		}
		const [namespace, operation] = endpoint.split("/");
		// scopeId is enterprise-only, including the compatible flat form.
		const native = assign ? Object.freeze({ request: Object.freeze({ path }) }) : args;
		let value;
		try {
			value = await gateway.invoke({ namespace, method: operation, args: native, peer, signal });
		} catch (error) {
			result = gatewayFailure(error);
		}
		if (!result && ticket) {
			// The native store is independent of the ledger. Do not skip attribution
			// on logout, membership loss or a disconnected response consumer.
			const id = nonemptyId(value?.sessionId);
			if (!id || (fork && id === target) || providerOf(ctx.get("sessionAccess")) !== access)
				return deny(503);
			await access.commitOwnership(ticket, id);
			childCheck = sessionCheck(ctx, providers, readPrincipal, peer, id, "canWrite");
		}
		if (!result && workspace) {
			if (assign) {
				if (
					!nonemptyId(value?.workspace?.workspaceId) ||
					typeof value.created !== "boolean" ||
					providerOf(ctx.get("sessionAccess")) !== access
				)
					return deny(503);
				await access.completeWorkspaceCreation(caller, value.workspace.workspaceId, value.created);
			}
			const current = loginStatus(ctx, providers, readPrincipal, peer);
			if (typeof current === "number") return deny(current);
			value = projectWorkspaceResult(access, current, endpoint, value);
			if (!value || (value.workspace && !assign && value.workspace.workspaceId !== workspaceId))
				return deny(503);
		}
		result ??= { ok: true, value };
		return protectResponse(rpcResponse(rpcId, result), check, method, signal, deny);
	} catch {
		return deny(503);
	} finally {
		if (assign) access.failWorkspaceCreation(caller);
	}
}

export { boundRequest };
