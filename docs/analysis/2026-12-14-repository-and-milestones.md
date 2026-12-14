# Analysis — repository readiness and proposed milestones M21–M29

## Executive summary and verdict

**Not ready for enterprise release or shared use across trust boundaries.** Keep the current plugin restricted to isolated development, one trust domain per instance, storage and OS identity. Even local rc.1 acceptance is not established for this revision: two conditional OAuth callbacks remain on policy hold. No current regression, browser or provider run was performed for this assessment.

**Keep the fork.** It has local accounts, resource ownership, a working design for group sharing, and substantial rc.1 admission and regression work through M20. It is still a plugin for the native `web` application, not the independent enterprise product specified in `.agents`. The older discovery description understates the containment work; the M20 label overstates progress if read as completion of the new product phases.

**Decision requested for planning:** start with M21, a reproducible record of exactly what is being evaluated. Run containment and source recovery in parallel against that baseline. The first product outcome is **M25: a Chat-only employee signs in, sends a personal native Chat without choosing a directory, receives a streamed response, and resumes it after restart without access to anyone else's data**. Make Agent, Projects and Temporary Chat separate, later authorizations. [Milestone proposal](#prioritized-action-plan) · [Gate matrix](#test-evidence-and-release-gate-matrix).

## Scope, baseline, environment and limitations

Snapshot and public-source access: 2026-12-14. Scope: fork root `.`, actual shipped code, reference source, tests and acceptance tooling, current documentation and history, targeted tagged DSH source, public GitHub and npm metadata. Criteria: [fork migration](../../.agents/specifications/FORK-MIGRATION.md), [project prompt](../../.agents/specifications/PROJECT-PROMPT.md), [conversation UX](../../.agents/specifications/CONVERSATION-FIRST-UX.md), [RBAC](../../.agents/specifications/RBAC-AND-CHAT-ONLY.md), [acceptance](../../.agents/standards/ACCEPTANCE.md), [analysis](../../.agents/workflows/HOW-TO-ANALYZE.md) and [multi-agent workflow](../../.agents/workflows/MULTI-AGENT.md).

| Line of history | Observed reference | Meaning |
|---|---|---|
| Product | [elemenities/dsh-web-enterprise](https://github.com/elemenities/dsh-web-enterprise/commit/ac9fef81d65e667ccf66967ed3608f1a0da2a911) `main` at `ac9fef81d65e667ccf66967ed3608f1a0da2a911` | `origin/main` equal at inspection, 0 ahead/behind. No staged or unstaged tracked edits; one pre-existing untracked `RC1_ACCEPTANCE_PLAN.md`, untouched. HEAD adds the operating pack; `051d15568f5e0d753b8fad5cb5d6e8b34eb50a39` is the preceding M15–M20 integration. |
| Enterprise parent | [Chammoon/dsh-web-enterprise](https://github.com/Chammoon/dsh-web-enterprise/commit/380c7f06317119e2bbfe8c7908931e8032f86bf7) public `main` at `380c7f06317119e2bbfe8c7908931e8032f86bf7` | Same full commit occurs in local product ancestry. Thus the observed parent tip is the common base for these two tips [inference from history, not a separate merge-base command]. Only `origin` was configured. No parent sync indicated by this snapshot. |
| Runtime upstream, separate project | [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87), tag `dsh-v0.3.0-rc.1` → `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` | Local tag and [published ref](https://api.github.com/repos/deepseek-ai/deepseek-harness/git/ref/tags/dsh-v0.3.0-rc.1) agree. Initial candidate `0.3.0-rc.1`, not an accepted release pair. No upgrade proposed. |
| Enterprise artifact | [package.json](../../package.json) `@duiba/dsh-web-enterprise@0.1.0-rc.5`, private ESM | Product version is not the DSH version. `repository.url` still names `Chammoon/web-enterprise`, neither the current origin nor its named parent. Use commits and artifact digests, not package version alone. |

**Evidence levels:** source verified = inspected source, repository metadata or registered test definitions; documented = prior reports or upstream documentation; inferred = consequence to validate; unknown/blocked = insufficient evidence. Nothing here is newly runtime verified. `U/` below means the pinned DSH tree above; other paths are relative to the fork.

Linux x64, read-only investigation. No shell commands, builds, installs, profile changes, tests, live service access, browser review, model calls or data migrations. No project-local dependency installation, product lock, CI workflow, deployment package, current release receipt, `docs/project` records, ADR collection or compatibility manifest was visible in the inspected checkout. Installed CLI, Node, real symlink/peer graph, active overlays, actual listeners, storage and loaded service identities remain unknown. The historical global CLI observation in [the migration note](../migration-dsh-0.3.0-rc.1.md) is not a fresh measurement. Its statements that `.agents` was unavailable predate HEAD. The untracked M3 plan is neither a result nor the current recipe.

## Agent/task execution log

Two batches via the task facility, all read-only. No worker changed files or ran tests. The orchestrator checked the product history, selected source, tagged contracts, public metadata and gate logic, then reconciled the reviews. This new report is the only output; it does not change project status or approve the proposed roadmap.

| ID / worker | Role and result | Disposition |
|---|---|---|
| T1 BuildMap | Scout, done — exports, reference drift, packaging, provenance | Retain shipped code as reference for parity; recover incrementally. |
| T2 NativeContracts | Upstream research, done — presets, carrier, persistence, SDK | Use tagged contracts; validate worker transport before committing to it. |
| T3 PolicyEvidence | Independent defensive review, done — authority and lifecycle controls | Distinguish historical gaps from controls now present; keep ingress gates open. |
| T4 ReleaseEvidence | QA source review, done — historical versus current acceptance | Require a fresh receipt and separate policy decision. |
| T5 RuntimeDesign | Architecture review, done — SDK versus native service worker | Prefer a scoped native-service worker unless SDK equivalence is demonstrated. |
| T6 GateChallenge | Independent milestone review, done — dependencies and coverage | Move search correctness, denied states, accessibility and migration tests ahead of cutover. |

## Current architecture and trust/data flow

The package patches `dsh-base` + `dsh-web-app`, launched with `dsh --profile web`. [cordis.patch.yml](../../cordis.patch.yml) disables the stock connection, token, remote connection and selected UI/reference features. `web-runtime` and `modules` depend on the enterprise connection. The patch inserts five Host entries and a client-roster root. Activation depends on services, not textual order. This is **one shared Host**, not isolated execution per account.

| Boundary | Source-verified behavior | What remains to prove |
|---|---|---|
| Browser → HTTP | `lib/host/auth-local.js:1886–1966`, `connection-enterprise.js:63–75,985–1020`: origin/Host checks; anonymous login, local auth subtree and exact favicon exception. Other routes require a current cookie-derived Peer and access service; desktop openers refused. Auth API applies its own loopback-authority check. | Real TLS/proxy policy, failed provider/reload behavior, every alternative listener and active callback. Host is not a client network identity. |
| Identity → RPC | `lib/core/auth.js:currentPrincipal/withPrincipal` use AsyncLocalStorage. `connection-enterprise.js:peerForPrincipal` caches an answering owner Peer per user, with eviction generations. `businessArgsOf`, `boundRequest` and `session-mutations.js` bind canonical targets and recheck annotated operations. | Owner is a **DSH transport kind**, not an enterprise permission. Ordinary gateway calls require equivalent policy coverage; no automatic enforcement for future methods. |
| Session → ownership | `session-access.js:authorizeNamedCreation/prepareCreation/prepareFork/commitOwnership` check reuse, capture creator and scope and serialize attribution to the returned ID. `connection-enterprise.js:605–708` commits before acknowledging success. `stream-publication.js` defers publication until ownership is known. | Native create, registry attachment and ledger write are separate commits. Reconcile loss of power, retries, forks, corrupt records and competing writers. |
| Mux → browser | `enterprise-mux.js:admit/upgrade/pump`, `stream-access.js:authorizeOpen/projectItem`, `stream-authority.js:changed` bind sockets, filter baselines/live data and invalidate on scope/service changes. `stream-events.js:project/answer` binds approval/question to writer, Peer, client and event. | Independent Host cancellation, slow/reconnecting clients, pending actions during revocation and actual tool turns. A closed socket is not proof that work stopped. |
| Files → response | `connection-enterprise.js:218–222,459–484,716–829,924–975` limits registered Fetch to binary upload, Markdown and single-session export; separate encoded upload uses the direct agent target. Writer checks before dispatch and during delivery; `session-attachments.js:checkImageHistory` requires read authority and exact historical image reference. `writer-response.js` guards headers/chunks. | No side effects on refusal; revoke during transfer; confirm mounted/shared parity. Previously delivered bytes or already-dispatched writes cannot be undone. |
| Management | `web-settings.js` projects display data; preview acknowledgement is scoped to a live Peer, not consent. `connection-enterprise.js:115–145` denies host families including terminal, workspace files, plugin management, account and connector controls. | Native model tools, in-process plugins and connectors are distinct from web controls. The group directory picker remains available under loopback authority. |

## Feature and native capability matrix

This also records the proposed disposition of existing functionality. “Present” means source present, not a passing acceptance gate.

| Capability | Actual fork → native rc.1 evidence | Disposition / data constraint | Gate |
|---|---|---|---|
| Local login, accounts, roles, groups | Present: `auth-local.js:LocalAuthService`, `AuthAdminGateway`, `GroupsGateway`; scrypt, expiring sessions, throttling and revocation | Reuse identity records and hashes; repair bootstrap/cookies. Add OIDC through one principal model, not email-based linking. | SEC-01–03, FORK-08 |
| RPC, WS, files, interactive replies | Present under the native carrier with targeted restrictions; `test/{admission,stream-access,fetch-access}.test.mjs` | Keep as a regression and rollback target. Migrate reviewed policies; retire the external carrier only after full parity or proven denial. | FORK-05–07 |
| Private history and sharing | Present: personal owner-only; group membership for reads, creator plus membership for writes, administrator group audit. `session-access.js:canRead/canWrite/libraryRows` | Preserve IDs, memberships, sole writer and lineage. Replace automatic administrator group reading with separately approved, audited scope; no implicit personal-content access. | FORK-08, SEC-04–05, ROLE-07 |
| Personal Chat and search | Partial: visible registered workspace required, not a personal Chat product contract. Full-text search enabled by fixture, not default. | Migrate personal mappings without deleting old folders. Return flat scoped history, no host paths. | CHAT-01–05, UX-C01–07/09 |
| Agent and Projects | Partial: native Standard and group workspaces exist, not separate grants or worker boundaries. `session-access.js:canCreateWorkspace/canManageWorkspace`; `session-mutations.js:rules` | Keep supported group collaborations; independently authorize personal Agent, project Chat, project Agent, creation and administration. | AGENT-01–02, PROJ-01–03, ROLE-05 |
| Temporary Chat / Agent | No verified ephemeral lifecycle. Native logs, caches, attachments and provider contributions exist. | New retention policy, not another native mode. Keep temporary Agent and shared temporary writes unavailable until separately proven safe. | TMP-01–08, ROLE-04 |
| Enterprise browser, API, admin | Legacy settings, identity badge, picker, composer guard and reconnect exist; no independent product API/shell evidenced. | Migrate administration and sharing features behind a versioned API. Preserve legacy access until tested cutover, never parallel public ingresses of unequal strength. | API-01–04, UI-01–05 |
| Operations | Interactive packed-web harness; not a repeatable build, tenant sandbox, migration or restore rehearsal. | Keep harness, add immutable builds, independent CI and approval evidence. | BASE, FORK, OPS |

## Findings

Priority indicates sequencing; severity is impact if exposed or shipped, **not** a statement that access or loss occurred. Likelihood describes the precondition. Each row gives the minimum corrective action and the test that can close it; milestone owners and dependencies follow below.

| ID / severity / confidence | Evidence, expected versus actual and impact | Smallest remediation and regression evidence |
|---|---|---|
| **SEC-001 · P0 High · high confidence in hold, runtime unknown** | `acceptance/rc1-direct-cases.mjs:account-callback,mcp-callback` retain `callback-scope`. `U/packages/host/webserver/src/index.ts:609–658` places request middleware before route admission. Temporary account/MCP handlers have their own checks. Idle inventory cannot establish active scope. | M22: keep unused integrations unreachable in the effective profile and prove that, or separately authorize isolated lifecycle verification. Require both decisions independently reviewed; no hold deletion as a substitute. |
| **SEC-002 · P0 High · high** | `SECURITY.md` trust model, `connection-enterprise.js:115–145` and `U/packages/bundle/web-app/presets/standard.patch.yml`: a loopback-authority picker and shared Host tools remain. OS access and profile-changing agent actions are outside web denials. This matters whenever mutually untrusted users share a Host. | M22/M24: deny unnecessary surfaces; isolate each trust domain, credentials, storage and execution. Prove two workers cannot access each other's resources and delegated operations obey policy. |
| **SEC-003 · P0 High · high** | `auth-local.js:888–902,1552–1558,buildSessionCookie`: fresh unconfigured bootstrap logs the generated password. `HttpOnly` and `SameSite=Strict` are present but the cookie omits `Secure`. The harness supplies a password and tests HTTP loopback. This does not meet enterprise secret or HTTPS requirements. | M22: require protected bootstrap or fail closed; no secret output. Enforce secure cookies, rotation, CSRF and explicit proxy/TLS rules. Test empty bootstrap, login failures, rotation, expiry, logout, and scan sanitized outputs with synthetic markers. |
| **SEC-004 · P0 High · high on code, impact conditional** | `lib/core/auth.js:authorizeRpc`, `connection-enterprise.js:1207–1255`, `writer-response.js:1–2`: general RPC policy abstention is not default-deny. Generic calls do not all use the bound-operation response guard. Upgrade drift or mid-call grant loss needs proof, particularly for delayed history and questions. The reviewed census is not runtime authorization. | M22: require an explicit reviewed operation/resource decision, including shared and alternate transports. Test unknown registrations, service loss and stale grants during waiting, dispatch, delivery and settlement. Preserve legitimate owner answers. |
| **PRIV-001 · P0 High · high on defaults** | `U/packages/bundle/base/cordis.patch.yml` and `U/packages/session/session-log-deepseek/src/index.ts:52–75,239–305`: eligible official requests can include additional canonical session logs by default. Feedback-triggered OTel is separate. No deployment-specific exclusion proof. No actual transfer observed. | M22: disable unapproved exports before real prompts and verify effective configuration and outgoing requests separately. M27: scan all sinks after expiry and crashes, including the two separate upload mechanisms. |
| **BUILD-001 · P0 High · high** | `package.json`, `README.md` rebuild section and source differences below: no reproducible source-to-`lib` build or immutable peer graph. Recompiling `src` as-is would drop working behavior. Provenance of bundled code/attribution unresolved. | M21/M23: freeze current artifacts, reconstruct by module, verify exports, behavior and two clean builds, confirm notices and rollback package. |
| **DATA-001 · P1 High · high on design** | `connection-enterprise.js:boundRequest`, `session-access.js:adoptPersonalSessions`, `SECURITY.md` session mutations: a crash after native creation can leave an unowned session. Personal provisioning adopts missing ledger rows from registry membership. Mixed or legacy data needs stronger evidence before migration. | M24: durable intent and reconciliation, one writer, deny uncertain mappings. Rehearse interrupted and repeated migrations plus full rollback; compare IDs, grants, file bytes and histories. |
| **IAM-001 · P1 High · high** | `auth-local.js:12–24` exposes seven legacy permissions. `session-access.js:isAdministrator/canRead/canWrite/canCreateWorkspace` implements group audit and membership conventions, not independent product actions or tenant policy. `agentPresets/select` checks writability, not entitlement to Agent. | M24–26: issuer + subject, deny-by-default action/resource grants and execution-time checks. Exercise Chat-only, Agent-only relative to Projects, member-without-creation, project Chat-only and platform-admin-without-content. |
| **UX-001 · P1 High · high** | `connection-enterprise.js:boundRequest` refuses create without workspace ID; `stream-access.js:workspaceRow` includes path; `stream-events.js:register` returns `host.home`. `lib/client.js:11259–11267,13290–13508` depends on native UI. The target forbids those browser details and requires personal Chat by default. | M25: own the API and minimal shell. Verify fresh/returning users, abandoned drafts, repeated sends, errors, clean personal reset, effective preset, restart and absence of path metadata across the wire. |
| **API-001 · P1 High · high on ordering** | `connection-enterprise.js:177–195` filters `items` but retains upstream `hasMore`. `U/packages/api/session-controller/src/list.ts:164–260` limits before the enterprise filter. `acceptance/rc1-sessions.mjs:750–753` stays below 20. With mixed ownership, a page can hide eligible results and metadata need not describe authorized hits. | M22 contain or keep content search off. M25 scope before limiting; exercise more than 20 interleaved matches, all-hidden first page, membership change, stale cursors, no foreign counts/snippets. |
| **REL-001 · P1 High · high** | `acceptance/rc1-release.sh:17–61` freshly installs tools and downloads Chromium without an explicit archive digest check. The interactive gate cleans up its temporary tree. Historical M3 results do not attest to HEAD or release rollback. | M21–23: pin inputs and verify downloaded artifacts, archive redacted receipts, automate machine checks without simulating review. M29: restore and rollback the candidate under independent review. |
| **PERF-001 · P2 Medium · medium** | `session-access.js:library`, `session-attachments.js:checkImageHistory`, `enterprise-mux.js:pump` show broad live/cold enumeration, potential whole-log scans on misses and a per-socket backpressure threshold. No throughput or memory claim is supported. | M25/M28: profile representative synthetic histories, cold misses, concurrent sends, slow/disconnected clients and cancellation. Track p95 latency, memory, queue bounds, fairness and worker cleanup before optimizing. |

## Security, privacy and isolation assessment

**The original stream and HTTP findings are historical, not a diagnosis of HEAD.** There is source-level evidence of remediation. FORK-05 and FORK-06 still require a current execution with owner, member, outsider, anonymous, revoked and admin identities. FORK-07 remains blocked. Active native account and MCP callbacks are **not** the proposed enterprise OIDC callback. Native handlers check origin/path, state and attempt lifetime (`U/packages/account/deepseek-account/src/index.ts:782–844`, `U/packages/mcp/mcp-client/src/oauth.ts:177–224`); that is neither a demonstrated bypass nor proof of enterprise isolation.

| Data / trust boundary | Current stores and behavior | Required protection |
|---|---|---|
| Identity | `auth` v1: seed flag, users/password hashes, roles, groups, token-digest-keyed `login_sessions`. In-memory throttles, activity stamps, Peer generations, picker reservations and pending event grants. | Migrate stable IDs and hashes without plaintext, invalidate old bearer sessions on cutover, audit account changes without content, deny on policy/storage outage. Never link accounts by email alone. |
| Authorization | `session_access` v3: `session_owners`, `workspace_access`; native registry separately owns grouping. Startup/listing can provision personal directories. | Record tenant, owner, managed/hidden status, runtime and native IDs, scope, preset, retention and lineage explicitly. No ownership inference from names or directories. |
| Native durable data | `U/packages/bundle/base/cordis.patch.yml:142–246`: JSONL session history under `DSH_HOME/sessions`, JSON domains under `storages`, projection cache, attachments; web adds workspace registry. `acceptance/rc1-fetch.mjs` addresses content objects under `attachments/v1`; `cordis.patch.yml` roots personal folders under `personal-workspaces`. | A consistent backup must include all durable parts. Separate archive, unregister, history deletion and file deletion. Stop writes before snapshot/cutover; test fork references, orphan repair and restore. |
| Other sinks | Working files, model context, temporary uploads, exports, spill/diagnostics, credential stores, search, browser memory/cache, feedback, provider metadata and connector actions are separate concerns. Effective memory/index, backup, logging and external retention policies unknown. | Default deny unapproved egress; never equate `DSH_TELEMETRY_DISABLED=1` in the test runner with absence of provider log contribution. No permanent replay, backups, external writes or plaintext diagnostics for ephemeral content. Document provider limits. |

Revoke at the server and worker, not just the navigation layer. `stream-authority.js` distinguishes scope loss (4003), grant (4002) and retirement (1001); `lib/client.js:11312–11494` blocks stale writes and rechecks identity. Test both connected and disconnected revocation, pending approvals/questions, role edits, token expiry, user disable, concurrent tabs, worker failure and delayed output. Cancellation must stop future work where possible, not promise reversal of completed side effects.

## Upstream compatibility and dependency assessment

### What is shipped, and what can be recovered

`package.json` exports `.`, `./client`, `./host/*`, `./cordis.patch.yml`, `./src/*` and `./package.json`. The 18 executable JS files are the roster root, merged browser asset, two core services, five Host entry points and nine Host helpers. `lib/core` is internal; the Host wildcard also exposes helpers. The root default `apply` and two browser-oriented Host `apply` functions intentionally have no Host behavior. `lib/client.js` registers three factories and the composing fourth entry. This is not an SPA build.

| Executable evidence | Why reference source cannot replace it |
|---|---|
| `lib/index.js` vs `src/bundle/web-enterprise/index.ts` | Default Cordis plugin vs empty module export. |
| `lib/host/connection-enterprise.js` vs `src/client/connection-enterprise/index.ts:10–12,307–391` | Gateway, slash-form commands and local guards vs former `@duiba/*` aliases, API proxy and dotted method names. |
| `lib/host/session-access.js:842–859` vs `src/host/session-access-enterprise/remote.ts:140–153` | Shipped cold rows use `snapshot.header`; reference expects flat `meta.id`. The tagged `SessionPersistenceSnapshot` has `header`. |
| `lib/host/{enterprise-mux,session-attachments,session-mutations,stream-access,stream-authority,stream-events,stream-publication,web-settings,writer-response}.js` | No one-to-one corresponding typed files identified. Characterize the security-sensitive behavior first. |
| `lib/client.js:1417–1423,7482–7488,11259–11267,13489–13508` | Two embedded Zod 4.4.3 regions, React/JSX and native UI primitives resolved by the browser loader, source-map references without matching shipped maps. Verify externals and notices separately from Host dependencies. |

**Recovery lead:** historical [eight-package tree](https://github.com/elemenities/dsh-web-enterprise/tree/a4e652bc92b14b7a2fe37b2fd11f16527ec7c1d5/packages) contains earlier types, generated descriptors, maps and package manifests. Its `packages/client/ui-enterprise/tsconfig.json` expects monorepo bases, vendored Cordis and sibling packages; its carrier manifest references the former API proxy. Use as forensic input, not as a buildable replacement. Preserve history and attribution. The manifest's MIT declaration alone does not settle licenses for embedded artifacts. No root license text or notices were identified at HEAD.

### Compatibility decisions

- **Loader:** actual `engines.dsh` is `>=0.2.2-rc.5 <0.4.0`, not the discovery pack's `<0.3.0`. `U/packages/boot/app-boot/src/plugin-compatibility.ts:52–99` selects an explicit engine over peers and includes prereleases. Even the former range could admit rc.1 under this loader. The current range admits more than the tested candidate. `compatibility-preflight.ts:64–106` can disable incompatible rows. Verify required services, not just a running process. Do not broaden compatibility or use exemptions.
- **Dependencies:** Host uses `ws ^8.21.3`, `zod ^4.6.6` and 26 wildcard peer declarations. Tagged gateway exports `./stream-protocol`. Registry CLI metadata pins base and web-app at rc.1; the upstream lockfile is not this plugin's lock. Capture actual package paths, peer identity including one Cordis realm, resolved versions, symlinks, loader/overlay order and browser module bindings in both focused and installed profiles.
- **Connection:** `U/packages/client/connection/src/{authentication,rpc-host}.ts` offers `connection.authentication.register` and credential-aware `admit`. The fork replaces it. Its `EnterpriseConnectionService.admit` returns the in-process browser Peer after a trust check and `rpc.handle` does not register a handler (`connection-enterprise.js:411–442`); these are not the mounted `/api` authorizer. Do not expose these partial interfaces as general ingress. Inventory consumers and test or remove unsupported surfaces. `U/packages/api/gateway/src/index.ts:474–494,774–817` checks non-owner resources while forwarded answers require an owner; `rpc-host.ts:143–165` restricts exact Fetch to owner. Switching peer kind alone would not preserve behavior.
- **Native modes:** `U/packages/bundle/web-app/presets/{chat,standard}.patch.yml` declare `chat` and `standard`. Chat includes web tools, not filesystem or shell child rows. Standard includes filesystem, shell, skills, jobs, delegation and conditional plugin management. Host-added tools can extend effective capabilities. Both web and `sdk-preset` registry configurations default to `standard`. Explicitly request and verify `chat`; deny unexpected presets and model/tool choices, including on resume.
- **Lock:** `U/packages/preset/agent-preset-registry/src/{session.ts:40–76,index.ts:397–421}` folds recorded selection and `turn/start`; an open turn or started recorded preset blocks changes. Imported logs without a recorded preset are a special case. Do not infer effective mode from the creation header or number of messages. Freeze product mode on first accepted send; never silently escalate.
- **Location and retries:** `U/packages/api/session-controller/src/commands.ts:119–157,340–389` accepts either workspace or cwd, with a default cwd if neither is given; prompt receipts check request IDs. `agent.ts:333–424` can return a different ID for a nonblank session. `U/packages/workspace/workspace/src/index.ts:805–853` can bootstrap grouping by directory. Prefer an isolated managed cwd without registration; prove no regrouping after restart. Otherwise use an explicit hidden mapping, not a name filter. A caller ID or a prompt receipt alone is not end-to-end create/send idempotency.

## UI/UX and accessibility assessment

The native sidebar, workspace picker slots, Enterprise Settings and composer guards are useful transition assets. The browser acceptance source checks actual workspace rows, path editing and membership refresh (`acceptance/rc1-browser.mjs:788–831,938–956`); `rc1-sessions.mjs:60–83` explicitly expects each personal path. These are **legacy contracts**, not proof that every user manually selects a directory, nor tests of the target workspace-free flow. Preserve the existing suite separately when adding product tests.

The independent UI should begin with a local draft, no durable allocation on repeated New Chat clicks, and a model selection limited by capabilities. First send binds a server-resolved personal scope, native mode, retention and idempotency key. A project or Agent context must not carry over. No workspace-write, terminal, directory or denied navigation for Chat-only users. After lock offer a new conversation. Show reconnect, cancellation, denied/error, expiration and unsupported states truthfully. Implement safe rich text, keyboard/focus, labels, mobile layout and contrast in the first slice, not just at polish time. No current visual or accessibility pass is claimed.

## Test evidence and release-gate matrix

**Historical, documented only:** [migration note, M3](../migration-dsh-0.3.0-rc.1.md#m3-results) reports 36 tests, zero skips and four boots. That is not the current eight-file, five-boot gate. `test/auth-smoke.test.mjs` exercises crypto primitives directly; `test/admission.test.mjs` and `test/smoke.test.mjs` can skip without resolvable Cordis. `acceptance/rc1-search.mjs:85–107` appends synthetic messages/events; `rc1-events.mjs` triggers interactions through fixtures. Neither is a real model-driven Agent workflow.

**Exact later checks, not run here:**

| Command from fork root | What it establishes / expected disposition from source |
|---|---|
| `node acceptance/rc1-unary-release.mjs` | Register validation only. No explicit unary hold identified; expect exit 0 if valid. Not a regression run. |
| `node acceptance/rc1-direct-release.mjs` | Register validation only. Expect exit 2 with `HOLD callback-scope account-callback` and `HOLD callback-scope mcp-callback` if valid. |
| `bash acceptance/rc1-release.sh` | Interactive, disposable Linux x64 environment only, after reviewing external installs and downloads. Requires TTY, Bash, Node/npm, curl, unzip, Chromium libraries and private visual review. Installs Node 26.13.1, DSH rc.1, pnpm 11.28.5, ws 8.21.3, Playwright 1.56.1 and Chromium build 1194. Not an offline check. |

`acceptance/rc1-release.mjs` runs `test/{admission,auth-smoke,smoke,stream-access,fetch-access,unary-coverage,direct-coverage,release-gate}.test.mjs`, then one packed `acceptance/rc1.mjs` run. `rc1-release-gate.mjs` rejects skips, incomplete receipts and changed captures. Require admission, without-access, seeded, registrations and restart boots; admin, outsider, owner, reader and new-member contexts; private/no-store responses; and human review of admin, picker, reader, revoked-reader, settings, plugins and commands images. Preserve redacted commit, tarball integrity and lock hashes before automatic cleanup. **0 GO** means local web-profile acceptance only; **2 HOLD** means checks/review completed with open decisions; **1 ERROR** means incomplete or failed, no decision. A successful earlier stage cannot clear policy. No exit code was observed here.

### Gate assessment

`FAIL` = inspected design contradicts the target or a required deliverable is absent, not a reported test failure. `BLOCKED` = missing prerequisite or unresolved policy. `NOT RUN` = requires fresh observation. Ranges assign the stated status to every included ID. No disabled feature earns N/A without UI **and** backend denial proof. No runtime passes awarded.

| Gate IDs | Status | Evidence or missing proof → owner milestone |
|---|---|---|
| BASE-01 | BLOCKED | Source/tag and registry metadata identified; no complete matched installed set → M21 |
| BASE-02 | FAIL | No frozen reproducible build → M23 |
| BASE-03 | FAIL | Current launcher target is `web`, not an enterprise profile → M23 |
| BASE-04, BASE-05 | NOT RUN | Cordis effects and missing-access checks present; lifecycle, missing auth, reload and storage faults need execution → M22–23 |
| BASE-06 | FAIL | Native UI dependency remains, no target separation decision recorded in product → M25 |
| BASE-07 | BLOCKED | Enterprise adapter and contract suite not established → M24–25 |
| FORK-01 | PASS | Source provenance only: fork, observed common ancestor and independent runtime pin recorded in this report. Formal support manifest remains outstanding. |
| FORK-02 | BLOCKED | Inventory below; bundled-code provenance and notices unresolved → M21–23 |
| FORK-03 | NOT RUN | Fresh packed load, exact graph and framework identity → M21 |
| FORK-04 | FAIL | Reference/executable drift → M23 |
| FORK-05, FORK-06 | NOT RUN | Source controls and synthetic regressions present, no current delivery/side-effect proof → M21–22 |
| FORK-07 | BLOCKED | Both conditional callback decisions and alternate ingress proof → M22, repeat M24–25 |
| FORK-08, FORK-09 | BLOCKED | Migration, rollback, separate sync/upgrade records → M24/M29 |
| SEC-01, SEC-03 | BLOCKED | OIDC and least-privilege group reconciliation absent from current provider → M24–25 |
| SEC-02 | FAIL | Secure-cookie/bootstrap requirements not met by current profile; retest full lifecycle → M22 |
| SEC-04, SEC-05, SEC-07 | NOT RUN | Synthetic account tests exist, not current cross-domain or pending-action proof → M22/M25–26 |
| SEC-06 | BLOCKED | Active ingress review incomplete → M22 |
| SEC-08 | FAIL | Shared Host is not a worker isolation design → M24 |
| SEC-09, SEC-10 | BLOCKED | File confinement, effective tools and delegation proof → M24/M26 |
| SEC-11 | FAIL | Bootstrap log path; connector secret isolation unverified → M22/M24 |
| SEC-12, SEC-13, SEC-14 | BLOCKED | Runtime plugin authority, dependency integrity, redacted audit, fault/limit/rendering evidence → M22–28 |
| CHAT-01, CHAT-05 | FAIL | Personal registration and paths in current product surface → M25 |
| CHAT-02, CHAT-03, CHAT-04 | NOT RUN | Native presets and historical restart evidence are not end-to-end Chat, lock and history verification → M25 |
| AGENT-01, AGENT-02 | BLOCKED | Isolated execution and real delegated lifecycle → M26 |
| PROJ-01, PROJ-02 | NOT RUN | Existing groups require managed mapping, isolation and concurrent writer tests → M26 |
| PROJ-03 | BLOCKED | Project context/deletion contract → M26 |
| TMP-01–TMP-08 | BLOCKED | No ephemeral implementation or complete unavailable-feature proof → M25 deny, M27 qualify |
| API-01, API-04 | FAIL | Native RPC and fixed grants, no versioned capability contract → M25 |
| API-02, API-03 | BLOCKED | Normalized replay, unknown-event handling and cancellation → M24–25 |
| UI-01, UI-02 | FAIL | Native shell and workspace-oriented navigation → M25–27 |
| UI-03, UI-04 | NOT RUN | Browser resilience, safe rendering and accessibility → M25 onward |
| UI-05 | BLOCKED | Scoped role, audit and file interfaces → M26/M28 |
| OPS-01, OPS-06 | FAIL | No reproducible deployment artifact or repository CI workflow evidenced → M23/M29 |
| OPS-02 | NOT RUN | Health, limits, recovery and monitoring → M24/M29 |
| OPS-03, OPS-04, OPS-05 | BLOCKED | Previous-version upgrade, restore, support manifest and rollback records → M21/M24/M29 |
| OPS-07, OPS-08 | BLOCKED | High findings remain; no release retest or approval → M29 |

| ROLE gate | Status | Missing enterprise evidence |
|---|---|---|
| ROLE-01 | FAIL | Chat-only provisioning without project/workspace dependency |
| ROLE-02 | FAIL | Enforced denial and absent Agent/project navigation for Chat-only |
| ROLE-03 | FAIL | Independent denial of workspace discovery and project resources |
| ROLE-04 | BLOCKED | Separate temporary entitlement, unavailable denial and retention proof |
| ROLE-05 | FAIL | Independent Agent, Projects, creation, model and search grants |
| ROLE-06 | BLOCKED | Reversible preference cannot override authorization or stale state |
| ROLE-07 | FAIL | Personal checks exist; administrator automatically reads group content, no separate exceptional scope |
| ROLE-08 | BLOCKED | OIDC mapping/conflict/removal plus active work revocation |
| ROLE-09 | BLOCKED | Actual runtime policy across Standard, MCP, skills, models, automation and children |
| ROLE-10 | NOT RUN | Nondestructive access changes across persistent data and preferences |
| ROLE-11 | BLOCKED | Tenant-scoped admin, self-escalation negatives and protected audit |
| ROLE-12 | BLOCKED | Upgrade/rollback mapping parity and unknown capability denial |

| UX gate | Status | Missing enterprise evidence |
|---|---|---|
| UX-C01 | FAIL | Visible personal registration; explicit personal native Chat default not enforced |
| UX-C02 | NOT RUN | Reset after project/Agent without inherited context or rights |
| UX-C03 | NOT RUN | Double click, abandoned draft, lost acknowledgement, retry and bounded cleanup |
| UX-C04 | FAIL | Flat history, hidden registrations and scoped search metadata |
| UX-C05 | BLOCKED | Chat controls and effective runtime capabilities, direct denial |
| UX-C06 | NOT RUN | Lock projection, imported logs and new-conversation alternative |
| UX-C07 | NOT RUN | Restart/bootstrap cannot regroup personal history or alter project membership |
| UX-C08 | BLOCKED | Truthful temporary lifecycle, unavailable denial, no silent fallback |
| UX-C09 | FAIL | Workspace paths and Host home in existing browser protocol |
| UX-C10 | BLOCKED | Full conversation migration and upgrade regression suite |

## Alternatives and architectural decisions recommended

1. **Preserve the web plugin for migration, not as the new browser contract.** Patching more native slots is the shortest route to local fixes but retains native path/state coupling. A separate public wrapper in front of an equally accessible native service does not close ingress. Avoid a greenfield rewrite, vendoring upstream, private source imports or another launcher.
2. **Proposed:** independent same-origin SPA → versioned enterprise API in a Cordis profile → resource policy and runtime broker → private authenticated worker started by the supported `dsh` launcher. Only the enterprise API faces users. Keep the privileged control plane out of agent execution. Use an explicit environment allowlist, non-root identity, isolated home/volumes, read-only profile, no host control socket, bounded resources, restricted egress and scoped credentials. No shared writable runtime for unrelated principals.
3. **Test two worker options in M24.** The official `sdk-preset` stdio interface is the simpler candidate for prompts, resume, approval and questions. But `U/packages/sdk/protocol/src/types.ts:155–244` has runtime-wide events and no explicit history list/page or per-turn cancel method. `sdk/server/src/server.ts:727–778` resolves the process default for new sessions and restores the recorded preset while reapplying model selection. `sdk/client/src/launch.ts:125–155` defaults to `sdk` and inherited environment. A timeout is not cancellation. Prefer a narrow Cordis service adapter **inside the isolated worker** if the SDK cannot meet history, live delta, cancellation and project requirements. `U/packages/core/agent/src/{index,runtime-types}.ts` exposes setup, `cancel`, `whenIdle`, `followup` and transient `agent/assistant-stream`; `sessionPersistence` exposes durable history. These are source seams, not a verified integration. Keep communications private; do not create a second browser gateway. Third-party HTTP bridges are not needed to start.
4. **Keep one history and one authorization system.** DSH owns execution, presets, tools, model adapters, persistence, workspace registry and logs. Enterprise owns opaque conversation IDs, tenant/owner, grants, project association, retention, isolation, runtime/native IDs, request receipts, audit and quotas. Reuse local principals alongside OIDC. Validate the actual preset and resource on create, resume, send, history, files, approvals and delegated work. Never trust a caller-supplied path or owner.
5. **Stream an authorized projection, not the raw runtime.** Use versioned schemas, bounded SSE and opaque cursors for the SPA, with explicit terminal states, request correlation and deduplication. Distinguish transient attempt chunks from committed sequence and acknowledged input from completion. Reconcile with native history after reconnect; reject unknown consequential events and render unknown harmless events safely. Disconnect slow consumers safely. No bearer tokens in URLs, raw reasoning, credential metadata or host paths.

## Prioritized action plan

**Proposal, not work already approved or in progress.** Continue numbering after the fork's M20. Phase numbers refer to `.agents`, not commit labels. Sizes are relative engineering scope, not dates. A milestone closes on evidence, not on code landing. Implementation may proceed locally behind disabled features; no skipped security gate becomes permission for exposure.

| Milestone / phase / priority | Depends on · owner · size | Deliverable and measurable exit |
|---|---|---|
| **M21 — Freeze and replay** · 0 · P0 | Current checkout · release + QA · M | Record three refs, hashes, actual Node/CLI, peer/loader identities, effective profile, provenance gaps, feature map, threat model, compatibility candidate and project task graph. Run the isolated commands above. Capture a fresh, redacted result tied to the exact snapshot. A completed regression with explicit HOLD can close **discovery only**. Any ERROR stays an unresolved verification task. |
| **M22 — Contain remaining ingress** · 0A · P0 | M21 baseline · security + carrier · L | Resolve or prove unreachable both callback paths; close generic/alternate authority gaps; harden local bootstrap, TLS, cookies, logging, search metadata and unapproved egress. Re-run packed tests, service faults, stream/approval revocation and file negatives. Require FORK-05/06/07 and independent security review for this scope, with no unresolved policy holds. Local GO is not enterprise authorization. |
| **M23 — Recover the build** · 1 · P0 | M21; integrate M22 changes before switching artifacts · build + plugin maintainers · L | Reconstruct typed source, initially separate from `lib`. Start with one policy helper and its characterization tests; cover all shipped exports, browser factories, CSS and notices. Pin dependencies/toolchain, add CI for machine checks, create a supported enterprise profile with required-service startup/disposal tests. Two clean equivalent builds, packed parity, proven rollback package and resolved redistribution provenance before cutover. |
| **M24 — Prove isolation and recovery** · 1–2 · P1, blocker for shared use | M22 + M23 for integration · runtime + data + security · L | Compare SDK-preset and native service worker in isolated fixtures. Demonstrate explicit Chat, controlled cwd, live deltas, cancellation, writer fencing, restart and no native client ingress. Establish tenant/identity/resource mapping and idempotent intent records. Dry-run sanitized legacy migration twice, interrupt it, restore and compare ownership, memberships, hashes, history, files and preferences. Quarantine ambiguous records. Require SEC-08 and FORK-08 evidence before data cutover. |
| **M25 — Personal Chat end to end** · 2 · P1 | M24 · identity + API + frontend + QA · L | OIDC code + PKCE, state/nonce/token checks, issuer+subject, least privilege and explicit local option. Ship scoped capabilities, correlated/redacted audit, bounded API, SSE and independent accessible shell. Fresh and returning Chat-only users: draft → one first send → native `chat` → cancel/reconnect → searchable flat history → restart/resume. Two isolated users, admin without content, direct denial, stale/revoked sessions, invalid IdP claims, no paths/duplicates/orphans. Test all unavailable features denied in UI and backend. |
| **M26 — Agent and Projects** · 3 · P1 | M25 · runtime + project policy + UI · L | Qualify personal `standard` separately from project membership and creation. Test project Chat without Agent, Agent without Projects and member without creation. Managed project files, symlink/race checks, concurrent writers, explicit instructions, approval/denial/question/cancel, delegated policy and reset to personal Chat. Require AGENT-01–02, PROJ-01–03, ROLE-05/09 and relevant UX/security gates. |
| **M27 — Temporary Chat** · 4 · P1 | M25 plus isolation and sink controls; independent of M26 · privacy + runtime · L | Separate grant, ephemeral home/volume and events, explicit expiry/banner and provider caveat. Inspect unique markers across all sinks before/during/after TTL, logout, cancellation, crash and restart. Missing ephemeral storage refuses creation. TMP-01–08, ROLE-04, UX-C08; prove temporary Agent unavailable unless independently qualified. |
| **M28 — Enterprise management and UX** · 5 · P2 | M25 core; integrate enabled M26/M27 features · admin + UX + operations · L | Finish scoped role/group editing, effective-access preview, model/connector policy, audit review, quotas, reversible simplified navigation, responsive themes and trusted UI extension points. Verify self-escalation denial, keyboard/screen-reader flows, safe rendering, stale preferences and service degradation. Benchmark bounded representative loads. |
| **M29 — Release and upgrade rehearsal** · 6 · P2, mandatory before release | M21–28 or explicit, proven feature exclusions · release + independent QA/security · L | Immutable package/image, secure deployment and health checks, CI, support matrix, backup/restore and rollback rehearsal, separate runtime upgrade and parent-sync exercises. Re-run every applicable gate on the final artifact, including individual UX and ROLE gates. No high/critical blocker, independent review and explicit scoped human approval. No implicit deployment. |

**Parallel work:** M22 and M23 can start from the same recorded snapshot; one owner integrates the patch and manifest. M24's disposable contract study and data inventory can start early, but no migration, profile cutover or shared exposure follows from a prototype. M26 and M27 can proceed separately after M25. M28 polish must not postpone core accessibility, audit or authorization. M29 repeats earlier checks on the built artifact.

**First implementation handoff:** distinguish the candidate and accepted pair in `compatibility/supported-versions.json`, reconcile the existing migration note with the operating pack, and initialize project status, roadmap, task graph, feature map and threat model under the prescribed paths. Keep old artifacts and data untouched until a tested switch. These are proposed M21 outputs, not changes made by this analysis.

## Open questions and blocked verification

- Can the two provider callback capabilities be completely absent from every exposed profile while preserving required model access? Prefer removal/isolation over a new exception. No live IdP interaction is authorized here.
- Which installed runtime, overlays, dependencies and previous persisted formats are actually supported? Inspect only an approved isolated environment and sanitized fixtures. No distribution before licensing and artifact identity are resolved.
- Does the selected worker preserve native mode, cancellation, deltas, effective model, lineage and managed workspace behavior after restart? Decide by the M24 experiment, not by an SDK method name.
- Which historic group-audit privileges may be retained? Require an explicit migration decision and a separately audited grant. Unknown owners and preset-less or conflicting histories must not gain authority by default.
- What provider egress, retention, quotas and recovery objectives are approved? Until confirmed, disable optional content transfers and unverified temporary/agent capabilities. No performance or privacy guarantee follows from this report.

## Sources and artifact record

- [Product tree and individual blob identifiers](https://api.github.com/repos/elemenities/dsh-web-enterprise/git/trees/ac9fef81d65e667ccf66967ed3608f1a0da2a911?recursive=1), [public parent tip](https://api.github.com/repos/Chammoon/dsh-web-enterprise/commits/main), [pinned runtime architecture](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/architecture.md), [release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1). Local inspection used Git status/history/tag/commit and tagged-source readers, source searches and static public metadata reads. Product paths and tagged symbols are cited above.
- [README](../../README.md), [SECURITY](../../SECURITY.md), [migration evidence](../migration-dsh-0.3.0-rc.1.md), [release driver](../../acceptance/rc1-release.mjs), [evidence validator](../../acceptance/rc1-release-gate.mjs), [direct register](../../acceptance/rc1-direct-cases.mjs), [unary register](../../acceptance/rc1-unary-cases.mjs).
- Git object IDs from the public recursive tree matching product HEAD, **not** freshly computed archive digests: `lib/` tree `59bad8a876fa92a8f0cbe26dad45183b0324db13` (covers all executable artifacts), `lib/host/` tree `b9a41478ae0974655b5c62cf905513f3b1610c1f`, `lib/core/` tree `2f833901f6f159e70582f9a127666fbdf29a5943`, `lib/client.js` `f8ee7d4946ff64fcf6bd1875a3e0c68472009d08`, `lib/index.js` `14515b93acdc859a0d47662c3b12f1617468ddf2`, `src/` tree `b2faa78d034317e93bb2c55ac7769d51073adf6a`, `cordis.patch.yml` `bfcb579c78821425b68fd43a52860a7db50f733d`, `package.json` `4ff8c6abddf574a220a2d98537869ca03bf9a35f`, `README.md` `cf214a7691aa961e09b464aa60c992028fa76017`.
- Registry-declared integrity for the three primary rc.1 packages below. Metadata only; no downloaded-byte, signature, full transitive dependency or runtime equivalence claim.

| npm `0.3.0-rc.1` | Published `dist.integrity` |
|---|---|
| [@deepseek-ai/dsh](https://registry.npmjs.org/@deepseek-ai%2Fdsh/0.3.0-rc.1) | `sha512-phmaf91dmom0fQ7aHhLz37fV8jl6NAbpZYCUd3/g8AJ6ifwRvly5bWRr9nzgoAFPJ/n0SGiGgJG9ksaSLmWPKA==` |
| [@deepseek-ai/dsh-base](https://registry.npmjs.org/@deepseek-ai%2Fdsh-base/0.3.0-rc.1) | `sha512-iTRIvrbzqpxR3oOUGMPCLOG4J7vs49hmFOSnw/UWz58GGZQTUtfpCmloztITwGmWYDAT5Vgs19bftVgbu82WyQ==` |
| [@deepseek-ai/dsh-web-app](https://registry.npmjs.org/@deepseek-ai%2Fdsh-web-app/0.3.0-rc.1) | `sha512-mkNaXFYmMbVzb8HlIQu+I+CvBceoHgxvCeqIh76lAnqnNqtF0Kl9eSdhaYn7KLuYYGT2hx3gfCw2kPNSFeJCoQ==` |
