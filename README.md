# web-enterprise (dsh enterprise plugin)

Out-of-tree DeepSeek Harness plugin: enterprise admission control layered over
the `web` profile (`dsh-base` + `dsh-web-app`).

- Local accounts (scrypt passwords, cookie sessions, /login page)
- Per-user private Personal Workspace, sole-writer group sharing, RBAC
- Enterprise Management page in Settings (账户与安全 / 群组会话 / 管理后台)
- Authentication fence + RPC authorization + stream filtering on /api

One self-contained package (`@duiba/dsh-web-enterprise`); `lib/` is committed
prebuilt and there is no install-time build step.

## Install (zero-intrusion, one command)

```bash
dsh plugin --profile web add github:Chammoon/web-enterprise
```

Then restart the web server (`dsh web`). Set `DSH_BOOTSTRAP_ADMIN_PASSWORD`
before first boot for a deterministic admin password (otherwise a one-time
password is generated and logged); the bootstrap account is `admin`.

## Uninstall / Update

```bash
dsh plugin --profile web remove @duiba/dsh-web-enterprise
dsh plugin --profile web update @duiba/dsh-web-enterprise
```

## How it works

- `cordis.patch.yml` (declared by `dsh.bundle.patch`) disables the stock
  `/api` carrier row and inserts: the enterprise carrier, local accounts,
  enterprise remotes, the enterprise UI row, session access, and a root row
  that lets the browser roster scan discover the client bundle.
- Host halves mount through `./host/*` subpath exports; the three browser
  halves ship as one merged client bundle (`lib/client.js`) that registers
  them in the in-page module table and mounts them in carrier → remotes → UI
  order.
- `@deepseek-ai/*` imports resolve at runtime from the running dsh
  installation (`~/.dsh/profiles/node_modules` symlinks), so the plugin
  always matches your installed dsh version. Only `ws` and `zod` come from
  npm.

## Rebuild

`lib/` is committed prebuilt. To rebuild after changing `src/`, build inside a
dsh monorepo checkout that still carries the enterprise packages
(`tsc -b` + the per-package `tsdown` face builds), then copy `lib/` back:
`lib/host/*.js` from each package's `lib/index.js`, `lib/core/*.js` from
`packages/core/{auth,session-access}/lib/index.js`, and regenerate
`lib/client.js` by concatenating the three client bundles plus the composing
entry (see the tail of `lib/client.js`).
