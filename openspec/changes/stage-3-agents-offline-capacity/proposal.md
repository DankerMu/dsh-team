# Proposal

## Why

阶段 2 只交付了十个办公 Agent 中的综合办公和公文写作，管理员也没有 Agent 目录；平台还不能离线交付、升级、回滚和备份，老员工卷拿不到镜像里更新的预装插件，容量也从未测过。阶段 3 补齐这些，使验收 4、14 能通过，并为全部 14 条复验准备好脚本和检查清单。

依据：

- `docs/IMPLEMENTATION_PLAN.md` 阶段 3（任务包 3.1–3.7）和第 4 节 T5；
- `docs/REQUIREMENTS_BASELINE.md`：F21–F25、F47、F48，第 7 节验收 3、4、6–14，第 8 节开放事项；
- `docs/DSH_Enterprise_Architecture_Analysis.md` 第 4 节（十个 Agent 的职责、Skills、工具和验收任务）、6.3；
- 用户确认的压测记录 `.workplans/stage-3/grill-gate.json`（32 个分支，逐条落在 `design.md` § 压测分支落点）。

## What Changes

- **其余八个办公 Agent（3.1）**
  - 按分析第 4 节新增材料校对、会议纪要、工作总结与报告、制度与知识检索、表格与数据分析、演示文稿、会务与活动方案、文件整理；模板只用项目自写的通用格式。
  - 制度与知识检索只检索、不写文件；材料校对只在对话里列问题、不改原文；文件整理在删除、覆盖、移动覆盖前列出计划并等待员工明确答复，任何权限档下都如此。
  - 综合办公的人设带路由表，经原生 `agent_preset` 委派给每个已启用的专业 Agent；专业 Agent 被停用时，综合办公用自己的工具完成，最终回答开头告诉员工已被管理员停用，并沿用该专业 Agent 的边界（确认、只列问题、不写文件）。
  - Skill 按 Agent 分目录，一个专业 Agent 的改动不影响其他 Agent 的版本。
  - 每个 Agent 一条手动用例、每个专业 Agent 一条委派用例、四条停用路由用例和一条委派失败用例（共二十四条），进 `pnpm test:model`，用解析器和原生记录检查产物与 Skill 加载，不信模型的自述；按 Agent 选择经受信通道传到 VPS；制度与知识检索的「回答带来源」一条放在本机全栈车道 `pnpm test:stack`（真实模型加真实 RAGFlow 测试栈）。
  - 用户镜像加入 openpyxl、pandas、numpy（Debian 包）和 python-pptx（构建期按哈希钉定的 wheel），运行时不安装任何东西。
- **Agent 目录后台（3.2）**
  - 新后台页列出十个 Agent 的标识、中文名、职责、版本（只读）和启用状态；综合办公不能停用。
  - 启用状态经受管覆盖层下发，实例下次启动生效；停用某个专业 Agent 时它同时从综合办公的委派名单里去掉。
  - 每个 Agent 有自己的 semver；内容变化而版本没升时门禁失败。
  - 被停用 Agent 的已有 Session 保留历史，新消息被拒，并由平台入口插件显示「该 Agent 已被管理员停用」；不静默继续，也不换成别的 Agent。
  - 覆盖层把部署默认固定为综合办公；员工个人默认指向被停用的 Agent 时，启动前清除并写审计。
- **预装插件同步（3.4，T5）**
  - 实例启动前，平台把员工 profile 里与镜像种子不同的预装包目录换成种子副本，并写审计。
  - 员工改过的包（与平台上次放下的不一致）跳过并审计；员工自装 bundle、插件开关、文件和 Session 不动；profile 形状无法识别时启动明确失败。
  - 在每个现有卷都有同步记录之前，预装包版本号保持不变；一个测试让任何版本变化显式可见。
  - **BREAKING（运维）**：升级说明里「profile 加载的预装插件更新要逐人重置配置」改为启动前自动同步。
- **离线交付、升级、回滚、备份恢复（3.3、3.4）**
  - `pnpm offline:pack <sha>` 从审查过的提交、沿 VPS 车道同一条 amd64 构建路径打包：三个镜像归档（平台、用户、Document Server 9.4.0）、字体、compose、脚本、安装文档和 sha256 清单。
  - 导入脚本先核对全部校验和再 `docker load`，任何一项不符整体拒绝；compose 设 `pull_policy: never`。
  - **BREAKING（部署）**：每个包的平台和用户镜像用按提交区分的标签；compose 的平台镜像改由 `.env` 必填项 `PLATFORM_IMAGE` 指定，已有部署升级时要在 `.env` 加这一项。
  - 先停机的整系统备份与恢复；备份前检查运行中的 Agent 回合和打开的 Office 编辑器，忙碌时列出员工并零改动退出，`--force` 继续并记录中断；升级脚本先备份，并能从阶段 2 的检出部署首次升级（阶段 2 平台没有忙碌检查，运营方确认无人工作后以 `--force` 继续）；回滚 = 旧镜像标签 + 恢复升级前的备份（迁移只前进）。
  - giap-vps 上证明：从包安装不访问镜像仓库、npm、pip，镜像身份一致，遥测关闭，员工实例只连到配置的模型、RAGFlow（经平台）和 Document Server，模型是唯一的外部访问；没有公网时除模型外都可用。
- **账号删除（用户决定）**：管理员可删除已禁用且实例已停止的账号，删除账号行、平台会话、两个员工卷和网络；审计保留、邮箱脱敏，新增 `account.deleted`；同一邮箱可重新注册；不能删除自己或最后一个管理员。后台接口、账号页和 `pnpm --silent cli admin delete <email>` 共用一个实现。基线 D4 的管理员能力随之加入删除。
- **容量与故障（3.6）**：`pnpm capacity` 逐级加压 N 个合成员工，记录并发实例、启动耗时、并发任务、同时编辑文档数、宿主资源和生效的上限；含单实例崩溃和宿主资源耗尽两项演练与报告模板（第一节为目标机 shell 沙箱检查）。合成员工按本次运行的记录经账号删除清理。giap-vps 小规模证明一次，目标机上由项目方运行。
- **生产模型（3.5）**：用户决定生产使用与开发相同的 `deepseek-v4.1-flash`，经公网访问（联网部署，D25），`qwen3.6` 不再使用。3.5 不再在另一个模型上重跑验收，只更新基线 §4、§7、§8 和开发方案的对应内容。
- **内网联调（3.7）**：只读 RAGFlow 探针（三类接口、多库检索、各库嵌入模型是否一致，从不写 RAGFlow）；amd64 上 Document Server 编辑保存和内网知识检索来源复核的人工检查清单。3.6 的目标机运行和 3.7 的内网运行由项目方执行。

## Capabilities

### New Capabilities

- `offline-delivery`：离线包的打包、清单、导入校验、镜像身份钉定、安装文档，以及 giap-vps 上的离线安装证明。
- `backup-upgrade`：先停机的整系统备份与恢复、升级与回滚脚本，以及它们的演练。
- `capacity-measurement`：容量加压脚本、故障演练和报告模板。
- `intranet-acceptance`：只读 RAGFlow 探针、Document Server amd64 与知识检索来源的内网检查清单。

### Modified Capabilities

- `office-agents`：两个 Agent 扩为十个；委派从只限公文写作改为委派给全部已启用的专业 Agent；各 Agent 的行为边界、版本递增门禁、被停用 Agent 的 Session 行为；每个 Agent 一条真实模型用例。
- `admin-console`：新增 Agent 目录页及其接口；新增删除账号及账号页的删除控件；审计页显示新细节。
- `account-auth`：部署命令新增非交互的 `admin delete <email>`。
- `managed-config`：Agent 启用状态、综合办公的委派名单、部署默认和平台入口插件的 `disabledAgents` 经覆盖层下发，强制开重新写出的规范行同样受 Agent 启用状态约束。
- `instance-lifecycle`：启动前同步预装包（含中途失败的重试）和清除指向被停用 Agent 的个人默认；新增启动失败码 `profile-unrecognized`；删除账号时按精确名称移除员工卷和网络。
- `user-image`：XLSX、PPTX 和 pandas 运行环境；随镜像交付 Agent 清单；预装包版本变化显式可见。
- `audit-log`：新增 `agent-catalog.updated`、`instance.profile-synced`、`instance.agent-default-cleared`、`account.deleted` 事件和 `profile-unrecognized` 失败码；账号删除对被删邮箱的脱敏是审计记录唯一可被改动的情况。
- `stack-verification`：本机全栈车道允许单独选择的一条真实模型用例（制度与知识检索回答带来源）。
- `deployment`：升级说明改为自动同步；compose 的平台镜像由 `PLATFORM_IMAGE` 指定（配置清单规则把它列为 compose 专用的 `PLATFORM_*` 例外）；compose 镜像不再拉取。

## Impact

- 代码：`plugins/office-agents/`（八个预设、按 Agent 分目录的 Skills、Agent 清单）；`plugins/platform-nav/`（停用提示）；`images/dsh-user/`（Python 库、清单复制；关键路径）；`platform/src/managed-config/`、`platform/src/plugin-catalog/`、`platform/src/admin/`、`platform/src/db/`（迁移 9、10）、`platform/src/audit/`、`platform/src/orchestrator/`（启动前同步、按用户移除卷和网络；关键路径）、`platform/web/`（Agent 目录页、账号删除控件、审计细节）、platform CLI（`busy`、`admin delete`、RAGFlow 探针）。
- 脚本与部署：`deploy/`（导入、安装、备份、恢复、升级、回滚、compose `pull_policy` 和 `PLATFORM_IMAGE`）、`scripts/`（`offline-pack`、`lane:vps:offline`、`capacity`、PR 范围门禁的版本检查、`ci:model` 的 Agent 选择）、根 `package.json` 新脚本及 `constraints.yaml` 镜像条目；新命令写在 `scripts/README.md`，不写入 `AGENTS.md`（用户决定 2026-11-29）。
- 契约：`schemas/openapi.json` 新增 Agent 目录接口和账号删除接口，审计细节和实例 `lastErrorCode` 枚举扩大；审计封闭事件集合扩大。
- 文档：`docs/REQUIREMENTS_BASELINE.md`（§4 生产模型、§7 验收 3、§8 开放事项、D4 与 F3 的删除）、`docs/IMPLEMENTATION_PLAN.md`（第 2 节假设、阶段 1 退路、3.5）、`docs/DSH_Enterprise_Architecture_Analysis.md`（§7.5 内网模型）、`docs/INSTALL.md`、`docs/CAPACITY_REPORT.md`、`docs/INTRANET_CHECKLIST.md`、`docs/DEPLOY.md`（升级、离线安装、备份恢复）、`docs/EMPLOYEE_GUIDE.md`（十个 Agent、被停用 Agent 的提示）、`plugins/office-agents/README.md`、各模块 README、`platform/test/README.md`。
- 外部依赖：3.6 的目标机运行和 3.7 的内网 `192.168.2.98` 运行由项目方执行；本阶段只交付脚本、清单和报告模板。
