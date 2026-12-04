# 工作记录：ds-harness-remote 侧栏独立远程主机分区与内置远端会话视图实现

## 1. 基本信息

- **日期**：2026-12-04
- **主题**：按既定 7 项决策与技术设计，TDD 实现 `ds-harness-remote` 侧栏独立远程主机分区与内置 `Remote Session View`
- **状态**：已完成

## 2. 目标与范围

- **需求依据**：[需求澄清记录](2026-12-04-ds-harness-remote-section-grill.md)、[ADR-0001](../adr/0001-inline-remote-session-view.md)
- **技术设计**：[设计文档](../design/2026-12-04-ds-harness-remote-section.md)

## 3. 计划与决策

1. 宿主侧仅依赖 `ds-harness-remote` 的高阶公共方法（`ctx.get('dshRemoteClient')`），不耦合其私有内部字段。
2. 侧栏 `Remote-<主机名>` 分区固定渲染在 `未分组` 与 `最近（Recent Section）` 之间，处于完整 Remote 模式时自动隐藏。
3. 内置 `Remote Session View` 注册于 `main` 槽位（key: `ds-remote-session`），放在 `ctx.inject(['slots'], ...)` 子 fiber 内以保持现有单次顶层 `slots.register` 烟测契约。

## 4. 执行与产物

- **宿主桥接与路由**：
  - 新增 `src/ds-remote-bridge.ts`（`createDsRemoteHostManager`、`generateOperationId`、`DS_REMOTE_ROUTE_PATHS`）
  - 更新 `src/routes.ts`（在 `ROUTE_PATHS` 与 `registerRoutes` 中接入 11 个 `/dsh-worktree-groups/ds-remote/*` 端点）
- **纯前端模型**：
  - 新增 `src/ds-remote-model.ts`（固定主机持久化、后端与搜索过滤、渐进式展开、历史记录解析、运行/审批态提取、`sharedRemoteViewStore`）
- **侧栏分区与主区域面板**：
  - 新增 `src/ds-remote-section.tsx`（`DsRemoteSections`：可折叠 `Remote-<主机名>` 分区、独立连接/断开按钮、分区菜单、添加主机弹窗、`Remote Workspace → Sessions` 两级树与 `+` 新建远端会话）
  - 新增 `src/ds-remote-panel.tsx`（`RemoteSessionPanel`：顶栏状态与一键切完整 Remote 逃生舱、审批提示条、历史分页加载、运行中自动轮询、发消息/中断、空白会话选 Preset）
  - 更新 `src/sidebar.tsx` 与 `src/client.tsx`（集成侧栏分区与 `main` 槽位注册及 `layout.selectPanel` 桥接）
- **测试**：
  - 新增 `test/ds-remote-bridge.test.mjs`（4 项单测）
  - 新增 `test/ds-remote-model.test.mjs`（5 项单测）

## 5. 验证证据

- **Red 阶段**：
  - `node --test test/ds-remote-bridge.test.mjs` → `ERR_MODULE_NOT_FOUND: lib/ds-remote-bridge.js`（符合预期）
  - `node --test test/ds-remote-model.test.mjs` → `ERR_MODULE_NOT_FOUND: lib/ds-remote-model.js`（符合预期）
- **Green 阶段**：
  - `npm run build && node --test test/ds-remote-bridge.test.mjs test/routes.test.mjs` → 89/89 通过
  - `npm run build && node --test test/ds-remote-model.test.mjs` → 5/5 通过
- **全量回归**：
  - `npm run typecheck` → 通过（0 error）
  - `npm test`（含 `tsc` + `esbuild` 客户端打包 + `node --test` 全量）→ **632 tests, 628 pass, 0 fail, 4 skipped**

## 5.1 增量增强：远程主机分区内按 Worktree 三级树排列

- **宿主侧**：[ds-remote-bridge.ts](../../src/ds-remote-bridge.ts) 在 `connectHost` 中复用 `dshRemoteClient.withToolRemote` 后台连接，优先走 **Tier 1**（`plugin.route.call` 直连远端 `dsh-worktree-groups` 获取完整 `Project → Worktree → Session` 树），远端未安装本插件时自动回退 **Tier 2**（调用 [routes.ts](../../src/routes.ts) 导出的 `buildTreePayloadFromRemoteGateway` 经远端网关扫描重建 worktree 树）；新增 `POST /dsh-worktree-groups/ds-remote/workspace-open` 支持未注册远端 worktree 懒注册。
- **前端侧**：[ds-remote-model.ts](../../src/ds-remote-model.ts) 新增 `filterRemoteProjects` 与 `filterVisibleRemoteTreeSessions`；[ds-remote-section.tsx](../../src/ds-remote-section.tsx) 在 `Remote-<主机名>` 内按「项目 → worktree（含 `[主]` 标记与 `history-worktree-session` 桶）→ 会话」三级树渲染（保留 5 条渐进展开与 `+` 新建会话），非 Harness 后端（Codex/ACP）按分区菜单开关展示在下方。
- **补充 TDD 证据**：[ds-remote-bridge.test.mjs](../../test/ds-remote-bridge.test.mjs) 新增 Tier 1 / Tier 2 / `openWorkspace` 2 项测试；[ds-remote-model.test.mjs](../../test/ds-remote-model.test.mjs) 新增 `filterRemoteProjects` 测试；全量回归 **632 tests, 628 pass, 0 fail**。

## 5.2 架构升级：单一持久化后台连接 + 会话级原生 Typert 直通（消除 4003 与使用原生对话 UI）

- **根因诊断**：
  1. 原先进入远端会话时并发调用 `session/read` 与 `presets`，触发两次并发 `withToolRemote` 短连接，同一 `deviceId` 互相顶掉控制信道，报 `CONNECTION_REPLACED (WebSocket 4003)`。
  2. 原生 DSH 主对话区（聊天、流式渲染、工具卡、审批、右侧文件与终端）本质上全部走 `typertGateway.dispatchRpc` / `openWireStream`。
- **实现改动**：
  - 新增 [ds-remote-router.ts](../../src/ds-remote-router.ts)：实现会话级 Typert 路由器，仅对已绑定到远端主机的 `sessionId` / `workspaceId` 将原生 RPC 与流转发至该主机的持久化 `RemoteTypertGateway`，本地会话、侧栏 `workspace/follow`、`session/list` 与全局设置/账号完全透传本地；完整 Remote 模式下自动退让。
  - 升级 [ds-remote-bridge.ts](../../src/ds-remote-bridge.ts) 与 [routes.ts](../../src/routes.ts)：每台已连接远程主机仅维护 **1 条持久化后台连接**（复用 `dshRemoteClient.connection.connect(..., { background: true })` + `dshRemoteClient.remoteTypertGateway(remote)`），消除重复握手与 4003；新增 `POST /dsh-worktree-groups/ds-remote/session/bind`。
  - 升级 [ds-remote-section.tsx](../../src/ds-remote-section.tsx) 与 [sidebar.tsx](../../src/sidebar.tsx)：点击或新建远端 Harness 会话时先绑定路由，再直接调用 DSH 原生 `uiWorkspace.openSession(sessionId)` 打开原生主对话窗口（非 Harness 后端仍回退内置远端面板）。
- **验证证据**：新增 [ds-remote-router.test.mjs](../../test/ds-remote-router.test.mjs)（2 项）与持久化连接复用测试（1 项）；`npm run typecheck && npm test` 全量通过（**635 tests, 631 pass, 0 fail, 4 skipped**）。

## 5.3 联调缺陷修复：5 参签名兼容与 `sessions.list.byId` 投影（解决空白 Hero 页）

- **缺陷 1（切回本地会话报 `Cannot read properties of undefined (reading 'signal')`）**：`ds-harness-remote` 的 `usesRc1Arity(open)` 检查 `openWireStream.length >= 5`，原 `wrappedOpen(...callArgs)` 形参长度为 0 导致其误判丢弃 `peer`。修复为显式 5 形参签名并用 `Reflect.apply` 透传完整实参（见 [ds-remote-router.ts](../../src/ds-remote-router.ts)）。
- **缺陷 2（进入原生会话页后渲染空白 Hero「探索未至之境 · 选择工作区」）**：`dsh-client-ui-session` 的 `publishMain()` 通过遍历 `Object.values(sessions.list.byId)` 查找 `retainedBy.mainView > 0` 的条目来驱动主对话视图；远端会话不在本地 `byId` 中导致 `publishMain()` 将 `this.current` 置为 `absent`。
- **修复**：在 [ds-remote-model.ts](../../src/ds-remote-model.ts) 新增 `createRemoteSessionProjector()`，并在 [client.tsx](../../src/client.tsx) 与 [sidebar.tsx](../../src/sidebar.tsx) 中接线——打开远端 Harness 会话前仅向 `sessions.list.byId` 投影该远端会话元数据（不写入 `sessions.list.ids`），同时包装 `projectList()` 在远端 scope 存活期间持续保留、释放后自动清除，彻底不污染本地工作区树与「最近」分区。
- **验证证据**：[ds-remote-model.test.mjs](../../test/ds-remote-model.test.mjs) 新增 `RemoteSessionProjector` 回归测试；`npm run typecheck && npm run build && npm test` 全量通过（**638 tests, 634 pass, 0 fail, 4 skipped**）。

## 5.4 远端会话按主机隔离的模型目录（解决模型下拉显示本地模型）

- **根因**：DSH `dsh-client-ui-model-selection` 的 `ModelDirectoryResolver` 全局共享单一 `catalog`（调用无参 `session/modelCatalog`，不带 `sessionId`），虽然 `session/selectModel` 已由路由器转发至远端，但模型下拉选项仍来自本地缓存。
- **实现**：
  - 宿主侧（[ds-remote-bridge.ts](../../src/ds-remote-bridge.ts) & [routes.ts](../../src/routes.ts)）：新增 `getModelCatalog(hostId)`（通过对应远端主机的持久化 `liveGateway` 调用 `session/modelCatalog`），并注册路由 `GET/POST /dsh-worktree-groups/ds-remote/model-catalog`。
  - 客户端侧（[ds-remote-model.ts](../../src/ds-remote-model.ts)、[client.tsx](../../src/client.tsx)、[sidebar.tsx](../../src/sidebar.tsx)）：在 `RemoteSessionProjector` 中新增 `attachModelDirectories`，包装 `modelDirectories.directoryFor(sessionId)`——对远端会话按 `hostId` 临时替换为独立的远端 `ModelCatalogDirectory`（含 `store`、`load()` 与 `reasoningFor()`），调用结束后立即恢复本地 `catalog`，确保远端会话显示远端模型与思考深度、本地会话与多台远端主机彼此完全隔离。
- **验证证据**：[ds-remote-model.test.mjs](../../test/ds-remote-model.test.mjs) 新增 `attachModelDirectories` 回归测试；`npm run typecheck && npm run build && npm test` 全量通过（**639 tests, 635 pass, 0 fail, 4 skipped**）。

## 6. 结果与后续

- **未验证项**：真实 DSH Desktop/Web 界面中与在线 `MBP14` 主机的端到端视觉与交互验收需在重启/重载 DSH 加载最新产物后由用户实测。
- **二期候选**：远端文件上传/下载（`remote_upload_file` / `remote_download_file`）、远端新建 Git Worktree（`remote_create_worktree`）。
