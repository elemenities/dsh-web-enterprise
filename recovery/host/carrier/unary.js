import { refuse, protectResponse } from "../writer-response.js";
import { loginStatus, sameGrants, gatewayFailure, rpcResponse } from "./authority.js";
import { genericDecision, visibleResult } from "../rpc-access.js";
import { dispatchEventResult } from "./results.js";
import { RpcId } from "@deepseek-ai/dsh-client-connection";
import { randomUUID } from "node:crypto";

async function genericRequest(
	ctx,
	request,
	endpoint,
	payload,
	args,
	providers,
	readPrincipal,
	peer,
	principal,
	mux,
) {
	const { method } = request;
	const { auth, sessionAccess: access, connection, typertGateway: gateway } = providers;
	const signal = AbortSignal.any([request.signal, peer.signal]);
	const deny = (status) => refuse(status, method);
	let result;
	// Freeze the canonical resource through policy awaits and gateway invocation.
	Object.freeze(args.request?.address);
	Object.freeze(args.request);
	Object.freeze(args);
	function check() {
		const fresh = loginStatus(ctx, providers, readPrincipal, peer);
		if (typeof fresh === "number") return fresh;
		if (signal.aborted) return 401;
		try {
			if (!sameGrants(principal.roles, fresh.roles) || !sameGrants(principal.permissions, fresh.permissions))
				return 403;
			if (genericDecision(access, fresh, endpoint, args) !== true) return 403;
			if (result?.ok && !visibleResult(providers, fresh, endpoint, result.value)) return 403;
		} catch {
			return 503;
		}
	}
	try {
		const rejection = await auth.authorizeRpc(endpoint, args);
		if (rejection)
			return rejection.code === "session-unavailable" ? deny(503) : refuse(403, method, false, rejection);
		let lost = check();
		if (lost) return deny(lost);
		if (endpoint === "session/list") {
			await access.prepareWorkspaceList(principal);
			lost = check();
			if (lost) return deny(lost);
		}
		if (endpoint === "$events/result") {
			const response = await dispatchEventResult(
				mux,
				connection,
				endpoint,
				payload,
				request,
				peer,
				RpcId(typeof payload?.rpcId === "string" ? payload.rpcId : randomUUID()),
			);
			return protectResponse(response, check, method, signal);
		}
		const [namespace, operation] = endpoint.split("/");
		let value;
		try {
			value = await gateway.invoke({ namespace, method: operation, args, peer, signal });
		} catch (error) {
			result = gatewayFailure(error);
		}
		// This operation revokes its own Peer on success. Acknowledge only
		// completion, never a value or error from a revoked session.
		if (endpoint === "authAdmin/changeOwnPassword" && !result && value === undefined && peer.signal.aborted) {
			const ack = rpcResponse(payload.rpcId, { ok: true });
			ack.headers.set("cache-control", "private, no-store");
			return ack;
		}
		lost = check();
		if (lost) return deny(lost);
		if (!result) {
			if (endpoint === "session/list") {
				if (!Array.isArray(value?.items)) return deny(503);
				value = { items: access.filterRows(principal, value.items) };
			} else if (endpoint === "dynamicCordisRunner/inventory") {
				if (!Array.isArray(value)) return deny(503);
				value = value.filter((row) => access.canRead(principal, row.agentId));
			}
			result = { ok: true, value };
		}
		return protectResponse(rpcResponse(payload?.rpcId, result), check, method, signal);
	} catch {
		return deny(503);
	}
}

export { genericRequest };
