# 工作记录：修复远端会话 askHuman / 提问面板在本机不弹出的缺陷

## 1. 基本信息

- **日期**：2026-12-04
- **主题**：修复在远端会话中触发 `ask_user_question` / `askHuman`（及审批 `approval/request`）时，本机原生对话窗口不弹出提问面板的缺陷
- **状态**：已完成

## 2. 目标与范围

- **问题反馈**：远端使用 `askHuman` 进行提问，且远端已调整为在原会话中也弹出原生提问面板，但在本机通过远程会话使用时没有弹出提问面板。
- **范围**：
  - `src/ds-remote-router.ts`（在 `SessionScopedTypertRouter` 中桥接远端主机的 `$events` waterfall 帧与 `$events/result` 应答路由）
  - `src/ds-remote-bridge.ts`（在远端主机连接/绑定时调用 `router.attachHostEvents(hostId)`）
  - `test/ds-remote-router.test.mjs`（新增 `$events` 桥接、预存 `remoteEventClients` 推送、多客户端 `next` 聚合、断连取消与 `$events/result` 回传单测）
- **非目标**：不转发远端 `emit` 类全局事件（防止污染本机全局设置/账号/插件/会话列表），不修改完整 Remote 模式行为。
- **验收标准**：
  1. 远端主机发出的 `user-questions/request`（及 `approval/request`）`waterfall` 帧能实时送达本机浏览器（含路由器安装前已建立的 `$events` 连接与安装后新建的 `$events` 连接）。
  2. 远端 `ready` / `emit` 帧绝不转发至本机浏览器，不污染本机全局状态。
  3. 用户在本机提问面板提交答案或取消时，`$events/result` 自动将 `clientId` 重写为远端 `remoteClientId` 并转发至对应远端主机；本地 `$events/result` 原样透传。
  4. 多标签页场景下，未打开该远端会话的标签页返回 `outcome: { kind: 'next' }` 时不提前终结远端等待，仅在所有本机客户端均返回 `next` 时才向远端透传 `next`。
  5. 远端主机断开或 `unbindHost` 时，自动中止远端 `$events` 订阅并向本机补发未决 `eventId` 的 `cancel` 帧。

## 3. 根因分析

通过核查 DSH 宿主源码（`dsh-client-ui-user-questions`、`dsh-api-remotes`、`dsh-api-gateway`）确认：

1. DSH 原生提问面板通过 `ctx.remote.$on('user-questions/request', ...)`（与审批 `approval/request` 相同机制）接收宿主推送的 **Typert waterfall 事件**。
2. 该事件流走独立的持久线流 `openWireStream('$events', { args: {} })`，其载荷不含 `sessionId`；客户端作答后调用 `dispatchRpc('$events/result', { args: { clientId, eventId, outcome } })`。
3. 本机使用会话级路由 `SessionScopedTypertRouter` 时，浏览器的 `$events` 仅连向本机宿主，从未订阅已连接远端主机的 `$events` 流，因此远端 `user-questions/request` 从未到达本机浏览器，原生提问面板不会弹出。

## 4. 设计方案

- 在 `SessionScopedTypertRouter` 新增 `attachHostEvents(hostId)`：
  1. 对已连接远端主机的 `liveGateway.open('$events', { args: {} }, signal)` 建立幂等的后台订阅，记录远端 `ready` 帧中的 `remoteClientId`。
  2. 仅转发 `type === 'waterfall'`（并自动 `bindSession(hostId, frame.agentId)` 以确保后续 `userQuestions/attachWait`、`userQuestions/answer` 走远端）及已转发 `eventId` 对应的 `type === 'cancel'` 帧；丢弃远端 `ready` / `emit` 帧。
  3. 双路送达本机浏览器：
     - 对通过 `wrappedOpen('$events', ...)` 新建立的流，经由多路复用队列推送（并记录 `wrappedLocalClientIds`）；
     - 对在 `router.install(gateway)` 之前已建立的既有本机 owner 连接，通过 `gateway.remoteEventClients` 中未在 `wrappedLocalClientIds` 内的活跃 `client.queue.push(frame)` 直接推送，无需刷新浏览器即可立即生效。
  4. 在 `wrappedDispatch` 中拦截 `endpoint === '$events/result'`：若 `args.eventId` 命中远端路由表，则按多客户端 `next` 聚合规则处理，并将 `args.clientId` 改写为 `remoteClientId` 后转发至对应远端 `liveGateway.dispatch`。

## 5. 执行与验证证据

- **变更文件**：
  - `src/ds-remote-router.ts`：新增 `attachHostEvents(hostId)` 桥接远端 `$events` 流中的 `waterfall`（含 `user-questions/request` 与 `approval/request`）及 `cancel` 帧，过滤远端 `ready` / `emit` 帧；支持 `wrappedOpen('$events')` 多路复用与 `gateway.remoteEventClients` 既有 owner 连接双路送达；在 `wrappedDispatch('$events/result')` 中实现多客户端 `next` 聚合与 `clientId` 重写转发；`unbindHost` 自动清理并补发 `cancel`。
  - `src/ds-remote-bridge.ts`：在 `connectHost`、`bindSession`、`createSession` 挂载路由器后调用 `router.attachHostEvents(hostId)`。
  - `test/ds-remote-router.test.mjs`：新增 2 组核心回归测试。
- **Red 证据**：
  - `node --test test/ds-remote-router.test.mjs` → 2/5 失败（`TypeError: router.attachHostEvents is not a function`）。
- **Green 与全量回归证据**：
  - `npm run typecheck` → exit 0。
  - `npm run build` → exit 0。
  - `node --test test/ds-remote-router.test.mjs test/ds-remote-bridge.test.mjs` → 全部通过。
  - `npm test` → 654 tests，650 pass，0 fail，4 skipped。

## 6. 结果与后续

- **完成情况**：已完成定位、修复、单测与构建。
- **注意事项**：本次改动涉及宿主侧 `src/ds-remote-router.ts` 与 `src/ds-remote-bridge.ts`（`lib/`），需要在 DSH 中重载 `dsh-worktree-groups` 插件（或重启 DSH）使宿主新路由生效。
