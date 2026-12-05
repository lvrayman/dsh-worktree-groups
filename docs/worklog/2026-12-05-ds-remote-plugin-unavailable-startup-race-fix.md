# 工作记录：修复固定远程主机插件启动竞态与粘滞错误

## 1. 基本信息

- **日期**：2026-12-05
- **主题**：T-8，修复固定 Remote Host 行误报插件未安装、错误不随服务恢复清除的问题。
- **状态**：已完成
- **需求依据**：已确认本机桌面端启动后固定主机出现或残留安装提示；根因包括路由先于 `dshRemoteClient` 注册、错误永久保留、服务查找及能力诊断粗糙。
- **相关契约与设计**：[接口契约 §1.8](../INTERFACES.md)、[固定远程分区设计](../design/2026-12-04-ds-harness-remote-section.md)、[ADR-0001](../adr/0001-inline-remote-session-view.md)。

## 2. 目标、范围与验收

- 将 Cordis 服务未注册、客户端未就绪和具体客户端能力缺失分为三个稳定错误码；`ctx.get()` 未命中时检查 `ctx.root.get()`。
- 固定主机挂载遇插件/客户端未就绪时执行有界约 11 秒退避，不在宽限期显示安装提示；恢复后同步状态并清理过期错误。
- 仅自动清理可用性/连接类旧错误，保留写操作错误；聚焦恢复时刷新处于可用性错误的固定主机。卸载、模式切换、固定主机变更时取消 timer，并防止陈旧回调回写。
- 测试覆盖 bridge 错误分类/root 兜底，前端恢复/耗尽/清理与 locales 映射；最终 `npm run typecheck`、`npm run build`、`npm test` 全部通过。
- 非目标：重启用户 DSH、修改 `~/.dsh`、联网或改动任务范围外文件。

## 3. 设计取舍与测试边界

- 插件服务 `dshRemote` 是否存在可区分“插件未启用”与“客户端初始化尚未完成”；只有后者需要短暂恢复机会。
- 重试仅包围初始 `/hosts` 读取，不自动重放连接或写操作。间隔为 `[500, 1000, 1500, 2000, 3000, 3000]` ms。
- 反馈按来源分类后清理：可用性、连接类可按成功事件清除；写操作反馈只允许用户关闭或同类操作重试清理。
- 组件测试使用公开渲染行为和请求结果验证，不依赖私有方法调用顺序。

## 4. 计划

1. 更新本文、接口契约、设计与总索引。
2. 依次为每项行为添加回归测试，运行真实 Red，再做最小 Green。
3. 执行全量类型检查、构建和测试，审查 diff 与工作区状态。
4. 补齐下方执行记录及证据。

## 5. 执行与产物

- `src/ds-remote-bridge.ts`：`getDsRemoteClient` 通过 Cordis `get`/属性安全查找 ctx 与 `ctx.root`；新增 `REMOTE_CLIENT_UNAVAILABLE`、`REMOTE_CAPABILITY_UNAVAILABLE`；按当前操作区分插件、客户端服务及缺少 `devices` / `runSessionTool` / 连接路径 / `withToolRemote` / `setMode` 能力。连接保留既有兼容路径：`connection.connect` 与 `discoverToolWorkspaces` 至少一项存在即可。
- `src/ds-remote-section.tsx`：首次挂载 GET `/hosts` 遇插件/客户端未就绪时按 `[500, 1000, 1500, 2000, 3000, 3000]` ms 有界重试；卸载、完整 Remote 模式切换、固定主机集合变化会清理 timer；异步结果受 `cancelled` / 请求 generation 保护。失败查询不触发自动连接。可用 hosts 查询清除所有过期可用性反馈及已连接主机连接错误；开始/成功重连仅清理当前主机可恢复错误；写操作错误保留。聚焦/重新可见时对有可用性反馈的固定主机 GET `/hosts` 并恢复。
- `src/locales.ts`：补齐客户端未就绪与具体能力缺失的中英文文案；`remoteError` 按新错误码映射。
- `test/ds-remote-bridge.test.mjs`：新增 root 查找、客户端未就绪、缺少 devices/setMode 能力及两服务均缺失的行为覆盖。
- `test/ds-remote-section.test.mjs`：新增启动中恢复、重试耗尽准确反馈、聚焦恢复与新文案覆盖；保留既有手动 dismiss 测试。
- 文档：本记录、`docs/INTERFACES.md`、本设计文档与 `docs/README.md` 索引已同步。

## 6. 验证证据

- **Red**：`npm run build && node --test test/ds-remote-bridge.test.mjs test/ds-remote-section.test.mjs` → 退出码 **1**。构建成功；定向测试 **69 项，65 通过、4 失败**。失败分别是 ctx.root 未回退、仅有 `dshRemote` 错误码仍误分类、启动挂载没有重试、缺失新 locale key；均是预期行为缺失，不是语法或环境失败。
- **定向 Green**：`npm run build && node --test test/ds-remote-bridge.test.mjs` → 退出码 **0**，bridge **16/16** 通过；`node --test test/ds-remote-section.test.mjs` → 退出码 **0**，当时 section **53/53** 通过。另运行重试耗尽测试，`node --test --test-name-pattern='startup retry exhaustion' test/ds-remote-section.test.mjs` → 退出码 **0**，1/1，通过；该测试实测约 11.3 秒退避窗口。
- **最终全量**：`npm run typecheck` → 退出码 **0**；`npm run build` → 退出码 **0**；`npm test` → 退出码 **0**，**801 tests, 797 pass, 0 fail, 4 skipped**。`npm test` 内含构建后全量 `node --test`。
- **补充检查**：`git diff --check` → 退出码 **0**。`git status --short` 仅列本任务限定的 8 个已修改文件及新增 worklog；构建生成的 `lib/` 产物被忽略，未出现在状态列表。

## 7. 结果与风险

- **状态**：已完成；文档、测试和实现保持一致。
- **未验证场景**：未重启或操作用户 DSH 进程，未对真实桌面客户端做人工视觉验收（本任务约束禁止重启）；运行时效应由组件测试与全量测试覆盖。
- **残留**：无挂起进程或定时作业；无任务范围外文件改动。

## 8. T-8-R 返工：处理 T-9 独立审查发现

- **审查发现**：T-9 标记 3 项阻塞与 1 项文档问题：Cordis root getter 可能抛错；`/hosts` 陈旧响应会清理错误并提交状态；聚焦恢复返回后未复核主机固定状态；设计文档规则序号重复。
- **返工改动**：`getCordisService` 先验证 `ctx`，root getter 在 `try/catch` 内读取，并仅将对象型且不等于 ctx 的 root 加入查找；`readHosts` 以生命周期有效性和 hosts 快照代际保护错误清理及数据提交，路由能力发现继续使用其原有响应序号契约；focus 恢复另用请求代际、挂载/模式检查和最新 pinned host/ref、连接与显式断开复检；补足卸载、完整 Remote 切换和取消固定的测试 harness 行为。设计规则序号改为 1–7 连续编号。

### T-8-R Red → Green 证据

- **Red 1**：`npm run build && node --test --test-name-pattern='safely handles non-object|stale hosts success|late host responses after unmount|focus recovery does not reconnect' test/ds-remote-bridge.test.mjs test/ds-remote-section.test.mjs` → 退出码 **1**，**4 项测试、0 通过、4 失败**。明确复现 null ctx 读取异常、陈旧响应清除新连接错误、卸载后 1 次状态写入、取消固定后仍发出 `/connect`。构建退出码 0。
- **Red 2（full mode）**：以旧行为变体移除 readHosts 反馈清理的 `latest` / 模式守卫，执行 `npm run build` → 退出码 **0**，`node --test --test-name-pattern='late hosts response after switching to full remote mode' test/ds-remote-section.test.mjs` → 退出码 **1**，**1 项失败**（迟到响应造成 14 次写入，切模式时基线为 13）；随后恢复受保护实现。
- **Green 定向**：`node --test --test-name-pattern='T-34 concurrent host reads|T-37 older valid routes|pending automatic restore|stale hosts success|late host responses after unmount|focus recovery does not reconnect|successful hosts refresh preserves|late hosts response after switching' test/ds-remote-section.test.mjs` → 退出码 **0**，**9/9 通过**；保留既有并发路由发现语义。
- **最终验证**：`npm run typecheck` → 退出码 **0**；`npm run build` → 退出码 **0**；`npm test` → 退出码 **0**，**807 项，803 通过、0 失败、4 跳过**；`git diff --check` → 退出码 **0**。
- **返工涉及文件**：`src/ds-remote-bridge.ts`、`src/ds-remote-section.tsx`、`test/ds-remote-bridge.test.mjs`、`test/ds-remote-section.test.mjs`、`docs/design/2026-12-04-ds-harness-remote-section.md` 与本工作记录；未触碰其他文件。构建产物 `lib/` 被忽略。

## 9. T-8-R2 返工：过滤陈旧启动主机响应

- **审查发现（T-9-R）**：启动 effect 检查 `cancelled` 和 `result.current`，但遗漏 `result.latest`。启动 `/hosts` 请求挂起期间若 picker 或其他快照读取已先完成，旧响应仍可覆盖新主机快照、触发连接，或使旧客户端错误进入退避重试。
- **Red**：`npm run build && node --test --test-name-pattern='newer hosts read makes the startup request irrelevant' test/ds-remote-section.test.mjs` → 退出码 **1**。新增测试先完成更新的 picker hosts 读取，再释放旧启动响应；旧成功响应触发了不应有的 `/connect`，测试失败。构建退出码 **0**。测试同时覆盖旧 `REMOTE_CLIENT_UNAVAILABLE` 响应不覆盖新健康状态、不重新开始退避。
- **Green**：启动 effect 在处理响应体、状态、错误、重试和自动连接前新增 `!result.latest` 退出；当前有效的 host picker 快照会水合固定主机状态，维持既有并发读取契约。重跑同一定向命令 → 退出码 **0**，**1/1 通过**（测试覆盖旧成功与旧错误两种响应）。
- **T-8-R2 最终验证**：`npm run typecheck` → 退出码 **0**；`npm run build` → 退出码 **0**；`npm test` → 退出码 **0**，**808 项，804 通过、0 失败、4 跳过**；`git diff --check` → 退出码 **0**。

## 10. T-8-R3 返工：picker loading 独立代际

- **审查发现（T-9-R2）**：picker A 的 `finally` 依赖全局 hosts 快照序号。picker A 在途时若非 picker 的 hosts 查询 B 完成并推进序号，A 的结果会被判为陈旧，`finally` 又无法关闭 loading，picker 会一直显示加载中。
- **测试设计**：初始 hosts 查询失败建立可用性反馈；picker A 挂起期间触发 focus 恢复查询 B，B 返回新的 picker 主机数据；最后释放 A 的旧响应，检查 loading 结束且 B 的数据仍显示。
- **Red**：`npm run build && node --test --test-name-pattern='picker response superseded by a focus refresh' test/ds-remote-section.test.mjs` → 退出码 **1**；构建退出码 **0**，定向测试 **1 项失败**，失败断言为 picker loading 未结束。
- **Green**：新增 `pickerRequestSeqRef`；每次打开 picker 递增独立代际。catch 仅由当前 picker 请求写错误；finally 在组件仍挂载且 picker 代际未变时关闭 loading，不受其他 `/hosts` 请求序号影响。陈旧 picker 响应仍不能覆盖新的 `discoveredHosts`。`node --test --test-name-pattern='picker response superseded by a focus refresh' test/ds-remote-section.test.mjs` → 退出码 **0**，**1/1 通过**；启动快照与 picker loading 两项回归合跑 → 退出码 **0**，**2/2 通过**。
- **T-8-R3 最终验证**：`npm run typecheck` → 退出码 **0**；`npm run build` → 退出码 **0**；`npm test` → 退出码 **0**，**809 项，805 通过、0 失败、4 跳过**；`git diff --check` → 退出码 **0**。`git status --short` 仍仅列 T-8 范围文件和 worklog；`lib/` 构建产物被忽略。

## 11. 发布（v0.3.3）

- **范围**：包含既有提交 `d21f697` 与本记录所述固定 Remote Host 启动竞态、陈旧错误清理修复。
- **版本**：`package.json` 与 `package-lock.json` 根版本更新至 `0.3.3`。
- **发布前验证**：`npm run typecheck`、`npm run build`、`npm test`（809 项：805 通过、4 跳过）、`npm pack --dry-run`（94 个文件；未生成 tarball）及 `git diff --check` 均退出码 **0**。
- **线上与认证**：发布前 `npm view dsh-worktree-groups version` 返回 `0.3.2`；npm whoami 在 T-10 记录为未登录，发布后复核认证状态。
- **提交与远端**：已完成。发布提交 `f600ef692e5aa06fd47d0a6071f281def9764177` 已创建；标签 `v0.3.3` 指向该提交；`origin/master` 与 `origin/v0.3.3` 均已推送并核验指向该提交（`git ls-remote --tags origin v0.3.3` 返回相同 SHA）。
- **npm 发布状态**：未执行 `npm publish`。发布后复核 `npm whoami` 返回 **E401 Unauthorized**，`npm view dsh-worktree-groups version` 仍为 **0.3.2**；待用户完成 `npm login && npm publish`。
