# ADR-002 — Private Chat execution on the rc.1 candidate

**2026-12-14 · decision for isolated experiments only.** Follows [ADR-001](ADR-001-fork-transition.md). Neither this decision nor the [M24 receipts](../verification/M24.md) switches the product, accepts a runtime pair, authorizes a migration or clears M23.

## Decision

Use a narrow Cordis service adapter **inside** a disposable, non-root private worker. Use the supported `dsh --profile sdk-preset --patch …` launcher with the SDK server disabled, not an alternate launcher, a browser-visible DSH endpoint, or a shared Host. Keep the official SDK as a comparison arm. Do not infer Agent, Projects, attachments, identity or provider support from this Chat experiment.

Both arms use DSH `dsh-v0.3.0-rc.1` (`bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`), the same synthetic provider, explicit Chat, managed `/state/work`, read-only permission mode and network-disabled containers. The fixture replaces **only** model inference. The session log, tools, agent loop, presets and persistence are native. No API keys or provider requests.

| Observation | Official SDK JSON-RPC | Private Cordis adapter |
|---|---|---|
| Create → prompt → stop → restart → resume | `initialize`, `session/prompt`, `session/wait`, explicit `session/resume` | `agents.create` / `resume`, `agentPresets.mount`, identified `followup`, `whenIdle`, `sessionPersistence.flush` |
| Chat and effective route | `agent-preset-registry.default=chat`; SDK reapplies initialized route on resume | Explicit metadata and mount; check recorded preset, composition, session, cwd and `model.current()` before driving |
| Identified result | SDK-assigned message ID; `session.event` | Server-assigned ID; `session/event` filtered to assigned session |
| Visible history | Two boots delivered `reply:first`, `reply:resume`; one then two user messages reached the model | Same results, plus a paginated cold read via `sessionPersistence.open(id, 'read')` before attaching an Agent |
| Transient output and cancel | No text delta in the notification stream; `session/cancel` and `session/page` rejected as unknown methods, distinct from an invalid `session/wait` | `agent/assistant-stream` text before the final record; `cancel({kind:'user'})` produced `turn/end` with `aborted` and reason `user` |
| Tool declarations | `web_fetch` only; no egress | Same; no workspace, terminal or preset-switch operation exposed |
| Registered workspace | Not required on either boot | Not required on either boot; reject registered state |

The SDK absence is a contract gap, not a failed turn. Process death is **not** cancellation. An accepted prompt, idle status or timeout is **not** completion. Require the identified durable user record, corresponding assistant message and same-turn completed terminal. Never synthesize a successful response. The adapter trades protocol stability for the public Cordis services and must be requalified at every runtime change.

## Boundaries

- The controller owns the launch policy, private state, native ID and channel; the worker gets no daemon socket, inherited operator environment or launch-editing endpoint. The controller's local Docker access is privileged. Only trusted operators may run the experiment. Bind mounts, users, kernel, image and reviewed packages are part of the test boundary, not proof against a compromised host.
- Do not derive enterprise ownership or a project from a path. A lost registry is **not** an empty registry: `packages/workspace/workspace/src/index.ts:303–317,805–853` can bootstrap by cwd. Require consistent initialized empty registry evidence for an existing personal store **before** opening it. A missing registry fault blocked the launcher; restoring the same registry preserved unregistered history. Keep a separate durable personal mapping. No silent bootstrap or automatic repair.
- Tagged contracts: `packages/sdk/server/src/server.ts` (dispatch and create/resume), `packages/core/agent/src/{index,runtime-types}.ts`, `packages/session/session-persistence/src/handle.ts`, `packages/preset/agent-preset-registry/src/session.ts`. Selection comes from the header plus events, never the header alone. Treat uncertain work as blocked; never infer safe replay from absence of an acknowledgement.
- Reconsider the SDK if it gains the missing typed operations and passes the same tests. Reject **both** if the required isolation or session semantics cannot be enforced. Revert the experiment by stopping/removing its disposable workers and discarding scratch state; no shipped entry point depends on it.
