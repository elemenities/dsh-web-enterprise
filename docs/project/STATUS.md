# Project status

**M23 private recovery candidate verified; cutover blocked.** Branch `milestones/m21-m29` for this series, one reviewed local commit per milestone. No accepted runtime pair, migration or release. Keep separate trust domains isolated.

- Product snapshot `main` at `ac9fef81d65e667ccf66967ed3608f1a0da2a911` (`@duiba/dsh-web-enterprise@0.1.0-rc.5`). [Snapshot, parent and candidate](../../compatibility/supported-versions.json).
- DSH candidate `dsh-v0.3.0-rc.1` at `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`. Local CLI package version matches, but Node 26.1.0 is below its engine floor; no isolated checkout peers.
- [M21 checks](../verification/M21.md): 47 offline, 318 focused in isolation with Node 26.13.1, packed five boots and five contexts. One loaded Cordis identity. Unary 0; direct and attended gate **2 / HOLD** for account and MCP OAuth callback scope.
- [M22 checks](../verification/M22.md): 328 focused, packed five boots and five browser contexts, seven captures reviewed, unary and direct 0. Both OAuth providers withdrawn, not enabled. Content search, feedback and agent plugin management are unavailable. Tenant, project, audit, supply-chain and connector gates remain open.
- [M23 checks](../verification/M23.md): two byte-identical candidate packs; 328 tests per tree, packed web regression and `enterprise` profile rollback passed. Human review pending. `recovery/` is isolated; shipped M22 `lib/` and patch still govern. `src/` is reference-only.
- [Threat model](../architecture/THREAT-MODEL.md) · [feature map](../architecture/LEGACY-FEATURE-MAP.md) · [transition ADR](../architecture/ADR-001-fork-transition.md). No shared exposure while P0 gates are open.

**Next: M23.E** — obtain authoritative attribution and supply-chain clearance (FORK-02, SEC-12), repeat `bash recovery/verify.sh --attended` with a human operator and review the cutover decision separately. Do not promote the candidate, redistribute or start M24.

[Roadmap](ROADMAP.md) · [Task graph](TASK-GRAPH.md) · [Dispatch one approved packet](../../.agents/prompts/milestones/RUN.md)
