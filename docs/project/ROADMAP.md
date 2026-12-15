# Roadmap — M21–M29

Use the [task graph](TASK-GRAPH.md) to open one checkpoint and the [dispatch protocol](../../.agents/prompts/milestones/RUN.md) to hand it off. A milestone closes on evidence, not on code landing. No skipped security gate is permission for exposure.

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
