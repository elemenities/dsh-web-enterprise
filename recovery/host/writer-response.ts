// Protect both Fetch consumers and the last handoff from a Fetch stream to HTTP.
// Each protected delivery rechecks the authority that granted the operation.

/** Wire refusal overrides a policy may supply beside (or instead of) the status-keyed defaults. */
export type RefusalPolicy = { readonly code?: string; readonly message?: string };

/** Recheck the authority that granted the operation; a truthy result is the HTTP status it now refuses. */
export type AuthorityCheck = () => number | undefined;

/** Produce the refusal response for a recheck failure; defaults to `refuse(status, method)`. */
export type DenyResponse = (status: number) => Response;

/**
 * The node:http response this module hands off to. The carrier supplies a
 * `http.ServerResponse`; the DOM lib carries no Node types, so the consumed
 * slice is declared structurally.
 */
export type HttpResponseWriter = {
	readonly destroyed: boolean;
	writeHead(statusCode: number, headers: Record<string, string>): unknown;
	write(chunk: Uint8Array): boolean;
	end(): unknown;
	destroy(): unknown;
	once(event: "drain" | "close", listener: () => void): unknown;
	off(event: "drain" | "close", listener: () => void): unknown;
};

type DeliveryGuard = {
	check: AuthorityCheck;
	signal: AbortSignal;
	refuse: DenyResponse;
};

// The registry is keyed per protected response; nothing else can enumerate it.
const DELIVERY = new WeakMap<Response, DeliveryGuard>();
const PRIVATE = "private, no-store";
const CODES: Record<number, string> = {
	400: "bad-request", 401: "unauthenticated", 403: "forbidden", 404: "not-found",
	415: "unsupported-media-type", 500: "internal", 503: "unavailable",
};
const MESSAGES: Record<number, string> = { 401: "authentication required", 503: "Session authorization unavailable." };

export function refuse(status: number, method: string, encoded = false, policy?: RefusalPolicy): Response {
	const headers = { "cache-control": PRIVATE };
	if (method === "HEAD") return new Response(null, { status, headers });
	const writer = encoded && status === 403;
	const code = writer ? "not-session-owner" : policy?.code ?? CODES[status];
	const message = writer ? "Only the Session creator may modify this Session." : policy?.message ?? MESSAGES[status] ?? "Request refused.";
	return Response.json({ code, message }, { status, headers });
}

// Cancellation is cleanup, never a replacement for an authorization decision.
async function discard(body: ReadableStream<Uint8Array> | null): Promise<void> {
	if (body) await body.cancel().catch(() => {});
}

function guardedBody(body: ReadableStream<Uint8Array>, check: AuthorityCheck, signal: AbortSignal): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	let stopped = false;
	let abort: (() => void) | undefined;
	function finish(): void {
		stopped = true;
		if (abort !== undefined) signal.removeEventListener("abort", abort);
	}
	async function cancel(reason?: unknown): Promise<void> {
		if (stopped) return;
		finish();
		// cancel() closes the reader and settles pending reads synchronously.
		// Do not hold its lock while the source performs asynchronous cleanup.
		const cleanup = reader.cancel(reason);
		reader.releaseLock();
		await cleanup.catch(() => {});
	}
	function fail(controller: ReadableStreamDefaultController<Uint8Array>): Promise<void> {
		controller.error(new Error("Response interrupted."));
		return cancel();
	}
	return new ReadableStream<Uint8Array>({
		start(controller: ReadableStreamDefaultController<Uint8Array>) {
			abort = () => { void fail(controller); };
			signal.addEventListener("abort", abort, { once: true });
			if (signal.aborted) abort();
		},
		async pull(controller: ReadableStreamDefaultController<Uint8Array>): Promise<void> {
			if (check()) return fail(controller);
			let chunk: ReadableStreamReadResult<Uint8Array>;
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

export async function protectResponse(
	response: Response,
	check: AuthorityCheck,
	method: string,
	signal: AbortSignal,
	deny: DenyResponse = status => refuse(status, method),
): Promise<Response> {
	let status = check();
	if (status || signal.aborted) {
		await discard(response.body);
		return deny(status ?? 401);
	}
	let body = response.body;
	if (method === "HEAD" && body) {
		await discard(body);
		body = null;
		status = check();
		if (status || signal.aborted) return deny(status ?? 401);
	}
	const protectedResponse = new Response(body && guardedBody(body, check, signal), response);
	protectedResponse.headers.set("cache-control", PRIVATE);
	DELIVERY.set(protectedResponse, { check, signal, refuse: deny });
	return protectedResponse;
}

// Unprotected responses carry no guard, hence no signal: drain then waits on
// the socket alone.
function drain(res: HttpResponseWriter, signal: AbortSignal | undefined): Promise<void> {
	return new Promise(resolve => {
		function done(): void {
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

export async function sendResponse(res: HttpResponseWriter, response: Response): Promise<unknown> {
	if (res.destroyed) return discard(response.body);
	const guard = DELIVERY.get(response);
	if (guard) {
		const status = guard.check();
		if (status) {
			await discard(response.body);
			return sendResponse(res, guard.refuse(status));
		}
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
