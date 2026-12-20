# 2026-12-20 远程工作区连接中止
已完成。用户报告连接时出现 This operation was aborted。按[接口契约](../INTERFACES.md)核查连接生命周期，目标为在线主机可稳定展示，主动断开不重连，不影响其他主机。计划核对已安装插件，基于现有桥接测试复现，修复后回归和实机核对。

## 定位与决策
ds-harness-remote 0.6.11 会替换同设备重复连接。复用宿主连接并限制重试后，实机仍失败。临时记录阶段和错误码，连续两次在插件树请求返回前收到 SECURE_CHANNEL_FAILED，旧连接已无法回退。尚未确认底层通道关闭的具体原因。
src/ds-remote-bridge.ts 优先借用后台工具连接，兼容旧版直连。首次只读加载断线时在原超时内重连一次，有可用网关时走 Tier 2，同一连接刷新保持降级。src/routes.ts 在路由卸载时释放份额。

## 验证
- npm run build 后 node --test test/ds-remote-bridge.test.mjs test/ds-remote-routes.test.mjs 定向验证。同设备替换和首读断线均复现 This operation was aborted。修正路由夹具的 disposer 后，卸载释放次数从 0 修复为 1。重构时类型检查发现闭包范围错误，已修正。网关降级测试从再次断开变为连接及刷新成功。另覆盖重试上限和主动断开。
- npm run typecheck && npm test 通过，876 项，872 通过、4 跳过。git diff --check 通过。临时诊断代码和记录已删除。
- 本地插件已热重载，经授权实机连接目标主机，多次检查保持连接且无错误，侧栏出现与远程目录匹配的工作区。未逐项验证所有后端及离线主机，未发布新版本。
