# 工作记录：远程会话纳入「最近」分区并展示网络图标需求澄清（Grill）

## 1. 基本信息

- **日期**：2026-12-06
- **主题**：将已连接的远程主机分区（`ds-harness-remote`）会话纳入底部 **Recent Section（最近）**，并为「最近」中的全部 **Remote Session（远程会话）**（含 `ds-harness-remote` 与 `dsh-ssh-remote`）增加行内网络地球图标
- **状态**：已完成（需求与交互口径定稿，待进入详细设计与 TDD 实现）

## 2. 目标与范围

- **需求来源**：用户希望在连接远程主机后，远程工作区中的会话也能汇总显示在侧栏底部的 **Recent Section（最近）** 中，并为远程会话展示与远程工作区一致风格的地球网络图标。
- **与历史决策的关系**：本澄清修订了 [2026-12-04 远程主机分区 Grill](2026-12-04-ds-harness-remote-section-grill.md) 中 Q3「最近仅包含本地会话」的旧边界，将已连接的 **Remote Host Section（远程主机分区）** 纳入「最近」，同时统一 **SSH 远程工作区（`dsh-ssh-remote`）** 在「最近」里的远程图标标识。
- **现状核实**：
  - [`src/remote-badge.tsx`](../../src/remote-badge.tsx) 已为两类远程文件夹（`sidebar.tsx` 中的 `dsh-ssh-remote` 与 `ds-remote-section.tsx` 中的 `ds-harness-remote`）提供同一套 12×12 线性地球角标。
  - [`src/tree-model.ts`](../../src/tree-model.ts) 的 `emitRecentSection` 目前已自动收录本地与 `dsh-ssh-remote` 活跃项目会话，但会话行不含网络图标，且未接入 `ds-harness-remote` 远程主机分区的会话。
  - [`src/ds-remote-model.ts`](../../src/ds-remote-model.ts) 的 `patchRemoteSessionList` 已维护 `updatedAt` 与 `lastActivityAt`（含点击不虚抬时间戳保护）。
- **非目标**：
  - 不为 `flat` 降级或非 Harness 后端在连接时额外发起批量扫描请求；
  - 不在工作区树、远程主机分区内部或搜索结果的会话行上重复绘制网络图标；
  - 不在「最近」分区引入拖拽排序或远程置顶（Pin）优先。

## 3. 已确认决策（6 项全部拍板）

| # | 决策点 | 确认结论 |
| --- | --- | --- |
| Q1 | 范围与术语口径 | **两类远程统一覆盖**：已连接的 **Remote Host Section（`ds-harness-remote`）** 会话合并进「最近」并加网络图标；本地工作区树中已进入「最近」的 **SSH 远程工作区（`dsh-ssh-remote`）** 会话同步加上同一网络图标。同步在 [CONTEXT.md](../../CONTEXT.md) 确立 **Remote Session（远程会话）** 术语。 |
| Q2 | 连接生命周期与纳入条件 | 1) 已连接的远程主机分区即使自身或工作区处于**折叠**状态，其会话仍显示在「最近」中；2) **断开连接或取消固定（unpin）** 后立即从「最近」移除，重连后自动恢复（`dsh-ssh-remote` 保持现有可见性，仅补网络图标）；3) 仅收录内存中已拉取的数据——`tier1`/`tier2` Harness 连上即全量进入，`flat` 降级与已开启「显示其他后端」的 ACP/Codex 仅收录已加载到内存的会话，未开启「显示其他后端」时不收录；4) 本地无会话但存在已连接远程会话时，「最近」分区照常展示；处于完整 Remote 模式时不再重复注入。 |
| Q3 | 混排排序、过滤与渐进式展开 | 1) 本地与所有已连接远程会话在「最近」中**完全混排**，严格按 `max(updatedAt, lastActivityAt)` 降序排列（缺失时间戳排末尾），共用同一套 5 条 / +5k **Progressive Expand（渐进式展开）**；2) 远程 Pin（置顶）不改变「最近」排序；3) 排除远端已归档工作空间与 `archivedSessionIds`、排除子代理行（运行态与计数汇总到父行）、空白会话（`blank`）仅当前选中那条可见；4) 按 `(来源主机/本地, backend, 归一化 sessionId)` 去重与隔离，防止跨主机 ID 碰撞。 |
| Q4 | 网络图标位置与视觉样式 | 放在**状态点右侧、会话标题左侧**（`[状态点] [🌐 12×12 线性地球] [会话标题]`）；复用与远程文件夹同源的 12×12 地球线框矢量（`currentColor` 描边、弱化图标色），**去掉**叠角专用的实心白底遮罩，兼容亮/暗主题与选中态。 |
| Q5 | 图标显示范围 | **仅在「最近」分区**的远程会话行显示网络图标；工作区树、远程主机分区内部与搜索结果中因父文件夹已带地球角标，会话行不重复展示。 |
| Q6 | 点击、选中高亮、右键菜单与 Tooltip | 1) 点击打开路径与原分区完全一致（Harness 走原生远端路由，非 Harness 走内置 **Remote Session View**，SSH 走本地原生打开）；2) 当前选中远程会话在 `Remote-<HostName>` 与「最近」**同步高亮**，且按 `(来源主机, sessionId)` 精确匹配；3) 右键（及 `ContextMenu` / `Shift+F10`）复用与远程分区一致的会话上下文菜单（空白占位不拦截），行尾不新增悬停 `...` 按钮，拖拽继续禁用；4) 悬浮提示（`title`）补充远程来源（如主机名 / 工作区名或 SSH 主机名），便于多主机辨识。 |

## 4. 验收标准（供后续设计与 TDD 实现使用）

1. 连接一个或多个 `ds-harness-remote` 远程主机后（无论分区展开或折叠），其可见顶层会话与本地 / SSH 会话在底部「最近」中按 `max(updatedAt, lastActivityAt)` 降序混排，并共用 5 / +5k 渐进式展开。
2. 断开或取消固定某个远程主机后，其会话立即从「最近」消失；本地无会话但存在已连接远程会话时，「最近」正常出现。
3. 远程归档会话、子代理、非当前空白会话、未开启「显示其他后端」时的非 Harness 会话均不进入「最近」；远程置顶不破坏时间降序。
4. 「最近」中两类远程会话（`ds-harness-remote` 与 `dsh-ssh-remote`）在状态点与标题之间展示无白底的 12×12 线性地球图标，本地会话无此图标；工作区树与远程主机分区内部的会话行不展示此图标。
5. 在「最近」中点击、选中高亮、右键菜单及悬浮提示行为与 Q6 全部一致，跨主机相同 `sessionId` 不互相覆盖或误高亮。

## 5. 执行与产物

- 更新领域术语表：[CONTEXT.md](../../CONTEXT.md)（新增 **Remote Session（远程会话）**，更新 **Recent Section（最近）** 定义）
- 新增本工作记录：[docs/worklog/2026-12-06-recent-remote-sessions-grill.md](2026-12-06-recent-remote-sessions-grill.md)
- 更新文档总索引：[docs/README.md](../README.md)
- ADR 评估：本需求为现有「最近」视图与远程标识的自然扩展，不涉及高转换成本架构锁定或反直觉取舍，按 ADR 门槛跳过。

## 6. 验证证据

- 本次为需求澄清与领域术语文档工作，未修改 `src/` 与可执行代码，`npm run typecheck` / `npm run build` / `npm test` **不适用**。
- 已核对新增及修改文档的相对链接与 `CONTEXT.md` 术语一致性。

## 7. 后续任务

1. 基于上述已定稿口径编写详细技术设计（数据桥接边界、`tree-model` / `ds-remote-model` 合并模型、`remote-badge` 独立行内地球图标与 `sidebar.tsx` / `ds-remote-section.tsx` 接线方案）。
2. 按 Red → Green → Refactor 的 TDD 流程完成单测与实现，并进行实机侧栏视觉验收。
