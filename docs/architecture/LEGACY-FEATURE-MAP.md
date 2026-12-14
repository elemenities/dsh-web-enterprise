# M21.B — Legacy feature map

Source baseline: `ac9fef81d65e667ccf66967ed3608f1a0da2a911`. [Inventory and package evidence](../analysis/INITIAL-DISCOVERY.md). Paths below are relative to the fork, or to `lib/host/` for bare Host filenames. Test references identify coverage to preserve, not execution claims. See [M21 results](../verification/M21.md).

## Composition

`package.json` exports `.`, `./client`, `./host/*`, `./cordis.patch.yml`, `./src/*` and `./package.json`. `lib/index.js` is the Host roster entry, `lib/client.js` the merged client, `lib/core/{auth,session-access}.js` internal services. The 14 Host modules include five patch entries and nine helpers. `cordis.patch.yml` disables stock connection/token/remote providers and selected native UI and reference providers. It binds `web-runtime` and `modules` to `connection`, isolates the session controller from `configEditor`, then adds:

| Patch ID | Executable | Role |
|---|---|---|
| `connection-enterprise` | `connection-enterprise.js` | Enterprise connection, admission, `/api` and mux integration |
| `auth-local` | `auth-local.js` | Local accounts, sessions, login and auth API |
| `enterprise-remotes` | `api-enterprise-remotes.js` | Browser remote descriptors; not a second authorization service |
| `ui-enterprise` | `ui-enterprise.js` | Browser settings and identity surface |
| `session-access` | `session-access.js` | Ownership and personal/group workspace mapping |
| `enterprise-client` | Package root | Makes the client bundle discoverable to the native roster |

## Retain, repair or migrate

| Surface | Implementation and coverage | rc.1 boundary and disposition | Data and acceptance |
|---|---|---|---|
| Local identity | `LocalAuthService`, `AuthAdminGateway`, `GroupsGateway`, `buildSessionCookie` in `auth-local.js`; `test/admission.test.mjs` | Reuse accounts behind a principal contract. Repair password logging and cookie policy. DSH connection authentication alone does not supply enterprise accounts. | Keep user IDs, hashes, roles and groups. OIDC by issuer + subject, no email linking. SEC-01–03, FORK-08, ROLE-08/11. |
| Admission and RPC | `createEnterpriseAuthorizer`, `projectIndexRead`, `lib/core/auth.js:authorizeRpc`, `web-settings.js`; admission, unary and direct coverage tests | Retain as legacy baseline. Replace public gateway coupling with a versioned enterprise contract after policy parity. Keep host controls blocked, review loopback picker and pagination. | Principal scope and Peer lifetime are not durable ownership. FORK-05–07, SEC-04/06, API-01/04. |
| Streams and replies | `enterprise-mux.js`, `stream-access.js`, `stream-authority.js`, `stream-events.js`, `stream-publication.js`; `test/stream-access.test.mjs`, `test/stream-policy.mjs` | Preserve checks on every projected frame and settlement; native gateway Peer equality does not replace writer policy. Treat `KNOWN` as diagnostic vocabulary, not grants. | Retain visibility and revocation semantics, never a live reply capability across restart. FORK-05, SEC-07, API-02/03. |
| Ownership and sharing | `session-access.js:canRead`, `canWrite`, `prepareFork`, `commitOwnership`, `adoptPersonalSessions`; admission and `acceptance/rc1-sessions.mjs` | Preserve personal owner-only access. Group reads use current membership or legacy admin audit; only a non-admin creator still in the group writes. Migrate admin content access to explicit audited scope. | Preserve `session_access` v3 rows, group membership, IDs, workspace assignments and lineage. Quarantine ambiguous records. FORK-08, SEC-04/05, ROLE-07. |
| Mutation and files | `session-mutations.js:unaryTargetRule`, `session-attachments.js:checkImageHistory`, `writer-response.js`, carrier `FETCH_RULES`; `test/fetch-access.test.mjs` and admission | Preserve per-method target shapes, not one global ID convention. Require exact historical image reference for reads; enforce writer-only binary/encoded uploads and single-session exports. | Keep authorized attachments, history and fork ancestry. A digest alone grants nothing. FORK-06, SEC-04/09. |
| Workspace and UI | `cordis.patch.yml:personalWorkspaceRoot`, `lib/client.js`, `acceptance/rc1-browser.mjs` | Preserve settings, sharing and reconnect behavior. Transition native roster and workspace navigation to an independent SPA. Use explicit personal Chat and managed execution, not a visible project prerequisite. | Retain existing mappings, history and files; never classify by title. CHAT-01–05, UX-C01–10, UI-01–05. |
| Delivery | `acceptance/rc1-release.sh`, `rc1-release.mjs`, `rc1-release-gate.mjs`, `test/release-gate.test.mjs` | Preserve eight focused suites plus packed profile, policy checks and human review. Add enterprise coverage separately. | Record immutable inputs and receipts. BASE-01–07, FORK-02–04, OPS-01/06. |

## Recovery constraints

`src/bundle/web-enterprise/index.ts` exports an empty module rather than the executable plugin. The reference session remote expects flat metadata instead of the shipped `snapshot.header` shape. The former carrier uses different gateway contracts. No corresponding typed source was identified for the five stream/mux files above, three mutation/file helpers or `web-settings.js`. The two browser-oriented Host entries are not part of those nine helpers. Reconstruct incrementally, retain prior package behavior and compare both builds with the same fixtures before switching. Do not distribute unresolved bundled dependencies. No surface retires in M21.
