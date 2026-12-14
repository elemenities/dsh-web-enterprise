# web-enterprise — 给你的 DeepSeek Harness 装上企业级门禁

> **请勿跨信任边界部署。** M4 已在 `0.3.0-rc.1` 的验收场景中阻止 M3 发现的实时流泄露，但这不等于租户隔离。不同信任域应使用独立实例、存储和操作系统文件权限。详见 [SECURITY.md](SECURITY.md)。

## 为什么需要它

**web-enterprise** 在 `web` 配置中用本地账号登录替代原生令牌登录，无需修改 dsh 源码。

- 本地账号使用 scrypt 密码哈希和 Cookie 会话，支持撤销登录、停用用户和角色管理。
- 每个账号有独立的 Personal Workspace 目录。会话列表、群组会话库及受支持的实时流按权限过滤。网页内容搜索已停用；可在已加载的会话中按标题查找。审批和提问按事件校验，仅当前可写者可答复。
- 群组成员可创建自己的会话，只有会话创建者可写。管理员可只读查看群组会话。
- 在「设置 → 企业管理」中查看当前账户、群组会话或进入管理后台。

## 登录与断线恢复

同一用户名不能重复创建。登录状态暂时无法确认时，点击重试；退出失败不会清除登录状态。退出或更改密码后，同一浏览器的其他标签页会重新检查登录。断线后暂停写入，恢复连接时重新检查群组和会话权限。失去权限会自动刷新页面；新增群组无需手动刷新。工作区选择五分钟内未提交会失效，请重新选择。

除 `/login`、本地 `/api/auth` 接口和 `/favicon.svg` 外，网页和插件资源需要登录。升级时请清理浏览器和代理缓存；新响应的 `private, no-store` 无法撤回旧副本。旧角色中的 `session.read.shared` 和 `session.read.all` 保留但不授予读取权限，群组会话按成员身份开放，管理员只读。

## 会话写入权限

重命名、分叉、切换模型、发送提示、修改队列和取消运行都要求在执行前仍有写权限。被移出群组后，即使是原创建者也不能再修改该群组的会话。调用这些接口时，请把目标会话 ID 放在 `request.sessionId` 中；只传外层 `sessionId` 会收到 403。

## 查看会话图片

个人会话仅本人可读；群组会话的当前成员和审阅管理员也可查看其中的图片。`session/attachment` 要求完整的图片引用与指定会话的历史记录完全一致，包括分叉继承的历史。仅上传暂存、知道图片 ID 或能读取另一个会话都不够。无权读取和引用不匹配均返回 403。权限撤销会阻止继续传输，但不能收回已送达的图片。

## 上传与导出

仅会话创建者可上传文件（原始或编码方式）、复制 Markdown 或导出单个会话；群组会话还要求当前仍是成员，管理员对群组会话只有审阅权限。移出群组后不能再导出自己在该群组创建的会话。

登录后可通过 `GET /api/session.export?sessionId=<URL-encoded-id>&includeDescendants=false` 下载该会话日志及其引用的附件。原生导出菜单和 `/export` 会请求包含子会话的压缩包，预检返回 403，不会下载。插件不替换这些浏览器操作。

未审核的注册 Fetch 路由对所有人禁用，包括文件预览、变更摘要与差异、相关桌面打开操作、聊天导入和部分插件图片。

## 共享设置只读

所有网页账号（包括管理员）都可以查看已脱敏的设置、凭据引用是否已配置和模型目录，但不能更改部署设置、凭据或默认模型。请联系主机运维人员进行更改。主题等依赖主机设置的偏好可能无法保存。企业账号、角色和群组管理以及会话内选模型仍按各自的权限执行。

首次使用时，请在「预览版说明」中点击「继续」。同一账号的标签页共享本次确认，刷新后仍有效；退出登录、登录被撤销或服务重启后需要重新确认。此操作不修改其他用户的设置。

## 插件管理

网页端不再提供「插件」面板、插件 `@` 引用或推荐卡片。包括管理员在内的所有账号都不能通过网页插件管理接口查看或更改当前配置中的插件。历史卡片在聊天中隐藏，原始内容仍保留在会话记录中。会话右侧栏的「更多工具 → 创建你的插件」仍可起草提示。

请联系主机运维人员管理插件。网页配置同时禁止智能体执行 `plugin_manager`，即使会话写入者批准也不能使用。

## 会话与文件引用

网页端不再为任何账号提供 `@` 会话、子智能体、文件或文件夹补全，也不能再把会话拖入输入框或从文件菜单选择「添加到聊天」。旧草稿中的引用标签可能导致发送失败，请删除标签并重新输入普通文本。`/` 命令、文件上传和有权查看的会话记录仍可使用。

`dsh-session:` 链接仍可作为文本保存或发送给模型，但默认不会再自动附上其他会话的内容。已有的消息、快照、落盘文件和导出包不会被清除。

## 网页端的主机访问限制

所有网页账号（包括通过回环地址访问的管理员和会话创建者）都不能使用终端、浏览工作区文件，或在主机的桌面应用中打开文件、目录和设置文档。部分入口仍可见，但操作会被拒绝。

创建群组工作区时，只有客户端连接和 `Host` 均为回环地址的请求可以使用目录选择器列出和新建目录，或调用系统原生目录选择器。这不构成文件系统沙箱。

网页管理员也不能控制部署账号、设备、连接器、导入、计划任务、MCP 服务或动态代码，不能操作未绑定的子智能体、后台任务、文档转换或批量归档。账号及 MCP OAuth、反馈、会话日志附加和遥测已停用。部分上游入口仍会显示。可以查看预设、权限和服务商的精简目录；切换会话预设、目标、固定和归档等操作仍要求当前会话写权限。

仅在同一信任域、回环地址和根路径 `/` 的 `0.3.0-rc.1` 网页配置中验收。运行 `bash acceptance/rc1-release.sh` 并逐张检查七张截图。退出码 0 表示本次本地验收通过，2 表示回归通过但仍有待决项，1 表示检查失败或证据不完整。本地验收不代表可以发布或跨信任域共享主机。

## 从本地源码包安装

实测版本为 `dsh 0.3.0-rc.1`，要求 Node.js `^24.22.3 || >=26.13.1`。以下命令会修改当前 `web` 配置；如只需测试，请使用[一次性验收环境](docs/migration-dsh-0.3.0-rc.1.md#reproduce-acceptance)。

在仓库根目录运行：

```bash
archive=$(npm pack --ignore-scripts --silent)
dsh plugin --profile web add "file:$PWD/$archive"
```

首次启动前通过安全方式设置环境变量 `DSH_BOOTSTRAP_ADMIN_PASSWORD`（去除首尾空白后至少 8 个字符）。新实例缺少有效密码时无法登录，不会生成并打印密码。已有账号不会因修改此变量而重置。明文 HTTP 仅限本机回环开发，不支持反向代理。启动或重启：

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

- `cordis.patch.yml` 禁用原生 `connection`、`authentication-token`、`remote-connection`、`ui-open-in-app`、`session-reference`、`ui-reference` 以及插件管理和推荐卡片的网页界面，启用企业连接、本地账号、远程服务、企业 UI 和会话访问控制。
- Host 半边通过 `./host/*` 子路径导出挂载；三个浏览器半边（carrier / remotes / UI）合并为单一客户端包 `lib/client.js`，在页面模块表中注册后按 carrier → remotes → UI 顺序挂载
- dsh 运行环境提供 `@deepseek-ai/*` 对等依赖；插件另行声明 `ws` 和 `zod` 为直接依赖。
- `lib/` 预构建产物直接入库，安装时无构建步骤，也不触发 pnpm 的构建脚本白名单

## 重新构建

`lib/` 是**源码真相**。`src/` 目录仅作文档参考（原 monorepo `Chammoon/web-enterprise` 已不可用，无法在本地构建）。修改 `lib/` 后直接提交即可，无需构建步骤。

`lib/` is the **source of truth**. The `src/` directory is documentation only (the original monorepo is unavailable; local build is infeasible). Modify `lib/` directly and commit; no build step is required.

## English Summary

**Not a tenant isolation boundary.** M4 filters supported live streams and restricts each pending approval or question to its writer. The M3 disclosure cases are regression tests on `0.3.0-rc.1`. Use separate instances, storage and OS permissions across trust domains. See [SECURITY.md](SECURITY.md).

Renaming, forking, changing the model, sending a prompt, editing the queue and cancelling a run require write access at dispatch. Losing group membership removes that access even for the session creator. API clients must send `request.sessionId`; a flat `sessionId` alone returns 403.

**Login and recovery:** Duplicate usernames are refused. Retry an unavailable login check or failed logout. Other tabs recheck their login on sign-out or password change. Reconnecting rechecks permissions before restoring writes and the workspace picker. Lost access reloads the page; grants appear in place. Choose a workspace again if the selection sat unused for five minutes. Group membership and built-in administrator audit determine shared reads, not the preserved legacy role flags `session.read.shared` and `session.read.all`.

**Upgrade:** Clear browser and proxy caches. The app shell, scripts and plugin resources now require login and use `private, no-store`; already cached copies cannot be recalled. Only `/login`, the local `/api/auth` endpoints and `/favicon.svg` are public in the ordinary web profile.

Personal images are owner-only. Current members and auditing admins can view images in shared sessions. `session/attachment` requires the exact image reference in the named session’s history, including any inherited fork history. Staging an upload, knowing its ID or having access to another session is insufficient. Unreadable sessions and unmatched references both return 403. Revocation stops further delivery but cannot recall images already received.

Only the current session writer can upload raw or encoded files, copy Markdown or export a ZIP. Group creators must still be members; auditing admins cannot export shared sessions. While signed in, use `GET /api/session.export?sessionId=<URL-encoded-id>&includeDescendants=false` for one log and its referenced attachments. The stock menu and `/export` request a tree; their preflight returns 403 without a download. There is no replacement browser action.

Unreviewed registered Fetch routes are blocked for everyone, including file previews, change summaries/diffs, related desktop actions, chat import and some plugin imagery.

**Shared settings are read-only.** All web users, including admins, can see redacted settings, whether named credentials are configured, and the model catalog. Ask the host operator to change settings, credentials or the deployment default. Preferences such as the theme may not persist. Account, role and group administration and per-session model selection keep their own permissions.

Click **Continue** on the Preview Notice. The choice survives refreshes and is shared by the same account’s active tabs, not by other users. Sign-out, revocation or server restart resets it.

**Plugin management:** No web account, including an admin, can inspect or change the profile through the plugin management API. The Plugins panel, plugin `@` references and recommendation cards are unavailable. Chat hides old cards without deleting their text from history. **More tools → Create your plugin** in the conversation's right sidebar still starts a draft.

Ask the host operator to manage plugins. The web profile blocks the `plugin_manager` agent tool even with a writer's approval.

**Session and file references:** No web account can use `@` completion for sessions, subagents, files or folders, drag a session into the composer or use **Add to chat** from the file menu. If an old draft won't send, remove its reference chips and retype them as plain text. `/` commands, uploads and authorized history reads remain available.

A literal `dsh-session:` link can still be saved or sent to a model. The default web profile no longer attaches another session's contents automatically. Existing messages, snapshots, spill files and exports are not redacted.

**Web access to the host:** The web profile blocks terminals, workspace file browsing and opening files, folders or settings documents in desktop apps, even for admins and session creators on loopback. Some controls may remain visible but refuse the action. The group workspace picker can list and create directories or open the native chooser only when both the socket peer and `Host` are loopback. This is not a filesystem sandbox.

Web administrators cannot manage deployment accounts, devices, connectors, imports, schedules, MCP servers or dynamic code. Unbound child and job controls, document conversion and bulk archive are blocked. Users can read limited preset, permission and provider catalogs. Changing a session's preset, goals, pin or archive state requires its current writer.

**Unavailable in this profile:** account and MCP OAuth, feedback, session-log and plugin-inventory contributions to model requests, and telemetry. Web content search is disabled because the native service limits matches before access filtering. Use title matching on already loaded sessions. Ordinary model requests still send the selected context to the configured provider.

Run `bash acceptance/rc1-release.sh` in a terminal and inspect all seven images. The scope is one trust domain, loopback, root-mounted `/` on `0.3.0-rc.1`. Exit 0 means local acceptance, 2 means regression passed with decisions open, and 1 means failure or incomplete evidence. No exit code authorizes deployment.

The commands above install the local package into the `web` profile. Harness supplies `@deepseek-ai/*` peers; `ws` and `zod` are direct dependencies. Supply `DSH_BOOTSTRAP_ADMIN_PASSWORD` securely before first boot (at least eight characters after trimming), then sign in as `admin` at the printed `/login` URL. A fresh domain without a valid secret refuses login; no password is generated or printed. Changing this variable does not reset existing accounts. Plain HTTP is for loopback development only; reverse proxies are unsupported. Anonymous requests to `/` return 401. For a disposable profile, see [Reproduce acceptance](docs/migration-dsh-0.3.0-rc.1.md#reproduce-acceptance).
