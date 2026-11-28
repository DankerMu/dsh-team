## REMOVED Requirements

### Requirement: 升级说明写明 profile 加载的预装插件变化需重置配置

**Reason**: 平台在实例启动前自动同步预装包，员工不再需要逐人「重置配置」才能拿到预装插件的更新。

**Migration**: 由本 change 新增的「升级说明写明预装插件在启动前自动同步」取代；「重置配置」仍可用于员工自管而被跳过的包和无法识别的 profile。

## ADDED Requirements

### Requirement: 升级说明写明预装插件在启动前自动同步

部署文档的升级说明 SHALL 写明：换用新的用户镜像后，每个员工下次启动实例时，平台自动把与镜像种子不同的预装包换成新副本并写审计；员工自己升级或改过的包被跳过并写审计，管理员可对该员工执行「重置配置」获得镜像副本（代价：实例停止、员工自装插件被移除、需重新启动）；profile 结构无法识别时实例启动失败并在实例页提示重置。文档 SHALL 写明没有同步记录的老卷只在预装包版本号未变时同步，以及维护者因此不得随意改动预装包的版本号。员工指南 SHALL 删去「Office 行为以新账号或已重置配置为前提」的说法。

#### Scenario: 管理员升级只改插件补丁的镜像

- **WHEN** 管理员换用只改变 `dsh-sidebar-onlyoffice` 构建期补丁的用户镜像
- **THEN** 部署文档告诉管理员员工下次启动实例时自动获得新补丁，审计里会出现 `instance.profile-synced`，无需逐人重置

#### Scenario: 员工自管的包被跳过

- **WHEN** 管理员在审计里看到某员工的某个包为 `skipped`
- **THEN** 部署文档说明原因是员工自己改过该包，以及用「重置配置」恢复镜像副本的步骤和代价

### Requirement: compose 的平台镜像由配置指定

compose 文件中平台和 `documentserver-net` 两个服务的镜像 SHALL 取自 `.env` 中必填的 `PLATFORM_IMAGE`，不再写死标签；`.env.example` SHALL 列出该项，配置清单核对 SHALL 覆盖它。缺少该项时 `compose up` SHALL 在启动任何容器之前失败并指出变量名。部署文档 SHALL 把这一项列为破坏性部署变更：已有部署升级前必须在 `.env` 加 `PLATFORM_IMAGE`，各离线包的镜像以版本标签区分，回滚靠把它换回旧标签。

#### Scenario: 换用另一版本的平台镜像

- **WHEN** 主机上有 `dsh-team-platform:aaaaaaaaaaaa` 和 `dsh-team-platform:bbbbbbbbbbbb` 两个镜像，`.env` 的 `PLATFORM_IMAGE` 从前者改为后者后执行启动命令
- **THEN** 平台和 `documentserver-net` 两个容器都以后者运行，前者仍保留在主机上可供回滚

#### Scenario: 缺少平台镜像配置

- **WHEN** `.env` 中没有 `PLATFORM_IMAGE`
- **THEN** 启动命令以非零状态失败并指出 `PLATFORM_IMAGE`，没有容器被创建

### Requirement: compose 不拉取镜像

交付的 compose 文件中每个服务 SHALL 设 `pull_policy: never`；本地没有所需镜像时 `compose up` SHALL 失败，而不是访问镜像仓库。

#### Scenario: 缺少镜像时启动

- **WHEN** 在没有导入 Document Server 镜像的主机上执行文档中的启动命令
- **THEN** 命令以非零状态失败并指出缺少的镜像，主机上没有发生镜像拉取
