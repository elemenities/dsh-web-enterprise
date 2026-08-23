# web-enterprise (dsh enterprise plugin)

Out-of-tree DeepSeek Harness plugin: enterprise admission control layered over
the `web` profile (`dsh-base` + `dsh-web-app`).

- Local accounts (scrypt passwords, cookie sessions, /login page)
- Per-user private Personal Workspace, sole-writer group sharing, RBAC
- Enterprise Management page in Settings
- Authentication fence + RPC authorization + stream filtering on /api

## Install (zero-intrusion, one command)

```bash
dsh plugin --profile web add github:Chammoon/web-enterprise#path:packages/bundle/web-enterprise
```

Then restart `dsh web`. Set `DSH_BOOTSTRAP_ADMIN_PASSWORD` before first boot
for a deterministic admin password (otherwise a one-time password is generated
and logged).

## Uninstall

```bash
dsh plugin --profile web remove @duiba/dsh-web-enterprise
```

## Update

```bash
dsh plugin --profile web update @duiba/dsh-web-enterprise
```

## Layout

Eight packages; installing the bundle transitively installs the rest from
this same repository (git path dependencies, no npm registry involved):

| Package | Role |
|---|---|
| `@duiba/dsh-web-enterprise` | bundle: cordis.patch.yml inserting the rows below |
| `@duiba/dsh-auth` | auth domain types (Service Definition) |
| `@duiba/dsh-session-access` | session access domain types |
| `@duiba/dsh-host-auth-local` | local accounts provider |
| `@duiba/dsh-host-session-access-enterprise` | ownership ledger + group sharing |
| `@duiba/dsh-client-connection-enterprise` | enterprise /api carrier (auth fence) |
| `@duiba/dsh-api-enterprise-remotes` | browser Remote descriptors for host providers |
| `@duiba/dsh-client-ui-enterprise` | identity badge, Settings enterprise section |

`@deepseek-ai/*` imports resolve at runtime from the running dsh
installation (`~/.dsh/profiles/node_modules` symlinks), so the plugin always
matches your installed dsh version.

## Rebuild

`lib/` is committed prebuilt. To rebuild after changing `src/`, build inside a
dsh monorepo checkout that still carries these packages and copy `lib/` back.
