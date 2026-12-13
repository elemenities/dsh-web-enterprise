// Protect both Fetch consumers and the last handoff from a Fetch stream to HTTP.
// Only guarded responses carry an authority check; ordinary RPCs are unchanged.
const DELIVERY = new WeakMap();
const PRIVATE = "private, no-store";
const CODES = {
	400: "bad-request", 401: "unauthenticated", 403: "forbidden", 404: "not-found",
	415: "unsupported-media-type", 500: "internal", 503: "unavailable",
};
const MESSAGES = { 401: "authentication required", 503: "Session authorization unavailable." };

export function refuse(status, method, encoded = false, policy) {
	const headers = { "cache-control": PRIVATE };
	if (method === "HEAD") return new Response(null, { status, headers });
	const writer = encoded && status === 403;
	const code = writer ? "not-session-owner" : policy?.code ?? CODES[status];
	const message = writer ? "Only the Session creator may modify this Session." : policy?.message ?? MESSAGES[status] ?? "Request refused.";
	return Response.json({ code, message }, { status, headers });
}

// Cancellation is cleanup, never a replacement for an authorization decision.
async function discard(body) {
	if (body) await body.cancel().catch(() => {});
}

function guardedBody(body, check, signal) {
	const reader = body.getReader();
	let stopped = false;
	let abort;
	function finish() {
		stopped = true;
		signal.removeEventListener("abort", abort);
	}
	async function cancel(reason) {
		if (stopped) return;
		finish();
		// cancel() closes the reader and settles pending reads synchronously.
		// Do not hold its lock while the source performs asynchronous cleanup.
		const cleanup = reader.cancel(reason);
		reader.releaseLock();
		await cleanup.catch(() => {});
	}
	function fail(controller) {
		controller.error(new Error("Response interrupted."));
		return cancel();
	}
	return new ReadableStream({
		start(controller) {
			abort = () => { void fail(controller); };
			signal.addEventListener("abort", abort, { once: true });
			if (signal.aborted) abort();
		},
		async pull(controller) {
			if (check()) return fail(controller);
			let chunk;
			try {
				chunk = await reader.read();
			} catch {
				if (!stopped) return fail(controller);
				return;
			}
			// Abort or consumer cancellation can settle an outstanding read.
			if (stopped) return;
			if (check()) return fail(controller);
			if (!chunk.done) return controller.enqueue(chunk.value);
			finish();
			reader.releaseLock();
			controller.close();
		},
		cancel,
	}, { highWaterMark: 0 });
}

export async function protectResponse(response, check, method, signal, encoded = false) {
	let status = check();
	if (status || signal.aborted) {
		await discard(response.body);
		return refuse(status ?? 401, method, encoded);
	}
	let body = response.body;
	if (method === "HEAD" && body) {
		await discard(body);
		body = null;
		status = check();
		if (status || signal.aborted) return refuse(status ?? 401, method, encoded);
	}
	const protectedResponse = new Response(body && guardedBody(body, check, signal), response);
	protectedResponse.headers.set("cache-control", PRIVATE);
	DELIVERY.set(protectedResponse, { check, signal, refuse: status => refuse(status, method, encoded) });
	return protectedResponse;
}

function drain(res, signal) {
	return new Promise(resolve => {
		function done() {
			res.off("drain", done);
			res.off("close", done);
			signal?.removeEventListener("abort", done);
			resolve();
		}
		res.once("drain", done);
		res.once("close", done);
		signal?.addEventListener("abort", done, { once: true });
		if (res.destroyed || signal?.aborted) done();
	});
}

export async function sendResponse(res, response) {
	if (res.destroyed) return discard(response.body);
	const guard = DELIVERY.get(response);
	const status = guard?.check();
	if (status) {
		await discard(response.body);
		return sendResponse(res, guard.refuse(status));
	}
	res.writeHead(response.status, Object.fromEntries(response.headers));
	if (response.body === null) return res.end();
	try {
		for await (const chunk of response.body) {
			if (res.destroyed) return;
			if (guard?.check()) return res.destroy();
			if (!res.write(chunk)) await drain(res, guard?.signal);
			if (res.destroyed) return;
		}
		if (!res.destroyed) res.end();
	} catch (error) {
		if (!guard) throw error;
		// Headers already carry the native status. Never finish a truncated
		// archive or append a JSON error to it.
		if (!res.destroyed) res.destroy();
	}
}
