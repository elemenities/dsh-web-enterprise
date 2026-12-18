# Project status

**M39 · HOLD.** Product integration branch `milestones/m30-m39` starts at `2c6532a967be659e30e3b67fbb7617b5f76b4c76`. The previous `milestones/m21-m29` series remains private evidence only. No accepted runtime pair, live migration or release. Keep separate trust domains isolated.

- [M39 qualification and rollback](../verification/M39.md): `bash acceptance/product.sh release` passed twice on isolated Linux x64, including independent Swift-Qwen4 QA. The installed M38 archive, profile seed, receipt and stage exits matched. Tested stopped M34 personal Chat restore and separate legacy mapping, not live import. No change to shipped `web`.

- [M38 checks](../verification/M38.md): `bash acceptance/product.sh temporary` exercises a separate, login-bound room with preapproved synthetic samples only. Ten termination paths, cleanup quarantine and restart, two-tab clearing and persistent controls passed twice. Default off. Host paging, crash collection, browser profile files and external retention remain unqualified.

- [M37 checks](../verification/M37.md): `bash acceptance/product.sh projects` verifies native workspace membership, read and write isolation, text files, approval and cancellation, live revocation, extension rollback and prior Chat recovery. Single controller, synthetic model, one approved note tool. Temporary Chat stays off.

- [M36 checks](../verification/M36.md): `bash acceptance/product.sh admin` exercises per-tenant grants, preview, confirmation, revocation, audit, preferences and restart after rollback. Synthetic offline migration preserves history and maps access without serving imported conversations. One local policy writer only.

- [M35 checks](../verification/M35.md): `bash acceptance/product.sh chat` exercises scoped title search, rename, archive, restore, logical deletion, browser rejoin, worker and controller loss, missing catalog and installed M34 rollback. Native records are retained. One controller, Linux x64, synthetic model only.

- [M34 checks](../verification/M34.md): `bash acceptance/product.sh shell` verifies the opt-in Stillroom UI, local and OIDC login, first and returning Chat, streaming, stop, revocation and shell-only rollback. Desktop and mobile Chromium viewports on Linux x64. The shipped `web` UI is unchanged.
- [M33 checks](../verification/M33.md): `bash acceptance/product.sh api` uses the same TLS listener and revocable identity for persistent personal Chat. Native worker, synthetic model, scoped SSE, cancellation and graceful restart verified. No production provider or abrupt-crash recovery yet. Linux x64 workers only.

- [M32 checks](../verification/M32.md): `bash acceptance/product.sh identity` exercises the installed `enterprise` profile under direct TLS with a synthetic issuer and optional local authentication. One revocable session authority. The current identity stage also checks Stillroom login with Chat unavailable. Without the opt-in the profile remains closed. No legacy cookies or data migrated.

- [M31 checks](../verification/M31.md): `bash acceptance/product.sh build` builds, installs and boots two identical private packages. The isolated `enterprise` profile denies all HTTP requests and has no registered upgrade routes. It does not replace `web` or provide login or Stillroom. Native Mac rows not run.

- [M30 checks](../verification/M30.md): installed Linux login and recovery passed. Run `bash acceptance/rc1-release.sh --smoke` from a native macOS checkout to exercise the shipped package in isolation. Apple Silicon and Intel runs are unverified; no credential changes. The worker harness requires a separate Linux x64 host.
- [M30–M39 execution plan](TASK-GRAPH.md): move the independent UI and API into an installable Cordis profile in reviewed slices. The current product still uses the legacy UI.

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

**Next decision:** review the M39 HOLD before authorizing a milestone commit. Keep real Temporary Chat off. Collect native Apple Silicon and Intel Mac receipts; qualify workers separately. Before cutover require authoritative attribution and supply-chain clearance (FORK-02, SEC-12), human `bash recovery/verify.sh --attended`, an approved topology and provider, a supported migration and restore pair, protected CI evidence, independent retest and explicit release approval. No promotion, redistribution or shared deployment.

[Roadmap](ROADMAP.md) · [Task graph](TASK-GRAPH.md) · [Dispatch one approved packet](../../.agents/prompts/milestones/RUN.md)
