# DSH Web Enterprise — coding-agent prompt pack

**Revision 5 — organized agent instructions; retains all Revision 4 fork-migration requirements.**

A reusable operating manual for building and maintaining a plugin-first enterprise distribution of DeepSeek Harness with an independent, conversation-first web UI.

**Initial DSH baseline:** `v0.3.0-rc.1` (Git tag `dsh-v0.3.0-rc.1`, published commit prefix `bb6cdc3`). This is a prerelease; the coding agent must resolve the full commit and verify package artifacts. This pack is documentation and prompts, not an implemented application or tested agent configuration.

## Installation into your project

1. Clone https://github.com/elemenities/dsh-web-enterprise if you do not already have a checkout. Extract the archive into a staging directory first, then copy the root `AGENTS.md` and the entire `.agents/` directory (including hidden files) into the fork root. Merge existing `AGENTS.md` and `.agents/` files intentionally; preserve the original root README.md and SECURITY.md. Commit the instructions to Git. If migrating from R4, compare the former root playbooks with the new paths, preserve local edits, then remove only the superseded R4 copies after confirming the migration. Do not delete unrelated Markdown files. Use a local feature branch from the actual fork; never reset dirty work.
2. Open that repository in a coding agent with file/shell/test tools (DSH Standard mode or a suitable coding environment). Use native subagent/workflow facilities if the environment provides them. If it does not, the playbook requires sequential execution and disclosure.
3. Start with the bootstrap message below. If the coding tool does not automatically load AGENTS.md, explicitly ask it to read the prompt pack at the start of each session. These Markdown files do not themselves install agents, register slash commands, grant permissions or execute workflows.
4. Use short natural-language requests for subsequent work. Keep durable reports and status in the repository so another coding session can resume without relying on prior chat context.

## Files

| File | Role |
|---|---|
| `.agents/prompts/FIRST-PROMPT.md` | Complete copy/paste bootstrap prompt for this fork |
| `.agents/specifications/FORK-MIGRATION.md` | Repository evidence, rc.1 port, source recovery, security containment, legacy parity and migration |
| `AGENTS.md` | Persistent operating instructions, command routing, permission boundaries and handoff |
| `.agents/specifications/PROJECT-PROMPT.md` | Full master build prompt: pinned baseline, architecture, product, security, UI, phases |
| `.agents/workflows/MULTI-AGENT.md` | Real delegation workflow, orchestrator and specialist prompts, task packets, independent review |
| `.agents/workflows/HOW-TO-ANALYZE.md` | Comprehensive read-only analysis, evidence standard, severity and report template |
| `.agents/workflows/HOW-TO-UPGRADE.md` | Release discovery, source diffs, isolated candidate, tests, migrations, rollback and CI |
| `.agents/standards/ACCEPTANCE.md` | Shared measurable verification and release gates |
| `.agents/specifications/CONVERSATION-FIRST-UX.md` | Detailed workspace-free user flow, Chat default, plugin ownership and UX regression tests |
| `.agents/specifications/RBAC-AND-CHAT-ONLY.md` | Independent Chat, Agent and Project grants, role templates, OIDC mappings, simplified UI preferences and release gates |

All paths in these playbooks are relative to the repository root. The root `AGENTS.md` is the automatic entry point; the `.agents/` documents must be opened explicitly as instructed. No skill or subagent registration is implied by the directory name. The pinned [DSH instruction-loader documentation](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/context/agent-instructions/README.md) describes the default project instruction candidates.

## Initial bootstrap prompt

Open `.agents/prompts/FIRST-PROMPT.md` and copy its entire contents into your coding agent (DSH Standard mode). It is specifically written for the existing elemenities fork. It begins with discovery, then an isolated rc.1 compatibility port and legacy security containment before source/build recovery and independent UI development. For planning only, explicitly request Phase 0 analysis without product or dependency edits.

## Everyday requests

| Say to the agent | Expected behavior |
|---|---|
| `analyze` | Full repository assessment, multi-agent evidence, security/UX/compatibility findings and action plan; no code changes |
| `analyze OIDC and RBAC` | Focused identity and authorization analysis |
| `analyze temporary chat` | Retention, privacy, lifecycle and storage-sink analysis |
| `analyze conversation UX` | Read-only audit of the conversation-first flow and native session contracts |
| `implement conversation-first UX` | Implement and test the detailed UX specification |
| `continue` | Resume highest-priority unblocked approved milestone from repository state |
| `implement <feature>` | Scout, plan, delegate, implement, test, review and document scoped changes |
| `analyze parent changes` | Read-only comparison against Chammoon parent |
| `sync enterprise parent` | Prepare selective reviewed parent-plugin integration locally; no blind merge or push |
| `analyze fork migration` | Assess legacy source/build, native compatibility, security and migration status |
| `check for DSH updates` | Discover release candidates and assess; no dependency changes |
| `analyze upgrade to <version>` | Read-only upstream diff and migration/rollback plan |
| `upgrade to <version>` | Prepare and test an isolated local candidate; no production deployment |
| `upgrade` | Prefer eligible stable target; report choices if ambiguous; no unapproved prerelease |
| `verify release readiness` | Execute relevant acceptance gates, report pass/fail/blocked, no deployment |

## Design defaults and known limits

The pack assumes a downstream enterprise distribution, native DSH execution modes, personal chats without a directory picker, projects backed by workspaces, temporary chats governed by an explicit retention policy, OIDC/RBAC, a separate plugin-managed API and a custom SPA. TypeScript, React/Vite, PostgreSQL and containerized runtimes are proposed defaults, not requirements imposed by upstream. SDK/native service/transport selection and exact API signatures are deliberately left to source and runtime verification.

Reference checks used official release notes, the tagged architecture and subagent documentation, the live Chat-mode guide and reference enterprise repositories. The initial release and documented Chat mode are established; the full package set, source-level APIs, workspace-free session creation, OIDC integration, runtime isolation and temporary persistence have not been implemented or tested here. The prompt pack requires the coding agent to verify them rather than guess.

## Repository verification limits (carried forward from R4)

The fork README, manifest, Cordis patch and SECURITY.md were directly inspected on 2026-12-13, along with the exact DSH release page. Nested source/test directory retrieval was unavailable; no full checkout, build, or runtime test was performed when writing the pack. See .agents/specifications/FORK-MIGRATION.md for URLs and evidence. The existing stream and upload issues are documented legacy risks, not independently reproduced findings on rc.1. Source recovery, route containment and migration tests are explicit initial agent tasks. Preserve the legacy security document and update it only with verified remediation evidence.

## R5 migration notes

R5 changes documentation placement and workflow routing only. The initial DSH target, product repository, security requirements, implementation scope and acceptance gates are unchanged. No DSH application or agent runtime was executed during this documentation reorganization.
