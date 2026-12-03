# 2026-12-03 远程 git 工作区以 worktree 展示（v3 契约）

## 基本信息

- **日期**：2026-12-03
- **主题**：接入只读事实源服务 `remoteRepoFacts`（Phase 1）与可选写操作委托（Phase 2），使远程 git 工作区在侧栏树中以「项目 → worktree → 会话」形态展示，并加齐路由守卫、台账隔离、D18 保护与客户端动作 gating。
- **状态**：已完成

## 目标与范围

### 需求来源

来自 `@local/dsh-ssh-remote` 侧提供的 v3 契约草案 `REMOTE-GIT-WORKTREE-CONTRACT.md`（对接已落地的 `remoteRepoFacts` 服务，含 Phase 1 只读 `facts()` 与 §9 Phase 2 可选写方法）。

### 核心目标

1. **只读事实源接缝（`src/remote-repo-facts.ts`）**：
   - 通过 `ctx.get('remoteRepoFacts')` / 属性回退获取可选服务 `remoteRepoFacts`；缺失或无远程工作区时返回 `undefined`（100% 兼容 0.1.7）。
   - 严格形状校验（单条非法丢弃，绝不整包失败；`hostId` 非空且不含 `|`）。
   - 进程内缓存：键含 `hostId`、工作区 `workspaceId`、`path` 与 `remote.status`（避免断线→重连返回过期缓存）；`state === 'ok'` 正缓存 30 s，`state !== 'ok'` 或超时/抛错负缓存 15 s；单次硬超时 2.5 s，`facts()` 永不抛错。
   - 特性探测 `detectRemoteRepoCapabilities(service)`：识别可选 Phase 2 方法（`branches` / `createWorktree` / `removeWorktree` / `reveal` / `ensureWorkspace`）。
2. **项目归组与侧限定查表（`src/projects.ts`）**：
   - 引入纯函数 `sideOfWorkspace`、`sideOfRepoKey`、`routeKeyOf`（本地裸 path，远端 `${hostId}|${path}`）。
   - `buildPathIndex`、`orderProjectKeys`、`buildProjects`、`assignSession` 全面按 side 查表，支持：
     - 远程 git 工作区生成 `isGit: true` 项目与 worktree 子行，透传 `remote`；
     - 未注册的远程 worktree 路径上的会话也能通过 `cwd` 归入对应远程 worktree；
     - 本机与远端同路径各自成仓（`/p/.git` 与 `ssh:a|/p/.git`），本地优先不回归；
     - 非 git 远程工作区或 provider 离线/缺席时，继续走规则 2c 平铺降级。
3. **宿主快照、台账隔离、D18 保护与路由守卫/委托（`src/routes.ts`、`src/ledger.ts`）**：
   - `collectSnapshot` 中将 `loadRemoteRepoFacts` 与本地 `scanRepos` 并行执行；远端仓以 `${hostId}|${commonDir}` 并入 `repos`，但不进入本机可执行白名单 `knownWorktreePaths` / `knownRepoPaths` / `mainPathByKnownPath`，也不进入 D18 的 `nonMainWorkspacePaths`。
   - `updateLedger`：远端仓不写入 `ledger.projects`（保证 `projects` 不含 `|` 键，不触发下一轮本机 `scanRepos`），改写入可选顶层字段 `remoteProjects`；Phase 1 不为远程会话写 `ledger.sessions`。
   - 五条路由（`/worktree-branches`、`/worktree-create`、`/worktree-remove`、`/reveal`、`/workspace-open`）统一校验远端路径：
     - provider 未实现对应 Phase 2 方法时一律返回 `400 { ok: false, code: 'REMOTE_PATH_UNSUPPORTED', message }`，且 0 次调用本机 `runGit` / `registry.delete` / `registry.create` / `revealPath`；
     - provider 实现了对应 Phase 2 方法时按 side 委托转发（含 `needsForce` 透传与写后清缓存），且永不调用本机 `registry.delete`。
   - `TreePayload` 仅在存在远程项目且 provider 支持至少一项 Phase 2 写能力时附带可选 `remoteCapabilities`；否则省略该键，保证纯本地 / 无 provider 场景下载荷与 0.1.7 逐字节一致。
4. **客户端动作 gating 与词条（`src/sidebar.tsx`、`src/locales.ts`）**：
   - `ProjectExtra` 与 `WorktreeExtra` 透传 `remote`；
   - 只读远程项目隐藏项目菜单 `MENU.newWorktree`；只读远程 worktree 隐藏 `MENU.reveal`、`MENU.removeWorktree`，未注册时隐藏 `MENU.newSession` 与悬浮 `+`；当 `remoteCapabilities` 对应项为 `true` 时按能力放行；
   - `src/locales.ts` 新增 `remote.worktreeReadOnly` 与 `remote.worktreeOffline`。

### 验收标准（映射自契约 §6）

- AC1：远程 git 工作区产出 `isGit: true`、`worktrees`、`remote`、`flatSessions: []`。
- AC2：远程会话按 `cwd` 归入对应 worktree（含未注册 worktree），`ungrouped` 为 0。
- AC3：无 provider 时的纯本地 `TreePayload` 与 0.1.7 逐字节一致。
- AC4：本机与远端同路径各自成仓（`/p/.git` 与 `ssh:a|/p/.git`），互不覆盖。
- AC5：provider 超时 / 抛错 / `offline` ⇒ 降级平铺，且 `workspaceRegistry.delete` 调用 0 次。
- AC6：只读模式下 `/worktree-remove` 拒绝远端路径 ⇒ `400 REMOTE_PATH_UNSUPPORTED`，`delete` 0 次，`runGit` 0 次。
- AC7：只读模式下 `/worktree-create`、`/worktree-branches`、`/reveal`、`/workspace-open` 均拒绝远端路径 ⇒ `400 REMOTE_PATH_UNSUPPORTED`，不产生本机目录、不注册本地工作区。
- AC8：远端仓不进入 `ledger.projects`（不含 `|` 键），下一轮不对其调用本机 `scanRepos`。
- AC9：非 git 远程工作区仍走规则 2c 平铺。
- AC10：客户端 `remote` 项目/worktree 菜单与悬浮动作 gating 正确，本地行零回归。
- AC11（Phase 2 扩展）：当 provider 提供可选写方法时，5 条路由正确委托转发，客户端对应能力按 `remoteCapabilities` 放行。

### 非目标

- 不改动对外载荷 `workspaceByPath` 的键形态（留给 v2 同路径共存）。
- 不实现远端 worktree 被删后的 `remoteProjects.sessions` 历史桶归位（契约 §4.2.5 Q4 明确后置）。
- 不在真实远端主机上做破坏性手工测试（真机联调留作人工验收项）。

## 计划与决策

1. **TDD 切分**：
   - Slice 1：`src/remote-repo-facts.ts` + `test/remote-repo-facts.test.mjs`
   - Slice 2：`src/projects.ts` + `src/ledger.ts` + `test/projects.test.mjs`
   - Slice 3：`src/routes.ts` + `test/routes.test.mjs`（覆盖 AC1–AC9 与 Phase 2 委托）
   - Slice 4：`src/sidebar.tsx` + `src/locales.ts` + `test/remote-ui.test.mjs` + `test/locales.test.mjs`
2. **关键决策**：
   - D1：采用独立服务名 `remoteRepoFacts`（与 `@local/dsh-ssh-remote` 已实现服务对齐）。
   - D2：内部查表使用 `routeKeyOf(side, path)`，对外 `workspaceByPath` 保持裸 path。
   - D3：provider 离线/失败时按 v1 平铺，保留状态点。
   - D5：远端仓台账写入可选顶层 `remoteProjects`，不污染 `projects`。
   - Phase 2 兼容：通过 `remoteCapabilities` 特性探测实现 Phase 1 只读守卫与 Phase 2 写委托的无缝共存。

## 执行与产物

### 代码变更

- [src/remote-repo-facts.ts](../../src/remote-repo-facts.ts)（新增）：
  - 实现 `getRemoteRepoFactsService`、`loadRemoteRepoFacts`、`clearRemoteRepoFactsCache`、`detectRemoteRepoCapabilities`。
  - 服务名 `remoteRepoFacts`，对响应做逐条形状校验（非法 `hostId` 含 `|` 或字段缺失单条丢弃），按 `hostId + workspaceId/path/remote.status` 构造缓存键（正缓存 30 s、失败负缓存 15 s、硬超时 2.5 s，`facts()` 永不 reject）。
- [src/types.ts](../../src/types.ts)：新增 `RemoteRepoCapabilities` 类型（Phase 2 可选能力声明）。
- [src/ledger.ts](../../src/ledger.ts)：`LedgerData` 新增可选顶层键 `remoteProjects?: Record<string, LedgerProject>`，与本地 `projects` 隔离。
- [src/projects.ts](../../src/projects.ts)：
  - 新增并导出 `sideOfWorkspace`、`sideOfRepoKey`、`routeKeyOf`；`BuildProjectsInput` 新增可选 `remoteByRepoKey`。
  - `buildPathIndex`、`orderProjectKeys`、`assignSession`、`buildProjects` 全面按 side 查表，支持未注册远端 worktree 会话按 `cwd` 归组、同路径本机+远端各自成仓并各自关联正确的 `workspaceId`、git 项目节点透传 `remote`、非 git 远程工作区继续走规则 2c 平铺、远端仓不参与本机 `looksLikeWorktreeOf` 启发。
- [src/routes.ts](../../src/routes.ts)：
  - `collectSnapshot` 中将 `loadRemoteRepoFacts` 与本机 `scanRepos` 并行执行；远端仓以 `${hostId}|${commonDir}` 并入 `repos`，但不混入本机可执行白名单（`knownWorktreePaths` / `knownRepoPaths` / `mainPathByKnownPath`）与 D18 `nonMainWorkspacePaths`。
  - `updateLedger` 将远端仓写入 `remoteProjects`（`projects` 永不含 `|` 键），Phase 1 不为远程会话写 `ledger.sessions`。
  - `TreePayload` 仅在存在远程项目且 `remoteRepoFacts` 提供 Phase 2 写方法时附带 `remoteCapabilities`，否则省略键以保持纯本地/无 provider 时与 0.1.7 逐字节一致。
  - 抽出并导出 `handleWorkspaceOpen`，与 `handleWorktreeBranches`、`handleWorktreeCreate`、`handleWorktreeRemove`、`handleReveal` 共 5 条路由统一增加 `resolveRemoteRouteTarget` 守卫：只读 provider 回 `400 { ok: false, code: 'REMOTE_PATH_UNSUPPORTED' }` 且 0 次碰本机 `runGit`/`registry.create`/`registry.delete`/`revealPath`；Phase 2 provider 按方法探测委托转发（含 `needsForce` 透传、写后清缓存，且永不调用本机 `registry.delete`）。
- [src/sidebar.tsx](../../src/sidebar.tsx)：
  - `TreeResponse` 新增可选 `remoteCapabilities`；`ProjectExtra` / `WorktreeExtra` 新增可选 `remote` 并导出 `buildTreeView`。
  - 抽出并导出 `buildMenuItems`，对远程项目/worktree 按只读与 `remoteCapabilities` 门控 `newWorktree` / `reveal` / `removeWorktree` / 未注册 `newSession`；同步门控 worktree 悬浮 `+` 按钮。
- [src/locales.ts](../../src/locales.ts)：新增 `remote.worktreeReadOnly` 与 `remote.worktreeOffline` 词条。

### 新增与更新测试

- [test/remote-repo-facts.test.mjs](../../test/remote-repo-facts.test.mjs)（新增）：RF1–RF5（服务缺失/空工作区、形状校验与逐条丢弃、缓存键含 `remote.status` 与 30 s TTL、异常/超时折算 `offline` 与 15 s 负缓存、同主机多路径去重与 Phase 2 能力探测）。
- [test/projects.test.mjs](../../test/projects.test.mjs)：新增 P1–P3（远程 git 仓 worktree 与未注册 worktree 会话归组、同路径本机+远端各自成仓与 `workspaceId` 隔离、非 git 规则 2c 与已消失远端 worktree 落未分组）。
- [test/remote-git-worktree.test.mjs](../../test/remote-git-worktree.test.mjs)（新增）：覆盖 AC1–AC9 与 AC11（端到端 `collectSnapshot`/`buildTreePayload`、台账隔离、D18 保护、5 条路由只读 400 `REMOTE_PATH_UNSUPPORTED` 守卫、Phase 2 5 条路由委托转发与 `needsForce` 透传）。
- [test/remote-ui.test.mjs](../../test/remote-ui.test.mjs)：新增 AC10（`buildTreeView` 透传 `remote`、`buildMenuItems` 只读与 Phase 2 能力 gating、本地零回归）。
- [test/locales.test.mjs](../../test/locales.test.mjs)：新增 `remote.worktreeReadOnly` / `remote.worktreeOffline` 校验。

## 验证证据

### TDD Red → Green 记录

1. **Slice 1（`src/remote-repo-facts.ts`）**：
   - Red：`node --test test/remote-repo-facts.test.mjs` ⇒ `ERR_MODULE_NOT_FOUND`（`lib/remote-repo-facts.js` 尚未存在）。
   - Green：`npm run build && node --test test/remote-repo-facts.test.mjs` ⇒ `5 tests, 5 pass, 0 fail`。
2. **Slice 2（`src/projects.ts` + `src/ledger.ts`）**：
   - Red：`node --test --test-name-pattern="2026-12-03" test/projects.test.mjs` ⇒ `3 tests, 0 pass, 3 fail`（P1/P2/P3 按预期失败）。
   - Green：`npm run build && node --test test/projects.test.mjs` ⇒ `42 tests, 42 pass, 0 fail`。
3. **Slice 3（`src/routes.ts`）**：
   - Red：`node --test test/remote-git-worktree.test.mjs` ⇒ `SyntaxError`（`handleWorkspaceOpen` 未导出，集成尚未实现）。
   - Green：`npm run build && node --test test/remote-git-worktree.test.mjs` ⇒ `6 tests, 6 pass, 0 fail`。
4. **Slice 4（`src/sidebar.tsx` + `src/locales.ts`）**：
   - Red：`node --test --test-name-pattern="2026-12-03" test/locales.test.mjs test/remote-ui.test.mjs` ⇒ `2 tests, 0 pass, 2 fail`。
   - Green：`npm run build && node --test test/locales.test.mjs test/remote-ui.test.mjs` ⇒ `19 tests, 19 pass, 0 fail`。

### 全量验证

- `npm run typecheck`：通过（0 errors）。
- `npm test`（含 `npm run build` + `node --test`）：`tests 619, pass 615, fail 0, skipped 4`（4 条跳过均为本机无 `/Applications/DSH Desktop.app` 的既有宿主导出表漂移哨兵）。

## 结果与后续

- `REMOTE-GIT-WORKTREE-CONTRACT.md` v3 的 Phase 1（只读 `remoteRepoFacts` 展示、台账隔离、D18 保护、5 条路由守卫、客户端菜单 gating）与 Phase 2（§9 可选写方法按能力探测委托转发）均已实现并通过全部 16 条新增自动化测试与全量回归。
- **未执行 / 残留项**：真机联调（契约 §6 用例 11：在真实 SSH 远端主机上增删 worktree 并观察断线 5 s 内退化为平铺 + 红点、重连后恢复）未在本次自动化会话中执行，需在装配 `@local/dsh-ssh-remote` 的 DSH Web 环境中手工验收。
