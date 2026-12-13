# RBAC and Chat-only experience — mandatory implementation specification

**Baseline:** DeepSeek Harness `v0.3.0-rc.1`, exact tag `dsh-v0.3.0-rc.1`. This document specifies enterprise requirements, not existing upstream APIs or implemented features. Preserve the accepted upstream baseline after a verified upgrade.

## 1. Objective and product semantics

Support employees who only need ordinary personal conversations, independently of employees who need agents, projects and developer workflows. A Chat-only user must be able to sign in, start native Chat, search permitted history, resume, rename and delete their own conversations without creating, selecting, seeing or joining a Project. Temporary Chat is available only if separately authorized and its retention gates pass. A private execution directory or hidden workspace, if necessary for native DSH, is a server-owned implementation detail, not a grant to browse or create projects. Reuse native Chat and Standard; do not build a duplicate model engine.

Distinguish enforced access from preferences. An authorized user may choose a simplified Chat-only layout or hide Projects and agent navigation in personal settings; this is a reversible UI preference, not a role change and never grants access. A restricted user cannot restore denied features by toggling preferences, entering a URL, invoking an API, installing a plugin or changing browser state. An administrator can configure allowed defaults and available layouts by group/tenant. Default New Chat to personal native Chat where authorized, never auto-escalate to Standard.

### Existing authorization migration

Apply `.agents/specifications/FORK-MIGRATION.md`. Inventory legacy auth principal, policy registrations, account/role IDs, sharing ledger and sole-writer semantics; verify their actual runtime behavior. Reuse proven local identity/role services via a stable contract, add OIDC as an independent provider, and migrate explicit grants without privilege widening. Do not automatically link OIDC identities to local accounts by email. Legacy owner-peer dispatch and all stream/fetch routes must be independently evaluated; do not treat authenticated transport as authorization. Test existing users plus new Chat-only users and project/agent grants independently. Administrators may manage accounts without implicit personal-chat read access. Any existing broader privileges require an explicit migration decision, not automatic carryover.

## 2. Suggested configurable role templates

These are conservative starting templates, not fixed role-name checks. `Allowed` means eligible only when the feature is supported, enabled and within resource policy. `Scoped` means an additional explicit grant/resource assignment or approval is required. All users are subject to tenant policies, capability restrictions and quotas. Administrative role alone never grants access to private user content or arbitrary execution; assign separate data/execution privileges when explicitly needed. No role overrides tenant isolation or temporary retention requirements.

| Feature | Chat User | Agent User | Developer | Platform Administrator (admin duties only) |
|---|---|---|---|---|
| Personal native Chat, own history | Allowed | Allowed | Allowed | Scoped |
| Temporary native Chat | Allowed if verified | Allowed if verified | Allowed if verified | Scoped |
| Native Chat search / allowed models | Scoped | Scoped | Scoped | Scoped |
| Personal Standard agent | Denied | Allowed | Allowed | Scoped |
| List / use assigned Projects | Denied | Scoped | Scoped | Scoped |
| Create Projects | Denied | Denied | Allowed | Scoped |
| Project membership administration | Denied | Denied | Scoped | Scoped |
| File processing / write / shell | Denied | Scoped | Scoped | Scoped |
| Automation / code review | Denied | Scoped | Scoped | Scoped |
| Use approved MCP / skills | Denied unless independently verified safe for Chat | Scoped | Scoped | Scoped |
| Configure MCP / skills | Denied | Denied | Scoped | Scoped |
| Install or manage platform plugins | Denied | Denied | Denied | Scoped |
| Manage users, groups, roles, policies | Denied | Denied | Denied | Allowed within admin scope |
| Read another person's personal history | Denied | Denied | Denied | Denied by default; separate audited exceptional access policy if required |

Provide independently configurable grants so an organization may allow project Chat but deny agent execution, allow personal agents without Projects, allow assigned projects but deny creation, or permit Chat but deny temporary retention/search. Native Chat limitations at rc.1 remain binding; do not promise attachments, filesystem, skills or web search unless actual runtime/model and policy support them. Admin can also hold ordinary Chat/Agent roles explicitly. Default provisioning uses least privilege (Chat User only for approved users when enabled, otherwise no access). Never assign privileged roles merely because a user logs in or has an email domain.

## 3. Permission model and scoping

Use action + resource + scope. Proposed permission IDs (not upstream API names): `chat.personal.create`, `chat.personal.read`, `chat.personal.update`, `chat.personal.delete`, `chat.temporary.create`, `chat.search`, `agent.personal.run`, `project.list`, `project.create`, `project.read`, `project.chat.run`, `project.agent.run`, `project.update`, `project.members.manage`, `project.delete`, `file.read`, `file.upload`, `file.write`, `terminal.execute`, `tool.use`, `mcp.use`, `mcp.configure`, `skill.use`, `skill.manage`, `automation.use`, `code-review.use`, `model.use`, `plugin.manage`, `user.manage`, `role.manage`, `audit.read`. Split further when evidence requires it. Each action is authorized against its actual tenant, user, project, session, runtime, file or other resource; project list visibility never implies membership; creation never implies authority over existing projects. A personal chat is owner-scoped; project data requires membership and the relevant action. No implicit platform-admin data bypass.

Compute effective capabilities as the intersection of identity/role grants, resource scope, tenant policy, native runtime/mode/model capability, environment and retention constraints. Default deny unknown actions and unrecognized modes. Explicit restrictions override grants; document deterministic conflict resolution for multiple roles/group mappings. Check on create, list, search, send, resume, delete, events, files, approvals and background/delegated work. Reauthorize on policy or membership changes; stop denied streams or pending actions and prevent new tool work. Define cancellation semantics for already-running side effects, without promising reversal. Keep identity and policy decisions server-side; fail closed if required authorization cannot be resolved. Hidden directories, project IDs, native carriers, shared connectors, agents and tools must not become bypasses.

## 4. OIDC and admin UI

Use the existing OIDC security requirements and issuer+subject identity. Map allowlisted IdP groups to configurable tenant roles; e.g. `dsh-chat-users` → Chat User, `dsh-agent-users` → Agent User, `dsh-developers` → Developer, `dsh-admins` → separately approved admin scope. Examples only; do not assume provider-specific claims exist. Define role reconciliation, revocation freshness, active-session invalidation and safe fallback if group data is missing. Prevent unauthorized role assignment and self-escalation. Audit role/policy changes without secrets or conversation content.

Admin UI: manage role templates/custom roles, scoped grants, groups, assignments, effective access preview for synthetic or authorized users, model/tool policy, quotas and change history. Only authorized admins can modify grants; validate server-side and require explicit confirmation for privilege-expanding changes where appropriate. Keep admin operations separate from content access. Never include hidden workspaces or other users' private conversation names in administrative views without specific authorization.

## 5. Frontend capability contract

Provide a proposed versioned `/api/v1/capabilities` endpoint (or equivalent enterprise contract) returning the authenticated user's effective capabilities and relevant resource-scoped permissions. Do not expose other users' grants or secret policy inputs. Example for a Chat-only employee, assuming native Chat and Temporary Chat have passed all gates:

```json
{
  "personalChat": true,
  "temporaryChat": true,
  "personalAgent": false,
  "projects": {"list": false, "create": false},
  "automation": false,
  "codeReview": false,
  "pluginManagement": false,
  "administration": false
}
```

The frontend registers routes, sidebar contributions, commands, selectors and panels only for available capabilities, and applies personal layout preferences separately. Chat-only UI: New Chat, Temporary Chat if enabled, Search Chats if authorized, own history, account/settings, authorized model/search controls. No Projects, workspace picker, Agent selector, workspace-write control, terminal, automation, code review, plugin management or admin entries when denied. Avoid showing an empty Projects heading. Routes and direct requests must still be authorized at the server; UI visibility is not a security boundary. Handle revocation while open, stale cached capability state and switching between personal and project context. Returning to New Chat clears project association and elevated agent intent. Feature availability may not be inferred from a UI label alone.

## 6. Plugin integration and multi-agent execution

Keep this within existing enterprise-auth, enterprise-rbac, enterprise-conversation, enterprise-projects, capability-policy, dsh-compat and independent frontend plugins; use a role-management UI contribution and preference service as needed. Avoid separate chat engine or a second authorization implementation. Use the master multi-agent workflow. Scout current authorization, routes and plugin wiring; Researcher verifies tagged session/mode contracts and security extension points; Architect defines permission/resource model, preference separation and migration; Security Reviewer independently checks enforcement paths and negative tests. Backend Executor implements policy and OIDC mappings; DSH Executor enforces runtime boundaries; UI Executor implements capability-driven navigation and preferences; QA and independent reviewer exercise all gates. Coordinate nonoverlapping writes, document contracts, retain actual evidence. If delegation unavailable, disclose and execute sequentially. Analysis remains read-only; no production deployment or actual IdP/group changes without explicit permission.

## 7. Mandatory acceptance and upgrade gates

| ID | Verification |
|---|---|
| ROLE-01 | Newly provisioned approved Chat-only user can start and resume personal native Chat without workspace selection or project privileges; own history persists correctly. |
| ROLE-02 | Chat-only user has no Projects/Agent/terminal/automation/admin navigation when denied; direct routes and APIs reject the same operations. |
| ROLE-03 | Chat-only user cannot list, search, join, create, read or alter project or hidden-workspace resources, including guessed IDs and native ingress paths. |
| ROLE-04 | Temporary Chat grant independent from personal Chat; deny when unavailable/unverified; verify ephemeral storage, no persistent indexing and cleanup. |
| ROLE-05 | Agent without Projects; project member without Standard; project member without creation; independent model/search grants all behave as configured. |
| ROLE-06 | Authorized user can hide/re-enable project navigation using preferences; denied user cannot use preference, stale cached capabilities or direct routes to gain access. |
| ROLE-07 | Two users cannot access each other's chats, files, events, approvals, metadata or hidden directories; role admin does not imply content access. |
| ROLE-08 | OIDC group mapping, provisioning, multiple role conflicts and removal/expiry of grants behave fail-closed; live stream and pending work reauthorization tested. |
| ROLE-09 | Standard, MCP, skills, subagents, automation and model access cannot bypass effective capability restrictions. |
| ROLE-10 | Changing roles or preferences preserves existing data; denied history/project access follows documented policy, not destructive automatic deletion. |
| ROLE-11 | Authorized admins can configure scoped roles; unauthorized admins/users cannot self-escalate or modify other tenant policy. Audit changes. |
| ROLE-12 | Upgrade/rollback retains role mappings, ownership, effective capabilities and UI preferences; new upstream routes/tools/modes default deny pending review. |

Use actual pinned-runtime tests plus API/browser tests with synthetic users, tenants, projects and IdP groups. Record expected/actual results and skipped or blocked checks. Do not enable unverified capabilities. Include all ROLE gates in comprehensive analysis, acceptance and upstream candidate verification. Before adopting future native access controls, demonstrate equivalent enforcement, migration and rollback; never remove enterprise checks merely because upstream adds a role label.
