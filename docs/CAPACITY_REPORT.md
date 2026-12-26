# 目标机容量与故障报告

把本模板复制到离线包和部署目录之外的受控位置再填写。保留原件供校验和升级。每台目标机单独填一份，验证机结果不能代填。横线处填实测值或“未测”及原因。

## 1. 目标机 shell 沙箱检查

在获准使用的测试员工实例中，打开工作目录 `/data/work`，选择有 bash 工具的 Agent。要求它通过 **bash 工具**原样运行以下命令，按现有权限策略审批。查看工具的实际调用、退出状态和输出。不要改用宿主机或容器终端，不要放宽沙箱。

```sh
/usr/bin/python3 -I - <<'PY'
from tempfile import NamedTemporaryFile
from openpyxl import Workbook, load_workbook

book = Workbook()
book.active["A1"] = "capacity-check"
with NamedTemporaryFile(dir="/data/work", prefix="capacity-", suffix=".xlsx", delete=False) as out:
    path = out.name
    book.save(out)
book.close()
check = load_workbook(path, read_only=True)
try:
    if check.active["A1"].value != "capacity-check":
        raise ValueError("XLSX read-back mismatch")
finally:
    check.close()
print("XLSX OK", path)
PY
```

确认工具退出码为 0，输出 `XLSX OK` 及新建的唯一文件路径，文件区有该文件。失败时先留存原始错误行，不能确定报错层就填“待查”。原始证据仅限现场保管，回传前遮盖敏感信息。核实测试员工已退出且实例停止后再做下列演练。

| 现场记录 | 填写 |
|---|---|
| 工具退出码、输出、新文件及读回结果 | — |
| 结论（通过／失败／未测） | — |
| 失败层（seccomp 系统调用限制／bwrap 沙箱／Python／其他或待查） | — |
| 原始错误行或受限证据位置、处理结果 | — |

## 2. 测试环境与授权

以下由项目方现场填写。使用已按 [安装手册](INSTALL.md) 部署的 Linux amd64 目标机、本机 Docker 和隔离的测试部署。确认平台运行、回环端口可达、模型已配置。逐级测量和崩溃演练还要求启用自带的 Document Server、Office 在线编辑及可写工作区的模型。每名获准启动的测量员工会发起真实、可能计费的模型任务。

| 项目 | 取数方法 | 现场值 |
|---|---|---|
| 目标机标识、测试时间和时区、版本 | 资产记录、`date`、离线包目录名和清单摘要 | — |
| CPU 型号、逻辑核数 | 宿主机 `/proc/cpuinfo` 的型号和 processor 项数 | — |
| 内存总量 | 宿主机 `/proc/meminfo` 的 MemTotal，按 KiB 记录 | — |
| 磁盘、记录目录与 Docker 数据盘 | `docker info --format '{{.DockerRootDir}}'` 取数据目录，用 `df -Pk` 分别查该目录和记录目录的文件系统、容量和可用 KiB | — |
| Docker Engine 服务端版本、Compose 版本 | `docker version`、`docker compose version` | — |
| 模型提供方、模型名 | 管理后台的模型配置，仅记名称 | — |
| 独占维护窗口、授权负载和额度、资源停止条件 | 现场审批及监控计划，留足平台和清理资源 | — |

默认同时运行上限为 **60 个实例**，每实例默认 **2 核、4096 MiB（4 GiB）**。实际值取第 4 节的 `limits`，另记管理员运行配置中的演练前上限 —，演练后上限 —。不得从默认值推算承载能力。

## 3. 在部署目录运行

等其他活动结束，确认没有其他运行中或启动中的实例。不得为演练停止他人的实例。各次测试、补清理、升级和管理操作不得重叠。先确认授权及余量。达到停止条件时按 Ctrl-C，等待在途操作和清理结束。平台容器和运行配置须保持稳定，只有本次脚本可临时调整同时运行上限。

用有本机 Docker 权限的操作用户进入**部署目录**，使用已加载的平台镜像。Docker socket 即使只读挂载也能控制宿主机，只运行受信交付脚本。使用真实目录，禁止软链接。确认持久记录目录归当前用户且权限为 0700，已有目录不满足时停止。原用户须保留该目录、0600 记录和同目录的 `.capacity-owner`。

```sh
mkdir -m 700 -p "$PWD/.run/capacity"
run_capacity() {
  docker run --rm --pull=never -it --network host --user "$(id -u):$(id -g)" \
    --group-add "$(stat -c %g /var/run/docker.sock)" \
    -v /var/run/docker.sock:/var/run/docker.sock:ro -v /proc:/host/proc:ro \
    -v "$PWD/scripts:/capacity:ro" -v "$PWD/.run/capacity:/records" \
    "$(docker inspect --format '{{.Image}}' dsh-team-platform)" \
    node /capacity/capacity.mjs "$@"
}
```

**逐条按需执行**。每次使用未占用的新文件名。在两个不回显的交互提示中输入现有管理员邮箱和密码，不用参数、环境变量或文件传入。命令结束后立即用 `echo "$?"` 读取退出码，抄录末尾的结果 JSON。每次都先核对第 7 节，再决定是否继续。记录文件仅供恢复，不能当成结果或随报告外发。

**逐级测量**。按授权将人数列表改为严格递增的正整数，每级使用一批新员工。单级最多 128 人，首个超过生效上限的级别只能多 1 人。首个未通过级别会停止加压。以下从小规模开始。

```sh
run_capacity --levels 1,2,3 --record /records/levels.json
```

**单实例崩溃**。只在可同时运行三名测试员工、允许强制终止其中一个容器时单独执行。

```sh
run_capacity --levels 3 --record /records/crash.json --crash
```

**准入上限**。原上限至少为 2。先验证两名员工正常服务，把上限设为 2，再尝试启动第三人一次。共享主机的准入演练只允许此模式。

```sh
run_capacity --admission shared --record /records/shared.json
```

**专用目标机资源加压**。可能耗尽宿主资源。禁止在 giap-vps、其他共享主机或生产环境执行。仅项目方在授权的专用目标机上执行。先将 `TARGET_LIMIT` 设为高于原上限和预估安全容量、符合子网池限制且不超过 127 的正整数。没有合适值或缺少资源监护时，跳过并记录原因。脚本逐人启动到首次失败，若全部成功，再尝试一次超额启动。

```sh
run_capacity --admission target --record /records/target.json --limit "${TARGET_LIMIT:?请先设置批准的目标上限}"
```

## 4. 逐级测量表

逐级测量及崩溃演练各填一份。对 `levels[]` 中的每条记录复制下表，字段相对该条记录。保留 0、`false` 和 `null` 的区别。字段缺失或 `null` 时不得推断成功。中断时尚未采样的计数也可能是初始 0，应结合 `complete`、`reason` 和本级错误判断。

| 指标 | JSON 字段与口径 | 实测 |
|---|---|---|
| 本级合成员工总人数 | `target`，本级目标人数，不跨级累计 | — |
| 生效的并发上限、每实例 CPU 和内存 | `limits.maxRunningInstances` 个、`limits.cpuCores` 核、`limits.memoryMiB` MiB | — |
| 同时运行、满员拒绝 | `running` 为采样时本级仍运行的实例数，`full` 为启动返回满员的人数 | — |
| 就绪耗时 | `readyMs.min`、`readyMs.median`、`readyMs.max`，从请求启动至观察到运行，单位 ms，无就绪样本时 `readyMs` 为 null | — |
| 并发任务、已完成任务 | `peakTasks` 为实际回合时间区间的最大重叠数，`completedTasks` 为回合完成且文件字节正确的任务数 | — |
| 同时在线编辑文档 | `onlineDocuments`，采样时 Document Server 已确认编辑者在线且 DOCX 打开成功的协作会话数 | — |
| 宿主 CPU | `resources.cpuPercent`，本级采样区间内各核合计的平均忙碌百分比，空闲含 I/O 等待 | — |
| 宿主内存 | `resources.memoryUsedBytes` / `resources.memoryBytes`，级末已用 / 总量，字节。已用为 MemTotal 减 MemAvailable | — |
| 磁盘 | `resources.diskUsedBytes` / `resources.diskBytes`，级末记录目录所在文件系统总块减空闲块的字节数 / 总字节数 | — |
| 本级错误 | `error`，如有则照录错误类别 | — |

本级通过需要 `running`、`peakTasks`、`completedTasks` 和 `onlineDocuments` 全部等于 `target`，无本级错误且清理成功。内存和磁盘取样值不能代表峰值。记录目录与 Docker 数据目录不在同一文件系统时，另附 Docker 数据盘监测结果。在线协作数不证明浏览器已打开或 Office 活动始终未中断。

| 整次测量 | 顶层 JSON 字段 | 实测 |
|---|---|---|
| 首次出现满员的级别 | `firstFull`，未观察到时为 null | — |
| 脚本建议同时运行上限 | `recommendedLimit`，最高完整通过且已清理的实测级别，无通过级别时为 null | — |

## 5. 单实例崩溃演练表

字段相对 `crash`。脚本先完成三人测量并关闭文档，再对首名员工的原容器发送一次 KILL。核对原员工与原回合，不重新写入文件或补发模型任务。

| 指标 | JSON 字段与判读 | 实测 |
|---|---|---|
| 容器状态变化 | `dockerBefore` → `dockerAfter`，须确认 running → exited | — |
| 故障后平台状态 | `platformAfter`，平台索引可能仍显示 running，单独记录 | — |
| 另两人继续服务 | `peers[0]`、`peers[1]`，按登记顺序，各自经网关读取原 Session 均须为 true | — |
| 管理员单实例重启和就绪 | `restart` 为重启回执状态，starting 或 running 后还须 `ready` 为 true，确认新容器归属和运行状态 | — |
| 原文件、原 Session | `fileRestored`、`sessionRestored`，同一路径字节和原请求的已完成回合均须恢复 | — |

## 6. 准入与资源加压表

每种模式分别填写。字段相对 `admission`，唯 `firstFull` 在顶层。两种模式都只启动实例、核实服务，不发送模型任务。

| 指标 | JSON 字段与口径 | 实测 |
|---|---|---|
| 模式及限额 | `mode`，`originalLimit`、`limit`、`appliedLimit` 分别为原值、请求值和确认生效值，单位为实例数 | — |
| 启动结果 | `attempt` 为最后尝试的启动序号，从 1 开始。`status` 为该次核实的员工状态，`httpStatus` 为取得的非成功 HTTP 状态码。满员核实后抄顶层 `firstFull` | — |
| 员工提示及来源 | `message`、`messageSource`。wait-bundle 表示按接口状态核对了部署等待页文案，未执行浏览器渲染检查 | — |
| 原实例继续服务 | `incumbents[]`，按启动顺序逐项记录，须确认原容器仍在运行且各自的网关 Session 列表请求成功 | — |
| 保活 | `keepalive.rounds` 为后台检查轮次，`keepalive.failedIndex` 为可定位的失败员工下标，从 0 开始 | — |
| 演练结果 | `outcome`，照录 full、startup-failed 或 incomplete | — |

共享模式应为第三人收到 `full` 和「当前使用人数已满，请稍后再试」，前两人继续服务。专用目标机遇到 `full` 只证明达到了准入上限。`startup-failed` 表示上限内发生了启动错误且原员工仍可用。`incomplete` 表示证据不全或结果异常。上述结果、HTTP 错误和超时均不能单独证明宿主资源耗尽。

现场补充故障时间、同一时间段的 CPU、内存、磁盘、系统或 Docker 事件和其他实例影响 —。记录宿主监控来源、因果判断及未确认因素 —。

## 7. 每次运行与补清理记录

每条命令单独填一行，包括失败和补清理。运行标识及退出码来自现场，其余字段取该次结果的顶层 JSON。

| 模式、时间、记录文件名 | 退出码 | `complete` / `reason` | `cleanup.removed` | `cleanup.pending[]` 的 `index` / `reason` | `cleanup.limitRestored` |
|---|---|---|---|---|---|
| — | — | — | — | — | — |

`removed` 为记录中累计确认已清理的员工数。脚本复核身份、禁用并确认实例停止后，经平台删除账号，核实容器、卷和网络均已移除。未结清项的下标从 0 开始。`limitRestored` 表示无需恢复或已恢复本次修改。要求退出码 0、`complete` 为 true、无未结清项且上限已恢复。退出非零、无 JSON 或中断时保留已有证据，停止后续测试。核对实际运行配置与第 2 节原值。

若已建档但清理未完成，确认原进程已退出，在原部署、原平台容器和同一私有目录下按**该次原文件名**补清理。以下仅以逐级测量为例。

```sh
run_capacity cleanup /records/levels.json
```

归属不明、登记缺少用户 ID、平台容器已更换或限额与记录冲突时，保留记录和相关资源，交管理员核查。禁止改写记录、按前缀删除或覆盖他人的配置。补清理成功不能改写原测试结论。

## 8. 项目方建议与验收结论

项目方建议同时运行上限 — 个实例，依据的目标机测量批次 —，资源余量、响应要求和风险说明 —。以完整通过的实测级别为依据，证据不足时填“待复测”，不向未测人数外推。

| 验收项 | 需核对的证据 | 结论（通过／不通过／待复测） | 证据位置、未覆盖内容及后续安排 |
|---|---|---|---|
| 12 | 第 5 节的文件和 Session 恢复，第 6 节的异常与共享资源风险。另附验证 Office 正常活动连续性的独立证据 | — | — |
| 14 | 第 4 节的目标服务器并发容量及本节建议。另附离线安装、实例重建、插件启用、字体和备份恢复证据 | — | — |

报告仅附脱敏结果和必要证据位置。不附管理员凭据、签名材料、账户清单、会话标识、对话内容或含敏感信息的日志。

## 9. giap-vps 小规模实测样例

本节仅示范如何填写验证机结果。项目方在目标机实测后填写第 1 至 8 节。此次最高测到 **3 人同时运行**，3 个任务实际重叠且均完成，3 个 DOCX 协作会话同时在线。更高人数未测。

- 取样运行 `o845a`，2026-12-26 11:09:59 至 11:35:02 UTC，含构建和离线验证。单包车道显式选择了 `--capacity`，三次容量命令均通过已加载的平台镜像运行。
- 取样提交 `23195fdda7adbe7ca74466a7e52ef7b671e4fe61`。离线包 `manifest.sha256` 文件的 SHA-256 为 `eed82c27fdebc81d09220655d8dd92c613eb57e1544642e86b9333e01c5e4a71`，本机与远端一致。
- 验证机为 Linux x86_64，AMD EPYC 7K83，4 个可用逻辑核，Docker Engine 29.1.3，Compose `2.40.3+ds1-0ubuntu1~24.04.1`。环境信息于运行结束后 11:35:17 UTC 采集。

### 9.1 逐级测量与崩溃前测量

四行的生效上限均为同时运行 60 个实例、每实例 2 核和 4096 MiB 内存。宿主内存总量为 7993516032 字节，记录目录所在文件系统总容量为 63290032128 字节。CPU 为本级平均忙碌百分比，内存和磁盘为级末已用字节数。

| 模式 | 人数 | 运行 | 满员拒绝 | 就绪最小 / 中位 / 最大（ms） | 并发任务 | 已完成 | 在线文档 | CPU | 内存已用 | 磁盘已用 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| levels | 1 | 1 | 0 | 23198 / 23198 / 23198 | 1 | 1 | 1 | 40.77% | 4429459456 | 45529948160 |
| levels | 2 | 2 | 0 | 25173 / 25210.5 / 25248 | 2 | 2 | 2 | 55.69% | 5455159296 | 45838319616 |
| levels | 3 | 3 | 0 | 21915 / 22057 / 22060 | 3 | 3 | 3 | 73.88% | 6069456896 | 46147018752 |
| crash | 3 | 3 | 0 | 24337 / 24337 / 24375 | 3 | 3 | 3 | 71.79% | 5799624704 | 46149500928 |

逐级测量和崩溃演练均未触及满员，`firstFull` 为 `null`。两次的 `recommendedLimit` 均为 3，表示本次完整通过的最高实测级别。两次真实模型配置的生效时间分别为 100407 ms 和 46718 ms。

### 9.2 故障与准入

- **单实例崩溃**。Docker 观察到原容器由 `running` 转为 `exited`，此时员工接口仍返回 `running`。另外两人读取各自原 Session 均成功。管理员单实例重启回执为 `starting`，随后确认新容器就绪，原文件字节和原 Session 已完成回合均恢复。
- **共享准入**。原上限 60，临时请求值和生效值均为 2。第 3 人首次被拒，`attempt` 与 `firstFull` 均为 3，`status` 和 `outcome` 均为 `full`，`httpStatus` 为 `null`。按 `wait-bundle` 核对的提示为「当前使用人数已满，请稍后再试」。两名原员工服务复核均成功。后台保活 1 轮，`failedIndex` 为 `null`。本次未启用真实模型配置，`recommendedLimit` 为 `null`。

### 9.3 清理复核

三次命令均完成，`complete` 为 `true`，`cleanup.pending` 为空。下表将脚本的清理数与独立复查确认已不存在的各类资源数量分列。

| 模式 | 脚本清理人数 | 账号 | 容器 | 卷 | 网络 | 复核后运行上限 |
|---|---:|---:|---:|---:|---:|---:|
| levels | 6 | 6 | 6 | 12 | 6 | 60 |
| crash | 3 | 3 | 3 | 6 | 3 | 60 |
| shared | 3 | 3 | 3 | 6 | 3 | 60 |

容量用例 1 项、离线安装用例 6 项通过，离线步骤退出码为 0。单包运行未选择双包升级演练，2 项跳过。宿主围栏登记的 14 个目标均已退场，车道判定 `PASS`。
