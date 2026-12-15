# Project status

**M29 private release rehearsal; promotion blocked.** Branch `milestones/m21-m29` for this series, one reviewed local commit per milestone. No accepted runtime pair, live migration or release. Keep separate trust domains isolated.

- Product snapshot `main` at `ac9fef81d65e667ccf66967ed3608f1a0da2a911` (`@duiba/dsh-web-enterprise@0.1.0-rc.5`). [Snapshot, parent and candidate](../../compatibility/supported-versions.json).
- DSH candidate `dsh-v0.3.0-rc.1` at `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`. Local CLI package version matches, but Node 26.1.0 is below its engine floor; no isolated checkout peers.
- [M21 checks](../verification/M21.md): 47 offline, 318 focused in isolation with Node 26.13.1, packed five boots and five contexts. One loaded Cordis identity. Unary 0; direct and attended gate **2 / HOLD** for account and MCP OAuth callback scope.
- [M22 checks](../verification/M22.md): 328 focused, packed five boots and five browser contexts, seven captures reviewed, unary and direct 0. Both OAuth providers withdrawn, not enabled. Content search, feedback and agent plugin management are unavailable. Tenant, project, audit, supply-chain and connector gates remain open.
- [M23 checks](../verification/M23.md): two byte-identical candidate packs; 328 tests per tree, packed web regression and `enterprise` profile rollback passed. Human review pending. `recovery/` is isolated; shipped M22 `lib/` and patch still govern. `src/` is reference-only.
- [M24 checks](../verification/M24.md): [Cordis worker selected](../architecture/ADR-002-private-chat-worker.md) for private Chat experiments. SDK lacks cancellation and paging. Two non-root workers, stopped migration/rollback and first-send failure recovery tested on synthetic stores only. No runtime export or product policy change.
- [M25 checks](../verification/M25.md): private loopback OIDC, scoped personal Chat API, native worker streaming and independent browser. Synthetic identities and model, not a live provider. No shipped listener or authentication change. Agent, Projects and Temporary Chat unavailable.
- [M26 checks](../verification/M26.md): opt-in Standard with a single approval-gated note tool, explicit managed projects, membership-scoped history and text files. New Chat resets to personal Chat. No instructions, shell, child agents or connectors. M25-only mode retains the records.
- [M27 checks](../verification/M27.md): separate Temporary Chat grant, same-login rejoin, absolute lease and disposable native worker. Synthetic local model only. No temporary Standard, files or project access. Default off; no production retention assurance.
- [M28 checks](../verification/M28.md): tenant role and group policy, effective access preview, explicit confirmation and rollback, scoped audit, admission limits and reversible appearance settings. Private lab only; operational duties confer no content access. Synthetic measurements are not capacity estimates.
- [M29 checks and decision](../verification/M29.md): same locked rc.1 graph, two identical recovered packages and separate [synthetic recovery](../upgrades/M29-recovery.md). [Parent](../upgrades/M29-parent.md) already contained; [runtime](../upgrades/M29-runtime.md) comparison only. No new version adopted.
- [Threat model](../architecture/THREAT-MODEL.md) · [feature map](../architecture/LEGACY-FEATURE-MAP.md) · [transition ADR](../architecture/ADR-001-fork-transition.md). No shared exposure while P0 gates are open.

**Next decision:** obtain authoritative attribution and supply-chain clearance (FORK-02, SEC-12) and complete `bash recovery/verify.sh --attended` with a human operator. Before any cutover require an approved integrated topology, supported migration pair, independent review, protected CI evidence and explicit release approval. No promotion, redistribution or shared deployment.

[Roadmap](ROADMAP.md) · [Task graph](TASK-GRAPH.md) · [Dispatch one approved packet](../../.agents/prompts/milestones/RUN.md)
