/**
 * The typed administration failure. Wire views and failure codes live in
 * `./types.ts` (client-safe); this module carries the runtime error class.
 * @module @duiba/dsh-host-auth-local/src/admin
 */
/** A typed administration failure with a stable wire code. */
export class AdminError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = 'AdminError';
    }
}
//# sourceMappingURL=admin.js.map