# M21.B — Trust boundaries and residual risks

Product `ac9fef81d65e667ccf66967ed3608f1a0da2a911`, runtime candidate `dsh-v0.3.0-rc.1`. **Keep one trust domain per instance, storage boundary and OS identity.** The web profile shares a Host. The following controls were reviewed in source, not certified in a live runtime. The [offline checks](../verification/M21.md) do not prove tenant isolation.

## Principals and resources

- Authentication: `lib/host/auth-local.js` resolves `dsh_session` to a local principal. `lib/core/auth.js` scopes the principal to the request. The cached DSH `owner` Peer enables native interaction replies; it is not a tenant permission. Enterprise checks must still bind each action to the right resource.
- `lib/host/session-access.js:canRead/canWrite` combines `session_access` ledger rows with **current directory membership**. Personal sessions are owner-only. Non-admin group creators must remain members to write. Other members can read. Administrators can audit group sessions but cannot write them, even as creator; admin alone does not grant personal content access. Do not carry group audit into a new role implicitly.
- A loopback Host header is a serving authority, not evidence of a local client. The directory picker is privileged; browser restrictions are not a sandbox for tools, trusted plugins or connectors.

## Controls and limits

Paths below are in `lib/host/` unless noted. The original stream/HTTP concerns are historical. Current controls need a fresh isolated runtime test before any cross-domain use.

| Boundary | Present source control | What it does not prove |
|---|---|---|
| HTTP and resources | `connection-enterprise.js:createEnterpriseAuthorizer` checks Host, Origin when present and cross-site status. Anonymous **HTTP** exceptions are `/login`, `/api/auth` and its subtree, and `/favicon.svg` under anonymous policy. `auth-local.js:handleAuthApi` adds a loopback-authority check. Protected admission requires a current Peer and access service. | Admission precedes matched handlers, not all request middleware. `privateResources` only rewrites selected GET/HEAD responses; it excludes the API, login, favicon, desktop and callback paths. Verify cache controls at each owner. Proxy and TLS behavior remain open. |
| Conditional middleware | `acceptance/rc1-direct-cases.mjs` records `account-callback` (`/oauth/callback`) and `mcp-callback` (`/mcp/oauth/callback/`) as separate conditional middleware. | Idle routes and the providers’ own checks do not establish active enterprise scope. Both decisions are on HOLD in the **direct** register, not confirmed bypasses. Neither is the future enterprise sign-in callback. |
| RPC | Carrier blocks host families and binds selected operations to canonical targets in `session-mutations.js`. `projectIndexRead` filters library/search and inventory rows. | `lib/core/auth.js:authorizeRpc` returns no rejection when all policies abstain. Generic calls are not all guarded through final delivery. The native search limit and `hasMore` precede enterprise filtering. Recheck shared handlers and interceptor consumers too. |
| Streams | `enterprise-mux.js:admit/upgrade` binds the session and Peer to the socket. `stream-access.js:authorizeOpen/projectItem` validates endpoint-specific arguments and projects delivery. `stream-publication.js` handles pre-ownership publication. | Check baseline and live data, reconnection, retries and slow consumers after grant changes. The legacy ready event still includes `host.home` via `stream-events.js:register`. Don't forward raw native frames to the new UI. |
| Approvals and questions | `stream-events.js:project/answer` restricts delivery to writers, binds client, Peer and event, and rechecks current writer and policy generation. Native `$events/result` settlement goes through the gateway interceptor. `userQuestions/attachWait` requires both IDs and writer access, rechecked before returning one bounded-shape `remainingMs` value. | Verify wrong-stream answers, repeated replies, client turnover and grant changes while waiting. Closing a socket does not prove in-flight Host work stopped. |
| Files | `FETCH_RULES` covers binary upload, Markdown and single-session export. Encoded upload is a separate RPC bound to direct `agentId`. Both require a writer. `writer-response.js` guards delivery. `session-attachments.js:checkImageHistory` requires session-read authorization and a complete historical image reference, not merely a digest. | History checks can read multiple pages before refusing an absent reference. Previously delivered bytes or admitted storage effects cannot be withdrawn. Test both transports and verify denied writes leave no side effects. |
| Revocation | `stream-authority.js` invalidates on grant loss (4003), grant increase (4002), authority retirement or invalid binding (1001). Peer generation protects against stale reminting. | Validate connected and disconnected revocation, expiry, pending replies and delayed method completion against the pinned runtime. |
| Persistence | `auth` v1 stores users, hashes, roles, groups and login sessions. `session_access` v3 stores session owners and workspace assignments separately from native registry, JSONL history, attachments, caches and personal directories. | Session creation and ledger writes are not one atomic commit. `adoptPersonalSessions` can assign missing rows from registry membership; never migrate ambiguous records automatically. |
| Egress | The acceptance wrapper sets `DSH_TELEMETRY_DISABLED=1`. The tagged runtime has a separate session-log contribution mechanism and feedback paths; see [provider analysis](../analysis/2026-12-14-repository-and-milestones.md#security-privacy-and-isolation-assessment). | No actual content transfer or suppression was observed here. Inspect effective policy, logs, session contributions, diagnostics, connectors, browser storage, search, backups and crash recovery before promising privacy. |

## Residual risks and retests

Priorities follow the original [findings](../analysis/2026-12-14-repository-and-milestones.md#findings). Use disposable synthetic users and data only.

| ID | Priority / source finding | Owner and minimum retest |
|---|---|---|
| RR-1 | P0 SEC-001 · active callback scope unknown | M22: prove disabled integrations unreachable or obtain separately authorized active lifecycle evidence for each. |
| RR-2 | P0 SEC-003 · unconfigured fresh bootstrap logs a generated password; cookie lacks `Secure` | M22: ensure no secret output and test session issuance and clearing under approved proxy/TLS rules. |
| RR-3 | P0 SEC-002 · shared Host and tool authority | M22/M24: close unnecessary surfaces, verify isolated workers and delegated policy. |
| RR-4 | P0 SEC-004 · RPC abstention and stale authority | M22: deny unknown operations and recheck pending results and missing providers. |
| RR-5 | P0 PRIV-001 · effective egress unverified | M22/M27: inspect approved local capture sinks, then run TTL and crash marker sweeps. |
| RR-6 | P1 DATA-001 · ownership interruption | M24: interrupt creation and migration, quarantine conflicts and verify restore. |
| RR-7 | P1 IAM-001 · role model | M24–26: prove independent grants, including admin without content. |
| RR-8 | P1 API-001 · search ordering | M22/M25: check more than 20 interleaved results, hidden first page, cursor after revocation. |
| RR-9 | P0 BUILD-001 · source and attribution gaps | M23: repeat clean builds, compare behavior and resolve notices before cutover. |
| RR-10 | P2 PERF-001 · unmeasured resource use | M25/M28: bound queues and measure representative cold and concurrent work. |

FORK-05/06/07 remain open. A completed packed regression ending in HOLD may close discovery only. GO would mean local web-profile acceptance, not permission to release.
