# 工作记录：右键 Git 项目顶层行支持「重命名工作区」

## 基本信息

- **日期**：2026-12-08
- **主题**：修复右键 Git 项目顶层行无法重命名工作区（并补齐多 worktree 标题显示与远端 Git 项目对齐）
- **状态**：已完成

## 目标与范围

### 需求来源

用户反馈「现在右键无法重命名工作区了」，经代码与实机窗口核查后用户确认场景为 **A**：右键侧栏顶层 **Git 项目行**（如 `OneThing`、`dsh-worktree-groups`）时，上下文菜单仅显示「新建 worktree…」和「归档工作空间」，没有「重命名工作区」入口。

### 验收标准

1. **AC1（本地 Git 项目顶层行菜单）**：已关联可定位主工作区 `workspaceId` 的 Git 项目顶层行，右键菜单与 `…` 菜单显示「重命名工作区」（`rename-workspace`），点击后打开重命名弹窗并预填当前项目标题，确认后调用 `renameWorkspace(workspaceId, title)` 并刷新树。
2. **AC2（目标 `workspaceId` 判定边界）**：
   - 优先取主 worktree（`isMain: true`）的 `workspaceId`；
   - 若主 worktree 未注册且全仓仅有 1 个已注册 worktree（如子目录工作区或单关联 worktree），取该唯一 `workspaceId`；
   - 若全仓无已注册 worktree，或主 worktree 未注册且存在多个已注册关联 worktree（归属不唯一），`ProjectExtra.workspaceId` 为 `undefined`，项目行不显示「重命名工作区」（各已注册 worktree 子行仍各自保留「重命名工作区」）。
3. **AC3（多 worktree Git 项目改名生效）**：`buildProjects` 计算 Git 项目标题时，优先使用主 worktree 对应注册工作区的非空 `title`；主 worktree 未命名或未注册时，沿用「唯一命名工作区标题 → `basename(mainPath)`」回退链，避免多 worktree 仓库重命名主工作区后侧栏标题被 `basename(mainPath)` 覆盖。
4. **AC4（远端 Git 项目顶层行对齐）**：`ds-remote` 固定远端分区中，已连接且具备 `actions.workspaceRename`、且按 AC2 规则解析出 `workspaceId` 的远端 Git 项目顶层行，右键与 `…` 菜单同样显示「重命名工作区」，支持打开共享重命名弹窗提交 `/dsh-worktree-groups/ds-remote/workspace/rename`，且 `ds-remote-bridge` 本地乐观更新同步刷新 `st.projects[*].title`。
5. **AC5（回归保护）**：非 Git 工作区行、worktree 子行、未分组行、只读/未连接远端场景及全量回归测试全部通过。

### 非目标

- 不改变 worktree 子行以分支名（`branch ?? basename(path)`）作为行主标签的既有显示约定。
- 不改变未注册工作区的懒注册策略（项目行重命名仅对已有确定 `workspaceId` 的工作区开放）。

## 计划与决策

- **主工作区 `workspaceId` 归属不变量**：项目行允许重命名的前提是该 `workspaceId` 能唯一决定项目顶层标题——主 worktree 已注册时取主 worktree `workspaceId`；主 worktree 未注册且全仓仅 1 个已注册 worktree 时取该唯一值；无注册或多关联 worktree 且主 worktree 未注册时不提供项目行重命名，避免「重命名后标题无变化」的错觉。
- **前后端一致**：`src/projects.ts` 同步改为优先采用 `mainWorkspace.title`，再回退 `namedWorkspaces.length === 1` 与 `basename(mainPath)`；远端侧 `src/ds-remote-model.ts`、`src/ds-remote-section.tsx` 与 `src/ds-remote-bridge.ts` 复用同一归属规则，保持本地与远端体验一致。

## 执行与产物

- [src/sidebar.tsx](../../src/sidebar.tsx)：`buildTreeView` 按主 worktree 优先 / 唯一已注册 worktree 解析 `ProjectExtra.workspaceId`；`buildMenuItems` 在 `extra.isGit` 且 `extra.workspaceId !== undefined` 时追加 `MENU.renameWorkspace`；更新 Git 项目行 `…` 按钮显示条件与注释。
- [src/projects.ts](../../src/projects.ts)：`buildProjects` 的 Git 项目标题优先采用主 worktree 对应工作区的非空 `title`，兼容多 worktree 场景改名生效并保留单命名工作区与 `basename(mainPath)` 回退。
- [src/ds-remote-model.ts](../../src/ds-remote-model.ts)：`RemoteMenuTarget` 的 `project` 分支新增可选 `workspaceId`；`buildRemoteMenuItems` 在 `target.workspaceId && allows('workspaceRename')` 时追加 `workspaceRename`。
- [src/ds-remote-section.tsx](../../src/ds-remote-section.tsx)：新增 `primaryWorkspaceIdForProject`，为远端 Git 项目行传入主/唯一 `workspaceId`，扩展 `rename` 状态、`workspaceRename` 动作分发与 `verify` 校验覆盖 `kind === 'project'`。
- [src/ds-remote-bridge.ts](../../src/ds-remote-bridge.ts)：`workspaceRename` 成功后乐观同步更新匹配的远端 Git 项目的顶层 `project.title`。
- 测试覆盖：
  - [test/remote-ui.test.mjs](../../test/remote-ui.test.mjs)：新增 `2026-12-08/AC1-AC2` 用例，验证多 worktree 优先主 worktree、主未注册单关联、主未注册多关联（不唯一）与未注册 4 种边界。
  - [test/projects.test.mjs](../../test/projects.test.mjs)：新增 `2026-12-08/AC3` 用例，验证多 worktree 主工作区自定义标题生效，以及主未注册多关联回退目录名。
  - [test/ds-remote-model.test.mjs](../../test/ds-remote-model.test.mjs)：补充带 `workspaceId` 的远端 Git 项目菜单（Tier 1 / Tier 2）断言。
  - [test/ds-remote-section.test.mjs](../../test/ds-remote-section.test.mjs)：新增 `2026-12-08/AC4` 端到端用例，并更新既有 `fullTier1` Git 项目完整菜单断言纳入 `workspaceRename`。
  - [test/ds-remote-bridge.test.mjs](../../test/ds-remote-bridge.test.mjs)：新增 `2026-12-08/AC4` 乐观更新用例。
- 文档同步：[docs/design/2026-12-05-remote-section-context-menu-and-ux-parity.md](../design/2026-12-05-remote-section-context-menu-and-ux-parity.md)、[docs/README.md](../README.md)。

## 验证证据

### Red → Green 记录

1. **Cycle 1（本地 Git 项目行 `workspaceId` 与菜单）**
   - Red：`node --test test/remote-ui.test.mjs` → 失败（`actual: 'ws-feat', expected: 'ws-main'`，且 Git 项目行无 `rename-workspace`）。
   - Green：修改 `src/sidebar.tsx` 后重跑 `node --test test/remote-ui.test.mjs` → 11/11 通过。
2. **Cycle 2（多 worktree Git 项目标题解析）**
   - Red：`npm run build && node --test test/projects.test.mjs` → 失败（`actual: 'LogAnalyst', expected: '日志分析器'`）。
   - Green：修改 `src/projects.ts` 后重跑 `npm run build && node --test test/projects.test.mjs` → 43/43 通过。
3. **Cycle 3（远端 Git 项目行重命名与乐观更新）**
   - Red：`node --test test/ds-remote-model.test.mjs test/ds-remote-section.test.mjs test/ds-remote-bridge.test.mjs` → 3 项新增断言全部按预期失败（菜单缺 `workspaceRename`、`projects[0].title` 仍为 `'OneThing'`）。
   - Green：修改 `src/ds-remote-model.ts`、`src/ds-remote-section.tsx`、`src/ds-remote-bridge.ts` 并同步更新 `test/ds-remote-section.test.mjs` 中既有 `fullTier1` 完整菜单预期后全量通过。

### 最终回归检查

- `npm run typecheck`：exit 0，无类型错误。
- `npm test`（含 `npm run build` + `node --test`）：**857 项测试，853 通过，0 失败，4 跳过**（耗时约 13.9 s）。
- **实机 GUI 校验**：实机窗口校验：构建产物 `lib/` 已同步更新，但运行中的 DeepSeek Harness 桌面端尚未重新加载新插件包（右键 `OneThing` 仍显示旧菜单），需刷新页面或重启 DeepSeek Harness 后生效；同时宿主侧 `src/projects.ts` / `src/ds-remote-bridge.ts` 变更亦需重启宿主进程生效。

## 结果与后续

- 所有 AC1–AC5 自动化验证已通过，工作区仅包含本次任务相关修改。
- 遗留/生效提示：请刷新页面或重启 DeepSeek Harness 以加载最新构建的 `lib/` 客户端与服务端插件产物。

## v0.3.7 发布记录

- **版本**：`package.json` 与 `package-lock.json`（根字段及 `packages[""]`）版本统一更新至 `0.3.7`。
- **发布前验证**：`npm run typecheck`、`npm test`（含 `npm run build`，**857 项：853 通过、4 跳过、0 失败**）、`git diff --check` 及 `npm pack --dry-run`（96 个文件，435.2 kB 压缩 / 1.9 MB 解包）均退出码 **0**。
- **提交、标签与推送**：已完成。发布提交 `92a1b6b6606690f40c335cc700c3f965010a0383` 及标签 `v0.3.7` 均已推送至 `origin`，`git ls-remote --tags origin v0.3.7` 核验一致。
- **npm 发布状态**：当前环境 npm 登录凭证未通过认证（`npm whoami` 返回 `E401 Unauthorized`，`npm publish` 返回 `E404 Not Found - PUT https://registry.npmjs.org/dsh-worktree-groups`）。当前 npm 线上版本仍为 `0.3.6`，需由用户在本地终端执行 `npm login` 后运行 `npm publish` 完成发布。
