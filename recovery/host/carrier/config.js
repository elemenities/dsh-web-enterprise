import z from "@deepseek-ai/schemastery";

/** Stable Cordis plugin name. */
const name = "client-connection-enterprise";

/**
 * enterprise: Session-cookie name carrying the auth token.
 */
const AUTH_COOKIE_NAME = "dsh_session";

/** Headroom for RPC JSON fields around aggregate base64 image payloads. */
const REQUEST_ENVELOPE_HEADROOM_BYTES = 1024 * 1024;

const DEFAULT_MAX_REQUEST_BODY_BYTES = 300 * 1024 * 1024;

function assertImageBodyCapacity(ctx, maxRequestBodyBytes) {
	const attachments = ctx.get("attachments");
	if (attachments === undefined) return;
	const requiredImageBodyBytes =
		Math.ceil((attachments.imageLimits.maxMessageImageBytes * 4) / 3) + REQUEST_ENVELOPE_HEADROOM_BYTES;
	if (maxRequestBodyBytes < requiredImageBodyBytes) {
		throw new Error(
			`client-connection-enterprise maxRequestBodyBytes (${String(maxRequestBodyBytes)}) must be at least ${String(requiredImageBodyBytes)} for the configured aggregate image limit`,
		);
	}
}

/** Services required before providing Connection. */
const inject = ["webServer"];

/** Plugin config: the deployment's non-loopback serving authorities. */
const Config = z.object({
	trustedHosts: z.array(String).default([]),
	maxRequestBodyBytes: z.natural().min(1).default(DEFAULT_MAX_REQUEST_BODY_BYTES),
});

export { AUTH_COOKIE_NAME, DEFAULT_MAX_REQUEST_BODY_BYTES, assertImageBodyCapacity, Config, inject, name };
