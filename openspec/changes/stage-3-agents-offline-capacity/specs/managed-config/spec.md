## ADDED Requirements

### Requirement: Agent 启用状态经覆盖层下发

受管覆盖层 MUST 按管理员保存的 Agent 启用状态生成：本次组合中存在的被停用专业 Agent，其预设行 MUST 写为停用，不再整行重写它；`office-general` 的子 Agent 委派工具的可选预设 MUST 恰好是已启用且出现在本次组合中的专业 Agent，按 Agent 清单顺序，且不设默认预设；没有可选的专业 Agent 时 MUST NOT 写入该委派工具。bundle 不是强制关时，覆盖层 MUST 把预设注册表的部署默认固定为 `office-general`，并 MUST 把本次被停用的 Agent 标识交给平台入口插件，供它在员工界面显示停用提示。办公 Agent bundle 被强制关时，Agent 启用状态 MUST NOT 产生任何行。状态在实例下次启动时生效。

#### Scenario: 停用一个专业 Agent

- **WHEN** 生成器输入的 Agent 启用状态里 `office-slides` 为停用，组合中十个预设都存在
- **THEN** 输出含 `{ "id": "preset-office-slides", "disabled": true }`，不含 `office-slides` 的整行预设；`office-general` 委派工具的可选预设是其余八个专业 Agent，不含 `office-slides`，没有默认预设
- **AND** 预设注册表的部署默认为 `office-general`，平台入口插件的配置里被停用的 Agent 恰为 `office-slides`

#### Scenario: 专业 Agent 全部停用

- **WHEN** 九个专业 Agent 都为停用
- **THEN** 输出中 `office-general` 的预设没有子 Agent 委派工具行，其余组成不变；实例启动后综合办公可以正常对话

#### Scenario: bundle 强制关

- **WHEN** 办公 Agent bundle 为强制关，同时有专业 Agent 为停用
- **THEN** 输出与只有 bundle 强制关时逐字节相同

#### Scenario: 员工自己关掉了 bundle

- **WHEN** 办公 Agent bundle 为员工自选且员工已在插件页关闭它，管理员停用了 `office-data`
- **THEN** 输出不含任何 Agent 停用行，实例照常启动

#### Scenario: 相同输入得到相同文档

- **WHEN** 以相同的 Agent 启用状态和其他输入调用两次生成函数
- **THEN** 两次输出逐字节相同，生成器不访问文件、数据库或环境变量

## MODIFIED Requirements

### Requirement: 纯生成受管覆盖层

生成函数 MUST 仅依据显式输入生成一个完整覆盖层文档，不执行文件、数据库或环境变量访问。模型密钥 MUST 仅由环境变量名引用。调用方 MUST 提供完整的预设组成、可信的 canonical 中文插件 patch 数据，以及每个强制态可管理 bundle 的 canonical patch 与其在组成中的出现情况；生成器 MUST NOT 自行复制另一套插件 patch 或读取用户可写文件作为策略。显式输入还包括：实例子网、上游方式（网络或 published-loopback）、联网工具开关、预装插件目录及各项的类别和管理员状态、插件安装源和仓库探测开关、本次启动的 Office 可用性与 Office 配置、平台端口、办公 Agent 清单及各项的启用状态。

#### Scenario: 模型和权限配置序列化

- **WHEN** 输入两个模型，其中一个指定contextWindow，并提供默认模型和管理员的`defaultPermissionTier`
- **THEN** 输出只有指定provider/模型及正确默认值，未指定的contextWindow字段保持缺省，且没有密钥原文；权限表来自平台唯一映射，`approval`、`auto`、`yolo`分别选择`approval`、`auto-review`、`danger-full-access`，同时生成完整三档表和权限插件必需依赖
- **AND** 生成器仍是纯函数；废弃的任意DSH权限表输入与orchestrator启动输入、全部生产/测试调用方一起移除，不保留透传旁路

#### Scenario: 每个输入预设移除联网工具

- **WHEN** 联网工具开关关闭，完整输入预设含任意标识及嵌套group中的DSH联网工具组件
- **THEN** 所有这些组件从输出预设组成中移除，其他插件、顺序和预设元数据保留，输入不被修改
- **AND** canonical中文插件patch随同一文档交付，不以无效locale配置键替代

#### Scenario: 相同输入得到相同文档

- **WHEN** 以完全相同的显式输入调用两次生成函数
- **THEN** 两次输出逐字节相同，且不访问文件、数据库或环境变量

#### Scenario: 缺少 Agent 启用状态

- **WHEN** 调用方没有提供 Agent 启用状态，或其中含清单之外的标识，或把 `office-general` 标为停用
- **THEN** 生成函数抛出不含任何配置值的错误，不产出文档
