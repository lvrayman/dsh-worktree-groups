# 技术设计：固定远程分区的菜单与交互对齐

- 日期：2026-12-05
- 状态：已实现，重启后完成 Tier 1 实机复验，T-40 通过放行（0 Blocker / 0 Important）。
- 关联文档：[工作记录](../worklog/2026-12-05-remote-context-menu-and-ux-parity.md) · [接口契约](../INTERFACES.md#fixed-remote-api) · [既有侧栏需求](../PRD.md)

## 目录

- [背景与验收范围](#scope)
- [远端操作与数据边界](#remote-operations)
- [菜单、弹窗与反馈](#menus)
- [状态水合、持久化与会话排序](#state)
- [错误处理与版本兼容](#compatibility)
  - [客户端路由发现三态](#route-discovery)
- [测试设计与验收映射](#verification)

<a id="scope"></a>

## 1. 背景与验收范围

修复前，从 v0.3.0（`9e43d65`）起，`DsRemoteSections` 单独渲染固定 `Remote-<主机名>` 分区。T-01～T-03 提供的证据确认，本地和完整 Remote 模式的共享树菜单可用，固定 Remote-MBP m3pro 的 AnyWork 缺少右键入口。固定分区的容器及会话行缺少右键和键盘入口，容器只条件显示 `+`，缺少 `…`。主机头有 `…`，缺少右键。

修复前，桥接层裸取 `remote.client?.rpc`，导致 `RemoteClientCore.prototype.rpc` 丢失 `this` 并静默退到 Tier 2。宿主 RC.5 的 `session/fork` 返回 `{ sessionId }`，当时只识别字符串的原生路由漏绑了分叉会话。

验收覆盖固定分区的行菜单、作用域、多主机、写操作反馈、重载状态与旧宿主降级。固定分区复制远端路径。Finder 打开、拖拽排序、独立归档浏览界面和扩展 Codex/ACP 后端管理均在本期范围之外。既有布局和打开远端会话的背景见 [固定远程分区实现记录](../worklog/2026-12-04-ds-harness-remote-section-impl.md)。

<a id="remote-operations"></a>

## 2. 远端操作与数据边界

接口全名、请求体、响应和失败标志以 [固定远程分区 HTTP 与宿主路由契约](../INTERFACES.md#fixed-remote-api) 为准。下表中的短路径前缀均为 `/dsh-worktree-groups/ds-remote`。

| 能力 | 公开操作 | 所用远端连接 |
| --- | --- | --- |
| 发现、水合 | `GET /hosts` 顶层 `supportedRoutes: string[]` 列出 11 个新增动作和既有 `session/create` 的完整路径。`hosts[]` 带目录态 `online`，`states[hostId]` 带 `phase` 和可选 `treeMode` | 两处共享 `connected`、`tier`、可选 `bridgeCapabilities.{remoteGateway,pluginRoute}`、`actions`、`archivedProjects`、`pinnedSessionIds` 的摘要类型 |
| 连接和刷新 | `POST /connect` 合并同主机在途请求，在新请求入口同步递增代际，存活持久连接成功时返回 `connectionGen` | 复用或建立该主机的后台连接 |
| 断开 | `POST /disconnect` 可选 `expectedConnectionGen?: number`（正安全整数）只用于过期重连补偿。目标连接或代际不匹配返回 `{ ok: true, ignoredStale: true }`，用户手动断开省略字段并无条件执行 | 显式断开和意外断线进入 `error` 时都省略过期 `pinnedSessionIds` |
| 注册工作区重命名 | `POST /workspace/rename` | 目标网关 `workspace/rename` |
| 工作空间归档、放出 | `POST /workspace/archive`、`/workspace/unarchive` | Tier 1 插件 `tree`，归档用 `archiveProjectKey`，放出用 `unarchiveProjectKey` 或 `unarchivePath` |
| 分支、新建与移除 | `POST /worktree/branches`、`/worktree/create`、`/worktree/remove` | Tier 1 对应 `worktree-*` 插件端点，保留 `worktreePath`、部分成功提示和 `needsForce` |
| Harness 会话置顶、重命名、分叉 | `POST /session/pin`、`/session/rename`、`/session/fork` | 目标网关 `workspace/pinSession` / `workspace/unpinSession`、`session/rename`、`session/fork` |
| Harness 会话归档、撤销 | `POST /session/archive`、`/session/unarchive` | 目标网关 `workspace/archiveSession` / `workspace/unarchiveSession`，活动归档透出 `sessionActive` |
| 显式绑定 Harness 会话 | `POST /session/bind` 返回 `{ ok, nativeRouting, routerReady?, hasLiveGateway?, code?, message? }` | 校验归属、归档状态及原生传输配对 |
| 新建会话 | `POST /session/create` 支持 `reuseBlank`（默认 true）、`currentSessionId`。Harness 成功返回 `{ ok: true, sessionId, nativeRouting, reusedBlank, bindingError? }` | Harness 走存活持久网关，ACP 按独立 `acpSessionCreate` 能力走会话工具并保留其回执 |

### 主机隔离与能力判定

1. 客户端从行记录捕获 `hostId`、`backend` 和行对应的远端 ID 或路径。弹窗、菜单、请求、反馈和刷新沿用这个目标，切换活动会话或完整 Remote 模式不会改写它。
2. 统一桥接辅助入口按照这个 `hostId` 查找已有 `liveRemote` / `liveGateway`，Tier 1 调用保留 `remote.client.rpc(...)` 接收者。连接不可用、跨主机标识无效或能力不足时由端点返回失败。远端原生 RPC 与插件写入只在目标主机执行。读取缺少 Tier 1 插件时可以通过该主机网关重建 Tier 2 树。
3. `actions` 提供 13 项布尔能力。Tier 1 管理 `workspaceArchive`、`workspaceUnarchive`、`worktreeBranches`、`worktreeCreate`、`worktreeRemove`。Harness 网关管理 `workspaceRename`、`sessionPin`、`sessionRename`、`sessionFork`、`sessionArchive`、`sessionUnarchive`、`sessionCreate`。`acpSessionCreate` 独立取决于远程会话工具。完整 worktree 新建同时要求分支查询和创建能力。
4. `session/bind` 校验目标主机拥有该未归档会话。异步目录查询后复查连接与归档。带 `workspaceId` 时要求目标主机已注册该工作区。`nativeRouting: true` 需要本地模式、本机 `openWireStream`、远端 `open`，以及双方 `dispatchRpc` / `dispatch` 配对，或本机无 `dispatchRpc` 时双方 `invoke` 配对。绑定登记成功且传输能力不齐时可返回 `ok: true, nativeRouting: false`，原生打开须等到可用。
5. Harness 创建和 HTTP fork 在收到有效 `sessionId` 后立即登记目标主机回执，树刷新后复查冲突和传输能力。绑定失败仍返回 `{ ok: true, sessionId, nativeRouting: false, bindingError }`，创建还返回 `reusedBlank`。客户端保留该会话并在发起分区提示，可随后显式绑定打开。原生 Typert fork 识别字符串和对象回执，并保留宿主返回值原形。原生路由只接受显式绑定或已登记回执，树或目录本身不自动认领。`$events/waterfall` 与 `session/control` 只向本机客户端转发当前连接上归属明确、无冲突的会话帧，`session/control` 的远端 baseline 会被过滤。冲突回执在路由器进程内保留，断线时保留归属墓碑以防回落到本机。
6. 空白复用候选来自同一主机的同一已注册工作区，必须为空白、未运行且未归档。`currentSessionId` 命中时优先复用，否则选更新时间最新的候选。旧目录项无 `workspaceId` 时按该工作区的注册路径匹配 `cwd`。候选交给目标网关校验，按实际返回 ID 判定复用并去重。省略候选或显式传入 `reuseBlank: false` 时常规创建。

<a id="menus"></a>

## 3. 菜单、弹窗与反馈

固定远程分区的项目、普通工作区、平铺工作区及未分组文件夹统一叠加共享侧栏的 12×12 地球角标：右下偏移 2px，白色底色及隔离衬底，外圆和经纬线继承图标颜色；展开、折叠和搜索时保留。worktree 分支与历史桶不加角标，本地项目保持原样。详见[工作记录](../worklog/2026-12-05-remote-workspace-folder-network-icon.md)。

菜单使用宿主 `P.Menu`，参数为 `portal: true, anchor: null, anchorPoint: { x, y }`。右键锚在指针处。键盘发出的 `contextmenu` 若坐标为 `(0, 0)`，回退到行边界。`…` 锚在按钮边界，焦点行收到 `ContextMenu` / `Shift+F10` 时锚在行边界。处理成功后阻止浏览器菜单及重复冒泡。打开固定分区菜单时关闭共享侧栏 `MenuLayer` 与宿主 `contextMenus`，从这些入口打开菜单时也关闭固定分区菜单。支持 Escape 退出与回到触发行，两处 `DsRemoteSections` 挂载均接同一套行为。`+` 直接启动新建，`…` 可在悬浮及键盘焦点时操作。

### 菜单能力矩阵

| 行类型 | 入口 | 菜单项与条件 |
| --- | --- | --- |
| 主机标题 | 右键、`…`、菜单键 | 连接或断开。已连接可刷新工作区。显示或隐藏 Codex/ACP 工作区、进入完整远程模式、移除此远程分区按既有主机操作条件提供。 |
| Git 项目 | 右键、悬浮 `…`、菜单键 | 复制路径、新建 worktree…（Tier 1 分支查询及创建可用）、重命名工作区（主工作区或唯一工作区已注册且具备 `workspaceRename` 能力）、归档工作空间（Tier 1 持久归档可用）。 |
| Worktree | 右键、悬浮 `+` / `…`、菜单键 | 新建会话、复制路径。重命名工作区要求已注册 `workspaceId`。移除 worktree 要求 Tier 1 可用、非主 worktree 且已注册。可用时沿用未注册 worktree 先远端懒注册再新建会话。 |
| Harness 普通工作区（如 AnyWork） | 右键、悬浮 `+` / `…`、菜单键 | 新建会话、复制路径、重命名工作区（已注册）、归档工作空间（Tier 1 持久归档可用）。 |
| ACP 普通工作区 | 右键、悬浮 `+` / `…`、菜单键 | 新建会话、复制路径。 |
| Codex 普通工作区 | 右键、悬浮 `…`、菜单键 | 复制路径。 |
| Harness 会话 | 右键、`ContextMenu` / `Shift+F10` | 置顶会话或取消置顶、重命名、分叉会话、复制 Session ID、归档会话。活动会话要求二次确认，归档成功后可撤销。 |
| 非 Harness 会话 | 右键、`ContextMenu` / `Shift+F10` | 复制 Session ID。 |

菜单复制项只在对应路径或 ID 存在时显示。会话管理通过固定分区端点，宿主原生 `contextMenus` 只参与关闭协调。工作空间归档使用项目键，虚拟历史桶属于导航容器。明确识别为旧服务端时，Git 项目及 Harness 行菜单提供重启提示项。选择后复查，仍确认旧版时在该分区显示可关闭提示条。

### 共用弹窗与反馈

- 本地和固定远程共用 `RenameDialog`、`CreateWorktreeDialog`、`RemoveWorktreeDialog`，由 `sidebar-dialogs.tsx` 导出。复用已有视觉、表单验证及关闭行为，回调封装各自执行边界。远端 IDEA 风格 worktree 弹窗沿用分支列表、手动目标路径和预览，隐藏本机目录选择器。
- 移除 worktree 初次提交默认不带 `force: true`。`needsForce` 触发原弹窗的强制移除确认。活动会话归档初次提交默认不带 `stopActivity: true`。`sessionActive` 使用共用 `ConfirmActionDialog` 询问是否停止活动并归档。用户取消时保留原状态，确认时携带明确标志再次提交同一目标。
- 对当前分区呈现可关闭的错误提示。归档会话或工作空间成功后显示含「撤销」的提示条。撤销沿用 `hostId` 和 `sessionId` 或 `projectKey`，分别调用 `/session/unarchive` 或 `/workspace/unarchive`。成功写入后静默刷新该主机，保留现有树和连接显示。归档或移除只有实际成功后才收敛 UI。
- `zh-CN` / `en-US` 词条覆盖固定远程的菜单、对话框、按钮、辅助技术标签、提示及错误。中文会话菜单按本地宿主文案逐字对齐为「置顶会话」（已置顶时为「取消置顶」）、「重命名」、「分叉会话」、「复制 Session ID」和「归档会话」。[词条实现](../../src/locales.ts) · [菜单模型](../../src/ds-remote-model.ts)

<a id="state"></a>

## 4. 状态水合、持久化与会话排序

`GET /hosts` 提供服务端实际连接和能力摘要，连接/刷新载荷提供归组树。视图从 `ProjectNode`、`WorktreeNode`、`SessionRow` 和既有虚拟后端工作区投影菜单。统一的行标识按 `hostId → backend → nodeKey` 定位，其中 `backend` 为 `harness`、`codex` 或 `acp`，`nodeKey` 使用稳定行键，项目键、路径或已注册 ID 应与行类型一起确定身份。标题更名后沿用原节点身份。

### 本地持久化

`dsh-worktree-groups:ds-remote-hosts:v1` 保存固定主机列表，每项含 `hostId`、`name`、可选 `platform`、`collapsed`、`includeNonHarness`。`dsh-worktree-groups:ds-remote-ui:v1` 保存以下 UI 状态。两个键都在修改前读取共享存储当前值，分别合并本次变更并写回，通过 `storage` 事件同步。主机级字段与后端/节点级字段分开写入。省略字段使用既有 UI 默认值。

```ts
interface RemoteUiState {
  version: 1
  hosts: Record<string, {
    connectionIntent?: 'connect' | 'disconnect'
    collapsed?: boolean
    backends?: Partial<Record<'harness' | 'codex' | 'acp', {
      nodes: Record<string, {
        collapsed?: boolean
        expandLevel?: number
      }>
    }>>
  }>
}
```

- `expandLevel` 为非负安全整数，`0` 表示初始页，现有渐进规则按节点继续累加。搜索产生的临时展开无需持久化。主机目录元数据、平台在线状态、服务端能力、会话状态与写入结果均来自对应的远端或宿主快照。
- 页面挂载时加载设置和 `GET /hosts`，先用服务端连接摘要水合已连接主机并复用其后台连接。尚未连接、目录显示在线且未显式断开的固定主机会尝试自动恢复。显式断开持久化 `disconnect` 并取消在途恢复。跨标签通过每主机的断开和重连代际标记协调，重连成功后才清除共享断开意图。需要补偿迟到的重连时，用连接回执的代际做条件断开，保护更新的连接。
- 同台主机的刷新复用在途或持久连接，刷新失败且持久连接仍在时保留连接态。坏 JSON、未知版本或无效分页层级使用默认值，存储不可访问时仍可使用当前标签的内存状态。

### 可见会话与状态字段

- 点击或打开已有远程会话仅选中查看，不更新 `updatedAt`，也不自动置顶。
- 按目标主机 `pinnedSessionIds` 或明确的会话置顶状态投影置顶图标。同一列表在过滤后、分页前比较置顶、运行、`updatedAt` 降序，完全相同保留既有输入顺序。对缺少时间的旧快照按最低更新时间处理。
- 远端 `running` 或运行态 `status` 驱动运行标记，`pendingInteraction` 驱动待确认标记。后台完成态只取远端明确提供的完成状态，如 `completed`，由忙变闲本身不足以推断完成。子代理胶囊只展示正数，优先使用远端 `runningSubagents`，缺省时按同主机可核实的运行中子代理聚合。`SessionRow.origin?: string` 保留来源。只把 `origin === 'subagent'` 视作子代理，过滤其独立行并用于聚合子代理数，普通 fork 即使带 `parentSessionId` 也照常显示。
- `TreePayload.pinnedSessionIds?: string[]` 和连接快照支持置顶 ID。旧 Tier 1 `/tree` 缺该字段时可读同主机的 `workspace/follow`。无来源的完成、置顶和子代理数据按未知处理，避免虚构状态或串用本地会话数据。

<a id="compatibility"></a>

## 5. 错误处理与版本兼容

| 场景 | 行为 |
| --- | --- |
| 目标主机离线、断开或操作能力缺失 | 菜单按能力隐藏或停用。已打开过期操作由服务端拒绝，对应分区显示可关闭错误。 |
| 远端插件缺失、目标仅 Tier 2 | 继续只读树和已支持的远端原生操作。持久工作空间归档和 Tier 1 worktree 写项按能力门控。 |
| 客户端已热更，当前宿主新路径未注册而返回 404 | 对应分区提示重启 DSH 以加载新服务端接口。已有发现、连接、读取和打开链路继续工作。按缺失端点处理，不把普通业务失败报为版本错配。 |
| `GET /hosts` 或 Tier 1 / Tier 2 快照缺少新增字段 | 沿用原有发现、连接和树加载。缺少 `actions` 时保留可用的 Harness 和 ACP 新建入口。路由状态为 `known` 时，还要检查 `/session/create` 是否获通告。 |
| 写操作中断、超时或 Tier 1 HTTP 5xx（含带 JSON 体） | HTTP 200 `{ ok: false, error, uncertainOutcome: true }`。客户端刷新目标主机核实并呈现错误，禁止重发。明确业务拒绝或只读分支查询超时不标记 `uncertainOutcome`。若 HTTP 回执本身丢失，客户端尝试从刷新后的快照核实。 |
| 原生绑定失败 | 显示错误并允许刷新后重新绑定。只有确认 `nativeRouting: true` 才调用 Harness 原生打开。已有的非 Harness 内置查看入口继续沿用。 |
| Worktree 已创建但未完成工作区注册 | 按创建成功处理，显示 `workspaceWarning`，基于 `worktreePath` 刷新相应分区。 |

<a id="route-discovery"></a>

### 客户端路由发现三态

重启后的宿主已通告完整 12 条路径，远端 Tier 1 已报告 13 项可用动作。此前客户端在尚未采纳 `supportedRoutes` 时按旧宿主渲染，并漏采 `ok: false` 或跨标签读取中携带的有效通告。修复范围为客户端。[T-29 诊断和后续验收](../worklog/2026-12-05-remote-context-menu-and-ux-parity.md#post-restart-verification)

| 状态 | 判据与可见行为 |
| --- | --- |
| `unknown` | 初始未确认。请求失败、通告格式无效或仅有片段信息不足以判定旧版，既有判定也不会仅因此被覆盖。菜单按当前主机能力呈现，可在取得已连接的 `actions` 证据后后台探测路由。 |
| `legacy` | 从 `ok: true` 且主机数组有效的发现响应确认 `supportedRoutes` 缺失，同时当前没有已确认的路由集合，也没有已连接主机带 `actions` 的证据。Git 项目及 Harness 行菜单提供重启提示项。后续看到已连接主机带 `actions` 时回到 `unknown` 等待探测，取得有效通告时进入 `known`。 |
| `known` | 收到合法的 `supportedRoutes` 数组，包括目录响应为 `ok: false` 时的有效通告。数组中每项须为去除外围空白后以 `/` 开头的非空字符串，采纳为去重集合。菜单按已通告路径和目标主机能力共同门控，不显示旧版重启提示项。 |

- 挂载水合、主机选择器、跨标签连接跟随、后台探测和重启复查都调用 `readHosts`，统一校验并采纳发现结果。`isDiscoveredHost` 过滤非对象和无效字段，要求 `hostId` 为非空字符串、`name` 为字符串，且 `platform` 如存在须为字符串。
- `readHosts` 为请求分配递增序号，并在组件挂载及调用仍有效时应用结果。有效路由集合独立记录最近应用的序号。较旧的合法通告无法覆盖较新的合法通告，较新的无通告或无效通告也无法挡住仍可应用的合法通告。
- 点击重启提示项会再次读取 `/hosts`。仍确认 `legacy` 才显示可关闭提示条，旧版提示条只在 `legacy` 时可见。若已取得有效路由通告，优先采纳目标主机的连接能力。该主机仍处于连接态且返回与当前缓存均缺 `actions` 时，自动静默刷新。动作请求若实际返回 HTTP 404，仍按端点未加载处理。[客户端实现](../../src/ds-remote-section.tsx)

<a id="verification"></a>

## 6. 测试设计与验收映射

优先复用现有路由注册、远端桥接管理器、原生网关路由、远端模型与客户端交互边界。双主机夹具使用相同对象 ID / 路径并分别记录外部远端调用；断言请求只到一个目标且本机调用数为零。Tier 1 夹具让 `rpc` 依赖自身接收者，以结果确认实现没有静默降级。以公开路由请求和调用方可见结果作断言，避免锁定内部调用次序。若确需新增专用测试边界，按仓库规范先确认。

| 验收行为 | 公共边界与用例 |
| --- | --- |
| 目标隔离、连接水合、Tier 1 恢复 | 固定分区 `GET /hosts`、连接/刷新和已注册 POST 端点。两台主机同 ID/路径、未知或断开主机、已连接刷新、RPC 接收者、远端插件不支持回到只读 Tier 2。 |
| 工作区及 worktree 操作 | HTTP 与远端插件/网关边界。校验目标字段，核实归档持久化及放出后树，`needsForce` 未确认不强制，创建部分成功返回路径与警告。Tier 1 专属动作在能力缺失时拒绝写入。 |
| Harness 会话管理 | HTTP 与原生 Typert 网关路由。置顶两向、改名、fork 两种形状及后续路由到目标主机、活动归档确认与撤销、候选复用及显式关闭、候选跨主机/工作区/已归档反例。绑定失败时不调用原生打开。 |
| 菜单入口与共享弹窗 | 实际侧栏公开交互或既有 UI 接线边界。各行按矩阵断言，验证鼠标、菜单键、Escape、Portal 互斥、不能调用本机路径选择。以同一操作的弹窗、反馈为观察结果。 |
| 状态与重载 | 已有远端模型导出及 UI 重载。两主机同键、三后端隔离、展开层级、实际连接与显式断开/恢复意图、损坏存储。验证置顶 > 运行 > 时间、分页次序、明确完成与子代理计数。 |
| 降级与本地回归 | 公开 UI 和 HTTP。模拟缺少扩展字段、旧宿主的新端点 404 与普通业务失败。验证反馈可关闭、旧链路可用，以及共享本地和完整 Remote 模式继续可用。 |
| 路由发现与会话文案 | 客户端公开交互。覆盖待确认与已确认旧版、`ok: false` 携带通告、跨标签水合、发现响应乱序、升级后缺 `actions` 时静默刷新、无效路径和主机字段，以及中文会话菜单逐字对齐。 |

TDD 按公开边界逐项执行 Red → Green。T-28 为重启前审查。重启后全量 `npm test` 共 794 项（790 通过、0 失败、4 跳过），T-40 正式**通过放行（0 Blocker / 0 Important）**。[前期验证](../worklog/2026-12-05-remote-context-menu-and-ux-parity.md#verification) · [最终命令及审查记录](../worklog/2026-12-05-remote-context-menu-and-ux-parity.md#post-restart-verification)

重启后，T-32 与 T-36 均在 DSH Desktop（`127.0.0.1:62705`）经 HMR 完成 Tier 1 实机验收，无需 ⌘R。覆盖 AnyWork、Git 项目和主 worktree 的右键与 `…` 菜单、共享重命名弹窗、Tier 1 远端分支与路径预览、会话菜单逐字对齐及置顶与取消置顶写入。取消后排序、图钉和标记恢复，独立读取 `GET /hosts` 确认撤销。复验同时覆盖本地四类行菜单和双向菜单互斥。[CUA 实机验收明细](../worklog/2026-12-05-remote-context-menu-and-ux-parity.md#post-restart-verification)
