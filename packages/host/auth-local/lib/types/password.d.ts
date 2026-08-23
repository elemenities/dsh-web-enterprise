/**
 * Password hashing over Node's scrypt: zero new dependencies, parameters
 * carried in the stored string so future strengthening remains backward
 * readable. Verification is constant-time.
 * @module @duiba/dsh-host-auth-local/src/password
 */
/**
 * Hash one plaintext password.
 * @param password - the plaintext to hash.
 * @returns the stored form `scrypt$N$r$p$<saltB64>$<hashB64>`.
 */
export declare function hashPassword(password: string): Promise<string>;
/**
 * Verify one plaintext against a stored hash. A malformed stored form fails
 * closed (false) rather than throwing — a corrupt record must not become a
 * 500 on the login path.
 * @param password - the plaintext to check.
 * @param stored - the stored `scrypt$…` form.
 * @returns whether the password matches.
 */
export declare function verifyPassword(password: string, stored: string): Promise<boolean>;
//# sourceMappingURL=password.d.ts.map