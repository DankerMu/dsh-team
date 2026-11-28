## ADDED Requirements

### Requirement: Agent 目录页

后台 MUST 提供 Agent 目录页 `/_platform/admin/agents`，接口为 `GET/PUT /_platform/api/admin/agent-catalog`。页面 MUST 列出镜像随附 Agent 清单里的十个办公 Agent，每项显示标识、中文名、职责、版本（只读）和启用状态。专业 Agent 可以启用或停用；`office-general` MUST 显示为启用且不可停用。保存 MUST 整份提交，写入 `agent-catalog.updated` 审计，在实例下次启动时生效，页面 MUST 写明这一点。Agent 目录页 MUST 出现在后台导航里，沿用后台的变更约定（当前管理员鉴权、同一时刻只接受一个变更、失败不改原设置）。

#### Scenario: 列表与镜像清单一致

- **WHEN** 管理员打开 Agent 目录页
- **THEN** 列出的十项与镜像随附的 Agent 清单一致，每项显示中文名、职责、版本和当前启用状态；全新部署时全部为启用

#### Scenario: 停用后下次启动生效

- **WHEN** 管理员停用「演示文稿」并保存，某员工随后重启实例
- **THEN** 该员工新建 Session 时的预设选择器里没有「演示文稿」；保存前已运行的其他实例不受影响，直到它们下次启动
- **AND** 审计新增一条 `agent-catalog.updated`，操作者为该管理员，对象为空

#### Scenario: 不能停用综合办公

- **WHEN** 提交把 `office-general` 设为停用的请求
- **THEN** 平台返回 400，原设置和审计不变

#### Scenario: 非法提交被拒绝

- **WHEN** 提交的标识不在清单中、缺少清单中的某项、启用状态不是布尔值，或带未知字段
- **THEN** 平台返回 400，原设置和审计不变

#### Scenario: 员工不能访问

- **WHEN** 未登录者或员工请求该接口或页面
- **THEN** 未登录者 401、员工 403，页面不显示数据和控件

#### Scenario: 页面状态完整

- **WHEN** 在真实浏览器里打开该页，分别经历加载中、加载失败后重试、保存成功和保存失败
- **THEN** 各状态都有明确显示，保存成功后重读服务端结果，零控制台错误，截图留存

## MODIFIED Requirements

### Requirement: 实例状态与操作

后台 MUST 显示每个用户实例的状态（未创建、已停止、启动中、运行中、出错）、最近启动时间、最近活动时间和最近一次错误，并提供重启和重置实例配置两个操作。

#### Scenario: 查看出错的实例

- **WHEN** 某实例启动失败后管理员打开实例页
- **THEN** 该实例显示为出错，并能看到最后的容器日志

#### Scenario: 管理员读取五种实例状态

- **WHEN** 当前有效管理员请求实例列表，用户分别没有实例记录或具有已停止、启动中、运行中、出错记录
- **THEN** 接口 MUST 按用户返回五种状态及其对应的最近启动时间、最近活动时间和已保存的安全错误信息；未创建实例的时间和错误为null
- **AND** 回应 MUST NOT 包含DSH cookie、平台会话、密码哈希或私有运行地址；查询 MUST NOT 启动或修改实例
- **AND** 每项 MUST 带 `lastErrorCode`：实例为出错且最近错误首行为 `profile-incompatible` 或 `profile-unrecognized` 时为该码，其余（包括其他状态和无错误）为null

#### Scenario: 重置实例配置前确认

- **WHEN** 管理员点击重置实例配置
- **THEN** 界面先说明“会恢复该用户的 DSH 设置，文件和对话保留”，确认后才执行

#### Scenario: 旧版 profile 导致的失败提示重置配置

- **WHEN** 某实例因 `profile-incompatible` 启动失败后管理员打开实例页
- **THEN** 该行在「重置配置」按钮旁显示固定提示「该用户的 DSH 配置来自旧版本，需要执行“重置配置”」，提示文字不取自错误日志
- **AND** 其他出错实例和重置后已停止的实例不显示这条提示；页面不自动执行重置，重置仍需管理员确认
- **AND** 审计页对这次 `instance.start-failed` 的细节显示「旧版 profile 不兼容」，不带失败码的启动失败仍显示「—」

#### Scenario: 无法识别的 profile 提示重置配置

- **WHEN** 某实例因 `profile-unrecognized` 启动失败后管理员打开实例页
- **THEN** 该行在「重置配置」按钮旁显示固定提示「该用户的 DSH 配置结构无法识别，需要执行“重置配置”」，提示文字不取自错误日志
- **AND** 审计页对这次 `instance.start-failed` 的细节显示「profile 结构无法识别」
