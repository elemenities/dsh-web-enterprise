# Migration Architecture — DeepSeek Harness 0.3.0-rc.1

Status: active. This record is the durable migration architecture for moving
`@duiba/dsh-web-enterprise` from the DeepSeek Harness (dsh) runtime it was
built against onto the mandated baseline. Every claim below was verified
against source on 2026-12-13; citations name file and line at the cited tree.

## Baseline pin

| Item | Value |
|---|---|
| Mandated baseline | dsh `dsh-v0.3.0-rc.1` |
| Pinned commit | `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` (2026-12-12, "Merge pull request #10360 … worktree-release-dsh-0.3.0-rc.1") |
| Previous line | `dsh-v0.2.2-rc.5` = `9c2670d3bce5275e0d1610272958121af87787bb` (plugin's current minimum engine) |
| Local runtime at time of writing | dsh `0.1.1-rc.2` installed under `~/.dsh/profiles` (profile `web`) |
| Upstream tree used for verification | shallow clone of the tag at `/tmp/dsh-rc1` (reproducible: `git clone --depth 1 --branch dsh-v0.3.0-rc.1 https://github.com/deepseek-ai/DeepSeek-Harness.git`) |

The local `~/.dsh` runtime is older than both the plugin's declared engine
floor and the mandated baseline. Runtime-level acceptance on rc.1 therefore
requires installing an rc.1 dsh build; it is tracked as an open gate below,
not assumed.

## Mandate sources — record of absence

The task mandate referenced a root `AGENTS.md`, `.agents/prompts/FIRST-PROMPT.md`,
and mandatory specifications under `.agents/` in this repository. Verified
absent on 2026-12-13:

- not present in the working tree or the `main` HEAD tree (`git ls-tree`),
- no blob matching those paths exists anywhere in repository history
  (`git rev-list --all -- AGENTS.md .agents/` is empty),
- the remote (`github.com:elemenities/dsh-web-enterprise`) has no refs
  carrying them (`git ls-remote` shows only `main`),
- upstream dsh `.agents/` at rc.1 contains `notes/` and `skills/` only — no
  prompts directory.

No requirements were invented to fill the gap. The governing standards that
do exist in this repository are `SECURITY.md` (security model and known
gaps), `README.md` (install/operating model, `lib/` is source of truth), and
`package.json` (package identity and dependency declarations). The upstream
repository's own `AGENTS.md` applies to changes made inside the dsh monorepo,
not to this out-of-tree plugin.

## Compatibility matrix — verified against rc.1 source

Symbol-level checks against `/tmp/dsh-rc1` (tag `dsh-v0.3.0-rc.1`):

| Plugin dependency on upstream | rc.1 location | Verdict |
|---|---|---|
| `Peer` (class), constructor `{principal, interactions}`, `dispose()` | `packages/client/connection/src/peer.ts:26-58` | Compatible. `interactions` defaults to `'answer'`; `PeerOptions.principal` accepts the plugin's `{kind:"owner", ...principal}`. |
| `API_PATH` | `packages/client/connection/src/api-path.ts:7` | `'/api'`, unchanged. |
| `RpcId`, `clientRequestSchema` | `packages/client/connection/src/index.ts:38,43` | Both exported. `clientRequestSchema` is imported but unused by the carrier (dead import; see M1). |
| `Service` (cordis) | vendored `vendor/cordis` at rc.1 is `@deepseek-ai/cordis@4.2.0`; npm `~4.2.0` publishes the same line | Compatible; `Service` is the base class the plugin extends. |
| `defineDomain`, `domainTable` | `packages/storage/storage-domain` | Exported at rc.1; typed against `zod` (`src/spec.ts:11`). |
| `Remote`, `TypertRemoteService` | `packages/typert/protocol` | Exported at rc.1. |
| `typertGateway.invoke({namespace, method, args, peer, signal})` | `packages/api/gateway/src/types.ts:11-26,184` (`InvokeRemoteRequest`) | Compatible: `namespace`, `method`, `args`, `peer` are declared fields; the carrier's extra `signal` is tolerated (excess property on an object literal passed through a variable). |
| `webServer.register({kind, path, handler})` | `packages/host/webserver/src/index.ts:520` | Compatible. `WebRoute.handler` is `(req, res, peer?) => …` (`index.ts:117-125`); the carrier's 2-argument handler is assignable. Duplicate (kind, path) now throws at registration — the plugin's `/api` prefix row replaces the disabled stock row, so no collision. |
| `webStartup.trustedHosts` | `packages/bundle/web-app/src/startup.ts:23,39,114-120` | Compatible: service name and `trustedHosts: string[]` field unchanged; the stock web-app patch still binds `!!js ctx.webStartup.trustedHosts` (`packages/bundle/web-app/cordis.patch.yml:265-272`). |
| Stock `connection` row (disabled by the plugin patch) | `packages/bundle/web-app/cordis.patch.yml:265` | Row id unchanged; disable-by-id still valid. |
| `attachments.imageLimits` | `packages/attachment/attachment-local/src/index.ts:179-194` | Present. |
| `zod` | rc.1 packages pin `zod@4.6.6` (e.g. `packages/api/gateway/package.json:87`) | Compatible; plugin dependency should track the `4.6.x` line (see M1). |
| `@deepseek-ai/cordis`, `@deepseek-ai/schemastery` peer resolution | vendored, published as `@deepseek-ai/cordis@4.2.0`, `@deepseek-ai/schemastery@3.20.0` | Resolve from npm at the rc.1 line. |

Runtime module-load proof: all eight plugin host/core modules
(`lib/host/connection-enterprise.js`, `lib/host/auth-local.js`,
`lib/host/session-access.js`, `lib/host/api-enterprise-remotes.js`,
`lib/host/ui-enterprise.js`, `lib/core/auth.js`, `lib/core/session-access.js`,
`lib/index.js`) were imported successfully against the published
`0.3.0-rc.1` packages (`@deepseek-ai/dsh-client-connection`,
`dsh-storage-domain`, `dsh-typert-protocol`, `dsh-brand`, `dsh-storage`,
`dsh-scope`, `dsh-error`, `dsh-util-values`, `cordis@~4.2.0`,
`schemastery@~3.20.0`, `zod@4.6.6`, `@deepseek-ai/cosmokit`) in a scratch
tree that mirrors the real install layout (plugin symlinked under a
`node_modules/@duiba` root, `--preserve-symlinks`). This is a load-time
contract check; it does not execute request handling.

## Runtime compatibility gate

`packages/boot/app-boot/src/plugin-compatibility.ts` (rc.1) enforces plugin
compatibility at install/restart:

- an own `engines.dsh` range decides alone; `semver.satisfies` with
  `includePrerelease: true` (lines 52-61, 78-86);
- a mismatch produces a warning plus an exact-version exemption path
  (`dsh plugin allow-version`), not a silent install (lines 104-113);
- the plugin's former range `>=0.2.2-rc.5 <0.3.0` already admitted
  `0.3.0-rc.1` (the gate includes prereleases, and `0.3.0-rc.1` sorts below
  stable `0.3.0`), but excluded stable `0.3.0` and later `0.3.x`. M1 widened
  it to `>=0.2.2-rc.5 <0.4.0` so the whole verified `0.3.x` line passes the
  gate. Because prereleases are included, `0.4.0-rc.1`-line runtimes also
  satisfy the range; each such line still needs its own acceptance pass
  (M2 pattern) before a stable `0.4.0` claim.

Node engine: rc.1 requires `^24.22.3 || >=26.13.1` (root
`package.json`). The workstation's default Node `26.1.0` is below the floor;
`26.13.1`+ is available through mise. Acceptance runs on rc.1 must use a
satisfying Node.

## What rc.1 changes around the plugin

1. **Webserver admission is mandatory (breaking for the carrier).** rc.1's
   `WebServer` admits every matched route through a synchronous
   `webserver/authorize` bail event before dispatch; routes default to
   `auth: 'required'` and a required route without an admitted Peer is denied
   503 (`packages/host/webserver/src/index.ts:780-794`). The stock carrier
   supplies the listener (`packages/client/connection/src/rpc-host.ts:87-94`),
   but the plugin disables the stock row and provides its own
   `EnterpriseConnectionService`, which registered no listener — on a real
   rc.1 runtime every `/api` request (including `/api/auth/login`) would 503
   before reaching enterprise handlers. M2 adds the enterprise authorizer.
2. **Streams are admitted, not shared-anonymous.** The gateway registers the
   `/api/remote.mux` upgrade `auth: 'required'` and passes the admitted Peer
   to the mux server (`packages/api/gateway/src/index.ts:262-296`), and
   `$events/result` dispatch checks the SAME Peer object as the subscribed
   stream (`packages/api/gateway/src/index.ts:474-499`). Per-request Peers
   would break approval/question delivery; the carrier now caches one Peer per
   principal.
3. **Native auth seam.** `dsh-client-connection` exposes a
   `connection.authentication` provider registry
   (`packages/client/connection/src/authentication.ts:11-50`; consumers
   include `packages/host/authentication-desktop`, `authentication-token`,
   `packages/client/remote-connection`). A plausible long-term seam for the
   plugin's cookie auth, but it carries no local accounts, RBAC, groups,
   session sharing, or Personal Workspace ledger — the plugin's value
   proposition is not superseded by rc.1.
4. **Peer construction unchanged**, so `{kind:"owner", ...principal}` with
   `interactions: "answer"` (required by the approval/question waterfall)
   remains valid (`packages/client/connection/src/peer.ts:26-58`).

## Known security gaps — status after M2

- **Fetch-route bypass: fixed.** The carrier resolves the principal BEFORE
  dispatching exact fetch routes, so `/api/session/uploadFileBinary` and
  peers are behind session auth; rc.1 admission enforces the same fence one
  level up.
- **Stream RPC authz: reduced.** Mux streams now require an admitted session
  (rc.1 upgrade admission), closing unauthenticated stream access. The
  remaining gap is per-session visibility: streams speak with owner-kind
  Peers (waterfall requirement) and no per-frame `sessionAccess` filtering
  exists upstream. Tracked as M4.

Enterprise requirements from `SECURITY.md` (fail-closed auth fence,
principal-scoped dispatch, index-read projection) are preserved: the
admission listener fails closed (401 without a resolved session, including
the pre-seed window), dispatch still carries the principal, and unary
index-read projection is unchanged.

## Migration milestones

- **M1 — Compatibility declaration + load-time verification (done).**
  Widen `engines.dsh` to `>=0.2.2-rc.5 <0.4.0` (the old range already
  admitted `0.3.0-rc.1` via prerelease inclusion; the widening covers stable
  `0.3.x`); align the `zod` dependency with the rc.1 line (`^4.6.6`); remove
  the unused `clientRequestSchema` import; make runtime-coupled smoke tests
  skip loudly (genuine absence only) outside a dsh profile; add a
  runtime-independent stale-icon test.
- **M2 — rc.1 admission integration (done).** Register the enterprise
  `webserver/authorize` listener (`createEnterpriseAuthorizer`): trust-fence
  403, fail-closed 401/503, cached per-principal Peer admission with
  generation tombstones (`peerForPrincipal`/`generationOf`/`disposePeerFor`);
  add `auth.resolveTokenSync` for the synchronous listener; add the
  `auth.onSessionsRevoked` seam and wire logout/disable/delete/admin-revoke
  and the absolute-expiry sweep to Peer eviction (Peer disposal closes the
  user's mux streams); dispatch fetch routes after principal resolution and
  inside the principal scope, with `sessionAccess.canWrite` on query-string
  targets (`authorizeFetchRoute`, closes the upload bypass); mark `/login`
  and `/api/auth` `auth: 'anonymous'` so rc.1's default-required admission
  cannot deadlock first login; set the `/api` route `auth: 'required'` with
  the handler fence kept as defense in depth; thread the webserver-admitted
  Peer through the request (WeakMap side table) so dispatch reuses one
  identity per request and refuses revoked (aborted) admissions; sweep both
  idle- and absolute-expired sessions with Peer eviction; route
  `$events/result` through the gateway's registered RPC interceptor so
  approval/question replies reach the Peer-equality dispatch (the public
  `invoke()` path bypasses it), forwarding the inner business payload the
  gateway parser requires; normalize business args once (`businessArgsOf`)
  so authorization, ledger, and dispatch read the same object; gate every
  event settlement fail-closed on the
  enterprise event-answer policies (the gateway delivers every pending
  waterfall to every answering owner stream and exposes no eventId
  correlation, so Peer equality alone is not session access; a missing
  provider refuses);
  sweep idle- as well as absolute-expired sessions with an in-memory
  activity clock immune to the persistence write-throttle and cleaned on
  revocation; release the revocation subscription through the inject fiber's
  effects. Verified by `test/admission.test.mjs`
  (decision, lifecycle, and fetch-authorization tests) and the full suites
  against published rc.1 packages in a profile-shaped tree (29 tests: 28
  pass, 1 environment skip outside a dsh profile); independently
  security-reviewed twice (all findings fixed or explicitly residual).
- **M3 — Runtime acceptance on an rc.1 profile.** Install an rc.1 dsh build
  (Node ≥ 26.13.1), add the plugin to a scratch profile, and exercise:
  login/logout, 401/403 fence behavior, mux stream admission, session
  list/search projection, Personal Workspace provisioning, group sharing,
  admin console, and the rc.1 client stack (React 19, dynamic UI packages —
  `lib/client.js` has not been rebuilt against them). Blocked on obtaining a
  runnable rc.1 runtime (see Open gates).
- **M4 — Per-frame stream visibility.** Filter mux stream frames by
  `sessionAccess` where the upstream protocol allows it, without breaking
  owner-peer waterfall delivery. Requires an upstream-aligned design; do not
  start before M3 establishes the behavioral baseline.

## Open gates

1. No runnable rc.1 dsh runtime on this workstation (installed: 0.1.1-rc.2).
   M2 needs one; building upstream from source requires `pnpm install` plus
   `build:artifacts` in the rc.1 tree (heavy but feasible) or a published
   rc.1 `dsh` CLI install once available.
2. The mandated `.agents/` specifications named in the task do not exist in
   any reachable tree (see above). If they surface later, this record must be
   re-checked against them before M2.
3. `lib/client.js` (merged browser bundle, ~465 KB, 13k lines) is built from
   the unavailable original monorepo. Its rc.1 compatibility is asserted only
   at the module-registration level (smoke tests); any client-side contract
   drift will surface in M3's browser pass.