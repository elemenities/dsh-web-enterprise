import { fields } from "./upload.js";
import { noticeRevision, isWebCatalog, projectWebSettings, NOTICE_NAMESPACE } from "../web-settings.js";
import { remoteErrorOf } from "@deepseek-ai/dsh-typert-protocol";
import { loginStatus } from "./authority.js";
import { refuse, protectResponse } from "../writer-response.js";
import { shape } from "../stream-access.js";
import { RpcId } from "@deepseek-ai/dsh-client-connection";
import { randomUUID } from "node:crypto";

function noticeRequest(payload, args) {
	if (
		fields(payload, ["type", "rpcId", "method", "payload"]) &&
		payload.type === "client-request" &&
		typeof payload.rpcId === "string" &&
		payload.method === "settings/mutate" &&
		fields(payload.payload, ["args"]) &&
		payload.payload.args === args
	)
		return noticeRevision(args);
}

function webSettingsError(error) {
	const code = remoteErrorOf(error)?.code;
	if (
		code === "gateway/bad-request" ||
		code === "gateway/input-invalid" ||
		code === "gateway/arguments-invalid"
	) {
		return { code: "gateway/bad-request", message: "Invalid request.", details: {} };
	}
	if (code === "gateway/internal") return { code, message: "Request refused.", details: {} };
}

async function webSettingsRequest(
	ctx,
	request,
	endpoint,
	payload,
	args,
	providers,
	readPrincipal,
	peer,
	acknowledged,
) {
	const { method } = request;
	const { auth, typertGateway } = providers;
	const signal = AbortSignal.any([request.signal, peer.signal]);
	function check() {
		const current = loginStatus(ctx, providers, readPrincipal, peer);
		if (typeof current === "number") return current;
		if (signal.aborted) return 401;
	}

	const status = check();
	if (status) return refuse(status, method);
	const notice = endpoint === "settings/mutate";
	if (payload === undefined) return refuse(notice ? 403 : 400, method);
	const catalog = isWebCatalog(endpoint);
	if (catalog) {
		if (!shape(args, []) || (payload !== args && payload?.payload?.args !== args && payload?.args !== args))
			return refuse(403, method);
		Object.freeze(args);
	}
	const expected = notice ? noticeRequest(payload, args) : undefined;
	if (notice && expected === undefined) return refuse(403, method);

	// Continue must pass both policies, but the only native call is a read.
	const read = notice ? "settings/describe" : endpoint;
	const readArgs = notice ? Object.freeze({}) : args;
	let rejection;
	try {
		if (notice) {
			rejection = await auth.authorizeRpc(endpoint, args);
			const lost = check();
			if (lost) return refuse(lost, method);
			if (rejection !== undefined) return refuse(403, method, false, rejection);
			if (noticeRequest(payload, args) !== expected) return refuse(403, method);
		}
		rejection = await auth.authorizeRpc(read, readArgs);
	} catch {
		return refuse(check() ?? 503, method);
	}
	const lost = check();
	if (lost) return refuse(lost, method);
	if (rejection !== undefined) return refuse(403, method, false, rejection);
	if (notice && noticeRequest(payload, args) !== expected) return refuse(403, method);

	const [namespace, operation] = read.split("/");
	let value, result;
	try {
		value = await typertGateway.invoke({ namespace, method: operation, args: readArgs, peer, signal });
	} catch (error) {
		if (catalog) return refuse(check() ?? 503, method);
		const failure = webSettingsError(error);
		if (!failure) return refuse(check() ?? 503, method);
		result = { ok: false, error: failure };
	}
	const stale = check();
	if (stale) return refuse(stale, method);
	if (!result) {
		const view = projectWebSettings(read, value, notice || acknowledged.has(peer));
		if (!view) return refuse(503, method);
		if (notice) {
			const row = view.namespaces.find((row) => row.ns === NOTICE_NAMESPACE);
			if (!row) return refuse(503, method);
			result =
				row.revision === expected
					? { ok: true, value: row }
					: {
							ok: false,
							error: {
								code: "settings/conflict",
								message: "Settings changed. Please try again.",
								details: { ns: NOTICE_NAMESPACE, expected, actual: row.revision },
							},
						};
		} else result = { ok: true, value: view };
	}
	const response = Response.json({
		type: "server-response",
		rpcId: RpcId(typeof payload?.rpcId === "string" ? payload.rpcId : randomUUID()),
		result,
	});
	if (notice && result.ok) {
		const revoked = check();
		if (revoked) return refuse(revoked, method);
		acknowledged.add(peer);
	}
	return protectResponse(response, check, method, signal);
}

export { webSettingsRequest };
