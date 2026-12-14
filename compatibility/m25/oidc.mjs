// M25.A OIDC authorization-code + PKCE client. Disposable test-only usage;
// not shipped. Static pinned endpoints, no discovery, non-repudiation checks on.
import {
  Configuration,
  ClientSecretPost,
  enableNonRepudiationChecks,
  buildAuthorizationUrl,
  authorizationCodeGrant,
  calculatePKCECodeChallenge,
  randomPKCECodeVerifier,
  randomNonce,
  randomState,
} from 'openid-client';

const CLIENT_ID = 'm25';
const SCOPE = 'openid';
const PATH = '/api/v1/callback';

const httpsOrigin = (value, name) => {
  if (typeof value !== 'string' || value.length === 0 || /[\s?#]/.test(value)) {
    throw new TypeError(`${name} must be a non-empty HTTPS origin string`);
  }
  let u;
  try { u = new URL(value); } catch { throw new TypeError(`${name} must be an HTTPS origin string`); }
  if (u.protocol !== 'https:' || u.origin !== value || u.pathname !== '/') {
    throw new TypeError(`${name} must be an exact HTTPS origin`);
  }
  return value;
};

export function oidc({ issuer, origin, secret }) {
  const issuerOrigin = httpsOrigin(issuer, 'issuer');
  const originValue = httpsOrigin(origin, 'origin');
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new TypeError('secret must be a non-empty string');
  }

  const config = new Configuration(
    {
      issuer: issuerOrigin,
      authorization_endpoint: `${issuerOrigin}/authorize`,
      token_endpoint: `${issuerOrigin}/token`,
      jwks_uri: `${issuerOrigin}/jwks`,
      id_token_signing_alg_values_supported: ['RS256'],
    },
    CLIENT_ID,
    { client_secret: secret, token_endpoint_auth_method: 'client_secret_post', id_token_signed_response_alg: 'RS256' },
    ClientSecretPost(secret),
  );
  enableNonRepudiationChecks(config);

  const redirectUri = originValue + PATH;

  return {
    async begin() {
      const verifier = randomPKCECodeVerifier();
      const state = randomState();
      const nonce = randomNonce();
      const url = buildAuthorizationUrl(config, {
        redirect_uri: redirectUri,
        scope: SCOPE,
        state,
        nonce,
        code_challenge: await calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
      });
      return { url: url.href, transaction: { verifier, state, nonce } };
    },

    async finish(url, transaction) {
      if (!(url instanceof URL)) {
        throw new TypeError('url must be a URL instance');
      }
      if (url.origin !== originValue || url.pathname !== PATH || url.username || url.password || url.hash || url.searchParams.has('error')) {
        throw new Error('callback origin, path or error mismatch');
      }
      if (!transaction || typeof transaction.verifier !== 'string' || typeof transaction.state !== 'string' || typeof transaction.nonce !== 'string') {
        throw new Error('transaction missing or malformed');
      }
      const result = await authorizationCodeGrant(config, url, {
        expectedState: transaction.state,
        idTokenExpected: true,
        expectedNonce: transaction.nonce,
        pkceCodeVerifier: transaction.verifier,
      });
      const claims = result.claims();
      if (claims?.iss !== issuerOrigin || typeof claims.sub !== 'string' || !claims.sub) {
        throw new Error('id token missing subject');
      }
      if (!Array.isArray(claims.groups) || claims.groups.some(g => typeof g !== 'string')) {
        throw new Error('groups claim must be an array of strings');
      }
      return { issuer: claims.iss, subject: claims.sub, groups: claims.groups };
    },
  };
}
