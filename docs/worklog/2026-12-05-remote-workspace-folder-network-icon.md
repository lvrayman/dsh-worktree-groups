# 远程工作区文件夹网络角标

- 日期：2026-12-05
- 状态：已完成
- 来源：用户要求远程工作区文件夹图标显示网络标识。

## 目标与范围

固定远程分区的 Git 项目、普通 Harness 工作区、平铺工作区和未分组文件夹均显示共享侧栏已有地球角标；展开、折叠与搜索后保持。worktree 分支、历史桶和本地项目不加角标；不改变宿主图标兼容层或功能。相关设计见[固定远程分区设计](../design/2026-12-05-remote-section-context-menu-and-ux-parity.md)。

## 设计与测试计划

抽取共享地球角标及 16×16 文件夹包装函数，保留原角标视觉及无障碍属性，避免侧栏反向依赖；验证容器不裁切，颜色继承。公共 UI 测试覆盖各行、展开折叠、搜索、分支和历史桶，清理测试应用。先确认缺失行为导致 Red，再实现并运行定向回归与全量检查。

### 颜色对调计划（T13）

用户要求地球底色与线框对调：白底遮住文件夹线条，外圆及经纬线使用 currentColor，外圈保留白色隔离；保留 12×12、定位、无障碍和不裁切契约。先更新两个现有渲染测试并运行确认 Red，再做最小实现、定向与全量验证；不改变其他行为。

## 执行与验证

- 抽取 `src/remote-badge.tsx` 并接入共享侧栏和固定分区三个文件夹入口；不修改宿主图标表。图标容器没有 overflow 裁切，正常及运行态颜色经父容器继承。构建入口使用 esbuild bundle，tsconfig 包含全部 src tsx，clean-jsx 正常处理。
- 现有实际契约是 `data-remote-badge="true"`，而任务摘要写作 `"globe"`；为保留现有共享侧栏与测试契约，统一沿用 `"true"`。
- Red：`npm run build && node --test test/ds-remote-section.test.mjs test/remote-ui.test.mjs test/icons.test.mjs` 退出 1；构建成功，新测试因远程文件夹没有角标失败，86 通过、1 失败、1 跳过。
- Green：同一命令退出 0，87 通过、0 失败、1 跳过。之后调整 React key 参数避免开发模式警告，全量测试再次覆盖。
- `npm run typecheck`、`npm run build`、`npm test` 均退出 0；全量 831 项，827 通过、0 失败、4 跳过。宿主 primitives 不在既定路径，宿主图标哨兵跳过。
- 测试夹具覆盖 Git、普通 Harness、ACP、flat 回退、未分组、切换和未分组搜索，以及 branch / clock 无角标；应用均注册清理。
- T12 审查后补强：运行态 Git 项目与普通工作区断言图标父级蓝色和地球圆形 `currentColor`；断言行、图标父级及文件夹包装未设置 `overflow: hidden`；Harness flat 回退断言折叠→展开→折叠图标切换与角标保留。仅更新测试和本记录。
- 补强后重新执行 `npm run typecheck`、`npm run build`、`npm test`，均退出 0；全量 831 项，827 通过、0 失败、4 跳过。

## 独立复核与实机验收

- T12 独立只读审查与验证正式通过：`npm run typecheck` 退出 0；定向测试 88 项，87 通过、1 跳过，退出 0；全量测试 831 项，827 通过、4 跳过、0 失败，退出 0；`git diff --check` 与 `git status --short` 均退出 0。
- 主代理在 macOS DeepSeek Harness 桌面应用（windowId 1663）刷新后经 Computer Use 截图目视验证：本地 Nas、AnyWork、OneReminder 文件夹无角标；Remote-MBP m3pro 下远程文件夹（包括展开及折叠的 eufy_sec_android_new、dsh-ssh-remote、OneAnker 和电脑助理等）右下地球角标白描边清晰且无裁切。运行中的 OneAnkerKit 文件夹和地球同步呈蓝色；feature/mindbase-remote-test 与 bugfix/player-edge-to-edge 的分支图标无角标。
- 实机截图未覆盖暗色主题、非 Harness 平铺和未分组容器；后两类由自动化回归覆盖。指定路径下缺少宿主 primitives，宿主图标哨兵跳过。

## 结果与后续

原版实现及 T13 颜色对调均已完成自动验证、独立复核及实机视觉验收。新配色的暗色主题对比度尚未实机验证。

### T13 颜色对调执行证据

- SVG 使用 12×12 viewBox：中心 (6,6) 半径 5.5 的白色遮罩圆；半径 4.5 的白底外圆及半径 (2.1,4.5) 的经线、横跨 x=1.6–10.4 的纬线均以 0.9 宽 `currentColor` 描边。保留定位、非交互与无障碍属性。
- Red：`npm run build && node --test test/ds-remote-section.test.mjs test/remote-ui.test.mjs` 退出 1；构建成功，80 项中 78 通过、2 失败，两个测试均因旧外圆不是白底及 currentColor 轮廓失败。
- Green：同一命令退出 0；80 通过、0 失败。
- `npm run typecheck`、`npm run build`、`npm test`、`git diff --check` 均退出 0；全量 831 项，827 通过、0 失败、4 跳过。

### T14 独立复核及新配色实机验收

- T14 独立只读复核（high 档位）通过：`npm run typecheck` 退出 0；定向测试 80 通过；全量测试 831 项，827 通过、4 跳过、0 失败；`git diff --check` 与 `git status --short` 均退出 0。
- 主代理在 macOS DeepSeek Harness 桌面应用（windowId 1663）刷新后，经 Computer Use 截图目视核验：远程工作区文件夹（包括 ESIotKit、dsh-ssh-remote、OneAnker、EufyDemoApp、电脑助理、dsh-worktree-groups、Mega/iOS、AnyWork、LogAnalyst、AI-DRIVEN-TEST、zx_mqtt_kmm、Megabox 等）右下角均清晰呈现白底和灰色线性地球线框，线重与文件夹一致，白色衬底干净隔离文件夹边角且无裁切。
- 运行中的远程工作区 OneAnkerKit 呈蓝框文件夹及白底蓝色地球线框，层次清晰。暗色主题对比度尚未实机验证。

## v0.3.4 发布记录

- **版本**：`package.json` 与 `package-lock.json` 根版本更新至 `0.3.4`。
- **发布前验证**：`npm run typecheck`、`npm run build`、`npm test`（831 项：827 通过、4 跳过、0 失败）、`npm pack --dry-run`（96 个文件，411.1 kB 压缩 / 1.7 MB 解包，未生成 tarball）及 `git diff --check` 均退出码 **0**。
- **提交、标签与推送**：已完成。发布提交 `bfb47e08a2c16e396c44462984f0ad0118763b41`（含前置提交 `8a4e458` 远程会话点击不置顶修复）与标签 `v0.3.4` 均已推送至 `origin`，`git ls-remote --tags origin v0.3.4` 核验一致。
- **npm 发布状态**：受阻于 **EOTP**（npm 账号 `raymanlvvvvvv` 已登录，但发布需要一次性验证码 / 浏览器 2FA 授权）。当前线上版本仍为 `0.3.3`，需由用户在终端交互完成 `npm publish`（或传入 `--otp=<code>`）。
