# 2026-12-01 远程工作区在侧栏树中的归组与状态呈现（v1）

## 基本信息

- **日期**：2026-12-01
- **主题**：实现远程工作区归组（规则 2c）、`remote` v1 数据契约、D18 显式排除、实时状态轮询与侧栏项目行远程视觉呈现
- **状态**：已完成

## 目标与范围

### 需求来源

来自 `@local/dsh-ssh-remote` 侧提供的改造契约 `REMOTE-WORKSPACE-CONTRACT.md`（v1）。

### 核心目标

1. **P0 — 受信任远程工作区归组（规则 2c）+ 容错 + D18 显式排除**：
   - `BuildProjectsInput` 新增可选 `trustedRemoteWorkspacePaths?: ReadonlySet<string>`。
   - `assignSession` 在规则 2 闭合后、规则 3 之前新增**规则 2c**：`workspace !== undefined && input.trustedRemoteWorkspacePaths?.has(cwd) === true` ⇒ `{ kind: 'flat', projectKey: 'ws:' + workspace.workspaceId }`。判定严格按 `normalizePath(cwd) === normalizePath(workspace.path)` 逐字节相等，不放宽为前缀匹配，与在线状态、本机 `stat`、是否 git 仓无关。
   - 容错：远程路径本机 `stat` / `scanRepo` 失败不得抛错或导致项目降级；`collectSnapshot` 不对带 `remote` 的工作区发起本机 `scanRepos` 或写入 `repoByWorkspacePath`，避免远端与本机用户名同名时误命中本地 git 仓。
   - D18 显式排除：`sweepDeadWorkspaces` 中若 `workspace.remote !== undefined` 或 `snapshot.trustedRemoteWorkspacePaths?.has(path) === true`，必须跳过注销。
2. **P1 — `remote` v1 数据契约与透传**：
   - `src/types.ts` 新增 `WorkspaceRemoteStatus`（4 态：`connected | connecting | disconnected | unknown`）与 `WorkspaceRemoteView`（`providerId`、`hostId`、`hostLabel`、`status`、`updatedAt?`），并在 `WorkspaceRow` 与 `ProjectNode` 末尾追加可选 `remote?: WorkspaceRemoteView`。
   - `toWorkspaceRow` 通过 `normalizeRemoteView` 校验实体上的 `remote`：任一必填字段缺失或 `status` 非法时丢弃整个 `remote` 字段且**不产生 `remote: undefined` 键**，保证本地工作区 `Object.keys(row)` 与 0.1.6 完全一致。
   - `buildProjects` 与 `tree-model.ts` 将 `remote` 透传到 `ProjectNode` 与 `kind: 'project'` 行（缺失时不产生键）。
   - 客户端轮询 `GET /api/dsh-ssh-remote/hosts` 获取实时状态并按 `hostId → alias`（去 `ssh:` 前缀）覆盖 `status`，优先级：`轮询最新响应 > 实体 status 快照 > 'unknown'`；仅当树中至少有一个 `project.remote !== undefined` 时才触发轮询，5s 周期、单飞 `AbortController`、页面不可见或失焦停止、连续失败 ≥3 次回退 `'unknown'`。
3. **P2 — 侧栏项目行 UI、动画与无障碍**：
   - 仅当 `row.kind === 'project' && row.remote !== undefined` 时生效；缺失 `remote` 时渲染 DOM 与 0.1.6 逐字节一致。
   - 文件夹图标右下角叠加 12×12 小地球角标（白色 1.5px 描边 + `paint-order: stroke` + 浅底阴影，`aria-hidden="true"`）。
   - 项目名 `maxWidth` 由 `62%` 降为 `55%`，名称右侧插入 `hostLabel`（11px、tertiary 灰、`maxWidth: 30%`、单行省略）。
   - `spacer` 之后、`actions` 之前插入 8px 四态状态点（`role="img"`，`title` + `aria-label`），颜色使用 DSH token + hex 兜底；`connecting` 带 2s `ease-in-out` 透明度呼吸动画（`1 → 0.35 → 1`），`prefers-reduced-motion: reduce` 下静态无动画。
   - 状态点采用方案 A（非交互，仅 tooltip + `aria-label`），词条写入 `src/locales.ts`。

### 非目标

- 不引入远程路径的 `realpath` / 大小写折叠 / Unicode NFC 归一。
- 不支持远程 git worktree 子行（v1 仅 `flatSessions`）。
- 不新增 `POST /api/dsh-ssh-remote/hosts/connect` 点击重连交互（按契约 §4.3.5 推荐采用方案 A）。
- 不修改 DSH 官方 `workspace` 域或破坏本地工作区任何现有行为。

## 计划与决策

1. **决策 1（信任来源）**：按契约推荐采用注册表实体上的 `remote` 字段（经 `normalizeRemoteView` 校验），不引入静态配置 allowlist。
2. **决策 2（同名路径隔离）**：`collectSnapshot` 跳过对 `workspace.remote !== undefined` 的 `scanRepos` 候选与 `repoByWorkspacePath` 映射，从源头杜绝同名本机 git 仓劫持远程工作区或触发 D18 误删。
3. **决策 3（呼吸动画实现）**：采用契约 §4.3.3 方案 A —— 首次挂载时幂等注入 `<style id="dsh-worktree-groups-remote-style">` 定义 `@keyframes` 与 `@media (prefers-reduced-motion: reduce)`，同时在渲染时检测 `window.matchMedia('(prefers-reduced-motion: reduce)')` 控制内联 `animation`，兼顾零 JS 定时器与单测可控性。
4. **决策 4（状态点交互）**：采用契约 §4.3.5 方案 A（不可点击，仅 `title` + `aria-label`），文案使用 `remote.disconnectedNoAction`。
5. **决策 5（轮询引用稳定性）**：新增纯逻辑模块 `src/remote-status.ts` 集中管理映射、解析、覆盖优先级与对象引用复用，避免 5s 轮询在状态未变时引起整树无意义重绘。

## 测试计划（映射契约 §6 15 条验收用例）

- **P0/P1 宿主与纯逻辑**（`test/projects.test.mjs`、`test/routes.test.mjs`、`test/live-merge.test.mjs`）：用例 1–11。
- **P1 客户端状态与词条**（`test/remote-status.test.mjs`、`test/tree-model.test.mjs`、`test/locales.test.mjs`）：映射、轮询优先级与失败阈值、引用稳定性、`ProjectRow.remote` 透传、6 条新词条。
- **P2 UI 渲染与接线**（`test/remote-ui.test.mjs`）：用例 12–15（真实 React `renderToStaticMarkup` 渲染 `ContainerRowView` + 零回归快照比对 + `prefers-reduced-motion` + 窄侧栏样式 + `sidebar.tsx` 轮询接线 AST 检查）。

## 执行与产物

### 变更源码

- `src/types.ts`：新增 `WorkspaceRemoteStatus`（4 态）与 `WorkspaceRemoteView`（v1 五字段），在 `WorkspaceRow` 与 `ProjectNode` 末尾追加可选 `remote?: WorkspaceRemoteView`。
- `src/projects.ts`：`BuildProjectsInput` 新增可选 `trustedRemoteWorkspacePaths?: ReadonlySet<string>`；`assignSession` 在规则 2 闭合后、规则 3 之前新增**规则 2c**（`normalizePath(cwd) === normalizePath(workspace.path)` 逐字节相等 ⇒ `flat`）；`ws:` 项目累加器与 `ProjectNode` 透传 `remote`（缺失时不产生键）。
- `src/routes.ts`：`HostWorkspaceEntity` 新增可选 `remote?: unknown`；新增导出 `normalizeRemoteView` 校验 v1 形状并在非法时整字段丢弃；`toWorkspaceRow` 投影 `remote`（缺失/非法不产生键，本地行 `Object.keys` 零变化）；`TreeSnapshot` 新增 `trustedRemoteWorkspacePaths`；`collectSnapshot` 构造 `trustedRemoteWorkspacePaths` 并对带 `remote` 的工作区跳过本机 `scanRepos` 与 `repoByWorkspacePath`；`sweepDeadWorkspaces` 双重判据显式排除受信任远程工作区；`buildTreePayload` 传递 `trustedRemoteWorkspacePaths`。
- `src/remote-status.ts`（新增）：纯逻辑模块，封装 `REMOTE_HOSTS_ROUTE` / `REMOTE_POLL_INTERVAL_MS` / `REMOTE_FAILURE_THRESHOLD`、`hostIdToAlias`、`mapRuntimePhaseToStatus`（含 `failed → disconnected`）、`parseRemoteHostsResponse`、`resolveRemoteStatus`（优先级：轮询 > 快照 > `'unknown'`，连续失败 ≥3 次回退 `'unknown'`）、`applyRemoteStatusOverlay`（无变化保原引用）、`remoteStatusLabel`、`remoteStatusColor`、`remoteStatusMapsEqual`。
- `src/tree-model.ts`：`ProjectNodeLike` 与 `RenderRow`（`kind: 'project'`）新增可选 `remote?: WorkspaceRemoteView`，`buildRows` 透传且缺失时不产生键。
- `src/locales.ts`：新增 `remote.connected`、`remote.connecting`、`remote.disconnected`、`remote.disconnectedNoAction`、`remote.unknown`、`a11y.remoteWorkspace` 6 条中文词条。
- `src/sidebar.tsx`：导出 `ContainerRowView`；对 `row.kind === 'project' && row.remote !== undefined` 渲染 12×12 右下角白色 1.5px 描边小地球角标（`aria-hidden="true"`）、项目名 `maxWidth: '55%'`、名称右侧 `hostLabel`（11px / `maxWidth: '30%'` / 单行省略）、`spacer` 后 `actions` 前的 8px 四态状态点（`role="img"` + `title` + `aria-label`，`connecting` 带 2s 呼吸动画且遵守 `prefers-reduced-motion: reduce`）；缺失 `remote` 时渲染结构与 0.1.6 保持一致。在 `SidebarBrowserInner` 中仅当存在远程项目时启动 5s 单飞 `AbortController` 轮询 `GET /api/dsh-ssh-remote/hosts`（页面隐藏或失焦即停，恢复可见/聚焦即续）。

### 变更与新增测试

- `test/projects.test.mjs`：新增 C1–C5（规则 2c 归组、本地零回归、尾斜杠归一、子目录不命中、规则 2b 与 2c 不互相污染）。
- `test/routes.test.mjs`：新增 C6–C10（D18 排除远程与同名路径、本机不存在路径容错与 `flatSessions` 产出、`toWorkspaceRow` 非法 `remote` 整字段丢弃、本地工作区行 `Object.keys` 稳定）。
- `test/live-merge.test.mjs`：新增 C11（客户端乐观插入与 `buildProjects` 均归 `flatSessions`）。
- `test/remote-status.test.mjs`（新增）：RS1–RS6（常量与 alias 映射、5 相→4 态、`/hosts` 响应解析、覆盖优先级与 3 次失败阈值、引用稳定性、四态文案与颜色）。
- `test/tree-model.test.mjs`：新增 `buildRows` `remote` 透传与本地/未分组行无 `remote` 键校验。
- `test/locales.test.mjs`：新增 6 条远程词条存在性与 `{host}` 插值校验。
- `test/remote-ui.test.mjs`（新增）：C12–C15 + 轮询接线校验（真实 React `renderToStaticMarkup` 渲染 `ContainerRowView` 验证四态、tooltip/`aria-label`、`prefers-reduced-motion`、本地行零回归、窄侧栏布局与 12×12 角标）。

## 验证证据

### TDD Red → Green 记录

1. **P0+P1 宿主与纯逻辑**：
   - Red：`node --test --test-name-pattern="2026-12-01" test/projects.test.mjs test/routes.test.mjs test/live-merge.test.mjs` ⇒ `11 tests, 3 pass, 8 fail`（C1/C3/C5/C6/C7/C8/C9/C11 按预期因规则 2c / D18 排除 / `remote` 投影缺失而失败）。
   - Green：`npm run build && node --test --test-name-pattern="2026-12-01" test/projects.test.mjs test/routes.test.mjs test/live-merge.test.mjs` ⇒ `11 tests, 11 pass, 0 fail`。
2. **P1 客户端状态模块、树模型与词条**：
   - Red：`node --test --test-name-pattern="2026-12-01" test/remote-status.test.mjs test/tree-model.test.mjs test/locales.test.mjs` ⇒ `3 fail`（`lib/remote-status.js` 缺失、词条未定义、`remote` 未透传）。
   - Green：`npm run build && node --test --test-name-pattern="2026-12-01" test/remote-status.test.mjs test/tree-model.test.mjs test/locales.test.mjs` ⇒ `8 tests, 8 pass, 0 fail`。
3. **P2 客户端 UI 与轮询接线**：
   - Red：`node --test test/remote-ui.test.mjs` ⇒ `5 tests, 0 pass, 5 fail`（`ContainerRowView` 未导出、UI 与轮询尚未实现）。
   - Green：`npm run build && node --test test/remote-ui.test.mjs` ⇒ `5 tests, 5 pass, 0 fail`。

### 全量验证

- `npm run typecheck`：通过（0 errors）。
- `npm test`（含 `npm run build` + `node --test`）：`tests 603, pass 599, fail 0, skipped 4`（4 条跳过均为本机无 `/Applications/DSH Desktop.app` 的既有宿主导出表漂移哨兵）。

## 结果与后续

- 契约 `REMOTE-WORKSPACE-CONTRACT.md` v1 的 P0 / P1 / P2 全部实现并通过 24 条新增自动化测试与全量回归。
- **未执行 / 残留项**：真实浏览器中在 DSH Web GUI 下与 `@local/dsh-ssh-remote`（待其补齐合成实体 `remote` 字段后）联调的视觉验收尚未执行；联调时可核对深浅主题下 12×12 角标描边与 8px 状态点对比度。
