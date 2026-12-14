// M25.A disposable test-only OIDC issuer. Loopback HTTPS, synthetic users,
// ephemeral RS256 key, no shared state, no production auth. Not shipped.
import { createServer } from 'node:https';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { SignJWT, generateKeyPair, exportJWK } from 'jose';

const CLIENT_ID = 'm25';
const EMAIL = 'user@example.invalid'; // equal dummy email for every subject
const SUBJECTS = {
  alice: { sub: 'alice', groups: ['employees'] },
  bob: { sub: 'bob', groups: ['employees'] },
  admin: { sub: 'admin', groups: ['admins'] },
};
const CODE_TTL_MS = 60_000;
const MAX_CODES = 512;
const MAX_BODY = 8192;

const b64url = buf => Buffer.from(buf).toString('base64url');
const secretEq = (a, b) => {
  const ba = Buffer.from(String(a ?? ''));
  const bb = Buffer.from(String(b ?? ''));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};

export async function startIssuer({ origin, secret, tls, employees = [], operators = [] }) {
  const subjects = { ...SUBJECTS };
  for (const sub of employees) {
    if (!/^[a-z]{1,16}$/.test(sub) || Object.hasOwn(subjects, sub)) throw new Error('invalid fixture');
    subjects[sub] = { sub, groups: [operators.includes(sub) ? 'admins' : 'employees'] };
  }
  const { key, cert } = tls;
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const { privateKey: rogueKey } = await generateKeyPair('RS256');
  const kid = b64url(randomBytes(9));
  const jwk = { ...(await exportJWK(publicKey)), alg: 'RS256', use: 'sig', kid };

  const codes = new Map(); // code -> { sub, redirect, nonce, challenge, exp }

  const provider = {
    origin, // plain value or getter; mutable after start
    fault: null, // null | 'issuer' | 'audience' | 'signature' | 'expired' | 'nonce' | 'groups'
    issuer: '',
    port: 0,
    async close() {
      await new Promise(resolve => server.close(resolve));
      codes.clear();
    },
  };
  const resolveOrigin = () => (typeof provider.origin === 'function' ? provider.origin() : provider.origin);

  const redirectAllowed = uri => {
    const base = resolveOrigin();
    return /^https:\/\/127\.0\.0\.1:\d+$/.test(base) && uri === `${base}/api/v1/callback`;
  };

  const sweep = now => {
    for (const [code, rec] of codes) if (rec.exp <= now) codes.delete(code);
    while (codes.size >= MAX_CODES) codes.delete(codes.keys().next().value);
  };

  const readBody = req => new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

  const send = (res, status, body, type = 'text/plain; charset=utf-8') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(body);
  };

  const authorize = (req, res, url) => {
    const p = url.searchParams;
    const required = ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method'];
    if (required.some(k => !p.get(k))) return send(res, 400, 'missing required parameter');
    if (p.get('client_id') !== CLIENT_ID) return send(res, 400, 'unknown client');
    if (p.get('response_type') !== 'code') return send(res, 400, 'unsupported response_type');
    if (!p.get('scope').split(/\s+/).includes('openid')) return send(res, 400, 'openid scope required');
    if (p.get('code_challenge_method') !== 'S256') return send(res, 400, 'S256 required');
    if (!redirectAllowed(p.get('redirect_uri'))) return send(res, 400, 'redirect_uri not allowed');

    const fixture = p.get('fixture');
    if (fixture === null || fixture === '') {
      const link = subject => {
        const u = new URL(url);
        u.searchParams.set('fixture', subject);
        return `<li><a href="${u.toString().replaceAll('&', '&amp;')}">${subject[0].toUpperCase() + subject.slice(1)}</a></li>`;
      };
      return send(res, 200,
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Choose an account</title></head>` +
        `<body><main><h1>Choose an account</h1><p>Test-only synthetic identities.</p><ul>${Object.keys(subjects).map(link).join('')}</ul></main></body></html>`,
        'text/html; charset=utf-8');
    }
    if (!Object.hasOwn(subjects, fixture)) return send(res, 400, 'unknown fixture');
    const subject = subjects[fixture];

    const code = b64url(randomBytes(32));
    sweep(Date.now());
    codes.set(code, {
      sub: subject.sub,
      redirect: p.get('redirect_uri'),
      nonce: p.get('nonce'),
      challenge: p.get('code_challenge'),
      exp: Date.now() + CODE_TTL_MS,
    });
    const back = new URL(p.get('redirect_uri'));
    back.searchParams.set('code', code);
    back.searchParams.set('state', p.get('state'));
    back.searchParams.set('iss', provider.issuer);
    res.writeHead(302, { location: back.toString(), 'cache-control': 'no-store' });
    res.end();
  };

  const token = async (req, res) => {
    if (!secretEq(req.headers['content-type']?.split(';')[0], 'application/x-www-form-urlencoded')) {
      return send(res, 415, 'unsupported media type');
    }
    let p;
    try { p = new URLSearchParams(await readBody(req)); } catch { return send(res, 400, 'bad request'); }
    if (p.get('grant_type') !== 'authorization_code') return send(res, 400, 'unsupported_grant_type');
    if (!secretEq(p.get('client_id'), CLIENT_ID) || !secretEq(p.get('client_secret'), secret)) {
      return send(res, 401, 'invalid_client');
    }
    const invalidGrant = () => send(res, 400, JSON.stringify({ error: 'invalid_grant' }), 'application/json');
    const code = p.get('code');
    const rec = code && codes.get(code);
    if (!rec || rec.exp <= Date.now() || rec.redirect !== p.get('redirect_uri')) {
      return invalidGrant();
    }
    codes.delete(code); // one-time
    const verifier = p.get('code_verifier') ?? '';
    if (b64url(createHash('sha256').update(verifier).digest()) !== rec.challenge) {
      return invalidGrant();
    }

    const now = Math.floor(Date.now() / 1000);
    const claims = {
      sub: rec.sub,
      email: EMAIL,
      groups: subjects[rec.sub].groups,
      nonce: rec.nonce,
      aud: CLIENT_ID,
      iss: provider.issuer,
      iat: now,
      exp: now + 300,
    };
    switch (provider.fault) {
      case 'issuer': claims.iss = 'https://evil.example'; break;
      case 'audience': claims.aud = 'other-client'; break;
      case 'expired': claims.exp = now - 300; break;
      case 'nonce': claims.nonce = 'wrong-nonce'; break;
      case 'groups': claims.groups = subjects[rec.sub].groups[0]; break; // malformed: not an array
    }
    const jwt = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid })
      .sign(provider.fault === 'signature' ? rogueKey : privateKey);
    send(res, 200, JSON.stringify({
      access_token: b64url(randomBytes(24)),
      token_type: 'Bearer',
      expires_in: 300,
      scope: 'openid',
      id_token: jwt,
    }), 'application/json; charset=utf-8');
  };

  const server = createServer({ key, cert }, async (req, res) => {
    try {
      if (req.headers.host !== `localhost:${provider.port}` || !/^\/[^/]/.test(req.url)) return send(res, 400, 'bad host');
      const url = new URL(req.url, provider.issuer);
      if (url.origin !== provider.issuer) return send(res, 400, 'bad target');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      if (req.method === 'GET' && url.pathname === '/authorize') return authorize(req, res, url);
      if (req.method === 'POST' && url.pathname === '/token') return await token(req, res);
      if (req.method === 'GET' && url.pathname === '/jwks') {
        return send(res, 200, JSON.stringify({ keys: [jwk] }), 'application/json; charset=utf-8');
      }
      send(res, 404, 'not found');
    } catch {
      send(res, 500, 'internal error'); // never log request details or secrets
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve); // localhost resolves here under ipv4first
  });
  provider.port = server.address().port;
  provider.issuer = `https://localhost:${provider.port}`;
  return provider;
}
