## ADDED Requirements

### Requirement: Agent 启用状态经覆盖层下发

受管覆盖层 MUST 按管理员保存的 Agent 启用状态生成，状态在实例下次启动时生效：

- 每个被停用的专业 Agent，覆盖层 MUST 写出 `{ "id": "preset-<标识>", "disabled": true }`，不论该预设是否出现在本次组合中，使员工运行中重新勾选办公 Agent bundle 时它仍不可选；办公 Agent bundle 被强制关时，这些预设已由强制关的停用行覆盖，MUST NOT 重复写出。
- 出现在本次组合中的被停用预设 MUST NOT 再整行重写；bundle 为强制开而员工已取消勾选、覆盖层重新写出其规范 patch 时，写出的行 MUST 去掉被停用的预设。
- `office-general` 的子 Agent 委派工具的可选预设 MUST 恰好是已启用的专业 Agent，按 Agent 清单顺序，且不设默认预设；没有已启用的专业 Agent 时 MUST NOT 写入该委派工具。这条同样适用于强制开重新写出的规范行。有专业 Agent 被停用时，覆盖层 MUST 写出 `office-general` 的整行预设配置（委派名单按上一句过滤），不论办公 Agent bundle 是强制开还是员工自选、是否出现在本次组合中：出现时整行重写观测到的预设，强制开重新写出时在规范行里过滤，员工自选且不在本次组合中时写一行只替换 `config` 的 `{ "id": "preset-office-general", "config": … }`，内容取办公 Agent bundle 的规范 patch（目标不存在时 DSH 跳过该行，运行中重新勾选 bundle 后它排在 bundle 行之后生效）；此时输入里没有该规范 patch，生成器 MUST 抛错。办公 Agent bundle 强制关时 MUST NOT 写这一行。没有专业 Agent 被停用时，覆盖层的输出 MUST 与没有 Agent 启用状态这一输入时逐字节相同，只有平台入口插件配置多出 `disabledAgents: []`。
- 覆盖层 MUST NOT 因 Agent 启用状态写入预设注册表行；部署默认由办公 Agent bundle 自带的注册表行给出。强制关时仍按「预装插件的强制状态经覆盖层下发」还原为 `standard`；强制开而员工已取消勾选、覆盖层重新写出规范 patch 时，其中的注册表行原样写出。覆盖层带注册表行的这两种情形下员工改不了个人默认，作为已知限制。
- 被停用的专业 Agent 标识 MUST 按清单顺序写进平台入口插件配置的 `disabledAgents`（见「受管覆盖层启用平台入口插件」）。

#### Scenario: 停用一个专业 Agent

- **WHEN** 生成器输入的 Agent 启用状态里 `office-slides` 为停用，组合中十个预设都存在
- **THEN** 输出含 `{ "id": "preset-office-slides", "disabled": true }`，不含 `office-slides` 的整行预设；`office-general` 委派工具的可选预设是其余八个专业 Agent，不含 `office-slides`，没有默认预设
- **AND** 输出不含预设注册表行，平台入口插件配置的 `disabledAgents` 恰为 `["office-slides"]`

#### Scenario: 专业 Agent 全部停用

- **WHEN** 九个专业 Agent 都为停用
- **THEN** 输出中 `office-general` 的预设没有子 Agent 委派工具行，其余组成不变；九个预设各有一条停用行
- **AND** 按该覆盖层启动的实例里综合办公能完成一轮对话

#### Scenario: bundle 强制关

- **WHEN** 办公 Agent bundle 为强制关，同时 `office-data` 为停用
- **THEN** 输出的预设行与只有 bundle 强制关时逐字节相同，没有重复的停用行；只有平台入口插件配置的 `disabledAgents` 为 `["office-data"]`

#### Scenario: 员工自己关掉了 bundle

- **WHEN** 办公 Agent bundle 为员工自选且员工已在插件页关闭它，管理员停用了 `office-data`
- **THEN** 输出含 `office-data` 的停用行和 `{ "id": "preset-office-general", "config": … }` 一行，其中委派可选预设是其余八个专业 Agent，不写预设注册表行；实例照常启动，新 Session 使用 DSH 的发行默认预设并能完成一轮对话

#### Scenario: 运行中重新勾选 bundle

- **WHEN** 上一场景的员工在实例运行中重新勾选办公 Agent bundle
- **THEN** 预设选择器里没有「表格与数据分析」

#### Scenario: 强制开而员工已取消勾选

- **WHEN** 办公 Agent bundle 为强制开、观测组合中没有它的任何一行，`office-slides` 为停用
- **THEN** 输出按原顺序写出规范 patch 的行，但其中不含 `office-slides` 的预设条目，`office-general` 条目的委派可选预设不含 `office-slides`；另有 `office-slides` 的停用行；规范 patch 中的预设注册表行原样写出（部署默认 `office-general`）

#### Scenario: 全部启用时输出不变

- **WHEN** Agent 启用状态全部为启用，分别在办公 Agent bundle 为 `employee`（出现与缺席）、`forced-on`（出现与缺席）和 `forced-off` 时调用生成函数
- **THEN** 每次输出与本要求之前的生成器对同一组其他输入的输出逐字节相同，只有平台入口插件配置多出 `disabledAgents: []`

#### Scenario: 员工自选而缺席时没有规范 patch

- **WHEN** 办公 Agent bundle 为 `employee`、不在本次组合中，`office-data` 为停用，输入中没有该 bundle 的规范 patch
- **THEN** 生成函数抛出不含任何配置值的错误，不产出文档

#### Scenario: 保存后下次启动生效

- **WHEN** 管理员把 `office-slides` 保存为停用，员工实例此后启动
- **THEN** 这次启动的覆盖层含 `office-slides` 的停用行，`disabledAgents` 为 `["office-slides"]`；保存之前已启动的那次启动的覆盖层不变
- **AND** 存储里不在 Agent 清单中的标识被忽略，清单中没有存储状态的 Agent 视为启用，不可停用的 Agent 总是启用

#### Scenario: 员工自选时读取办公 Agent bundle 的规范 patch

- **WHEN** 办公 Agent bundle 为员工自选，且至少一个专业 Agent 被停用（员工可能已关闭它，或组合中只出现它的一部分行）
- **THEN** 组成读取器读出它的规范 patch 交给生成器，不因部分出现而拒绝该组成；强制态 bundle 的部分出现仍被拒绝，其他员工自选的 bundle 不被读取；没有专业 Agent 被停用时不读取它

#### Scenario: 相同输入得到相同文档

- **WHEN** 以相同的 Agent 启用状态和其他输入调用两次生成函数
- **THEN** 两次输出逐字节相同，生成器不访问文件、数据库或环境变量

## MODIFIED Requirements

### Requirement: 纯生成受管覆盖层

生成函数 MUST 仅依据显式输入生成一个完整覆盖层文档，不执行文件、数据库或环境变量访问。模型密钥 MUST 仅由环境变量名引用。调用方 MUST 提供完整的预设组成、可信的 canonical 中文插件 patch 数据，以及每个强制态可管理 bundle 的 canonical patch 与其在组成中的出现情况（有专业 Agent 被停用而办公 Agent bundle 为员工自选且不在组成中时，还须提供它的 canonical patch）；生成器 MUST NOT 自行复制另一套插件 patch 或读取用户可写文件作为策略。显式输入还包括：实例子网、上游方式（网络或 published-loopback）、联网工具开关、预装插件目录及各项的类别和管理员状态、插件安装源和仓库探测开关、本次启动的 Office 可用性与 Office 配置、平台端口、办公 Agent 清单及各项的启用状态。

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

- **WHEN** 调用方没有提供 Agent 启用状态，或某项的标识重复、不是 kebab-case 或启用状态不是布尔值，或缺少 `office-general`、把它标为停用
- **THEN** 生成函数抛出不含任何配置值的错误，不产出文档；启用状态只含清单中的标识由调用方保证（它按 Agent 清单构造并忽略清单外的存储行）

### Requirement: 受管覆盖层启用平台入口插件

受管覆盖层 MUST 为每个员工实例插入并启用 `/opt/dsh-team/platform-nav/index.js`，其 `config` 恰为 `{ admin, pluginCatalog, disabledAgents }`：`admin` 是生成覆盖层时该账号是否为管理员；`pluginCatalog` 以目录项包名为键、按目录文件顺序列出每个状态为 `forced-on` 或 `forced-off` 的目录项及其状态（受管必启项恒为 `forced-on`，`employee` 项不出现）；`disabledAgents` 是被管理员停用的专业 Agent 标识数组，按 Agent 清单顺序，没有时为空数组，不论办公 Agent bundle 的状态都写出。其他受管行及其顺序不变；实例启动后浏览器收到的启动模块清单 MUST 恰好包含该插件。平台入口插件 MUST 把这三个值发布给它的客户端半边，客户端半边据此在员工插件页把强制项显示为锁定（见 plugin-catalog「员工插件页每个预装项都有开关」），并据 `disabledAgents` 显示停用提示（见 office-agents「被停用 Agent 的已有 Session」）。

#### Scenario: 实例加载平台入口插件

- **WHEN** 员工实例按受管覆盖层启动并在真实浏览器中打开工作台
- **THEN** 启动模块清单与预期精确一致且包含 `@dsh-team/platform-nav`，侧栏底部出现平台入口，原有插件和受管设置不变
- **AND** 员工账号的覆盖层 `config.admin` 为 false，管理员账号为 true；直接打开 DSH 的验证通道仍无控制台错误

#### Scenario: 目录强制状态随平台入口行下发

- **WHEN** 目录设置为默认（三个受管必启项、办公 Agent bundle 为 `employee`），以及办公 Agent bundle 改为 `forced-off`
- **THEN** 前者的 `config.pluginCatalog` 恰为三个必启项包名各对 `forced-on`，后者在目录顺序上多出办公 Agent 包名对 `forced-off`；相同输入逐字节相同

#### Scenario: 被停用的 Agent 随平台入口行下发

- **WHEN** Agent 启用状态里 `office-slides` 和 `office-data` 为停用，以及全部启用
- **THEN** 前者的 `config.disabledAgents` 按清单顺序恰为 `["office-data", "office-slides"]`，后者为 `[]`；`config` 恰有 `admin`、`pluginCatalog`、`disabledAgents` 三个键

### Requirement: 预装插件的强制状态经覆盖层下发

插件目录中的每一项属于两类之一。受管必启项（平台入口、权限档、中文界面、Office 提示）MUST 总是由覆盖层写为启用。可管理项按管理员设定的三态写入：`forced-on` 写为启用，`forced-off` 写为停用，`employee` MUST NOT 写入任何启用状态，由员工 profile 中来自镜像的默认值和员工自己的选择决定。ONLYOFFICE 插件例外：本次启动 Office 不可用时，覆盖层 MUST 把它写为停用，不论其目录状态。目录之外的插件 MUST NOT 被覆盖层写入启用状态。

#### Scenario: 强制关的插件员工打不开

- **WHEN** 管理员把一个可管理的预装插件设为 `forced-off` 并重启员工实例，员工在插件页尝试打开它
- **THEN** 该插件在实例里实际处于停用状态，重启实例后仍是停用

#### Scenario: 员工自选保留员工的选择

- **WHEN** 某预装插件为 `employee`，员工把它关掉并重启实例
- **THEN** 它仍是关闭；另一个从未改动它的员工看到的是镜像默认状态

#### Scenario: 生成器只写强制项和必启项

- **WHEN** 输入目录中有一个受管必启项，以及三个可管理项分别为 `employee`、`forced-on`、`forced-off`
- **THEN** 输出对必启项和 `forced-on` 项写为启用、对 `forced-off` 项写为停用，对 `employee` 项不写任何启用状态

#### Scenario: Office 不可用时 ONLYOFFICE 停用

- **WHEN** ONLYOFFICE 的目录状态为 `employee` 或 `forced-on`，而本次启动 Office 不可用
- **THEN** 输出把 ONLYOFFICE 写为停用，其他目录项的输出不变

#### Scenario: 强制开的 bundle 已被员工取消勾选

- **WHEN** 某可管理 bundle 为 `forced-on`，而观测到的组成中没有它规范 patch 插入的任何一行
- **THEN** 输出按原顺序写出该 bundle 规范 patch 的全部行，其中的预设条目经与观测预设相同的联网工具规则处理；对办公 Agent bundle，被停用的预设条目被去掉、委派可选预设被过滤（见「Agent 启用状态经覆盖层下发」），其余行和顺序不变；若组成中只出现其中一部分行，读取器拒绝该组成，实例不启动

#### Scenario: profile 里目标不存在的行不阻止启动

- **WHEN** 员工 profile 或 home patch 里有一行，应用到该行时其 id 在此前的 bundle、profile、home 行组成中不存在（例如经 DSH 插件管理写出、指向覆盖层插入行的停用行），实例下次启动
- **THEN** 组成读取器按 DSH 语义跳过该行，实例照常启动，覆盖层状态不变；bundle 层的任何告警，以及 profile/home 层的 name mismatch、`patch insert` 目标不存在或不是 group、缺 id，以及 id 不是字符串的行，读取器仍拒绝该组成，实例不启动

#### Scenario: 目标不存在的行的 id 含行分隔符

- **WHEN** 员工 profile 或 home patch 里一行的 id 是含 U+2028 或 U+2029 的字符串，应用到该行时其 id 在此前的组成中不存在，实例下次启动
- **THEN** 组成读取器与其他字符串 id 一样跳过该行，实例照常启动，输出与不含该行时相同；id 含这些字符的 name mismatch 行和 `patch insert` 目标不存在的行，读取器仍拒绝

#### Scenario: 强制关的 bundle 覆盖了默认预设

- **WHEN** 某可管理 bundle 为 `forced-off`，其规范 patch 把预设注册表的默认预设改为它自己的预设，分别以它在观测组成中存在和缺席调用生成函数
- **THEN** 两种情况输出相同：对它插入的每一行写为停用、这些预设不再整行写出，并把预设注册表的默认预设还原为 DSH 发行默认 `standard`，使员工运行中勾选它时这些行立即生效；规范 patch 若覆盖了别的行，生成器拒绝

#### Scenario: 必启项状态异常或强制项无法激活

- **WHEN** 输入目录中某受管必启项的状态不是 `forced-on`，或某可管理项处于强制态而其规范 patch 没有任何行
- **THEN** 生成函数抛出错误，不产出覆盖层
