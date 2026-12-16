# Migration Architecture — DeepSeek Harness 0.3.0-rc.1

Status: M4 covers the M3 live-stream disclosures. M5 restricts uploads and
single-session exports to current writers. M6 blocks web access to terminals,
workspace-file operations and desktop openers. M9 restricts configuration
writes and M10 blocks web plugin management. M11 withdraws reference discovery
and automatic session snapshots. M12 and M13 check unary and direct web
access. M14 combines regression checks, visual review and both recorded
policy decisions. M15–M20 extend that gate to login recovery, ownership,
offline changes, scoped operations, private assets and response-backed
browser evidence. M22 withdraws both OAuth providers, feedback and web
content search, hardens local login and requires explicit RPC grants.
These checks do not establish tenant isolation.
Use separate instances, storage and OS permissions
across trust domains. Source citations refer to the pinned Harness tree;
acceptance uses the published CLI.

## Baseline pin

| Item | Value |
|---|---|
| Mandated baseline | dsh `dsh-v0.3.0-rc.1` |
| Pinned commit | `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` (2026-12-12, "Merge pull request #10360 … worktree-release-dsh-0.3.0-rc.1") |
| Previous line | `dsh-v0.2.2-rc.5` = `9c2670d3bce5275e0d1610272958121af87787bb` (plugin's current minimum engine) |
| Acceptance runtime | `@deepseek-ai/dsh@0.3.0-rc.1`, isolated web profile, Linux x64 |
| Upstream tree used for verification | shallow clone of the tag at `/tmp/dsh-rc1` (reproducible: `git clone --depth 1 --branch dsh-v0.3.0-rc.1 https://github.com/deepseek-ai/DeepSeek-Harness.git`) |

The global CLI also reports `0.3.0-rc.1`. Acceptance uses neither the global
installation nor a workstation profile.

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
| `RpcId`, `clientRequestSchema` | `packages/client/connection/src/index.ts:38,43` | Both exported. M1 removed the unused schema import. |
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
  it to `>=0.2.2-rc.5 <0.4.0` so the whole `0.3.x` line passes the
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
- **M3 — Packed web profile and browser acceptance (done).** See below.
- **M4 — Per-frame stream visibility (done).** Enforce subscription and
  delivery permissions, including per-event writer settlement.
- **M5 — Writer-only uploads and single-session exports (done).** Deny
  unreviewed registered Fetch operations and require the current writer
  for both upload transports, Markdown and root-only ZIP.
- **M6 — Web access to host capabilities.** Refuse terminal, workspace-file
  and desktop-opening requests for every web account. Keep the loopback
  group workspace picker.
- **M7 — Session mutation authorization.** Require the named source session
  and current writer access for rename, fork, model selection, prompt,
  queue changes and cancellation.
- **M8 — Session image reads.** Require current read access and an exact
  image reference in the named session's history.
- **M9 — Read-only web configuration.** Keep settings, credential status
  and model discovery available without granting deployment writes.
- **M10 — Profile plugin management.** Refuse direct web management and
  recommendation actions for every account and withdraw the stock controls.
- **M11 — Session and file references.** Block both discovery APIs and
  disable automatic cross-session snapshots independently of the picker.
- **M12 — Unary coverage.** Compare observed unary bindings with the
  reviewed register. Check role decisions across membership removal,
  restoration and restart, and require browser calls for each role.
- **M13 — Direct web access.** Check WebServer registrations and actual
  responses, including admission, cache directives and mux upgrades.
  Account and MCP OAuth callback checks cover idle listeners only.
- **M14 — Release decision.** Require complete focused and packed runs,
  visual review of this run's captures and two independent policy decisions.
- **M15 — Accounts.** Prevent concurrent duplicate names; recover from
  unavailable identity checks and failed sign-out, including a second tab.
- **M16 — Ownership.** Preserve the original creator and scope on successful
  creation and fork, expire unused workspace choices, and hide removed
  creators' group shares. Membership and admin audit supersede legacy flags.
- **M17 — Reconnection.** Block writes until fresh checks, handle grants and
  removals missed offline and suppress queued copies of settled prompts.
- **M18 — Unary targets.** Require the declared target, recheck current
  rights through delivery, filter workspace receipts and refuse unbound
  child, job, document and dynamic control operations.
- **M19 — Web authority.** Refuse deployment actions for every role. Retain
  display catalogs and local administration. Require login for scripts and
  plugin resources. Clear old proxy and browser caches during migration.
- **M20 — Release evidence.** Test and package a single source snapshot.
  Count successful, correlated browser RPCs, not requests alone.

## M3 results

These are historical results. The current procedure below adds a separate
registration check, bringing the packed run to five boots.

The three focused test files passed (36 tests, zero skips). The separate
packed-profile test passed across four boots: normal, access provider
disabled, message/search fixture, and restart without overlays. The CLI
installed the checkout tarball after `dsh-base` and `dsh-web-app` without a
version exemption. No Harness changes, model credentials or model calls.

- The only advertised entry was the token-free `/login`. Anonymous `/`
  and protected RPCs returned 401; untrusted Host and Origin returned 403.
  Login, cookie attributes, member/admin separation, logout, disable and
  re-login passed. Mux admission, `$events` readiness and revocation close
  code 1001 passed. With access disabled, protected RPC, upload and mux
  returned 503 while login remained available.
- Personal directories were stable and mode 0700. Unary list, targeted
  reads, group sharing, sole-writer restrictions and membership removal
  passed. Independent review led to regression cases for membership loss
  during named creation and workspace reservation cleanup after refusal.
- The search boot enabled `session-query-sqlite` in memory at `first-search`
  and appended real synthetic user messages to two designated sessions.
  Authorized users found message text, not title-only markers; hidden rows
  and snippets were excluded. This does not test search enabled by default
  or pagination: fewer than 20 hits, and `hasMore` precedes row filtering.
  Restart retained ownership, visibility and deduplicated cold/live library
  rows with valid timestamps.
- Chromium 141.0.7390.37 exercised admin, outsider, owner and reader logins,
  settings, member creation, sign-out, workspace control visibility,
  single/multiple group selection, cancel, retry after a lost reservation
  response and an interrupted create, directory adoption, library navigation
  and writable versus read-only composers. The picker was driven from the
  sidebar, not independently from each of the other two slot locations.
  Admin, directory and reader screenshots were inspected in scratch storage.

## Reproduce acceptance

From the checkout root use Bash, a recent bootstrap Node and npm, `curl`,
`tar`, `unzip`, `sha256sum` or `shasum`, and Chromium's system libraries.
Setup downloads pinned tools from npm, the Playwright CDN and, on macOS,
nodejs.org. Linux x64 and native macOS arm64/x64 have separate selections;
see the [platform record](verification/M30.md) for actual test coverage.
No global DSH, existing profile, Docker or model credentials are needed.

### Diagnose the installed login

```bash
bash acceptance/rc1-release.sh --smoke
```

This packs the current checkout, installs it into an empty `web` profile,
uses a synthetic account in Chromium, checks reload and revocation, then
removes the profile. It never resets a real account or approves a release.
A successful smoke does not test the credentials or state in your own home.

For an existing installation use the exact printed loopback **`/login`**
URL. Anonymous `/` returning 401 is expected. Do not switch between
`localhost` and `127.0.0.1`, use a forwarded URL or change the port mid-login.
A fresh domain requires `DSH_BOOTSTRAP_ADMIN_PASSWORD` in the launcher
environment before first boot; changing it cannot reset an existing user.

| Login result | Next check |
|---|---|
| Setup or install error | Check native CPU, tool availability, network and pinned inputs. Do not bypass a checksum. |
| POST 401 | Check the intended profile, account status and original credentials. |
| 403 | Check exact host, port, origin and that the connection is direct loopback. |
| 429 | Wait for the login throttle; do not loop retries. |
| 503 | Check bootstrap, storage access and required services; preserve the profile. |
| 200, then the shell fails | Check the session response, same-origin cookie persistence, asset loading and plugin version. |

Report only OS/CPU, versions, failed step and HTTP status. Never share
passwords, cookie values, private captures, raw requests or profile data.

### Attended acceptance

```bash
bash acceptance/rc1-release.sh
```

1. **Setup.** The attended command takes no arguments and requires an
   interactive terminal. It creates a private tree
   under `/tmp` with a fresh home, caches and web profile. It installs
   Node 26.13.1, `@deepseek-ai/dsh@0.3.0-rc.1`, pnpm 11.28.5, ws 8.21.3,
   Playwright 1.56.1 and Chromium build 1194. The runtime supplies the
   `@deepseek-ai/*` peers. The attended and automated checks share npm
   11.13.0 and the reviewed `acceptance/runtime/package-lock.json`. A
   checksum mismatch stops setup; do not resolve a replacement graph.
   The launcher stages package metadata, patch, README, `lib`, `src`,
   tests and acceptance once. Both phases use this private snapshot.
2. **Focused.** All eight test files must pass without skips: admission,
   auth smoke, smoke, stream access, Fetch access, unary coverage, direct
   coverage and the release gate. Stream access includes stream policy.
3. **Packed.** One test verifies the snapshot tarball contains the shipped
   files but no tests, dependencies or evidence, then installs it into the real web
   profile at `/` on loopback. It checks admission, a disabled access
   provider, seeded data, registrations and a clean restart, in that order.
   The final boot exercises five isolated browser contexts: admin, outsider,
   owner, reader and new member. The `PASS` lines report regression results,
   not approval. Record the tarball integrity, runtime and profile lock
   SHA-256 digests and login, session and shell cache classes. The profile
   lock references the temporary tarball. All three cache classes must be
   `no-store`; owned responses also require `private`. Browser minimums
   require a matching successful JSON response in the enrolled page and
   document. Failed attempts, other tabs and stale responses do not count.
4. **Captures and review.** At `REVIEW`, open all seven PNGs in the printed
   private directory. Compare them with the checklist below. The command
   checks the exact file set and matches each image to the browser's bytes
   both before and after your answer. It does not judge the images.

| Image | What to verify |
|---|---|
| `admin.png` | Enterprise administration roster includes the new member; no password is visible. |
| `picker.png` | The hosted directory chooser shows scratch folders. |
| `reader.png` | The shared conversation shows its image and a read-only composer. |
| `revoked-reader.png` | The personal view no longer shows the group conversation, image or workspace. |
| `settings.png` | Models configuration is read-only and shows no credential values. |
| `plugins.png` | More tools in the right sidebar retains plugin creation but not plugin management or browsing. |
| `commands.png` | The slash-command menu appears over the writable composer. |

Type exactly `REVIEWED` and press Enter **only if all seven match**.
Otherwise press Enter without typing to reject the review. Keep the images
private. The launcher removes the entire scratch tree on exit, including
on failure. There is no non-interactive review option.

**Policy.** Only after review and the second image check does the command
evaluate both registers. `POLICY unary` and `POLICY direct` count held
topic/ID pairs, not distinct routes. A hold is an unresolved decision, not
a finding that the route is vulnerable. Read the final line and exit status:

| Result | Exit | Meaning |
|---|---|---|
| `GO` | 0 | All checks and review completed, and neither register records a blocker. This is local rc.1 acceptance only, not publication or deployment approval. |
| `HOLD` | 2 | Checks and review completed, but at least one policy question remains open. |
| `ERROR <stage>` | 1 | Setup, focused tests, packed test, captures, review or policy evaluation failed or was incomplete. There is no release decision. |

To inspect recorded decisions alone, run either command separately with
Node. Neither runs regression tests, reviews images or gives an integrated
release decision.

```bash
node acceptance/rc1-unary-release.mjs
node acceptance/rc1-direct-release.mjs
```

## M4 stream acceptance

M3 recorded the following disclosures to an authenticated outsider. M4
turns each one into a failing regression assertion if it recurs:

| Endpoint | Observed outside the authorized group |
|---|---|
| `workspace/follow` | Foreign Personal Workspaces, group workspace, private and group session IDs |
| `session/control` | Private and group session projections |
| `session/follow` | Private and group snapshots with synthetic message bodies |
| `$events` | Private ID, owner's path and message marker during creation |

M4 checks opening, snapshots and live delivery. It correlates each answer
to the offering Peer, `clientId` and `eventId` and tests writer-only
settlement, concurrent events and replay refusal. Revocation closes the
socket (1001); membership loss forces reload (4003), and grants require
reconnection (4002). The browser checks include the revoked reader's view.

## M5 upload and export contract

Only a session's current writer may stage a binary file or image, stage
an encoded file via `fileUploads/upload`, copy Markdown or download a ZIP.
The creator must still belong to the group for group sessions. Reading
or auditing another member's conversation is insufficient. Use an
authenticated `GET /api/session.export?sessionId=<URL-encoded-id>&includeDescendants=false`
for one log plus its referenced attachments. The stock menu and `/export`
request a tree; the preflight is refused with 403, not silently narrowed.

Unreviewed registered Fetch operations are blocked for all roles. This
includes file previews, changes summaries/diffs, related desktop actions,
chat import and some plugin images. The packed profile checks actual
registrations, stages fresh synthetic files, verifies storage and inspects
the ZIP root rather than treating a missing route as proof of denial.

## M6 host access contract

Neither an administrative role nor ownership of the target session permits
terminal access, workspace file browsing or opening files, folders and
settings documents in desktop applications. Web users may still see controls
for unavailable actions. The group workspace picker requires a loopback
`Host` header and a loopback socket peer. It can list and
create directories or use a native folder chooser.

The packed checks distinguish WebServer's plain-text denial of the
`/open-in-app` catalog, icons and launch action from the API's JSON refusal
of `terminal/list`, `workspaceFiles/list` and `desktopFiles/canOpen`.
They use scratch directories and no valid application launch target.
Terminal and workspace-file subscriptions must fail before delivering data
without interrupting an allowed subscription. Chromium checks the browser
module list independently of the server denials.

## M7 session mutation contract

Use `payload.args.request.sessionId` in the rc.1 envelope, or
`request.sessionId` in direct business arguments. Clients relying on a flat
`sessionId` must move it into `request`. Missing or unauthorized targets
return HTTP 403 `not-session-owner`, not a native error inside HTTP 200.
The writer must still have access immediately before dispatch. Revocation
does not cancel commands already sent. A fork inherits its source's private
or group scope. Session creation still supports server-generated IDs.

## M8 image read contract

For `session/attachment`, pass `request.sessionId` and the complete
`request.attachment` returned in session history. Send `request` as the
only business argument. Keep the original metadata, including the name
and original dimensions when present. An ID alone, a staged upload or
an image from another readable session is not sufficient.

Personal images are available only to the owner. Current group members
and auditing admins can read shared images. History includes a fork's
inherited prefix, not its parent's later events or a descendant's log.
The reference need not be on the current page. Checking a miss can
require reading the whole session, including on a cold start.

An inaccessible session and an unproven reference both return HTTP 403
`session-not-readable`. Unavailable authorization or history returns 503.
Only an authorized native read can return an image error inside HTTP 200.
Responses are private and not cacheable. Revocation interrupts delivery,
not work already dispatched or bytes already received. Upload and export
permissions are unchanged.

## M9 web configuration contract

Use POST without a query on `/api/settings/describe`,
`/api/credentials/describe` and `/api/models/catalog`. Honor `writable:false`
and `hasDocument:false`. Send up to 64 names in `refs` per credential
lookup; each entry reports only `configured` and `writable:false`. Invalid
names return a correlated `gateway/bad-request` error inside HTTP 200.
Ask the host operator to change shared settings, credentials and the default
model. Web writes return HTTP 403, including for enterprise administrators.
Changing a session's model still follows the writer rule.

The rc.1 Preview Notice's **Continue** action returns the acknowledged
`ui-settings-general` row without changing its revision. On `settings/conflict`,
refresh the settings before retrying. Acknowledgement is shared across the
account's live tabs and resets on sign-out, revocation or restart. It does
not change another user's notice or persist a deployment preference.

## M10 web plugin contract

After admission, all methods under `/api/pluginManager/`,
`/api/pluginInventory/`, `/api/pluginRegistryProbe/`, `/api/actionCards/`
and `/api/pluginRecommendations/` return 403, including reads and dismissals.
The separate `GET /api/plugin-manager/detail-file` remains blocked. The
packed profile checks all 19 rc.1 methods against live registrations with
registry probes disabled, then restarts with the shipped browser controls.

The Plugins panel, its connector configuration sections, plugin `@`
references, recommendation cards and their General switch are absent.
**More tools → Create your plugin** remains a right-sidebar draft action.
The left global panel list disappears with Schedule and Plugins. Chat hides historical
card markup without removing it from the session. M22 masks `plugin_manager`
for agents and denies its execution even after a writer's approval.

## M11 reference contract

After admission, `/api/sessionReferenceResolver/candidates` and
`/api/fileReferences/list` return HTTP 403 for all accounts, as do other
methods in those namespaces. Don't retry with a different agent or query.
The enterprise web profile disables `ui-reference` and `session-reference`
but keeps `file-reference-local` for model instructions.

Use ordinary text or upload a file instead of using `@` completion,
dragging a session into the composer or choosing **Add to chat** on a file.
Sent files and folders no longer have the picker's chip rendering. Remove
stale reference chips from restored drafts and retype them as plain text.
Historical session labels can still appear. A literal `dsh-session:` link
can reach the model as text; the default Host does not expand it into a
snapshot. Previous messages, recalls, spill files and exports remain intact.

The packed check compares preparation of the same synthetic group message
with the Host resolver explicitly enabled and with the default profile.
Only the override should attach private content. Neither run submits a
prompt. A final restart without overlays checks the browser, including
`/` commands before and after literal `@` input.

## Remaining policy and coverage limits

M21 recorded two holds. M22 removes the owners of `/oauth/callback` and
`/mcp/oauth/callback/<id>` from the pinned profile. Receipt checks cover
provider absence, refused initiation, callback responses and restarts, not
working OAuth. Review any profile change before accepting new callbacks.

Acceptance covers one trust domain only. It does not exercise active OAuth
callbacks, establish host filesystem permissions, test non-root deployments
or cover a broader client transport migration.