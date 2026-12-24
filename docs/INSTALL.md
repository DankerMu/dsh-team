# 离线安装

本文是离线包的安装手册，面向运营方：只用包里的文件和一台装有 Docker 的 Linux amd64 主机完成全新安装，不需要 Node、pnpm、Git，也不访问公网的镜像仓库、npm 或 pip。按顺序执行下面的命令。每条命令单独一行，可以原样复制，只把尖括号里的占位换成实际值：`<包目录>` 是解开的离线包目录 `dsh-team-<sha12>`，`<部署目录>` 是部署用的绝对路径（例如 `/srv/dsh-team`），`<email>` 是管理员邮箱。

## 1. 前置条件

- Linux amd64 主机，使用本机默认的 Docker daemon；不支持 rootless/userns、远程 Docker context 或 Docker Desktop。
- Docker Engine 要支持 endpoint gateway priority，已验证的版本是 29.1.3；Docker Compose 2.33.1 或更新（`deploy/README.md`、`docs/DEPLOY.md` §1）。用 `docker version` 和 `docker compose version` 查看。
- 操作用户有 Docker 权限（在 `docker` 组里），uid 最好是 1000。平台容器以 uid 1000 运行，`<部署目录>/data` 和 `<部署目录>/managed` 必须归 uid 1000 所有；部署目录本身归操作用户。操作用户不是 uid 1000 时，按 §3.1 的第二组命令建目录：操作用户建部署目录，主机管理员建这两个子目录并交给 uid 1000。不要改成 root 运行平台，也不要把 Docker socket 放宽成所有人可写。Docker 权限近似宿主 root 权限，不能授予员工。
- 磁盘：包目录约 2 GB；导入后的三个镜像（含解开的 Document Server 层）另外占用 Docker 数据根所在的分区，安装前这个分区至少留出 12 GiB。
- 宿主机只需要安装脚本 `deploy/install.sh`、`deploy/import.sh` 用到的 POSIX sh、coreutils（`sha256sum`、`mktemp`、`comm`、`sort`、`uniq`、`tr`、`cut` 等）、grep、sed、find 和 cmp，以及本文命令用到的 curl 和 openssl。离线包本身是一个目录；如果把它打成归档文件传到主机上，解开它另需相应的解包工具。

## 2. 运营方提供的地址

| 用途 | 地址 | 在哪里填 |
|---|---|---|
| 平台对外地址 | 员工浏览器实际访问的完整地址，含非默认端口，例如 `http://10.0.0.5:8080` | `.env` 的 `PLATFORM_PUBLIC_URL` |
| 插件安装源 | 内网 npm 镜像地址；没有内网镜像时填不可解析的占位地址 `http://npm-mirror.invalid/` | 后台「插件目录」页 |
| 知识库 | 内网 RAGFlow 的地址和密钥；本包不含 RAGFlow，由运营方提供 | 后台「知识库」页 |
| 模型 | 公网 `https://www.dmxapi.cn/v1`，模型 `deepseek-v4.1-flash` | 后台「模型配置」页 |

模型出口是唯一需要放行的公网地址。除模型外，安装和使用都不访问任何公网地址：三个镜像从包里导入，Compose 不拉取镜像（`pull_policy: never`），员工实例运行时不安装 npm 或 pip 包，平台、自带的 Document Server 和员工实例之间只走本机的 Docker 网络。

## 3. 安装

### 3.1 建目录

部署目录和包目录分开：包目录是只读的输入，`.env` 和运行时的文件只在部署目录里。操作用户是 uid 1000 时，以它执行：

```sh
install -d -m 700 <部署目录> <部署目录>/data <部署目录>/managed
```

操作用户不是 uid 1000 时，部署目录归操作用户，只有两个子目录交给 uid 1000。先以操作用户执行第一条，再由主机管理员以 root 执行第二条：

```sh
install -d -m 700 <部署目录>
install -d -m 700 -o 1000 -g 1000 <部署目录>/data <部署目录>/managed
```

### 3.2 校验并导入

在包目录里执行：

```sh
cd <包目录>
sh deploy/install.sh <部署目录>
```

安装脚本先核对 `manifest.sha256` 列出的每个文件：有文件缺失、多出或摘要不符时整体拒绝，不导入任何镜像。核对通过后用 `docker load` 导入三个镜像并核对镜像 ID，把 `deploy/`、`assets/fonts/`、`docs/` 和 `.env.example` 复制进部署目录，最后生成权限为 0600 的 `.env`，写入本包的 `PLATFORM_IMAGE` 和 `PLATFORM_USER_IMAGE`。成功时最后一行是 `install: installed into <部署目录>; complete .env before starting`。

部署目录里已有 `.env` 时，安装脚本会拒绝安装并提示 `.env exists; use deploy/upgrade.sh`。要升级现有部署，请在新包目录里运行 `sh deploy/upgrade.sh <部署目录>`。

### 3.3 填写 .env

以下命令都在部署目录里执行。先查 Docker socket 的数字组：

```sh
cd <部署目录>
stat -c %g /var/run/docker.sock
```

用编辑器打开 `.env`，把下表的必填项改成本机的值。不要 `cat .env`，也不要运行会打印完整配置的命令。

| 变量 | 填写 |
|---|---|
| `PLATFORM_HOST` | `0.0.0.0` |
| `PLATFORM_PORT` | 平台端口，例如 `8080`；宿主和容器使用同一个端口 |
| `PLATFORM_PUBLIC_URL` | §2 的平台对外地址 |
| `PLATFORM_DATA_DIR` | `<部署目录>/data` 的绝对路径 |
| `PLATFORM_MANAGED_CONFIG_DIR` | `<部署目录>/managed` 的绝对路径 |
| `DEPLOY_DOCKER_GID` | 上面 `stat` 输出的数字 |
| `PLATFORM_SECCOMP_PROFILE` | `/app/images/seccomp/dsh-user.json`（平台镜像内的路径） |
| `DOCUMENT_SERVER_JWT_SECRET` | 一个长随机值，用下面的命令写入 |

```sh
sed -i "s/^DOCUMENT_SERVER_JWT_SECRET=$/DOCUMENT_SERVER_JWT_SECRET=$(openssl rand -hex 32)/" .env
grep -c '^DOCUMENT_SERVER_JWT_SECRET=.\{64\}$' .env
```

第二条命令输出 `1`，说明已写入 64 位十六进制值；不要用 `cat` 或 `grep` 打印这一行。这两条命令与 `docs/DEPLOY.md` 的「JWT 必须填写」相同（GNU sed）。

`PLATFORM_IMAGE` 和 `PLATFORM_USER_IMAGE` 已由安装脚本写成本包的镜像标签，不要改，也不需要 `docker pull`。其余变量（日志级别、子网池、Cookie、可信代理、员工实例字体目录等）的含义见部署目录里 `docs/DEPLOY.md` §3 的变量表；子网池要由主机管理员确认不与宿主、局域网和其他 Docker 网络冲突，其余保持示例值即可。`docs/DEPLOY.md` 是从源码构建部署的手册，它的变量表把 `PLATFORM_IMAGE` 写成本地构建的标签，并要求先 `docker pull` Document Server：这两处不适用于离线安装，以本文为准。

### 3.4 启动

```sh
docker compose --project-directory . --env-file .env -f deploy/compose.yml up -d
```

Compose 以部署目录的名字作项目名，启动平台 `dsh-team-platform`、Document Server `dsh-team-documentserver` 和它的网络防火墙容器 `dsh-team-documentserver-net`，不拉取任何镜像。然后等 Document Server 变为 `healthy`（健康检查在启动后 300 秒内显示 `starting`，见 `docs/DEPLOY.md`；离线安装的验证运行中约 4 分钟变为 `healthy`），每隔几秒执行一次：

```sh
docker inspect --format '{{.State.Health.Status}}' dsh-team-documentserver
```

输出 `healthy` 再继续；输出 `unhealthy` 时用 `docker logs --tail 50 dsh-team-documentserver` 查看启动卡在哪一步。再检查平台（把 `8080` 换成 `PLATFORM_PORT`），期望输出 `{"status":"ok"}`：

```sh
curl --fail --silent --show-error http://127.0.0.1:8080/healthz
```

Document Server 的其他运维说明（防火墙容器重启后要重启 Document Server、启动后约 2 分钟内编辑器可能断开、改用外部 Document Server）见 `docs/DEPLOY.md` 的「自带 Document Server（Office）」小节。

### 3.5 创建管理员

在真实的交互终端里执行，把 `<email>` 换成管理员邮箱：

```sh
docker compose --project-directory . --env-file .env -f deploy/compose.yml exec platform node platform/dist/cli.js admin create <email>
```

不要加 `-T`，不要把密码放进参数或环境变量；按提示输入两次密码，输入不回显。

### 3.6 后台设置

用浏览器打开 `<PLATFORM_PUBLIC_URL>/_platform/login`，以管理员登录后点「管理后台」。插件安装源、联网工具和模型在员工实例下次启动时生效，知识库保存即生效。

1. 「插件目录」页的「插件安装源」：填内网 npm 镜像地址（每行一个，第一行为主安装源），没有内网镜像时填 `http://npm-mirror.invalid/`；取消勾选「开启仓库探测」，点「保存安装源」。默认的安装源是两个公网仓库、探测开启，离线部署必须改掉。
2. 同一页的「联网工具」：保持「允许联网搜索与抓取工具」不勾选（默认关闭）。
3. 「模型配置」页：「模型地址」填 `https://www.dmxapi.cn/v1`，「模型名称」和「默认模型」填 `deepseek-v4.1-flash`，在「密钥」框里输入模型密钥，点「保存配置」，可以再点「测试默认模型连接」。密钥只在这个页面输入，不写进本文、命令行或 `.env`；平台以环境变量 `DSH_TEAM_MODEL_API_KEY` 把它交给员工实例。
4. 「知识库」页：填内网 RAGFlow 的地址和密钥，点「保存连接配置」，再点「测试连接」。没有配置时，员工的知识库面板显示未配置，其他功能照常。

### 3.7 员工使用

员工访问 `<PLATFORM_PUBLIC_URL>/_platform/register` 注册，登录后进入自己的实例。
