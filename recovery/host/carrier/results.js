import { parseRemoteEventResult } from "@deepseek-ai/dsh-api-gateway/stream-protocol";

/**
 * Dispatch one Remote event result (approval/question reply) through the
 * gateway's registered RPC interceptor. The interceptor's `$events/result`
 * branch checks that the Peer matches the subscribed stream's Peer; the
 * public gateway.invoke() path bypasses that check and can never complete a
 * forwarded event. The handler receives the wire payload as sent
 * ({args: {...}}) and returns the ConnectionRpcResult envelope.
 */
async function dispatchEventResult(mux, connection, method, body, request, peer, rpcId) {
	const respond = (result) => Response.json({ type: "server-response", rpcId, result });
	let parsed;
	try {
		const payload = body?.payload;
		if (body?.method !== method || !Object.hasOwn(payload, "args") || Object.keys(payload).length !== 1) {
			throw new TypeError();
		}
		parsed = parseRemoteEventResult(payload.args);
	} catch {
		return respond({
			ok: false,
			error: { code: "gateway/bad-request", message: "Invalid event result.", details: {} },
		});
	}
	const interceptor = [...connection._interceptors.values()].find((candidate) => candidate.matches(method));
	return respond(await mux.events.answer(parsed, peer, interceptor, request.signal));
}

export { dispatchEventResult };
