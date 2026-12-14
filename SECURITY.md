# Security Model — dsh-web-enterprise

This document describes the security architecture of the enterprise plugin,
including the authorization model, known gaps, and mitigations.

**Do not share an instance across trust boundaries.** The rc.1 acceptance
profile tests specific conversations, streams, uploads, exports and host
access restrictions, not general filesystem isolation. Use separate instances,
storage and OS permissions for each trust domain.

## Authentication

The enterprise plugin uses cookie-based session authentication:

- **Password hashing**: scrypt (N=16384, r=8, p=1, keylen=64) with random 16-byte salt per password.
- **Timing-safe comparison**: `crypto.timingSafeEqual` for password verification.
- **Session cookie**: `dsh_session`, `HttpOnly`, `SameSite=Strict`, `Path=/`, `Max-Age = min(sessionIdleSeconds, sessionAbsoluteSeconds)` = 604800s (7d) under defaults. Server-side session validity is idle-sliding 7d via `lastSeenAt` with a 30d absolute cap via `expiresAt` (config defaults: idle 604800, absolute 2592000; `cordis.patch.yml` sets the same values).
- **Bootstrap admin**: supply `DSH_BOOTSTRAP_ADMIN_PASSWORD` privately on first boot (at least eight characters after trimming). An absent or weak secret on a fresh domain, a missing seeded account table or a seeding failure leaves authentication unavailable. Existing users and hashes are not replaced. Remove the bootstrap secret after seeding.
- **Transport**: issue and clear cookies with `Secure` on direct TLS. The sole plaintext exception requires a loopback socket peer and loopback `Host` without forwarding headers. Only this development configuration has been exercised end to end; no proxy deployment is supported.
- **Lockout**: ten failures per login bucket trigger a 15-minute lockout.
- **Account creation**: the single-open provider reserves an exact username across hashing and storage. Existing duplicates are not merged.
- **Recovery**: the login form posts without URL credentials even when scripts are disabled. Only the JSON API accepts credentials. An unavailable check is not logout; retry checks the live cookie. A same-origin tab notification carries only `changed` and never grants access.

## Authorization

### Unary RPC (carrier-gated)

All unary RPC calls through `POST /api/<namespace>/<method>` are gated by the
enterprise carrier (`lib/host/connection-enterprise.js`):

1. **Trust fence**: `isSessionTransport` requires the socket and serving
   authority described below. Cross-site requests are rejected. An `Origin`
   must match the actual transport scheme and authority when present.
   On dsh 0.3.0 the same fence runs at webserver admission
   (`webserver/authorize`) before the request reaches any route.

2. **Session resolution**: the `dsh_session` cookie is resolved to an enterprise
   principal via `auth.resolveToken` (async) or `auth.resolveTokenSync`
   (admission listener; fails closed before seeding settles). Unauthenticated
   requests receive 401.

3. **RPC authorization**: the carrier rejects unknown operations before
   dispatch. `auth.authorizeRpc` requires a principal and an explicit grant;
   a veto, all abstentions or a changed policy set cannot grant access.
   Generic calls recheck the login, Peer, providers and applicable resource
   before dispatch and through result delivery. Successful self-password
   rotation returns only an empty acknowledgement after revoking all logins.
   If `sessionAccess` is unavailable, authenticated protected API calls,
   uploads and mux upgrades fail closed with 503. Anonymous login and
   session discovery remain available.

4. **Principal-scoped dispatch**: the gateway is invoked with the principal's
   cached enterprise Peer carrying `{kind: "owner", ...principal}` — the same
   Peer object the admission listener handed to streams, which the gateway's
   `$events/result` dispatch requires to match the subscribed stream. The
   `remoteAccess` gate is skipped for owner peers (by design — the carrier is
   the authz layer).

### Session mutations

`session/rename`, `session/fork`, `session/selectModel`, `session/prompt`,
`session/updateQueue` and `session/cancel` require a nonblank string in
`request.sessionId` within the RPC arguments. A flat or nested alias cannot
supply the target. A missing, changed, unknown or nonwritable source returns
403 `not-session-owner`. For forks the ID in the response is the child, not
the source of its permissions.

Only the creator can write. For group sessions the creator must still be a
member and cannot be an auditing administrator. After the access policies
finish, the server rechecks the login, Peer and writer permission immediately
before dispatch. Losing access does not undo work already dispatched.

On create and fork the server commits the dispatch-time creator and scope
against the **returned** ID before disclosing success, even after revocation.
Conflicting ownership is never overwritten. Missing proof or a failed
ledger commit returns 503. The native Host and ownership store do not form
one transaction: a crash or storage failure can leave an unowned session.
Investigate storage before retrying; never infer group ownership at startup.

Commands, goals, skills, team and preset controls use their
declared `agentId`, `sessionId` or `request.sessionId`, not aliases. Reads
require current visibility. Changes, including archive and pin, require the
writer. Moving a session requires a writable workspace and a readable anchor
in that same workspace. Only group owners can manage group workspace rows
and reorder them against other managed rows. Returned registry lists exclude
hidden IDs. Unused picker reservations expire after five minutes, not during
dispatch. The legacy shared/read-all role flags do not override membership,
personal ownership or built-in administrator audit.

### Web access to host capabilities

The following restrictions apply to every web account, including session
creators and administrators on loopback or a configured trusted host:

- The mounted and shared carriers refuse `terminal/`, `workspaceFiles/` and
  `desktopFiles/` operations, including capability queries and new verbs.
  They also refuse `settings/openSettingsDocument` and
  `session/openWorkspacePath`. The dispatched URL determines the operation,
  not a method or session claimed in the body.
- The mux refuses `terminal/watch`, `terminal/retain`, `terminal/attach`
  and `workspaceFiles/changes` without closing unrelated subscriptions.
- WebServer admission denies `/open-in-app` and its descendants, including
  the catalog, icons and launch action. Disabling the browser contribution
  removes the stock control; the server enforces the restriction separately.

The web carriers also deny Host account and connector operations, scheduler
and delivery controls, import, device enumeration and remote logout, MCP
management, provider discovery, raw preset declarations, default workspace
initialization and bulk archive. Document conversion, unbound child and job
actions, and dynamic code and control are unavailable. Dynamic inventory
remains filtered by session visibility. Device reports and message/session
feedback are blocked. A visible mixed-provider UI control
is not evidence of an allowed Host operation.

The group workspace picker is a deliberate exception. `directoryPicker/pick`,
`directoryPicker/list` and `directoryPicker/createDirectory` require a loopback
socket peer and `Host` authority, even if other hosts are trusted. Depending on the picker,
users can still browse and create directories or invoke the native folder
chooser. These checks do not confine filesystem access or restrict trusted
in-process calls.

### Shared configuration

An enterprise administrator manages accounts, not the deployment. The
mounted web API allows authenticated, query-free POSTs to `settings/describe`,
`credentials/describe` and `models/catalog`. All roles can see the redacted
settings, the configured status of named credential references and the
model catalog. Credential sources and masked previews are omitted. This is
not credential isolation. The shared Fetch handler refuses all three
namespaces, including reads.

Five additional query-free, empty-argument catalog reads return display
fields only: agent and permission presets, LLM providers, configurable
provider settings keys, and web search/fetch providers. Native diagnostics,
authorization details and endpoint URLs are not part of these projections.
The shared carrier refuses these reads. Session writers can select a model
without changing the deployment default. The web profile isolates the
session controller from the optional profile editor that rc.1 otherwise
uses to save the selection as a default.

Deployment writes, native document opening and default model initialization
are forbidden. The only accepted `settings/mutate` is the rc.1 Preview Notice
acknowledgement at the current revision. It changes only the live account
Peer's view, never the host configuration. Other accounts do not inherit it,
even if the host has already acknowledged the notice. Peer eviction or server
restart clears it. Do not use this transient preference as a consent record.

### Profile plugin management

Both carriers refuse every method under `pluginManager/`, `pluginInventory/`,
`pluginRegistryProbe/`, `actionCards/` and `pluginRecommendations/`. The
URL path controls the decision, including for reads, unknown methods and
requests by admins on loopback. After admission the response is a private,
non-cacheable 403. Recommendation actions are included because their Host
handlers can install or enable bundles and change profile files without
another web request. The mux does not forward plugin management events.

The browser hides historical `action-card` blocks, not their underlying
data. Users who can read a session can still read the original history.
The native presets require the Host manager service. The enterprise profile
masks the inherited `plugin_manager` tool and vetoes dispatch after approval.
Trusted Host code, arbitrary shell commands and filesystem access are not
sandboxed by this policy. Never share a Host across trust domains.

### Session and file references

Both web carriers refuse `sessionReferenceResolver/` and `fileReferences/`
before lookup, even for an administrator or a writer using their own agent.
Admitted requests receive a private, non-cacheable 403. Neither namespace
is available over the stream mux.

Permission to read a private session and write to a group does not mean
the group may read that private session. The enterprise profile disables
the Host's `session-reference` plugin as well as the browser picker.
Re-enabling the Host plugin restores automatic snapshots from literal
session links even when both discovery APIs are blocked. The local file
provider still supplies model instructions. These restrictions do not
sandbox tools or redact literal text, existing recalls, spill files or exports.

### Index-read projection

`session/list` and `dynamicCordisRunner/inventory` return only visible rows;
the list omits unscoped metadata. `session/search` is denied to every web
role, including administrators. The native service computes limits and
`hasMore` before authorization. Re-enable only after scoping the query
before pagination. Live streams have separate checks.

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
(untrusted source 403), and `mountAuthHttp` requires a loopback authority
even for TLS. `logout` and `session` under `/api/auth` are safe
unauthenticated by design (idempotent logout; session reports unauthenticated).

Only these anonymous HTTP routes and exact `/favicon.svg` bypass login.
Frontend fallback and plugin resources also require the current Peer and
access provider. The serving rows depend on the enterprise connection;
the WebServer itself does not. Login, auth and admitted static GET/HEAD
responses, including script validators, use `private, no-store`. Purge old
browser and intermediary caches when upgrading.

The pinned profile removes the account and MCP OAuth owners. An early
middleware returns an empty private 403 for `/oauth/callback` and the
`/mcp/oauth/callback` subtree. Reassess before changing the profile:
additional middleware can run **before** WebServer admission.
The profile also withdraws session-log and plugin-inventory request
contributions, telemetry exporters and feedback collection. This does not
redact existing records or prevent ordinary model and tool traffic.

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

For approvals and questions, the carrier correlates an offered event to
the admitted Peer, `clientId` and `eventId`. Only the current writer of
that event's session can answer. The gateway interceptor also checks the
subscribed Peer. A different pending event no longer blocks settlement;
wrong-stream, stale and replayed answers are refused. A reader or auditing
administrator does not acquire write authority from seeing a conversation.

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

M3 demonstrated that login alone let nonmembers receive private workspace
paths and IDs, session projections, messages and creation events. M4 tests
those cases against the enterprise `/api/remote.mux`: it checks subscriptions
and filters initial and live delivery for `workspace/follow`, `session/control`,
`session/follow` and `$events`. Unrecognized stream operations are refused.
Logout and disable close connections (1001); membership loss invalidates
the current view (4003, reload), while a grant requires reconnecting (4002).
Filtering does not retract information delivered before access changed.

A disconnect alone is not logout. Reconnection checks the cookie, roles,
permissions, writable groups and retained session again. A digest of group
IDs on the administrator session response detects changed audit visibility;
it never grants access. A terminal answer through this mux retires copies
of the same pending frame still queued for other tabs. Delegation (`next`)
does not settle the prompt. This does not cover independent Host cancellation.

### Reading session images

`POST /api/session/attachment` requires current read access **and** the
complete image reference in that session's history. Personal sessions are
owner-only. Current group members and auditing admins may read shared
images without write access. A fork includes its inherited history, not
later changes to its parent or the logs of related sessions. A reference
can still count after the message leaves the visible page.

A staged upload or a matching content digest alone grants nothing.
Malformed requests, inaccessible sessions and absent references all return
403 `session-not-readable` to signed-in users without consulting image
storage. If authorization or history cannot be verified, the request fails
with 503. Responses use `Cache-Control: private, no-store`. Access is
rechecked during history reads, before dispatch and through delivery.
Revocation cannot cancel a storage read already dispatched or retract
bytes already delivered, including images held in the browser's memory.

### Uploads and single-session exports

Registered Fetch operations are denied by default, including for admins.
Both the mounted and shared handlers require the authenticated user's
current Peer and a fresh writer decision. Each allowed request has exactly
one nonblank `sessionId`; duplicate or unexpected query keys are refused.

| Method and path | Additional query keys | Scope |
|---|---|---|
| `POST /api/session/uploadFileBinary` | Optional `name`, `mediaType` | Raw file or image for this session |
| `GET`, `HEAD` `/api/session.markdown` | None | This transcript |
| `GET`, `HEAD` `/api/session.export` | Optional `includeDescendants=false` | This log and its referenced attachments |

The separate `POST /api/fileUploads/upload` JSON RPC uses only the direct
`payload.args.agentId`. It does not accept a query target or nested alias.
For either transport, personal sessions require their creator; a group
session requires its creator to be a current member, not an auditing admin.
Authority is rechecked before dispatch, before headers and during delivery.
Loss of authority interrupts an active response. It cannot undo storage
already admitted or recall delivered bytes. Responses are private and not
cacheable.

For a ZIP, sign in and request
`GET /api/session.export?sessionId=<URL-encoded-id>&includeDescendants=false`.
The stock menu and `/export` ask for descendants; their HEAD preflight
returns 403. No automatic downgrade or replacement download is provided.

A writable ID does not authorize an arbitrary file path. `/api/file`,
`/api/changes.summary`, `/api/changes.diff`, `/api/changes.open`,
`/api/present.host`, `/api/present.open`, `/api/plugin-manager/detail-file`
and both `/api/deepseek-chat-import/{archive,account}` operations are
blocked when registered. Expect lost preview bytes, change views, related
desktop actions, chat import and some plugin imagery. New registered routes
need explicit review. The host restrictions above are separate from this
Fetch allowlist. Neither covers arbitrary WebServer routes or unary methods.

## Trust model

- **Loopback**: plaintext requires `Host` naming `127.0.0.0/8`, `::1`
  or `localhost` and a local peer. Neither `Forwarded` nor `X-Forwarded-*`
  establishes transport security. Do not put a proxy in front of the
  development listener: a proxy on the same machine can look local.
- **trustedHosts**: additional authorities apply only on direct TLS,
  not to the login routes or the directory picker. Entries must be bare
  `host[:port]` authorities.
- **Origin check**: when an `Origin` header is present, it must match the request
  `Host` authority. Cross-site requests (`Sec-Fetch-Site: cross-site`)
  are always rejected.

## Dependencies

The plugin declares `ws` (^8.21.3) for WebSockets and `zod` (^4.6.6) for
validation. Harness supplies the `@deepseek-ai/*` peer dependencies.

## References

- Carrier implementation: `lib/host/connection-enterprise.js`
- Auth service: `lib/core/auth.js`, `lib/host/auth-local.js`
- Session access policies: `lib/host/session-access.js`
- Login page and web entry: `lib/host/auth-local.js`