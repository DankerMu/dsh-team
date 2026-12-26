## Purpose

把平台从一个审查过的提交打成 linux/amd64 离线交付包，在没有镜像仓库、npm、pip 的主机上按清单校验后导入和安装，并在 giap-vps 上证明这条路径不访问公网仓库、镜像身份一致、遥测关闭、模型是唯一的外部访问，没有公网时除模型外都可用。

## ADDED Requirements

### Requirement: 从审查过的提交打离线包

`pnpm offline:pack <sha>` SHALL 只接受 40 位小写十六进制的完整提交，并在当前检出包含该提交时从 `git archive <sha>` 构建；构建 SHALL 与 VPS 车道走同一条 linux/amd64 构建路径。产出目录 SHALL 恰为以下目录树，与部署目录同构，使 compose 的相对绑定路径成立：

- `images/` 下平台镜像、用户镜像和 `onlyoffice/documentserver:9.4.0`（按固定的 index 摘要取 amd64 成员）三个 `docker save` 归档；
- 记录每个镜像标签和镜像 ID 的 `images.json`，平台和用户镜像的标签为 `dsh-team-platform:<sha12>`、`dsh-team-user:<sha12>`（`<sha12>` 为该提交的前 12 位，不同包的标签互不覆盖）；
- `deploy/compose.yml`、`deploy/document-server-command.conf`，以及 `deploy/` 下的导入、安装、备份、恢复、升级、回滚脚本；
- `assets/fonts/` 授权字体；
- 从目标提交的容量源码确定性合成的单文件 `scripts/capacity.mjs`，运行只依赖 Node 内置模块；
- `docs/` 下的安装文档、部署文档、容量报告模板和内网检查清单；
- `.env.example`；
- 列出以上每个文件 sha256 的 `manifest.sha256`。

seccomp 配置在平台镜像内，不单独放进包。包里 SHALL NOT 有 RAGFlow、模型、密钥或 `.env`。包内文件清单 SHALL 只在打包脚本里维护一处。

#### Scenario: 打包一个审查过的提交

- **WHEN** 在已放置 `assets/fonts/` 的检出里运行 `pnpm offline:pack <40位sha>`
- **THEN** 产出目录的文件集合恰为上述目录树，每个文件都列在 `manifest.sha256` 里且校验通过，三个归档的镜像都是 linux/amd64，`images.json` 记录的镜像 ID 与归档内一致

#### Scenario: 容量脚本单文件交付

- **WHEN** 工作区容量源码与目标提交不同
- **THEN** 只使用目标提交的容量源码，包中仅有一个可独立运行的容量脚本，清单覆盖实际交付字节。缺少所需源码或合成失败时不发布包

#### Scenario: 拒绝不完整的输入

- **WHEN** 参数是短 sha、分支名，或 `assets/fonts/` 不存在
- **THEN** 命令在构建任何镜像之前以非零状态失败，并指出原因

### Requirement: 导入前核对全部校验和

`deploy/import.sh <包目录>` SHALL 先核对 `manifest.sha256` 中的每一项；任何文件缺失、多出未列出的文件或摘要不符时 SHALL 整体拒绝，此时 SHALL NOT 调用 `docker load`。全部通过后才加载三个归档，并核对加载后每个标签解析到 `images.json` 记录的镜像 ID；不一致时以非零状态失败。脚本 SHALL 只依赖 POSIX sh、Docker 和 coreutils。

#### Scenario: 一个归档被改动

- **WHEN** 包里用户镜像归档的一个字节被改动后执行导入
- **THEN** 脚本以非零状态失败并指出该文件，没有调用任何 `docker load`

#### Scenario: 多出一个文件

- **WHEN** 包目录里多了一个不在清单里的文件
- **THEN** 脚本整体拒绝，不加载任何镜像

#### Scenario: 正常导入

- **WHEN** 对完整无改动的包执行导入
- **THEN** 三个镜像加载完成，每个标签的镜像 ID 与 `images.json` 一致，脚本以 0 退出

### Requirement: 安装脚本与部署目录

`deploy/install.sh <部署目录>` SHALL 在包目录里运行：先执行导入（含全部校验），再把包内的 `deploy/`、`assets/fonts/`、`scripts/capacity.mjs`、`docs/` 和 `.env.example` 复制进部署目录（先写临时名再改名），然后由 `.env.example` 生成权限 0600 的 `.env` 并写入本包的 `PLATFORM_IMAGE`、`PLATFORM_USER_IMAGE`。部署目录已有 `.env` 时 SHALL 拒绝并说明应使用升级脚本，不改动任何文件。包目录 SHALL 保持只读输入，`.env` 和运行时文件只在部署目录里。

#### Scenario: 全新安装到空目录

- **WHEN** 在包目录里对一个空的部署目录执行 `deploy/install.sh`
- **THEN** 部署目录里有 `deploy/`、`assets/fonts/`、`scripts/capacity.mjs`、`docs/` 和 `.env.example`，内容与包内一致；`.env` 为 0600 且两个镜像项为本包标签

#### Scenario: 部署目录已有 `.env`

- **WHEN** 对一个已有 `.env` 的部署目录执行 `deploy/install.sh`
- **THEN** 脚本以非零状态拒绝并指出应使用 `deploy/upgrade.sh`，部署目录里没有文件被改动

### Requirement: 离线安装文档

离线包里的安装文档 SHALL 只依据包内文件和一台装有 Docker 的 Linux amd64 主机完成全新安装：`deploy/install.sh`、填写 `.env`、启动、创建管理员、在后台把插件安装源指向内网镜像或关闭、关闭仓库探测、保持联网工具关闭、把模型配置为公网的 `deepseek-v4.1-flash` 地址（密钥只按变量名引用）、配置内网 RAGFlow。文档 SHALL 写明哪些内网地址必须由运营方提供，并 SHALL 写明模型出口是唯一需要放行的公网地址；除模型外，安装和使用 SHALL NOT 要求访问任何公网地址。

#### Scenario: 按文档离线安装

- **WHEN** 一个没有参与开发的人在只放行模型出口的主机上只按包内文档操作
- **THEN** 能完成导入、启动和创建管理员，员工能注册并进入自己的实例；安装过程没有访问模型地址之外的公网地址

### Requirement: giap-vps 上证明离线安装

受信车道 SHALL 能在本机对给定提交打包、带哈希上传到 giap-vps 后以受信步骤运行离线证明（`pnpm lane:vps:offline`）。证明用例按安装文档的命令序列，从离线包在 giap-vps 的 `dsh-team` 前缀自有资源中执行导入和安装，再完成注册、登录和一次 Agent 任务，并留存证据：安装期间按本包镜像名和 Document Server 镜像名过滤的 Docker 事件里没有拉取事件；Document Server 健康且挂载进它的字体文件与包内字体逐个 sha256 一致；平台和用户实例运行时没有 npm、pip 安装；运行中镜像的 ID 与包中 `images.json` 一致；实例进程环境里遥测关闭；任务期间员工实例的全部出站目的地址只有配置的模型地址、平台地址、Document Server 地址和 Docker 内置 DNS，模型地址是唯一的外部地址；把模型地址改为不可达地址后，登录、实例启动、文件区、Office 编辑器和知识库面板仍然可用，模型请求明确报错。用例不在内网另做完整重跑。用例 SHALL NOT 修改共享 Docker daemon 的配置或宿主防火墙，结束后清理全部自有资源。

#### Scenario: 离线安装证明通过

- **WHEN** 在 giap-vps 上对一个审查过的提交打出的包运行该用例
- **THEN** 证据里拉取事件数为 0，镜像 ID 全部一致，字体逐个一致，`DSH_TELEMETRY_DISABLED=1`，出站目的地址集合是上述允许集合的子集，自有资源清理完成

#### Scenario: 上传的包与本机不一致

- **WHEN** 上传到 giap-vps 的包有一个文件的 sha256 与本机打包结果不同
- **THEN** 车道在运行任何受信步骤之前失败，不把这次运行记为通过

#### Scenario: 没有公网时除模型外都可用

- **WHEN** 同一部署把模型地址改为 `http://192.0.2.1/v1` 并重启实例，员工登录后打开文件区、打开一个 DOCX 编辑器、打开知识库面板，再发一条消息
- **THEN** 前三项都正常，消息得到明确的模型不可用错误而不是退回其他模型，抓包里没有允许集合之外的地址

#### Scenario: 实例访问了允许集合之外的地址

- **WHEN** 任务期间员工实例向允许集合之外的地址发起连接
- **THEN** 用例失败并列出该目的地址，不把它记为通过
