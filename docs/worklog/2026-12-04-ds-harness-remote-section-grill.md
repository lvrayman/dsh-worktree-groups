# 工作记录：ds-harness-remote 侧栏独立远程主机分区需求澄清（Grill）

## 1. 基本信息

- **日期**：2026-12-04
- **主题**：在 `dsh-worktree-groups` 中集成 `ds-harness-remote`，新增免全局切换的侧栏可折叠远程主机分区（如 `Remote-MBP14`）与内置远端对话视图
- **状态**：已完成（需求与核心架构决策定稿，待进入详细设计与 TDD 实现）

## 2. 目标与范围

- **需求来源**：用户反馈使用 `ds-harness-remote` 切换到 Remote 面板会导致整个 DSH 切换至远端主机；希望在 `dsh-worktree-groups` 侧栏新增可折叠远程主机分区（如 `Remote-MBP14`），带独立连接按钮，全部连接与通信能力依赖 `ds-harness-remote`，在不切换本地 DSH 的前提下查看并交互远端工作空间与会话。
- **调研事实（基于本机 `ds-harness-remote@0.6.9`）**：
  - `ds-harness-remote` 的全屏切换原理：`ClientModeRuntime.setMode('remote', targetDeviceId)` 替换本地 DSH 全局 Typert gateway 目标。
  - `ds-harness-remote` 在宿主侧通过 `ctx.provide('dshRemoteClient', clientRuntime)` 暴露 `ClientModeRuntime`，支持在不切换 UI 模式的前提下发现主机（`devices`）、发现工作区（`discoverToolWorkspaces`）、操作会话（`listToolSessions` / `readToolSession` / `createToolSession` / `sendToolMessage` / `interruptToolSession` / `waitToolSessions` / `listToolPresets`），以及通过 `connection.connect(targetDeviceId, signal, { background: true })` 建立后台加密连接。
  - 与本仓库已有 `@local/dsh-ssh-remote` 集成相互独立，后者将 SSH 工作区直接注册进本地 `workspaceRegistry` 并归入主 Workspace 树。

## 3. 已确认决策（7 项全部拍板）

| # | 决策点 | 确认结论 |
| --- | --- | --- |
| Q1 | 点击远端会话的主区域交互 | **混合模式**：默认在本插件 `main.panel` 内置 `Remote Session View` 打开（不切换本地 DSH），顶栏提供「在完整 Remote 模式打开」逃生舱（详见 [ADR-0001](../adr/0001-inline-remote-session-view.md)）。 |
| Q2 | 术语与多主机管理 | 统一术语 `Remote Host`、`Remote Host Section`、`Remote Session View`（已写入 [CONTEXT.md](../../CONTEXT.md)）；支持手动添加/固定多个 `Remote-<主机名>` 分区并持久化，断开或离线时分区保留。 |
| Q3 | 侧栏排版与隔离 | 侧栏自上而下顺序：`Workspace 树` → `未分组` → **`Remote-<主机名>` 分区** → `最近（Recent Section）`；「最近」保持贴底且仅包含本地会话。 |
| Q4 | 展示后端与树结构 | 渲染 `Remote Workspace → 会话` 两级树（复用默认 5 条的渐进式展开）；默认仅展示原生 `Harness` 工作区，分区菜单内提供按需勾选显示 `Codex` / `ACP` 工作区的开关。 |
| Q5 | 连接生命周期与连接按钮 | DSH 启动/刷新后默认**未连接**；用户点击分区标题栏的独立「连接」按钮建立后台加密连接并自动展开加载，常驻直至手动点「断开」；断线时保留置灰缓存列表并支持一键重连；未安装或未登录 `ds-harness-remote` 时给出明确引导提示。 |
| Q6 | 一期功能边界 | 侧栏支持展开、渐进式展开、工作区 `+` 新建远端会话、选中高亮（不做远端归档/删除/拖拽）；`Remote Session View` 支持顶栏信息+切完整 Remote+返回、历史消息分页加载、运行中自动刷新、审批等待提示条、发消息/中断/空白会话选 Preset（文件传输与远端建 worktree 留作二期）。 |
| Q7 | 切完整 Remote 及完整 Remote 模式下的显示 | 点「在完整 Remote 模式打开」时切往该主机并尽量带入当前工作区落位；处于 `ds-harness-remote` 完整 Remote 模式时，自动隐藏侧栏所有 `Remote-<主机名>` 分区，切回本地模式后自动恢复。 |

## 4. 执行与产物

- 更新领域术语表：[CONTEXT.md](../../CONTEXT.md)（新增 `Remote Host`、`Remote Host Section`、`Remote Session View`）
- 新增架构决策记录：[docs/adr/0001-inline-remote-session-view.md](../adr/0001-inline-remote-session-view.md)
- 新增本工作记录：[docs/worklog/2026-12-04-ds-harness-remote-section-grill.md](2026-12-04-ds-harness-remote-section-grill.md)
- 更新文档总索引：[docs/README.md](../README.md)

## 5. 验证证据

- 本次为需求澄清与架构决策文档工作，不涉及源码与可执行行为变更，单元测试与构建**不适用**。
- 已核对所有新增/修改文档的相对链接与术语一致性。

## 6. 后续任务

1. 编写详细需求与验收标准文档（`docs/requirements/`）及接口/技术设计文档（`docs/design/`），明确宿主路由（`/dsh-worktree-groups/ds-remote/*`）、后台连接复用与降级策略、`main.panel` 槽位注册细节。
2. 按 TDD（Red → Green → Refactor）分阶段实现：宿主 `dshRemoteClient` 桥接与连接池 → 侧栏 `Remote Host Section` 树模型与渲染 → `Remote Session View` 面板与逃生舱切换。
