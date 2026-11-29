## ADDED Requirements

### Requirement: Agent 生成 XLSX 和 PPTX 所需的运行环境

用户镜像 MUST 预装 openpyxl、pandas（含 numpy）和 python-pptx，使办公 Agent 不联网也能用系统 Python 生成、读取和分析 XLSX、PPTX。Debian bookworm 有对应包的库 MUST 用 Debian 包安装；没有的 MUST 在构建期用哈希钉定的 wheel 安装，且不解析其他依赖。运行时 MUST NOT 安装任何 Python 包；构建完成的镜像里 MUST NOT 留有 pip。任一库无法以 `/usr/bin/python3 -I` 导入或版本不符时，构建 MUST 失败。

#### Scenario: 断网生成 XLSX

- **WHEN** 在实际网络模式为 `none` 的非 root 容器里，用 `/usr/bin/python3` 和 openpyxl 写一个含中文单元格和一张柱状图的工作簿
- **THEN** 文件能被 openpyxl 重新打开，单元格值与写入值一致，压缩包里有被工作表引用的图表部件

#### Scenario: 断网用 pandas 合并表格

- **WHEN** 在同样的容器里用 `/usr/bin/python3 -I` 导入 pandas，读两个 XLSX、按部门合并后写回新 XLSX
- **THEN** 导入成功且 pandas、numpy 版本等于构建期门禁记录的版本，合并结果的行数等于两表之和

#### Scenario: 断网生成 PPTX

- **WHEN** 在同样的容器里用 python-pptx 写一个三页、每页带中文标题的演示文稿
- **THEN** 文件能被 python-pptx 重新打开，页数为 3，每页标题与写入值一致

#### Scenario: 运行时没有安装入口

- **WHEN** 在镜像里查找 `pip`、`pip3` 和 `python3 -m pip`
- **THEN** 都不可用

#### Scenario: 钉定的 wheel 被篡改

- **WHEN** 构建时下载到的 wheel 与要求文件中的 sha256 不一致
- **THEN** 构建以非零状态失败

### Requirement: 随镜像交付 Agent 清单

用户镜像 MUST 把办公 Agent 清单与办公 Agent bundle 一起放进只读的 canonical 目录 `/opt/dsh-team/office-agents/`，bundle 的 `skills/` 目录 MUST 整体复制（每个 Agent 的子目录和共享子目录，文件 0444、目录 0555，root 所有），新增 Skill 不需要改镜像构建；清单列出的 Agent 标识 MUST 与 bundle 里的预设标识完全一致，否则构建失败。平台镜像 MUST 随附同一份清单，供后台 Agent 目录读取。

#### Scenario: 镜像内清单与预设一致

- **WHEN** 在构建好的用户镜像里读取 `/opt/dsh-team/office-agents/agents.json` 和该 bundle 的预设
- **THEN** 两者的 Agent 标识集合相同，文件为 root 所有、只读

#### Scenario: 镜像内 Skill 目录与仓库一致

- **WHEN** 比较构建好的用户镜像里 `/opt/dsh-team/office-agents/skills/` 与仓库 `plugins/office-agents/skills/`
- **THEN** 文件集合和每个文件的 sha256 相同，文件为 0444、目录为 0555，均为 root 所有

#### Scenario: 平台镜像带同一份清单

- **WHEN** 比较平台镜像和用户镜像里的 Agent 清单
- **THEN** 两者字节相同

### Requirement: 预装包版本变化显式可见

仓库 MUST 有一份预装包版本清单，逐个列出插件目录里每个预装包的版本；一个测试 MUST 把它与各仓库插件的 `package.json` 和镜像构建里第三方包的钉定版本逐一比对，任何一处不一致都失败。在每个现有员工卷都有平台同步记录之前，预装包版本 MUST 保持不变；文档 MUST 写明这条约束和原因。

#### Scenario: 改了一个预装包的版本

- **WHEN** 一个改动把 `plugins/office-agents/package.json` 的版本从 0.3.0 改为 0.4.0，而版本清单没变
- **THEN** 测试失败并指出 `office-agents` 的版本与清单不一致

#### Scenario: 版本与清单一致

- **WHEN** 各预装包的版本都与清单相同
- **THEN** 测试通过
