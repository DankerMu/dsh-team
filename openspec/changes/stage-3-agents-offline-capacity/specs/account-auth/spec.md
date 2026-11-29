## ADDED Requirements

### Requirement: 部署命令删除账号

平台 MUST 提供在部署环境里执行的命令 `admin delete <email>`（经 `pnpm --silent cli` 或平台容器内的同一入口），调用与后台删除账号相同的实现（admin-console「删除账号」），前提和效果完全相同。该命令 MUST 非交互运行，不需要终端，以便容量脚本调用；它 MUST NOT 接受或要求任何密码。审计中 `account.deleted` 的操作者为空。前提不满足、邮箱不存在或参数多余时，命令 MUST 以非零状态退出并说明原因，不回显参数之外的内容，不改动任何账号、卷或审计。独立的 `--help` MUST 同时列出 `admin create` 和 `admin delete`。

#### Scenario: 删除一个已禁用且已停止的账号

- **WHEN** 部署人员对一个已禁用、实例已停止的员工邮箱执行 `pnpm --silent cli admin delete <email>`，没有交互终端
- **THEN** 命令以 0 退出；该账号、它的两个卷和网络不存在；审计有一条操作者为空的 `account.deleted`

#### Scenario: 前提不满足

- **WHEN** 对一个仍可用的账号、实例仍在运行的账号、不存在的邮箱，或带多余参数执行该命令
- **THEN** 命令以非零状态退出并说明原因，账号、卷、网络和审计不变

#### Scenario: 帮助列出两个子命令

- **WHEN** 仅以 `--help` 调用部署命令
- **THEN** 退出码为 0，标准输出列出 `admin create` 和 `admin delete`，不打开数据库
