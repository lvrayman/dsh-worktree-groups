# 远程会话点击不自动上浮

- 日期：2026-12-05
- 状态：已完成（T9 独立复核通过）

T3 独立审查发现四项阻断：缺行复用 blank 不可见、点击运行会话在快照就绪前丢失运行态、缺少完整点击投影回流渲染集成回归、工作记录未反映上述缺陷；另有 NaN 比较与缩进问题。T4 按任务指定先补复现测试并运行 Red，再修复、运行 Green 与全量验证；不进行真实 GUI 实机验收。

## 目标与范围

修复打开已有远程会话时伪造更新时间导致上浮；选择不改变更新时间、活动时间或排序。保持置顶、运行态、实时更新、新建与复用 blank、fork 和本地会话行为。依据 [远程分区设计](../design/2026-12-05-remote-section-context-menu-and-ux-parity.md)。不改变排序规则或远程协议。

## 计划与决策

透传可信有限更新时间；投影取已有行、元数据和输入中可信时间最大值，缺失时不造时间。fork 清除来源时间；新建乐观行共享创建时间，复用保留既有时间。实时叠加只合并有效时间。先编写回归并确认 Red，再实现与验证，最后更新索引。

## 测试设计

覆盖打开、投影、实时叠加及排序链路，缺失与无效时间、重复打开和列表重建的单调性、fork、新建与复用，以及置顶和运行排序。运行定向测试、类型检查、构建及全量测试。

## T9 独立复核

T9 最终独立复核通过验收：确认 `runningAuthoritative` 修复无快照旧投影覆盖远端运行态的问题，所有新增组件测试均通过 `t.after` 清理；核对 `git diff HEAD -- test/ds-remote-section.test.mjs`，确认既有测试和断言均未删除。

T9 独立只读验证：`npm run typecheck` 退出码 0；`node --test test/ds-remote-model.test.mjs test/ds-remote-section.test.mjs` 退出码 0、108 项全部通过；`node --test` 退出码 0、830 项中 826 通过、4 跳过、0 失败；`git diff --check` 与 `git status --short` 均退出码 0。四项跳过及当时未进行真实 GUI 验证的限制如实记录。

## 实机 GUI 验证（Computer Use）

- 验证时间：2026-12-05 14:10–14:15（macOS DeepSeek Harness 桌面应用，窗口 ID 1663）。
- 插件加载确认：`/Users/rayman/.dsh/profiles/desktop/node_modules/dsh-worktree-groups` 符号链接指向当前工作目录，`lib/client.js` 为 12:57 构建产物。
- 验证路径与结果（全部通过 AX 树与截图双重核验）：
  1. 连接远程主机 `Remote-MBP m3pro`，展开平铺远程工作区 `dsh-ssh-remote`（原序：① `远程工作区Worktree展示与创建` → ② `统一远程工作区显示样式` → ③ `新建会话无法关联工作区` → ④ `移除远程dsh功能` → ⑤ `新建会话无法关联工作区`）。
  2. 点击第 4 项 `移除远程dsh功能`：主面板正常打开该会话，侧栏蓝色高亮第 4 项，列表顺序保持完全不变（未置顶）。
  3. 切换点击同工作区第 2 项 `统一远程工作区显示样式`（触发切离远程会话静默刷新）：主面板切换到第 2 项，侧栏高亮第 2 项，`移除远程dsh功能` 仍留在第 4 位，全部 5 项顺序不变。
  4. 在 worktree 分组远程工作区 `eufy_sec_android_new / feature/mindbase-remote-test`（原序：① `NAS测试面板及物模型复刻` → ② `NAS A类接口测试清单` → ③ `zx_nas 业务服务直调回归测试` → ④ `/remote-api-test-generator 把/Users/ank` → ⑤ `排查冷启动后回放按钮偶发不显示`）中，点击第 5 项 `排查冷启动后回放按钮偶发不显示`：主面板正常打开，侧栏高亮第 5 项，全部 5 项顺序不变。
  5. 再切至同工作区第 3 项 `zx_nas 业务服务直调回归测试`，并切回本地会话 `修复点击会话自动置顶`：上述两个远程工作区的全部会话排序均保持原序不变。
- 实机未覆盖项：本次实机环境中的待测远程会话均为非运行且带有真实时间戳的已有会话，因此缺失 `updatedAt`、运行中切换、`reusedBlank` 与 `fork` 的表现仍依赖自动化回归测试覆盖。

## T7 复核与 T8 计划

T7 发现无 scope 快照的旧投影在远端刷新叠加时反向覆盖最新运行态，以及新增组件测试断言失败时未必清理轮询定时器。T8 保留真实 byId，先验证运行态双向刷新、排序和再次点击及失败路径清理，再为投影标记运行态权威性，执行定向和全量验证。无快照回退布尔值仅供宿主消费；有快照以其运行态为准，未带标记的旧宿主行保持兼容。状态待独立复核。

## T8 Red → Green 与验证

- Red：`npm run build && node --test test/ds-remote-model.test.mjs test/ds-remote-section.test.mjs`，构建成功、退出码 1；108 项中 103 通过、5 失败。两条真实旧投影下的组件刷新分别在 idle→running 和 running→idle 的刷新后排序断言失败；三个模型测试因缺少权威标记失败。测试进程正常结束（未超时、无信号），证明失败路径清理避免了轮询挂起。
- Green：同一命令退出码 0，108 项全部通过；补充再次点击目标运行态断言后同一命令再次退出码 0。无 scope 快照时投影的布尔运行态标记非权威，不覆盖远端刷新；scope 就绪时标记权威并在标记变化时更新投影，普通宿主行缺标记仍沿用既有行为。
- 全量验证：`npm run typecheck`、`npm run build`、`npm test` 均退出码 0；全量 830 项、826 通过、4 跳过、0 失败。四项跳过沿用宿主 primitives / ui-workspace 缺失的既有环境限制。`git diff --check` 和 `git status --short` 均退出码 0；状态包含前序任务的 8 个已修改文件和本工作记录 1 个未跟踪文件。
- 所有本次新增的组件测试在挂载后注册 `t.after(() => app.dispose())`；投影器也注册清理。实现期间误将组件测试未读取的尾部截断；父代理确认原尾部与 HEAD 一致后，从 HEAD 按测试标题恢复。审查该文件的 Git diff 确认既有测试未删除，新增测试均保留。
- 未进行真实 GUI 实机验证，仍待独立复核。

## T5 复核与 T6 计划

T5 发现重复打开已有投影时，缺少 scope 快照会沿用陈旧 byId.running，并在实时叠加时覆盖远程树；正反方向均受影响。T6 先补模型双向切换、scope 快照权威性及组件点击回流排序回归并记录 Red；再修正运行态优先级和按 blank、running、updatedAt 的变化更新投影，执行 Green 与全量验证。状态继续保持待独立复核。

## T6 Red → Green 与验证

- Red：先运行 `npm run build && node --test test/ds-remote-model.test.mjs test/ds-remote-section.test.mjs`，构建成功、退出码 1；104 项中 100 通过、4 失败。三个模型测试分别因 false→true、true→false 和 scope 快照未更新 byId 而失败；组件测试也失败，但当时刷新菜单夹具选错了工作区，不能将其算作有效组件 Red。
- 修正组件刷新入口后，暂时恢复旧的 byId 更新条件，执行 `npm run build && node --test --test-name-pattern="reopening after remote running transitions" test/ds-remote-section.test.mjs`：构建成功，组件回归报告失败；失败后夹具定时器使进程未退出，60 秒提升为后台任务后以 SIGTERM 终止，因此无正常退出码。随后立即恢复修复条件。
- 首次修复后的指定定向命令退出码 1（104 项、102 通过、2 失败）：新建投影替换丢失原有 retainedBy，且组件夹具刷新入口有误。保留现有 retainedBy 并修正夹具后，指定定向命令退出码 0，104 项全部通过。新增测试还验证同值重复打开保持行引用，以及可信 updatedAt 推进。
- 最终验证：`npm run typecheck`、`npm run build`、`npm test` 均退出码 0；全量 826 项、822 通过、4 跳过、0 失败。`git diff --check` 与 `git status --short` 均退出码 0。四项跳过仍是缺失宿主 primitives / ui-workspace 的既有环境限制。
- 有 scope 快照时以快照运行态为准；无快照时优先采用新传入运行态，再回退已有值。仅在 blank、running 或 updatedAt 实际变化时更新 byId；没有 retentionSnapshot 时保留原行 retainedBy。
- 局限：组件测试模拟远端刷新到达时暂不叠加陈旧投影，覆盖点击后投影回流及排序、选中；未做真实 GUI 验证。最终状态待 T7 独立复核。

## T4 Red（实际执行）

先新增缺行复用、组件点击到投影与回流、NaN 引用稳定性测试，修正已有复用夹具为 `blank: true`。执行 `npm run build && node --test test/ds-remote-model.test.mjs test/ds-remote-section.test.mjs`：构建成功、退出码 1，95 项中 92 通过、3 失败：NaN 行无变化却重建；缺行复用未呈现；运行中行投影为 false。缺行成功分支的测试夹具当时未模拟宿主更新 activeSessionId，后续修正夹具后继续核实。

## 执行与产物

`src/ds-remote-model.ts` 合并有限可信时间并保持单调，`src/ds-remote-section.tsx` 区分既有、新建与 fork；`src/sidebar.tsx` 和 `src/client.tsx` 透传时间。两份远程测试覆盖打开、投影、实时叠加、排序、缺失时间、重建、fork 和创建复用；设计文档及总索引同步更新。

## 验证证据

- Red：`npm run build && node --test test/ds-remote-model.test.mjs test/ds-remote-section.test.mjs`，退出码 1；构建成功，88 项中 87 通过、1 失败。缺失时间被写入当前时间而非 undefined，符合预期缺陷，无语法或导入错误。
- Green：同一命令退出码 0，88 项通过；补充时间和排序边界后同一命令退出码 0，90 项通过。
- T2 当时的 `npm run typecheck`、`npm run build`、`npm test` 均退出码 0；全量 814 项，810 通过、4 跳过、0 失败。

## 结果与后续

T4 使树中缺行的复用 blank 立即乐观插入，未知时间保持 undefined；绑定失败时保留待打开行。首次打开运行中会话时透传运行态，scope 快照就绪后以其为准；fork 不继承源运行态与时间。NaN 使用 Object.is 比较。

T4 实际验证：首次修复后指定定向命令因 SessionRow 的必填 number 类型编译失败（退出码 2）；适配类型后同命令退出码 0、95 项通过；补充排序与时间边界后同命令退出码 0、97 项通过；再补复用绑定失败与重复打开后退出码 0、98 项通过。最终 `npm run typecheck` 退出码 0；`npm run build` 退出码 0；`npm test` 最后一次退出码 0，820 项、816 通过、4 跳过、0 失败。`git diff --check` 退出码 0。四项跳过涉及缺失宿主 primitives 的真实导出表烟测、图标兼容烟测子项和缺失宿主 ui-workspace 的契约测试子项（测试框架统计含父子结构）。

T4 补测：新增 fork 与树中缺行的真实 blank 复用两条组件 → 真实 projector → byId → 组件的集成测试。fork 使用运行中源会话与中间时间对照行，核实投影和回流没有继承源时间或运行态；缺行复用核实立即可见、选中、时间未知且排在有时间的会话之后。首次定向运行退出码 1（100 项、99 通过、1 失败），fork 测试按刷新前标题查找行，实际投影标题不同；改用稳定会话 ID 后同一命令退出码 0、100 项全部通过。

本次最终验证：`npm run typecheck` 退出码 0；`npm run build` 退出码 0；`npm test` 退出码 0，822 项、818 通过、4 跳过、0 失败。`git diff --check` 与 `git status --short` 均退出码 0。

限制：未做真实 GUI 端到端实机验证；宿主 SessionSummary.updatedAt 与外部消费方对 undefined 的兼容性未实机验证，乐观行通过类型断言适配现有必填类型。当时最终独立复核尚未执行；后续 T9 已通过，见上文。
