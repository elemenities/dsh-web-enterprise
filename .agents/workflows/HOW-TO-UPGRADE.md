# HOW TO UPGRADE — DeepSeek Harness upstream compatibility and release playbook

## Trigger and rules

Execute this when the user requests `upgrade`, `update DSH`, `sync upstream`, or a version bump. If the user says `analyze upgrade`, `check for updates`, or only asks what changed, perform discovery and planning without changing product files. Read AGENTS.md, .agents/specifications/PROJECT-PROMPT.md, .agents/workflows/MULTI-AGENT.md and ACCEPTANCE.md. Initial historical baseline: **DSH v0.3.0-rc.1**, tag `dsh-v0.3.0-rc.1`, published commit prefix `bb6cdc3`. After an approved upgrade, use the repository's accepted baseline as the current version, not the historical baseline.

A dependency bump is not an upgrade until compatibility, security, migration and rollback are demonstrated. Never merge upstream into your enterprise tree as a default strategy, follow `master` blindly, or replace the independently owned frontend. Never update a production instance, push, publish or perform irreversible migrations without explicit permission. Do not automatically adopt a prerelease, nightly, downgrade, or skip versions that require intermediate migrations. The starting rc.1 is an explicit exception to the usual stable-only preference.

## 0. Separate the two upstream streams

This product is the `elemenities/dsh-web-enterprise` fork. Read `.agents/specifications/FORK-MIGRATION.md`. Distinguish (a) DSH runtime releases from `deepseek-ai/deepseek-harness`, (b) parent enterprise-plugin changes from `Chammoon/dsh-web-enterprise`, and (c) our enterprise product release. `upgrade` or `upgrade DSH` means (a) only. `analyze parent changes` means inspect parent changes read-only; `sync enterprise parent` permits a reviewed local selective integration candidate, not a blind merge/rebase. Keep separate PRs, refs, diffs, compatibility results and approval records. Never reset our fork to parent or overwrite custom UI or policies. Parent commits are untrusted until reviewed; assess conflicts, license, security, compiled artifact provenance and native API changes. The initial migration to rc.1 is an explicit exception to the ordinary newer-stable selection rule: it is the requested starting target, not permission to select another prerelease. Record the legacy observed runtime separately; do not invent an installed prior version.

For every candidate audit wildcard upstream peer dependencies, actual runtime resolver/symlink topology, Cordis singleton identity and effective profile patch. Do not widen `engines.dsh` or bypass loader checks merely to make installation succeed. Validate the candidate pin and packaging against the real runtime before claiming support. Repeat legacy stream and HTTP fetch/upload regression tests and source/compiled parity checks. If a parent or runtime change makes legacy components redundant, use the existing feature disposition and migration tests before retirement. Do not mix a parent merge with the initial runtime port unless separately justified and approved.

## 1. Preflight: establish the real current version

Inspect clean/dirty Git state, branch, revision, current compatibility manifest, package manifests, peer dependencies, lockfiles, profile installations, CLI version, effective profile composition, loaded plugins, worker runtime versions, image digests and current schema/storage versions. Record the full resolved current upstream commit and artifact identities, or mark unverifiable fields. A manifest may disagree with the running runtime; do not proceed on false assumptions. Protect uncommitted user changes. Use an isolated worktree/branch and disposable DSH homes/databases/volumes for testing, if tools and permissions allow.

Run a baseline build and the mandatory relevant tests against the current version first. Record existing failures. If a baseline failure blocks meaningful comparison, remediate separately or document and defer. Do not hide existing failures in an upgrade PR. Save sanitized test fixtures for persistent history, project files, role mappings, stream events, migration state, and temporary marker tests. Never copy real tenant data into a test environment without approval.

## 2. Discover eligible targets

Use the official releases page (https://github.com/deepseek-ai/deepseek-harness/releases), official tags, package registry metadata and release artifacts. Record release publication dates, tag, full commit, stable/prerelease status, package versions, package availability, artifact integrity, engine/toolchain requirements and security notices. Distinguish a Git tag from a registry version; verify all required packages are published and resolve together. Do not infer a coherent package set from a common version prefix.

For an explicit target, inspect exactly that version and note if it is a prerelease. For a bare upgrade, prefer the newest eligible stable release after the accepted baseline, subject to supported migration path and compatibility. If none exists, report the best candidates and do not auto-select a prerelease. The user may explicitly authorize testing a prerelease or a sequence of releases. A release candidate may be prepared locally but is not accepted as production stable by default. If no newer eligible target exists, report no-op. If source or registry access is unavailable, record the blocker and avoid a guessed upgrade.

## 3. Multi-agent upgrade reconnaissance

Run actual independent agents where supported, following .agents/workflows/MULTI-AGENT.md:

| Role | Deliverable |
|---|---|
| Scout | Current dependency/profile/patch graph and direct upstream import inventory |
| Upstream Researcher | Current-to-target release and tagged-source diff, public contract changes, new/removed features |
| QA | Current baseline test evidence, fixtures and required regression coverage |
| Security/Privacy Reviewer | Changed trust boundaries, auth, approval, isolation, retention, new data sinks and threat analysis |
| Architect | Adapter strategy, native replacement opportunities, migration and staged adoption plan |
| Executors | Bounded candidate patches after plan approval within task scope |
| Release Engineer | Reproducible package set, migration/rollback rehearsal, candidate artifacts and release manifest |
| Independent Reviewer | Actual diff and gate review, unresolved risks and recommendation |

Orchestrator reconciles evidence before execution; use sequential fallback truthfully if no real delegation is available.

## 4. Perform a comprehensive upstream diff

Read release notes for every intervening release, including migration notes and deprecations. Inspect source diffs between exact old/new tags or commits, not just release summaries. Use `git diff <old-ref>..<new-ref>` and targeted history in an authorized source checkout; resolve placeholders to verified refs. Compare actual exported types, manifests, services, implementation, tests, generated catalogs and effective profile configs. Do not copy entire upstream source into enterprise repo.

Investigate at least:

- Launcher, profile format, ordered bundle/patch layering and row IDs, package discovery, plugin manager, peer dependencies, Cordis service contracts, event/disposal/HMR behavior and build/runtime engines.
- Agent/session lifecycle, native Chat/Standard IDs, mode lock, session creation without registered workspace, cwd/workspace semantics, native log format, session resume/import/delete/archive and background execution.
- Model providers, credentials, tool schemas and dispatch, approval and question contracts, subagents, skills, MCP/connectors, file/terminal and sandbox execution; changed permissions and implicit capabilities.
- Connection auth, identity/principal propagation, HTTP/RPC/SDK transports, stream event types, payloads, ordering, error/cancellation and reconnect semantics.
- Persistence, search/index/memory, telemetry, audit, provider log uploads, backups, runtime isolation, storage locations, cache cleanup and data migrations.
- New frontend features, UI plugins or upstream product changes; assess relevance, but never automatically adopt native UI into the independent frontend.

Create a change-impact matrix:

| Upstream change/ref | Contract affected | Enterprise consumers | Security/data impact | Action | Test evidence | Status |
|---|---|---|---|---|---|---|
| Fill from actual diff | service / event / config / data | plugin or UI feature | none / described | inherit / adapt / migrate / replace / defer / block | command/path | pending |

Classify each change: unchanged, compatible improvement, additive capability, deprecated, breaking, security fix, storage migration or unknown. Verify whether a custom enterprise plugin now duplicates native functionality. Prefer adopting verified native capability over maintaining duplicates, but migrate safely with explicit parity, identity/data compatibility, privacy and regression tests. Do not remove working enterprise code merely because release notes mention a similar feature. Preserve enterprise API contracts or version them with a documented migration.

Also apply `.agents/specifications/CONVERSATION-FIRST-UX.md` and its UX-C01–10 regression gates. Explicitly compare default-workspace initialization, personal session creation, cwd, registry bootstrap and mode behavior. Consider retiring the hidden-workspace fallback only with runtime parity, safe history/mapping migration and rollback evidence.

## 5. Decide and document upgrade plan

Before editing, prepare `docs/upgrades/YYYY-MM-DD-<from>-to-<target>.md` with scope, refs, release summaries, current tests, impact matrix, dependency set, planned adapter/plugin/patch changes, migrations, temporary-chat and security checks, rollout and rollback. Include alternatives (adopt, defer, intermediate upgrade, isolate a new native feature behind a capability gate). Use evidence to pick smallest safe approach. If required new APIs are unavailable, mark the capability unsupported rather than implement fake success or silently fall back to a broader permission model.

Plan acceptance criteria and approval boundaries. The explicit upgrade request authorizes preparing a local candidate and running safe tests, not production acceptance or irreversible data changes. For ambiguous target, missing artifacts, destructive migration, major security architecture changes or a necessary upstream fork, pause that affected action and request the specific decision; continue safe reconnaissance and tests. Analysis-only requests stop at report and recommendations.

## 6. Implement candidate in isolation

1. Preserve known-good revision, manifest, dependency resolution, image digests and profile configuration. Prepare sanitized backup and rollback fixture; no destructive Git operations. Create an isolated candidate checkout/branch when possible.
2. Update verified DSH runtime and compatible related packages as a coherent set. Pin actual versions in manifests and lockfiles; do not assume all packages share version numbers. Verify peer dependencies, Node/pnpm constraints, artifact provenance, single compatible framework identity and package resolution. Review install/build scripts before running. Resolve conflicting dependencies through supported mechanisms, not forced overrides that hide incompatibility.
3. Update only affected compatibility adapters, bundle/patch composition, service dependencies and event mappings first. Inspect old and new effective configuration for changed IDs, merge semantics, plugin activation, missing security dependencies and newly exposed listeners. Verify custom `enterprise` profile with supported launcher, e.g. `dsh --profile enterprise --dump-config` after the profile exists, with an isolated home and redacted output. Use actual CLI help to verify commands.
4. If contracts changed, keep the enterprise API stable where possible, add versioned changes if needed, update schema/generated clients and UI capability mapping. Fail safely on unrecognized security/approval events; harmless unknown display events can render generically. Do not cast away type errors or swallow runtime failures to pass CI.
5. Migrate persistent data only in disposable copies first; verify old sessions, project IDs/permissions, files, users and role mappings survive. Use explicit reversible migrations where feasible. Avoid duplicating native state. Design forward-only storage changes with restore-based rollback and documented downtime/data-loss implications.
6. Remove duplicate features only after verified native parity, migration and policy checks. Do not rebuild custom UI for unrelated upstream UI changes. Update docs, compatibility matrix and targeted tests; record any unsupported features as gated, not completed.
7. Inspect final diff and dependency tree; keep lockfile, migrations, shared contracts and version manifest owned by a single integrating agent. Avoid unrelated feature work or mass refactors.

## 7. Mandatory candidate verification

Use .agents/standards/ACCEPTANCE.md and the current-to-target impact matrix. Run typecheck, lint, build, unit tests, contract tests against the real target runtime, integration, independent security review and relevant e2e tests. Use synthetic users, projects, events and storage markers. Compare same tests and fixtures against old and candidate versions. Include:

- Profile boots, correct DSH version and service graph; missing auth/RBAC/policy dependencies fail closed. No public native carrier bypass, duplicate framework singleton or extra unintended ports.
- OIDC discovery/callback/session, role mapping, least privilege, revoked access, cross-user/tenant/workspace isolation, SSE/WS reconnect, direct access checks and negative tests.
- Personal native Chat without user-visible workspace picker; mode lock, native Chat tool restrictions, Standard approvals/tools/subagents and cancellation; project access and shared directory behavior.
- Persistent history and project data across restart/upgrade; old event/history rendering, stream ordering and deduplication, approval compatibility and unknown events.
- Temporary content never enters unintended persistent stores in the new version: native logs, enterprise DB, search/index/memory, telemetry, audit, provider upload features, backups, cache, runtime volume, connectors; expiry, crash/restart and cleanup. Revalidate temporary Standard separately; disable if guarantees cannot be upheld.
- File boundaries, safe uploads/downloads, scoped credentials, worker identity, quota enforcement, model/tool policies, plugin trust and changed default settings.
- UI routes, capabilities, no native UI dependency, error handling, accessibility, and independent UI regression checks.
- Migration from representative old data, restore and rollback rehearsal; image/package build reproducibility, health checks and startup/readiness.

Record exact commands, versions, exit codes, logs or evidence paths and pass/fail/blocked/not run. Do not silently skip tests or change assertions to hide regressions. A critical/high unresolved security/privacy issue, unverified mandatory gate or unsafe migration blocks production-ready status. Fix candidate defects and rerun affected plus integration suites; do not bypass release gates. If upstream regression is confirmed, isolate minimal reproduction, document it and defer/disable affected capability safely; filing an external issue requires authorization if it would publish project information.

In addition to the checks above, execute the ROLE gates in `.agents/specifications/RBAC-AND-CHAT-ONLY.md` against the upgrade candidate. Compare effective grants and capabilities before/after migration, preserve user preferences, verify Chat-only users cannot gain access to Projects or new native execution paths, and rehearse rollback of role assignments and mappings. New capabilities remain denied until verified.

## 8. Migration and rollback runbook

For future operator use, document these steps with actual deployment commands and paths once implementation exists. Never execute them against production merely because this prompt says so.

**Before deployment:** inventory versions and artifact digests, check available disk/resources, communicate maintenance/compatibility requirements, quiesce or drain active agent turns safely, back up PostgreSQL plus native session/home/workspace/config storage using a consistent point-in-time approach, exclude ephemeral content, encrypt and restrict backups, verify restore into disposable environment. Document RPO/RTO and external side effects; do not claim rollback reverses external tool actions.

**Staging:** deploy pinned candidate into isolated environment with synthetic users and representative sanitized persistent fixtures, run migrations and acceptance tests, compare logs/metrics and verify access. Rehearse the rollback before approval. For stateful storage changes, prefer a maintenance window or verified compatible rollout; do not run mixed versions unless proven compatible.

**Production (explicit authorization only):** deploy exact candidate digest, migrate according to reviewed procedure, run readiness and bounded smoke tests, monitor error rates, auth failures, stream/cancel health, cleanup, resource usage and security signals; use agreed abort thresholds and observe a defined window. Roll out gradually only when data/schema/runtime compatibility allows it. No automatic promotion from dependency bot.

**Rollback:** stop affected traffic/turns, prevent additional incompatible writes, select previous exact image/profile/dependency set. If schema and native state remain backward compatible, roll back executable/config and verify. Otherwise restore coherent pre-upgrade DB + session/workspace/config snapshot or use a tested reverse migration; assess post-snapshot changes and obtain explicit authorization before any data loss. Never restore expired temporary content. Verify identity, permissions, sessions, projects, files, streams and isolation after rollback. Document residual effects and incident review.

## 9. Versioning and automation

Maintain enterprise versions independent of upstream, and record compatibility explicitly. Suggested `compatibility/supported-versions.json` fields: historical baseline tag, current accepted DSH tag/full commit, runtime package/version, verified related package set, enterprise version, lockfile identity, image digest, compatibility status, tested date, test evidence reference, known limitations and rollback target. Do not populate unknowns with fictional values. Store candidate data separately until approved; preserve history.

Use CI with exact accepted baseline for every change; add a separate target/candidate job for upstream upgrades. Use dependency monitoring (e.g. Renovate) for official registry packages, grouping only verified related DSH/Cordis dependencies, disabling automerge and automatic deployment. Pin runtime versions and lockfile; track package and source releases even if registry updates are delayed. Configure actual package matching and prerelease handling only after verifying identifiers. Scheduled latest-release checks may open reviewable PRs or produce reports; no unapproved package execution or production rollout. CI should include contract/real-runtime matrix, security negatives, temporary privacy, upgrade/restore and frontend e2e as appropriate. Keep secrets in CI secret storage; never expose them to untrusted PRs or logs.

Channels: stable = explicitly approved tested set; beta = verified candidate with known limitations; nightly = isolated experimental compatibility checks, not production. Publish immutable versioned artifacts/digests after approval. An upstream release candidate may remain a development baseline even after tests pass; do not call it upstream stable.

## 10. Upgrade report and decision

Update the upgrade report with actual results and changed files, before/after manifests, full refs, release notes summary, native features inherited, enterprise changes, migrations/rollback evidence, gate status, blockers and limitations. Give a clear recommendation: accept candidate for specified environment / defer / reject / rollback. Separate a working local candidate from an accepted release and production deployment. Do not silently modify the accepted compatibility baseline unless the user explicitly approves promotion or an established repository policy grants it. Update current baseline/status only after acceptance; retain the initial rc.1 history. Final response includes exact versions, what changed, evidence, unresolved risks, rollback readiness and next decision. No false claims of automatic compatibility.

## Example invocations

- `check for DSH updates` — discover and report; no files/dependencies changed except requested report.
- `analyze upgrade to vX.Y.Z` — read-only diff, migration and risk plan.
- `upgrade to vX.Y.Z` — prepare isolated local candidate and verify, no deploy.
- `upgrade` — choose eligible stable target under policy; otherwise report choices and blockers.
- `verify upgrade` — rerun gates and produce promotion recommendation.
- `prepare rollback` — document/rehearse in disposable environment; no production action.
