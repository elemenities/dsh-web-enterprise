# One milestone at a time

Start a fresh session at the fork root. Send one short instruction, not the previous conversation. Example:

> Execute M21.A–D locally. Read `.agents/prompts/milestones/RUN.md` and `M21.md` beside it. No downloads or interactive acceptance. Stop for independent review.

Check [current status](../../../docs/project/STATUS.md) and [packet dependencies](../../../docs/project/TASK-GRAPH.md) first. Do not replay completed checkpoints. For a later packet substitute the approved ID(s) and limits. `Review M22.B only` is read-only. A packet describes work, not permission to perform it. No automatic advance, install, remote access, commit, push, upgrade, identity-provider change, production use, destructive operation or release. No edit outside the authorized scope. Respect stricter user and repository instructions.

**Branch contract (M21–M29):** continue on `milestones/m21-m29`, created from `main` at `ac9fef81d65e667ccf66967ed3608f1a0da2a911`. The integration owner makes one local commit per authorized milestone after review, including its evidence and any unresolved gates. Do not create per-letter branches or commits, include unrelated files, push, or treat a checkpoint commit as approval for the next milestone.
 
## Product series: M30–M39

Stay on `milestones/m30-m39`, branched from `2c6532a967be659e30e3b67fbb7617b5f76b4c76` after the Mac lab changes. Retain the previous series as evidence; do not base a new branch on `main`. Earlier commit permissions do not authorize new commits. Only the integration owner may make one local commit per **authorized** milestone after review. Keep `RC1_ACCEPTANCE_PLAN.md` and unrelated changes out. Never send the whole ten-packet plan to one worker.

> Execute M30 on the current series branch. Read `.agents/prompts/milestones/RUN.md` and its `M30.md`, then only the required gates and dependency evidence. Implement and verify locally, report missing platforms, stop before commit and M31.

For the next authorized ID, substitute its number and successor. When resuming, supply the first unfinished letter and its last failed assertion. Use the Basalt invocation below with that instruction instead of the M21 example. Coordinator checks model identity before assigning edits. Carry forward **only** the dependency's accepted public contracts, candidate identity, known denials and open gates. A missing dependency blocks its consumer, not independent preparation. No automatic milestone chain.

**What counts as progress.** `compatibility/m24`–`m29` are test oracles and synthetic fixtures, not a product server. `recovery/` reproduces the previous UI, not Stillroom. M30 exercises the currently shipped product. M31 onward prove each feature from a fresh **installed package** through the supported launcher, with no source checkout, fixture issuer/model or test controller required in production. Do not mount two writable systems on the same records, put shared authority in the client, or publish a duplicate unguarded listener. Retain a reversible, separately invoked legacy profile. Keep feature gates closed until proven.

**Shared proposed test interface.** M31 introduces `bash acceptance/product.sh <stage>`; each owner extends that one runner (`build`, `identity`, `api`, `shell`, `chat`, `admin`, `projects`, `temporary`, `release`). Until implemented these are acceptance targets, not commands claimed to work. Use private homes, bounded timeouts, test-only provider injection and cleanup. A missing platform or dependency is not a silent skip. Store actual test names, platform/CPU/browser, input digests, verdicts, reviewer and a short next-packet handoff in `docs/verification/Mnn.md`. Host login/build and isolated workers have separate support matrices; no Linux-only receipt certifies a Mac.

## Dispatch

The coordinator sends the instruction, not a blanket `start`. The executor owns the selected packet; a separate reviewer checks the actual artifacts. In OMP use the exact operator-selected model. The optional `basalt.yml` overlay routes the five bundled worker roles to Basalt for **this invocation only**. It does not configure DSH or modify user preferences. From the repository root, for an authorized interactive run:

```sh
omp --model litellm/basalt/Zorro-ThinkCap-35B-A3B-NVFP4 --config .agents/prompts/milestones/basalt.yml --offline --no-prewalk --no-extensions --no-skills 'Review M21.A–D only per .agents/prompts/milestones/RUN.md and its M21.md. Read-only, no downloads or interactive acceptance. Stop before E.'
```

`--offline` restricts auxiliary model providers, **not** network traffic. Do not send code to a different provider or retry on a different model. If the selected route or required permissions are unavailable, report the blocker. In M21 the restricted `--no-tools` invocation left workers unable to read files; the review run without that flag succeeded. If permissions require a restricted session, keep the restriction and report the limitation. Never launch another lead from a worker.

## Working set

1. Apply root `AGENTS.md`, `.agents/specifications/FORK-MIGRATION.md`, `.agents/workflows/MULTI-AGENT.md`, and the task-specific playbooks required there. For implementation include `.agents/specifications/PROJECT-PROMPT.md`; for review include `.agents/workflows/HOW-TO-ANALYZE.md`. Check `.agents/standards/ACCEPTANCE.md` for the named gates and both UX and RBAC specifications when applicable. Inspect `docs/project/STATUS.md`, `TASK-GRAPH.md` and `compatibility/supported-versions.json` when present. M21 creates them. Check actual full HEAD, branch, dirty paths, previous evidence and prerequisite review before starting. Don't reset or edit someone else's changes.
2. Use **one** `Mnn.md`, not the whole set. The analysis under `docs/analysis/2026-12-14-repository-and-milestones.md` is a source index: open a named section or finding only when needed. Don't paste logs, bundled JS, old transcripts, all ADRs or entire tagged trees into prompts. Read exact symbols and caller tests. If evidence differs, record the delta, don't force the old conclusion.
3. Initial candidate: `dsh-v0.3.0-rc.1` → `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`; not an accepted runtime. Distinguish product, parent and runtime. Preserve executable `lib/`, reference `src/`, package identity, patch, data and original docs until tested parity and approved cutover. Use real Cordis services and the supported `dsh` launcher. Proposed paths or interfaces are not evidence that they exist. Resolve future module locations from the latest reviewed contract before assigning work.

## Bounded delegation

Each letter is a checkpoint. Run in order unless the packet marks independence. Split large letters by the named behavior, not by arbitrary line count. Give at most two independent workers disjoint files, one generation deep. Use real subagents for substantial parallel work when available. First reuse existing reconnaissance; fill new gaps via narrow read-only scout/research tasks. One owner for contracts, patches, lockfiles, shared tests, migrations and status. No recursive spawning or speculative worker loops. If tools are unavailable, record sequential work. Escalate policy changes, conflicting edits, two failed approaches or a required broader scope to the coordinator.

Child prompt: `ID + role | exact objective | read/write paths | dependency and frozen contract | one acceptance check + negative case | restrictions | return evidence in ≤150 words`. Pass relevant playbook paths and baseline by reference. Never forward the lead's conversation. Keep the shortest useful worker context; avoid parallel workers when inputs or outputs overlap.

## Checkpoint and independent review

- After final edits run the named checks and affected caller tests on the same snapshot. Use disposable synthetic fixtures, loopback only, no secrets, no paid calls. Verify UI in a real browser, runtime behavior in the pinned runtime. Do not replace an unavailable command with a made-up script, simulated success or weaker assertion. Mark missing checks `BLOCKED`/`NOT RUN`. No role, mode or privacy promise without enforcement and negative evidence.
- Lead updates `docs/project/STATUS.md` and the relevant `TASK-GRAPH.md` rows only for authorized implementation. Store exact commands, exits, passed/failed/skipped counts, environment and applicable gate decisions in `docs/verification/Mnn.md`; preserve older evidence and distinguish each revision. Record actual delegation, files, commands, blockers, risks and next ID. Keep raw outputs private. Return ≤250 words plus paths; don't duplicate the report.
- Reviewer prompt: `Review Mnn.<letters> against the packet, recorded baseline, actual changes and caller contracts. Reproduce focused checks independently. Check scope, data/rollback, omitted negatives, stale evidence and denied paths. Rank blockers with path:symbol, expected vs observed and smallest retest. Return ACCEPT for this scope, REWORK with IDs, or BLOCKED. No edits or promotion.` Require independent security review of sensitive work. Give a failed ID back to its owner with the one finding and retest, not a fresh milestone. Review acceptance is never human release approval.
