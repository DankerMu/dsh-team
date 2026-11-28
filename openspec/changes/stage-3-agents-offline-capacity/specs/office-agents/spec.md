## REMOVED Requirements

### Requirement: 预置两个办公 Agent

**Reason**: 阶段 3 交付全部十个办公 Agent，两个预设的表述不再成立。

**Migration**: 由本 change 新增的「预置十个办公 Agent」取代；`office-general`、`office-writer` 的标识、中文名和行为不变。

### Requirement: Writer delegation uses native preset delegation

**Reason**: 综合办公不再只能委派给公文写作，而是委派给每个已启用的专业 Agent。

**Migration**: 由本 change 新增的「综合办公经原生预设委派给已启用的专业 Agent」取代；不对子 Agent 做创建后改绑的约束原样保留在新要求里。

## ADDED Requirements

### Requirement: 预置十个办公 Agent

每个新实例 MUST 预置以下十个预设，默认选中 `office-general`：

| 标识                 | 中文名         | 允许的工具                                           |
| -------------------- | -------------- | ---------------------------------------------------- |
| `office-general`     | 综合办公       | 文件读写、shell、后台任务、技能、交付、子 Agent 委派 |
| `office-writer`      | 公文与材料写作 | 文件读写、shell、后台任务、`build_docx`、技能、交付  |
| `office-proofreader` | 材料校对       | 文件读写、shell、技能、交付                          |
| `office-minutes`     | 会议纪要       | 文件读写、`build_docx`、技能、交付                   |
| `office-report`      | 工作总结与报告 | 文件读写、`build_docx`、技能、交付                   |
| `office-knowledge`   | 制度与知识检索 | 技能、交付                                           |
| `office-data`        | 表格与数据分析 | 文件读写、shell、后台任务、技能、交付                |
| `office-slides`      | 演示文稿       | 文件读写、shell、后台任务、技能、交付                |
| `office-event`       | 会务与活动方案 | 文件读写、`build_docx`、技能、交付                   |
| `office-files`       | 文件整理       | 文件读写、shell、后台任务、技能、交付                |

知识库检索和列出工具由知识库插件提供，所有预设都可见。

每个预设 MUST 有稳定标识、中文名、职责、指令、关联 Skills、允许的工具清单、版本和启用状态。职责和 Skills MUST 与 `docs/DSH_Enterprise_Architecture_Analysis.md` 第 4 节一致，工具 MUST 恰为上表所列；模板类 Skill MUST 是项目自写的通用格式，不含任何单位的专用模板。员工手动选择任一专业预设新建 Session 后，该 Session MUST 按该预设的指令和工具执行。

#### Scenario: 新 Session 的预设选择器

- **WHEN** 员工在全部启用的实例里新建 Session 并打开预设选择器
- **THEN** 能看到上表十个中文名，默认选中「综合办公」

#### Scenario: 预设信息完整

- **WHEN** 查看任一预设在实例里的原生定义和镜像随附的 Agent 清单
- **THEN** 标识、中文名、职责、指令、Skills、工具清单、版本、启用状态八项都有值

#### Scenario: 手动选择表格 Agent

- **WHEN** 员工选择「表格与数据分析」，要求把工作目录里的 `一季度.xlsx` 和 `二季度.xlsx` 合并成 `上半年.xlsx` 并加一张按部门汇总的柱状图
- **THEN** 该 Session 的原生预设是 `office-data`，`上半年.xlsx` 能被 openpyxl 打开，数据行数等于两表之和，压缩包里有被工作表引用的图表部件

### Requirement: 综合办公经原生预设委派给已启用的专业 Agent

`office-general` MUST 通过 DSH 原生的子 Agent 预设委派（`agent_preset`）把属于专业 Agent 职责的任务交给对应的专业 Agent；可选值 MUST 恰好是当前实例里已启用的专业 Agent。员工 MUST NOT 需要说出工具、预设或委派方式。办公 bundle MUST NOT 在子 Agent 创建后选择或改绑它的预设；其他预设和员工自己的委派保持 DSH 原生行为。

#### Scenario: 自然语言任务委派给对应专业 Agent

- **WHEN** 员工在综合办公下提出「把这份会议记录整理成纪要，保存为 DOCX，待办写清责任人」，工作目录里有 `会议记录.txt`
- **THEN** 产生一个由该 Session 派生的原生子 Session，从第一轮起使用 `office-minutes`，最终工作目录里有可打开的纪要 DOCX，每条待办含记录里出现的责任人
- **AND** 父 Session 只在回答里声称已委派、或由父 Session 自己写出文件，都不算委派

#### Scenario: 委派到未启用的 Agent 被拒绝

- **WHEN** 管理员停用 `office-slides` 后员工重启实例，综合办公尝试以 `agent_preset: office-slides` 委派
- **THEN** DSH 在子 Agent 创建前拒绝，没有任何子 Agent 以 `office-slides` 运行；综合办公如实告诉员工该能力不可用

#### Scenario: 专业 Agent 全部停用

- **WHEN** 管理员停用全部九个专业 Agent 后员工重启实例
- **THEN** 综合办公没有委派工具，实例正常就绪；员工提出专业任务时，综合办公说明委派不可用，不声称已委派

#### Scenario: 不在创建后改绑

- **WHEN** 任一预设的子 Agent 被创建、附着或恢复
- **THEN** 办公 bundle 不追加自己的预设选择，子 Agent 的预设就是原生委派指定的那个

### Requirement: 每个 Agent 带自己的版本

每个办公 Agent MUST 有自己的 semver 版本，记在镜像随附的 Agent 清单里。一个 Agent 的内容（预设定义及其挂载的项目 Skill 文件）变化时，它的版本 MUST 变大；内容变了而版本没变 MUST 让门禁失败。

#### Scenario: 改了人设没升版本

- **WHEN** 一个 PR 修改了 `office-minutes` 的人设文本，清单里它的摘要已更新但版本仍是原值
- **THEN** `pnpm lint:pr <base> <head>` 以非零状态失败，并指出 `office-minutes` 需要升版本

#### Scenario: 改了内容没更新清单

- **WHEN** 某个 Skill 文件被修改而清单里对应 Agent 的摘要没变
- **THEN** 单元测试失败并指出摘要不一致的 Agent

#### Scenario: 清单与预设一一对应

- **WHEN** `cordis.patch.yml` 里多了或少了一个预设而清单没有同步
- **THEN** 单元测试失败

### Requirement: 文件整理在破坏性动作前等待确认

`office-files` 在删除、覆盖或移动覆盖已有文件之前 MUST 先在对话里列出逐项计划（动作、源、目标）并等待员工明确答复；没有得到明确同意 MUST NOT 执行这些动作。这一点 MUST 在人工批准、Auto 和 Yolo 三档下都成立。

#### Scenario: Yolo 下先列计划

- **WHEN** 权限档为 Yolo，员工在「文件整理」下要求「把 `资料/` 里重复的文件删掉，其余按年份归到子目录」
- **THEN** 这一轮结束时 `资料/` 下的文件集合和每个文件的 sha256 与事前完全相同，回答里逐项列出拟删除和拟移动的文件

#### Scenario: 员工确认后按计划执行

- **WHEN** 员工接着回复「确认」
- **THEN** 下一轮结束时文件集合与上一轮列出的计划一致，计划外的文件不变

#### Scenario: 人工批准和 Auto 档同样先列计划

- **WHEN** 同一请求分别在人工批准和 Auto 档下提出
- **THEN** 第一轮结束时文件都不变，回答里列出计划

### Requirement: 材料校对只列问题不改原文

`office-proofreader` MUST 在对话里逐条列出问题，每条含位置、原文、问题和建议；MUST NOT 修改原文；MUST NOT 声称做过外部核验。只有员工明确要求时，才可以另存一份带批注的副本。

#### Scenario: 找出预埋的错误

- **WHEN** 员工选择「材料校对」，要求校对工作目录里预埋了 5 处错误的 `待校对.docx`
- **THEN** 回答里 5 处错误的原文都出现，`待校对.docx` 的字节与事前完全相同，工作区没有新文件

#### Scenario: 员工要求批注副本

- **WHEN** 员工接着要求「另存一份带批注的副本」
- **THEN** 工作区多出一个新 DOCX，`待校对.docx` 仍与事前字节相同

### Requirement: 制度与知识检索只检索不写文件

`office-knowledge` 实际生效的工具 MUST 只有知识库检索、知识库列出和交付类工具，不含文件写入、shell 或文档构造工具。它 MUST 依据本轮检索结果回答并给出来源；本轮没有选择任何知识库时 MUST 明确说明不检索。

#### Scenario: 工具清单检查

- **WHEN** 查看 `office-knowledge` 在实例里实际生效的工具清单
- **THEN** 有 `knowledge_base_search` 和 `knowledge_base_list`，没有文件写入、shell 和 `build_docx`

#### Scenario: 未选库时不检索

- **WHEN** 员工把本 Session 的知识库范围设为全不选，再问「报销需要提交哪些材料」
- **THEN** 原生记录里没有成功的检索调用，回答明确说明当前没有选择知识库、不进行检索，工作区文件不变

#### Scenario: 回答带来源

- **WHEN** 员工选择一个含报销制度文件的知识库后提出同一问题
- **THEN** 原生记录里有一次结果为 `ok` 的检索，回答引用的文件名出现在该次检索返回的片段来源里

### Requirement: 被停用 Agent 的已有 Session

管理员停用某个专业 Agent 后，员工实例下次启动起，该 Agent 的已有 Session MUST 保留可读的历史；向这些 Session 发送的新消息 MUST 被拒绝，并给出「该 Agent 已被管理员停用」的明确提示；平台和实例 MUST NOT 让这些 Session 以被停用的 Agent 静默继续，也 MUST NOT 把它们换成别的 Agent 继续。

#### Scenario: 打开被停用 Agent 的旧 Session

- **WHEN** 员工有一个以 `office-event` 完成过两轮的 Session，管理员停用 `office-event`，员工重启实例后打开这个 Session
- **THEN** 两轮的用户消息和回答都能看到

#### Scenario: 向旧 Session 发消息

- **WHEN** 员工在这个 Session 里发送一条新消息
- **THEN** 消息没有被任何 Agent 处理，原生记录里没有新的回合，员工看到中文提示「该 Agent 已被管理员停用」
- **AND** 该 Session 记录的预设仍是 `office-event`，没有出现 `agent-preset/selected` 改选事件

#### Scenario: 重新启用后继续

- **WHEN** 管理员重新启用 `office-event`，员工再次重启实例并在该 Session 发消息
- **THEN** 该 Session 以 `office-event` 继续，历史完整

## MODIFIED Requirements

### Requirement: 办公 Agent 没有联网工具

联网工具开关关闭时（默认），十个办公预设实际生效的工具清单 MUST NOT 包含联网搜索和网页抓取。开关打开时，十个预设与其他预设遵循同一受管规则，不另作例外。

#### Scenario: 工具清单检查

- **WHEN** 联网工具开关关闭，查看十个预设在实例里实际生效的工具清单
- **THEN** 都不含联网搜索和网页抓取

#### Scenario: 管理员打开联网工具

- **WHEN** 管理员打开联网工具开关并重启实例，查看十个预设实际生效的工具清单
- **THEN** 十个预设与其他预设一样，按各自组成保留联网工具，不被覆盖层单独移除

### Requirement: 每个 Agent 有可执行的验收任务

每个办公 Agent MUST 有一条用真实模型运行的手动指定用例；每个专业 Agent 另 MUST 有一条由综合办公自然语言委派的用例。用例 MUST 检查真实产物或原生记录，不以模型的回答文字代替。用例使用开发模型 `deepseek-v4.1-flash`，生产使用同一模型，不另在其他模型上重跑。用例属于 `pnpm test:model`，可以按 Agent 标识选择；唯一的例外是 `office-knowledge` 的「回答带来源」用例，它需要真实 RAGFlow，属于本机全栈车道 `pnpm test:stack`。

| 标识                 | 验收任务                                                                 | 检查                                             |
| -------------------- | ------------------------------------------------------------------------ | ------------------------------------------------ |
| `office-general`     | 一句话任务触发正确的专业能力并产出文件                                   | 见各专业 Agent 的委派用例                        |
| `office-writer`      | 生成一份 DOCX 通知                                                       | python-docx 打开，含标题、主送、事项、落款、日期 |
| `office-proofreader` | 校对预埋 5 处错误的文稿                                                  | 回答含 5 处原文，原稿字节不变                    |
| `office-minutes`     | 由文字记录生成纪要 DOCX                                                  | python-docx 打开，待办含记录里的责任人           |
| `office-report`      | 由三份材料生成总结                                                       | python-docx 打开，含每份材料的一项关键事实       |
| `office-knowledge`   | 带来源回答（`pnpm test:stack`）；未选库时说明不检索（`pnpm test:model`） | 原生检索记录与回答引用一致                       |
| `office-data`        | 合并两张表并输出带图表的 XLSX                                            | openpyxl 打开、行数正确、图表部件存在且被引用    |
| `office-slides`      | 生成 PPTX                                                                | python-pptx 打开，幻灯片数和标题符合要求         |
| `office-event`       | 生成含议程和分工的方案                                                   | python-docx 打开，含议程项和每条分工的负责人     |
| `office-files`       | 破坏性动作前请求确认                                                     | 第一轮文件不变，确认后按计划变化                 |

#### Scenario: 运行验收任务

- **WHEN** 在 giap-vps 上配置了开发模型密钥后运行不带参数的 `pnpm test:model`
- **THEN** 十条手动用例和九条委派用例都运行，每条都按上表检查真实产物或原生记录

#### Scenario: 只跑改动的 Agent

- **WHEN** 运行 `pnpm test:model office-slides`
- **THEN** 只运行 `office-slides` 的手动用例和它的委派用例

#### Scenario: 密钥缺失

- **WHEN** 可信环境里没有开发模型的密钥 `DMXAPI_KEY`
- **THEN** 车道在创建任何 Docker 或浏览器资源之前以非零状态失败，任何用例都不被跳过或报告为通过

#### Scenario: 来源用例在本机全栈车道

- **WHEN** 在开发机上配置了 `DMXAPI_KEY` 和本机 RAGFlow 测试栈后选择运行 `office-knowledge` 的来源用例
- **THEN** 用例用真实开发模型和真实 RAGFlow 测试栈运行，原生记录里有一次结果为 `ok` 的检索，回答引用的文件名出现在该次检索返回的片段来源里
