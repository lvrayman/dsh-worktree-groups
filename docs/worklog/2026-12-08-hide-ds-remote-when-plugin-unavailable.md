# 工作记录：ds-harness-remote 未安装或被禁用时隐藏侧栏远程分区

## 1. 基本信息

- **日期**：2026-12-08
- **主题**：修复 `ds-harness-remote` 插件未安装或被禁用时，侧栏文件树仍渲染固定远程主机行（「连接」按钮）与「+ 添加远程主机」入口的问题。
- **状态**：已完成
- **需求来源**：用户反馈并附截图：已禁用 `ds-harness-remote` 插件，但侧栏仍显示 `Remote-MBP m3pro [连接]`、`Remote-iMac [连接]` 与 `+ 添加远程主机`。
- **相关契约与设计**：[接口契约 §1.5 / §1.8](../INTERFACES.md)、[固定远程分区设计](../design/2026-12-04-ds-harness-remote-section.md)、[启动竞态修复记录](2026-12-05-ds-remote-plugin-unavailable-startup-race-fix.md)。

## 2. 根因核实

1. **宿主响应已准确识别插件不可用**：向当前运行中的本机宿主发 `GET http://127.0.0.1:62384/dsh-worktree-groups/ds-remote/hosts`，返回 `{ ok: false, available: false, code: "REMOTE_PLUGIN_UNAVAILABLE", message: "ds-harness-remote 插件未安装或未启用" }`。
2. **前端未按插件可用性隐藏分区**：
   - `DsRemoteSections`（`src/ds-remote-section.tsx`）渲染出口仅检查 `if (fullRemoteMode) return null`，从未依据 `REMOTE_PLUGIN_UNAVAILABLE` 隐藏整块远程分区。
   - 已固定主机持久化在 `localStorage`（`dsh-worktree-groups:ds-remote-hosts:v1`），插件被禁用后本地列表仍存在，导致 `Remote-*` 行与「连接」按钮持续渲染；且当用户此前主动断开（`connectionIntent === 'disconnect'`）时，挂载轮询直接跳过该主机，界面连错误提示也不显示。
   - 当 `pinnedHosts` 为空数组时，挂载 `useEffect` 在 `pinnedHostIds === '[]'` 处提前返回，根本不探测 `GET /hosts`，导致从未安装 `ds-harness-remote` 的用户也始终看到「+ 添加远程主机」。
   - `POST /dsh-worktree-groups/tree` 未携带 `dsRemoteAvailable` 提示字段，即使宿主已明确感知 `dshRemote` / `dshRemoteClient` 均缺席，侧栏首次挂载远程分区时仍要等到 `GET /hosts` 往返后才感知。

## 3. 目标、范围与验收标准

- **AC1（插件未安装或被禁用时隐藏整块远程分区）**：当宿主返回 `REMOTE_PLUGIN_UNAVAILABLE`（或 `/tree` 返回 `dsRemoteAvailable: false`）时，`DsRemoteSections` 返回 `null`——隐藏所有固定 `Remote-*` 行及其「连接」按钮、隐藏「+ 添加远程主机」，关闭已打开的远程菜单/选择器，并向「最近」分区上报空快照（`{ sessions: [], hasInlineActiveSession: false }`）；**不删除** `localStorage` 中已固定的主机记录，以便后续重新启用插件后自动恢复。
- **AC2（空固定主机列表同样探测并隐藏）**：即使 `pinnedHosts` 为空（`[]`），挂载时仍执行 `GET /hosts` 探测；遇 `REMOTE_PLUGIN_UNAVAILABLE` 时隐藏「+ 添加远程主机」。
- **AC3（零闪烁 + 0.1.7 载荷兼容 + 保留启动竞态宽限）**：
  - 宿主 `buildTreePayload` 仅在 `isDsRemotePluginAvailable(ctx)` 为真时附带可选字段 `dsRemoteAvailable: true`（未安装或禁用时省略该键，保持纯本地载荷键集合与 0.1.7 逐字节兼容，满足 `test/remote-git-worktree.test.mjs` 既定契约）；`parseTreeResponse` 保留该字段，`sidebar.tsx` 按 `tree.dsRemoteAvailable === true` 透传为 `DsRemoteSections` 的 `pluginAvailable`。
  - 无论新旧宿主，当插件未安装/被禁用时 `pluginAvailable` 为 `false`，首帧即返回 `null` 零闪烁；若旧宿主未携带该字段但插件已启用，挂载 `GET /hosts` 返回可用状态后自动恢复显示。
  - 保留既有 T-8 有界退避重试（`[500, 1000, 1500, 2000, 3000, 3000]` ms）：启动竞态期间保持隐藏，一旦重试拿到可用响应即刻显示并水合；重试耗尽仍为 `REMOTE_PLUGIN_UNAVAILABLE` 时保持隐藏。
- **AC4（动态禁用与重新启用恢复）**：
  - 运行期若 `pluginAvailable` 从 `true` 变为 `false`，或 `/hosts` / `/connect` 返回 `REMOTE_PLUGIN_UNAVAILABLE`，立即隐藏整块远程分区并清空远程「最近」快照。
  - 插件后续重新启用时，无论是 `/tree` 刷新使 `pluginAvailable` 变为 `true`，还是窗口 `focus` / `visibilitychange` 触发 `GET /hosts` 返回可用状态，均自动恢复显示并按原规则水合固定主机。
- **AC5（仅插件缺失时隐藏，不误伤已启用但异常的场景）**：`REMOTE_CLIENT_UNAVAILABLE`（`dshRemote` 已注册但客户端未就绪）、`REMOTE_CAPABILITY_UNAVAILABLE`、`REMOTE_NOT_SIGNED_IN`、`REMOTE_CALL_FAILED` 等均表示插件已启用，必须保持远程分区可见，既有 T-8 客户端未就绪提示与重试逻辑不受影响。
- **非目标**：不修改 `ds-harness-remote` 或宿主 DSH 源码；不修改 `~/.dsh` 配置；不影响 SSH 远程工作区（`@local/dsh-ssh-remote`）在主工作区树中的显示。

## 4. 计划与测试边界

1. 同步更新接口契约（`docs/INTERFACES.md`）、设计文档（`docs/design/2026-12-04-ds-harness-remote-section.md`）与总索引（`docs/README.md`）。
2. 按 TDD Red → Green 推进：
   - `test/ds-remote-bridge.test.mjs`：测试 `isDsRemotePluginAvailable(ctx)` 对两服务缺席/任一存在/root 兜底的判定。
   - `test/routes.test.mjs`：测试 `buildTreePayload` 输出 `dsRemoteAvailable`。
   - `test/sidebar-wiring.test.mjs`：测试 `parseTreeResponse` 保留 `dsRemoteAvailable`，且两处 `DsRemoteSections` 挂载均透传 `pluginAvailable`。
   - `test/ds-remote-section.test.mjs`：覆盖 AC1–AC5（含非空/空固定主机隐藏、保活 localStorage、零闪烁初始隐藏与启动竞态恢复、动态禁用与 focus/prop 恢复、`REMOTE_CLIENT_UNAVAILABLE` / `REMOTE_NOT_SIGNED_IN` 不误隐藏、远程「最近」快照清空）。
3. 执行 `npm run typecheck`、`npm run build`、`npm test` 全量验证，补齐验证证据并检查 diff。

## 5. 执行与产物

- [src/ds-remote-bridge.ts](../../src/ds-remote-bridge.ts)：新增导出 `isDsRemotePluginAvailable(ctx)`，与 `unavailableRemote(ctx)` 同源检查 `dshRemoteClient` 或 `dshRemote`（含 `ctx.root` 兜底）。
- [src/routes.ts](../../src/routes.ts)：`TreePayload` 新增可选字段 `dsRemoteAvailable?: boolean`，`buildTreePayload` 仅在 `isDsRemotePluginAvailable(ctx)` 为真时写入 `dsRemoteAvailable: true`（为假时省略键以保持纯本地载荷 0.1.7 键集合兼容）。
- [src/sidebar.tsx](../../src/sidebar.tsx)：`TreeResponse` / `parseTreeResponse` 保留布尔字段 `dsRemoteAvailable`，`dsRemoteSharedProps` 传入 `pluginAvailable: tree.dsRemoteAvailable === true`。
- [src/ds-remote-section.tsx](../../src/ds-remote-section.tsx)：
  - 新增 `pluginAvailable?: boolean` prop 与 `pluginUnavailable` 状态（初始取 `props.pluginAvailable === false`），并在 `if (fullRemoteMode || pluginUnavailable) return null` 与 `recentSnapshot` 中统一隐藏整块远程分区、关闭远程菜单/主机选择器并清空远程「最近」快照（保留 `localStorage` 固定主机列表）。
  - 新增 `pluginAvailabilityFromResponse`：仅 `REMOTE_PLUGIN_UNAVAILABLE` 判定为 `unavailable`，`ok: true` / `available: true` / `REMOTE_CLIENT_UNAVAILABLE` / `REMOTE_CAPABILITY_UNAVAILABLE` 判定为 `available`；在 `readHosts`、`openHostPicker`、`connectHost` 及挂载重试出口统一收敛。
  - 移除挂载 `useEffect` 的 `pinnedHostIds === '[]'` 提前返回，使无固定主机时也探测 `GET /hosts`。
  - 监听 `props.pluginAvailable` 变化（支持 `true → false` 运行期禁用隐藏与 `false → true` 自动恢复水合）并在窗口 `focus` / `visibilitychange` 期间支持从 `pluginUnavailable` 自动恢复。
- 测试与文档：更新 [test/ds-remote-bridge.test.mjs](../../test/ds-remote-bridge.test.mjs)、[test/routes.test.mjs](../../test/routes.test.mjs)、[test/sidebar-wiring.test.mjs](../../test/sidebar-wiring.test.mjs)、[test/ds-remote-section.test.mjs](../../test/ds-remote-section.test.mjs)，同步更新 [docs/INTERFACES.md](../INTERFACES.md)、[docs/design/2026-12-04-ds-harness-remote-section.md](../design/2026-12-04-ds-harness-remote-section.md) 与 [docs/README.md](../README.md)。

## 6. 验证证据

- **本机复现核实**：`curl -sS -m 5 http://127.0.0.1:62384/dsh-worktree-groups/ds-remote/hosts` → 返回 `{"ok":false,"available":false,"globalMode":"local","hosts":[],"states":{},"supportedRoutes":[...],"code":"REMOTE_PLUGIN_UNAVAILABLE","message":"ds-harness-remote 插件未安装或未启用"}`。
- **Cycle 1 Red**：`node --test --test-name-pattern='2026-12-08/AC3' test/ds-remote-bridge.test.mjs test/routes.test.mjs test/sidebar-wiring.test.mjs` → 退出码 **1**（0/3 通过：缺少 `isDsRemotePluginAvailable` 导出、`buildTreePayload` 未返回 `dsRemoteAvailable`、`sidebar.tsx` 未保留/透传）。
- **Cycle 1 Green**：`npm run build && node --test --test-name-pattern='2026-12-08/AC3' test/ds-remote-bridge.test.mjs test/routes.test.mjs test/sidebar-wiring.test.mjs` → 退出码 **0**（3/3 通过）。
- **Cycle 2 Red**：`node --test --test-name-pattern='2026-12-08/AC[12345]' test/ds-remote-section.test.mjs` → 退出码 **1**（AC1–AC4 共 4 项新增用例失败，均为预期行为缺失：未隐藏远程分区、空固定列表未探测 `/hosts`、首帧未隐藏、运行期禁用未隐藏）。
- **Cycle 2 Green**：`node --test --test-name-pattern='2026-12-08/AC[12345]' test/ds-remote-section.test.mjs` → 退出码 **0**（6/6 通过）。
- **全量回归与契约调整**：首次全量回归发现 `test/remote-git-worktree.test.mjs` 校验纯本地 `/tree` 键集合需与 0.1.7 一致；随即将 `buildTreePayload` 调整为仅插件可用时附带 `dsRemoteAvailable: true`（禁用/未安装时省略键），随后再次执行全量验证：
  - `npm run typecheck && npm run build && npm test` → 退出码 **0**，共 **866** 项测试：**862 通过、0 失败、4 跳过**（跳过项为既有宿主安装包路径不存在导致的本地 primitives 烟测跳过）。
- **未执行项**：未在真实 DSH 桌面进程中做热替换/重启后目视验收（本次不修改用户 `~/.dsh` 安装目录或重启宿主进程）。

## 7. 结果与后续

- **结果**：所有 AC1–AC5 验收标准已实现并通过自动化测试覆盖，`typecheck` / `build` / 全量 `test` 全部通过。
- **后续**：将本工作区构建产物重新加载/安装到 DSH 并刷新页面（或重启 DSH）即可在真实界面生效。

## 8. v0.3.8 发布记录

- **版本**：`package.json` 与 `package-lock.json`（根字段及 `packages[""]`）版本统一更新至 `0.3.8`。
- **发布前验证**：`git diff --check`、`npm run typecheck`、`npm test`（含 `npm run build`，**866 项：862 通过、4 跳过、0 失败**）及 `npm pack --dry-run`（96 个文件，436.0 kB 压缩 / 1.9 MB 解包）均退出码 **0**。
- **本地提交与标签**：已完成发布提交 `f51f4ef270d04401d1b72d99b80c8f1381c9554f` 及标签 `v0.3.8`。
- **远端推送状态**：`git push origin master v0.3.8` 重试两次均因访问 `https://github.com/lvrayman/dsh-worktree-groups.git` 超时失败（`Recv failure: Operation timed out`；当前 shell 环境无代理配置，`curl https://github.com` 10 秒超时），需用户在可访问 GitHub 的终端执行 `git push origin master v0.3.8`。
- **npm 发布状态**：`npm whoami` 已认证为 `raymanlvvvvvv`，但 `npm publish` 触发账号 2FA 校验返回 `EOTP`（`This operation requires a one-time password`，当前 npm 线上版本仍为 `0.3.7`），需用户在本地交互式终端运行 `npm publish`（或带 `--otp=<6位动态码>`）完成发布。
