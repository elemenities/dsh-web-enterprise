# Security Model — dsh-web-enterprise

This document describes the security architecture of the enterprise plugin,
including the authorization model, known gaps, and mitigations.

## Authentication

The enterprise plugin uses cookie-based session authentication:

- **Password hashing**: scrypt (N=16384, r=8, p=1, keylen=64) with random 16-byte salt per password.
- **Timing-safe comparison**: `crypto.timingSafeEqual` for password verification.
- **Session cookie**: `dsh_session`, `HttpOnly`, `SameSite=Strict`, `Path=/`, 7-day expiry.
- **Bootstrap admin**: seeded from `DSH_BOOTSTRAP_ADMIN_PASSWORD` environment variable on first boot.
- **Lockout**: configurable failed-login lockout policy.

## Authorization

### Unary RPC (carrier-gated)

All unary RPC calls through `POST /api/<namespace>/<method>` are gated by the
enterprise carrier (`lib/host/connection-enterprise.js`):

1. **Trust fence**: `isTrustedApiRequest` checks the `Host` header against
   loopback addresses and configured `trustedHosts`. Cross-site requests are
   rejected. Origin matching is enforced when an `Origin` header is present.

2. **Session resolution**: the `dsh_session` cookie is resolved to an enterprise
   principal via `auth.resolveToken`. Unauthenticated requests receive 401.

3. **RPC authorization**: `auth.authorizeRpc(method, payload)` consults registered
   access policies. Rejections return 403 with the policy's error code.

4. **Principal-scoped dispatch**: the gateway is invoked with an enterprise Peer
   carrying `{kind: "owner", ...principal}`. The `remoteAccess` gate is skipped
   for owner peers (by design — the carrier is the authz layer).

### Index-read projection

Responses for `session/list`, `session/search`, and `dynamicCordisRunner/inventory`
are filtered by `sessionAccess.filterRows` / `sessionAccess.canRead` before being
returned to the caller. This ensures each user sees only sessions and agents they
are authorized to read.

### Stream RPC (known gap)

**Known gap**: Stream RPC (`session/follow`, `workspace/follow`, and other
`RemoteStreamMuxServer`-served endpoints) bypasses carrier authorization. These
streams are served via WebSocket mux upgrade (`/api/remote.mux`), which creates a
shared owner peer. The `remoteAccess` gate is skipped for owner peers, and no
per-user filtering of stream frames is applied.

**Impact**: An authenticated user who knows a session ID could observe its events
via the stream, even if they lack read access to that session.

**Why not fixed**: The waterfall mechanism (`approval/request`,
`user-questions/request`) requires owner peers with `interactions: "answer"`.
Per-user peers would break approval and question delivery. Fixing stream authz
requires upstream runtime changes to the Typert gateway and mux server.

**Mitigation**:
- Unary paths (including `session/list`, `session/search`) are filtered by
  `sessionAccess`.
- Restrict access via `trustedHosts` and the group/access policy model.
- Deploy behind a reverse proxy that enforces network-level access control.

## Trust model

- **Loopback**: requests from `127.0.0.0/8`, `::1`, and `localhost` are trusted
  by default.
- **trustedHosts**: configured hosts are added to the trust set. Entries must be
  valid `host:port` authorities.
- **Origin check**: when an `Origin` header is present, it must match the request
  `Host` under the same scheme. Cross-site requests (`Sec-Fetch-Site: cross-site`)
  are always rejected.

## Dependencies

- `zod` (4.6.7): schema validation for RPC arguments and session cookies.
- `ws` (8.23.1): WebSocket transport for the stream mux.

Both are resolved via symlinks into the runtime `node_modules` tree.

## References

- Carrier implementation: `lib/host/connection-enterprise.js`
- Auth service: `lib/core/auth.js`, `lib/host/auth-local.js`
- Session access policies: `lib/host/session-access.js`
- Login page: `src/client/connection-enterprise/index.ts` (documentation only)