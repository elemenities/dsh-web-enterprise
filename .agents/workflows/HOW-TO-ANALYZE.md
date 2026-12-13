# HOW TO ANALYZE — Comprehensive read-only engineering assessment

## Trigger and mandate

When the user says `analyze` (or `analyse`, `audit`, `review`, `investigate`, `assess`), execute this playbook proactively. Do not merely explain how analysis could be performed. A bare `analyze` means assess the entire current `dsh-web-enterprise` repository against the project prompt, accepted DSH baseline, architecture, security, user experience and readiness. A named subject narrows the analysis, but still check cross-cutting impacts and report excluded scope. `analyze upgrade` is a read-only compatibility assessment, not permission to upgrade.

You are the Orchestrator. Read AGENTS.md, .agents/specifications/PROJECT-PROMPT.md, .agents/workflows/MULTI-AGENT.md and ACCEPTANCE.md. Use real subagents where available. The default is read-only: no application code, dependency/lockfile, migration, configuration, status or production changes. You may write a new analysis report and disposable test artifacts, if the environment permits. Run existing checks only if their scripts are inspected and safe; if dependencies are unavailable, report the limitation instead of installing them. Do not touch real customer data, external production systems or secrets. A fix is a recommendation until the user explicitly authorizes implementation.

## 1. Establish scope and evidence baseline

Capture repository root, branch, commit, dirty status, relevant instructions, installed/declared DSH and dependency versions, full upstream tag commit if verifiable, OS/toolchain, environment restrictions and existing test results. Do not confuse the initial `v0.3.0-rc.1` baseline with an already accepted later baseline. Check version manifests, lockfile, actual CLI and loaded profile; report mismatch rather than automatically correcting it. Record report date and source access date. If the repository is empty, assess project/bootstrap readiness rather than inventing features.

Read existing architecture, status, roadmap, ADRs and prior analysis. Identify user requirements, current implementation claims and intended outcomes. Build a task graph. Delegate independent work to Scout, Upstream Researcher, Security Reviewer and QA, then Architect and independent Reviewer for synthesis. For a large analysis add Frontend/UX, Runtime/Data and Release specialists as needed. Give each a bounded scope and require reproducible findings. Follow the task packets in MULTI-AGENT.md.

### Fork-specific analysis requirements (always include for bare `analyze`)

Follow `.agents/specifications/FORK-MIGRATION.md`. Record actual fork HEAD/dirty state, parent reference and separately the installed and target DSH versions. Map package exports, `cordis.patch.yml`, runtime dependency resolution, executable `lib/` versus reference-only `src/`, tests and all data stores. Compare documented behavior to executable code. Trace identity and authorization for every HTTP/RPC/fetch/stream/WS path, including alternate native ingress, approval/question dispatch, and file operations. Revalidate the documented stream and upload gaps with synthetic users in isolated fixtures when safe; never probe a live installation. Record reproduction status and severity independently of the README's claims. Identify source recovery and behavioral parity gaps, migration risks, preserved legacy features and candidate cutover. Treat a compatibility declaration as metadata, not proof. Include a fork/parent/runtime provenance table and a legacy feature disposition matrix in the analysis report. Do not change manifests, generated assets or remotes in analysis mode.

## 2. Evidence standard

Every material finding should include source (repo path and line or symbol, pinned URL/tag/commit, test command and result, or observed UI behavior), affected baseline, observed fact, expected behavior, impact and confidence. Use these labels:

- **Runtime verified**: directly observed with exact reproducible command/test and environment.
- **Source verified**: confirmed in the inspected revision, not necessarily executed.
- **Documented**: supported by documentation/release notes, not yet confirmed in code.
- **Inferred**: reasoned from evidence; state assumptions and verification needed.
- **Unknown / blocked**: missing access, environment, contract or evidence.

Distinguish current code from proposed design. Prefer exact tagged source, then actual runtime tests; live documentation, third-party README, issues and community discussions are secondary. Record inaccessible sources. Do not treat absence from a search as proof of absence. Never manufacture file names, line numbers, test logs or agent outputs. Use short excerpts only where appropriate, redact sensitive content.

## 3. Comprehensive investigation checklist

### A. Repository health and delivery

Inspect structure, build and package manifests, dependency graph, generated versus source artifacts, scripts, lockfiles, license/provenance, version pins, CI, Docker/deploy, migrations, tests and documentation. Check legacy enterprise plugin build assumptions. Identify unsupported or duplicate upstream dependencies, private imports, forks/patches and drift. Verify reproducibility of build and custom profile configuration if possible. Evaluate error handling, type safety, dependency cycles, plugin disposal, configuration validation and maintainability. Identify dead code only with evidence; don't remove it in analysis mode.

### B. DSH architecture and upstream compatibility

Inspect actual pinned architecture, plugin/bundle/profile layering and launcher. Map upstream service interfaces and lifecycle, dependency resolution, native Chat/Standard registration and mode lock, session creation/resume, optional workspace registration or managed-directory fallback, workspace/cwd semantics, persistence, event/approval/question flow, model/skill/MCP/subagent capabilities, connection authentication, and SDK/transport boundaries. Compare enterprise adapter contracts against actual upstream implementation. Trace where enterprise code directly depends on private services or frontend internals. Check release history only if relevant; a newer release does not justify an unapproved upgrade.

### C. Product model and feature coverage

Check separation of personal/project organization, native execution mode and retention. For normal Chat, verify no required user-visible directory picker, correct native mode and persistent history. For Standard, verify authorized tool and execution behavior. For Projects, inspect workspace grouping, instructions, file/membership semantics and concurrency. For Temporary Chat, trace lifecycle and privacy; distinguish hidden chat from genuine ephemeral storage. Check mode-lock handling and capability-dependent UI. Inventory all relevant features with statuses: implemented and verified, partial, stub, planned, unsupported upstream, blocked, not applicable. Do not count placeholders as complete.

Include `.agents/specifications/CONVERSATION-FIRST-UX.md` and UX-C01–10 in the assessment. Trace first-use/default workspace, new-chat draft creation, repeated clicks/retries, project-to-personal reset, hidden registry membership, mode-dependent permission controls, and existing history migration. Distinguish UI evidence from backend/runtime behavior.

### D. Security, identity and tenant isolation

Map trust boundaries and data flow. Trace ingress through authentication, OIDC token validation, provisioning, session cookies/CSRF, RBAC and actual resource checks. Review role/group mapping, default deny, admin privileges, revocation and logout. Inspect every alternate ingress: native carriers, RPC, SSE/WS, files/downloads, background tasks, workers, connectors and admin/plugin management. Look for insecure defaults, direct object access, cross-user/tenant/project paths and ownership bypass, path traversal/symlinks, unsafe uploads, secrets exposure, dependency supply chain, injection, unsafe Markdown/HTML, untrusted plugin execution, tool and approval bypass (including subagents/skills/MCP). Use only authorized local synthetic tests. Verify whether directories provide real runtime isolation or merely naming separation. Review non-root execution, mounts, network and credentials, runtime broker privilege, resource limits and failure behavior.

Assess all ROLE gates in `.agents/specifications/RBAC-AND-CHAT-ONLY.md`, including independent personal Chat, project/agent permissions, group mapping, admin data access, direct API denial, preference separation, and revoked active streams. Report expected vs actual and distinguish UI-only controls from runtime enforcement.

### E. Privacy, retention and data integrity

Map every data store and flow: native logs/history, enterprise metadata, event projections, runtime volumes, temporary files, caches, search/index/memory, telemetry, backups, diagnostics, audit, provider uploads and third-party connectors. Check expiry, logout behavior, crash recovery, orphan cleanup, active-turn cancellation, stream revocation and external retention caveats. Test only with synthetic markers and disposable environments. Check transaction boundaries, migrations, backup/restore, concurrent writes, deduplication and deletion semantics; distinguish unregistering a workspace from deleting data. Audit content minimization and access controls.

### F. API, agent lifecycle and reliability

Review API schemas/versioning, authorization matrix, pagination, error contracts, request validation, idempotency, event sequencing, stream replay/reconnect, cancellation, timeout, slow clients, process restart, concurrency, approvals/questions and unknown event handling. Verify adapter coverage for actual native events and unsupported features. Inspect failure paths and operational health, readiness, observability, resource accounting and quota controls. Do not claim throughput or scalability without measurements; propose benchmark design with workload and constraints.

### G. Independent UI, accessibility and extensibility

Review SPA independence, routes, slot/renderer/command contributions, theme tokens, shell replaceability and plugin lifecycle. Inspect responsive layout, sidebar, personal chats, temporary indicator, projects, composer, mode/model selection, history, errors, reconnect, cancellation, approval dialogs, admin/role UI and truthful capability gating. Verify keyboard navigation, focus, contrast, screen-reader labels and safe rich content. If no browser tools are available, distinguish source review from visual/e2e verification. UI hiding never substitutes for backend checks.

### H. Tests, deployment and release readiness

Compare existing evidence against ACCEPTANCE.md. Identify unit, contract, integration, security, e2e and upgrade coverage and gaps. Run safe relevant existing tests and static checks when feasible; capture commands, exit status and environment. Review version pins, dependency provenance, profile packaging, container isolation, secrets handling, CI, staging, migrations, backup/restore, health checks, rollout and rollback. Mark every applicable mandatory gate pass/fail/blocked/not run. Do not infer production readiness from a successful build.

## 4. Analysis methods and prioritization

Map architecture before proposing rewrites. Trace important scenarios end-to-end: OIDC login → principal → personal conversation → native mode → streamed reply; project access → runtime → file/tool action; temporary conversation → event stream → expiry → all stores; admin revocation → active session/stream; and upstream startup/upgrade → adapter → old history. For each, identify actual files/symbols, authority checks, data flows, failure points and tests.

Classify severity:

| Severity | Meaning | Action |
|---|---|---|
| Critical | Confirmed or credible immediate cross-tenant compromise, severe secret exposure, irreversible major data loss, systemic security bypass | Block release; contain safely, verify and prioritize |
| High | Significant security/privacy violation, broken core feature or upgrade/data compatibility risk | Block affected release scope pending remediation |
| Medium | Material reliability, maintainability, UX or coverage gap | Schedule with owner and acceptance criteria |
| Low | Minor defect or improvement | Backlog or opportunistic fix |
| Informational | Observation, verified strength or open question | Record; no severity inflation |

Assess impact and likelihood separately from confidence. A high-impact unknown is a verification blocker, not a confirmed vulnerability. Deduplicate findings; consolidate root causes. Rank recommendations by severity, dependency and value. For each provide smallest practical remediation, alternatives where meaningful, affected files/plugins, effort (S/M/L, not invented dates), prerequisites, regression tests and upstream compatibility effect. Explicitly state what not to build because upstream already provides it.

## 5. Required report format

Write a new `docs/analysis/YYYY-MM-DD-<scope>.md` (add suffix if needed; do not overwrite earlier reports). If writing unavailable, deliver the same structure in the response and say why. Use this outline:

```markdown
# Analysis — <scope>
## Executive summary and verdict
## Scope, baseline, environment and limitations
## Agent/task execution log
## Current architecture and trust/data flow
## Feature and native capability matrix
## Findings (severity, confidence, evidence, expected/actual, impact, remediation)
## Security, privacy and isolation assessment
## Upstream compatibility and dependency assessment
## UI/UX and accessibility assessment
## Test evidence and release-gate matrix
## Alternatives and architectural decisions recommended
## Prioritized action plan (P0/P1/P2, dependencies, owner role, acceptance)
## Open questions and blocked verification
## Sources (pinned refs, URLs, file paths, commands)
```

For each finding use a stable ID (e.g. SEC-001, DSH-002), severity, confidence, exact evidence, impact, recommendation and test. Use a matrix for feature coverage and one for acceptance gates. Include positive verified capabilities, not only defects. The verdict must reflect evidence: ready for the assessed scope / conditionally ready / not ready / insufficient evidence. Unknown or blocked mandatory security gates are not passes.

## 6. Final user response

Lead with the verdict, current pinned/accepted version and top findings, then link the analysis report, summarize tests and blockers, and provide a practical ordered next-step plan. State explicitly that code/dependencies were not modified (or identify any authorized report/test outputs). Do not implement fixes automatically. If the user then says `fix`, `implement`, or `continue`, use the approved scope and the implementation playbook.

## Example invocations

- `analyze` — full project health, compatibility, security, UX and roadmap assessment.
- `analyze native Chat mode on v0.3.0-rc.1` — source and safe runtime verification, workspace assumptions and integration choices.
- `analyze temporary chat privacy` — retention sink inventory, lifecycle failure cases and test plan.
- `analyze OIDC and RBAC` — trace identity to resource checks and review negative tests.
- `analyze upgrade to <version>` — compare current and target, plan migration and rollback; no dependency edits.
- `analyze UI against project requirements` — source and visual/e2e checks where available, prioritized UX gaps.
