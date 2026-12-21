# 2026-12-21 大历史会话性能修复（已完成）

## 目标、方案与验收
根据用户 4032 会话实测与清单，在 [性能设计](../design/2026-11-14-perf-progressive-expand.md) 和 [接口](../INTERFACES.md) 基础上保持路由、路径授权与旧宿主兼容，不改变展示或安装配置。
1. 通过现有 liveStateOf 与侧栏边界验证 4036 条历史、138 行缺失状态不逐行枚举。快照索引、合并创建刷新、稳定重渲染、空闲远程跳过。
2. 通过路由和真实 Git 测试验证纯路径操作零会话列举、本地打开不等无关远程、变更只失效同仓。控制器成功走单源，异常回退；事件按会话增量刷新，保留 TTL 对账。
3. 快照只读共享，自动映射合并紧凑写，显式操作保持持久化顺序、外部变更与失败可恢复。
4. 各边界逐项 Red → Green，集成后检查差异、类型、构建和全量测试。响应协议与分页不在本次变更内。

## P0 会话行实时状态（2026-12-21，已完成）

- `src/live-state.ts` 复用 Map 和 byId 的原始索引，原 id 优先，未命中只查另一种拼法；`createLiveStateIndex` 为兼容的 entries 快照建表，`src/sidebar.tsx` 按快照引用用 useMemo 复用。新源布尔值优先，旧 pending 白名单与 completed 兜底保留。
- `npx tsc -p tsconfig.json && node --test --test-reporter=dot test/live-state.test.mjs` 逐轮 Red → Green：4036 条历史查 138 行时旧表枚举 138 次，Map 测例枚举 278 次，兼容快照测例枚举 279 次，侧栏未复用索引。分别修复后 26 项通过。
- 追加异常回退 Red：null 状态读取 pendingInteraction 抛错。修复时并行侧栏编辑出现 TS1005、TS1109，已通知负责者；改用 `npx tsc src/live-state.ts --target ES2023 --module NodeNext --outDir lib --strict --skipLibCheck && node --test --test-reporter=dot test/live-state.test.mjs`，27 项通过。侧栏修正后重新执行项目级 tsc 和上述定向测试，27 项通过，git diff --check 通过。共享构建及全量验证由集成阶段执行。
- 以下 Node 微基准仅测 138 次 liveStateOf，不含 React 或网络。修复前 46.40 / 44.30 / 43.79 ms，修复后 0.190 / 0.081 / 0.088 ms；回归门槛使用枚举次数，避免计时波动。

```sh
node --input-type=module <<'JS'
import {liveStateOf} from './lib/live-state.js'
const sessions={byId:Object.fromEntries(Array.from({length:4036},(_,i)=>['session-'+i,{}]))}
const input={status:new Map(),sessions}
for(let n=0;n<3;n++){const start=performance.now();for(let i=0;i<138;i++)liveStateOf(input,'session-'+i);console.log(performance.now()-start)}
JS
```

## P1 文件台账（2026-12-21，模块已完成）

- `src/ledger.ts` 增加可选 `readView()`、`updateAuto()`、`flush()`，兼容旧存储。快照共享冻结节点，`read()` 仍返回独立副本。自动变更即时可见，防抖 250 ms，连续更新最迟 1 秒安排提交。只保留基线与最新值，显式 `update()` 连同未写变更立即提交，`write()` 全量替换。保留原子写、权限和尾换行，按本次格式要求将两空格缩进断言更新为紧凑 JSON 精确匹配。
- 检测到外部版本变化时按基线合并，字段冲突以外部值为准，保留远端项目。失败后保留待写状态，可由下次更新或 `flush()` 重试。未引入跨进程锁，最终检查到 rename 之间的并发写仍可能冲突，异常退出可能丢失未提交的自动映射。
- `test/ledger.test.mjs` 逐项 Red → Green。先用 `npx tsc -p tsconfig.json` 编译，运行 `node --test --test-reporter=spec test/ledger.test.mjs`。依次复现缩进不符、缺少共享读取和自动更新、显式更新遗漏待写数据、外部项目不可见、首次写前快照引用不稳定、远端字段丢失、等长保留时间替换后读到旧值。逐项修复后通过数为 19、20、21、22、23、24、25、26，含临时文件写失败重试。并行编辑侧栏曾暂时阻断编译，复跑编译与 26 项测试均通过，`npm run typecheck`、指定文件 `git diff --check` 通过。完整构建和全量回归由集成阶段统一执行。

## P2 侧栏刷新与渲染（2026-12-21，模块已完成）

- `src/sidebar.tsx` 按翻译 seat 缓存译函数。四处本地会话创建与宿主结构信号共用 220 ms 防抖，首拉、仅 pending 清空不另排请求。工作树已建但未取得 workspaceId 时仍立即刷新。首拉、单在途加尾随、轮询和聚焦机制保留。超过防抖窗口的新变化仍可触发刷新。
- 新建工作树弹窗及容器行使用 React.memo，回调经稳定引用读取最新动作；容器比较包含操作显隐与拖拽标记。`src/ds-remote-section.tsx` 在没有固定且已连接的主机或插件不可用时跳过实时叠加，保留发现与恢复通道。
- Red → Green 逐项执行 `node --test test/sidebar-perf-wiring.test.mjs`，先后检出翻译引用不稳定、四处立即刷新、弹窗及容器未 memo、缺少清空回执判断，依次修复。弹窗接线曾放错位置，纠正后类型检查通过。`node --test --test-name-pattern=P2 test/ds-remote-section.test.mjs` 先在未固定主机时观察到枚举，修复后未固定、断开与已连接三种情况均符合预期。
- 最终 `npx tsc -p tsconfig.json --noEmit`、指定文件 `git diff --check` 通过，`node --test test/*wiring*.mjs test/row-memo.test.mjs test/ds-remote-section.test.mjs` 149 通过、1 项宿主契约跳过、0 失败。完整构建与全量验证由集成阶段执行。
- UI/UX 源码审查：搜索和添加工作区入口常显，Git 项目从菜单创建工作树，在工作树行用加号新建会话。右键、悬停按钮、无障碍名称、主题变量与原行为一致。加载错误可重试，注册警告与忙碌态分开呈现。既有悬停按钮未悬停时透明，键盘焦点可发现性有风险。未操作运行中的插件或修改配置，未验证实际请求次数、React 重绘次数、键盘交互、主题和视觉效果。

## 本机路径与树路由（已完成）

- 基线 `npm run build` 成功。Node Proxy 对 4036 条记录计数，两轮 138 行各触发 138 次枚举（132.51、125.22 ms），改后为 0 次（0.27、0.11 ms）。探针本身增加耗时，另见上方无探针数据。
- `test/perf.test.mjs` 用 `node --test --test-name-pattern=… test/perf.test.mjs` 复现每个行为，修改 `src/routes.ts` 后先 `npx tsc -p tsconfig.json` 再定向回归。路径与归档最初控制器、持久化各列举 6 次，改后均为零。真实 Git 创建和移除最初触发控制器总计 3 次，按仓清理改后总计 1 次，树立即反映增删。
- 本地打开及分支查询各复现一次离线 facts 请求，修复后均为零。沿用本机已知路径优先，未知路径再查远端；Tier 2 网关依赖会话 cwd 推导仓库，保留该远端列表。`node --test test/remote-git-worktree.test.mjs test/routes.test.mjs` 93 项通过，扩展至分支等路径后又复跑远端 6 项通过。
- 自动台账写盘测试冻结定时器，最初 `/tree` 返回时文件已经有新项目。改后释放路由才见磁盘记录，定向 PERF2 和卸载测试 3 项通过。HTTP 自动更新使用延迟写，显式操作和直接构建保留原有等待语义。
- `docs/INTERFACES.md`、`docs/PRD.md` 及总索引已更新。保留任务开始时已有的 12 月 14 日工作记录与索引。

## P0/P1 宿主会话单源与增量缓存（2026-12-21，模块已完成）

- 核对 Desktop 0.3.0-rc.4 安装包。`dsh-api-session-controller/lib/index.js` 2683–2746、2835–2876、3684–3704、3750–3755 显示 `list({}, signal)` 经 `sessionQuery.listSessions` 合并活会话和持久化数据，再由 `remoteAccess` 过滤。目录已删除但有 cwd 字符串的历史仍入列，完全无 cwd 字段的冷会话不在正常控制器结果中。非空且各项 id、时间有效且无重复的结果直接使用。旧测试要求空表也查孤儿，因此空表、异常、坏数据仍走持久化兜底。补入行检查访问权限。
- `src/activity.ts` 对 session/created、session/disposed、api-session/added、api-session/removed 按 ctx 和原始 id 去重，活动与成员记录各有 4096 上限，事件回调不做 I/O。`src/routes.ts` 用 sessions.list、sessionQuery.getListMetadata 和 sessionProjections.getProjections 读取活会话，按 agents 状态更新，保留祖先传播和 30 秒对账。退出内存不代表删除，按 `sessionPersistence.stat(id, { signal })` 及 `getProjectionsFromCache` 补齐两次轮询间创建又退出的持久化会话。安装包依据为 `dsh-session-store/lib/index.js` 1340–1386、`dsh-session-projection/lib/index.js` 251–278、339–360 及 `dsh-session-persistence-jsonl/lib/index.js` 2678–2715。旧宿主缺必要成员信息时重列，漏事件或投影不可用时可能等到 TTL 对账。
- `npx tsc -p tsconfig.json && node --test test/session-cache.test.mjs` 逐项 Red → Green。4032 行多一次持久化列举，普通事件多一次控制器列举，新增行未出现，降级误入无权行，旧宿主运行态未更新，轮询间短命会话漏行，API 单独通知未生效。逐项修复后 7 项通过。`test/perf.test.mjs` PERF1 旧调用次数断言观察到持久化 0 次，按新单源要求同时精确断言控制器和持久化计数。
- `npx tsc -p tsconfig.json && node --test test/{activity,session-cache,routes,perf}.test.mjs` 116 项通过，`npm run typecheck` 与指定文件 `git diff --check` 通过。完整构建和全量验证由集成阶段统一执行。未安装或重载插件，未查实时注册或测量用户实际历史。

## 集成验证与限制

- [宿主契约补充](../HOST-CONTRACTS.md) 记录桌面 0.3.0-rc.4 的读取范围。未更改用户配置或安装插件。
- 首轮 `npm test` 与旧宿主运行态用例的 Red 重叠，观察到缺少活会话列表时运行态未更新。单项回归也复现了两次轮询间的短命会话遗漏和 API 单独通知未生效。修复后 `npm test`（含 `npm run build`）904 项，900 通过、0 失败、4 跳过。跳过项依赖旧桌面安装路径的图标、渲染及 ui-workspace 契约；可移植渲染烟测通过。`npm run typecheck` 和 `git diff --check` 通过。
- 用 Node 在当前仓库只读 Git，以 4032 条内存控制器摘要和内存台账调用 `buildTreePayload`（`reuseSessions: true`）并 JSON 序列化。最终一次冷启动、热读、记录活动、新增活会话、再读分别 34.42、3.64、3.74、6.08、4.11 ms。总共一次控制器列举、零次额外持久化列举，自动归属记录由 4032 增至 4033。此数据不含宿主扫盘、网络和 React。
- 保留完整树响应，合成数据约 825 KB；ETag 失配时仍有传输和客户端解析成本。未用用户真实历史做端到端计时，未实测桌面帧率。延迟写盘、旧宿主缺元数据和 30 秒对账的限制见前文。

## 2026-12-21 发布 v0.3.12

用户要求 push、publish。延续仓库补丁版本与 master、v 标签惯例，npm latest 已核实为 0.3.11。只发布本轮优化，排除原有 12 月 14 日记录与索引。验收包括构建、类型、回归、包内容、远端引用和 npm 完整性。首次查询 GitHub 遇到 TLS 连接失败，继续核查。
- GitHub 连接恢复，核实远端 master 为 c1af1b7。`npm run typecheck`、`npm test` 通过（900 通过、4 项旧宿主检查跳过）。`npm pack --ignore-scripts --json --pack-destination lib` 使用刚完成测试的构建，核对发布包入口与清单。
- `git push --atomic origin master refs/tags/v0.3.12` 成功，`git ls-remote` 确认两者指向 7ca6c43。npm 发布受账号双重认证阻塞。`npm publish` 返回 EOTP，两次浏览器认证均等待至回调 E404，复查 `npm view` 显示 latest 仍为 0.3.11、0.3.12 尚不存在。可在已登录的交互终端执行 `npm publish ./lib/dsh-worktree-groups-0.3.12.tgz --access public --tag latest --registry=https://registry.npmjs.org/` 并完成浏览器认证。
