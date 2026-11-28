# Tasks

说明：`pnpm test:docker`、`pnpm test:deploy`、`pnpm test:model` 只由受信父会话在 giap-vps 上运行（AGENTS.md）。标「关键路径」的组需要人工白盒审查每一行。标「以 7.1 为前提」的任务：7.1 的探测结论不支持时，按用户指示回到用户，任务暂停，不改成更弱的做法（`design.md` Open Questions）。

## 1. 用户镜像：XLSX、PPTX 和 pandas 运行环境（`images/dsh-user/`，关键路径）

- [ ] 1.1 在 `platform/test/user-image.docker.test.ts` 先写失败用例：`network=none` 的 uid1001 容器里用 `/usr/bin/python3` 写读 XLSX（含图表部件）、用 pandas 合并两个 XLSX、写读三页 PPTX，镜像里找不到 pip；验证：用例在现有镜像上失败
- [ ] 1.2 `images/dsh-user/Dockerfile` 加 `python3-openpyxl`、`python3-lxml`、`python3-pil`、`python3-xlsxwriter`、`python3-pandas`（含 `python3-numpy`）；新增哈希要求文件，构建期以 `pip install --no-deps --require-hashes --break-system-packages` 安装 `python-pptx==1.0.2`、`typing_extensions==4.12.2`，随后卸掉 `python3-pip`；加构建门禁 `/usr/bin/python3 -I -c 'import openpyxl, pptx, pandas, numpy'` 并核对四者版本（pandas 1.5.3、numpy 1.24.2）；验证：giap-vps `pnpm test:docker platform/test/user-image.docker.test.ts` 通过，篡改要求文件中的一个 sha256 后构建失败
- [ ] 1.3 更新 `docs/DEPLOY.md` 镜像内容说明和 `plugins/office-agents/README.md` 的运行环境段；验证：`pnpm lint:agents`、`pnpm fmt:check` 通过

Suggested fixture level: expanded - 关键路径，改用户镜像的包来源和构建期依赖获取方式
Minimal mergeable slice: atomic - 测试、Dockerfile 和构建门禁必须同一 PR，否则 1.1 的用例在主干上是红的

## 2. Agent 清单与版本门禁（`plugins/office-agents/`、`scripts/`；2.4 的 Dockerfile 行为关键路径）

- [ ] 2.1 先写 `plugins/office-agents/agents.test.js`：重算每个 Agent 的 `digest`（预设整行加其挂载的仓库 Skill 文件），核对清单 id 集合与 `cordis.patch.yml` 预设集合相同、只有 `office-general` 不可停用；验证：清单缺失时测试失败
- [ ] 2.2 新增 `plugins/office-agents/agents.json`，先只列 `office-general`、`office-writer`（版本 1.0.0、`digest` 为当前内容）；`platform/test/managed-policy-observer.js` 的版本字段改为取清单中该预设的版本，不再取包版本；验证：2.1 通过，`pnpm test:integration platform/test/managed-policy-observer.integration.test.ts` 通过
- [ ] 2.3 在 `scripts/check-pr-range.sh`（`pnpm lint:pr`）加版本检查：范围内某 Agent 的 `digest` 变了而 `version` 没有按 semver 变大则失败；在 `scripts/test-guardrails.sh` 加拒绝样例；验证：`pnpm test:guardrails` 通过且拒绝样例被拒
- [ ] 2.4 `images/dsh-user/Dockerfile` 把 `agents.json` 复制进 `/opt/dsh-team/office-agents/`（0444），并把逐个 Skill 文件的 `COPY` 改为整个 `skills/` 目录一次复制、统一设置文件 0444 和目录 0555（此后新增 Skill 不再改 Dockerfile），构建期核对清单 id 与预设 id 一致；`platform/Dockerfile` 复制同一文件；`platform/src/plugin-catalog/` 增加读取并校验清单的函数（与 `readPluginCatalog` 同一模块、同一报错风格）及单元测试；验证：`pnpm test`、`pnpm lint:deps`、giap-vps `pnpm test:docker platform/test/user-image.docker.test.ts` 通过（关键路径：Dockerfile 行）
- [ ] 2.5 README 写明清单、摘要、版本规则，以及「在每个现有卷都有同步记录之前预装包版本保持不变」的约束（design 决定 12，`preinstalled-version-pin`）；验证：`pnpm lint:agents` 通过

Suggested fixture level: expanded - 新的文件格式和 PR 范围门禁，跨插件、两个镜像和平台读取器，含关键路径 Dockerfile 行
Minimal mergeable slice: 2.1–2.2 单独合入（只加清单和测试，不改任何运行行为）

## 3. 真实模型车道：按 Agent 选择（`platform/test/`、`scripts/`）

- [ ] 3.1 `platform/test/` 新增产物检查器（DOCX 段落、XLSX 单元格与图表部件引用、PPTX 幻灯片、文件集合与 sha256 快照）及其单元测试；检查器只读真实文件；验证：`pnpm test` 覆盖每个检查器的通过和失败样例
- [ ] 3.2 `pnpm test:model` 接受 Agent 标识参数，只跑这些 Agent 的手动和委派用例，不给参数跑全部；把现有 writer 和委派用例改成按 Agent 注册；Agent 选择同样经 `pnpm ci:model` 的受信调用通道传到 VPS（`scripts/ci-vps-run.mjs` 及其授权检查）；验证：`env -u DMXAPI_KEY pnpm test:model office-writer` 在资源创建前以既有消息失败，参数为未知标识时同样在资源创建前失败
- [ ] 3.3 更新 `platform/test/README.md` 的 test:model 段和花费规则（design 决定 7：开发与生产同一模型、不在其他模型上重跑）；验证：giap-vps `pnpm test:model office-writer office-general` 通过且证据目录含两条用例结果

Suggested fixture level: expanded - 改共享验证入口及其受信调用通道的参数
Minimal mergeable slice: 3.1 单独合入（检查器有单元测试，尚无调用方之外的行为变化）

## 4. 文档类专业 Agent（`plugins/office-agents/`）

依赖：第 1–3 组（2.4 之后新增 Skill 不改 `images/dsh-user/`）。按 `pr-order`：每个任务是一个 PR，只加该专业 Agent 的预设、Skill、清单条目（版本 1.0.0）和它的手动指定用例，只跑这一条用例；不改综合办公。工具按 `office-agents` 规格的工具表（`agent-table-deviations` 已接受）。

- [ ] 4.1 `office-proofreader`：人设按 design 决定 9；Skill `proofreading`；用例给预埋 5 处错误的 `待校对.docx`，检查回答含 5 处原文、原稿字节不变、无新文件；验证：`pnpm test`、giap-vps `pnpm test:model office-proofreader`
- [ ] 4.2 `office-minutes`：Skill `minutes-template`，DOCX 经 `build_docx`；用例由 `会议记录.txt` 生成纪要，检查每条待办含记录中的责任人；验证：giap-vps `pnpm test:model office-minutes`
- [ ] 4.3 `office-report`：Skill `report-structure`；用例由三份材料生成总结，检查含每份材料的一项关键事实；验证：giap-vps `pnpm test:model office-report`
- [ ] 4.4 `office-event`：Skill `event-plan`；用例生成会务方案，检查议程项和每条分工的负责人；验证：giap-vps `pnpm test:model office-event`
- [ ] 4.5 每个新预设加入 `managed-policy-observer.js` 的八项检查和无联网工具检查，更新 `plugins/office-agents/README.md` 的预设表和验收表；验证：giap-vps `pnpm test:docker platform/test/office-agents.docker.test.ts platform/test/managed-policy.docker.test.ts`

Suggested fixture level: compact - 每个预设是 bundle 内的新增数据，不改共享入口；用例走第 3 组已有的车道
Minimal mergeable slice: 4.1 加 4.5 中 `office-proofreader` 的那部分单独合入（一个预设、一条手动用例，只跑 `pnpm test:model office-proofreader`）

## 5. 数据、演示、文件与检索 Agent（`plugins/office-agents/`）

依赖：第 1–3 组（同第 4 组：一个专业 Agent 一个 PR，只跑它的手动用例，不改 `images/dsh-user/` 和综合办公）。

- [ ] 5.1 `office-data`：人设要求 `/usr/bin/python3` 及镜像预装的 openpyxl、pandas，不调 `load_workspace_dependencies`；用例合并 `一季度.xlsx`、`二季度.xlsx` 并出柱状图；验证：giap-vps `pnpm test:model office-data`
- [ ] 5.2 `office-slides`：python-pptx；用例生成三页 PPTX，检查页数和标题；验证：giap-vps `pnpm test:model office-slides`
- [ ] 5.3 `office-files`：人设按 design 决定 8，Skill `file-organizing`；用例在 Yolo 下两轮（第一轮文件集合和 sha256 不变、第二轮「确认」后与计划一致），人工批准和 Auto 档各跑第一轮；验证：giap-vps `pnpm test:model office-files`
- [ ] 5.4 `office-knowledge`：预设不挂 fs、bash、`build_docx`，Skill `citation`；Docker 用例检查实际生效工具只有检索、列出和交付类；真实模型用例覆盖「未选库时不检索」；验证：giap-vps `pnpm test:docker platform/test/office-agents.docker.test.ts`、`pnpm test:model office-knowledge`
- [ ] 5.5 `office-knowledge` 的「回答带来源」用例放进本机全栈车道（`knowledge-case-placement`）：`scripts/test-stack.mjs` 增加单独选择的真实模型用例，密钥只读环境变量 `DMXAPI_KEY`、缺失时在创建资源前失败，不选时车道仍只用确定性 provider；更新 `docs/LOCAL_STACK.md`；验证：本机 `pnpm test:stack <该用例>` 原生检索记录与回答引用的文件名一致，`env -u DMXAPI_KEY` 时在资源创建前失败，不选时既有车道断言「不调用外部模型」仍通过
- [ ] 5.6 四个预设加入 `managed-policy-observer.js` 检查并更新 README；验证：giap-vps `pnpm test:docker platform/test/managed-policy.docker.test.ts`

Suggested fixture level: compact - bundle 内新增预设和用例；检索 Agent 的工具边界由 Docker 用例证明；5.5 单独按 expanded 处理（改本机车道的模型规则）
Minimal mergeable slice: 5.1 加 5.6 中 `office-data` 的那部分单独合入（只跑 `pnpm test:model office-data`）

## 6. 综合办公路由表（`plugins/office-agents/`）

依赖：第 4–5 组全部合入（`pr-order`：这是唯一改综合办公白名单和路由表的 PR）。

- [ ] 6.1 `office-general` 人设写入完整路由表，`tool-subagent` 改为九个专业 Agent 的 `allowedAgentPresets`、不设默认 `agentPreset`；`office-writer` 和 `official-writing` 里「`agent_preset` 可省略」的说法改为必须显式传入；升 `office-general` 版本；验证：2.1、2.3 通过
- [ ] 6.2 为九个专业 Agent 各加一条委派用例（检查原生子 Session 的预设和与手动用例相同的产物检查）；验证：giap-vps 不带参数的 `pnpm test:model` 全部通过（共享改动，跑全部）
- [ ] 6.3 更新 `plugins/office-agents/README.md` 的委派段和 `docs/EMPLOYEE_GUIDE.md` 的十个 Agent 说明；验证：`pnpm fmt:check`、`pnpm lint:agents` 通过

Suggested fixture level: expanded - 改变综合办公对所有专业 Agent 的委派行为，属共享改动
Minimal mergeable slice: atomic - 按 `pr-order` 这是一个 PR：路由表、九个专业 Agent 的白名单和九条委派用例同时落地并跑全部用例，拆开会让名单与用例对不上

## 7. Agent 目录：探测、存储和接口（`platform/src/db/`、`platform/src/admin/`、`platform/src/audit/`）

- [ ] 7.1 Docker 探测（测试自有、手写覆盖层，不改生产代码）：在真实用户镜像上确认 (a) 预设行 `disabled: true` 后已有 Session 的历史可读、新消息被拒、不改选预设；(b) 员工个人默认存在 profile 的哪个位置、指向被停用预设时新 Session 的行为、覆盖层能否以固定的 `office-general` 默认盖过它；(c) `allowedAgentPresets` 留有被停用 id 时综合办公的委派工具无法发布；(d) `platform-nav` 客户端能否在打开或发消息时拦截被停用预设的 `agent-preset/not-found` 并替换显示；把结论写回 `design.md` 的事实核查 1；(b) 或 (d) 不成立时回到用户；验证：giap-vps `pnpm test:docker <探测用例>` 的证据文件
- [ ] 7.2 迁移 9 新增 `agent_settings(agent_id, enabled)` 和设置读写函数，未知 id 拒绝；验证：`pnpm test`、`pnpm test:integration` 中迁移用例
- [ ] 7.3 审计写入函数接受 `agent-catalog.updated`；验证：audit-log 规格「每种事件保留元数据」的单元用例
- [ ] 7.4 `GET/PUT /_platform/api/admin/agent-catalog`，响应 schema、整份提交、拒绝停用 `office-general`、未知 id 和未知字段 400、保存写审计；`pnpm contract:write` 重新生成 `schemas/openapi.json`；`smoke/` 加 hurl 用例；更新 `platform/src/admin/README.md`；验证：真实 TCP 集成测试覆盖 401/403/400/200 和审计，`pnpm contract:check`、`pnpm smoke` 通过

Suggested fixture level: expanded - 新的公开接口、迁移和审计事件
Minimal mergeable slice: 7.1 单独合入（只加测试自有的探测用例）

## 8. Agent 启用状态进覆盖层（`platform/src/managed-config/`，编排器接线为关键路径）

依赖：第 7 组。

- [ ] 8.1 `generate.test.ts` 先写失败用例：停用行只对组合中存在的预设写出、委派名单过滤与顺序、名单为空时去掉委派工具、部署默认固定为 `office-general`、被停用 id 写进 `platform-nav` 配置、bundle 强制关时不写 Agent 行、缺少或非法 Agent 状态抛出不含值的错误；验证：用例在现有生成器上失败
- [ ] 8.2 生成器加必需输入 `agentStates` 并实现上述规则；验证：8.1 通过，`pnpm test` 逐文件覆盖率不降
- [ ] 8.3 编排器每次启动读取 Agent 状态传给生成器（`platform/src/orchestrator/start.ts`，关键路径）；验证：giap-vps `pnpm test:docker` 中新增用例：停用 `office-slides` 后重启，预设选择器无该项、综合办公的委派名单不含它；员工关掉 bundle 时实例照常启动
- [ ] 8.4 （以 7.1(b) 为前提，关键路径）启动前在 `managed-composition` 家目录助手里清除指向被停用 Agent 的员工个人默认，写 `instance.agent-default-cleared` `{agent}` 审计（审计写入函数加这一事件和封闭细节）；验证：单元测试覆盖审计细节校验；giap-vps Docker 用例：个人默认为 `office-slides` 时被清除且新 Session 用 `office-general`，个人默认为启用中的 `office-data` 时不变、不写审计
- [ ] 8.5 更新 `platform/src/managed-config/README.md`；验证：`pnpm lint:agents` 通过

Suggested fixture level: expanded - 改覆盖层生成规则和编排器启动输入，关键路径
Minimal mergeable slice: 8.1–8.2 单独合入（生成器新增输入在编排器接线前没有调用方传入不同值，可先以全部启用的默认值接线保持绿）

## 9. Agent 目录页（`platform/web/`）

依赖：第 7 组。

- [ ] 9.1 `/_platform/admin/agents` 页面：列表、启停开关、`office-general` 锁定、版本只读、下次启动生效说明、加载/失败重试/保存成功/保存失败四态，加入后台导航；DOM 单元测试；验证：`pnpm test` 逐文件覆盖率达标
- [ ] 9.2 `pnpm test:ui` 新增场景：真实保存与刷新、拒绝停用综合办公、员工 403、零控制台错误和截图；更新 `platform/web/README.md`；验证：`pnpm test:ui` 全部通过

Suggested fixture level: compact - 新页面沿用既有后台约定，接口已由第 7 组交付
Minimal mergeable slice: atomic - 页面与其浏览器场景同一 PR，单独合入页面会缺少平台 UI 证据

## 10. 被停用 Agent 的已有 Session（`platform/test/`、`plugins/`）

依赖：第 8 组。

- [ ] 10.1 Docker 用例：员工以 `office-event` 完成两轮后管理员停用它并重启实例，历史可读、新消息不产生回合、Session 记录的预设不变；重新启用后继续；验证：giap-vps `pnpm test:docker <用例>`
- [ ] 10.2 （以 7.1(d) 为前提）`platform-nav` 客户端读取覆盖层给出的被停用 Agent 标识，识别它们的 `agent-preset/not-found`，显示中文提示「该 Agent 已被管理员停用」；含插件单元测试和浏览器截图；验证：10.1 用例断言提示文字可见、零意外控制台错误
- [ ] 10.3 `docs/EMPLOYEE_GUIDE.md` 写明被停用 Agent 的 Session 的表现；验证：`pnpm fmt:check` 通过

Suggested fixture level: expanded - 涉及已有 Session 的兼容行为和员工可见的失败表现
Minimal mergeable slice: 10.1 单独合入（只证明原生行为，不改产品代码）

## 11. 启动前同步：规则与存储（`platform/src/db/`、`platform/src/orchestrator/`、`platform/src/audit/`，关键路径）

- [ ] 11.1 迁移 10 新增 `profile_packages(user_id, package, placed_sha256, skipped_seed_sha256)` 和读写函数；验证：`pnpm test:integration` 迁移用例
- [ ] 11.2 纯决定函数（输入：记录、员工副本摘要与版本、种子摘要与版本；输出：替换、不动、跳过、是否记审计、新记录）及覆盖 design 决定 12 四行规则和「同一种子只记一次跳过」的单元测试；验证：`pnpm test`
- [ ] 11.3 审计写入函数接受 `instance.profile-synced` 及其封闭细节，`instance.start-failed` 接受 `profile-unrecognized`；审计查询返回这两种细节；验证：audit-log 规格对应场景的单元和集成用例
- [ ] 11.4 「重置配置」成功后删除该用户的同步记录；验证：`instance-config-reset` 集成用例断言记录被删、其他表不变
- [ ] 11.5 新增 `images/dsh-user/preinstalled-versions.json` 和比对测试：逐个比对插件目录里每个预装包在 `plugins/<id>/package.json` 和 Dockerfile 钉定处的版本，任一不一致即失败（`preinstalled-version-pin`，关键路径：`images/dsh-user/` 新文件）；验证：把某个 `package.json` 版本改动后测试失败，还原后通过

Suggested fixture level: expanded - 新的持久状态、审计事件和关键路径上的判定规则
Minimal mergeable slice: 11.1–11.2 单独合入（新表和纯函数，没有调用方）

## 12. 启动前同步：助手与启动接线（`platform/src/orchestrator/`，关键路径）

依赖：第 11 组。

- [ ] 12.1 在 `managed-composition` 家目录助手里读组合之前计算每个预装包的封闭结果并按决定替换；形状无法识别时以 `profile-unrecognized` 失败并按 `profile-incompatible` 的同一事务写行和审计；验证：`start-profile-incompatible.test.ts` 同级的单元测试覆盖失败码路径
- [ ] 12.2 Docker 用例：阶段 2 镜像初始化的卷换到新镜像后自动得到十个预设且文件、Session、自装 bundle、插件开关不变；员工改过的包被跳过且只审计一次；符号链接包目录得到 `profile-unrecognized` 且链接目标未被读取；替换失败时不创建容器；记录同步阶段耗时，超过助手 60 秒上限的一半即按 design 风险一节改为先比较种子摘要与记录；验证：giap-vps `pnpm test:docker <用例>`
- [ ] 12.3 实例页对 `profile-unrecognized` 显示固定提示，`lastErrorCode` 返回该码，审计页细节显示「profile 结构无法识别」和预装包同步细节；验证：`pnpm test:ui` 相应场景
- [ ] 12.4 更新 `docs/DEPLOY.md` 升级说明（自动同步、跳过与重置、版本号约束）、`docs/EMPLOYEE_GUIDE.md`、`platform/src/orchestrator/README.md`；验证：`pnpm lint:agents`、`pnpm fmt:check` 通过

Suggested fixture level: expanded - 关键路径，启动前改写员工卷内容并新增失败码
Minimal mergeable slice: atomic - 助手替换、失败码和 Docker 证据必须同时落地，只接线不带失败码会让无法识别的 profile 被静默替换

## 13. 导入脚本与 compose 镜像配置（`deploy/`）

- [ ] 13.1 先写 `deploy/import.sh` 的集成测试（临时目录、记录调用的 `docker` 替身）：改动一个字节、缺失文件、多出文件都整体拒绝且 `docker` 调用数为 0；验证：测试在脚本缺失时失败
- [ ] 13.2 实现 `deploy/import.sh`（POSIX sh，校验后 `docker load` 并核对镜像 ID）；验证：13.1 通过，`pnpm lint:shell` 通过
- [ ] 13.3 compose 三个服务加 `pull_policy: never`；平台和 `documentserver-net` 的镜像改为 `${PLATFORM_IMAGE:?}`，`.env.example` 加 `PLATFORM_IMAGE`，`scripts/check-config.mjs` 覆盖它；`pnpm test:deploy` 在 `compose up` 前显式准备 Document Server 镜像并设置 `PLATFORM_IMAGE`；更新 `deploy/README.md`、`docs/DEPLOY.md` 的启动步骤；验证：`pnpm lint:config` 通过，giap-vps `pnpm test:deploy` 通过，缺镜像或缺 `PLATFORM_IMAGE` 时 `compose up` 在创建容器前失败

Suggested fixture level: expanded - 改生产部署配置和配置清单
Minimal mergeable slice: 13.1–13.2 单独合入（导入脚本和拒绝测试，尚未被任何流程调用）

## 14. 离线打包（`scripts/`）

依赖：第 13 组。

- [ ] 14.1 把 VPS 车道的 amd64 构建步骤抽成 `scripts/vps-lane.mjs` 与打包共用的函数（不复制实现），车道行为不变；验证：`pnpm test:integration` 中车道的既有用例通过
- [ ] 14.2 `scripts/offline-pack.mjs` 和根脚本 `offline:pack`：用 14.1 的函数构建、镜像标签为 `dsh-team-platform:<sha12>`、`dsh-team-user:<sha12>`，按固定 index 摘要拉 Document Server，写 `images.json` 和 `manifest.sha256`，拒绝短 sha 和缺字体；`AGENTS.md` Daily commands 和 `scripts/README.md` 写入新命令；验证：`pnpm test` 覆盖参数拒绝，`pnpm lint:agents` 通过，本机对一个提交打包后 `deploy/import.sh` 的校验部分通过

Suggested fixture level: expanded - 新的发布脚本，改动共享的车道构建代码
Minimal mergeable slice: 14.1 单独合入（纯重构，车道用例保持绿）

## 15. 离线安装证明与安装文档（`platform/test/`、`docs/`）

依赖：第 14 组。

- [ ] 15.1 giap-vps 离线安装证明用例（design 决定 17，`offline-proof`）：按镜像名过滤的 Docker 事件里无拉取、镜像 ID 一致、遥测关闭、出站目的地址在允许集合内且模型是唯一外部地址；再把模型地址改为 `http://192.0.2.1/v1` 重启实例，登录、文件区、Office 编辑器、知识库面板仍可用、模型明确报错；不改 daemon 和防火墙，不做内网重跑；验证：受信父会话 `pnpm lane:vps` 运行该用例并留存证据
- [ ] 15.2 包内安装文档（离线全新安装步骤、内网需提供的地址、不访问公网）；验证：按文档在 15.1 的环境里完成安装

Suggested fixture level: expanded - 共享主机上的部署级验证
Minimal mergeable slice: 15.2 单独合入（文档，证明用例随后）

## 16. 备份与恢复（`deploy/`）

依赖：第 13 组。

- [ ] 16.1 `deploy/backup.sh` 和 `deploy/restore.sh`（POSIX sh，design 决定 14）；临时目录集成测试覆盖恢复前校验和拒绝与「卷多于清单」拒绝，且拒绝时 `docker` 写操作调用数为 0；验证：测试通过，`pnpm lint:shell` 通过
- [ ] 16.2 `docs/DEPLOY.md` 新增备份与恢复章节（停机影响、备份目录保密、只支持整系统恢复）；验证：`pnpm fmt:check` 通过

Suggested fixture level: expanded - 破坏性的恢复操作、持久数据
Minimal mergeable slice: atomic - 备份和恢复互为验证，只交付一半无法证明归档可用

## 17. 升级、回滚与演练（`deploy/`、`platform/test/`）

依赖：第 14、16 组。

- [ ] 17.1 `deploy/upgrade.sh` 和 `deploy/rollback.sh`（design 决定 15，换 `PLATFORM_IMAGE` 和 `PLATFORM_USER_IMAGE`），旧镜像缺失时在改动前失败；验证：临时目录集成测试覆盖失败路径
- [ ] 17.2 `pnpm test:deploy` 新增演练：旧包部署、产生员工数据、升级、回滚、恢复，每步核对数据，损坏归档被拒；验证：giap-vps `pnpm test:deploy` 通过并清理自有资源
- [ ] 17.3 `docs/DEPLOY.md` 新增升级与回滚章节（迁移只前进、回滚必须恢复升级前的备份）；验证：`pnpm fmt:check` 通过

Suggested fixture level: expanded - 发布与回滚路径、持久数据
Minimal mergeable slice: 17.1 单独合入（脚本和失败路径测试，演练随后）

## 18. 容量脚本与报告模板（`scripts/`）

- [ ] 18.1 `scripts/capacity.mjs`（只用 Node 内置模块）和根脚本 `capacity`：逐级加压、指标采集、单实例崩溃演练、准入上限演练、中断清理；单元测试覆盖参数校验、指标汇总和清理选择只匹配 `dsh-team-capacity-` 前缀；`AGENTS.md`、`scripts/README.md` 写入命令；验证：`pnpm test`、`pnpm lint:agents` 通过
- [ ] 18.2 `docs/CAPACITY_REPORT.md` 报告模板和目标机上用平台镜像运行的命令；验证：模板每个字段都对应脚本输出字段
- [ ] 18.3 giap-vps 小规模运行（1、2、3 人三级，准入上限形式的耗尽演练），把输出作为样例填入模板；验证：受信父会话运行，证据显示无残留合成资源

Suggested fixture level: expanded - 驱动真实部署、调用 Docker API 并修改运行参数后恢复
Minimal mergeable slice: 18.1 单独合入（脚本和单元测试，未在共享主机上运行）

## 19. 内网联调工具（`platform/src/ragflow-proxy/`、platform CLI、`docs/`）

- [ ] 19.1 CLI `probe ragflow`：读已保存配置，复用 `ragflow-proxy` 客户端，报告三类接口、多库检索和嵌入模型一致性，输出不含密钥和分块正文；集成测试对记录请求的 RAGFlow 替身证明只有读和检索请求、未配置时非零退出；更新 `platform/README.md` CLI 段；验证：`pnpm test:integration`、`pnpm test:cli` 通过
- [ ] 19.2 `docs/INTRANET_CHECKLIST.md`：Document Server amd64 编辑保存检查清单；验证：每一步有预期结果和证据栏
- [ ] 19.3 同一文档加入在内网 RAGFlow 上复核制度与知识检索「回答带来源」的步骤（`knowledge-case-placement`）；验证：步骤有预期结果和截图栏

Suggested fixture level: compact - 新增只读 CLI 子命令和文档，不改服务行为
Minimal mergeable slice: 19.1 单独合入

## 20. 3.5 生产模型改定：文档更新（`docs/`）

3.5 不再有外部运行（`production-model`）：生产使用与开发相同的 `deepseek-v4.1-flash`，经公网访问，不在另一个模型上重跑 Agent 验收和 Auto review。剩下的只有这一项文档更新，所以本组不是外部依赖。

- [ ] 20.1 `docs/REQUIREMENTS_BASELINE.md`：§4 生产环境模型一行由 sub2api `qwen3.6` 改为 `deepseek-v4.1-flash`、经公网（联网部署，D25）；§7 验收 3 的调整改为开发与生产同一模型、无公网部分由 giap-vps 离线证明覆盖；§8 删去 `qwen3.6` 可靠性一项。`docs/IMPLEMENTATION_PLAN.md`：第 2 节假设中的 `qwen3.6` 一行、阶段 1 风险与退路中 Auto review 一行、阶段 3 任务包 3.5 改写为上述决定；验证：`grep -n qwen3.6 docs/REQUIREMENTS_BASELINE.md docs/IMPLEMENTATION_PLAN.md` 只剩说明已改定的历史记录，`pnpm fmt:check` 通过

Suggested fixture level: none - 只改需求和计划文档，不改运行行为
Minimal mergeable slice: atomic - 基线和开发方案说的是同一个决定，必须同一 PR 改，否则两份文档互相矛盾

## 21. 外部依赖：3.6 目标机容量与故障（项目方执行）

- [ ] 21.1 项目方在目标机上用平台镜像运行容量脚本和两项演练，按 `docs/CAPACITY_REPORT.md` 填写报告交回；验证：报告每一项都有数值，结论栏对应验收 12、14

Suggested fixture level: none - 外部运行，仓库只收报告
Minimal mergeable slice: atomic - 一次目标机运行的报告不可拆分

## 22. 外部依赖：3.7 内网部署联调（项目方执行）

- [ ] 22.1 项目方在 `192.168.2.98` 部署后运行 `probe ragflow`，按 `docs/INTRANET_CHECKLIST.md` 完成 Document Server amd64 检查，结果交回；验证：探针输出与清单证据覆盖验收 6–11

Suggested fixture level: none - 外部运行，仓库只收结果
Minimal mergeable slice: atomic - 一次内网运行的结果不可拆分

## 23. 阶段收尾：14 条验收复验

依赖：第 1–20 组；第 21–22 组的结果到位后补齐对应条目。

- [ ] 23.1 在最终审查提交上运行 `pnpm check`、giap-vps 全量 `pnpm test:docker`、`pnpm test:deploy`、不带参数的 `pnpm test:model`，本机 `pnpm test:stack`、`pnpm test:ui`、`pnpm e2e`，并逐条对照基线第 7 节 14 条验收记录证据位置；验证：每条验收都有本阶段的命令输出或第 21–22 组的外部记录

Suggested fixture level: none - 只做集成核对，不改代码
Minimal mergeable slice: atomic - 复验记录针对同一个提交，不可拆分
