# Fork migration — from existing enterprise plugin to the enterprise distribution

**Mandatory companion to AGENTS.md and PROJECT-PROMPT.md. Revision 5; fork-migration requirements carried forward from R4.**

## 1. Repository identity and evidence

The product repository is https://github.com/elemenities/dsh-web-enterprise. Its parent is https://github.com/Chammoon/dsh-web-enterprise. The separate DSH runtime upstream is https://github.com/deepseek-ai/deepseek-harness. Use the existing product checkout and history. Do not start a new blank implementation, replace the fork with its parent, or fork DSH core by default. The initial runtime target remains **v0.3.0-rc.1**, tag `dsh-v0.3.0-rc.1`, published commit prefix `bb6cdc3`. Resolve the full commit and package artifact set.

The public fork was inspected on 2026-12-13 at its visible `main` branch. These are observed repository metadata and documentation, not a checked-out commit audit or an executed test:

| Evidence | Observation |
|---|---|
| [Repository and README](https://github.com/elemenities/dsh-web-enterprise) | Fork of Chammoon; root contains `lib/`, `src/`, `test/`, `README.md`, `SECURITY.md`, `cordis.patch.yml`, `package.json` |
| [Manifest](https://github.com/elemenities/dsh-web-enterprise/blob/main/package.json) | `@duiba/dsh-web-enterprise`, `0.1.0-rc.5`, private ESM package, MIT declaration, exports point to lib; DSH peer ranges mostly wildcard, engine `>=0.2.2-rc.5 <0.3.0`; no reproducible build script evident |
| [Cordis patch](https://github.com/elemenities/dsh-web-enterprise/blob/main/cordis.patch.yml) | Native connection row disabled; enterprise connection, local auth, remote descriptors, enterprise UI, session access and client-roster root inserted into web profile |
| [Security document](https://github.com/elemenities/dsh-web-enterprise/blob/main/SECURITY.md) | Cookie auth, unary authorization, filtered indices and documented stream and HTTP fetch/upload gaps |
| [Pinned DSH release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1) | Prerelease introducing native Chat experience and standardized connection authentication extension points |

The README describes local accounts, personal directories, group collaboration and custom roles. Verify each in executable code. The `lib/` tree is documented as executable truth; `src/` is reference-only due to missing original monorepo. Do not assume reference source can rebuild the shipped artifact. The initial document author could not retrieve the nested source/test directory listings or run the fork. Phase 0 must do this from the actual checkout; facts above can become stale.

## 2. Phase 0: establish the fork baseline

1. Confirm checkout root, remotes, full HEAD, branch, working tree and ancestry using read-only Git commands. Redact any embedded credentials from remote URLs. Do not discard dirty changes. Record parent merge-base or state why unavailable. If checkout is absent, clone the user's fork into an approved new workspace, not into an existing directory. Add or change remotes only when authorized; the suggested convention is `origin` for elemenities, `enterprise-parent` for Chammoon, and a separate read-only checkout or remote for DSH runtime source. Never conflate the two upstreams.
2. Preserve the original README, SECURITY.md, package identity, patch, executable artifacts and tests. Inventory file paths, hashes for shipped artifacts, package exports, client assets, plugin registrations, native dependency imports, actual resolver/symlink topology, test harness, storage schemas and startup commands. Verify license text and attribution history; a manifest MIT field alone does not settle third-party provenance. Do not distribute unresolved material.
3. Inventory the installed DSH version (if any); do not infer it from the range in package.json. If feasible, run a legacy baseline using a documented compatible version and a disposable profile/home with loopback-only ingress, no production credentials or data. Label this as historical comparison, not target baseline. Do not downgrade the user's live installation. If the older artifact cannot be obtained safely, document the blocker and use static behavior characterization plus tests on the target.
4. Resolve exact rc.1 source, launcher and packages; compare native API, connection auth, gateway, service injection, session/workspace, modes, events, persistence and client composition. Check the runtime loader's actual version rules; normal npm semver does not include the target prerelease in the displayed legacy range. Do not bypass validation or set `*` as a substitute for a port. Identify changed method signatures, renamed exports, patch IDs and lifecycle ordering. Probe in a disposable profile. Keep the native runtime installation isolated from the development coding agent's own runtime.
5. Produce `docs/analysis/INITIAL-DISCOVERY.md`, `docs/architecture/LEGACY-FEATURE-MAP.md`, `docs/architecture/THREAT-MODEL.md`, `docs/project/STATUS.md`, `docs/project/ROADMAP.md`, `docs/project/TASK-GRAPH.md`, ADRs and `compatibility/supported-versions.json`. Maintain current observed legacy version separately from target candidate and accepted enterprise/runtime pair. No false acceptance claims.

### Legacy feature disposition template

| Feature / entrypoint | Actual code and test evidence | Native rc.1 replacement or adapter | Reuse / repair / migrate / retire / blocked | Data compatibility | Acceptance gates |
|---|---|---|---|---|---|
| Local authentication | | | | | SEC-02 / FORK-08 |
| Carrier admission and RPC policy | | | | | FORK-05/06/07 |
| Session ownership and sharing | | | | | SEC-04/05 / FORK-08 |
| Personal workspace provisioning | | | | | UX-C / ROLE gates |
| Native enterprise UI and admin | | | | | independent UI gates |
| Other discovered plugins and routes | | | | | relevant gate |

## 3. Phase 0A: rc.1 compatibility and security containment

Run two coordinated tracks, with exclusive ownership for shared patch/manifest files. Compatibility executor ports the minimal native integrations and verifies profile loading, service dependency identity, chat mode and local session operations. Security executor and independent reviewer trace the actual legacy principal and resource checks across all transports. Do not use a permissive profile as an interim shared environment.

The legacy SECURITY.md records stream authorization bypass and HTTP fetch routes that can execute without a resolved user principal. These are **P0 release blockers** until the actual candidate demonstrates they are closed or unreachable. The document describes owner-peer semantics and approval/question delivery constraints; do not assume substituting a peer kind preserves functionality. Prefer verified rc.1 authentication and authorization seams where suitable; if insufficient, use a protected enterprise ingress and isolated workers, and disable legacy paths. Do not rely on a host allowlist or a login-only reverse proxy as resource authorization.

Use synthetic test accounts with separate resources, including an unauthorized authenticated account, an anonymous request, an authorized owner, a permitted group member and a revoked user. Verify no unauthorized event payloads or file side effects occur. Test both normal and abnormal disconnect/reconnect and authorized approval/question delivery. Validate uploads/downloads and resource-bound routes before side effects. Test all alternate listeners, transport handlers and native endpoint access. Use disposable fixtures only; do not probe live services or real user sessions. Mark a disabled function explicitly unavailable. Require FORK-05/06/07 and SEC gates before any multi-user exposure; unresolved problems block release, not unrelated safe local development.

Keep the current package identity and exports until a deliberate migration is necessary. Record the runtime candidate manifest, dependency graph, exact artifact sources and loader results. Declare compatible engine metadata only once it describes the actual tested set. No broad claim that wildcard peer dependencies automatically follow upstream updates.

## 4. Phase 1: recover source and introduce the target plugin boundaries

Recover buildability incrementally. Inventory each executable file or bundle, determine whether the reference TypeScript corresponds to it, locate permitted upstream source or reconstruct maintainable source from legally reusable code, and write tests that characterize legacy behavior. Prefer narrowly scoped TypeScript modules with a reproducible pinned build, explicit host/client exports and verified dependency resolution. Check source maps, assets, entrypoints and plugin loader conventions. Do not overwrite working lib artifacts with stale src; preserve a rollback artifact and test parity before switching. If the complete source cannot be recovered, document the gap, isolate the legacy module, and replace it behind an explicit tested service contract. Never pretend source and artifacts match just because compilation succeeds.

Choose pnpm/TypeScript and React/Vite as proposed defaults, not mandatory upstream technology. Add the smallest needed build/test configuration after checking existing conventions. Keep existing local-account, group, ownership and session policies where verified. Extract services incrementally into Cordis-managed plugins and versioned enterprise contracts, with a compatibility adapter. Add independent OIDC provider, resource RBAC, runtime and retention plugins rather than a second incompatible identity system. Existing browser-side roster code is transition-only; the target independent SPA owns its own rendering and route/slot registry. Use the native launcher/profile/bundle composition where supported. A separately listening API may still be a Cordis plugin; a listener is not a process sandbox.

## 5. Phases 2–6: functional cutover

- **2 Secure vertical slice:** OIDC and/or explicitly configured local authentication, server-side scoped RBAC, isolated DSH runtime, native personal Chat, no visible workspace picker, SSE and history restore through the new independent frontend. Prove two-user isolation. A local synthetic smoke slice may precede complete identity integration, never a shared unauthenticated service.
- **3 Agent and Projects:** native Standard mode; verified workspace mapping, file/approval/tool policies and chat-only restrictions. Retain authorized legacy group collaboration semantics or explicitly migrate them. Make Agent and Project grants independently assignable.
- **4 Temporary Chat:** implement retention separately from native execution mode and organization. Verify no unwanted persistence, indexing, export or backups; disclose provider retention. Do not enable temporary agent tools unless proven safe.
- **5 Enterprise experience:** migrate admin/settings, user and group management, role editor, model policies, audit, capability-driven UI and optional simplified navigation. Do not automatically grant administrators private-content access. Maintain original product branding and accessible UI.
- **6 Packaging and maintenance:** reproduce builds, immutable artifacts, deployment docs, backup/restore, upgrade and parent sync rehearsals, CI acceptance. Retire legacy ingress and UI only after parity, data migration and rollback are verified. No public exposure or publishing without explicit authorization.

Before changing stored identities or ownership, prepare a dry-run mapping for accounts, password hashes (never export plaintext), roles, grants, group memberships, sessions, workspace IDs, sharing/sole-writer semantics and files. Use issuer+subject for new OIDC identities and explicit secure account linking. Uncertain ownership defaults to denied access pending review. Preserve existing persistent data and do not infer ownership from directory names. Test migration idempotency, rollback, old/new identity consistency, and revocation. Rehearse with disposable sanitized fixtures; never migrate production automatically.

## 6. Three distinct version histories

Maintain an enterprise product version, DSH runtime version, and parent enterprise-plugin reference. Record full commits and artifacts for each. `upgrade` targets the DSH runtime only. `analyze parent changes` compares parent without merging. `sync enterprise parent` prepares a selective, reviewed candidate in isolation; no blind merge/rebase or publication. Follow .agents/workflows/HOW-TO-UPGRADE.md for both compatibility reviews and explicit promotion. Prefer upstream native improvements when they are verified equivalent to local behavior and security. Retire workarounds only after migration and parity gates pass.

## 7. Completion and handoff

At each milestone report exact refs, agent tasks actually run, changed files, source/runtime evidence, test outcomes (including failures and blocked checks), security disposition, migration/rollback state and next task. Update durable project status. The target is an evolved fork, not two disconnected products. Use .agents/prompts/FIRST-PROMPT.md to initialize. No production claim until all mandatory applicable gates in .agents/standards/ACCEPTANCE.md, .agents/specifications/RBAC-AND-CHAT-ONLY.md and .agents/specifications/CONVERSATION-FIRST-UX.md pass and release is authorized.
