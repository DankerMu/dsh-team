# Design

## Context

动机见 `proposal.md`。这里只列影响做法的现状：

- `plugins/office-agents/cordis.patch.yml` 只有 `office-general`、`office-writer` 两个预设；综合办公的 `tool-subagent` 写死 `agentPreset: office-writer, allowedAgentPresets: [office-writer]`，人设第 25 行和 `README.md` 第 24 行写着「`agent_preset` 可省略」。两个预设都以 `customSkillDirs` 挂载整个 `skills/` 目录（`cordis.patch.yml:46-47`、`:97-98`）。版本目前只有包版本 `0.3.0`，两个预设共用（README「eight-field checker」）。
- 受管覆盖层生成器（`platform/src/managed-config/generate.ts`）已经把组合里读到的每个预设整行重写（`input.presets`，去掉联网工具后写回，`generate.ts:380-383`）；强制关的 bundle 不论是否出现在组合中都写 `{id, disabled: true}` 并把注册表默认改回 `standard`（`generate.ts:170-183`，原因是 DSH 在运行中重新组合时会重新追加覆盖层）；强制开而员工已取消勾选的 bundle 按原顺序重新写出规范 patch 的全部行（`generate.ts:150-168`）。
- 编排器在创建网络前用用户镜像跑一次 `managed-composition` 家目录助手（`start.ts:731-733`），读员工 profile；被跳过的 bundle 已有封闭失败码 `profile-incompatible`（`start-failure.ts`）。「重置配置」用 `profile-restore.ts` 整体替换 `profiles/`。镜像内 `/opt/dsh-team/profile-seed/` 是完整种子。
- 平台镜像只拿到 `images/dsh-user/catalog.json`（`platform/Dockerfile:35`）；`platform/` 与 `plugins/` 互不 import。
- 用户镜像有 `python3`、`python3-docx`，没有 openpyxl、python-pptx（`images/dsh-user/Dockerfile:6-7`）；办公 bundle 的 Skill 是逐个文件 `COPY` 并逐个目录 `chmod 0555` 的，新增 Skill 会改 Dockerfile。
- compose 把平台和 `documentserver-net` 的镜像写死为 `dsh-team-platform:local`，Document Server 为 `onlyoffice/documentserver:9.4.0`，`.env` 只有 `PLATFORM_USER_IMAGE` 可换，没有 `pull_policy`；compose 以相对路径绑定 `./deploy/document-server-command.conf` 和 `./assets/fonts`（`deploy/compose.yml:113-124`，`create_host_path: false`）。Document Server 没有命名卷，数据在镜像声明的匿名卷里，其中包括保存被拒文档的 forgotten 副本（office-editing 规格）。平台数据在宿主目录 `PLATFORM_DATA_DIR`（SQLite），每个实例的受管覆盖层在 `PLATFORM_MANAGED_CONFIG_DIR`。阶段 2 的部署是仓库检出目录加本地构建的 `:local` 镜像，`.env` 里没有 `PLATFORM_IMAGE`。
- 平台没有账号删除。员工卷和网络按用户标识命名：`dsh-team-home-<id>`、`dsh-team-work-<id>`（`volumes.ts:39-40`，带 `dsh-team.user` 标签）、`dsh-team-net-<id>`（`networks.ts:31`），所以不能靠名称前缀区分合成员工。
- VPS 车道（`scripts/vps-lane.mjs`、`scripts/README.md` § Parent-side VPS lane）已经在本机用 Buildx 从 `git archive <sha>` 构建 linux/amd64 的三个镜像并导出 OCI 归档，上传后只跑受管 `pnpm test:docker` 和两个固定的 `pnpm test:deploy` 文件；它不打离线包，也没有容量步骤。
- `pnpm test:model` 在 giap-vps 上跑 `platform/test/*.model.test.ts`，使用开发模型 `deepseek-v4.1-flash` 和 `DMXAPI_KEY`；真实模型运行经 `pnpm ci:model <sha> <ref> [--rerun=…]` 的受信通道（`scripts/ci-vps-run.mjs:7-13`），`.github/workflows/model.yml` 由推送触发、没有输入。用户 2026-11-28 决定生产也用同一模型、经公网访问（联网部署，D25），`qwen3.6` 不再使用（`production-model`）。
- 本机全栈车道 `pnpm test:stack` 有真实 RAGFlow 测试栈，但目前只用测试自有的确定性模型（stack-verification「本机浏览器与确定性模型」）。

## Goals / Non-Goals

**Goals:**

- 十个办公 Agent 按分析第 4 节交付，手动指定和自然语言委派都有真实模型证据。
- 管理员在后台启停专业 Agent，经覆盖层在下次启动生效；被停用时综合办公告知员工并自己完成。
- 老员工卷在镜像升级后自动拿到预装插件的新副本，员工自己改过的不被覆盖。
- 一个从审查过的提交打出的 amd64 离线包，导入、安装、升级、回滚、备份恢复都有脚本和演练。
- 管理员能删除已禁用且实例已停止的账号；容量脚本借此精确清理合成员工。
- 容量、故障、内网联调都有可交给项目方执行的脚本、清单和报告模板；基线和开发方案里的生产模型改为 `deepseek-v4.1-flash`。

**Non-Goals（来自压测记录 `nonGoals`，括号内为恢复条件）:**

- 单个员工的恢复（出现恢复单个员工的真实需求）。
- arm64 离线包（出现非 amd64 部署目标）。
- 离线包里带 RAGFlow（内网没有 RAGFlow）。
- Agent 启停即时生效（下次启动的延迟让运维不可接受）。
- 两级路由（综合办公的路由表被证明不可靠）。
- 用模拟模型模拟离线（不恢复；giap-vps 的离线证明把模型地址换成不可达地址来证明「除模型外都可用」，内网不做完整重跑）。

另外，本 change 不做（设计层的边界）：在 `build_docx` 里加表格；在另一个模型上重跑 Agent 验收（生产与开发同一模型）；在内网做完整的无公网重跑（离线证明在 giap-vps 上完成）；为新增的预装包补入已有 profile（本阶段不新增目录项）。

## Decisions

每条决定标出它落实的压测分支键。

### 1. 一个 change，外部任务包只交付工具（`change-cut`）

阶段 3 全部放在本 change。3.6 的目标机运行和 3.7 的内网运行是外部依赖：本阶段交付脚本、清单和报告模板，任务组标为「外部依赖」，运行由项目方在目标机或内网 `192.168.2.98` 上执行。3.6 的 giap-vps 小规模证明属于本阶段。3.5 因生产改用开发模型（决定 20）不再有外部运行，只剩仓库内的文档更新，并入第 42 组。

### 2. 十个 Agent 的定义来源（`agent-spec`）

分析第 4 节的表就是规格：职责、Skills、工具白名单、验收任务。新增预设写在 `plugins/office-agents/cordis.patch.yml`，新增 Skills 是 `plugins/office-agents/skills/<agent-id>/<name>/SKILL.md`，内容是项目自写的通用格式（基线第 8 节：单位模板暂不提供，以后加一个 Skill 文件即可）。

工具按表落到 DSH 插件行：

| 标识                 | 工具行                                                                                          | 说明                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `office-general`     | fs、bash、jobs、skill、present、subagent、subagent-control（`send_message`、`interrupt_agent`） | 现状加路由；subagent-control 用于把员工对文件整理计划的确认转给同一个文件整理子 Agent       |
| `office-writer`      | fs、bash、jobs、`build_docx`、skill、present                                                    | 不变                                                                                        |
| `office-proofreader` | fs、bash、skill、present                                                                        | 表中的「office-docx」要靠 `/usr/bin/python3` 读 DOCX，所以带 bash；不改原文由人设和验收保证 |
| `office-minutes`     | fs、`build_docx`、skill、present                                                                | 表中只有文件读写；DOCX 经 `build_docx` 写出                                                 |
| `office-report`      | fs、`build_docx`、skill、present                                                                | 知识检索工具由 knowledge-base 插件在宿主层注册，所有预设都能看到                            |
| `office-knowledge`   | skill、present                                                                                  | 没有 fs、bash、`build_docx`；生效工具只有 Skill 加载、交付和宿主层的知识库检索、列出        |
| `office-data`        | fs、bash、jobs、skill、present                                                                  | openpyxl                                                                                    |
| `office-slides`      | fs、bash、jobs、skill、present                                                                  | python-pptx                                                                                 |
| `office-event`       | fs、`build_docx`、skill、present                                                                | 议程和分工表用 `build_docx` 的有序段落表达                                                  |
| `office-files`       | fs、bash、jobs、skill、present                                                                  | 破坏性动作前确认（决定 8）                                                                  |

全部预设去掉联网工具的规则不变（`webToolsEnabled` 关闭时覆盖层移除 `@deepseek-ai/dsh-tool-web`）。所有人设写明使用 `/usr/bin/python3` 和镜像预装库、不安装依赖。DSH 发行版的 `office-xlsx` Skill 让模型先调 `load_workspace_dependencies`；这些预设不挂该工具，人设明确改用系统 Python（见风险）。

上表与分析第 4 节有三处出入，用户已接受（`agent-table-deviations`）：校对多了 bash 和可写 fs（读 DOCX 要靠 Python；批注副本要写文件；默认行为仍然从不改原文）；纪要、报告、会务多了 `build_docx`（表中只有文件读写，没有 shell，DOCX 只能经它写出）；会务的「分工表」用有序段落表达（`build_docx` 没有表格）。规格里的工具表按上表写。

Skill 按 Agent 分目录：每个专业 Agent 的 `customSkillDirs` 只指向 `skills/<agent-id>/`；`office-general` 和 `office-writer` 共用的 `official-writing` 移到 `skills/shared/`，两者只挂 `skills/shared/`。这样一个专业 Agent 的 PR 只改它自己的目录，不改其他 Agent 的摘要（决定 3、7）。第 4 组一次完成移动，并把 Dockerfile 里逐个 Skill 文件的 `COPY` 改为整个 `skills/` 目录一次复制、统一设置模式；此后新增 Skill 不再改 `images/dsh-user/Dockerfile`。两个现有 Agent 的摘要因此变化，在第 4 组升为 1.1.0。

### 3. 每个 Agent 自带版本，内容变了必须升版本（`agent-version`）

新增 `plugins/office-agents/agents.json`，是十个 Agent 元数据的唯一来源：`id`、中文名、职责、`version`（semver）、`disableable`（只有 `office-general` 为 `false`）、`skillDirs`（它挂载的 Skill 目录，相对 bundle 根：`skills` 或 `skills/<子目录>`）和 `digest`。`digest` 是该预设内容的 sha256：它在 `cordis.patch.yml` 里的整行，加上 `skillDirs` 所列目录下的全部文件。

- 单元测试（`plugins/office-agents/`）重新计算每个 `digest`，不一致即失败，所以内容一改就必须动清单；同时核对清单的 id 集合与 `cordis.patch.yml` 里的预设集合完全相同，并核对每个预设行的 `customSkillDirs` 恰为它的 `skillDirs`。
- `pnpm lint:pr <base> <head>` 在 PR 范围上检查：某个 Agent 的 `digest` 变了而 `version` 没有按 semver 变大，则失败。拒绝样例加入 `scripts/test-guardrails.sh`。
- 用户镜像把 `agents.json` 放进 `/opt/dsh-team/office-agents/`；平台镜像像 `catalog.json` 一样复制同一个文件，由 `platform/src/plugin-catalog/` 读取（同一模块里扩展，不新建读取器；与第一个调用方 Agent 目录接口同一 PR，第 12 组）。这是文件复制，不是 import，不破坏模块边界。

备选：把版本写进预设 `config`。没采用：`@deepseek-ai/dsh-agent-preset` 的配置模式只有 `id/name/description/order/plugins`（tarball `lib/index.js:13-19`），多余字段的处理没有保证；平台也读不到镜像里的 YAML。

### 4. Agent 目录：存储、接口、覆盖层（`agent-enable`）

- 存储：迁移 9 新增 `agent_settings(agent_id, enabled)`；没有行即为启用（镜像默认）。只接受清单里的 id。
- 接口：`GET/PUT /_platform/api/admin/agent-catalog`，沿用插件目录接口的约定（当前管理员、整份提交、未知 id 或停用 `office-general` 为 400、原设置不变），保存写 `agent-catalog.updated` 审计。页面 `/_platform/admin/agents`，复用后台导航。版本只读显示清单里的值。
- 覆盖层：生成器多一个必需的纯输入 `agentStates`（清单各项及其启用状态）。规则：
  - 每个被停用的预设都写 `{ id: 'preset-<id>', disabled: true }`，不论它是否出现在本次组合中。原因与强制关相同：员工自选的 bundle 在启动时被员工关掉、运行中又重新勾选时，DSH 重新组合并重新追加覆盖层，目标不存在的行此前被跳过（managed-config「profile 里目标不存在的行不阻止启动」），只有一直写着这一行，被停用的预设才不会随勾选回来。bundle 强制关时它的停用行已覆盖全部预设，不再重复写。
  - 出现在组合中的被停用预设不再整行重写；强制开而员工已取消勾选、由覆盖层重新写出规范 patch 时，从这些行里去掉被停用的预设，并同样过滤综合办公的委派名单。
  - 综合办公那一行整行重写时，`tool-subagent` 的 `allowedAgentPresets` 改为已启用的专业 Agent，按清单顺序，不设默认 `agentPreset`。原因：发行版 `tool-subagent` 在发布工具前对名单里每个 id 调 `readDocument`（tarball `lib/index.js:227-237`），名单里留一个已停用的 id 会让委派工具无法发布。
  - 专业 Agent 全部停用时，名单为空不合法（`allowedAgentPresets` 要求至少一项，`lib/index.js:322`），覆盖层改为不写综合办公的 `tool-subagent` 行。
  - 部署默认（2026-12-12 按 11.1 的用户决定改写，原规则是覆盖层固定 `office-general`）：覆盖层不为 Agent 启用状态写注册表行，部署默认由 office bundle 自带的注册表行（`plugins/office-agents/cordis.patch.yml:1-3`）给出。强制关时仍写 `standard`；强制开而员工已取消勾选、覆盖层重新写出规范 patch 时，其中的注册表行原样保留（用户决定，2026-12-12）。这两种情形下员工改不了个人默认，作为已知限制。
  - `platform-nav` 行的 `config` 新增 `disabledAgents`：被停用专业 Agent 的标识数组，按清单顺序，没有时为空数组，不论 bundle 状态都写，供停用提示使用（决定 13）。
- 员工个人默认（`personal-default-fallback`）：注册表的 `defaultId` 优先取员工设置的 `selectedDefault`（registry tarball `lib/index.js:463-465`），员工把某个专业 Agent 设为个人默认后它被停用，新 Session 会以 `agent-preset/not-found` 失败。做法：除上面的部署默认外，启动前在同一个家目录助手里，若员工的个人默认指向本次被停用的 Agent，平台清掉它，并写一条 `instance.agent-default-cleared` 审计，细节 `{agent}`。个人默认存在员工 profile 的哪个位置、覆盖层能否盖过它，由 11.1 的探测确定；盖不过时回到用户，不自行降级（见开放问题）。
- 11.1 的结果与用户决定（2026-12-11，证据见「事实核查 1」）：
  - 个人默认存在员工 profile 的 `cordis.patch.yml`（`profiles/web/cordis.patch.yml` 中 `agent-preset-registry` 行的 `selectedDefault`），覆盖层的注册表行盖不过它（11.1(b) 不成立）。用户决定第 15 组按上面的做法进行：启动前只清除这一个字段，不靠覆盖层。
  - 覆盖层只要带注册表行，员工就改不了个人默认（`settings/update` 返回 `settings/rejected`）。所以用户决定覆盖层不再写 `office-general` 的部署默认，部署默认由 office bundle 自带的注册表行（`plugins/office-agents/cordis.patch.yml:1-3`）给出。强制关时仍写 `standard`，这是今天的行为：bundle 被强制关时员工改不了个人默认，作为已知限制记录。还没定的一种情形：bundle 强制开、员工已取消勾选时，覆盖层重新写出的规范行里含 bundle 的注册表行（`default: office-general`）。保留这一行，员工就改不了个人默认；去掉它，部署默认会退回发行默认 `standard`。由第 13 组的 fixture 明确取哪一种，需要时回到用户。上面「部署默认」一条和规格 `managed-config`「Agent 启用状态经覆盖层下发」中固定 `office-general` 的要求与场景，由第 13 组的 fixture 改写。（已定，2026-12-12：用户决定保留这一行，见上面「部署默认」一条；规格已由第 13 组 fixture 改写。）
  - 名单里留一个被停用的 id，不只是委派工具发布不了：显式以 `office-general` 新建 Session 也直接失败（11.1(c)）。员工自选的 bundle 在运行中重新勾选后同样如此（11.1(e) 不成立）。用户决定覆盖层始终整行替换 `preset-office-general` 的 `config`（名单按启用状态过滤，规则同上），不论 bundle 是强制开还是员工自选。bundle 未启用时这一行的目标不存在，预期只告警、被跳过（11.1 只证明了目标不存在的 `disabled: true` 行不阻止启动，目标不存在的 `config` 行同样由 17.2 证明）；运行中重新勾选后，这一行排在 bundle 行之后生效。启动时的整行替换已由 11.1(c) 的启动 E 证明；运行中生效还没有直接验证，由 17.2 的 Docker 用例证明。综合办公不在本次组合中（员工自选且已关闭 bundle）时，整行的内容取 office bundle 的规范 patch；组合读取器目前只读强制态 bundle 的规范 patch，用户决定（2026-12-12）：第 13 组只在生成器里定规则（有专业 Agent 被停用、综合办公不在组合中而输入里没有 office bundle 的规范 patch 时抛错，全部启用时不写这一行），读取器在员工自选状态下也读 office bundle 的规范 patch、且不套用强制态校验的改动归第 14 组。

备选：在综合办公的 `tool-subagent` 行里按 id 打补丁。没采用：预设子行的 id 由 Loader 分配，生成器已经整行重写预设，沿用它最简单。

### 5. 委派：路由表、原生 `agent_preset` 和停用路由（`delegation`、`disabled-route`）

综合办公人设带一张路由表：每个专业 Agent 一行，写它负责的任务类型。委派时必须显式传 `agent_preset`；覆盖层不再给 `tool-subagent` 设默认 `agentPreset`。原因：默认值必须在名单里（`lib/index.js:209`），而任何专业 Agent 都可能被停用；没有默认值时模型省略参数，子 Agent 继承父预设（`lib/index.js:252`），这在验收里算失败，可被检查出来。`cordis.patch.yml` 第 25 行和 `README.md` 第 24 行「`agent_preset` 可省略」随之改写；`cordis.patch.yml` 第 31 行、`README.md` 第 29 行和共享 Skill `official-writing/SKILL.md` 第 10 行「委派不可用时不得由父 Agent 自己写作」改为下面的停用路由规则（共享 Skill 变化，`office-writer` 同时升版本）。名单之外的值由发行版在子 Agent 创建前拒绝（`lib/index.js:254`）。

停用路由（用户决定 `disabled-route`）：委派工具的 `agent_preset` 参数是一个枚举，取值恰为过滤后的名单，并附每个预设的描述（`lib/index.js:400-402`、`:233-234`），模型能直接看到哪些专业 Agent 可用。人设是静态的，规则写成：

- 规则写在人设 `prefix` 里，紧跟第一句身份说明：每轮开始先对照委派工具的可选值；只有当员工任务对应的路由表专业 Agent 不在可选值里，或没有委派工具时，才表示它已被管理员停用，仅在这种情况下：直接用自己的工具完成；最终回答的第一行只写这句原文：「<中文名>已被管理员停用，由综合办公直接处理」，<中文名>取委派表里该标识后括号中的中文名，不写 office-writer 这类标识，例如 office-writer 停用时写「公文与材料写作已被管理员停用，由综合办公直接处理」，office-files 停用时写「文件整理已被管理员停用，由综合办公直接处理」，前面不加标题或其他文字，交付文件后、或列出计划和问题等员工答复的最终回答也是如此；
- 在可选值里而委派失败（创建失败、被拒、取消），按原规则如实报告失败，不改成自己写出后声称已委派；
- 自己完成时沿用该专业 Agent 的边界：整理文件在删除、覆盖、移动覆盖前列计划并等待明确答复（决定 8）；校对只列问题、不改原文（决定 9）；制度检索只依据检索结果回答、不写文件。

`office-writer` 已启用时，写作任务仍必须委派（office-agents「Native writer child composition precedes work」加上启用前提）。

文件整理的委派：综合办公把整理任务委派给 `office-files`；第一轮子 Session 只列计划；员工在父 Session 回复确认后，父经原生续接（DSH 0.2.1-rc.2 的子 Agent 都可续接）把确认交给同一个 `office-files` 子 Session，删除和移动由子 Session 执行，父 Session 不直接调用删除或移动。

每个专业 Agent 的验收都包括一条自然语言委派用例：综合办公收到该类任务，原生子 Session 用该专业预设并产出通过同一检查的文件。

### 6. 真实模型验收车道（`acceptance-lane`）

`pnpm test:model` 的完整集合：十条手动指定用例（每个 Agent 一条；`office-general` 的手动用例是一项普通文件任务，由它自己完成、不产生子 Session）、九条委派用例（每个专业 Agent 一条）、四条停用路由用例（停用 `office-writer`、`office-files`、`office-proofreader` 后在综合办公下分别提出对应任务，委派工具在而可选值被过滤；以及停用全部九个专业 Agent、没有委派工具时提出通知任务）和一条委派失败用例（测试自有覆盖层让 `office-writer` 留在可选值里而激活失败，综合办公必须如实报告失败、不自己写出），共二十四条，giap-vps、`deepseek-v4.1-flash`。确定性模型的 Docker 用例（14.1）只证明工具层面的过滤和拒绝，人设的告知与如实报告只能由真实模型证明。

检查器读真实产物，从不采信模型的回答文字：DOCX 用 python-docx 打开并检查段落；XLSX 用 openpyxl 读单元格，图表看压缩包里的 `xl/charts/chart*.xml` 是否存在并被工作表的 drawing 引用（openpyxl 读取时会丢弃图表，不能用它判图表）；PPTX 用 python-pptx 读幻灯片；知识检索看原生工具调用记录；校对看回答文本里是否逐处列出预埋错误的原文、原稿 sha256 是否不变。每个专业 Agent 的手动和委派用例另检查原生记录里有该 Agent 加载其 Skill 的调用（验收 4「调用适当的内置办公 Agent、Skill 和工具」）；`office-general` 的手动用例是普通文件任务，不作此检查。`office-knowledge` 的委派用例在没有知识库的 giap-vps 上断言子 Session 预设为 `office-knowledge`、没有成功检索、工作区无新文件。

生产与开发用同一模型（决定 20），车道不需要可切换的提供方，也没有另一个模型上的重跑；缺少密钥时在创建资源前失败，不跳过。

制度与知识检索的用例分开放（`knowledge-case-placement`）：giap-vps 的 `pnpm test:model` 上实例没有知识库工具，那里的手动用例只证明「没有检索工具时说明未检索」；「回答带来源」和「全不选时不检索」（工具可用、范围为空）放在本机全栈车道 `pnpm test:stack`，用真实开发模型和真实 RAGFlow 测试栈，是该车道里唯一的真实模型用例、单独选择运行（一次运行两个回合），密钥只从环境变量 `DMXAPI_KEY` 读取；内网真实 RAGFlow 上的来源由 3.7 复核。这需要修改 stack-verification「本机浏览器与确定性模型」里「本机通道不调用外部模型」的规定，只对这一条选中的用例放开。

### 7. 真实模型的花费规则（`model-budget`）

`pnpm test:model` 接受一组 Agent 标识，只跑这些 Agent 的手动、委派和停用路由用例；不给参数时跑全部。选择经受信通道传到 VPS：`pnpm ci:model <sha> <ref> --agents=<id,…>` 把选择写进请求文件并绑定进该 SHA 的一次性能力，受信端只按能力里的选择运行；标识不在该 SHA 的清单里、格式不对或与能力不一致时，在签发能力和任何 VPS 动作之前拒绝。`.github/workflows/model.yml` 不改；若实现证明必须改 `.github/workflows/`，PR 描述按 AGENTS.md 标明。规则：

- PR 跑它改动的 Agent 的用例；
- 共享改动（综合办公的路由表、共享 Skill 和 Skill 布局、镜像 Python 库）跑全部；
- 阶段结束前跑一次全部；不在其他模型上重跑。

PR 顺序（`pr-order`）：每个专业 Agent 的 PR 只加它自己的预设、Skill 目录和手动指定用例，只跑这一条用例；之后一个路由 PR 把全部专业 Agent 写进综合办公的委派名单和路由表，加入九条委派用例和综合办公的手动用例并跑全部。停用路由用例依赖覆盖层能停用 Agent，排在编排器接线之后（tasks 第 17 组）。tasks 第 7–10 组按此排序。

### 8. 文件整理的破坏性动作确认（`destructive-confirm`）

`office-files` 的人设：删除、覆盖、移动覆盖已有文件之前，先列出逐项计划（动作、源、目标），然后停下等员工明确答复；未得到明确同意不执行。权限档管的是工具批准，Yolo 下没有批准，所以这条只能由人设和验收保证。验收在 Yolo 下跑两轮：第一轮结束时工作区文件集合和每个文件的 sha256 与事前完全相同，回答里列出计划；第二轮员工回复「确认」，结束后文件集合与计划一致。人工批准和 Auto 档另各跑一次第一轮，确认同样不动文件。同一规则写进综合办公的人设，用于 `office-files` 被停用、由综合办公自己整理的情况（决定 5）。

### 9. 校对只列问题（`proofreader-output`）

`office-proofreader` 在对话里逐条列出问题（位置、原文、问题、建议），不改原文，不声称做过外部核验；员工要求时才另存一份批注副本。验收：给一份预埋 5 处错误的 DOCX，回答里 5 处原文都出现，原稿字节不变，工作区没有新文件；第二轮要求批注副本，工作区多出一个可打开的 DOCX，原稿仍不变。

### 10. Python 库：Debian 包优先，否则哈希钉定 wheel（`python-libs`、`pandas`）

事实核查结果见下文「事实核查 2」。用户镜像：

- `apt-get install` 加 `python3-openpyxl`（bookworm 3.0.9-1）、`python3-lxml`、`python3-pil`、`python3-xlsxwriter`（python-pptx 的依赖，都有 Debian 包），以及 `python3-pandas`（1.5.3+dfsg-2，连同 `python3-numpy` 1:1.24.2-1+deb12u1），与 DSH `office-xlsx` Skill 的默认做法一致（`pandas`）。
- python-pptx 在 Debian 没有包：构建期安装 `python-pptx==1.0.2` 和 `typing_extensions==4.12.2` 两个 py3-none-any wheel。原因：python-pptx 1.0.2 要求 `typing-extensions>=4.9.0`，bookworm 只有 4.4.0。安装方式是 `pip install --no-deps --require-hashes --break-system-packages -r <要求文件>`，要求文件里只写这两个包和各自的 sha256。bookworm 的 Python 是 PEP 668 外部管理环境，所以必须带 `--break-system-packages`；`--no-deps` 保证 pip 不去解析或下载其他依赖。
- 构建完成后卸掉 `python3-pip`；构建期门禁在 `/usr/bin/python3 -I` 下 `import openpyxl, pptx, pandas, numpy` 并核对四者版本，失败即构建失败。运行时不安装任何东西。
- 备选：python-pptx 0.6.23（依赖全在 Debian，只要一个 wheel）。没采用：1.0 系列是仍在维护的版本，DSH 的 `office-pptx` Skill 按当前 API 写。

`images/dsh-user/` 是关键路径，每行变更需要人工白盒审查。

### 11. 启动前同步预装包（`profile-sync`）

在现有 `managed-composition` 家目录助手里、读组合之前做同步，不新增助手角色。已同步的卷每次启动仍只运行一个助手容器：测量和读组合在同一次运行里。需要算员工副本摘要或需要替换的启动会多运行几次同一角色的助手（副本摘要、替换、之后再读组合），因为决定 12 要求替换前先在 SQLite 提交待完成记录，而助手是一次性容器、只能在退出后经 stdout 交回结果（23.1 的 fixture 列出每种情况的运行次数）。范围是 `catalog.json` 里的每个包：员工 profile 中的 `profiles/web/node_modules/<package>/` 与种子 `/opt/dsh-team/profile-seed/web/node_modules/<package>/`。

- 助手只回报封闭结果：每个包的种子摘要、员工副本摘要（或「不存在」、「未计算」）、两边 `package.json` 的 `version`，以及可选的「形状无法识别」。不回报任何文件内容或路径。
- 决定在平台进程里做（决定 12 的规则是纯函数），然后让助手按清单替换；替换方式与重置配置相同（先删后拷、拷后恢复 uid1001 可写），只针对该包目录。
- 员工自装的 bundle、`package.json` 的依赖记录、插件开关（`bundles` 成员）、`cordis.patch.yml`、`storages/`、文件和 Session 都不碰。
- 无法识别的形状（包目录是符号链接或非常规文件、`package.json` 缺失或无法解析、`profiles/web` 本身不是目录）：在创建网络和容器之前拒绝启动，行记为 error、最近错误首行为新的封闭失败码 `profile-unrecognized`，同事务写 `instance.start-failed` `{code}`，做法与 `profile-incompatible` 相同；平台不自动修复，管理员可「重置配置」。
- 每替换一个包写一条 `instance.profile-synced`，细节为 `{package, outcome: 'replaced'}`；跳过写 `{package, outcome: 'skipped'}`。同一个包对同一个种子摘要只记一次跳过，避免每次启动都刷审计。

`platform/src/orchestrator/` 是关键路径，每行变更需要人工白盒审查。

### 12. 同步的保护规则（`sync-guard`）

平台在 SQLite 里记下「上次放下的副本」，不放在员工可写的卷里：迁移 10 新增 `profile_packages(user_id, package, placed_sha256, skipped_seed_sha256, pending_seed_sha256)`。「有记录」指 `placed_sha256` 非空。每个包：

| 状态                   | 员工副本                       | 动作                                                                   |
| ---------------------- | ------------------------------ | ---------------------------------------------------------------------- |
| 有待完成记录           | 不计算                         | 上次替换中途失败：重新替换；再失败则以 `profile-unrecognized` 拒绝启动 |
| 有记录，种子等于记录   | 不计算                         | 不动                                                                   |
| 有记录，种子不等于记录 | 等于记录                       | 替换，更新记录                                                         |
| 有记录，种子不等于记录 | 不等于记录（含不存在）         | 跳过，视为员工自管；对这个种子摘要审计一次                             |
| 无记录                 | `version` 等于种子的 `version` | 视为原始副本：与种子不同则替换，相同则不动；记录种子摘要               |
| 无记录                 | `version` 不同或不存在         | 跳过，对这个种子摘要审计一次；不写 `placed_sha256`                     |

替换前先在 SQLite 写 `pending_seed_sha256`（提交后才动卷），替换完成后在同一事务里写 `placed_sha256` 并清除待完成；所以中途失败留下的半个包目录不会被下一次启动当成「员工改过」而跳过。「种子等于记录」时不计算员工副本的摘要：此时不论员工副本如何都不会替换，跳过审计也没有意义；这让已同步的卷在每次启动时只为种子算摘要（同步耗时风险见下文，用 23.2 记录的耗时作证据）。

「重置配置」成功后删除该用户的全部记录（含待完成）；下次启动按「无记录、版本相同」处理，自然得到与种子一致的记录。

这条规则意味着：没有记录的老卷只有在预装包的 `package.json` 版本没变时才会被同步。用户已接受（`preinstalled-version-pin`）：在每个现有卷都有平台同步记录之前，预装包的版本号保持不变（办公 Agent 的版本在 `agents.json` 里，见决定 3）。已核对 `plugins/office-agents/package.json` 自 2026-10-14（`a150b671`）起就是 0.3.0，阶段 2 交付的卷与现在相同。Docker 用例的老卷夹具：提交一个由 `git archive 985c0476 plugins/office-agents` 生成的测试归档（测试核对其 sha256；车道的 `git archive` 树没有历史，运行时取不到旧版本），用当前镜像初始化卷后，由测试自有的一次性容器把卷中 `@dsh-team/office-agents` 换成该归档内容，并清空该用户的同步记录（车道只构建当前提交，不另建阶段 2 镜像）。

为让版本变化显式可见，新增 `images/dsh-user/preinstalled-versions.json`，逐个列出插件目录里每个预装包的版本；一个单元测试把它与 `plugins/<id>/package.json` 和 Dockerfile 里第三方包的钉定版本逐一比对，任何不一致都失败。改版本必须同时改这个文件，在审查里一眼可见。约束写进 `plugins/office-agents/README.md` 和部署文档。

备选：标记写在家目录卷里。没采用：员工（Yolo 下的 Agent）能改它；放在 SQLite 里还能和整系统备份一起一致恢复。

### 13. 被停用 Agent 的已有 Session（`disabled-agent-sessions`）

事实核查结果见下文「事实核查 1」。发行版原生已经做到：历史可读、不静默继续、不换成别的 Agent；没有做到：给出「已被管理员停用」的明确提示。打开 Session 时员工什么也看不到（`lastAgentError` 没有界面渲染），发送时只出现英文 Toast「resume failed for session …: RemoteError: Unknown agent preset: <id> (gateway/internal)」（11.1(a)、(d) 的对照启动）。

提示（`disabled-agent-notice`）：在已交付、由覆盖层固定启用的 `platform-nav` 客户端里，打开 Session 时把该 Session 的 `agentPreset` 与覆盖层下发的 `disabledAgents` 比对，命中时显示「该 Agent 已被管理员停用」的中文提示。不识别错误码：已有 Session 发送失败时客户端收到的是 `gateway/internal`，message 里没有 `agent-preset/not-found`（11.1(a)）。被停用的 id 由覆盖层写进 `platform-nav` 配置的 `disabledAgents`（决定 4，与它已有的强制态显示同一做法），不从错误文本猜测。前提是 11.1 的探测找到客户端能拦截并替换显示的位置；找不到时回到用户，不改成更弱的表现。11.1(d) 已证明可行：客户端包在 `dsh.client.inject` 中声明 `@deepseek-ai/dsh-client-ui-conversation` 和 `@deepseek-ai/dsh-api-session-controller`，从覆盖层 global 取停用 id，与 `sessions` 快照里该 Session 的 `agentPreset` 比对，命中时调用 `conversation.blocks.set(sessionId, {reason})`。组合框因此被阻断，占位文字是中文提示，页面上不出现英文错误。这是在打开 Session 时主动拦截，不需要等到报错。

### 14. 先停机的整系统备份（`backup`、`busy-backup`）

`deploy/backup.sh <目标目录>`（POSIX sh，只依赖 Docker 和 coreutils；目标机离线、可能没有 Node）在部署目录里运行：

1. 忙碌检查（用户决定 `busy-backup`）：在停任何东西之前，先看正在运行的平台的 CLI 帮助是否列出 `busy`。阶段 2 的平台没有这个子命令（首次升级时正是如此）：此时结果为「忙碌状态未知（平台早于忙碌检查）」，备份非零退出，运营方确认没有员工在工作后以 `--force` 继续，`interrupted` 记录这一原因。有 `busy` 时在平台容器内运行它。它对每个运行中实例复用空闲判定的 Session 列表 `running`（instance-lifecycle「空闲后停止」，`task-state.ts`）判断是否有 Agent 回合在运行，并读自带 Document Server 容器的已建立 TCP 连接，判断是否有来自该实例网络的连接（编辑器流量经网关和 DSH 到达 Document Server，打开的编辑器保持一条长连接）；这一判据由 31.1 在本机全栈车道的真实编辑器上确认。实例使用外部 Document Server 时平台看不到编辑器，结果为未知；Document Server 未配置时没有编辑器。任一实例忙碌或结果未知时，列出受影响员工的邮箱和原因，非零退出，什么都不碰。平台没在运行时 `busy` 以「无法确认」失败，同样拒绝。误报只会让备份多等一次，所以未知按忙碌处理。
2. `--force` 跳过拒绝继续执行，把检查结果（用户标识和原因；平台早于忙碌检查时只有这一条原因、没有用户标识）写进 `backup.json` 的 `interrupted` 并打印；不新增审计事件（备份期间平台已停止）。
3. 停平台（`compose stop platform`），再停全部员工实例容器（按平台的归属标签精确选取），最后停 Document Server。任何一个停止失败：非零退出，不写归档，重新启动已停止的服务。
4. 用已加载的平台镜像起一次性辅助容器打包：`PLATFORM_DATA_DIR`（SQLite 含 `-wal`/`-shm`）、`PLATFORM_MANAGED_CONFIG_DIR`、每个 `dsh-team-home-*` 和 `dsh-team-work-*` 卷（连同名称和 `dsh-team.user` 标签）、Document Server 容器的每个匿名卷（`--volumes-from`，只读，按挂载路径分别归档，含 forgotten 副本）。
5. 按路径复制 `.env`（权限 0600）和部署目录的 `deploy/`，从不打印内容。
6. 写 `manifest.sha256`（每个归档的 sha256）和 `backup.json`（时间、正在运行的平台、用户和 Document Server 容器的镜像标签与镜像 ID、卷名与标签、Document Server 的挂载路径列表、`interrupted`）。
7. 重新 `compose up -d`；员工实例保持停止，按需启动。

`deploy/restore.sh <备份目录> --confirm`（同样在部署目录里运行）是反向，所有检查在任何写入之前完成：全部校验和一致；`backup.json` 记录的镜像 ID 都在主机上；主机上没有清单之外的 `dsh-team-home-*`、`dsh-team-work-*` 卷（备份之后注册的员工，列出卷名后拒绝，由运营方决定）。随后停全部服务，删除已停止的员工实例容器（数据在卷里），按记录的名称和 `dsh-team.user` 标签创建或清空员工卷再写回，写回平台数据目录、受管配置目录、`.env` 和 `deploy/`；Document Server 先 `compose up --no-start documentserver` 让容器存在（新主机上这一步创建它的匿名卷），再按挂载路径写入它当前的卷；逐卷重算摘要与备份一致后启动并检查 `/healthz`。平台启动时的对账把容器已不存在的实例行转为停止。新主机恢复：先用同版本离线包 `install.sh`，再执行恢复。

32.3 本机验证（#1029）：Docker Desktop 共享目录上的归档写回会改变属主或截去目录时间的小数部分。两处被归档的绑定目录须位于本轮独占的 Linux 原生文件系统。沿用交付 Compose 的同路径绑定和未改写的脚本及完整摘要，宿主目录操作也必须实际作用于相同路径。未确认归属时拒绝使用和删除。脚本非零退出且随后的重连失败时同时保留脱敏的原始阶段、失败分类与重连结果。

### 15. 升级与回滚（`backup`、`backup-and-pack-scope`）

- 镜像标签：每个离线包的平台和用户镜像用唯一标签 `dsh-team-platform:<sha12>`、`dsh-team-user:<sha12>`（`<sha12>` 为打包提交的前 12 位），compose 里平台和 `documentserver-net` 的镜像改为 `${PLATFORM_IMAGE:?}`；`.env.example` 新增 `PLATFORM_IMAGE`，`pnpm lint:config` 两向核对。原因：沿用 `:local` 时 `docker load` 会覆盖旧标签，回滚就没有旧镜像可用；平台镜像目前在 `.env` 里也换不了。`PLATFORM_IMAGE` 是 `PLATFORM_*` 中唯一只由 compose 插值、平台不读取的项，配置清单规则把它与 `DOCUMENT_SERVER_JWT_SECRET` 同样作为共用例外列出（deployment「配置项明确且缺失时启动失败」）。用户已接受这一破坏性部署变更（`agent-table-deviations`）。
- `deploy/upgrade.sh <部署目录>` 在新包目录里运行（旧部署可能没有任何脚本，阶段 2 就是如此）：导入本包（决定 16 的校验）→ 按决定 14 的忙碌规则备份（`--force` 透传）→ 按包内清单把 `deploy/`、`assets/fonts/`、`scripts/capacity.mjs`、`docs/`、`.env.example` 复制进部署目录（先写临时名再改名，不改 `.env` 以外的运营方文件）→ 在 `.env` 写入 `PLATFORM_IMAGE`（缺失时新增）并把 `PLATFORM_USER_IMAGE` 换成本包标签 → `compose up -d` → 健康检查。部署目录没有 `deploy/compose.yml` 或 `.env` 时拒绝。任何一步失败都停在原地并报告备份位置。阶段 2 的检出目录就是部署目录：升级后其中的 compose 和脚本被换成包里的版本，`.env` 补上 `PLATFORM_IMAGE`；旧的 `dsh-team-platform:local` 仍在主机上。
- `deploy/rollback.sh <备份目录>`：旧镜像不在主机上时在改动前失败；执行恢复，最后换回备份里的 `deploy/` 和 `.env`（同样先写临时名再改名，正在运行的脚本读的是旧文件），所以回滚到阶段 2 时 compose 回到写死 `:local` 的版本。迁移只前进，所以回滚必须恢复升级前的数据库，不能只换镜像。
- 只做整系统备份恢复，不做单个员工恢复（非目标）。

### 16. 离线包（`offline-package`、`backup-and-pack-scope`）

`pnpm offline:pack <sha>` 在本机运行，只接受 40 位完整提交：

- 复用 VPS 车道的构建步骤（同一个函数，不复制实现）：从 `git archive <sha>` 用 Buildx 构建 linux/amd64 的平台和用户镜像；Document Server 按固定的 index 摘要拉取 `onlyoffice/documentserver:9.4.0` 的 amd64 成员。
- 包目录树（与部署目录同构，compose 的相对绑定路径因此成立）：

  ```
  dsh-team-<sha12>/
    images/platform.tar  images/user.tar  images/documentserver.tar
    images.json                        每个镜像的标签和镜像 ID
    deploy/compose.yml  deploy/document-server-command.conf
    deploy/import.sh  deploy/install.sh  deploy/backup.sh  deploy/restore.sh
    deploy/upgrade.sh  deploy/rollback.sh
    assets/fonts/…                     不入库的授权字体，缺失则拒绝打包
    scripts/capacity.mjs
    docs/INSTALL.md  docs/DEPLOY.md  docs/CAPACITY_REPORT.md  docs/INTRANET_CHECKLIST.md
    .env.example
    manifest.sha256                    覆盖以上全部文件
  ```

  seccomp 配置在平台镜像里（`images/seccomp/`，平台以 `PLATFORM_SECCOMP_PROFILE` 读取），不单独放进包。不含 RAGFlow、模型、密钥和 `.env`。包内文件清单在 `scripts/offline-pack.mjs` 里只有一处；后续组新增包内文件时同一 PR 加进清单，第 39 组在最后复核整棵树。

- 维护者于 2026-12-25 确认从 38.2 起允许拆分容量脚本源码。打包只从目标提交的归档确定性合成一个 `scripts/capacity.mjs`，不执行待打包代码，不依赖运行检出里的容量模块。清单核对合成后的字节，安装和升级仍复制同一个文件。
- 部署目录与包目录分开：包目录是校验过的只读输入，部署目录放 `.env` 和 compose 运行时的文件。`deploy/install.sh <部署目录>` 在包目录里运行：调用导入，把包内的 `deploy/`、`assets/fonts/`、`scripts/capacity.mjs`、`docs/` 和 `.env.example` 复制进部署目录，部署目录已有 `.env` 时拒绝（那是升级），否则由 `.env.example` 生成 0600 的 `.env` 并写入本包的两个镜像标签；运营方再按 `docs/INSTALL.md` 填写其余项、启动、创建管理员。
- `deploy/import.sh <包目录>`：先逐项核对 sha256，任何一项不符、缺失或多出未列文件都整体拒绝，此时不调用 `docker load`；全部通过后才 `docker load`，再核对加载后的标签解析到 `images.json` 里的镜像 ID。
- compose 三个服务加 `pull_policy: never`。共享夹具 `deployment-compose-fixture.ts` 同时设置 `PLATFORM_IMAGE` 并在 `compose up` 前确认 Document Server 镜像已在本地，`pnpm test:deploy` 和本机 `pnpm test:stack` 都经它启动。

「按摘要钉定镜像」在这里的含义：打包时 Document Server 按 index 摘要拉取；导入后以镜像 ID（配置摘要）核对。原因：本地构建的平台和用户镜像没有仓库摘要，`docker load` 之后是否保留 RepoDigest 也取决于宿主的镜像存储，不能作为判据。

### 17. giap-vps 上的离线证明（`offline-proof`）

现有 `pnpm lane:vps` 不打包、不能同时持有新旧两个包，也没有容量步骤，`pnpm test:deploy` 在 VPS 上用的是 Document Server 替身（`deployment-compose-fixture.ts:57-62`），所以扩展受信车道：`pnpm lane:vps:offline <label> <old-sha|-> <new-sha> <branch> [--capacity]` 在本机打一个或两个包（含真实 Document Server 镜像），带哈希上传到 giap-vps 的受信目录，以受信步骤运行离线证明、升级回滚演练和容量小规模运行，沿用现有车道的围栏和证据规则。这些用例放在新的 vitest 项目 `offline`（`*.offline.test.ts`），不被 `pnpm test:docker` 选中。需要真实 Document Server 的备份往返部分（forgotten 副本、打开的编辑器）放在本机 `pnpm test:stack`（32.3、31.1）。

维护者于 2026-12-26 确认仅末尾显式选择 `--capacity` 才运行 38.5。普通单包、双包和常规验证均不新增容量任务。选择随本轮校验过的元数据传至离线项目，禁止由环境默认值或名称推断。选择后必须有该文件的完整通过证据，其他文件的成功不能替代。使用独立的临时部署，只有容量部署副本限制到 IPv4 回环，先验证端口和归属再配置真实模型。沿用隔离、登记、日志脱敏、清理与宿主围栏。每次显式运行增加 1+2+3 和崩溃演练 3 个模型任务；准入只运行 shared。验证机样例标注取样提交和证据，与目标机空表分开。

离线证明用例：在 `dsh-team` 前缀的自有资源里，按 `docs/INSTALL.md` 的命令序列从离线包安装，然后完成注册、登录、一次 Agent 任务。证据：

- 无拉取：安装期间按本包镜像名和 `onlyoffice/documentserver` 过滤的 `docker events` 里没有 `pull` 事件（daemon 是共享的，不过滤会把其他项目的拉取算进来）；平台、用户镜像和 npm、pip 没有被访问（compose `pull_policy: never`，用户镜像运行时不装包，见决定 10）。
- 镜像 ID 与包里的 `images.json` 一致。
- Document Server 健康，挂载进它的字体文件与包内 `assets/fonts/` 逐个 sha256 一致。
- 实例进程环境里 `DSH_TELEMETRY_DISABLED=1`。
- 出站审计：用测试自有的抓包容器加入员工实例的网络命名空间，记录任务期间的全部出站目的地址，要求只有配置的模型地址、平台地址（base+3，RAGFlow 只经平台代理）、Document Server 地址（base+4）和 Docker 内置 DNS。模型是唯一允许访问的外部地址（联网部署，D25）。
- 没有公网时除模型之外都可用：同一部署把模型地址改为一个不可达的测试地址（TEST-NET `192.0.2.1`）并重启实例，验证登录、实例启动、文件区、打开 Office 编辑器、知识库面板都正常，模型请求明确报错（F19），抓包里仍没有允许集合之外的地址。这样不需要改宿主防火墙就能证明「除模型外不依赖公网」。

不改共享 daemon 的配置和宿主防火墙。不在内网做完整重跑（`offline-proof`）。安装文档写明：模型配置为公网 `deepseek-v4.1-flash` 的地址和密钥变量名，模型出口是唯一需要放行的公网地址，其余地址（RAGFlow、插件安装源内网镜像）由运营方在内网提供。

### 18. 容量测量（`capacity`、`capacity-cleanup`）

`scripts/capacity.mjs` 只用 Node 内置模块；`pnpm capacity` 在开发机和 giap-vps 上调用它，目标机上用已加载的平台镜像里的 Node 运行合成后的同一入口（`docker run --rm` 挂载部署目录的 `scripts/`、只读挂载宿主 `/proc` 和 Docker socket），这样离线目标机不需要另装工具。

- 管理员凭据：启动时从终端交互读取一个现有管理员的邮箱和密码，不回显，不接受参数或环境变量；经公开登录接口登录一次，会话只在进程内存里。没有交互终端时拒绝运行。
- 逐级加压：每级 N 个合成员工各自经公开接口注册、登录、启动实例、做一个轻任务（一轮真实模型对话，写一个小文件并核对字节）；记录每级的并发实例数、启动耗时分布、并发任务完成数、同时打开的文档编辑会话数和宿主 CPU、内存、磁盘。
- 文档协作（维护者 2026-12-25 确认）：每个合成员工经网关为工作区 DOCX 建立真实的 ONLYOFFICE 协作会话，以 Document Server 确认同时在线的会话计数。无需浏览器，不把此指标表述为浏览器界面已经打开。
- 演练：单实例崩溃（对一个合成员工的实例容器发 `kill`，记录状态变化、其他实例是否不受影响、显式启动后恢复）；准入与资源耗尽（把运行上限调到超过宿主能力，记录准入拒绝和「当前使用人数已满」提示、已运行实例的表现；共享主机上只把上限设为当前合成实例数）。
- 单实例崩溃（维护者 2026-12-25 确认）：故障仅限显式选择的演练。对已验证的本轮三个员工中的一个按原容器完整 ID 发一次 KILL。Docker 的退出证据与平台观察分开记录，平台索引可暂时仍为 running。其余两人的原 Session 在故障期间必须分别经员工网关可读。使用现有管理员单实例 restart 接口显式回收并启动该员工实例，按原员工会话核验就绪、原文件字节及原 Session 已完成回合。禁止借助重启平台、批量重启或重写数据恢复。
- 准入演练（38.3）：两种模式均用登记过的独立员工逐个启动并保留已有实例。共享模式先核实两名员工正在服务，把上限设为这两人，再发出第三人的一次启动请求。目标机模式由操作员指定高于原值的有限上限，逐个启动到首次失败，若一直成功则再探测一次准入边界。状态 full 与宿主启动失败分开，不能单凭 error、HTTP 错误或超时断言内存耗尽。
- 验证边界：用已部署等待页文案核对真实员工接口结果，渲染由等待页 UI 测试验证。已有员工继续服务须用同一员工的原容器和网关请求确认，精确清理及恢复必须兼容中断后的旧记录。演练不改 Web、平台或 Docker 资源限制，宿主资源加压只允许项目方在专用目标机执行。
- 清理（用户决定 `capacity-cleanup`）：合成员工的邮箱是随机生成的，卷和网络按用户标识命名，前缀无法区分。公开注册接口在服务端生成用户标识。按维护者 2026-12-25 确认的两阶段记录，注册前先持久化本次唯一邮箱、创建意图和原始运行上限。收到服务端标识后立即写入记录，之后才能启动实例。中断恢复时只清理能证明属于本次运行的账号，无法证明则保留并报告；结束、收到中断信号或运行 `pnpm capacity cleanup <记录文件>` 时，对记录里的每个用户经管理员接口禁用（实例随之停止），再经 Docker API 在平台容器内执行 `admin delete <email>`（决定 21），最后把运行上限恢复为记录的原值。记录之外的账号一个都不碰。
- 报告模板 `docs/CAPACITY_REPORT.md`（空表 + 每项的取数方法）：记录生效的上限（同时运行实例默认 60、每实例 2 核 4G）和据测量给出的建议上限，以及 shell 沙箱检查（决定 19）。
- 报告字段（38.4）：脚本实测栏逐项绑定同版 JSON 路径、单位及采样条件。环境、沙箱、补充宿主证据、项目方建议和验收判断单列现场来源，不伪造脚本字段。报告从目标提交原样打包。不得编辑校验包或作为升级输入的模板；填写副本保留在包和部署管理范围之外。
- giap-vps 上以小规模（N≤3）跑一次作为证明，包含单实例崩溃演练、准入上限演练和至少一次经 `docker run` 平台镜像的运行；目标机上由项目方运行。

### 19. 内网联调工具（`intranet-3-7`）

- 只读 RAGFlow 探针：平台 CLI 子命令 `pnpm --silent cli probe ragflow`（部署时在平台容器内执行），读平台已保存的 RAGFlow 连接配置和检索参数，复用 `ragflow-proxy` 的客户端：列知识库、列文件、检索（含两个以上知识库的一次检索），并报告每个知识库的嵌入模型是否一致。一致时 0 退出；不一致时列出各库和模型名并非零退出（多库一次检索的前提不成立）。只调用读接口，从不写 RAGFlow；输出不含密钥。
- `docs/INTRANET_CHECKLIST.md`：amd64 上 Document Server 打开、编辑、保存 DOCX/XLSX/PPTX 并由 Agent 读回的逐步人工检查清单，以及在内网 RAGFlow 上复核制度与知识检索「回答带来源」的步骤。
- 目标机 shell 沙箱检查：容量报告模板的第一节，在目标机的一个员工实例里经 Agent 的 bash 工具运行 `/usr/bin/python3` 生成一个 XLSX 并核对能被 openpyxl 打开；失败时记录报错所在层（seccomp、bwrap 或 Python）和原始错误行。随 3.6 的报告交回（tasks 43.1）。
- 由项目方在内网部署时执行。

### 20. 生产模型改为开发模型（`production-model`）

生产模型是 `deepseek-v4.1-flash`，与开发相同，经公网访问（联网部署，D25）；`qwen3.6` 不再使用。仓库内的文档随之更新（tasks 42.1）：

- `docs/REQUIREMENTS_BASELINE.md` §4 生产环境的模型一行改为 `deepseek-v4.1-flash`、经公网；§7 验收 3 的调整改为开发与生产同一模型、无公网部分按决定 17 在 giap-vps 上证明；§8 删去 `qwen3.6` 可靠性一项。
- `docs/IMPLEMENTATION_PLAN.md` 第 2 节「假设」中的 `qwen3.6` 一行、阶段 1「风险与退路」里 Auto review 的退路、阶段 3 任务包 3.5 的内容随之改写：3.5 不再在另一个模型上重跑 Agent 验收和 Auto review。
- `docs/DSH_Enterprise_Architecture_Analysis.md` §7.5 「内网模型」一行改为同一结论。
- 历史记录不改：`docs/STAGE_1_ACCEPTANCE.md` 第 63 行（阶段 1 的验收记录）和分析第 326 行（阶段 0「未做」清单）记录的是当时的事实。

验收 3、4 由 giap-vps 上的 `pnpm test:model` 全量运行直接覆盖。

### 21. 管理员删除账号（`account-delete-scope`、`account-delete-entry`）

用户决定新增这项管理员能力，基线 D4 的管理员事后管理随之加入「删除」（tasks 42.2）。

- 前提：目标账号已禁用；实例为未创建、已停止，或为出错而没有受管容器（例如 `profile-unrecognized` 在创建容器前失败）；没有未结清的创建记录（启动中、运行中、出错而仍保留容器的实例都拒绝，管理员先停止或等对账）；不是当前管理员自己；不是最后一个管理员角色的账号。
- 一个实现（`platform/src/admin/`），HTTP、账号页和 CLI 都调它：
  1. 编排器按精确名称和 `dsh-team.user` 标签移除 `dsh-team-home-<id>`、`dsh-team-work-<id>`，移除 `dsh-team-net-<id>`（仍有端点则拒绝），删除该用户的受管覆盖层文件；已不存在的视为已移除。
  2. 一个 SQLite 事务：删除平台会话、实例行、创建记录、同步记录和账号行；把审计里操作者邮箱或对象邮箱等于该邮箱的记录改为脱敏形式（保留首个码点，其余本地部分换成 `***`，保留域名），对象标识（用户标识）不变；写 `account.deleted`（对象为该用户标识和脱敏邮箱，细节为空对象）。
  3. 先移除 Docker 资源再提交事务：事务失败时账号仍在、卷已不在，再次删除可以继续完成（第 1 步幂等）；反过来会留下没有账号可追溯的卷。与「禁用中途清理失败」同一思路：明确失败，可重试，不虚报。
- 入口：`DELETE /_platform/api/admin/users/:userId`，请求体 `{email}` 必须与账号邮箱规范化后一致（界面要求输入邮箱确认，服务端同样核对），有响应 schema，`pnpm contract:write`；账号页对已禁用账号显示删除，确认框要求输入邮箱；`pnpm --silent cli admin delete <email>` 非交互（容量脚本要调用它），操作者记为空。
- 删除后同一邮箱可以重新注册，得到新的用户标识和全新的卷；按原邮箱查询审计不再命中旧记录，按对象标识仍可看到。
- 审计原本「没有修改审计记录的接口」，账号删除对被删邮箱的脱敏是唯一例外（audit-log「审计不可经接口修改」）。

`platform/src/orchestrator/` 的移除函数是关键路径；它是平台第一次删除员工卷，只按精确名称和标签操作，从不按前缀选择。

## 事实核查 1：被停用预设的已有 Session

来源：`npm pack` 得到的发行版 tarball（`@deepseek-ai/dsh-agent-preset-registry`、`dsh-api-session-controller`、`dsh-tool-subagent`、`dsh-agent-preset`，均为 0.2.1-rc.2），只读阅读。

- 停用方式：覆盖层写 `{id: 'preset-<id>', disabled: true}`，声明插件不加载，注册表里没有该 id。
- 新消息：Session 冷启动时 `resumeObserved` 取 Session 记录的预设 id 调 `composeAgent`（session-controller `lib/index.js:392-404`），`composeAgent` 调注册表 `resolve`（`:351-364`），注册表对不存在的 id 抛 `RemoteError("agent-preset/not-found", "Unknown agent preset: <id>")`（registry `lib/index.js:596-602`），没有退回默认预设。`resolve` 的兜底把它包成 `gateway/internal "resume failed for session …"`（session-controller `:221-246`）。所以不会静默继续，也不会换成别的 Agent。
- 历史：历史分页 `history.page` 不激活 Agent（session-controller `:1475` 起）；打开 Session 时的后台激活失败只发出 `api-session/error`（`:3006-3018`），客户端存为 `lastAgentError`（client `lib/client.js:4278-4280` → `:3562` → `:2646-2649`）。所以历史可读。
- 提示：员工看到的是上面那条英文内部错误，没有「已被管理员停用」的说法。改成明确提示需要一个插件钩子（例如在已交付的 `platform-nav` 或 `zh-locale` 客户端里识别 `agent-preset/not-found` 并换成中文提示），发行版里有没有可供插件拦截的位置还没找到。
- 子 Agent：`tool-subagent` 发布前对名单里每个 id 调 `readDocument`（`lib/index.js:227-237`），名单里不能留已停用的 id（决定 4）；工具的 `agent_preset` 参数是取值恰为名单的枚举，并附各预设描述（`:400-402`、`:233-234`），模型能看到哪些专业 Agent 可用（决定 5）。
- 运行中重新勾选：员工自选的 bundle 在启动时被关掉、运行中重新勾选时，bundle 自己的 patch 行带未过滤的名单，覆盖层无法按 id 改写这一行（子行 id 由 Loader 分配）；由 11.1(e) 确认此时综合办公是否仍可新建 Session、委派工具是否发布。
- 以上全是源码阅读，没有在真实镜像上验证；停用组的第一个任务是真实镜像上的 Docker 探测（11.1）。

结论：「保留历史、拒绝新消息、不静默继续或切换」原生可达；「明确提示」原生不可达，用户已决定由 `platform-nav` 客户端补上（决定 13），以 11.1 的探测为前提。

### 11.1 在真实镜像上的结果（2026-12-11）

来源：`platform/test/agent-disable-probe.docker.test.ts`。giap-vps 车道 i802a 在 PR #966 head `5b22c437` 上运行，custody `pnpm test:docker` 共 43 个文件 / 152 个测试通过，runId `03a94dda`。原始证据贴在 #802。上文的源码阅读以这里为准；不一致之处在下面写明。

- (a) 成立。停用后 `session/page` 的两轮完整；`session/prompt` 返回 `gateway/internal`，message 为「resume failed for session "<id>": RemoteError: Unknown agent preset: office-event」（message 里没有 `agent-preset/not-found` 码，只剩注册表的文字「Unknown agent preset: <id>」）；前后 `session/page` 没有新记录；`agentPreset` 仍为 `office-event`。重新启用后，同一 Session 第三轮以 `office-event` 完成。
- (b) 不成立。`settings/update('agent-preset-registry', {selectedDefault})` 写入员工 profile 的 `cordis.patch.yml`（`profiles/web/` 下，`selectedDefault: <id>` 一行），新 Session 取它。被停用后，以下三种情况不带 `agentPreset` 新建 Session 都以 `agent-preset/not-found` 失败：不加注册表行；覆盖层追加与 bundle 相同的 `{id: agent-preset-registry, config: {default: office-general}}`；该行里另写 `selectedDefault: office-general`。后两种情况下 `agentPresets/list` 都把 `isDefault` 标在 `office-general` 上，与实际创建不一致。覆盖层带注册表行时，员工的 `settings/update` 被拒：「Configuration for "agent-preset-registry" is overridden by a home patch or command-line overlay」。
- (c) 不成立，比源码阅读预想的更严重。名单里留一个被停用的 id 时，显式以 `office-general` 新建 Session 直接以 `agent-preset/not-found`（被停用的 id）失败，不只是缺委派工具。覆盖层整行替换 `preset-office-general` 的 `config`（名单过滤）后，Session 正常，`subagent` 的 `parameters.properties.agent_preset.enum` 恰为其余八项，顺序与清单一致。
- (d) 成立，所用候选为 `conversation.blocks.set`，具体做法见决定 13。对照启动不加插件，发送后的 Toast 为英文的 `… (gateway/internal)`。
- (e) 不成立。员工关掉 office bundle 后重新采集组合，覆盖层里没有 `preset-office-*` 行。运行中 `pluginManager/setBundleEnabled` 返回 `applied`，`agentPresets/list` 不含被停用的预设。但显式以 `office-general` 新建 Session 失败，原因与 (c) 相同：bundle 自己的行带着未过滤的名单。

按回到用户的条件，(b)、(e) 已回到用户。用户的决定见决定 4 的「11.1 的结果与用户决定」：第 15 组照原设计进行，覆盖层不再写部署默认，覆盖层始终整行替换综合办公的配置，17.2 按新做法证明。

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

- **受管覆盖层生成器**（`generate.ts` 纯函数）：Agent 启停、委派名单过滤、名单为空时去掉委派工具、部署默认、`disabledAgents` 都是纯输入到纯输出，最便宜，现有 `generate.test.ts` 已在这层。
- **编排器的启动前家目录助手**（`start.ts` 的 `managed composition` 阶段）：同步规则先作纯决定函数测，替换、待完成重试和失败码经现有 `pnpm test:docker` 的真实启动验证；不另造 seam。
- **编排器的按用户移除资源**：拒绝路径用单元测试（Docker 客户端替身），真实删除只在 `pnpm test:docker` 的自有资源上证明。
- **管理员 HTTP 接口**（真实 TCP 集成测试）：Agent 目录和账号删除的鉴权、校验、审计；页面走 `pnpm test:ui`。
- **`pnpm test:model` 真实模型车道**：十个 Agent 的产物检查、委派和停用路由只能在这里证明；制度与知识检索的「回答带来源」一条在本机全栈车道 `pnpm test:stack`（唯一需要真实 RAGFlow 的用例）；Agent 选择的授权边界在 `ci-vps-owner` 的集成测试里证明。
- **真实镜像 Docker 用例**：被停用 Agent 的 Session 行为、运行中重新勾选、Python 库离线导入、同步替换，用现有 Docker 夹具和确定性模型适配器。
- **部署脚本对临时目录**：导入、安装、备份恢复和升级的拒绝路径不需要 Docker（拒绝发生在任何 Docker 写操作之前），用记录调用的 `docker` 替身证明零调用；备份恢复的真实往返和停止失败走 `pnpm test:deploy`；升级回滚和离线安装走 `pnpm lane:vps:offline` 的受信步骤。
- **平台 CLI**：`busy` 对 Docker 和 DSH 替身、`probe ragflow` 对现有集成测试里的 RAGFlow 替身、`admin delete` 对真实 SQLite。
- **PR 范围门禁**（`pnpm lint:pr`）：版本递增检查，配一个 guardrail 拒绝样例。
- **容量脚本**：清理选择和指标汇总用单元测试；giap-vps 上小规模真实运行一次。

## Risks / Trade-offs

- [开发模型不按人设行事，例如文件整理不等确认、委派时省略 `agent_preset`、停用路由时不先告知] → 真实模型用例是门禁，失败就是失败，不放宽；例外（用户决定，2026-12-18）：停用路由的「先告知」在三版人设（原始、17.5、17.6）下 `deepseek-v4.1-flash` 都没有在第一个写入或执行工具之前说出，规格改为「最终回答以告知开头」（17.6 修订）；生产与开发同一模型，giap-vps 上的结果就是生产模型上的结果。
- [`office-xlsx` Skill 引导模型调 `load_workspace_dependencies`，离线时会失败] → 预设不挂该工具，人设明确用 `/usr/bin/python3` 和 openpyxl；表格 Agent 的真实模型用例在网络受限的实例里证明这条路。
- [老卷同步依赖包版本不变，将来有人改了预装包版本，没有记录的卷就被跳过] → 只影响首次同步；`preinstalled-versions.json` 的比对测试让任何版本变化在审查里可见；跳过有审计，可「重置配置」补救。
- [清除员工个人默认写的是员工可写的 profile 文件] → 只在它指向本次被停用的 Agent 时清除，只改这一个字段，写审计；位置由 11.1 确认后才实现。
- [启动前对八个预装包（含嵌套依赖闭包）算摘要拖慢启动，助手有 60 秒上限] → 已同步的卷只算种子摘要（决定 12「种子等于记录」不计算员工副本）；23.2 记录同步阶段耗时作为证据。
- [同步替换失败留下半个包目录] → 替换前写待完成记录，下次启动重新替换，再失败则 `profile-unrecognized`，管理员可「重置配置」；替换完成后才写放下记录。
- [运行中重新勾选员工自选的 bundle 时，bundle 自带的委派名单未过滤] → 被停用 Agent 仍不可选（停用行一直写着）；综合办公的委派工具可能在下次启动前无法发布，此时按停用路由自己完成；11.1(e) 确认，若综合办公无法新建 Session 则回到用户。
- [忙碌探测读 TCP 连接，短暂的下载连接也会被算作打开的编辑器] → 误报只让备份多等一次；`--force` 可越过并记录。
- [删除账号移除员工卷，不可恢复] → 只能删除已禁用且实例已停止的账号，界面要求输入邮箱，服务端再核对；只按精确名称和标签删除；整系统备份可找回。
- [恢复是破坏性操作] → 只作用于 `dsh-team` 前缀的卷和数据目录；校验和不符、镜像缺失、卷多于清单时整体拒绝；脚本要求显式确认参数。
- [`.env` 和卷归档在备份里明文] → 备份目录 0700、`.env` 0600；文档写明备份目录与 `.env` 同等保密。
- [离线车道上传的包含真实 Document Server 镜像，体积大、上传慢] → 只在离线证明、演练和容量这几次受信运行里上传；带哈希校验，不一致时不运行任何步骤。
- [容量脚本挂载 Docker socket 并持有管理员会话] → 只读取统计、只对记录里的合成员工执行禁用和删除；会话只在内存；仅在项目方的目标机和 giap-vps 上运行。
- [抓包式出站审计漏掉 IPv6 或 DNS 之外的旁路] → 实例网桥只有 IPv4；抓包覆盖整个网络命名空间的全部接口。
- [Document Server 匿名卷随容器重建而换新] → 恢复时先 `compose up --no-start` 让容器存在，再按挂载路径写入它当前的卷。

## Migration Plan

1. 交付顺序：镜像 Python 库、Agent 清单、版本门禁、Skill 分目录（第 1–4 组）→ 真实模型车道与受信通道（第 5–6 组）→ 八个专业预设和用例、来源用例、路由表（第 7–10 组）→ 停用探测、Agent 目录、覆盖层、编排器接线、个人默认、目录页、停用证据和提示（第 11–18 组）→ 同步（第 19–25 组）→ 部署脚本、compose、离线包、受信车道、离线证明（第 26–30 组）→ 忙碌探测、备份恢复、升级回滚（第 31–33 组）→ 账号删除（第 34–37 组）→ 容量、包完整性、内网工具和文档（第 38–42 组）。
2. 迁移按序只前进：迁移 9（`agent_settings`，第 12 组）在迁移 10（`profile_packages`，第 19 组）之前；账号删除不加迁移。回滚靠恢复升级前的备份。
3. 已部署的阶段 2 主机：在本阶段离线包目录里执行 `deploy/upgrade.sh <阶段 2 的检出目录>`，它先备份，再换上包里的 compose 和脚本、在 `.env` 补上 `PLATFORM_IMAGE`；员工下次启动实例时自动同步预装包，不再需要逐人「重置配置」。

## Not yet specified

无。

## Open Questions

用户已对 Q1–Q8 和本轮的五项（`capacity-cleanup`、`account-delete-scope`、`account-delete-entry`、`busy-backup`、`disabled-route`）作答，不再有待决的选择。剩下的是由 11.1 探测决定、按用户指示回到用户的条件，以及外部事项：

- 11.1 在真实镜像上找不到 `platform-nav` 客户端拦截被停用预设 `agent-preset/not-found` 的位置时，`disabled-agent-notice` 回到用户；18.1 届时暂停，不改成更弱的提示。（已关闭，2026-12-11：11.1(d) 成立。）
- 11.1 证明覆盖层盖不过员工个人默认时，`personal-default-fallback` 回到用户；第 15 组届时暂停。（已关闭，2026-12-11：11.1(b) 不成立，已回到用户，用户决定第 15 组照原设计进行，见决定 4。）
- 11.1(e) 证明运行中重新勾选 bundle 后综合办公无法新建 Session 时回到用户；17.2 届时暂停。这一项是本轮修复 A3 时新增的条件，压测记录的 `openItems` 里还没有。（已关闭，2026-12-11：11.1(e) 不成立，已回到用户，用户决定覆盖层始终整行替换综合办公的配置，见决定 4。）
- 31.1 的本机全栈用例证明「自带 Document Server 上来自实例网络的已建立连接」不能可靠反映打开的编辑器时，`busy-backup` 的编辑器判据回到用户；第 31 组届时暂停。
- 目标机上的 shell 沙箱、容量（3.6，由第 43 组交回的容量报告关闭，沙箱检查是报告的第一节）和 amd64 Document Server（3.7，由第 44 组交回的检查清单记录关闭），外部，由项目方运行后交回结果。

可以推迟的：

- 将来新增的预装包是否补入已有 profile（依赖记录和 bundle 成员）。本阶段不新增目录项，不影响本阶段。

## 压测分支落点

| 分支                        | 落点                                                                                                                                                                                                     |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `change-cut`                | design 决定 1；tasks 第 43–44 组（外部依赖），3.5 并入 42.1                                                                                                                                              |
| `agent-enable`              | design 决定 4；specs `admin-console`「Agent 目录页」、`managed-config`「Agent 启用状态经覆盖层下发」「受管覆盖层启用平台入口插件」「预装插件的强制状态经覆盖层下发」、`audit-log`；tasks 第 12–14、16 组 |
| `agent-version`             | design 决定 3；specs `office-agents`「每个 Agent 带自己的版本」、`user-image`「随镜像交付 Agent 清单」；tasks 第 2–4 组                                                                                  |
| `delegation`                | design 决定 5；specs `office-agents`「综合办公经原生预设委派给已启用的专业 Agent」「Native writer child composition precedes work」「自然语言任务由综合办公委派」；tasks 第 10 组                        |
| `acceptance-lane`           | design 决定 6；specs `office-agents`「每个 Agent 有可执行的验收任务」；tasks 第 5 组及第 7–10、17.3–17.4 的用例                                                                                          |
| `destructive-confirm`       | design 决定 5、8；specs `office-agents`「文件整理在破坏性动作前等待确认」「综合办公经原生预设委派给已启用的专业 Agent」；tasks 8.3、10.1–10.2、17.3                                                      |
| `profile-sync`              | design 决定 11；specs `instance-lifecycle`「启动前同步预装包」、`deployment`「升级说明写明预装插件在启动前自动同步」、`admin-console`「实例状态与操作」；tasks 第 22–25 组                               |
| `backup`                    | design 决定 14、15；specs `backup-upgrade`；tasks 第 32–33 组                                                                                                                                            |
| `offline-package`           | design 决定 15（镜像标签）、16；specs `offline-delivery`、`deployment`「compose 不拉取镜像」「配置项明确且缺失时启动失败」；tasks 第 26–28、39 组                                                        |
| `offline-proof`             | design 决定 17；specs `offline-delivery`「giap-vps 上证明离线安装」（含「没有公网时除模型外都可用」）；tasks 第 29–30 组                                                                                 |
| `python-libs`               | design 决定 10、事实核查 2；specs `user-image`「Agent 生成 XLSX 和 PPTX 所需的运行环境」；tasks 第 1 组                                                                                                  |
| `capacity`                  | design 决定 18；specs `capacity-measurement`；tasks 第 38、43 组                                                                                                                                         |
| `disabled-agent-sessions`   | design 决定 13、事实核查 1；specs `office-agents`「被停用 Agent 的已有 Session」；tasks 11.1、17.1、18.2                                                                                                 |
| `model-budget`              | design 决定 7；specs `office-agents`「每个 Agent 有可执行的验收任务」；tasks 1.2、4.2、5.2–5.3、第 6 组、第 7–10 组的运行范围、45.1                                                                      |
| `sync-guard`                | design 决定 12；specs `instance-lifecycle`「启动前同步预装包」；tasks 第 19–20 组、23.1–23.4                                                                                                             |
| `backup-and-pack-scope`     | design 决定 15、16、Non-Goals；specs `backup-upgrade`、`offline-delivery`；tasks 28.2、第 32–33、39 组                                                                                                   |
| `agent-spec`                | design 决定 2；specs `office-agents`「预置十个办公 Agent」及三个专业 Agent 的行为边界；tasks 第 4、7–8 组                                                                                                |
| `proofreader-output`        | design 决定 9；specs `office-agents`「材料校对只列问题不改原文」；tasks 7.1、17.3                                                                                                                        |
| `intranet-3-7`              | design 决定 19；specs `intranet-acceptance`；tasks 第 40–41、44 组                                                                                                                                       |
| `production-model`          | design 决定 20、Context；specs `office-agents`「每个 Agent 有可执行的验收任务」、`offline-delivery`「离线安装文档」；tasks 42.1                                                                          |
| `disabled-agent-notice`     | design 决定 13、Open Questions；specs `office-agents`「被停用 Agent 的已有 Session」、`managed-config`「受管覆盖层启用平台入口插件」；tasks 11.1(d)、第 18 组                                            |
| `personal-default-fallback` | design 决定 4、Open Questions；specs `managed-config`「Agent 启用状态经覆盖层下发」、`instance-lifecycle`「启动前同步预装包」、`audit-log`；tasks 11.1(b)、第 15 组                                      |
| `knowledge-case-placement`  | design 决定 6；specs `office-agents`「每个 Agent 有可执行的验收任务」、`stack-verification`「本机浏览器与确定性模型」、`intranet-acceptance`「内网复核知识检索的来源」；tasks 8.4、第 9 组、41.1         |
| `pr-order`                  | design 决定 7；tasks 第 7–10 组的依赖说明和契约行                                                                                                                                                        |
| `pandas`                    | design 决定 10、事实核查 2；specs `user-image`「Agent 生成 XLSX 和 PPTX 所需的运行环境」；tasks 1.1–1.2、8.1                                                                                             |
| `preinstalled-version-pin`  | design 决定 12；specs `user-image`「预装包版本变化显式可见」、`deployment`「升级说明写明预装插件在启动前自动同步」；tasks 2.3、第 21、25 组                                                              |
| `agent-table-deviations`    | design 决定 2、15；specs `office-agents`「预置十个办公 Agent」、`deployment`「compose 的平台镜像由配置指定」；tasks 第 7–8 组、27.1                                                                      |
| `capacity-cleanup`          | design 决定 18、21；specs `capacity-measurement`「逐级加压的容量脚本」；tasks 38.1、38.5                                                                                                                 |
| `account-delete-scope`      | design 决定 21；specs `admin-console`「删除账号」、`instance-lifecycle`「删除账号时移除员工卷和网络」、`audit-log`「审计不可经接口修改」「封闭事件写入边界」；tasks 第 34–35 组、42.2                    |
| `account-delete-entry`      | design 决定 21；specs `admin-console`「删除账号」「后台账号页交互安全」、`account-auth`「部署命令删除账号」；tasks 35.2、第 36–37 组                                                                     |
| `busy-backup`               | design 决定 14、15；specs `backup-upgrade`「先停机的整系统备份」「先备份再升级」；tasks 第 31 组、32.1–32.2、33.1                                                                                        |
| `disabled-route`            | design 决定 5；specs `office-agents`「Native writer child composition precedes work」「自然语言任务由综合办公委派」「综合办公经原生预设委派给已启用的专业 Agent」；tasks 10.1、17.3–17.4                 |
