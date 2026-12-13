# Security Model — dsh-web-enterprise

This document describes the security architecture of the enterprise plugin,
including the authorization model, known gaps, and mitigations.

**Release blocker on 0.3.0-rc.1:** authenticated users can receive other users'
private messages through live streams. Do not share an instance across trust
boundaries. See [Stream RPC](#stream-rpc).

## Authentication

The enterprise plugin uses cookie-based session authentication:

- **Password hashing**: scrypt (N=16384, r=8, p=1, keylen=64) with random 16-byte salt per password.
- **Timing-safe comparison**: `crypto.timingSafeEqual` for password verification.
- **Session cookie**: `dsh_session`, `HttpOnly`, `SameSite=Strict`, `Path=/`, `Max-Age = min(sessionIdleSeconds, sessionAbsoluteSeconds)` = 604800s (7d) under defaults. Server-side session validity is idle-sliding 7d via `lastSeenAt` with a 30d absolute cap via `expiresAt` (config defaults: idle 604800, absolute 2592000; `cordis.patch.yml` sets the same values).
- **Bootstrap admin**: seeded from `DSH_BOOTSTRAP_ADMIN_PASSWORD` environment variable on first boot.
- **Lockout**: configurable failed-login lockout policy.

## Authorization

### Unary RPC (carrier-gated)

All unary RPC calls through `POST /api/<namespace>/<method>` are gated by the
enterprise carrier (`lib/host/connection-enterprise.js`):

1. **Trust fence**: `isTrustedApiRequest` checks the `Host` header against
   loopback addresses and configured `trustedHosts`. Cross-site requests are
   rejected. Origin matching is enforced when an `Origin` header is present.
   On dsh 0.3.0 the same fence runs at webserver admission
   (`webserver/authorize`) before the request reaches any route.

2. **Session resolution**: the `dsh_session` cookie is resolved to an enterprise
   principal via `auth.resolveToken` (async) or `auth.resolveTokenSync`
   (admission listener; fails closed before seeding settles). Unauthenticated
   requests receive 401.

3. **RPC authorization**: `auth.authorizeRpc(method, payload)` consults registered
   access policies. Rejections return 403 with the policy's error code.
   If `sessionAccess` is unavailable, authenticated protected API calls,
   uploads and mux upgrades fail closed with 503. Anonymous login and
   session discovery remain available.

4. **Principal-scoped dispatch**: the gateway is invoked with the principal's
   cached enterprise Peer carrying `{kind: "owner", ...principal}` — the same
   Peer object the admission listener handed to streams, which the gateway's
   `$events/result` dispatch requires to match the subscribed stream. The
   `remoteAccess` gate is skipped for owner peers (by design — the carrier is
   the authz layer).

### Index-read projection

Responses for `session/list`, `session/search`, and `dynamicCordisRunner/inventory`
are filtered by `sessionAccess.filterRows` / `sessionAccess.canRead` before being
returned to the caller. Native search applies its result limit and computes
`hasMore` before filtering. That flag is not a count of authorized results.
These checks do not filter live streams.

`session/state`, `session/wait` and `session/projections` require read access
to `request.sessionId`. History (`session/page`, `session/events`) requires
a valid `request.address` and access to the session or subagent's parent;
Harness verifies the durable child relationship. For a caller-supplied
`session/create` ID, only the original writer can reuse a recorded session
in its workspace. Known IDs without ownership records and overlapping
creates for the same ID are denied before dispatch.

### Webserver admission (rc.1)

On the dsh 0.3.0 line, `WebServer` admits every matched route through a
synchronous `webserver/authorize` bail event before any handler runs; routes
default to `auth: 'required'` and a required route with no admitted Peer is
denied 503 (`packages/host/webserver/src/index.ts` in the dsh tree). The
enterprise carrier registers the deployment's admission listener
(`createEnterpriseAuthorizer` in `lib/host/connection-enterprise.js`):
untrusted source 403, unresolved session 401 (fail-closed, including the
pre-seed window), and a successful session admits a cached per-principal Peer
(`EnterpriseConnectionService.peerForPrincipal`). Session revocation (logout,
disable, delete, admin revoke) evicts and disposes that Peer through the
`auth.onSessionsRevoked` seam, so a revoked identity cannot keep a live
identity. The `/api` route handler keeps its own trust-fence check as defense
in depth.

The credential-establishment routes opt out at the route level: `/login` and
the `/api/auth` prefix register `auth: 'anonymous'` (`mountAuthHttp` in
`lib/host/auth-local.js`), because rc.1's default `required` policy would
otherwise 401 the login page and login endpoint before credentials are ever
checked. The admission listener still applies the trust fence to them
(untrusted source 403), and `handleAuthApi` keeps its own loopback-only fence
for the auth endpoints. `logout` and `session` under `/api/auth` are safe
unauthenticated by design (idempotent logout; session reports unauthenticated).

Cached-Peer lifecycle: revocation (logout, disable, delete, admin revoke,
idle- and absolute-expiry sweep) bumps the user's cache generation, disposes
the Peer (and thus closes its mux streams), and tombstones the generation so
an in-flight request that resolved before the revocation cannot remint a live
Peer; a fresh login starts a new generation. The sweeper deletes both
idle- and absolute-expired session rows, so no stream outlives its session
beyond one sweep interval. The idle clock reads an in-memory last-activity
stamp refreshed on every admission and deleted with the session row on
logout, admin revoke, and sweep, so the persistence write-throttle (one
hour) can never idle-expire an actively used session regardless of the
configured idle timeout, and revoked sessions leave no residue. The stamp
is process-local: after a restart the idle check falls back to the
persisted `lastSeenAt`, which can expire an active session early —
fail-closed, never fail-open. On rc.1 the webserver hands the admitted Peer to
the route handler; the carrier threads it through the request (a WeakMap side
table) and dispatch reuses that exact Peer — one request never mints a second
identity, and an admitted Peer aborted by revocation is refused 401.

Remote event results (`$events/result`, approval/question replies) dispatch
through the gateway's registered RPC interceptor with the admitted Peer, not
the public `invoke()` path: the interceptor is the only branch that checks
the result's Peer against the subscribed stream's Peer, so replies can
complete the forwarded-event waterfall. The carrier forwards the inner
business payload (`{args: {...}}`) the gateway's strict parser expects, not
the client-request envelope, and verifies the wire method matches the
endpoint. Peer equality proves stream ownership, not enterprise session
access: rc.1 delivers every pending waterfall to every answering owner
stream, and the public pending-event metadata carries no eventId, so the
target of a specific answer cannot be resolved. Settlement is therefore
fail-closed: while any forwarded event is unsettled the carrier refuses
unless the enterprise event-answer policies are registered and every one
abstains for the principal, checked against every candidate target with a
single policy snapshot (a provider unloading mid-decision refuses rather
than admitting on a stale set). Answers are consequential writes: only the
sole writer of the target Session may settle them (canWrite, not canRead),
so group readers and auditing administrators cannot answer another user's
approval or question. An unloaded or missing provider is a refusal, never
an admission. Known availability tradeoff: with any unrelated pending
event, every user's settlement is refused until the table drains — the
conservative choice given the missing eventId correlation.
rc.1 exposes no `/api/respond` route, so the session-access RPC policy
leaves that nonexistent endpoint ungated rather than inventing a target it
cannot resolve from the targetless client-response envelope.

### Business-argument normalization (fixed)

Authorization, session-ledger recording, and gateway dispatch all read the
SAME business-args object: the carrier extracts `payload.args` once
(`businessArgsOf`) and passes that object to every consumer. A breadth-first
envelope scan would let a conflicting outer field (e.g. a top-level
`sessionId` beside `payload.args.sessionId`) authorize one session while the
gateway dispatched another, and would leave created/forked sessions without
ownership records. Regression tests cover the rc.1 wire format, the direct
business-object fallback, and a conflicting outer field.

### Stream RPC

`/api/remote.mux` requires a valid login. Logout and account disable closed
live connections with code 1001 in rc.1 acceptance. Admission and revocation
do not authorize individual subscriptions or frames. With synthetic data,
an authenticated nonmember received:

| Stream | Data exposed |
|---|---|
| `workspace/follow` | Other users' personal and group workspaces and session IDs |
| `session/control` | Private and group session projections |
| `session/follow` | Private and group snapshots including message text |
| `$events` | A private session ID, workspace path and message text during creation |

The outsider did not need to know the private session ID in advance.
`trustedHosts`, reverse proxies, list filtering and disabled UI controls
do not isolate authenticated users on one instance. Until subscriptions
and delivery enforce visibility, use separate instances with separate
storage and filesystem permissions for different trust domains.

### Fetch routes (fixed: authenticated, write-authorized, single-target)

Registered fetch routes (e.g. `dsh-client-file-upload`'s
`/api/session/uploadFileBinary`) dispatch AFTER principal resolution inside
the principal scope (`authorizeFetchRoute` in
`lib/host/connection-enterprise.js`): a request without a valid session
receives 401 before any route handler runs, and a route naming a target
`sessionId` in its query string must pass `sessionAccess.canWrite` for the
caller or receives 403 — closing the staged-upload bypass where any
authenticated user could write to a session they cannot write. Duplicate
`sessionId` parameters are rejected 403 before dispatch: handlers parse the
query with `Object.fromEntries` (last value wins, e.g. the session-log
export route), so authorizing the first value would split-brick the target.
A route with no resolvable target dispatches unchanged (its handler
validates on its own terms) only if `sessionAccess` is present; a missing
service returns 503 before dispatch. On rc.1 the webserver admission
layer enforces the session fence one level up as well.

## Trust model

- **Loopback**: requests from `127.0.0.0/8`, `::1`, and `localhost` are trusted
  by default.
- **trustedHosts**: configured hosts are added to the trust set. Entries must be
  valid `host:port` authorities.
- **Origin check**: when an `Origin` header is present, it must match the request
  `Host` under the same scheme. Cross-site requests (`Sec-Fetch-Site: cross-site`)
  are always rejected.

## Dependencies

- `zod` (^4.6.6): schema validation for RPC arguments and session cookies; the
  range tracks the dsh 0.3.0 line, which pins `zod@4.6.6`.

`zod` is the plugin's only declared runtime dependency. It resolves through
the installed tree: dsh symlinks this package under its profile `node_modules`,
and rc.1's own `@deepseek-ai/*` packages pin `zod@4.6.6`, so the plugin and
the runtime share one zod major line.

## References

- Carrier implementation: `lib/host/connection-enterprise.js`
- Auth service: `lib/core/auth.js`, `lib/host/auth-local.js`
- Session access policies: `lib/host/session-access.js`
- Login page and web entry: `lib/host/auth-local.js`