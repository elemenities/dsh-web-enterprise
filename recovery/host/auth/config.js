import schema from "@deepseek-ai/schemastery";

/**
 * The typed administration failure. Wire views and failure codes live in
 * `./types.ts` (client-safe); this module carries the runtime error class.
 * @module @duiba/dsh-host-auth-local/src/admin
 */
/** A typed administration failure with a stable wire code. */
class AdminError extends Error {
	code;
	constructor(code, message) {
		super(message);
		this.code = code;
		this.name = "AdminError";
	}
}

/** Seven idle days, thirty absolute days. */
const Config = schema.object({
	sessionIdleSeconds: schema.natural().default(10080 * 60),
	sessionAbsoluteSeconds: schema.natural().default(720 * 60 * 60),
	bootstrapAdminPassword: schema.string().role("secret"),
});

export { AdminError, Config };
