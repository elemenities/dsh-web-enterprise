# Acceptance and release gates — DSH Web Enterprise

This is the verification contract for build, analysis and upgrade tasks. Use with AGENTS.md and the appropriate playbook. Every gate is evidence-based. Do not claim readiness merely because a build succeeds. Apply the relevant subset during each milestone; full release requires all mandatory gates for enabled features. Disabled features must be explicitly gated at UI and backend, with negative tests proving they cannot be invoked. Record `PASS`, `FAIL`, `BLOCKED`, `NOT RUN`, or justified `N/A` for each gate; blocked mandatory gates are not passes.

## 1. Baseline, build and plugin composition

| ID | Required verification | Expected evidence |
|---|---|---|
| BASE-01 | Exact initial v0.3.0-rc.1 or approved current version; full tag commit and artifact set match | Manifest, lockfile, actual runtime version, source refs |
| BASE-02 | Clean reproducible dependency install/build; peer dependencies and framework identity compatible | Commands, dependency tree, build logs |
| BASE-03 | Custom enterprise profile launches via supported DSH CLI | Real runtime smoke test, redacted effective config |
| BASE-04 | Enterprise plugins declare services/config/dependencies and clean up lifecycle effects | Source + lifecycle tests |
| BASE-05 | Security plugins required; startup/reload fails closed without auth/policy/storage | Negative startup and request tests |
| BASE-06 | No unnecessary upstream fork/private UI imports; exceptions documented | Source/import review and ADR |
| BASE-07 | API and adapter contracts validated against pinned real runtime | Contract suite, no fake production responses |

## 1A. Fork migration gates (mandatory)

| ID | Required verification | Expected evidence |
|---|---|---|
| FORK-01 | Actual fork HEAD and ancestry recorded; parent and DSH runtime refs distinct | Git status, sanitized remotes, full commits, version manifest |
| FORK-02 | Legacy executable/export/patch/test and data inventory; license provenance resolved for distributed code | Feature disposition matrix and provenance review |
| FORK-03 | Actual rc.1 runtime loads candidate with compatible peer graph and single framework identity | Clean isolated profile smoke test, dependency graph, engine check; not manifest-only |
| FORK-04 | Recovered source builds all shipped artifacts deterministically or with documented normalized equivalence | Two clean builds, export/asset checks, legacy behavioral parity tests |
| FORK-05 | Known stream authorization gap resolved or affected route disabled, including revocation and approval/question routing | Synthetic cross-user stream tests and authorized interaction tests; no data before authorization |
| FORK-06 | HTTP fetch/upload and downloads gated by authenticated resource authorization before any side effect | Anonymous and unauthorized synthetic request negatives, permitted positives |
| FORK-07 | Old ingress cannot bypass new enterprise API or policy | Direct port/route inventory, alternate native path negative tests |
| FORK-08 | Existing local users, role grants, group sharing, sessions and project ownership preserved or migrated correctly | Disposable data migration and rollback rehearsal; no implicit widening |
| FORK-09 | Parent sync and runtime upgrade separately reviewable; package identity changes planned | ADR, before/after refs, candidate diffs, release and migration evidence |

FORK-05/06/07 are P0 blockers for multi-user exposure and mandatory regression tests for all upgrades. If an unsafe route cannot be repaired, disable it at all ingress paths and prove the denial; do not mark a disabled feature as implemented. No release while required source/build, migration or security gates are blocked.

## 2. Identity, RBAC and runtime security

| ID | Required verification | Expected evidence |
|---|---|---|
| SEC-01 | OIDC successful and invalid issuer/audience/signature/expiry/state/nonce/redirect handling | IdP integration + negative tests |
| SEC-02 | Secure session cookies, CSRF, session fixation prevention, expiration/revocation/logout | HTTP and browser tests |
| SEC-03 | Issuer+subject identity, least-privilege provisioning, safe groups/roles/admin assignment | Synthetic users and role mapping tests |
| SEC-04 | Cross-user/tenant session/list/search/history/download/approval/cancel access denied | Two or more synthetic tenants/users, direct API tests |
| SEC-05 | Project membership/resource authorization, revocation and concurrent access enforced | Negative resource and stale-role tests |
| SEC-06 | All ingress paths protected, including native carrier, WS/SSE, runtime/admin and static/private files | Port/route inventory and direct access tests |
| SEC-07 | Active stream and pending actions revalidated on access revocation | Live stream/approval negative tests |
| SEC-08 | Worker isolation: separate home/volumes/identity, non-root, no host secrets/socket, restricted resources/egress | Actual sandbox/container configuration and tests |
| SEC-09 | Safe file APIs: path boundaries, symlinks, upload/archive limits and downloads | Disposable malicious-path/fixture tests |
| SEC-10 | Tool/approval policies enforce denied operations and delegated subagents/skills/MCP paths | Real runtime negative policy tests |
| SEC-11 | Connector credentials scoped; no secrets in browser, logs, API outputs or test fixtures | Source/config review and synthetic marker scans |
| SEC-12 | Trusted plugin install/activation, dependency integrity, no arbitrary remote client code | Supply-chain and privilege review |
| SEC-13 | Audit accurate, minimal, protected and content-redacted; auth outages fail closed | Audit and fault-injection tests |
| SEC-14 | Request limits, concurrency/quota controls as enabled, safe markdown/HTML rendering | Abuse-resistance and UI/API tests |

The ROLE-01 through ROLE-12 gates in `.agents/specifications/RBAC-AND-CHAT-ONLY.md` are mandatory additional release gates for role-based feature availability, chat-only access and preference separation. Include their individual statuses in verification reports.

## 3. Conversation and workspace behavior

| ID | Required verification | Expected evidence |
|---|---|---|
| CHAT-01 | New Chat without a user-visible directory picker or visible hidden workspace | Browser e2e + native session reference |
| CHAT-02 | Actual native Chat selected, correct feature set, no workspace read/write or command execution | Real runtime capability and negative tests |
| CHAT-03 | Mode locked after first message as required by baseline; safe new conversation UX | API and browser tests |
| CHAT-04 | Persistent history, list, rename/archive/delete policy and restart/resume | Real history fixtures and restart |
| CHAT-05 | Personal directories/runtime never leak between users or into projects | Isolation and enumeration tests |
| AGENT-01 | Standard mode executes only approved capabilities in isolated environment | Real worker integration |
| AGENT-02 | Tool approval, denial, question, cancellation, failure and delegated actions handled safely | Real event/approval tests |
| PROJ-01 | Projects map to native registered workspace and correct file/context scope | Real workspace/session test |
| PROJ-02 | Multiple authorized sessions share correct project directory, unauthorized users denied | Membership, concurrent write tests |
| PROJ-03 | Project instruction support truthful and mode-specific; deletion/unregister/files semantics distinct | API/UI tests and documented limitations |

The UX-C01–10 gates in `.agents/specifications/CONVERSATION-FIRST-UX.md` are additional mandatory conversation UX checks; apply them alongside CHAT/AGENT/PROJ and TMP gates.

## 4. Temporary conversation privacy

Use unique synthetic markers in inputs, outputs, tool arguments/results, files, errors and events. Enumerate actual sinks and inspect before/during/after expiry and crash/restart. Do not use real private data. Demonstrate no unintended persistence within system control, with external provider retention caveats explicitly documented. A passing UI history test alone is insufficient.

| ID | Required verification | Expected evidence |
|---|---|---|
| TMP-01 | Temporary conversation not listed in history, search, exports or memory; no persistent transcript or event projection | API/UI negative tests and store inspection |
| TMP-02 | Native persistence redirected/disabled, ephemeral runtime home/volume and caches | Actual runtime/store inspection |
| TMP-03 | No content in enterprise logs, telemetry, audit, diagnostics, provider log-upload mechanisms or backups | Synthetic marker scan and config review |
| TMP-04 | TTL, cancel, logout/revocation, crash/restart, orphan cleanup and expired access denied | Lifecycle and failure tests |
| TMP-05 | Files/artifacts ephemeral, download access scoped, no leftover native session/workspace registration | File and metadata verification |
| TMP-06 | No unintended connector/shared-project writes or persistent memory influence; external retention limitations disclosed | Integration/policy review and negative tests |
| TMP-07 | Missing ephemeral storage/policy fails closed; no fallback to persistent chat | Fault-injection tests |
| TMP-08 | Temporary Standard independently gated and verified or unavailable at all entry points | Real tool/subagent/MCP coverage or disabled-feature negative tests |

## 5. Enterprise API and independent UI

| ID | Required verification | Expected evidence |
|---|---|---|
| API-01 | Versioned validated API, error contracts, resource authorization, pagination/idempotency | Contract and negative tests |
| API-02 | Correct ordered streaming, replay/reconnect, deduplication, cancellation, completion/error | Integration with real events and failure cases |
| API-03 | Unknown harmless events render safely; unknown approvals/policy events fail closed | Fixture and runtime adapter tests |
| API-04 | Capabilities reflect upstream support AND enterprise policies; backend rechecks | Per-user capability tests |
| UI-01 | Independent SPA/shell, plugin contributions, no private native UI dependencies | Source and browser verification |
| UI-02 | Normal Chat, Temporary Chat, Projects, native mode selection and accurate labels | E2E flows |
| UI-03 | Loading/empty/error/reconnect/denied states, cancellation, safe Markdown/code | Component/browser tests |
| UI-04 | Responsive layout, keyboard navigation/focus, labels, theme contrast | Accessibility checks and actual browser evidence |
| UI-05 | Admin roles/groups/identity/audit and file/artifact features gated in backend and UI | Authorized/unauthorized e2e flows |

## 6. Operations, upgrades and release

| ID | Required verification | Expected evidence |
|---|---|---|
| OPS-01 | Reproducible image/package, pinned versions, secure deployment config and secrets injection | Build artifacts/digests and config review |
| OPS-02 | Health/readiness, restart recovery, bounded runtime lifecycle and observability | Fault tests and health checks |
| OPS-03 | Migration from supported previous version preserves persistent sessions/projects/identity/access | Sanitized upgrade fixture and real migration run |
| OPS-04 | Consistent backup/restore and tested rollback; ephemeral content excluded | Rehearsal logs and rollback runbook |
| OPS-05 | Upstream change/compatibility matrix, release notes, known limitations and version manifest | Docs and evidence refs |
| OPS-06 | CI enforces required tests; dependency PRs not auto-promoted | CI configuration and run results |
| OPS-07 | Independent QA/security review, no unresolved high/critical release blockers | Reviewer findings and retest evidence |
| OPS-08 | Explicit release approval; no unapproved production deployment/publish | Recorded decision and scope |

## 7. Minimum end-to-end scenarios

Use a disposable environment with at least two synthetic users from separate tenants or mutually isolated access domains, a project member and a nonmember, and a test admin. A mock provider can make deterministic tests reproducible, but pinned-runtime integration tests must exercise actual DSH lifecycle; label any real provider/network tests not run. Include login, personal Chat, streaming, session restart, project creation and authorization, Standard tool approval/denial, temporary chat expiry/crash cleanup, cross-user denied requests, role revocation during SSE and upgrade of existing persistent data. Test missing/failed auth and runtime services. Do not declare a real provider feature verified solely through mocks.

## 8. Reporting template

```markdown
# Verification — <scope/version>
- Enterprise revision:
- DSH tag / full commit / runtime package:
- Environment and test data:
- Scope and limitations:

| Gate ID | Status | Command/evidence | Notes/owner |
|---|---|---|---|
| BASE-01 | NOT RUN | — | — |

## Commands and results
## Failures and reproducible steps
## Security/privacy review and unresolved findings
## Migration/rollback evidence (if applicable)
## Decision: ready for specified scope / blocked / not ready
```

Store in the relevant task report or `docs/verification/`. Never fill missing evidence with fabricated test output. Production readiness requires all applicable mandatory gates, remediation of high/critical security/privacy findings and explicit release approval. Any disabled feature must fail closed. A prerelease upstream baseline is not magically converted to an upstream stable version by enterprise testing.
