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

compose 文件中平台和 `documentserver-net` 两个服务的镜像 SHALL 取自 `.env` 中必填的 `PLATFORM_IMAGE`，不再写死标签；`.env.example` SHALL 列出该项，配置清单核对 SHALL 覆盖它。缺少该项时 `compose up` SHALL 在启动任何容器之前失败并指出变量名。该项只由 compose 插值，平台不读取（见「配置项明确且缺失时启动失败」）。部署文档 SHALL 把这一项列为破坏性部署变更：已有部署（包括阶段 2 的检出目录）由升级脚本在 `.env` 写入 `PLATFORM_IMAGE`，手工启动前必须自己加上；各离线包的镜像以版本标签区分，回滚靠恢复升级前的备份并换回旧标签。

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

#### Scenario: 部署车道在启动前准备镜像

- **WHEN** `pnpm test:deploy` 或本机 `pnpm test:stack` 经共享的 compose 夹具启动全套
- **THEN** 夹具设置了 `PLATFORM_IMAGE`，并在 `compose up` 之前确认 Document Server 镜像已在本地；两条车道照常通过，没有镜像拉取

## MODIFIED Requirements

### Requirement: 配置项明确且缺失时启动失败

部署所需的配置项 MUST 全部列在示例文件里。必填项缺失或取值不合法时，平台 MUST 在启动时报错退出，并指出是哪一项。

自带 Document Server 有两项输入：`DOCUMENT_SERVER_CONTAINER_NAME`（容器名）和 `DOCUMENT_SERVER_JWT_SECRET`（JWT 密钥），两项都以有效赋值列在示例文件里：容器名取 compose 字面量 `dsh-team-documentserver`，JWT 为空值，示例不放任何密钥或占位密钥。自带 Document Server 没有地址输入，地址由每个实例的固定布局决定。这两项由平台读取，JWT 同时被 compose 插值，是平台和 compose 共用的一类配置。

`PLATFORM_IMAGE` 是 `PLATFORM_*` 中唯一只由 compose 插值、平台不读取的项（compose 的平台镜像，见「compose 的平台镜像由配置指定」）；它与 `DOCUMENT_SERVER_JWT_SECRET` 一样作为共用例外列出，配置清单核对把它计为已被消费。

交付的 compose MUST 与 `PLATFORM_CONTAINER_NAME` 相同处理容器名：把 Document Server 的容器名固定写为字面量 `dsh-team-documentserver`，并以同一字面量作为 `DOCUMENT_SERVER_CONTAINER_NAME` 传给平台，不从 `.env` 插值。JWT MUST 只来自 `.env` 中的同一个 `DOCUMENT_SERVER_JWT_SECRET`，以 `${DOCUMENT_SERVER_JWT_SECRET:?…}` 必填插值同时传给 Document Server 和平台，不得在两处分别填写。因此 compose 部署 MUST 设置该 JWT：未设置或为空时，compose 在创建任何容器前失败并指出该变量。

平台自身对这两项采用三态校验，不为容器名提供默认值：两项都不存在时平台照常启动，自带 Document Server 视为未配置、Office 不可用；任一项显式为空，或只存在其中一项时，平台 MUST 在监听前失败并指出该配置项，不回显取值。「两项都不填则 Office 不可用」只适用于不经交付 compose 的开发、测试入口。照原样复制示例文件的本地运行带有容器名和空 JWT，属于显式为空，平台 MUST 在监听前失败并指出 `DOCUMENT_SERVER_JWT_SECRET`；本地运行要么删去这两行，要么两项都填非空值。

#### Scenario: 缺少对外地址

- **WHEN** 未设置平台对外地址就启动平台
- **THEN** 平台退出，错误信息指出缺少该配置项

#### Scenario: 示例文件与实际一致

- **WHEN** 对照平台读取的 `PLATFORM_*` 和 `DOCUMENT_SERVER_*`、Compose 插值的 `DEPLOY_*`、`PLATFORM_IMAGE` 和 `DOCUMENT_SERVER_JWT_SECRET` 与单一示例文件中各自对应的变量名
- **THEN** 每组变量名完全对应，示例没有未被消费的配置项、读取方没有未列出的配置项，且示例文件没有任何真实密钥；`DOCUMENT_SERVER_JWT_SECRET` 在示例中为空值

#### Scenario: Document Server 配置单一来源

- **WHEN** `.env` 里填写了 `DOCUMENT_SERVER_JWT_SECRET` 并用交付的 compose 启动全套
- **THEN** Document Server 使用的 JWT 密钥与平台下发给实例的相同，平台收到的容器名是 compose 中的字面量 `dsh-team-documentserver`，平台接入的正是该容器

#### Scenario: compose 部署未设置 JWT

- **WHEN** `.env` 中没有 `DOCUMENT_SERVER_JWT_SECRET` 或其值为空，用交付的 compose 执行启动命令
- **THEN** compose 在创建任何容器前失败，错误信息指出该变量；平台和 Document Server 都没有启动

#### Scenario: Document Server 配置只给一项

- **WHEN** 不经交付的 compose 启动平台，环境中只存在 Document Server 的容器名或只存在 JWT 密钥，另一项不存在
- **THEN** 平台在监听前退出，错误信息指出缺失的配置项，不回显取值

#### Scenario: Document Server 配置显式为空

- **WHEN** 启动平台时任一项存在且为空字符串，无论另一项是否存在或是否为空
- **THEN** 平台在监听前退出，错误信息指出为空的配置项，不回显取值，不当作未配置

#### Scenario: 开发或测试入口不配置 Document Server

- **WHEN** 不经交付的 compose，两项都不存在就启动平台，例如自己构造环境的测试入口，或删去了这两行的本地 `.env`
- **THEN** 平台照常启动和服务，实例照常就绪，Office 不可用

#### Scenario: 照原样复制示例文件的本地运行

- **WHEN** 把示例文件原样复制为 `.env`，不经交付的 compose 用读取 `.env` 的本地入口启动平台
- **THEN** 平台在监听前退出，错误信息指出 `DOCUMENT_SERVER_JWT_SECRET`，不回显取值，不当作未配置
- **AND** 从该 `.env` 删去两项后平台照常启动、Office 不可用；两项都填非空值时平台照常启动
