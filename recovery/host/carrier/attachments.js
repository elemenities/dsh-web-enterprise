import { refuse, protectResponse } from "../writer-response.js";
import {
	ATTACHMENT_DENIAL,
	attachmentRequest,
	ATTACHMENT_RPC,
	sameImageRef,
	checkImageHistory,
} from "../session-attachments.js";
import { sessionCheck } from "./authority.js";
import { remoteErrorOf } from "@deepseek-ai/dsh-typert-protocol";
import { RpcId } from "@deepseek-ai/dsh-client-connection";
import { randomUUID } from "node:crypto";

async function readAttachment(ctx, request, args, rpcId, providers, readPrincipal, peer) {
	const { method } = request;
	const deny = (status) => refuse(status, method, false, status === 403 ? ATTACHMENT_DENIAL : undefined);
	const target = attachmentRequest(args);
	if (!target) return deny(403);
	const { sessionId } = target;
	const ref = { ...target.attachment };
	if (ref.originalDimensions) ref.originalDimensions = { ...ref.originalDimensions };
	const { auth, sessionQuery, typertGateway } = providers;

	const signal = AbortSignal.any([request.signal, peer.signal]);
	const check = sessionCheck(ctx, providers, readPrincipal, peer, sessionId, "canRead");
	let rejection;
	try {
		rejection = await auth.authorizeRpc(ATTACHMENT_RPC, args);
	} catch {
		return deny(503);
	}
	if (rejection !== undefined) return refuse(403, method, false, rejection);

	// A later policy can await or retain the business object. Bind the complete
	// reference, including display metadata, from the decision through invoke.
	const current = attachmentRequest(args);
	if (current?.sessionId !== sessionId || !sameImageRef(current.attachment, ref)) return deny(403);
	if (current.attachment.originalDimensions) Object.freeze(current.attachment.originalDimensions);
	Object.freeze(current.attachment);
	Object.freeze(current);
	Object.freeze(args);

	const proof = await checkImageHistory(sessionQuery, sessionId, ref, signal, check);
	const status = check() ?? proof;
	if (status || signal.aborted) return deny(status ?? 401);
	let result;
	try {
		const value = await typertGateway.invoke({
			namespace: "session",
			method: "attachment",
			args,
			peer,
			signal,
		});
		result = { ok: true, value };
	} catch (error) {
		const remote = remoteErrorOf(error);
		if (remote?.code === "session/attachment-invalid" || remote?.code === "gateway/internal") {
			const message =
				remote.code === "gateway/internal" ? "Unable to read image attachment." : remote.message;
			result = { ok: false, error: { code: remote.code, message, details: {} } };
		}
	}
	const lost = check();
	if (lost || signal.aborted) return deny(lost ?? 401);
	if (!result) return deny(503);
	const response = Response.json({
		type: "server-response",
		rpcId: RpcId(typeof rpcId === "string" ? rpcId : randomUUID()),
		result,
	});
	return protectResponse(response, check, method, signal, deny);
}

export { readAttachment };
