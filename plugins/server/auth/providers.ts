import type { Identity, Policy, Transaction } from '../../../packages/contracts/identity.js'
import { verifyPassword } from '../../../recovery/host/auth/password.js'
import {
  Configuration,
  ClientSecretPost,
  authorizationCodeGrant,
  buildAuthorizationUrl,
  calculatePKCECodeChallenge,
  enableNonRepudiationChecks,
  randomNonce,
  randomPKCECodeVerifier,
  randomState,
} from 'openid-client'

const SCOPE = 'openid'
const PATH = '/api/v1/callback'

// Brute-force thresholds. Fixed: security invariants, not deployment knobs.
const MAX_FAILURES = 10
const LOCK_MS = 15 * 60_000
const MAX_GLOBAL_ATTEMPTS = 8

// Settings come from the validated directory; origin is the bound TLS listener.
export function oidc(settings: NonNullable<Policy['oidc']>, origin: string, secret: string) {
  const issuerOrigin = settings.issuer
  const config = new Configuration(
    {
      issuer: issuerOrigin,
      authorization_endpoint: `${issuerOrigin}/authorize`,
      token_endpoint: `${issuerOrigin}/token`,
      jwks_uri: `${issuerOrigin}/jwks`,
      id_token_signing_alg_values_supported: ['RS256'],
    },
    settings.clientId,
    {
      client_secret: secret,
      token_endpoint_auth_method: 'client_secret_post',
      id_token_signed_response_alg: 'RS256',
    },
    ClientSecretPost(secret),
  )
  enableNonRepudiationChecks(config)

  const redirectUri = origin + PATH
  return {
    async begin(): Promise<{ url: string; transaction: Transaction }> {
      const verifier = randomPKCECodeVerifier()
      const state = randomState()
      const nonce = randomNonce()
      const url = buildAuthorizationUrl(config, {
        redirect_uri: redirectUri,
        scope: SCOPE,
        state,
        nonce,
        code_challenge: await calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
      })
      return { url: url.href, transaction: { verifier, state, nonce } }
    },

    async finish(url: URL, transaction: Transaction): Promise<Identity & { expires: number }> {
      const params = url.searchParams
      // RFC 9207 issuer identification, when present, must match the pinned issuer.
      if (url.origin !== origin || url.pathname !== PATH || url.username || url.password || url.hash ||
          !params.get('code') || !params.get('state') || params.size !== (params.has('iss') ? 3 : 2) ||
          (params.has('iss') && params.get('iss') !== issuerOrigin)) {
        throw new Error('invalid callback')
      }
      const result = await authorizationCodeGrant(config, url, {
        expectedState: transaction.state,
        idTokenExpected: true,
        expectedNonce: transaction.nonce,
        pkceCodeVerifier: transaction.verifier,
      })
      const claims = result.claims()
      if (claims?.iss !== issuerOrigin || typeof claims.sub !== 'string' || !claims.sub) {
        throw new Error('id token missing subject')
      }
      if (claims.aud !== settings.clientId) throw new Error('id token audience mismatch')
      if (!Array.isArray(claims.groups) || claims.groups.some((group: unknown) => typeof group !== 'string')) {
        throw new Error('groups claim must be an array of strings')
      }
      if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) {
        throw new Error('id token missing expiration')
      }
      // Epoch milliseconds; the session owner caps this at the policy lifetime.
      return {
        issuer: claims.iss,
        subject: claims.sub,
        groups: claims.groups as string[],
        expires: claims.exp * 1000,
      }
    },
  }
}

// Deliberately enabled local accounts: one verifier, no second durable login
// and no login token. Failure accounting is bounded per account key and
// globally, so parallel attempts cannot bypass the lock; exceeding either
// bound raises RangeError for the caller to map to 429.
export class LocalLogin {
  #failures = new Map<string, { count: number; lockedUntil: number }>()
  #active = new Set<string>()

  async verify(policy: Policy, username: string, password: string): Promise<Identity | undefined> {
    if (!policy.local) return undefined
    const now = Date.now()
    if (this.#active.size >= MAX_GLOBAL_ATTEMPTS || this.#active.has(username)) throw new RangeError('local login throttled')
    const bucket = this.#failures.get(username)
    if (bucket && bucket.lockedUntil > now) throw new RangeError('local login throttled')
    const account = this.#find(policy, username)
    if (!account || account.disabled || !account.passwordHash) return undefined
    // Reserve before scrypt: concurrent attempts cannot share a stale count.
    this.#active.add(username)
    try {
      if (!await verifyPassword(password, account.passwordHash)) {
        this.#record(username, bucket, now)
        return undefined
      }
      this.#failures.delete(username)
      return { issuer: 'local', subject: account.subject, groups: account.groups }
    } finally {
      this.#active.delete(username)
    }
  }

  // Provisioned groups only: the live account record is the sole group
  // source, so a claim or roster change cannot widen access here.
  #find(policy: Policy, username: string) {
    for (const tenant of policy.tenants) {
      for (const account of tenant.accounts) {
        if (account.issuer === 'local' && (account.username ?? account.subject) === username) return account
      }
    }
    return undefined
  }

  #record(key: string, bucket: { count: number; lockedUntil: number } | undefined, now: number): void {
    const next = bucket ?? { count: 0, lockedUntil: 0 }
    next.count += 1
    if (next.count >= MAX_FAILURES) {
      next.lockedUntil = now + LOCK_MS
      next.count = 0
    }
    this.#failures.set(key, next)
  }
}
