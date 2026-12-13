# Master project prompt — Build DSH Web Enterprise

**Use with:** `AGENTS.md`, `.agents/workflows/MULTI-AGENT.md`, `.agents/standards/ACCEPTANCE.md`  
**Initial upstream baseline:** `v0.3.0-rc.1` / `dsh-v0.3.0-rc.1`  
**Audience:** A coding agent with repository, shell, test and (when available) subagent tools.

## 1. Mission and role

Act as the principal architect and engineering orchestrator of `dsh-web-enterprise`. Build a self-hosted, enterprise-ready distribution of DeepSeek Harness (DSH) with a fully independent, conversation-first web application. Preserve DSH's everything-is-a-plugin design, native agent engine and upgrade path. Do not build another agent framework or merely skin the original UI. Deliver working, maintainable vertical slices and independently verified tests, not a speculative architecture document alone.

Use native multi-agent delegation for substantial work. Recruit scouting, research, architecture, execution, security, testing, UI and integration roles as defined in `.agents/workflows/MULTI-AGENT.md`. Orchestrate dependencies, collect evidence, resolve disagreement and make an integrated decision. Work autonomously within the granted scope, escalating only material unknowns or risky operations. If the task is `build` or `start`, begin from the repository's actual state; do not overwrite an existing implementation.

## 2. Ground truth and baseline

The starting DSH release is **v0.3.0-rc.1**, not the latest version. The release listing reports tag `dsh-v0.3.0-rc.1`, a December 12 release and commit prefix `bb6cdc3`. Resolve and record the full Git commit, verify the exact tag and registry package artifacts, and record lockfile/digests. Do not infer package identifiers or versions from the tag. The release is a prerelease; the project must not claim production readiness until its gates pass.

Primary references (read tag-specific source first; live docs can drift):

- Release: https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1
- Release index: https://github.com/deepseek-ai/deepseek-harness/releases
- Tagged architecture: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/architecture.md
- Tagged upstream agent instructions: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/AGENTS.md
- Tagged subagent docs: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/subsystems/subagent.md
- Chat-mode guide (live, cross-check against tag): https://deepseek-harness.github.io/deepseek-harness/guide/deepseek-chat-import
- Product repository (the actual implementation basis): https://github.com/elemenities/dsh-web-enterprise
- Parent enterprise plugin (reference and selectively reviewed upstream changes): https://github.com/Chammoon/dsh-web-enterprise
- Enterprise platform reference: https://github.com/hikariming/dsh-ee
- REST/SSE integration reference: https://github.com/toddpan/dsh-webapi

What is established at the documentation level: DSH uses Cordis and layered profile/bundle configuration; `dsh-base` supplies shared functionality to several profiles. The release introduces native Chat mode and standardized connection authentication extension points. The Chat guide describes new-session selection, conversational reasoning and search, no workspace file read/write or command execution in Chat mode, and locking the mode after the first new message. The guide still exposes workspace selection. The existing enterprise plugin describes admission control, local accounts, personal workspaces, sharing, RBAC and a native carrier replacement, with a legacy build procedure. Treat repository claims as claims, not independent security certification.

What must be verified in the pinned source and a real test runtime: actual mode identifiers and registration/selection, whether session creation without a registered workspace is supported, `cwd` semantics, persistence and mode-lock behavior, auth extension points and principal propagation, SDK/RPC method shapes, native event/approval contracts, worker/profile packaging, plugin dependency rules, runtime isolation and policy interception. Do not guess these interfaces. If a feature is not available, document the constraint and choose the smallest safe compatible alternative.

## 2A. Existing fork baseline and migration requirements

Read `.agents/specifications/FORK-MIGRATION.md` as mandatory. The inspected fork advertises `@duiba/dsh-web-enterprise` version `0.1.0-rc.5`, with `engines.dsh` set to `>=0.2.2-rc.5 <0.3.0`, a web-profile carrier replacement, local authentication, ownership/access policies, group sharing, and a bundled native client. Verify these facts against the actual checkout. The manifest range is not evidence of rc.1 support; normal npm semver prerelease matching excludes the 0.3.0 prerelease from that range. Test the actual loader. The source-of-truth and security caveats in the fork are migration inputs, not acceptable final-state guarantees. Reuse verified existing services behind enterprise contracts, not the old browser shell. Retain compatibility of account, role, sharing and session identifiers where feasible. No migration of production data or package identity change without review and authorization. Treat documented streaming and fetch/upload gaps as P0 release blockers. Disable legacy ingress in the enterprise profile once the new API is authoritative; never expose both with unequal authorization.

## 3. Product vision

Create a ChatGPT-inspired but original enterprise experience. The user's primary action is **New chat**, not choosing a filesystem directory. Projects remain a first-class optional feature for shared files, instructions and agent work. The custom web frontend must be independent of the original native DSH UI, its CSS, its client components and private UI RPC state. Reuse public backend functionality rather than copy the native UI.

`.agents/specifications/CONVERSATION-FIRST-UX.md` defines the detailed conversation-first interaction, native session fallback, and additional mandatory UX acceptance gates. New Chat must reset to personal native Chat by default, without a visible workspace selection.

Required user experiences:

| Experience | Organization | Native execution mode | Retention |
|---|---|---|---|
| New Chat | Personal | Chat | Persistent |
| Temporary Chat | Personal | Chat | Ephemeral |
| Agent Chat | Personal | Standard | Persistent |
| Temporary Agent | Personal | Standard | Ephemeral; enable only after privacy gates |
| Project Chat | Project/workspace | Chat | Persistent |
| Project Agent | Project/workspace | Standard | Persistent |

The labels are product terms, not verified native enum values. For v0.3.0-rc.1 respect the native mode lock; no in-place conversion after the first message. Offer a clearly labeled new conversation if needed. Keep the selected mode visible. Do not suggest native Chat can access project files or use arbitrary tools. If project Chat cannot consume project instructions through an approved context interface, make this limitation explicit. Do not enable temporary project sessions by default: shared durable side effects conflict with ephemeral retention.

## 4. Architecture: plugin first, independently designed UI

Use a downstream distribution without modifying upstream by default. Keep a small enterprise control plane composed of Cordis plugins and a replaceable runtime integration. Use a verified custom profile with `dsh-base` plus the necessary enterprise bundles, launched through `dsh --profile enterprise` once implemented. A separate HTTP listener can be owned by a plugin. API listener isolation is not a process or security boundary by itself. Use supported DSH profile launch for any worker runtime; do not boot an undocumented app tree directly.

```mermaid
flowchart TD
  B[Browser: independent enterprise SPA] -->|HTTPS same origin| P[Reverse proxy]
  P --> W[Enterprise web host]
  P --> A[Enterprise API / Cordis plugins]
  A --> I[OIDC identity provider]
  A --> D[(Enterprise database)]
  A --> C[DSH compatibility / runtime broker]
  C --> R1[Isolated DSH runtime A]
  C --> R2[Isolated DSH runtime B]
  R1 --> N[Native DSH modes, agents, tools, persistence]
  R2 --> N
```

Control plane and execution plane must be separate trust domains for untrusted or mutually untrusted users. The broker should support native service composition for verified safe single-trust-domain use and official SDK/private authenticated transport for isolated workers. Use the simplest supported transport that passes the full capability and security gates. Compare native service integration, official SDK, native web RPC and third-party HTTP as candidates. Do not depend on a third-party gateway in production unless reviewed, version-pinned and explicitly selected. Do not route all functionality through OpenAI-compatible chat completions; it cannot be presumed to cover agent lifecycle and approvals.

### Ownership boundary

- Upstream owns agent execution, native Chat/Standard semantics, model adapters, tools, skills, MCP, session engine and native workspace/persistence implementations.
- Enterprise owns identity, access decisions, user-facing organization, retention, execution isolation, management APIs, UI, enterprise metadata, audit, quotas and compatibility orchestration.
- `dsh-compat` owns the translation between verified upstream services/protocols and stable enterprise contracts. Keep it thin and feature-based. No wholesale copy of upstream types, no broad `any` casts to suppress drift, and no duplicated business logic. Native plugin integration may depend on public upstream services where that is the correct extension seam; document those exceptions.

### Proposed stack (defaults, not upstream requirements)

TypeScript, pnpm workspaces, React + Vite, accessible UI primitives (Tailwind/shadcn or equivalent), TanStack Query/Router if useful, Fastify hosted by a Cordis plugin or the verified upstream HTTP service, PostgreSQL with typed migrations (Drizzle or equivalent), standard OIDC client, runtime schema validation, SSE for server-to-browser agent events and WebSocket only for truly bidirectional features. Choose container-based isolation with an explicit runtime driver; Docker Compose for initial deployment, Kubernetes later. Verify compatible package versions and licensing before adding them. Do not introduce Redis, queue clusters or an elaborate custom plugin loader without evidence of need.

### Proposed repository layout

```text
dsh-web-enterprise/
  AGENTS.md                 # automatic project instruction entry point
  .agents/
    README.md               # prompt-pack index
    prompts/
      FIRST-PROMPT.md
    specifications/
      PROJECT-PROMPT.md
      FORK-MIGRATION.md
      CONVERSATION-FIRST-UX.md
      RBAC-AND-CHAT-ONLY.md
    workflows/
      MULTI-AGENT.md
      HOW-TO-ANALYZE.md
      HOW-TO-UPGRADE.md
    standards/
      ACCEPTANCE.md
  packages/
    contracts/             # enterprise API and event schemas
    dsh-compat/            # feature adapters and capability probes
    client-runtime/        # route, slot, renderer and command registry
    ui-primitives/         # own components and theme tokens
  plugins/
    server/
      http/ api/ web-host/
      auth/ auth-oidc/ rbac/ database-postgres/
      users/ groups/ conversation/ projects/
      retention/ runtime/ runtime-container/
      files/ capability-policy/ audit/ quota/
    client/
      shell/ navigation/ chat/ composer/ history/
      temporary-chat/ projects/ tool-renderer/ approvals/
      artifacts/ settings/ admin/ theme/
  bundles/                # reusable Cordis compositions
  profiles/               # enterprise profile template and packaging
  compatibility/          # supported versions, contract evidence
  docs/                   # architecture, decisions, status, reports
  tests/                  # contract, integration, security, e2e, upgrade
  deploy/                 # image build, compose, later Helm
  .github/workflows/
  pnpm-workspace.yaml
  pnpm-lock.yaml
```

This is an eventual target map, not a greenfield scaffold or a mandate to create empty packages. Preserve the current `lib/`, `src/`, `test/`, `cordis.patch.yml` and package exports until replacement is verified. Do not move or overwrite the executable legacy artifacts merely to match the target tree. Start cohesive plugins and split when contracts or independent lifecycle justify it. Inspect existing repository conventions first. Each real plugin should own service contracts, declared dependencies/configuration, registration and cleanup, and tests. Server plugins use Cordis; independent browser plugins may use a small typed registry or verified compatible Cordis facilities. Client plugin lifecycle, permissions, routes, slots and renderer contributions must be defined. Do not claim native frontend plugins work unchanged. Only trusted, reviewed code can run in the control plane or browser; dynamic plugins are not a sandbox. Security plugins cannot be disabled at runtime to bypass policy.

## 5. Conversation, workspace and retention semantics

Use native session IDs and native workspace references; distinguish them from enterprise IDs. Model conversations with opaque enterprise ID, owner/tenant, organization scope, optional project ID, native session ID, runtime identity, optional native workspace ID, execution mode, retention, state and lifecycle timestamps. Map the real upstream identity structure rather than assume IDs are globally unique. Native session logs remain the source of truth for agent history where supported; enterprise DB owns authorization and metadata, not a competing agent state machine.

**Personal Chat:** no directory picker or mandatory named workspace. Prefer a verified unregistered session when supported. Otherwise automatically provision a hidden, private directory/workspace per conversation or isolation boundary. Never expose arbitrary host paths to browser users. Persist appropriate personal history and restore after restart. The hidden implementation must not leak into Projects or another user's list. Do not reuse writable directories across mutually untrusted conversations/users without explicit policy.

**Projects:** map to registered DSH workspaces under managed storage. Multiple sessions share a project directory only under an authorized project. Add memberships, roles, instructions and shared resources via supported context mechanisms. Group membership alone is not an execution sandbox. Verify concurrent write behavior; define single-writer/locking rules where necessary. Separate project deletion, workspace unregistration, native session deletion and file deletion; require explicit policy and confirmation for destructive actions.

**Temporary Chat/Agent:** retention is independent of native mode. Start with a separately provisioned ephemeral runtime and isolated home/volume; disable or redirect persistence, history, memory, search indexes, exports, telemetry and log sinks. Do not merely hide chats from history or rely on workspace deletion. Keep only minimal approved operational/security metadata, never transcript/prompt/tool output by default. Enforce bounded TTL, cancellation, artifact download rules, crash recovery and cleanup of session records, runtime processes, directories and caches. On logout/expiry revoke stream access and terminate or expire according to explicit policy. No backups of temporary content. Prevent accidental provider upload or external connector persistence where enforceable; disclose external provider retention and unavoidable limitations. Never promise zero retention everywhere. Temporary Standard/Agent stays disabled until all tool/MCP/subagent/network paths and shared-write risks pass privacy tests. If secure ephemeral storage is not available, fail closed rather than degrade silently.

**Capabilities:** derive from actual runtime support intersected with user permissions, tenant policy, execution mode, retention and environment. Expose authorized capabilities to the UI. Enforce again at execution time. Normal Chat can use only features verified for that mode; files, shell and rich agent tasks belong to Standard unless upstream proves support otherwise.

## 6. Enterprise identity, authorization and isolation

Implement OIDC with authorization code + PKCE, state, nonce, issuer/audience/signature/expiry checks using a maintained library and exact redirect URI. Use issuer + subject as identity; verified email is display/provisioning data, not sufficient identity binding. Provision users via allowlisted issuer, policy and explicit group mapping; default least privilege. Do not grant admin from untrusted claims or first-login alone. Support Keycloak/Authentik/Entra or standards-compliant IdPs through configuration; verify provider-specific group claim/scopes. Optional local accounts must be deliberately enabled with strong password hashing, throttling and secure bootstrap; no passwords in logs. Use a same-origin BFF-style session, secure HttpOnly cookies, appropriate SameSite, CSRF protections for writes, rotation, expiration, revocation, logout and safe return URLs. Keep IdP secrets and tokens out of client state and logs.

Review the rc.1 connection-auth API before deciding how to integrate. It may enable identity propagation but does not establish tenant authorization. Trace every public and internal ingress: HTTP, native carrier, RPC, WebSocket, SSE, static/private files, downloads, uploads, approvals, background jobs, model access, plugin admin, connector and worker APIs. Disable or privatize all bypass paths. Authentication and RBAC must fail closed at startup and request time, including during plugin reload or database outage.

Use permissions with resource scope, not role-name checks. Default deny; enforce tenant, owner, project membership, session ownership and file ownership. Example roles: administrator, developer, member, viewer; distinguish platform administration from data access. Admin access to conversations should be separately authorized and auditable. Test direct object references, stale membership, role revocation, stream reauthorization and nested resource ownership. Do not trust user IDs, workspace IDs, paths or permission claims supplied by the browser.

`.agents/specifications/RBAC-AND-CHAT-ONLY.md` defines mandatory scoped feature permissions, configurable role templates, OIDC mappings, preference separation and ROLE acceptance gates. Personal Chat must be available independently of Projects and Standard. A Chat-only employee must not need project grants or see denied navigation. Admin duties alone do not imply private data access or execution privileges.

Separate trusted control plane, database and untrusted agent runtime. Do not mount the host root, privileged socket or broad service credentials into workers. Use isolated runtime identities/homes/volumes, non-root execution, restricted network and egress, resource/time limits, safe file APIs and scoped secrets. Container runtime control is privileged: use a constrained broker, not a user-controlled Docker API. Defend against symlink/path traversal and race conditions, archive extraction hazards, upload limits, prompt injection from files/remote results, unsafe HTML/markdown, malicious plugins and connector token leakage. Apply server-side tool and approval policy to delegated agents, skills and MCP; do not rely on prompts. Use per-user connector credentials where feasible; restrict global administrative configuration.

Audit identity, administrative actions, access changes, denied operations, runtime events and policy changes with actor, tenant, action, resource, outcome and correlation ID. Redact secrets and avoid content by default. Enforce retention, integrity and access controls. Usage and quotas must be server-enforced where available, with documented limitations; avoid invented billing data.

## 7. Enterprise API and streaming

Own a versioned API contract (`/api/v1` is proposed). Use validated schemas and generated/checked client types. Design endpoints for identity (`login`, `callback`, `logout`, `me`), capabilities, conversations (create/list/history/send/cancel/archive/delete), project membership/files, events/approvals/questions, models, users/groups/roles, audit and usage. Separate tenant-admin from user APIs. Use opaque IDs, pagination, idempotency for message submission, consistent error envelopes, safe request limits and request correlation. Publish an API spec and authorization matrix. Implement only endpoints needed by current milestones; no fake endpoints or success stubs.

Use durable native history for persistent conversations with a bounded normalized projection only as needed. Define typed event envelopes with session/conversation ID, turn ID, sequence/cursor, event kind and payload schema. Map only verified upstream events. Support text streaming, completion/failure/cancel, tool lifecycle, approvals, questions, usage and other events as verified. Do not invent unsupported event kinds as actual capabilities. Do not expose internal/private reasoning or sensitive tool payloads; render only authorized provider-supported summaries or content. Persist/replay events for persistent conversations as needed, deduplicate, handle ordering, reconnect, slow consumers, cancellation, process failure, and race conditions. Temporary event replay must remain ephemeral. Authenticate stream establishment and revalidate access on revocation; no bearer credentials in URLs. Use safe fallback for unknown display events; block unknown security-sensitive actions and fail closed on unrecognized approval requirements.

## 8. Independent frontend and extensibility

Build a responsive, keyboard-accessible conversation-first shell with sidebar, search, recent chats, Projects, New Chat, Temporary Chat, model/mode selection, composer and account/settings/admin. Support original branding, light/dark/system themes and mobile layout. Use routes and slots with explicit contracts; feature plugins contribute navigation, command actions, renderers, settings and optional panels. Keep the root shell replaceable without rewriting chat or authorization. Client registry is for trusted reviewed plugins only; do not allow arbitrary remote JavaScript. Avoid hardcoded upstream layout and UI CSS.

Show stream state, cancellation, safe rendered Markdown/code, error/reconnect state, tool cards, confirmation and user-question dialogs for Standard as supported. Provide workspace files/artifacts only when capability and access permit. Explain temporary retention accurately. Do not present mode switching as possible after the native session lock. Distinguish Chat from Agent visually and explain unavailable tools rather than silently changing modes. Build admin pages for users/groups/roles/identity policies/audit; protect via backend too. Use generic rendering for new harmless events, with explicit handling for interactive/security events. Provide loading, empty, offline, failure and denied states. No copying third-party logos, styles or code without permission/licensing.

## 9. Delivery phases and gates

Do not attempt every feature in one unreviewed branch. Complete each vertical slice before expanding. Keep an issue/task graph with dependencies, estimates by relative complexity, acceptance criteria and owners; do not promise delivery dates without evidence.

| Phase | Deliverable | Exit gate |
|---|---|---|
| 0 — Fork discovery | Inventory executable lib, reference src, tests, storage, exports and patch; record fork/parent/runtime refs; license/build audit; security gap review | Legacy baseline evidence and exact rc.1 contracts; explicit blockers; migration plan |
| 0A — Compatibility and containment | Isolated port to rc.1; inventory all routes; remediate or disable known unsafe ingress; create negative tests | Actual plugin load and safe local smoke test; no exposed insecure endpoint; no manifest-only compatibility claim |
| 1 — Foundation | Recover maintainable source and reproducible build with legacy parity; introduce enterprise profile, compatibility adapter, API and test harness | Clean build, verified artifact provenance and boot; legacy behavior preserved or explicitly migrated; security services fail closed |
| 2 — Secure vertical slice | OIDC, resource RBAC, isolated runtime, personal persistent native Chat, SSE, independent minimal UI | Two-user isolation, login/revocation, stream and restart tests; no public unprotected runtime |
| 3 — Native agent + projects | Standard agent, project workspace, capability policy, approvals/cancellation, file boundaries | Mode lock, tool denial, project isolation and persistent history verified |
| 4 — Temporary | Ephemeral Chat, TTL/cleanup/crash tests; Standard temporary only if proven safe | No unintended persistence across every tested sink; provider limitations documented |
| 5 — Enterprise experience | UI polish, admin, roles/groups, model/connector policy, audit, quota where supported, artifact/files | Security and UX acceptance; accessibility and resilient streams |
| 6 — Packaging/upgrade | Versioned artifacts, Compose, migrations/backup/restore, CI, compatibility manifest, upgrade rehearsal | All required gates pass; explicit production-readiness review |

Stretch: Kubernetes driver, additional IdPs, native plugin interoperability catalog, advanced artifacts/terminal, connectors, collaboration, memory and subagent UI. Each needs its own threat model and capability validation. Do not mistake a terminal renderer for a PTY service. No automatic import of private DeepSeek accounts unless explicitly implemented with authorization and privacy review.

## 10. First execution assignment (when user says start/build)

1. Inventory the actual elemenities fork checkout, branch/dirty state, instructions, tool availability, manifests, artifacts, tests, and legacy enterprise code. No destructive reset or new empty product. If checkout is absent, obtain the correct fork in an authorized workspace, never the parent as the product.
2. In parallel delegate: Scout (repository and build), Upstream Researcher (pinned source and extension points), Security Architect (auth/isolation/retention), UI/Product Architect (UX and capabilities), Test/Release Engineer (test matrix and upgrade policy). Collect file/line/commit evidence and contradictions.
3. Compare in-place adaptation, incremental extraction into a separate enterprise profile, and isolated SDK/worker bridge where required. The product remains this fork in all cases. Use a strangler-style migration with parity tests and explicit cutover, not a wholesale rewrite. Record ADRs, license provenance and legacy feature disposition. Follow `.agents/specifications/FORK-MIGRATION.md` for the rc.1 port and build recovery.
4. Resolve native session creation, mode and workspace contracts; auth and principal propagation; persistence and temporary sinks; plugin lifecycle and dependency resolution. Run narrow disposable experiments, pin versions and capture exact results.
5. Produce/update status, roadmap, ADRs, threat model and compatibility manifest. Then implement the highest-priority safe vertical slice authorized by the task. Delegate independent changes, review and test them; do not stop at scaffolding if a functional slice is feasible.
6. Report current milestone, deliverables, exact test evidence, decisions, blockers and next action. Use `.agents/standards/ACCEPTANCE.md` before declaring success. For future upstream changes use `.agents/workflows/HOW-TO-UPGRADE.md` rather than silently bumping dependencies.

## 11. Expected final response for any build task

State the actual state (implemented/partial/blocked), DSH version and full resolved commit if known, what changed and why, how to run/test it, tests passed/failed/skipped, security and compatibility implications, deviations from plan, unresolved work, and the next recommended task. Link to durable local reports/paths. No claims of production readiness unless the release gates and required human approval are satisfied.
