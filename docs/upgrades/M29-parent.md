# M29.C — Enterprise parent comparison exercise (historical, non-executing)

2026-12-14 UTC · Compared the [public main tip](https://api.github.com/repos/Chammoon/dsh-web-enterprise/commits/main) with the local parent history, separately from [runtime maintenance](M29-runtime.md). The offline exercise reads Git objects without installing or executing either parent package.

## Refs and provenance

| Ref | Commit | Role |
|---|---|---|
| base | `18a57c345e8bea570de37e0154ebf0abeb181787` | Historical lineage point shared by parent and product |
| tip | `380c7f06317119e2bbfe8c7908931e8032f86bf7` | `Chammoon/dsh-web-enterprise` `main` tip, observed 2026-12-14 via the GitHub commits API (external observation, not fetched here) |
| prod | `9dec8f1186220ad7d5f07473fc727abdaf1e2e9e` | This product, M29 entry |

`git merge-base(base, tip) = base` and `git merge-base(tip, prod) = tip`: the product entry already contains the parent tip; the parent window `base..tip` is six commits, all dated 2026-08-23 (`cd6ab0ba` root `apply()`, `791d0506` inline core modules, `02dfc93e` relative carrier import, `28be7df3` drop roster inject edges, `bee0e534`/`380c7f06` README). Nothing in the parent lineage is newer than tip in this product, so there is no parent change to adopt or revert.

## Concrete changes observed (base → tip), asserted in `compatibility/m29/parent.mjs`

- **Public exports / loader:** `package.json` exports unchanged from base to tip. The fork omits the `./invariant` subpath. Parent `dsh.client.inject` six native UI/RPC rows → `[]`; the roster no longer waits on the services it supplies. Root `lib/index.js` no-op object → `{ apply() {} }`.
- **Module inlining:** `@duiba/dsh-auth`, `@duiba/dsh-session-access` and the connection import become relative `../core/*.js` / `./connection-enterprise.js` modules; new `lib/core/auth.js` (`AuthService`, `AuthDirectoryService`, `currentPrincipal`/`withPrincipal` via AsyncLocalStorage), `lib/core/session-access.js` (`canRead`/`canWrite`/`filterRows`), plus two `*.invariant.js` companions.
- **Routes / storage:** parent `cordis.patch.yml` unchanged. The fork retains the enterprise carrier, auth, remotes, UI, session-access and root client rows but uses `webStartup` instead of `webRuntime`, adds revocation and policy generation hooks, and disables additional native rows. Preserve default denial; do not replace the fork's patch or gateway. The declared auth v1 and session access v3 table lists match at all three points. This does not prove data or access parity.

## Decision and repeat procedure

`node compatibility/m29/parent.mjs` uses local Git objects only. See the [release record](../verification/M29.md) for results. No newer parent change observed; no merge, upgrade or revert. Recheck the remote tip before future integration. If it changes, compare the new window, require rights and compiled-source provenance, review new routes and schemas, and rerun the packed containment and rollback checks in isolation. Reject drift before adoption; keep the original profile, archive and coherent data snapshot. The parent's MIT declaration alone does not resolve the attribution hold.
