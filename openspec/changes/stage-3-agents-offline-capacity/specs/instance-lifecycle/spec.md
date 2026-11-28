## ADDED Requirements

### Requirement: 启动前同步预装包

每次启动实例、在读取受管组合之前，平台 MUST 逐个检查镜像插件目录里的每个预装包：员工 profile 中该包的目录与镜像种子中的副本不同，且该副本是平台放下的原样副本时，MUST 用种子副本整体替换该包目录。平台 MUST 在 SQLite 中按用户和包记下上次放下的副本摘要；这个记录 MUST NOT 放在员工可写的卷里。判定规则：

- 有记录、员工副本等于记录：与种子不同则替换并更新记录，相同则不动；
- 有记录、员工副本不等于记录（含已不存在）：跳过，视为员工自管；
- 无记录、员工副本的包版本等于种子的包版本：视为原始副本，与种子不同则替换，并记下种子摘要；
- 无记录、包版本不同或副本不存在：跳过，不写放下记录。

每替换一个包 MUST 写一条 `instance.profile-synced`，细节为 `{"package":<目录标识>,"outcome":"replaced"}`；跳过时写 `{"package":<目录标识>,"outcome":"skipped"}`，同一用户、同一包、同一种子摘要只记一次跳过。同步 MUST NOT 改动员工自装的 bundle、profile 的依赖记录、插件开关、员工 patch、`storages/`、工作卷文件和 Session。同步期间平台只取得封闭结果（摘要、版本、是否存在、形状是否可识别），MUST NOT 读出或记录 profile 内容。

profile 形状无法识别时（某个预装包目录是符号链接或不是目录、它的 `package.json` 缺失或无法解析、`profiles/web` 不是目录），平台 MUST 在创建网络和容器之前拒绝启动：实例为 error 且不关联容器，最近错误首行为封闭失败码 `profile-unrecognized`，其后是固定说明；同一事务写入 `instance.start-failed`，细节为 `{"code":"profile-unrecognized"}`；平台 MUST NOT 自动修复或重置。

「重置配置」成功后，平台 MUST 删除该用户的全部同步记录；这是重置在实例索引之外唯一的平台写入。

同一次启动前，员工的个人默认预设指向本次被停用的 Agent 时，平台 MUST 清除这一个员工设置，使新 Session 使用部署默认 `office-general`，并写一条 `instance.agent-default-cleared`，细节为 `{"agent":<被停用的标识>}`；员工 profile 的其他内容 MUST 保持不变。个人默认指向启用中的 Agent 时 MUST NOT 改动。

#### Scenario: 升级镜像后老卷得到新的预设

- **WHEN** 一个由阶段 2 镜像初始化、没有同步记录的员工卷，在平台换用阶段 3 镜像后启动；卷里 `@dsh-team/office-agents` 的包版本与新种子相同、内容不同
- **THEN** 启动前该包目录被替换为新种子副本，实例就绪后预设选择器里有十个办公 Agent；审计有一条 `instance.profile-synced` `{"package":"office-agents","outcome":"replaced"}`
- **AND** 员工的工作区文件、Session、员工自装 bundle 和插件开关与启动前相同

#### Scenario: 员工改过的包被跳过

- **WHEN** 平台上次为某员工放下 `dsh-better-sidebar` 后，员工自己升级了这个包，随后平台换用带新补丁的镜像
- **THEN** 该包目录不被替换，审计有一条 `{"package":"dsh-better-sidebar","outcome":"skipped"}`；之后同一镜像下再次启动不再新增跳过记录

#### Scenario: 已同步的包不重复替换

- **WHEN** 员工副本等于记录且等于种子
- **THEN** 不替换、不写审计

#### Scenario: 无法识别的 profile

- **WHEN** 员工把 `profiles/web/node_modules/@dsh-team/office-agents` 换成一个指向别处的符号链接后启动实例
- **THEN** 平台在创建网络和容器之前拒绝启动；实例为 error，最近错误首行为 `profile-unrecognized`；审计有 `instance.start-failed` `{"code":"profile-unrecognized"}`；符号链接指向的位置不被读取或修改

#### Scenario: 重置配置后重新建立记录

- **WHEN** 管理员对某员工执行「重置配置」，该员工随后启动实例
- **THEN** 重置删除该员工的同步记录；启动时各包按「无记录、版本相同」处理，副本已与种子一致，不替换、不写审计，并记下种子摘要

#### Scenario: 个人默认指向被停用的 Agent

- **WHEN** 员工把「演示文稿」设为个人默认，管理员随后停用它，员工重启实例并新建 Session
- **THEN** 启动前个人默认被清除，审计有一条 `instance.agent-default-cleared` `{"agent":"office-slides"}`；新 Session 使用 `office-general`，没有 `agent-preset/not-found` 失败

#### Scenario: 个人默认指向启用中的 Agent

- **WHEN** 员工把「表格与数据分析」设为个人默认，管理员停用的是「演示文稿」
- **THEN** 个人默认不变，新 Session 使用 `office-data`，不写审计

#### Scenario: 替换中途失败

- **WHEN** 替换某个包目录时助手失败或超时
- **THEN** 启动失败，不带着半个包目录创建容器；该包的同步记录不更新
