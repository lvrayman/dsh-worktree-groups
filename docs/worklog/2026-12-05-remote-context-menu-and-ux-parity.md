# 工作记录：固定远程分区菜单与交互对齐

## 1. 基本信息

- **日期**：2026-12-05
- **主题**：为固定 `Remote-<主机名>` 分区恢复菜单操作并对齐本地侧栏体验。
- **状态**：已完成。重启后的修复已通过 T-40 终审。

- [前期实现与验收](#verification)
- [重启后诊断、修复与放行](#post-restart-verification)

## 2. 目标与范围

- **需求来源**：T-01、T-02、T-03 核实的复现与缺陷，及主代理确认的菜单、远端操作和交互方案。既有侧栏需求与远程分区实现见 [PRD](../PRD.md) 和 [固定远程分区实现记录](2026-12-04-ds-harness-remote-section-impl.md)。
- **验收标准**：按行类型、远端主机和能力提供菜单与快捷操作。页面刷新后恢复连接意图、展开和分页，准确呈现远端会话状态。写操作、确认、撤销及旧宿主降级均有可验证的预期。具体见 [技术设计](../design/2026-12-05-remote-section-context-menu-and-ux-parity.md)。
- **非目标**：固定分区的本机 Finder 打开、拖拽排序、完整归档浏览页和新 Codex/ACP 管理能力。T-13 定稿阶段仅更新文档。

## 3. 计划与决策

### 调研输入

1. 从 v0.3.0（`9e43d65`）起，固定分区由 `DsRemoteSections` 独立渲染。容器与会话行缺少右键和键盘菜单入口，容器缺少悬浮 `…`，主机头已有 `…` 但缺少右键。T-01～T-03 提供的 CUA 证据确认本地与完整 Remote 模式的共享树菜单可用，固定分区复现目标为 Remote-MBP m3pro 下的 AnyWork。
2. 修复前的 `ds-remote-bridge.ts` 提取 `remote.client.rpc` 后丢失接收者，异常被捕获并静默退到 Tier 2，掩盖了可用的 Tier 1。
3. 宿主 RC.5 的 `session/fork` 返回 `{ sessionId }`，修复前的 `ds-remote-router.ts` 只识别字符串，导致新会话未绑定远端路由。

### 确认的方案与执行顺序

1. 用目标 `hostId` 的后台持久连接访问 Tier 1 插件或原生网关。恢复 RPC 接收者，兼容两种 fork 结果，扩展 `GET /hosts` 供页面立即水合。工作空间归档只允许向远端 Tier 1 台账持久化，会话管理走远端原生网关。新会话默认尝试由远端验证并复用同工作区空白会话。
2. 按后端和能力定义行菜单。鼠标和键盘共用宿主 `P.Menu`，与共享侧栏菜单和宿主原生菜单互斥。弹窗共用本地组件，远端路径手工输入。同步定义活动归档及强制移除二次确认、归档撤销、分区错误和中英词条。
3. 版本化保存连接意图及展开层级，服务端报告的实际连接优先用于水合。远端会话排序遵循置顶、运行、`updatedAt` 降序，状态视觉以目标主机提供的字段为准。客户端先更新遇到旧宿主路由 404 时显示重启提示，保留原有可用功能。
4. 先完成本文、设计、接口与索引。后续按设计的公共边界逐项执行 Red → Green，最后通过构建、回归及 DSH 真机验收。
5. T-33 补录重启后的诊断、客户端修复、Tier 1 真机闭环和 T-40 放行。对照允许读取的实现核实设计，并检查本文与设计的相对链接、章节锚点和 diff 格式。

## 4. 执行与产物

- 宿主桥接与 HTTP 端点实现主机隔离、Tier 1 接收者修复、11 个动作端点、Harness 与 ACP 新建能力分离、显式绑定、回执补刷和连接代际校验。[桥接](../../src/ds-remote-bridge.ts) · [HTTP 路由](../../src/routes.ts)
- 会话路由按显式归属转发 RPC 和流，记录创建及 fork 的归属、冲突与断线墓碑。[原生路由](../../src/ds-remote-router.ts)
- 固定远程分区接入行菜单、共享弹窗、剪贴板、确认、撤销、旧版提示、会话状态和跨标签同步。[固定分区](../../src/ds-remote-section.tsx) · [客户端模型](../../src/ds-remote-model.ts) · [共享弹窗](../../src/sidebar-dialogs.tsx)
- T-13 对照终审源码和父任务验收证据定稿。按源码区分目录 `online` 与连接快照的 `phase` / `treeMode`，并区分 Harness 规范化响应与 ACP 工具回执。[接口契约](../INTERFACES.md#fixed-remote-api) · [技术设计](../design/2026-12-05-remote-section-context-menu-and-ux-parity.md) · [文档总索引](../README.md)

<a id="verification"></a>

## 5. 验证证据

### TDD 与返工里程碑

每轮先构建，再按测试文件或用例名定向运行 `node --test`。下表记录验证所用的用例筛选词与行为证据。关键用例在实现前因预期行为缺失退出 1，修复重跑退出 0。典型定向入口为 `node --test --test-name-pattern='Tier 1 preserves' test/ds-remote-bridge.test.mjs`。服务端、路由器、模型与组件的测试入口见 [桥接测试](../../test/ds-remote-bridge.test.mjs) · [HTTP 路由测试](../../test/ds-remote-routes.test.mjs) · [原生路由测试](../../test/ds-remote-router.test.mjs) · [模型测试](../../test/ds-remote-model.test.mjs) · [组件测试](../../test/ds-remote-section.test.mjs)。

| 阶段 | Red → Green 证据 | 当轮回归 |
| --- | --- | --- |
| T-05 服务端桥接与端点 | `Tier 1 preserves` 复现 RPC 丢失接收者后降级，保留方法接收者后回到 Tier 1。`native fork binds` 复现对象回执后的读取落本机，登记来源主机后路由正确。工作区、worktree 及会话动作、`session create reuses` 和 `action routes only accept` 覆盖端点注册、`reusedBlank` 和非 POST 写入。 | 定向 42/42。全量 682 项，678 通过。 |
| T-06 客户端菜单与状态 | 模型与交互用例覆盖菜单、互斥、共享弹窗、活动归档确认、持久化与水合、防双发、置顶和运行态分页顺序及状态视觉，确认从缺失或错误表现转为通过。 | 全量 700 项，696 通过。 |
| T-09 隔离返工（13 轮） | 路由旧行为断线后落到本机并返回成功。修复后四条入口的本机调用增量为 0。另验证第二主机刷新、bind 归属拒绝、fork 绑定失败、Tier 1 / Tier 2 树、持久连接要求、能力分离及置顶清理。 | 服务端远端 53/53。全量 711 项，707 通过。 |
| T-10 组件返工（9 项） | 补齐 AnyWork 和 Git 项目复制路径、旧宿主重启提示、普通 fork 显示、断线重连重绑、写后补刷、跨标签读合并写、ACP 能力门控、create/fork 部分成功和键盘原点回退。 | 全量 724 项，720 通过。 |
| T-14 服务端收口（15 轮） | `unbound catalog collision`、`waterfall forwards only`、`control forwards only` 和 fork 墓碑用例锁定显式绑定与断线隔离。另验证已归档拒绝、单向网关、写回执丢失与 Tier 1 不确定标志、只读超时、创建 ID 保留和显式断开清除置顶。 | 服务端远端 67/67。全量 738 项，734 通过。 |
| T-15 客户端收口（4 项） | `uncertain HTTP 200`、`follows an explicit reconnect`、`fixed host edits merge`、`legacy server without route or action discovery` 覆盖补刷、跨标签重连、固定主机合并和旧版 ACP。 | 全量 742 项，738 通过。 |
| T-17 / T-18 微边界 | T-17 的 6 项涵盖断线前已收到的 fork 回执冲突、unarchive 刷新期并发 bind、双端流和 RPC 配对、Tier 1 JSON 5xx 与异常原生回执、同主机在途连接合并、意外断线置顶清理。T-18 验证 `overlapping cross-tab reconnect`。 | T-17 服务端 88/88，全量 763 项，759 通过。T-18 组件 29/29，全量 764 项，760 通过。 |
| T-20 / T-21 并发交错 | T-20 的 3 项覆盖 HTTP fork/create 冲突回执断线后仍拒绝、`session bind rejects a stale catalog`。T-21 的 3 项覆盖重连等待既有断开、更新的跨标签断开优先、跟随重连的标签在成功前保持断开。 | T-20 全量 765 项，761 通过。T-21 组件 33/33，全量 769 项，765 通过。 |
| T-23 / T-25 回执与条件断开 | 各 4 项。T-23 验证一元网关及延迟刷新窗口里的提前登记、迟到重连的补偿断开。T-25 验证 `HTTP (fork\|create) reports a binding conflict`、`disconnect CAS` 和 `late compensation leaves`，覆盖刷新后复查及保护较新连接。 | T-23 全量 772 项，768 通过。T-25 全量 776 项，772 通过。 |
| T-27 最终连接代际 | `disconnect CAS ignores an older connect receipt during a pending refresh` 在等待刷新时复现旧代际误断开，修复为在 `connectHost` 入口同步递增 `connectionGen`。 | 最终全量见下表。 |

上列各次全量均为 0 失败、4 跳过。

### 重启前命令与审查（T-28）

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `npm run typecheck` | 0 | 类型检查通过。 |
| `npm run build` | 0 | 构建通过，客户端构建产物 `lib/client.js` 已更新。 |
| `npm test` | 0 | 777 项，773 通过、0 失败、4 跳过。四项均为既有测试在本机缺少宿主 primitives 时按环境条件跳过。 |
| `git diff --check` | 0 | T-28 阶段的实现格式检查通过。 |

独立审查按 T-07 → T-11 → T-16 → T-19 → T-22 → T-24 → T-26 → T-28 逐轮复核。T-28 正式通过放行（0 Blocker / 0 Important）。

### 重启前 CUA 真机验证

| 阶段 | 现场结果 |
| --- | --- |
| T-02 复现 | 固定 Remote-MBP m3pro 分区行无菜单，完整 Remote 与本地菜单正常。 |
| T-08 首次实测 | 前端已更新但宿主仍为旧服务端运行态，AnyWork 菜单缺少「复制路径」。 |
| T-12 返工复验 | Remote-MBP m3pro 下 AnyWork 的复制路径逐字验证为 `/Users/anker/Documents/Project/AnyWork`。Git 项目菜单和可关闭的重启提示条正常。远程 `master` worktree 无「在文件管理器中打开」。固定分区与其它菜单双向互斥，本地四类行菜单零回归。客户端 HMR 即时生效，无需 ⌘R。 |

T-13 是纯文档定稿，未重新执行构建、自动测试或 CUA。以上沿用实现、终审及实机任务的已执行证据。定稿对照源码核实字段和行为。四份文档共核验 125 处相对链接（含章节锚点），全部有效。`git diff --check` 退出 0，两份新增文档另经格式检查，无空白错误。

<a id="post-restart-verification"></a>

## 6. 重启后诊断、修复与放行

### T-29 现象与根因

重启前，`127.0.0.1:49760` 的 DSH Desktop 进程仍使用启动时加载的旧服务端。用户重启后，`127.0.0.1:62705`（PID 61342）已加载工作树最新的 `lib/index.js`。独立读取 `GET /hosts` 确认 `supportedRoutes` 完整列出 12 条路径（11 条新增动作路由及既有 `/session/create`），MBP m3pro 的 `connected=true`、`tier=1`，13 项 `actions` 全为 `true`。

侧栏仍误报需要重启。客户端把尚未采纳路由通告的 `undefined` 当成已确认的旧宿主。`ok: false` 的发现响应和跨标签连接水合虽可能带有效 `supportedRoutes`，旧读取路径却没有采纳该字段，导致完整菜单能力无法稳定呈现。

### T-30、T-34、T-37、T-39 客户端 TDD 修复

- 引入 `unknown`、`legacy`、`known` 三态。初次探测或证据不足时保持待确认，成功发现且满足旧宿主判据才启用重启提示项，有效路由通告到达后按通告路径与目标能力门控。
- 挂载水合、主机选择器、跨标签连接跟随、后台探测和重启复查统一走 `readHosts`。即使目录响应为 `ok: false`，其中合法的路由通告仍可采纳。为有效路由通告独立跟踪应用序号，避免晚到的陈旧通告覆盖更新的集合，也避免较新的无效响应挡住仍有效的通告。
- 点击重启提示项会复查当前宿主。确认已升级且当前连接缺少 `actions` 时，自动静默刷新该主机。路由条目必须是去除外围空白后以 `/` 开头的非空字符串。`isDiscoveredHost` 只接受有效主机对象，要求非空字符串 `hostId`、字符串 `name` 及省略或为字符串的 `platform`。
- 远程会话菜单与本地宿主中文逐字对齐为「置顶会话／取消置顶」「重命名」「分叉会话」「复制 Session ID」「归档会话」。[三态发现设计](../design/2026-12-05-remote-section-context-menu-and-ux-parity.md#route-discovery) · [固定分区](../../src/ds-remote-section.tsx) · [菜单模型](../../src/ds-remote-model.ts) · [词条](../../src/locales.ts)

这几轮 TDD 覆盖的行为包括待确认时避免误提示、跨标签及 `ok: false` 响应采纳有效路由、交错响应保持最新有效路由、宿主升级后补齐动作能力、畸形发现数据过滤和五项菜单文案回归。以下为最终合并验证结果。

### T-32 与 T-36 完整 Tier 1 CUA 实机验收

两轮均在重启后的 DSH Desktop（`127.0.0.1:62705`）和 `Remote-MBP m3pro` 上执行。客户端经 HMR 即已生效，两轮均无需 ⌘R。

| 验收对象 | 实机结果 |
| --- | --- |
| AnyWork 普通工作区 | 右键与 `…` 均完整显示「新建会话」「复制路径」「重命名工作区」「归档工作空间」四项，无重启提示。共享重命名弹窗正确预填 `AnyWork`，打开与取消均正常。 |
| `dsh-worktree-groups` Git 项目 | 右键与 `…` 均完整显示「复制路径」「新建 worktree…」「归档工作空间」三项，无重启提示。共享 IDEA 风格新建 worktree 弹窗经 Tier 1 加载远端分支 `master (dsh-worktree-groups)` 和远端路径预览，界面未提供本地目录选择器。 |
| `master` 主 worktree | 右键与 `…` 均完整显示「新建会话」「复制路径」「重命名工作区」三项，无本地文件管理器项或重启提示。 |
| AnyWork 已有会话 | 执行「置顶会话」后，会话升至列表第 1 位，显示图钉与「已置顶」标记，菜单切为「取消置顶」。执行「取消置顶」后排序及标记恢复原状，独立读取 `GET /hosts` 确认 `pinnedSessionIds` 已移除该会话。 |
| 会话菜单逐字对齐（T-36） | 五项依次为「置顶会话」「重命名」「分叉会话」「复制 Session ID」「归档会话」，置顶后第一项为「取消置顶」。 |
| 本地菜单与互斥 | 本地四类行菜单及本地与固定远程菜单双向互斥均无回归。 |

### 最终自动化与 T-40 审查

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `npm run typecheck` | 0 | 类型检查通过。 |
| `npm run build` | 0 | 构建通过，重新生成 `lib/client.js`。 |
| `npm test` | 0 | 794 项，790 通过、0 失败、4 跳过。 |
| `git diff --check` | 0 | 最终客户端实现的格式检查通过。 |

独立审查依次完成 T-31 → T-35 → T-38 → T-40，T-40 正式**通过放行（0 Blocker / 0 Important）**。

## 7. 结果与限制

- 重启后的完整菜单、共享弹窗、置顶与取消置顶写入闭环及本地回归均已有 T-32 / T-36 实机证据。活动会话归档二次确认、归档撤销及 worktree 创建提交由自动化覆盖，未列为本轮实机写入证据。Tier 1 持久化操作仍依赖目标主机具备相应插件能力。
- T-33 为纯文档补录。上述构建、自动化、独立审查和实机结果引用对应任务的已执行证据，本次文档更新无需重新构建、运行测试或操作真机。两份文档共核验 42 处相对链接（含 17 处章节锚点），并校验文档总索引中的 3 处入口，全部有效。`git diff --check` 退出 0，两份未跟踪文档另经空白、换行和冲突标记检查，均通过。
