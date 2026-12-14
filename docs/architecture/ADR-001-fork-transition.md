# ADR-001 — Fork transition strategy

**Status:** planning decision only (M21.B) · **Date:** 2026-12-14 · **Baseline:** `ac9fef81d65e667ccf66967ed3608f1a0da2a911`, runtime candidate `dsh-v0.3.0-rc.1`.

## Context

The fork is a Cordis patch bundle over `dsh-base` + `dsh-web-app` launched with `dsh --profile web`: one shared Host, an enterprise `/api` carrier replacing the stock connection, local accounts, an ownership/sharing ledger, and stream/fetch containment (see `docs/architecture/LEGACY-FEATURE-MAP.md`, `THREAT-MODEL.md`). The product target (`.agents/specifications/`) is an independent enterprise distribution: independent SPA, versioned enterprise API, resource RBAC, isolated runtime workers, OIDC. The reference `src/` cannot build the shipped `lib/` (BUILD-001), so the executable artifact is frozen truth until a tested cutover (M23).

## Options considered

1. **Continue native patching.** Add more patch rows/slots on the existing bundle. Shortest route to local fixes; retains native path/state coupling, keeps the native UI as the product shell, and does not close ingress (a wrapper in front of an equally accessible native service changes nothing). Rejected as the product direction; remains valid only as the migration vehicle.
2. **Incremental profile extraction.** Keep the supported `dsh` launcher and Cordis composition; extract services incrementally into Cordis-managed plugins behind versioned enterprise contracts, with a compatibility adapter; build the independent SPA against the enterprise API; isolate execution per trust domain. Preserves history, data, attribution and rollback at every step.
3. **Replace the carrier immediately with private workers.** This would move execution out of the shared Host earlier, but creates a migration boundary before the transport, build, data mapping and rollback contracts have been tested.

## Decision

**Option 2 — incremental profile extraction — for planning.** Concretely:

- Keep package identity and exports. Preserve the M21 snapshot for comparison, allow reviewed containment work in M22, and require M23 parity against the **hardened** reference before replacing the executable build.
- Enterprise owns opaque conversation IDs, tenant/owner, grants, retention and audit. DSH owns execution, presets, tools and native history. Stream an authorized projection, not the raw runtime.
- Isolation is mandatory before mutually untrusted use. The **transport choice** depends on M24 evidence: compare the official `sdk-preset` stdio interface against a narrow public Cordis service adapter inside an isolated worker.

## Conditions for switching (SDK → native-service adapter, or vice versa)

Run the same [M24 contract](../../.agents/prompts/milestones/M24.md) against both options. Require scoped history and pagination, transient deltas, effective cancellation, preset and model restore, managed cwd, worker isolation and authorization through restart. A timeout is not cancellation. Choose the least coupled supported option that passes. If neither passes, block the affected capability; one option failing is not evidence for the other.

## Conditions for stopping

Stop and escalate to the coordinator before proceeding if any of:
- M22 cannot demonstrate safe handling or unreachability for either conditional callback, or a policy hold remains open at its exit;
- M23 cannot produce two clean equivalent builds or resolve bundled-code attribution (no redistribution, no cutover);
- M24 migration dry run cannot quarantine ambiguous ownership records or demonstrate idempotent rollback;
- any applicable mandatory gate in `.agents/standards/ACCEPTANCE.md` lacks passing evidence. This blocks the dependent transition, not unrelated isolated work.

## Rollback

The [M21 inventory](../analysis/INITIAL-DISCOVERY.md#inventory) identifies reference inputs, not a tested rollback package. Preserve the last verified package, profile and matching dependency graph before switching. Rehearse restoration of consistent durable state on disposable copies before changing data formats. Never restore expired temporary content or re-expose an unsafe route. Retire legacy ingress and UI only after parity, migration and rollback verification.
