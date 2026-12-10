// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * Password hashing over Node's scrypt: zero new dependencies, parameters
 * carried in the stored string so future strengthening remains backward
 * readable. Verification is constant-time.
 * @module @duiba/dsh-host-auth-local/src/password
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { BinaryLike, ScryptOptions } from 'node:crypto'
import { scrypt as scryptCallback } from 'node:crypto'

/** scrypt cost parameters. Fixed: password hashing cost is a security invariant, not a deployment tunable. */
const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEY_LENGTH = 64

/** Promise-wrapped scrypt with an options-aware signature (promisify picks the wrong overload). */
function scrypt(password: BinaryLike, salt: BinaryLike, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keylen, options, (error, derivedKey) => {
      if (error !== null) reject(error)
      else resolve(derivedKey)
    })
  })
}

/**
 * Hash one plaintext password.
 * @param password - the plaintext to hash.
 * @returns the stored form `scrypt$N$r$p$<saltB64>$<hashB64>`.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const derived = await scrypt(password, salt, KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P })
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`
}

/**
 * Verify one plaintext against a stored hash. A malformed stored form fails
 * closed (false) rather than throwing — a corrupt record must not become a
 * 500 on the login path.
 * @param password - the plaintext to check.
 * @param stored - the stored `scrypt$…` form.
 * @returns whether the password matches.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const N = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  const saltText = parts[4]
  const hashText = parts[5]
  if (saltText === undefined || hashText === undefined) return false
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || N <= 0 || r <= 0 || p <= 0) return false
  const salt = Buffer.from(saltText, 'base64')
  const expected = Buffer.from(hashText, 'base64')
  if (salt.length === 0 || expected.length === 0) return false
  try {
    const derived = await scrypt(password, salt, expected.length, { N, r, p })
    return timingSafeEqual(derived, expected)
  } catch {
    return false
  }
}
