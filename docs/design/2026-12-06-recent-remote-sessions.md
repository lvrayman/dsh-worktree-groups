# 技术设计：远程会话纳入「最近」分区并展示网络图标

- **日期**：2026-12-06
- **状态**：已定稿，进入实现
- **需求依据**：[2026-12-06 远程会话纳入「最近」Grill 记录](../worklog/2026-12-06-recent-remote-sessions-grill.md)、[CONTEXT.md](../../CONTEXT.md)

## 1. 目标与架构总览

将已连接的 `ds-harness-remote` 远程主机分区（`Remote-<HostName>`）中的可见顶层会话合并入侧栏底部 **Recent Section（最近）**，并为「最近」中的全部 **Remote Session（远程会话）**（`ds-harness-remote` 与 `dsh-ssh-remote`）在状态点与标题之间渲染独立 12×12 无白底线性地球图标。

数据流保持单向与纯函数分层，零重复业务实现：

```text
DsRemoteSections (runtimeByHost, wsSessions, activeRemoteHostId, activeSession)
   │  collectRemoteRecentSessions() [纯函数, src/ds-remote-model.ts]
   ▼
onRecentSessionsChange(DsRemoteRecentSnapshot) ──▶ SidebarBrowserInner state
   │                                                  │
   │  recentActionsRef (openSession / openSessionMenu) │ treeInput.remoteRecentSessions
   │                                                  ▼
   │                                          buildRows() / emitRecentSection() [纯函数, src/tree-model.ts]
   │                                                  │  产出带 remoteOrigin 的 Recent session RenderRow
   │                                                  ▼
   └──────────────────────────────────────────▶ SessionRowViewInner [src/sidebar.tsx]
                                                  ├─ [StatusDot] [renderRemoteSessionIcon()] [label]
                                                  ├─ title 带远程主机/工作区来源
                                                  └─ click / right-click 委托给 remoteRecentActionsRef
```

## 2. 接口与数据结构变更

### 2.1 `src/remote-badge.tsx`

新增导出函数 `renderRemoteSessionIcon(): ReactNode`：
- 渲染独立行内 12×12 线性地球 SVG（`data-remote-session-icon="true"`，`aria-hidden="true"`）；
- 与 `renderRemoteGlobeBadge()` 共用同一套地球几何（外圆 `r=4.5`、经线椭圆 `rx=2.1 ry=4.5`、纬线 `x1=1.6..10.4 y=6`，`stroke="currentColor"`，`strokeWidth=0.9`）；
- **无**白底圆遮罩，外圆 `fill="none"`，容器 `span` 宽/高 12px、`flex: 'none'`、颜色取 `var(--dsw-alias-label-tertiary, var(--dsw-alias-label-dimmed))`。

### 2.2 `src/tree-model.ts`

1. 新增 `RecentRemoteSessionInput`（挂在 `SidebarModelInput.remoteRecentSessions?: readonly RecentRemoteSessionInput[]`）：
   - 字段：`hostId`、`hostName`、`backend`、`workspaceId`、`workspaceTitle`、`workspacePath`、`sessionId`、`title`、`updatedAt?`、`lastActivityAt?`、`running`、`completed`、`blank`、`pendingInteraction?`、`subagentCount`、`isCurrent`、`pinned?`。
2. `RenderRow`（`kind: 'session'`）新增可选字段 `remoteOrigin`（**仅在 `parentKind === 'recent'` 且为远程会话时设置**，树/搜索行永不设置）：
   - SSH：`{ kind: 'ssh'; hostLabel: string; workspaceTitle: string }`
   - DS Remote：`{ kind: 'ds-remote'; hostId: string; hostName: string; backend: string; workspaceId: string; workspaceTitle: string; workspacePath: string; pinned?: boolean }`
3. `emitRecentSection` 合并逻辑：
   - 扫描 `activeProjectsOf(input)` 时记录每个容器是否来自 `project.remote !== undefined`；若是，则为该会话附带 `remoteOrigin: { kind: 'ssh', hostLabel: project.remote.hostLabel, workspaceTitle: project.title }`。
   - 收集 `input.remoteRecentSessions ?? []`，使用独立命名空间键 `dsr:${hostId}:${backend}:${normalizeSessionId(sessionId)}` 去重（与本地键 `local:${normalizeSessionId(sessionId)}` 完全隔离，跨主机同 ID 互不覆盖）；渲染行 `key` 为 `rs:dsr:${hostId}:${backend}:${sessionId}`。
   - 排序键：本地与远程统一按 `recentActivityOfOrNegInf`（`max(finite updatedAt, finite lastActivityAt)`，两者皆缺失或非有限时为 `-Infinity`）降序；同值按 `sessionId` 升序，再按去重键升序确定性 tiebreak。
   - 当合并后总数为 0 时返回 `[]`；只要本地或远程任一非空，即产出 `kind: 'recent'` 分区头，并共用同一套 `truncateByLevel`（5 / +5k 渐进式展开）。
   - 忽略 `pinned` 与手动顺序。

### 2.3 `src/ds-remote-model.ts`

1. `RemoteSessionItem` 补充可选 `readonly lastActivityAt?: number`。
2. 新增纯函数 `collectRemoteRecentSessions(input: CollectRemoteRecentInput): RecentRemoteSessionInput[]`：
   - `fullRemoteMode === true` 时返回 `[]`；
   - 仅遍历 `phase === 'connected'` 的固定主机（与 `collapsed` 无关）；
   - `tier1` / `tier2`（含 `projects`）：从 `projects`（`worktrees[].sessions` / `flatSessions` / `history`）及 `ungrouped` 收集 Harness 会话；
   - `flat` 降级或非 Harness 后端：按 `includeNonHarness` 过滤 `workspaces` 后，仅读取 `wsSessions[`${hostId}|${backend}:${workspaceId}`]` 中已加载的会话，不触发额外拉取；
   - 统一过滤：排除 `origin === 'subagent'`、排除 `archivedSessionIds`（兼容 `session-` 前缀）、`blank === true` 仅保留当前选中项；
   - 运行态与子代理数复用 `remoteSessionRunning` + `remoteSessionProjection`；
   - 当前选中判定按 `(hostId, backend, sessionId)` 精确匹配原生远端会话或内置 `Remote Session View` 会话；
   - 同一 `(hostId, backend, bareSessionId)` 去重时保留更晚的活动记录。
3. 新增纯函数 `remoteRecentSnapshotsEqual(a, b)` 供 `DsRemoteSections` 做结构去重，避免无关重渲染触发父组件状态更新循环。

### 2.4 `src/row-memo.ts`

`shallowEqualRecord` 对 `remoteOrigin`（嵌套普通对象）做浅比较，避免每次重算 `RenderRow` 新建 `remoteOrigin` 对象引用导致远程 Recent 行失去 React.memo 收益。

### 2.5 `src/ds-remote-section.tsx` 与 `src/sidebar.tsx`

- `DsRemoteSectionsProps` 新增：
  - `onRecentSessionsChange?: (snapshot: DsRemoteRecentSnapshot) => void`
  - `recentActionsRef?: { current: DsRemoteRecentActions | null }`
  - `activeSessionIsLocal?: boolean`（当用户切换回本地会话且本地树持有该 `sessionId` 时，避免同 ID 远程会话被 `findRemoteHostForSession` 误判为当前选中）
- `MenuAnchor.trigger` 调整为可选（`trigger?: HTMLElement`），`closeMenu` 改为 `menu?.anchor.trigger?.focus?.()`，支持从「最近」行右键触发远程菜单。
- `SidebarBrowserInner`：
  - 维护 `remoteRecent` 状态与 `remoteRecentActionsRef`；
  - 将 `remoteRecent.sessions` 传入 `treeInput.remoteRecentSessions`；
  - 当 `remoteRecent.activeRemoteHostId !== undefined || remoteRecent.hasInlineActiveSession` 时，向本地 `treeInput` 隐藏 `currentSessionId`（防止远程与本地同 ID 双重高亮）；
  - `SessionRowViewInner` 在 `row.remoteOrigin !== undefined` 时于 `StatusDot` 后、`label` 前插入 `renderRemoteSessionIcon()`，并拼接来源 tooltip（`${label} — ${hostName} / ${workspaceTitle}`，无工作区名时省略 ` / ...`）；
  - `ds-remote` Recent 行的 `onOpen` 与 `onMenu` 委托给 `remoteRecentActionsRef.current`（右键先关闭本地菜单，再唤起远程菜单；空白行继续不拦截右键）；不增加行尾悬停 `...` 按钮，拖拽继续禁用。

## 3. 测试设计（验收标准 → 公共边界测试）

| 验收标准 | 测试文件 | 覆盖场景 |
| --- | --- | --- |
| AC1 & AC2 & AC3（远端收集、连接态、过滤、多后端） | `test/ds-remote-model.test.mjs` | 已连接/折叠收集、断开/错误/fullRemoteMode 排除、archived/subagent/blank 过滤、子代理运行态聚合、`includeNonHarness` 与已加载 `wsSessions` 门控、跨主机/同主机去重、原生与内置视图 `isCurrent` 精确匹配、`remoteRecentSnapshotsEqual` |
| AC1 & AC2 & AC3 & AC5（混排、排序、渐进展开、SSH 标记、碰撞隔离） | `test/tree-model.test.mjs` & `test/row-memo.test.mjs` | 本地+SSH+DS Remote 严格按 `max(updatedAt, lastActivityAt)` 降序混排、缺失时间戳排末尾、忽略 pin、共用 5/+5k 渐进展开、本地 0 会话仅远程时仍渲染 Recent、跨主机与本地同 ID 不覆盖、非 Recent 行不带 `remoteOrigin`、memo 浅比较 `remoteOrigin` |
| AC4（独立无白底 12×12 线性地球图标） | `test/remote-ui.test.mjs` | `renderRemoteSessionIcon` 矢量结构（无白底圆、`fill="none"`、`currentColor`、`data-remote-session-icon="true"`、`aria-hidden="true"`）；`SessionRowView` 在 Recent 远程行（SSH 与 DS Remote）于 dot 与 label 间渲染图标及来源 tooltip；本地 Recent 行与树内远程行不渲染图标 |
| AC1 & AC2 & AC5（组件桥接、点击与右键菜单） | `test/ds-remote-section.test.mjs` | `DsRemoteSections` 经 `onRecentSessionsChange` 上报快照、断开/unpin 后清空上报、无冗余重复回调；经 `recentActionsRef` 点击打开原生/内置远端会话及唤起完整远程会话右键菜单 |
