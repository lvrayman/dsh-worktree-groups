# 2026-12-18 DSH 升级后远程工作区展示
已完成。用户反馈升级后远程工作区不可见。按[接口契约 §1.8](../INTERFACES.md)恢复在线主机工作区展示，保持本地树、禁用时隐藏与主机隔离。
计划对比当前实例的主机发现与树查询，在已有公开边界复现后最小修复，运行类型检查、构建与回归。

## 诊断与实现
DSH 0.3.0-rc.4 和本地链接插件 0.3.9。升级前确切版本未知。核对安装包升级指南索引，未发现涉及第三方服务名的条目，未采用无关迁移。ds-harness-remote 0.6.11 的 dist/index.js 第 136956–136960 行注册 dsHarnessRemote 和 dsHarnessRemoteClient。原查找仅支持旧名，导致整个分区隐藏。
src/ds-remote-bridge.ts 与 src/routes.ts 共用两组服务名，覆盖可用性、启动错误、远程模式、台账与延迟注册。无版本要求或配置变更。

## 验证
- npm run build 后 node --test test/ds-remote-bridge.test.mjs，新增两个用例分别先报 REMOTE_PLUGIN_UNAVAILABLE，修复后主机列举成功，只有宿主时正确返回 REMOTE_CLIENT_UNAVAILABLE。桥接 24 项通过。
- node --test --test-name-pattern="§11 AC1" test/routes.test.mjs，旧名通过、新名返回 2 个项目而非预期 1 个，修复重建后两组通过。
- npm run typecheck && npm test 成功，870 项中 866 通过、4 跳过，0 失败。git diff --check 通过。
- 当前实例未认证 HTTP 查询返回 401，改用远程工具及桌面辅助功能只读验证。重载已启用插件返回 applied，无警告。重载前两行和添加入口均消失，重载后均可见。未展开逐项核对。

## v0.3.10 发布
按用户要求将 package.json 和 package-lock.json 更新到 0.3.10，沿用 master 和版本标签发布流程。
npm run typecheck、npm test（含构建，866 通过、4 跳过、0 失败）、npm pack（96 个文件）通过。
npm whoami 返回 E401，npm publish --access public 返回 E404，线上最新为 0.3.9。需使用有发布权限的账号重新登录后发布。
