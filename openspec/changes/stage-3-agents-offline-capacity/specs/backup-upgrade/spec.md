## Purpose

为单机部署提供先停机的整系统备份与恢复、先备份再升级、以旧镜像加升级前备份回滚的脚本和演练，使平台数据、员工文件和 Session 在升级失败时可以完整找回。

## ADDED Requirements

### Requirement: 备份前的忙碌检查

平台 CLI SHALL 提供 `busy` 子命令，在平台容器内运行：对每个运行中实例，用空闲判定的同一 Session 列表判据判断是否有运行中的 Agent 回合，并判断是否有打开的 Office 编辑器（自带 Document Server 时按 design 决定 14 的判据；该实例使用外部 Document Server 时编辑器状态为未知；Document Server 未配置时视为没有编辑器）。任一实例忙碌、或其状态无法确认时，`busy` SHALL 列出受影响员工的邮箱和原因（回合运行中、编辑器打开、状态未知）并以非零状态退出；全部空闲时以 0 退出。平台没有运行时 SHALL 以「无法确认」非零退出。输出 SHALL NOT 含 cookie、令牌、文件或对话内容。

#### Scenario: 有运行中的回合

- **WHEN** 一个员工的 Agent 回合正在运行时执行 `busy`
- **THEN** 输出列出该员工的邮箱和「回合运行中」，以非零状态退出

#### Scenario: 有打开的编辑器

- **WHEN** 一个员工打开了一个 DOCX 编辑器、没有运行中的回合时执行 `busy`
- **THEN** 输出列出该员工的邮箱和「编辑器打开」，以非零状态退出

#### Scenario: 使用外部 Document Server

- **WHEN** 一个运行中实例以外部 Document Server 启动，没有运行中的回合
- **THEN** 输出列出该员工和「状态未知」，以非零状态退出；备份需要 `--force` 才会继续

#### Scenario: 状态未知

- **WHEN** 某个运行中实例的 Session 列表请求失败
- **THEN** 输出列出该员工和「状态未知」，以非零状态退出

### Requirement: 先停机的整系统备份

`deploy/backup.sh <目标目录>` SHALL 在部署目录里运行，在停止任何东西之前先执行 `busy`；正在运行的平台 CLI 帮助里没有 `busy`（平台早于忙碌检查，例如阶段 2）时，结果 SHALL 记为「忙碌状态未知（平台早于忙碌检查）」。结果为忙碌或未知时，SHALL 列出受影响员工并以非零状态退出，不停止、不写入任何东西；带 `--force` 时继续执行，并把检查结果（用户标识和原因）写进说明文件的 `interrupted` 并打印。随后依次停止平台、全部员工实例容器和 Document Server；归档平台数据目录（SQLite 及其 WAL 文件）、受管配置目录、每个 `dsh-team-home-*` 和 `dsh-team-work-*` 卷（连同卷名和 `dsh-team.user` 标签）、Document Server 容器的每个数据卷（按挂载路径分别归档，含 forgotten 副本）；按路径复制 `.env`（权限 0600）和部署目录的 `deploy/`；写出列出每个归档 sha256 的清单，以及记录备份时间、正在运行的平台、用户和 Document Server 镜像的标签与镜像 ID、卷名与标签、Document Server 挂载路径和 `interrupted` 的说明文件。脚本 SHALL NOT 打印 `.env` 或任何密钥。归档完成后 SHALL 重新启动 compose 服务；员工实例保持停止，按需启动。目标目录 SHALL 为 0700。脚本 SHALL 只依赖 POSIX sh、Docker 和 coreutils，只操作 `dsh-team` 前缀的资源和本部署的 compose 服务。

#### Scenario: 备份一套空闲的部署

- **WHEN** 有两个员工各自运行实例、各有文件和 Session、都没有运行中的回合和打开的编辑器时执行备份
- **THEN** 备份期间平台和两个实例都已停止；备份目录里有平台数据、受管配置、四个员工卷和 Document Server 数据卷的归档，清单逐项校验通过；脚本输出里没有 `.env` 中任何值
- **AND** 备份结束后平台健康检查正常，两个实例为停止，员工登录后可以显式启动

#### Scenario: 有员工在执行任务

- **WHEN** 一个员工的实例正在执行 Agent 任务时执行备份
- **THEN** 脚本列出该员工并以非零状态退出；平台、实例和 Document Server 都没有被停止，目标目录里没有归档

#### Scenario: 有员工打开了 Office 编辑器

- **WHEN** 一个员工打开了一个 DOCX 编辑器时执行备份
- **THEN** 脚本列出该员工并以非零状态退出，什么都没有被停止或写入

#### Scenario: 强制备份

- **WHEN** 上一场景里以 `--force` 执行备份
- **THEN** 备份完成，说明文件的 `interrupted` 列出该员工的用户标识和「编辑器打开」，脚本输出同样列出

#### Scenario: 平台早于忙碌检查

- **WHEN** 正在运行的平台没有 `busy` 子命令时不带 `--force` 执行备份
- **THEN** 脚本输出「忙碌状态未知（平台早于忙碌检查）」并以非零状态退出，什么都没有被停止或写入；运营方确认没有员工在工作后带 `--force` 重跑，备份完成，`interrupted` 记录这一原因

#### Scenario: 停止失败

- **WHEN** 某个员工实例容器无法停止
- **THEN** 脚本以非零状态失败、不写出任何归档，并重新启动已停止的服务

### Requirement: 整系统恢复

`deploy/restore.sh <备份目录> --confirm` SHALL 在部署目录里运行，并在任何写入之前完成全部检查：备份清单中的每个摘要都一致；说明文件记录的每个镜像 ID 都在主机上；主机上没有清单之外的 `dsh-team-home-*` 或 `dsh-team-work-*` 卷。任一检查不通过时 SHALL 列出原因（不一致的归档、缺失的镜像、多出的卷名）并整体拒绝，不做任何写入。检查通过后 SHALL 停止全部服务、删除已停止的员工实例容器（数据在卷里），按记录的名称和 `dsh-team.user` 标签创建或清空员工卷并写回，写回平台数据目录、受管配置目录、`.env` 和 `deploy/`；Document Server SHALL 先由 `compose up --no-start` 创建或保留容器，再按记录的挂载路径写入它当前的数据卷；然后逐卷核对恢复后的内容与备份时一致，再启动服务并确认平台健康检查正常。只支持整系统恢复。

#### Scenario: 恢复后数据一致

- **WHEN** 备份之后员工改动了文件并新增了一轮对话，然后执行恢复
- **THEN** 员工的文件和 Session 回到备份时的状态，账号、管理员设置和审计与备份时一致，平台健康检查正常；员工启动实例时卷的 `dsh-team.user` 标签校验通过

#### Scenario: 归档损坏

- **WHEN** 备份里一个员工卷归档被改动后执行恢复
- **THEN** 脚本整体拒绝并指出该归档，任何卷、数据目录和服务都没有被改动

#### Scenario: 记录的镜像不在主机上

- **WHEN** 备份记录的用户镜像 ID 在主机上不存在时执行恢复
- **THEN** 脚本整体拒绝并指出缺失的镜像，什么都没有被改动

#### Scenario: 备份之后注册的员工

- **WHEN** 备份之后有新员工注册并启动过实例，再执行恢复
- **THEN** 脚本列出该员工的卷名并拒绝恢复，现有数据不变

#### Scenario: 在新主机上恢复

- **WHEN** 在一台新主机上先用与备份同版本的离线包执行 `deploy/install.sh`，再对备份目录执行恢复
- **THEN** 员工卷带着原名称和标签被创建并写回，Document Server 的新容器得到备份时的数据（含 forgotten 副本），员工登录后看到备份时的文件和 Session

### Requirement: 先备份再升级

`deploy/upgrade.sh <部署目录>` SHALL 在新离线包的目录里运行，依次：导入本包（含校验）；按「先停机的整系统备份」执行一次备份（同样的忙碌检查，`--force` 透传）；按包内清单把 `deploy/`、`assets/fonts/`、`scripts/capacity.mjs`、`docs/` 和 `.env.example` 复制进部署目录（先写临时名再改名）；在 `.env` 写入 `PLATFORM_IMAGE`（缺失时新增）并把 `PLATFORM_USER_IMAGE` 换成本包的标签；启动服务；确认平台健康检查正常。部署目录没有 compose 文件或 `.env` 时 SHALL 在改动前拒绝。任何一步失败 SHALL 停止后续步骤，以非零状态退出并给出这次备份的位置。

#### Scenario: 正常升级

- **WHEN** 对运行中的部署用新的离线包执行升级
- **THEN** 升级前有一份完整备份，升级后运行的镜像 ID 与新包一致，部署目录里的 compose 和脚本与新包一致，员工下次启动实例时完成预装包同步，文件和 Session 保留

#### Scenario: 从阶段 2 的检出部署首次升级

- **WHEN** 部署目录是阶段 2 的仓库检出（compose 写死 `dsh-team-platform:local`，`.env` 没有 `PLATFORM_IMAGE`），在阶段 3 离线包目录里对它执行升级，先不带 `--force`，运营方确认无人工作后再带 `--force`
- **THEN** 第一次在导入之后、备份之前以「忙碌状态未知（平台早于忙碌检查）」非零退出，运行中的部署和部署目录的文件都没有改动；第二次完成升级，升级前备份的 `interrupted` 记录这一原因，备份记录了 `dsh-team-platform:local` 及其镜像 ID；升级后部署目录的 compose 取自新包，`.env` 新增了 `PLATFORM_IMAGE`，平台和 `documentserver-net` 以新包的平台镜像运行，`dsh-team-platform:local` 仍在主机上

#### Scenario: 有员工在执行任务时升级

- **WHEN** 一个员工的 Agent 回合正在运行时不带 `--force` 执行升级
- **THEN** 升级在备份的忙碌检查处停止并列出该员工，镜像已导入但运行中的部署和部署目录的文件都没有改动

#### Scenario: 导入失败

- **WHEN** 新包校验不通过
- **THEN** 升级在备份之前停止，正在运行的部署不受影响

### Requirement: 回滚

`deploy/rollback.sh <备份目录>` SHALL 在备份记录的旧镜像不在主机上时于改动任何东西之前失败；否则执行整系统恢复，并在最后换回备份里的 `deploy/` 和 `.env`（先写临时名再改名），使 compose 回到升级前的版本。部署文档 SHALL 写明数据库迁移只前进，回滚必须恢复升级前的备份，只换镜像标签不是回滚。

#### Scenario: 升级后回滚

- **WHEN** 升级到新包后执行回滚到升级前的备份
- **THEN** 运行的镜像 ID 与升级前一致，数据库、员工卷、设置和部署目录的 compose 回到升级前，平台健康检查正常

#### Scenario: 回滚到阶段 2

- **WHEN** 从阶段 2 检出部署升级后，回滚到那次升级前的备份
- **THEN** compose 回到写死 `dsh-team-platform:local` 的版本，平台以该镜像运行，数据回到升级前

### Requirement: 备份与恢复的真实往返

备份与恢复 SHALL 有两条真实往返用例，结束后都清理全部自有资源：

- `pnpm test:deploy`（giap-vps，Document Server 为替身）：备份一套有两个员工数据的部署，改动后恢复并核对；有运行中回合时备份零改动拒绝、`--force` 记录中断；以注入的方式让一个实例容器的停止失败（其余 Docker 调用为真实调用），备份非零退出、没有归档、已停止的服务被重新启动。
- 本机 `pnpm test:stack`（真实 Document Server）：制造一个 forgotten 副本后备份、移除该副本、恢复，副本回到原样；员工打开 DOCX 编辑器时备份零改动拒绝。

#### Scenario: 往返通过

- **WHEN** 分别在 giap-vps 和开发机上运行这两条用例
- **THEN** 恢复后的数据核对通过，忙碌拒绝、强制备份和停止失败路径都符合上述规定，自有资源清理完成

### Requirement: 升级与回滚的演练

受信车道 SHALL 以受信步骤运行一个演练，使用在本机打好并带哈希上传的新旧两个离线包：从阶段 2 检出方式的部署升级到新包；从旧包部署升级到新包、回滚、再恢复；在一个新的部署目录里先安装同版本包再恢复；每一步核对数据与预期一致，并覆盖恢复拒绝损坏归档。演练结束后清理全部自有资源。

#### Scenario: 演练通过

- **WHEN** 受信父会话在 giap-vps 上运行该演练
- **THEN** 每一步的数据核对通过，损坏归档的恢复被拒绝且数据不变，自有资源清理完成
