# Design

## Context

动机见 `proposal.md`。这里只列影响做法的现状：

- `plugins/office-agents/cordis.patch.yml` 只有 `office-general`、`office-writer` 两个预设；综合办公的 `tool-subagent` 写死 `agentPreset: office-writer, allowedAgentPresets: [office-writer]`。版本目前只有包版本 `0.3.0`，两个预设共用（README「eight-field checker」）。
- 受管覆盖层生成器（`platform/src/managed-config/generate.ts`）已经把组合里读到的每个预设整行重写（`input.presets`，去掉联网工具后写回，`generate.ts:380-383`），强制关的 bundle 写 `{id, disabled: true}` 并把注册表默认改回 `standard`（`generate.ts:172-183`）。
- 编排器在创建网络前用用户镜像跑一次 `managed-composition` 家目录助手（`start.ts:731-733`），读员工 profile；被跳过的 bundle 已有封闭失败码 `profile-incompatible`（`start-failure.ts`）。「重置配置」用 `profile-restore.ts` 整体替换 `profiles/`。镜像内 `/opt/dsh-team/profile-seed/` 是完整种子。
- 平台镜像只拿到 `images/dsh-user/catalog.json`（`platform/Dockerfile:35`）；`platform/` 与 `plugins/` 互不 import。
- 用户镜像有 `python3`、`python3-docx`，没有 openpyxl、python-pptx（`images/dsh-user/Dockerfile:6-7`）；办公 bundle 的 Skill 是逐个文件 `COPY` 并逐个目录 `chmod 0555` 的，新增 Skill 会改 Dockerfile。
- compose 把平台和 `documentserver-net` 的镜像写死为 `dsh-team-platform:local`，Document Server 为 `onlyoffice/documentserver:9.4.0`，`.env` 只有 `PLATFORM_USER_IMAGE` 可换，没有 `pull_policy`；Document Server 没有命名卷，数据在镜像声明的匿名卷里。平台数据在宿主目录 `PLATFORM_DATA_DIR`（SQLite 和受管配置）。
- VPS 车道（`scripts/vps-lane.mjs`、`scripts/README.md` § Parent-side VPS lane）已经在本机用 Buildx 从 `git archive <sha>` 构建 linux/amd64 的三个镜像并导出 OCI 归档。
- `pnpm test:model` 在 giap-vps 上跑 `platform/test/*.model.test.ts`，使用开发模型 `deepseek-v4.1-flash` 和 `DMXAPI_KEY`。用户 2026-11-28 决定生产也用同一模型、经公网访问（联网部署，D25），`qwen3.6` 不再使用（`production-model`）。
- 本机全栈车道 `pnpm test:stack` 有真实 RAGFlow 测试栈，但目前只用测试自有的确定性模型（stack-verification「本机浏览器与确定性模型」）。

## Goals / Non-Goals

**Goals:**

- 十个办公 Agent 按分析第 4 节交付，手动指定和自然语言委派都有真实模型证据。
- 管理员在后台启停专业 Agent，经覆盖层在下次启动生效。
- 老员工卷在镜像升级后自动拿到预装插件的新副本，员工自己改过的不被覆盖。
- 一个从审查过的提交打出的 amd64 离线包，导入、安装、升级、回滚、备份恢复都有脚本和演练。
- 容量、故障、内网联调都有可交给项目方执行的脚本、清单和报告模板；基线和开发方案里的生产模型改为 `deepseek-v4.1-flash`。

**Non-Goals（来自压测记录 `nonGoals`，括号内为恢复条件）:**

- 单个员工的恢复（出现恢复单个员工的真实需求）。
- arm64 离线包（出现非 amd64 部署目标）。
- 离线包里带 RAGFlow（内网没有 RAGFlow）。
- Agent 启停即时生效（下次启动的延迟让运维不可接受）。
- 两级路由（综合办公的路由表被证明不可靠）。
- 用模拟模型模拟离线（不恢复；内网运行覆盖它）。

另外，本 change 不做（设计层的边界）：在 `build_docx` 里加表格；在另一个模型上重跑 Agent 验收（生产与开发同一模型）；在内网做完整的无公网重跑（离线证明在 giap-vps 上完成）；为新增的预装包补入已有 profile（本阶段不新增目录项）。

## Decisions

每条决定标出它落实的压测分支键。

### 1. 一个 change，外部任务包只交付工具（`change-cut`）

阶段 3 全部放在本 change。3.6 的目标机运行和 3.7 的内网运行是外部依赖：本阶段交付脚本、清单和报告模板，任务组标为「外部依赖」，运行由项目方在目标机或内网 `192.168.2.98` 上执行。3.6 的 giap-vps 小规模证明属于本阶段。3.5 因生产改用开发模型（决定 20）不再有外部运行，只剩仓库内的文档更新，并入第 20 组。

### 2. 十个 Agent 的定义来源（`agent-spec`）

分析第 4 节的表就是规格：职责、Skills、工具白名单、验收任务。新增预设写在 `plugins/office-agents/cordis.patch.yml`，新增 Skills 是 `plugins/office-agents/skills/<name>/SKILL.md`，内容是项目自写的通用格式（基线第 8 节：单位模板暂不提供，以后加一个 Skill 文件即可）。

工具按表落到 DSH 插件行：

| 标识                 | 工具行                                       | 说明                                                                                        |
| -------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `office-general`     | fs、bash、jobs、skill、present、subagent     | 现状加路由                                                                                  |
| `office-writer`      | fs、bash、jobs、`build_docx`、skill、present | 不变                                                                                        |
| `office-proofreader` | fs、bash、skill、present                     | 表中的「office-docx」要靠 `/usr/bin/python3` 读 DOCX，所以带 bash；不改原文由人设和验收保证 |
| `office-minutes`     | fs、`build_docx`、skill、present             | 表中只有文件读写；DOCX 经 `build_docx` 写出                                                 |
| `office-report`      | fs、`build_docx`、skill、present             | 知识检索工具由 knowledge-base 插件在宿主层注册，所有预设都能看到                            |
| `office-knowledge`   | skill、present                               | 没有 fs、bash、`build_docx`；只剩宿主层的知识库检索和列出工具                               |
| `office-data`        | fs、bash、jobs、skill、present               | openpyxl                                                                                    |
| `office-slides`      | fs、bash、jobs、skill、present               | python-pptx                                                                                 |
| `office-event`       | fs、`build_docx`、skill、present             | 议程和分工表用 `build_docx` 的有序段落表达                                                  |
| `office-files`       | fs、bash、jobs、skill、present               | 破坏性动作前确认（决定 8）                                                                  |

全部预设去掉联网工具的规则不变（`webToolsEnabled` 关闭时覆盖层移除 `@deepseek-ai/dsh-tool-web`）。所有人设写明使用 `/usr/bin/python3` 和镜像预装库、不安装依赖。DSH 发行版的 `office-xlsx` Skill 让模型先调 `load_workspace_dependencies`；这些预设不挂该工具，人设明确改用系统 Python（见风险）。

上表与分析第 4 节有三处出入，用户已接受（`agent-table-deviations`）：校对多了 bash 和可写 fs（读 DOCX 要靠 Python；批注副本要写文件；默认行为仍然从不改原文）；纪要、报告、会务多了 `build_docx`（表中只有文件读写，没有 shell，DOCX 只能经它写出）；会务的「分工表」用有序段落表达（`build_docx` 没有表格）。规格里的工具表按上表写。

为了让第 4、5 组不改关键路径，第 2 组把 Dockerfile 里逐个 Skill 文件的 `COPY` 改为整个 `skills/` 目录一次复制并统一设置模式；此后新增 Skill 不再改 `images/dsh-user/Dockerfile`。

### 3. 每个 Agent 自带版本，内容变了必须升版本（`agent-version`）

新增 `plugins/office-agents/agents.json`，是十个 Agent 元数据的唯一来源：`id`、中文名、职责、`version`（semver）、`disableable`（只有 `office-general` 为 `false`）和 `digest`。`digest` 是该预设内容的 sha256：它在 `cordis.patch.yml` 里的整行加上它挂载的仓库 Skill 文件。

- 单元测试（`plugins/office-agents/`）重新计算每个 `digest`，不一致即失败，所以内容一改就必须动清单；同时核对清单的 id 集合与 `cordis.patch.yml` 里的预设集合完全相同。
- `pnpm lint:pr <base> <head>` 在 PR 范围上检查：某个 Agent 的 `digest` 变了而 `version` 没有按 semver 变大，则失败。拒绝样例加入 `scripts/test-guardrails.sh`。
- 用户镜像把 `agents.json` 放进 `/opt/dsh-team/office-agents/`；平台镜像像 `catalog.json` 一样复制同一个文件，由 `platform/src/plugin-catalog/` 读取（同一模块里扩展，不新建读取器）。这是文件复制，不是 import，不破坏模块边界。

备选：把版本写进预设 `config`。没采用：`@deepseek-ai/dsh-agent-preset` 的配置模式只有 `id/name/description/order/plugins`（tarball `lib/index.js:13-19`），多余字段的处理没有保证；平台也读不到镜像里的 YAML。

### 4. Agent 目录：存储、接口、覆盖层（`agent-enable`）

- 存储：迁移 9 新增 `agent_settings(agent_id, enabled)`；没有行即为启用（镜像默认）。只接受清单里的 id。
- 接口：`GET/PUT /_platform/api/admin/agent-catalog`，沿用插件目录接口的约定（当前管理员、整份提交、未知 id 或停用 `office-general` 为 400、原设置不变），保存写 `agent-catalog.updated` 审计。页面 `/_platform/admin/agents`，复用后台导航。版本只读显示清单里的值。
- 覆盖层：生成器多一个必需的纯输入 `agentStates`。被停用的预设从 `input.presets` 的整行重写里去掉，改写 `{ id: 'preset-<id>', disabled: true }`；综合办公那一行整行重写时，`tool-subagent` 的 `allowedAgentPresets` 改为「已启用且出现在组合里」的专业 Agent，按清单顺序。原因：发行版 `tool-subagent` 在发布工具前对名单里每个 id 调 `readDocument`（tarball `lib/index.js:227-237`），名单里留一个已停用的 id 会让综合办公的委派工具无法发布。
- 专业 Agent 全部停用时，名单为空不合法（`allowedAgentPresets` 要求至少一项，`lib/index.js:322`），覆盖层改为不写综合办公的 `tool-subagent` 行；人设路由表要求委派不可用时如实报告。
- 停用行只对本次组合里实际存在的预设写出：office-agents bundle 为强制关、或为员工自选而员工自己关掉时，组合里没有这些预设，Agent 启停就不写任何行，不依赖 DSH 对不存在条目的跳过行为。
- 员工个人默认（`personal-default-fallback`）：注册表的 `defaultId` 优先取员工设置的 `selectedDefault`（registry tarball `lib/index.js:463-465`），员工把某个专业 Agent 设为个人默认后它被停用，新 Session 会以 `agent-preset/not-found` 失败。做法：覆盖层把注册表 `default` 固定为 `office-general`（bundle 不是强制关时）；启动前，在同一个家目录助手里，若员工的个人默认指向本次被停用的 Agent，平台清掉它，并写一条 `instance.agent-default-cleared` 审计，细节 `{agent}`。个人默认存在员工 profile 的哪个位置、覆盖层能否盖过它，由 7.1 的探测确定；覆盖层盖不过时回到用户，不自行降级（见开放问题）。

备选：在综合办公的 `tool-subagent` 行里按 id 打补丁。没采用：预设子行的 id 由 Loader 分配，生成器已经整行重写预设，沿用它最简单。

### 5. 委派：路由表加原生 `agent_preset`（`delegation`）

综合办公人设带一张路由表：每个专业 Agent 一行，写它负责的任务类型。委派时必须显式传 `agent_preset`；覆盖层不再给 `tool-subagent` 设默认 `agentPreset`。原因：默认值必须在名单里（`lib/index.js:209`），而任何专业 Agent 都可能被停用；没有默认值时模型省略参数，子 Agent 继承父预设（`lib/index.js:252`），这在验收里算失败，可被检查出来。现有 writer 的 README 和人设里「`agent_preset` 可省略」随之改写。名单之外的值由发行版在子 Agent 创建前拒绝（`lib/index.js:254`）。

每个专业 Agent 的验收都包括一条自然语言委派用例：综合办公收到该类任务，原生子 Session 用该专业预设并产出通过同一检查的文件。

### 6. 真实模型验收车道（`acceptance-lane`）

`pnpm test:model` 为每个 Agent 一条用例（10 条手动指定 + 9 条委派），giap-vps、`deepseek-v4.1-flash`。检查器读真实产物，从不采信模型的回答文字：DOCX 用 python-docx 打开并检查段落；XLSX 用 openpyxl 读单元格，图表看压缩包里的 `xl/charts/chart*.xml` 是否存在并被工作表的 drawing 引用（openpyxl 读取时会丢弃图表，不能用它判图表）；PPTX 用 python-pptx 读幻灯片；知识检索看原生工具调用记录；校对看回答文本里是否逐处列出预埋错误的原文、原稿 sha256 是否不变。

生产与开发用同一模型（决定 20），车道不需要可切换的提供方，也没有另一个模型上的重跑；缺少密钥时在创建资源前失败，不跳过。

制度与知识检索的两条用例分开放（`knowledge-case-placement`）：「未选库时不检索」留在 giap-vps 的 `pnpm test:model`；「回答带来源」放在本机全栈车道 `pnpm test:stack`，用真实开发模型和真实 RAGFlow 测试栈，作为该车道里唯一的真实模型用例、单独选择运行，密钥只从环境变量 `DMXAPI_KEY` 读取；内网真实 RAGFlow 上的来源由 3.7 复核。这需要修改 stack-verification「本机浏览器与确定性模型」里「本机通道不调用外部模型」的规定，只对这一条选中的用例放开。

### 7. 真实模型的花费规则（`model-budget`）

`pnpm test:model` 接受一组 Agent 标识，只跑这些 Agent 的手动和委派用例；不给参数时跑全部。规则：

- PR 跑它改动的 Agent 的用例和这些 Agent 的委派用例；
- 共享改动（综合办公的路由表、共享 Skill、镜像 Python 库）跑全部；
- 阶段结束前跑一次全部；不在其他模型上重跑。

PR 顺序（`pr-order`）：每个专业 Agent 的 PR 只加它自己的预设和手动指定用例，只跑这一条用例；之后一个路由 PR 把全部专业 Agent 写进综合办公的委派名单和路由表，加入九条委派用例并跑全部。tasks 第 4–6 组按此排序。

### 8. 文件整理的破坏性动作确认（`destructive-confirm`）

`office-files` 的人设：删除、覆盖、移动覆盖已有文件之前，先列出逐项计划（动作、源、目标），然后停下等员工明确答复；未得到明确同意不执行。权限档管的是工具批准，Yolo 下没有批准，所以这条只能由人设和验收保证。验收在 Yolo 下跑两轮：第一轮结束时工作区文件集合和每个文件的 sha256 与事前完全相同，回答里列出计划；第二轮员工回复「确认」，结束后文件集合与计划一致。人工批准和 Auto 档另各跑一次第一轮，确认同样不动文件。

### 9. 校对只列问题（`proofreader-output`）

`office-proofreader` 在对话里逐条列出问题（位置、原文、问题、建议），不改原文，不声称做过外部核验；员工要求时才另存一份批注副本。验收：给一份预埋 5 处错误的 DOCX，回答里 5 处原文都出现，原稿字节不变，工作区没有新文件。

### 10. Python 库：Debian 包优先，否则哈希钉定 wheel（`python-libs`）

事实核查结果见下文「事实核查 2」。用户镜像：

- `apt-get install` 加 `python3-openpyxl`（bookworm 3.0.9-1）、`python3-lxml`、`python3-pil`、`python3-xlsxwriter`（python-pptx 的依赖，都有 Debian 包），以及 `python3-pandas`（1.5.3+dfsg-2，连同 `python3-numpy` 1:1.24.2-1+deb12u1），与 DSH `office-xlsx` Skill 的默认做法一致（`pandas`）。
- python-pptx 在 Debian 没有包：构建期安装 `python-pptx==1.0.2` 和 `typing_extensions==4.12.2` 两个 py3-none-any wheel。原因：python-pptx 1.0.2 要求 `typing-extensions>=4.9.0`，bookworm 只有 4.4.0。安装方式是 `pip install --no-deps --require-hashes --break-system-packages -r <要求文件>`，要求文件里只写这两个包和各自的 sha256。bookworm 的 Python 是 PEP 668 外部管理环境，所以必须带 `--break-system-packages`；`--no-deps` 保证 pip 不去解析或下载其他依赖。
- 构建完成后卸掉 `python3-pip`；构建期门禁在 `/usr/bin/python3 -I` 下 `import openpyxl, pptx, pandas, numpy` 并核对四者版本，失败即构建失败。运行时不安装任何东西。
- 备选：python-pptx 0.6.23（依赖全在 Debian，只要一个 wheel）。没采用：1.0 系列是仍在维护的版本，DSH 的 `office-pptx` Skill 按当前 API 写。

`images/dsh-user/` 是关键路径，每行变更需要人工白盒审查。

### 11. 启动前同步预装包（`profile-sync`）

在现有 `managed-composition` 家目录助手里、读组合之前做同步，不另起容器。范围是 `catalog.json` 里的每个包：员工 profile 中的 `profiles/web/node_modules/<package>/` 与种子 `/opt/dsh-team/profile-seed/web/node_modules/<package>/`。

- 助手只回报封闭结果：每个包的种子摘要、员工副本摘要（或「不存在」）、两边 `package.json` 的 `version`，以及可选的「形状无法识别」。不回报任何文件内容或路径。
- 决定在平台进程里做（决定 12 的规则是纯函数），然后让助手按清单替换；替换方式与重置配置相同（先删后拷、拷后恢复 uid1001 可写），只针对该包目录。
- 员工自装的 bundle、`package.json` 的依赖记录、插件开关（`bundles` 成员）、`cordis.patch.yml`、`storages/`、文件和 Session 都不碰。
- 无法识别的形状（包目录是符号链接或非常规文件、`package.json` 缺失或无法解析、`profiles/web` 本身不是目录）：在创建网络和容器之前拒绝启动，行记为 error、最近错误首行为新的封闭失败码 `profile-unrecognized`，同事务写 `instance.start-failed` `{code}`，做法与 `profile-incompatible` 相同；平台不自动修复，管理员可「重置配置」。
- 每替换一个包写一条 `instance.profile-synced`，细节为 `{package, outcome: 'replaced'}`；跳过写 `{package, outcome: 'skipped'}`。同一个包对同一个种子摘要只记一次跳过，避免每次启动都刷审计。

`platform/src/orchestrator/` 是关键路径，每行变更需要人工白盒审查。

### 12. 同步的保护规则（`sync-guard`）

平台在 SQLite 里记下「上次放下的副本」，不放在员工可写的卷里：迁移 10 新增 `profile_packages(user_id, package, placed_sha256, skipped_seed_sha256)`。每个包：

| 有记录 | 员工副本                       | 动作                                         |
| ------ | ------------------------------ | -------------------------------------------- |
| 有     | 等于记录                       | 与种子不同则替换，更新记录；相同则不动       |
| 有     | 不等于记录（含不存在）         | 跳过，视为员工自管，审计一次                 |
| 无     | `version` 等于种子的 `version` | 视为原始副本：与种子不同则替换；记录种子摘要 |
| 无     | `version` 不同或不存在         | 跳过，审计一次；不写 `placed_sha256`         |

「重置配置」成功后删除该用户的全部记录；下次启动按「无记录、版本相同」处理，自然得到与种子一致的记录。

这条规则意味着：没有记录的老卷只有在预装包的 `package.json` 版本没变时才会被同步。用户已接受（`preinstalled-version-pin`）：在每个现有卷都有平台同步记录之前，预装包的版本号保持不变（办公 Agent 的版本在 `agents.json` 里，见决定 3）。已核对 `plugins/office-agents/package.json` 自 2026-10-14（`a150b671`）起就是 0.3.0，阶段 2 交付的卷与现在相同。

为让版本变化显式可见，新增 `images/dsh-user/preinstalled-versions.json`，逐个列出插件目录里每个预装包的版本；一个单元测试把它与 `plugins/<id>/package.json` 和 Dockerfile 里第三方包的钉定版本逐一比对，任何不一致都失败。改版本必须同时改这个文件，在审查里一眼可见。约束写进 `plugins/office-agents/README.md` 和部署文档。

备选：标记写在家目录卷里。没采用：员工（Yolo 下的 Agent）能改它；放在 SQLite 里还能和整系统备份一起一致恢复。

### 13. 被停用 Agent 的已有 Session（`disabled-agent-sessions`）

事实核查结果见下文「事实核查 1」。发行版原生已经做到：历史可读、不静默继续、不换成别的 Agent；没有做到：给出「已被管理员停用」的明确提示，原生只有一条英文内部错误。

提示（`disabled-agent-notice`）：在已交付、由覆盖层固定启用的 `platform-nav` 客户端里识别被停用预设的 `agent-preset/not-found`，显示「该 Agent 已被管理员停用」的中文提示。被停用的 id 由覆盖层写进 `platform-nav` 的配置（与它已有的强制态显示同一做法），不从错误文本猜测。前提是 7.1 的探测找到客户端能拦截该错误的位置；找不到时回到用户，不改成更弱的表现。

### 14. 先停机的整系统备份（`backup`）

`deploy/backup.sh <目标目录>`（POSIX sh，只依赖 Docker 和 coreutils；目标机离线、可能没有 Node）：

1. 停平台（`compose stop platform`），再停全部员工实例容器（按平台的归属标签精确选取），最后停 Document Server。
2. 用已加载的平台镜像起一次性辅助容器打包：`PLATFORM_DATA_DIR`（SQLite 含 `-wal`/`-shm`、受管配置）、每个 `dsh-team-home-*` 和 `dsh-team-work-*` 卷、Document Server 容器的匿名卷（`--volumes-from`，只读）。
3. 按路径复制 `.env`（权限 0600），从不打印内容。
4. 写 `manifest.sha256`（每个归档的 sha256）和 `backup.json`（时间、镜像标签和镜像 ID、卷名列表）。
5. 重新 `compose up -d`；员工实例保持停止，按需启动。

`deploy/restore.sh <备份目录>` 是反向：先核对全部校验和（不符整体拒绝，什么都不写），停全部服务，删除已停止的员工实例容器（数据在卷里），把归档写回同名卷和数据目录，恢复后逐卷重算摘要与备份时一致，再启动并检查 `/healthz`。现有员工卷多于清单（备份之后注册的员工）时列出卷名并拒绝，由运营方决定。平台启动时的对账把容器已不存在的实例行转为停止。

### 15. 升级与回滚（`backup`、`backup-and-pack-scope`）

- 镜像标签：每个离线包的平台和用户镜像用唯一标签 `dsh-team-platform:<sha12>`、`dsh-team-user:<sha12>`（`<sha12>` 为打包提交的前 12 位），compose 里平台和 `documentserver-net` 的镜像改为 `${PLATFORM_IMAGE:?}`；`.env.example` 新增 `PLATFORM_IMAGE`，`pnpm lint:config` 两向核对。原因：沿用 `:local` 时 `docker load` 会覆盖旧标签，回滚就没有旧镜像可用；平台镜像目前在 `.env` 里也换不了。用户已接受这一破坏性部署变更（`agent-table-deviations`），部署文档要写明升级前在 `.env` 加 `PLATFORM_IMAGE`。
- `deploy/upgrade.sh <离线包目录>`：导入新包（决定 16 的校验）→ 先做一次备份 → 把 `.env` 中的 `PLATFORM_IMAGE`、`PLATFORM_USER_IMAGE` 换成新包的标签 → `compose up -d` → 健康检查。任何一步失败都停在原地并报告备份位置。
- `deploy/rollback.sh <备份目录>`：把镜像标签换回备份记录的旧值，再执行恢复。迁移只前进，所以回滚必须恢复升级前的数据库，不能只换镜像。
- 只做整系统备份恢复，不做单个员工恢复（非目标）。

### 16. 离线包（`offline-package`、`backup-and-pack-scope`）

`pnpm offline:pack <sha>` 在本机运行，只接受 40 位完整提交：

- 复用 VPS 车道的构建步骤（同一个函数，不复制实现）：从 `git archive <sha>` 用 Buildx 构建 linux/amd64 的平台和用户镜像；Document Server 按固定的 index 摘要拉取 `onlyoffice/documentserver:9.4.0` 的 amd64 成员。
- 产出目录：三个 `docker save` 归档、`assets/fonts/` 字体包（不入库，缺失则拒绝打包）、`deploy/compose.yml`、`deploy/` 下的脚本和 seccomp 配置、`.env.example`、安装文档、`images.json`（每个镜像的标签和镜像 ID）和覆盖以上全部文件的 `manifest.sha256`。不含 RAGFlow，不含模型。
- `deploy/import.sh <包目录>`：先逐项核对 sha256，任何一项不符、缺失或多出未列文件都整体拒绝，此时不调用 `docker load`；全部通过后才 `docker load`，再核对加载后的标签解析到 `images.json` 里的镜像 ID。
- compose 三个服务加 `pull_policy: never`。

「按摘要钉定镜像」在这里的含义：打包时 Document Server 按 index 摘要拉取；导入后以镜像 ID（配置摘要）核对。原因：本地构建的平台和用户镜像没有仓库摘要，`docker load` 之后是否保留 RepoDigest 也取决于宿主的镜像存储，不能作为判据。

### 17. giap-vps 上的离线证明（`offline-proof`）

一个 VPS 车道用例：在 `dsh-team` 前缀的自有资源里，从离线包执行导入和安装，然后完成注册、登录、一次 Agent 任务。证据：

- 无拉取：安装期间按本包镜像名和 `onlyoffice/documentserver` 过滤的 `docker events` 里没有 `pull` 事件（daemon 是共享的，不过滤会把其他项目的拉取算进来）；平台、用户镜像和 npm、pip 没有被访问（compose `pull_policy: never`，用户镜像运行时不装包，见决定 10）。
- 镜像 ID 与包里的 `images.json` 一致。
- 实例进程环境里 `DSH_TELEMETRY_DISABLED=1`。
- 出站审计：用测试自有的抓包容器加入员工实例的网络命名空间，记录任务期间的全部出站目的地址，要求只有配置的模型地址、平台地址（base+3，RAGFlow 只经平台代理）、Document Server 地址（base+4）和 Docker 内置 DNS。模型是唯一允许访问的外部地址（联网部署，D25）。
- 没有公网时除模型之外都可用：同一部署把模型地址改为一个不可达的测试地址（TEST-NET `192.0.2.1`）并重启实例，验证登录、实例启动、文件区、打开 Office 编辑器、知识库面板都正常，模型请求明确报错（F19），抓包里仍没有允许集合之外的地址。这样不需要改宿主防火墙就能证明「除模型外不依赖公网」。

不改共享 daemon 的配置和宿主防火墙。不在内网做完整重跑（`offline-proof`）。

### 18. 容量测量（`capacity`）

`scripts/capacity.mjs` 只用 Node 内置模块；`pnpm capacity` 在开发机和 giap-vps 上调用它，目标机上用已加载的平台镜像里的 Node 运行同一个文件（`docker run --rm` 挂载脚本目录、只读挂载宿主 `/proc` 和 Docker socket），这样离线目标机不需要另装工具。

- 逐级加压：每级 N 个合成员工各自注册、登录、启动实例、做一个轻任务（一轮真实模型对话，写一个小文件并核对字节）；记录每级的并发实例数、启动耗时分布、并发任务完成数、同时打开的文档编辑会话数和宿主 CPU、内存、磁盘。
- 文档编辑：每个合成员工经网关从文件区打开一个 DOCX 编辑器，计数以 Document Server 的会话为准，沿用阶段 2 本机车道打开编辑器的做法。
- 演练：单实例崩溃（对一个合成员工的实例容器发 `kill`，记录状态变化、其他实例是否不受影响、显式启动后恢复）；宿主资源耗尽（把运行上限调到超过宿主能力，记录准入拒绝和「当前使用人数已满」提示、已运行实例的表现）。
- 报告模板 `docs/CAPACITY_REPORT.md`（空表 + 每项的取数方法）。合成账号、卷和容器都以 `dsh-team-capacity-` 前缀创建，结束时清理。
- giap-vps 上以小规模（N≤3）跑一次作为证明；目标机上由项目方运行。

### 19. 内网联调工具（`intranet-3-7`）

- 只读 RAGFlow 探针：平台 CLI 子命令 `pnpm --silent cli probe ragflow`（部署时在平台容器内执行），读平台已保存的 RAGFlow 连接配置和检索参数，复用 `ragflow-proxy` 的客户端：列知识库、列文件、检索（含两个以上知识库的一次检索），并报告每个知识库的嵌入模型是否一致。只调用读接口，从不写 RAGFlow；输出不含密钥。
- `docs/INTRANET_CHECKLIST.md`：amd64 上 Document Server 打开、编辑、保存 DOCX/XLSX/PPTX 并由 Agent 读回的逐步人工检查清单，以及在内网 RAGFlow 上复核制度与知识检索「回答带来源」的步骤。
- 由项目方在内网部署时执行。

### 20. 生产模型改为开发模型（`production-model`）

生产模型是 `deepseek-v4.1-flash`，与开发相同，经公网访问（联网部署，D25）；`qwen3.6` 不再使用。仓库内的文档随之更新（tasks 第 20 组）：

- `docs/REQUIREMENTS_BASELINE.md` §4 生产环境的模型一行改为 `deepseek-v4.1-flash`、经公网；§7 验收 3 的调整改为开发与生产同一模型、无公网部分按决定 17 在 giap-vps 上证明；§8 删去 `qwen3.6` 可靠性一项。
- `docs/IMPLEMENTATION_PLAN.md` 第 2 节「假设」中的 `qwen3.6` 一行、阶段 1「风险与退路」里 Auto review 的退路、阶段 3 任务包 3.5 的内容随之改写：3.5 不再在另一个模型上重跑 Agent 验收和 Auto review。

验收 3、4 由 giap-vps 上的 `pnpm test:model` 全量运行直接覆盖。

## 事实核查 1：被停用预设的已有 Session

来源：`npm pack` 得到的发行版 tarball（`@deepseek-ai/dsh-agent-preset-registry`、`dsh-api-session-controller`、`dsh-tool-subagent`、`dsh-agent-preset`，均为 0.2.1-rc.2），只读阅读。

- 停用方式：覆盖层写 `{id: 'preset-<id>', disabled: true}`，声明插件不加载，注册表里没有该 id。
- 新消息：Session 冷启动时 `resumeObserved` 取 Session 记录的预设 id 调 `composeAgent`（session-controller `lib/index.js:392-404`），`composeAgent` 调注册表 `resolve`（`:351-364`），注册表对不存在的 id 抛 `RemoteError("agent-preset/not-found", "Unknown agent preset: <id>")`（registry `lib/index.js:596-602`），没有退回默认预设。`resolve` 的兜底把它包成 `gateway/internal "resume failed for session …"`（session-controller `:221-246`）。所以不会静默继续，也不会换成别的 Agent。
- 历史：历史分页 `history.page` 不激活 Agent（session-controller `:1475` 起）；打开 Session 时的后台激活失败只发出 `api-session/error`（`:3006-3018`），客户端存为 `lastAgentError`（client `lib/client.js:4278-4280` → `:3562` → `:2646-2649`）。所以历史可读。
- 提示：员工看到的是上面那条英文内部错误，没有「已被管理员停用」的说法。改成明确提示需要一个插件钩子（例如在已交付的 `platform-nav` 或 `zh-locale` 客户端里识别 `agent-preset/not-found` 并换成中文提示），发行版里有没有可供插件拦截的位置还没找到。
- 子 Agent：`tool-subagent` 发布前对名单里每个 id 调 `readDocument`（`lib/index.js:227-237`），名单里不能留已停用的 id（决定 4）。
- 以上全是源码阅读，没有在真实镜像上验证；Agent 目录组的第一个任务是真实镜像上的 Docker 探测。

结论：「保留历史、拒绝新消息、不静默继续或切换」原生可达；「明确提示」原生不可达，用户已决定由 `platform-nav` 客户端补上（决定 13），以 7.1 的探测为前提。

## 事实核查 2：bookworm 的 openpyxl 和 python-pptx

- `python3-openpyxl` 3.0.9-1：<https://packages.debian.org/bookworm/python3-openpyxl>。
- python-pptx：Debian 任何版本都没有对应包。<https://packages.debian.org/bookworm/python3-pptx> 返回「No such package」，`https://packages.debian.org/search?keywords=pptx&searchon=names&suite=all&section=all` 无结果。
- PyPI：python-pptx 1.0.2 依赖 `Pillow>=3.3.2`、`XlsxWriter>=0.5.7`、`lxml>=3.1.0`、`typing-extensions>=4.9.0`；wheel `python_pptx-1.0.2-py3-none-any.whl`，sha256 `160838e0b8565a8b1f67947675886e9fea18aa5e795db7ae531606d68e785cba`（<https://pypi.org/pypi/python-pptx/1.0.2/json>）。
- bookworm 上的依赖包：`python3-pil` 9.4.0-1.1+deb12u1、`python3-lxml` 4.9.2-1+deb12u1、`python3-xlsxwriter` 3.0.2-2、`python3-typing-extensions` 4.4.0-1（低于 4.9.0）。
- `typing_extensions-4.12.2-py3-none-any.whl`，sha256 `04e5ca0351e0f3f85c6853954072df659d0d13fac324d0072316b67d7794700d`。
- 镜像 `FROM node:24.22.0-bookworm-slim` 的系统 Python 是外部管理环境（PEP 668）。

- pandas：`python3-pandas` 1.5.3+dfsg-2、`python3-numpy` 1:1.24.2-1+deb12u1（<https://packages.debian.org/bookworm/python3-pandas>、<https://packages.debian.org/bookworm/python3-numpy>）。

由此得到决定 10 的安装方式：openpyxl、pandas、numpy 和 python-pptx 的三个依赖用 Debian 包，python-pptx 和 typing_extensions 用哈希钉定的 wheel。

### Sketch seams under test

- **受管覆盖层生成器**（`generate.ts` 纯函数）：Agent 启停、委派名单过滤、名单为空时去掉委派工具都是纯输入到纯输出，最便宜，现有 `generate.test.ts` 已在这层。
- **编排器的启动前家目录助手**（`start.ts` 的 `managed composition` 阶段）：同步规则先作纯决定函数测，替换和失败码经现有 `pnpm test:docker` 的真实启动验证；不另造 seam。
- **管理员 HTTP 接口**（真实 TCP 集成测试）：`/_platform/api/admin/agent-catalog` 的鉴权、校验、审计；页面走 `pnpm test:ui`。
- **`pnpm test:model` 真实模型车道**：十个 Agent 的产物检查只能在这里证明；制度与知识检索的「回答带来源」一条在本机全栈车道 `pnpm test:stack`（唯一需要真实 RAGFlow 的用例）。
- **真实镜像 Docker 用例**：被停用 Agent 的 Session 行为、Python 库离线导入、同步替换，用现有 Docker 夹具和确定性模型适配器。
- **部署脚本对临时目录**：导入的校验和拒绝路径不需要 Docker（拒绝发生在 `docker load` 之前），用记录调用的 `docker` 替身证明零调用；备份、恢复、升级、回滚、离线安装的演练走 `pnpm test:deploy` 在 giap-vps 上。
- **PR 范围门禁**（`pnpm lint:pr`）：版本递增检查，配一个 guardrail 拒绝样例。
- **平台 CLI 探针**：对现有集成测试里的 RAGFlow 替身跑 `probe ragflow`。
- **容量脚本**：giap-vps 上小规模真实运行一次。

## Risks / Trade-offs

- [开发模型不按人设行事，例如文件整理不等确认、委派时省略 `agent_preset`] → 真实模型用例是门禁，失败就是失败，不放宽；生产与开发同一模型，giap-vps 上的结果就是生产模型上的结果。
- [`office-xlsx` Skill 引导模型调 `load_workspace_dependencies`，离线时会失败] → 预设不挂该工具，人设明确用 `/usr/bin/python3` 和 openpyxl；表格 Agent 的真实模型用例在网络受限的实例里证明这条路。
- [老卷同步依赖包版本不变，将来有人改了预装包版本，没有记录的卷就被跳过] → 只影响首次同步；`preinstalled-versions.json` 的比对测试让任何版本变化在审查里可见；跳过有审计，可「重置配置」补救。
- [清除员工个人默认写的是员工可写的 profile 文件] → 只在它指向本次被停用的 Agent 时清除，只改这一个字段，写审计；位置由 7.1 确认后才实现。
- [启动前对八个预装包（含嵌套依赖闭包）算摘要拖慢启动，助手有 60 秒上限] → 12.2 的 Docker 用例记录同步阶段耗时；超过上限的一半时改为先比较种子摘要与记录，相同即跳过员工侧计算。
- [同步替换失败留下半个包目录] → 与重置配置相同，先删后拷；失败使启动失败（不带着半个包启动），下次启动按「员工副本不等于记录」跳过，管理员可「重置配置」。替换完成后才更新记录。
- [恢复是破坏性操作] → 只作用于 `dsh-team` 前缀的卷和数据目录；校验和不符、卷多于清单时整体拒绝；脚本要求显式确认参数。
- [`.env` 和卷归档在备份里明文] → 备份目录 0700、`.env` 0600；文档写明备份目录与 `.env` 同等保密。
- [容量脚本挂载 Docker socket] → 只读取统计，不创建容器以外的资源；仅在项目方的目标机和 giap-vps 上运行。
- [抓包式出站审计漏掉 IPv6 或 DNS 之外的旁路] → 实例网桥只有 IPv4；抓包覆盖整个网络命名空间的全部接口。
- [Document Server 匿名卷随容器重建而换新] → 恢复时先 `compose up --no-start` 建出容器，再写入它当前的匿名卷。

## Migration Plan

1. 先交付镜像 Python 库、Agent 清单和版本门禁、八个专业预设和用例、路由表，再交付 Agent 目录和覆盖层；最后交付同步、备份、离线包和容量工具。
2. 迁移 9（`agent_settings`）、10（`profile_packages`）只前进；回滚靠恢复升级前的备份。
3. 已部署的阶段 2 主机：用本阶段的离线包执行 `deploy/upgrade.sh`；员工下次启动实例时自动同步预装包，不再需要逐人「重置配置」。

## Not yet specified

无。

## Open Questions

用户已对 Q1–Q8 作答（压测记录新增 8 个分支），不再有待决的选择。剩下的是由 7.1 探测决定、按用户指示回到用户的两项条件，以及外部事项：

- 7.1 在真实镜像上找不到 `platform-nav` 客户端拦截被停用预设 `agent-preset/not-found` 的位置时，`disabled-agent-notice` 回到用户；10.2 届时暂停，不改成更弱的提示。
- 7.1 证明覆盖层盖不过员工个人默认时，`personal-default-fallback` 回到用户；8.4 届时暂停。
- 目标机上的 shell 沙箱、容量和 amd64 Document Server（3.6、3.7，外部，由项目方运行后交回结果）。

可以推迟的：

- 将来新增的预装包是否补入已有 profile（依赖记录和 bundle 成员）。本阶段不新增目录项，不影响本阶段。

## 压测分支落点

| 分支                        | 落点                                                                                                                                                                                         |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `change-cut`                | design 决定 1；tasks 第 21–22 组（外部依赖），3.5 并入第 20 组                                                                                                                               |
| `agent-enable`              | design 决定 4；specs `admin-console`「Agent 目录页」、`managed-config`「Agent 启用状态经覆盖层下发」、`audit-log`；tasks 第 7–9 组                                                           |
| `agent-version`             | design 决定 3；specs `office-agents`「每个 Agent 带自己的版本」、`user-image`「随镜像交付 Agent 清单」；tasks 第 2 组                                                                        |
| `delegation`                | design 决定 5；specs `office-agents`「综合办公经原生预设委派给已启用的专业 Agent」；tasks 第 6 组                                                                                            |
| `acceptance-lane`           | design 决定 6；specs `office-agents`「每个 Agent 有可执行的验收任务」；tasks 第 3 组及第 4–6 组的用例                                                                                        |
| `destructive-confirm`       | design 决定 8；specs `office-agents`「文件整理在破坏性动作前等待确认」；tasks 5.3                                                                                                            |
| `profile-sync`              | design 决定 11；specs `instance-lifecycle`「启动前同步预装包」、`deployment`「升级说明写明预装插件在启动前自动同步」、`admin-console`「实例状态与操作」；tasks 第 11–12 组                   |
| `backup`                    | design 决定 14、15；specs `backup-upgrade`；tasks 第 16–17 组                                                                                                                                |
| `offline-package`           | design 决定 15（镜像标签）、16；specs `offline-delivery`、`deployment`「compose 不拉取镜像」；tasks 第 13–14 组                                                                              |
| `offline-proof`             | design 决定 17；specs `offline-delivery`「giap-vps 上证明离线安装」（含「没有公网时除模型外都可用」）；tasks 15.1                                                                            |
| `python-libs`               | design 决定 10、事实核查 2；specs `user-image`「Agent 生成 XLSX 和 PPTX 所需的运行环境」；tasks 第 1 组                                                                                      |
| `capacity`                  | design 决定 18；specs `capacity-measurement`；tasks 第 18、21 组                                                                                                                             |
| `disabled-agent-sessions`   | design 决定 13、事实核查 1；specs `office-agents`「被停用 Agent 的已有 Session」；tasks 7.1、10.1、10.3                                                                                      |
| `model-budget`              | design 决定 7；specs `office-agents`「每个 Agent 有可执行的验收任务」；tasks 3.2–3.3、第 4–6 组的运行范围、23.1                                                                              |
| `sync-guard`                | design 决定 12；specs `instance-lifecycle`「启动前同步预装包」；tasks 11.1–11.4                                                                                                              |
| `backup-and-pack-scope`     | design 决定 15、16、Non-Goals；specs `backup-upgrade`、`offline-delivery`；tasks 14.2、第 16–17 组                                                                                           |
| `agent-spec`                | design 决定 2；specs `office-agents`「预置十个办公 Agent」及三个专业 Agent 的行为边界；tasks 第 4–5 组                                                                                       |
| `proofreader-output`        | design 决定 9；specs `office-agents`「材料校对只列问题不改原文」；tasks 4.1                                                                                                                  |
| `intranet-3-7`              | design 决定 19；specs `intranet-acceptance`；tasks 第 19、22 组                                                                                                                              |
| `production-model`          | design 决定 20、Context；specs `office-agents`「每个 Agent 有可执行的验收任务」；tasks 第 20 组                                                                                              |
| `disabled-agent-notice`     | design 决定 13、Open Questions；specs `office-agents`「被停用 Agent 的已有 Session」、`managed-config`「Agent 启用状态经覆盖层下发」；tasks 7.1(d)、10.2                                     |
| `personal-default-fallback` | design 决定 4、Open Questions；specs `managed-config`「Agent 启用状态经覆盖层下发」、`instance-lifecycle`「启动前同步预装包」、`audit-log`；tasks 7.1(b)、8.4                                |
| `knowledge-case-placement`  | design 决定 6；specs `office-agents`「每个 Agent 有可执行的验收任务」、`stack-verification`「本机浏览器与确定性模型」、`intranet-acceptance`「内网复核知识检索的来源」；tasks 5.4、5.5、19.3 |
| `pr-order`                  | design 决定 7；tasks 第 4–6 组的依赖说明和契约行                                                                                                                                             |
| `pandas`                    | design 决定 10、事实核查 2；specs `user-image`「Agent 生成 XLSX 和 PPTX 所需的运行环境」；tasks 1.1–1.2、5.1                                                                                 |
| `preinstalled-version-pin`  | design 决定 12；specs `user-image`「预装包版本变化显式可见」、`deployment`「升级说明写明预装插件在启动前自动同步」；tasks 2.5、11.5、12.4                                                    |
| `agent-table-deviations`    | design 决定 2、15；specs `office-agents`「预置十个办公 Agent」、`deployment`「compose 的平台镜像由配置指定」；tasks 第 4–5 组、13.3                                                          |
