# 技术设计：ds-harness-remote 独立远程主机分区与内置远端会话视图

> 关联文档：[CONTEXT.md](../../CONTEXT.md) · [ADR-0001](../adr/0001-inline-remote-session-view.md) · [需求澄清记录](../worklog/2026-12-04-ds-harness-remote-section-grill.md)

## 1. 目标与边界

在不切换本地 DSH 全局连接的前提下，依托 `ds-harness-remote` 的后台加密通信能力，在 `dsh-worktree-groups` 侧栏新增可手动挂载的 **Remote Host Section**（如 `Remote-MBP14`）及主区域内置 **Remote Session View**（`main` 槽位），并保留一键切入 `ds-harness-remote` 完整 Remote 模式的逃生舱。

- **非目标（一期不做）**：远端会话归档/删除、远端侧栏拖拽排序、远端文件上传/下载、远端新建 Git Worktree、远端会话混入本地「最近」分区。

## 2. 模块拆分

| 模块 | 路径 | 职责 |
| --- | --- | --- |
| 宿主桥接层 | `src/ds-remote-bridge.ts` | 惰性获取 `dshRemoteClient`，依次查找注入 ctx 与 `ctx.root`，维护每台主机的连接态与工作区/会话缓存，按插件/客户端/具体能力分别归一化错误 |
| 宿主路由注册 | `src/routes.ts` | 在 `/dsh-worktree-groups/ds-remote/*` 下注册只读/写 HTTP 端点 |
| 纯前端模型 | `src/ds-remote-model.ts` | 零 React/DOM 依赖：固定主机持久化、后端与搜索过滤、渐进式展开计算、远端会话记录解析与运行/审批态提取 |
| 侧栏分区组件 | `src/ds-remote-section.tsx` | 渲染 `Remote-<主机名>` 可折叠分区、独立连接/断开按钮、添加远程主机弹窗、两级树（`Remote Workspace → Sessions`）与 `+` 新建会话 |
| 主区域面板 | `src/ds-remote-panel.tsx` | 注册到 `main` 槽位（key: `ds-remote-session`），提供远端历史消息分页、运行态轮询、发消息/中断、空白会话 Preset 选择与一键切完整 Remote |
| 客户端入口与侧栏集成 | `src/client.tsx`、`src/sidebar.tsx`、`src/locales.ts` | 槽位注册、`layout.selectPanel` 桥接、在「未分组」与「最近」之间插入 `Remote Host Section`、完整 Remote 模式下自动隐藏 |

## 3. 宿主 HTTP 路由契约

全部端点统一返回 JSON（永不向 HTTP 层抛未捕获异常），失败时返回 `{ ok: false, code, message }`：

- `GET /dsh-worktree-groups/ds-remote/hosts`：返回 `ds-harness-remote` 可用性、当前全局模式（`local` / `remote`）、在线主机列表与宿主侧已记录的连接态快照。
- `POST /dsh-worktree-groups/ds-remote/connect`：`{ hostId }` → 校验可用性与登录态，调用 `discoverToolWorkspaces(hostId)` 校验连通并缓存工作区列表，置为 `connected`。
- `POST /dsh-worktree-groups/ds-remote/disconnect`：`{ hostId }` → 中止该主机在途请求，置为 `disconnected`。
- `POST /dsh-worktree-groups/ds-remote/sessions`：`{ hostId, backend, workspaceId, offset?, limit? }` → 调用 `runSessionTool('remote_list_sessions', ...)` 并缓存。
- `POST /dsh-worktree-groups/ds-remote/session/read`：`{ hostId, backend, workspaceId, sessionId, cursor?, maxMessages? }` → 调用 `runSessionTool('remote_read_session', ...)`。
- `POST /dsh-worktree-groups/ds-remote/session/create`：`{ hostId, backend, workspaceId, preset? }` → 自动生成唯一 `operationId`，调用 `runSessionTool('remote_create_session', ...)` 并失效该工作区会话缓存。
- `POST /dsh-worktree-groups/ds-remote/session/send`：`{ hostId, backend, workspaceId, sessionId, message }` → 自动生成唯一 `operationId`，调用 `runSessionTool('remote_send_message', ...)`。
- `POST /dsh-worktree-groups/ds-remote/session/interrupt`：`{ hostId, backend, workspaceId, sessionId }` → 自动生成唯一 `operationId`，调用 `runSessionTool('remote_interrupt_session', ...)`。
- `POST /dsh-worktree-groups/ds-remote/presets`：`{ hostId, workspaceId? }` → 调用 `runSessionTool('remote_list_presets', ...)`。
- `POST /dsh-worktree-groups/ds-remote/session/preset`：`{ hostId, workspaceId, sessionId, preset }` → 调用 `runSessionTool('remote_select_preset', ...)`。
- `POST /dsh-worktree-groups/ds-remote/switch-full`：`{ hostId }` → 调用 `dshRemoteClient.setMode('remote', hostId)` 切换至完整 Remote 模式。

## 4. 关键状态与降级规则

1. **服务与能力降级**：`getDsRemoteClient(ctx)` 安全查找 `ctx.get('dshRemoteClient')`，未命中时兜底 `ctx.root.get('dshRemoteClient')`。同时探测 `dshRemote`：两服务都缺失返回 `REMOTE_PLUGIN_UNAVAILABLE`；仅 `dshRemote` 存在、客户端服务未就绪或客户端模式未配置时返回 `REMOTE_CLIENT_UNAVAILABLE`；客户端服务存在但当前动作缺少 `devices`、`runSessionTool`、`withToolRemote` 或 `setMode` 时返回 `REMOTE_CAPABILITY_UNAVAILABLE`；连接能力在 `connection.connect` 与 `discoverToolWorkspaces` 两条兼容路径均缺失时返回该错误。调用抛未登录错误归一化为 `REMOTE_NOT_SIGNED_IN`。
2. **插件缺失隐藏与挂载启动宽限（2026-12-08 修订）**：宿主 `/tree` 仅在 `isDsRemotePluginAvailable(ctx)` 为真时附带 `dsRemoteAvailable: true`（缺失时省略键以保持纯本地载荷 0.1.7 键集合兼容），侧栏以 `pluginAvailable: tree.dsRemoteAvailable === true` 传入 `DsRemoteSections`。当 `pluginAvailable === false` 或 `GET /hosts` / `POST /connect` 返回 `REMOTE_PLUGIN_UNAVAILABLE` 时，整块 `DsRemoteSections` 返回 `null`（不显示固定主机行、「连接」按钮与「+ 添加远程主机」，且清空向「最近」分区上报的远程会话快照，但保留 `localStorage` 中已固定的主机记录）。无论是否已有固定主机，挂载均探测 `/hosts`；遇 `REMOTE_PLUGIN_UNAVAILABLE` 或 `REMOTE_CLIENT_UNAVAILABLE` 时仍在约 11 秒窗口内按 `[500, 1000, 1500, 2000, 3000, 3000]` ms 有界重试。前者重试耗尽后保持隐藏，后者（插件已启用、客户端未就绪）保持可见并在耗尽后展示 `dsRemote.clientUnavailable`。卸载、模式切换或固定主机集合变化均取消退避 timer，并用 generation 校验阻止陈旧异步结果写回。
3. **自动恢复与反馈清理**：`GET /hosts` 成功且 `available:true`（或 `/tree` 的 `dsRemoteAvailable` 恢复为 `true`）时自动恢复显示并水合固定主机，清除可用性类错误和已连接主机的旧连接错误，不清理写操作错误；重连开始/成功仅清除对应主机旧可用性/连接错误。聚焦/重新可见时，若固定主机存在可用性错误或分区因插件不可用而隐藏，则触发恢复刷新；手动关闭反馈仍可用。
4. **未登录**：调用抛未登录错误归一化为 `REMOTE_NOT_SIGNED_IN`，前端展示清晰引导文案而不崩溃。
5. **启动默认断开**：浏览器刷新或 DSH 重启后，所有已固定 `Remote Host Section` 初始连接态均为 `disconnected`，仅在用户点击「连接」后发起网络握手。
6. **断线保留缓存**：连接异常或刷新失败时保留最近一次成功拉取的工作区缓存并置灰提示，支持一键重连；主动点击「断开」则退出连接态并收起内容。
7. **完整 Remote 模式隐藏**：当 `document.documentElement.classList.contains('dshRemoteTargetActive')` 或宿主 `globalMode === 'remote'` 时，隐藏所有 `Remote Host Section`；切回本地后自动恢复。

## 5. 测试边界（TDD）

1. `test/ds-remote-bridge.test.mjs`：覆盖 `DsRemoteHostManager` 状态机（未安装/未登录降级、连接/断开、缓存与失效、会话读写/创建/发送/中断/预设、切完整模式）以及 HTTP 路由校验与错误收敛。
2. `test/ds-remote-model.test.mjs`：覆盖固定主机持久化增删改、后端过滤（默认 `harness` 与勾选非 `harness`）、搜索过滤、渐进式展开、远端历史消息解析（Harness/ACP 各种记录形态、运行态与审批等待态提取）。
3. 接线与烟测回归：确保现有 620 个测试（含 `test/render-smoke.test.mjs`、`test/sidebar-wiring.test.mjs`）全部保持通过，且 `npm run typecheck`、`npm run build` 无错。
