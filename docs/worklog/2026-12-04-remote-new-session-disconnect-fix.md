# 工作记录：修复远程工作区点击新建会话导致闪断与新会话不显示

## 1. 基本信息

- **日期**：2026-12-04
- **主题**：排查并修复 `ds-harness-remote` 侧栏远程主机分区中点击「新建会话（`+`）」时侧栏闪断/重连及新建空白会话不可见的缺陷
- **状态**：已完成

## 2. 目标与范围

- **问题反馈**：在远程工作区点击新增会话（`+`）时无法正常新增会话，一点击新增会话就断开连接。
- **范围**：
  - `src/ds-remote-section.tsx`（新建会话触发的刷新状态机与渲染条件）
  - `src/ds-remote-model.ts`（空白激活会话可见性与乐观插入新会话）
  - `src/ds-remote-bridge.ts`（已连接主机刷新时保持 `connected` 态、`createSession` 兜底确保路由器已挂载）
  - `src/sidebar.tsx`（无 `recent` 分区分支的 `DsRemoteSections` 复用同一原生远端会话打开逻辑）
- **验收标准**：
  1. 在已连接的远程主机工作区点击 `+` 新建会话后，远程主机保持 `connected` 状态，侧栏树不清空、不闪烁为「连接中/断开」。
  2. 新建会话立即出现在对应 worktree/项目顶部并自动在原生主视图打开；后台静默刷新完成后，处于当前激活态的新建空白会话仍保留在侧栏中。
  3. 连续点击或后台刷新重叠时，被取消的旧刷新请求不会把主机状态覆盖为 `error`（「连接已断开」）。
  4. 新增/回归单元测试通过，`npm run typecheck`、`npm run build`、`npm test` 通过，并在实时运行的 DSH 宿主上复验接口可用。

## 3. 根因排查证据

1. **实时宿主状态与日志复现**：
   - 核查 `/Users/rayman/.dsh/logs/ds-harness-remote/desktop.log`：`06:17:14.010Z` 建立至 `MBP m3pro`（`01a23f82-8bdc-7be6-920c-adb63325b71d`）的 Relay 连接，其后无底层传输断开日志。
   - 查询 `GET http://127.0.0.1:51668/dsh-worktree-groups/ds-remote/hosts`：在 `06:17:19.747Z` 与 `06:17:23.957Z` 两次点击 `ESIotKit/develop` 的 `+` 均在远端成功创建了 `blank: true` 会话（`session-b47f5f62-...`、`session-2316358d-...`）。
   - 直接调用 `POST /dsh-worktree-groups/ds-remote/session/create` 返回 `200 { ok: true, sessionId, nativeRouting: true }`，底层持久化连接未断开。
2. **定位到的代码根因**：
   - **根因 A（点击 `+` 触发整树清空与重连闪烁/误判断开）**：`src/ds-remote-section.tsx` 中 `handleCreateHarnessSession` 在创建会话成功后立即调用 `void connectHost(host.hostId)`，而 `connectHost` 无条件将客户端 `phase` 置为 `'connecting'`；渲染树条件为 `if (isConnected || isError)`，导致整棵远程工作区树瞬间消失、区头按钮从「断开」切为「连接中…」。同时 `connectHost` 缺少请求序号防并发保护，若用户再次点击或刷新重叠，服务端 `st.controller?.abort()` 使旧请求返回 `{ ok: false, message: '连接已取消' }`，覆盖前端状态为 `phase: 'error'`（显示红点与「重试连接」）。
   - **根因 B（服务端刷新时降级 `phase` 并在取消时污染错误态）**：`src/ds-remote-bridge.ts` 的 `connectHost` 在主机已处于 `connected` 且持有 `liveRemote` 时仍将 `st.phase` 置为 `'connecting'`，刷新异常时还会将存活连接误标为 `'error'`。
   - **根因 C（新建空白会话被无条件过滤）**：`src/ds-remote-model.ts` 的 `filterVisibleRemoteTreeSessions` 无条件过滤 `s.blank === true`，未豁免当前激活会话 `activeSessionId`，且创建后未乐观插入侧栏，导致刷新结束后新会话仍不可见。
   - **根因 D（次级接线遗漏）**：`src/ds-remote-bridge.ts` 的 `createSession` 未显式调用 `ensureRouterInstalled()`；`src/sidebar.tsx` 无 `recent` 分区的第二个 `DsRemoteSections` 挂载点未走 `bridge.openNativeRemoteSession`。

## 4. 执行与产物

- [src/ds-remote-model.ts](../../src/ds-remote-model.ts)：
  - `filterVisibleRemoteTreeSessions` 与 `filterRemoteProjects` 支持 `activeSessionId` 参数（兼容 `session-` 前缀差异），豁免当前激活的新建 `blank: true` 会话。
  - 新增 `insertOptimisticRemoteSession` 纯函数，在远端创建会话成功后立即将其插入对应 worktree 或非 git 项目顶部并去重。
- [src/ds-remote-bridge.ts](../../src/ds-remote-bridge.ts)：
  - `connectHost` 在主机已 `connected` 且持有存活 `liveRemote` 时走静默刷新，不再降级为 `connecting`；刷新异常时若连接仍存活则保持 `connected` 态。
  - `createSession` 显式调用 `ensureRouterInstalled()` 并按实际路由挂载结果返回 `nativeRouting`。
- [src/ds-remote-section.tsx](../../src/ds-remote-section.tsx)：
  - `connectHost` 新增 `{ silent?: boolean }` 模式与 `connectSeqRef` 请求序号防并发保护，避免旧请求被取消后覆盖为 `error`。
  - `handleCreateHarnessSession` 在创建成功后立即调用 `insertOptimisticRemoteSession` 乐观插入会话，并使用 `connectHost(host.hostId, { silent: true })` 后台刷新，不再清空树或闪烁重连。
  - 侧栏树渲染条件扩展为 `isConnected || isError || (isConnecting && hasAnyVisibleContent)`，并将 `activeSessionId` 透传至过滤函数。
- [src/sidebar.tsx](../../src/sidebar.tsx)：
  - 同步补齐无 `recent` 分区分支的 `DsRemoteSections` 挂载点，使其同样通过 `bridge.openNativeRemoteSession` 打开原生远端会话。
- [test/ds-remote-model.test.mjs](../../test/ds-remote-model.test.mjs) 与 [test/ds-remote-bridge.test.mjs](../../test/ds-remote-bridge.test.mjs)：
  - 新增 3 项回归测试覆盖当前激活 `blank` 会话保留、乐观插入去重及已连接主机刷新保持 `connected` 态。

## 4.1 增量修复：新建远端空白会话支持选择 Agent 预设模式

- **根因**：
  1. [src/sidebar.tsx](../../src/sidebar.tsx) 与 [src/ds-remote-model.ts](../../src/ds-remote-model.ts) 在打开远端会话时将 `blank` 与 `inst.handleBlank(...)` 硬编码为 `false`，导致 DSH `dsh-client-ui-agent-preset` 的 `AgentPresetSeat`（依赖 `session.blank === true`）无法展示与提交切换。
  2. `dsh-client-ui-agent-preset` 拉取预设列表调用无参 `ctx.remote.agentPresets.list()`，且宿主侧 `listPresets` / `selectPreset` 之前仅走 `runTool`（在持久化 `liveGateway` 连接下被拦截），导致无法获取远端主机的 Agent 预设列表。
- **改动**：
  - [src/ds-remote-model.ts](../../src/ds-remote-model.ts)：`RemoteSessionTarget` 与 `prepareForNativeOpen` 透传 `blank`（`buildRow` 优先读取实时 `snap.blank`，否则回退 `meta.blank`）；新增 `attachAgentPresets` 包装 `remote.agentPresets.list()`，当前主视图会话为远端会话时拉取对应远端主机的预设列表，本地会话完全透传本地。
  - [src/ds-remote-bridge.ts](../../src/ds-remote-bridge.ts) & [src/routes.ts](../../src/routes.ts)：`listPresets` / `selectPreset` 在持有持久化 `liveGateway` 时直通 `agentPresets/list` 与 `agentPresets/select`；`/dsh-worktree-groups/ds-remote/presets` 同时支持 `GET ?hostId=...` 与 `POST`。
  - [src/ds-remote-section.tsx](../../src/ds-remote-section.tsx)、[src/sidebar.tsx](../../src/sidebar.tsx)、[src/client.tsx](../../src/client.tsx)：新建远端会话透传 `blank: true`（历史会话按 `s.blank === true` 透传），并在 `openNativeRemoteSession` 中接入 `attachAgentPresets`。
- **测试**：[test/ds-remote-model.test.mjs](../../test/ds-remote-model.test.mjs) 与 [test/ds-remote-bridge.test.mjs](../../test/ds-remote-bridge.test.mjs) 新增 3 项 Red → Green 回归测试。

## 5. 验证证据

- **Red 阶段**：
  - `node --test test/ds-remote-model.test.mjs test/ds-remote-bridge.test.mjs` → 失败（`ds-remote-bridge` 断言期望 `connected` 实际 `connecting`；`ds-remote-model` 缺少 `insertOptimisticRemoteSession` 导出）。
- **Green 阶段**：
  - `npm run typecheck && npm run build && node --test test/ds-remote-model.test.mjs test/ds-remote-bridge.test.mjs test/ds-remote-router.test.mjs` → 22/22 通过（0 fail）。
## 4.2 联调缺陷修复：`RemoteNamespace.list` 为 getter-only 访问器导致 `openNativeRemoteSession` 抛 `TypeError`

- **根因**：DSH `@deepseek-ai/dsh-api-gateway` 的 `RemoteNamespace.install()` 通过 `Object.defineProperty(this, 'list', { configurable: true, enumerable: true, get() { ... } })` 定义无 setter 的 getter-only 访问器；直接 `ap.list = wrappedList` 抛出 `TypeError: Cannot set property list of #<Object> which has only a getter`，在 `prepareForNativeOpen` 与 `workspace.openSession` 之前同步中断，导致点击「新建会话」虽在远端建出会话但界面无反应。
- **修复**：
  - [src/ds-remote-model.ts](../../src/ds-remote-model.ts)：`attachAgentPresets` 改用 `Object.getOwnPropertyDescriptor(ap, 'list')` + `Object.defineProperty` 兼容 getter-only 与数据属性，`dispose()` 完整恢复原描述符，并以 `try/catch` 保护。
  - [src/client.tsx](../../src/client.tsx)：`openNativeRemoteSession` 中对 `attachModelDirectories` 与 `attachAgentPresets` 各自加 `try/catch`，确保增强挂钩绝不阻断打开会话。
- **测试**：[test/ds-remote-model.test.mjs](../../test/ds-remote-model.test.mjs) 新增 getter-only `RemoteNamespace.list` 回归测试（Red 复现 `TypeError` → Green 通过）。

## 4.3 联调缺陷修复：Hero 空白页 `inert` 禁用与 `agentPresets/list` 底层 RPC 拦截

- **从 DSH 源码核实的精确根因**：
  1. **工作区为空、输入框禁用（`选择一个工作区开始`）、模型下拉灰掉**：`dsh-client-ui-conversation` 的 `ConversationContent` 在 `hero === true` 时从 `workspaces.items` 中按 `workspace.sessionIds.includes(sessionId)` 查找 `sessionWorkspace`；远端工作区不在本地 `workspaces.items` 中导致 `chipTitle === undefined`，触发 `const inert = sessionId === void 0 || hero && chipTitle === void 0`，从而把工作区标签显示为「选择工作区」并禁用输入框、模型与权限下拉。
  2. **Agent 预设列表仍是本地而非远端**：`dsh-api-gateway` 将各命名空间注册为独立 Cordis 服务 `remote.agentPresets`，而非 `ctx.get('remote').agentPresets` 属性（之前取值为 `undefined` 未生效）；所有客户端 RPC 统一经 `connection.rpc.call('/api', endpoint, payload, signal)` 发出。
- **修复**：
  - [src/ds-remote-model.ts](../../src/ds-remote-model.ts)：
    - 新增 `attachWorkspaces(workspacesSvc)`：包装 `ClientWorkspaceModel.buildSnapshot()`，当远端会话被保留或正在打开时，临时投影虚拟远端工作区 `{ workspaceId, path, title, sessionIds: [sessionId] }` 到 `workspaces.items` 并调用 `invalidate()` 触发更新，释放后自动清除。
    - 新增 `attachConnectionPresets(connectionSvc, sessionSvc, fetcher)`：直接在 `connection.rpc.call` 层拦截 `endpoint === 'agentPresets/list'`，当主视图激活远端会话时返回对应远端主机的预设列表，本地会话及其他 endpoint 完全透传。
  - [src/sidebar.tsx](../../src/sidebar.tsx) 与 [src/client.tsx](../../src/client.tsx)：透传 `workspaceId` / `workspaceTitle` 并接入 `attachWorkspaces` 与 `attachConnectionPresets`。
- **测试**：[test/ds-remote-model.test.mjs](../../test/ds-remote-model.test.mjs) 新增 `attachWorkspaces` 与 `attachConnectionPresets` 2 项 Red → Green 回归测试。

- **全量回归**：
  - `npm test`（含 `tsc` + `esbuild` 客户端构建 + `node --test` 全量）→ **648 tests, 644 pass, 0 fail, 4 skipped**。
- **未验证项 / 注意事项**：
  - 本次已重新构建最新 `lib/`（含客户端 `lib/client.js` 与宿主 `lib/ds-remote-bridge.js`）；DSH Desktop 需刷新页面或重载插件以加载新的前端 bundle 与宿主模块。
