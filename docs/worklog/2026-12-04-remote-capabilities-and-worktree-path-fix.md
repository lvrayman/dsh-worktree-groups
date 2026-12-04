# 2026-12-04 修复远程能力透传缺失与远端新建 worktree 响应缺少 `worktreePath`

## 基本信息

- **日期**：2026-12-04
- **主题**：修复 `dsh-worktree-groups@0.2.0` 上游缺陷报告中的两处问题——客户端 `setTree` 白名单漏掉 `remoteCapabilities`，以及宿主 `/worktree-create` 远端委托响应缺少 `worktreePath`。
- **状态**：已完成

## 目标与范围

### 需求来源

上游缺陷报告 `UPSTREAM-REPORT-0.2.0.md`（环境：DSH `0.2.2-rc.5` / macOS / provider `@local/dsh-ssh-remote@0.1.0`，已实现 v3 契约 Phase 1 + Phase 2 五个写方法）。

### 缺陷与验收标准

1. **缺陷 1（客户端 `src/sidebar.tsx`）**：
   - 现象：`POST /dsh-worktree-groups/tree` 响应已返回 `remoteCapabilities`（五项全 `true`），但客户端 `reload()` 内 `setTree({ ... })` 按白名单重建 state 时未携带 `remoteCapabilities`，导致 `tree?.remoteCapabilities` 恒为 `undefined`，远程项目右键缺失「新建 worktree」、远程 worktree 右键缺失「移除 worktree」「打开目录」、未注册远程 worktree 悬浮 `+` 不可用。
   - **AC1**：客户端解析 `/tree` 响应写入 `setTree` 时，当 `body.remoteCapabilities` 为非空对象时必须原样保留到 `TreeResponse.remoteCapabilities`；当其缺失或非法时省略该字段（不破坏纯本地行为）。
   - **AC2**：经该解析逻辑产出的 `TreeResponse` 传入 `buildMenuItems` 后，远程项目具备 `new-worktree`、远程已注册 worktree 具备 `reveal` 与 `remove-worktree`、远程未注册 worktree 具备 `new-session`。
2. **缺陷 2（宿主 `src/routes.ts`）**：
   - 现象：`handleWorktreeCreate` 远端委托分支返回 `{ ok: true, path: createdPath }`，未返回客户端 `onCreated` 读取的 `worktreePath` 字段，导致新建远程 worktree 后新行不会自动展开。
   - **AC3**：`handleWorktreeCreate` 远端委托成功时，返回载荷同时包含 `path: createdPath`（保留兼容）与 `worktreePath: createdPath`（对齐本地分支与客户端 `onCreated` 契约）。

### 非目标

- 不改动 `package.json` 版本号或发布流程。
- 不改动 provider 侧约定（报告附注中的 `removeWorktree` 幂等注销与可选 `invalidate` 明确标注无需修改）。

## 计划与决策

1. **TDD 循环 1（缺陷 1）**：
   - 抽出并导出纯函数 `parseTreeResponse(body)`，让 `/tree` 响应白名单解析可直接做行为单测，并在 `test/remote-ui.test.mjs` 增加端到端菜单串联断言与 `setTree` 接线守卫。
   - 同时核查了下游 `mergeLiveSessions`（`src/live-merge.ts`）通过 `{ ...tree, projects, ungrouped }` 保留 `remoteCapabilities`，无二次丢弃。
2. **TDD 循环 2（缺陷 2）**：
   - 在 `test/remote-git-worktree.test.mjs` 的 `2026-12-03/AC11` 中补充 `body.worktreePath === '/remote/host-a/Kit-new'` 断言，在 `src/routes.ts` 远端委托分支同时返回 `path` 与 `worktreePath`。

## 执行与产物

- [src/sidebar.tsx](../../src/sidebar.tsx)：
  - 新增并导出 `parseTreeResponse(body)`，保留非空对象 `body.remoteCapabilities`（缺失时省略该键）。
  - `reload()` 中改为 `const parsedTree = parseTreeResponse(body); latestKnownProjects = parsedTree.projects; setTree(parsedTree)`。
- [src/routes.ts](../../src/routes.ts)：
  - `handleWorktreeCreate` 远端委托分支响应由 `{ ok: true, path: createdPath }` 更新为 `{ ok: true, path: createdPath, worktreePath: createdPath }`。
- [test/remote-ui.test.mjs](../../test/remote-ui.test.mjs)：
  - 新增 `2026-12-04/BUG1` 测试：覆盖 `parseTreeResponse` 保留/省略 `remoteCapabilities`、与 `buildMenuItems` 联动（远程项目 `new-worktree`、已注册远程 worktree `reveal`/`remove-worktree`、未注册远程 worktree `new-session`），以及 `reload()` 中 `setTree` 经 `parseTreeResponse` 接线的源码守卫。
- [test/remote-git-worktree.test.mjs](../../test/remote-git-worktree.test.mjs)：
  - 在 `2026-12-03/AC11` 中新增 `worktreePath` 回归断言。

## 验证证据

### TDD Red → Green 记录

1. **循环 1（缺陷 1：`remoteCapabilities` 透传）**：
   - Red：`node --test --test-name-pattern="2026-12-04" test/remote-ui.test.mjs` ⇒ `1 fail`（`AssertionError: src/sidebar.tsx 应导出 parseTreeResponse`，`actual: 'undefined', expected: 'function'`）。
   - Green：`node --test test/remote-ui.test.mjs` ⇒ `tests 7, pass 7, fail 0`。
2. **循环 2（缺陷 2：远端 `worktree-create` 缺 `worktreePath`）**：
   - Red：`npm run build && node --test --test-name-pattern="AC11" test/remote-git-worktree.test.mjs` ⇒ `1 fail`（`AssertionError: 远端创建响应必须包含 worktreePath 供客户端 onCreated 自动展开`，`actual: undefined, expected: '/remote/host-a/Kit-new'`）。
   - Green：`npm run build && node --test test/remote-git-worktree.test.mjs` ⇒ `tests 6, pass 6, fail 0`。

### 全量验证

- `npm run typecheck && npm test`（含 `npm run build` + `node --test`）：
  - `typecheck`：通过（0 errors）。
  - `build`：通过。
  - `node --test`：`tests 620, pass 616, fail 0, skipped 4`（4 条跳过为本机无 `/Applications/DSH Desktop.app` 的既有宿主导出表漂移哨兵）。

## 结果与后续

- 两处上游报告缺陷均已按 TDD 闭环修复并通过全量回归。
- 未执行项：本会话未在真实 SSH 远端主机上重新手工操作 UI（报告中已附真机同内容热修验证记录）；后续发版时按正常流程升级版本并重装即可覆盖本机热修。
