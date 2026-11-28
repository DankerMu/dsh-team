## MODIFIED Requirements

### Requirement: 本机浏览器与确定性模型

本机通道的浏览器用例 MUST 使用仓库已钉定版本的 Playwright Chromium，经平台网关驱动真实 DSH。它是本机功能证据通道，MUST NOT 被当作 VPS 上隔离 CfT 浏览器通道的替代，也 MUST NOT 被引用为隔离证据。对话模型 MUST 是测试自有的确定性 provider，由它驱动工具调用、子 Agent 委派和写文件；本机通道 MUST NOT 调用外部模型。唯一的例外是单独选择运行的「制度与知识检索回答带来源」用例：它 MUST 使用真实开发模型，密钥只从环境变量 `DMXAPI_KEY` 读取，不进私有配置文件、命令参数、日志、报告或截图；缺少密钥时 MUST 在创建任何资源之前失败；不选择它时，本机通道照旧只用确定性 provider。

#### Scenario: 浏览器经网关进入真实 DSH

- **WHEN** 本机通道的浏览器用例登录一个员工并打开工作台
- **THEN** 浏览器只访问平台对外地址，经网关加载真实 DSH 页面，截图留存且没有意外的控制台错误

#### Scenario: 不调用外部模型

- **WHEN** 一次不选择真实模型用例的 `pnpm test:stack` 运行结束，检查模型请求的去向
- **THEN** 所有模型请求都到达测试自有的确定性 provider，没有发往外部模型服务的请求

#### Scenario: 不作为隔离证据

- **WHEN** 一个 PR 需要隔离证据
- **THEN** 本机通道的结果不能替代 VPS 上 `pnpm test:docker` 的隔离用例

#### Scenario: 选择真实模型的来源用例

- **WHEN** 设置了 `DMXAPI_KEY` 后单独选择运行「制度与知识检索回答带来源」用例
- **THEN** 只有这一条用例的模型请求发往开发模型，用例检查原生检索记录与回答引用的文件名一致；输出、报告和截图里没有密钥

#### Scenario: 缺少密钥

- **WHEN** 没有设置 `DMXAPI_KEY` 就选择运行该用例
- **THEN** 命令在创建任何容器、网络或浏览器之前以非零状态失败
