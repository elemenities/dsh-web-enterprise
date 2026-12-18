# Task graph — one approved checkpoint per handoff

[Dispatch protocol](../../.agents/prompts/milestones/RUN.md) · [Milestone exits](ROADMAP.md). Sizes are relative, not dates. A link opens only that milestone. Future work is proposed, not authorized. Unless noted, use letter order within each packet.

## Product series · milestones/m30-m39

Use one matching packet and its prerequisite receipt. Each packet specifies work, review, rollback and how to tell whether it is done. No inherited lab PASS is product qualification. A blocked platform must stay visible in downstream evidence; local work cannot qualify an untested target.

| Packet | Owner · size | Entry | Exit / handoff |
|---|---|---|---|
| [M30](../../.agents/prompts/milestones/M30.md) | Platform + authentication · L | `2c6532a9`, M29 HOLD | [Linux login verified; native Mac runs open](../verification/M30.md) |
| [M31](../../.agents/prompts/milestones/M31.md) | Packaging + Cordis · L | M30 tooling, M23 build inputs | [Linux package and closed profile verified; native Mac builds open](../verification/M31.md) |
| [M32](../../.agents/prompts/milestones/M32.md) | Identity + security · L | M31 candidate | [Installed Linux login, live revocation and resource decisions; Mac runs open](../verification/M32.md) |
| [M33](../../.agents/prompts/milestones/M33.md) | API + runtime · L | M32 authority | [Installed Linux personal Chat, SSE, revocation and graceful restart verified; synthetic model only](../verification/M33.md) |
| [M34](../../.agents/prompts/milestones/M34.md) | Client + profile · L | M31 assets, M33 API | [Installed Linux Stillroom login, first and returning Chat, revocation and shell rollback verified; Mac runs open](../verification/M34.md) |
| [M35](../../.agents/prompts/milestones/M35.md) | Chat + storage · L | M33 events, M34 shell | [Installed Linux history, replay, crash recovery and M34 rollback verified; single controller only](../verification/M35.md) |
| [M36](../../.agents/prompts/milestones/M36.md) | IAM + migration · L | M32 identity, M35 storage | [Installed Linux administration, revocation, policy rollback and stopped synthetic migration verified; live migration blocked](../verification/M36.md) |
| [M37](../../.agents/prompts/milestones/M37.md) | Projects + tools · L | M35 lifecycle, M36 grants | [Installed Linux project membership, files, writer leases, restricted Standard and rollback verified; Temporary Chat disabled](../verification/M37.md) |
| [M38](../../.agents/prompts/milestones/M38.md) | Privacy + workers · L | M35–37 execution and denial paths | [Installed synthetic Linux lifecycle and cleanup verified; real input blocked by unqualified retention sinks](../verification/M38.md) |
| [M39](../../.agents/prompts/milestones/M39.md) | QA + release owner · L | M30–38 receipts or proven exclusions | [HOLD: reproducible installed Linux qualification and stopped restore; native Mac, migration, provenance, privacy and human gates open](../verification/M39.md) |

## Historical series · milestones/m21-m29

| Packet | Owner · size | Depends on | Checkpoints and status |
|---|---|---|---|
| [M21](../../.agents/prompts/milestones/M21.md) | Basalt lead + independent reviewers · M | Fork snapshot | A provenance, B feature map/threat model/ADR, C offline checks and D resume state reviewed. See [evidence and delegation](../verification/M21.md). |
| [M21.E](../../.agents/prompts/milestones/M21.md) | Release + human reviewer · M | A–D, explicit download/install approval and disposable Linux x64 | [HOLD (2)](../verification/M21.md): 318 focused, packed five boots/five contexts, terminal review recorded. Two callback holds → M22. |
| [M22](../../.agents/prompts/milestones/M22.md) | Security + carrier · L | Reviewed M21 baseline; E required for packed closure | [A–D local GO (0)](../verification/M22.md). Both callback owners withdrawn; 328 focused tests, five boots and five contexts. Use this behavior for M23 parity. |
| [M23](../../.agents/prompts/milestones/M23.md) | Build + plugin owners · L | Reviewed M21 baseline; reviewed M22 for integration | [A–D candidate and E machine checks passed](../verification/M23.md); E remains open for operator review, enterprise attribution and SEC-12. No export switch. |
| [M24](../../.agents/prompts/milestones/M24.md) | Runtime + data + security · L | M22 and M23 for integration | [A–D private experiment](../verification/M24.md): Cordis worker, separate stores, reversible synthetic migration and fenced first send. No product transition; M23.E and enterprise gates remain open. |
| [M25](../../.agents/prompts/milestones/M25.md) | Identity + API + UI + QA · L | M24 | [A–E private checkpoint](../verification/M25.md): synthetic OIDC, scoped API, SSE, independent Chrome UI and actual native Chat across two domains. No production integration or later capabilities. |
| [M26](../../.agents/prompts/milestones/M26.md) | Runtime + project owners · L | M25 | [A–D private checkpoint](../verification/M26.md): independent grants, constrained Standard, registered projects and browser journeys. One supervisor, no shipped activation. |
| [M27](../../.agents/prompts/milestones/M27.md) | Privacy + runtime · L | M25, independent of M26 | [A–D private checkpoint](../verification/M27.md): disposable native Chat, bounded rejoin and marker audit. No production enablement. |
| [M28](../../.agents/prompts/milestones/M28.md) | Admin + UX + operations · L | M25 and each enabled M26/M27 branch | [A–D private checkpoint](../verification/M28.md): scoped roles, audit, quotas, preferences and integrated review. No release approval. |
| [M29](../../.agents/prompts/milestones/M29.md) | Release + independent QA/security · L | Prior evidence or proven exclusions | [Private checks and release decision](../verification/M29.md): locked A, isolated B, historical C only. D HOLD pending provenance, attendance, supported integration, CI and approval. |

One integration owner at a time for the patch, manifest, locks, contracts, migrations and shared tests. Coordinate M22 changes with the M23 reference before cutover. No automatic advance on a successful worker report.
