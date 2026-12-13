# web-enterprise — 给你的 DeepSeek Harness 装上企业级门禁

> **请勿跨信任边界部署。** 在 `0.3.0-rc.1` 上，已登录的非群组成员可通过实时流看到他人的工作区路径、会话 ID 和消息正文。请为需要隔离的用户或团队使用独立实例和存储。详见 [SECURITY.md](SECURITY.md)。

## 为什么需要它

**web-enterprise** 在 `web` 配置中用本地账号登录替代原生令牌登录，无需修改 dsh 源码。

- 本地账号使用 scrypt 密码哈希和 Cookie 会话，支持撤销登录、停用用户和角色管理。
- 每个账号有独立的 Personal Workspace 目录。会话列表、搜索结果和群组会话库按权限过滤；这不代表实时流已隔离。
- 群组成员可创建自己的会话，只有会话创建者可写。管理员可只读查看群组会话。
- 在「设置 → 企业管理」中查看当前账户、群组会话或进入管理后台。

## 从本地源码包安装

实测版本为 `dsh 0.3.0-rc.1`，要求 Node.js `^24.22.3 || >=26.13.1`。以下命令会修改当前 `web` 配置；如只需测试，请使用[一次性验收环境](docs/migration-dsh-0.3.0-rc.1.md#reproduce-m3)。

在仓库根目录运行：

```bash
archive=$(npm pack --ignore-scripts --silent)
dsh plugin --profile web add "file:$PWD/$archive"
```

首次启动前通过安全方式设置环境变量 `DSH_BOOTSTRAP_ADMIN_PASSWORD`，然后启动或重启：

```bash
dsh --profile web --host 127.0.0.1 --port 0 --no-open
```

打开终端输出的 `dsh web: http://127.0.0.1:<端口>/login`，用 `admin` 登录。登录地址不含令牌。未登录时直接访问 `/` 会返回 401。

## 卸载 / 更新

```bash
dsh plugin --profile web remove @duiba/dsh-web-enterprise
dsh plugin --profile web update @duiba/dsh-web-enterprise
```

## 工作原理

- `cordis.patch.yml` 禁用原生 `connection`、`authentication-token` 和 `remote-connection`，启用企业连接、本地账号、远程服务、企业 UI 和会话访问控制。
- Host 半边通过 `./host/*` 子路径导出挂载；三个浏览器半边（carrier / remotes / UI）合并为单一客户端包 `lib/client.js`，在页面模块表中注册后按 carrier → remotes → UI 顺序挂载
- `@deepseek-ai/*` 依赖在运行时通过 dsh 安装自身的符号链接解析（`~/.dsh/profiles/node_modules`），因此插件始终与你运行中的 dsh 版本一致；仅 `zod` 声明为依赖（经 dsh 运行时的符号链接解析）
- `lib/` 预构建产物直接入库，安装时无构建步骤，也不触发 pnpm 的构建脚本白名单

## 重新构建

`lib/` 是**源码真相**。`src/` 目录仅作文档参考（原 monorepo `Chammoon/web-enterprise` 已不可用，无法在本地构建）。修改 `lib/` 后直接提交即可，无需构建步骤。

`lib/` is the **source of truth**. The `src/` directory is documentation only (the original monorepo is unavailable; local build is infeasible). Modify `lib/` directly and commit; no build step is required.

## English Summary

**Not safe for multi-tenant use.** On `0.3.0-rc.1`, authenticated outsiders can receive private messages and workspace paths through live streams. Use separate instances and storage across trust boundaries. See [SECURITY.md](SECURITY.md).

The commands above install the local package into the `web` profile. Set `DSH_BOOTSTRAP_ADMIN_PASSWORD` before first boot, then sign in as `admin` at the printed `/login` URL. Anonymous requests to `/` return 401. For a disposable profile, see [Reproduce M3](docs/migration-dsh-0.3.0-rc.1.md#reproduce-m3).
