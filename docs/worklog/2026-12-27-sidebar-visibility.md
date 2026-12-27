# 2026-12-27 侧栏工作区可见性排查

已完成。用户反馈两个工作区消失。按[接口契约](../INTERFACES.md)核对宿主记录、插件输出及显示条件，以确定缺失层级并给出恢复建议为验收标准。仅记录调查，不改配置或代码。

## 验证与结论

DSH 0.4.0-rc.1 自带的 workspace-environment 升级指南确认 Workspace.path 已移除。两次只读观察侧栏均只有四个本地 Git 项目，名称与插件台账完全一致。两个缺失项均可访问且不属于 Git 仓库，宿主 v3 注册表保留了对应记录。

以 node --input-type=module 调用已构建插件的 loadWorkspaces。首次模拟未提供 ctx.get，两组均为空，结果无效。改用 ctx.get 返回注册表后，六条记录按新版字段输入得到零条，仅在内存补充主目录 path 得到六条。参见[字段读取](../../src/routes.ts#L819)和[台账扫描](../../src/routes.ts#L2300)。

排查阶段只更新记录与索引，未修改运行配置或实现。未验证逐条会话内容。

## 修复（已构建，待宿主重启）

用户确认修复。沿用已有 buildTreePayload 和 loadWorkspaces 测试边界，先复现新版普通目录缺失，再按主目录接口适配，验证单条异常隔离、旧版兼容、类型检查、构建及全量测试。保持会话归属和存储不变。

[契约](../INTERFACES.md#L53)与[实现](../../src/routes.ts#L819)已适配默认环境主目录，保留旧路径。新增[两项回归](../../test/routes.test.mjs#L1728)。

执行 npm run build 和 node --test --test-name-pattern=默认环境 test/routes.test.mjs。第一项最初返回空树，接入主目录后通过。第二项最初在失效环境后返回空列表，隔离单条异常后两项均通过。npm run typecheck、npm test 和 git diff --check 通过，906 项中 902 通过、4 跳过。

使用六条本机记录模拟注册表，配合实际目录和内存台账调用构建后的 buildTreePayload，四个 Git 项目和两个普通目录均返回。插件已链接此工作区，运行中窗口仍显示四个本地项目。未重启正在使用的宿主，重启后界面和历史会话未实测。

## 发布 v0.3.13

用户要求提交、推送并发布。沿用 master 与轻量标签、npm public/latest 方式，排除无关文档。发布前复查类型、测试及包内容，发布后核对远端引用与 npm 完整性。首次 GitHub HTTP/2 查询失败，改用单次 HTTP/1.1 配置。

HTTP/1.1 确认远端 master 为 95c324d，无同名标签。类型检查与 npm test 通过（902 通过、4 跳过），npm pack 生成 96 项，入口齐全，SHA-1 为 77a678fb2b25a3a33b7b8c61727766d68af818eb。npm latest 为 0.3.12，发布前 whoami 返回 E401，需要重新鉴权。
