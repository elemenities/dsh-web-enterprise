# Conversation-first UX — implementation and verification prompt

**Applies to:** `dsh-web-enterprise`; initial baseline `v0.3.0-rc.1` / `dsh-v0.3.0-rc.1` (commit prefix `bb6cdc3`). Read with `AGENTS.md`, `.agents/specifications/PROJECT-PROMPT.md`, `.agents/workflows/MULTI-AGENT.md`, `.agents/standards/ACCEPTANCE.md`, and the analysis/upgrade playbooks. This is a product refinement, not a change of baseline, security policy, or upstream architecture.

## 1. Observed problem and evidence

The user supplied a screenshot of native DSH showing New Session, several entries labeled Personal Workspace, a named project, an Ungrouped section, a workspace selector beside Chat mode, and a Workspace Write selector in the composer. This demonstrates a workspace-first presentation even when Chat mode is selected. It does not prove that backend registration is mandatory, that duplicate names point to the same directory, or that Chat mode actually grants write access.

Reference sources:
- Release: https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1
- Exact-tag workspace registry docs: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/workspace/workspace/README.md — registry is optional for product grouping; unregistering leaves histories and files intact; registry membership is not filesystem authorization.
- Chat mode guide (rolling documentation; cross-check against the tag): https://deepseek-harness.github.io/deepseek-harness/guide/deepseek-chat-import
- Historical community reports (leads, not proof of current contracts): https://github.com/deepseek-ai/deepseek-harness/discussions/1723 and https://github.com/deepseek-ai/deepseek-harness/discussions/6176

The goal is to remove workspace selection as a prerequisite for ordinary user conversations while retaining the native DSH agent/session services, Cordis plugin architecture, and explicit project grouping. Do not recreate Chat mode, spoof an upstream mode, patch native UI by default, or assume the absence of a workspace registry implies the absence of a working directory or persistence.

### Existing fork integration

Apply `.agents/specifications/FORK-MIGRATION.md`. The existing Personal Workspace provisioning and ownership ledger must be inspected before replacing or reusing them. Personal chats are a product scope distinct from registered workspace membership; preserve existing user sessions and group sharing when migrating navigation. Do not expose all legacy personal workspaces as Projects, infer sharing from names, or silently reassign ownership. Classify old sessions with verified metadata; ambiguous cases require review and default-deny visibility. Avoid deleting old folders or history. Replace the native browser roster/UI only after the independent client can access the authorized backend contract. Verify rc.1 session creation and mode lock rather than assuming the older enterprise carrier's RPCs are compatible.

## 2. Required product behavior

| Entry point | Organization | Native execution | Retention | Directory selection |
|---|---|---|---|---|
| New Chat | Personal | Chat | Persistent | None |
| Temporary Chat | Personal | Chat | Ephemeral | None |
| New Chat → Agent (before first message) | Personal | Standard | Persistent | Automatically isolated |
| Project → New Chat | Explicit project | Chat | Persistent | Inherit approved project context; no file tools in Chat |
| Project → New Agent | Explicit project | Standard | Persistent | Inherit authorized project workspace |
| Temporary Agent | Personal | Standard | Ephemeral | Automatic; disabled until independent privacy gates pass |

- Sidebar: New Chat, Temporary Chat (when verified and available), Search Chats, optional agent features (Plugins, Automation Tasks, Code Review, etc. as supported/authorized), Projects, Recent Chats, account/settings, admin where authorized. Personal history is a flat or date-grouped list; projects contain project sessions. No Personal Workspace or Ungrouped bucket in ordinary navigation. Do not delete existing workspaces just to hide them. Preserve supported advanced features through separate routes or panels; do not claim full native UI parity.
- Apply `.agents/specifications/RBAC-AND-CHAT-ONLY.md`: hide Projects, Agent and other denied navigation entirely for Chat-only users. Authorized users may independently choose a simplified layout. Preferences cannot grant access; all denied endpoints remain server/runtime protected.
- Main home: open an empty chat draft with native Chat preselected; no directory dialog, no mode-selection prerequisite, no default-project prerequisite. Create the native session lazily on first send where supported; file attachment staging or other features may require earlier allocation. Repeated clicks on New Chat or abandoned drafts must not create durable orphan sessions/workspaces. First send must be idempotent for retry/double click.
- Composer: concise Chat / Agent selector and allowed model selection. Show only real, authorized capabilities (e.g. supported search/thinking controls). Do not present workspace write, shell permission, filesystem selector or project file tools in Chat mode. In Agent mode, expose relevant policy/approval indicators and optional file/activity panels; effective authorization remains server/runtime enforced. A user may see that an isolated working environment is managed for them, without raw host paths.
- Mode switching before first message only if the pinned runtime supports it; after the native lock, offer to start a new conversation in the other mode. No silent conversion, implied transfer of context, or auto-escalation to Standard. If a mode is denied or unavailable, explain and fail safely.
- Temporary Chat: explicit banner with accurate retention/provider caveats; no history/search/memory persistence; reload/reconnect and expiration behavior documented. Disable entry point until retention gates pass; never silently fall back to durable storage. Projects with durable shared effects are not temporary by default.
- Projects: users create/select explicit named projects, then start Chat or Agent according to policy. Do not imply Chat reads project files. Share project instructions/context only via verified safe supported interfaces. Preserve native project membership, ownership, and files. Do not offer Move to Project for existing conversations unless native attachment/cwd semantics, authorization, migration, and tests prove safety; offer new project session instead when unsupported.
- Responsive accessible keyboard navigation, loading, empty, denied, error and reconnect states. Design original UI, not a pixel-perfect copy of ChatGPT or native DSH.

## 3. Backend design and ordered fallback

The browser calls the enterprise conversation API with product intent (organization, optional project, requested native mode and retention). The authenticated principal, resource IDs, directory, runtime and effective permissions are resolved on the server. Never accept arbitrary host paths, trusted owner IDs, or browser-selected sandbox privileges.

1. Prefer an unregistered native session for personal conversations, using the pinned release's actual supported session creation and mode parameters. Resolve an isolated managed cwd only where required; verify default cwd cannot resolve to sensitive host files. Keep native workspace registry enabled where needed for projects. Do not assume a global service must be removed to support unregistered sessions.
2. If that combination cannot be supported, provision a private managed directory and, only if required, hidden native workspace registration. Record a durable enterprise mapping with an explicit managed/hidden flag (not inferred from a name). Prefer per-conversation or equivalent isolated boundaries; no global writable Personal Workspace shared by users. Hide managed entries from all ordinary project APIs and UI listings; prevent unauthorized access and enumeration via search, files, events, exports, counts and direct IDs.
3. If neither strategy can satisfy mode, identity and retention guarantees, gate the feature and report the blocker. Do not broaden access or invent APIs.

Document the chosen path in an ADR and pin source evidence. Native logs remain authoritative for persistent session history; enterprise DB owns metadata, identity, policies, and mapping. Temporary sessions require separate ephemeral persistence/runtime lifecycle, not merely hidden workspaces. Handle cancellation, failed provisioning, retries, restart/recovery, deletion and cleanup with explicit ownership checks. Avoid destructive cleanup based on names or path prefixes alone.

Suggested plugin ownership (names illustrative; avoid unnecessary package splitting): enterprise-conversation coordinates product intent; personal execution environment resolver handles cwd/optional registration; dsh-compat maps actual session/mode calls; projects handles explicit membership; retention handles temporary lifecycle; independent UI shell/composer/history/project plugins present capabilities. Cordis remains the server composition framework. No separate Chat model engine is needed.

## 4. Multi-agent execution task

Orchestrator: use real available agents; read project status and protect dirty work. Parallel Scout maps existing enterprise flow and the observed screenshot to relevant components; Upstream Researcher inspects exact tagged code, exports, native session create/resume, mode ids/lock, default cwd, first-use workspace behavior, registry bootstrap and archive semantics; UX Architect defines independent routes, drafts, navigation and capability-dependent composer; Security/Privacy Reviewer checks runtime boundaries, default cwd, hidden workspace enumeration, RBAC and retention; QA captures baseline and negative tests. Reconcile findings before implementation. Record exact file/symbol references and tests; distinguish docs, observations and runtime proof. Use sequential fallback if delegation unavailable.

Then assign nonoverlapping Executors: compatibility/runtime adapter; conversation/API and metadata; frontend flow and renderer; test fixtures and deployment as appropriate. Start with the smallest secure vertical slice: New Chat → first message → native Chat streaming → persistent flat history → restart/resume. Next add personal Agent and explicit Projects; enable Temporary Chat only after privacy verification. Independent reviewer and QA validate integration; update docs/status with evidence. Do not change upstream baseline or deploy/publish. During analysis-only tasks, do not edit product code or dependencies.

## 5. Additional mandatory acceptance gates

| ID | Required verification |
|---|---|
| UX-C01 | Fresh and returning authorized users can select New Chat and send without creating/selecting a visible workspace; native Chat is used by default. |
| UX-C02 | New Chat from any project/previous Agent returns to personal Chat defaults; no accidental inherited project, prior mode, or elevated permissions. |
| UX-C03 | Repeated New Chat, abandoned drafts, retries and failed creation cause no duplicate persistent sessions or orphan registrations/directories beyond documented bounded cleanup. |
| UX-C04 | Persistent personal history is flat/date-grouped, searchable only by authorized principal, and resumes after restart. Managed registrations never leak into project list, search facets, count or direct unauthorized endpoints. |
| UX-C05 | Native Chat does not expose workspace-write or filesystem/command controls; direct API/tool attempts are denied. Agent controls reflect actual server capabilities. |
| UX-C06 | Mode can be selected before first message, then locked; a new session is offered instead of mutation or automatic escalation. |
| UX-C07 | Explicit project sessions retain correct native membership and directory; personal chats never silently join a project after restart/bootstrap. Existing data stays intact. |
| UX-C08 | Temporary Chat has distinct lifecycle and accurate banner; unavailable until TMP gates pass; no persistent fallback. |
| UX-C09 | No raw host cwd, cross-user metadata or hidden runtime secrets in browser responses; two-user negative tests, including direct requests. |
| UX-C10 | Upgrade regression suite verifies all above, including first-use/default-workspace changes, optional registration, native mode/capability changes, and legacy managed mapping migration. |

Collect real browser e2e evidence and native session/registry/store evidence using disposable data. Mark mocked, blocked or skipped checks honestly. Existing acceptance/security gates remain mandatory.

## 6. Future upgrade rule

When upstream introduces workspace-free Chat UI or backend functionality, compare tagged source and actual runtime behavior, not just release notes. A native UI-only change does not automatically alter the independent frontend. A new native session capability may replace our resolver or hidden-workspace fallback after verifying equivalence, existing history/IDs, security, privacy and migration/rollback. Never delete legacy directories or registrations en masse. Retain the stable enterprise contract and run UX-C01–10 plus existing release gates for every relevant upgrade.

## 7. Short commands

- `analyze conversation UX`: use HOW-TO-ANALYZE and this specification; audit pinned contracts, current UI, directory/registration behavior, risks and tests; produce a read-only report and prioritized plan.
- `implement conversation-first UX`: use this specification, the master prompt and real multi-agent workflow; implement safe local changes, test and review; no production deployment.
- `verify conversation UX`: run UX-C01–10 as applicable and report actual evidence and blockers.
