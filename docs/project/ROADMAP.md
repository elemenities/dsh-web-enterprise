# Roadmap — enterprise product integration

Use the [task graph](TASK-GRAPH.md) to open one checkpoint and the [dispatch protocol](../../.agents/prompts/milestones/RUN.md) to hand it off. A milestone closes on evidence, not on code landing. No skipped security gate is permission for exposure.

## M30–M39 · installed product

The operator should be able to install the package and launch the supported profile without the checkout. Each checkpoint extends the same candidate. Release remains on hold until M39 and a separate operator decision. See the [execution graph](TASK-GRAPH.md) for prerequisites, owners and packet links.

| ID | User-visible outcome | Required proof |
|---|---|---|
| M30 | Run and diagnose current login on Linux and Mac | Installed web login, session and logout per native architecture; distinguish private worker support |
| M31 | Rebuild and install a separate candidate | Deterministic packs, declared services, closed-by-default boot, legacy rollback |
| M32 | Authenticate once, enforce policy centrally | Local and OIDC subjects remain distinct; denial, expiry and revocation |
| M33 | Use a supported enterprise API | An authorized native Chat round trip through the installed adapter, direct-route negatives |
| M34 | Launch Stillroom in the product | Independent shell, login and first turn from a clean profile, no native UI dependency |
| M35 | Resume personal native Chat | Scoped history, reconnect and crash recovery without a workspace picker |
| M36 | Manage roles and migrate existing access | Effective rights, audited rollback, offline mappings, ambiguous records denied |
| M37 | Work in projects or approved Agent mode | Independent grants, native workspace and approval boundaries, concurrency and file safety |
| M38 | Choose temporary retention | Separate entitlement, ephemeral worker and post-crash absence across storage and backup |
| M39 | Know which exact artifact can be operated | Cross-platform installed regression, supported migration and rollback, individual gate decisions |

## M21–M29 · historical checkpoints

| ID | Phase | Outcome (target) | Exit condition | Status |
|---|---|---|---|---|
| M21 | 0 | Freeze and replay the actual baseline: provenance, feature map, threat model, ADR-001, compatibility manifest, offline register evidence, resume state | A–D reviewed; E needs a completed attended regression. HOLD closes discovery only; ERROR stays open. | [Discovery complete; HOLD (2)](../verification/M21.md) |
| M22 | 0A | Contain remaining ingress: resolve or disable both OAuth callbacks; RPC default-deny; bootstrap/TLS/cookie hardening; egress containment; rerun packed negatives | FORK-05/06/07 + independent security review, no unresolved holds; local GO ≠ enterprise authorization | [Local GO (0)](../verification/M22.md) |
| M23 | 1 | Recover the build: typed source separate from `lib`, pinned toolchain, two clean equivalent builds, packed parity, resolved attribution, supported enterprise profile | parity + rollback package proven before any cutover | [Private candidate verified; human review and provenance open](../verification/M23.md) |
| M24 | 1–2 | Prove isolation and recovery: SDK-vs-native worker experiment; tenant/identity mapping; idempotent migration dry run + rollback | SEC-08 + FORK-08 evidence before data cutover | [Private synthetic rehearsal only; no integration or cutover](../verification/M24.md) |
| M25 | 2 | Personal Chat end to end: OIDC, scoped RBAC, independent SPA, draft→send→stream→resume for two isolated users | CHAT/UX-C/API gates; admin without content | [Isolated browser and native Chat checkpoint; synthetic identity and model only](../verification/M25.md) |
| M26 | 3 | Agent and Projects: independent grants, managed project files, concurrent writers | AGENT/PROJ/ROLE-05 gates | [Private Standard and managed project checkpoint; fenced writers, text-only storage](../verification/M26.md) |
| M27 | 4 | Temporary Chat: separate retention, sink sweep after TTL/crash | TMP-01–08, ROLE-04, UX-C08 | [Private temporary Chat checkpoint; default off](../verification/M27.md) |
| M28 | 5 | Enterprise management and UX: scoped admin, audit, quotas, accessibility, bounded benchmarks | UI-03/04/05, ROLE-10/11 | [Private administration checkpoint; no cutover](../verification/M28.md) |
| M29 | 6 | Release and upgrade rehearsal: immutable artifact, CI, backup/restore + rollback, support matrix | all applicable gates re-run; explicit scoped human approval | [Private rehearsal; HOLD, no supported upgrade or release](../verification/M29.md) |

**Ordering:** M21 baseline → M22 ∥ M23 (one owner integrates patch/manifest) → M22 before M23 cutover → M24 → M25 → M26 ∥ M27 → M28 → M29. M24's contract study may start early; no migration/cutover/exposure follows from a prototype.
