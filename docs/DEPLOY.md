# 单机 Docker 部署

本指南介绍一台 Linux 主机上的源码部署与运维。平台服务提供 HTTP，员工各有独立 DSH 实例。离线安装见 [INSTALL.md](INSTALL.md)，整系统备份与恢复见 §9，已有部署的升级与回滚见 §10。本文不覆盖生产证书管理。测试验收不能代替生产容量测量。

配置清单唯一来源是 [`.env.example`](../.env.example)，实际部署定义是 [`deploy/compose.yml`](../deploy/compose.yml)。不要另建示例配置，也不要修改 DSH 源码或版本。

## 1. 前置条件

- Linux amd64；已验证环境为 Ubuntu 24.04、Docker Engine 29.1.3。使用本机默认 Docker daemon、普通 UID 映射；不支持本手册之外的 rootless/userns、远程 Docker context 或 Docker Desktop。
- Docker Compose **2.33.1 或更新版本**，Engine 支持 endpoint gateway priority。构建器支持 `--build-context`。保留 Compose 主网络 `gw_priority: 1`，不能用连接顺序或重试替代。
- 操作用户有 Docker 权限；平台镜像用户是 uid1000，员工镜像用户是 uid1001。Docker 权限近似宿主 root 权限，不能授予员工。以下数据目录命令按操作用户 uid1000 编写；其他 UID 应先由主机管理员建立归 uid1000 所有的目录，不能改为 root 运行平台或放宽 socket 到全员可写。
- 构建和沙箱探针需要访问镜像仓库、npm、Debian 软件源及固定 seccomp 来源。断网主机用离线包安装，见 [INSTALL.md](INSTALL.md)。
- 主机准备 Git、Node **24.13.1**、pnpm **10.34.6**、Bash、curl、GNU `timeout`。完整仓库检查另需 hurl、shellcheck、gitleaks；Compose 自动验收另需 Python3、util-linux `flock` 和 openssl。工具版本以 [`.tool-versions`](../.tool-versions) 为准。
- 选定实际对外地址、可用平台端口及不与宿主/LAN/Docker 网络重叠的 IPv4 池。默认 `172.30.0.0/16` 按 `/28` 分配；几何容量必须容纳持久化的同时运行上限，不能仅因示例有默认值就认为不冲突。
- 模型网关由管理员另行准备。密钥只通过平台管理接口输入，不写入源码、命令行参数、聊天记录或 shell 历史。

全新源码安装从固定、经过审查的提交开始。检出后在仓库根目录执行安装命令。

```sh
git clone https://github.com/DankerMu/dsh-team.git dsh-team
cd dsh-team
git checkout --detach <已审查的完整提交SHA>
pnpm install --frozen-lockfile
docker version
docker compose version
```

不要读取或输出已有 `.env`。若目标主机已有 `dsh-team-platform`、本指南的镜像标签或同名数据目录，停止全新安装流程；本指南没有接管或覆盖既有部署的权限。

## 2. 构建两个镜像

先记录本次安装标识；保留到验收结束，用于核对自有资源，而不是按前缀删除：

```sh
DEPLOY_RUN="$(node -p 'crypto.randomUUID()')"
DEPLOY_PROJECT="dsh-team-${DEPLOY_RUN}"
DEPLOY_ROOT="$HOME/.local/share/dsh-team/${DEPLOY_RUN}"
export DEPLOY_RUN DEPLOY_PROJECT DEPLOY_ROOT

docker build --label "dsh-team.deploy-run=$DEPLOY_RUN" \
  -t dsh-team-user:local -f images/dsh-user/Dockerfile \
  --build-context zh-locale=plugins/zh-locale \
  --build-context permission-tiers=plugins/permission-tiers \
  --build-context office-agents=plugins/office-agents \
  --build-context platform-nav=plugins/platform-nav \
  --build-context knowledge-base=plugins/knowledge-base \
  --build-context office-hints=plugins/office-hints images/dsh-user

docker build --label "dsh-team.deploy-run=$DEPLOY_RUN" \
  -t dsh-team-platform:local -f platform/Dockerfile .

docker pull onlyoffice/documentserver:9.4.0

docker image inspect --format '{{.Id}}' dsh-team-user:local dsh-team-platform:local \
  onlyoffice/documentserver:9.4.0
```

Compose 的三个服务都设 `pull_policy: never`，不拉取任何镜像：缺任何一个镜像时 `up` 以 `No such image` 失败；只缺 Document Server 镜像时，平台和防火墙容器可能已被创建但未启动。所以启动前先用上面的 `image inspect` 确认三个镜像都在本机。

记录用户镜像和平台镜像两个不可变 image ID。用户镜像内 DSH 固定为 `0.2.1-rc.2`，包含中文界面、权限插件、办公预设、侧栏平台入口插件、python-docx，以及办公 Agent 离线生成和分析 XLSX、PPTX 用的 openpyxl 3.0.9、pandas 1.5.3（numpy 1.24.2）和 python-pptx 1.0.2；四个插件以 `engines.dsh` 声明兼容范围，镜像内 DSH 不满足任一范围，或 `dsh --profile web --dump-default-config` 在注册办公 bundle 后报告 `dsh: skipping profile bundle` 时，构建以非零状态失败（该命令不启动 DSH、不接受 `--patch`，不经过启动时打印 `dsh: disabling profile plugin` 的逐行检查，构建期不会出现该前缀；插入行的兼容性由 `engines.dsh` 检查保证）；平台多阶段镜像含编译服务、CLI、前端、迁移和 native SQLite 依赖，不依赖宿主源码挂载。不要省略四个插件 named context。用户镜像和验证浏览器镜像均保留已固定基础镜像的 Debian 官方普通源及安全更新源，不再使用额外的源切换上下文；archive keyring、签名/有效期校验、包列表和构建期限保持不变，获取失败不得自动换源或关闭校验。

用户镜像的 Python 库（#781）：openpyxl、pandas、numpy 和 lxml、Pillow、xlsxwriter 来自 Debian 官方包；python-pptx 1.0.2（Debian 没有）和 typing_extensions 4.12.2（python-pptx 要求 4.9.0 以上，Debian bookworm 只有 4.4.0）构建期从 PyPI 下载（构建主机需能访问 `pypi.org` 和 `files.pythonhosted.org`），按 `images/dsh-user/python-requirements.txt` 里的 sha256 核对，以 `pip install --no-deps --require-hashes` 安装后卸掉 pip。下载的 wheel 与 sha256 不符、pip 步骤前后 Debian 包集合有变化，或 `/usr/bin/python3 -I` 导入这四个库失败、版本与上面不一致时，构建以非零状态失败。镜像里没有 `pip`、`pip3` 和 `python3 -m pip`，库文件归 root 且员工不可写；员工实例和 Agent 运行时不安装任何 Python 包，需要别的库只能改镜像。如果构建主机缓存了较早的 Debian 库层，而 Debian 之后发布了更新的 `python3-setuptools`，pip 步骤会把已缓存的 `python3-pkg-resources` 一起升级，包集合检查因此失败并列出变化的包：这是缓存过期，不是镜像缺陷，加 `--no-cache` 重新构建用户镜像即可，不要放宽检查。

插件页保留 DSH 原生的添加、更新、卸载入口，开关和配置卡片照常；受管覆盖层不再去掉 Agent 的插件管理工具；插件安装源与插件页的公共仓库探测由管理员配置并经覆盖层下发（后台页面在 #408 之前只有接口 `GET/PUT /_platform/api/admin/plugin-sources`），初始值等于 DSH 默认（公共源 `https://registry.npmjs.org/` 加备用 `https://registry.npmmirror.com/`、探测开启），实例下次启动生效。升级到本版本后覆盖层总是显式写出安装源，员工 profile 里的 `.npmrc` 镜像不再起作用，探测也从钉死关闭变为开启：离线部署升级后应立即通过该接口把安装源改为内网镜像并关闭探测。安装源地址原样写进实例只读挂载的覆盖层并由 DSH 返回给员工插件页，地址里的凭据对每个员工可见，与共享模型密钥相同，建议使用不带凭据的内网镜像。升级前员工自己安装的 bundle 仍然保留，可以关闭或卸载；管理员重置该员工的 DSH 设置可恢复镜像的 profile 初始副本。员工仍可在终端用 `dsh plugin add` 安装插件，按 D9/F46（2026-10-28 修订）这是允许的行为。

**已有员工卷的兼容性。** 已有员工卷的主机换用 `0.2.1-rc.2` 用户镜像后，每个现有员工的状态卷仍保存阶段 1 的 profile。实例启动时平台先按下文同步预装包，再读取受管组合；DSH 0.2.1 跳过 profile 中的 bundle 时，受管组合被拒绝，该员工的实例启动失败，直到管理员在实例页面为其执行「重置配置」。这次拒绝发生在创建容器之前：实例行记为出错（不关联容器），最近错误首行为 `profile-incompatible`，并写一条细节为 `{"code":"profile-incompatible"}` 的 `instance.start-failed`。实例页在该行「重置配置」按钮旁显示「该用户的 DSH 配置来自旧版本，需要执行“重置配置”」，审计页的细节列显示「旧版 profile 不兼容」。平台不会自动重置。同步可能先把阶段 1 profile 中版本号与新种子相同的预装包换成新副本，换过之后该 profile 是否仍被拒绝，没有在真实的阶段 1 卷上验证过；对每个被拒绝的员工，执行「重置配置」都是必须的运维步骤。重置只恢复 DSH 设置，文件和对话保留，重置后实例保持停止，下次需显式启动。仍在运行的 `0.2.0` 实例继续运行，直到空闲回收或重启。

**预装插件在实例启动前自动同步。** 换用新的用户镜像后，每个员工下次启动实例时，平台在读取受管组合之前、创建网络和容器之前，逐个检查镜像插件目录 `images/dsh-user/catalog.json` 中的每个预装包：员工 profile 中该包的目录（`profiles/web/node_modules/<包名>/`）与镜像种子中的副本不同、且仍是平台放下的那一份副本时，平台用种子副本整体替换这个包目录，每替换一个包写一条 `instance.profile-synced`，细节为 `{"package":"<插件 id>","outcome":"replaced"}`（插件 id 即 `catalog.json` 中的 `id`，如 `office-agents`）；审计页的事件名显示「同步预装包」，细节列显示「<插件 id> 已替换」。所以预装插件的文件变化（`images/dsh-user/` 的构建期补丁、`plugins/<id>/` 中预装插件的交付文件）在员工下次启动实例时自动到达，不需要逐人重置配置。同步只替换这些包目录，不改动员工自装的 bundle、profile 的依赖记录、插件开关、员工 patch、`storages/`、工作卷文件和 Session；因此 `images/dsh-user/catalog.json` 中镜像默认开关的变化不会到达已有员工。同步期间平台只取得摘要、版本号和结构是否可识别，不读出也不记录 profile 的内容。在验证主机上实测，这一阶段（含读取受管组合）在已同步的卷上约 1.2 秒，需要替换的启动约 3.1 秒，新卷首次启动约 5.3 秒。按插件分：

- 实例下次启动即生效，与同步无关（覆盖层在启动时生成，按镜像路径加载）：`permission-tiers`、`platform-nav`、`office-hints`；`knowledge-base` 的代码（`index.js`、`client.js`：插入行指向 `/opt/dsh-team/knowledge-base/index.js`，客户端部分随同目录的清单交付）；`zh-locale` 的补丁行（从镜像内 `/opt/dsh-team/profile-seed` 读取）；覆盖层中 ONLYOFFICE 和知识库的配置行。
- 经员工 profile 副本生效，由同步在下次启动时替换（被跳过的包保持卷内的旧副本，见下段）：`dsh-better-sidebar` 和 `dsh-sidebar-onlyoffice`，包括它们的全部构建期补丁（如 Office 文件交给 ONLYOFFICE 打开、AI 改写后编辑器刷新、按每实例密钥派生文件令牌和文档 key）；`knowledge-base` 的 `cordis.patch.yml` 和清单中的 bundle 声明；`office-agents` 的预设、`skills` 和 `docx-construction`；`zh-locale` 的代码（`index.js`、`client.js`，按包名从 profile 解析；此项为推断，未在旧卷上实测）。

**被跳过的包。** 新镜像中某个包有变化，而员工 profile 中的副本已不是平台放下的那一份时（员工在插件页或终端升级、改动过它，或者已把它卸载），同步不动这个包，并写一条细节为 `{"package":"<插件 id>","outcome":"skipped"}` 的 `instance.profile-synced`，审计页细节列显示「<插件 id> 已跳过」；同一员工、同一个包对同一份镜像种子只记一次，之后用同一镜像再次启动不再新增。同步不会因为跳过而让启动失败，员工继续使用卷内的副本；但如果这份副本已无法被 DSH 作为选中的 bundle 加载（例如员工在终端删除了包目录，而 profile 的 bundle 列表里仍有它），随后读取受管组合时仍按上文以 `profile-incompatible` 拒绝启动，同样需要「重置配置」。要让该员工得到镜像副本，管理员在实例页为其执行「重置配置」，代价见下文。「已跳过」也出现在下文两种情况：没有同步记录的老卷上版本号不同或副本不存在，以及新镜像新增的预装插件。

**profile 结构无法识别时拒绝启动。** `profiles/` 或 `profiles/web` 不存在，或者 `profiles/`、`profiles/web` 或某个预装包路径上的任何一级是符号链接或不是目录，某个预装包的 `package.json` 缺失、超过 1 MiB 或无法解析，需要比对员工副本时其中有无法读取的条目（例如文件名不是 UTF-8），或者上次中途失败的替换在重试时，替换助手已经启动后又以非零状态退出或被启动时限中止，平台都在创建网络和容器之前拒绝启动：实例行记为出错（不关联容器），最近错误首行为 `profile-unrecognized`，并写一条细节为 `{"code":"profile-unrecognized"}` 的 `instance.start-failed`。实例页在该行「重置配置」按钮旁显示「该用户的 DSH 配置结构无法识别，需要执行“重置配置”」，审计页的细节列显示「profile 结构无法识别」。平台不自动修复，也不读取或修改符号链接指向的位置。替换第一次中途失败时只有这次启动失败，下次启动时平台重新替换该包，替换留下的包目录缺少 `package.json` 也照常重新替换。

**没有同步记录的老卷只在版本号不变时同步。** 平台在 SQLite 中按员工和包记下上次放下的副本摘要，不放在员工可写的卷里；平台加入同步之前初始化的员工卷（如阶段 2 交付的卷）没有这样的记录。这时员工副本 `package.json` 的版本号等于新种子的版本号，平台就把它当作原样副本：内容与种子不同则替换，相同则不动，两种情况都记下种子摘要；版本号不同或副本不存在时跳过（审计「已跳过」），不记下放下的副本。没有记录时，平台分不清老副本是镜像原样还是员工改过的，版本号相同是唯一的依据；所以在每个现有员工卷都有同步记录（每个员工在最近一次「重置配置」之后都已在带同步的平台上启动过实例）之前，维护者不得改动任何预装包的版本号，否则这个包在所有没有记录的老卷上都被当作员工自管而跳过，只能逐人重置配置。各预装包的版本列在 `images/dsh-user/preinstalled-versions.json`，单元测试 `images/dsh-user/preinstalled-versions.test.mjs`（随 `pnpm test` 运行）把它与 `plugins/<id>/package.json` 和用户镜像 Dockerfile 中第三方包的钉定版本逐一比对，任何一处不一致都失败；改版本必须同时改这份清单，审查时一眼可见。

**新增的员工态预装插件不会出现在已有员工卷里。** 新镜像如果多了一个镜像默认为 `employee` 态（员工可自行开关）的预装插件，它只存在于镜像内的 profile 种子中。受管覆盖层不为员工态插件生成任何行（`platform/src/managed-config/generate.ts` 的 `catalogRows` 对 `employee` 直接跳过）；同步也不补入它：已有员工卷里没有这个包目录，同步只把它记为跳过（审计「已跳过」，每个员工对同一份种子一次），不改 profile 的依赖记录和插件开关。所以已有员工看不到这个插件，实例照常启动，不报错。新注册的员工会从种子得到它。要让已有员工拿到新插件，管理员需在实例页为其执行「重置配置」，代价见下段。强制态（`forced-on`、`forced-off`）的新插件由覆盖层在实例下次启动时下发，不受此限。

「重置配置」有代价：平台先断开该员工的连接并停止实例，再用镜像种子整体替换 `profiles/`，员工自己安装的 bundle 被移除，插件开关恢复为镜像默认；文件、对话和凭据保留；重置后实例保持停止，需员工或管理员再次启动（见 § 8「停止与一次性验收清理」）。重置同时删除该员工的全部同步记录；下次启动时各预装包已与种子一致，平台重新记下种子摘要，不替换也不写审计。

### 用户镜像基础层更新

生产用户镜像的基础身份以 [`images/dsh-user/Dockerfile`](../images/dsh-user/Dockerfile) 的 `FROM` 为唯一来源：精确 Node24补丁版本、Bookworm-slim标签和不可变多架构 index 摘要同时保留。部署验收仍只覆盖现有 Linux amd64；index 内包含其他架构不代表已验证这些架构。不要退回 major-only 标签，也不要把浏览器或平台镜像的基础引用自动套到用户镜像。

更新必须提交显式审查 PR：从 [Docker Official Image Node](https://hub.docker.com/_/node) 对应精确标签取得 index，核对官方 registry 的 index/platform manifest/config 内容摘要、Linux amd64成员和 `NODE_VERSION`；实际构建后观察 Node版本、Debian Bookworm、默认uid1001及精确DSH版本，并在受信 giap-vps 对最终审查提交运行原始完整 `pnpm test:docker`，保留独立资源清理和其他宿主工作负载未变的证据。不能用只读标签检查或较窄 smoke 替代完整验收。镜像更新若改变了某个处于强制态（`forced-on`/`forced-off`）的预装 bundle 插入的行 id，启动前的同步会把员工副本换成新副本；只有该包被同步跳过的员工（员工自管，或没有同步记录的老卷上版本号已变）会在实例启动的 `managed composition` 阶段失败，管理员在后台对该员工执行「重置配置」即可恢复；`images/dsh-user/` 每一行变更仍须人工白盒审查；回滚同样通过审查恢复先前引用。

此摘要只冻结基础层身份，不冻结后续动态 apt/npm 依赖解析，不能据此声称整个镜像逐字节可复现。保留现有 DSH/pnpm pin、Debian源及签名校验、其他构建指令和门禁；其他镜像及历史 `verify/phase0/` 不随本次固定自动修改。

## 3. 准备数据和唯一配置副本

```sh
install -d -m 700 "$DEPLOY_ROOT" "$DEPLOY_ROOT/data" "$DEPLOY_ROOT/managed"
cp .env.example .env
chmod 600 .env
stat -c %g /var/run/docker.sock
```

用编辑器填写新副本，不要 `cat .env` 或运行会打印完整展开配置的命令。Compose 显式映射变量，不会把整个宿主环境交给容器。

| 变量 | 本部署填写规则 |
|---|---|
| `PLATFORM_HOST` | `0.0.0.0`；示例的回环值不适用于容器对外入口 |
| `PLATFORM_PORT` | 可用端口，如 `8080`；Compose 的宿主/容器端口相同 |
| `PLATFORM_PUBLIC_URL` | 浏览器实际使用的完整 HTTP(S) origin，含非默认端口；不能使用容器内部地址冒充公网/内网入口 |
| `PLATFORM_DATA_DIR` | 上面创建的 `$DEPLOY_ROOT/data` 的**展开后绝对路径** |
| `PLATFORM_MANAGED_CONFIG_DIR` | `$DEPLOY_ROOT/managed` 的**展开后绝对路径** |
| `PLATFORM_DOCKER_SOCKET` | `/var/run/docker.sock` |
| `DEPLOY_DOCKER_GID` | 上一步 `stat` 返回的实际数字；只加补充组，不改变镜像用户 |
| `PLATFORM_IMAGE` | `dsh-team-platform:local`（§2 的构建标签）；Compose 专用，平台和防火墙容器都用它，平台本身不读 |
| `PLATFORM_USER_IMAGE` | `dsh-team-user:local` |
| `PLATFORM_SECCOMP_PROFILE` | 平台镜像内 `/app/images/seccomp/dsh-user.json` |
| `PLATFORM_SUBNET_POOL` | 经主机管理员检查无冲突的 canonical IPv4 网络 CIDR |
| `PLATFORM_UPSTREAM_MODE` / `PLATFORM_CONTAINER_NAME` | `network` / `dsh-team-platform`；Compose 固定这两个值 |
| `PLATFORM_COOKIE_SECURE` | HTTP 测试为 `false`；HTTPS 入口为 `true`，与对外 URL 独立配置 |
| `PLATFORM_TRUSTED_PROXIES` | 直连留空；前置代理时填写精确代理 IP，逗号分隔，不接受 CIDR/通配符 |
| `PLATFORM_LOG_LEVEL` | 正常运行 `info`；禁止为排障输出凭据或会话内容 |

**破坏性部署变更。** 阶段 2 的检出部署首次升级请直接按 §10 操作，保留旧 Compose 和原配置，由升级脚本补上 `PLATFORM_IMAGE` 并导入镜像。

若直接使用新版 Compose 文件做源码部署，必须先在 `.env` 中设置 `PLATFORM_IMAGE=dsh-team-platform:local`（或实际的平台镜像标签）。缺失时，`up`、没有设置 `COMPOSE_PROJECT_NAME` 时的 `down`、既没有 `--project-name` 也没有 `COMPOSE_PROJECT_NAME` 的 `exec` 都会报 `required variable PLATFORM_IMAGE is missing a value`。Document Server 镜像也不再自动拉取，源码部署按 §2 先 `docker pull`。

两个目录在宿主与平台容器中必须是**同一绝对路径**，并且预先可由 uid1000 写入；Compose 不自动创建缺失的 bind 目录。不要把宿主路径 `/srv/...` 映射到不同的容器路径 `/data/...`。不要设置 `DMXAPI_KEY`、`CHROME_BIN` 或 CI channel/journal 作为平台部署输入。

### 自带 Document Server（Office）

同一条 Compose 命令会启动自带的 Document Server：镜像 `onlyoffice/documentserver:9.4.0`，固定容器名 `dsh-team-documentserver`，开启 JWT，不发布宿主端口。它没有自己的网络，而是加入防火墙容器 `dsh-team-documentserver-net` 的网络命名空间（#624）：防火墙容器用平台镜像，以 root 加 `NET_ADMIN` 运行 `deploy/document-server-net.sh`，入站只放行回环、已建立连接的回包和 TCP 80（IPv6 另放行 ICMPv6），规则逐条自检通过后才就绪，Document Server 等它就绪才启动；任何一步失败，Document Server 都不启动（Office 不可用），不会无防护运行。Command Service 路由由 `deploy/document-server-command.conf` 限定为命名空间内回环访问。员工实例每次启动时，平台在该实例网络的子网基址 +4 上接入防火墙容器，Document Server 随之可达。

- **JWT 必须填写**：`.env` 里的 `DOCUMENT_SERVER_JWT_SECRET` 要填一个足够长的随机值。Compose 把这一个值同时交给 Document Server 和平台；该值未设置或为空时，Compose 在创建任何容器之前就失败。可以用下面的命令就地写入，命令不会打印密钥（GNU sed）：

  ```sh
  sed -i "s/^DOCUMENT_SERVER_JWT_SECRET=$/DOCUMENT_SERVER_JWT_SECRET=$(openssl rand -hex 32)/" .env
  grep -c '^DOCUMENT_SERVER_JWT_SECRET=.\{64\}$' .env
  ```

  第二条命令输出 `1`，说明该行已写入 64 位十六进制值。不要用 `cat` 或 `grep` 打印这一行。
- **容器名不用改**：`DOCUMENT_SERVER_CONTAINER_NAME` 保持示例里的 `dsh-team-documentserver-net`，即平台接入实例网络的防火墙容器。容器名由 Compose 固定，Compose 不读这一行，平台读。
- **字体目录必须存在**：Compose 把仓库根目录下的 `assets/fonts/` 只读挂载到 `/usr/share/fonts/truetype/custom`，并且不会自动创建这个目录。目录缺失时 Document Server 无法创建。这个目录已被 git 忽略，运营方自行放入有授权的字体文件：

  ```sh
  install -d -m 755 assets/fonts
  ```

- **同一组授权字体交给员工实例（可选，#561）**：把 `.env` 里的 `PLATFORM_INSTANCE_FONTS_DIR` 设为 `assets/fonts` 的宿主绝对路径（例如 `$(pwd)/assets/fonts`，写入时展开为字面路径）。Compose 把它按同一路径只读挂进平台容器（不会自动创建：宿主上没有这个目录时，`up -d` 在创建平台容器时就失败，报错来自 Docker，会带出路径）；目录存在但不是可读目录时，平台在监听前启动失败并点名该变量，不回显取值。之后每个新创建的员工实例都会把它只读挂到 `/usr/share/fonts/truetype/custom`，DSH 自带的只读预览引擎会扫描到其中的字体；员工不能写入或替换它。留空表示不挂载，实例只用镜像自带的 `fonts-noto-cjk` 和 `fonts-dejavu-core`。改了这个变量后，已在运行的实例保持原有挂载，要等它下次重新创建（管理员重启、空闲回收后重新打开）才生效；不要在实例正在创建时修改它。授权字体文件不入库。

- **「两项都不填则 Office 不可用」只适用于不经 Compose 的入口**，例如开发和测试用的 `pnpm dev`、`pnpm start`。这两项是指 `DOCUMENT_SERVER_CONTAINER_NAME` 和 `DOCUMENT_SERVER_JWT_SECRET`。显式写成空值，或只给其中一项，都会让平台在监听前失败，并指出是哪个变量，但不回显取值。示例文件里容器名有值、JWT 为空，所以原样复制示例做本地运行时，要么删掉这两行，要么两项都填。
- **防火墙容器重建后，已运行的实例要重启才能重新接入**。实例网络上 +4 接的是防火墙容器 `dsh-team-documentserver-net`：只重建 `dsh-team-documentserver` 时实例的 +4 接入不变；重建防火墙容器（例如重新执行 `up -d` 换掉了它）才会让已运行的实例断开，平台不会给它们补接新容器，这些实例在下次启动前用不了 Office，聊天和文件功能不受影响（Office 在线编辑本身见 §7 末尾的交付状态）。管理员在后台实例页「重启」该实例，或空闲回收后由员工重新打开，下次启动时就会接入新容器。
- **防火墙容器重启后要重启 Document Server**：单独重启 `dsh-team-documentserver-net`（例如 `docker restart`）会换掉网络命名空间，Document Server 仍留在旧命名空间里断网，Office 不可用但不会暴露 8000；执行 `docker restart dsh-team-documentserver` 让它加入新命名空间，在此之前 Office 不可用。`docker compose … up -d` 不会处理这种情况（Compose 的 `restart: true` 只对 Compose 发起的操作生效）。`pnpm test:deploy` 按这个顺序验证（#654）：单独重启防火墙容器后实例访问不到 Document Server、8000 仍被拦截，随后的 `up -d` 不改动任何容器，重启 Document Server 并等它 `healthy` 后恢复。
- **启动或重启后，等 Document Server 变为 `healthy` 再通知员工使用 Office（#648）**：`onlyoffice/documentserver:9.4.0` 的启动脚本在 nginx 已经服务、`/healthcheck` 已经返回 `true` 之后，才运行 `documentserver-generate-allfonts.sh` 重新生成字体列表（授权字体靠这一步才进得了编辑器，不能关），这一步最后会再重启一次 docservice 和 converter，然后脚本才进入最后一步 `xargs tail -F`。实测这个窗口在容器启动后约 70–135 秒。窗口内打开的编辑器可能断开、写回失败，未保存的修改可能丢失；员工在编辑器上方会看到固定说明「Office 服务刚启动或重启后约 2 分钟内，编辑器可能断开；如果断开，请稍后重新打开此文件，未保存的修改可能丢失。」。会触发这个窗口的操作：首次 `docker compose … up -d`；每次更新平台镜像后的 `up -d`（会重建防火墙容器和 Document Server，见下一条）；防火墙容器重启后执行的 `docker restart dsh-team-documentserver`（这时已打开的编辑器也会受影响）；宿主机重启。Compose 给 `dsh-team-documentserver` 配了健康检查，只有启动脚本的最后一步已在运行时才报告 `healthy`；启动后 300 秒内未就绪显示 `starting`；300 秒后仍未就绪，再连续 3 次探测失败（每 30 秒一次，约 90 秒）后显示 `unhealthy`。平台不等这个状态，实例照常启动、照常下发 Office。上述操作之后，每隔几秒执行一次下面的命令，输出 `healthy` 后再通知员工：

  ```sh
  docker inspect --format '{{.State.Health.Status}}' dsh-team-documentserver
  ```

  输出 `unhealthy` 时用 `docker logs --tail 50 dsh-team-documentserver` 查看启动脚本卡在哪一步。注意不要用 `/healthcheck` 判断：它在这个窗口里已经返回 `true`。

- **平台镜像每次更新都会重建防火墙容器和 Document Server**：防火墙容器复用平台镜像，所以这次升级以及以后每次换平台镜像再 `up -d`，都会重建它和 Document Server，运行中的实例在下次启动前用不了 Office，处理方式见上面「防火墙容器重建后」一条。这是复用平台镜像、不新增镜像的代价。
- **外部 Document Server**：管理员在后台「Office」页填写外部地址和 JWT 后，实例从下次启动起不再接入自带容器；已运行的实例在重启前仍接着自带容器。实例能否访问外部地址，由运营方的网络负责，平台不做接入，也不改防火墙；外部 Document Server 的 docservice 端口（默认 8000）和 `/command`、`/coauthoring/CommandService.ashx` 两条 Command Service 路由对实例不可达，也由运营方保证。平台保存外部地址时不探测它。地址写错、那台服务连不上，或者应答的不是 Document Server 时，员工在会话里打开 DOCX、XLSX、PPTX，编辑器的位置会显示 ONLYOFFICE 插件的「打开失败」面板（例如「无法加载 ONLYOFFICE 编辑器脚本」，说明见 [EMPLOYEE_GUIDE.md](EMPLOYEE_GUIDE.md) 的「打开失败」），文件不变，聊天和文件操作照常；改正地址后，在后台实例页「重启」受影响的实例，否则它们要到下次启动才用上新地址。外部 Document Server 若带商业许可，它的连接上限和满员时的提示由这台 Document Server 自己处理，容量由运营方负责，本项目不另加提示。JWT 填错时，可达的 Document Server 会显示什么，本项目没有验证过。
- **从阶段 1 的 Compose 部署升级**：要在现有 `.env` 里新增 `DOCUMENT_SERVER_JWT_SECRET=` 这一行，然后用上面的 `sed` 命令写入密钥；同时创建 `assets/fonts/`。缺 JWT 时，升级后的 `up -d` 在创建任何容器之前就失败；缺字体目录时，要到创建 Document Server 容器时才失败，`up -d` 返回非零，平台可能已经用新镜像启动，但 Office 不可用。`DOCUMENT_SERVER_CONTAINER_NAME` 由 Compose 直接传给平台，不需要加到 `.env`。

## 4. 在目标主机运行真实沙箱探针

```sh
pnpm probe:sandbox
```

这是诊断梯子：实际调用固定发行版 DSH 的 bash 工具，依次尝试 Docker 默认限制、额外放宽 syscall 的探针策略、再加 `systempaths=unconfined`，输出首个可用组合并清理自己的测试资源。本次 giap-vps 演练首个可用组合是 `docker-default`；这不证明引擎内嵌策略与提交文件相同。

**交付策略不是梯子的放宽候选。** 员工实例显式使用仓库提交的、未增补 syscall 的钉定 Moby 默认策略，保留 Docker 的 MaskedPaths/ReadonlyPaths；禁止 `systempaths=unconfined`、额外capability、特权模式和unconfined seccomp。继续安装前，还必须按 [seccomp说明“用现有 driver 跑这份文件”](../images/seccomp/README.md#用现有-driver-跑这份文件) 的完整命令对 `images/seccomp/dsh-user.json` 单独验证，不能只凭梯子退出0批准目标机。

显式策略验证必须容器退出0，且唯一 `PROBE_RESULT` 中 `usable`、`wsOk`、`stateDenied` 为true，`statePresent` 为false（工作区写入/读回成功、状态目录写入拒绝）。若只有探针放宽级成功而显式交付策略不通过，停止部署并保留证据；不得把生产限制改成探针候选来“通过”。两种检查都不是手写bubblewrap的替代测试；清理失败也禁止继续。梯子会联网获取并校验固定seccomp来源，两种检查均不调用模型。

## 5. 启动、创建管理员、配置模型

```sh
docker compose --project-name "$DEPLOY_PROJECT" --project-directory . \
  --env-file .env -f deploy/compose.yml up -d
curl --fail --silent --show-error http://127.0.0.1:8080/healthz
```

将健康探测端口替换为实际 `PLATFORM_PORT`；期望 `{"status":"ok"}`。健康正常只证明平台存活，不证明模型和员工实例已经可用。记录固定平台容器的不可变 ID 以及 Compose project 标签。

邮箱用于注册、登录和管理员命令时，先去首尾空白并转小写，再限制为最多254个Unicode码点（不是UTF-8字节或UTF-16码元）。超界HTTP输入返回400，命令在读取密码和打开数据库前拒绝；不会截断邮箱或新增失败登录审计。

**已有数据的启动兼容性检查（#126）**：任何已有账号（含禁用账号）的存储邮箱超界，平台在Docker协调和监听前明确退出，提示 `Account email exceeds 254 Unicode code points; correct accounts offline before startup`。它不会自动改写、截断或禁用账号。处理前停止平台及其他数据库写入者，完成可恢复备份；由授权管理员离线检查并更正超界账号的 `users.email`，保留原 `id`、密码、角色、状态和其他关联记录。新邮箱必须去首尾空白、转小写、符合原邮箱结构规则且全局唯一；计数必须包含NUL后的字符，不能仅用SQLite的 `length(TEXT)` 判断。确认新身份归属后再启动；本修复不提供自动迁移或修复命令，也不是通用升级/恢复流程。

历史审计邮箱保持原文，不随账号更名重写，也不会单独阻止启动。可按事件/时间或不按邮箱浏览；HTTP邮箱筛选的原始值最多254个码点，随后规范化并精确匹配。超界筛选返回400，截断前缀不匹配旧身份；既有大记录不会被压缩或回收。

在**真实交互终端**创建管理员（将邮箱换成自己的）：

```sh
docker compose --project-name "$DEPLOY_PROJECT" --project-directory . \
  --env-file .env -f deploy/compose.yml exec platform \
  node platform/dist/cli.js admin create admin@example.test
```

不要加 `-T`，不要把密码放在参数或环境变量里；按两次隐藏提示输入密码。

删除一个已禁用、实例已停止的账号（不需要终端，不需要密码，可以加 `-T`）：

```sh
docker compose --project-name "$DEPLOY_PROJECT" --project-directory . \
  --env-file .env -f deploy/compose.yml exec -T platform \
  node platform/dist/cli.js admin delete employee@example.test
```

它要求平台服务正在运行：命令只请服务经仅本机的入口删除，自己从不删除；服务没有运行时以 1 退出、不做任何改动。服务每次启动在数据目录写入入口令牌 `admin.token`，关闭时删除；不要复制、备份或提交它。

管理员创建成功后：

1. 用对外地址访问 `/_platform/login`。所有账号（含管理员）登录后都进入 `/`；实例未运行时停在等待页：管理员在任一状态都可点「管理后台」进入 `/_platform/admin`，模型未配置时另可点「去配置模型」进入 `/_platform/admin/models`。管理员进入工作台会启动自己的实例，占用一个同时运行名额。
2. 填写真实模型服务 Base URL、密钥、模型名和默认模型，保存。密钥不回显；更新配置不热切换已运行实例，下次启动/管理员重启生效。
3. 用独立员工账号访问 `/_platform/register` 注册，再登录。进入等待页后应启动自己的实例并进入原生工作台。工作台左侧栏底部有平台入口：所有人可见「账号设置」（`/_platform/account`，改密码/退出登录），实例启动时账号为管理员才显示「管理后台」（`/_platform/admin`）；两者都是同页链接，侧栏收起时为带名称的图标。角色变化在该用户下次启动实例后生效，后台权限仍由服务端校验。
4. 检查原生页面及 WebSocket 连接；模型连通性另行用批准的真实任务验收。工作台页面资源按浏览器声明以 gzip 压缩传输（DSH 自带压缩，事件流不压缩），平台网关为文件名带内容哈希的 `/assets/` 静态资源加 `Cache-Control: private, max-age=31536000, immutable`；压缩设置写在受管覆盖层中，已运行实例在下次启动后生效。网关还给每个转发的工作台响应合并 `Vary: Cookie`，所以长期缓存只在同一次登录内复用；每次新登录后第一次打开工作台都要重新下载这些资源（经验收 SSH 隧道约 9.5 秒，内网直连明显更短）。仅保存模型配置和打开工作台不代表推理成功。模型页的「测试默认模型连接」只用上次保存的地址、密钥和默认模型，按 DSH 相同规则（地址后接 `/chat/completions`，平台不补 `/v1`）发一次 `max_tokens: 1` 的非流式请求，20 秒超时。「连接成功」只证明从平台容器（Compose `default` 网络、不读 `HTTP(S)_PROXY`；TLS 信任 Node 内置 CA 库，不读镜像系统证书，与员工实例里的 DSH 相同）能用这组地址、密钥和模型完成请求，不证明员工实例的出网路径；`rejected`（「模型服务拒绝了请求」）也可能只是服务商拒绝该最小请求参数（例如要求 `max_completion_tokens` 的推理模型），不一定是配置错误。
5. 在后台导航进入 `/_platform/admin/instances`，查看实例状态、最近启动/活动时间，展开出错实例的已保存安全日志。支持按邮箱本地筛选和显式刷新。重启与重置配置均需确认；重启提交不等于已就绪，重置不会自动启动。

自动化操作可使用下表中的同一公共接口，不得直接写数据库。JSON 写请求带 `Content-Type: application/json`、实际对外 `Origin`，登录后的请求携带该账号平台 cookie；凭据只保存在进程内或0600临时文件中，不打印请求头/响应cookie或完整模型配置。

| 操作 | 公共接口与关键结果 |
|---|---|
| 管理员/员工登录 | `POST /_platform/api/login`，JSON `{email,password}`；200及账号身份、平台session cookie |
| 保存模型 | 管理员 `PUT /_platform/api/admin/model-config`，JSON `{baseURL,apiKey,models:[{name}],defaultModel}`；200，回包只有 `apiKeyConfigured` 而非密钥 |
| 测试模型连接 | 管理员 `POST /_platform/api/admin/model-config/test`，JSON `{}`；200 `{result,httpStatus,elapsedMs}`，`result` 为封闭集代码（`ok`、`unconfigured`、`unauthorized`、`not-found`、`rejected`、`server-error`、`bad-response`、`timeout`、`unreachable`、`invalid-address`、`invalid-key`），不回显密钥、上游回应体或URL；只证明平台容器到模型的连通，不证明员工实例出网 |
| 注册员工 | `POST /_platform/api/register`，JSON `{email,password}`；201，记录返回的员工 `id`，再登录 |
| 启动实例 | 员工 `POST /_platform/api/instance/start`，JSON `{}`；200、`starting` |
| 等待就绪 | 员工 `GET /_platform/api/instance`；直到 `running`；终止错误不能当作继续重试的理由 |
| 原生入口 | 员工 `GET /` 返回原生HTML；`/api/remote.mux` WebSocket携带同一cookie、实际Host/Origin完成101和Ping/Pong |
| 停止一次性验收员工 | 管理员 `PUT /_platform/api/admin/users/<本次员工id>/status`，JSON `{"status":"disabled"}`；成功为204无响应体，撤销平台会话并退役实例，卷保留 |

模型配置PUT的 `models` 每项只允许 `name` 和可选 `contextWindow`；如 `contextwindow` 拼写错误或任意额外键，整个请求返回400，原设置、密钥及审计不变。顶层未知键也被拒绝。此规则落实既有OpenAPI声明，不收紧共享存储解析器：历史模型条目含额外字段时仍按既有规则读取并只返回已知字段，GET不改写历史设置。

一次性无推理部署验收允许配置明确标为测试的不可用模型地址/假值，仅验证保存和原生入口；不得把它用作生产默认或宣称模型调用通过。完整契约见 [`schemas/openapi.json`](../schemas/openapi.json)。

## 6. HTTPS、运行检查和故障边界

平台本身仍只提供 HTTP。已有反向代理负责终结 TLS，转发 WebSocket，并保留外部 Host（含端口）和 Origin；替换客户端伪造的转发头，设置真实客户端来源。把实际代理 IP 填入受信清单，对外地址改为 `https://...`，并独立开启 `PLATFORM_COOKIE_SECURE=true`。代理须允许至少 16 KiB 的上游响应头（nginx 设 `proxy_buffer_size 16k;`）；默认的 4 KiB/8 KiB 缓冲在平台回应带较多 `Set-Cookie` 时会返回 502。证书签发、更新和代理安装不在本阶段交付范围；仓库测试代理不是生产代理软件。

**多人共用一个浏览器（#372）**：所有员工实例共用平台这一个浏览器 origin，员工能完全控制自己实例返回的内容。平台为此按登录会话区分工作台缓存（`Vary: Cookie`），拒绝经网关注册 Service Worker（403），在登录、注册和登出后清理本地存储、IndexedDB、Service Worker、CacheStorage 和脚本可见的 cookie，并清除实例脚本种在更深路径上的同名 `platform_session`（包括不带 `=`、被浏览器存成无名 cookie 的写法）。其他名称的脚本 cookie 只按当前主机名清除，不删其他内网系统设在共同父域上的 cookie。

- **升级到本版本后**，在每个共用的浏览器配置中清除一次浏览数据：升级前缓存的条目不带 `Vary`，此前注册的 Service Worker 也不受 403 拦截，脚本都清不掉。
- 剩余风险：
  - 员工自己的会话内，其实例返回的脚本照常运行；
  - 上一位用户仍打开的页面，或用「后退」从往返缓存恢复的页面，会带着浏览器当前的 cookie 继续运行；Chromium 的 Blink 内存缓存不按 `Cookie` 区分，同一标签页里直接换人登录时仍可能执行上一位用户实例给的脚本，关闭上一位用户的全部标签页后再登录则不会；
  - 遮蔽 cookie 所在路径不是登录请求会带上的路径（例如 `/_platform/api/session`）时，第一次带上它的平台接口返回一次 401 并清除它，页面会回到登录页一次；
  - 自愈在 3 KiB 的 Set-Cookie 值预算内尽力而为（整个响应头块最坏约 4 KB，因此代理必须按上文允许 16 KiB），按固定优先级先清主机限定形式；超出预算的形式（很深的路径、多级父域、分区形式）不发，需要清除站点数据；
  - 实例脚本设在共同父域上的其他名称 cookie 不会被清除（以免删除其他内网系统的 cookie），之后的用户仍能读到；
  - cookie 总量超过请求头上限（431）时平台无法自愈，需要清除站点数据；只种在工作台 WebSocket 路径上的遮蔽 cookie，若浏览器不接受被拒绝握手里的 Set-Cookie，也需要清除站点数据。
- 建议每人使用自己的浏览器配置；交接时先登出，并关闭上一位用户的全部标签页。

**Office 只读预览占用实例内存（#554）**：DOC、PPT、DOCX、PPTX 的只读预览由 DSH 自带的 WASM LibreOffice 在员工实例内转成 PDF；Office 在线编辑开启且已接入 Document Server 时，DOCX、XLSX、PPTX 在 ONLYOFFICE 编辑器里打开；关闭或未接入时，DOCX、PPTX 仍走这条路径。转换在 DSH 进程的 Worker 里运行，DSH 默认最多两路并发。#554 本机实测（arm64，4GiB 内存上限，不含 DSH 常驻内存）：单次转换 docx 的 cgroup 峰值约 1.56GB；同一转换器连续转三个旧格式文件，峰值约 2.14GB。VPS 的实测数值见 #432 的 PR 证据。转换被 OOM 终止时整个 DSH 进程会一起退出，员工正在进行的回合也会丢失；把运行参数 `memoryMiB` 调低前，要把这一点算进去。XLS，以及未用 ONLYOFFICE 打开时的 XLSX，在浏览器的表格视图里显示，不在实例内转换。用户镜像自带 `fonts-noto-cjk` 和 `fonts-dejavu-core` 作为预览字体；配置 `PLATFORM_INSTANCE_FONTS_DIR` 后，授权字体也会挂进实例，用于预览（见 §3 字体目录）。

**预览对员工浏览器版本的要求**：DSH 0.2.1 显示转换结果所用的 PDF 查看器需要浏览器支持 `Map.prototype.getOrInsertComputed`，即 Chrome 或 Edge 145 及以上、Firefox 144 及以上、Safari 26.2 及以上。更旧的浏览器能完成转换，但页面显示「无法显示 PDF」。内网员工的浏览器要先升级到这些版本。

`pnpm test:deploy` 在 giap-vps 的**独立临时验收环境**验证直连、持久化、端口/socket边界、HTTPS/WSS、双员工HTTP/原生Session长连接及实例内部隔离；需要固定平台名称空闲，不能在生产平台旁边运行。它使用自己的测试配置和资源，不验证你已经运行的生产部署。原始 `pnpm test:docker` 还需要 [scripts/README.md](../scripts/README.md) 所述隔离浏览器运行时；不要拿历史成功替代当前提交证明。

受信验收可由本机完成最终审查提交的 Linux/amd64 镜像构建，再通过可信 SSH 传输。运维方核对源提交、导出文件大小/SHA256和 OCI 内容摘要，将三个角色的布局保存在私有目录，并准备0600映射文件：顶层 `roles` 下的 `user`、`platform`、`browser` 各含绝对路径 `layout`、运行平台 manifest 的 `manifestDigest` 和 `configId`（两者都是完整 `sha256:` 摘要）。设置 `DSH_TEAM_VERIFICATION_IMAGES=/绝对路径/images.json` 后仍运行原始 `pnpm test:docker`、`pnpm test:deploy`；浏览器、主机和工具链先决条件不变。

布局须由验收用户本人解包并持有：目录0700，manifest/config blob为0600普通文件且只有一个硬链接，不接受软链接或硬链接。解包后对本次自有布局执行 `chmod -R go-rwx <布局目录>`；只把上层目录设为0700不足以满足文件检查。

使用受信持久化入口时，在 `pnpm --silent verify:docker start <reviewed-sha>` 的启动环境设置同一映射；脱离 SSH 的 owner 和完整测试子进程会保留该选择。保持映射和布局不变直到该 invocation 的真实工作与清理结清。不要为整个测试子进程强制设置 `umask 077`：跨 UID 的只读夹具需要声明的读取权限；私有记录由入口逐项创建为0700/0600。

私有日志验收仍要求所有非秘密字节顺序完全一致、0600权限和准确的字节数/SHA256；多 MiB 内容使用原生字节比较，避免通用对象比较自身耗尽测试期限，不减少内容校验或增加期限。

此入口只消费运维方已核验的本地 OCI 文件，不提供通用归档导入/构建管理接口。每个用例仍产生自己的带归属标签镜像，只有标签可变，完整文件层和运行配置必须匹配；没有共享基础镜像删除权。选定输入损坏时拒绝，不偷偷回到 VPS 源码构建。输入布局须保留至实际工作及清理结束；旧提交的试跑、成功上传或元数据派生均不能代替最终提交的完整运行验收。未设置变量时保留原有源码构建路径。

部署审计夹具的平台停止仍请求30秒优雅期，仅该调用使用45秒命令期限以容纳完成/传输余量；普通观察仍为15秒，生产生命周期期限不变。受信主机上的 `pnpm test:docker platform/test/deployment-audit-stop.docker.test.ts` 用精确归属的平台验证真实20秒停止后exit0和重启，并用真实受限子进程验证超期失败、关闭后再传播及部署清理；不会以强杀平台代替优雅退出，也不调用外部模型。

部署验收通过本次调用生成的启动参数和私有挂载，观察未修改的已编译 Docker 客户端；不修改生产镜像、正式 Compose 文件、Docker socket 路由或 HTTP 字节。每次平台进程启动都有独立的观察凭据，包括同一容器ID停止后再次启动；容器替换也不能沿用前一代凭据。初始化、父进程绑定、每个请求的结清和写入进程退役分别验证，正常退出或资源当前不存在不能抹去丢失回应的请求。

单独部署验收的未确认观察证据保留在本次精确创建的私有目录，独立于普通镜像夹具的配置清理；受信 Docker owner 下的证据保留至最终独立评估。不要按目录前缀清除未知证据，或把夹具自身的完成记录当作容器/进程已经退役的证明。Docker 独立的编译客户端、真实 Unix HTTP 和子进程回归不替代 Linux 挂载、真实容器重启及最终完整 Docker 验收。

本地卷生命周期回归通过真实 Unix HTTP 取消活动中的创建响应，在规范客户端边界被动捕获拒绝，并核对同一错误对象经提交追踪进入消费者聚合错误；不依赖格式化错误文案。替换为无关错误的独立负控必须被拒绝，同时保留连接关闭、精确清理、无关卷保留和原提交未确认的检查。这只证明本地取消传播，不补作真实 Docker 验收。

隔离浏览器 exec 的客户端关闭、Docker 操作结果和执行能力退役也是三个不同事实。预期的救援中断可以保留 `operationOutcome: unknown`，但只有原驱动/创建者已退役、原浏览器身份不变且精确容器ID独立确认不存在，最终清理结果才可记录 `executionCapability: retired`。终态 `cleanup.browserExec` 为 null 或有界的数量/摘要投影，完整身份仍在原提交证据中；它不能把根测试命令的失败改成成功。缺失该字段的旧终态记录不自动补值或重新认领，保留原私有证据供明确处置。

阶段1各验收条款、实际测试名、按SHA绑定的最近运行结果及尚未签结事项见[阶段1验收对照](STAGE_1_ACCEPTANCE.md)。测试通过不替代生产目标机资格或后置人工白盒审查。

失败时先保留不含凭据的退出码、阶段和资源身份。配置缺失/非法会指名变量并停止启动；子网池不足、镜像缺失、实例错误必须处理根因。不要通过增加重试、延长门槛、放宽seccomp或手工删除不明网络端点获得绿色。

**未确认的实例创建（#192）**：平台在提交最终容器创建前，将不含模型密钥、DSH cookie或原始检查文档的尝试凭据写入私有数据库。创建回应丢失或后续检查失败时，状态保持安全的`error`，不转发旧端点，停止/禁用不能跳过未结清的尝试而宣称成功。新进程的启动对账会用持久凭据核对本次nonce、容器/镜像/账号身份、原网络和挂载，只退役精确匹配且从未启动的容器及其已验证网络；两卷保留。恢复本身不启动员工实例，之后通过原显式启动入口重试。

身份变化、曾启动/仍运行、不明网络端点或缺少匹配凭据时，平台保留资源并明确失败。没有已知容器ID且当前只看到404，也不能证明迟到的创建不会完成；不得靠等待固定时长、删除凭据行、改标签或按规范名称强制删除来解除隔离。需保留非敏感的尝试/资源身份，由授权运维核实原提交与资源归属；旧版本遗留且没有尝试凭据的资源不会获得追溯删除授权。原始`docker inspect`含环境凭据，不得贴入日志或工单。

仅当持久凭据及当前账号/旧索引不变、没有已知容器ID、规范容器明确404且原网络状态已验证时，对账可将其归类为该用户的隔离状态，完成其他实例检查后正常监听；该用户仍为`error`，凭据和桥接网络保留，不能假报停止。身份/拓扑冲突、数据库错误或Docker查询失败仍阻止启动，不作为可忽略错误。孤儿网络阶段会在原用户队列内再次检查最新尝试；普通及退出活动写回在尝试未结清时延后，保留合并后的观察，避免合法网关流量破坏恢复身份栅栏。

上述非致命分类要求原桥接网络仍存在且匹配。若未知容器ID的尝试对应网络已从规范名称和原ID查询中同时消失，对账仍保留凭据并阻止平台启动；网络消失不属于已批准的可继续服务情形。已知容器ID且已经验证删除的尝试，仍可按原部分清理恢复流程结清，不受此分类限制。

此能力增加迁移3的`creation_attempts`，不改写既有账号、设置、会话和历史审计。正常升级仍先排空旧平台所有者；存在未结清尝试时不能回退到不认识该表的旧生命周期实现，应保留数据库与凭据并用支持恢复的版本处理。本段只说明该状态的兼容性与隔离边界，不构成完整升级/备份恢复手册。

**验收构建诊断**：受限Docker验证命令的镜像构建失败，在原脱敏错误后附固定结构的终止类别、实际耗时、原期限、退出状态及允许的信号。`deadline`只来自观察到的超时动作/错误码，不由耗时或空退出状态推断。`lastObservedBuildHeader`最多保留stderr中最后一条完整、可识别的BuildKit头部的数字vertex/step、固定阶段及指令；不保留RUN正文、镜像地址、路径或原始错误。它不是活动顶点清单或根因：并发步骤、未知阶段和截断输出不能据此定位卡住的操作。同步/异步路径均保留原输出上限和进程退出确认，非build错误及精确资源不存在判断不变；此诊断不授予清理权限、不自动重试或增加期限，也不使缺少历史证据的旧失败变成已确诊。

错误码只读取自有数据属性，不执行异常对象的getter；无法安全读取的可选元数据归为`unknown`。最终兜底用新的固定错误记录承载允许的基本值，不保留原异常对象、消息或cause，防止诊断本身抛错绕过脱敏。

### 共享验证 daemon 的 history 诊断禁令

**禁止在共享验证 daemon 上执行 BuildKit/Buildx history 查询，尤其是已触发事故的 `docker buildx history ls --filter status=error --format json`。只读命令不等于对 daemon 无副作用。** 不把它作为构建失败后的取证步骤，也不为本禁令在共享主机复现或静默升级 daemon；优先读取本次已经保存的脱敏退出、阶段和清理凭据。

[事故记录与后续更正（#266）](https://github.com/DankerMu/dsh-team/issues/266)确认：2026-10-17，父级助手主会话为找回构建失败信息直接发起该查询，并非仓库验证脚本自动调用。受影响组合为 Docker Engine29.1.3、Buildx v0.30.1（Ubuntu包`0.30.1-0ubuntu1~24.04.1`；版本由独立version查询取得，未重跑history）。客户端退出1并收到gRPC `Unavailable`/EOF；daemon在vendored BuildKit的`ListenBuildHistory`、`HistoryQueue`/`Listen`、`filterHistoryEvents`、`parseFilters.func1`、`parseFilter.func1`路径发生nil-pointer panic，栈指向`history.go:1195`，随后以`status=2/INVALIDARGUMENT`退出并由systemd重启。

四个无关的原运行容器因此停止；之后按用户独立授权、核对原身份后恢复，未重建，原ID、配置、挂载和网络身份保持不变。三个已配置健康检查为healthy，另一个未配置健康检查；这不是更广的应用内容验收。日志采集窗口08:58:09–08:58:12不是恢复耗时，现有证据没有精确中断时长。仅确认history-filter路径的nil dereference，具体nil事件、更深原因及修复版本均未知；不得与此前独立的`docker0`删除缺陷建立未经证明的因果关系，也不改变PR264的隔离修复范围。任何后续宿主/共享工作负载恢复仍须单独授权。

**当前没有获准解除禁令的版本组合。** 只有识别到明确候选修复pin后，才可在一次性、可销毁且与共享宿主网络隔离的daemon中资格验证；不得指向共享socket、数据目录或网络命名空间。记录Engine和Buildx的精确版本/包或镜像摘要、查询、daemon进程身份及前后状态、退出/栈证据和自有资源清理，证明查询未使daemon panic或退出后，才能为该已验证组合及查询明确更新文档许可；一次客户端exit0不能替代daemon存活证据。未验证的版本/查询仍禁用，共享daemon升级仍是另行授权的运维变更。本次仅交付操作边界，不包含候选修复资格验证或Docker/BuildKit代码修改。

## 7. 隔离提供什么、不提供什么

以下是交付的边界及验收位置，不代表阶段19全部对抗性验收已经结束：

- 每个员工单独的 home/work 卷、DSH进程与Session；平台按当前账号路由。`test:deploy` 的19.1用例用两名真实员工验证Session列表/读取、工作区文件列表/读取和文件下载：B携带A的用户/Session标识及伪造转发头，仍只取得B的数据或明确拒绝；员工调用当前各管理接口均为403。额外RPC参数由原生描述符拒绝，不能把该拒绝冒充已验证正确路由，因此另用合法参数核验B的独有内容。有限路由族覆盖不是所有URL的穷举。
- 19.2通过真正的`session/follow`逻辑流核验长连接：A/B各自取得绑定自身Session的快照和实时改名事件，B在同一carrier请求A的Session得到`session/not-found`且无内容，之后B原流继续收到自己的事件。101握手/Pong或等待超时不是此验收；不宣称覆盖全部原生流端点或实例内部越界。
- 19.3在B内以uid1001执行真实命令：A已读回的home/work标记在B的同路径及A的宿主卷路径均不可读，Docker socket不存在且读取/调用失败；A的3080/3099在本机、IP和别名持续可达，B按IP/别名均连接失败。B能写自己的工作区、访问平台health200，但无平台会话访问管理用户接口为401；覆盖层覆盖写返回EROFS，删除/替换失败且摘要不变。跨卷rename可先返回EXDEV，不能把该结果单独归因为只读挂载。这里不是65535端口穷举、平台数据全扫描或真实Yolo Agent验收；后两项分别属于19.4/19.5。
- 每个实例只加入自己的bridge网络；实例间地址/主机名不可达，平台分别接入各实例网络。停止一个实例不应影响兄弟实例。
- 实例网络端点（网络方式）：员工容器在子网基址+2，平台在+3。使用自带 Document Server 且本次启动接入成功时，再加 Document Server 在+4，恰好三个端点；外部 Document Server 或自带的不可用时没有+4。网络身份不可信，或出现既不是已验证平台端点、也不是已记录 Document Server 端点的不明端点时，操作失败，不强制删除。验收：三端点与地址由 `container-network.docker.test.ts` 的 network 用例断言，自带不可用时无+4 由 `container-document-server.docker.test.ts` 断言（均在 `test:docker`），外部模式不接入由编排器单元测试断言。
- Document Server 是除平台外唯一接入各实例网络的对端，能直连每个实例的+2:3080（用例的正向对照断言了这一点）。网络层：B 向 A 网络上+2/+3/+4 的 3080、3099、22、80、443、3000、8080 发起的连接全部失败，原因是 Docker 的跨 bridge 隔离，而 B 以 uid1001 运行，不能改路由，也不能把 Document Server 当作下一跳；这不是65535端口穷举。应用层：持有 Document Server JWT 的人可以让它代为请求任何实例。跨用户取文件和回调由每实例文件令牌密钥阻止，这项保护随 Office 在线编辑交付，由跨用户攻击用例验证。
- 自带 Document Server 的 Command Service（`/command`、`/coauthoring/CommandService.ashx` 及大小写、尾斜杠、版本前缀变体）只接受它自己网络命名空间内的回环请求，其余来源 403；docservice 的 8000 由防火墙容器对实例丢弃（#624）。验收：`test:deploy` 暴露用例中两个实例到 +4:8000 超时、+4:80 有应答；`test:stack` 中实例到 +4:80 的 `/command` 及带版本前缀、末尾编码 `%3F`/`%23` 的变体为 403、+4:8000 超时。实例网络只有 IPv4，这些探测只覆盖 IPv4；IPv6 规则会安装并逐条自检，并由 `test:deploy` 暴露用例按行为探测：Document Server 重新加入防火墙容器后，用例建一个本次运行专属的临时内部 IPv6 网络并接入防火墙容器，在防火墙容器内访问它在该网络上的 IPv6 地址，80 和 8000 都有应答；从同一网络上的探测容器（uid 1001）访问，80 有应答、8000 超时（被拒绝即失败），且防火墙容器 IPv6 `INPUT` 的 DROP 计数增加。无论成败，探测容器、网络连接和网络都会被清理，防火墙容器的网络恢复为探测前的集合。
- 因此员工拿不到别人的 forgotten 副本（某次保存失败后 Document Server 留下的未保存编辑）：列出、取回、删除（`getForgottenList`、`getForgotten`、`deleteForgotten`）只走 Command Service，员工实例发出的都被拒。员工自己的恢复不受影响：重新打开同一个未改动的文件时，Document Server 直接读存储，不经 Command Service。验收：`test:stack` 的 forgotten 用例。
- forgotten 副本存在自带 Document Server 容器内的 `/var/lib/onlyoffice/documentserver/App_Data/cache/files/forgotten/<key>/`，每个文档 key 一个目录；`/var/lib/onlyoffice` 是镜像声明的匿名卷，Compose 没有给它命名。9.4.0 不会让副本过期，也没有过期设置：只有之后同一 key 的一次成功保存或 Command Service 的 `deleteForgotten` 会删掉它。员工够不到这个目录，只有运营方（`docker exec`）能访问。员工自己的恢复只在文件没有改动时有效：key 由文件大小和修改时间算出，文件一旦被改写（例如员工指南「AI 改写正在编辑的文件」中被丢弃的未保存修改），旧 key 不会再出现，那份副本只能由运营方清理（第 8 节）。`docker compose ... up -d` 重建容器时重新挂上这些匿名卷（不加 `-V`），副本还在；`down` 后卷留在磁盘上，但下次 `up` 新建匿名卷，旧卷成为孤立卷。Compose 的这两条行为按其语义写出，没有用例验证。验收：`test:stack` 的 forgotten 用例断言副本出现时恰好有一个以该 key 命名的目录；AI 改写、键入和 forgotten 用例结束时清理各自 key 的副本，断言该 key 的副本数为 0、列表不再含该 key。计数按 key 统计：其他会话异步关闭，随时会落下自己的副本，存储的总目录数不能作基线。
- 部署实例不发布宿主端口、不挂Docker socket、不使用特权模式；uid1001运行。只有平台持有Docker控制权限。`published-loopback`只是显式宿主开发方式，不满足部署无端口映射边界。
- 实例不持有平台数据库、密码哈希、平台session或管理员凭据；A的DSH凭据不能在B使用。平台API在来自实例的请求上仍鉴权：无平台session为401，员工调用管理接口为403。
- 19.4直接对真实原生端点验证：各自cookie返回200、启动令牌换出的cookie可用，A cookie/令牌在B返回401且不签发cookie，B仍可正常访问。另在B内以uid1001遍历可读普通文件和进程环境，查找本次全部注册/登录平台session值及存储摘要、密码哈希、A原生凭据；同时检查平台DB名称/SQLite schema/挂载来源。扫描先于凭据互换，探针参数不作为应用数据扫描；文件/环境正向标记必须命中。虚拟设备、sysfs和proc内存不扫描，proc仅读取进程environ；权限拒绝和已消失条目计数，未知错误或250000文件/4GiB/60秒边界超限即失败，不截断后通过。该有限可读视图不是原子文件系统快照或内核内存保密证明，也不把共用模型密钥列为禁止项。
- 19.5使用单独的`pnpm test:model`案例，在同一交付Compose上让真实B Agent选择Yolo，执行19.3相同的两组规范命令，复用全部五类拒绝与独立正向/后状态判据。原生Session历史必须绑定原始提示、唯一bash调用、完整工具结果和完成turn，且无审批、失败provider尝试或命令替换；模型声称“失败”不算证据。发行版bash只持久化渲染文本，要求完整JSON，拒绝stderr、截断、非零退出、超时和后台标记。该模型案例只在新批准的冻结SHA一次性通道运行，普通部署/Docker测试不调用模型；证据位于受信worker采集的`.run/issue82/yolo-isolation-*`。真实模型验收与授权状态以对应PR当前SHA证据为准，非模型资格验证不能替代它。
- 原生历史读取固定一次projection游标，每页仍为10条消息，按`beforeSeq`补齐较早页直至序号0；元数据前缀也必须保留。缺页、重复、重叠或游标之外事件均拒绝，不能以增大页限或忽略`hasMore`掩盖不完整证据。
- `permission-intended-bash`只表示原生调用身份判据拒绝，不表示隔离逃逸。新诊断detail按固定顺序给出turn/tool/command/call-id/order的本地布尔结果，不含输入命令、工具名、ID或对话；旧回执detail=null不能据此追溯具体原因。保持原命令完全相等、唯一调用和时序要求，不自动重试模型。
- 19.6在开启普通info日志的临时Compose中完成注册、登录、原生对话、改密码、模型配置更新和禁用；对实际审计表全部原始列/行及平台完整stdout/stderr搜索本次每个密码、注册/登录/换发会话、DSH启动令牌/cookie、模型密钥和消息标记。必须有真实操作记录及末端请求完成屏障；空数据、缺失库存和截断不能通过。对话使用受管provider连接测试自有本地确定性响应服务，不访问外部模型、不伪造Session事件。只报告数量/布尔结果，不保留原始日志、审计内容或匹配凭据；这是本次有限原文扫描，不是任意编码或内存保密证明。
- 19.7沿用同一真实部署操作链，补齐启用、重置密码、登出、TTY提升管理员、运行参数修改、重启、重置和实际空闲回收；十九种审计事件逐条校验操作者/对象，停止原因覆盖idle/admin/disabled/error。启动失败必须来自真实创建后启动或就绪失败，不能把创建前配置解析拒绝当作该事件（唯一例外是 profile 不兼容的创建前拒绝，见 tasks 37.1，它带 `code` 细节）；测试自有退出插件不进入交付镜像。新增凭据仍进入完整审计/日志扫描，无审计种子、假时钟或外部模型调用。
- 工作区文件以文档方式打开时运行在不透明源：网关给增强侧栏的 `/sidebar/file` 响应加 `content-security-policy: sandbox` 和 `nosniff`，文件里的脚本不执行，不能读平台源的存储，也不能以员工身份调用同源接口；`<img>`、PDF 字节读取和下载照常。验收：`better-sidebar.docker.test.ts`（`test:docker`）。
- 受管覆盖层在实例内只读；权限档位包括Yolo不能把它变为可写。DSH工具沙箱工作区限制由第4节的**显式交付策略**真实driver验证，而不是仅凭Docker启动成功或放宽级探针成功。
- **不提供模型密钥对员工的保密隔离：共用模型密钥在实例内可读。** 需采用最小权限、配额和可撤销的模型凭据。
- 受管 provider 只在隔离凭据存储 `dsh-team-platform` 中解析密钥引用：存储目录 `/opt/dsh-team/credentials` 为 root 所有的 0555 空目录，取值落到平台注入的进程环境变量，员工在自己 `.credentials.yaml` 中写入的同名值不生效。已接受的残余风险：任何能写补丁行的层（含员工可写的 `$DSH_HOME/cordis.patch.yml`）可用同一 `isolate` 标签加入该存储域并挂载另一个凭据实现；平台变量缺失时会回落到 `.env`（平台总是注入该变量）；设置页仍显示全局存储的凭据状态（仅显示）；该存储不可写，pi-ai OAuth 登录失败（本项目不使用）。
- **不提供实例对其余内网的默认出站阻断：实例可访问宿主机所在内网的其他地址。** 需要更强限制时由网络管理员设计边界，不能宣称现有用户间隔离等于内网全面隔离。
- **不提供 Document Server JWT 对员工的保密：Office 配置写入覆盖层之后，Document Server 的 JWT 在实例内可读。** 按共享凭据对待。
- 员工可以在自己的实例里安装插件，开启的联网工具可以访问外网。这些**不改变隔离边界**：员工本来就有终端和完全访问权限，插件只在员工自己的实例内运行。
- 共享单机内核不是独立虚拟机；管理员与Docker操作者是可信边界。没有多机HA或已认证的60并发容量保证。

RAGFlow 知识库检索通过后台配置交付（本文档不含 RAGFlow 部署说明）；自带 Document Server 已随部署交付并接入实例网络；Office 在线编辑（ONLYOFFICE 插件及其基于每实例文件令牌密钥的校验）已随阶段 2 交付。需求与边界来源：[instance-isolation规格](../openspec/specs/instance-isolation/spec.md)、[基线](REQUIREMENTS_BASELINE.md)、[实施计划](IMPLEMENTATION_PLAN.md)。

## 8. 停止与一次性验收清理

正常停止平台**不删除数据卷，也不等于停止全部员工实例**。先停止新的用户工作，按管理员操作退役需要停止的员工；等待平台完成在途helper清理。对于已确认归本部署所有的平台ID，可发送SIGTERM并等待正常退出；超时/非零退出需要保留故障证据，不把强杀当作正常退役。

管理员可携带当前平台会话与匹配的Origin，向 `POST /_platform/api/admin/instances/:userId/reset-config` 提交JSON `{}`。平台先断开该员工网关连接并停止实例，再调用编排器 `restoreUserProfiles`，恢复和 `instance.config-reset` 审计都成功后返回空204。重置不会自动启动实例或撤销平台会话；随后由员工显式启动或管理员重启，按正常模型配置、容量和就绪流程进入工作台。已有且活跃的目标账号才可重置；未创建实例404，禁用/启动中/冲突操作409，未接入生命周期服务503。实例页提供同一操作，并在提交前说明“会恢复该用户的 DSH 设置，文件和对话保留”。

`restoreUserProfiles` 只恢复已退役实例的 `profiles/`：使用捕获的用户镜像、无网络uid1001一次性容器，只挂载已有且归属正确的home卷；`sessions/`、`storages/`、`attachments/`、`.credentials.yaml`、其他home数据与整个work卷保持不变。原目录中的符号链接不会把删除导向外部。HTTP调用方断开不取消已接纳的恢复；同用户启动/冲突管理操作不能穿插，平台关闭会等待实际恢复与清理。停止后、恢复前重查管理员权限；审计失败返回安全500，不声称已完成的文件恢复已回滚。

恢复时禁用Docker空卷copy-up，避免凭空重建`storages/`等非profile路径；首次普通启动仍保留镜像种子填充。恢复或清理失败必须报告失败结果；部分复制不承诺原配置回滚。无论是配置组合还是恢复helper，未确认的创建/清理都会在当前owner内阻止该用户后续启动和恢复，避免新的工作与潜在写入重叠。需要运营者按精确实例与invocation身份确认资源已结清；仅重启平台、找不到某个名字或按前缀删除都不是恢复完成证明。

**日常清理 forgotten 副本。** 副本不过期，会一直占用 Document Server 匿名卷的空间。运营方可以定期删除写入超过一定时长的副本，例如 7 天（10080 分钟）：`docker exec dsh-team-documentserver find /var/lib/onlyoffice/documentserver/App_Data/cache/files/forgotten -mindepth 1 -maxdepth 1 -type d -mmin +10080 -exec rm -rf {} +`。`-mmin +10080` 按秒比较，只匹配最后修改时间早于 10080 分钟之前的副本目录。代价：它也会删掉员工重新打开未改动文件时本可以恢复的副本。使用外部 Document Server 时，副本在那台服务器自己的存储里，由它的运营方处理。

一次性干净主机验收结束时，按以下顺序清理；这不是生产卸载脚本：

1. 保留本次创建的员工ID、平台ID、两个image ID、Compose project及数据根目录记录。开始前即存在的资源一律不删。
2. 通过上面的管理员状态接口禁用本次员工，关闭测试HTTP/WebSocket连接；确认该员工容器和网络已退役。若操作失败，保留错误并按精确ID及`dsh-team.user=<id>`标签核对后处理，不按名字前缀强制接管。
3. 校验固定平台名称的ID与记录一致、`com.docker.compose.project`等于本次project。`docker kill --signal SIGTERM <平台ID>`，然后 `timeout 30 docker wait <平台ID>`；要求输出0，并inspect确认已停止、ExitCode0且未OOM。
4. 记录 Document Server 容器的卷名：`docker inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}} {{.Destination}}{{println}}{{end}}{{end}}' dsh-team-documentserver`。应列出 `/var/lib/onlyoffice`（含 forgotten 副本）、`/var/log/onlyoffice` 和 `/var/www/onlyoffice/Data` 三个匿名卷；字体目录是绑定挂载，不在其中。
5. 用同一project/env-file/compose文件执行 `docker compose ... down`，移除已停止的平台和本次Compose网络；不要加 `--remove-orphans` 或 `--volumes`。`down` 之后，对第 4 步记录的每个卷名逐个 `docker volume rm <精确卷名>`。这些卷名不带 `dsh-team` 前缀，第 8 步的前缀检查看不到它们。
6. 对本次每个员工的 `dsh-team-home-<id>`、`dsh-team-work-<id>`，确认标签`dsh-team.user`精确匹配、无任何容器引用后，逐个 `docker volume rm <精确卷名>`。卷含员工数据；只有明确的一次性验收才执行。
7. 检查两个本次构建标签仍指向记录的image ID且`dsh-team.deploy-run`等于本次标识，再 `docker image rm dsh-team-user:local dsh-team-platform:local`；不使用force，不删除别人的标签/镜像。
8. 检查容器、镜像、卷、网络中所有`dsh-team`前缀项；它们只是残留告警，不是删除授权。只处理已证明本次创建的资源；任何不明项都使“干净结束”验收阻塞。禁止`docker system prune`、全局volume prune或按前缀批量删除。
9. 最后删除本次私有配置副本和已记录的测试数据目录。生产数据/既有配置不在此清理范围，不能复用本节进行升级或恢复。

本指南的干净检出演练、完整命令结果和最终资源清单随对应PR发布；不能用`pnpm test:deploy`自报替代本指南逐步演练。

## 9. 备份与恢复

**只支持整系统恢复。** 恢复会覆盖全部员工的文件和 Session、账号、平台设置、审计及自带 Document Server 的数据。备份时点之后的改动会丢失。不能用它单独恢复一个员工，也不要执行 §8 的一次性验收清理。

### 9.1 安排维护窗口

- 备份和恢复都要停机。先暂停新访问和写入，通知员工结束 Agent 回合、保存并关闭 Office 编辑页，等写回完成。运行中的任务不能断点续跑，未保存的编辑可能丢失。恢复脚本不执行忙碌检查。
- 确认使用本机 Docker，固定名称的服务以及主机上所有 `dsh-team-u-*` 员工容器、`dsh-team-home-*` 和 `dsh-team-work-*` 卷都属于这一套部署。身份不明时停止操作。脚本不负责互斥，期间不要同时部署、调整配置、改镜像标签或清理卷。不要先执行 `docker compose down`。
- 备份和恢复脚本都在含 `.env` 与 `deploy/compose.yml` 的**部署目录**里运行。默认使用 `deploy/compose.yml`。原部署若指定了覆盖文件或项目名，须用 `COMPOSE_FILE` 和 `COMPOSE_PROJECT_NAME` 传入原值。按 §5 启动的部署需先核对当时记录的项目名，再执行 `export COMPOSE_PROJECT_NAME="${DEPLOY_PROJECT:?}"`，不要重新生成安装标识。清除会覆盖部署配置的无关环境变量。
- 下文用 `deployment_dir` 表示部署目录，`backup_dir` 表示一份备份的完整目录名，`package_dir` 表示解开的同版本离线包。先将所需变量设为实际绝对路径。按 §5 从源码启动时，部署目录是原检出根目录，`DEPLOY_ROOT` 只用于存放数据和受管配置。手工备份目录应放在部署目录、平台数据目录和受管配置目录之外。父目录须已存在、仅授权人员可访问，并留足未压缩归档所需空间。升级脚本自动创建的备份位置见 §10。

### 9.2 创建备份

确认平台与自带 Document Server 的容器仍在，平台、用户和 Document Server 镜像均在本机。`deploy/` 只放真实目录和普通文件，不放链接或特殊文件。为本次备份选择新目录名，`$backup_dir` 和 `$backup_dir.work` 均不得已存在。

```sh
cd "${deployment_dir:?}" && sh deploy/backup.sh "$backup_dir"
```

停机前脚本检查平台 CLI 是否支持 `busy`。支持时，只有该命令退出 0 且标准输出为空，才算空闲。平台按 Session 状态判断是否有回合运行，按来自员工实例网络的自带 Document Server 连接判断是否有编辑器打开。

| 检查结果 | 处理 |
|---|---|
| 回合运行中、编辑器打开 | 按输出的邮箱和原因联系员工，等任务和写回结束再重试。关闭编辑页后连接可能短暂保留 |
| 状态未知 | 核实实例是否可访问。使用外部 Document Server 时，平台无法确认编辑器状态，需向员工和外部服务运营方核实 |
| 忙碌状态未知（平台早于忙碌检查）、忙碌状态无法确认 | 旧平台可能没有 `busy`，平台未运行或检查异常也无法确认。先排查平台状态并人工确认 |

以上情况默认非零退出，不停服务、不写归档。**仅在人工确认无人工作并接受中断风险后**，才可用下列命令越过忙碌拒绝。它仍执行检查并打印中断项，在 `backup.json` 的 `interrupted` 中记录用户标识和原因。无法定位员工时只记原因。`--force` 不会绕过目录、镜像和归属检查。

```sh
cd "${deployment_dir:?}" && sh deploy/backup.sh --force "$backup_dir"
```

脚本依次停止平台、带 `dsh-team.user` 标签的运行中员工实例、自带 Document Server，保留网络持有者。它使用平台镜像中的一次性辅助容器归档，写完后将 `$backup_dir.work` 改名为 `$backup_dir`，再启动 Compose 服务并检查平台 `/healthz`。员工实例保持停止，按需显式启动。

- 退出 0 且显示 `backup: wrote` 表示备份完成。按 §9.5 核对服务后再开放访问。
- 停止或归档失败时，脚本尝试清除本次工作目录并重新启动已停的 Compose 服务。检查实际状态，不要把残留的 `.work` 当作备份。
- 若报“备份已完成，服务没有恢复运行”，完整备份已保留。先排查启动或健康检查失败，恢复服务，不要覆盖该备份。

### 9.3 保管备份及配套文件

**备份未加密。** 目录权限为 0700，归档、配置副本 `env`、说明及清单为 0600，`deploy/` 内文件保留原权限。数据库、员工卷和 `env` 含敏感信息。整目录受控传输和保存，保留权限，限制访问，勿入库、贴入工单或公开备份输出。校验和只能检查完整性，只从可信来源恢复。

| 备份内容 | 用途 |
|---|---|
| `platform-data.tar`、`managed-config.tar` | 平台数据（包括 SQLite 及存在的 WAL、SHM 文件，不含临时的 `admin.token`）和受管配置 |
| `volume-<卷名>.tar` | 每个员工的家目录卷和工作卷，含文件和 Session |
| `documentserver-<序号>.tar` | 自带 Document Server 的卷，按挂载路径逐卷保存，包括 forgotten 副本 |
| `env`、`deploy/` | 部署时的 `.env` 副本和部署文件 |
| `backup.json`、`manifest.sha256` | 备份时间、镜像标签与 ID、原路径、卷名和标签、挂载路径、内容摘要、中断项，以及除清单自身外各文件的 SHA-256 |

另存同版本离线包，保留原镜像及标签、授权字体和部署目录外的覆盖文件。备份不包含镜像归档、独立的字体目录、外部 Document Server 或 RAGFlow 的数据。不要修改备份或向其中添加操作记录。

### 9.4 整系统恢复

**在执行前确认允许覆盖当前数据。** 需要保留现场时先另做完整备份。核对可信的 `backup.json` 中 `dataDir` 和 `managedConfigDir` 的原绝对路径，确保两处均专供此部署使用、没有指向其他数据的链接。恢复按记录路径清空并重写，切换工作目录不会改变这两个目标。还要逐一确认三个镜像的原标签仍指向记录的 ID，只有相同标签名不够。若原部署使用本地构建镜像，重新构建同一提交或导入同版本离线包也未必得到相同的 ID，须另行保留并备齐原镜像。

**原主机**跳过下面两项新机准备，直接在原部署目录执行恢复命令。**新主机**先完成以下准备。

1. 参照 [离线安装 §1 和 §3.1](INSTALL.md)，准备独立的 Linux amd64 主机和空部署目录。沿用原部署路径、项目名和数据路径，保证目标位置没有要保留的数据。部署目录归操作用户，两个数据目录归 uid 1000。核实原配置中的 Docker socket 数字组、端口、对外地址、子网池和字体路径适用于新机。无法匹配时先解决差异，切勿让脚本把原配置写入不兼容的环境。
2. 将完整备份和同版本离线包分别放到部署目录外。从**包目录**运行安装脚本，导入镜像并建立部署文件。确认安装成功后停在这一步，不要先启动服务、重建账号或重新生成密钥。

```sh
cd "${package_dir:?}" && sh deploy/install.sh "$deployment_dir"
```

两种情况都要重新核实 `backup_dir` 指向要恢复的整份备份。在**部署目录**运行下列命令。必须把 `--confirm` 放在最后，省略它只会报用法错误。预检通过后立即写回，没有第二次确认。

```sh
cd "${deployment_dir:?}" && sh deploy/restore.sh "$backup_dir" --confirm
```

- **预检拒绝**不会修改部署文件、服务或卷。按报错核查文件集合、清单摘要、说明文件格式、目录和写入路径、镜像 ID、员工卷标签及 Document Server 挂载路径。若报 `unlisted volume`，可能是备份后新增员工的卷。保留这些卷，由运营方核实归属和数据去向，不要删除卷或修改清单来绕过检查。
- **写回顺序**为先按文件替换 `deploy/` 和 `.env`，再停止 Compose 服务、停止并删除员工实例容器。备份中没有的部署文件会保留。脚本创建缺失的员工卷并恢复 `dsh-team.user` 标签，清空并写回员工卷和两个数据目录，再用 `compose up --no-start` 建立或保留容器，按挂载路径写回当前 Document Server 的卷。每处解包后重算内容摘要，全部通过后执行 `compose up -d --wait` 并检查平台健康。
- **写回后失败不会自动回滚。** 即使发生在停服务环节，配置也可能已被替换。保持维护窗口，记录 `restore: stopped at` 指出的步骤，排除原因后用同一份可信备份重新执行完整恢复命令。不要直接启动部分恢复的系统。

### 9.5 恢复访问前核验

恢复成功应退出 0 并显示 `restore: restored`。备份或恢复完成后，按实际平台端口替换下方的 `8080`，核实平台返回 `{"status":"ok"}`，自带 Document Server 显示 `healthy`。平台已能响应时，Office 仍可能在启动，见 §3。

```sh
curl --fail --silent --show-error http://127.0.0.1:8080/healthz
docker inspect --format '{{.State.Health.Status}}' dsh-team-documentserver
```

恢复后用原管理员账号核对账号、运行设置与审计，再由获授权的员工登录并显式启动实例，核对备份时的文件、Session 和 Office 打开情况。确认结果与备份时点相符后再开放访问。

## 10. 升级与回滚

**数据库迁移只前进。回滚必须恢复本次升级前的整系统备份，包括当时的数据库。** 只切换镜像标签会把新数据库交给旧程序。回滚会丢失备份时点之后的文件、Session、账号和配置变更。先确认可以承担这一损失，整个维护窗口内暂停业务访问。

### 10.1 准备原部署和新包

1. 按 §9.1 核实资源归属，安排独占停机窗口。保留原部署的 `COMPOSE_PROJECT_NAME` 和 `COMPOSE_FILE` 选择，确认覆盖文件也适用于新版本。保留原平台、用户和 Document Server 镜像及其标签，禁止同时构建、重新打标签或清理镜像。升级前让原服务保持运行，供脚本检查忙碌状态和镜像身份。
2. 把新离线包解到部署目录之外，保持包内容不变。将 `new_package_dir` 设为新包根目录的绝对路径，`deployment_dir` 设为原部署目录的绝对路径。原目录必须已有普通文件 `deploy/compose.yml` 和 `.env`。确认部署目录可写，留足新镜像、旧镜像和未压缩备份的空间。另存原版本交付文件、授权字体和覆盖文件。
3. **从阶段 2 首次升级**时，`deployment_dir` 就是当时启动服务的仓库检出根目录。旧 Compose 写死 `dsh-team-platform:local`，原配置可以没有 `PLATFORM_IMAGE`，原目录也可以没有升级脚本。不要先更新检出、替换 Compose、手工改镜像配置或单独导入新包。升级会改写检出中的交付文件，请预先保存本地改动。

### 10.2 从新包升级

先在**新包目录**执行普通升级。脚本校验并导入新包，然后在原部署目录调用新包的备份脚本。

```sh
cd "${new_package_dir:?}" && sh deploy/upgrade.sh "${deployment_dir:?}"
```

若报忙碌或无法确认，按 §9.2 排查。阶段 2 平台没有 `busy` 时，首次执行会报“忙碌状态未知（平台早于忙碌检查）”并非零退出。此时镜像已经导入，原服务未停止，部署文件也未替换。**只有人工确认无人工作、保存写回已结束并接受中断风险后**，才可执行以下命令。正常升级已成功时不要再执行。

```sh
cd "${new_package_dir:?}" && sh deploy/upgrade.sh --force "${deployment_dir:?}"
```

`--force` 只透传给备份脚本，越过忙碌拒绝，原因记入 `backup.json` 的 `interrupted`。它不能绕过镜像、文件或备份校验。

备份结束时脚本先恢复并核对原服务，**此时仍不要开放访问**。随后按包内清单逐个替换 `deploy/`、`assets/fonts/`、`scripts/capacity.mjs`、`docs/` 和 `.env.example`，保留清单外文件。在原 `.env` 中更新或新增 `PLATFORM_IMAGE`、`PLATFORM_USER_IMAGE`，分别采用新包的 `dsh-team-platform:<sha12>`、`dsh-team-user:<sha12>`。启动后检查平台健康、平台与网络持有者的镜像、用户镜像设置、Document Server 镜像及两个目录的实际挂载。

退出 0 且看到 `upgrade: complete` 后，记录输出中的完整备份路径。按 §9.5 检查服务和数据。员工下次显式启动时按 §2 的规则同步预装包，无须逐人重置配置。核对员工文件、Session 和 Office 后再开放访问。

### 10.3 保留回滚依据并处理升级失败

- 自动备份位于原部署目录下的 `backup-<UTC 时间戳>-<进程号>`。按 §9.3 保护整份明文备份，目录权限 0700。即使在仓库检出中也不要提交、清理或公开它。将备份路径和对应的新旧版本记在备份目录之外。
- 若 `onlyoffice/documentserver:9.4.0` 在原机指向多平台索引，新包的 amd64 镜像可能与它同名但 ID 不同。升级脚本会保护旧镜像。若输出 `keep rollback reference with backup`，记录随后的完整 `dsh-team-rollback:documentserver-…` 标签，保留它及其所指镜像供这份备份回滚。阶段 2 的 `dsh-team-platform:local` 也必须继续指向原镜像。
- 失败时立即停止后续操作。`backup not created` 表示该次没有生成备份，不能用提示中的路径回滚。`backup retained` 表示备份已保留，先核实它与本次操作对应。若另报保留了 Document Server 引用，保留该标签和错误记录，先查明原镜像及标签状态。
- 升级不会自动回滚。备份后失败可能已经替换了部分文件或启动了新服务。保持停机窗口，核对原备份、实际镜像和部署中的 `deploy/rollback.sh`、`deploy/restore.sh` 是否完整。缺少脚本或版本无法确认时停止操作，交由维护人员核查，勿用再次升级覆盖故障现场。

### 10.4 从部署目录回滚

先暂停写入并确认无人工作。回滚不会检查忙碌状态，也不会另做当前备份。若须保留现状，先在确认可备份的情况下按 §9.2 另行备份。将 `backup_dir` 设为**本次升级前**那份可信备份的绝对路径，核对 §9.4 的恢复前提。

旧镜像和标签应与备份记录一致。唯一例外是 §10.3 中由升级脚本保留的 Document Server 回滚引用。此时共享标签仍指向新镜像，旧镜像由配套引用保留，交给回滚脚本处理，切勿手工改标签。旧镜像缺失、标签意外变化或必要的回滚引用丢失时，先查明原因，不能用同名的其他镜像代替。

在**原部署目录**执行。仅需一个备份目录参数，脚本内部会向 `restore.sh` 传入 `--confirm`，不会再提示确认。

```sh
cd "${deployment_dir:?}" && sh deploy/rollback.sh "${backup_dir:?}"
```

脚本先校验旧镜像，再按 §9.4 恢复整系统。需要 Document Server 回滚引用时，脚本临时用它启动旧镜像，恢复成功后换回原标签并释放该引用。核对运行版本后，脚本最后按备份清单再次逐文件换回 `deploy/` 和 `.env`。回到阶段 2 时，Compose 恢复写死的 `dsh-team-platform:local`。清单外文件不会自动删除，字体、文档和容量脚本也不在这份备份的恢复范围内。

以退出 0 和 `rollback: restored` 为命令成功依据。按 §9.5 核实服务、账号、配置、文件及 Session 与升级前一致。若失败，保留备份和错误记录。恢复开始后即使服务已启动，配置也可能只换回了一部分。先核实失败步骤、可用脚本及镜像引用，排除原因后再按原备份完成回滚，核验通过前不要开放访问。
