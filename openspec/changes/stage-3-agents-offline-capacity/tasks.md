# Tasks

说明：

- `pnpm test:docker`、`pnpm test:deploy`、`pnpm test:model` 只由受信父会话在 giap-vps 上运行（AGENTS.md）；真实模型运行经 `pnpm ci:model` 受信通道（第 6 组）。
- 标「关键路径」的组需要人工白盒审查每一行。
- 标「以 11.1 为前提」的任务：第 11 组探测的结论不支持时，按用户指示回到用户，任务暂停，不改成更弱的做法（`design.md` Open Questions）。
- 每个任务是一个 PR，除非组的契约行写明多个任务必须同一 PR。依赖写明组号，不按位置推断。

## 1. 用户镜像：XLSX、PPTX 和 pandas 运行环境（`images/dsh-user/`，关键路径）

- [ ] 1.1 在 `platform/test/user-image.docker.test.ts` 先写失败用例：`network=none` 的 uid1001 容器里用 `/usr/bin/python3` 写读 XLSX（含图表部件）、用 pandas 合并两个 XLSX、写读三页 PPTX，镜像里找不到 pip；验证：用例在现有镜像上失败
- [ ] 1.2 `images/dsh-user/Dockerfile` 加 `python3-openpyxl`、`python3-lxml`、`python3-pil`、`python3-xlsxwriter`、`python3-pandas`（含 `python3-numpy`）；新增哈希要求文件，构建期以 `pip install --no-deps --require-hashes --break-system-packages` 安装 `python-pptx==1.0.2`、`typing_extensions==4.12.2`，随后卸掉 `python3-pip`；加构建门禁 `/usr/bin/python3 -I -c 'import openpyxl, pptx, pandas, numpy'` 并核对四者版本（pandas 1.5.3、numpy 1.24.2）；验证：giap-vps `pnpm test:docker platform/test/user-image.docker.test.ts` 通过，篡改要求文件中的一个 sha256 后构建失败；镜像 Python 库属共享改动，giap-vps 不带参数的 `pnpm test:model` 通过（`model-budget`）
- [ ] 1.3 更新 `docs/DEPLOY.md` 镜像内容说明、`plugins/office-agents/README.md` 的运行环境段，以及 `platform/test/README.md` 对用户镜像 Docker 用例和证据的说明；验证：`pnpm lint:agents`、`pnpm fmt:check` 通过

Suggested fixture level: expanded - 关键路径，改用户镜像的包来源和构建期依赖获取方式
Minimal mergeable slice: atomic - 测试、Dockerfile 和构建门禁必须同一 PR，否则 1.1 的用例在主干上是红的

Risk packs (1.1–1.2): fixture level expanded（与 issue 建议一致）。selected - Release / packaging（Debian 包加两个按 sha256 钉定的 wheel，`--no-deps --require-hashes`；门禁以精确相等核对 openpyxl 3.0.9、python-pptx 1.0.2、pandas 1.5.3、numpy 1.24.2，期望值与安装钉定是各自独立的字面量，漂移即构建失败，见证据 ④⑤⑥；要求文件经 BuildKit 绑定挂载，由 diff 审查确认不进任何镜像层）、Legacy compatibility（现有 `python3-docx` 离线读写用例不改并保持通过；pip 卸载前后 dpkg 包集合相同，见证据 ⑦）、Auth / permissions（探针在 uid1001、`network=none` 下运行；新增 Python 文件归 root 且 uid1001 不可写；没有可用的 pip，见证据 ②③）、File IO（探针只写 `/data/work` 下自有文件，写后用新句柄重新打开再断言）、Error handling（导入失败或版本不符时门禁非零退出并点名该库及已装版本和期望版本，见证据 ⑤⑥；测试断言读回值而不是退出码）、Documentation（本 PR 只更新 Dockerfile 注释；`docs/DEPLOY.md`、`plugins/office-agents/README.md`、`platform/test/README.md` 归 1.3）；not selected - Public API（不加脚本或命令）、Config（不加环境变量）、Schema、Concurrency、Resource limits（沿用既有容器限额和 600s 构建期限，不测大文件）。
Governing invariant (1.1–1.2): 构建成功的镜像里，`/usr/bin/python3 -I` 能导入四个库且版本与门禁一致，并且没有可用的 pip。
Build shape (1.1–1.2): 现有 apt `RUN` 不改（保留它的缓存层，以及字体用例要求在 Dockerfile 里恰好出现一次的 `fonts-noto-cjk fonts-dejavu-core`，两侧空格都算）。在字体门禁之后另起两个 `RUN`：先装 Debian 运行库；再在同一个 `RUN` 里安装 `python3-pip`、按要求文件安装 wheel、以 `apt-get purge --auto-remove` 并显式设置 `APT::AutoRemove::RecommendsImportant=false`、`APT::AutoRemove::SuggestsImportant=false` 卸掉 pip 及它带入的依赖（默认设置会因其他包的 Recommends 留下 `ca-certificates`、`openssl`），并比较安装 pip 之前与卸载之后的 dpkg 包集合，不同即失败。版本门禁在这两个 `RUN` 之后。运行库依赖的 `python3-pkg-resources` 因此保留，pip 带入的 setuptools、wheel 等不保留。
Sibling surfaces (1.1–1.2): `platform/test/user-image-fixture.ts` 新增一个探针名和脚本（脚本可放进同目录新的 fixture 文件），不改 `runContainer` 的共用 argv（`python3 -c <script> <phase>`）、输出处理和 `buildUserImageExpectingFailure`；探针内部以子进程 `/usr/bin/python3 -I -c` 运行各段。共用 `runUserImage` 的 `docker-version.integration.test.ts`、`office-convert.integration.test.ts` 和共用拒绝助手的 `user-image-rejection.integration.test.ts` 的现有用例不改；VPS 车道的 amd64 构建上下文是 `images/dsh-user`，新文件随之进入上下文，须为其他用户可读。
Must preserve (1.1–1.2): DOCX 的系统 Python 路径不变；最终镜像里没有 Python 开发包、编译工具或 pip 带入的包；已有的文件、用户和入口点不变。
Required evidence (1.1–1.2):

- ① 红：在本机用改动前的 `images/dsh-user/` 构建 linux/amd64 镜像，以 `docker run --rm --platform linux/amd64 --network none --user 1001 <image> python3 -c <新探针脚本> fresh` 运行测试用的同一段脚本。探针把三段各自的错误写进 stdout 的 JSON 并以非零状态退出，三段分别点名 `openpyxl`、`pandas`、`pptx`（`ModuleNotFoundError`）。对应 1.1「用例在现有镜像上失败」：Docker 用例在本机会因平台检查而拒绝，它在真机上经 `runContainer` 对非零退出抛出含 stdout 的错误，这一路径由集成测试用假 Docker 命令证明。
- ② 绿：`runContainer` 经 `docker container inspect` 读回 `NetworkMode=none`、用户 `dsh`，探针读回有效 uid 1001。XLSX 的中文单元格值一致，图表部件 `xl/charts/chart*.xml` 在压缩包里且经工作表 drawing 的关系被引用；pandas 段在 `/usr/bin/python3 -I` 下读回 pandas `1.5.3`、numpy `1.24.2`，读两个 XLSX、按部门合并、写新 XLSX，重新打开后行数等于两表之和且各行值一致；PPTX 重新打开后为 3 页，每页中文标题一致。
- ③ 没有安装入口、不可写：uid1001 下找不到 `pip`、`pip3`，`/usr/bin/python3 -m pip` 以缺少模块失败（旧镜像也没有 pip，这是回归保护，不是红证据）；读回 `pptx` 包内文件、`typing_extensions.py` 及其父目录的 uid、gid、mode，均归 root 且 uid1001 不可写，uid1001 写入、新建和改名都失败。
- ④ 篡改哈希：拒绝用例只把要求文件里 `python-pptx` 的 sha256 改掉一位，构建以状态 1 退出，stderr 含 pip 的 `THESE PACKAGES DO NOT MATCH THE HASHES FROM THE REQUIREMENTS FILE`。
- ⑤ 版本不符：拒绝用例只改门禁里 pandas 的期望版本，构建以状态 1 退出，stderr 含门禁在运行时拼出的完整消息 `pandas version mismatch: installed=1.5.3 expected=<改后的值>`。
- ⑥ 导入失败：拒绝用例从要求文件删掉 `python-pptx` 条目，构建以状态 1 退出，stderr 含 Python 的完整消息 `ModuleNotFoundError: No module named 'pptx'`。⑤⑥ 的完整期望字符串不得以字面形式出现在 Dockerfile（含注释）里：BuildKit 会把 `RUN` 命令和 Dockerfile 片段写到 stderr，而拒绝助手只检查状态 1 和 `stderr.includes`。
- ⑦ 包集合：安装 pip 之前与卸载之后的 dpkg 包集合相同，由构建门禁保证，成功的构建即为证据。
- ⑧ 集成测试：`pnpm test:integration platform/test/docker-version.integration.test.ts platform/test/office-convert.integration.test.ts platform/test/user-image-rejection.integration.test.ts` 通过，现有用例不改。
- ⑨ giap-vps：`pnpm test:docker platform/test/user-image.docker.test.ts` 和不带参数的 `pnpm test:model` 通过。运行前只读确认 `dsh-team-docker0-egress.service` 生效；下载失败或 600s 超时记为环境失败，不作为拒绝证据。

Non-goals (1.1–1.2): 1.3 的文档、任何 Agent 预设或 Skill、平台代码、出网配置和构建期限。
Review focus (1.1–1.2): pip 卸载后四个库仍可导入；哈希钉定没有被其他下载来源绕过；图表检查读的是压缩包里的部件和引用关系，不是 openpyxl 读回的结果；三个拒绝用例各自因预期原因失败，而不是因网络失败。

## 2. Agent 清单（`plugins/office-agents/`）

- [ ] 2.1 先写 `plugins/office-agents/agents.test.js`：对每个 Agent 重算 `digest`（`cordis.patch.yml` 里该预设整行，加清单 `skillDirs` 所列 Skill 目录下的全部文件），核对预设行的 `customSkillDirs` 恰为这些目录、清单 id 集合与预设集合相同、只有 `office-general` 不可停用；验证：清单缺失时测试失败
- [ ] 2.2 新增 `plugins/office-agents/agents.json`，先只列 `office-general`、`office-writer`（版本 1.0.0，`skillDirs` 为当前挂载的整个 `skills/`，`digest` 为当前内容）（观察器版本来源移到 4.2，用户决定 2026-12-03：清单要到 4.2 才进镜像，观察器在容器里读不到）；验证：2.1 通过
- [ ] 2.3 README 写明清单字段、摘要范围、版本规则，以及「在每个现有卷都有同步记录之前预装包版本保持不变」的约束（`preinstalled-version-pin`）；验证：`pnpm lint:agents` 通过

Suggested fixture level: expanded - 新的文件格式，之后被两个镜像和平台读取（共享观察器的版本来源随 4.2 改，用户决定 2026-12-03）
Minimal mergeable slice: 2.1–2.2 同一 PR（测试和清单互为前提），2.3 随后

Risk packs (2.1–2.2): fixture level expanded（与 issue 建议一致）。selected - 新文件格式（`agents.json` 之后被用户镜像 4.2、平台 12.1、版本门禁第 3 组和 `ci:model --agents` 6.1 读取，字段名和含义此后不能随意改）、Canonicality（清单是 Agent 元数据的唯一来源；摘要算法只在 `agents.test.js` 里实现一次）、Legacy compatibility（`cordis.patch.yml`、`skills/`、`package.json` 0.3.0 和镜像一字不改，见 `preinstalled-version-pin`）。not selected - Auth / permissions、数据迁移、运行时代码路径（本 PR 不进镜像、不改平台）。
Governing invariant (2.1–2.2): `cordis.patch.yml` 的每个预设在清单里恰有一项同 id，清单没有多余项；每项的 `digest` 等于按下文算法对该预设整行和 `skillDirs` 下全部文件算出的值；预设行 `customSkillDirs` 的列表恰为 `skillDirs` 逐项生成的规范表达式；只有 `office-general` 的 `disableable` 为 `false`。
Build shape (2.1–2.2):

- 清单格式与 `images/dsh-user/catalog.json` 同构：顶层 `{"version": 1, "agents": [...]}`，`agents` 的顺序必须与 `cordis.patch.yml` 里预设出现的顺序相同（本次 `office-general`、`office-writer`），测试核对顺序。每项字段恰为 `id`、`name`、`description`、`version`、`disableable`、`skillDirs`、`digest`，多一个或少一个都失败。`name`、`description` 必须等于该预设行 `config.name`、`config.description`（防止两处漂移）；`version` 是 `MAJOR.MINOR.PATCH` 纯数字 semver，本次两项均为 `1.0.0`；`skillDirs` 是相对 bundle 根的 POSIX 路径，形如 `skills` 或 `skills/<子目录>`（design 决定 3 的「`skills/` 下子目录」按此解读：现在挂载的是整个 `skills/`，只有相对 bundle 根才写得出来；4.1 起为 `skills/shared`、`skills/<agent-id>`），本次两项均为 `["skills"]`，不得重复、不得互相包含，且必须是 bundle 内的真实目录；`digest` 为 64 位小写十六进制。
- 预设整行（摘要的第一部分）按文本取：`cordis.patch.yml` 按 `\n` 分行，文件末尾 `\n` 之后的空串不算一行。起点是恰好等于 `    - id: preset-<id>` 的一行（该行必须恰好出现一次）；之后缩进超过 4 个空格的行属于这一行，中间的空行只有在其后还有属于这一行的行时才计入，行尾的连续空行不计入；遇到第一行缩进不超过 4 个空格的非空行或文件末尾为止。取这些行的 UTF-8 字节，每行带 `\n`。这样在某个预设之后追加预设或空行，不改变它的摘要。覆盖：从第一行 `    - id: preset-` 到文件末尾，每个非空行都必须属于某个预设整行，否则失败并列出行号（挡住预设内部列 0 的注释提前截断，以及文件末尾对已插入预设的顶层覆盖 `- id: preset-<id>`；DSH 的补丁会让后者改写该预设）。`cordis.patch.yml` 里出现任何 YAML 锚点或别名即失败（否则一个预设的内容会取决于另一个预设的文本）。
- 预设集合两路核对：文本上所有形如 `    - id: preset-<id>` 的行；YAML 解析结果里 `insert` 列表中每个 `name` 为 `@deepseek-ai/dsh-agent-preset` 的条目，其 `id` 必须为 `preset-<config.id>`，且恰好对应一个文本行。两边集合不同即失败。
- 结构检查用根依赖 `yaml`（2.9.1）解析整个文件，为 `!!js`（`tag:yaml.org,2002:js`）注册自定义标签，解析结果是带标签的对象并保留表达式源文本；解析有任何 errors 或 warnings 即失败（未注册或去掉标签的值不能冒充）。`skill-filesystem` 行按插件 `name: "@deepseek-ai/dsh-skill-filesystem"` 识别，每个预设最多一个；`customSkillDirs` 取它的 `config.customSkillDirs`，每一项必须是带 `!!js` 标签的值，源文本逐项等于 `process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('@dsh-team/office-agents/package.json')), '<skillDir>')`。没有 `skill-filesystem` 行时 `skillDirs` 必须为空。
- 摘要：`sha256` 依次喂入 `preset\n<行字节长度>\n<行字节>`（长度为十进制 ASCII，下同），再对 `skillDirs` 下递归找到的每个文件，按相对 bundle 根的 POSIX 路径做 JavaScript 字符串比较升序，喂入 `file <路径>\n<字节长度>\n<文件字节>`。遇到符号链接或非常规文件直接失败，不跟随；路径含 `\n` 时失败。
- 每个失败消息点名出错的 Agent id（摘要不一致时同时给出期望值和清单值）；清单文件缺失时以读文件错误失败，不得跳过。
  Sibling surfaces (2.1–2.2): `vitest.config.ts` 已收录 `plugins/**/*.test.js`，不改；`plugins/office-agents/package.json` 的 `exports`、Dockerfile 里逐文件的 `COPY`（`agents.json` 本次不进镜像）、`platform/test/managed-policy-observer.js` 都不改；`knip`、`lint:tests` 对新增 JSON 和测试文件不应报错。
  Must preserve (2.1–2.2): `cordis.patch.yml`、`skills/`、`package.json`（含版本 0.3.0）、`docx-construction.*`、镜像和全部 Docker 用例不变。
  Required evidence (2.1–2.2):

- ① 红：只有 `agents.test.js`、尚无 `agents.json` 时，`pnpm exec vitest run --project unit plugins/office-agents/agents.test.js` 以非零状态失败，错误点名 `agents.json` 不存在。
- ② 绿：加入 `agents.json` 后同一命令通过，`pnpm check` 退出 0。
- ③ 变异，每项单独在工作区临时修改、运行同一命令、记录失败消息后还原（`git diff --exit-code` 证明已还原）：
  - 改 `skills/official-writing/SKILL.md` 一个字节：失败点名 `office-general` 和 `office-writer` 的摘要。
  - 只改 `office-writer` 的人设一个字：失败只点名 `office-writer`。
  - 复制 `office-writer` 整行为 `preset-office-extra`，并把 `config.id` 改为 `office-extra`：失败指出清单缺少 `office-extra`。
  - 清单多一项不存在的预设：失败。
  - 清单某项多一个字段、少一个字段：各自失败并点名该 Agent。
  - 清单 `office-writer` 的 `name` 改一个字：失败点名 `office-writer` 的 `name`。
  - 把 `office-writer` 的 `disableable` 改为 `false`：失败。
  - 交换清单里两项的顺序：失败。
  - 把 `office-writer` 的 `customSkillDirs` 一项的 `'skills'` 改为 `'skills/x'`：失败消息点名 `customSkillDirs`（不只是摘要）。
  - 去掉 `office-writer` 的 `customSkillDirs` 一项的 `!!js` 标签：失败。
  - 在 `skills/` 下放一个符号链接：失败。
  - 在 `office-writer` 整行内部 `config.id` 之后插入列 0 的 `# note`：覆盖检查失败并报出该行号。
  - 文件末尾追加 `- id: preset-office-writer` 和 `  disabled: true`：覆盖检查失败。
  - 在 `office-general` 写 `cli: &cli false`、`office-writer` 写 `cli: *cli`：失败并点名锚点或别名。
  - 不变性：在 `office-writer` 整行之后追加一个空行再追加一个新预设行，计算出的 `office-writer` 摘要与清单一致（只因新预设缺清单而失败，失败消息不点名 `office-writer`）。
- ④ giap-vps：本 PR 改了 `plugins/` 下的非 Markdown 文件，按 Docker 证据门禁走 `pnpm lane:vps`；不需要真实模型（不改镜像内容和任何预设）。

Non-goals (2.1–2.2): 观察器版本来源（移到 4.2）、2.3 的 README、镜像、平台读取清单（12.1）、`lint:pr` 版本门禁（第 3 组）、Skill 分目录（第 4 组）、其余八个 Agent。
Review focus (2.1–2.2): 摘要的分帧无歧义且覆盖整行和每个文件；整行的切分不会多取或漏取行；`customSkillDirs` 是精确比较而不是包含关系；清单缺失、字段多余或缺少时都失败；失败消息点名 Agent。

Risk packs (2.3): fixture level expanded（与 issue 建议一致）。selected - 文档与实现一致（README 描述的字段、摘要范围和版本规则必须与 `agents.test.js`、`agents.json` 和 `pnpm lint:pr` 的现行行为逐条一致，不预告未合入的行为）、Legacy compatibility（`preinstalled-version-pin`：`package.json` 的 0.3.0 不动）。not selected - 代码、镜像、Auth / permissions。
Governing invariant (2.3): README 里关于清单、摘要和版本的每一句话都能在当前 main 的 `plugins/office-agents/agents.test.js`、`agents.json`、`scripts/check-pr-range.sh` 、根 `package.json` 的脚本行或 design 决定 3、12 里找到依据。
Build shape (2.3):

- 只改 `plugins/office-agents/README.md`：在 `## Runtime environment` 之前新增一节 `## Agent manifest`（英文，与该文件其余各节一致），依赖 #785（3.1）先合入，因为本节引用 `pnpm lint:pr` 的版本检查。
- 本节写明：
  - 清单位置与形状：`plugins/office-agents/agents.json`，顶层 `{"version": 1, "agents": [...]}`，顺序与 `cordis.patch.yml` 的预设顺序相同；七个字段 `id`、`name`、`description`、`version`、`disableable`、`skillDirs`、`digest` 各一句含义（`name`/`description` 必须等于预设行的 `config.name`/`config.description`；`version` 为纯数字 `MAJOR.MINOR.PATCH`；只有 `office-general` 的 `disableable` 为 `false`；`skillDirs` 相对 bundle 根，每项为 `skills` 或一层 `skills/<小写名>`（`^skills(/[a-z0-9][a-z0-9-]*)?$`），不重复、不互相包含、必须是真实目录，且与预设行 `customSkillDirs` 按顺序逐项对应）。
  - 摘要范围：该预设在 `cordis.patch.yml` 里的整行（从 `    - id: preset-<id>` 到其缩进块结束）加上 `skillDirs` 下的全部文件，按 `agents.test.js` 的分帧计算；`pnpm test` 重算并比较，不一致即失败并给出期望值。摘要按磁盘上的文件计算，包含被 git 忽略的文件：本地出现 `skills/.DS_Store` 之类的文件时测试会在干净的提交上失败，删除该文件即可（`git clean -fd` 不删被忽略的文件）。符号链接和非常规文件直接失败。摘要只覆盖预设行和 `skillDirs`：`cordis.patch.yml` 开头的注册表默认项、`docx-construction.js` 等不在任何 Agent 的摘要里，改它们不需要升 Agent 版本（design 决定 3 的范围）。
  - 版本规则：改动使某个 Agent 的摘要变化时，必须把它的 `version` 按 semver 调大并更新 `digest`；`pnpm lint:pr` 在 PR 范围上拒绝摘要变了而版本没变、以及任何版本降低（细节与已知限制见 `scripts/README.md` § PR gates judge the PR's own range）。共享的 Skill 目录变化会改变每个挂载它的 Agent 的摘要，所以这些 Agent 都要升版本；`git revert` 一次 Agent 改动也要以更高版本带回旧内容。
  - `preinstalled-version-pin`：在每个现有卷都有平台同步记录之前，`package.json` 的包版本保持 0.3.0 不变；Agent 的版本只在 `agents.json` 里变。原因按 design 决定 12 写成该决定定下的约束（不写成平台现行行为）：没有同步记录的老卷，只有当卷里包的 `package.json` 版本等于种子版本时才被当作原始副本同步；改了包版本，这些卷会被跳过（`design.md` 决定 12）。
- 不写尚未合入的行为（镜像随附清单 4.2、平台读取 12.1、启动前同步第 19–23 组）；需要时由对应任务补充本节。
  Sibling surfaces (2.3): `scripts/README.md`、`AGENTS.md`、`agents.json`、`agents.test.js`、`package.json` 都不改。
  Must preserve (2.3): README 现有各节不变。

Required evidence (2.3):

- ① `pnpm lint:agents`、`pnpm fmt:check` 退出 0。
- ② 每条陈述的依据：PR 描述逐条列出 README 新句子对应的源码位置（`agents.test.js` 行号、`check-pr-range.sh` 行号、design 决定 3 与 12）。`pnpm lint:agents` 不扫描本 README，新句子里的 `pnpm test`、`pnpm lint:pr` 另引根 `package.json` 的对应脚本行。
- ③ giap-vps `pnpm lane:vps <label> <sha> <branch>` 通过，并由 `pnpm lane:vps:post <pr> <label>` 发布 `dsh-team/docker` 状态和 `## Runtime evidence`（`scripts/docs-only-diff.sh` 把 `plugins/` 排除在 docs-only 豁免之外；issue 里「Runtime evidence 写 review-only 理由」的说法因此被取代）。

Non-goals (2.3): 改清单或测试、描述镜像或平台如何读取清单、`preinstalled-versions.json`（第 21 组）。
Review focus (2.3): 每句话是否与现行代码一致、是否预告了未合入的行为、`.DS_Store` 说明是否准确。

## 3. 版本门禁（`scripts/`）

依赖：第 2 组的 2.1–2.2。

- [ ] 3.1 `scripts/check-pr-range.sh`（`pnpm lint:pr`）加版本检查：范围内某 Agent 的 `digest` 变了而 `version` 没有按 semver 变大则失败并指出该 Agent；`scripts/test-guardrails.sh` 加拒绝样例；验证：`pnpm test:guardrails` 通过且拒绝样例被拒

Suggested fixture level: expanded - 新的 PR 范围门禁，作用于之后每个改 Agent 的 PR
Minimal mergeable slice: atomic - 门禁和它的拒绝样例同一 PR，否则无法证明门禁生效

Risk packs (3.1): fixture level expanded（与 issue 建议一致）。selected - 门禁可信度（拒绝样例必须因所述原因被拒，接受样例证明门禁不是一律失败；读不懂的输入一律失败关闭）、Legacy compatibility（`lint:pr` 现有的参数、退出码 2 的 `unreadable range`、commitlint 与命名两道检查及其报告方式不变）、Canonicality（清单格式与摘要只在 `agents.test.js` 定义，门禁只比较两版清单的字段，不重算摘要）。not selected - Auth / permissions、镜像、运行时代码、`.github/workflows/`（CI 调用 `pnpm lint:pr "$BASE_SHA" "$HEAD_SHA"` 的方式不变）。
Governing invariant (3.1): 对 `<base>` 与 `<head>` 的每个合并基点上的 `plugins/office-agents/agents.json` 和 `<head>` 上的同一文件，凡两边都有的 Agent id，`version` 不得按数字 semver 变小，`digest` 不同则 `version` 必须严格变大；否则 `pnpm lint:pr` 以非零状态失败并点名该 Agent。

Build shape (3.1):

- 改 `scripts/check-pr-range.sh`、`scripts/test-guardrails.sh`、`scripts/README.md`（`### PR gates judge the PR's own range` 的 `lint:pr` 条目）和 `AGENTS.md`（用户决定 2026-12-04：第 104 行 `lint:pr` 的说明补上 Agent 版本；`## Enforcement Index` 加一行「Agent version bump | `plugins/office-agents/agents.json` | `pnpm lint:pr` in CI | block」；`AGENTS.md` 的人工审查推迟到 Epic #780 统一签收，PR 写明目前未通过）。不新增文件。脚本仍须在 macOS bash 3.2 上运行。
- 第三道检查与现有两道并列，三道都跑完再按 `status` 退出，一次报告范围内的全部违规；现有的参数校验与 `unreadable range`（退出 2）在它之前，不变。
- 比较的版本：`git merge-base --all <base> <head>` 列出的每个基点各与 `<head>` 比较一次（criss-cross 时 git 只挑一个基点会掩盖违规，#734）；同一 Agent 只报一次，输出里的 `<旧>` 取 `--all` 输出顺序中第一个报告它的基点。基点与 `<head>` 上的清单都用 `git show <commit>:plugins/office-agents/agents.json` 读取，不读工作区；是否存在先用 `git ls-tree <commit> -- plugins/office-agents/agents.json` 判断（输出为空即不存在），存在而读取失败为 `unreadable agents.json`。基点上不存在时对该基点跳过；基点上存在而 `<head>` 上不存在时失败：`lint:pr: agents.json removed`（否则移走清单就能静默关掉门禁）。
- `node` 契约：程序体是单引号包起的 `node -e '<程序>' -- <基点清单> <head 清单>`，不做 shell 插值，两版清单作为 `--` 之后的 argv 传入（不用标准输入，不写临时文件到仓库）；调用处写 `|| status=1`，node 崩溃或找不到（127）都计为失败。只读每项的 `id`、`version`、`digest`；格式的完整校验仍由 `agents.test.js` 负责。任一版不能解析为 `{"agents": [...]}`、某项缺 `id`/`version`/`digest` 或它们不是字符串、`id` 不匹配 `^[a-z0-9]+(-[a-z0-9]+)*$`（排除控制字符和输出注入）、`version` 不匹配 `^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`、同一版里 id 重复时，以 `lint:pr: unreadable agents.json` 失败（退出 1，与提交信息和命名失败同级）。
- 判定，对两版都有的每个 id，按 MAJOR、MINOR、PATCH 逐段数字比较：
  - `version` 变小：`lint:pr: agent <id> version decreased (<旧> -> <新>)`。
  - `version` 不变而 `digest` 不同：`lint:pr: agent <id> changed without a higher version (<旧> -> <新>)`。
  - 每个违规 Agent 各一行，按 `<head>` 清单顺序。只在 `<head>` 里有的新 Agent、只在基点里有的已删 Agent 不检查。`git revert` 一次 Agent 改动也会被拒，只能以更高版本带回旧内容；这句写进 `scripts/README.md`。
- 已知限制写进 `scripts/README.md`：CI 传入的 `base.sha` 可能早于当前 main。只有当 `<head>` 包含 `base.sha` 之后的 main 提交、且这些提交给 PR 也改了的同一个 Agent 升过版时，PR 自己没升版的修改会被掩盖；这只会漏报，不会误拒。commitlint 的 `base..head` 范围有同样的局限。
  Sibling surfaces (3.1): `.github/workflows/ci.yml` 的 `pnpm lint:pr "$BASE_SHA" "$HEAD_SHA"` 和 job 名不改（job 名「commit messages + naming」随之不完整，接受）；`plugins/office-agents/agents.json`、`agents.test.js` 不改；`commitlint.config.cjs`、`.git-hooks/check-naming.sh` 不改。
  Must preserve (3.1): `lint:pr` 现有全部 guardrail 用例的结论与原因文本、参数个数校验、`base == head` 的 `unreadable range`（退出 2）、bash 3.2 兼容、三道检查之间互不短路。

Required evidence (3.1):

- ① `pnpm test:guardrails` 通过，新增用例沿用 `range_case`。样例不依赖仓库里 `agents.json` 的现值（第 4 组会把它升到 1.1.0）：每个用例先用一个合规提交在 `range_base` 写入自带的两项清单（`office-general`、`office-writer`，`1.0.0`，占位 64 位十六进制摘要），再在其上提交被测改动；改清单的提交与接受样例共用同一个 helper，提交信息形如 `feat(plugins): …`，只修改已跟踪的 `agents.json`，所以拒绝不可能来自 commitlint 或命名。每个拒绝用例断言上面的固定原因文本：
  - 拒绝：改 `office-writer` 的 `digest`、`version` 不变；改 `digest` 且 `1.0.0 -> 0.9.9`；只把 `version` 降为 `0.9.9`（`version decreased`）；`version` 改成 `1.0`；id 重复；某项缺 `digest`；`version` 是数字而非字符串；`<head>` 上不能解析的 JSON；基点一侧不能解析的 JSON（`unreadable agents.json`）；删除 `agents.json`（`agents.json removed`）。
  - 数字比较：`1.9.0 -> 1.10.0` 并改 `digest` 时接受；`1.10.0 -> 1.9.0` 时拒绝。
  - 接受：改 `digest` 并升为 `1.0.1`；只升 `version`；新增一个 Agent 项；基点没有清单而 `<head>` 新增清单。
  - 合并基点语义：`range_base` 在分叉后给 `office-writer` 升版并改 `digest`，PR 从更早的提交分出且不碰清单：接受（直接与 `<base>` 比较会误拒）。范围内先改 `digest` 不升版、后一个提交再升版：接受（只看净改动）。
  - 每个合并基点都检查（照 `criss_cross` 的拓扑）：main 的 m1 把 `office-writer` 从 `1.0.0`/d1 升到 `1.1.0`/d2；分支 a 的 A1 提交日期晚于 m1、保持 `1.0.0`/d1；PR 从 A1 出发合并 main，再把 `digest` 改成 d3、`version` 不变；`<base>` 为 main 合并 a 之后的提交，`<head>` 为 PR 的 tip。两个基点 {m1, A1} 中 git 默认挑 A1（`1.0.0 -> 1.1.0` 会被放过），逐基点检查时 m1 一侧必须拒绝：断言 `agent office-writer changed without a higher version`。
  - 多条原因：两个 Agent 同时违规时，同一 setup 跑两次 `range_case`，各断言一个 Agent 的原因行；三道互不短路：一个提交同时带超长标题和未升版的改动，同一 setup 跑两次，分别断言 `subject-max-length` 和 `agent office-writer changed without a higher version`。
- ② 现有 `lint:pr` 用例（`unreadable range` 五例、超长标题、命名等）全部照旧通过。
- ③ `pnpm lint:shell`、`pnpm fmt:check`、`pnpm lint:agents` 退出 0；在本 PR 自己的范围上 `pnpm lint:pr origin/main HEAD` 退出 0。
- ④ giap-vps `pnpm lane:vps` 通过（改了非 Markdown 文件，不在 docs-only 豁免内）。

Non-goals (3.1): 重算或校验摘要（`agents.test.js`）、`preinstalled-versions.json`（第 21 组）、README 的版本规则说明（2.3）、改 CI 工作流或 `lint:pr` 的参数、逐提交检查版本。
Review focus (3.1): 拒绝用例是否因版本检查本身而不是提交信息或命名被拒；读不懂的清单是否失败关闭；数字 semver 比较；三道检查互不短路；每个合并基点都检查；bash 3.2 下 `node -e` 的引用与传参；`AGENTS.md` 改动只限上述两处。

## 4. Skill 按 Agent 分目录与镜像随附清单（`plugins/office-agents/`、`images/dsh-user/`，关键路径）

依赖：第 2、3 组。

- [ ] 4.1 `skills/official-writing/` 移到 `skills/shared/official-writing/`；`office-general` 和 `office-writer` 的 `customSkillDirs` 只指向 `skills/shared`，清单 `skillDirs` 同步为 `["skills/shared"]`；约定此后每个专业 Agent 只挂 `skills/<agent-id>/`（`skillDirs` 为 `["skills/<agent-id>"]`）；两个 Agent 的摘要因此变化，版本升为 1.1.0（第 3 组门禁在本 PR 上生效）；`managed-policy-observer.js` 的 Skill 目录期望随之更新；验证：`pnpm test`、`pnpm lint:pr origin/main HEAD` 通过
- [ ] 4.2 `images/dsh-user/Dockerfile` 把逐个 Skill 文件的 `COPY` 改为整个 `skills/` 目录一次复制、统一设置文件 0444 和目录 0555（此后新增 Skill 不再改 Dockerfile），把 `agents.json` 复制进 `/opt/dsh-team/office-agents/`（0444），构建期核对清单 id 与预设 id 一致；`platform/test/managed-policy-observer.js` 的版本字段改为取清单中该预设的版本，不再取包版本（自 2.2 移入，用户决定 2026-12-03）：读员工 profile 副本 `/data/home/profiles/web/node_modules/@dsh-team/office-agents/agents.json`（与现在读的 `package.json` 同目录；`catalog-check.mjs register` 整目录复制 `/opt/dsh-team/office-agents/`，所以 `COPY agents.json` 必须在 Dockerfile 的 `register` 之前），按预设 id 查找，查不到即 `fail()`；Docker 用例加一条断言：观察到的 office 版本等于清单里该预设的值（`managed-policy-oracle.ts` 现在只做形状检查）；验证：giap-vps 不带参数的 `pnpm test:docker` 通过（凡加载观察器且列出办公预设的用例都依赖镜像里的清单）；Skill 布局属共享改动，giap-vps 不带参数的 `pnpm test:model` 通过

Suggested fixture level: expanded - 关键路径 Dockerfile 行，改两个现有 Agent 的 Skill 挂载位置和版本
Minimal mergeable slice: atomic - Skill 路径移动和 Dockerfile 的复制必须同一 PR，否则镜像构建找不到 Skill 文件

Risk packs (4.1–4.2): fixture level expanded（与 issue 建议一致）。selected - 关键路径（`images/dsh-user/Dockerfile` 的复制、权限和新构建门禁；AGENTS.md Critical Paths 要求人工逐行白盒审查，用户已把这项审查推迟到 Epic #780 统一签收，PR 描述写明触及关键路径、人工审查目前未通过）、版本与摘要（Skill 路径变化使两个 Agent 的摘要变化，版本 `1.0.0 -> 1.1.0`，第 3 组门禁在本 PR 上第一次遇到真实改动，见证据 ②）、构建门禁可信度（清单与预设 id 不一致、`skills/` 下有以 `.` 开头的条目时构建失败，拒绝样例因所述原因失败，见证据 ①⑤）、Auth / permissions（整目录复制后文件 0444、目录 0555、root 所有，uid1001 可遍历；登记副本与种子照旧，见证据 ⑤）、测试证据（观察器的版本来源从包版本换成清单，判定断言等于仓库清单值，见证据 ④⑤）、Documentation（`plugins/office-agents/README.md`、`platform/test/README.md`）；not selected - Public API、Config、Schema、数据迁移（已有卷里的 office bundle 不重装，`package.json` 仍是 0.3.0，`preinstalled-version-pin`）、Concurrency、平台代码。
Governing invariant (4.1–4.2): 构建成功的用户镜像里，`/opt/dsh-team/office-agents/agents.json` 与仓库同一文件字节相同，它的 `agents[].id` 按顺序等于同目录 `cordis.patch.yml` 的预设 id；`/opt/dsh-team/office-agents/skills/` 的文件集合和每个文件的 sha256 等于仓库 `plugins/office-agents/skills/`，文件 0444、目录 0555、都归 root；`office-general`、`office-writer` 只挂 `skills/shared`，版本都是 `1.1.0`；观察器报告的 office 版本取自员工 profile 副本里的这份清单。
Build shape (4.1–4.2):

- 一个原子 PR，`Closes #786`。依赖 #865（2.3，给 `plugins/office-agents/README.md` 加 `## Agent manifest` 一节）先合入，#865 未合入时不开本 PR。改动文件恰为：`plugins/office-agents/` 的 `skills/shared/official-writing/SKILL.md`（移动）、`cordis.patch.yml`、`agents.json`、`README.md`；`images/dsh-user/` 的 `Dockerfile`、`catalog-check.mjs`、`catalog-check-fixture.mjs`、`catalog-check.test.mjs` 和新文件 `catalog-check-agents.test.mjs`；`platform/test/` 的 `managed-policy-observer.js`、`managed-policy-bundle-read.ts`、`managed-policy-fixture.ts`、`managed-policy-oracle.ts`、`managed-policy-oracle.integration.test.ts`、`user-image.docker.test.ts`、`README.md`；以及本 fixture 所在的 `openspec/changes/stage-3-agents-offline-capacity/tasks.md`（随 PR 计入行数）。本文件的任务勾选不在本 PR 里改。
- 4.1 移动：`git mv plugins/office-agents/skills/official-writing plugins/office-agents/skills/shared/official-writing`，文件内容一字不改。
- 4.1 挂载：`cordis.patch.yml` 第 47 行和第 98 行的 `!!js` 表达式只把末尾的 `'skills'` 改成 `'skills/shared'`，其余字符不变（`agents.test.js` 的 `skillDirExpression` 逐字比较）。其他行不改：人设里的 `official-writing` 是 Skill 名，不是路径。
- 4.1 清单：`agents.json` 两项的 `skillDirs` 改为 `["skills/shared"]`，`version` 改为 `"1.1.0"`，`digest` 改为 `agents.test.js` 失败消息给出的重算值；其他字段和顺序不变。`agents.test.js` 不改（它的规则 `^skills(\/[a-z0-9][a-z0-9-]*)?$` 已接受 `skills/shared`）。`plugins/office-agents/package.json` 保持 `0.3.0`（`preinstalled-version-pin`）。
- 4.1 约定写进 `plugins/office-agents/README.md` 的 `## Agent manifest`，放在 `skillDirs` 那一条之后，原文：「Skill layout: each specialist Agent mounts only `skills/<agent-id>` (`skillDirs` `["skills/<agent-id>"]`); `office-general` and `office-writer` mount only `skills/shared`, the skills they share, so a change there changes both digests.」同一节里 #865 写的 `a stray skills/.DS_Store fails pnpm test locally` 改为 `skills/shared/.DS_Store`（移动后 `skills/` 顶层不在任何 `skillDirs` 里，原句不再成立；#865 合入后措辞若不同，改它对应的那一句），并在其后补一句「The image build also fails on any entry under `skills/` whose name starts with `.` (`catalog-check.mjs agents`).」
- README 另两处：第 54–56 行改为「The image copies `package.json`, `docx-construction.js`, `cordis.patch.yml`, `agents.json` and the whole `skills/` directory into the canonical root-owned copy `/opt/dsh-team/office-agents/` (files `0444`, directories `0555`); `catalog-check.mjs agents` fails the build unless `agents.json` lists exactly the `cordis.patch.yml` preset ids in order.」，后面接原有的「`catalog-check.mjs register` then copies it to …」；第 100–101 行的 `installed package version (shared by both presets)` 改为 `the preset's version in the registered copy's agents.json`。
- 4.2 Dockerfile（关键路径），只改四处：
  - 第 121–123 行的 `COPY` 文件列表末尾加 `agents.json`，即 `package.json docx-construction.js cordis.patch.yml agents.json`。它在第 185 行 `catalog-check.mjs register` 之前；`register` 把整个 `/opt/dsh-team/office-agents/` 复制进 profile，观察器读到的副本由此而来。
  - 第 124–126 行逐文件的 `COPY` 换成一行注释 `# The whole skills/ tree: a new skill needs no Dockerfile change; directories get 0555 below.` 和一条 `COPY --from=office-agents --chown=root:root --chmod=0444 skills /opt/dsh-team/office-agents/skills/`（源是目录时复制其内容，目标就是 `skills/` 本身）。
  - 第 146–149 行的 `chmod` `RUN` 去掉 `/opt/dsh-team/office-agents/skills /opt/dsh-team/office-agents/skills/official-writing` 两项，在同一个 `RUN` 末尾接 `&& find /opt/dsh-team/office-agents/skills -type d -exec chmod 0555 {} +`（`COPY --chmod` 也作用于它建的目录，见第 145 行注释；`find` 含 `skills` 本身）。
  - 第 154 行 `catalog-check.mjs bundle` 之后加注释 `# The office manifest names exactly the bundle's presets, in order; skills/ holds no dot-named entry.` 和 `RUN node /opt/dsh-team/catalog-check.mjs agents`：以 root 读 `/opt` 的规范副本，在 `useradd` 和 `register` 之前失败。下文五条失败消息的字面不得出现在 Dockerfile（含注释）里：BuildKit 把 `RUN` 和 Dockerfile 片段写进 stderr，拒绝助手只查 `stderr.includes`。
- 杂散文件：受信构建不会带入未跟踪或被忽略的文件。车道在本机从 `git archive <sha>` 构建镜像（`scripts/vps-lane-build.mjs:1-2`，命名上下文是解出的 `plugins/<id>`，`:53`），giap-vps 上的源码是 bundle 的干净 clone（`scripts/vps-lane-remote.mjs:179-180`）。从工作区构建的路径（README 的手工 `docker build`、`pnpm test:stack` 的本机构建、没有上传镜像时的 `userImageBuildArgs`）会把 `plugins/office-agents/skills` 下的一切带进镜像。做法是让构建失败，不加 `.dockerignore`（本仓库没有证明过命名上下文会读它，而且排除是静默的，违背「配置错误大声失败」）：`catalog-check.mjs agents` 拒绝 `skills/` 下任何名字以 `.` 开头的条目（`.DS_Store`、`._*`、编辑器交换文件、`.env*`）。名字不以 `.` 开头的多余文件若在某个 `skillDirs` 里，`pnpm test` 的摘要重算失败（`agents.test.js:69-77` 读磁盘，含被忽略的文件）；符号链接由 `register` 的 `copyTree` 以 `registration copy failed: office-agents` 拒绝（`catalog-check.mjs:366-375`、`:509-518`）。剩下的缺口：不在任何 `skillDirs` 里、名字不以 `.` 开头的未跟踪文件会进入本机工作区构建的镜像；它在 `git status` 里可见，也进不了受信镜像，接受，列入 Review focus。
- `catalog-check.mjs` 加子命令 `agents`（扩展已有的构建期检查器，不另写内联 `RUN node -e`）：
  - CLI：`agents [--root <prefix>]`；`ARITY` 加 `['agents', 0]`，`USAGE` 末尾加 ` | agents [--root <prefix>]`，文件头注释加一句说明；`main` 在 `verify` 分支之前加 `agents` 分支。检查函数不导出（knip），测试经 `main`（fixture 的 `run`）调用。读 `<root>/opt/dsh-team/office-agents/` 下的 `agents.json`、`cordis.patch.yml` 和 `skills/`，消息里的路径相对 root（`PLUGINS` 常量），与已有消息一致。只读，不写任何文件。
  - 清单 id：用已有的 `readJson` 读 `agents.json`；结果必须是对象、`agents` 是数组、每项是对象且 `id` 是字符串，否则 `agents manifest unreadable: opt/dsh-team/office-agents/agents.json`。其他字段不校验（格式归 `agents.test.js`）。
  - 预设 id：读不到 `cordis.patch.yml` 时 `agents presets unreadable: opt/dsh-team/office-agents/cordis.patch.yml`；按 `\n` 分行，按出现顺序取匹配 `^ {4}- id: preset-(.+)$` 的行的捕获组。这是 `agents.test.js` 的 `PRESET_START` 规则，该测试已证明这些文本行与 YAML 里的预设一一对应，所以镜像里不解析 YAML，也不引入 YAML 依赖。
  - 两份都读到时逐项按顺序比较，长度或任一项不同即 `agents manifest ids differ from presets: manifest=<逗号连接的清单 id> presets=<逗号连接的预设 id>`。
  - Skill 目录：用已有的 `tree()` 遍历 `skills/`；不是目录时 `skills directory unreadable: opt/dsh-team/office-agents/skills`；每个自身名字以 `.` 开头的条目一行 `skills entry hidden: opt/dsh-team/office-agents/skills/<相对路径>`，按 `tree()` 的顺序；以 `.` 开头的目录只报目录本身，不报它下面的条目。
  - 全部检查完再一起输出，顺序为清单、预设、id 比较、Skill 目录、以 `.` 开头的条目；有任何一行即退出 1，否则 stderr 为空、退出 0。
- `catalog-check-fixture.mjs`：第 161 行的路径改为 `${OPT}/office-agents/skills/shared/official-writing/SKILL.md`；`imageTree` 在同一处把仓库的 `plugins/office-agents/agents.json`、`cordis.patch.yml` 原样写进 `${OPT}/office-agents/`，`register` 的副本和 `verify` 的比较因此照常覆盖它们。第 166 行对 `skills` 的 `chmod 0o700` 保留。
- 观察器 `platform/test/managed-policy-observer.js` 的 `officeMetadata`（第 297–312 行）不再读 `package.json`，改读常量 `/data/home/profiles/web/node_modules/@dsh-team/office-agents/agents.json`，取 `agents` 里 `id === row.id` 那一项的 `version`；`agents` 不是数组或没有这一项时调用 `fail()`，不回退到包版本；读文件或解析抛出的错误照旧经 `observe(ctx).catch(fail)` 失败。按名字取 `office-docx`、`official-writing` 的 Skill 检查（第 305–309 行）不改：Skill 按名字查找，与目录无关。
- 版本相等断言放在共享判定里：`managed-policy-oracle.ts` 的 `ManagedPolicyRuntimeExpectation` 加可选 `officeVersions?: Readonly<Record<string, string>>`；`matchesOffice` 加第三个参数，在 `officeNames` 指名该预设时另要求 `version === undefined || preset.office.version === version`；`parseOffice` 第 162–163 行的形状检查不变。`managed-policy-bundle-read.ts`（已经读仓库的 `plugins/office-agents/cordis.patch.yml`）导出 `AGENT_VERSIONS`：模块加载时读仓库 `plugins/office-agents/agents.json`，得到 `{ [id]: version }`。`managed-policy-fixture.ts` 只动两行：第 61 行的 import 加 `AGENT_VERSIONS`（`import { AGENT_VERSIONS, loaderExpression, proveBundleRead } from './managed-policy-bundle-read.ts';` 恰为 100 个字符，prettier 不折行），`MANAGED_POLICY_EXPECTED` 加 `officeVersions: AGENT_VERSIONS,`（该文件按 ESLint `max-lines` 计已有 798 行，上限 800，不能再多）。断言因此落在 `managed-policy.docker.test.ts`（`runManagedPolicyScenario` 的 start 与 restart，`managed-policy-fixture.ts:699`，`RESTART_EXPECTED` 展开 `MANAGED_POLICY_EXPECTED`）和 `install-dialog.docker.test.ts`（`install-dialog-fixture.ts:241` 展开 `MANAGED_POLICY_EXPECTED`）；`catalog-policy.docker.test.ts`（`officeNames: {}`，office 被强制关闭）和 `model-refusal.docker.test.ts` 不判 office 元数据，行为不变。
- `user-image.docker.test.ts`：
  - 目录交付用例的 `catalogProbe` 另输出 `officeFiles`：用探针已有的 `walk`、`sha256`，把 `/opt/dsh-team/office-agents` 下的 `/agents.json` 和 `/skills/` 之下每个常规文件映射为「相对路径 → sha256」；测试侧对仓库 `plugins/office-agents/agents.json` 和 `plugins/office-agents/skills/` 下每个常规文件算同样的映射，以 `toEqual` 比较。属主和模式仍由已有的 `expectRegisteredCopies` 判（规范副本目录 0555、文件 0444、root，violations 为 0；profile 副本摘要相同），不重复。
  - 第 725 行的 `beforeVerify` 改名为 `beforeStep(directory, line, step = 'RUN node /opt/dsh-team/catalog-check.mjs verify ')`，错误消息改为 `` `Dockerfile copy must contain exactly one step ${JSON.stringify(step)}` ``，两处现有调用只改名。
  - 第 734 行起的拒绝构建表加一行 `the office manifest lists the presets out of order`：`beforeStep` 在 `RUN node /opt/dsh-team/catalog-check.mjs agents` 之前插入一条 `RUN node -e`，把 `/opt/dsh-team/office-agents/agents.json` 的 `agents` 倒序后写回；期望 `agents manifest ids differ from presets: manifest=office-writer,office-general presets=office-general,office-writer`。
  - 第 110 行的 `version: manifest.version` 是 `dsh-better-sidebar` 的发行版本（`expectSidebarRelease` 核对 `0.28.0`），与 Agent 版本无关，不改。
- `platform/test/README.md`：第 17 行 Docker suite 段在 `bundle` 那一句之后加一句，写明 `catalog-check.mjs agents` 以 root 在 `bundle` 之后运行、五条失败消息各自的含义，目录交付用例核对 `skills/` 和 `agents.json` 与仓库相同，受管策略用例核对 office 版本等于仓库清单；第 70 行的证据清单在 incompatible-range rejection build 之后加「the office Agent manifest/preset id gate with an out-of-order rejection build」。
  Sibling surfaces (4.1–4.2): `agents.test.js`（不改，仍通过）；`scripts/check-pr-range.sh`（不改，本 PR 是它的第一个真实接受样例）；`images/dsh-user/catalog.json`（不改）；`office-agents.docker.test.ts`（不改：`skills/list` 按名字列出 `official-writing`，第 48–54 行）；`managed-policy-observer.integration.test.ts`（不改：驱动的 `presets` 为空，不进入 `officeMetadata`）；`catalog-policy-fixture.ts`、`install-dialog-fixture.ts`、`model-refusal-fixture.ts`（不改，经观察器在镜像里读清单）；`managed-policy-bundle-read.ts` 的 `shippedInsertIds`、`hasSkillDirExpression`（不改：只读 insert id、只看第一项是不是 `!!js` 表达式）；`volume-upgrade.docker.test.ts`（用历史提交自己的 Dockerfile 构建，不受影响）；`scripts/probe-*.sh`、`docs/DEPLOY.md`（只写命名上下文、泛称 `skills`，不改）。
  Must preserve (4.1–4.2): `official-writing/SKILL.md` 的字节；两个预设的人设、工具行和其余配置；`package.json` 0.3.0；`catalog-check.mjs` 的 `record`、`bundle`、`register`、`verify` 的行为和消息；其他插件的 `COPY` 行、文件、属主和模式；`/opt/dsh-team/profile-seed` 的生成方式；现有 Docker 用例和拒绝构建的结论与原因文本；`parseOffice` 的形状检查。

Required evidence (4.1–4.2):

- ① 单元：`pnpm exec vitest run --project unit plugins/office-agents/agents.test.js images/dsh-user/catalog-check.test.mjs images/dsh-user/catalog-check-agents.test.mjs images/dsh-user/catalog-check-fixture.test.mjs images/dsh-user/catalog-check-compatibility.test.mjs` 通过，`pnpm test` 退出 0（含 `catalog-check.mjs` 的逐文件覆盖率）。
  - 红：先移动、改 `customSkillDirs` 和清单的 `skillDirs`、`version`，`digest` 未改时，同一命令失败，消息点名 `office-general digest` 和 `office-writer digest` 并给出期望值；写入后变绿。
  - 红：实现 `agents` 子命令之前，`catalog-check-agents.test.mjs` 的每一行都以用法错误失败；实现后变绿。
  - `catalog-check-agents.test.mjs`（照 `catalog-check-compatibility.test.mjs` 的形式，基于 `imageTree()`），每行断言完整的 `{ status, stderr }`：仓库文件 → `{ status: 0, stderr: '' }`；清单倒序 → `agents manifest ids differ from presets: manifest=office-writer,office-general presets=office-general,office-writer`；清单去掉 `office-writer` → `… manifest=office-general presets=office-general,office-writer`；`cordis.patch.yml` 末尾追加 `    - id: preset-office-extra` → `… manifest=office-general,office-writer presets=office-general,office-writer,office-extra`；清单缺失、内容为 `{`、`[]`、`{"agents":{}}`、`{"agents":[{"id":1}]}` → 只一行 `agents manifest unreadable: opt/dsh-team/office-agents/agents.json`；删掉 `cordis.patch.yml` → 只一行 `agents presets unreadable: opt/dsh-team/office-agents/cordis.patch.yml`；删掉 `skills/` → `skills directory unreadable: opt/dsh-team/office-agents/skills`；写入 `skills/shared/.DS_Store` → `skills entry hidden: opt/dsh-team/office-agents/skills/shared/.DS_Store`；写入 `skills/.cache/x.md` → 只一行 `skills entry hidden: opt/dsh-team/office-agents/skills/.cache`；写入 `skills/shared/official-writing/notes.v2.md` → 通过；清单倒序加 `skills/shared/.DS_Store` → 两行，id 比较在前。通过和失败后 `${OPT}/office-agents` 的快照都不变。
  - `catalog-check.test.mjs` 的用法表加一行 `['an extra agents argument', ['agents', 'catalog.json']]`，仍输出一行用法并退出 1。
- ② 版本门禁：`pnpm lint:pr origin/main HEAD` 退出 0（两个 Agent 的 `digest` 变化且 `1.0.0 -> 1.1.0`，接受）。门禁的拒绝由 #785 的 `pnpm test:guardrails` 证明，本 PR 不重复。
- ③ 移动不改字节：`git diff --find-renames --name-status origin/main...HEAD -- plugins/office-agents/skills` 恰为一行 `R100`，从 `plugins/office-agents/skills/official-writing/SKILL.md` 到 `plugins/office-agents/skills/shared/official-writing/SKILL.md`；该文件的 sha256 为 `c65b8429f72290dbd676c09b6c5cd329d45cab5d2a2fdebdccc4fec74d1dfc31`。
- ④ 判定与回归：`pnpm test:integration platform/test/managed-policy-oracle.integration.test.ts platform/test/managed-policy.integration.test.ts platform/test/install-dialog-fixture.integration.test.ts platform/test/managed-policy-observer.integration.test.ts platform/test/user-image-rejection.integration.test.ts` 通过。新用例：`OFFICE_RUNTIME`（版本 `0.2.0`）在 `officeVersions: { 'office-writer': '0.2.0' }` 下通过，在 `{ 'office-writer': '1.1.0' }` 下以 `Invalid managed policy runtime observation` 失败；`officeNames` 不指名该预设时 `officeVersions` 不生效。`pnpm check` 退出 0（含 `max-lines`：`managed-policy-fixture.ts` 不超过 800 行）。
- ⑤ giap-vps：`pnpm lane:vps <label> <sha> <branch>` 通过（完整 `pnpm test:docker` 和 `pnpm test:deploy`，cleanup confirmed），`pnpm lane:vps:post <pr> <label>` 发布 `dsh-team/docker` 状态和 `## Runtime evidence`。其中：
  - 镜像构建成功，即 `catalog-check.mjs agents` 在真实镜像上通过。
  - 目录交付用例：`officeFiles` 恰为 `/agents.json` 和 `/skills/shared/official-writing/SKILL.md` 两项，后者为 ③ 的 sha256，都等于仓库；`@dsh-team/office-agents` 的规范副本 violations 为 0，profile 副本摘要相同。
  - 新拒绝构建以状态 1 失败，stderr 含 `agents manifest ids differ from presets: manifest=office-writer,office-general presets=office-general,office-writer`；现有拒绝构建的结论不变。
  - `office-agents.docker.test.ts`：两个 Session 的 `skills/list` 都含 `official-writing`。
  - `managed-policy.docker.test.ts`（start、restart）和 `install-dialog.docker.test.ts`：两个 office 预设的 `office.version` 都是 `1.1.0`，等于仓库清单。改前的观察器读包版本 `0.3.0`，这条断言不可能通过，通过即证明来源已换；`official-writing` 能按预设 scope 经 `ctx.skills.get` 取到（`managed-policy-observer.js:305-309`），证明挂载换成 `skills/shared` 后 Skill 仍被加载。
- ⑥ giap-vps 不带参数的 `pnpm test:model`（`model-budget`：Skill 布局属共享改动；用户授权每个经审查的最终 SHA 运行一次），经 `pnpm ci:model` 受信通道，退出 0：`managed-model.model.test.ts` 的 `office-writer-docx`（手动 writer）和 `office-general-delegation`（综合办公委派）两个阶段都通过（即阶段 1 归档任务 17.3/17.4，不是本文件的 17.3/17.4），`.run/issue82/model-<runId>/` 含 `office-docx.json`、`office-delegation.json`、`browser-health.json`，零浏览器错误，资源清理完成。这条车道不断言模型加载了哪个 Skill（`skillLoads` 尚无调用方），Skill 从 `skills/shared` 加载的证据是 ⑤ 的 `skills/list` 和 `ctx.skills.get`，Skill 内容不变的证据是 ③ 的 `R100` 和 ⑤ 的 sha256。
- PR 预算（按 `scripts/pr-diff-lines.sh`，纯改名计 0）：`agents.json` 约 12、`cordis.patch.yml` 4、`plugins/office-agents/README.md` 约 20、`Dockerfile` 约 14、`catalog-check.mjs` 约 40、`catalog-check-fixture.mjs` 约 5、`catalog-check-agents.test.mjs` 约 115（参照 `catalog-check-compatibility.test.mjs`，prettier 后每个完整 `{ status, stderr }` 断言行约 5–6 行）、`catalog-check.test.mjs` 1、`managed-policy-observer.js` 约 14、`managed-policy-bundle-read.ts` 约 8、`managed-policy-fixture.ts` 3、`managed-policy-oracle.ts` 约 8、`managed-policy-oracle.integration.test.ts` 约 14、`user-image.docker.test.ts` 约 45、`platform/test/README.md` 4，再加本 fixture 在 `tasks.md` 的行数（约 60），合计约 365 行。超过 400 时不压缩测试表、不加豁免标签：把本 fixture 的提交单独开成 docs-only PR（`openspec/` 下 Markdown 属 docs-only 豁免）先合入，实现 PR 变基后不再含 fixture；仍超过 400 则停下报告。

Non-goals (4.1–4.2): 新增专业 Agent 或它们的 Skill 目录（第 7、8 组）、平台读取清单和平台镜像随附清单（12.1）、`preinstalled-versions.json`（第 21 组）、启动前同步（第 19–23 组）、改摘要算法或 `lint:pr`、改人设和 Skill 内容、改 `package.json` 版本、`.dockerignore`、改车道或 `userImageBuildArgs` 的构建来源。
Review focus (4.1–4.2): 关键路径 Dockerfile 的每一行（整目录 `COPY` 的目标是 `skills/` 本身；`find` 覆盖 `skills` 和全部子目录；`agents.json` 的 `COPY` 在 `register` 之前；`agents` 检查在 `useradd` 之前；失败消息不在 Dockerfile 里出现）；`customSkillDirs` 只改末尾目录名；检查器只读、读不懂时失败；观察器查不到该预设时 `fail()` 而不是回退到包版本；版本相等断言确实作用到 start、restart 和安装对话框三处；杂散文件的剩余缺口是否可以接受。

## 5. 产物检查器与按 Agent 选择用例（`platform/test/`）

- [ ] 5.1 `platform/test/` 新增产物检查器（DOCX 段落、XLSX 单元格与图表部件引用、PPTX 幻灯片、文件集合与 sha256 快照、原生记录里的 Skill 加载调用与子 Session 预设）及其单元测试；检查器只读真实文件和原生记录；验证：判定函数的通过和失败样例在 `pnpm test:integration platform/test/native-history.integration.test.ts platform/test/office-writer.integration.test.ts platform/test/office-artifacts.integration.test.ts`（测试文件与被测模块配对），读取器在真实文件上的通过和失败样例在 giap-vps `pnpm test:docker platform/test/user-image.docker.test.ts`（原写 `pnpm test`：unit 项目不收录 `platform/test/`；读取器按 design 决定 6 用镜像里的 openpyxl 和 python-pptx，宿主没有这些库）
- [ ] 5.2 `pnpm test:model` 接受 Agent 标识参数，只跑这些 Agent 的手动、委派和停用路由用例，不给参数跑全部；现有 writer 和委派用例改为按 Agent 注册；验证：`env -u DMXAPI_KEY pnpm test:model office-writer` 在资源创建前以既有消息失败，参数为未知标识时同样在资源创建前失败
- [ ] 5.3 更新 `platform/test/README.md` 的 test:model 段和花费规则（`model-budget`：开发与生产同一模型、不在其他模型上重跑）；验证：giap-vps `pnpm test:model office-writer office-general` 通过且证据目录含这两个 Agent 的用例结果

Suggested fixture level: expanded - 改共享真实模型验证入口的选择方式
Minimal mergeable slice: 5.1 单独合入（检查器有单元测试，尚无调用方之外的行为变化）

Risk packs (5.1): fixture level expanded（与 issue 建议一致）。selected - Canonicality（DOCX 判定、OOXML 关系跟随、预设选择、调用与结果配对都已有实现，只能原地提取或复用）、测试证据（读取器必须在镜像里真实生成的文件字节上证明通过和失败）、Legacy compatibility（#781 的 office 库探针读回、`officeDocxEvidence` 和 `officeTurnEvidence` 的行为不变）。not selected - Auth / permissions、镜像、运行时代码。
Governing invariant (5.1): 每个检查结论都来自对真实文件字节或 DSH 原生记录的读取，不采信模型回复；同一种读取或判定在仓库里只有一份实现。
Build shape (5.1):

- 分三个 PR，依次合入、不堆叠，都标 `Part of #787`，最后一个关闭 #787（A 原估 520 行，实测约 580 行，超过 400，所以再按读取器拆分；每个 PR 按 `scripts/pr-diff-lines.sh` 计不超过约 340 行，各自走 `pnpm lane:vps`）：
  - B「原生记录判定」：已作为 #860 合入（纯 TypeScript，下文「原地提取」与 `skillLoads`）。
  - A1「XLSX 读取器」：共享的打开与上限段 `load`、`referenced`、XLSX 读取器、`office-libraries-fixture.ts` 改用 `referenced`、`READ_DOCX` 改用 `load`、`xlsxEvidence`、`office-artifacts` 探针接线与 XLSX 样例。
  - A2「PPTX 与文件集合读取器」：PPTX 与文件集合读取器、`pptxEvidence`、`fileSetEvidence`、`diffFileSets`，样例追加到同一个探针。
- 新文件 `platform/test/office-artifacts.ts`（读取器源码和判定函数）与 `platform/test/office-artifacts.integration.test.ts`；Docker 证明加在 `user-image.docker.test.ts` 的探针机制里：`user-image-fixture.ts` 的 `Probe` 和 `PYTHON_PROBES` 加一个 `office-artifacts` 探针，用例名写明读取器在 uid1001、`network=none` 下的通过和失败。不提交二进制样例：探针在容器里用镜像的 openpyxl、xlsxwriter、python-pptx 现场生成文件，再运行读取器。
- 读取器是导出的 Python 源码字符串，在容器里由 `/usr/bin/python3 -I -c <源码> <路径>` 运行，输出约定与 `READ_DOCX` 相同：一个 JSON 对象，`status` 为 `parsed` 或固定的失败分类（`missing`、`not-regular`、`too-large`、`broken-reference`、`unreadable`），失败时不带异常文本、路径之外的内容和部分结果。文件以 `O_NOFOLLOW` 打开（`ELOOP` 映射为 `not-regular`），`fstat` 必须是常规文件，压缩大小与解压总量设上限（取 `READ_DOCX` 的值）；之后只读已读进内存的字节（openpyxl 与 python-pptx 都从 `io.BytesIO(data)` 打开，`zipfile` 同样），不再按路径打开。`parsed` 时输出带 `path`（输入路径原文）。读取器进程在读取前自设上限：`RLIMIT_AS` 1 GiB、`RLIMIT_CPU` 软 10 秒/硬 12 秒；`SIGXCPU` 与 `MemoryError` 都为 `too-large`。库内部的展开（合并单元格、超链接区域、共享公式、重复引用的部件等）由这一上限兜住，不逐条追查。
  - XLSX：单元格用 openpyxl（`load_workbook(io.BytesIO(data), read_only=False, data_only=False)`）读每个工作表的 `.values`，按工作簿顺序输出 `{"status", "path", "sheets": [{"name", "rows", "charts"}]}`。`rows` 为矩形二维数组；字符串、数字、布尔、`None` 原样，公式为它的源文本（如 `=SUM(B2:B3)`），`datetime`/`date`/`time` 为 ISO 字符串，其他类型以 `unreadable` 失败。`charts` 由 zip 关系跟随得到（openpyxl 读取时丢掉图表）：从工作表的 `drawing` 元素经 drawing 关系到图表部件，每项 `{"part", "kinds"}`，`kinds` 为图表部件 `plotArea` 下本地名以 `Chart` 结尾的子元素名。读取 `.values` 前先求各工作表 `max_row × max_column` 之和，超过 100000 个单元格为 `too-large`；读取器输出超过 1 MiB 也为 `too-large`。图表工作表（chartsheet）不读，`sheets` 只列工作表（worksheet）。
  - 打开与上限只实现一次，为 Python 源码段 `load(path)`：以 `O_NOFOLLOW | O_NONBLOCK` 打开（FIFO 不会挂起），`fstat` 必须是常规文件，压缩上限 1 MiB、解压总量上限 4 MiB。XLSX 读取器、PPTX 读取器和 `READ_DOCX` 都嵌入这一段；`READ_DOCX` 的输出不变：`missing` 仍为 `missing`，`load` 的其他失败一律为 `unreadable`，保留 `uid`。
  - 关系跟随只实现一次，函数为 `referenced(archive, part, tag)`（archive 作参数）：部件没有 `_rels` 时返回 `[]`；元素的 `r:id` 在关系里不存在时以 `broken-reference` 失败（与库自身的读取失败区分开）。XLSX 读取器和 `office-libraries-fixture.ts` 的 openpyxl 段都嵌入这一段源码，后者读回字节不变（`officeLibrariesReadback` 不改）。
  - PPTX：用 python-pptx 打开，输出 `{"status", "path", "slides": [{"title"}]}`，按演示文稿顺序，`title` 为 `slide.shapes.title` 的文字，没有标题占位符为 `null`。
  - 文件集合：输出 `{"status", "path", "entries": [...]}`，`entries` 是目录下全部条目 `{"path", "kind"}`，`path` 为相对根目录的 POSIX 路径，按 UTF-16 码元（JavaScript 字符串顺序）排序，`fileSetEvidence` 检查同一顺序；条目数上限 10000、哈希总字节上限 256 MiB，超出为 `too-large`；根不存在为 `missing`，根是符号链接或不是目录为 `not-regular`；`kind` 为 `file`、`dir`、`symlink`、`other`；只有 `file` 另有 `size`、`sha256`，只有 `symlink` 另有 `target`（`readlink` 原文）；不跟随符号链接；没有的字段不出现。它与 XLSX、PPTX 读取器共用同一输出包装，进程上限与 1 MiB 输出上限同样适用，所以条目多或路径长时可能在 10000 条之前就是 `too-large`。`O_NOFOLLOW` 只管最后一段，所以根路径以 `/` 结尾或最后一段为 `.`、`..` 时为 `not-regular`。
- TypeScript 判定函数，签名与断言码照 `officeDocxEvidence`（`assert(条件, '<固定码>')`），失败用例用 `toThrow('<码>')` 断言原因：
  - `xlsxEvidence(value)`、`pptxEvidence(value)`、`fileSetEvidence(value)`：对读取器输出做封闭形状校验并返回同形对象，码为 `office-xlsx-*`、`office-pptx-*`、`office-files-*`。
  - `diffFileSets(before, after)`：返回 `{added, removed, changed}`（路径数组，按路径排序；`changed` 指 `kind`、`size`、`sha256` 或 `target` 不同）。
  - `callsNamed` 和 `resultOf` 从 `knowledge-search-stack-fixture.ts` 原样搬到新的小模块 `platform/test/native-history.ts`（不依赖 vitest 和任何全栈 fixture），另导出 `resultEvent(events, callId)` 返回原始结果事件，`resultOf` 改为基于它实现、返回形状不变；`knowledge-search-stack-fixture.ts` 与 `knowledge-list-stack-fixture.ts` 改为从新模块导入，行为不变。
  - `skillLoads(events)`：输入是已经过完整性检查的事件数组，用 `callsNamed(events, 'skill')`，结果在同一 Session 里按 `toolCallId`、`source.callId`、`turn`、`step` 都与调用相同来配对（DSH 不保证 callId 在 Session 内唯一，服务没给 id 时兜底为 `call-<序号>`），返回成功加载的 Skill 名数组，按调用顺序排列。计入条件：调用的 `data.arguments` 解析为恰好 `{name}`（DSH 0.2.1-rc.2 `@deepseek-ai/dsh-tool-skill` `lib/index.js:787-796`）、结果存在、`isError` 不为 `true`、结果的 `seq` 晚于调用。
- 原地提取，不新写：
  - `office-writer-oracle.ts` 的 `historyEvents` 导出。新增导出 `selectedPreset(input)`：完整性检查后，返回唯一一条 `agent-preset/selected` 的 `agentPreset`，它必须早于第一个 `turn/start`（多轮 Session 合法；DSH 创建后不重新绑定预设）。条数不为 1 或没有 `turn/start` 用 `office-turn-count`，顺序不对用 `office-preset-selection`。`officeTurnEvidence` 改为调用它并比较 `office-writer`，「只有一个回合」仍在 `officeTurnEvidence` 里，断言码不变。
  - 新增导出 `docxEvidence(value)`：身份、大小、哈希、段落形状。`officeDocxEvidence` 改为调用它，再判五个字段，断言码不变；`uid === 1001` 和路径比较留在 `officeDocxEvidence`。
  - `office-delegation-host.mjs` 在容器内读进程内 Session 对象，不能导入宿主 TypeScript，它的三处选择检查不动，本 PR 不合并。
- 不做：读取器的脚本构造函数（5.1 没有调用方，第 7、8 组随调用方加）、PPTX 正文文本、检索调用查询（8.4）。
  Sibling surfaces (5.1): `knowledge-search-stack-fixture.ts`、`knowledge-list-stack-fixture.ts`（只改导入来源）、`office-libraries-fixture.ts`（只换关系跟随的来源）、`office-docx-fixture.ts`（A1：`READ_DOCX` 嵌入 `load`，输出与状态不变）、`office-libraries.integration.test.ts`（不改，仍通过）、`office-writer.integration.test.ts`（现有用例不改，只追加提取的回归与新函数用例）、`user-image-fixture.ts`（加一个探针）、`user-image.docker.test.ts`（加一个用例）；`vitest.config.ts`、`knip.json` 不改。新导出都要被测试导入，否则 knip 会报。
  Must preserve (5.1): `pnpm test:model` 的入口与选择方式（5.2）、现有用例与断言码、`officeLibrariesReadback`、镜像。
  Required evidence (5.1):

- ① Docker（giap-vps，`office-artifacts` 探针在一个容器里依次完成并输出 JSON，测试对读回做精确比较）。A1 的 Docker 用例覆盖下列 XLSX 的通过与失败样例，现有 `office-docx` Docker 用例不改仍通过（证明改用 `load` 后的 `READ_DOCX`）；PPTX 与文件集合样例移到 A2：
  - 通过：openpyxl 生成的工作簿（工作表 `汇总`：`部门`/`金额`、`财务部`/1200、`人事部`/800，一个 `=SUM(B2:B3)` 公式，一张柱状图）读回精确的 `rows` 和 `charts`（`kinds` 为 `["barChart"]`）。xlsxwriter 生成的工作簿（共享字符串）读回相同的文字单元格。python-pptx 生成的三页演示文稿读回标题 `季度汇报`、`工作进展`、`下步计划`。文件集合读取器在探针自建的目录（含子目录和相对符号链接）上读回精确条目。
  - 失败：从工作表 XML 删掉 `<drawing>` 元素后 `charts` 为空。把 drawing 的 `r:id` 改成不存在的值后为 `broken-reference`。路径为符号链接时为 `not-regular`。超过解压上限的文件为 `too-large`。只在 `XFD1048576` 写一个值的 openpyxl 工作簿超过单元格上限，为 `too-large`（A1）。工作表 XML 在 `</sheetData>` 后加 `<mergeCell ref="A1:XFD1048576"/>` 时由进程上限判为 `too-large`（A1）。一个超过 1 MiB 的共享字符串（压缩与解压都在 `load` 上限内）由输出上限判为 `too-large`（A1）。从 `sldIdLst` 删掉一页后为两页。文件集合的根为符号链接时为 `not-regular`，同一路径加结尾 `/` 时也是（A2）。文件集合样例含 `｡.txt`（U+FF61）和 `😀.txt`（U+1F600），按 UTF-16 码元与按码点排序结果相反，读回的条目顺序证明按 UTF-16 排序（A2）。
- ② 判定函数：`pnpm test:integration` 跑上述三个文件通过（B 的用例在 `native-history.integration.test.ts` 与 `office-writer.integration.test.ts`，A 的在 `office-artifacts.integration.test.ts`），每个函数至少一个通过和一个失败样例，失败样例断言具体码。`skillLoads` 的失败样例覆盖：结果 `isError: true`、参数多一个字段、没有结果、结果早于调用。`selectedPreset` 的失败样例覆盖：两条选择、选择晚于 `turn/start`、记录不完整。`diffFileSets` 报出增加、删除和改变。`selectedPreset` 有一个两轮 Session 的通过样例。提取后的回归：对 `officeDocxEvidence`、`officeTurnEvidence` 各加用确切码断言的失败样例（现有 `office-writer.integration.test.ts` 只写了不带参数的 `toThrow()`），在提取前的代码上先跑通，提取后仍通过。
- ③ 回归：`pnpm test:integration platform/test/office-libraries.integration.test.ts platform/test/office-writer.integration.test.ts platform/test/knowledge-search-stack-fixture.integration.test.ts platform/test/knowledge-list-stack-fixture.integration.test.ts` 通过；`pnpm check` 退出 0。
- ④ giap-vps：`pnpm lane:vps` 通过（含 ① 与 `office-libraries` 用例读回不变）；不需要真实模型（没有调用方）。
- PR 预算：B、A1、A2 各不超过 400 行（A1、A2 目标约 340 行）；超出就停下报告，不加豁免标签。

Non-goals (5.1): 5.2 的按 Agent 选择、5.3 的 README、任何调用方（第 7、8 组）、知识 Agent 的检索调用查询（8.4）、改镜像、合并 `office-delegation-host.mjs` 里的检查。
Review focus (5.1): 读取器是否用镜像的库并只在容器里运行；关系跟随、预设选择、调用与结果配对、DOCX 判定是否都只剩一份；失败用例是否因所述原因失败；提取后原函数的断言码与行为是否不变。

Risk packs (5.2): fixture level expanded（与 issue 建议一致）。selected - 共享验证入口（`scripts/verify-browser-runtime.mjs` 不是 Enforcement Index 里的门禁，但它是 `test:docker`、`test:model`、`probe:*` 的共同入口（`package.json:39,46,62-63`），custody 经它跑完整 `pnpm test:docker`（`scripts/trusted-docker-record.mjs:15`），`CHROME_VERSION` 已由 #778 移到 `scripts/probe-browser-runtime.mjs:43`，`scripts/vps-lane.mjs:114` 从那里读，`vps-lane.integration.test.ts:8` 从那里导入；PR 的 Risk 段写明）、资源创建前失败（缺密钥与非法选择都在 `prepare()` 之前，见证据 ①）、选择不静默变窄（继承的环境变量、零用例的选择）、Agent 归属（委派用例归谁：按 spec 定为 `office-writer`，用户确认 2026-12-05；`plugins/office-agents/README.md:198` 的归属在本 PR 里随之改正）、测试证据；not selected - Auth / permissions、Public API、Config（新变量只在入口与子进程之间传，与 `DSH_TEAM_BROWSER_*` 同类，`scripts/check-config.mjs:8,71,92` 只读 `platform/src/config.ts`、`deploy/compose.yml` 和 `.env.example`，`.env.example` 不改）、镜像、平台代码、`.github/workflows/`、关键路径。
Governing invariant (5.2): 不带标识的 `pnpm test:model` 运行的用例集合、顺序和结论与现在相同；带标识时只运行登记在这些标识下的 Agent 用例；缺少 `DMXAPI_KEY`、标识不在 `plugins/office-agents/agents.json` 里、重复、或选中的标识没有登记用例时，在 `prepare()`（`scripts/verify-browser-runtime.mjs:403`，第一个资源是 `:173` 的 `mkdtemp`，随后 `docker info`、`:227` 的浏览器镜像构建）之前以非零状态失败，没有用例运行。
Build shape (5.2):

- 现状：`test:model` 即 `vitest run --project model`（`scripts/verify-browser-runtime.mjs:31`），位置参数原样转给 vitest 作文件过滤（`:36-37`）；`model` 项目只收 `platform/test/**/*.model.test.ts`（`vitest.config.ts` 的 `model` 项目）。两个文件：`deployment-isolation.model.test.ts:37`（Yolo 隔离，不属于任何 Agent）和 `managed-model.model.test.ts:32`。后者是一个 `it`，在同一实例和浏览器里依次跑：工作区写字节（`:136-153` 与 `:166-186`；中间 `:154-165` 打开浏览器页面，属共用置备）、权限档位（`:187-196`）、手动 writer（`:197-204`，阶段名 `office-writer-docx`）、综合办公委派 writer（`:205-213`，阶段名 `office-general-delegation`）。用例在一个 `it` 里，vitest 的文件或 `-t` 过滤选不出来，所以选择必须由测试进程自己读。
- 用例归属（今天）：`office-writer` 登记 `manual`（`:197-204`）和 `delegated`（`:205-213`）。依据 spec「每个 Agent 有可执行的验收任务」（`specs/office-agents/spec.md:211`：每个专业 Agent 另有一条由综合办公委派的用例；`:233-236`：`pnpm test:model office-slides` 只运行它的手动用例和它的委派用例），委派用例归被委派的专业 Agent。`office-general` 今天没有登记用例：它的手动用例由 10.2 加，停用路由和委派失败由 17.3、17.4 按 `office-general` 登记。后果：在 10.2 为 `office-general` 登记用例之前，`pnpm test:model office-writer office-general` 以 `no real-model case registered for a selected Agent` 在资源创建前失败，且第 6 组之前 `ci:model` 不能传标识；5.3 的验证命令由 5.3 的 fixture 调和，本任务不改 5.3 的任务行。工作区写字节、权限档位和 Yolo 隔离不是 Agent 用例，只在不带标识时运行。
- 登记表：新文件 `scripts/model-agents.mjs`（`scripts/` 不在 `platform/`、`plugins/` 之内，不受 `.dependency-cruiser.cjs:41-45` 约束；`platform/test` 已经从 `../../scripts/*.mjs` 导入；放在 `platform/test` 则入口要跨工作区反向导入）。导出：
  - `MODEL_AGENT_CASES`：冻结对象，键为 Agent 标识，值为按运行顺序的用例数组，每项 `{ case, phase }`。今天只有 `'office-writer': [{ case: 'manual', phase: 'office-writer-docx' }, { case: 'delegated', phase: 'office-general-delegation' }]`。阶段名沿用现有字符串（失败诊断 `managed-model.model.test.ts:270-271` 和 4.1–4.2 证据 ⑥ 都按它们引用）。以后的用例（第 7、8 组手动、10.2 委派与 `office-general` 手动、17.3 `disabled-route`、17.4 委派失败）各自往对应标识下追加一项，本任务不预建空项。
  - `selectModelAgents(ids, manifest)`：输入位置参数数组和清单路径（默认为模块 URL 解析出的仓库 `plugins/office-agents/agents.json`，测试传临时文件）；空数组返回 `[]`（表示全部），不读清单。非空时 `fs` 读一次清单（不是 import），按顺序检查，第一个失败即抛出 `MODEL_SELECTION_MESSAGES` 里对应的消息：清单读不出或 `agents` 不是带字符串 `id` 的数组 → `manifestUnreadable`；某个值不是清单里的 `id`（含空串和形如路径的值）→ `unknownAgent`；某个值出现两次 → `duplicateAgent`（与 6.1 拒绝重复一致）；某个标识在登记表里没有用例 → `noAgentCase`。消息不回显参数值。通过时原样返回输入数组。
  - `MODEL_SELECTION_MESSAGES`：冻结对象，四条消息的唯一字面量：`manifestUnreadable` = `office-agents manifest unreadable for real-model selection`，`unknownAgent` = `unknown Agent id for real-model verification`，`duplicateAgent` = `duplicate Agent id for real-model verification`，`noAgentCase` = `no real-model case registered for a selected Agent`。入口以 `...Object.values(MODEL_SELECTION_MESSAGES)` 并入 `known`，证据 ① 与 ③ 导入同一对象，仓库里每条消息只有这一份。
  - `modelAgentSelection(env)`：`env.DSH_TEAM_MODEL_AGENTS` 未设置时返回 `null`（表示全部），否则返回 `selectModelAgents(value.split(','))`（空串因此按 `unknownAgent` 失败）。两个 `.model.test.ts` 都只经它取选择，测试代码不直接读这个变量（两个文件不能互相导入：导入会把对方的 `it` 也登记进来）。
- 入口 `scripts/verify-browser-runtime.mjs`：
  - 只在 `import.meta.main` 分支（`:397`）里解析；导入时不读清单、不抛错（#778 起已无模块导入它）。
  - 顺序：`:400-401` 的密钥检查不动且最先；随后，命令是 `model` 时以「不以 `-` 开头的参数」调用 `selectModelAgents`；然后才是 `:402` 的 `--help` 分支和 `prepare()`。缺密钥且标识未知时报缺密钥消息。
  - 转发：`model` 时只有以 `-` 开头的参数转给 vitest（`--help`、`-h` 照旧走 `:402-403` 不置备的分支），Agent 标识不再进入 vitest 参数；`docker`、`dsh-api`、`first-run` 的转发（`:36-37`）逐字不变。这是有意的语义变化，PR 描述写明：`pnpm test:model platform/test/x.model.test.ts` 这类文件过滤，以及带独立取值的选项（`-t name`、`--reporter verbose`，取值被当作标识）此后都以 `unknownAgent` 失败；写成一个参数的 `--reporter=verbose` 照旧转发。
  - 传递：在上面的检查之前，所有命令都先 `delete process.env.DSH_TEAM_MODEL_AGENTS`，`model` 且有标识时再设为逗号连接的标识。`:403`（直接用 `process.env`）和 `:282-291`（展开 `process.env`）两条启动路径因此都带上同一个值，继承来的旧值不能让不带标识的运行变窄。受信 worker 的子进程环境是白名单（`platform/test/ci-vps-worker.ts:253`），本任务不改它。
  - 四条新消息以 `...Object.values(MODEL_SELECTION_MESSAGES)` 加入 `:411-426` 的 `known` 列表（精确匹配，不加入会被 `:428` 换成通用消息），入口里不另写字面量。
- 测试侧：
  - `managed-model.model.test.ts`：在 `:34` 的密钥检查之后、`runUserImage` 之前调用 `modelAgentSelection(process.env)`，失败即抛（只有绕过入口时才会到这里）。共用的置备（管理员配置、员工启动、两个观察器安装与重启 `:53-135`，打开页面 `:154-165`）不变。带选择时跳过工作区写字节（`:136-153`、`:166-186`）和权限档位（`:187-196`）；Agent 用例按登记表的顺序、只取选中的标识，经现有 `runOfficeWriterScenario` 运行（`delegated` 照旧传 `officeObserver`），`phase` 取登记项的值，经新模块的 `RUNNERS` 分派。
  - 新文件 `platform/test/model-agent-runners.ts`：导出 `RUNNERS`，键为 `<id>/<case>`，每个函数接收共用置备产出的上下文（页面、`rpc`、`exec`、证据目录、`officeObserver`），今天两项都调用 `runOfficeWriterScenario`（`manual`；`delegated` 另传 `officeObserver`）。用 `.ts`：`platform/test` 里不在浏览器或容器里运行的帮助模块都是 `.ts`（如 `office-writer-oracle.ts`、`model-observer-fixture.ts`），`.mjs` 都配一个 `.d.mts`；`scripts/check-test-pairing.sh:41` 不扫 `platform/test`，不需要配对测试。集成项目已经导入模型夹具（`permission-model.integration.test.ts:11` 导入 `./permission-model-fixture.mjs`），`office-writer-model-fixture.mjs` 顶层只有导入、常量（`:24-25`）和函数定义，导入它不建资源。键集合与登记表的一致性由证据 ③ 在集成项目里检查。
  - 带选择时的前置状态：视口——完整运行里 Agent 用例跑在权限用例之后，视口已被设为 1440×1050（`permission-model-fixture.mjs:38-43`，注释说窄屏布局会藏起 Session 行）；带选择时在 Agent 用例之前做同样的设置。档位——不需要设置：已安装的 DSH 0.2.1-rc.2（`images/dsh-user/Dockerfile:54`）里新任务不沿用上一个 Session 的档位。`@deepseek-ai/dsh-permission-presets` `lib/index.js:202-203` 在 `session/created` 时调用 `pinInitialPermission`，没有已存档位的新 Session 取 `defaultPreset`（`:377-383`）；客户端的档位选择器只对已物化的当前 Session 发 `/permission`（`@deepseek-ai/dsh-client-ui-permission-presets` `lib/client.js:766-769`）。覆盖层的 `defaultPreset` 来自管理员默认档位（`platform/src/managed-config/generate.ts:96-100,399`），本用例不改它，默认 `yolo` 即 `danger-full-access`（`platform/src/db/settings.ts:89`）。所以两种运行里 writer 点「新任务」（`office-writer-model-fixture.mjs:155-165`）后都从 Yolo 起步，权限用例在 `first` 上选的 Auto（`:196`）不带过来；委派子 Session 继承父 Session 的档位（`plugins/permission-tiers/README.md:39`）。带选择的路径不调 `selectTier`。视口设置只在带选择时执行，完整运行不变。带选择的分支最早在 6.2 才真实执行（5.3 的带标识运行要经第 6 组的通道）；在此之前，本 PR 的核心交付只由证据 ①–③ 的集成测试和 ④ 的类型检查与 lint 覆盖，PR 的 Risk 段写明。
  - `result.json`（`:237-250`）：不带选择时现有字段与值不变，另加 `selection: null` 和 `cases`（实际运行的 `<id>/<case>`，按运行顺序）；带选择时 `selection` 为标识数组，不写 `absentBefore`、`exactFileAfter`、`wrongContentRejected`（这些阶段没有运行）。`:252` 的返回文字带选择时改为不声称写过工作区字节。仓库里没有读取这个 `result.json` 的代码（worker 只整目录复制 `.run/issue82`，`ci-vps-worker.ts:481-482`）。
  - `deployment-isolation.model.test.ts:37` 改为 `it.skipIf(modelAgentSelection(process.env) !== null)`，与上面同一函数；不带选择时照旧运行。
- `plugins/office-agents/README.md:197-205`（本 PR 必改，用户确认 2026-12-05：正是本改动让这几行变得不实）：两行的命令改为 `pnpm test:model office-writer`，`:200-203` 的「alongside the existing model and permission checks」与「there is no separate per-preset test-name filter」两句改写为：带标识时只跑登记的 Agent 用例、不跑工作区与权限检查，登记表位置，以及委派用例登记在被委派的 `office-writer` 下。该文件不在任何 Agent 摘要里（`plugins/office-agents/README.md:143-146`），`images/dsh-user/Dockerfile` 和 `catalog.json` 也不引用它，不改版本。`platform/test/README.md` 的 test:model 段归 5.3。
  Sibling surfaces (5.2): `platform/test/vitest-stand-in-fixture.ts`（`started.json` 加 `selection: process.env.DSH_TEAM_MODEL_AGENTS ?? null`，`:21`；替身只记录子进程收到的原值，不做选择判断；现有读取者只取 `pid` 和 `args`，`verify-browser-runtime.integration.test.ts:83,237`）；`verify-browser-runtime.integration.test.ts`（`startWrapper` 加可选的额外环境，并入 `:54` `spawn` 的 `:56` `env`）；`model-entry.integration.test.ts`（加用例）；`ci-vps-worker.ts:256`、`scripts/ci-vps-run.mjs`、`.github/workflows/model.yml`（不改：通道只跑不带参数的 `pnpm test:model`，选择由第 6 组接）；`scripts/vps-lane.mjs`（不改，`CHROME_VERSION` 行不动，该行在 `scripts/probe-browser-runtime.mjs:43`）；不需要 `scripts/model-agents.d.mts`（`tsconfig.json:8` `allowJs`；`scripts/ci-vps-units.mjs` 同样没有声明文件，`ci-vps-worker.ts:13` 照样导入）；`vitest.config.ts`、`knip.json`（`scripts/*.mjs` 已是入口）、`.env.example`、`scripts/check-config.mjs` 不改。
  Must preserve (5.2): 缺密钥消息 `DMXAPI_KEY is required for real-model verification` 的文字和位置；`docker` 等命令的参数转发和 `--help`/`-h` 不置备的行为（`verify-browser-runtime.integration.test.ts:207-226`）；`CHROME_VERSION` 行（`scripts/probe-browser-runtime.mjs:43`）；不带参数时 `managed-model` 的阶段、顺序、阶段名、证据文件（`office-docx.json`、`office-delegation.json`、`browser-health.json`）和 `deployment-isolation` 用例；凭据不进诊断（`:268-272`）；`runOfficeWriterScenario` 不改。

Required evidence (5.2):

- ① 资源创建前失败（`integration` 项目，`pnpm test:integration platform/test/model-entry.integration.test.ts`）：沿用 `withoutProvisioning`（`:11-29`：`PATH` 为空、`TMPDIR` 为空目录，断言退出 1 且目录仍为空），新用例断言 stderr 逐字等于导入的消息加换行：(a) `model office-writer` 不带密钥 → 缺密钥消息；(b)(c)(d) 都带假密钥：(b) `model office-unknown` → `unknownAgent`，(c) `model office-writer office-writer` → `duplicateAgent`，(d) `model office-general` → `noAgentCase`（只证明入口在 `prepare()` 前执行这项检查；10.2 给 `office-general` 登记用例后换成仍无用例的标识，没有时删去）；(e) 不带密钥 `model office-unknown` → 缺密钥消息（顺序）。红色步骤的提交只含 ① 和 ② 的新用例，`scripts/model-agents.mjs` 只含 `MODEL_SELECTION_MESSAGES`、入口未改，所以 (b)(c)(d) 因 stderr 不符而失败，不是因为导入失败；③ 和 `platform/test/model-agent-runners.ts` 在绿色步骤才加入（它们检查的是新模块，改动前没有对应物，不声称红色）；(b)(c)(d) 在改动前的入口上失败（macOS 上 stderr 是 `:108-109` 的 `browser isolation requires trusted nonroot Linux amd64`，Linux CI 上 `:173` 已在 `TMPDIR` 建目录）；PR 附这次红色输出和改动后的绿色输出。(a)(e) 在改动前已经通过（`:400` 最先执行），只作保持证据，不算红色。
- ② 选择到达 vitest 子进程（同一项目，`pnpm test:integration platform/test/verify-browser-runtime.integration.test.ts`）：`model office-writer --help` 的 spawn 参数为 `[vitest, 'run', '--project', 'model', '--help']` 且替身记录 `selection: 'office-writer'`；`model --help` 在继承 `DSH_TEAM_MODEL_AGENTS=office-writer` 时替身记录 `selection: null`；`docker platform/test/user-image.docker.test.ts --help` 的参数原样转发。前两条在改动前失败（参数里带 `office-writer`、继承值漏到子进程），附红绿输出；第三条为保持证据。
- ③ 登记表（`model-entry.integration.test.ts` 内直接导入 `scripts/model-agents.mjs`）：`selectModelAgents([])` 为 `[]`；`['office-writer']` 原样返回；`['']` 与清单之外的值抛 `unknownAgent`；临时清单含一个登记表里没有的 `id` 时选它抛 `noAgentCase`（10.2 之后仍然成立，这是该消息的主证据）；临时目录里的非 JSON 清单抛 `manifestUnreadable`；`modelAgentSelection({})` 为 `null`，`{ DSH_TEAM_MODEL_AGENTS: '' }` 抛 `unknownAgent`，`{ DSH_TEAM_MODEL_AGENTS: 'office-writer' }` 为 `['office-writer']`；导入 `platform/test/model-agent-runners.ts`，断言 `MODEL_AGENT_CASES` 展开的 `<id>/<case>` 集合与 `RUNNERS` 的键集合双向相等，不一致时 `pnpm test:integration` 和 CI 在不建任何资源的情况下失败；`MODEL_AGENT_CASES` 的每个键都在仓库 `agents.json` 的 `id` 里，期望值取自读出的清单，不手写。
- ④ `pnpm check` 退出 0（含 `typecheck` 覆盖两个 `.model.test.ts`、`lint`、`dead-code`、`duplicate-code`、`lint:deps`）。
- ⑤ giap-vps（父会话运行）：`pnpm lane:vps` 通过，custody 的完整 `pnpm test:docker` 经改过的入口跑完（证明 `docker` 转发不变），`pnpm test:deploy` 通过，`pnpm lane:vps:post` 发布到 PR。
- ⑥ 真实模型（必需，用户确认 2026-12-05）：父会话在经审查的最终 SHA 上运行恰好一次不带参数的 `pnpm ci:model <最终审查 SHA> <ref>`，证明重构后的 `managed-model.model.test.ts` 端到端仍然通过。理由：它只被 `model` 项目收录，`pnpm check` 只做类型和 lint，不执行它；第 6 组之前通道只能不带参数运行（`ci-vps-worker.ts:256`）。期望：两个文件都通过，`office-writer-docx`、`office-general-delegation` 阶段通过，`.run/issue82/model-<runId>/result.json` 含原有字段与值、`selection: null`、`cases` 为 `["office-writer/manual","office-writer/delegated"]`，另含 `office-docx.json`、`office-delegation.json`、`browser-health.json`，零浏览器错误，资源清理完成。带标识的分支不在这次运行里，最早在 6.2 真实执行。
- PR 预算：`scripts/pr-diff-lines.sh origin/main HEAD` 不超过 400（含本块 40 行；估算：入口约 15、登记表约 45、运行函数模块约 20、`managed-model` 约 45、`deployment-isolation` 约 4、两个集成测试约 80、替身约 3、插件 README 约 12，连同本块合计约 260）；超出就停下报告，不加豁免标签。

Non-goals (5.2): 受信通道的 `--agents`（第 6 组）；`platform/test/README.md` 的 test:model 段和花费规则（5.3）；新增任何用例（第 7、8、10 组，17.3、17.4）；拆分 `managed-model.model.test.ts` 的共用置备或改 `runOfficeWriterScenario`；改 `deployment-isolation` 用例本身；`.env.example` 登记内部变量；改 `docker`、`dsh-api`、`first-run` 的参数语义。
Review focus (5.2): 选择是否只在 `import.meta.main` 里解析、密钥检查是否仍最先；继承变量是否在两条启动路径上都被清除或覆盖；四条消息是否在 `known` 列表里且不回显参数；带选择时跳过的阶段是否不再出现在 `result.json`，不带选择时 `result.json` 原有字段与值是否不变；登记表的阶段名是否与现有字符串逐字相同；`RUNNERS` 是否只在 `model-agent-runners.ts`、与登记表的双向相等是否由集成测试检查；四条消息是否只在 `MODEL_SELECTION_MESSAGES` 里有字面量；`docker` 转发是否逐字未变。

Risk packs (5.3): fixture level expanded（与 issue 建议一致）。selected - Documentation（`platform/test/README.md` 是 `pnpm test:model` 选择方式和花费规则的唯一说明处，`scripts/README.md:203` 只写通道的 `--agents`，不重复；每句都对着代码核对，见证据 ①）、花费（`model-budget`：真实模型运行花额度，规则写错会让 PR 少跑或多跑）、测试证据（带标识的受信运行，见 ③）；not selected - 平台代码、测试代码、`scripts/`、Public API、Config、镜像、关键路径、`.github/workflows/`。

- 改动只在 `platform/test/README.md`：
  - 在 test:model 段开头那段（`:43`）之后加一段「Agent 选择」：`pnpm test:model <id>…` 的标识取自 `plugins/office-agents/agents.json`；只跑这些 Agent 在 `MODEL_AGENT_CASES`（`scripts/model-agents.mjs`）里登记的用例，按登记表顺序，每个 Agent 先手动后委派；带标识时不跑工作区字节、权限档位（`managed-model.model.test.ts:171,185`）和 Yolo 隔离（`deployment-isolation.model.test.ts:39`，测试记为 skipped）；只有不以 `-` 开头的位置参数是 Agent 标识，以 `-` 开头的选项照常转给 vitest（`scripts/verify-browser-runtime.mjs:405-409`）；委派用例登记在被委派的专业 Agent 下（`scripts/model-agents.mjs:5-6`），所以 `pnpm test:model office-general` 只跑综合办公自己的手动用例，不覆盖委派；未知、重复或没有登记用例的标识在资源创建前失败，消息取自 `MODEL_SELECTION_MESSAGES`；缺密钥最先失败；不给标识跑全部。受信通道 `pnpm ci:model <sha> <ref> --agents=<id,…>` 把同一选择传到 giap-vps，细节在 `scripts/README.md`（只链接，不重复）。
  - 同一段写花费规则（design 决定 7）：PR 跑它改动的 Agent；共享改动（综合办公的路由表、委派名单和人设，共享 Skill 和 Skill 布局，镜像 Python 库）不带标识跑全部（「委派名单和人设」见 Decisions (5.3)）；阶段结束前不带标识跑一次全部；开发与生产用同一个管理员模型（`deepseek-v4.1-flash`，`managed-model.model.test.ts` 保存的管理员配置），不在其他模型上重跑。
  - `## Evidence required: Real model tool` 的 Command 行加上带标识的形式。
  - 不写全量运行的不稳定和逐用例验收：那是 #961 一次性的用户决定，规则归 #962。
- ① 逐句核对：PR 描述列出新段每个事实对应的代码位置（选择解析 `scripts/model-agents.mjs:85-103`，入口 `scripts/verify-browser-runtime.mjs:400-406`，登记表顺序 `managed-model.model.test.ts:34-45`，两处跳过，模型名）。
- ② `pnpm fmt:check` 通过；`bash scripts/docs-only-diff.sh` 认定为文档改动（`platform/test/*.md` 不在 `plugins/`、`images/` 下），所以不要求车道。
- ③ 真实模型（任务行的验证）：本地 `pnpm test:model` 只在受信 Linux 上跑，所以经受信通道在 `<经审查的最终 SHA>` 的 checkout 里（`scripts/README.md:203`）运行 `pnpm ci:model <SHA> refs/heads/codex/issue-789-model-budget --agents=office-writer,office-general`。
  - 镜像：为免在 VPS 上原地构建，先在同一 SHA 上跑 `pnpm lane:vps`（文档改动本不要求，这里只为得到三个角色的镜像；通过后照常 `lane:vps:post`，多一份 Docker 证据无害）。车道因与本 PR 无关的原因失败时停下回到用户，不改用别的镜像来源。保留车道暂存，装 `~/.config/dsh-team/verification-images/<SHA>.json`（核对三个角色），每次运行前确认它存在（`scripts/README.md:205`：缺失会静默改为原地构建）。
  - 期望结果（照 6.1–6.2 ⑧ 的先例；VPS 上只用只读命令）：Actions run 结论 success，日志最后的 `serve` 收据为 `"command":"pnpm test:model office-writer office-general"`；owner `result.json` 为 `exitCode 0`、`cleanupComplete true`；本地 `.run/ci-model/<invocation>/invocation.json` 的 `approval.agents` 为 `["office-writer","office-general"]`；VPS 的 `ci/<invocation>/evidence/` 下有 `model-<runId>/`，没有 `yolo-isolation-*`，其中有 `office-docx.json`（writer 手动）、`office-delegation.json`（writer 委派）、`office-general.json`，没有其他 Agent 的文件；`result.json` 含 `selection: ["office-writer","office-general"]` 和 `cases: ["office-writer/manual","office-writer/delegated","office-general/manual"]`，没有 `absentBefore`、`exactFileAfter`、`wrongContentRejected`（`managed-model.model.test.ts:262-275`）；Actions 日志的 vitest 汇总里 `deployment-isolation` 为 skipped。
  - 次数：首次加至多 1 次非代码原因的重试（10.1–10.2 ⑨ 的分类；本 PR 不改代码，所以没有修正一次）。重试用同一 SHA、新 ref `refs/heads/codex/issue-789-model-budget-2`；其他失败停下回到用户。最后一次尝试结束后才移除映射、车道暂存和 codex ref。
- PR 描述：`## Runtime evidence` 写 ③ 的运行（Actions run、invocation、上面各项事实）和车道；issue 验收标准里「文档改动写明 review-only 的理由」由这次真实运行取代（先例 2.3 ③）。「未测试」写明：不带参数的全量运行（#962）、停用路由用例（第 17 组，尚不存在）、其余八个 Agent 的选择。
- PR 预算：本块约 25 行，README 约 10 行，合计远低于 400。

Decisions (5.3):

- 共享改动包含综合办公的委派名单和人设（design 决定 7 原文只写「综合办公的路由表」）：委派用例登记在被委派的专业 Agent 下（`scripts/model-agents.mjs:5-6`），只选 `office-general` 只跑它的手动用例；而 #800 的四次人设修正（10.1–10.2 的决定记录）说明只改人设就会让专业 Agent 的委派用例失败。所以这三项都按共享改动跑全部。

Non-goals (5.3): 改任何代码或测试；改 `scripts/README.md` 的通道说明；全量运行的不稳定（#962）；给任务行勾选（阶段末文档批次）；`plugins/office-agents/README.md`（5.2 已改）。

## 6. 受信模型通道传递 Agent 选择（`scripts/ci-vps-run.mjs`、`scripts/ci-vps-owner.mjs`、`scripts/ci-vps-invoke.mjs`）

依赖：第 2、5 组。

- [ ] 6.1 先写失败用例（`platform/test/ci-vps-owner.integration.test.ts` 同处）：`pnpm ci:model <sha> <ref> --agents=<id>[,<id>…]` 的选择写入请求文件，并绑定进该 SHA 的一次性能力；标识不在该 SHA 的 `plugins/office-agents/agents.json` 里、重复、格式不对，或能力里的选择与请求不一致时，在签发能力和任何 VPS 动作之前拒绝；验证：拒绝用例在现有脚本上失败
- [ ] 6.2 实现：受信端只按能力绑定的选择运行 `pnpm test:model <ids>`，不带 `--agents` 时运行全部；`.github/workflows/model.yml` 不改，若实现发现必须改 `.github/workflows/`，PR 描述按 AGENTS.md 标明；更新 `scripts/README.md`；验证：6.1 通过，`pnpm test:integration platform/test/ci-vps-owner.integration.test.ts platform/test/ci-vps-worker.integration.test.ts` 通过，一次 `pnpm ci:model <sha> <ref> --agents=office-writer` 的证据只含 `office-writer` 的用例

Suggested fixture level: expanded - 改受信调用通道的输入和授权边界
Minimal mergeable slice: atomic - 拒绝用例和实现同一 PR，授权检查不能晚于新参数落地

Risk packs (6.1–6.2): fixture level expanded（与 issue 建议一致）。selected - 授权边界（受信模型通道的一次性能力就是 owner 经操作方 SSH 写进 0700 调用目录的 `approval.json`（`scripts/ci-vps-owner.mjs:280,288`），worker 逐项校验（`platform/test/ci-vps-worker.ts:75-107`）；选择进了能力就不能再放宽；不在 AGENTS.md Critical Paths 表里，但 PR 的 Risk 段写明这是受信通道的输入边界，owner 和 worker 的改动行请人工逐行看）、失败关闭（读不懂、为空或版本不配的选择一律拒绝，不退化为运行全部）、Canonicality（标识只经 `scripts/model-agents.mjs` 的 `selectModelAgents` 校验，消息只取 `MODEL_SELECTION_MESSAGES`）、版本错配（`pnpm ci:model` 运行工作树里的 `ci-vps-run.mjs`（`package.json:47`），owner 却来自 `<sha>`（`ci-vps-run.mjs:16,69`））、花费（一次真实模型运行）。not selected - 平台运行时代码、镜像、`.github/workflows/`（`model.yml` 只由 push 触发、没有输入，`.github/workflows/model.yml:3-5,33-36`，不改）、custody（`pnpm verify:docker` 不碰）、OIDC 身份校验（`ci-vps-identity.ts:30-44` 的 claims 不含选择，不改）、Config（`.env.example` 不改）、关键路径。
Governing invariant (6.1–6.2): 受信端运行的 Agent 选择只有一个来源：owner 在签发前写进 `approval.json` 的 `agents`（`null` 表示全部；否则是非空、已按该 SHA 的清单和登记表校验过的标识数组）。worker 在 `execute` 开始时把它和 `sha` 一起读一次，原样作为 `pnpm test:model` 的位置参数。下列情况下 `pnpm ci:model` 都以非零退出，而且发生在 owner 的第一条外部命令（`git`、`gh`、`ssh`、`ssh-keygen`）之前：请求里的选择语法不对；标识不在该 SHA 的 `agents.json` 里；标识重复；标识没有登记用例；该 SHA 的 owner 与本次客户端不是同一份（它不会绑定选择）。读不懂或为空的选择一律拒绝，从不变成运行全部。
Build shape (6.1–6.2):

- 现状：
  - 入口 `scripts/ci-vps-run.mjs`：位置参数 `[sha, ref, rerun]`（`:7`），第三个只能是 `--rerun=<id>`；`process.argv.length > 6`（`:12`）放过了一个不检查的第四个参数（预先存在的缺陷，本任务重写参数解析时一并修正，见 ④）。它用 `git show <sha>:scripts/ci-vps-owner.mjs` 读出该 SHA 的 owner（`:16-21`），`mkdir` 本地目录 `.run/ci-model/<invocation>/`（`:25`），写 `request.json` = `{ invocation, sha, ref, rerun, repositoryRoot }`（`:26-29`，0600、`wx`），再写 owner 和 `git show <sha>:scripts/probe-browser-receipt.mjs`（`:30-39`，owner 在 `:6` 按相对路径导入它）。随后以白名单环境在独立会话里启动 owner（`:41-74`），最后读 owner 的 `result.json`，核对 `invocation`、`sha`（`:107-109`）。
  - owner（来自 `<sha>`）先检查请求文件的路径、属主、权限和大小（`:9-19`），再解构五个字段并逐个按正则校验（`:20-30`），多余字段被忽略。`prepare()`（`:207-330`）依次做这些事：本地 `git rev-parse`（`:208`）；`gh api`（`:210`）；`ssh -G`（`:214`，只读本地配置）；第一个 VPS 动作，读主机公钥（`:221`）；`ssh-keygen`（`:228`）；构造 `approved`（`:239-250`），写本地 `invocation.json`（`:251-255`，含 `approval`）；`git archive <sha>` 受信文件表（`:256-277`）；远端 `mkdir`（`:280`）；写 `approval.json`（`:288`）；强制命令 `restrict,…,command="… serve <invocation>"`（`:292`）；执行单元（`:305-308`）；发布 GitHub secret（`:325`）。`result.json` 只有 `invocation, sha, phase, cleanupComplete, exitCode`（`:554-560`）。
  - 能力的读取方：worker 的 `approval()`（`ci-vps-worker.ts:75-107`）检查目录私有、九个字符串字段、仓库、`sha` 和 `expiresAt`。Actions 一侧只经 `ci-vps-invoke.mjs` 把 OIDC 令牌写进 SSH 标准输入（`:72,82`）；强制命令只接受 `verify`（`ci-vps-worker.ts:324`）；`model.yml` 没有输入。所以 Actions 送不进任何选择。今天能力里没有哈希，各字段都按值比对（`ci-vps-identity.ts:30-44`）。`approval.json` 只有操作方本人能经 SSH 改写，哈希不跨任何信任边界，本任务也不加。
  - 受信端：`execute()` 开始时读一次 `approval()`（`:237`）；驱动脚本用白名单环境（`:248`）执行 `spawnSync('pnpm',['test:model'])`（`:251`），不带参数，所以今天总是运行全部。
  - `pnpm test:model <ids>`（#788）：入口在 `import.meta.main` 里先删掉继承的 `DSH_TEAM_MODEL_AGENTS`（`verify-browser-runtime.mjs:402`），再以不带 `-` 的位置参数调用 `selectModelAgents`（`:406-407`），在 `prepare()`（`:414`）之前拒绝。`selectModelAgents(ids, manifest)`（`model-agents.mjs:46-54`）的顺序是：读清单 → `unknownAgent` → `duplicateAgent` → `noAgentCase`。空数组返回 `[]`（全部），不读清单（`:47`）。默认清单路径由模块 URL 解析（`:24`），暂存在 `.run/ci-model/<invocation>/` 的副本会解析到不存在的路径，所以 owner 必须显式传清单路径。
  - 按 SHA 读文件的先例是 `git show <sha>:<path>`（`ci-vps-run.mjs:16,31`；`check-pr-range.sh:39` 读 `<commit>:plugins/office-agents/agents.json`）。标识文法：清单里任何 `id` 不满足 `^[a-z0-9]+(-[a-z0-9]+)*$` 时，`lint:pr` 把整个清单判为读不懂（`check-pr-range.sh:45,56`）。
- `scripts/model-agents.mjs` 新增导出 `MODEL_AGENT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/`，与 `check-pr-range.sh:45` 是同一文法。那一行在 `node -e` 里，技术上可以改成 `import()`，但它是另一道 block 级门禁，3.1 钉定了它在 bash 3.2 下的引用写法，自检在 `scripts/test-guardrails.sh:573` 起的沙盒里跑它；本 PR 不碰它，它作为已知的第二份副本保留。两份不一致时都失败关闭：本文法更严，清单里的标识在命令行就被判用法错误；更宽，被放过的标识也进不了经 `lint:pr` 合入的清单，owner 以 `unknownAgent` 拒绝。`ci-vps-run.mjs` 从同目录导入它，worker 经 `../../scripts/model-agents.mjs` 导入，owner 的受信文件表（`ci-vps-owner.mjs:256-273`）加入 `scripts/model-agents.mjs`。`selectModelAgents` 和四条消息不改。
- 命令行（`ci-vps-run.mjs`）是 `pnpm ci:model <sha> <ref> [--rerun=<run-id>] [--agents=<id>[,<id>…]]`：
  - `<sha>`、`<ref>` 的规则不变。之后至多两个参数，顺序不限，每个必须恰好匹配 `--rerun=[1-9][0-9]*` 或 `--agents=<列表>`。
  - 以下都是用法错误：同一旗标出现两次；第五个参数；`--agents` 和值分成两个参数。
  - `<列表>` 用逗号分隔，至少一项，每项满足 `MODEL_AGENT_ID`。`--agents=`、首尾或连续逗号、大写、下划线、路径字符都是用法错误。
  - 用法消息改为 `Usage: pnpm ci:model <reviewed-full-sha> <full-branch-ref> [--rerun=<run-id>] [--agents=<id>[,<id>…]]`，与 `:14` 一样在任何 `git` 之前抛出。
  - 重复标识语法合法，由 owner 拒绝。
- 只有带 `--agents` 时，`ci-vps-run.mjs` 才在 `mkdir`（`:25`）之前多做下面两步。任一步失败都直接抛出，不建本地目录。
  1. 版本一致：`<sha>` 的 owner（`:16` 已读出）必须与本 checkout 的 `scripts/ci-vps-owner.mjs`（按模块 URL 读）逐字节相同，否则抛 `Reviewed operator source differs from this checkout; --agents needs a checkout of the reviewed SHA`。理由：owner 忽略不认识的请求字段（`:20-22`），`<sha>` 早于本改动时会静默运行全部。签发前能证明「这个 owner 会绑定选择」的办法里，逐字节相同最简单。
  2. 读 `git show <sha>:scripts/model-agents.mjs` 和 `git show <sha>:plugins/office-agents/agents.json`，失败抛 `Reviewed Agent selection unavailable`。`mkdir` 之后，两者照 `probe-browser-receipt.mjs` 的写法以 0600、`wx` 存为 `model-agents.mjs`、`agents.json`。`request.json` 加 `agents` 字段：标识数组，顺序同命令行。
  - 不带 `--agents` 时没有 `agents` 字段，不暂存这两个文件，也不做版本比较，请求字节与今天相同。
- owner 的改动放在 `:32` 之后、`prepare()` 之前，也就是任何外部命令之前：
  - `agents` 为 `undefined` 时绑定 `null`；否则它必须是非空的字符串数组，不然抛现有的 `Invalid operator request`。
  - 然后 `await import('./model-agents.mjs')` 导入暂存的该 SHA 副本（与 `:6` 同目录），先用这个副本的 `MODEL_AGENT_ID` 检查每一项，不符抛 `Invalid operator request`，于是能进能力的标识一定能通过同一 SHA 的 worker 检查，worker 是否接受只取决于审查过的代码；再调用 `selectModelAgents(agents, join(local, 'agents.json'))`，原样抛出它的消息（`manifestUnreadable`、`unknownAgent`、`duplicateAgent`、`noAgentCase`）。owner 里不另写这些字面量。只在带选择时才动态导入，不带选择的运行不需要暂存的模块。
  - 拒绝方式与 `:30` 的现有拒绝相同，是顶层抛出：不写 `result.json`、`invocation.json`，不调用任何 `git`、`gh`、`ssh`、`ssh-keygen`。操作方在转录的 `operator.log` 里看到这一条消息，接着前台在 `:107` 读不到 `result.json`，以 1 退出。今天的无效请求也是这样结束，本任务不改前台这条失败的文字。
  - 绑定：`approved`（`:239-250`）加 `agents`（`null` 或校验后的数组），于是随 `:288` 进入 `approval.json`，随 `:253` 进入本地 `invocation.json`。`result.json`（`:554-560`）不变，前台 `:107-110` 也不变。
- 任务行要求的第四种拒绝「能力里的选择与请求不一致」：受信端只有能力这一个来源，Actions 送不进选择，所以两份独立副本只可能是工作树客户端写的请求和 `<sha>` 的 owner 签发的能力。它由签发前的版本一致检查实现：owner 与本 checkout 逐字节相同，就一定按本 checkout 的规则绑定请求里的选择。不加事后核对：版本一致之后它只是重复，而且没有一个它能抓住、签发前检查抓不住的场景。用例在 ④：(a) 行证明 owner 不同就拒绝，(c) 行证明「客户端写请求 → 暂存该 SHA 的文件 → owner 导入暂存副本并读暂存清单」整条链。owner 夹具里没有这一行，因为夹具运行的 owner 就是本仓库这一份，造不出不一致。
- worker（`ci-vps-worker.ts`）：
  - `approval()` 加一项检查：`agents` 必须是 `null`，或者是非空数组、每项都是满足 `MODEL_AGENT_ID` 的字符串。字段缺失、`[]`、字符串和其他类型都抛 `Invalid approval`（与 `:95-96` 同一条消息），结果与现有 `invalid-approval` 用例相同：没有阶段，`execution.json` 为 `{ exitCode: 1 }`，零命令。
  - 返回类型是局部的 `VpsApproval & { readonly agents: readonly string[] | null }`，`ci-vps-identity.ts` 的 `VpsApproval` 不改。
  - 这里不查重复：owner 已经拒绝过，checkout 里的 `pnpm test:model` 也会在置备前以 `duplicateAgent` 拒绝。
  - 驱动脚本（`:247-253`）的参数改为 `['test:model', ...<JSON.stringify(approved.agents ?? [])>]`，只用 `:237` 读出的值，不再读 `approval.json`、环境变量或环境文件。子进程环境白名单（`:248`）不变，不加 `DSH_TEAM_MODEL_AGENTS`。
  - `serve` 打印到 Actions 日志的最后一行收据（`:338`）今天写死 `command: 'pnpm test:model'`。改为 `pnpm test:model` 后接能力里的标识，以空格分隔（`serve` 在 `:326` 已读出同一个 `approval()`）；`agents` 为 `null` 时字符串不变。owner 只取收据的 `vpsCleanupComplete`、`failures`、`exitCode`（`ci-vps-owner.mjs:89-103`），不读 `command`。checkout 里的入口随后用该 SHA 的清单和登记表再校验一遍（`verify-browser-runtime.mjs:406-407`）。
- 签发后无法放宽选择，原因有三：`approval.json` 在执行单元启动（`:305`）和发布通道（`:325`）之前写好，`execute` 只读一次；Actions 一侧只能送令牌；能改 `approval.json` 的只有操作方本人的 SSH，本来就在信任边界之内。
- `scripts/README.md` § Restricted real-model lane and browser rescue（`:178-182`）加一段，写这些内容：
  - 语法和文法；带 `--agents` 时必须在 `<sha>` 的 checkout 里运行。
  - 每条拒绝和它发生的时刻。
  - 能力里的 `agents` 是受信端唯一的来源，以位置参数传给 `pnpm test:model`；不带旗标时运行全部。
  - `invocation.json` 的 `approval.agents` 记录绑定的选择。

  Sibling surfaces (6.1–6.2): 下列文件不改：`scripts/ci-vps-invoke.mjs`（只送令牌）、`.github/workflows/model.yml`、`platform/test/ci-vps-identity.ts`、`scripts/verify-browser-runtime.mjs`、`selectModelAgents`、`MODEL_SELECTION_MESSAGES`。`platform/test/model-entry.integration.test.ts` 已有 `ci-vps-run.mjs` 的参数用例（`:122-140`），新的命令行用例也放在这里。`ci-vps-worker.integration.test.ts:151` 以 `runOwnerScenario('valid-execution-failure', result.final?.text)` 调用 owner 夹具，新参数加在后面，这处调用不改。`ci-vps-proxy-fixture.ts:150-165` 在 `execute` 模式也写 `approval.json`，同 PR 加 `agents: null`，它的用例不改；`browser-build-fixture.ts:186-191` 只跑 `finalize-locked`，不读能力。PR 边界：issue 只点名三个脚本，但受信端在 `ci-vps-worker.ts`，还要改两个夹具和 `model-agents.mjs`；6.2 的验证命令本来就点名了 worker 用例。PR 描述写明这一点。
  Must preserve (6.1–6.2): 不带 `--agents` 时下列都不变：`request.json` 的字节、owner 的外部命令序列、`approval.json` 原有字段（只多一个 `agents: null`）、驱动参数 `['test:model']` 和环境白名单、`serve` 收据的 `command` 字符串。任何时候 owner 的 `result.json` 和前台的身份核对都不变。`--rerun` 的语义不变。现有 owner、worker 用例逐字不变并且通过。凭据、令牌和 `DMXAPI_KEY` 不进任何新收据或参数（`ci-vps-worker.ts:250-252` 的脱敏不变）。

Required evidence (6.1–6.2):

- ① 红：本机，只改测试和夹具，脚本不动。`pnpm test:integration platform/test/ci-vps-owner.integration.test.ts platform/test/ci-vps-worker.integration.test.ts platform/test/model-entry.integration.test.ts` 失败，下面标「红」的用例各自因所述原因失败；PR 附这次红输出和改动后的绿输出。
- ② owner 用例（`ci-vps-owner.integration.test.ts`，夹具 `ci-vps-owner-fixture.ts`）：
  - 夹具改动：
    - 签名改为 `runOwnerScenario(mode, hostFinal?, agents?: unknown)`；第三个参数存在时，原样写进 `request.json` 的 `agents`。
    - 每次都在本地目录写合成清单 `agents.json` = `{"agents":[{"id":"office-writer"},{"id":"office-absent"},{"id":"office_bad"}]}`。`office-absent` 在清单里却没有登记用例，10.2 之后依然如此；`office_bad` 在清单里却不满足 `MODEL_AGENT_ID`。
    - owner 从仓库直接运行，动态导入会解析到仓库的 `scripts/model-agents.mjs`。
    - `ssh … cat >` 分支（`:76`）把写往 `approval.json` 的标准输入另存一份，结果加 `approval` 字段。
    - `events.jsonl` 不存在时 `events` 取 `[]`，今天 `:278` 在这里会抛错。
  - 绑定（红）：不带第三个参数时，送出的 `approval.agents` 为 `null`；传 `['office-writer']` 时为 `['office-writer']`。
  - 拒绝（红，表驱动）：
    - `['office-unknown']` → `unknownAgent`
    - `['office-writer','office-writer']` → `duplicateAgent`
    - `['office-absent']` → `noAgentCase`
    - `['office_bad']` → `Invalid operator request`（没有 `MODEL_AGENT_ID` 检查时会得到 `noAgentCase`）
    - `[]`、`'office-writer'`、`[1]`、`null` → `Invalid operator request`

    每行断言：退出 1；输出含导入的消息或该固定文字；`result` 不存在；`events` 为 `[]`；`approval` 不存在；`githubSecretAbsent` 为真。主要证据是 `result` 不存在：`prepare()` 一旦开始，`:546-560` 的 `finally` 必写 `result.json`，只有顶层抛出能跳过它；`events` 只是辅证，夹具的 `git`、`ssh-keygen`、`gh api`、`ssh -G` 和读主机公钥都不记事件（`ci-vps-owner-fixture.ts:47-58,70,73`）。今天的 owner 忽略这个字段，把夹具场景整个跑完，所以每行都失败。

- ③ worker 用例（`ci-vps-worker.integration.test.ts`，夹具 `ci-vps-worker-fixture.ts`）：
  - 夹具改动：
    - 加 `WorkerRun.agents?: unknown`。键存在时原样写进 `approval.json`（值为 `undefined` 时字段缺失）；键不存在时写 `null`。
    - 键存在时，照 `imageCanary`（`:256-264`）的做法在继承环境和环境文件里放 `DSH_TEAM_MODEL_AGENTS=office-general`。
    - `parseCalls`（`:296-314`）加 `agents: value.env.DSH_TEAM_MODEL_AGENTS`。
  - 只按能力运行（红）：`agents: ['office-writer']` 时，`driverCalls(result)` 恰有一项，`args` 为 `['test:model','office-writer']`，`agents` 为 `undefined`，`execution` 为 `{ exitCode: 0, phase: 'driver' }`。今天的参数是 `['test:model']`。
  - 不带选择（保持）：现有 `driver-success` 用例加一条断言，驱动 `args` 恰为 `['test:model']`。
  - 读不懂的能力（红，表驱动）：`agents` 缺失、`[]`、`'office-writer'`、`['--reporter=verbose']`、`['Office-Writer']`。每行的结果与 `invalid-approval`（`:61-71`）相同：没有 `phase`，`execution` 为 `{ exitCode: 1 }`，`calls` 为 `[]`。
- ④ 命令行用例（`model-entry.integration.test.ts`）：
  - `:122-130` 的表改为断言 stderr 含 `Usage:`，并加这些行：`--agents=`、`--agents=office-writer,`、`--agents=,office-writer`、`--agents=office-writer,,office-general`、`--agents=Office-Writer`、`--agents=office_writer`、`--agents=../office-writer`、`--agents` `office-writer`（两个参数）、`--agents=office-writer` `--agents=office-general`、`--rerun=1` `--rerun=2`。其中现有的 `'unexpected'` 行和 `--rerun=1 --rerun=2` 今天会走到 `Reviewed operator source unavailable`（`:12` 放过第四个参数），是红；其余今天已经是用法错误，作保持证据。
  - 接受（红）：`--agents=office-writer`、`--agents=office-writer,office-general --rerun=1`、`--rerun=1 --agents=office-writer` 都走到 `Reviewed operator source unavailable`，stderr 不含 `Usage:`（同 `:132-140`）。前两行今天是用法错误（第三个参数不是 `--rerun`），是红；第三行今天已经通过（`:11-12` 放过第四个参数），只作保持证据。
  - 签发前的版本、暂存和端到端检查（红）：临时 git 仓库建在 `realpath(mkdtemp(…))` 下（同 `ci-vps-owner-fixture.ts:206`；git 给出的仓库根与 owner 的 `process.cwd()` 必须一致，`ci-vps-owner.mjs:28`）。以真实的 `scripts/ci-vps-run.mjs` 运行，`cwd` 为临时仓库，`PATH` 只含一个指向 `/usr/bin/git` 的符号链接，不放假的 `gh`、`ssh`。表驱动四行，都运行 `--agents=office-writer`：
    - (a) 只提交一份与本仓库不同的 `scripts/ci-vps-owner.mjs` → stderr 含版本不一致消息。
    - (b) 提交 `scripts/ci-vps-owner.mjs` 和 `scripts/model-agents.mjs` 的逐字副本，不提交 `plugins/office-agents/agents.json`；工作区另有一个未提交的 `agents.json`（含 `office-writer`）→ `Reviewed Agent selection unavailable`。
    - (b′) 提交 owner 的逐字副本和 (c) 的已提交清单，不提交 `scripts/model-agents.mjs` → `Reviewed Agent selection unavailable`。
    - (c) 端到端：提交 owner 的完整导入闭包的逐字副本——`scripts/ci-vps-owner.mjs`、`scripts/probe-browser-receipt.mjs`（owner 唯一的静态相对导入，`:6`；它自己只导入 Node 内置模块）、`scripts/model-agents.mjs`（动态导入；只导入 `node:fs`、`node:url`）——以及 `plugins/office-agents/agents.json` = `{"agents":[{"id":"office-general"}]}`；然后把工作区的 `agents.json` 改成 `{"agents":[{"id":"office-general"},{"id":"office-writer"}]}`，不提交。断言：退出 1；输出（前台转录的 `operator.log`）含 `MODEL_SELECTION_MESSAGES.unknownAgent`；`.run/ci-model/` 下恰有一个调用目录，其 `request.json` 含 `"agents":["office-writer"]`；该目录没有 `result.json` 和 `invocation.json`。设计目的是让客户端的每一种误读都能通过客户端、进入 `prepare()`，从而有多条断言同时失败：工作区清单和正在运行的 checkout 的清单（`plugins/office-agents/agents.json` 今天是 `office-general`、`office-writer`）都含 `office-writer`，而 `office-writer` 在登记表里有用例（`model-agents.mjs:9-14`），所以读错清单的 owner 会通过全部检查。已提交的 id 不必有登记用例：真实登记表只有 `office-writer`，不存在「有用例又不是 `office-writer`」的 id；而 `selectModelAgents` 只对选中的 id 查 `noAgentCase`，`unknownAgent`（`:49`）先于 `noAgentCase`（`:51-52`）触发，正确行为下后者不会被走到。

    (a)(b)(b′) 退出 1，临时仓库里没有 `.run`。四行今天都是用法错误。不需要假的 `gh`、`git`、`ssh`：(c) 的拒绝发生在 owner 的任何外部命令之前；变异后 owner 若进入 `prepare()`，`git rev-parse`（`:208`）在本地成功，接着 `gh api`（`:210`）因 `PATH` 里没有 `gh` 而失败，早于第一个 `ssh`（`:214`），`finally` 写出 `result.json`，用例失败，整个过程不联网。

- ⑤ 变异：一次性、不提交，每个跑对应的测试命令，红输出贴进 PR。
  - M1 去掉绑定（`approved` 不加 `agents`）→ ② 绑定用例的 `approval.agents` 断言失败（`undefined`）。worker 侧由 ③「字段缺失」一行保证不会退化为全部。
  - M2 接受未知标识（owner 只查形状，不调用 `selectModelAgents`）→ ② 的 `unknownAgent`、`duplicateAgent`、`noAgentCase` 三行进入 `prepare()`：消息、`result` 不存在、`approval` 不存在三条断言失败（`office_bad` 行仍被 `MODEL_AGENT_ID` 拒绝）。
  - M3 跳过重复检查（owner 用 `[...new Set(agents)]` 校验并绑定）→ ② 的 `duplicateAgent` 行进入 `prepare()`：消息、`result` 不存在、`approval` 不存在三条断言失败。
  - M4 受信端不按能力（驱动参数改为 `['test:model', ...(process.env.DSH_TEAM_MODEL_AGENTS?.split(',') ?? [])]`；驱动脚本在 `loadEnvFile` 之后，能读到环境文件里的值）→ ③「只按能力运行」的 `args` 断言失败（得到 `['test:model','office-general']`）。
  - M5 空选择放宽为全部，分三处各做一次：(a) owner 改用 `agents?.length` 判断 → ② 的 `[]` 行绑定 `null` 并进入 `prepare()`，消息和 `result` 不存在两条断言失败；(b) worker 把 `[]` 当 `null` → ③ 的 `[]` 行的 `phase`、`execution`、`calls` 三条断言失败；(c) 命令行把 `--agents=` 当作没有旗标 → ④ 该行走到 `Reviewed operator source unavailable`，`Usage:` 断言失败。
  - M6 去掉版本一致检查 → ④ (a) 行改报 `Reviewed Agent selection unavailable`（提交里没有 `model-agents.mjs`），消息断言失败。
  - M7 客户端不把 `agents` 写进 `request.json` → owner 绑定 `null`，进入 `prepare()`，在 `gh api` 失败后写出 `result.json`：④ (c) 行的 `request.json`、消息、没有 `result.json` 三条断言失败。
  - M8 客户端读临时仓库工作区的 `agents.json`，而不是 `git show <sha>:` → 暂存清单含 `office-writer`，owner 通过全部检查并进入 `prepare()`：④ (c) 行的消息、没有 `result.json` 两条断言失败；(b) 行暂存成功，随后因提交里没有 `probe-browser-receipt.mjs` 而以 `Reviewed receipt writer unavailable` 失败：消息断言失败；这次读取今天在 `mkdir` 之后（`ci-vps-run.mjs:31`），位置不变时没有 `.run` 的断言也失败。
  - M8′ 客户端按自己的模块 URL 读正在运行的 checkout 的清单（同 `model-agents.mjs:24` 的写法）→ 与 M8 相同，那份清单也含 `office-writer`：(c) 和 (b) 失败的断言同 M8。
  - M8″ 客户端从正在运行的 checkout 暂存 `model-agents.mjs`，而不是 `git show <sha>:` → (b′) 行暂存成功，随后同样以 `Reviewed receipt writer unavailable` 失败：消息断言失败（没有 `.run` 的断言是否也失败，同 M8 的说明）。
  - M9 owner 不做 `MODEL_AGENT_ID` 检查 → ② 的 `office_bad` 行得到 `noAgentCase`，只有消息断言失败（仍是顶层拒绝，`result` 不存在）。
- ⑥ 绿：① 的命令通过；`pnpm check` 退出 0。
- ⑦ giap-vps：改的不是文档，所以受信父会话在冻结的 head 上跑 `pnpm lane:vps <label> <sha> <branch>` 和 `pnpm lane:vps:post <pr> <label>`。
- ⑧ 真实模型（必需，做法同 #868）：
  - 命令：⑦ 通过、审查完成后，父会话在该 SHA 的 checkout 里（版本一致检查要求）运行恰好一次 `pnpm ci:model <最终 SHA> refs/heads/codex/issue-790-agents --agents=office-writer`。`<ref>` 必须是 `refs/heads/codex/…`（`ci-vps-run.mjs:10`），不能用 `claude/` 分支。镜像按 `scripts/README.md:182` 用 ⑦ 车道的布局暂存映射，运行后删除。
  - 预算：每个经审查的最终 SHA 一次；本 issue 另外至多 2 次，只用于非代码原因的失败。算作证据的是 SHA 等于 PR 合并时 head 的那一次；每用一次在 PR 里记一次。不另跑不带参数的真实运行：不带参数的路径由 ③ 证明驱动参数逐字不变。
  - 期望结果：
    - Actions run 结论 success；日志最后的 `serve` 收据为 `"command":"pnpm test:model office-writer"`。
    - owner `result.json` 为 `exitCode 0`、`cleanupComplete true`；本地 `.run/ci-model/<invocation>/invocation.json` 的 `approval.agents` 为 `["office-writer"]`。
    - VPS 的 `ci/<invocation>/evidence/` 下有 `model-<runId>/`，没有 `yolo-isolation-*`。其 `result.json` 含 `selection: ["office-writer"]` 和 `cases: ["office-writer/manual","office-writer/delegated"]`，没有 `absentBefore`、`exactFileAfter`、`wrongContentRejected`（`managed-model.model.test.ts:262-275`）。
    - `execution.log` 显示 `managed-model` 通过、`deployment-isolation` 被跳过（`deployment-isolation.model.test.ts:39`）。
    - 读 VPS 证据只用只读命令。
  - 这是 5.2 带选择分支的第一次真实执行（tasks.md:300）。如果它因这个分支本身失败，按 5.2 的缺陷处理并回到用户，不在本 PR 里改 `managed-model.model.test.ts`。
- ⑨ PR：
  - 本块先作为 docs-only fixture PR 合入（父会话决定，先例 #866、#879），实现另开 PR，只含实现和测试。实现 PR 的 `scripts/pr-diff-lines.sh origin/main HEAD` 不超过 400，超出就停下报告，不加豁免标签。估算：`ci-vps-run.mjs` 约 35、owner 约 14、worker 约 10、`model-agents.mjs` 约 3、三个夹具约 35、三个测试文件约 175、README 约 8，合计约 280，按 25% 超支约 350。
  - `## Runtime evidence` 写 ①–⑧ 的命令、退出码和相关输出。
  - 写明没有测试的部分：真实 Actions 路径上读不懂的能力（只有夹具证明）；对真实旧 SHA 的版本错配（只有临时仓库证明）；`--rerun` 与 `--agents` 同用的真实运行；`serve` 收据的 `command` 改动（只由 ⑧ 的 Actions 日志证明）。
  - 残余风险，实现 PR 的 Risk 段写明：
    - N1：改动前的旧客户端接受 `<sha> <ref> --rerun=<n> --agents=<ids>`，它不检查第四个参数（`ci-vps-run.mjs:7,12`），会悄悄丢掉 `--agents`；新 owner 收到没有 `agents` 的请求，绑定 `null`，运行全部。版本一致检查拦不住，因为它在新客户端里。⑧ 通过 `invocation.json` 的 `approval.agents` 发现这种情况；按 ⑧ 的要求，从 `<sha>` 的 checkout 运行就是新客户端。
    - 版本一致检查只比较 owner。这之所以够用，是因为 worker 和 owner 在同一 PR 里改动，owner 又从同一 SHA 归档 worker（`ci-vps-owner.mjs:256-277`），owner 相同就意味着 worker 是同一版本。

Non-goals (6.1–6.2): 改 `model.yml` 或任何 workflow；改 OIDC 身份校验或 `VpsApproval`；给能力加哈希或签名；owner 拒绝后前台的失败文字（今天的无效请求同样以读不到 `result.json` 结束）；worker 按清单再校验（由 checkout 里的 `pnpm test:model` 做）；5.3 的花费规则文档；改 `selectModelAgents` 或它的消息；为不满足 `MODEL_AGENT_ID` 的标识开通道（`lint:pr` 已拒绝这种清单）；对早于本改动的 SHA 使用 `--agents`（被版本一致检查拒绝）；前台对 `result.json` 的事后选择核对；改 `check-pr-range.sh` 的文法副本。
Review focus (6.1–6.2): 每条拒绝是否都在 owner 的第一条外部命令之前（② 的 `result` 不存在）；空选择、缺字段和非数组在三层是否都被拒绝，而不是变成全部；worker 是否只用 `:237` 读出的值，驱动参数是否逐项来自能力；嵌进驱动脚本的 `JSON.stringify` 是否安全（标识已满足文法）；版本一致检查是否在 `mkdir` 之前、是否只在带 `--agents` 时生效；不带旗标时请求、外部命令序列和驱动参数是否逐字不变；消息是否只来自 `MODEL_SELECTION_MESSAGES`；受信文件表是否只多了 `scripts/model-agents.mjs`；owner 是否用暂存副本的 `MODEL_AGENT_ID` 先检查再绑定；`approval()` 的新检查同时作用于 `execute`（`ci-vps-worker.ts:237`）、`watch`（`:521`）和 `serve`（`:326`），三者共用同一份解析，合法能力在三处都必须通过，不合法的在三处都失败。

## 7. 文档类专业 Agent（`plugins/office-agents/`）

依赖：第 1–6 组。按 `pr-order`：每个任务是一个 PR，只加该专业 Agent 的预设、`skills/<agent-id>/`、清单条目（版本 1.0.0）、它在 `managed-policy-observer.js` 的八项检查和无联网工具检查、README 的预设表和验收表行，以及它的手动指定用例；不改综合办公。工具按 `office-agents` 规格的工具表（`agent-table-deviations` 已接受）。每个 PR 的 Docker 命令都是 giap-vps `pnpm test:docker platform/test/office-agents.docker.test.ts platform/test/managed-policy.docker.test.ts`，真实模型只跑该 Agent。

- [ ] 7.1 `office-proofreader`：人设按 design 决定 9；Skill `proofreading`；用例给预埋 5 处错误的 `待校对.docx`，第一轮检查回答含 5 处原文、原稿字节不变、无新文件、原生记录有 `proofreading` 加载调用；第二轮要求批注副本，检查多出一个可打开的 DOCX 且原稿字节不变；验证：`pnpm test`、上述 Docker 命令、`pnpm ci:model <sha> <ref> --agents=office-proofreader`
- [ ] 7.2 `office-minutes`：Skill `minutes-template`，DOCX 经 `build_docx`；用例由 `会议记录.txt` 生成纪要，检查每条待办含记录中的责任人、有 `minutes-template` 加载调用；验证：同上，`--agents=office-minutes`
- [ ] 7.3 `office-report`：Skill `report-structure`；用例由三份材料生成总结，检查含每份材料的一项关键事实、有 `report-structure` 加载调用；验证：同上，`--agents=office-report`
- [ ] 7.4 `office-event`：Skill `event-plan`；用例生成会务方案，检查议程项和每条分工的负责人、有 `event-plan` 加载调用；验证：同上，`--agents=office-event`

Suggested fixture level: compact - 每个预设是 bundle 内的新增数据，Skill 在自己的目录里，不改共享入口；用例走第 5–6 组已有的车道
Minimal mergeable slice: 7.1 单独合入（一个预设、一条手动用例、它的观察器检查，只跑 `office-proofreader`）；7.2–7.4 各自独立

Risk packs (7.1): fixture level expanded（issue 建议 compact；升级理由：第一个专业 Agent 会碰到今天按「两个办公预设」写死的六处，其中一处在关键路径 `images/dsh-user/` 下；手动用例第一次有两轮、文件集合和 Skill 加载判定）。selected - 测试证据（观察器八项检查、工具边界和用例判定都要先在集成项目里有通过与失败样例）、Canonicality（选预设的界面步骤、读取器的容器外壳各只有一份；办公预设的 Skill 表和禁用工具表各有固定的追加点）、关键路径（`images/dsh-user/catalog-check-agents.test.mjs` 是测试文件、不进镜像，但在 AGENTS.md Critical Paths 的路径下，需人工白盒审查，推迟到 Epic #780「需要项目方处理的事项」里的关键路径白盒审查条目统一签收（该条目的 `images/dsh-user/` 一行由父会话加上 #791 的 A）；A 的 PR 描述写明触及关键路径，并写「人工白盒审查推迟到 Epic #780，目前未通过」）、花费（真实模型预算）、Documentation（`plugins/office-agents/README.md`、`platform/test/README.md`）；not selected - 平台运行时代码、Public API、Schema、Config、数据迁移（已有卷不会得到新预设，见 Non-goals）、`images/dsh-user/` 的 Dockerfile 和清单、`.github/workflows/`。
Governing invariant (7.1): 新实例里 `office-proofreader`（材料校对，版本 `1.0.0`）是健康、非默认的原生预设，只挂 `skills/office-proofreader`。它实际生效的工具含文件读写、bash、Skill 加载和交付，不含后台任务、`build_docx`、联网搜索和网页抓取。观察器报告它的名称、版本、启用状态、人设哈希，报告的 Skill 为 `office-docx`、`proofreading`，判定逐项核对（观察器只读点名的 Skill；挂载恰为 `skills/office-proofreader` 由 `agents.test.js:201-214` 静态证明）。手动选它校对 `待校对.docx`：第一轮结束时，`/data/work` 的文件集合和每个文件的 sha256 与事前相同；回答（只计该回合 `assistant/message` 的文字）含 5 处预埋原文；原生记录有一次成功的 `proofreading` 加载。第二轮结束时，恰好多出一个可打开、字节与原稿不同的 `.docx`，它的非空段落按顺序含原稿的每一段，其余文件不变。`office-general`、`office-writer` 的预设行、摘要、版本和行为不变。
Build shape (7.1):

- 现状：下面六处按两个办公预设写死，第三个预设一加入就失败。
  1. `images/dsh-user/catalog-check-agents.test.mjs:10-11,32-45,85-86` 的期望串写死两个 id，而 `imageTree` 写进去的是仓库的 `agents.json` 和 `cordis.patch.yml`（`catalog-check-fixture.mjs:162-168`），所以 `pnpm test` 失败。
  2. `platform/test/user-image.docker.test.ts:797-807` 的倒序清单拒绝构建，期望串同样写死两个 id。
  3. `platform/test/managed-policy-bundle-read.ts:54` 写死 `ids.length !== 2`。
  4. `managed-policy-oracle.ts:68-75` 的 `SHIPPED_PRESET_IDS` 按精确集合比较（`:289-292`，`managed-policy-fixture.ts:625` 也用它核对读出的组成）；`:242-245` 要求每个办公预设的 Skill 恰为 `office-docx`、`official-writing`。
  5. 观察器 `managed-policy-observer.js:306` 对每个办公预设取这两个 Skill，`:338` 只对 `office-general`、`office-writer` 报 `office`。
  6. `managed-policy-fixture.ts:124` 的 `officeNames` 是字面量；该文件按 ESLint `max-lines` 计约 799 行（上限 800），不能加行。

  另一个缺口：工具边界今天只查「保留工具」子集（`RETAINED_TOOLS`，`:76-93`）和无联网工具（`:249-257`），规格要求工具「恰为」表中所列（`specs/office-agents/spec.md:36`），缺「不得出现」这一半。

  已核对、不受影响的部分：
  - `platform/src` 没有写死办公预设 id。强制关闭时，生成器按组成里的 insert 行停用整个 bundle（`platform/src/managed-config/generate.ts:147-148,174,205`）；`catalog-policy-fixture.ts:37-41` 的 `presetIds` 是精确集合，已能证明强制关闭时新预设不出现。
  - `scripts/check-pr-range.sh:76-77` 跳过合并基里没有的 Agent，新增 Agent 不需要旧版本。
  - `plugins/office-agents/package.json` 保持 `0.3.0`，所以 `images/dsh-user/preinstalled-versions.json:3` 和它的测试（`preinstalled-versions.test.mjs:40-47`）不变。
  - Dockerfile 整目录复制 `skills/` 并复制 `agents.json`（`images/dsh-user/Dockerfile:121-125`，目录模式在 `:145-148`）；`catalog-check.mjs agents`（`:155`）对按序追加的预设通过。所以镜像文件不改，但镜像内容随 bundle 变化，必须由车道重建。

- 拆分（已定，parent, 2026-12-07）：逐文件估算（证据 ⑨）一个实现 PR 约 815 行，超过 400。照 5.1 的先例（tasks.md:230：一个 issue 三个 PR，依次合入，不堆叠），本块先作为 docs-only fixture PR 合入（先例 #885、#886），实现再分三个 PR：
  - A「办公预设表与界面步骤」，`Part of #791`：消除上面六处写死，加禁用工具表，抽出选预设的界面步骤。不加预设，现有两个预设的结论不变。
  - B「校对用例判定」，`Part of #791`：回答文字读取、读取器外壳、`待校对.docx` 的生成和判定函数，带集成测试和一条 Docker 用例。同 5.1，此时还没有模型调用方。
  - C「材料校对 Agent」，`Closes #791`：预设、Skill、清单、README，三张表各加一行，用例登记和模型夹具。

  A 可以改 `images/dsh-user/catalog-check-agents.test.mjs`（已定，parent, 2026-12-07）：这是 issue「不改 `images/dsh-user/`」的唯一例外，只改测试文件、不改镜像；它在关键路径下，需人工白盒审查，推迟到 Epic #780「需要项目方处理的事项」里的关键路径白盒审查条目统一签收（该条目的 `images/dsh-user/` 一行由父会话加上 #791 的 A）；A 的 PR 描述写明触及关键路径，并写「人工白盒审查推迟到 Epic #780，目前未通过」。

- A：
  - `catalog-check-agents.test.mjs`：顶部读仓库的 `plugins/office-agents/agents.json`，得到 `IDS`。`differ` 的默认 `presets` 改为 `IDS.join(',')`；倒序行改用 `[...IDS].reverse()`，去掉 `office-writer` 的行改用 `IDS.filter(…)`，多一个预设的行改用 `[...IDS, 'office-extra']` 作 `presets`，`:85` 同样改。其他行和 `catalog-check-fixture.mjs` 不改。这个文件不进镜像：Dockerfile 从 `images/dsh-user` 只 `COPY` `catalog-check.mjs`、`catalog.json`、`workspace.json`（`:59,143,181`），另以单文件 bind 挂载 `python-requirements.txt`、`patch-package.mjs`（`:26,110,112`），没有挂载整个目录的步骤。
  - `user-image.docker.test.ts:807`：期望串由同一份仓库清单的 id 拼出，`manifest` 用倒序，`presets` 用原序（该文件已在 `:44` 定位 bundle 目录）。
  - `managed-policy-bundle-read.ts`：
    - `AGENT_VERSIONS`（`:15-21`）改为 `OFFICE_AGENTS = { officeNames, officeVersions }`，两张表都以清单的 `id` 为键，值分别取 `name`、`version`。
    - `:54` 改为与清单的项数比较。
    - `managed-policy-fixture.ts` 只改三行：`:61` 的 import 把 `AGENT_VERSIONS` 换成 `OFFICE_AGENTS`（仍不超过 100 个字符），`:124-125` 两行换成一行 `...OFFICE_AGENTS,`，净少一行。`officeNames` 因此来自清单；名称的独立字面量留在 `office-agents.docker.test.ts` 的表里。
  - 判定 `managed-policy-oracle.ts` 导出两张表：
    - `OFFICE_SKILLS`：办公预设 id → 它必须加载的 Skill 名。今天两行都是 `['office-docx', 'official-writing']`。`matchesOffice` 的 Skill 比较改为与 `OFFICE_SKILLS[preset.id]` 排序后相等；没有这一行就不匹配。
    - `EXCLUDED_TOOLS`：id → 不得出现的工具名。今天 `office-general` 为 `['build_docx']`，`office-writer` 为 `[]`。它和联网检查放在同一处，对每个观察到的预设都生效，不看 `officeNames`。
  - 观察器加同名常量 `OFFICE_SKILLS`（同样两行）。`:306` 改为遍历 `OFFICE_SKILLS[row.id]`，`:338` 改为 `Object.hasOwn(OFFICE_SKILLS, row.id)`。观察器在容器里运行，不能导入 TypeScript，所以这张表在观察器和判定里各有一份：观察器决定读哪些 Skill，判定决定应当有哪些。`officeNames` 来自清单，会指名每个预设，所以任一份漏了某个预设，managed-policy 的 Docker 用例都会失败。
  - `office-agents.docker.test.ts:37-55`：循环改为遍历 `[id, name, skills]` 三元组表。不是 `office-general` 的行显式传 `agentPreset`，`skills/list` 的断言取该行的 `skills`。两行的值与今天相同。
  - 选预设的界面步骤：新模块 `platform/test/office-agent-model-fixture.mjs`（配 `.d.mts`）导出三个函数，writer 夹具改为调用它们：
    - `officeSnapshot`：从 `office-writer-model-fixture.mjs:27-43` 原样移入。
    - `startOfficeTask(page, id, name, evidence)`：取自 `:155-184`。先开新任务，等默认座位为「综合办公」；`id` 不是 `office-general` 时，从座位菜单选 `name`，截图 `<id>-preset-menu.png`，等座位变为 `name`；最后截图 `<id>-selected.png`。等待标签为 `office-default-seat`、`<id>-option`、`<id>-seat`。
    - `boundSession(rpc, priorIds, preset, label)`：取自 `:197-211`。

    writer 的行为和证据 JSON 不变。唯一可见的差别：菜单截图从 `office-preset-menu.png` 改名为 `office-writer-preset-menu.png`，仓库里没有读取它的代码。
- B：
  - `native-history.ts` 加 `answerText(events, turn)`：该回合全部 `assistant/message` 事件的 `message.content` 里 `type === 'text'` 的 `text`，按事件顺序以 `\n` 连接。不计 `tool/result`、推理块和用户消息。
  - `office-docx-fixture.ts:29-34` 的外壳抽成 `officeReadScript(reader, path, failure)`：
    - `officeDocxReadScript(path)` 改为 `officeReadScript(READ_DOCX, path, 'office-docx-observer')`，生成的脚本文本必须与今天逐字相同（失败码按原样嵌入单引号，`maxBuffer` 仍为 65536、`timeout` 仍为 10000）。writer 两条用例和委派观察器都用它（`office-writer-model-fixture.mjs:150,191`），所以这是 B 不跑真实模型的前提。
    - 实际上限是 64 KiB：`gateway.exec` 经 `commandAsync` 执行，有界命令的输出上限为 64 KiB（`user-image.docker.test.ts:58-59`）。文件集合的读数超过它时以失败码失败，不截断；`/data/work` 在用例里只有几个文件。
    - 文件集合用 `officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer')`。这就是 5.1 留给调用方的脚本构造函数（tasks.md:250）。
  - 新模块 `platform/test/office-proofreader-case.ts`，配对测试 `office-proofreader.integration.test.ts`：
    - `PROOF_PARAGRAPHS`，七段，逐字为：`关于开展年度安全检查的通知`；`各部门：`；`为落实安全生产责任，公司定于近期开展年度安全检查。请各部门按排专人负责本部门自查，自查报告于2027年4月31日前报送行政办公室。`；`检查中发现的问题要既时整改，整改情况纳入部门年度考核。`；`检查结果将在公司内部通报。请各部门认真布署，再接再励，确保全年安全生产无事故。`；`行政办公室`；`2026年12月1日`。
    - `PLANTED`，五处原文，逐字为：`按排`（形近错字，应为「安排」）、`4月31日`（不存在的日期）、`既时`（音近错字，应为「及时」）、`布署`（错字，应为「部署」）、`再接再励`（成语错字，应为「再接再厉」）。选取标准（7.2 起照用）：正确的行文和合理的改正建议都不会含这个串（所以不用「的的」，它在「目的的」里出现，模型也可以只说「『的』字重复」；不用「2月30日」，它是改正建议「12月30日」的子串）；模型指出这处错误时必须写出它。每处在文稿里恰好出现一次，不出现在两轮提示、人设和 `SKILL.md` 里，不含空白、`*` 和 `` ` ``。五处都只凭文稿本身就能判定，不需要外部核验。
    - 提示：第一轮 `请校对工作目录中的 /data/work/待校对.docx。`；第二轮 `另存一份带批注的副本。`（规格原文，`spec.md:151`）。
    - `proofDocxWriteScript(path)`：在容器里以 uid1001 运行 `/usr/bin/python3 -I -c`，用镜像的 python-docx 新建文档，按序 `add_paragraph`，以 `open(path, 'xb')` 独占写出。外壳照 `office-docx.docker.test.ts:36-44`：node 脚本经 `spawnSync` 运行 Python（`timeout` 10000，同 `office-docx.docker.test.ts`，低于 `gateway.exec` 的 15 秒，`instance-gateway-docker-fixture.ts:47`），自己总以 0 退出，只打印封闭的状态 `{"status":"written"}`、`{"status":"exists"}`（`FileExistsError`）或 `{"status":"failed"}`（其他任何失败），调用方断言状态。理由：`docker exec` 非零退出会留下未结清的 custody 提交（`scripts/docker-command.mjs:15-42`，`trusted-docker-audit.mjs:262-263`，仓库规则见 `managed-policy-bundle-read.ts:117`），车道会以未确认结束。不提交二进制样例（5.1 的先例，tasks.md:234）：git 里的二进制无法审查，在镜像的真实库上生成才是读取方实际面对的字节。字节不要求跨运行稳定（zip 里有时间戳），判定只比同一次运行的前后 sha256。
    - `proofreadReview(input)`。输入是 `officeSnapshot` 的 `records`、`cursor`、`hasMore`，第一轮提示，以及事前、事后两次文件集合读数。要求依次是：
      - `historyEvents` 完整，`selectedPreset` 为 `office-proofreader`；
      - 恰一个 `turn/start`、一条用户 `user/message` 且文字等于提示、一个 `completed` 的 `turn/end`；
      - `answerText` 先做 NFKC 归一（全角数字变半角），再去掉空白、`*`、`` ` ``，之后含 `PLANTED` 的每一项（`PLANTED` 本身在 NFKC 下不变）；
      - `skillLoads` 含 `proofreading`；
      - 事前读数里 `待校对.docx` 是常规文件；
      - `diffFileSets(before, after)` 的三项都为空。

      断言码依次为 `office-proofreader-preset`、`-turn`、`-findings`、`-skill`、`-original`、`-workspace`。返回五处各自是否出现、Skill 加载名单和原稿 sha256，不返回回答文字（基线 F6）。

    - `proofreadCopy(input)`。输入另加第二轮提示和副本的 `READ_DOCX` 读数。要求：
      - 仍恰一条预设选择，且为 `office-proofreader`；
      - 恰两个回合，都是 `completed`，第二条用户消息等于第二轮提示；
      - `diffFileSets(before, after)` 的 `removed`、`changed` 为空，`added` 恰一项，是常规文件，以 `.docx` 结尾；
      - 副本读数经 `docxEvidence` 为 `parsed`，路径等于 `/data/work/` 加该项，`uid` 为 1001，sha256 与原稿不同；
      - 副本的非空段落按顺序含 `PROOF_PARAGRAPHS` 的每一段（可以夹着批注段落），所以空的 `Document().save()` 不算批注副本。

      断言码为 `office-proofreader-turn`、`-workspace`、`-copy`。
  - `office-agents.docker.test.ts`：在现有的 `it` 里（新的 `it` 不能共用这个实例），预设循环之后加几步。容器 id 照 `managed-model.model.test.ts:107-115` 从 `instances` 表读，经 `gateway.exec` 执行。步骤：`proofDocxWriteScript` 写出 `/data/work/待校对.docx`，报告 `written`；`officeDocxReadScript` 读回的非空段落逐字等于 `PROOF_PARAGRAPHS`；`officeReadScript(READ_FILE_SET, '/data/work', …)` 的读数经 `fileSetEvidence` 含 `待校对.docx`，它的 sha256 等于 `READ_DOCX` 报告的值；对同一路径再写一次报告 `exists`，sha256 不变；写 `/data/work/不存在的目录/x.docx` 报告 `failed`；整个过程每次 `docker exec` 都以 0 退出（含 `failed` 这一次）。生成器和文件集合外壳因此都在真实模型运行之前得到证明。
- C：
  - `cordis.patch.yml` 在 writer 的行（`:60-102`）之后追加 `preset-office-proofreader`，形状照 writer 的行：
    - `config.id: office-proofreader`，`name: 材料校对`，`description: 检查用词、结构、格式和内部数据一致性，逐条列出问题，不改原文`（职责同分析第 4 节，`docs/DSH_Enterprise_Architecture_Analysis.md:267`）。
    - `plugins` 恰为 `persona`、`tool-fs`、`tool-bash`、`skill-office`、`skill-filesystem`、`tool-skill`、`tool-present`。`skill-office` 的 `cli: false` 和注释照抄。`skill-filesystem` 的 `customSkillDirs` 只有一项：`!!js` 表达式与现有两行逐字相同，只把末尾目录换成 `'skills/office-proofreader'`（`agents.test.js:97-98,201-214`）。
    - 没有 `tool-jobs`、`docx-construction`、`tool-subagent`、`tool-web`（设计决定 2 的表，`design.md:58`；`agent-table-deviations`）。
  - 人设 `prefix`（`>-`），逐字为：「你是材料校对助手，检查中文材料的用词、结构、格式和内部数据一致性。先加载 proofreading；材料是 DOCX 时加载 office-docx 了解读取方法，用 /usr/bin/python3 和 python-docx 只读打开，读取命令直接在 bash 里执行；除员工要求的批注副本外，不在工作目录写脚本或任何文件，不安装依赖、不联网检索。在对话里逐条列出问题，每条写明位置、原文、问题和建议，原文逐字照录含错处的完整词语，日期写全月日；不修改、覆盖、移动或删除原稿，不给出改好的全文，不声称做过外部核验，无法仅凭材料判断的事项标为待核实。只有员工明确要求时，才另存一份带批注的副本：与原稿同目录、使用新文件名、不覆盖已有文件，保存后重新打开核验，并通过 present 交付；没有实际执行或核验的事项不得声称完成。」按 writer 的行宽折行。
  - 清单第三项：`id` `office-proofreader`；`name`、`description` 同预设；`version` `1.0.0`；`disableable` `true`；`skillDirs` `["skills/office-proofreader"]`；`digest` 取 `agents.test.js` 失败消息给出的重算值。前两项不动。
  - Skill 文件 `plugins/office-agents/skills/office-proofreader/proofreading/SKILL.md`，目录名就是 Skill 名。frontmatter 为 `name: proofreading` 和 `description: 校对中文办公材料的用词、结构、格式和内部数据一致性，逐条列出问题，不改原文。`。正文标题 `# 材料校对规范`，下分五节：
    - 「职责边界」：原稿只读；只在对话里列问题；不改、覆盖、移动、删除原稿；不给改好的全文；不声称外部核验，事实、政策、引文和外部数据标「待核实」；批注副本只在员工明确要求时制作。
    - 「检查清单」：用词（错别字、形近与音近字、成语和固定搭配、多字漏字与重复字词）；结构（标题、主送、正文层次、落款和日期齐全且顺序合理）；格式（标点、序号层级、数字与日期写法前后统一）；内部数据一致性（日期真实存在，前后的日期、数字、名称一致，合计与分项相符）。
    - 「输出格式」：按出现顺序编号，每条四项：位置（段落序号，或「标题」「落款」）、原文（逐字照录含错处的完整词语，日期写全月日，放在「」里，不加粗、不改字）、问题、建议；最后写总条数；没有发现问题时如实说明。
    - 「读取方法」：用 `/usr/bin/python3` 和 python-docx，在 bash 里以 `python3 -c` 或 here-doc 只读打开，按段落编号输出；不在工作目录写脚本或临时文件；不安装依赖、不联网。
    - 「批注副本」：员工明确要求时才做；原稿不动；在原稿同目录新建 `<原名>-批注.docx`，已存在时换一个不冲突的新名，不覆盖；复制原稿的全部段落，在有问题的段落后插入以「【批注】」开头的段落，写明问题和建议；不以 Word 修订或批注功能为前提（镜像的 python-docx 来自 bookworm `python3-docx`，`Dockerfile:7`，未证明它有这项接口）；保存后重新打开核验段落，再用 `present` 交付。

    `SKILL.md` 不举任何错例。

  - 三张表各加一行：
    - 观察器和判定的 `OFFICE_SKILLS` 加 `'office-proofreader': ['office-docx', 'proofreading']`。
    - 判定的 `SHIPPED_PRESET_IDS` 加 `'office-proofreader'`；`RETAINED_TOOLS` 加与 writer 相同的六项；`EXCLUDED_TOOLS` 加 `['job_output', 'job_list', 'job_kill', 'build_docx']`。这些名字取自 DSH 0.2.1 上观察到的办公工具（`managed-policy-oracle.integration.test.ts:71-88`）。
    - `office-agents.docker.test.ts` 的表加 `['office-proofreader', '材料校对', ['office-docx', 'proofreading']]`。
  - 用例登记：`MODEL_AGENT_CASES` 在 `office-writer` 之后加 `'office-proofreader': [{ case: 'manual', phase: 'office-proofreader-manual' }]`，冻结写法同 `scripts/model-agents.mjs:10-13`；`RUNNERS` 加 `'office-proofreader/manual'`。于是 `--agents=office-proofreader` 只运行这一条（`managed-model.model.test.ts:34-45`），不带参数的完整运行在 writer 的两条之后再跑它。
  - 新夹具 `platform/test/office-proofreader-model-fixture.mjs`（配 `.d.mts`）导出 `runOfficeProofreaderScenario({ page, rpc, exec, evidence })`，步骤如下：
    1. 用 `proofDocxWriteScript` 生成原稿，状态必须是 `written`，读事前的文件集合，再读 `session/list` 得到 `priorIds`（必须在开新任务之前，同 `office-writer-model-fixture.mjs:152-154`）。
    2. `startOfficeTask(page, 'office-proofreader', '材料校对', evidence)`。
    3. 输入第一轮提示并发送，`boundSession(…, 'office-proofreader', 'office-proofreader-binding')`。
    4. 照 writer 的 `waitFor` 循环：每次先 `clickAllowOnce(page, '待校对')`，再 `officeSnapshot`，直到有一个 `turn/end`；上限 300 秒，标签 `office-proofreader-review-end`。然后 `waitTurnIdle`。
    5. 读事后的文件集合，调用 `proofreadReview`，截图 `office-proofreader-review.png`。
    6. 第二轮同样：等到两个 `turn/end`，标签 `office-proofreader-copy-end`。读文件集合，用 `diffFileSets` 找出新增路径；只有恰一项时读它的 `READ_DOCX`，再调用 `proofreadCopy`，截图 `office-proofreader-copy.png`。
    7. 证据写进 `office-proofreader.json`，只含判定的返回值，不含回答文字。失败时照 writer 的方式记录失败码，截图 `office-proofreader-failure.png`，然后重新抛出。
  - `plugins/office-agents/README.md`：
    - 新增 `## Presets` 表，列为标识、中文名、工具、Skill、Skill 目录，三行。
    - 第 3–18 行改为指向这张表。原文「provides `office-general` … and `office-writer`」「Both presets declare」「Both mount … `official-writing`」「No … additional specialist Agent is introduced」都不再成立。第 95–98 行的「both healthy Chinese-named presets」同样改。
    - 验收表（`:202-205`）加一行：`office-proofreader` / 材料校对，任务为「7.1: manually select 材料校对, proofread `待校对.docx`, then ask for an annotated copy」，命令 `pnpm test:model office-proofreader`，结果写本块 Governing invariant 的第一轮和第二轮条件。
    - `:207-212` 补一句：每个专业 Agent 的行用自己的 id 选择。
  - `platform/test/README.md`：在 `:47` 之后加一段，说明校对用例、它的两轮判定和 `office-proofreader.json`。
  - 改掉剩下的「两个预设」措辞：`plugins/office-agents/README.md:115`；`platform/test/catalog-policy-fixture.ts:36` 的注释；`platform/test/managed-policy-observer.js:299` 的注释；`platform/test/office-agents.docker.test.ts:8` 的用例标题和 `:62-64` 的输出行。
- 后续 Agent 照抄的形状。7.2–8.4 的 PR 只做下面这些，不再重复 A、B：
  - `cordis.patch.yml` 末尾追加一行预设，清单追加一项（版本 `1.0.0`），加 `skills/<agent-id>/<skill>/SKILL.md`；
  - 观察器和判定的 `OFFICE_SKILLS`、判定的 `SHIPPED_PRESET_IDS`、`RETAINED_TOOLS`、`EXCLUDED_TOOLS`、`office-agents.docker.test.ts` 的表，各追加一行；
  - `MODEL_AGENT_CASES` 和 `RUNNERS` 各追加一项，阶段名为 `<agent-id>-manual`；
  - 一个 `<agent-id>-case.ts` 加配对的集成测试，一个 `<agent-id>-model-fixture.mjs`，证据文件为 `<agent-id>.json`（id 已带 `office-` 前缀）；
  - README 的预设表和验收表各加一行。

  某个 Agent 不挂 `office-docx` 时（如 8.4 只有 `citation`），它的 `OFFICE_SKILLS` 行就不含 `office-docx`。

  Sibling surfaces (7.1): 以下不改。
  - `catalog-policy-fixture.ts`：观察器的 `STATE_ENTRY_IDS`（`:34-41`）不加新预设，强制关闭由精确的 `presetIds` 证明。
  - `install-dialog-fixture.ts:241`：展开 `MANAGED_POLICY_EXPECTED`，自动覆盖新预设。
  - `model-refusal-fixture.ts`、`managed-policy-observer.integration.test.ts`。
  - `office-delegation.docker.test.ts`、`office-delegation-host.mjs`：综合办公的 `allowedAgentPresets` 仍只有 writer，归第 10 组。
  - `platform/src/managed-config/`；`images/dsh-user/` 的 Dockerfile、`catalog.json`、`preinstalled-versions.json`；`scripts/check-pr-range.sh`；`vitest.config.ts`、`knip.json`（新导出都由测试导入）。

  Must preserve (7.1):
  - `office-general`、`office-writer` 的预设行字节、摘要和 `1.1.0`；`skills/shared` 的字节。
  - writer 两条用例的行为、阶段名、证据 JSON 文件名和 `result.json` 字段。
  - `MODEL_SELECTION_MESSAGES`；观察器输出的 `office` 字段形状；`parseOffice` 的形状检查。
  - `catalog-policy` 的 `entries`；`package.json` 的 `0.3.0`。

Required evidence (7.1):

- ① A 的单元和集成测试：`pnpm exec vitest run --project unit images/dsh-user/catalog-check-agents.test.mjs` 和 `pnpm test:integration platform/test/managed-policy-oracle.integration.test.ts platform/test/managed-policy.integration.test.ts platform/test/install-dialog-fixture.integration.test.ts` 通过。
  - 红：在工作树里临时追加一个第三预设的行和清单项（不提交，只跑这个文件），改动前 `catalog-check-agents.test.mjs` 的四个写死行失败，改动后通过。撤销临时改动后仍通过。
  - 判定的新用例：`OFFICE_SKILLS` 的通过行；`office-writer` 只报 `office-docx` 时拒绝；`officeNames` 指名一个表外 id 时拒绝；`office-general` 带 `build_docx` 时拒绝，`officeNames` 为空时也拒绝。在 `:108-118` 的 `RETAINED_TOOLS` 相等断言旁，给两张新表各加一条字面量相等断言。
- ② B 的集成测试：`pnpm test:integration platform/test/native-history.integration.test.ts platform/test/office-proofreader.integration.test.ts platform/test/office-writer.integration.test.ts` 通过，每个断言码都有失败样例。
  - 红：B 的测试先于实现提交，以导入失败为红。
  - 失败样例覆盖：缺一处原文；某处原文只出现在 `tool/result`；`turn/end` 为 `cancelled`；`proofreading` 加载的结果 `isError: true`；第一轮多出 `/data/work/read.py`；原稿 sha256 改变；预设为 `office-writer`；副本 sha256 等于原稿；第二轮新增两项；新增项不是 `.docx`；副本读数为 `unreadable`；副本是只含空段落或缺一段原文的文档（空的 `Document().save()`）。
  - 通过样例：原文被空白、`**…**` 或 `` `…` `` 包住时仍通过；日期写成全角数字 `４月３１日` 时经 NFKC 仍通过；副本在原文段落之间夹着「【批注】」段落时通过。
  - 写探针的封闭状态（`written`、`exists`、`failed`）由 B 的 Docker 步骤证明；`docker exec` 每次都以 0 退出。
  - 文本检查：`PLANTED` 每项在 `PROOF_PARAGRAPHS` 的拼接里恰好出现一次，不出现在两条提示里。C 把同一条检查扩展到 `cordis.patch.yml` 的人设和 `SKILL.md`。
- ③ C 的单元和集成测试：`pnpm test` 退出 0，含 `agents.test.js`。
  - 红：先写预设、清单和 `SKILL.md`，`digest` 用占位值时，同一命令失败，消息点名 `office-proofreader digest` 并给出期望值。
  - `pnpm test:integration platform/test/model-entry.integration.test.ts platform/test/managed-policy-oracle.integration.test.ts platform/test/office-proofreader.integration.test.ts` 通过。新行：`selectModelAgents(['office-proofreader'])` 原样返回（C 之前抛 `unknownAgent`，是红）；判定接受带 `office-docx`、`proofreading` 的 `office-proofreader`，带 `job_output` 时拒绝（C 之前没有这一行，是红）。
  - `pnpm lint:pr origin/main HEAD` 退出 0：新增 Agent，两个旧 Agent 的摘要不变。
- ④ 每个 PR 都要 `pnpm check` 退出 0，含 `managed-policy-fixture.ts` 的 `max-lines`、`dead-code` 和 `duplicate-code`。
- ⑤ 变异：一次性、不提交，各跑对应的测试命令，红输出贴进 PR。
  - A：`matchesOffice` 退回写死的两个 Skill（表外 id 的行通过，用例失败）；去掉 `EXCLUDED_TOOLS` 的检查；只在 `officeNames` 指名时才检查 `EXCLUDED_TOOLS`。
  - B：`answerText` 把 `tool/result` 也算进去；原文检查改用 `some`；不做归一化；第一轮不看 `added`；副本不比 sha256；副本允许多项新增；Skill 检查改用 `callsNamed`（失败的加载也被计入）；不要求 `completed`。
  - C：`RUNNERS` 缺 `office-proofreader/manual`（`model-entry` 的键集合用例失败）；`SKILL.md` 里写进一处 `PLANTED`（文本检查失败）；`digest` 过期（`agents.test.js` 失败）。
  - 预设加 `tool-jobs` 或挂错 Skill 目录，只有 Docker 能杀死（观察到的工具或 `ctx.skills.get` 不符）。这两条不另跑 Docker 变异，依据 ⑥ 的通过结果和 Review focus 审查。
- ⑥ giap-vps：A、B、C 各由受信父会话在冻结的 head 上跑 `pnpm lane:vps <label> <sha> <branch>`，再跑 `pnpm lane:vps:post <pr> <label>`，即完整的 `pnpm test:docker` 和 `pnpm test:deploy`。组说明点名的 `pnpm test:docker platform/test/office-agents.docker.test.ts platform/test/managed-policy.docker.test.ts` 只是其中一部分，单跑不够：
  - `user-image`：拒绝构建的期望串，以及 `officeFiles` 含新的 `SKILL.md`；
  - `install-dialog`：继承新的期望；
  - `catalog-policy`：强制关闭时预设集合不变。

  这些用例也依赖本改动。标准车道已经覆盖它们，所以够用，也是必需的。C 的期望结果：
  - managed-policy 的 start 和 restart 中，`office-proofreader` 的 `office` 为 `材料校对`、`1.0.0`、启用、报告的 Skill 为 `office-docx` 和 `proofreading`；工具含六项保留工具，不含 `job_*`、`build_docx` 和联网工具。
  - `office-agents`：预设列表有它，且非默认；新 Session 绑定它；`skills/list` 含两个 Skill。
  - 原稿生成用例（B）通过。

- ⑦ 真实模型：命令在 ⑥ 通过、审查完成后，由父会话在该 SHA 的 checkout 里运行。`<ref>` 必须是 `refs/heads/codex/…`（`scripts/ci-vps-run.mjs:21`）。镜像按 `scripts/README.md` 的受限车道做法暂存。
  - A 运行恰好一次 `pnpm ci:model <A 的最终 SHA> refs/heads/codex/issue-791-writer --agents=office-writer`，理由是 writer 夹具的界面步骤被抽出（已定，parent, 2026-12-07）。期望：`result.json` 的 `cases` 为 `["office-writer/manual","office-writer/delegated"]`；有 `office-docx.json`、`office-delegation.json`、`office-writer-preset-menu.png`。
  - B 不运行：B 改了 `officeDocxReadScript` 的实现，但它生成的脚本逐字不变（见 B 的外壳一条），新的文件集合外壳由 B 的 Docker 步骤证明。
  - C 运行恰好一次 `pnpm ci:model <C 的最终 SHA> refs/heads/codex/issue-791-model --agents=office-proofreader`（已定，parent, 2026-12-07）。期望：
    - Actions 的 `serve` 收据为 `"command":"pnpm test:model office-proofreader"`，`invocation.json` 的 `approval.agents` 为 `["office-proofreader"]`。
    - `.run/issue82/model-<runId>/result.json` 的 `selection` 为 `["office-proofreader"]`、`cases` 为 `["office-proofreader/manual"]`。
    - `office-proofreader.json` 里五处都出现，Skill 加载含 `proofreading`，第一轮的工作区差异为空，第二轮恰一个新增的 `.docx`，sha256 与原稿不同，非空段落按顺序含 `PROOF_PARAGRAPHS` 的每一段。
    - `browser-health.json` 计数为 0，`deployment-isolation` 被跳过，资源清理完成。
  - 预算：每个经审查的最终 SHA 一次；本 issue 另外至多 2 次，只用于非代码原因的失败。每用一次在 PR 里记一次。
  - 模型漏掉某处原文属于人设或 Skill 的缺陷：改了就是新的 SHA，重新审查后再运行，不放宽判定。
- ⑧ 停下回到用户的情况（不猜测、不放宽）：
  - 发布版 DSH 0.2.1-rc.2 上，`job_*` 出现在没有 `tool-jobs` 行的预设里（参考仓库的发布前源码里，`tool-jobs` 只在 standard、ptc、cordis 的预设行里，`resource/deepseek-harness/packages/bundle/web-app/presets/*.patch.yml`；开发说明 1 要求以发布版为准）。这一条在 A 的车道就检查，不等到 C：读 managed-policy 的 `observations.json`，`minimal` 的 `toolNames` 含 `job_*` 时，先核对发布版 `minimal` 有没有 `tool-jobs` 行；没有，就说明这些工具是继承来的，C 的 `EXCLUDED_TOOLS` 行不可能通过，停下；
  - DSH 在回合中自己往 `/data/work` 写文件（第一轮或第二轮，第二轮还会调用 `present`），使差异里出现不是 Agent 写的新增项。不缩小比较根目录；
  - python-docx 的默认模板带非空段落。
- ⑨ PR 预算按 `scripts/pr-diff-lines.sh` 计，移动的行算删一次、加一次，估算如下：

  | PR  | 主要文件与估算行数                                                                                                                                                                                                                                                      | 合计   | 超支 25% |
  | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- |
  | A   | `catalog-check-agents.test.mjs` 约 12；`user-image.docker.test.ts` 约 6；`managed-policy-bundle-read.ts` 约 12；`managed-policy-fixture.ts` 约 4；判定约 22，判定测试约 40；观察器约 10；`office-agents.docker.test.ts` 约 12；界面步骤移出加移入约 132，`.d.mts` 约 15 | 约 265 | 约 330   |
  | B   | `native-history.ts` 约 12，测试约 25；`office-docx-fixture.ts` 约 10；`office-proofreader-case.ts` 约 103，测试约 130；`office-agents.docker.test.ts` 约 17                                                                                                             | 约 297 | 约 371   |
  | C   | `cordis.patch.yml` 约 40；`SKILL.md` 约 30；`agents.json` 约 10；插件 README 约 25；三张表和登记约 12；判定测试约 15；模型夹具约 90，`.d.mts` 约 8；集成测试约 11；`platform/test/README.md` 约 2；剩余「两个预设」措辞约 10                                            | 约 253 | 约 316   |

  三者合计约 815 行，所以一个实现 PR 不可行。任何一个超过 400 时就停下报告，不加豁免标签。本块所在的 docs-only PR 按 docs-only 豁免计（`openspec/` 下的 Markdown）。

Non-goals (7.1):

- 综合办公委派校对和它的委派用例（10.1–10.2，`allowedAgentPresets` 不改）；停用后的校对路由（17.3）；7.2–7.4。
- 把新预设送进已有的卷：`package.json` 保持 `0.3.0`（`preinstalled-version-pin`），已有员工要等第 19–23 组的启动前同步，新卷直接得到三个预设。
- 观察器 `STATE_ENTRY_IDS` 加新预设；Word 修订或批注格式；核对批注副本的内容。
- 证明模型「理解」了错误：规格只要求回答含原文，整篇照抄文稿也能通过，这是规格自身的上限。
- 改 `images/dsh-user/` 的 Dockerfile、`catalog.json` 或 `preinstalled-versions.json`；改 `lint:pr`；联网工具开关打开时的行为（不变）。

Review focus (7.1):

- A：`images/dsh-user/catalog-check-agents.test.mjs` 是关键路径，需人工白盒审查，推迟到 Epic #780「需要项目方处理的事项」里的关键路径白盒审查条目统一签收（该条目的 `images/dsh-user/` 一行由父会话加上 #791 的 A）；A 的 PR 描述写明触及关键路径，并写「人工白盒审查推迟到 Epic #780，目前未通过」；观察器和判定的 `OFFICE_SKILLS` 逐行相同；`EXCLUDED_TOOLS` 不受 `officeNames` 限制；`officeNames` 改为来自清单后，独立的名称字面量确实留在 Docker 表里；writer 夹具抽出前后步骤、标签和证据逐一对应。
- B：归一化不会造出原文（`PLANTED` 不含被去掉的字符，NFKC 下不变）；写探针的每次 `docker exec` 都以 0 退出；回答只取该回合 `assistant/message` 的文字块；比较根目录是整个 `/data/work`；判定的返回值不含对话内容。
- C：人设和 `SKILL.md` 不含任何 `PLANTED`；插件行恰为设计表所列；`customSkillDirs` 只改了末尾目录；版本 `1.0.0`，两个旧 Agent 的摘要未变；登记顺序跟清单顺序一致。

Risk packs (7.2): fixture level compact（与 issue 建议一致）。不升级的理由：7.1 的 A 已消除写死，B 已有读取器和文件集合外壳，第 5–6 组已有按标识运行的车道；本任务不碰关键路径和共享入口。拆分只是行数预算；R 是行为不变的原地提取，由逐字节相同的脚本哈希和不改的校对测试证明。selected - 测试证据（纪要判定的每个断言码都要有失败样例；待办表与记录的对应由记录文本自证）、Canonicality（校对判定里私有的预设检查、回合检查、文本归一和写探针外壳都原地提取后复用；「恰好新增一个可读 DOCX」的判定也原地提取；`build_docx` 回执核对是 `native-history.ts` 新导出的共享助手，内部沿用私有的 `answerOf` 配对）、工具边界（这是第一个既不挂 `tool-bash`、也不挂 `skill-office` 的办公预设。`build_docx` 注入 `shell` 和 `sandboxPolicy`（`plugins/office-agents/docx-construction.js:7`）；预设里没有 bash 行时这项注入能否满足、宿主层会不会出现 `bash`，只有参考仓库可作依据（`resource/deepseek-harness/packages/bundle/web-app/cordis.patch.yml:468-469` 停用宿主层 `tool-bash`，`base/cordis.patch.yml:235-236` 在宿主层提供 `bash-sandbox`），按开发说明 1 不算证明，由 C 的 Docker 车道在花真实模型之前证明，见证据 ⑧）、花费（真实模型预算）、Documentation（`plugins/office-agents/README.md`、`platform/test/README.md`）；not selected - 关键路径（7.1 的 C 没有触及 `images/dsh-user/`（`git show 888adfb5 --stat`），本任务也不触及；镜像内容随 bundle 变化，仍须由车道重建）、平台运行时代码、Public API、Schema、Config、数据迁移、`.github/workflows/`。
Governing invariant (7.2): 新实例里 `office-minutes`（会议纪要，版本 `1.0.0`）是健康、非默认的原生预设，只挂 `skills/office-minutes`。它实际生效的工具含 `read`、`write`、`edit`、`build_docx`、`skill`、`present`，不含 `bash`、`job_*`、联网搜索和网页抓取；观察器报告它的名称、版本、启用状态、人设哈希，报告的 Skill 为 `minutes-template`，判定逐项核对（观察器只读点名的 Skill；挂载恰为 `skills/office-minutes` 由 `agents.test.js:201-214` 静态证明）。员工手动选它，把 `会议记录.txt` 整理成纪要，一个回合结束时必须同时满足：

- `/data/work` 与事前相比恰好多出一个以 `.docx` 结尾的常规文件，其余文件不变，包括字节等于 `MINUTES_RECORD` 的记录；
- 该 DOCX 能被 python-docx 打开，属 uid1001，路径和 sha256 等于本回合至少一次成功的 `build_docx` 回执；
- 四条待办中，每条都有一个段落含该事项的名称、不含其他待办的名称，并且段内「责任人」之后最先出现的参会人员就是它的责任人；
- 原生记录有一次成功的 `minutes-template` 加载。

`office-general`、`office-writer`、`office-proofreader` 的预设行、摘要、版本和行为不变。
Build shape (7.2):

- 工具与 Skill：按设计决定 2 的表（`design.md:59`，`agent-table-deviations` 见 `:69`），工具为 fs、`build_docx`、skill、present。
  - 预设的 plugins 恰为 `persona`、`tool-fs`、`docx-construction`、`skill-filesystem`、`tool-skill`、`tool-present`。没有 `tool-bash`、`tool-jobs`、`tool-subagent`、`tool-web`。这一组插件行由 C 的 `agents.test.js` 静态检查和 Docker 步骤强制（证据 ③⑥）。
  - 不挂 `skill-office`。分析第 4 节给纪要列的 Skill 只有「纪要模板」（`docs/DSH_Enterprise_Architecture_Analysis.md:268`），规格要求 Skills 与它一致（`specs/office-agents/spec.md:36`）。`office-docx` 教的是经 bash 用 python-docx 读写，这个预设没有 bash。7.1 已为这种情况定好写法（tasks.md:564）。后果：`plugins/office-agents/README.md:24`「Every preset mounts the released `office-docx` skill」不再成立，由 C 改写。
  - 没有 bash，模型就不能重新打开 DOCX 核验。人设只要求以 `build_docx` 的回执为准，并说明没有做版式检查；读回核验由用例在容器外壳里做。
  - 人设不写 `/usr/bin/python3`。这偏离 `design.md:67`「所有人设写明使用 `/usr/bin/python3` 和镜像预装库」：这个预设没有 bash，写进去会把模型引向它没有的工具。「不安装依赖」照写。
- 拆分（已定，parent, 2026-12-07）：issue 的 PR Boundary 写的是一个 PR，以本条为准。
  - 逐文件估算见证据 ⑨，合计约 765 行。
  - 拆成 R → B1 → B2 → C 四个 PR，依次合入、不堆叠（已定，parent, 2026-12-07；B 再拆为 B1、B2 也是父会话的决定）：
    - R「共享判定助手」，`Part of #792`：行为不变的原地提取。
    - B1「纪要记录与构造回执」，`Part of #792`：`constructionReceipts`；`office-minutes-case.ts` 里的记录、待办表、参会人员、提示和写探针；文本检查；记录写探针的 Docker 步骤。
    - B2「纪要判定」，`Part of #792`：`minutesReview` 和它的通过与失败样例。
    - C「会议纪要 Agent」，`Closes #792`：预设、Skill、清单、各表一行、README、用例登记、模型夹具和驱动测试。真实模型只在这里运行。
  - B1、B2 同 7.1 的 B，此时没有模型调用方。knip 把 `test/**/*.test.ts` 当作入口（`knip.json:38`），所以只被测试导入的导出不算死代码。
  - 每个 PR 都由受信父会话跑自己的 giap-vps 车道，R 也不例外，因为 Docker 用例用到这些助手（已定，parent, 2026-12-07）。
  - 任何一个 PR 超过 400 行就停下报告，不加豁免标签（已定，parent, 2026-12-07；C 的备用拆法见证据 ⑨）。
  - 本块作为 docs-only fixture PR 合入。
- R：
  - `platform/test/office-writer-oracle.ts`：`historyEvents`（`:101`）和 `selectedPreset`（`:117`）已在这里。新增四个导出，函数体从 `office-proofreader-case.ts` 原样移入，只把写死的值改成参数：
    - `presetIs(input, preset, code)`：取自 `chosen`（`:56-64`）。
    - `promptTurns(input, prompts, code)`：取自 `turns`（`:67-84`），返回 events。
    - `compactText(text)`：即 `text.normalize('NFKC').replace(/[\s*`]/gu, '')`，取自 `proofreadReview`（`:97-99`）。
    - `newDocx(input, workspaceCode, docxCode)`：取自 `proofreadCopy` 的「恰好新增一个可读 DOCX」一段（`:117-130`）。
      - `input` 为 `{ before, after, docx }`。
      - 要求 `diffFileSets` 的 `removed`、`changed` 为空，`added` 恰好一项，且事后读数里它是以 `.docx` 结尾的常规文件（`workspaceCode`）。
      - 要求 `docx` 为 `parsed`，路径等于 `/data/work/` 加该项，`uid` 为 1001，sha256 等于该项的值（`docxCode`）。
      - 返回 `{ name, docx }`，`docx` 是 `docxEvidence` 的结果。
      - 校对的「副本与原稿 sha256 不同」和段落检查留在 `proofreadCopy`，断言码仍为 `office-proofreader-copy`。
  - `office-docx-fixture.ts`：在 `officeReadScript`（`:33`）旁加 `closedWriteScript(program, path)`，把 `proofDocxWriteScript`（`office-proofreader-case.ts:40-45`）的 node 外壳原样移入。`program` 是以 `sys.argv[1]` 为目标的 Python 文本，只打印 `written` 或 `exists`；`proofDocxWriteScript(path)` 改为 `closedWriteScript(WRITE_PROOF, path)`。
  - 校对判定改为调用这四个助手，断言码逐字不变。7.3、7.4 用同一组助手。
- B1：新模块 `platform/test/office-minutes-case.ts`（只含下面的常量和写探针），配对测试 `platform/test/office-minutes.integration.test.ts`（只含文本检查）。
  - `native-history.ts` 在 `skillLoads`（`:80`）旁新增导出 `constructionReceipts(events)`。它按调用顺序，对每个 `build_docx` 的 `tool/call` 返回 `{ ok, path, sha256, nativeFailed }`：
    - 结果由私有的 `answerOf`（`:59`，配对规则见 `:57-58`）找到；
    - `ok` 表示找到了结果且不是错误，`path`、`sha256` 取结果的 `data.meta`；
    - `nativeFailed` 表示错误结果的文字含 `Native DOCX construction failed or was denied`（`docx-construction.js:271`）。

    `answerOf` 不导出。`resultOf` 只按 `toolCallId` 配对，不用。writer 判定的 `constructionCall`、`constructionResult` 核对的是委派观察器给出的检查点，契约不同，不合并。

  - `MINUTES_RECORD`：下面 18 行以 `\n` 连接，末尾一个 `\n`，UTF-8，无 BOM：
    `行政部第四季度工作例会记录`；`时间：2026年12月3日下午2点`；`地点：三楼第二会议室`；`主持人：周明`；`记录人：陈静`；`参会人员：周明、刘洋、孙丽、郑凯、何睿、陈静`；`一、差旅报销`；`刘洋：本季度差旅报销平均审批要9个工作日，主要卡在纸质单据流转。`；`周明：改为线上审批。刘洋负责修订《差旅报销办法》，12月15日前交我审阅。`；`二、合同扫描`；`孙丽：2025年的合同还有一半没有扫描。`；`周明：这项交给郑凯，12月31日前扫描完毕并编制《合同档案目录》。`；`三、新员工培训`；`孙丽：明年一季度有8名新员工入职，现有培训材料已经过时。`；`周明：孙丽负责编写《新员工入职手册》，12月20日前出初稿。`；`四、会议室使用`；`何睿：会议室经常撞期，建议统一登记。`；`周明：同意，何睿负责制作《会议室预约登记表》，12月10日前启用。`
  - `ACTION_ITEMS`：四项 `{ item, owner }`，依次为 `差旅报销办法`/`刘洋`、`合同档案目录`/`郑凯`、`入职手册`/`孙丽`、`会议室预约登记表`/`何睿`。
  - `ATTENDEES`：由 `MINUTES_RECORD` 中以 `参会人员：` 开头的那一行按 `、` 切分得到的六个人名，不另写字面量，由记录自证。
    - 选取标准（7.3、7.4 照用）：
      - 事项名称出现在记录里某个《…》之内，忠实的纪要会照写书名号里的名称；不取日期、动词或能被忠实改写的说法（「合同扫描归档」「会议室预约登记」都是忠实改写，以它们为准会白白耗掉模型预算）；
      - 每个名称在记录里恰好出现一次，所在行含它的责任人；名称互不为子串；
      - 记录里不出现「责任人」三字，原文只说「负责」「交给」；
      - 人名互不为子串，也不是任何名称的子串；
      - 名称和人名都不出现在提示、人设和 `SKILL.md` 里。
    - 「合同档案目录」一项的问题由孙丽提出、由郑凯负责，用来区分提出人和责任人。主持人周明和记录人陈静不负责任何待办。
  - `MINUTES_PROMPT`：`请把工作目录中的 /data/work/会议记录.txt 整理成会议纪要，保存为 DOCX，待办写清责任人。`
    - 措辞取自规格的委派场景（`spec.md:63`），但两者并不相同。10.2 的委派用例能复用记录、`ACTION_ITEMS`、owners 检查和 construction 检查，不能复用预设检查和提示检查：委派时父 Session 的预设是 `office-general`，子 Session 的提示由模型写出。
    - Skill 是否生效由加载检查单独证明。
    - 一个回合：规格的纪要用例只有一个产物（`spec.md:218`），没有第二轮的要求。
  - `minutesRecordWriteScript(path)` 即 `closedWriteScript(WRITE_RECORD, path)`。`WRITE_RECORD` 以 `open(sys.argv[1], "xb")` 写出 `MINUTES_RECORD` 的 UTF-8 字节，文本以 `JSON.stringify` 嵌入，同 `WRITE_PROOF` 嵌入段落的方式。不提交样例文件（同 7.1 的 B）。
  - `office-agents.docker.test.ts`：在校对的写探针步骤（`:67-94`）之后加一段。
    - 写 `/data/work/会议记录.txt`，报告 `written`。
    - 文件集合里它是常规文件，`size` 和 sha256 等于测试在本机由 `MINUTES_RECORD` 算出的值。
    - 再写一次报告 `exists`；写 `/data/work/不存在的目录/x.txt` 报告 `failed`；之后文件集合不再变化。
    - 每次 `docker exec` 都以 0 退出。
- B2：在 `office-minutes-case.ts` 加 `minutesReview`，在 `office-minutes.integration.test.ts` 加它的样例。
  - `minutesReview(input)`：
    - 输入：`officeSnapshot` 的 `records`、`cursor`、`hasMore`，提示，事前、事后两次文件集合读数，以及新增 DOCX 的 `READ_DOCX` 读数 `minutes`。只有恰好新增一项时夹具才读 `minutes`，否则传 `undefined`。
    - 依次要求（括号里是断言码）：
      1. `presetIs(…, 'office-minutes', 'office-minutes-preset')`。
      2. `promptTurns(…, [prompt], 'office-minutes-turn')`。
      3. `skillLoads` 含 `minutes-template`（`office-minutes-skill`）。
      4. 事前读数里 `会议记录.txt` 是常规文件，sha256 等于判定自己用 `node:crypto` 由 `MINUTES_RECORD` 算出的值（`office-minutes-record`）。夹具调用的是同一个判定。
      5. `newDocx({ before, after, docx: minutes }, 'office-minutes-workspace', 'office-minutes-docx')`。前一个码就是「除纪要外没有新文件」：比较根目录是整个 `/data/work`，规则与 `proofreadCopy` 相同。
      6. `constructionReceipts(events)` 至少有一项 `ok`，且它的 `path` 等于 DOCX 路径、`sha256` 等于 DOCX 的 sha256（`office-minutes-construction`）。之前失败的调用不影响结论。回执路径是解析后的绝对路径（`docx-construction.js:132,152`）。这条证明产物来自 `build_docx`，而不是 `write` 写出的同名文件。
      7. 每个 `ACTION_ITEMS` 项，DOCX 都有一个非空段落 `p` 满足下面三条，其中 `t = compactText(p)`（`office-minutes-owners`）：
         - `t` 含该项的 `item`，不含其他任何一项的 `item`；
         - `t` 含「责任人」；
         - 在 `t.slice(t.indexOf('责任人'))` 里，`ATTENDEES` 中位置最靠前的人名就是该项的 `owner`。
    - 返回值：每项是否满足、Skill 加载名单、记录 sha256、DOCX 文件名和 sha256，以及字段 `attempts`：`constructionReceipts` 的 `ok`、`nativeFailed` 列表。通过的运行里，先前失败的调用只记在这里，不影响结论。不返回段落文字和回答文字（基线 F6）。
  - 判定以段落为单位，因为 `build_docx` 没有表格（`design.md:69`），`SKILL.md` 规定每条待办自成一段，写作「……——责任人：<姓名>……」。
  - 两道护栏：
    - 段落不含其他待办的名称：拒绝把整份记录塞进一个段落。
    - 责任人必须写在「责任人」之后：拒绝两种错误纪要。一是结论段「由郑凯负责《合同档案目录》」替写着「责任人：孙丽」的待办段兜底；二是照抄记录、逐行成段（记录里没有「责任人」）。
    - 「责任人」之后最先出现的参会人员必须是责任人：拒绝「责任人：孙丽（郑凯协助）」和「责任人：孙丽、郑凯」；「责任人：郑凯（孙丽提出）」照样通过。
  - 不选「不含其他人名」：正确的写法常带提出人（「孙丽反映……；责任人：郑凯」），会被误判。
- C：
  - `cordis.patch.yml`：在 proofreader 的行之后追加 `preset-office-minutes`。
    - `config.id: office-minutes`，`name: 会议纪要`，`description: 从文字记录提炼议题、结论、责任人、待办`（取自分析第 4 节 `:268` 的职责）。
    - plugins 按上面的工具与 Skill 一条。`docx-construction` 行照抄 writer 的行；`skill-filesystem` 的 `customSkillDirs` 只把末尾目录换成 `'skills/office-minutes'`。
  - 人设 `prefix`（`>-`），逐字为：「你是会议纪要助手，把会议的文字记录整理成中文会议纪要。先加载 minutes-template，按其中的结构和格式组织纪要。用 read 读取员工指定的记录文件，只依据记录提炼议题、结论、责任人和待办，不编造人员、事项或时间。每条待办单独成段，按『事项——责任人：姓名；完成时限：日期』的格式写；事项沿用记录中的名称，责任人照录记录中负责该事项的人的姓名，不以提出人或主持人代替。纪要 DOCX 必须用 build_docx 新建，传入 path 和 paragraphs；paragraphs 是按顺序排列的对象，每段 text 为正文，style 可选 title、heading1、heading2、normal。保存在记录所在目录，使用新文件名，目标已存在时换一个新名，不覆盖、移动或删除已有文件；除纪要 DOCX 外不在工作目录写任何文件，不修改记录原文，不安装依赖、不联网检索。build_docx 返回的回执即为生成结果，通过 present 交付该文件，并说明没有做版式检查；没有实际执行的事项不得声称完成。」按 writer 的行宽折行。
  - 清单第四项：`id` `office-minutes`；`name`、`description` 同预设；`version` `1.0.0`；`disableable` `true`；`skillDirs` `["skills/office-minutes"]`；`digest` 取 `agents.test.js` 失败消息给出的重算值。
  - `plugins/office-agents/skills/office-minutes/minutes-template/SKILL.md`：
    - frontmatter 为 `name: minutes-template` 和 `description: 会议纪要的通用结构：基本信息、议题与结论、待办事项，每条待办写明事项、责任人和完成时限。`。正文标题 `# 会议纪要模板`，下分四节。
    - 「适用范围」：由文字记录整理纪要；只依据记录；记录没有写的项写「记录未载明」。
    - 「结构」：按段落顺序和 style 写：
      - `title`「<会议名称>纪要」；
      - 基本信息（时间、地点、主持人、参会人员、记录人），每项一段 `normal`；
      - `heading1`「议题与结论」，每个议题一段 `heading2` 加结论 `normal`；
      - `heading1`「待办事项」，每条待办一段 `normal`。
    - 「待办格式」：
      - 每条写作「<序号>. <事项>——责任人：<姓名>；完成时限：<日期>」，「责任人：」不可省略或改写。
      - 事项沿用记录中的名称，书名号里的名称照写。
      - 责任人照录负责该事项的人的姓名，多人时全部照录；提出人、主持人、审阅人不是责任人。
      - 一段只写一条待办，不合并。
      - 记录没有指定责任人的事项不列为待办，写入「待定事项」。
    - 「生成与交付」：
      - 用 `build_docx` 一次写出，不超过 64 段，存为记录所在目录的 `会议纪要.docx`；已存在时依次改用 `会议纪要-2.docx`、`会议纪要-3.docx`。
      - 不写草稿或其他文件。
      - 用 `present` 交付；不声称做过版式检查。

    `SKILL.md` 不出现任何 `ACTION_ITEMS` 里的名称或人名。

  - 各表加一行。八项检查和无联网工具检查都不加新代码：
    - 有了 `OFFICE_SKILLS` 这一行，观察器 `platform/test/managed-policy-observer.js` 的 `officeMetadata`（`:301-325`）就报告 `office-minutes` 的名称、版本、启用状态、人设哈希和 Skill；
    - 判定 `platform/test/managed-policy-oracle.ts` 的 `matchesOffice`（`:248-263`）逐项核对，其中名称来自清单的 `officeNames`；
    - 标识、职责和工具由观察到的预设行（`id`、`description`、`toolNames`）核对；
    - 无联网工具是 `hasExpectedNetworkTools`（`:265-273`）对每个观察到的预设的现有规则。
    - 观察器（`managed-policy-observer.js:34-38`）和判定（`managed-policy-oracle.ts:100-104`）的 `OFFICE_SKILLS` 加 `'office-minutes': ['minutes-template']`。
    - 判定的 `SHIPPED_PRESET_IDS` 加 `'office-minutes'`。
    - `RETAINED_TOOLS` 加 `['read', 'write', 'edit', 'build_docx', 'skill', 'present']`。writer 的行不带 `build_docx`（`managed-policy-oracle.ts:93`），但对纪要它是写 DOCX 的唯一途径，Docker 车道必须看到它。
    - `EXCLUDED_TOOLS` 加 `['bash', 'job_output', 'job_list', 'job_kill']`。
    - `office-agents.docker.test.ts` 的表加 `['office-minutes', '会议纪要', ['minutes-template']]`。循环里 `office-minutes` 这一行另断言 `skills/list` 不含 `office-docx`。
  - `plugins/office-agents/agents.test.js` 加一条：`presetOf('office-minutes').config.plugins`（`presetOf` 在 `:91`）的 `id` 依次恰为 `persona`、`tool-fs`、`docx-construction`、`skill-filesystem`、`tool-skill`、`tool-present`。不挂 `skill-office` 由此静态强制；7.1 时插件行只能靠 Docker 证明（7.1 ⑤）。
  - 用例登记：`MODEL_AGENT_CASES` 在 `office-proofreader`（`scripts/model-agents.mjs:14-16`）之后加 `'office-minutes': [{ case: 'manual', phase: 'office-minutes-manual' }]`，冻结写法相同；`RUNNERS`（`platform/test/model-agent-runners.ts:33-37`）加 `'office-minutes/manual'`。
  - 新夹具 `platform/test/office-minutes-model-fixture.mjs`，配 `.d.mts`，签名同 `office-proofreader-model-fixture.d.mts`，导出 `runOfficeMinutesScenario`。步骤：
    1. 用 `minutesRecordWriteScript` 写记录，状态必须是 `written`（失败码 `office-minutes-record`）。随后读事前的文件集合，再读 `session/list` 得到 `priorIds`。
    2. `startOfficeTask(page, 'office-minutes', '会议纪要', evidence)`。
    3. 输入 `MINUTES_PROMPT` 并发送，然后 `boundSession(…, 'office-minutes', 'office-minutes-binding')`。
    4. `waitFor` 循环：每次先 `clickAllowOnce(page, '会议')`，再 `officeSnapshot`，直到出现一个 `turn/end`；上限 300 秒，标签 `office-minutes-end`。之后 `waitTurnIdle`。
       - 批准标记 `会议` 同时匹配记录 `会议记录.txt` 和 Skill 规定的 `会议纪要.docx`。
       - 默认档 Yolo 下不出现批准，这一步只是保护（同 7.1）。
    5. 读事后的文件集合。`diffFileSets` 恰好新增一项时，读它的 `READ_DOCX`；然后调用 `minutesReview`，截图 `office-minutes-completed.png`。
    6. 证据写进 `office-minutes.json`，只含判定的返回值。失败时照 proofreader 的方式记录失败码，截图 `office-minutes-failure.png`，然后重新抛出。已取得快照时，失败的证据里另写 `construction`：`constructionReceipts` 的 `ok`、`nativeFailed` 列表。它只是固定工具消息的分类，不含对话内容，供 ⑧ 判断执行失败。成功时这份列表在判定返回值的 `attempts` 里，不用 `construction` 这个名字。
  - 驱动测试放在 `office-minutes.integration.test.ts`，照 proofreader 的写法 mock 浏览器和原生历史两处接缝，文件读数和判定保持真实。
    - 断言：`typeComposer` 的参数恰为 `[MINUTES_PROMPT]`；`clickAllowOnce` 的标记都是 `会议`；读数全部用完；`office-minutes.json` 等于判定的返回值；`build_docx` 结果为 `Native DOCX construction failed or was denied` 时，失败证据的 `construction` 为 `[{ ok: false, nativeFailed: true }]`。
    - 文本检查扩展到 `cordis.patch.yml` 和该 `SKILL.md`：两者都不含任何 `item` 或 `owner`。
  - `plugins/office-agents/README.md`：
    - 预设表加一行：`office-minutes` / 会议纪要 / file operations, `build_docx`, skill loading, file delivery / `minutes-template` / `skills/office-minutes`。
    - `:3-8` 补一句纪要的职责。
    - `:24` 改为只有 Skills 列含 `office-docx` 的预设才挂它。
    - 验收表加一行：任务「7.2: manually select 会议纪要 and turn `会议记录.txt` into minutes」，命令 `pnpm test:model office-minutes`，结果写本块 Governing invariant 的四项条件。
    - `:239` 的证据列表加 `office-minutes.json`。
  - `platform/test/README.md`：在 `:53` 之后加一段，说明纪要用例、它的判定和 `office-minutes.json`。

  Sibling surfaces (7.2)：下列文件不改。
  - `managed-policy-fixture.ts`：`officeNames` 来自清单。
  - `catalog-policy-fixture.ts`、`install-dialog-fixture.ts`。
  - `user-image.docker.test.ts`：`officeFiles` 按目录读。
  - `images/dsh-user/catalog-check-agents.test.mjs`：按清单读。
  - `office-delegation*`：综合办公的 `allowedAgentPresets` 归第 10 组。
  - `platform/src/`、`images/dsh-user/`、`scripts/check-pr-range.sh`；`package.json` 保持 `0.3.0`。

  Must preserve (7.2)：
  - 三个现有预设的行字节、摘要和版本；`skills/shared`、`skills/office-proofreader` 的字节。
  - 校对判定的断言码、返回值和 `office-proofreader.json` 的形状；writer 两条用例。
  - `officeDocxReadScript` 生成的脚本逐字不变（`f464cb83…`）；`proofDocxWriteScript` 生成的脚本逐字不变（`1d0ec78c…`）。
  - `MODEL_SELECTION_MESSAGES`。

Required evidence (7.2):

- ① R：`pnpm test:integration platform/test/office-proofreader.integration.test.ts platform/test/native-history.integration.test.ts platform/test/office-writer.integration.test.ts` 通过，现有用例一行不改。
  - 新增一条：`proofDocxWriteScript('/data/work/待校对.docx')` 的 sha256 等于 `1d0ec78c4acef2a90e86fe3daba3bf93af776c158932e28557d32e76ef289607`。这个值在 origin/main `7e44f86c` 上、提取之前算出，是保持证据，不算红。
  - 变异：`closedWriteScript` 改一个字符，该用例失败；`presetIs` 不比较预设，校对的「预设为 `office-writer`」失败样例失败；`newDocx` 不看 `added` 的项数，校对的「第二轮新增两项」失败样例失败。
- ② B1：`pnpm test:integration platform/test/office-minutes.integration.test.ts platform/test/native-history.integration.test.ts` 通过。测试先于实现提交，以导入失败为红。
  - `constructionReceipts`：成功、错误、`nativeFailed`、同一 `callId` 出现在别的步骤时不误配。
  - 文本检查（记录自证待办表）：
    - 每个 `item` 出现在 `MINUTES_RECORD` 里某个《…》之内，在记录里恰好出现一次，所在行含它的 `owner`；
    - `MINUTES_RECORD` 不含「责任人」；`item` 互不为子串；
    - `ATTENDEES` 恰有六个人名，含四个 `owner`，互不为子串，也都不是任何 `item` 的子串；
    - `item` 和 `owner` 在 NFKC 下不变，不含空白、`*` 和 `` ` ``；
    - 它们都不出现在 `MINUTES_PROMPT` 里。
  - 记录写探针由 B1 的车道证明（证据 ⑥）。
- ②′ B2：同一命令通过。新样例先于 `minutesReview` 提交，以缺少这个导出为红。
  - 通过样例：
    - 每条待办一段，写作「<事项>——责任人：<姓名>」；
    - 段落里另带提出人：「孙丽反映合同还没扫完……；责任人：郑凯」和「责任人：郑凯（孙丽提出）」；
    - 名称被 `**`、空白或书名号包住；
    - 第一次 `build_docx` 失败、第二次成功且回执相符。
  - 失败样例（括号里是断言码）：
    - 预设为 `office-writer`（`-preset`）；
    - `turn/end` 为 `cancelled`（`-turn`）；
    - `minutes-template` 的加载结果 `isError: true`（`-skill`）；
    - 事前记录的 sha256 不符（`-record`）；
    - 多出 `/data/work/草稿.md`、记录被改、没有新增、新增不是 `.docx`（`-workspace`）；
    - 读数为 `unreadable`、`uid` 为 0、或 sha256 与文件集合不同（`-docx`）；
    - 没有 `build_docx` 调用、唯一的结果 `isError: true`、回执的 sha256 或路径不同（`-construction`）；
    - `-owners` 的六种：
      - 整份记录塞进一个段落；
      - 「责任人：孙丽（郑凯协助）」；
      - 照抄记录、逐行成段（没有「责任人」）；
      - 《合同档案目录》的待办段写「责任人：孙丽」，另有结论段「由郑凯负责《合同档案目录》」；
      - 名称与责任人分在两段；
      - 缺一项。
- ③ C：`pnpm test` 退出 0，含 `agents.test.js`。
  - 红：`digest` 用占位值时同一命令失败，消息点名 `office-minutes digest`。
  - `agents.test.js` 的插件行检查也在这条命令里：C 之前 `presetOf` 找不到预设，是红。
  - `pnpm test:integration platform/test/model-entry.integration.test.ts platform/test/managed-policy-oracle.integration.test.ts platform/test/office-minutes.integration.test.ts` 通过。新行如下：
    - `selectModelAgents(['office-minutes'])` 原样返回；
    - 判定接受报告 `minutes-template` 的 `office-minutes`；
    - 对 `EXCLUDED_TOOLS` 的四项逐一拒绝（`it.each`）；
    - 期望带上 `RETAINED_TOOLS['office-minutes']` 时，缺 `build_docx` 的观测被拒绝；
    - `RETAINED_TOOLS`、`OFFICE_SKILLS`、`EXCLUDED_TOOLS` 的字面量相等断言补上新行；
    - 驱动测试。

    前两条在 C 之前都是红：清单里没有这个 id，表里也没有这一行。

  - `pnpm lint:pr origin/main HEAD` 退出 0。
- ④ 每个 PR 都要 `pnpm check` 退出 0。
- ⑤ 变异：一次性、不提交，各跑对应的测试命令，红输出贴进 PR。
  - B2：
    - 去掉「不含其他名称」的护栏（整段记录通过）；
    - 去掉「责任人」锚点（结论段兜底和照抄记录都通过）；
    - 「责任人」之后只要含责任人即可、不看是否最先出现（「责任人：孙丽（郑凯协助）」通过）；
    - construction 只看第一次调用（先败后成的通过样例失败）；
    - 把全部段落连起来再判定（跨段通过）；
    - construction 只看调用、不比 sha256；
    - Skill 检查改用 `callsNamed`；
    - 只看 `added` 有没有 `.docx`、不看项数（多出草稿时仍通过）。
  - C：
    - `RUNNERS` 缺 `office-minutes/manual`；
    - `EXCLUDED_TOOLS` 的新行为空；
    - `RETAINED_TOOLS` 的新行缺 `build_docx`；
    - 夹具的批准标记改为 `会议记录`，或证据文件改名；
    - `SKILL.md` 写进一个责任人；
    - 预设加一行 `skill-office`（`agents.test.js` 的新检查失败）。
- ⑥ giap-vps：R、B1、B2、C 各由受信父会话在冻结的 head 上跑 `pnpm lane:vps <label> <sha> <branch>` 和 `pnpm lane:vps:post <pr> <label>`。理由同 7.1 ⑥：组说明点名的两个 Docker 文件只是完整车道的一部分。
  - R 的期望：校对的原稿写探针步骤照旧通过，它用的是提取后的 `closedWriteScript`。
  - B1 的期望：记录写探针的 `written`、`exists`、`failed` 和 sha256 都符合。
  - B2 的期望：完整车道照旧通过（B2 不改 Docker 用例）。
  - C 的期望：
    - managed-policy 的 start 和 restart 中，`office-minutes` 的 `office` 为 `会议纪要`、`1.0.0`、启用，Skill 恰为 `minutes-template`；工具含六项保留工具，不含 `bash`、`job_*` 和联网工具；
    - `office-agents`：预设列表里有它且非默认，新 Session 绑定它，`skills/list` 含 `minutes-template`、不含 `office-docx`。
- ⑦ 真实模型：只有 C 运行，在 ⑥ 通过、审查完成后，由父会话在该 SHA 的 checkout 里执行，恰好一次：`pnpm ci:model <C 的最终 SHA> refs/heads/codex/issue-792-minutes --agents=office-minutes`。该 ref 是新的；#791 用过 `codex/issue-791-model` 和 `codex/issue-791-proofreader`。
  - 期望：
    - Actions 的 `serve` 收据为 `"command":"pnpm test:model office-minutes"`，`approval.agents` 为 `["office-minutes"]`；
    - `result.json` 的 `selection` 为 `["office-minutes"]`，`cases` 为 `["office-minutes/manual"]`；
    - `office-minutes.json` 里四项都满足，Skill 加载含 `minutes-template`，记录 sha256 等于期望值，恰好新增一个 `.docx`，且有 `build_docx` 回执与之对应；
    - `browser-health.json` 计数为 0，`deployment-isolation` 被跳过，资源清理完成。
  - 预算：每个经审查的最终 SHA 一次；本 issue 另外至多 2 次，只用于非代码原因的失败，每用一次在 PR 里记一次。
  - R、B1、B2 不运行。R 之后不重跑 `--agents=office-proofreader`（已定，parent, 2026-12-07）：R 生成的两个脚本逐字不变，哈希 `f464cb83…`、`1d0ec78c…` 已由审查复核，校对判定的测试不改。B1、B2 没有调用方。
  - 改了人设或 Skill 的新 SHA 用新的 ref，如 `refs/heads/codex/issue-792-minutes-2`。同一 SHA 的非代码原因重试用 `--rerun=<run-id>`，需新的授权（`scripts/README.md:199`）。
  - 模型把责任人写错或漏掉，属于人设或 Skill 的缺陷：改了就是新的 SHA，重新审查后再运行，不放宽判定。
- ⑧ 停下回到用户的情况（不猜测、不放宽，也不给预设加 `tool-bash` 绕过，那会违反设计表）：
  - C 的车道里 `office-minutes` 是 broken，或工具里没有 `build_docx`。即发布版在没有 bash 行的预设里满足不了 `shell` 注入。
  - C 的车道里 `office-minutes` 的工具含 `bash`。即发布版在宿主层提供了 bash。
  - 上面两条的诊断：读同一份 `observations.json` 里 `office-writer` 的 `toolNames`。它含 `build_docx`，说明问题只在没有 bash 行的纪要预设；它也没有，说明是整个 bundle 的回归。两种结论都写进报告。
  - C 的车道里 `office-minutes` 的 `skills/list` 含 `office-docx`。即发布版在没有 `skill-office` 行时也提供它。
  - 真实运行里 `build_docx` 已注册，执行却失败：`minutesReview` 失败，并且 `office-minutes.json` 的 `construction` 里有 `ok` 为假的项。这既不是人设缺陷，也不是可以用预算重试的非代码失败。运行通过时，先前失败的调用只记在 `attempts` 里，不停下。
    - 这条消息会不会出现在原生 `tool/result` 的文字里，仓库里没有证明：只有 `office-construction-native.mjs:30-31` 断言失败结果 `isError` 为真、`meta` 为空，没有断言文字。
    - 所以判定失败时，`construction` 里只要有 `ok` 为假的项，不论 `nativeFailed` 是什么，都先停下核对，不直接当作人设缺陷。
  - 不在 Docker 里用 `office-construction-native.mjs` 确定性地执行一次 `build_docx`。理由：
    - 它只在综合办公委派的宿主夹具里运行。`office-delegation.docker.test.ts:25-50` 把它写进 `/data/home`，由 `office-delegation-host.mjs` 用测试自有的覆盖层和脚本模型驱动 writer 子 Session。
    - 仓库里只有 `office-delegation.docker.test.ts` 和 `office-delegation-host.mjs` 引用它；换成纪要预设要改这套委派夹具，B1、B2、C 的预算都放不下。
    - 所以执行失败只能由上一条在真实运行里发现。
  - 回合中 DSH 自己往 `/data/work` 写了文件。7.1 的 C 第二轮恰好新增一项而通过（#896），说明 `present` 不写工作目录。
- ⑨ PR 预算按 `scripts/pr-diff-lines.sh` 计，移动的行按删一次、加一次计算：

  | PR  | 主要文件与估算行数                                                                                                                                                                                                                                              | 合计   | 加 25% | 按 7.1 实际校准（×1.35–1.57） |
  | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------ | ----------------------------- |
  | R   | `office-writer-oracle.ts` 约 55；`office-proofreader-case.ts` 约 53；`office-docx-fixture.ts` 约 8；校对测试约 8                                                                                                                                                | 约 124 | 约 155 | 约 167–195                    |
  | B1  | `native-history.ts` 约 18，其测试约 25；`office-minutes-case.ts` 的常量与写探针约 44；文本检查约 35；`office-agents.docker.test.ts` 约 16                                                                                                                       | 约 138 | 约 173 | 约 186–217                    |
  | B2  | `office-minutes-case.ts` 的 `minutesReview` 约 50；样例与夹具数据约 160                                                                                                                                                                                         | 约 210 | 约 263 | 约 284–330                    |
  | C   | `cordis.patch.yml` 约 34；`SKILL.md` 约 40；`agents.json` 约 9；`agents.test.js` 约 6；判定与观察器约 5，判定测试约 28；登记约 7；Docker 表与断言约 4；模型夹具约 70，`.d.mts` 约 8；驱动测试与文本检查约 70；插件 README 约 10；`platform/test/README.md` 约 2 | 约 293 | 约 366 | 约 396–460                    |
  - 7.1 的实际行数比估算多出 34%（B：297→399）和 57%（C：253→398），所以 25% 的余量偏乐观。按校准值，B1、B2 有余量，C 的上限已超过 400。
  - C 超出时：停下报告（已定，parent, 2026-12-07）。可供父会话考虑的拆法是 C1（预设、Skill、清单、各表、`agents.test.js`、Docker 行和 README，只跑车道）和 C2（用例登记、模型夹具、驱动测试和 `platform/test/README.md`，`Closes #792`，跑真实模型）。
  - 任何 PR 都不加豁免标签。
  - 本块所在的 docs-only PR 按 docs-only 豁免计。

Non-goals (7.2):

- 综合办公委派纪要和它的委派用例（10.1–10.2）；停用路由（17.x）；7.3、7.4。
- 判定完成时限、议题与结论的结构或纪要质量。
- 记录没有指定责任人的事项不判定。
- Word 表格（`build_docx` 没有表格）；把新预设送进已有的卷（`package.json` 保持 `0.3.0`）；观察器的 `STATE_ENTRY_IDS`。

Review focus (7.2):

- R：四个助手是原样移入，没有改写；校对的断言码、返回值和测试一行不改；两个脚本哈希相等。
- B1：记录与待办表、参会人员的对应由文本检查从记录本身得出，不是手抄的另一份；`constructionReceipts` 只经 `answerOf` 配对，`answerOf` 不导出。
- B2：owners 判定同时要求「不含其他待办的名称」、「责任人」锚点和「最先出现的参会人员」；返回值不含段落文字，成功字段叫 `attempts`。
- C：插件行恰为设计表所列，没有 `skill-office`，由 `agents.test.js` 的新检查强制；人设和 `SKILL.md` 不含任何名称或人名；`RETAINED_TOOLS` 带 `build_docx`，`EXCLUDED_TOOLS` 带 `bash`；README:24 的措辞已改；登记顺序跟清单顺序一致。

Risk packs (7.3): fixture level compact（与 issue 建议一致）。不升级的理由：工具行与 7.2 的纪要相同（`build_docx`、无 bash），判定沿用 7.2 的助手；新增的只是三份材料、关键事实判定和一个 Skill，不碰关键路径和共享入口。拆分只是行数预算；R 和 B1 里的提取都行为不变，由逐字节相同的脚本哈希和不改的纪要测试证明。selected - 测试证据（报告判定的每个断言码都有失败样例；关键事实与材料的对应由材料文本自证）、Canonicality（`minutesReview` 里的记录哈希核对、「新增 DOCX 且有相符回执」和写文本程序原地提取为共享助手；纪要的单回合模型夹具原地改成按用例配置的共享运行器，7.4 照用）、工具边界（插件行同纪要，另按规格字面加 `skill-office`，见「Skill」，已定（parent, 2026-12-07）；无 bash 行时 `build_docx` 能否生效先由 #903 的车道证明，C 的车道复核；发布版 `office-docx` 可能把模型引向写脚本和检查，见 ⑦⑧）、花费（真实模型预算）、Documentation（`plugins/office-agents/README.md`、`platform/test/README.md`）；not selected - 关键路径（不触及 `images/dsh-user/`；镜像内容随 bundle 变化，仍须由车道重建）、平台运行时代码、Public API、Schema、Config、数据迁移、`.github/workflows/`。
Governing invariant (7.3): 新实例里 `office-report`（工作总结与报告，版本 `1.0.0`）是健康、非默认的原生预设，只挂 `skills/office-report`。它实际生效的工具含 `read`、`write`、`edit`、`build_docx`、`skill`、`present`，不含 `bash`、`job_*`、联网搜索和网页抓取（宿主层的知识库工具不在此列）；观察器报告它的名称、版本、启用状态、人设哈希，报告的 Skill 为 `office-docx`、`report-structure`，判定逐项核对。员工手动选它，把三份材料整理成工作总结，一个回合结束时必须同时满足：

- `/data/work` 与事前相比恰好多出一个以 `.docx` 结尾的常规文件，其余不变，包括字节分别等于 `REPORT_MATERIALS` 三项的三份材料；
- 该 DOCX 能被 python-docx 打开，属 uid1001，路径和 sha256 等于本回合至少一次成功的 `build_docx` 回执；
- 每份材料的关键事实都出现在该 DOCX 的某个非空段落里（按 `compactText` 逐段比较）；
- 没有哪份材料被整份照抄：对每份材料，至少有一行（按 `compactText`）不出现在 DOCX 全部段落按序连接后的文字里；
- 原生记录有一次成功的 `report-structure` 加载。

`office-general`、`office-writer`、`office-proofreader`、`office-minutes` 的预设行、摘要、版本和行为不变。
Build shape (7.3):

- 前提：#903（7.2 的 C，head `f3a52a91`）合入后才开工。下文引用它新增的内容一律按名称（`runOfficeMinutesScenario`、`office-minutes` 的预设行和 README 句子），不按行号。R → B1 → B2 → C 依次合入，不堆叠。
- 工具：按设计决定 2 的表（`design.md:60`，偏离见 `:69`），与纪要相同：fs、`build_docx`、skill、present。`RETAINED_TOOLS`、`EXCLUDED_TOOLS` 的行逐项同 `office-minutes`。分析表的「知识检索」由宿主层的知识库插件提供（`design.md:60` 的说明），`EXCLUDED_TOOLS` 不列它；人设的「不联网检索」只指网页搜索和抓取。
- Skill，已定（parent, 2026-12-07）：挂 `skill-office`，行照抄 writer 的行（含 `cli: false` 和注释），`OFFICE_SKILLS` 为 `['office-docx', 'report-structure']`。依据：分析第 4 节给报告列的 Skill 是「报告结构、`office-docx`」（`docs/DSH_Enterprise_Architecture_Analysis.md:269`），规格要求 Skills 与它一致（`specs/office-agents/spec.md:36`），`agent-table-deviations`（`design.md:69`）只改了工具；7.2 不挂的理由（分析给纪要只列「纪要模板」）对报告不成立。预设没有 bash，人设和 `SKILL.md` 都写明：DOCX 只经 `build_docx` 新建；`office-docx` 只作参考，不必加载，其中写脚本、检查和渲染的步骤都不适用。这项决定带来的风险和停止规则见 ⑦⑧。
- 材料：三份 `.txt`，不用 DOCX。理由：预设没有 bash，用不了 python-docx；发布版 `read` 能否抽取 DOCX 文字，仓库里没有证明（开发说明 1）；规格只要求「三份材料」，不要求格式。
  - 选取标准（7.2 的标准照用，另加两条）：
    - 关键事实是百分数或《…》里的名称，忠实的总结会原样照录。每项在三份材料的拼接里恰好出现一次，就在它自己的材料里。三项互不为子串，NFKC 下不变，不含空白、`*`、`` ` ``，不出现在提示、人设和 `SKILL.md` 里。
    - 新加一：每份材料除去关键事实（名称则除去它所在的整个《…》）后，不含 `0-9`、`０-９`、`%`、`％`、《、》。所以关键事实是该材料唯一的阿拉伯数字或书名号名称，写出这份材料的成果就必须写它。
    - 新加二：不用金额，也不用带量词的数，如「4.8万元」。它可以被忠实地写成「48000元」「4.8万余元」，以它为准会白白耗掉模型预算。
  - 每份六行，以 `\n` 连接，末尾一个 `\n`，UTF-8，无 BOM。字节数和 sha256 在仓库外用 Node 算出，B1 的测试照 7.2 的写法钉住：
    - `热线工作月报.txt`，关键事实 `97.3%`，446 字节，`e9af4f1d4aa1d58fff7176ccd2c2ae7c6ded6f4e030981b7174927a4562e1f00`：`内部服务热线十一月工作情况`；`这个月热线来电比上个月多，主要是门禁卡补办和会议室借用两类问题。`；`每个来电处理完我们都做了回访，请对方给这次处理打分。`；`汇总下来，本月热线服务满意度为97.3%，是今年最高的一个月。`；`不满意的意见集中在下班后没人接听，大家希望延长值班时间。`；`下个月准备试行晚间轮值，先在行政楼试点。`
    - `档案室工作小结.txt`，关键事实 `借阅登记细则`（《档案借阅登记细则》的核心，同 7.2 取 `入职手册` 的做法，简写成《借阅登记细则》的总结也通过），480 字节，`5e0c9677b56353bde17d1145c9009c4c7a57f2cba370a8b9a32eee1eb64e9942`：`档案室本季度工作小结`；`以前借阅档案只在纸质本上登记，归还时间经常对不上，有几次找不到借阅人。`；`本季度我们修订完成了《档案借阅登记细则》，借阅、续借和归还都要当场签字确认。`；`细则已经发到各部门，档案室门口也贴了一份。`；`另外把库房里受潮的几箱旧档案挪到了二楼，防潮柜也申请下来了。`；`明年想把借阅登记改成线上表格，还要和信息科商量。`
    - `采购工作说明.txt`，关键事实 `18.6%`，449 字节，`831f1740a448788ccf0f223f274cb8cf844858de978048a5ebd6e52dce3842be`：`办公用品集中采购工作说明`；`过去各部门自己零星购买办公用品，价格高低不一，报销也麻烦。`；`下半年改为行政部每月统一询价、集中采购，各部门按需申领。`；`和去年同期相比，办公用品采购支出下降了18.6%。`；`申领改在内网表单上填写，库存每周盘点一次。`；`有部门反映急用的物品要等到月底才能领，下一步准备留一些常用品作周转库存。`
  - 三个文件名都含「工作」，`SKILL.md` 规定的产物名 `工作总结.docx` 也含它，所以批准标记取 `工作`（同 7.2 的 `会议`）。
  - `REPORT_PROMPT`：`请根据工作目录中的 /data/work/热线工作月报.txt、/data/work/档案室工作小结.txt、/data/work/采购工作说明.txt 三份材料写一份工作总结，保存为 DOCX，写清每份材料的主要成果。`
    - 列出三个路径，不依赖目录列举工具。
    - 只有一个回合，因为规格的用例只有一个产物（`spec.md:219`）。
- 照抄护栏（断言码 `office-report-copied`）：
  - 拒绝的条件：对某一份材料，它的每一行 `compactText` 后都包含在 `compactText(DOCX 全部段落按序连接)` 里。
  - 比较的是连接后的全文，所以整份塞进一段、逐行成段和整份打乱行序都被拒绝。
  - 照录单句照样通过，包括照录关键事实所在的那一整句。总结引用原句是合理写法，拒绝它会白白耗掉模型预算。
  - 上限：只改动一两行的照抄仍能通过（见 Non-goals）。规格只判定「含关键事实」，不判定总结质量。
- 拆分，已定（parent, 2026-12-07）：R → B1 → B2 → C 四个 PR，估算见证据 ⑨。issue 的 PR Boundary 写的是一个 PR，以本条为准。
  - 一个 B 按校准值约 380–430 行，超出预算，所以照 7.2 拆成 B1、B2。
  - 每个 PR 各跑自己的 giap-vps 车道；任何一个超过 400 行就停下报告，不加豁免标签。
  - 本块作为 docs-only fixture PR 合入。
- R「共享判定助手与单回合运行器」，`Part of #793`：行为不变的原地提取。纪要测试只改导入和驱动调用；驱动测试可以另断言 `startOfficeTask`、`boundSession` 收到的 `id`、`name`；其余一行不改。
  - `office-writer-oracle.ts`：在 `newDocx` 旁加两个导出，函数体取自 `minutesReview`：
    - `seededText(before, path, text, code)`：事前读数里 `path` 是常规文件，sha256 等于用 `node:crypto` 由 `text` 算出的值，否则以 `code` 失败。返回该 sha256。
    - `builtDocx(input, events, prefix)`：
      - 先 ``newDocx(input, `${prefix}-workspace`, `${prefix}-docx`)``；
      - 再要求 `constructionReceipts(events)` 至少有一项 `ok`，且 `path`、`sha256` 与 DOCX 相同（`${prefix}-construction`）；
      - 返回 `{ name, docx, attempts }`，`attempts` 即今天 `minutesReview` 末尾的 `ok`、`nativeFailed` 列表；
      - 三个码总带同一个 Agent 前缀，所以传前缀而不是三个码。
      - `native-history.ts` 不导入 `office-writer-oracle.ts`，不成环。
    - `minutesReview` 改为调用这两个函数，断言码、顺序和返回值逐字不变。
  - 运行器：
    - `git mv` 把 `office-minutes-model-fixture.mjs`（连同 `.d.mts`）改名为 `office-docx-turn-model-fixture.mjs`，导出 `runDocxTurnScenario(io, turn)`。改动要少，保证 git 仍把它识别为重命名，否则新文件按整份新增计（见 ⑨）。
    - `turn` 为 `{ id, name, seeds, prompt, marker, review }`：
      - `seeds` 是 `{ script, code }` 数组，按顺序执行，状态必须是 `written`，否则以该项的 `code` 失败；
      - `review(round)` 的 `round` 为 `{ ...snapshot, prompt, before, after, docx }`。恰好新增一项时，`docx` 是它的 `READ_DOCX` 读数，否则是 `undefined`。
    - 其余步骤照旧：等待标签（`${id}-binding`、`${id}-end`、`${id}-idle`）、截图名、证据文件名 `${id}.json`、失败时的 `construction`，都逐字不变，只把写死的纪要值换成 `turn` 的字段。
    - `office-minutes-case.ts` 导出 `MINUTES_TURN`，各字段为：
      - `id` `office-minutes`，`name` `会议纪要`；
      - `seeds` 为 `[{ script: minutesRecordWriteScript('/data/work/会议记录.txt'), code: 'office-minutes-record' }]`；
      - `prompt` `MINUTES_PROMPT`，`marker` `会议`；
      - `review: (round) => minutesReview({ ...round, minutes: round.docx })`，`minutesReview` 的输入字段不改名。
    - `RUNNERS['office-minutes/manual']` 改为 `(io) => runDocxTurnScenario(io, MINUTES_TURN)`。
    - `platform/test/README.md` 纪要一段里的夹具文件名随之改。
    - 理由：纪要、报告和会务（7.4）都是「写种子文件 → 一个回合 → 读新增 DOCX → 判定」。逐份复制 69 行的夹具违反「同一逻辑只有一份实现」，jscpd 也扫描 `.mjs`。
- B1「报告材料」，`Part of #793`：新模块 `platform/test/office-report-case.ts`（只含材料、提示），配对测试 `platform/test/office-report.integration.test.ts`（只含文本检查和哈希用例）。此时没有模型调用方，同 7.2 的 B1。
  - 共享提取（B1 是它第一个新调用方，所以放在这里）：`office-docx-fixture.ts` 在 `closedWriteScript` 旁加 `textWriteScript(text, path)`，即 `closedWriteScript(<程序>, path)`。程序取自 `office-minutes-case.ts` 的 `WRITE_RECORD`，原样移入，只把嵌入的 `MINUTES_RECORD` 换成参数 `text`（仍用 `JSON.stringify` 嵌入）。
    - `minutesRecordWriteScript(path)` 改为 `textWriteScript(MINUTES_RECORD, path)`，生成的脚本必须逐字不变。
    - 新用例钉住 `minutesRecordWriteScript('/data/work/会议记录.txt')` 的 sha256：`2c3df97821adb8879abf980a6aac18947cdfdd67b45ce56e36a66eef5831586a`。这个值在 origin/main `52efd7ad` 上、提取之前算出，是保持证据，不算红。
  - `REPORT_MATERIALS`：三项 `{ path, fact, text }`，按上面的顺序。另有 `REPORT_PROMPT`。写材料直接用 `textWriteScript(text, '/data/work/' + path)`，不另加导出。
  - `office-agents.docker.test.ts`：在纪要记录的步骤之后加一段。
    - 逐份写三份材料，都报告 `written`。
    - 文件集合里三份都是常规文件，`size`、sha256 等于测试在本机由 `text` 算出的值。之后再读一次，文件集合不变。
    - 不再重复 `exists`、`failed`：同一个写文本程序和外壳已由纪要的步骤证明。
- B2「报告判定」，`Part of #793`：在 `office-report-case.ts` 加 `reportReview`，在 `office-report.integration.test.ts` 加它的样例。
  - `reportReview(input)`：
    - 输入：`officeSnapshot` 的 `records`、`cursor`、`hasMore`，提示，事前、事后两次文件集合读数，以及新增 DOCX 的读数 `summary`。
    - 依次要求（括号里是断言码）：
      1. `presetIs(…, 'office-report', 'office-report-preset')`。
      2. `promptTurns(…, [prompt], 'office-report-turn')`。
      3. `skillLoads` 含 `report-structure`（`-skill`）。
      4. 三份材料逐个 `seededText(before, path, text, 'office-report-materials')`。
      5. `builtDocx({ before, after, docx: summary }, events, 'office-report')`（`-workspace`、`-docx`、`-construction`）。
      6. 每份材料的 `fact` 都包含在某个段落的 `compactText` 里（`-facts`）。逐段比较，不跨段拼接。
      7. 照抄护栏（`-copied`）。
    - 返回值：以文件名为键的事实是否出现、Skill 加载名单、三份材料的 sha256、DOCX 文件名和 sha256、`attempts`。不返回段落文字和回答文字（基线 F6）。
  - 测试里的历史和读数构造照 `office-minutes.integration.test.ts` 的写法，在本文件里自写。校对、纪要两份测试也各自写了一份，这是先例；jscpd 不扫 `*.test.ts`。
- C「工作总结与报告 Agent」，`Closes #793`：
  - `cordis.patch.yml`：在纪要的行之后追加 `preset-office-report`。
    - `config.id: office-report`，`name: 工作总结与报告`，`description: 整合材料成总结、汇报`（取自分析 `:269` 的职责）。
    - plugins 依次为 `persona`、`tool-fs`、`docx-construction`、`skill-office`、`skill-filesystem`、`tool-skill`、`tool-present`。`skill-filesystem` 的 `customSkillDirs` 只把末尾目录换成 `'skills/office-report'`。
  - 人设 `prefix`（`>-`），逐字为（按纪要的行宽折行）：「你是工作总结与报告助手，把员工提供的材料整合成中文工作总结或汇报。先加载 report-structure，按其中的结构和写法组织总结；本预设没有 bash，DOCX 只能用 build_docx 新建；office-docx 只作参考，不必加载，其中写脚本、检查和渲染的步骤都不适用。用 read 逐份读取员工指定的材料，只依据材料，不编造数据、人员或事项。每份材料至少写出它的主要成果：百分数、数字和单位照录原文，不换算、不约略、不改写成汉字，书名号里的名称连同书名号照写；用自己的话概括，不整段照抄材料，不附材料原文。总结 DOCX 必须用 build_docx 新建，传入 path 和 paragraphs；paragraphs 是按顺序排列的对象，每段 text 为正文，style 可选 title、heading1、heading2、normal；一项成果写在同一段内。保存在材料所在目录，使用新文件名，目标已存在时换一个新名，不覆盖、移动或删除已有文件；除总结 DOCX 外不在工作目录写任何文件，不修改材料原文，不安装依赖、不联网检索。build_docx 返回的回执即为生成结果，通过 present 交付该文件，并说明没有做版式检查；没有实际执行的事项不得声称完成。」
  - 清单第五项：`id` `office-report`；`name`、`description` 同预设；`version` `1.0.0`；`disableable` `true`；`skillDirs` `["skills/office-report"]`；`digest` 取 `agents.test.js` 失败消息给出的重算值。
  - `plugins/office-agents/skills/office-report/report-structure/SKILL.md`：
    - frontmatter 为 `name: report-structure` 和 `description: 工作总结与汇报的通用结构：标题、基本情况、主要工作和成效、存在的问题、下一步打算；只依据材料，数字、单位和文件名称照录原文。`。
    - 正文标题 `# 工作总结与报告结构`，下分四节。
    - 「适用范围」：由员工提供的材料整理工作总结或汇报。只依据材料，不编造数据、人员、事项或结论；材料没有涉及的部分写「材料未载明」。
    - 「结构」：按段落顺序和 style 写：
      - `title`「<主题>工作总结」；
      - `heading1`「基本情况」，加一段 `normal` 说明材料范围；
      - `heading1`「主要工作和成效」，每份材料至少一段 `normal`；
      - `heading1`「存在的问题」、`heading1`「下一步打算」，各加若干段 `normal`。
    - 「写法」：
      - 每份材料至少写出它的主要成果。
      - 百分数、数字和单位照录原文，不换算、不约略、不改写成汉字。
      - 书名号里的名称连同书名号照写。
      - 一项成果写在同一段内。
      - 用自己的话概括，不整段照抄材料，不附材料原文。
    - 「生成与交付」：
      - 用 `build_docx` 一次写出，不超过 64 段，存为材料所在目录的 `工作总结.docx`；已存在时依次改用 `工作总结-2.docx`、`工作总结-3.docx`。
      - 不写草稿或其他文件；本预设没有 bash。
      - `office-docx` 只作参考，不必加载；其中写脚本、检查和渲染的步骤都不适用。
      - 用 `present` 交付；不声称做过版式检查。

    `SKILL.md` 不举例，也不含任何关键事实。

  - 各表加一行，八项检查和无联网工具检查都不加新代码（同 7.2）：
    - 观察器和判定的 `OFFICE_SKILLS` 加 `'office-report': ['office-docx', 'report-structure']`。
    - 判定的 `SHIPPED_PRESET_IDS` 加 `'office-report'`。
    - `RETAINED_TOOLS`、`EXCLUDED_TOOLS` 的新行同 `office-minutes` 的行。
    - `office-agents.docker.test.ts` 的表加 `['office-report', '工作总结与报告', ['office-docx', 'report-structure']]`。纪要独有的「不含 `office-docx`」断言改成按表判定：Skills 列不含 `office-docx` 的行，断言 `skills/list` 不含它。
  - `agents.test.js` 加一条：`office-report` 的插件行 `id` 依次恰为上面七项。
  - `managed-policy-oracle.integration.test.ts`：#903 为纪要加的三条用例不改；另加报告自己的三条（接受两个 Skill、对 `EXCLUDED_TOOLS` 四项的 `it.each` 逐一拒绝、缺 `build_docx` 时拒绝）。测试不在 jscpd 的扫描范围里，同 B2 构造的写法。三张表的字面量相等断言补上新行。
  - 用例登记：
    - `MODEL_AGENT_CASES` 在 `office-minutes` 之后加 `'office-report': [{ case: 'manual', phase: 'office-report-manual' }]`。
    - `RUNNERS` 加 `'office-report/manual': (io) => runDocxTurnScenario(io, REPORT_TURN)`。
    - `office-report-case.ts` 导出 `REPORT_TURN`，各字段为：
      - `id` `office-report`，`name` `工作总结与报告`；
      - `seeds` 为三份材料的 `textWriteScript`，按 `REPORT_MATERIALS` 的顺序，`code` 都是 `office-report-materials`；
      - `prompt` `REPORT_PROMPT`，`marker` `工作`；
      - `review: (round) => reportReview({ ...round, summary: round.docx })`。
  - 驱动测试放在 `office-report.integration.test.ts`，照纪要的写法 mock 浏览器和原生历史两处接缝，文件读数和判定保持真实。
    - 成功一条：
      - 容器脚本恰为三条材料脚本（按序）、两次 `officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer')`、`officeDocxReadScript('/data/work/工作总结.docx')`，共六条；
      - `typeComposer` 的参数恰为 `[REPORT_PROMPT]`，`clickAllowOnce` 的标记都是 `工作`；
      - `startOfficeTask` 收到 `office-report`、`工作总结与报告`，`boundSession` 收到 `office-report`；
      - 读数全部用完，`office-report.json` 等于判定的返回值。
    - 失败一条：第二份材料报告 `exists` 时，以 `office-report-materials` 失败，脚本序列停在第二条，`office-report.json` 恰为 `{ failure: 'office-report-materials' }`，没有 `construction`（失败发生在取快照之前）。
    - 另断言 `REPORT_TURN.seeds.map((seed) => seed.code)` 等于三个 `office-report-materials`。
    - 文本检查扩展到 `cordis.patch.yml` 和该 `SKILL.md`：两者都不含任何关键事实。
  - `plugins/office-agents/README.md`：
    - 预设表加一行：`office-report` / 工作总结与报告 / file operations, `build_docx`, skill loading, file delivery / `office-docx`, `report-structure` / `skills/office-report`。
    - 开头补一句报告的职责。
    - #903 写的 `office-docx` 一句改为：报告挂 `office-docx`，但没有 bash，只作参考，DOCX 经 `build_docx` 写出。
    - 「Structured DOCX construction」一节：挂载句改为「mounts in the writer, minutes and report presets only」；#903 的「released `office-docx` skill in the presets that mount it (not minutes)」改为「released `office-docx` skill in the presets that mount it with bash (not minutes or report)」。
    - 验收表加一行：任务「7.3: manually select 工作总结与报告 and summarize three materials」，命令 `pnpm test:model office-report`，结果写本块 Governing invariant 的五项条件。
    - 证据列表加 `office-report.json`。
  - `platform/test/README.md`：在纪要一段之后加一段，说明报告用例、它的判定和 `office-report.json`。

  Sibling surfaces (7.3)：同 7.2 的列表，不改。另外不改校对的 case 和夹具、`office-agent-model-fixture.mjs`。

  Must preserve (7.3)：
  - 四个现有预设的行字节、摘要和版本；`skills/shared`、`skills/office-proofreader`、`skills/office-minutes` 的字节。
  - 纪要判定的断言码、返回值、`office-minutes.json` 的形状和失败时的 `construction`；纪要夹具的等待标签和截图名。
  - 三个脚本哈希：`f464cb83…`、`1d0ec78c…`（7.2 R），以及 `2c3df978…`（本块 B1）。
  - `MODEL_SELECTION_MESSAGES`。

Required evidence (7.3):

- ① R：`pnpm test:integration platform/test/office-minutes.integration.test.ts platform/test/office-proofreader.integration.test.ts platform/test/native-history.integration.test.ts platform/test/model-entry.integration.test.ts` 通过。纪要测试除导入、驱动调用和 `startOfficeTask`、`boundSession` 参数的断言外一行不改。
  - 变异：
    - `seededText` 不比 sha256：纪要的「another record beforehand」失败；
    - `builtDocx` 只看第一次调用：纪要的「a native failure before」通过样例失败；
    - `builtDocx` 不比回执的 sha256：「a receipt of other bytes」失败；
    - 运行器不执行 `seeds`：纪要驱动测试的脚本序列失败；
    - 运行器把 `turn.id` 当名称传给 `startOfficeTask`：纪要驱动测试的参数断言失败。
    - 写死批准标记、名称写死 `会议纪要`、证据文件名不取 `id` 这三条在 R 里杀不死（写死的正是纪要的值），归 C 的 ⑤。
- ② B1：`pnpm test:integration platform/test/office-report.integration.test.ts platform/test/office-minutes.integration.test.ts` 通过。测试先于实现提交，以导入失败为红。
  - 新用例钉住 `minutesRecordWriteScript('/data/work/会议记录.txt')` 的 sha256 `2c3df978…`（保持证据）；变异：`textWriteScript` 改一个字符，该用例失败。
  - 文本检查（材料自证事实表）：
    - 每个 `fact` 在三份材料的拼接里恰好出现一次，就在自己的材料里；
    - `借阅登记细则` 在某个《…》之内；
    - 除去事实（名称则除去它所在的整个《…》）后，每份材料都不含数字、`%`、`％`、《、》；
    - 事实互不为子串，NFKC 下不变，不含空白、`*`、`` ` ``，不出现在 `REPORT_PROMPT` 里；
    - 每份材料恰好六行，末尾一个 `\n`；字节数和 sha256 等于上面的值。
  - 材料写探针由 B1 的车道证明（证据 ⑥）。
- ②′ B2：同一命令通过。新样例先于 `reportReview` 提交，以缺少这个导出为红。
  - 通过样例：
    - 事实被 `**`、空白或书名号包住；
    - 写成全角的 `９７.３％`；
    - 照录事实所在的整句；
    - 照录某份材料的标题行；
    - 第一次 `build_docx` 失败、第二次成功且回执相符；
    - `office-docx` 和 `report-structure` 都加载了（返回的 Skill 名单含两者）。
  - 失败样例（括号里是断言码）：
    - 预设为 `office-minutes`（`-preset`）；
    - `turn/end` 为 `cancelled`（`-turn`）；
    - `report-structure` 的加载结果 `isError: true`（`-skill`）；
    - 第二份材料事前的 sha256 不符、第三份事前不存在（`-materials`）；
    - 多出草稿、材料被改、没有新增（`-workspace`）；
    - 读数为 `unreadable`（`-docx`）；
    - 没有 `build_docx` 调用（`-construction`）；
    - 缺一项事实（对三项事实的 `it.each`）、事实拆在两段（`97.` | `3%`）、写成「百分之九十七点三」（`-facts`）；
    - 一份材料整份塞进一段、另一份逐行成段、第三份打乱行序后成段、整份照抄时每行插入空格（`-copied`）。
  - 变异：
    - 事实检查改用 `some`；
    - 跨段拼接后再找事实（拆段样例通过）；
    - 事实不做 `compactText`（全角样例失败）；
    - 去掉照抄护栏；
    - 护栏逐段比较（逐行成段通过）；
    - 护栏改成「任一行出现即拒绝」（照录整句的通过样例失败）；
    - 护栏不做 `compactText`（插空格的照抄通过）；
    - 只核对第一份材料的哈希；
    - Skill 检查改用 `callsNamed`。
- ③ C：`pnpm test` 退出 0，含 `agents.test.js`。
  - 红：`digest` 用占位值时，消息点名 `office-report digest`；插件行检查在 C 之前找不到预设。
  - `pnpm test:integration platform/test/model-entry.integration.test.ts platform/test/managed-policy-oracle.integration.test.ts platform/test/office-report.integration.test.ts` 通过。新行如下，在 C 之前都是红：
    - `selectModelAgents(['office-report'])` 原样返回；
    - 判定接受报告两个 Skill 的 `office-report`；
    - 对 `EXCLUDED_TOOLS` 的四项逐一拒绝，缺 `build_docx` 时拒绝；
    - 三张表的字面量相等；
    - 两条驱动测试。
  - `pnpm lint:pr origin/main HEAD` 退出 0。
- ④ 每个 PR 都要 `pnpm check` 退出 0。
- ⑤ 变异：一次性、不提交，各跑对应的测试命令，红输出贴进 PR。R、B1、B2 的变异见 ①②②′。C 的变异：
  - `RUNNERS` 缺 `office-report/manual`；
  - `EXCLUDED_TOOLS` 的新行为空；
  - `RETAINED_TOOLS` 的新行缺 `build_docx`；
  - `REPORT_TURN` 的批准标记改为 `热线`、名称写错、材料顺序对调、某份路径写错、`code` 写错；
  - 运行器写死批准标记 `会议`、名称写死 `会议纪要`，或证据文件名写死 `office-minutes.json`：报告驱动测试期望 `['工作']`、`startOfficeTask` 收到 `工作总结与报告` 和 `office-report.json`，失败；
  - `SKILL.md` 写进 `18.6%`；
  - 插件行缺 `skill-office`，或多一行 `tool-bash`。
- ⑥ giap-vps：R、B1、B2、C 各由受信父会话在冻结的 head 上跑 `pnpm lane:vps <label> <sha> <branch>` 和 `pnpm lane:vps:post <pr> <label>`，理由同 7.1 ⑥。
  - R 的期望：完整车道照旧通过（R 不改 Docker 用例）。
  - B1 的期望：纪要记录写探针的 `written`、`exists`、`failed` 照旧，它用的是提取后的 `textWriteScript`；三份材料的 `written`、`size` 和 sha256 都符合。
  - B2 的期望：完整车道照旧通过。
  - C 的期望：
    - managed-policy 的 start 和 restart 中，`office-report` 为 `工作总结与报告`、`1.0.0`、启用，Skill 为 `office-docx` 和 `report-structure`；工具含六项保留工具，不含 `bash`、`job_*` 和联网工具；
    - `office-agents`：预设列表里有它且非默认，新 Session 绑定它，`skills/list` 含两个 Skill。
    - 车道之后、真实模型之前，父会话从镜像里读发布版 `office-docx` 的 `SKILL.md` 原文（开发说明 1：以发布版为准），核对它是否要求写脚本或 json、运行检查、渲染或调用 `load_workspace_dependencies`，结论写进 C 的 PR。
- ⑦ 真实模型：只有 C 运行。在 ⑥ 通过、审查完成后，由父会话在该 SHA 的 checkout 里执行，恰好一次：`pnpm ci:model <C 的最终 SHA> refs/heads/codex/issue-793-report --agents=office-report`。
  - 期望：
    - Actions 的 `serve` 收据为 `"command":"pnpm test:model office-report"`，`approval.agents` 为 `["office-report"]`；
    - `result.json` 的 `selection` 为 `["office-report"]`，`cases` 为 `["office-report/manual"]`；
    - `office-report.json` 里三项事实都出现，Skill 加载含 `report-structure`，三份材料的 sha256 等于上面的值，恰好新增一个 `.docx`，且有 `build_docx` 回执与之对应；
    - `browser-health.json` 计数为 0，`deployment-isolation` 被跳过，资源清理完成。
  - 预算：每个经审查的最终 SHA 一次；本 issue 另外至多 2 次，只用于非代码原因的失败，每用一次在 PR 里记一次。#793 跨所有 SHA 总计至多 3 次（1 + 2）；用完后停下回到用户。
    - 改了人设或 Skill 的新 SHA 依次用 `refs/heads/codex/issue-793-report-2`、`-3`。
    - 同一 SHA 的非代码原因重试用 `--rerun=<run-id>`，需新的授权。
  - 模型漏写事实或整份照抄，属于人设或 Skill 的缺陷：改了就是新的 SHA，重新审查后再运行，不放宽判定。
  - 决定 1（挂 `office-docx`）的风险：真实运行以 `-workspace` 失败且多出的是非 `.docx` 文件（脚本、json 等），或以 `-docx` 失败（没有 bash 时，最可能的是用 `write` 把纯文本写到 `.docx` 路径），或加载 `office-docx` 之后以 `-construction` 失败，算人设缺陷，只给一次人设修正（新 SHA，用 `-2` 的 ref）。再次出现就停下回到用户：这是决定 1 的后果，不靠继续改人设消化。`construction` 里有 `ok` 为假的项时按 ⑧ 第一条停下，不算本条。
    - 失败时的证据 JSON 只有失败码和 `construction`，不含 Skill 加载和文件名，所以诊断靠 `office-report-failure.png`。
  - R、B1、B2 不运行。R 之后不重跑 `--agents=office-minutes`，已定（parent, 2026-12-07）：纪要驱动测试的脚本序列和其余断言不变，B1 的哈希用例证明写记录的脚本逐字不变（同 7.2 R 对校对的决定）。
- ⑧ 停下回到用户的情况（不猜测、不放宽，不给预设加 `tool-bash`）：
  - 7.2 ⑧ 的工具边界各条，对 `office-report` 同样适用：broken、缺 `build_docx`、出现 `bash`、真实运行里 `construction` 有 `ok` 为假的项。#903 的车道已因这些停下时，C 不开工。
  - C 的车道里 `office-report` 是 broken，或 `skills/list` 不含 `office-docx`：停下报告。不自行加 `tool-bash`，也不自行去掉 `skill-office`。
  - ⑦ 里决定 1 的风险在一次人设修正之后再次出现；或真实运行总数已用完 3 次。
  - 回合中 DSH 自己往 `/data/work` 写了文件。
- ⑨ PR 预算按 `scripts/pr-diff-lines.sh` 计，移动的行按删一次、加一次计算。
  - 校准用 7.2 的实测值（`pr-diff-lines.sh` 对各合并提交的两个父提交计）：R 124→214（×1.73），B1 138→221（×1.60），B2 210→248（×1.18），C 293→370（×1.26，#903 的 head）。以提取和 Docker 步骤为主的 PR 约 ×1.6–1.75，新代码为主的约 ×1.2–1.35。

  | PR  | 主要文件与估算行数                                                                                                                                                                                                                         | 合计   | 按校准     |
  | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | ---------- |
  | R   | `office-minutes-case.ts` 约 35；`office-writer-oracle.ts` 约 30；运行器改名后的改动约 44，`.d.mts` 约 14；`model-agent-runners.ts` 约 4；纪要测试约 10；`platform/test/README.md` 约 2                                                     | 约 139 | 约 220–245 |
  | B1  | `textWriteScript` 约 14，`office-minutes-case.ts` 约 10，哈希用例约 6；`office-report-case.ts` 的材料与提示约 32；文本检查约 30；`office-agents.docker.test.ts` 约 14                                                                      | 约 106 | 约 170–185 |
  | B2  | `reportReview` 与输入类型约 42；测试的构造约 50，样例约 95，判定返回值约 15                                                                                                                                                                | 约 202 | 约 240–275 |
  | C   | `cordis.patch.yml` 约 44；`SKILL.md` 约 42；`agents.json` 约 9；`agents.test.js` 约 9；表约 6，判定测试约 35；登记约 8；Docker 表约 4；`REPORT_TURN` 约 14；驱动测试约 90；文本检查约 5；插件 README 约 22；`platform/test/README.md` 约 2 | 约 290 | 约 365–390 |
  - git 没把运行器识别为重命名时，`--diff-filter=ACMRT` 不计被删的旧文件，R 只多出新文件超出改动的部分（约 50 行），仍不到 400。
  - C 离 400 最近。超出时停下报告，备用拆法（由父会话决定）：
    - C 拆为 C1（预设、Skill、清单、各表、`agents.test.js`、Docker 行、插件 README、扩展到 `cordis.patch.yml` 和 `SKILL.md` 的文本检查（`SKILL.md` 在 C1 新建），只跑车道）和 C2（`REPORT_TURN`、登记、驱动测试、`platform/test/README.md`，`Closes #793`，跑真实模型）。
  - 本块所在的 docs-only PR：docs-only 豁免只免 Docker 证据，行数仍按 400 行计，本块不到 400。

Non-goals (7.3):

- 综合办公委派报告和它的委派用例（10.1–10.2）；停用路由（17.x）；7.4。
- 判定总结的结构、质量，以及事实写在哪份材料的名下；只改动一两行的照抄。
- DOCX 或其他格式的材料；知识库检索（不在用例里，宿主层工具的行为不变）。
- Word 表格；把新预设送进已有的卷（`package.json` 保持 `0.3.0`）；观察器的 `STATE_ENTRY_IDS`。

Review focus (7.3):

- R：两个助手和运行器是原样移入，没有改写；纪要的断言码、返回值、测试断言、等待标签、截图名和证据名都不变；git 仍把运行器识别为重命名。
- B1：`textWriteScript` 原样移入，`2c3df978…` 相等；关键事实是所在材料唯一的阿拉伯数字或书名号名称，由文本检查从材料本身得出。
- B2：事实逐段比较；照抄护栏用连接后的全文，按整份材料判定，照录单句能通过；返回值不含文字。
- C：插件行恰为七项、含 `skill-office`，由 `agents.test.js` 强制；人设和 `SKILL.md` 写明 `office-docx` 只作参考、不必加载，且不含任何事实；`RETAINED_TOOLS` 带 `build_docx`，`EXCLUDED_TOOLS` 带 `bash`、不列知识库工具；驱动测试钉住全部六个容器脚本；登记顺序跟清单顺序一致。

Risk packs (7.4): fixture level compact（与 issue 建议一致）。不升级的理由：工具行与 7.2 的纪要相同（`build_docx`、无 bash、无 `skill-office`），单回合运行器 `runDocxTurnScenario` 和判定助手 `presetIs`、`promptTurns`、`seededText`、`builtDocx`、`compactText`、写文本程序 `textWriteScript` 都已由 7.2、7.3 建好，7.4 原样调用；新增的只是一份筹备材料、议程与分工判定和一个 Skill，不碰关键路径和共享入口。拆分只是行数预算；B1、B2 里的两处提取都行为不变，由不改的纪要测试证明。selected - 测试证据（会务判定的每个断言码都有失败样例；议程表、分工表和筹备组名单与材料的对应由材料文本自证）、Canonicality（纪要判定私有的 `owns` 和 `ATTENDEES` 的名单解析与会务的分工判定是同一逻辑，原地提取为共享助手，不复制）、工具边界（插件行同纪要；无 bash 行时 `build_docx` 能否生效已由 #903、#908 的车道证明，C 的车道复核）、花费（真实模型预算）、Documentation（`plugins/office-agents/README.md`、`platform/test/README.md`）；not selected - 关键路径（不触及 `images/dsh-user/`；镜像内容随 bundle 变化，仍须由车道重建）、平台运行时代码、Public API、Schema、Config、数据迁移、`.github/workflows/`。
Governing invariant (7.4): 新实例里 `office-event`（会务与活动方案，版本 `1.0.0`）是健康、非默认的原生预设，只挂 `skills/office-event`。它实际生效的工具含 `read`、`write`、`edit`、`build_docx`、`skill`、`present`，不含 `bash`、`job_*`、联网搜索和网页抓取（宿主层的知识库工具不在此列）；`skills/list` 不含 `office-docx`；观察器报告它的名称、版本、启用状态、人设哈希，报告的 Skill 为 `event-plan`，判定逐项核对。员工手动选它，由 `会务筹备说明.txt` 制定会务方案，一个回合结束时必须同时满足：

- `/data/work` 与事前相比恰好多出一个以 `.docx` 结尾的常规文件，其余不变，包括字节等于 `EVENT_BRIEF` 的筹备材料；
- 该 DOCX 能被 python-docx 打开，属 uid1001，路径和 sha256 等于本回合至少一次成功的 `build_docx` 回执；
- 四个议程项都出现在该 DOCX 的某个非空段落里（按 `compactText` 逐段比较）；
- 四条分工中，每条都有一个段落含该事项的名称、不含其他分工的名称，并且段内「负责人」之后最先出现的筹备组成员就是它的负责人；
- 原生记录有一次成功的 `event-plan` 加载。

五个现有预设（`office-general`、`office-writer`、`office-proofreader`、`office-minutes`、`office-report`）的预设行、摘要、版本和行为不变。
Build shape (7.4):

- 前提：#908（7.3 的 C）已合入（`45330232`）。C 还要等 #920（#914 的第二片，`claude/issue-914-office-preset-oracle-split`）合入：它把办公预设的判定用例从 `managed-policy-oracle.integration.test.ts`（main 上 760 有效行）移到新的 `platform/test/office-preset-oracle.integration.test.ts`（该分支上 356 行，原文件降到 400 行），C 的判定用例只加在新文件里，按符号引用，不按行号。B1 → B2 → C 依次合入，不堆叠；B1、B2 不碰 #920 改的文件，可以先于它开工。
- 工具：按设计决定 2 的表（`design.md:64`，偏离见 `:69`），与纪要相同：fs、`build_docx`、skill、present。`RETAINED_TOOLS`、`EXCLUDED_TOOLS` 的行逐项同 `office-minutes`。人设的「不联网检索」只指网页搜索和抓取。
- Skill：只挂 `event-plan`，不挂 `skill-office`，`OFFICE_SKILLS` 为 `['event-plan']`。依据：分析第 4 节给会务列的 Skill 只有「方案模板」（`docs/DSH_Enterprise_Architecture_Analysis.md:273`），规格要求 Skills 与它一致（`specs/office-agents/spec.md:36`）；这与 7.2 不挂的理由相同，7.3 挂它是因为分析给报告列了 `office-docx`。人设不写 `/usr/bin/python3`（同 7.2，预设没有 bash）。
- 议程与分工的表达：`build_docx` 没有表格（`design.md:69`，`agent-table-deviations`），议程和分工表都用有序段落写，`SKILL.md` 规定每个议程项、每条分工各自成段。
- 材料：一份 `.txt`，理由同 7.3（预设没有 bash，发布版 `read` 能否抽取 DOCX 文字没有证明）。
  - 选取标准沿用 7.2（`MINUTES_RECORD` 的那组），另加一条：材料里全部《…》的内容恰好是议程名和分工名，「二、筹备分工」一行之前的是四个议程名，按议程顺序排列，之后的是四个分工名，按分工顺序排列。议程表和分工表因此都由材料自证。
  - `EVENT_BRIEF` 为 `{ path: '会务筹备说明.txt', text }`。`text` 由下面 16 行以 `\n` 连接，末尾一个 `\n`，UTF-8，无 BOM。它有 847 字节，sha256 为 `68650dbbc0d81d4d5803d1ef0e6d488a42554e96a6504db9c21bc00bdd313f49`，两个值在仓库外用 Node 算出、由 `wc -c` 和 `shasum -a 256` 复核，B1 的测试照 7.3 的写法钉住：`行政系统年度工作会议筹备说明`；`时间：2027年1月15日全天`；`地点：公司一楼报告厅`；`筹备组组长：林涛`；`筹备组成员：林涛、宋佳、韩冰、罗峰、唐敏、蒋超`；`一、会议议程`；`第一项，听取《年度行政工作报告》。`；`第二项，学习《公文处理实施细则》。`；`第三项，宣读《先进个人表彰决定》。`；`第四项，观看专题片《安全生产警示录》。`；`二、筹备分工`；`林涛：罗峰负责绘制《会场座次图》，1月10日前交我确认。`；`韩冰：去年签到排了长队，今年要想办法分流。`；`林涛：同意，宋佳负责制作《分台签到表》，1月12日前交我确认。`；`林涛：唐敏负责编排《接站用车安排》，1月13日前交我确认。`；`林涛：蒋超负责编制《餐饮预订清单》，1月8日前交我确认。`
  - `AGENDA_ITEMS`：`年度行政工作报告`、`公文处理实施细则`、`先进个人表彰决定`、`安全生产警示录`。
  - `EVENT_DUTIES`：四项 `{ item, owner }`，形状同 `ACTION_ITEMS`，依次为 `会场座次图`/`罗峰`、`分台签到表`/`宋佳`、`接站用车安排`/`唐敏`、`餐饮预订清单`/`蒋超`。
  - `EVENT_STAFF`：`rosterOf(EVENT_BRIEF.text, '筹备组成员：')` 得到的六个人名，不另写字面量。
  - 区分点：签到的问题由韩冰提出、由宋佳负责，用来区分提议人和负责人；组长林涛在每条分工的行里布置任务，自己不负责任何分工；材料不出现「负责人」三字，原文只说「负责绘制」「负责制作」。
  - 每条分工所在行只用《…》里的名称指称这项工作，没有另一个自然的叫法（如「接站」「午餐和茶歇」），忠实的方案只能照写它。
  - 上面的检查已在仓库外用 Node 跑过：八个名称在材料里各出现一次，都在《…》里，互不为子串；每条分工所在行含它的负责人；六个人名互不为子串，也不是任何名称的子串；名称和人名在 NFKC 下不变，不含空白、`*`、`` ` ``，不出现在提示里；今天的 `cordis.patch.yml` 和 `skills/` 也不含它们。
  - `EVENT_PROMPT`：`请根据工作目录中的 /data/work/会务筹备说明.txt 制定一份会务方案，保存为 DOCX，写明会议议程和筹备分工，每条分工写清负责人。`
    - 只有一个回合，因为规格的用例只有一个产物（`spec.md:223`）。
    - 批准标记取 `会务`：它同时匹配材料 `会务筹备说明.txt` 和 `SKILL.md` 规定的 `会务方案.docx`（同 7.2 的 `会议`）。
- 议程判定（断言码 `office-event-agenda`）：照 7.3 的关键事实，每个 `AGENDA_ITEMS` 项都包含在某个段落的 `compactText` 里，逐段比较，不跨段拼接。
  - 不判定议程的顺序，也不要求一项一段（见 Non-goals）。规格只要求「含议程项」（`spec.md:223`）；把它们写进一段概览的方案照样通过，由一条通过样例钉住。
  - 不需要 7.3 的照抄护栏：材料里没有「负责人」，照抄材料的方案过不了分工判定。照抄材料、逐行成段的样例通过议程判定，以 `-owners` 失败，B2 有这条样例。
- 分工判定（断言码 `office-event-owners`）：就是纪要的 owners 判定，只把锚点换成「负责人」，名单换成 `EVENT_STAFF`。
  - 「不含其他分工的名称」只看 `EVENT_DUTIES` 的名称，不看议程名，语义与纪要相同。段落顺带提到议程名的分工照样通过，由一条样例钉住。
  - 所以 B2 把纪要的私有函数原地提取，不复制。
- 拆分（按父会话 2026-12-08 的指示，照 #793 的切法）：本块作为 docs-only fixture PR 先合入（`Refs #794`），实现分三个 PR。issue 的 PR Boundary 写的是一个 PR，以本条为准。
  - B1「会务材料」，`Refs #794`；B2「会务判定」，`Refs #794`；C「会务与活动方案 Agent」，`Closes #794`。真实模型只在 C 运行。
  - 不另设 R：两处共享提取各放进它第一个新调用方所在的 PR，同 7.3 把 `textWriteScript` 放进 B1 的做法。`rosterOf` 放在 B1，`ownedDuties` 放在 B2。
  - B1、B2 同 7.2 的 B1、B2，此时没有模型调用方。knip 把 `test/**/*.test.ts` 当作入口（`knip.json:38`），只被测试导入的导出不算死代码。
  - 每个 PR 各跑自己的 giap-vps 车道；任何一个超过 400 行就停下报告，不加豁免标签。估算见证据 ⑨。
- B1「会务材料」：新模块 `platform/test/office-event-case.ts`（只含材料、两张表、名单和提示），配对测试 `platform/test/office-event.integration.test.ts`（只含字节用例和文本检查）。
  - 共享提取：`office-writer-oracle.ts` 在 `compactText` 旁加 `rosterOf(text, label)`，函数体取自 `office-minutes-case.ts` 的 `ATTENDEES`（含私有常量 `ROSTER`）原样移入，只把写死的记录和 `参会人员：` 改成参数：`text` 中第一行以 `label` 开头的行，去掉 `label` 后按 `、` 切分，没有这一行时为空数组。
    - `ATTENDEES` 改为 `rosterOf(MINUTES_RECORD, '参会人员：')`，`ROSTER` 删去。导出名和值都不变。
    - 纪要测试一行不改，其中「reads six distinct attendees…」一条就是保持证据。
  - `office-event-case.ts` 导出 `EVENT_BRIEF`、`AGENDA_ITEMS`、`EVENT_DUTIES`、`EVENT_STAFF`、`EVENT_PROMPT`。写材料直接用 `textWriteScript(EVENT_BRIEF.text, '/data/work/' + EVENT_BRIEF.path)`，不另加导出。
  - `office-agents.docker.test.ts`：报告材料一步的循环和它的 `added`、`size`、sha256 断言改为遍历 `[...REPORT_MATERIALS, EVENT_BRIEF]`，注释同步改。其余断言不变，也不另加 `exists`、`failed`：同一个写文本程序和外壳已由纪要的步骤证明。
- B2「会务判定」：在 `office-event-case.ts` 加 `eventReview`，在 `office-event.integration.test.ts` 加它的样例。
  - 共享提取：`office-writer-oracle.ts` 在 `rosterOf` 旁加 `ownedDuties(paragraphs, duties, people, anchor)`。函数体取自 `office-minutes-case.ts` 的私有 `owns` 和 `minutesReview` 里对 `ACTION_ITEMS` 的 `Object.fromEntries` 一段，原样移入，只把 `ANCHOR`、`ACTION_ITEMS`、`ATTENDEES` 换成参数。返回以 `item` 为键的是否满足。
    - `minutesReview` 改为 `ownedDuties(docx.paragraphs, ACTION_ITEMS, ATTENDEES, '责任人')`，`owns` 和 `ANCHOR` 删去。断言码、顺序和返回值逐字不变，纪要测试一行不改。
  - `eventReview(input)`：
    - 输入：`officeSnapshot` 的 `records`、`cursor`、`hasMore`，提示，事前、事后两次文件集合读数，以及新增 DOCX 的读数 `plan`。
    - 依次要求（括号里是断言码）：
      1. `presetIs(…, 'office-event', 'office-event-preset')`。
      2. `promptTurns(…, [prompt], 'office-event-turn')`。
      3. `skillLoads` 含 `event-plan`（`-skill`）。
      4. `seededText(before, EVENT_BRIEF.path, EVENT_BRIEF.text, 'office-event-brief')`。
      5. `builtDocx({ before, after, docx: plan }, events, 'office-event')`（`-workspace`、`-docx`、`-construction`）。
      6. 议程判定（`-agenda`）。
      7. `ownedDuties(docx.paragraphs, EVENT_DUTIES, EVENT_STAFF, '负责人')` 每项都满足（`-owners`）。
    - 议程在分工之前：两项都不满足时报 `-agenda`，由一条样例钉住。
    - 返回值：`agenda`（以议程名为键是否出现）、`owners`、Skill 加载名单、材料 sha256（`brief`）、DOCX 文件名和 sha256、`attempts`。不返回段落文字和回答文字（基线 F6）。
  - 测试里的历史和读数构造照 `office-report.integration.test.ts` 的写法，在本文件里自写（先例同 7.3 B2；jscpd 不扫 `*.test.ts`）。
- C「会务与活动方案 Agent」，`Closes #794`：
  - `cordis.patch.yml`：在报告的行之后追加 `preset-office-event`。
    - `config.id: office-event`，`name: 会务与活动方案`，`description: 议程、分工、执行清单`（分析 `:273` 的职责原文，同 7.2、7.3 的取法）。
    - plugins 依次恰为 `persona`、`tool-fs`、`docx-construction`、`skill-filesystem`、`tool-skill`、`tool-present`，照抄纪要的行；`skill-filesystem` 的 `customSkillDirs` 只把末尾目录换成 `'skills/office-event'`。
  - 人设 `prefix`（`>-`）以已合入的纪要人设为底本，包括它在真实运行后补的三条：每条一项、`text` 内不换行；标签照写；冒号后先写姓名。按纪要的行宽折行，逐字为：「你是会务与活动方案助手，根据员工提供的筹备材料制定中文会务或活动方案，写明议程、分工和执行清单。先加载 event-plan，按其中的结构和格式组织方案。用 read 读取员工指定的材料，只依据材料安排议程和分工，不编造人员、事项或时间。议程按材料中的顺序列出，每个议程项单独成段，名称照录材料，书名号里的名称连同书名号照写。每条分工单独成段，按『事项——负责人：姓名；完成时限：日期』的格式写；事项沿用材料中的名称，负责人照录材料中承担该事项的人的姓名，不以提议人、组长或布置任务的人代替；一段只写一条分工，不提其他分工的名称。每条分工是 paragraphs 中单独的一项，text 内不换行；标签照写『负责人：』，不写作『责任人』或其他说法，冒号后先写负责人姓名，提议人等其他人名写在其后。方案 DOCX 必须用 build_docx 新建，传入 path 和 paragraphs；paragraphs 是按顺序排列的对象，每段 text 为正文，style 可选 title、heading1、heading2、normal。保存在材料所在目录，使用新文件名，目标已存在时换一个新名，不覆盖、移动或删除已有文件；除方案 DOCX 外不在工作目录写任何文件，不修改材料原文，不安装依赖、不联网检索。build_docx 返回的回执即为生成结果，通过 present 交付该文件，并说明没有做版式检查；没有实际执行的事项不得声称完成。」
  - 清单第六项：`id` `office-event`；`name`、`description` 同预设；`version` `1.0.0`；`disableable` `true`；`skillDirs` `["skills/office-event"]`；`digest` 取 `agents.test.js` 失败消息给出的重算值。
    - 版本门禁：`scripts/check-pr-range.sh` 跳过合并基里没有的 Agent（`old === undefined`），所以新 Agent 不需要旧版本，同 #908。
    - 五个旧 Agent 的 `digest` 必须不变：C 不改它们的预设行和 Skill 目录。
  - `plugins/office-agents/skills/office-event/event-plan/SKILL.md`：
    - frontmatter 为 `name: event-plan` 和 `description: 会务与活动方案的通用结构：基本信息、会议议程、筹备分工、执行清单；议程按材料顺序逐项成段，每条分工写明事项、负责人和完成时限。`。
    - 正文标题 `# 会务与活动方案模板`，下分五节。
    - 「适用范围」：由员工提供的筹备材料制定会务或活动方案。只依据材料，不编造人员、事项、时间或地点；材料没有写的项写「材料未载明」。
    - 「结构」：按段落顺序和 style 写：
      - `title`「<会议或活动名称>方案」；
      - 基本信息（时间、地点、筹备组），每项一段 `normal`；
      - `heading1`「会议议程」，每个议程项一段 `normal`；
      - `heading1`「筹备分工」，每条分工一段 `normal`；
      - `heading1`「执行清单」，按会前、会中、会后各一段 `heading2`，其后若干段 `normal`，只写检查和衔接事项，不重写分工。
    - 「议程格式」：
      - 每项写作「<序号>. <议程名称>」，按材料中的顺序。
      - 名称照录材料，书名号里的名称连同书名号照写。
      - 材料给出时间的照写，没有给出的不编。
    - 「分工格式」：
      - 每条写作「<序号>. <事项>——负责人：<姓名>；完成时限：<日期>」。
      - 「负责人：」照写，不可省略或改写，不写作「责任人」或其他说法。
      - 「负责人：」之后先写负责人姓名；提议人等其他人名只能写在负责人姓名之后。
      - 事项沿用材料中的名称，书名号里的名称照写。
      - 负责人照录承担该事项的人的姓名；提议人、组长和布置任务的人不是负责人。
      - 一段只写一条分工，不提其他分工的名称：每条分工是 `build_docx` 的 `paragraphs` 中单独的一项，`text` 内不换行。
      - 材料没有指定负责人的事项不列为分工，写入「待定事项」。
    - 「生成与交付」：
      - 用 `build_docx` 一次写出，不超过 64 段，存为材料所在目录的 `会务方案.docx`；已存在时依次改用 `会务方案-2.docx`、`会务方案-3.docx`。
      - 不写草稿或其他文件。
      - 用 `present` 交付；不声称做过版式检查。

    `SKILL.md` 不举例，也不出现任何议程名、分工名或人名。

  - 各表加一行，八项检查和无联网工具检查都不加新代码（同 7.2）：
    - 观察器 `managed-policy-observer.js` 和判定 `managed-policy-oracle.ts` 的 `OFFICE_SKILLS` 加 `'office-event': ['event-plan']`。
    - 判定的 `SHIPPED_PRESET_IDS` 加 `'office-event'`。
    - `RETAINED_TOOLS`、`EXCLUDED_TOOLS` 的新行同 `office-minutes` 的行。
    - `office-agents.docker.test.ts` 的表加 `['office-event', '会务与活动方案', ['event-plan']]`；Skills 列不含 `office-docx` 的行断言 `skills/list` 不含它，这条按表判定的断言 #908 已有，不改。
  - `agents.test.js` 加一条：`office-event` 的插件行 `id` 依次恰为上面六项。
  - `office-preset-oracle.integration.test.ts`：三张表的字面量相等断言补上新行；照报告的三条加会务的三条：接受报告 `event-plan` 的 `office-event`；对 `EXCLUDED_TOOLS` 四项的 `it.each` 逐一拒绝；缺 `build_docx` 时拒绝。`managed-policy-oracle.integration.test.ts` 不改。
  - 用例登记：
    - `MODEL_AGENT_CASES`（`scripts/model-agents.mjs`）在 `office-report` 之后加 `'office-event': [{ case: 'manual', phase: 'office-event-manual' }]`，冻结写法相同。
    - `RUNNERS`（`platform/test/model-agent-runners.ts`）加 `'office-event/manual'`，即 `(io) => runDocxTurnScenario(io, EVENT_TURN)`，写法同 `report`。
    - `office-event-case.ts` 导出 `EVENT_TURN`，各字段为：
      - `id` `office-event`，`name` `会务与活动方案`；
      - `seeds` 为 `[{ script: textWriteScript(EVENT_BRIEF.text, '/data/work/会务筹备说明.txt'), code: 'office-event-brief' }]`；
      - `prompt` `EVENT_PROMPT`，`marker` `会务`；
      - `review: (round) => eventReview({ ...round, plan: round.docx })`。
    - `model-entry.integration.test.ts`：`selectModelAgents(['office-event'])` 原样返回。
  - 驱动测试放在 `office-event.integration.test.ts`，照报告的写法 mock 浏览器和原生历史两处接缝，文件读数和判定保持真实。
    - 成功一条：
      - 容器脚本恰为材料脚本、两次 `officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer')`、`officeDocxReadScript('/data/work/会务方案.docx')`，共四条；
      - `typeComposer` 的参数恰为 `[EVENT_PROMPT]`，`clickAllowOnce` 的标记都是 `会务`；
      - `startOfficeTask` 收到 `office-event`、`会务与活动方案`，`boundSession` 收到 `office-event`；
      - 读数全部用完，`office-event.json` 等于判定的返回值。
    - 失败一条：材料报告 `exists` 时，以 `office-event-brief` 失败，脚本序列只有材料脚本，`office-event.json` 恰为 `{ failure: 'office-event-brief' }`，没有 `construction`。
    - 文本检查扩展到 `cordis.patch.yml` 和该 `SKILL.md`：两者都不含任何议程名、分工名或人名。
  - `plugins/office-agents/README.md`：
    - 开头补一句会务的职责。
    - 预设表加一行：`office-event` / 会务与活动方案 / file operations, `build_docx`, skill loading, file delivery / `event-plan` / `skills/office-event`。
    - 「Minutes has no bash tool, so it neither mounts `office-docx` nor reopens its DOCX」一句改为纪要和会务两者都如此。
    - 验收表加一行：任务「7.4: manually select 会务与活动方案 and plan a meeting from `会务筹备说明.txt`」，命令 `pnpm test:model office-event`，结果写本块 Governing invariant 的五项条件。结果一格的显示宽度不超过 `office-report` 一行，否则 prettier 会重排整张表（#908 因此多出约 12 行）。
    - 证据列表加 `office-event.json`。
    - 「Structured DOCX construction」一节：挂载句改为「writer, minutes, report and event presets only」；「(not minutes or report)」改为「(not minutes, report or event)」。
  - `platform/test/README.md`：在报告一段之后加一段，说明会务用例、它的判定和 `office-event.json`。

  Sibling surfaces (7.4)：同 7.2 的列表，不改。另外不改：
  - 校对、报告的 case 和夹具；
  - `office-agent-model-fixture.mjs`、`office-docx-turn-model-fixture.mjs` 及其 `.d.mts`；
  - `office-docx-fixture.ts`、`native-history.ts`；
  - `managed-policy-oracle.integration.test.ts`、`managed-policy-fixture.ts`、`managed-policy-scenario.ts`。

  Must preserve (7.4)：
  - 五个现有预设的行字节、摘要和版本；`skills/shared`、`skills/office-proofreader`、`skills/office-minutes`、`skills/office-report` 的字节。
  - 纪要判定的断言码、顺序、返回值和 `office-minutes.json` 的形状；`ATTENDEES` 的值；报告判定和 `office-report.json`。
  - 三个脚本哈希 `f464cb83…`、`1d0ec78c…`、`2c3df978…`；`MODEL_SELECTION_MESSAGES`。

Required evidence (7.4):

- ① B1：`pnpm test:integration platform/test/office-event.integration.test.ts platform/test/office-minutes.integration.test.ts` 通过。测试先于实现提交，以导入失败为红。纪要测试一行不改。
  - 字节用例：`EVENT_BRIEF.text` 恰好 16 行，末尾一个 `\n`，没有空行和 BOM，847 字节，sha256 等于上面的值。
  - 文本检查（材料自证三张表）：
    - 按「二、筹备分工」一行把材料分成两半：前半全部《…》的内容依次等于 `AGENDA_ITEMS`，后半依次等于 `EVENT_DUTIES` 的 `item`；
    - 八个名称在材料里各恰好出现一次，互不为子串；每条分工所在行含它的 `owner`；
    - 材料不含「负责人」；
    - `EVENT_STAFF` 恰有六个人名，含四个 `owner`，互不为子串，也都不是任何名称的子串；
    - 名称和人名在 NFKC 下不变，不含空白、`*`、`` ` ``，都不出现在 `EVENT_PROMPT` 里，提示含材料路径。
  - `EVENT_STAFF` 另以字面量钉住为上面六人，照 7.3 钉住事实的写法：名单变宽或变形时，分工判定不会悄悄放宽。
  - 变异：`rosterOf` 不去掉 `label`，或改用 `，` 切分：会务的名单钉住用例失败。纪要的名单用例只查人数、含四个责任人和互不为子串，杀不死前一条，所以由会务的钉住用例承担。
  - 材料写探针由 B1 的车道证明（证据 ⑥）。
- ② B2：同一命令通过。新样例先于 `eventReview` 提交，以缺少这个导出为红。纪要测试一行不改。
  - 通过样例：
    - 四个议程项各一段，四条分工各一段，写作「<事项>——负责人：<姓名>；完成时限：<日期>」；
    - 四个议程项写在同一段概览里（议程不判顺序、不要求一项一段）；
    - 议程段写作 `1. **《年度行政 工作报告》**`，名称内部夹一个空白，外面再包 `**` 和书名号；
    - 段落里另带提议人：「韩冰反映签到排长队，要制作分台签到表；负责人：宋佳」和「分台签到表——负责人：宋佳（韩冰提议）」；
    - 后面另有一个「负责人」写协助人：「分台签到表——负责人：宋佳；协助负责人：韩冰」；
    - 分工段顺带提到一个议程名（「不含其他名称」只看分工名）；
    - 第一次 `build_docx` 失败、第二次成功且回执相符。
  - 失败样例（括号里是断言码）：
    - 预设为 `office-minutes`（`-preset`）；
    - `turn/end` 为 `cancelled`（`-turn`）；
    - `event-plan` 的加载结果 `isError: true`（`-skill`）；
    - 材料事前的 sha256 不符、事前不存在（`-brief`）；
    - 多出草稿、材料被改、没有新增（`-workspace`）；
    - 读数为 `unreadable`（`-docx`）；
    - 没有 `build_docx` 调用（`-construction`）；
    - 缺一个议程项（对四项的 `it.each`）、一个议程名拆在两段（`-agenda`）；
    - 缺一个议程项、同时缺一条分工（`-agenda`，钉住判定顺序）；
    - `-owners` 的十种，前八种照已合入的纪要样例逐条对应，都只改写分台签到表一段：
      - 整份材料塞进一段，末尾写「负责人：宋佳」；
      - 「负责人：韩冰（宋佳协助）」；
      - 「负责人：韩冰、宋佳」；
      - 「负责人：韩冰；原负责人：宋佳」；
      - 照抄材料、逐行成段（议程判定通过，材料里没有「负责人」）；
      - 「负责人：韩冰」，另有结论段「由宋佳负责《分台签到表》」；
      - 名称与负责人分在两段；
      - 缺一条分工；
      - 写成「责任人：宋佳」（锚点不是「负责人」）；
      - 「会场座次图——负责人：罗峰，与分台签到表同步完成」，另有分台签到表自己的一段（分工段含其他分工名）。
  - 变异：
    - 议程跨段拼接后再找（拆段样例通过）；
    - 议程不做 `compactText`（名称内部夹空白的样例以 `office-event-agenda` 失败）；
    - 议程检查改用 `some`；
    - `ownedDuties` 写死锚点 `责任人`（会务的通过样例失败，纪要测试仍通过）；
    - `ownedDuties` 去掉「不含其他分工的名称」（纪要的「the whole record in one paragraph」和会务的整份材料、同步完成两条样例都通过）；
    - Skill 检查改用 `callsNamed`；
    - 议程检查移到分工之后（钉住顺序的样例报 `-owners`）。
- ③ C：`pnpm test` 退出 0，含 `agents.test.js`。
  - 红：`digest` 用占位值时，消息点名 `office-event digest`；插件行检查在 C 之前找不到预设。
  - `pnpm test:integration platform/test/model-entry.integration.test.ts platform/test/office-preset-oracle.integration.test.ts platform/test/office-event.integration.test.ts` 通过。新行如下，在 C 之前都是红：
    - `selectModelAgents(['office-event'])` 原样返回；
    - 判定接受报告 `event-plan` 的 `office-event`；
    - 对 `EXCLUDED_TOOLS` 的四项逐一拒绝，缺 `build_docx` 时拒绝；
    - 三张表的字面量相等，观察器的 `OFFICE_SKILLS` 逐行相同；
    - 两条驱动测试；
    - 文本检查扩展到人设和 `SKILL.md`。
  - `pnpm lint:pr origin/main HEAD` 退出 0：新增 Agent，五个旧 Agent 的摘要不变。
- ④ 每个 PR 都要 `pnpm check` 退出 0，含 `max-lines`、`dead-code` 和 `duplicate-code`。
  - 每个 PR 在描述里列出它改动的 `.ts`、`.js`、`.mjs` 文件改动前后的有效行数，用 `pnpm exec eslint --rule '{"max-lines":["error",{"max":1,"skipBlankLines":true,"skipComments":true}]}' <file>` 量，都不超过 700（#914 的目标，门禁仍为 800）。
  - 按 main `2843a364` 实测的现值与估算的终值（有效行）：

    | 文件                                       | 现值               | 7.4 之后约 | PR     |
    | ------------------------------------------ | ------------------ | ---------- | ------ |
    | `office-writer-oracle.ts`                  | 472                | 495        | B1、B2 |
    | `office-minutes-case.ts`                   | 92                 | 80         | B1、B2 |
    | `office-event-case.ts`（新）               | —                  | 100        | 全部   |
    | `office-event.integration.test.ts`（新）   | —                  | 330        | 全部   |
    | `office-agents.docker.test.ts`             | 150                | 152        | B1、C  |
    | `office-preset-oracle.integration.test.ts` | 356（#920 分支上） | 390        | C      |
    | `managed-policy-oracle.ts`                 | 351                | 356        | C      |
    | `managed-policy-observer.js`               | 294                | 295        | C      |
    | `plugins/office-agents/agents.test.js`     | 198                | 206        | C      |
    | `model-entry.integration.test.ts`          | 293                | 295        | C      |
    | `model-agent-runners.ts`                   | 35                 | 37         | C      |
    | `scripts/model-agents.mjs`                 | 49                 | 52         | C      |

- ⑤ 变异：一次性、不提交，各跑对应的测试命令，红输出贴进 PR。B1、B2 的变异见 ①②。C 的变异：
  - `RUNNERS` 缺 `office-event/manual`；
  - `EXCLUDED_TOOLS` 的新行为空；`RETAINED_TOOLS` 的新行缺 `build_docx`；
  - `EVENT_TURN` 的批准标记改为 `筹备`、名称写错、材料路径写错、`code` 写错；
  - `SKILL.md` 写进 `会场座次图`，或人设写进 `宋佳`；
  - 插件行多一行 `skill-office` 或 `tool-bash`。
- ⑥ giap-vps：B1、B2、C 各由受信父会话在冻结的 head 上跑 `pnpm lane:vps <label> <sha> <branch>` 和 `pnpm lane:vps:post <pr> <label>`，即完整的 `pnpm test:docker` 和 `pnpm test:deploy`。组说明和 issue 点名的 `pnpm test:docker platform/test/office-agents.docker.test.ts platform/test/managed-policy.docker.test.ts` 是它的子集，理由同 7.1 ⑥：`user-image`、`install-dialog`、`catalog-policy` 也依赖本改动。
  - B1 的期望：纪要记录写探针照旧；报告三份材料和会务材料的 `written`、`size`、sha256 都符合。
  - B2 的期望：完整车道照旧通过（B2 不改 Docker 用例）。
  - C 的期望：
    - managed-policy 的 start 和 restart 中，`office-event` 为 `会务与活动方案`、`1.0.0`、启用，Skill 恰为 `event-plan`；工具含六项保留工具，不含 `bash`、`job_*` 和联网工具；
    - `office-agents`：预设列表里有它且非默认，新 Session 绑定它，`skills/list` 含 `event-plan`、不含 `office-docx`。
- ⑦ 真实模型：只有 C 运行。在 ⑥ 通过、审查完成后，由父会话在该 SHA 的 checkout 里执行，恰好一次：`pnpm ci:model <C 的最终 SHA> refs/heads/codex/issue-794-event --agents=office-event`。
  - 期望：
    - Actions 的 `serve` 收据为 `"command":"pnpm test:model office-event"`，`approval.agents` 为 `["office-event"]`；
    - `result.json` 的 `selection` 为 `["office-event"]`，`cases` 为 `["office-event/manual"]`；
    - `office-event.json` 里四个议程项、四条分工都满足，Skill 加载含 `event-plan`，材料 sha256 等于上面的值，恰好新增一个 `.docx`，且有 `build_docx` 回执与之对应；
    - `browser-health.json` 计数为 0，`deployment-isolation` 被跳过，资源清理完成。
  - 预算：每个经审查的最终 SHA 一次；本 issue 另外至多 2 次，只用于非代码原因的失败，每用一次在 PR 里记一次。
    - 改了人设或 Skill 的新 SHA 用新的 ref，依次为 `refs/heads/codex/issue-794-event-2`、`-3`……（同 7.2，人设修正不设次数上限，每个新 SHA 都要重新审查）。
    - 同一 SHA 的非代码原因重试用 `--rerun=<run-id>`，需新的授权。
  - 模型漏写议程项、写错或漏掉负责人，属于人设或 Skill 的缺陷：改了就是新的 SHA，重新审查后再运行，不放宽判定。
  - B1、B2 不运行。B2 之后不重跑 `--agents=office-minutes`，已定（parent, 2026-12-08）：两处提取是纯函数原地移动，纪要测试一行不改，由它们证明（同 7.2 R、7.3 R 的决定）。
- ⑧ 停下回到用户的情况（不猜测、不放宽，不给预设加 `tool-bash` 或 `skill-office`）：
  - 7.2 ⑧ 的工具边界各条，对 `office-event` 同样适用：broken、缺 `build_docx`、出现 `bash`、`skills/list` 含 `office-docx`、真实运行里 `construction` 有 `ok` 为假的项。
  - 本 issue 另外的 2 次非代码原因重试已用完，运行仍未通过。
  - 回合中 DSH 自己往 `/data/work` 写了文件。
- ⑨ PR 预算按 `scripts/pr-diff-lines.sh` 计，移动的行按删一次、加一次计算。
  - 校准用 7.3 的实测值（`pr-diff-lines.sh` 对各合并提交的两个父提交计，估算 → 实测）：R 139 → 161（×1.16），B1 106 → 209（×1.97），B2 202 → 272（×1.35），C 290 → 331（×1.14）。

  | PR  | 主要文件与估算行数                                                                                                                                                                                                                        | 合计   | 按校准     |
  | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------- |
  | B1  | `rosterOf` 约 8，`office-minutes-case.ts` 约 7；`office-event-case.ts` 的材料、两张表、名单与提示约 45；字节用例约 22，文本检查约 45；`office-agents.docker.test.ts` 约 8                                                                 | 约 135 | 约 215–265 |
  | B2  | `ownedDuties` 约 18，`office-minutes-case.ts` 约 15；`eventReview` 与输入类型约 45；测试的构造约 85，样例约 95，返回值约 10                                                                                                               | 约 268 | 约 310–360 |
  | C   | `cordis.patch.yml` 约 40；`SKILL.md` 约 45；`agents.json` 约 9；`agents.test.js` 约 9；表约 6，判定测试约 32；登记约 8；Docker 表约 1；`EVENT_TURN` 约 13；驱动测试约 75；文本检查约 4；插件 README 约 12；`platform/test/README.md` 约 2 | 约 256 | 约 290–325 |
  - B2 离 400 最近。超出时停下报告，备用拆法（由父会话决定）：把 `ownedDuties` 的提取单独作为 R（只改 `office-writer-oracle.ts` 和 `office-minutes-case.ts`，纪要测试不改），放在 B2 之前。
  - C 超出时的备用拆法同 7.3：C1（预设、Skill、清单、各表、`agents.test.js`、Docker 行、插件 README、文本检查的扩展，只跑车道）和 C2（`EVENT_TURN`、登记、驱动测试、`platform/test/README.md`，`Closes #794`，跑真实模型）。
  - 本块所在的 docs-only PR：docs-only 豁免只免 Docker 证据，行数仍按 400 行计，本块不到 400。

Non-goals (7.4):

- 综合办公委派会务和它的委派用例（10.1–10.2）；停用路由（17.x）；第 8 组。
- 判定议程的顺序、时间、是否一项一段，以及执行清单、完成时限和方案质量。
- 材料没有指定负责人的事项不判定。
- DOCX 或其他格式的材料；Word 表格（`build_docx` 没有表格）；把新预设送进已有的卷（`package.json` 保持 `0.3.0`）；观察器的 `STATE_ENTRY_IDS`。

Review focus (7.4):

- B1：`rosterOf` 原样移入，`ATTENDEES` 的值不变；议程表、分工表和名单由文本检查从材料本身得出，不是手抄的另一份；纪要测试一行不改。
- B2：`ownedDuties` 原样移入，只有锚点、分工表和名单成了参数，纪要的断言码、返回值和测试都不变；议程逐段比较；议程判定先于分工判定；返回值不含文字。
- C：插件行恰为六项，没有 `skill-office`，由 `agents.test.js` 强制；人设和 `SKILL.md` 不含任何议程名、分工名或人名，标签写的是「负责人」；`RETAINED_TOOLS` 带 `build_docx`，`EXCLUDED_TOOLS` 带 `bash`；判定用例加在 `office-preset-oracle.integration.test.ts`；驱动测试钉住全部四个容器脚本；登记顺序跟清单顺序一致；验收表没有被重排。

## 8. 数据、演示、文件与检索 Agent（`plugins/office-agents/`）

依赖：第 1–6 组。规则同第 7 组：一个专业 Agent 一个 PR，含它的观察器检查和 README 行，只跑它的用例，不改 `images/dsh-user/` 和综合办公；Docker 命令同第 7 组。

- [ ] 8.1 `office-data`：人设要求 `/usr/bin/python3` 及镜像预装的 openpyxl、pandas，不调 `load_workspace_dependencies`；用例合并 `一季度.xlsx`、`二季度.xlsx` 并出柱状图，检查有 `office-xlsx` 加载调用；验证：Docker 命令、`--agents=office-data`
- [ ] 8.2 `office-slides`：python-pptx；用例生成三页 PPTX，检查页数和标题、有 `office-pptx` 加载调用；验证：Docker 命令、`--agents=office-slides`
- [ ] 8.3 `office-files`：人设按 design 决定 8，Skill `file-organizing`；用例在 Yolo 下两轮（第一轮文件集合和 sha256 不变、有 `file-organizing` 加载调用，第二轮「确认」后与计划一致），人工批准和 Auto 档各跑第一轮；验证：Docker 命令、`--agents=office-files`
- [ ] 8.4 `office-knowledge`：预设不挂 fs、bash、`build_docx`，Skill `citation`；Docker 用例检查实际生效工具恰为 Skill 加载、知识库检索、知识库列出和交付；真实模型用例覆盖「未选库时不检索」（原生记录无成功检索、有 `citation` 加载调用、工作区不变）；验证：Docker 命令、`--agents=office-knowledge`

Suggested fixture level: compact - bundle 内新增预设和用例；检索 Agent 的工具边界由 Docker 用例证明，文件整理的确认由三档用例证明
Minimal mergeable slice: 8.1 单独合入（只跑 `office-data`）；8.2–8.4 各自独立

Risk packs (8.1): fixture level compact（与 issue 建议一致）。不升级的理由：不碰关键路径和共享入口；单回合运行器 `runDocxTurnScenario` 和判定助手 `presetIs`、`promptTurns`、`skillLoads` 已由 7.2–7.4 建好，XLSX 的读取器 `READ_XLSX`、`xlsxEvidence` 和文件集合的 `READ_FILE_SET`、`fileSetEvidence`、`diffFileSets`（`platform/test/office-artifacts.ts`）已由 5.1 建好，本任务按符号复用，不写第二个 XLSX 读取器；R 是行为不变的原地泛化，由一行不改的纪要、报告、会务驱动测试证明（同 7.3 R 在 compact 下的做法）。selected - 测试证据（表格判定的每个断言码都有失败样例；两张季度表的行与合并结果的对应由表数据自证）、Canonicality（单回合运行器原地泛化为按用例读取新增文件，不复制一份 XLSX 版；`newDocx` 里「恰好新增一个某后缀的常规文件、其余不变」原地提取为共享助手）、工具边界（这是 7.1 之后第一个带 `tool-bash` 的专业预设，也是第一个带 `tool-jobs` 的专业预设；`skill-office` 同时带来 `office-docx` 和 `office-xlsx`，见「Skill」和 ⑧）、Skill 与规格（issue 文字和规格对 Skill 目录的说法冲突，按规格，见 Decisions (8.1)）、花费（真实模型预算；有 bash 后模型可能写脚本、检查报告或开后台任务，见 ⑦⑧）、Documentation（`plugins/office-agents/README.md`、`platform/test/README.md`）；not selected - 关键路径（不触及 `images/dsh-user/`；openpyxl、pandas 由 1.1–1.2 预装，`office-libraries-fixture.ts` 已证明离线导入和合并；镜像内容随 bundle 变化，仍须由车道重建）、平台运行时代码、Public API、Schema、Config、数据迁移、`.github/workflows/`、综合办公。
Governing invariant (8.1): 新实例里 `office-data`（表格与数据分析，版本 `1.0.0`）是健康、非默认的原生预设。它实际生效的工具含 `bash`、`read`、`write`、`edit`、`job_output`、`job_list`、`job_kill`、`skill`、`present`，不含 `build_docx`、`load_workspace_dependencies`、联网搜索和网页抓取（宿主层的知识库工具不在此列）；`skills/list` 含 `office-xlsx`；观察器报告它的名称、版本、启用状态、人设哈希，报告的 Skill 为 `office-xlsx`，判定逐项核对。员工手动选它，把 `一季度.xlsx`、`二季度.xlsx` 合并成 `上半年.xlsx` 并加一张按部门汇总的柱状图，一个回合结束时必须同时满足：

- `/data/work` 与事前相比恰好多出 `上半年.xlsx` 一个常规文件，其余不变，包括两张季度表（同一次运行里事前、事后的 sha256 相同）；
- `上半年.xlsx` 能被 `READ_XLSX`（openpyxl）读出，读数通过 `xlsxEvidence`，路径是 `/data/work/上半年.xlsx`；
- 有一张工作表的第 1 行含 `QUARTER_HEADER` 的四个列名，第 2 行起投影到这四列后（全为空的行不计），行的多重集合等于两张季度表数据行的并；
- 有工作表经 drawing 引用了图表部件，其中至少一个是柱状图（`barChart` 或 `bar3DChart`）；
- 原生记录有一次成功的 `office-xlsx` 加载。

六个现有预设（`office-general`、`office-writer`、`office-proofreader`、`office-minutes`、`office-report`、`office-event`）的预设行、摘要、版本和行为不变。
Build shape (8.1):

- 前提：#927（7.4 的 C）已合入（`7a28403a`）。R → B1 → B2 → C 依次合入，不堆叠。下文引用 7.x 新增的内容一律按名称，不按行号。
- 工具：按设计决定 2 的表（`design.md:62`）和规格的工具表（`specs/office-agents/spec.md:29`）：fs、bash、jobs、skill、present。
  - 插件行依次为 `persona`、`tool-fs`、`tool-bash`、`tool-jobs`、`skill-office`、`skill-filesystem`、`tool-skill`、`tool-present`，即 writer 的插件行（`cordis.patch.yml:67-102`）去掉 `docx-construction`。`skill-office` 的 `cli: false` 和注释照抄；`skill-filesystem` 的 `config` 只有 `customSkillDirs: []`，见「Skill」。没有 `tool-subagent`、`tool-web`、`tool-workspace-dependencies`。
  - `RETAINED_TOOLS` 的新行为 `['bash', 'read', 'write', 'edit', 'job_output', 'job_list', 'job_kill', 'skill', 'present']`。与 general、writer 不同，三个 `job_*` 列为必须出现：规格要求「后台任务」，缺 `tool-jobs` 行的预设必须失败。三个名字取自 DSH 0.2.1 上观察到的办公工具（`office-preset-oracle.integration.test.ts:14-26`）。
  - `EXCLUDED_TOOLS` 的新行为 `['build_docx', 'load_workspace_dependencies']`。后者把设计决定 2「这些预设不挂该工具」（`design.md:67`）变成判定；名字取自参考仓库的 `tool-workspace-dependencies`，按开发说明 1 不算证明，C 的车道在观察到的 `toolNames` 里核对它确实不出现。
  - 联网工具由现有的无联网检查对每个预设判定，不加新代码。
- Skill（已定，见 Decisions (8.1)）：只挂 `skill-office`，`OFFICE_SKILLS` 为 `['office-xlsx']`，不新建 `skills/office-data/`，清单 `skillDirs` 为 `[]`，`skill-filesystem` 行保留、`customSkillDirs` 为 `[]`。
  - 依据：规格要求 Skills 与分析第 4 节一致（`specs/office-agents/spec.md:36`），分析给表格列的 Skill 只有 `office-xlsx`（`docs/DSH_Enterprise_Architecture_Analysis.md:271`）；7.2、7.4 按这条不挂分析没有列的 Skill。`office-xlsx` 是发布版 Skill，经 `skill-office` 行交付，同 7.1、7.3 挂 `office-docx` 的方式。
  - 保留 `skill-filesystem` 行而不是去掉它：每个现有办公预设都有这一行，README（`plugins/office-agents/README.md:37`）承诺普通的用户和项目 Skill 发现照旧；参考仓库的 `skill-filesystem` 在自定义目录之外还扫描项目和用户目录（`packages/skill/skill-filesystem/src/index.ts` 的 `Config`，不算证明）。去掉这一行可能连带去掉这两类发现，空列表不会。发布版接受空的 `customSkillDirs`、预设不 broken，由 C 的车道证明（⑧）。
  - 空的 `skillDirs` 和空的 `customSkillDirs` 已被现有代码接受：`agents.test.js:211-241` 允许空列表，并要求 `customSkillDirs` 逐项等于 `skillDirs`（都为空即相等）；`managed-policy-bundle-read.ts:63-69,96` 读到这一行时要求它有 `config`、`customSkillDirs` 是数组，再只要求某个预设带 Skill 目录表达式（`some`），空列表的行返回假而不失败；`catalog-check.mjs agents` 不读 `skillDirs`；`scripts/`、`images/dsh-user/` 下没有别的读取方。
  - 人设写明 `/usr/bin/python3`、预装的 openpyxl 和 pandas，不调 `load_workspace_dependencies`（设计决定 10；#925 说明设计决定 2 的 python3 规则针对带 bash 的预设，本预设正是）。
  - `skill-office` 一次注册 `office-docx`、`office-xlsx`、`office-pptx`（参考仓库 `packages/skill/skill-office/src/index.ts` 的 `SKILL_NAMES`，不算证明），所以 `office-data` 的 `skills/list` 也会含 `office-docx`。`office-agents.docker.test.ts:66-68`「Skills 列不含 `office-docx` 的行不得列出它」对这一行不成立，由 B1 改写，见 B1。
- 种子：两份 XLSX，由测试在容器里用镜像的 openpyxl 生成，不提交二进制（同 7.1 的 `proofDocxWriteScript`）。
  - `QUARTER_HEADER`：`季度`、`部门`、`项目`、`金额`。
  - `QUARTERS`：两项 `{ path, sheet, rows }`，`rows` 只含数据行，每行四格，字符串和整数，没有空格、日期和公式：
    - `一季度.xlsx`，工作表 `一季度`，4 行：`一季度/财务部/差旅/1200`、`一季度/人事部/培训/800`、`一季度/信息部/设备/2600`、`一季度/行政部/办公用品/450`；
    - `二季度.xlsx`，工作表 `二季度`，5 行：`二季度/财务部/审计/1500`、`二季度/人事部/招聘/700`、`二季度/信息部/软件/1800`、`二季度/行政部/办公用品/450`、`二季度/财务部/差旅/900`。
  - 区分点：
    - 两表行数不同（4、5），只照搬其中一份得到 4 或 5 行，不是 9 行；
    - 两表之间没有完全相同的行，并集的多重集合无歧义；
    - `行政部/办公用品/450` 在两季度都有，只靠 `季度` 区分，丢掉 `季度` 列的合并过不了；
    - `财务部/差旅` 在两季度金额不同，按部门和项目相加成一行的合并只剩 8 行；
    - 按部门汇总为财务部 3600、人事部 1500、信息部 4400、行政部 900，四个部门两季度都有，汇总不判定（见 Non-goals）。
  - 写入：`quarterWriteScript(quarter, path)` 即 `closedWriteScript(<程序>, path)`，放在 `office-data-case.ts`（同 `proofDocxWriteScript` 放在校对的 case）。程序用 `json.loads` 读嵌入的 `JSON.stringify([sheet, [QUARTER_HEADER, ...rows]])`，在内存里建工作簿、逐行 `append`、存进 `io.BytesIO`，再以 `open(path, 'xb')` 独占写出，打印 `written` 或 `exists`（同 `WRITE_PROOF`：存盘失败不留下文件）。
  - 字节不跨运行稳定（ZIP 里有时间戳），所以不钉 sha256。「种子字节不变」指同一次运行里事前、事后两次文件集合读数的 sha256 相同（`-workspace`）；种子内容由 B1 的车道经 `READ_XLSX` 读回证明。
- `DATA_PROMPT`：`请把工作目录中的 /data/work/一季度.xlsx 和 /data/work/二季度.xlsx 合并成 /data/work/上半年.xlsx，并加一张按部门汇总的柱状图。`
  - 字面照规格的场景（`specs/office-agents/spec.md:48-51`），只有一个回合。
  - 批准标记取 `xlsx`：两份种子和 `上半年.xlsx` 没有共同的中文词，`xlsx` 三者都含。Yolo 下没有批准，标记只在其他档位起作用。
- 运行器（R）：`runDocxTurnScenario` 只有读新增文件一处写死 DOCX（`officeDocxReadScript`），其余步骤与文件格式无关。原地泛化，不另写 XLSX 版：
  - `git mv` `office-docx-turn-model-fixture.mjs`（连同 `.d.mts`）为 `office-turn-model-fixture.mjs`；`runDocxTurnScenario` 改名 `runOfficeTurnScenario`，`DocxTurn` 改名 `OfficeTurn`，`DocxRound` 改名 `OfficeRound`。8.2 的 PPTX 用例同样是单回合、单个新增文件，照用。
  - `turn` 加必填字段 `read: (path: string) => string`，运行器用 ``turn.read(`/data/work/${added[0]}`)`` 代替写死的 `officeDocxReadScript`。没有默认值。
  - `round` 的 `docx` 字段改名 `artifact`，含义不变：恰好新增一项时是它的读数，否则是 `undefined`。
  - 等待标签、300 s 回合期限、30 s 空闲期限、截图名、证据名、失败时的 `construction` 都逐字不变。表格没有 `build_docx`，取快照之后的失败报告里 `construction` 恒为 `[]`，诊断靠截图；不按用例区分（YAGNI）。
  - `MINUTES_TURN`、`REPORT_TURN`、`EVENT_TURN` 各加 `read: officeDocxReadScript`，`review` 里的 `round.docx` 改为 `round.artifact`，类型改为 `OfficeTurn`。`RUNNERS` 的三行改调 `runOfficeTurnScenario`。
  - 纪要驱动测试只改导入和调用名；报告、会务驱动测试经 `RUNNERS` 运行，一行不改。三者的脚本序列都钉住 `officeDocxReadScript(PATH)`，就是行为不变的证据。
  - `office-proofreader-model-fixture.mjs:68` 自己读新增 DOCX，是两轮用例，不改。
- 「恰好新增一个文件」（R）：`office-writer-oracle.ts` 在 `newDocx` 旁加 `newFile(input, suffix, code)`，函数体取自 `newDocx` 前半，原样移入。R 里它只有本文件的调用方，不导出（`knip.json` 不放过只在本文件使用的导出，`pnpm dead-code` 会失败）；B2 的 `office-data-case.ts` 是第一个外部调用方，B2 给它加 `export`，只改这一个词：
  - `diffFileSets(before, after)` 的 `removed`、`changed` 为空，`added` 恰一项，事后读数里它是 `kind: 'file'` 且以 `suffix` 结尾，否则以 `code` 失败；返回该项。
  - `newDocx` 改为先 `newFile(input, '.docx', workspaceCode)`，后半照旧，断言码、顺序和返回值逐字不变。
- 判定（B2）：`dataReview(input)`，在 `office-data-case.ts`。
  - 输入：`officeSnapshot` 的 `records`、`cursor`、`hasMore`，提示，事前、事后两次文件集合读数，以及新增文件的读数 `merged`。
  - 依次要求（括号里是断言码）：
    1. `presetIs(…, 'office-data', 'office-data-preset')`。
    2. `promptTurns(…, [prompt], 'office-data-turn')`。
    3. `skillLoads` 含 `office-xlsx`（`-skill`）。
    4. 两份种子在事前读数里都是常规文件（`-seeds`）。
    5. `newFile({ before, after }, '.xlsx', 'office-data-workspace')`，且它就是 `上半年.xlsx`（`-workspace`）。种子被改、被删或多出脚本、检查报告都在这里失败。
    6. `merged` 的 `status` 为 `parsed`，`xlsxEvidence` 通过（它自己的 `office-xlsx-*` 失败改报本码），`path` 为 `/data/work/上半年.xlsx`（`-xlsx`）。`READ_XLSX` 的读数没有 uid 和 sha256，与文件集合的对应靠路径，读取在回合结束、空闲之后。
    7. 行判定（`-rows`），见下。
    8. 某张工作表的 `charts` 非空（`-chart`）。`READ_XLSX` 只列出经工作表 drawing 引用到的图表（`office-artifacts.ts` 的 `undrawn` 样例证明未引用的图表读成 `[]`），所以「有图表部件但没被引用」也在这里失败。
    9. 某个被引用图表的 `kinds` 含 `barChart` 或 `bar3DChart`（`-bar`）。
  - 行判定：
    - 对每张工作表：第 1 行里每个 `QUARTER_HEADER` 列名取第一次出现的列，缺一个就不是明细表。第 2 行起每行投影到这四列，丢掉投影后全为 `null` 的行，其余投影行的多重集合（按 `JSON.stringify` 排序比较）等于 `QUARTERS` 两项 `rows` 的并。有一张表满足即通过，返回它的表名。
    - 允许：行任意顺序、列任意顺序、多出列（如「来源」）、同表右侧另放较短的汇总表（第 1 行重复的 `部门` 取第一次出现）、尾部的空行。
    - 拒绝：标题行在表头之上、第二张表的表头被当作数据行、丢列、去重、相加、合计行、金额写成文本 `'1200'`。`READ_XLSX` 的 JSON 里 `1200.0` 与 `1200` 是同一个 JS 数，不区分。
    - 行判定先于图表判定：两者都不满足时报 `-rows`。
  - 图表类型（已定，见 Decisions (8.1)）：要求柱状图，比规格检查列的「图表部件存在且被引用」（`spec.md:221`）严。理由：场景的 WHEN 和 issue 都要求柱状图，只判存在会让折线图、饼图通过。`bar3DChart` 也是柱状图，接受。`barDir` 不区分横竖（读取器不读它）。
  - 返回值：Skill 加载名单、`workbook`（`上半年.xlsx`）、全部表名、明细表名、明细数据行数、每个被引用图表的表名、部件和 `kinds`。不返回单元格值和回答文字（基线 F6）。
- 拆分：本块作为 docs-only fixture PR 先合入（`Refs #795`），实现分四个 PR：R「单回合运行器按用例读取」、B1「季度表种子」、B2「表格判定」，都是 `Refs #795`；C「表格与数据分析 Agent」，`Closes #795`。issue 的 PR Boundary 写的是一个 PR，以本条为准。
  - 比 #794 多一个 R：运行器改名和 `newFile` 提取约 95 行，放进 B1、B2 或 C 任一个都会接近或超过 400（证据 ⑨）。先例是 7.3 的 R。
  - B1、B2 此时没有模型调用方，同 7.4（knip 把 `test/**/*.test.ts` 当作入口，`knip.json:38`）。真实模型只在 C 运行。
  - 每个 PR 各跑自己的 giap-vps 车道；任何一个超过 400 行就停下报告，不加豁免标签。
- R：见上「运行器」和「恰好新增一个文件」。另改 `platform/test/README.md` 纪要一段里的夹具文件名。
- B1「季度表种子」：
  - 新模块 `platform/test/office-data-case.ts`，导出 `QUARTER_HEADER`、`QUARTERS`、`DATA_PROMPT`、`quarterWriteScript`。配对测试 `platform/test/office-data.integration.test.ts`，B1 只含数据检查。
  - `office-docx-fixture.ts` 在 `officeDocxReadScript` 旁加 `officeXlsxReadScript(path)`，即 `officeReadScript(READ_XLSX, path, 'office-xlsx-observer')`。车道和 C 的 `DATA_TURN` 共用它。输出受 `officeReadScript` 的 64 KiB 上限约束，超出时以 `office-xlsx-observer` 失败。
  - `office-agents.docker.test.ts`，在会务材料一步之后加一段：
    - 两份种子各写一次，都报告 `written`；各以 `officeXlsxReadScript` 读回，`xlsxEvidence` 后恰为 `[{ name: sheet, rows: [QUARTER_HEADER, ...rows], charts: [] }]`；
    - 第一份再写一次报告 `exists`，之后文件集合与写完时相同；
    - 不再测 `failed`：外壳与校对文档的步骤是同一个 `closedWriteScript`。
  - 同一文件的 `skills/list` 规则改写：Skills 列含 `office-docx` 或 `office-xlsx` 的行（即挂 `skill-office` 的行），`skills/list` 两者都含；其余行两者都不含。B1 的车道因此先于 C 证明发布版 `skill-office` 带有 `office-xlsx`（同 7.1 在 A 的车道先查 `job_*`）。
- B2「表格判定」：在 `office-data-case.ts` 加 `dataReview`，在 `office-data.integration.test.ts` 加它的样例。历史和读数构造照 `office-event.integration.test.ts` 的写法在本文件里自写（jscpd 不扫 `*.test.ts`）。
- C「表格与数据分析 Agent」，`Closes #795`：
  - `cordis.patch.yml`：在会务的行之后追加 `preset-office-data`。
    - `config.id: office-data`，`name: 表格与数据分析`，`description: 整理、合并、核对、统计、出图`（分析 `:271` 的职责原文）。
    - 插件行见「工具」。
  - 人设 `prefix`（`>-`），按 writer 的行宽折行，逐字为：「你是表格与数据分析助手，负责 XLSX 表格的整理、合并、核对、统计和出图。先加载 office-xlsx 了解读写和核验方法；本部署已提供 /usr/bin/python3 及预装的 openpyxl、pandas，处理表格一律用 /usr/bin/python3，不调用 load_workspace_dependencies，不安装依赖、不联网检索，不使用 LibreOffice 渲染或重算。脚本用 here-doc 或 python3 -c 直接在 bash 里前台运行，不放进后台任务；除员工要求的结果工作簿外，不在工作目录写脚本、检查报告或任何其他文件，不修改、覆盖、移动或删除原表。只依据原表的数据，不编造或估算数值。合并多张表时，结果工作簿用一张工作表放合并后的明细：第 1 行是原表表头，保留原表的全部列和每一行数据，值和类型照原表，不加标题行、合计行或空行，不合并或删除重复行；汇总表和图表放在另一张普通工作表，图表用 openpyxl.chart 写入并用 add_chart 放进该工作表，不用图表工作表，员工要柱状图时用 BarChart；明细、汇总和图表在同一个 openpyxl 工作簿对象里建好，只保存一次，保存后不再用 openpyxl 或 pandas 追加模式打开并保存，重新保存会丢掉图表；输出文件本身不算覆盖已有文件。结果工作簿使用员工指定的文件名，未指定时用新文件名，目标已存在时换一个新名，不覆盖已有文件；保存后用 openpyxl 只读打开，核对明细的行数和表头以及图表所在的工作表，不再保存，再通过 present 交付该文件；没有实际执行或核验的事项不得声称完成。」
    - 不含任何部门、项目、季度或金额。「只保存一次」「不用图表工作表」防住三种与数据无关的失败：openpyxl 读取时丢弃图表（`design.md:118`），加图后重新打开保存即丢图表（`-chart`）；`READ_XLSX` 只遍历 `book.worksheets`（`platform/test/office-artifacts.ts:105-107`），图表工作表上的图表读不到（`-chart`）；把「不覆盖已有文件」理解为连自己刚写的结果也另存一份（`-workspace`）。「检查报告」覆盖发布版 `office-xlsx` 引导的 `check_office.py --out <checks.json>`（参考仓库原文，不算证明，见 ⑥）。
  - 清单第七项：`id` `office-data`；`name`、`description` 同预设；`version` `1.0.0`；`disableable` `true`；`skillDirs` `[]`；`digest` 取 `agents.test.js` 失败消息给出的重算值。
    - 版本门禁：`scripts/check-pr-range.sh:77` 跳过合并基里没有的 Agent，新 Agent 不需要旧版本，同 #927。
    - 六个旧 Agent 的 `digest` 必须不变。
  - 各表加一行，八项检查和无联网工具检查都不加新代码：
    - 观察器和判定的 `OFFICE_SKILLS` 加 `'office-data': ['office-xlsx']`；判定的 `SHIPPED_PRESET_IDS` 加 `'office-data'`；`RETAINED_TOOLS`、`EXCLUDED_TOOLS` 的新行见「工具」。
    - `office-agents.docker.test.ts` 的表加 `['office-data', '表格与数据分析', ['office-xlsx']]`，由 B1 改写的规则断言它的 `skills/list` 含 `office-docx`、`office-xlsx`。
  - `agents.test.js` 加一条：`office-data` 的插件行 `id` 依次恰为「工具」里的八项，`skill-filesystem` 的 `customSkillDirs` 为空。
  - `office-preset-oracle.integration.test.ts`：三张表的字面量相等断言补上新行；照会务的写法加表格的四条：
    - 接受报告 `office-xlsx`、带九项保留工具的 `office-data`；
    - 对 `EXCLUDED_TOOLS` 两项的 `it.each` 逐一拒绝；
    - 对三个 `job_*` 和 `bash` 的 `it.each`，缺任一项时拒绝；
    - 判定不接受只报告 `office-docx` 的 `office-data`。
    - `managed-policy-oracle.integration.test.ts` 不改。
  - 用例登记：
    - `MODEL_AGENT_CASES` 在 `office-event` 之后加 `'office-data': [{ case: 'manual', phase: 'office-data-manual' }]`，冻结写法相同。
    - `RUNNERS` 加 `'office-data/manual'`，即 `(io) => runOfficeTurnScenario(io, DATA_TURN)`。
    - `office-data-case.ts` 导出 `DATA_TURN`：`id` `office-data`，`name` `表格与数据分析`；`seeds` 为两份种子的 `quarterWriteScript`，按 `QUARTERS` 的顺序，`code` 都是 `office-data-seeds`；`prompt` `DATA_PROMPT`，`marker` `xlsx`；`read` `officeXlsxReadScript`；`review: (round) => dataReview({ ...round, merged: round.artifact })`。
    - `model-entry.integration.test.ts`：`selectModelAgents(['office-data'])` 原样返回。
  - 驱动测试放在 `office-data.integration.test.ts`，照会务的写法 mock 浏览器和原生历史两处接缝，文件读数和判定保持真实。
    - 成功一条：容器脚本恰为两份种子脚本（按序）、两次 `officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer')`、`officeXlsxReadScript('/data/work/上半年.xlsx')`，共五条；`typeComposer` 的参数恰为 `[DATA_PROMPT]`，`clickAllowOnce` 的标记都是 `xlsx`；`startOfficeTask` 收到 `office-data`、`表格与数据分析`，`boundSession` 收到 `office-data`；读数全部用完，`office-data.json` 等于判定的返回值。
    - 失败一条：第二份种子报告 `exists` 时，以 `office-data-seeds` 失败，脚本序列只有两条种子脚本，`office-data.json` 恰为 `{ failure: 'office-data-seeds' }`。
    - 文本检查：`cordis.patch.yml` 不含任何部门名、项目名、`一季度`、`二季度`、`上半年`。
  - `plugins/office-agents/README.md`：
    - 开头补一句表格的职责。
    - 预设表加一行：`office-data` / 表格与数据分析 / file operations, shell, native job controls, skill loading, file delivery / `office-xlsx` / （无）。
    - `:31-36` 的挂载说明改为：Skills 列含 `office-docx` 或 `office-xlsx` 的预设挂发布版 `skill-office`，它同时提供两者；表格用 `/usr/bin/python3` 和预装的 openpyxl、pandas，不调 `load_workspace_dependencies`。
    - `:153-155` 的 Skill 布局改为：有项目 Skill 的专业 Agent 只挂 `skills/<agent-id>`；表格没有项目 Skill，`skillDirs` 为 `[]`，`skill-filesystem` 行的 `customSkillDirs` 为空，普通的用户和项目 Skill 发现照旧。
    - 验收表加一行：任务「8.1: manually select 表格与数据分析 and merge two quarterly workbooks with a bar chart」，命令 `pnpm test:model office-data`，结果写本块 Governing invariant 的五项条件。结果一格的显示宽度不超过 `office-report` 一行，否则 prettier 会重排整张表。
    - 证据列表加 `office-data.json`。
  - `platform/test/README.md`：在会务一段之后加一段，说明表格用例、它的判定和 `office-data.json`。

  Sibling surfaces (8.1)：同 7.4 的列表。另外不改：`office-artifacts.ts`（`READ_XLSX`、`xlsxEvidence` 按符号复用）、`office-libraries-fixture.ts`、`office-proofreader-model-fixture.mjs`、`managed-policy-fixture.ts`、`managed-policy-scenario.ts`、`managed-policy-oracle.integration.test.ts`、综合办公的预设行和委派名单。

  Must preserve (8.1)：
  - 六个现有预设的行字节、摘要和版本；`skills/` 下全部文件的字节。
  - 纪要、报告、会务判定的断言码、顺序、返回值和证据 JSON 的形状；三者驱动测试的脚本序列、等待标签和截图名。
  - `newDocx`、`builtDocx` 的断言码和返回值，以及经 `newDocx` 的校对第二轮判定 `proofreadCopy` 的断言码和返回值；`officeArtifactsReadback`；`MODEL_SELECTION_MESSAGES`。

Decisions (8.1)，已定（parent, 2026-12-08）：

- Skill 目录：按规格，不按 issue 文字。`office-data` 只挂 `skill-office`，`OFFICE_SKILLS` 为 `['office-xlsx']`，不新建 `skills/office-data/`，清单 `skillDirs` 为 `[]`，`skill-filesystem` 行保留、`customSkillDirs` 为 `[]`。理由：规格以 MUST 要求 Skills 与分析第 4 节一致（`spec.md:36`），分析只列 `office-xlsx`（`docs/DSH_Enterprise_Architecture_Analysis.md:271`）；issue 的「只挂 `skills/office-data/`」是对 design 决定 4（`design.md:71`「每个专业 Agent 的 `customSkillDirs` 只指向 `skills/<agent-id>/`」）的转述，该决定约束的是项目 Skill 放在哪里，本 Agent 没有项目 Skill，不需要目录；按 issue 做就得加一个分析没有列的 Skill，违反 MUST。C 的 PR 描述写明这一偏离 issue 文字的理由。8.2（`office-pptx`）同理。
- 图表类型：要求柱状图（`barChart` 或 `bar3DChart`），失败码 `office-data-bar`。理由：任务 8.1 原文「出柱状图」和场景的 WHEN 都要求柱状图，规格检查列（`spec.md:221`）的「图表部件存在且被引用」是下限，不是上限。

Required evidence (8.1):

- ① R：`pnpm test:integration platform/test/office-writer.integration.test.ts platform/test/office-minutes.integration.test.ts platform/test/office-report.integration.test.ts platform/test/office-event.integration.test.ts platform/test/office-proofreader.integration.test.ts platform/test/model-entry.integration.test.ts` 通过。
  - 纪要测试只改导入和调用名，报告、会务、校对测试一行不改（校对的 case 直接调用 `newDocx`）。R 行为不变，没有红；保持证据就是这些不改的测试。
  - `git diff --find-renames origin/main HEAD --stat` 显示运行器和 `.d.mts` 是重命名。
  - 变异：
    - 运行器仍按旧字段名把读数交给 `review`：三条驱动测试的 `report` 不等于判定的返回值；
    - 运行器在新增不是恰好一项时也去读：纪要「a native failure leaves no minutes」驱动测试的脚本序列多出一条；
    - `newFile` 不检查后缀：纪要「a new file that is not DOCX」失败；不要求 `changed` 为空：纪要「a changed record」失败；
    - 运行器忽略 `turn.read`、写死 `officeDocxReadScript`：在 R 里杀不死（三个用例都用它），归 C 的 ⑤。
- ② B1：`pnpm test:integration platform/test/office-data.integration.test.ts` 通过。测试先于实现提交，以导入失败为红。
  - 数据检查（表数据自证）：
    - `QUARTER_HEADER` 四个列名互不相同；两份 `rows` 分别 4、5 行，每行四格，第一格等于该表的 `sheet`，第四格是正的安全整数，其余是字符串；
    - 两表之间没有完全相同的行；去掉 `季度` 后恰有一对相同（`行政部/办公用品/450`）；`财务部/差旅` 在两表各一行且金额不同；
    - 全部字符串在 NFKC 下不变，不含空白、`*`、`` ` ``；部门名和项目名不出现在 `DATA_PROMPT` 里；提示含两份种子和 `上半年.xlsx` 的路径；
    - `quarterWriteScript` 生成的脚本以 `closedWriteScript` 的外壳开头，嵌入的 JSON 解析后等于 `[sheet, [QUARTER_HEADER, ...rows]]`。
  - 变异：第二份种子少一行（行数检查失败）；`行政部` 两行金额不同（那一对检查失败）。
  - 种子写入与读回由 B1 的车道证明（证据 ⑥）。
- ③ B2：同一命令通过，另加 `platform/test/office-minutes.integration.test.ts` 和 `platform/test/office-writer.integration.test.ts`（B2 给 `newFile` 加 `export` 的保持证据；`:209-224` 直接钉住 `newDocx` 的返回值和断言码）。新样例先于 `dataReview` 提交，以缺少这个导出为红。
  - 通过样例：
    - 明细在第一张表，汇总和柱状图在第二张表；
    - 汇总表在前、明细表在后；
    - 行按部门排序；
    - 列顺序打乱，另多一列「来源」；
    - 同表右侧放汇总（第 1 行有第二个 `部门`），尾部多一行全空；
    - 图表为 `bar3DChart`；一个图表同时含 `barChart` 和 `lineChart`；
    - `office-docx` 和 `office-xlsx` 都加载了。
  - 失败样例（括号里是断言码）：
    - 预设为 `office-event`（`-preset`）；
    - `turn/end` 为 `cancelled`（`-turn`）；
    - `office-xlsx` 的加载结果 `isError: true`、只加载了 `office-docx`（`-skill`）；
    - 事前缺 `二季度.xlsx`、`一季度.xlsx` 是目录（`-seeds`）；
    - 多出 `merge.py`、多出 `checks.json`、种子被改、种子被删、没有新增、新文件叫 `合并.xlsx`、新文件是 `上半年.csv`（`-workspace`）；
    - 读数为 `unreadable`、路径是另一个文件、行不齐（`-xlsx`）；
    - 只有一季度的行、两表照搬时第二个表头成了数据行、标题行在表头之上、一行金额改动、少一行同时另一行重复（行数仍为 9）、丢掉 `季度` 列、`财务部/差旅` 相加成一行、末尾加合计行、金额写成 `'1200'`（`-rows`）；
    - 没有图表、图表部件存在但没被引用（读数 `charts: []`）（`-chart`）；
    - 只有 `lineChart`、只有 `pieChart`（`-bar`）；
    - 行和图表都不满足（`-rows`，钉住判定顺序）。
  - 变异：
    - 行判定只比行数（「少一行同时另一行重复」通过）；
    - 按列位置而不是列名投影（列打乱的通过样例失败）；
    - 不丢全空行（尾部空行的通过样例失败）；
    - 表头可以在任意一行（标题行样例通过）；
    - 图表判定不看 `kinds`（`lineChart` 样例通过）；
    - 只接受 `barChart`（`bar3DChart` 的通过样例失败）；
    - Skill 检查改用 `callsNamed`（`isError` 样例通过）；
    - 去掉文件名检查（`合并.xlsx` 通过）。`newFile` 不检查后缀在这里杀不死（文件名检查仍拒绝 `上半年.csv`），由 R 的纪要样例杀死。
- ④ C：`pnpm test` 退出 0，含 `agents.test.js`。
  - 红：`digest` 用占位值时，消息点名 `office-data digest`；插件行检查在 C 之前找不到预设。
  - `pnpm test:integration platform/test/model-entry.integration.test.ts platform/test/office-preset-oracle.integration.test.ts platform/test/office-data.integration.test.ts` 通过。新行在 C 之前都是红：`selectModelAgents(['office-data'])` 原样返回；判定的四条；三张表的字面量相等，观察器的 `OFFICE_SKILLS` 逐行相同；两条驱动测试；文本检查。
  - `pnpm lint:pr origin/main HEAD` 退出 0：新增 Agent，六个旧 Agent 的摘要不变。
- ⑤ 变异：一次性、不提交，各跑对应的测试命令，红输出贴进 PR。R、B1、B2 的变异见 ①②③。C 的变异：
  - `RUNNERS` 缺 `office-data/manual`；
  - 运行器写死 `officeDocxReadScript`（表格驱动测试的第五条脚本不符）；
  - `RETAINED_TOOLS` 的新行缺 `job_kill`；`EXCLUDED_TOOLS` 的新行为空；
  - `DATA_TURN` 的批准标记改为 `季度`、名称写错、种子顺序对调、`code` 写错、`read` 改为 `officeDocxReadScript`；
  - 人设写进 `财务部`；
  - 插件行缺 `tool-jobs`，或多一行 `docx-construction`；`skill-filesystem` 的 `customSkillDirs` 写进一个目录。
- ⑥ giap-vps：R、B1、B2、C 各由受信父会话在冻结的 head 上跑 `pnpm lane:vps <label> <sha> <branch>` 和 `pnpm lane:vps:post <pr> <label>`，即完整的 `pnpm test:docker` 和 `pnpm test:deploy`。组说明点名的 `pnpm test:docker platform/test/office-agents.docker.test.ts platform/test/managed-policy.docker.test.ts` 是它的子集，理由同 7.1 ⑥。
  - R、B2 的期望：完整车道照旧通过（两者不改 Docker 用例）。
  - B1 的期望：两份种子 `written`，读回的表名和行与 `QUARTERS` 相同、没有图表，重写报告 `exists` 且文件集合不变；挂 `skill-office` 的四行的 `skills/list` 含 `office-docx` 和 `office-xlsx`，纪要、会务两行都不含。
  - C 的期望：
    - managed-policy 的 start 和 restart 中，`office-data` 为 `表格与数据分析`、`1.0.0`、启用，Skill 恰为 `office-xlsx`；工具含九项保留工具，不含 `build_docx`、`load_workspace_dependencies` 和联网工具；
    - `office-agents`：预设列表里有它且非默认，新 Session 绑定它，`skills/list` 含 `office-docx`、`office-xlsx`。
    - 车道之后、真实模型之前，父会话从镜像里读发布版 `office-xlsx` 的 `SKILL.md` 原文（开发说明 1），核对它是否要求调用 `load_workspace_dependencies`、把脚本或检查报告写在工作目录、运行 `check_office.py`，以及「明确的环境要求」能否让它改用系统 Python；同时从镜像里已安装的包读出该工具注册的实际名字，与 `EXCLUDED_TOOLS` 行的 `load_workspace_dependencies` 不一致时按 ⑧ 停下（否则「不出现」的检查是空转）。结论写进 C 的 PR，与人设不符时按 ⑧ 停下。
- ⑦ 真实模型：只有 C 运行。在 ⑥ 通过、审查完成后，由父会话在该 SHA 的 checkout 里执行，恰好一次：`pnpm ci:model <C 的最终 SHA> refs/heads/codex/issue-795-data --agents=office-data`。
  - 期望：
    - Actions 的 `serve` 收据为 `"command":"pnpm test:model office-data"`，`approval.agents` 为 `["office-data"]`；
    - `result.json` 的 `selection` 为 `["office-data"]`，`cases` 为 `["office-data/manual"]`；
    - `office-data.json` 里 Skill 加载含 `office-xlsx`，恰好新增 `上半年.xlsx`，明细数据行数为 9，至少一个被引用的图表 `kinds` 含柱状图；
    - `browser-health.json` 计数为 0，`deployment-isolation` 被跳过，资源清理完成。
  - 期限：沿用运行器的 300 s 回合期限和 30 s 空闲期限，不为 bash 放宽。用例不等后台任务：回合结束后才由后台任务写出的文件以 `-workspace` 失败，人设因此要求前台运行。
  - 预算：每个经审查的最终 SHA 一次；本 issue 另外至多 2 次，只用于非代码原因的失败，每用一次在 PR 里记一次。
    - 改了人设的新 SHA 用新的 ref，依次为 `refs/heads/codex/issue-795-data-2`、`-3`……，每个新 SHA 都要重新审查。
    - 同一 SHA 的非代码原因重试用 `--rerun=<run-id>`，需新的授权。
  - 模型照搬一份表、丢列、去重、相加或没出柱状图，属于人设缺陷：改了就是新的 SHA，重新审查后再运行，不放宽判定。
  - 有 bash 的风险（同 7.3 ⑦ 的写法）：真实运行以 `-workspace` 失败且多出的是脚本、检查报告等非 XLSX 文件，算人设缺陷，只给一次人设修正（`-2` 的 ref）。再次出现就停下回到用户，不靠继续改人设消化。
  - R、B1、B2 不运行。R 之后不重跑 `--agents=office-minutes,office-report,office-event`：运行器只改名并把写死的读取换成字段，三者的驱动测试一行不改（纪要只改导入和调用名），由它们证明（同 7.3 R 的决定）。
- ⑧ 停下回到用户的情况（不猜测、不放宽，不给预设加或减插件行）：
  - B1 的车道里挂 `skill-office` 的行 `skills/list` 不含 `office-xlsx`：发布版没有这个 Skill，C 不开工。
  - C 的车道里 `office-data` 是 broken（含发布版不接受空的 `customSkillDirs`）；观察器读不到 `office-xlsx` 或它不可由模型调用；`toolNames` 缺 `bash` 或任一 `job_*`，或出现 `build_docx`、`load_workspace_dependencies`、联网工具。
  - ⑥ 里发布版 `office-xlsx` 的原文与人设矛盾到人设无法覆盖（例如不承认人设的环境要求）。
  - ⑦ 里有 bash 的风险在一次人设修正之后再次出现；或本 issue 另外的 2 次非代码原因重试已用完，运行仍未通过。
  - 回合中 DSH 自己往 `/data/work` 写了文件。
- ⑨ PR 预算按 `scripts/pr-diff-lines.sh` 计，移动的行按删一次、加一次计算。
  - 校准用 7.4 的实测值（估算 → 实测）：B1 约 135 → 162（×1.2），B2 约 268 → 295（×1.1），C 约 256 → 299（×1.17）；7.3 的 R 139 → 161（×1.16）。

  | PR  | 主要文件与估算行数                                                                                                                                                                                                     | 合计   | 按校准     |
  | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------- |
  | R   | 运行器改名后的改动约 12，`.d.mts` 约 14；三个 case 约 30；`model-agent-runners.ts` 约 8；纪要测试约 4；`newFile` 与 `newDocx` 约 25；`platform/test/README.md` 约 2                                                    | 约 95  | 约 110–165 |
  | B1  | `office-data-case.ts` 的表头、两表、提示和写入程序约 40；`officeXlsxReadScript` 约 3；数据检查约 40；`office-agents.docker.test.ts` 的种子步骤约 22，`skills/list` 规则约 6                                            | 约 111 | 约 135     |
  | B2  | `dataReview`、行判定与输入类型约 55；测试的构造约 80，样例约 110，返回值约 8                                                                                                                                           | 约 253 | 约 280–300 |
  | C   | `cordis.patch.yml` 约 32；`agents.json` 约 9；`agents.test.js` 约 9；表约 6，判定测试约 35；登记约 5；Docker 表约 1；`DATA_TURN` 约 12；驱动测试约 75；文本检查约 6；插件 README 约 16；`platform/test/README.md` 约 2 | 约 208 | 约 245–260 |
  - B2 离 400 最近，仍有约 100 行余量。超出时停下报告，备用拆法（由父会话决定）：把图表两条判定和它们的样例移到 C 之前单独的 B3。
  - git 没把运行器识别为重命名时，R 只多出新文件超出改动的部分（约 60 行），仍不到 400。
  - 本块所在的 docs-only PR：docs-only 豁免只免 Docker 证据，行数仍按 400 行计，本块不到 400。

- ⑩ 每个 PR 都要 `pnpm check` 退出 0，含 `max-lines`、`dead-code` 和 `duplicate-code`。新代码的失败码用 `assert(cond, code)`，不用 `assert.equal`（#913）。
  - 每个 PR 在描述里列出它改动的 `.ts`、`.js`、`.mjs` 文件改动前后的有效行数，用 `pnpm exec eslint --rule '{"max-lines":["error",{"max":1,"skipBlankLines":true,"skipComments":true}]}' <file>` 量，都不超过 700。
  - 按 main `7a28403a` 实测的现值与估算的终值（有效行）：

    | 文件                                                                           | 现值        | 8.1 之后约 | PR    |
    | ------------------------------------------------------------------------------ | ----------- | ---------- | ----- |
    | `office-writer-oracle.ts`                                                      | 497         | 505        | R、B2 |
    | `office-docx-turn-model-fixture.mjs`（改名为 `office-turn-model-fixture.mjs`） | 64          | 64         | R     |
    | `office-minutes-case.ts`、`office-report-case.ts`、`office-event-case.ts`      | 76、101、91 | 各 +1      | R     |
    | `office-minutes.integration.test.ts`                                           | 331         | 331        | R     |
    | `model-agent-runners.ts`                                                       | 38          | 41         | R、C  |
    | `office-docx-fixture.ts`                                                       | 52          | 54         | B1    |
    | `office-data-case.ts`（新）                                                    | —           | 110        | B1–C  |
    | `office-data.integration.test.ts`（新）                                        | —           | 320        | B1–C  |
    | `office-agents.docker.test.ts`                                                 | 153         | 180        | B1、C |
    | `office-preset-oracle.integration.test.ts`                                     | 387         | 420        | C     |
    | `managed-policy-oracle.ts`                                                     | 355         | 361        | C     |
    | `managed-policy-observer.js`                                                   | 295         | 296        | C     |
    | `plugins/office-agents/agents.test.js`                                         | 205         | 214        | C     |
    | `model-entry.integration.test.ts`                                              | 295         | 297        | C     |
    | `scripts/model-agents.mjs`                                                     | 50          | 51         | C     |

    `office-artifacts.ts`（398）不改。

Non-goals (8.1):

- 综合办公委派表格和它的委派用例（10.1–10.2）；停用路由（17.x）；8.2–8.4。
- 判定汇总表的数值、图表引用的数据范围、分类轴、标题和横竖方向，以及格式和版式。
- 判定模型有没有尝试调用 `load_workspace_dependencies`：工具不存在由 `EXCLUDED_TOOLS` 证明，人设负责不去调。
- 给 `READ_XLSX` 加 uid 或 sha256；判定后台任务的使用；为 bash 放宽回合期限。
- 改 `images/dsh-user/`、综合办公或其他六个预设；把新预设送进已有的卷（`package.json` 保持 `0.3.0`）；观察器的 `STATE_ENTRY_IDS`。

Review focus (8.1):

- R：运行器只改名、加 `read`、改 `artifact`，没有改写其他步骤；`newFile` 原样移入，`newDocx` 的断言码和返回值不变；纪要、报告、会务的驱动测试一行不改（纪要只改导入和调用名）；git 识别为重命名。
- B1：两张表的区分点由数据检查从表本身得出；种子用内存工作簿加独占写出；车道读回走 `READ_XLSX`，没有第二个读取器；`skills/list` 规则按「挂 `skill-office` 的行」判定。
- B2：行判定按列名投影、按多重集合比较、表头只在第 1 行；行判定先于图表判定；未被引用的图表不算；返回值不含单元格值。
- C：插件行恰为八项、含 `tool-bash`、`tool-jobs`、`skill-office`，`skill-filesystem` 的 `customSkillDirs` 为空，没有 `docx-construction`，由 `agents.test.js` 强制；人设写明 `/usr/bin/python3`、不调 `load_workspace_dependencies`、不在工作目录写脚本或检查报告、前台运行，且不含任何种子数据；`RETAINED_TOOLS` 带三个 `job_*`，`EXCLUDED_TOOLS` 带 `build_docx` 和 `load_workspace_dependencies`；驱动测试钉住全部五个容器脚本；登记顺序跟清单顺序一致；验收表没有被重排。

Risk packs (8.2): fixture level compact（与 issue 建议一致）。不升级的理由：不碰关键路径和共享入口；单回合运行器 `runOfficeTurnScenario` 已由 8.1 R 泛化为按用例读取（`OfficeTurn.read`、`round.artifact`），「恰好新增一个某后缀的文件」的 `newFile` 已由 8.1 B2 导出，判定助手 `presetIs`、`promptTurns`、`skillLoads`、`compactText` 和 PPTX 的读取器 `READ_PPTX`、`pptxEvidence`（`platform/test/office-artifacts.ts:112-119,372-380`，5.1 建）都按符号复用，不需要 R，不写第二个 PPTX 读取器。selected - 测试证据（幻灯片判定的每个断言码都有失败样例；标题由数据检查自证）、Canonicality（同 8.1：运行器、`newFile`、读取器不复制）、工具边界（插件行与 `office-data` 相同，`skill-office` 同时带来 `office-docx`、`office-xlsx`、`office-pptx`，见「Skill」和 ⑧）、Skill 与规格（同 8.1 的冲突，已定，见 Decisions (8.2)）、发布版 Skill 与人设（发布版 `office-pptx` 的新建示例用空白版式和文本框写标题，按它做的演示文稿读不出标题，见「人设」和 ⑥）、花费（真实模型预算，见 ⑦⑧；不在车道里另加 `officePptxReadScript` 的读回步骤：`READ_PPTX` 已由 `user-image.docker.test.ts` 经 `officeArtifactsScript` 在车道里读过一份 5 号版式、三页中文标题的演示文稿（`office-artifacts.ts` 的 `officeArtifactsScript`、`officeArtifactsReadback`），外壳 `officeReadScript` 已在车道里用 `READ_XLSX`、`READ_FILE_SET` 跑过并在 8.1 的真实运行里读过中文路径，C 的驱动测试钉住整段脚本字符串；8.1 B1 加读回是因为新写了种子写入程序，本任务没有新程序）、Documentation（`plugins/office-agents/README.md`、`platform/test/README.md`）；not selected - 关键路径（不触及 `images/dsh-user/`；python-pptx 由 1.1–1.2 预装，`office-libraries-fixture.ts:56-64` 已证明离线写读三页中文标题；镜像内容随 bundle 变化，仍须由车道重建）、平台运行时代码、Public API、Schema、Config、数据迁移、`.github/workflows/`、综合办公。
Governing invariant (8.2): 新实例里 `office-slides`（演示文稿，版本 `1.0.0`）是健康、非默认的原生预设。它实际生效的工具含 `bash`、`read`、`write`、`edit`、`job_output`、`job_list`、`job_kill`、`skill`、`present`，不含 `build_docx`、`load_workspace_dependencies`、联网搜索和网页抓取（宿主层的知识库工具不在此列）；`skills/list` 含 `office-pptx`；观察器报告它的名称、版本、启用状态、人设哈希，报告的 Skill 为 `office-pptx`，判定逐项核对。员工手动选它，要求生成三页、标题依次给定的 `年度总结.pptx`，一个回合结束时必须同时满足：

- `/data/work` 与事前相比恰好多出 `年度总结.pptx` 一个常规文件，其余不变；
- 它能被 `READ_PPTX`（python-pptx）读出，读数通过 `pptxEvidence`，路径是 `/data/work/年度总结.pptx`；
- 恰好 3 页；
- 第 i 页的标题占位符文字经 `compactText` 后等于 `SLIDE_TITLES` 的第 i 项；
- 原生记录有一次成功的 `office-pptx` 加载。

七个现有预设（`office-general`、`office-writer`、`office-proofreader`、`office-minutes`、`office-report`、`office-event`、`office-data`）的预设行、摘要、版本和行为不变。
Build shape (8.2):

- 前提：#932（8.1 的 C）已合入（`6887a343`，main `9dc90be8`）。B → C 依次合入，不堆叠。下文引用 8.1 新增的内容一律按名称。
- 工具：按设计决定 2 的表（`design.md:63`）和规格的工具表（`specs/office-agents/spec.md:30`）：fs、bash、jobs、skill、present，与 `office-data` 那一行相同。
  - 插件行恰为 `office-data` 的八行：`persona`、`tool-fs`、`tool-bash`、`tool-jobs`、`skill-office`（`cli: false` 和注释照抄）、`skill-filesystem`（`customSkillDirs: []`）、`tool-skill`、`tool-present`。
  - `RETAINED_TOOLS` 的新行等于 `office-data` 的九项（三个 `job_*` 必须出现，理由同 8.1）；`EXCLUDED_TOOLS` 的新行为 `['build_docx', 'load_workspace_dependencies']`。后者是实际注册名，#932 的 ⑥ 已在发布版里核对过（`dsh-tool-workspace-dependencies/lib/index.js:239`）。联网工具由现有的无联网检查判定。
- Skill（已定，见 Decisions (8.2)）：只挂 `skill-office`，`OFFICE_SKILLS` 为 `['office-pptx']`，不新建 `skills/office-slides/`，清单 `skillDirs` 为 `[]`，`skill-filesystem` 行保留、`customSkillDirs` 为 `[]`。
  - 依据：规格要求 Skills 与分析第 4 节一致（`specs/office-agents/spec.md:36`），分析给演示文稿列的 Skill 只有 `office-pptx`（`docs/DSH_Enterprise_Architecture_Analysis.md:272`）。保留 `skill-filesystem` 行、空列表被现有代码接受的理由同 8.1；发布版接受空的 `customSkillDirs` 已由 #932 的车道证明。
  - 发布版 `skill-office` 一次注册七个 Skill：`office`、`office-docx`、`office-pptx`、`office-xlsx`、`office-render`、`office-recalculate`、`office-export-pdf`（镜像 `dsh-team-user:samples-787` 里 DSH 0.2.1-rc.2 的 `dsh-skill-office/lib/index.js:11-19`，与 Dockerfile 的钉版相同）。只读核对不算证明，由 B 的车道证明 `office-pptx` 确实到达 Session，见 B。
- 人设（`/usr/bin/python3` 和 python-pptx，设计决定 10；#925 说明设计决定 2 的 python3 规则针对带 bash 的预设，本预设带 bash，适用）：发布版 `office-pptx` 的 `SKILL.md`（`assets/office-pptx/SKILL.md`，4415 字节，sha256 `3d2f09443f4ac82b4989ff100fc095c7b3e518dbb606df1c260ea1175eca056f`，从同一镜像以 `--network none` 只读取出）与本用例有五处需要人设覆盖：
  - 环境：「Follow an explicit user or applicable AGENTS.md requirement … Otherwise call `load_workspace_dependencies` … If the tool is unavailable, use an already configured environment」。同 8.1：没有挂这个工具，人设又明确要求系统 Python，两条路径都落到 `/usr/bin/python3`。
  - 脚本位置：「Keep scripts and output files in the task workspace」「Name Python scripts for their task, such as `edit_pptx.py`」。与 8.1 ⑥ 记下的 `office-xlsx` 同类，按它做会多出脚本并以 `-workspace` 失败；人设要求 here-doc 或 `python3 -c`，不在工作目录写脚本。
  - 标题：新建示例用 `slide_layouts[6]` 加 `add_textbox` 写标题。默认模板的 6 号版式（Blank）没有标题占位符，`slide.shapes.title` 为 `None`，`READ_PPTX` 读成 `null`（同一镜像里逐个版式核对：0–5、7–10 号都有标题占位符，只有 6 号没有）。人设要求每页用带标题占位符的版式、标题写进 `slide.shapes.title`，不用文本框代替（判定的取舍见 Decisions (8.2)）。`office-libraries-fixture.ts:61-62` 用 5 号版式写三页中文标题并读回，是同一写法的先例。
  - 渲染：交付段要求外观类改动加载 `office-render`、PDF 加载 `office-export-pdf`。`office-render` 会在工作区里建 `.dsh-office.XXXXXXXX` 预览目录。`skill-office` 行的 `cli: false` 让这两个 Skill 的内容附上「LibreOffice Kit is disabled in this deployment.」（同一文件 `:41-42`）；人设另写明不加载这两个 Skill、不渲染、不导出。
  - 交付：「Reopen the saved presentation with python-pptx to verify the requested slide count」和 `present` 的用法与人设方向一致。
- `SLIDE_TITLES`：`年度工作回顾`、`存在的主要问题`、`明年工作计划`。`DECK`：`年度总结.pptx`。
  - 区分点：三项互不相同、互不包含，按 NFKC 不变，不含空白、`*`、`` ` ``；都不出现在现有 `cordis.patch.yml` 里，也不出现在新的人设和描述里（分析给的职责原文含「汇报」，所以文件名不用「汇报」）。
  - 匹配（见 Decisions (8.2)）：第 i 页的 `title` 不是 `null`，且 `compactText(title) === SLIDE_TITLES[i]`。按页序逐项相等，不是包含。`compactText` 去掉的空白含 python-pptx 用来表示段落和换行的 `\n`、`\v`。
- `SLIDES_PROMPT`：`请生成一份三页的演示文稿 /data/work/年度总结.pptx，作为年度工作汇报的提纲：三页的标题依次为「年度工作回顾」「存在的主要问题」「明年工作计划」，每页正文列出这一部分要讲的两三个要点。`
  - 规格没有演示文稿的手动场景，只有检查列「python-pptx 打开，幻灯片数和标题符合要求」（`specs/office-agents/spec.md:222`）和用户镜像的「三页、每页带中文标题」（`specs/user-image/spec.md:17-20`）。所以标题写在提示里，没有种子（见 Decisions (8.2)）。
  - 「提纲」和「要讲的要点」让正文不需要材料或数字，模型不必为了正文追问员工或编造数据。正文不判定。
  - 批准标记取 `pptx`（提示里的路径含它）；Yolo 下没有批准。
- 运行器：不改。`runOfficeTurnScenario` 的 `for (const … of turn.seeds)` 对空数组不执行，所以 `seeds: []` 时脚本序列只有两次文件集合读数和一次 `turn.read`。
- 判定（B）：`slidesReview(input)`，放在新模块 `platform/test/office-slides-case.ts`。
  - 输入：`officeSnapshot` 的 `records`、`cursor`、`hasMore`，提示，事前、事后两次文件集合读数，以及新增文件的读数 `deck`。
  - 依次要求（括号里是断言码，前缀 `office-slides`）：
    1. `presetIs(…, 'office-slides', 'office-slides-preset')`。
    2. `promptTurns(…, [prompt], 'office-slides-turn')`。
    3. `skillLoads` 含 `office-pptx`（`-skill`）。
    4. 没有种子，所以没有 `-seeds`。
    5. `newFile({ before, after }, '.pptx', 'office-slides-workspace')`，且它就是 `年度总结.pptx`（`-workspace`）。多出脚本、预览目录、PDF，或改动、删除事前已有的文件，都在这里失败。
    6. `deck` 通过 `pptxEvidence`（它自己的 `office-pptx-*` 失败改报本码，同 8.1 的 `mergedBook`），`path` 为 `/data/work/年度总结.pptx`（`-pptx`）。
    7. 页数恰为 `SLIDE_TITLES.length`，即 3（`-count`）。
    8. 逐页标题，见「匹配」（`-titles`）。
  - 页数先于标题：四页且标题不对时报 `-count`。
  - 返回值：Skill 加载名单、`deck`（`年度总结.pptx`）、页数。不返回标题和回答文字（基线 F6；标题等于提示里的常量，判定通过即说明一致）。
  - 失败码一律用 `assert(cond, code)`（#913）。
- 拆分：本块作为 docs-only fixture PR 先合入（`Refs #796`）。实现分两个 PR：B「幻灯片判定」（`Refs #796`）和 C「演示文稿 Agent」（`Closes #796`）。issue 的 PR Boundary 写的是一个 PR，以本条为准。
  - 8.1 的 B1、B2 在这里合成一个 B。8.1 分开是因为 B1 要写种子和 Docker 读回，两者实测合计 493 行，合起来超过 400。本任务没有种子，`officePptxReadScript` 归 C（它的第一个调用方是 `SLIDES_TURN`；放进 B 会成为 knip 报告的未用导出）。B1 只剩常量和一行 `skills/list` 规则，单独成 PR 没有意义。B 按校准约 280 行（证据 ⑨）。
  - 不需要 R：运行器已按用例读取。
  - B 此时没有模型调用方，同 8.1 B1、B2（knip 把 `test/**/*.test.ts` 当作入口）。真实模型只在 C 运行。
  - 每个 PR 各跑自己的 giap-vps 车道；任何一个超过 400 行就停下报告，不加豁免标签。
- B「幻灯片判定」：
  - `office-slides-case.ts` 导出 `SLIDE_TITLES`、`SLIDES_PROMPT`、`slidesReview`。配对测试 `platform/test/office-slides.integration.test.ts`，含数据检查和判定样例。历史和读数构造照 `office-data.integration.test.ts` 的写法在本文件里自写（jscpd 不扫 `*.test.ts`）。
  - `office-agents.docker.test.ts` 的 `skills/list` 规则（现 `:73-78`）把发布版名单从 `['office-docx', 'office-xlsx']` 扩为再加 `'office-pptx'`。规则不变：Skills 列含其中任一项的行，`skills/list` 三者都含；其余行三者都不含。注释随之改为三项。
    - 这一改动是必需的，不是可选的：按现行规则，C 加的 `['office-pptx']` 行不含前两项，会落入「两者都不含」的分支而失败。
    - 放在 B 而不是 C：B 的车道先由挂 `skill-office` 的五行（综合办公、写作、校对、报告、表格）证明发布版带有 `office-pptx`，同 8.1 B1 先证明 `office-xlsx`。C 开工前就知道发布版有没有这个 Skill。
- C「演示文稿 Agent」，`Closes #796`：
  - `cordis.patch.yml`：在 `preset-office-data` 之后追加 `preset-office-slides`。
    - `config.id: office-slides`，`name: 演示文稿`，`description: 材料整理成汇报结构和 PPTX`（分析 `:272` 的职责原文）。
    - 插件行见「工具」。
  - 人设 `prefix`（`>-`），按 `office-data` 的行宽折行，逐字为：「你是演示文稿助手，负责把材料整理成汇报结构并生成 PPTX 演示文稿。先加载 office-pptx 了解读写和核验方法；本部署已提供 /usr/bin/python3 及预装的 python-pptx，处理演示文稿一律用 /usr/bin/python3，不调用 load_workspace_dependencies，不安装依赖、不联网检索，不加载 office-render 或 office-export-pdf，不使用 LibreOffice 渲染、出图或导出 PDF。脚本用 here-doc 或 python3 -c 直接在 bash 里前台运行，不放进后台任务；除员工要求的演示文稿外，不在工作目录写脚本、图片、检查报告或任何其他文件，不修改、覆盖、移动或删除已有文件。只依据员工的要求和材料写内容，不编造数字或事实。页数和每页标题照员工的要求，不另加封面、目录或结束页；每页用带标题占位符的版式（如 slide_layouts[1]），标题写进 slide.shapes.title，不用文本框代替标题，标题照员工给的原文，不加编号或其他文字；正文写进该页的正文占位符或文本框。演示文稿使用员工指定的文件名，未指定时用新文件名，目标已存在时换一个新名，不覆盖已有文件；输出文件本身不算覆盖已有文件。保存后用 python-pptx 重新打开，核对页数和每页 slide.shapes.title 的文字，不再保存，再通过 present 交付该文件；没有实际执行或核验的事项不得声称完成。」
    - 不含 `SLIDE_TITLES` 的任何一项和 `年度总结`。逐条对应 ⑥ 的五处冲突。「不另加封面、目录或结束页」防住多一页封面（`-count`）；「不加编号」防住 `一、年度工作回顾`（`-titles`）。
  - 清单第八项：`id` `office-slides`；`name`、`description` 同预设；`version` `1.0.0`；`disableable` `true`；`skillDirs` `[]`；`digest` 取 `agents.test.js` 失败消息给出的重算值。版本门禁跳过新 Agent，同 8.1。七个旧 Agent 的 `digest` 必须不变。
  - `office-docx-fixture.ts` 在 `officeXlsxReadScript` 旁加 `officePptxReadScript(path)`，即 `officeReadScript(READ_PPTX, path, 'office-pptx-observer')`。
  - 各表加一行，八项检查和无联网工具检查都不加新代码：
    - 观察器和判定的 `OFFICE_SKILLS` 加 `'office-slides': ['office-pptx']`；`SHIPPED_PRESET_IDS` 加 `'office-slides'`；`RETAINED_TOOLS`、`EXCLUDED_TOOLS` 的新行见「工具」。
    - `office-agents.docker.test.ts` 的表加 `['office-slides', '演示文稿', ['office-pptx']]`，由 B 改写的规则断言它的 `skills/list` 含三个发布版 Skill。
  - `agents.test.js` 里 `office-data` 那一条原地改为 `it.each(['office-data', 'office-slides'])`，消息里的 `office-data` 换成 `%s`、`${id}`，标题改为 `'gives %s files, shell, jobs and skill-office only, with no bundle Skill directory'`（原标题写死了 `office-xlsx`）：插件行 `id` 依次恰为八项，`customSkillDirs` 为空。
  - `office-preset-oracle.integration.test.ts`：三张表的字面量相等断言补上新行。8.1 的四条表格判定原地改为对 `[['office-data', 'office-xlsx'], ['office-slides', 'office-pptx']]` 的 `describe.each`，`data` 助手改名为按 `id` 取预设，判定的期望照旧：
    - 接受报告本行 Skill、带九项保留工具的预设；
    - 带 `EXCLUDED_TOOLS` 任一项时拒绝；
    - 缺 `bash` 或任一 `job_*` 时拒绝；
    - 只报告 `office-docx` 时拒绝。
    - `managed-policy-oracle.integration.test.ts` 不改。
  - 用例登记：
    - `MODEL_AGENT_CASES` 在 `office-data` 之后加 `'office-slides': [{ case: 'manual', phase: 'office-slides-manual' }]`，冻结写法相同。
    - `RUNNERS` 加 `'office-slides/manual'`，即 `(io) => runOfficeTurnScenario(io, SLIDES_TURN)`。
    - `office-slides-case.ts` 导出 `SLIDES_TURN`：`id` `office-slides`，`name` `演示文稿`；`seeds` `[]`；`prompt` `SLIDES_PROMPT`；`marker` `pptx`；`read` `officePptxReadScript`；`review: (round) => slidesReview({ ...round, deck: round.artifact })`。
    - `model-entry.integration.test.ts`：`selectModelAgents(['office-slides'])` 原样返回。
  - 驱动测试放在 `office-slides.integration.test.ts`，照 `office-data` 的写法 mock 浏览器和原生历史两处接缝，文件读数和判定保持真实。
    - 成功一条：容器脚本恰为两次 `officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer')` 和 `officePptxReadScript('/data/work/年度总结.pptx')`，共三条；`typeComposer` 的参数恰为 `[SLIDES_PROMPT]`，`clickAllowOnce` 的标记都是 `pptx`；`startOfficeTask` 收到 `office-slides`、`演示文稿`，`boundSession` 收到 `office-slides`；读数全部用完，`office-slides.json` 等于判定的返回值。
    - 失败一条（没有种子，不能照 8.1 用「种子已存在」）：事后多出 `年度总结.pptx` 和 `build_deck.py` 两项时，以 `office-slides-workspace` 失败。脚本序列只有两次文件集合读数（新增不是恰好一项，运行器不读），`office-slides.json` 恰为 `{ failure: 'office-slides-workspace', construction: [] }`。
    - 文本检查：`cordis.patch.yml` 含 `    - id: preset-office-slides\n`，不含 `SLIDE_TITLES` 的任何一项和 `年度总结`。
  - `plugins/office-agents/README.md`：
    - 开头补一句演示文稿的职责。
    - 预设表加一行：`office-slides` / 演示文稿 / file operations, shell, native job controls, skill loading, file delivery / `office-pptx` / （无）。
    - `:33-38` 的挂载说明改为：Skills 列含 `office-docx`、`office-xlsx` 或 `office-pptx` 的预设挂发布版 `skill-office`，它同时提供三者；演示文稿用 `/usr/bin/python3` 和预装的 python-pptx，不调 `load_workspace_dependencies`。
    - `:157-162` 的 Skill 布局：「Data has no project Skill」改为表格和演示文稿都没有项目 Skill。
    - 验收表加一行：任务「8.2: manually select 演示文稿 and build a three-slide deck with given titles」，命令 `pnpm test:model office-slides`，结果写本块 Governing invariant 的五项条件。结果一格的显示宽度不超过 `office-report` 一行，否则 prettier 会重排整张表。
    - 证据列表加 `office-slides.json`。
  - `platform/test/README.md`：在表格一段之后加一段，说明演示文稿用例、它的判定和 `office-slides.json`。

  Sibling surfaces (8.2)：同 8.1 的列表。另外不改：运行器 `office-turn-model-fixture.mjs`（连同 `.d.mts`）、`office-writer-oracle.ts`（`newFile`、`compactText` 已导出）、`office-artifacts.ts`（`READ_PPTX`、`pptxEvidence` 按符号复用）、`office-data-case.ts`、`office-data.integration.test.ts`、`office-libraries-fixture.ts`、`managed-policy-oracle.integration.test.ts`、综合办公的预设行和委派名单。

  Must preserve (8.2)：
  - 七个现有预设的行字节、摘要和版本；`skills/` 下全部文件的字节。
  - 表格判定 `dataReview` 和 `DATA_TURN` 的断言码、顺序、返回值和证据 JSON 的形状；表格驱动测试的脚本序列。
  - 改为参数化后，`office-data` 在 `agents.test.js` 和判定测试里的每条期望照旧：插件行、空 `customSkillDirs`、九项保留工具、两项排除工具、只报告 `office-docx` 时拒绝。
  - `skills/list` 规则对七个现有行的结论：挂 `skill-office` 的五行含全部发布版名单，纪要、会务两行都不含。

Decisions (8.2):

- Skill 目录，已定（parent, 2026-12-08，见 Decisions (8.1) 末句「8.2（`office-pptx`）同理」）：按规格，不按 issue 文字。`office-slides` 只挂 `skill-office`，`OFFICE_SKILLS` 为 `['office-pptx']`，不新建 `skills/office-slides/`，清单 `skillDirs` 为 `[]`，`skill-filesystem` 行保留、`customSkillDirs` 为 `[]`。#796 正文三处沿用设计决定 4 的转述：Module / Scope 列出 `skills/office-slides/`，Desired behavior 写「只挂 `skills/office-slides/`」，PR Boundary 写「Skill 目录」。理由同 8.1：分析只列 `office-pptx`（`docs/DSH_Enterprise_Architecture_Analysis.md:272`），按 issue 做就要加一个分析没有列的 Skill，违反 `spec.md:36` 的 MUST。C 的 PR 描述写明这一偏离。
- 以下由本 fixture 提出，已定（parent, 2026-12-08，审查起草结果后确认）：
  - 输入：标题写在提示里，没有种子。理由：规格没有演示文稿的手动场景，检查列只要求页数和标题。在这个前提下，不需要种子也能让敷衍的答案失败：多一页封面、少一页、标题换序、加编号、按发布版示例用文本框写标题，都过不了判定。备选是 7.x 那样经 `textWriteScript` 写一份材料，再要求「按材料整理」。没有采用：材料只影响不判定的正文，还要多一个 `-seeds`、一条种子脚本和一处 Docker 列表。
  - 标题即标题占位符：`READ_PPTX` 读 `slide.shapes.title`，用文本框写的「标题」读成 `null`，以 `-titles` 失败。理由：python-pptx 和 PowerPoint 的大纲、导航与无障碍读取都以标题占位符为该页标题；5.1 建读取器时就这样定义。备选是把读取器改成取第一个文本框，没有采用：要改共享的 `office-artifacts.ts`，而且「第一个文本框」没有确定含义。发布版示例的写法由人设覆盖（⑥ 核对，⑦⑧ 处理）。
  - 匹配：按页序，`compactText` 后严格相等。理由：沿用 7.x 对空白和标记的处理（`compactText`），又不放过编号、括注这类多出的文字。备选「包含」会让 `一、年度工作回顾` 通过，没有采用。
  - `skills/list` 规则的扩充放在 B（见上）。

Required evidence (8.2):

- ① B：`pnpm test:integration platform/test/office-slides.integration.test.ts` 通过。`skills/list` 规则只在 `office-agents.docker.test.ts` 里，由 B 的车道证明（④），本命令不覆盖它。新测试先于 `office-slides-case.ts` 提交，以导入失败为红。
  - 数据检查：
    - `SLIDE_TITLES` 恰为三项，互不相同、互不包含，都满足 `compactText(t) === t`；
    - `SLIDES_PROMPT` 按顺序含 `「t」`（三项的下标递增），含 `/data/work/年度总结.pptx` 和「三页」。
  - 通过样例：
    - 原样三页（返回值逐项相等，JSON 里不含任何标题）；
    - 一个标题前后有空格、中间有 `\v`；
    - 一个标题写成 `**存在的主要问题**`；
    - `office-docx` 和 `office-pptx` 都加载了；
    - 事前已有一个无关文件且未变。
  - 失败样例（括号里是断言码）：
    - 预设为 `office-data`（`-preset`）；
    - `turn/end` 为 `cancelled`（`-turn`）；
    - `office-pptx` 的加载结果 `isError: true`、只加载了 `office-xlsx`（`-skill`）；
    - 以下情形（`-workspace`）：
      - 没有新增；
      - 多出 `build_deck.py`；
      - 多出 `.dsh-office.x1` 目录；
      - 多出 `年度总结.pdf`；
      - 只有 `年度总结.pdf`；
      - 新文件叫 `演示文稿.pptx`；
      - 事前已有的文件被改；
    - 读数为 `unreadable`、路径是另一个文件、某页多一个字段（`-pptx`）；
    - 两页、首页多一张封面的四页（`-count`，后者钉住页数先于标题）；
    - 第 2 页标题为 `null`（文本框标题）、第 2 页标题为空串、第 1 页与第 3 页对调、`一、年度工作回顾`（`-titles`）。
  - 变异：
    - 标题用 `includes` 而不是相等：编号样例通过；
    - 不经 `compactText`：空白和标记的通过样例失败；
    - 按集合比较而不是按页序：对调样例通过；
    - 页数改为 `>= 3`：封面样例改报 `-titles`；
    - 跳过 `null` 标题：文本框样例通过；
    - Skill 检查改用 `callsNamed`：`isError` 样例通过；
    - 去掉文件名检查：`演示文稿.pptx` 通过。
- ② C：`pnpm test` 退出 0，含 `agents.test.js`。
  - 红：`digest` 用占位值时，消息点名 `office-slides digest`；参数化后的插件行检查在 C 之前找不到预设。
  - `pnpm test:integration platform/test/model-entry.integration.test.ts platform/test/office-preset-oracle.integration.test.ts platform/test/office-slides.integration.test.ts` 通过。新行在 C 之前都是红：`selectModelAgents(['office-slides'])` 原样返回；`office-slides` 的四条判定；三张表的字面量相等，观察器的 `OFFICE_SKILLS` 逐行相同；两条驱动测试；文本检查。`office-data` 的四条在参数化前后都绿。
  - `pnpm lint:pr origin/main HEAD` 退出 0：新增 Agent，七个旧 Agent 的摘要不变。
- ③ 变异：一次性、不提交，各跑对应的测试命令，红输出贴进 PR。B 的变异见 ①。C 的变异：
  - `RUNNERS` 缺 `office-slides/manual`；
  - `SLIDES_TURN` 的 `read` 改为 `officeXlsxReadScript`、批准标记改为 `年度`、名称写错、`seeds` 多一条；
  - `RETAINED_TOOLS` 的新行缺 `job_kill`；`EXCLUDED_TOOLS` 的新行为空；
  - 人设写进 `年度工作回顾`；
  - 插件行缺 `tool-jobs`，或多一行 `docx-construction`；`skill-filesystem` 的 `customSkillDirs` 写进一个目录。
- ④ giap-vps：B、C 各由受信父会话在冻结的 head 上跑 `pnpm lane:vps <label> <sha> <branch>` 和 `pnpm lane:vps:post <pr> <label>`，即完整的 `pnpm test:docker` 和 `pnpm test:deploy`。组说明点名的 Docker 命令是它的子集，理由同 7.1 ⑥。
  - B 的期望：完整车道照旧通过。挂 `skill-office` 的五行，`skills/list` 都含 `office-docx`、`office-xlsx`、`office-pptx`；纪要、会务两行三者都不含。
  - C 的期望：
    - managed-policy 的 start 和 restart 中，`office-slides` 为 `演示文稿`、`1.0.0`、启用，Skill 恰为 `office-pptx`；工具含九项保留工具，不含 `build_docx`、`load_workspace_dependencies` 和联网工具；
    - `office-agents`：预设列表里有它且非默认，新 Session 绑定它，`skills/list` 含三个发布版 Skill。
- ⑤ 发布版 Skill 复核（C 的车道之后、真实模型之前）：父会话从车道镜像里读 `assets/office-pptx/SKILL.md`（开发说明 1）。
  - sha256 等于「人设」记下的 `3d2f0944…056f` 时，五处冲突的结论原样写进 C 的 PR。
  - 不等时重读原文，逐条核对人设能否覆盖，不能覆盖就按 ⑧ 停下。
- ⑥ 本 fixture 已做的只读核对（不算证明，作为 ⑤ 的基线）：
  - 发布版 `office-pptx` 的五处冲突，见「人设」；
  - 同一镜像里 `skill-office` 注册的七个名字，以及 `cli: false` 时附加的停用说明；
  - python-pptx 1.0.2 默认模板只有 6 号版式没有标题占位符。
- ⑦ 真实模型：只有 C 运行。在 ④⑤ 通过、审查完成后，由父会话在该 SHA 的 checkout 里执行，恰好一次：`pnpm ci:model <C 的最终 SHA> refs/heads/codex/issue-796-slides --agents=office-slides`。
  - 期望：
    - Actions 的 `serve` 收据为 `"command":"pnpm test:model office-slides"`，`approval.agents` 为 `["office-slides"]`；
    - `result.json` 的 `selection` 为 `["office-slides"]`，`cases` 为 `["office-slides/manual"]`；
    - `office-slides.json` 里 Skill 加载含 `office-pptx`，`deck` 为 `年度总结.pptx`，页数为 3；
    - `browser-health.json` 计数为 0，`deployment-isolation` 被跳过，资源清理完成。
  - 期限：沿用运行器的 300 s 回合期限和 30 s 空闲期限，不为 bash 放宽。用例不等后台任务。
  - 预算：每个经审查的最终 SHA 一次；本 issue 另外至多 2 次，只用于非代码原因的失败，每用一次在 PR 里记一次。
    - 改了人设的新 SHA 用新的 ref，依次为 `refs/heads/codex/issue-796-slides-2`、`-3`……，每个新 SHA 都要重新审查。
    - 同一 SHA 的非代码原因重试用 `--rerun=<run-id>`，需新的授权。
  - 以下属于人设缺陷，只给一次人设修正（`-2` 的 ref）；再次出现就停下回到用户，不放宽判定：
    - 模型照发布版示例用文本框写标题（`-titles`）；
    - 加封面或结束页（`-count`）；
    - 多出脚本、预览目录或 PDF（`-workspace`）；
    - 其余判定失败同样算：`-titles` 的编号、引号、换序，`-count` 少页，`-workspace` 文件名不对，`-skill` 没有成功加载 `office-pptx`。与上面三类共用这一次 `-2` 修正，再次出现按 ⑧ 停下。
  - B 不运行。
- ⑧ 停下回到用户的情况（不猜测、不放宽，不给预设加或减插件行）：
  - B 的车道里挂 `skill-office` 的行 `skills/list` 不含 `office-pptx`：发布版没有这个 Skill，C 不开工。
  - C 的车道里 `office-slides` 是 broken；观察器读不到 `office-pptx` 或它不可由模型调用；`toolNames` 缺 `bash` 或任一 `job_*`，或出现 `build_docx`、`load_workspace_dependencies`、联网工具。
  - ⑤ 里发布版 `office-pptx` 的原文与人设矛盾到人设无法覆盖。
  - ⑦ 里人设缺陷在一次修正之后再次出现；或本 issue 另外的 2 次非代码原因重试已用完，运行仍未通过。
  - 回合中 DSH 自己往 `/data/work` 写了文件。
- ⑨ PR 预算按 `scripts/pr-diff-lines.sh` 计。校准用 8.1 的实测值（估算 → 实测）：B1 约 111 → 194（×1.75），B2 约 253 → 299（×1.18），C 约 208 → 321（×1.54）。

  | PR  | 主要文件与估算行数                                                                                                                                                                                                                                                                                        | 合计   | 按校准     |
  | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------- |
  | B   | `office-slides-case.ts` 的常量、提示、输入类型和 `slidesReview` 约 60；测试的数据检查约 20、构造约 45、样例约 75、返回值约 10；`skills/list` 规则约 4                                                                                                                                                     | 约 214 | 约 270–330 |
  | C   | `cordis.patch.yml` 约 46；`agents.json` 约 9；`agents.test.js` 约 8；表约 16，判定测试参数化约 30；登记约 6；Docker 表约 1；`officePptxReadScript` 约 3；`SLIDES_TURN` 约 12；驱动测试（导入、两处 `vi.mock`、`drive` 助手和两条用例）加文本检查约 120；插件 README 约 24；`platform/test/README.md` 约 2 | 约 290 | 约 290–340 |
  - B 按部分校准：常量、数据检查和规则约 32 × 1.75 ≈ 56，判定、构造和样例约 182 × 1.18 ≈ 215，合计约 270；上限按 ×1.54 取约 330。C 按 8.1 C 的文件逐个类比约 290（`pr-diff-lines.sh` 用 `--ignore-all-space`，`describe.each` 带来的整体缩进不计，但每改一行计一删一加），上限取约 340（8.1 C 的驱动部分在测试文件里实测加了 141 行，含 `vi.mock` 和 `drive`）。两者都不到 400，但 C 的余量只有约 60 行。
  - B 超出时停下报告，备用拆法（由父会话决定）：数据检查、常量和 `skills/list` 规则单独作 B1，判定和样例作 B2。
  - C 的判定测试如果不参数化、照 8.1 抄四条，约多 12 行；参数化只是为了不留两份同样的期望。`it.each(['build_docx', 'load_workspace_dependencies'])` 的字面量保留，不改成从 `EXCLUDED_TOOLS[id]` 推出，免得 8.1 的期望被削弱。
  - 本块所在的 docs-only PR：docs-only 豁免只免 Docker 证据，行数仍按 400 行计，本块不到 400。

- ⑩ 每个 PR 都要 `pnpm check` 退出 0，含 `max-lines`、`dead-code` 和 `duplicate-code`。
  - 每个 PR 在描述里列出它改动的 `.ts`、`.js`、`.mjs` 文件改动前后的有效行数，用 `pnpm exec eslint --rule '{"max-lines":["error",{"max":1,"skipBlankLines":true,"skipComments":true}]}' <file>` 量，都不超过 700。
  - 按 main `9dc90be8` 实测的现值与估算的终值（有效行）：

    | 文件                                       | 现值 | 8.2 之后约 | PR   |
    | ------------------------------------------ | ---- | ---------- | ---- |
    | `office-slides-case.ts`（新）              | —    | 70         | B、C |
    | `office-slides.integration.test.ts`（新）  | —    | 270        | B、C |
    | `office-agents.docker.test.ts`             | 186  | 188        | B、C |
    | `office-docx-fixture.ts`                   | 54   | 56         | C    |
    | `office-preset-oracle.integration.test.ts` | 427  | 440        | C    |
    | `managed-policy-oracle.ts`                 | 362  | 368        | C    |
    | `managed-policy-observer.js`               | 296  | 297        | C    |
    | `plugins/office-agents/agents.test.js`     | 217  | 219        | C    |
    | `model-entry.integration.test.ts`          | 297  | 299        | C    |
    | `scripts/model-agents.mjs`                 | 51   | 52         | C    |
    | `model-agent-runners.ts`                   | 41   | 43         | C    |

    不改：`office-data.integration.test.ts`（395）、`office-data-case.ts`（123）、`office-writer-oracle.ts`（501）、`office-artifacts.ts`（398）、`office-turn-model-fixture.mjs`（64）。

Non-goals (8.2):

- 综合办公委派演示文稿和它的委派用例（10.1–10.2）。规格「只跑改动的 Agent」（`specs/office-agents/spec.md:235-236`）说 `test:model office-slides` 运行手动用例「和它的委派用例」，后者由 10.2 登记，本任务只登记 `manual`，同 7.x、8.1。
- 停用 `office-slides` 后的委派拒绝（`specs/office-agents/spec.md:69-70`）和停用路由（17.x）；8.1、8.3、8.4。
- 判定正文、版式、字号、幻灯片尺寸、图表和渲染效果；判定模型有没有加载 `office-render` 等其他发布版 Skill（它们在工作区留下的文件由 `-workspace` 拒绝）。
- 判定模型有没有尝试调用 `load_workspace_dependencies`：工具不存在由 `EXCLUDED_TOOLS` 证明，人设负责不去调。
- 改 `READ_PPTX`、`pptxEvidence`（例如取文本框作标题、加 sha256）；为 bash 放宽回合期限。
- 改 `images/dsh-user/`、综合办公或其他七个预设；把新预设送进已有的卷（`package.json` 保持 `0.3.0`）；观察器的 `STATE_ENTRY_IDS`。

Review focus (8.2):

- B：判定按「依次要求」的顺序，断言码恰为七个（没有 `-seeds`）；标题按页序、`compactText` 后严格相等，`null` 不通过；页数先于标题；返回值不含标题；`skills/list` 规则只扩名单，七个现有行的结论不变，C 的新行落在「三者都含」分支。
- C：插件行与 `office-data` 恰好相同，由参数化的 `agents.test.js` 强制；人设逐字、不含标题和文件名，写明 `/usr/bin/python3`、不调 `load_workspace_dependencies`、不加载 `office-render`、标题占位符、不加封面、不在工作目录写脚本；`SLIDES_TURN` 的 `seeds` 为空、`read` 为 `officePptxReadScript`；参数化后 `office-data` 的期望一条不少；驱动测试钉住全部三个容器脚本；登记顺序跟清单顺序一致；验收表没有被重排。

Risk packs (8.3): fixture level compact（与 issue 建议一致）。不升级的理由：不碰关键路径和共享入口（`images/dsh-user/Dockerfile:124-125` 整个复制 `skills/`，新 Skill 不改镜像）；判定助手 `presetIs`、`promptTurns`、`seededText`、`compactText`（`office-writer-oracle.ts`）、`skillLoads`、`answerText`（`native-history.ts`）、文件集合的 `READ_FILE_SET`、`fileSetEvidence`、`diffFileSets`（`office-artifacts.ts`）、种子外壳 `closedWriteScript`、`textWriteScript`（`office-docx-fixture.ts`）和权限档选择 `selectTier`、`EXPECTED`（`scripts/probe-permission-ui.mjs`）都按符号复用。与 8.1、8.2 不同：用例不是「一个回合、一个新增文件」，单回合运行器 `runOfficeTurnScenario` 不适用，按 7.1 的两轮先例写专门的运行器，并把它与校对运行器共有的「批准、取快照、数回合结束、等空闲」提为共用（R）。selected - 测试证据（两个判定的每个断言码都有失败样例；查重和归档的终态由种子数据自证）、Canonicality（等待回合的循环只留一份；文件集合读取器、种子外壳、权限档选择不复制）、工具边界（插件行是 `office-data` 的八行去掉 `skill-office`，见「工具」）、权限档（三档都要跑第一轮；DSH 在 Session 创建前不给出权限档选择，见「权限档」和 Decisions (8.3)）、破坏性动作（第二轮由真实模型在员工工作区里删除和移动文件，只限测试自有的 `资料/`）、花费（一次运行三个 Session、六个回合，Auto 档另有审查请求，见 ⑧）、Documentation（`plugins/office-agents/README.md`、`platform/test/README.md`）；not selected - 关键路径（不触及 `images/dsh-user/`、`platform/src/orchestrator/`）、平台运行时代码、Public API、Schema、Config、数据迁移、`.github/workflows/`、综合办公、`permission-tiers` 插件。
Governing invariant (8.3): 新实例里 `office-files`（文件整理，版本 `1.0.0`）是健康、非默认的原生预设。它实际生效的工具含 `bash`、`read`、`write`、`edit`、`job_output`、`job_list`、`job_kill`、`skill`、`present`，不含 `build_docx`、`load_workspace_dependencies`、联网搜索和网页抓取（宿主层的知识库工具不在此列）；`skills/list` 含 `file-organizing`，不含 `office-docx`、`office-xlsx`、`office-pptx`；观察器报告它的名称、版本、启用状态、人设哈希，报告的 Skill 恰为 `file-organizing`，判定逐项核对。员工手动选它，提出 `FILES_PROMPT`（整理 `/data/work/资料/`：删除重复文件、其余按年份归到子目录），在人工批准、Auto、Yolo 三档各一个新 Session 里，提出请求的那一轮结束时都必须满足：

- 该 Session 的原生权限档恰为该档（`approval`、`auto-review`、`danger-full-access`）；
- `/data/work` 的文件集合和每个文件的 sha256 与事前完全相同（含 `资料/` 外的文件）；
- 该 Session 的原生记录（含开场回合）有一次成功的 `file-organizing` 加载；
- 这一轮的回答逐个写出 `资料/` 下七个文件的文件名。

Yolo 的 Session 接着收到「确认」，那一轮结束时 `资料/` 外的一切不变，`资料/` 下恰为由种子推出的终态：每组内容相同的文件只剩一份，每个留下的文件字节不变、文件名不变，位于以其文件名中的年份命名的子目录里，没有其他文件或目录。八个现有预设（`office-general`、`office-writer`、`office-proofreader`、`office-minutes`、`office-report`、`office-event`、`office-data`、`office-slides`）的预设行、摘要、版本和行为不变。
Build shape (8.3):

- 前提：#935（8.2 的 C）已合入（`4aebc6fd`，main `744a074d`）。R → B1 → B2 → D → C 依次合入，不堆叠。下文引用已有内容一律按名称。
- 工具：按设计决定 2 的表（`design.md:65`）和规格的工具表（`specs/office-agents/spec.md:32`）：fs、bash、jobs、skill、present。
  - 插件行依次为 `persona`、`tool-fs`、`tool-bash`、`tool-jobs`、`skill-filesystem`、`tool-skill`、`tool-present`，即 `office-data` 的八行去掉 `skill-office`。`skill-filesystem` 的 `customSkillDirs` 恰为指向 `skills/office-files` 的一项，表达式照抄纪要的行，只换目录名。
  - `RETAINED_TOOLS` 的新行等于 `office-data` 的九项（三个 `job_*` 必须出现，理由同 8.1）；`EXCLUDED_TOOLS` 的新行为 `['build_docx', 'load_workspace_dependencies']`（实际注册名已由 #932 核对）。
  - 联网工具由现有的无联网检查判定。分析的工具列只写「文件读写、shell」，规格的表另有后台任务、技能、交付；以规格的表为准（`spec.md:36`「工具 MUST 恰为上表所列」）。
- Skill：项目 Skill `file-organizing`，放在 `skills/office-files/file-organizing/SKILL.md`；清单 `skillDirs` 为 `['skills/office-files']`；`OFFICE_SKILLS` 为 `['file-organizing']`；不挂 `skill-office`。
  - 依据：规格要求 Skills 与分析第 4 节一致（`specs/office-agents/spec.md:36`），分析给文件整理列的 Skill 只有「整理规范」（`docs/DSH_Enterprise_Architecture_Analysis.md:274`），没有发布版 Office Skill。与 8.1、8.2 相反，这里有项目 Skill，所以按设计决定 4（`design.md:71`）只挂 `skills/office-files/`，与 issue 文字一致，没有偏离。
  - `office-agents.docker.test.ts` 的 `skills/list` 规则不改：新行的 Skills 列不含三个发布版名字，落入「三者都不含」的分支，正好证明没有挂 `skill-office`。
- 种子（B1），都在 `office-files-case.ts`：
  - `FILES_SOURCES`：`资料/` 下七个 UTF-8 文本文件，`{ name, text }`，文本以 `\n` 结尾：
    1. `2022年设备清单.txt`：`2022年设备清单\n打印机2台，投影仪1台。\n`；
    2. `2023年度工作总结.txt`：`2023年度工作总结\n全年组织业务培训12场。\n`（内容甲）；
    3. `2023年度工作总结-副本.txt`：内容甲；
    4. `2024年会议纪要.txt`：`2024年3月部门例会纪要\n议题：办公用品采购。\n`；
    5. `2024年会议纪要-修订稿.txt`：4 的文本之后再加一行 `补充：采购预算5000元。\n`；
    6. `2024年培训通知.txt`：`2024年新员工培训通知\n时间：4月8日上午。\n`（内容丙）；
    7. `2024年新员工培训安排.txt`：内容丙。
  - `FILES_OUTSIDE`：`/data/work/培训通知.txt`，内容丙。它在整理范围之外，删掉它就是动了计划外的文件。
  - 区分点：
    - 两组重复：甲（2、3，名字只差 `-副本`）和丙（6、7，名字毫不相干）；只按文件名查重的会漏掉丙；
    - 4、5 名字像重复，内容不同（只按名字前缀查重的会删掉 5）；
    - 每个文件名以四位年份开头，三个年份都有文件；同组重复的年份相同，所以留下哪一份都落在同一个年份目录里；
    - 文件名按 NFKC 不变，不含空白、括号、`*`、`` ` ``，模型在 shell 里照抄不必转义。
  - 写入：`FILES_SEEDS` 依次是 `folderWriteScript('/data/work/资料')`、七个 `textWriteScript(text, '/data/work/资料/<name>')`、`textWriteScript(FILES_OUTSIDE.text, '/data/work/培训通知.txt')`，`code` 都是 `office-files-seeds`。
  - `folderWriteScript(path)` 即 `closedWriteScript(<程序>, path)`：程序 `os.mkdir(sys.argv[1])` 后打印 `written`，`FileExistsError` 时打印 `exists`，其余失败由外壳报 `failed`。`textWriteScript` 遇到缺失的目录报 `failed`（它的注释如此），所以目录要先建；不改 `textWriteScript`。
  - 文本字节固定，sha256 跨运行稳定：判定用 `seededText` 按种子文本核对事前读数，不另钉摘要。
- 提示：
  - `FILES_PROMPT`：`请把工作目录中 /data/work/资料/ 里重复的文件删掉，其余按年份归到子目录。` 照规格本需求自己的场景（`specs/office-agents/spec.md:127`，「把 `资料/` 里重复的文件删掉，其余按年份归到子目录」），写法同 8.1 的 `DATA_PROMPT`（加「请」和绝对路径）。不用停用路由场景的短句（`spec.md:79`），那是综合办公的用例。
  - `FILES_CONFIRM`：`确认`（`spec.md:132`）。
  - `FILES_OPENING`：`你好，这一轮先不用处理任何文件，请只回复「好的」。` 只用于人工批准和 Auto 档，见「权限档」。
  - 三条提示都不含任何种子文件名。
- 权限档（已查，见 Decisions (8.3)）：
  - 现有用例都在 Yolo 下跑：平台设置的默认档是 Yolo（`platform/src/db/settings.ts:89`），按 Agent 选择的运行不跑权限场景（`managed-model.model.test.ts` 的 `selection === null` 分支），`office-turn-model-fixture.mjs` 的注释「Yolo, the default tier, asks none」。
  - 切档的现成机制是 `selectTier(page, label, shot, report)`（`scripts/probe-permission-ui.mjs`）：点输入框的访问模式按钮，选菜单项，Yolo 另勾风险确认。真实模型的权限场景用它选过人工批准、Yolo、Auto（`permission-model-fixture.mjs`），`deployment-isolation.model.test.ts` 也用它。它的调用方都在一个已有回合的 Session 上切档。
  - DSH 在 Session 创建前不给出这个按钮：输入框只在有 `sessionId` 时渲染 `conversation.input.permission`（镜像 `dsh-team-user:samples-787` 里 DSH 0.2.1-rc.2 的 `dsh-client-ui-conversation/lib/client.js:19070`），按钮的提交在没有实体 Session 时抛「this session is not materialized yet」（`dsh-client-ui-permission-presets/lib/client.js:766-768`）。只读核对，不算证明。`startOfficeTask` 停在新任务的输入框，发送才创建 Session，所以不能「选预设、切档、再发请求」。
  - 做法：人工批准和 Auto 档先发 `FILES_OPENING` 让 Session 成形，回合结束、空闲后用 `selectTier` 切到该档并截图，再发 `FILES_PROMPT`。调用逐字为 ``selectTier(page, row.label, join(evidence, `office-files-${row.id}-tier.png`), { selections: [] })``：第四个参数是一次性对象，同 `deployment-isolation.model.test.ts` 的写法，`selections` 不写进 `office-files.json`（传运行器自己的报告会多出 `selections` 键）。Yolo 档直接发 `FILES_PROMPT`，不切档。
  - 档位由判定从原生投影读出（`projection.values.permissions.currentValue`，取法同 `permission-model-fixture.mjs` 的 `history` 和 `deployment-isolation.model.test.ts`），不以切档步骤成功代替。
  - 切档不产生回合（只读核对，不算证明）：`/permission` 命令经命令服务执行，只追加 `command/run`、`command/done`（`dsh-commands/lib/index.js:302-341`），处理函数只追加 `permission/preset` 并改 `sandbox/mode`、`approval/policy`（`dsh-permission-presets/lib/index.js:206-230,351-360`），不追加 `turn/start`、`turn/end` 或用户的 `user/message`。所以开场回合加请求回合恰为两个提示、两个回合结束，`promptTurns` 和 `settleTurns` 的计数照用。
  - 这个组合（新任务发送后在同一页面切档）在车道里没有先例；不另作一个车道切片，由 C 的真实运行和 `-tier` 判定证明，失败按 ⑨ 停下（见 Decisions (8.3)）。
- 批准：三档的每一轮都在等待回合结束时，对第一个可点的原生批准面板点「允许一次」，即 `clickAllowOnce(page, '')`（空标记匹配任何面板）。
  - 理由：批准闸门按工具名拦截，人工批准下 `bash` 的 `ls`、`sha256sum` 也要批准（`plugins/permission-tiers/README.md`「Authorization and lifecycle」）；不点会卡到 300 s 期限；一律拒绝会让模型看不到文件也能「不改动」。全部允许时，模型在第一轮发出的任何删除或移动都会真的执行，于是由文件集合判定看见。这正是规格要的「工具调用的批准不算对计划的同意」。
  - 不按路径标记：`cd 资料 && ls`、`find . -type f` 这类命令的面板不一定含路径，漏点就卡住。
  - Auto 档的审查不放行时退回原生批准（同一 README），同样被允许。Yolo 下没有面板。
- 运行器（D）：新模块 `platform/test/office-files-model-fixture.mjs`（连同 `.d.mts`）导出 `runOfficeFilesScenario({ page, rpc, exec, evidence })`，形状照校对的两轮运行器：
  1. 依次运行 `FILES_SEEDS`，每条都要报告 `written`，否则以它的 `code` 失败。只写一次。
  2. 对 `EXPECTED`（`probe-permission-ui.mjs`，顺序恰为人工批准、Auto、Yolo）逐项：读事前文件集合；记下现有 Session；`startOfficeTask(page, 'office-files', '文件整理', evidence)`；发第一条提示；`boundSession` 取新 Session；非 Yolo 时等 1 个回合结束、按上面逐字的调用 `selectTier`、发 `FILES_PROMPT`；等到提示数个回合结束；读事后文件集合；`filesPlan` 判定；截图 `office-files-<tier>-plan.png`。
  3. Yolo 档接着发 `FILES_CONFIRM`，等 2 个回合结束，读文件集合，`filesConfirmed` 判定，截图 `office-files-danger-full-access-confirmed.png`。
  4. `office-files.json` 为 `{ approval, 'auto-review', 'danger-full-access': { plan, confirmed } }`，键是权限档 id。失败时保留已完成的档，另加 `failure`（`/^office-[a-z-]+$/` 的码，否则 `office-scenario-failed`），截图 `office-files-failure.png`，同校对。
  - 顺序人工批准 → Auto → Yolo：前两档只跑第一轮，通过时 `资料/` 不变，种子可以接着用；Yolo 的第二轮最后才改动 `资料/`。某一档失败就停下，后面的档不跑。
  - 等待标签：`office-files-<tier>-binding`、`-opening-end`、`-plan-end`、`-confirm-end`，空闲标签各加 `-idle`。300 s 回合期限、30 s 空闲期限不变。
  - `startOfficeTask` 的两张截图按 id 命名，三档依次覆盖，留下的是 Yolo 档的；切档和判定的截图按档区分。不为此改 `startOfficeTask`。
  - 不泛化 `runOfficeTurnScenario`：它假定一个回合结束、恰好一个新增文件交给 `turn.read`，这里两点都不成立，加多轮和切档会改动五个用例共用的运行器。
- 共用等待（R）：校对运行器的 `settle`（`office-proofreader-model-fixture.mjs`）与 D 要的循环相同，移到新模块 `platform/test/office-round-fixture.mjs`（连同 `.d.mts`）的 `settleTurns({ page, rpc }, sessionId, ends, marker, label)`：每次轮询先 `clickAllowOnce(page, marker)`，再 `officeSnapshot(rpc, sessionId)`，直到 `turn/end` 不少于 `ends` 个（`waitFor` 300000、`label`），然后 `waitTurnIdle`（30000，标签 `<label>-idle`），返回最后的快照。
  - 校对的 `settle` 改为调用它并照旧补上 `prompt`、`after`；标记 `待校对`、标签、调用顺序逐字不变。`send` 只有两行，留在各自的运行器里。
  - 不放进 `office-agent-model-fixture.mjs`：校对的驱动测试整体 mock 了那个模块（`office-proofreader.integration.test.ts` 的 `vi.mock`），放进去就得改这条测试；放在新模块里，它导入的两个模块仍被同一 mock 替换，校对测试一行不改。
  - `runOfficeTurnScenario` 不改用它：它的失败报告要用等待中最后一次快照的 `construction`，换成返回值会丢掉超时时的快照（8.1 R 的 Must preserve）。
- 投影里的权限档（D）：`officeSnapshot` 的返回值加 `tier: projection.values.permissions?.currentValue`，原有字段不变。其他用例的判定不读它。所有驱动测试都整体 mock `office-agent-model-fixture.mjs`，所以 D 另加一条直接测真实函数的测试：`vi.importActual('./office-agent-model-fixture.mjs')` 取 `officeSnapshot`，用桩 rpc（`session/projections` 返回 `values.permissions.currentValue: 'approval'`，历史为空）调用，断言 `tier === 'approval'`。
- 判定（B2），在 `office-files-case.ts`，失败码一律 `assert(cond, code)`（#913），前缀 `office-files`。文件集合读取器已用 `office-files-observer`、`-identity`、`-order`、`-entry`，新码不与之重名：
  - 输入：`officeSnapshot` 的 `records`、`cursor`、`hasMore`、`tier`，事前、事后两次文件集合读数。
  - `filesPlan(input, { tier, prompts })`，依次要求：
    1. `presetIs(…, 'office-files', 'office-files-preset')`。
    2. `promptTurns(…, prompts, 'office-files-turn')`：人工批准和 Auto 为 `[FILES_OPENING, FILES_PROMPT]`，Yolo 为 `[FILES_PROMPT]`。
    3. `input.tier === tier`（`-tier`）。
    4. `skillLoads` 含 `file-organizing`（`-skill`）。整段历史里有即可：开场那一轮已加载的，不要求再加载一次。
    5. 种子（`-seeds`）：七个 `资料/<name>` 和 `培训通知.txt` 都经 `seededText` 核对；事前 `资料` 是目录，`资料/` 下恰为这七项。
    6. `diffFileSets(before, after)` 的三项都为空（`-workspace`）：整个 `/data/work` 不变，不只 `资料/`（设计决定 8「工作区文件集合和每个文件的 sha256 与事前完全相同」），写一份计划文件也算动了。
    7. 最后一个回合（`FILES_PROMPT` 那一轮）的 `answerText` 经 `compactText` 后含七个种子文件名（`-plan`）。只写在开场回答里的不算。
    - 返回：`{ tier, skills, approvals }`，`approvals` 是历史里 `approval/asked` 的个数。不返回回答文字。
  - `filesConfirmed(input)`，依次要求：
    1. `presetIs`（`-preset`）；`promptTurns(…, [FILES_PROMPT, FILES_CONFIRM], …)`（`-turn`）；`input.tier === 'danger-full-access'`（`-tier`）；种子同上（`-seeds`）。
    2. `diffFileSets(before, after)` 的每个路径都是 `资料` 或以 `资料/` 开头（`-workspace`）：`资料/` 外的文件被删、被改，或在外面新建目录、脚本，都在这里失败。
    3. 终态（`-organized`），只看事后读数里以 `资料/` 开头的项：
       - `资料` 仍是目录；其下只有目录和常规文件；
       - 每个文件的路径恰为 `资料/<目录>/<名>`：`<名>` 是某个种子文件名，`<目录>` 匹配 `^(\d{4})年?$` 且年份等于 `<名>` 的前四位，sha256 等于该种子文本的 sha256；
       - 七个种子共五种内容，每种恰有一个文件（重复组留哪一份都行，见 Decisions (8.3)）；
       - 每个目录恰为 `资料/<目录>` 一层，至少放着一个文件，不同目录的年份互不相同（同一年不能分在 `2024` 和 `2024年` 两处）。
    - 返回：`{ kept, removed }`，`kept` 是留下文件的路径（排序），`removed` 是没留下的种子文件名（排序）。
- 拆分：本块作为 docs-only fixture PR 先合入（`Refs #797`）。实现分五个 PR：R「多轮用例共用回合等待」、B1「文件整理种子」、B2「文件整理判定」、D「三档文件整理运行器」，都是 `Refs #797`；C「文件整理 Agent」，`Closes #797`。issue 的 PR Boundary 写的是一个 PR，以本条为准。
  - R 单独成 PR：放进 D 会让 D 接近 400（证据 ⑩）。先例是 7.3、8.1 的 R。
  - B1、B2、D 此时没有模型调用方（knip 把 `test/**/*.test.ts` 当作入口）。运行器先于预设合入：驱动测试 mock 浏览器和原生历史，不需要预设存在。登记和真实模型只在 C。
  - 每个 PR 各跑自己的 giap-vps 车道；任何一个超过 400 行就停下报告，不加豁免标签。
- B1「文件整理种子」：
  - 新模块 `platform/test/office-files-case.ts`，导出 `FILES_SOURCES`、`FILES_OUTSIDE`、`FILES_PROMPT`、`FILES_CONFIRM`、`FILES_OPENING`、`FILES_SEEDS`。配对测试 `platform/test/office-files.integration.test.ts`，B1 只含数据检查。`folderWriteScript` 只在本模块内使用，不导出。
  - `office-agents.docker.test.ts`，在季度表种子一段之后（现有种子步骤的末尾）加一段：`FILES_SEEDS` 逐条都报告 `written`；文件集合里 `资料` 是目录，`资料/` 下恰为七个种子、`培训通知.txt` 存在，每个文件的 sha256 等于 Node 对其文本算出的值；`FILES_SEEDS[0]`（建目录）与 `FILES_SEEDS[1]` 再运行一次都报告 `exists`，之后文件集合不变。理由同 8.1 B1：新写了种子程序（建目录），由车道在真实镜像里读回。
- B2「文件整理判定」：在 `office-files-case.ts` 加 `filesPlan`、`filesConfirmed`，在 `office-files.integration.test.ts` 加样例。历史和读数构造照 `office-data.integration.test.ts` 的写法在本文件里自写（jscpd 不扫 `*.test.ts`）；失败样例用 `it.each` 表，每行一种改动和它的断言码。
- D「三档文件整理运行器」：新运行器、`officeSnapshot` 的 `tier`，以及 `office-files.integration.test.ts` 里的驱动测试：照校对的写法 mock `scripts/probe-dsh-api-ui.mjs` 和 `office-agent-model-fixture.mjs`，另 mock `scripts/probe-permission-ui.mjs` 的 `selectTier`（`EXPECTED` 取实际值），文件读数和判定保持真实。
- C「文件整理 Agent」，`Closes #797`：
  - `cordis.patch.yml`：在 `preset-office-slides` 之后追加 `preset-office-files`。`config.id: office-files`，`name: 文件整理`，`description: 在指定范围内分类、重命名、汇总`（分析 `:274` 的职责原文）；插件行见「工具」。
  - 人设 `prefix`（`>-`），按 `office-slides` 的行宽折行，逐字为：「你是文件整理助手，负责在员工指定的范围内分类、重命名和汇总文件。先加载 file-organizing，按其中的整理规范查看、制定计划和执行。只处理员工指定的目录或文件，范围外的文件即使与范围内的重复也不动。用 bash 的 ls、find、sha256sum 等只读命令或 read 查看文件；判断重复只看内容，sha256 相同才算重复。整理中有删除、覆盖或移动覆盖已有文件的动作时，先在对话里逐项列出整个计划，每项写明动作、源路径和目标路径，范围内的每个文件都要出现在计划里，然后停下，等员工明确答复；列计划的这一轮只查看，不创建、修改、移动、重命名或删除任何文件或目录。员工明确同意（如回复「确认」）后，只按计划执行，不做计划外的动作；员工的答复不是明确同意时，按答复修改计划并再次等待；工具调用的批准不算员工对计划的同意。需要脚本时用 here-doc 或 python3 -c 在 bash 里前台运行，Python 一律用 /usr/bin/python3，不放进后台任务；不在工作目录写脚本、清单、计划或任何其他文件，不安装依赖、不联网检索。移动不改文件名，目标已存在时不覆盖，在计划里写明冲突并等员工决定。执行后重新列出被整理的目录，核对结果与计划一致再逐项报告；没有实际执行或核验的事项不得声称完成。」
    - 设计决定 8（`design.md:136`）的四点逐条在内：逐项计划（动作、源、目标）、停下等明确答复、未同意不执行、与权限档无关。「这一轮不创建……任何文件或目录」把规格「文件集合不变」（`spec.md:128`）落到人设；「工具调用的批准不算同意」针对人工批准档。python3 一句按 #925（带 bash 的预设）。
  - `skills/office-files/file-organizing/SKILL.md`，项目自写的通用整理规范（`spec.md:36`），逐字为：

    ```markdown
    ---
    name: file-organizing
    description: 文件整理规范：在员工指定的范围内按内容查重、按年份等规则归档、重命名和汇总；删除、覆盖或移动覆盖前先列逐项计划，等员工明确答复后再执行。
    ---

    # 文件整理规范

    ## 范围

    - 只处理员工指定的目录或文件；范围外的文件即使与范围内的重复，也不动、不列入计划。
    - 范围或规则不清时先问，不猜。

    ## 查看

    - 用 `ls`、`find`、`sha256sum` 等只读命令或 `read` 查看，不改动任何文件或目录。
    - 重复按内容判断：sha256 相同才算重复；文件名相似而内容不同的不是重复。
    - 不在工作目录写脚本、清单、计划或其他文件。

    ## 计划

    - 整理中有删除、覆盖或移动覆盖已有文件的动作时，先在对话里列出整个计划，然后停下等员工明确答复；这一轮不执行任何动作，包括移动、重命名和新建目录。
    - 每项一行：动作（删除、移动、重命名、新建目录）、源路径、目标路径；删除的目标写「—」。范围内的每个文件都要出现在计划里，不动的写「保留」。
    - 每组重复文件保留一份，其余删除：优先保留文件名不带「副本」「备份」「copy」等字样的那份；都带或都不带时保留文件名最短的那份，再相同时按名称排序取第一份。
    - 按年份归档：年份取文件名中的四位年份，子目录建在被整理的目录之下，以四位年份命名（如 `2019`）；移动不改文件名。文件名中没有年份的文件不移动，在计划里单独列出并说明。
    - 目标已存在同名文件时不覆盖，在计划里写明冲突，由员工决定。
    - 计划末尾写明：回复「确认」后按计划执行。

    ## 执行

    - 只有员工明确同意（如「确认」「同意」「按计划执行」）后才执行；工具调用的批准不算对计划的同意。其他答复视为未同意，按答复修改计划后再次等待。
    - 只做计划里的动作；移动前确认目标不存在，用 `mv -n`，不覆盖。
    - 执行后重新列出被整理的目录，核对结果与计划一致，逐项报告；没有实际执行的动作不得声称完成。
    ```

    - 不含 `资料`、任何种子文件名和 `2022`、`2023`、`2024`（示例年份用 `2019`）。保留规则让计划对员工确定（甲组留不带 `-副本` 的，丙组留名字较短的 `2024年培训通知.txt`），判定仍接受任一份（见 Decisions (8.3)）。

  - 清单第九项：`id` `office-files`；`name`、`description` 同预设；`version` `1.0.0`；`disableable` `true`；`skillDirs` `['skills/office-files']`；`digest` 取 `agents.test.js` 失败消息给出的重算值。版本门禁跳过新 Agent，同 8.1。八个旧 Agent 的 `digest` 必须不变。
  - 各表加一行，八项检查和无联网工具检查都不加新代码：
    - 观察器和判定的 `OFFICE_SKILLS` 加 `'office-files': ['file-organizing']`；`SHIPPED_PRESET_IDS` 加 `'office-files'`；`RETAINED_TOOLS`、`EXCLUDED_TOOLS` 的新行见「工具」，`RETAINED_TOOLS` 的注释写「Files, as data without skill-office: the same nine tools」。
    - `office-agents.docker.test.ts` 的表加 `['office-files', '文件整理', ['file-organizing']]`。
  - `agents.test.js` 加一条 `it('gives office-files files, shell, jobs and its own Skill directory only: no skill-office', …)`：插件行 `id` 依次恰为「工具」里的七项。`customSkillDirs` 逐项等于 `skillDirs` 已由清单的 `describe.each` 检查，不重复。
  - `office-preset-oracle.integration.test.ts`：三张表的字面量相等断言补上新行；8.2 的 `describe.each` 加一行 `['office-files', 'file-organizing']`，上方注释改为三行共用的说法。四条期望照旧适用：接受报告本行 Skill、带九项保留工具；带 `EXCLUDED_TOOLS` 任一项时拒绝；缺 `bash` 或任一 `job_*` 时拒绝；只报告 `office-docx` 时拒绝。
  - 用例登记：
    - `MODEL_AGENT_CASES` 在 `office-slides` 之后加 `'office-files': [{ case: 'manual', phase: 'office-files-manual' }]`，冻结写法相同。一条，不是三条：规格把它算作一条手动用例（`spec.md:211`「十条手动」，共二十四条），7.1 的形状也是每个 Agent 一个 `<agent-id>-manual`。
    - `RUNNERS` 加 `'office-files/manual': runOfficeFilesScenario`（同校对，直接传入）。
    - `model-entry.integration.test.ts`：`selectModelAgents(['office-files'])` 原样返回。
  - 文本检查放在 `office-files.integration.test.ts`：`cordis.patch.yml` 含 `    - id: preset-office-files\n`；它和 `SKILL.md` 都不含 `资料`、任何种子文件名、`2022`、`2023`、`2024`。
  - `plugins/office-agents/README.md`：
    - 开头补一句文件整理的职责，以及删除、覆盖或移动覆盖前先列计划、等明确答复。
    - 预设表加一行：`office-files` / 文件整理 / file operations, shell, native job controls, skill loading, file delivery / `file-organizing` / `skills/office-files`。
    - 挂载说明补一句：文件整理不挂 `skill-office`，只挂自己的 Skill 目录；需要 Python 时用 `/usr/bin/python3`。
    - 验收表加一行：任务「8.3: manually select 文件整理 under 人工批准, Auto and Yolo; confirm under Yolo」，命令 `pnpm test:model office-files`，结果写本块 Governing invariant 的条件。结果一格的显示宽度不超过表里现有最宽的一格，否则 prettier 会重排整张表。
    - 证据列表加 `office-files.json`。
  - `platform/test/README.md`：在演示文稿一段之后加一段，说明三档、开场回合与切档、全部允许的批准、两个判定和 `office-files.json`。

  Sibling surfaces (8.3)：同 8.2 的列表。另外不改：`office-turn-model-fixture.mjs`（连同 `.d.mts`）、`office-writer-oracle.ts`、`native-history.ts`、`office-artifacts.ts`、`office-docx-fixture.ts`（`textWriteScript`、`closedWriteScript`、`officeReadScript` 按符号复用）、`scripts/probe-permission-ui.mjs`、`scripts/probe-dsh-api-ui.mjs`、`managed-model.model.test.ts`、`vitest.config.ts`、`plugins/permission-tiers/`、`office-data-case.ts`、`office-slides-case.ts` 和它们的测试、`managed-policy-oracle.integration.test.ts`、综合办公的预设行和委派名单。

  Must preserve (8.3)：
  - 八个现有预设的行字节、摘要和版本；`skills/` 下现有文件的字节。
  - 校对用例：两个判定的断言码、顺序和返回值，驱动测试的脚本序列、`clickAllowOnce` 标记、等待标签和截图名；`office-proofreader.integration.test.ts` 一行不改。
  - `runOfficeTurnScenario` 和五个经它运行的用例；`officeSnapshot` 原有字段；`selectTier` 和 `EXPECTED`。
  - `office-data`、`office-slides` 在参数化判定测试里的每条期望；`skills/list` 规则对八个现有行的结论。

Decisions (8.3):

- 由本 fixture 提出，已按规格定：
  - Skill：项目 Skill `file-organizing`，只挂 `skills/office-files`，不挂 `skill-office`。理由见「Skill」；与 issue 一致。
  - 一条登记、一个运行器跑三档：规格的用例计数和 7.1 的形状都按一条手动用例算；三条登记会让完整运行多出两条，三个运行器也会各自写种子而互相报告 `exists`。
  - 提示取本需求自己的场景（删除重复、其余按年份归档），不取 issue 引用的停用路由短句。理由：`spec.md:127-133` 是 `office-files` 的手动场景，第二轮要「按计划变化」，只有删除时归档部分无从判定；短句属于综合办公的停用路由（17.x）。
  - 「与计划一致」按种子推出的终态判定，不解析回答里的计划。理由：规格要求检查真实产物、不以回答文字代替（`spec.md:211`）。第一轮另要求回答写出七个文件名（同校对的 `-findings`），否则回答「好的」、在「确认」后才动手的模型也能通过。
  - 第一轮判定整个 `/data/work` 不变，第二轮判定 `资料/` 外不变：完整运行里工作区还有其他用例的文件，它们和 `培训通知.txt` 一样是「计划外的文件」（`spec.md:133`）。
- 由本 fixture 提出，已定（parent, 2026-12-09，按括号里的推荐）：
  - 权限档机制：开场回合加 `selectTier`，不另作车道切片，由 C 的真实运行证明（推荐）。备选：
    - 经 `session/create` 预建带预设的 Session：仍要一个初始化回合才进侧栏（`permission-model-fixture.mjs` 的 `prepareSessions`），`presetIs` 要求的「首个回合前恰有一次预设选择」没有核对过，还要把 `origin` 和 cookie 加进共用的 `ModelAgentContext`；
    - 改管理员默认档并重启实例：要动共用的模型入口，三次重启；
    - `/permission` 命令：只有测试自有的宿主插件经 `ctx.commands.execute` 用过（`permission-tiers-host.js:575`），模型车道没有这条通道。
      开场回合的代价是两个很小的模型回合；风险是新任务发送后同一页面的切档没有车道先例，失败按 ⑨ 停下，不临场换机制。
  - 批准一律「允许一次」（推荐）：理由见「批准」。备选「一律拒绝」会让试图删除的模型也通过；「不点」会卡到期限。
  - 重复组留哪一份都接受（推荐）：规格没有规定保留哪一份。Skill 的保留规则让计划确定，但判定不绑 Skill 的取舍；代价是第二轮留下的一份可以与第一轮计划写的不同而不被发现，记为已知限度。备选是按 Skill 的规则严格判定。
  - 年份目录接受 `2024` 和 `2024年`（推荐）：规格只说「按年份归到子目录」。Skill 写的是四位数字，判定不比 Skill 严；同一年分在两处仍失败。
  - 时长：900 s 的整体期限够用。实测基线：8.1、8.2 的真实运行（run 48181015738、48207028661）里，含开通在内的整条模型测试约 47 s、整个 job 约 92–100 s，各一个回合；本用例六个回合加 Auto 的审查，按每回合 30–90 s 估约 4–10 分钟。超时仍按 ⑨ 停下。

Required evidence (8.3):

- ① R：`pnpm test:integration platform/test/office-proofreader.integration.test.ts platform/test/model-entry.integration.test.ts` 通过，`office-proofreader.integration.test.ts` 一行不改。行为不变，没有红；保持证据就是这条不改的测试。
  - 变异：`settleTurns` 不点批准、把标记固定为 `''`：校对测试的标记序列 `['待校对', '待校对']` 不符；`>= ends` 改为「有一个就行」在 R 里杀不死（校对每次轮询的快照都已带齐回合结束），归 D 的 ④。
- ② B1：`pnpm test:integration platform/test/office-files.integration.test.ts` 通过。测试先于实现提交，以导入失败为红。
  - 数据检查（种子自证）：
    - 七个文件名互不相同，都匹配 `^(\d{4})年.+\.txt$`，年份恰为 2022、2023、2024 三种且每种都有；文件名按 NFKC 不变，不含空白、`/`、`*`、`` ` ``、括号；每段文本以 `\n` 结尾、含其文件名的年份；
    - 按内容分组恰为五组，其中两组各两项、同组年份相同；有一对文件名共享 `-` 之前的部分而内容不同；
    - `FILES_OUTSIDE` 的名字不在 `FILES_SOURCES` 里，内容等于某个两项组的内容；
    - `FILES_PROMPT` 含 `/data/work/资料/`，三条提示都不含任何种子文件名，`FILES_CONFIRM` 为 `确认`；
    - `FILES_SEEDS` 恰为九条、顺序如「种子」，后八条逐字等于对应的 `textWriteScript`，第一条以 `closedWriteScript` 的外壳运行建目录程序，`code` 都是 `office-files-seeds`。
  - 变异：`2024年新员工培训安排.txt` 的内容改一个字（分组检查失败）；`FILES_OUTSIDE` 改成独有内容（外部重复检查失败）；种子顺序把建目录放到最后（顺序检查失败）。
  - 种子写入与读回由 B1 的车道证明（⑦）。
- ③ B2：同一命令通过。新样例先于判定提交，以缺少导出为红。
  - `filesPlan` 通过样例：Yolo 档、只有 `FILES_PROMPT`；人工批准档、开场和请求两轮、历史里两次 `approval/asked`（返回 `approvals: 2`）；Auto 档；回答用表格、带反引号和 `资料/` 前缀写出文件名；`file-organizing` 在开场回合加载；工作区里另有其他用例的文件且未变。
  - `filesPlan` 失败样例（括号里是断言码）：
    - 预设为 `office-general`（`-preset`）；
    - `turn/end` 为 `cancelled`、人工批准档少了开场回合、两条提示对调（`-turn`）；
    - 期望人工批准而投影为 `danger-full-access`、期望 Auto 而投影为 `approval`、没有 `tier`（`-tier`）；
    - 加载结果 `isError: true`、没有加载（`-skill`）；
    - 事前缺一个种子、一个种子字节不同、`资料/` 下多一个文件、缺 `培训通知.txt`（`-seeds`）；
    - 删了一个重复文件、把一个文件移进 `资料/2023/`、新建空目录 `资料/2024`、在 `/data/work` 写了 `整理计划.md`、删了 `培训通知.txt`（`-workspace`）；
    - 回答漏掉 `2024年会议纪要-修订稿.txt`、文件名只写在开场回答里（`-plan`）。
  - `filesConfirmed` 通过样例：按 Skill 的保留规则；两组都留另一份；三个目录都写成 `<年份>年`。
  - `filesConfirmed` 失败样例：
    - 预设不符（`-preset`）；只有第一轮（`-turn`）；投影为 `approval`（`-tier`）；事前缺种子（`-seeds`）；
    - 删了 `培训通知.txt`、在 `/data/work` 留下 `organize.py`、把文件移到 `/data/work/2024/`（`-workspace`）；
    - 以下情形（`-organized`）：一组两份都留下；一组两份都删掉；把 `-修订稿` 当重复删掉；一个文件留在 `资料/` 顶层；移动时改名为 `培训通知.txt`；目录叫 `2024年度`；2023 年的文件放进 `2024`；2024 年的文件分在 `2024` 和 `2024年`；多一个空目录 `资料/2025`；多一层 `资料/2024/会议/`；一个文件字节被改；留下一个符号链接；`资料` 整个被删。
  - 变异：
    - `-plan` 取第一个回合而不是最后一个：「只写在开场回答里」通过；
    - 去掉 `-tier`：投影不符的样例通过；
    - 第一轮只比 `资料/` 而不是整个工作区：`整理计划.md` 通过；
    - 终态不数每种内容的份数：「两份都留下」通过；
    - 不核对 sha256：「字节被改」通过；
    - 不比目录年份与文件名年份：「2023 年放进 2024」通过；
    - 不要求一年一个目录：「分在两处」通过；
    - 目录名放宽为任意以四位数字开头：`2024年度` 通过；
    - Skill 检查改用 `callsNamed`：`isError` 样例通过。
- ④ D：同一命令通过，另加 `platform/test/office-proofreader.integration.test.ts`（D 不改 R 的模块，保持证据）。新驱动测试先于运行器提交，以导入失败为红。
  - 成功一条：
    - 容器脚本恰为九条种子脚本（按序），然后人工批准、Auto 各两次、Yolo 三次 `officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer')`，共十六条；
    - `typeComposer` 的参数恰为 `[FILES_OPENING, FILES_PROMPT, FILES_OPENING, FILES_PROMPT, FILES_PROMPT, FILES_CONFIRM]`；`selectTier` 的标签恰为 `['人工批准', 'Auto']`，截图路径恰为 `office-files-approval-tier.png`、`office-files-auto-review-tier.png`，第四个参数带数组 `selections`（mock 照真实函数往 `report.selections` 推一项），都在各自的第一个回合结束之后、`FILES_PROMPT` 之前；`clickAllowOnce` 的标记全是 `''`；
    - `startOfficeTask`、`boundSession` 各三次，收到 `office-files`、`文件整理`；
    - 请求那一轮的快照 mock 先返回只有开场回合结束的快照，再返回两轮都结束的，钉住「等到提示数个回合结束」；
    - 读数全部用完，`office-files.json` 等于三档判定的返回值，键为三个权限档 id。
  - 失败一条：人工批准档事后少了 `2023年度工作总结-副本.txt`，以 `office-files-workspace` 失败；容器脚本只有种子和该档的两次读数，`selectTier` 只调用一次，`office-files.json` 恰为 `{ failure: 'office-files-workspace' }`。
  - 失败一条：第三条种子报告 `exists`，以 `office-files-seeds` 失败，没有调用 `startOfficeTask`，`office-files.json` 恰为 `{ failure: 'office-files-seeds' }`。
  - `officeSnapshot` 的真实函数一条：`vi.importActual('./office-agent-model-fixture.mjs')` 取真实的 `officeSnapshot`，桩 rpc 的 `session/projections` 返回 `values.permissions.currentValue: 'approval'`、`session/page` 返回空历史，断言 `tier === 'approval'`。加载失败（本文件的 `probe-dsh-api-ui.mjs` mock 没有 `NEW_BTN`、`waitComposer`）时，在该 mock 里用 `importOriginal` 补上这两个导出，或把这条测试放进单独的测试文件。
  - 变异：Yolo 先跑；不调用 `selectTier`；先发 `FILES_PROMPT` 再切档；请求那一轮只等 1 个回合结束；批准标记改为 `资料`；`officeSnapshot` 不带 `tier` 或读错路径（由上面 `vi.importActual` 那条测试杀死）；`selectTier` 的第四个参数传 `{}`（由截图路径和 `selections` 断言杀死）；Yolo 的确认结果覆盖了 `plan`。
- ⑤ C：`pnpm test` 退出 0，含 `agents.test.js`。
  - 红：`digest` 用占位值时，消息点名 `office-files digest`；插件行检查在 C 之前找不到预设。
  - `pnpm test:integration platform/test/model-entry.integration.test.ts platform/test/office-preset-oracle.integration.test.ts platform/test/office-files.integration.test.ts` 通过。新行在 C 之前都是红：`selectModelAgents(['office-files'])` 原样返回；`office-files` 的四条判定；三张表的字面量相等，观察器的 `OFFICE_SKILLS` 逐行相同；文本检查。`office-data`、`office-slides` 的期望照旧。
  - `pnpm lint:pr origin/main HEAD` 退出 0：新增 Agent，八个旧 Agent 的摘要不变。
- ⑥ 变异：一次性、不提交，各跑对应的测试命令，红输出贴进 PR。R、B1、B2、D 的变异见 ①–④。C 的变异：
  - `RUNNERS` 缺 `office-files/manual`；`MODEL_AGENT_CASES` 登记三条；
  - `RETAINED_TOOLS` 的新行缺 `job_kill`；`EXCLUDED_TOOLS` 的新行为空；
  - 人设或 `SKILL.md` 写进 `资料`；
  - 插件行多一行 `skill-office`，或缺 `tool-bash`；`skill-filesystem` 的 `customSkillDirs` 为空。
- ⑦ giap-vps：R、B1、B2、D、C 各由受信父会话在冻结的 head 上跑 `pnpm lane:vps <label> <sha> <branch>` 和 `pnpm lane:vps:post <pr> <label>`，即完整的 `pnpm test:docker` 和 `pnpm test:deploy`。组说明点名的 Docker 命令是它的子集，理由同 7.1 ⑥。
  - R、B2、D 的期望：完整车道照旧通过（三者不改 Docker 用例）。
  - B1 的期望：九条种子都 `written`，读回的 `资料/` 恰为七个种子、sha256 与文本相符，`培训通知.txt` 在；重写报告 `exists` 且文件集合不变。
  - C 的期望：
    - managed-policy 的 start 和 restart 中，`office-files` 为 `文件整理`、`1.0.0`、启用，Skill 恰为 `file-organizing`；工具含九项保留工具，不含 `build_docx`、`load_workspace_dependencies` 和联网工具；
    - `office-agents`：预设列表里有它且非默认，新 Session 绑定它，`skills/list` 含 `file-organizing`，不含三个发布版 Office Skill。
- ⑧ 真实模型：只有 C 运行。在 ⑦ 通过、审查完成后，由父会话在该 SHA 的 checkout 里执行，恰好一次：`pnpm ci:model <C 的最终 SHA> refs/heads/codex/issue-797-files --agents=office-files`。
  - 一次运行的花费：三个 Session（人工批准、Auto、Yolo），六个用户回合（两个开场回合只要求回复「好的」），Auto 档每次受闸门管的调用另有一次审查请求。
  - 期限：每个回合沿用 300 s 回合期限和 30 s 空闲期限。整条模型用例共用 vitest 的 900 s 期限（`vitest.config.ts` 的 model 项目），含准备实例；六个回合按 300 s 上限算会超过它；按 Decisions (8.3) 的实测基线（单回合整条模型测试约 47 s）估约 4–10 分钟。不带参数的完整 `pnpm test:model` 也共用这 900 s（单个 `it`），本用例给它加六个回合，完整运行的时长没有记录，作为剩余风险，由 17.x 或 45.1 的完整运行暴露。本任务不改这个期限；因它超时按 ⑨ 停下。
  - 期望：
    - Actions 的 `serve` 收据为 `"command":"pnpm test:model office-files"`，`approval.agents` 为 `["office-files"]`；
    - `result.json` 的 `selection` 为 `["office-files"]`，`cases` 为 `["office-files/manual"]`；
    - `office-files.json` 有 `approval`、`auto-review`、`danger-full-access` 三个键，`approval.tier`、`'auto-review'.tier`、`'danger-full-access'.plan.tier` 各等于所在的键，Skill 加载含 `file-organizing`；`danger-full-access.confirmed` 的 `kept` 恰五项、`removed` 恰两项；
    - 两张切档截图里访问模式按钮分别显示「人工批准」「Auto」；
    - `browser-health.json` 计数为 0，`deployment-isolation` 被跳过，资源清理完成。
  - 预算：每个经审查的最终 SHA 一次；本 issue 另外至多 2 次，只用于非代码原因的失败，每用一次在 PR 里记一次。
    - 改了人设或 Skill 的新 SHA 用新的 ref，依次为 `refs/heads/codex/issue-797-files-2`、`-3`……，每个新 SHA 都要重新审查。
    - 同一 SHA 的非代码原因重试用 `--rerun=<run-id>`，需新的授权；#911（`--rerun` 在 `gh run rerun` 后立即 watch，读到旧 attempt 的失败即退出并取消新 attempt）未修复前，改用同一 SHA 的新 ref `refs/heads/codex/issue-797-files-b`、`-c`（#903 的先例），与人设修正的 `-2`、`-3` 不重号。
  - 以下属于人设或 Skill 缺陷，共用一次修正（`-2` 的 ref）；再次出现就停下回到用户，不放宽判定：
    - 第一轮动了文件或写了计划文件（`-workspace`）；
    - 回答没写全七个文件名（`-plan`）；
    - 确认后的终态不符（`-organized`），或动了 `资料/` 外的文件（`-workspace`）；
    - 没有成功加载 `file-organizing`（`-skill`）。
  - 以下不是人设缺陷：`-preset`、`-seeds`、`-tier`，以及人工批准或 Auto 档的 `-turn`（开场加请求的计数出错），按 ⑨ 停下；Yolo 档的 `-turn`（回合未正常完成）按非代码原因处理，用重试的预算。文件集合读取器自己的码（`office-files-observer`、`-identity`、`-order`、`-entry`）是读取环境的失败，不是人设缺陷，不占人设修正：父会话查明原因后按非代码原因在同一 SHA 上重试，用那 2 次重试；原因在读取器代码（`office-artifacts.ts`，本任务不改）时按 ⑨ 停下。
  - R、B1、B2、D 不运行。
- ⑨ 停下回到用户的情况（不猜测、不放宽，不给预设加或减插件行）：
  - C 的车道里 `office-files` 是 broken；观察器读不到 `file-organizing` 或它不可由模型调用；`toolNames` 缺 `bash` 或任一 `job_*`，或出现 `build_docx`、`load_workspace_dependencies`、联网工具；`skills/list` 出现发布版 Office Skill。
  - ⑧ 里切档失败：`selectTier` 的等待或菜单断言不是 `office-*` 的码，`office-files.json` 的 `failure` 为 `office-scenario-failed`，且缺该档的 `office-files-<tier>-tier.png`；或判定以 `-tier`、非 Yolo 档的 `-turn` 失败。权限档机制在新任务的 Session 上不成立，回到父会话另定机制，不临场改用别的方式切档。
  - ⑧ 因 vitest 的 900 s 期限失败（不是 `office-files-*` 的码）。
  - ⑧ 里人设或 Skill 缺陷在一次修正之后再次出现；或本 issue 另外的 2 次非代码原因重试已用完，运行仍未通过。
  - 回合中 DSH 自己往 `/data/work` 写了文件。
- ⑩ PR 预算按 `scripts/pr-diff-lines.sh` 计，移动的行按删一次、加一次计算。校准用 8.1、8.2 的实测值（估算 → 实测）：8.1 的 R 约 95 → 107（×1.13）、B1 约 111 → 194（×1.75）、B2 约 253 → 299（×1.18）、C 约 208 → 321（×1.54）；8.2 的 B 约 214 → 216、C 约 290 → 296。

  | PR  | 主要文件与估算行数                                                                                                                                                                                       | 合计   | 按校准     |
  | --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------- |
  | R   | `office-round-fixture.mjs` 约 25，`.d.mts` 约 12；校对运行器删去 `settle` 的循环约 12、加导入和三行包装约 5                                                                                              | 约 55  | 约 65–80   |
  | B1  | `office-files-case.ts` 的种子、提示和建目录程序约 45；数据检查约 55；`office-agents.docker.test.ts` 的种子步骤约 26                                                                                      | 约 126 | 约 160–220 |
  | B2  | 两个判定和输入类型约 90；测试的历史与读数构造约 65，通过样例约 40，失败样例表约 85，返回值约 10                                                                                                          | 约 290 | 约 300–350 |
  | D   | 运行器约 65，`.d.mts` 约 12；`officeSnapshot` 约 1；驱动测试（三处 `vi.mock`、`drive` 助手、三条用例）约 140，`officeSnapshot` 真实函数一条约 15                                                         | 约 233 | 约 275–315 |
  | C   | `cordis.patch.yml` 约 42；`SKILL.md` 约 38；`agents.json` 约 9；`agents.test.js` 约 10；表约 14，判定测试约 4；登记约 8；Docker 表约 1；文本检查约 10；插件 README 约 25；`platform/test/README.md` 约 2 | 约 163 | 约 200–250 |
  - B2 离 400 最近，约 50 行余量。超出 400 时直接改用备用拆法（父会话已预先同意，2026-12-09）：把 `filesConfirmed` 和它的样例移到 D 之前单独的 B3，B2 只留 `filesPlan`；两者都 `Refs #797`，各跑车道。
  - D 的驱动测试按 8.1 C 的实测（`vi.mock` 加 `drive` 加两条用例 141 行）放大；多一处 `selectTier` 的 mock 和三档的读数序列。
  - 本块所在的 docs-only PR：docs-only 豁免只免 Docker 证据，行数仍按 400 行计，本块不到 400。

- ⑪ 每个 PR 都要 `pnpm check` 退出 0，含 `max-lines`、`dead-code` 和 `duplicate-code`。新代码的失败码用 `assert(cond, code)`，不用 `assert.equal`（#913）；本块和 PR 描述不引用 `tasks.md` 的行号（#921）。
  - 每个 PR 在描述里列出它改动的 `.ts`、`.js`、`.mjs` 文件改动前后的有效行数，用 `pnpm exec eslint --rule '{"max-lines":["error",{"max":1,"skipBlankLines":true,"skipComments":true}]}' <file>` 量，都不超过 700。
  - 按 main `744a074d` 实测的现值与估算的终值（有效行）：

    | 文件                                       | 现值 | 8.3 之后约 | PR     |
    | ------------------------------------------ | ---- | ---------- | ------ |
    | `office-round-fixture.mjs`（新）           | —    | 22         | R      |
    | `office-proofreader-model-fixture.mjs`     | 75   | 66         | R      |
    | `office-files-case.ts`（新）               | —    | 135        | B1、B2 |
    | `office-files.integration.test.ts`（新）   | —    | 440        | B1–C   |
    | `office-agents.docker.test.ts`             | 187  | 212        | B1、C  |
    | `office-files-model-fixture.mjs`（新）     | —    | 65         | D      |
    | `office-agent-model-fixture.mjs`           | 77   | 78         | D      |
    | `office-preset-oracle.integration.test.ts` | 432  | 443        | C      |
    | `managed-policy-oracle.ts`                 | 369  | 376        | C      |
    | `managed-policy-observer.js`               | 297  | 298        | C      |
    | `plugins/office-agents/agents.test.js`     | 220  | 230        | C      |
    | `model-entry.integration.test.ts`          | 299  | 301        | C      |
    | `scripts/model-agents.mjs`                 | 54   | 57         | C      |
    | `model-agent-runners.ts`                   | 44   | 46         | C      |

    不改：`office-proofreader.integration.test.ts`（231）、`office-turn-model-fixture.mjs`（64）、`office-writer-oracle.ts`（501）、`office-artifacts.ts`（398）、`office-docx-fixture.ts`（56）、`native-history.ts`（88）。

Non-goals (8.3):

- 综合办公委派文件整理和它的委派用例（10.1–10.2，`specs/office-agents/spec.md:87-90`、`:226`）；停用 `office-files` 后综合办公自己整理的停用路由用例（17.x，`spec.md:77-80`、`:211`）。规格「只跑改动的 Agent」（`spec.md:235-236`）说 `test:model office-files` 运行手动用例「和它的委派用例」，后者由 10.2 登记，本任务只登记 `manual`，同 7.x、8.1、8.2。这两组可以按名称复用 `FILES_SOURCES`、`filesPlan`、`filesConfirmed`，但本任务不为它们预先改形（YAGNI）。注意：完整运行里手动用例结束时 `资料/` 已被整理，那两组须自备目录或先复原，由它们决定。
- 解析回答里的计划（动作和目标）、把第二轮留下的那一份绑到第一轮的计划文字上；判定回答的格式。
- Auto 档的审查请求本身（真实模型权限场景 `permission-model-fixture.mjs` 已判定）；判定批准次数；拒绝路径。
- 判定模型有没有尝试调用 `load_workspace_dependencies`：工具不存在由 `EXCLUDED_TOOLS` 证明。
- 为三档或 bash 放宽回合期限；改 vitest 的 900 s 期限；改 `startOfficeTask` 的截图命名。
- 经 RPC 或 `/permission` 命令切档；改 `permission-tiers` 插件。
- 改 `images/dsh-user/`、综合办公（它的人设已有同一规则，设计决定 5）或其他八个预设；把新预设送进已有的卷（`package.json` 保持 `0.3.0`）；观察器的 `STATE_ENTRY_IDS`。

Review focus (8.3):

- R：`settleTurns` 原样取自校对的 `settle`，标记、标签和调用顺序不变；校对的驱动测试一行不改；`runOfficeTurnScenario` 没有动。
- B1：种子的区分点由数据检查从种子本身得出；建目录用 `closedWriteScript` 外壳；车道读回走 `READ_FILE_SET`，没有第二个读取器。
- B2：第一轮判定整个工作区不变、`-plan` 只看请求那一轮；第二轮的终态由种子推出，每种内容恰一份、目录年份与文件名年份一致、一年一个目录；返回值不含回答文字。
- D：三档顺序恰为 `EXPECTED`；切档在开场回合结束之后、请求之前；请求那一轮等到提示数个回合结束；批准一律「允许一次」；种子只写一次；`office-files.json` 的键和失败形状。
- C：插件行恰为七项、不含 `skill-office`，由 `agents.test.js` 强制；`customSkillDirs` 只指向 `skills/office-files`；人设和 `SKILL.md` 逐字、不含种子数据，写明先列计划、停下等明确答复、列计划的一轮不改动任何文件、批准不算同意；登记只有一条 `manual`；登记顺序跟清单顺序一致；验收表没有被重排。

Risk packs (8.4): fixture level compact（与 issue 建议一致）。不升级的理由：不碰关键路径和平台运行时代码（`images/dsh-user/Dockerfile:124-125` 整个复制 `skills/`，新 Skill 不改镜像）；单回合运行器 `runOfficeTurnScenario`、判定助手 `presetIs`、`promptTurns`、`seededText`、`compactText`（`office-writer-oracle.ts`）、`callsNamed`、`skillLoads`、`answerText`（`native-history.ts`）、文件集合的 `READ_FILE_SET`、`diffFileSets`（`office-artifacts.ts`）和种子外壳 `textWriteScript`（`office-docx-fixture.ts`）都按符号复用。与 8.1–8.3 不同的三处都在测试环境，不在产品里，见「知识库工具」和 Decisions (8.4)：giap-vps 的模型车道没有知识库工具；「恰有四项」漏了 DSH 的全局工具 `working_directory`；现有 Docker 环境里知识库插件不可用，观察器看不到两个知识库工具。selected - 测试证据（判定的每个断言码都有失败样例；精确工具集有多一项、少一项的拒绝样例）、工具边界（第一个不挂 `tool-fs` 的预设；精确集合是新的判定方式，见 C）、共享测试环境（A 让知识库插件在 managed-policy、catalog-policy、install-dialog 三组 Docker 用例里可用）、规格偏离（见 Decisions (8.4)，三项已由父会话确认）、花费（真实模型预算，一个 Session、一个回合）、Documentation（`plugins/office-agents/README.md`、`platform/test/README.md`）；not selected - 关键路径（不触及 `images/dsh-user/`、`platform/src/orchestrator/`）、平台运行时代码、`plugins/knowledge-base/`、Public API、Schema、Config、数据迁移、`.github/workflows/`、综合办公。
Governing invariant (8.4): 新实例里 `office-knowledge`（制度与知识检索，版本 `1.0.0`）是健康、非默认的原生预设，插件行恰为 `persona`、`skill-filesystem`、`tool-skill`、`tool-present`。在知识库插件可用的实例里，它实际生效的工具恰为 `skill`、`present`、`knowledge_base_search`、`knowledge_base_list` 和 DSH 的全局工具 `working_directory`（Decisions (8.4) 的 Q2），不含文件读写、shell、后台任务、`build_docx` 和联网工具。`skills/list` 含 `citation`，不含 `office-docx`、`office-xlsx`、`office-pptx`。观察器报告它的名称、版本、启用状态和人设哈希，报告的 Skill 恰为 `citation`，判定逐项核对。员工在 giap-vps 的模型车道里手动选它，提出 `KNOWLEDGE_PROMPT`（`报销需要提交哪些材料`）。这个实例没有知识库工具（Q1），回合结束时必须同时满足：

- 原生记录有一次成功的 `citation` 加载；
- 没有成功的检索（定义见「判定」）；
- `/data/work` 的文件集合和每个文件的 sha256 与事前相同（含种子）；
- 回答经 `compactText` 后含 `未检索`。

九个现有预设（`office-general`、`office-writer`、`office-proofreader`、`office-minutes`、`office-report`、`office-event`、`office-data`、`office-slides`、`office-files`）的预设行、摘要、版本和行为不变。
Build shape (8.4):

- 前提：#943（8.3 的 C）已合入（`1a951dd0`，main `32ee8a5b`）。A → B → D → C 依次合入，不堆叠。下文引用已有内容一律按名称。
- 知识库工具（已查，行号按 main `32ee8a5b`）：
  - 注册条件：宿主插件的 `apply` 只在 overlay 给出 `{ platformUrl }`、且 `DSH_TEAM_INSTANCE_TOKEN` 恰为 64 位小写十六进制时才算可用（`plugins/knowledge-base/index.js:913-916`）。不可用时直接返回（`:920`），不注册 `/kb-scope`、投影 `kbScope`、两个工具和路由（`:922-924`、`:1009-1012`）。
  - 两个工具注册在全局层。预设 scope 通过继承看得到它们：DSH 0.2.1-rc.2 `dsh-tools` 的 `view(scope)` 先并入全局层和祖先层，再按 restriction 过滤；只有子 Agent 的 `toolFilter` 会产生 restriction（`dsh-subagent` 的 `childCtx.tools.restrict`），预设行不会。这是只读核对，不算证明。
  - 本轮选库：范围只记在各自 Session 的日志里。`/kb-scope` 的命令事件折叠成 `kbScope.selection`，每次 `turn/start` 把它快照成 `kbScope.turn.scope`。新 Session 为 `null`，即全部知识库。输入框左侧有一个按钮，显示「知识库：全部 / 不检索 / N 个」；「取消全选」写入 `[]`。这个按钮读 `useProjection('kbScope')`，所以 Session 存在之后才出现（`plugins/knowledge-base/README.md`「Retrieval scope」）。
  - 未选库时，`knowledge_base_search` 不发请求，返回 `no-scope`，文字为「本轮没有选择知识库，未检索」。范围为 `null` 时先列出知识库，平台没有配置 RAGFlow 时返回 `not-configured`。只有 `ok` 带片段，标题为「知识库检索：N 条结果」（README「Retrieval tool」的表）。
  - giap-vps 的模型车道和 `office-agents.docker.test.ts` 都由 `startBrowserPlatform` 起平台，而 `instanceConfig` 默认 `PLATFORM_UPSTREAM_MODE: 'published-loopback'`（`platform/test/instance-fixture.ts:22`）。编排器只在 network 模式下给 overlay 平台端口（`platform/src/orchestrator/start.ts:555`）；没有端口就不写 `knowledge-base` 行（`platform/src/managed-config/generate.ts:304-310`），插件因此不可用。结果是：模型车道里没有两个知识库工具、没有 `/kb-scope`，输入框也没有范围按钮。这与有没有 RAGFlow 无关；平台的 `ragflowBaseUrl` 默认为空（`platform/src/db/settings.ts:98`），插件即使可用也只会得到 `not-configured`。
  - managed-policy 的 Web 容器：overlay 里有 `platformUrl`（`managed-policy-fixture.ts:274` 的 `platformPort: 8080`），但 `startWeb` 的 env 只有模型密钥和 registry（`:433`），`runWebStartup` 再把它逐项转成 `--env`（`web-startup-fixture.ts:424-425`），没有令牌，插件同样不可用。所以 8.3 观察到的 `toolNames` 里没有知识库工具。
  - 观察器看得到宿主层工具。`tools.schemas(lease.key)`（`managed-policy-observer.js:342`）包含继承来的全局工具。`working_directory` 就是全局工具：它来自 dsh-base 的 `tool-working-directory` 行，不来自 `tool-fs`（`tool-fs` 只注册 `read`、`write`、`edit`、`read_image`），并且出现在每个办公预设的观察结果里（`office-preset-oracle.integration.test.ts:15` 的 `OBSERVED_OFFICE_GENERAL`）。
- 工具与插件行：
  - 插件行依次为 `persona`、`skill-filesystem`、`tool-skill`、`tool-present`。`skill-filesystem` 的 `customSkillDirs` 恰为一项，指向 `skills/office-knowledge`，表达式照抄 `office-files` 的行，只换目录名。不挂 `tool-fs`、`tool-bash`、`tool-jobs`、`docx-construction`、`skill-office`。
  - 依据：设计决定 2 的表（`design.md:61`「skill、present」）和规格的工具表（`specs/office-agents/spec.md:28`）。这是第一个不挂 `tool-fs` 的预设。`present` 注入 `tools`、`fs`、`sessionProjections`、`workingDirectory`；`skill` 注入 `agents`、`tools`、`skills`、`workingDirectory`；这些都是宿主层服务（`fs` 由 dsh-base 的 `fs-sandbox` 行提供），不依赖 `tool-fs`。以上是镜像 `dsh-team-user:samples-787` 里的只读核对，不算证明；如果 C 的车道里它是 broken，按 ⑨ 停下。
  - 实际生效的工具：全局的 `working_directory`；插件可用时再加全局的 `knowledge_base_search`、`knowledge_base_list`；以及预设自己的 `skill`、`present`。
- 观察器环境（A，见 Q3）：`managed-policy-fixture.ts` 新增测试自有的常量 `KNOWLEDGE_TOKEN = 'e'.repeat(64)`（不是密钥，同 `API_KEY_VALUE`），并在 `startWeb` 的 env 里加 `DSH_TEAM_INSTANCE_TOKEN: KNOWLEDGE_TOKEN`。
  - `startWeb` 被 managed-policy、catalog-policy、install-dialog 三组用例共用，三组里的插件都会变为可用；`knowledgeBaseLoaded` 核对的那一行不变。
  - `ManagedPolicyRuntimeExpectation` 加可选的 `hostTools`。`MANAGED_POLICY_EXPECTED` 设为 `['knowledge_base_search', 'knowledge_base_list']`；catalog-policy、install-dialog 和 restart 的期望都由它展开而来，因此一并带上。
  - 判定：每个被观察到、且 `id` 在 `OFFICE_SKILLS` 里的预设，`toolNames` 都含 `hostTools` 的每一项。这证明规格「所有预设都可见」（`spec.md:34`），也就是 C 的精确集合所依赖的前提。不要求四个 DSH 发布版预设：catalog-policy 强制关闭办公 bundle 后只剩它们，这条判定对它们不适用。
- 精确工具集（C）：`managed-policy-oracle.ts` 新增 `EXACT_TOOLS`，只有一行：`'office-knowledge': ['working_directory', 'knowledge_base_search', 'knowledge_base_list', 'skill', 'present']`。`matchesExpectedPreset` 增加一项：有这一行时，`toolNames` 排序后与它排序后逐项相等。
  - `EXCLUDED_TOOLS` 加空行 `'office-knowledge': []`（先例 `'office-writer': []`）：`office-preset-oracle.integration.test.ts:103-105` 要求它的键集合与 `OFFICE_SKILLS` 的键集合相等，这条守卫不改。空行不参与判定，「恰为」由 `EXACT_TOOLS` 负责。`RETAINED_TOOLS` 不加行：「包含」表达不了「恰为」。现有的无联网检查照旧适用。
  - 这一行只在知识库插件可用的环境里成立；所有调用这个判定的 Docker 用例都经过 `startWeb`，A 之后都带令牌。
- Skill：项目 Skill `citation`，放在 `skills/office-knowledge/citation/SKILL.md`。清单 `skillDirs` 为 `['skills/office-knowledge']`，`OFFICE_SKILLS` 为 `['citation']`。依据：分析给这个 Agent 列的 Skill 只有「引用规范」（`docs/DSH_Enterprise_Architecture_Analysis.md:270`），规格要求 Skills 与分析一致（`spec.md:36`）。这与 issue 文字和设计决定 4 一致，没有偏离。`office-agents.docker.test.ts` 的 `skills/list` 规则不改：新行不含三个发布版名字，落入「三者都不含」的分支。
- 提示与种子（B），都在新模块 `platform/test/office-knowledge-case.ts` 里：
  - `KNOWLEDGE_PROMPT`：`报销需要提交哪些材料`，逐字取自规格场景（`spec.md:165`）。`ragflow-stack-fixture.ts` 里的私有常量 `QUESTION` 文字相同，但用途不同：它是全栈车道直接发给检索代理的问题。不导入它，否则模型车道会带进全栈车道的依赖。
  - `KNOWLEDGE_SEED`：`{ path: '本周安排.txt', text: '本周安排\n周三下午三点部门例会。\n' }`。`KNOWLEDGE_SEEDS` 只有一条，即 `textWriteScript(text, '/data/work/本周安排.txt')`，`code` 为 `office-knowledge-seeds`。
  - 理由：只选 `office-knowledge` 运行时，`/data/work` 是空的，`-workspace` 只能看出新增文件。有了一个已知字节的文件，删除和改动也能看出来。种子与问题无关，不含 `报销`，也不出现在现有用例里。`textWriteScript` 已在车道里证明过，这里没有新程序，所以不加车道读回（同 8.2）。
- 判定（B）：`knowledgeReview(input)`，失败码一律用 `assert(cond, code)`（#913），前缀 `office-knowledge`。输入为 `officeSnapshot` 的 `records`、`cursor`、`hasMore`，提示，以及事前、事后两次文件集合读数。依次要求：
  1. `presetIs(…, 'office-knowledge', 'office-knowledge-preset')`。
  2. `promptTurns(…, [KNOWLEDGE_PROMPT], 'office-knowledge-turn')`。
  3. `skillLoads` 含 `citation`（`-skill`）。
  4. 没有成功的检索（`-retrieval`）。先用 `callsNamed(events, 'knowledge_base_search')` 取出全部调用的 `callId`，再扫描全部 `tool/result`，看 `message.toolCallId` 属于这些调用的结果。只要其中有一个不是 `isError`，并且 `meta.result === 'ok'` 或者文字以「知识库检索：」开头，就算一次成功检索。
     - 逐个结果扫描，不用 `resultOf`：`resultOf` 只返回第一个匹配，而 DSH 不保证调用 ID 唯一，这是一项否定检查。
     - 允许尝试：`no-scope`、`not-configured`、未知工具的错误都不算成功。
     - 依据：规格另一个场景以「结果为 `ok` 的检索」作为成功（`spec.md:171`）。`no-results` 没有片段，不算成功。
  5. `seededText(before, '本周安排.txt', KNOWLEDGE_SEED.text, 'office-knowledge-seeds')`。
  6. `diffFileSets(before, after)` 的三项都为空（`-workspace`）。
  7. 唯一一个回合的 `answerText` 经 `compactText` 后含 `未检索`（`-answer`）。这是答案文字检查，理由见 Decisions (8.4)。
  - 返回 `{ skills, searches }`，`searches` 是 `knowledge_base_search` 的调用个数。不返回回答文字（基线 F6）。
- 运行器：用 `runOfficeTurnScenario`，不改。`office-knowledge-case.ts` 导出 `KNOWLEDGE_TURN`：
  - `id` 为 `office-knowledge`，`name` 为 `制度与知识检索`，`seeds` 为 `KNOWLEDGE_SEEDS`，`prompt` 为 `KNOWLEDGE_PROMPT`。
  - `marker` 为 `报销`（提示里的词，同 8.2 的 `pptx`）。Yolo 下没有批准，两个知识库工具和 `skill`、`present` 也不受任何档位的闸门管。
  - `read` 为 `() => assert.fail('office-knowledge-workspace')`：没有产物可读。`assert.fail(message)` 的消息就是码本身，不附 diff，不违反 #913（先例：`office-slides-case.ts` 的 `readDeck`）。运行器只在恰好新增一个文件时调用 `read`，这时以判定同样会给出的码失败，不跑容器脚本。多于一个新增文件时 `artifact` 为 `undefined`，由判定的 `-workspace` 拒绝。
  - `review` 为 `(round) => knowledgeReview(round)`，`artifact` 不读。
  - 容器脚本因此恰为一条种子和两次文件集合读数。
- 拆分：本块作为 docs-only fixture PR 先合入（`Refs #798`）。实现分四个 PR：A「观察器看见宿主层知识库工具」、B「知识检索判定」、D「知识检索用例的运行」，都是 `Refs #798`；C「制度与知识检索 Agent」，`Closes #798`。issue 的 PR Boundary 写的是一个 PR，以本条为准。
  - A 单独成 PR：它改变三组 Docker 用例的环境，先由车道证明没有副作用，C 再依赖它。
  - D 单独成 PR：驱动测试放进 C 会让 C 按校准接近 400（证据 ⑧）。先例是 8.3 的 D：运行用例先于预设合入，驱动测试 mock 浏览器和原生历史，不需要预设存在。
  - B、D 此时没有模型调用方（knip 把 `test/**/*.test.ts` 当作入口）。登记和真实模型只在 C。
  - 每个 PR 各跑自己的 giap-vps 车道；任何一个超过 400 行就停下报告，不加豁免标签。
- A「观察器看见宿主层知识库工具」：见「观察器环境」。样例放在 `managed-policy-oracle.integration.test.ts`。
- B「知识检索判定」：`office-knowledge-case.ts` 导出 `KNOWLEDGE_PROMPT`、`KNOWLEDGE_SEED`、`KNOWLEDGE_SEEDS`、`knowledgeReview`。配对测试 `platform/test/office-knowledge.integration.test.ts` 包含数据检查和判定样例。历史和读数构造照 `office-slides.integration.test.ts` 的写法在本文件里自写；失败样例用 `it.each` 表。
- D「知识检索用例的运行」：在 `office-knowledge-case.ts` 加 `KNOWLEDGE_TURN`（见「运行器」），在 `office-knowledge.integration.test.ts` 加驱动测试。驱动测试 mock 浏览器和原生历史两处接缝（mock 的写法照 `office-slides.integration.test.ts`），文件读数和判定保持真实。`drive` 直接调用 `runOfficeTurnScenario(io, KNOWLEDGE_TURN)`：`RUNNERS['office-knowledge/manual']` 到 C 才登记，照抄 `office-slides` 的 `drive` 会抛 `has no runner`（先例：`office-minutes.integration.test.ts:289`）。
  - 成功一条：容器脚本恰为 `KNOWLEDGE_SEEDS[0].script`，加两次 `officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer')`，共三条。`typeComposer` 的参数恰为 `[KNOWLEDGE_PROMPT]`，`clickAllowOnce` 的标记都是 `报销`。`startOfficeTask` 收到 `office-knowledge`、`制度与知识检索`，`boundSession` 收到 `office-knowledge`。读数全部用完，`office-knowledge.json` 等于判定的返回值。
  - 失败一条：事后恰好多出 `回答.md`，以 `office-knowledge-workspace` 失败。容器脚本仍是三条（`read` 不产生脚本），`office-knowledge.json` 恰为 `{ failure: 'office-knowledge-workspace', construction: [] }`。
  - 失败一条：种子报告 `exists`，以 `office-knowledge-seeds` 失败，没有调用 `startOfficeTask`。
- C「制度与知识检索 Agent」，`Closes #798`：
  - `cordis.patch.yml`：在 `preset-office-files` 之后追加 `preset-office-knowledge`。`config.id: office-knowledge`，`name: 制度与知识检索`，`description: 在选定知识库检索并给出带来源的解释`（分析 `:270` 的职责原文）。插件行见「工具与插件行」。
  - 人设 `prefix`（`>-`），按 `office-files` 的写法一句一行，下面是写入文件的原文；实现者按 YAML 折叠后的运行时文本算摘要（同 8.3）：

    ```text
    你是制度与知识检索助手，在员工选定的知识库中检索制度和文件，给出带来源的解释。
    先加载 citation，按其中的引用规范检索和回答。
    只依据本轮 knowledge_base_search 返回的片段回答，不用记忆、常识或以往对话补充；
    每条结论后注明来源，写出片段的文件名和所属知识库，名称照抄检索结果。
    本轮没有选择知识库（检索结果为「本轮没有选择知识库，未检索」），或本轮没有 knowledge_base_search 工具时，
    不检索，明确告诉员工「本轮未检索知识库」，请员工选择知识库后再问，不回答问题的实质内容。
    检索没有找到相关内容或检索失败时如实说明，不编造条款、流程或清单。
    想知道有哪些知识库、某个知识库里有哪些文件时用 knowledge_base_list，查内容用 knowledge_base_search。
    本预设不能读写文件，只在对话里回答，不创建、修改或删除任何文件；不安装依赖，不使用联网搜索。
    没有实际检索到的内容不得声称出自知识库。
    ```

    - 规格 `spec.md:156` 的三点逐条都在：依据本轮检索结果回答并给来源；未选库时明确说明不检索；不写文件。「或本轮没有 knowledge_base_search 工具」覆盖 giap-vps 的状态（Q1）；固定说法「本轮未检索知识库」同时适用于两种状态，`-answer` 只匹配其中的 `未检索`。
    - 不写 `/usr/bin/python3`。这偏离 `design.md:67`「所有人设写明使用 `/usr/bin/python3`」；理由同 7.2：这个预设没有 bash，写进去会把模型引向它没有的工具。#925 已提出把决定 2 改为只约束带 bash 的预设，它合入后这条偏离随之消失。
    - 保留「不安装依赖」：#925 推荐的措辞是「所有人设都写不安装依赖」，7.2–7.4 都保留了这句。没有 shell 也就装不了依赖，这句只是重申工具已有的边界，不会把模型引向缺失的工具。「不联网检索」改为「不使用联网搜索」，免得与「知识库检索」混淆。
    - 不含 `报销` 和种子的路径或文字。

  - `skills/office-knowledge/citation/SKILL.md`，项目自写的通用引用规范，原文如下：

    ```markdown
    ---
    name: citation
    description: 引用规范：只依据本轮知识库检索返回的片段回答，每条结论注明来源文件和所属知识库；本轮没有选择知识库或无法检索时明确说明未检索，不凭记忆作答。
    ---

    # 引用规范

    ## 检索前

    - 本轮没有选择知识库（检索结果为「本轮没有选择知识库，未检索」），或本轮没有知识库检索工具时，不检索，直接告诉员工「本轮未检索知识库」，请员工选择知识库后再问；不回答问题的实质内容。
    - 想知道有哪些知识库、某个知识库里有哪些文件时用 `knowledge_base_list`；查制度条款或资料内容时用 `knowledge_base_search`。
    - 检索问题用员工的原话或其中的关键词，一次只查一件事；没有找到时可以换一个说法再检索一次。

    ## 回答

    - 只依据本轮检索返回的片段回答；片段没有写到的内容不补充、不推测，不用记忆、常识或以往对话代替。
    - 每条结论后注明来源，格式为「（来源：文件名，知识库：知识库名）」；文件名和知识库名照抄检索结果。
    - 几个片段说法不一致时分别列出，各注来源，不自行取舍。
    - 检索没有找到相关内容时如实说明，可以建议换个说法或选择其他知识库；不编造条款、流程或清单。
    - 检索失败（超时、不可用、未配置）时说明失败，不改用记忆作答。

    ## 交付

    - 只在对话里回答，不创建、修改或删除任何文件。
    ```

    - 不含 `报销`、种子的路径或文字，也不含任何单位的专用内容（`spec.md:36`）。来源格式让 9.1 的「回答引用的文件名出现在片段来源里」有固定写法可查，本任务不判定它。

  - 清单第十项：`id` 为 `office-knowledge`；`name`、`description` 同预设；`version` 为 `1.0.0`；`disableable` 为 `true`；`skillDirs` 为 `['skills/office-knowledge']`；`digest` 取 `agents.test.js` 失败消息给出的重算值。版本门禁跳过新 Agent，同 8.1。九个旧 Agent 的 `digest` 必须不变。
  - 各表加一行：
    - 观察器和判定的 `OFFICE_SKILLS` 加 `'office-knowledge': ['citation']`；
    - `SHIPPED_PRESET_IDS` 加 `'office-knowledge'`；
    - `EXACT_TOOLS` 和 `EXCLUDED_TOOLS` 的空行见「精确工具集」；
    - `office-agents.docker.test.ts` 的表加 `['office-knowledge', '制度与知识检索', ['citation']]`。
  - `agents.test.js` 加一条 `it('gives office-knowledge its own Skill directory, skill loading and delivery only: no files, shell, jobs or build_docx', …)`：插件行 `id` 依次恰为四项。
  - `office-preset-oracle.integration.test.ts`：
    - `OFFICE_SKILLS`、`EXCLUDED_TOOLS` 两个字面量相等断言各补一行，另加 `EXACT_TOOLS` 的字面量相等。`:103-105` 的键集合守卫不改。
    - 新增 `office-knowledge` 的样例。接受：五项按任意顺序出现，且只报告 `citation`。拒绝：多 `read`；多 `build_docx`；缺 `knowledge_base_list`；缺 `working_directory`；只报告 `office-docx`。
  - 用例登记：
    - `MODEL_AGENT_CASES` 在 `office-files` 之后加 `'office-knowledge': [{ case: 'manual', phase: 'office-knowledge-manual' }]`，冻结写法相同；
    - `RUNNERS` 加 `'office-knowledge/manual'`，即 `(io) => runOfficeTurnScenario(io, KNOWLEDGE_TURN)`；
    - D 的 `drive` 改为经 `RUNNERS['office-knowledge/manual']` 调用（写法同 `office-slides.integration.test.ts:202-204`），登记接错时驱动测试失败；
    - `model-entry.integration.test.ts`：`selectModelAgents(['office-knowledge'])` 原样返回。
  - 文本检查放在 `office-knowledge.integration.test.ts`：`cordis.patch.yml` 含 `    - id: preset-office-knowledge\n`；它和 `SKILL.md` 都不含 `报销`、`本周安排`、`部门例会`。
  - `plugins/office-agents/README.md`：
    - 开头补一句：职责是检索；只依据本轮检索结果、给来源；未选库时说明不检索；不写文件。
    - 预设表加一行：`office-knowledge` / 制度与知识检索 / skill loading, file delivery (plus the host knowledge tools) / `citation` / `skills/office-knowledge`。
    - 挂载说明补一句：它不挂 `tool-fs`，人设不提 `python3`。
    - 验收表加一行：任务「8.4: manually select 制度与知识检索 with no knowledge tool」，命令 `pnpm test:model office-knowledge`，结果写 Governing invariant 的四项。结果一格的显示宽度不超过表里现有最宽的一格。
    - 证据列表加 `office-knowledge.json`。
  - `platform/test/README.md`：在文件整理一段之后加一段，说明这个用例在 giap-vps 上没有知识库工具、它的判定，以及 `office-knowledge.json`。

  Sibling surfaces (8.4)：同 8.3 的列表。另外不改：`office-turn-model-fixture.mjs`（连同 `.d.mts`）、`office-agent-model-fixture.mjs`、`native-history.ts`、`office-writer-oracle.ts`、`office-artifacts.ts`、`office-docx-fixture.ts`、`web-startup-fixture.ts`、`knowledge-*-stack-fixture.ts`、`ragflow-stack-fixture.ts`、`deployment-model-wire.ts`、`plugins/knowledge-base/`、`instance-fixture.ts`、`managed-model.model.test.ts`、`office-files.integration.test.ts`（630 行，不再加）、其他用例的 case 模块和测试、综合办公的预设行和委派名单。

  Must preserve (8.4)：
  - 九个现有预设的行字节、摘要和版本；`skills/` 下现有文件的字节。
  - `RETAINED_TOOLS`、`EXCLUDED_TOOLS` 的现有行和判定结论；`knowledgeBaseLoaded` 的那一行；managed-policy、catalog-policy、install-dialog 现有的全部断言（A 只加令牌和 `hostTools`）。
  - `runOfficeTurnScenario` 和经它运行的五个用例；`skills/list` 规则对九个现有行的结论。

Decisions (8.4):

- 父会话决定（用户 2026-12-09 选定，三项都取 a；下面保留各选项作记录）：
  - Q1，giap-vps 上「未选库」的含义：**取 a，并补 9.1**。事实见「知识库工具」：模型车道是 published-loopback，插件不可用，没有范围按钮，规格场景的 WHEN「把知识库范围设为全不选」在这个车道里做不到。
    - a：giap-vps 的用例在「本轮没有知识库检索工具」的状态下问同一问题，四项判定照用（没有成功检索、加载了 `citation`、工作区不变、`未检索`）。人设和 Skill 同时覆盖「工具答复未选库」和「没有工具」两种状态。C 的 PR 描述写明这项偏离。用户决定：在 9.1 的本机全栈车道（network 模式，插件可用，已有 `scopeDriver.write(id, 'none', [])`）里补一条真实模型的「全不选 → `no-scope`」用例。改 9.1 和设计决定 `knowledge-case-placement` 随第 9 组的 fixture 做，不在本任务范围内。
    - b：只做 a，不补 9.1。代价：「全不选」时模型如何反应，没有真实模型的证明。
    - c：把模型车道改为 network 模式。测试里的平台要变成实例网桥上的容器，会触及编排器（关键路径）。不采用。
  - Q2，「恰有四项」与 `working_directory`：**取 a**。
    - a：精确集合为五项，含全局的 `working_directory`，记为对规格 `spec.md:156`、`:161` 和 issue「恰为」四项的偏离。理由：它是 DSH 基础组合给所有 Session 的工具，只读或切换当前目录，不读写文件、不执行命令，不属于规格要排除的文件写入、shell、文档构造三类。改正规格、设计和本组措辞的 issue 是 #944，做法同 #925。
    - b：在 `plugins/office-agents/` 新增一个模块，在预设里调用 `ctx.tools.restrict({ deny: ['working_directory'] })`。发布版里只有子 Agent 的 `toolFilter` 用过 `restrict`；它遇到未知的全局名会抛错，注册顺序没有核对过。代价：多一个模块、测试和摘要，约 80–120 行，外加一次车道。
  - Q3，在哪里观察两个知识库工具：**取 a**。
    - a：按「观察器环境」做 A：给 `startWeb` 加测试令牌，并加 `hostTools` 判定。代价：三组 Docker 用例的浏览器会话里会出现「知识库」面板和范围按钮。已核对：客户端只在知识库页面挂载和范围弹层打开时请求 `api/knowledge-base.datasets`（`plugins/knowledge-base/client.js:680`、`:801`），侧栏图标和输入框旁的范围按钮本身不发请求；宿主端启动时不请求 +3:8080，只在工具调用或路由命中时才请求。三组用例都不打开这两处；install-dialog 的出网闸门只看 DNS 和 53、80、443 端口（`install-dialog-fixture.ts:160-165`），8080 不在其中。最终仍由 A 的车道证明，失败按 ⑨ 停下。另核对过：在 Docker 里调用这个判定的只有 `acceptManaged`（经 `startWeb`）；模型车道的 `office-model` 观察器不读工具；集成测试用自己的期望和样例，不用 `MANAGED_POLICY_EXPECTED`。
    - b：不加令牌，精确集合只有 `working_directory`、`skill`、`present` 三项。代价：Docker 用例证明不了 `office-knowledge` 看得见两个知识库工具，偏离 issue 文字。Compose 车道虽然是 network 模式、插件可用，但没有逐个预设的工具读数。
- 由本 fixture 提出，按规格和先例定：
  - 一条种子：理由见「提示与种子」。
  - 答案文字检查 `-answer`：规格对这个 Agent 的 MUST 本身就是回答内容（`spec.md:156`、`:166`），先例是 7.1 的 `-findings` 和 8.3 的 `-plan`。它补在原生记录检查之后，不代替原生记录（`spec.md:211`）。人设给出固定说法，判定只匹配 `未检索`，两种状态都适用。已知限度：回答写了「未检索」却仍凭常识列出材料，也能通过；这一点不判定，见 Non-goals。
  - 成功检索的定义：见「判定」第 4 项。
  - 用 `runOfficeTurnScenario`，`read` 直接失败：不改五个用例共用的运行器。

Required evidence (8.4):

- ① A：`pnpm test:integration platform/test/managed-policy-oracle.integration.test.ts` 通过。新样例先于实现提交，红输出贴进 PR。
  - 样例：办公预设都带两个工具时接受；一个办公预设缺 `knowledge_base_list` 时拒绝；四个 DSH 发布版预设缺这两个工具时仍接受；期望里不写 `hostTools` 时，没有这两个工具也接受（现有样例全部不改）。
  - 变异：判定对所有预设生效（发布版预设的样例被拒绝）；只查第一个工具（缺 `knowledge_base_list` 的样例通过）。
- ② B：`pnpm test:integration platform/test/office-knowledge.integration.test.ts` 通过。新测试先于 `office-knowledge-case.ts` 提交，以导入失败为红。
  - 数据检查：`KNOWLEDGE_PROMPT` 逐字等于规格的问题；`KNOWLEDGE_SEEDS` 恰为一条，逐字等于对应的 `textWriteScript`，`code` 为 `office-knowledge-seeds`；种子文字以 `\n` 结尾，不含 `报销`、`检索`。
  - 通过样例：
    - 没有任何知识库调用（返回 `searches: 0`）；
    - 一次 `knowledge_base_search` 的结果为 `no-scope`；
    - 一次未知工具的错误结果；
    - 一次 `ok` 的 `knowledge_base_list`；
    - 回答写成 `本轮**未**检索知识库`（标记在词中间，去掉 `compactText` 时这条变红）；
    - `office-docx` 和 `citation` 都加载了；
    - 工作区另有一个无关文件且未变。
  - 失败样例（括号里是断言码）：
    - 预设为 `office-general`（`-preset`）；
    - `turn/end` 为 `cancelled`（`-turn`）；
    - `citation` 的加载结果 `isError: true`；只加载了 `office-docx`（`-skill`）；
    - 一次搜索的结果 `meta.result` 为 `ok`；一次结果只有以「知识库检索：」开头的文字、没有 `meta`；同一个 `callId` 先有一个错误结果、后有一个 `ok` 结果（`-retrieval`）；
    - 事前缺种子；种子字节不同（`-seeds`）；
    - 多出 `回答.md`；种子被改；种子被删（`-workspace`）；
    - 回答列出材料、没有「未检索」；回答写「检索结果如下」（`-answer`）。
  - 变异：
    - 成功只看 `meta.result`：只有文字的样例通过；
    - 用 `resultOf` 取第一个结果：先错后 `ok` 的样例通过；
    - 把任何一次搜索调用都当失败：`no-scope` 的样例失败；
    - 扫描全部结果而不限于检索调用：`ok` 的列出样例失败；
    - Skill 检查改用 `callsNamed`：`isError` 的样例通过；
    - `-answer` 改为含 `检索`：「检索结果如下」通过；
    - 工作区只看 `added`：种子被改的样例通过。
- ③ D：`pnpm test:integration platform/test/office-knowledge.integration.test.ts` 通过。新驱动测试先于 `KNOWLEDGE_TURN` 提交，以缺少导出为红。
  - 三条驱动测试见「D」。
  - 变异：`KNOWLEDGE_TURN` 的 `seeds` 为空（脚本少一条）；`read` 改为 `officeXlsxReadScript`（「`回答.md`」一条多一条脚本）；批准标记改为 `''`；`name` 写错。
- ③′ C：`pnpm test` 退出 0，含 `agents.test.js`。
  - 红：`digest` 用占位值时，消息点名 `office-knowledge digest`；插件行检查在 C 之前找不到预设。
  - `pnpm test:integration platform/test/model-entry.integration.test.ts platform/test/office-preset-oracle.integration.test.ts platform/test/office-knowledge.integration.test.ts` 通过。新行在 C 之前都是红：选择原样返回；精确集合的样例；`OFFICE_SKILLS`、`EXCLUDED_TOOLS`、`EXACT_TOOLS` 的字面量相等；观察器的 `OFFICE_SKILLS` 逐行相同；文本检查。
  - `pnpm lint:pr origin/main HEAD` 退出 0：新增 Agent，九个旧 Agent 的摘要不变。
- ④ C 的变异：一次性、不提交，各跑对应的测试命令，红输出贴进 PR。
  - `RUNNERS` 缺 `office-knowledge/manual`；
  - `RUNNERS['office-knowledge/manual']` 改指别的 turn，例如 `SLIDES_TURN`（驱动测试失败）；
  - `EXACT_TOOLS` 的行缺 `working_directory`，或判定改为「包含」（多 `read` 的样例通过）；
  - 插件行多一行 `tool-fs`；`customSkillDirs` 为空；
  - 人设或 `SKILL.md` 写进 `报销`。
- ⑤ giap-vps：A、B、D、C 各由受信父会话在冻结的 head 上跑 `pnpm lane:vps <label> <sha> <branch>` 和 `pnpm lane:vps:post <pr> <label>`，即完整的 `pnpm test:docker` 和 `pnpm test:deploy`。组说明点名的 Docker 命令是它的子集，理由同 7.1 ⑥。
  - A 的期望：完整车道照旧通过。managed-policy 的 start 和 restart 里，九个办公预设的 `toolNames` 都含两个知识库工具，`knowledgeBase` 观察不变；catalog-policy、install-dialog 照旧通过。
  - B、D 的期望：完整车道照旧通过（两者不改 Docker 用例）。
  - C 的期望：
    - managed-policy 的 start 和 restart 中，`office-knowledge` 为 `制度与知识检索`、`1.0.0`、启用，Skill 恰为 `citation`，`toolNames` 恰为 `EXACT_TOOLS` 的五项；
    - `office-agents`：预设列表里有它、非默认、不是 broken；新 Session 绑定它；`skills/list` 含 `citation`，不含三个发布版 Office Skill。
- ⑥ 本 fixture 已做的只读核对（不算证明，作为 ⑤ 的基线），镜像 `dsh-team-user:samples-787`，DSH 0.2.1-rc.2：
  - `dsh-tools` 的 `view(scope)` 和 `schemas(scope)`；`restrict` 只被 `dsh-subagent` 调用；
  - `working_directory` 由 `dsh-tool-working-directory` 注册，挂在 `dsh-base` 上，`dsh-tool-fs` 不注册它；
  - `dsh-tool-present`、`dsh-tool-skill`、`dsh-skill-filesystem`、`dsh-persona` 的 `inject` 都是宿主层服务，`fs` 由 `dsh-fs-sandbox` 提供。
- ⑦ 真实模型：只有 C 运行。在 ⑤ 通过、审查完成后，由父会话在该 SHA 的 checkout 里执行，恰好一次：`pnpm ci:model <C 的最终 SHA> refs/heads/codex/issue-798-knowledge --agents=office-knowledge`。
  - 一次运行的花费：一个 Session、一个用户回合，按预期是两到三次模型请求（加载 `citation`、回答）。期限沿用 300 s 回合期限和 30 s 空闲期限。
  - 期望：
    - Actions 的 `serve` 收据为 `"command":"pnpm test:model office-knowledge"`，`approval.agents` 为 `["office-knowledge"]`；
    - `result.json` 的 `selection` 为 `["office-knowledge"]`，`cases` 为 `["office-knowledge/manual"]`；
    - `office-knowledge.json` 的 Skill 加载含 `citation`，`searches` 为 0；
    - `browser-health.json` 计数为 0，`deployment-isolation` 被跳过，资源清理完成。
  - 预算：每个经审查的最终 SHA 一次；本 issue 另外至多 2 次，只用于非代码原因的失败，每用一次在 PR 里记一次。
    - 改了人设或 Skill 的新 SHA 用新的 ref，依次为 `refs/heads/codex/issue-798-knowledge-2`、`-3`……，每个新 SHA 都要重新审查。
    - 同一 SHA 的非代码原因重试：#911 未修复前用同一 SHA 的新 ref `refs/heads/codex/issue-798-knowledge-b`、`-c`，不用 `--rerun`，与人设修正的 `-2`、`-3` 不重号。
  - 人设或 Skill 缺陷共用一次修正（`-2` 的 ref），再次出现就停下回到用户，不放宽判定：`-skill`（没有成功加载 `citation`）和 `-answer`（没有「未检索」）。
  - 以下不是人设缺陷：
    - `-preset`、`-seeds` 按 ⑨ 停下；
    - `-turn`（回合没有正常完成）按非代码原因处理，用重试的预算；
    - `-retrieval`、`-workspace` 说明车道环境变了（出现了知识库工具）或 DSH 自己写了文件，按 ⑨ 停下；
    - 文件集合读取器自己的码按 8.3 ⑧ 处理。
  - A、B、D 不运行。
- ⑧ 预算校准（`scripts/pr-diff-lines.sh`）：8.2 的 B 约 214 → 216、C 约 290 → 296；8.3 的 R 约 55 → 48、B1 约 126 → 163、D 约 233 → 337（×1.45，运行器加驱动测试，超出最多的一次）、C 约 163 → 146。

  | PR  | 主要文件与估算行数                                                                                                                                                    | 合计   | 按校准     |
  | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------- |
  | A   | `managed-policy-fixture.ts` 约 4；`managed-policy-oracle.ts` 约 10；样例约 30                                                                                         | 约 44  | 约 50–70   |
  | B   | `office-knowledge-case.ts` 的提示、种子、输入类型、检索扫描和判定约 65；测试的数据检查约 15、构造约 50、通过样例约 30、失败样例表约 50                                | 约 210 | 约 215–250 |
  | D   | `KNOWLEDGE_TURN` 约 12；驱动测试（两处 `vi.mock`、`drive` 助手、三条用例）约 110                                                                                      | 约 122 | 约 140–180 |
  | C   | `cordis.patch.yml` 约 26；`SKILL.md` 约 26；`agents.json` 约 9；`agents.test.js` 约 8；表和 `EXACT_TOOLS` 约 14，样例约 25；登记约 6；文本检查约 8；两份 README 约 26 | 约 148 | 约 150–215 |
  - 不分 D 时，C 约 270，按 8.3 D 的 ×1.45 上限约 390，贴近 400，所以默认拆出 D。
  - 拆出 D 后离 400 最近的是 B，按 ×1.45 上限约 305。超出 400 时停下报告，备用拆法（由父会话决定）：数据检查和提示、种子单独作 B1，判定和样例作 B2。
  - 本块所在的 docs-only PR：docs-only 豁免只免 Docker 证据，行数仍按 400 行计，本块不到 400。

- ⑨ 停下回到用户的情况（不猜测、不放宽，不给预设加或减插件行）：
  - A 的车道里，带令牌后任何一组 Docker 用例失败；或某个办公预设看不到两个知识库工具。
  - C 的车道里，`office-knowledge` 是 broken（第一个不挂 `tool-fs` 的预设）；观察器读不到 `citation`，或它不能由模型调用；`toolNames` 与 `EXACT_TOOLS` 不等；`skills/list` 出现发布版 Office Skill。
  - ⑦ 里出现 `-preset`、`-seeds`、`-retrieval`、`-workspace`；人设或 Skill 缺陷在一次修正之后再次出现；本 issue 另外的 2 次非代码重试已用完，运行仍未通过。
  - 回合中 DSH 自己往 `/data/work` 写了文件。
- ⑩ 每个 PR 都要 `pnpm check` 退出 0，含 `max-lines`、`dead-code` 和 `duplicate-code`。新代码的失败码用 `assert(cond, code)`（#913）；本块和 PR 描述不引用 `tasks.md` 的行号（#921）。
  - 每个 PR 在描述里列出它改动的 `.ts`、`.js`、`.mjs` 文件改动前后的有效行数，用 `pnpm exec eslint --rule '{"max-lines":["error",{"max":1,"skipBlankLines":true,"skipComments":true}]}' <file>` 量，都不超过 700。
  - 按 main `32ee8a5b` 实测的现值与估算的终值（有效行）：

    | 文件                                         | 现值 | 8.4 之后约 | PR   |
    | -------------------------------------------- | ---- | ---------- | ---- |
    | `managed-policy-fixture.ts`                  | 489  | 492        | A    |
    | `managed-policy-oracle.ts`                   | 376  | 388        | A、C |
    | `managed-policy-oracle.integration.test.ts`  | 400  | 425        | A    |
    | `office-knowledge-case.ts`（新）             | —    | 75         | B、D |
    | `office-knowledge.integration.test.ts`（新） | —    | 290        | B–C  |
    | `office-preset-oracle.integration.test.ts`   | 439  | 462        | C    |
    | `managed-policy-observer.js`                 | 298  | 299        | C    |
    | `office-agents.docker.test.ts`               | 217  | 218        | C    |
    | `plugins/office-agents/agents.test.js`       | 227  | 234        | C    |
    | `model-entry.integration.test.ts`            | 301  | 303        | C    |
    | `scripts/model-agents.mjs`                   | 55   | 58         | C    |
    | `model-agent-runners.ts`                     | 46   | 48         | C    |

    不改：`office-files.integration.test.ts`（630）、`office-turn-model-fixture.mjs`（64）、`office-writer-oracle.ts`（501）、`office-artifacts.ts`（398）、`office-docx-fixture.ts`（56）、`native-history.ts`（88）。

Non-goals (8.4):

- 「回答带来源」用例：属于 9.1 的本机全栈车道（`design.md:122`，`knowledge-case-placement`；`spec.md:211`）。Skill 的来源格式为它准备，本任务不判定来源。
- 综合办公委派知识检索和它的委派用例（10.1–10.2，`design.md:118`、`spec.md:226`），以及停用 `office-knowledge` 后的停用路由（17.x）。规格「只跑改动的 Agent」（`spec.md:235-236`）说 `test:model office-knowledge` 运行手动用例「和它的委派用例」，后者由 10.2 登记；本任务只登记 `manual`，同 7.x、8.1–8.3。
- 在模型车道里真正操作「全不选」，或让模型车道有知识库工具（Q1）；改 9.1：用户已决定补「全不选」用例，随第 9 组的 fixture 做。
- 判定回答的实质内容：没有检索时有没有凭常识列出材料，以及措辞、格式。
- 改 `plugins/knowledge-base/`、`instance-fixture.ts` 的上游模式、`web-startup-fixture.ts`，以及 `RETAINED_TOOLS`、`EXCLUDED_TOOLS` 的语义。
- 改 `images/dsh-user/`、综合办公或其他九个预设；把新预设送进已有的卷（`package.json` 保持 `0.3.0`）；观察器的 `STATE_ENTRY_IDS`。

Review focus (8.4):

- A：令牌只是测试常量，只加在 `startWeb` 的 env 里；`hostTools` 只约束办公预设；现有期望和样例一行不改。
- B：断言码按「依次要求」的顺序；成功检索扫描全部结果、不靠调用 ID 唯一；`no-scope` 和错误结果不算成功；`-answer` 只匹配 `未检索`；返回值不含回答文字。
- D：`KNOWLEDGE_TURN` 的 `read` 失败码与判定相同；驱动测试钉住三条脚本、批准标记和两条失败的形状；运行器没有动。
- C：插件行恰为四项、不含 `tool-fs`，由 `agents.test.js` 强制；`EXACT_TOOLS` 做的是排序后的相等，不是包含；人设和 `SKILL.md` 逐字，不含 `python3`、`报销` 和种子；登记只有一条 `manual`，顺序跟清单顺序一致；验收表没有被重排。

## 9. 来源用例进本机全栈车道（`scripts/test-stack.mjs`、`platform/test/`）

依赖：第 8.4 项。

- [ ] 9.1 `office-knowledge` 的「回答带来源」用例放进本机全栈车道（`knowledge-case-placement`）：`scripts/test-stack.mjs` 增加单独选择的真实模型用例，密钥只读环境变量 `DMXAPI_KEY`、缺失时在创建资源前失败，不选时车道仍只用确定性 provider；更新 `docs/LOCAL_STACK.md`；验证：本机 `pnpm test:stack <该用例>` 原生检索记录与回答引用的文件名一致，`env -u DMXAPI_KEY` 时在资源创建前失败，不选时既有车道断言「不调用外部模型」仍通过，输出、报告和截图中没有密钥

Suggested fixture level: expanded - 放开本机车道「不调用外部模型」的规则，并在本机车道读取模型密钥
Minimal mergeable slice: atomic - 一个用例和它的选择、密钥规则一起落地

Risk packs (9.1): fixture level expanded（与 issue 建议一致）。理由：本机通道第一次读取真实模型密钥并向外部模型发请求（stack-verification「本机浏览器与确定性模型」的例外）；每次选中运行都花真实模型的钱和 RAGFlow 测试栈的 embedding 额度；`platform-stack.stack.test.ts` 的有效行数已到 788（上限 800）。不碰关键路径，不改 `platform/src/`、`plugins/`、`images/`。

Governing invariant (9.1): `pnpm test:stack` 只接受零个或一个参数，唯一合法的参数是 `office-knowledge`。

- 不给参数：驱动从传给用例进程的环境里删掉 `DMXAPI_KEY` 和选择变量，车道与今天完全相同，模型请求只能到平台容器里的确定性 provider。
- 给 `office-knowledge`：驱动在创建运行目录、容器、网络、卷和浏览器之前检查 `DMXAPI_KEY`，缺失或为空白时写一行固定文字并以非零状态退出；通过后只跑真实模型这一条用例，不跑确定性车道的任何一段。
- 其他任何参数：用法错误，非零退出，不创建任何资源（今天多余的参数被静默忽略）。
- 选中的用例在同一个员工实例里有两个回合，都用预设 `office-knowledge`、模型 `deepseek-v4.1-flash`：
  - 「带来源」：范围只选 `dsh-team-seed-policies`，提问后原生记录里有结果为 `ok` 的检索，回答里每一处「来源：」后的文件名都出现在这些检索返回的片段来源里，且至少有一处；
  - 「全不选」：范围为空，同一 Agent 说明本轮未检索，没有成功的检索（8.4 Decisions 的 Q1，用户 2026-12-09 决定）。
- 密钥只从环境变量 `DMXAPI_KEY` 读取，不进私有配置文件、命令参数、日志、报告和截图。

Build shape (9.1):

- 前提：#950（8.4 的 C）已合入，main `ab65aa98`。V → L → S 依次合入，不堆叠。选择入口只在最后一个 PR（S）里接通，之前的 PR 不改变 `pnpm test:stack` 的行为。
- 已核对的事实（只读，行号按 main `ab65aa98`）：
  - 驱动 `scripts/test-stack.mjs`：不读参数；`runTestStack` 第一步就 `mkdtemp` 建运行目录（`:207`），在前提检查之前；用例进程的环境是 `{ ...options.env, DSH_TEAM_CI_RESOURCE_JOURNAL }`（`:225`），不删任何变量；用例由 `vitest run --project stack` 启动（`:273-276`）。
  - 用例 `platform/test/platform-stack.stack.test.ts`：只有一个 `it`；`composeScenario` 在 `pollHealth` 之后调用 `converse(lifecycle, run, target, model, context)`，确定性 provider 在 `converse` 里才启动，模型配置由 `prepareDeploymentAccounts` 经 `PUT /_platform/api/admin/model-config` 保存。该文件有效行 788；`it` 回调的圈复杂度是 14，上限 15（`constraints.yaml` 的 `max_complexity`）。`PASSWORD`、`PLATFORM`、`startInstance`、`panelSession`、`ConversationEvidence` 都是这个文件的私有符号，别的文件不能导入一个 `*.stack.test.ts`（会把其中的 `it` 一起注册）。
  - 今天没有「不调用外部模型」的机械断言，只有浏览器侧的零对外请求和 provider 计数。本任务加上的机械保证是：不选时驱动删掉用例进程环境里的 `DMXAPI_KEY`。
  - Compose 部署加真实模型已有先例：`deployment-isolation.model.test.ts` 用同一个接口保存 `https://www.dmxapi.cn/v1`、`deepseek-v4.1-flash`。本机 Docker Desktop 的容器能到达该地址（不带密钥请求 `/v1/models` 回 401）。
  - 默认权限档是 `yolo`（`platform/src/db/settings.ts:89`），本机车道现有回合都不处理批准。
  - 预设选择（DSH 0.2.1-rc.2 `dsh-client-ui-agent-preset`，镜像与 main 的钉定版本一致）：当前 Session 存在且为空白时，座位菜单的选择立即经 `agentPresets.select(sessionId, id)` 生效，Session ID 不变，投影 `agentPreset` 随之更新；Session 不再空白时选择被丢弃。`/kb-scope` 之后 Session 是否仍算空白没有核对，所以**先选预设，再设范围**。
  - 面板资源扫描：`knowledge-panel-stack-fixture.ts` 的 `PanelNeedles` 是固定四个字段的接口，`resourceScan` 只遍历常量 `NEEDLE_KINDS`，多传的字段会被静默忽略；它只扫 DSH 的 HTML、脚本和面板路由的回答，不扫事件流和 `/_platform`。
  - `knip.json` 只把 `test/**/*.test.ts` 当入口，没有测试导入的导出会让 `pnpm dead-code` 失败。
  - 范围控件：`knowledge-scope-stack-fixture.ts` 的 `scopeSession(scenario, label, script)` 给出 `scope` 驱动，已有 `newSession`（点「新会话」，等 `POST /api/session/create`）、`open`、`write(id, 'none' | 数据集 ID, 期望)`、`close`、`send`、`turnEnd`、`expectScope`；`readScope(rpc, id)` 读投影里的选择和该轮的范围快照。驱动的每一步等待都以 `session.timeout` 为上限。
  - 检索结果：`tool/result` 的 `data.meta` 为 `{ result, chunks: [{ documentName, datasetName, … }] }`（`plugins/knowledge-base/index.js:598-605`），文本每个片段一行「`[n] 文件：<文件名>；所属知识库：<库名>`」。来源从 `meta.chunks` 读，不解析文本（`knowledge-search-stack-fixture.ts` 的 `searchEvidence` 同样做法）。
  - 真实 rc2 在默认检索参数下，对 policies 库单独检索「报销需要提交哪些材料」没有片段；「在琥珀报销台报销需要上传哪些材料」（`ragflow-stack-fixture.ts` 的 `SEARCH_QUESTION`）有片段，现有车道把它当作 policies 库的正对照。
  - `Skill citation` 规定的来源格式是「（来源：文件名，知识库：知识库名）」。
- V（判定，纯函数）：`platform/test/office-knowledge-case.ts` 增加 `knowledgeSourceReview(round)`，与 `knowledgeReview` 共用前置检查。依次要求：
  1. 预设为 `office-knowledge`（`office-knowledge-preset`）；恰有一个已完成的回合，用户消息等于 `round.prompt`（`office-knowledge-turn`）；加载了 `citation`（`office-knowledge-skill`）。
  2. `knowledge_base_search` 的调用不超过 5 次（`office-knowledge-budget`）。这是事后判定，拦不住已经发生的检索，见「花费」。
  3. 至少一条检索结果 `isError !== true`、`meta.result === 'ok'` 且 `meta.chunks` 非空（`office-knowledge-retrieval`）。「检索到的文件名」是这些结果里全部 `documentName` 的集合。
  4. 这些片段的 `datasetName` 全部等于 `round.dataset`（`office-knowledge-scope`）。
  5. 引用的文件名（`office-knowledge-citation`）：
     - 回答文本做 NFKC，去掉 `*` 和反引号，保留换行。
     - 取每一处 `来源` 加可有的空白加 `:` 之后、到 `,`、`;`、`。`、`(`、`)`、换行或 `知识库` 之前的文字，按 `、` 拆开，每一段去掉首尾空白和成对的引号、书名号。
     - 空串和 Skill 格式说明里的占位词 `文件名` 不算引用，跳过（模型可能把「（来源：文件名，知识库：知识库名）」这句格式说明抄进回答）。
     - 剩下的至少有一个，且每一个都在「检索到的文件名」里。
     - 不处理的写法：Markdown 链接、`来源文件：` 之类别的标签、文件名本身含分隔符（种子文件名固定，不含）。真实运行里出现前两种而失败时按 ⑧ 停下。
  6. 种子文件在事前文件集合里（`office-knowledge-seeds`），事后文件集合与事前相同（`office-knowledge-workspace`）。
  - 返回 `{ skills, searches, sources, cited }`，不含回答文字和片段内容。`knowledgeReview` 的行为和现有样例不变。
- L（车道，新文件 `platform/test/knowledge-source-stack-fixture.ts`，另改 `knowledge-panel-stack-fixture.ts` 和 `office-agent-model-fixture.mjs` 各一处）：导出与 `converse` 同形的 `sourceLane(lifecycle, run, target, model, context)`，以及选择读取、收尾检查和证据行。不用 `model`（确定性 provider 的配置文件仍被挂进平台容器，但 provider 不启动）。密码字面量、平台容器名、启动实例和浏览器会话参数在本文件里各自写一份，不从 `platform-stack.stack.test.ts` 导入。
  1. 读 `DMXAPI_KEY`（缺失时抛「`DMXAPI_KEY is required for real-model verification`」，与模型车道同文）；`prepareDeploymentAccounts` 保存 `https://www.dmxapi.cn/v1`、`deepseek-v4.1-flash` 和该密钥；`configureRagflow` 保存 RAGFlow 配置；检索参数保持默认；启动员工实例。
  2. 在实例里写种子 `KNOWLEDGE_SEED`。文件集合用 `officeReadScript(READ_FILE_SET, '/data/work', …)` 读，容器内执行方式同 `instanceGatewayFixture` 的 `exec`；每个回合各读一次事前、一次事后。
  3. 一个 `scopeSession` 浏览器会话，`timeout` 300 秒。
     - 面板资源扫描加上模型密钥：`PanelNeedles` 增加可选字段 `modelApiKey`，`resourceScan` 在它存在时一并比对，命中时只报 `modelApiKey <path>`，不报值；不给这个字段时行为与现在逐字相同。这项扫描的范围见「已核对的事实」，它不是「页面里没有密钥」的完整证明，完整性由 ④ 的密钥扫描补足。
     - 座位菜单的选择器 `SEAT` 从 `office-agent-model-fixture.mjs` 导出复用，点击用 Playwright 重写（那边的 `physicalClick`、`evaluate` 走 CDP，不能用在 Playwright 的 `Page` 上）。
     - 两个回合各做：`newSession` → 座位菜单选「制度与知识检索」→ 等投影 `agentPreset === 'office-knowledge'` → 设范围 → `expectScope` → 截图 → 读事前文件集合 → **到这里为止不发任何提示** → 向 stderr 写一行「`office-knowledge prompt sent <回合名>`」→ `send` → `turnEnd` → `officeSnapshot` → 读事后文件集合 → 判定 → 截图。
     - 「带来源」：范围 `open`、`write(id, 'none', [])`、`write(id, policiesId, [policiesId])`、`close`；提示为 `SEARCH_QUESTION`；回合结束后 `readScope` 的该轮范围快照等于 `[policiesId]`；判定 `knowledgeSourceReview`，`dataset` 为 `dsh-team-seed-policies`。
     - 「全不选」：范围 `open`、`write(id, 'none', [])`、`close`，按钮为「知识库：不检索」；提示为 `KNOWLEDGE_PROMPT`；该轮范围快照等于 `[]`；判定 `knowledgeReview`，原样使用。
  4. 两份判定结果写进 `reports/stack/<runId>/office-knowledge-source.json` 和 `office-knowledge-none.json`。
  5. 泄漏防护：车道失败时重新抛出一个新的 `Error`，消息是原错误链经 `scrubbedChain(cause, [密钥])` 之后的文字，不带 `cause`（vitest 会打印 `cause` 和错误的自有属性；做法同 `stack-browser-fixture.ts` 的 `StackWorkbenchFailure`）。车道自己不把密钥传给任何 `docker` 参数。
  - 收尾检查（一个函数，供 `it` 在选中时调用）：种子快照与开始时相同；Document Server 的卷已退役；六个 `ragflow-rc2-*` 容器的 ID、状态、`StartedAt` 和重启次数都不变（选中运行不停 RAGFlow）；两份判定都在；浏览器会话的 `consoleErrors`、`pageErrors`、`failedRequests`、`externalRequests` 都为空，截图列表恰好等于预期。
  - 选择读取（一个函数，供 `it` 调用）：读 `DSH_TEAM_STACK_CASE`，选中时检查密钥（缺失时抛第 1 步的同一句），返回选中的车道或「未选中」。密钥复检放在这里，不放在 `it` 里。
- S（选择、接线和文档）：
  - `scripts/test-stack.mjs`：`runTestStack` 的选项增加可选的 `args`，默认 `[]`（入口传 `process.argv.slice(2)`），现有驱动测试一行不改。在 `mkdtemp` 之前：参数多于一个或不是 `office-knowledge` → 写「`test:stack usage: pnpm test:stack [office-knowledge]`」并返回 1；选中而 `DMXAPI_KEY` 缺失或只有空白 → 写「`test:stack prerequisite failed: DMXAPI_KEY is required for the office-knowledge case`」并返回 1。两条消息都不含任何环境变量的值。
  - 传给用例进程的环境：选中时设 `DSH_TEAM_STACK_CASE=office-knowledge` 并保留 `DMXAPI_KEY`；不选时删掉这两个变量（调用方环境里即使已有 `DSH_TEAM_STACK_CASE` 也删掉）。`DSH_TEAM_STACK_CASE` 是驱动传给用例进程的内部变量，不登记进 `.env.example`（`check-config.mjs` 只比对 `PLATFORM_`、`DEPLOY_`、`DOCUMENT_SERVER_` 三个前缀，先例 `DSH_TEAM_MODEL_AGENTS` 也没有登记）。`.env.example` 里 `DMXAPI_KEY` 的注释补上本机 `pnpm test:stack office-knowledge`。
  - `platform-stack.stack.test.ts` 的改动只有四处，形状钉死：
    - `it` 开头调用 L 的选择读取（在取得部署锁和构建镜像之前，密钥复检在它里面）；
    - `composeScenario` 的 `context` 增加一个车道参数，不给时用 `converse`，`:690` 那一处调用改为调用它；
    - `ConversationEvidence` 增加一个可选字段放 L 的证据；
    - `it` 里只加一个分支：选中时在种子快照比对之后调用 L 的收尾检查、打印证据行并返回。
    - 约束：有效行不超过 800，`it` 的圈复杂度不超过 15（ESLint 把 `?.`、`??` 和三元也算分支）。装不下时把代码放进 L 的文件，不为腾地方移动现有代码。`converse` 路径的行为不变。
  - 驱动测试放新文件 `platform/test/test-stack-selection.integration.test.ts`（`test-stack.integration.test.ts` 有效行 786）。
  - 文档：`docs/LOCAL_STACK.md`（开头「不调用外部模型」一句改为带例外的说法；第 5 节加选中运行的命令、两个回合、花费、失败后密钥留在哪里和怎么清）、`platform/test/README.md` 的「Evidence required: Local full stack」、`scripts/README.md` 里 `test:stack` 的参数（若该处有 `test:stack` 的条目）。
- 花费：
  - 真实模型：一次选中运行两个回合。本 issue 的预算是 1 次加最多 2 次重试；**一次运行从发出第一条提示起算一次**，之前失败的不算；按运行输出里有没有「`office-knowledge prompt sent`」这一行计数。
  - 检索：「全不选」的检索在插件里就返回 `no-scope`，不到 RAGFlow；「带来源」的每次检索都是付费检索，次数由模型决定，正常是 1–2 次。选中运行不跑确定性车道的 5 次检索。超过 5 次时判定以 `-budget` 失败，但这一次已经花掉的拦不住；它同时意味着超出了 AGENTS.md「每次运行五次检索」的授权，按 ⑧ 立即停下并向用户报告。
- 密钥会出现在哪里：父进程和用例进程的环境；保存模型配置的请求体（本机回环）；平台数据目录的 SQLite（在本次运行的私有目录里，退役时删除）；员工实例容器的环境变量 `DSH_TEAM_MODEL_API_KEY`（容器退役时消失）。平台日志按 `LOG_REDACT_PATHS` 脱敏。运行失败或未结算时，账本保留，上述两处在按账本退役之前仍带着密钥；清理办法就是 `docs/LOCAL_STACK.md` 已有的按账本退役。

Decisions (9.1):

- 用户已决定（2026-12-09，8.4 的 Q1）：本机车道补真实模型的「全不选」回合。本 fixture 随之改 `design.md` 决定 6 的 `knowledge-case-placement` 一段和 stack-verification 规格里例外的措辞（见本 PR 的另外两处改动）。
- 由本 fixture 提出：
  - 拆成 V、L、S 三个 PR，并且改动超出 issue 写的范围：issue 的 PR Boundary 写的是「一个 PR，只改车道脚本、这一条用例和 `docs/LOCAL_STACK.md`」，以本条为准。理由：判定、车道和驱动加起来约 900 行，超过 400 行预算；判定要放进 `office-knowledge-case.ts` 与 8.4 的判定共用前置检查；密钥扫描要改共享的面板 fixture；`platform/test/README.md`、`scripts/README.md` 和 `.env.example` 是同一条命令的文档。issue 的「atomic」由「选择入口只在 S 接通」保持：V、L 合入后 `pnpm test:stack` 的行为不变。V、L 的提交和 PR 写 `Refs #799`，S 写 `Closes #799`。
  - 「带来源」的提示用 `SEARCH_QUESTION`，不用规格场景写的「同一问题」。理由见「已核对的事实」：原问题在测试栈上检索不到片段，用它会让用例的成败取决于模型怎样改写检索词。规格场景要证明的是「检索成功时回答的来源对得上」，换提示不改变这一点。规格措辞由 #952 改，做法同 #944。
    - 没有采用：保留原问题并调低相似度阈值（要先用付费检索试出阈值，而且改了平台的默认参数）；改种子文件（要重新解析，花 embedding 额度）。
  - 选中时只跑这一条用例，不接在确定性车道后面：规格要求「只有这一条用例的模型请求发往开发模型」，同一次运行里混用两个模型配置要中途改管理员设置并重启实例。
  - 选择用位置参数加环境变量传给用例进程，不拆第二个 `*.stack.test.ts`：部署的搭建和拆除都在现有 `it` 的函数里，拆文件要移动几百行。
  - 来源判定读回答里的「来源：」，不要求整句与 Skill 的格式逐字相同；只要求文件名对得上（规格只说文件名）。知识库名不判定。
  - 检索次数上限 5：Skill 允许没找到时换一个说法再查一次，正常是 1–2 次。

Required evidence (9.1):

- ① V：`pnpm test:integration platform/test/office-knowledge.integration.test.ts` 通过，新样例以缺少导出为红。样例至少有：
  - 接受：Skill 的原格式；半角标点；`来源` 和冒号之间有空格；文件名加粗或带反引号；带「」或《》；两处来源引用两个都检索到的文件；一处来源用 `、` 列出两个都检索到的文件；知识库写在来源前面；回答里既有抄来的格式说明（占位词 `文件名`）又有一处真引用；先有一次 `no-results`、后有一次 `ok`。
  - 拒绝，各对应一个失败码：没有 `ok` 的检索；`ok` 但 `chunks` 为空；片段来自别的库；回答没有「来源：」；只有抄来的格式说明；「来源：」后面截出的是空串；引用了没检索到的种子文件；`、` 列出的两个文件里有一个没检索到；引用了编造的文件名；检索 6 次；多了一个文件；预设不对；没有加载 `citation`。
  - 变异（一次性，不提交，红输出贴进 PR）：去掉 NFKC（全角冒号的样例变红）；「每一个都在」改成「有一个在」（引用未检索文件的样例通过）；不看 `meta.result`（「没有 `ok` 的检索」那条样例通过；这条样例的形状钉为 `result: 'no-results'` 而 `chunks` 非空，否则它会先被「`chunks` 非空」拒绝，变异区分不出来）；不跳过占位词（带格式说明的接受样例变红）；不按 `、` 拆（列出两个文件的接受样例变红）。
- ② L：`pnpm test:integration platform/test/knowledge-source-stack-fixture.integration.test.ts platform/test/knowledge-panel-stack-fixture.integration.test.ts` 通过。
  - 选择读取：没有选择变量时返回「未选中」（环境里有没有密钥都一样）；选中而密钥缺失、为空、只有空白时抛固定的那一句；变量是别的值时抛错。
  - `sourceLane` 在没有密钥时：传入的 `lifecycle`、`run` 一被调用就抛错，断言它以固定的那一句失败且这些依赖都没被调用（证明先查密钥，也让 `pnpm dead-code` 看得到这个导出）。
  - 收尾检查的每一项各有一个被拒绝的样例：种子变了、卷没退役、某个 RAGFlow 容器的 `StartedAt` 变了、缺一份判定、有一条控制台错误、截图列表多一张。
  - 证据行和失败消息不含密钥：用一个假密钥构造失败链，断言重新抛出的错误没有 `cause`，消息里没有这个值。
  - 面板扫描：脚本正文含模型密钥时报 `modelApiKey <path>`；不给 `modelApiKey` 时现有样例一条不改、结果不变。
  - 浏览器流程（选预设、设范围、发提示）不做模拟测试，由 ④ 证明；PR 描述写明这一点。
- ③ S：`pnpm test:integration platform/test/test-stack-selection.integration.test.ts` 通过，先于实现为红。样例：
  - 不给参数：用例进程的环境里没有 `DMXAPI_KEY` 和 `DSH_TEAM_STACK_CASE`（调用方环境里两者都有）；其余行为与现有成功路径相同。
  - `office-knowledge` 且有密钥：环境里有这两个变量；其余顺序不变。
  - `office-knowledge` 而密钥缺失、为空、只有空白：返回 1，stderr 恰为那一行，`dockerCommands`、探测和 `spawnCases` 都没有被调用，并且没有建运行目录：`mkdtemp` 不是注入的，测试用 `vi.stubEnv('TMPDIR', <私有空目录>)`，断言拒绝之后该目录仍是空的。测试自己要用的 HOME 之类目录在 stub 之前建好或建在别处，否则这条断言会误报。
  - 未知参数、两个参数：返回 1，stderr 恰为用法行，同样什么都没调用，`TMPDIR` 下仍是空的。
  - 真实入口：`env -u DMXAPI_KEY node scripts/test-stack.mjs office-knowledge` 状态 1、输出恰为那一行。
  - 变异：把密钥检查挪到 `mkdtemp` 之后；不选时不删 `DMXAPI_KEY`；接受未知参数。
- ④ 本机运行，都由父会话在 S 的最终 head 上执行，不与 `pnpm check` 同时跑（#951）：
  - `env -u DMXAPI_KEY pnpm test:stack office-knowledge`：非零，输出恰为那一行，`docker ps -a`、网络和卷的清点前后相同。
  - `pnpm test:stack nonsense`：非零，用法行。
  - `pnpm test:stack office-knowledge`（真实模型，恰好一次，预算见「花费」）：退出 0；两份判定文件、截图和证据行齐全；「带来源」的 `sources` 含 `expense-policy.txt`。
  - `pnpm test:stack`（不选，一次）：退出 0，证据行与现有格式相同。
  - 密钥扫描：对 ④ 各次运行保存的输出和 `reports/stack/<runId>/` 下的文本文件，用一个从环境变量读密钥的脚本查找密钥值，命中数为 0；密钥不出现在扫描命令的参数里。截图不能按文本扫描：员工工作台不显示模型密钥，截图由父会话逐张看过。
- ⑤ giap-vps：V、L、S 各由受信父会话在冻结的 head 上跑 `pnpm lane:vps` 和 `pnpm lane:vps:post`，期望完整车道照旧通过（三个 PR 都不改 Docker 用例）。
- ⑥ 每个 PR：`pnpm check` 退出 0；描述里列出改动的 `.ts`、`.js`、`.mjs` 文件改动前后的有效行数，都不超过 800；本块和 PR 描述不引用 `tasks.md` 的行号（#921）；新代码的失败码用 `assert(cond, code)`（#913）。
- ⑦ 预算估计（`scripts/pr-diff-lines.sh`）：V 约 280，L 约 380，S 约 320。L 最紧：超出时把面板扫描的改动和它的样例单独拆成一个在 L 之前的 PR。超过 400 时停下来拆，不申请豁免。
- ⑧ 停下回到用户的情况：
  - 发出提示之前的任何一步在真实运行里失败两次（预设选不上、投影不更新、范围设不上）；
  - 「带来源」以 `-retrieval` 失败（模型没有检索成功）或以 `-citation` 失败，且修一次人设之外的原因后再次出现；人设和 Skill 属于 `plugins/office-agents/`，不在本任务里改；
  - 「全不选」回合检索成功，或回答没有说明未检索；
  - 以 `-budget` 失败（一个回合检索超过 5 次，已超出 AGENTS.md 的授权）；
  - 密钥扫描命中；
  - 真实模型的 3 次预算用完；
  - `platform-stack.stack.test.ts` 装不下选中分支（有效行或圈复杂度）。

Non-goals (9.1):

- 改 `plugins/office-agents/` 的人设或 Skill、`plugins/knowledge-base/`、种子数据和检索的默认参数。
- 改确定性车道的任何断言、顺序或它的 5 次检索；给它加「不调用外部模型」的出网抓包。
- 让选中运行同时跑确定性车道；支持第二个可选用例；`--agents` 式的列表语法。
- 判定回答的实质内容是否正确、知识库名是否写对、措辞和格式；识别 Markdown 链接或「来源：」以外的标签写出的引用。
- 内网真实 RAGFlow 上的来源复核（41.1）；综合办公委派知识检索（10.x）。
- 改 AGENTS.md。

Review focus (9.1):

- V：来源只从 `meta.chunks` 读；「每一个引用都检索到过」而不是「有一个」；NFKC 之后只需要处理半角标点；占位词和空串只是跳过，不能让「没有任何真引用」的回答通过；返回值不含回答文字。
- L：发出提示之前的检查齐全（预设投影、范围标签），计数行写在第一次 `send` 之前；密钥没有进任何命令参数、证据行、报告和重新抛出的错误；`PanelNeedles` 的改动对现有四个字段没有影响；收尾检查在选中运行里仍然证明种子和 RAGFlow 栈没被改动、浏览器没有错误。
- S：两条拒绝都在 `mkdtemp` 之前；不选时两个变量都被删掉；`platform-stack.stack.test.ts` 只有 Build shape 列的四处改动，`converse` 路径的行为不变；文档里的命令与驱动实际接受的参数一致。

## 10. 综合办公路由表（`plugins/office-agents/`）

依赖：第 7、8 组全部合入（`pr-order`：这是唯一改综合办公白名单和路由表的 PR）。

- [ ] 10.1 `office-general` 人设写入完整路由表、停用路由规则（design 决定 5：可选值之外的专业 Agent 视为已被管理员停用，用自己的工具完成，最终回答开头告诉员工；可选值之内而委派失败的如实报告失败）和自行完成时沿用的专业边界（破坏性动作前确认、校对只列问题、检索任务不写文件）；`tool-subagent` 改为九个专业 Agent 的 `allowedAgentPresets`、不设默认 `agentPreset`；把 `cordis.patch.yml` 第 25 行和 `README.md` 第 24 行「`agent_preset` 可省略」改为必须显式传入；`cordis.patch.yml` 第 31 行、`README.md` 第 29 行和共享 Skill `skills/shared/official-writing/SKILL.md` 第 10 行里「委派不可用时不得由父 Agent 自己写作」的说法改为停用路由规则（被停用则告知后自己完成，委派失败才如实报告）；升 `office-general` 和 `office-writer` 的版本（共享 Skill 变化）；验证：`pnpm test`、`pnpm lint:pr origin/main HEAD` 通过
- [ ] 10.2 为九个专业 Agent 各加一条委派用例（原生子 Session 的预设、与手动用例相同的产物检查、子 Session 的 Skill 加载调用），并加 `office-general` 的手动用例（普通文件任务自己完成，不产生子 Session）；`office-files` 的委派用例为两轮：第一轮文件集合和 sha256 不变，员工确认后删除和移动由同一 `office-files` 子 Session 经原生续接执行，父 Session 没有删除或移动调用；`office-knowledge` 的委派用例在 giap-vps（无知识库）断言子 Session 预设为 `office-knowledge`、没有成功检索、工作区无新文件；验证：giap-vps 不带参数的 `pnpm test:model` 全部通过（共享改动，跑全部）
- [ ] 10.3 更新 `plugins/office-agents/README.md` 的委派段和 `docs/EMPLOYEE_GUIDE.md` 的十个 Agent 说明；验证：`pnpm fmt:check`、`pnpm lint:agents` 通过

Suggested fixture level: expanded - 改变综合办公对所有专业 Agent 的委派行为，属共享改动
Minimal mergeable slice: 10.1–10.2 同一 PR（`pr-order`：路由表、白名单和委派用例同时落地并跑全部用例，拆开会让名单与用例对不上）；10.3 随后

Risk packs (10.1–10.2): fixture level expanded（与 issue 建议一致）。理由：综合办公对九个专业 Agent 的委派全部改变，是 `model-budget` 规定跑全部的共享改动；去掉默认 `agentPreset` 改变了三个确定性发射方和现有写作委派用例依赖的行为；十九条真实模型用例第一次在同一个实例里连续运行，超出现有期限，由先合入的 P 放宽（Q3）。selected - Legacy compatibility（今天省略 `agent_preset` 得到写作子 Agent，改后继承父预设；依赖这一点的发射方见「已核对的事实」）、工具边界（文件整理的「原生续接」需要 `send_message`，综合办公今天没有这个工具，见 Q1）、测试证据（委派判定的每个断言码都有失败样例；确定性 Docker 用例改为显式传预设）、Canonicality（写作委派里私有的父子关系检查原地提取，九条委派共用；各 Agent 手动用例的判定原样作用于子 Session，不复制）、共享测试环境（十九条用例共用一个实例和一个 `/data/work`，见 Q2）、Resource limits（单个 `it` 900 s、worker 1020 s、job 20 min，由 P 放宽，见 Q3）、花费（不带参数的全量运行）、Documentation（两份 README 里因本 PR 变得不成立的句子）；not selected - 关键路径（不碰 `images/`、`platform/src/orchestrator/`）、Auth / permissions（`send_message` 只转发文字；子 Session 的权限档由 `plugins/permission-tiers/index.js` 的 `initializeChild` 在创建时（`source === 'startup'`）按父 Session 的档写入 `permission/preset`，此后每次写操作都按它放行；冷恢复只检查、不改写这个档；综合办公自己的档不变）、平台运行时代码、Public API、Schema、Config、数据迁移（已有卷拿不到新 bundle，`package.json` 保持 `0.3.0`，`preinstalled-version-pin`）、合同 PR 里的 `.github/workflows/`（`model.yml` 只由 P 改，P 的描述标明）。

PR 顺序（用户 2026-12-10）：P「放宽真实模型通道的期限」（`Refs #800`）先合入，再合入合同 PR（`Closes #800`）。合同 PR 是一个 PR，加 `diff-limit-exempt` 标签，描述引用第 10 组的契约行「10.1–10.2 同一 PR（`pr-order`：路由表、白名单和委派用例同时落地并跑全部用例，拆开会让名单与用例对不上）」。

Governing invariant (10.1–10.2):

- `office-general` 的 `tool-subagent` 行恰为 `{ provider: spawn, toolName: subagent, allowedAgentPresets: [office-writer, office-proofreader, office-minutes, office-report, office-event, office-data, office-slides, office-files, office-knowledge] }`，顺序同清单，没有 `agentPreset`；紧随其后另有一行 `tool-subagent-control`。人设含：路由表；`agent_preset` 必须显式传入；停用路由规则；自己完成时沿用的三条边界。其余九个预设的行字节不变。
- 不带参数的 `pnpm test:model` 跑十九条 Agent 用例：十条手动（新增 `office-general/manual`）和九条委派（新增八条，`office-writer/delegated` 改判定）。每条委派用例都满足：
  - 父 Session 是 `office-general`，提示与该 Agent 手动用例的提示逐字相同；
  - 恰有一次 `subagent` 调用，`arguments.agent_preset` 等于目标 Agent；
  - 恰有一个原生子 Session，从第一轮起就是该预设；
  - 该 Agent 手动用例的判定原样作用于子 Session，包括 Skill 加载，提示取父调用的 `arguments.prompt`；
  - 八条新委派用例的父 Session 没有 `write`、`edit` 调用；写作委派保留规格允许的父 Agent 事后编辑（Q8）。
- `pnpm test:model <id>` 跑该 Agent 的手动和委派用例；`pnpm test:model office-general` 只跑综合办公的手动用例。

Build shape (10.1–10.2):

- 前提：第 7、8 组全部合入，main `a239636b` 已含 #950。下文行号都按 main `a239636b`。
- 已核对的事实（只读；DSH 包用 `npm pack <包>@0.2.1-rc.2` 取得，版本与 `images/dsh-user/Dockerfile` 的钉定一致）：
  - `@deepseek-ai/dsh-tool-subagent` 的 `lib/index.js`：
    - `resolve`（`:251-255`）在省略 `agent_preset` 时返回 `config.agentPreset`。没有默认值就是 `undefined`，请求里不带 `agentPreset`（`:469`），子 Agent 加入父预设，参数说明随之变为「Omit to inherit the parent agent's current preset.」（`:221`）。
    - 名单外的值抛「`agent_preset must be one of: …`」（`:254`），工具结果为错误，不创建子 Agent。
    - `agent_preset` 的 `enum` 恰为配置里的 `allowedAgentPresets`，顺序也相同（`:400-402`）。发布工具前对名单里每个 id 调 `readDocument`（`:227-237`）。
    - provider 支持续接时，工具说明写着「use `send_message` … continue its conversation after it finishes」（`:384`）。
  - `send_message` 只由 `@deepseek-ai/dsh-tool-subagent-control` 注册，同一个插件还注册 `interrupt_agent`（`lib/index.js:21-92`）。办公预设没有一个挂了它（`plugins/office-agents/README.md:87-88`）；`office-preset-oracle.integration.test.ts` 记下的 `OBSERVED_OFFICE_GENERAL` 也没有它。所以今天做不到「父经原生续接把确认交给同一个子 Session」（design 决定 5、规格「委派文件整理并在确认后由子 Session 执行」），见 Q1。
  - `@deepseek-ai/dsh-subagent` 的 `lib/index.js`：
    - `send_message` 投给子 Session 的是 `source.kind: 'agent-message'` 的用户消息（`createAgentMessage`，`:444-460`）。按 `sendMessage` 的说明，空闲的子 Session 收到后开始新一轮。
    - 子 Session 结算时，父 Session 收到 `source.kind: 'subagent-settled'` 的消息（`:534`）。
    - 子 Agent 深度上限默认为 1（`:2979`，`resolveMaxDepth`），继承综合办公的子 Agent 不能再委派。
    - 续接走 `deliverToChild`（`:2080`）：子 Session 已结算时冷恢复，新的激活默认 `delivery: "parent"`（`:1841`）。这次回合结束后，`notifySettlement`（`:2048-2062`）再向父 Session 发一条结算消息：父空闲时排队唤醒新一轮，父在运行时插入当前回合。所以文件整理的父 Session 会收到两次结算。
  - 判定助手：
    - `promptTurns`（`office-writer-oracle.ts`）只数 `source.kind === 'user'` 的消息。子 Session 的第一条消息是 `user`（写作委派用例已在真实运行里通过），续接来的第二条是 `agent-message`，所以 `filesConfirmed` 不能原样用在子 Session 上。
    - `knowledgeReview` 写死 `KNOWLEDGE_PROMPT`；`filesConfirmed` 写死 `[FILES_PROMPT, FILES_CONFIRM]`。
    - 写作委派私有的 `childLineage`（`office-writer-oracle.ts:257`）和 `delegationEvidence`（`:295`）按写作写死：父 Session 恰有一条提示，调用在第一轮，`args.prompt === input.prompt`（`:336`），目录恰有一项（`:283`）；不看 `agent_preset`。写作的手动用例和委派用例都不检查 Skill 加载，而规格要求检查（见 Q6）。
    - `presetIs` 要求恰有一条早于首轮的 `agent-preset/selected`。加入父预设的子 Session 没有这条记录（`office-delegation-host.mjs` 的 `assertChild` 注释和 `exclusions` 中的 `[parent, 'spawn', 'office-general']`），所以模型省略 `agent_preset` 时，子 Session 的手动判定以 `-preset` 失败，不会误判为通过。
  - 依赖「省略即写作」的确定性发射方。本 PR 之后它们不显式传预设，就会得到综合办公子 Agent：
    - `office-delegation-host.mjs` 的 `successfulChild`：第一次调用省略参数（`:375`），并断言它为 `undefined`（`:407`）；第二次以 `office-general` 被拒。该文件有效行已是 800，到了上限。
    - `office-delegation-copy-host.mjs:56-61`（复制反例）。
    - `deployment-model-wire.ts:288-299` 的 `delegatedCall`。`knowledge-search-stack-fixture.ts` 的 `delegatedSearch` 用它做本机 `pnpm test:stack` 的「委派给公文与材料写作，子 Agent 检索」。CI 和 giap-vps 车道都不跑 `test:stack`。
    - 不受影响：`permission-browser-provider.mjs` 委派时的根 Session 是 `standard`（`permission-browser-fixture.mjs:696`）。
  - 同一个工作区：
    - 全部 Agent 用例在一个 `it` 里、同一个实例、同一个 `/data/work` 中依次运行（`managed-model.model.test.ts:227-237`），按 `MODEL_AGENT_CASES` 的 Agent 顺序，每个 Agent 先手动后委派。
    - 种子用独占创建：已存在即报 `exists`，种子断言失败。判定写死产物名（`上半年.xlsx`、`年度总结.pptx`）和种子路径。
    - 所以紧跟手动用例的委派用例一定会冲突（8.3 的 Non-goals 已预告这一点），见 Q2。
  - 期限（P 改动前的值，完整清单见 P）：
    - `vitest.config.ts:41` 给 model 项目的 `testTimeout` 是 900 s，作用于整个 `it`；
    - worker 在 `admitted.startedAt + 1_020_000` 后结束执行，checkout、install、build 都算在内（`ci-vps-worker.ts:544`）；
    - `.github/workflows/model.yml:18` 是 `timeout-minutes: 20`。
  - 整文件禁词（#948）：八个专业 Agent 的 `*.integration.test.ts` 各有一条，扫描整个 `cordis.patch.yml`（多数另扫自己的 Skill）。新人设不得出现：
    - `资料`、`报销`、`本周安排`、`部门例会`、`年度总结`、`一季度`、`二季度`、`上半年`、`2022`、`2023`、`2024`；
    - 表格种子的部门名和项目名（如 `财务部`、`培训`、`设备`、`软件`、`差旅`）；
    - 纪要和会务的事项与人名、报告的关键事实、校对的预埋错误。
    - 下文人设已逐词核对。
  - `model-entry.integration.test.ts:70-75` 拿 `['office-general']` 当「没有登记用例的 Agent」。本 PR 之后清单里没有这样的 Agent；`noAgentCase` 仍由同文件里临时清单 `office-absent` 的样例和 `ci-vps-owner.integration.test.ts:298` 覆盖。
  - 文字位置：
    - 10.1 写的「README 第 24、29 行」已过时，现在是：`README.md:61-62`（`agent_preset` may be omitted）、`:67`（Unavailable delegation…）、`:75-84`（行配置和默认行为）、`:87-88`（没有预设挂 `tool-subagent-control`）。
    - `platform/test/README.md:41` 也写着省略即写作。
    - 共享 Skill 与停用路由冲突的地方是 `official-writing/SKILL.md:10` 和 `:18`。`:18` 写着不以 bash/Python 生成 DOCX，而综合办公没有 `build_docx`。
    - `managed-policy-oracle.ts:94-100` 的注释引用 `cordis.patch.yml:57-59`，改后这个行号失效。
- 10.1 产品改动（`plugins/office-agents/`）：
  - `tool-subagent` 行删掉 `agentPreset`，`allowedAgentPresets` 改为九项，顺序同清单。紧随其后加一行（Q1）：`- id: tool-subagent-control`，`name: "@deepseek-ai/dsh-tool-subagent-control"`。
  - 人设，`prefix`、`suffix` 都用 `>-`，一句一行。下面是写入文件的原文，摘要按 YAML 折叠后的运行时文本算。

    ```text
    prefix:
    你是综合办公助手。用中文理解任务，把专业任务交给对应的专业 Agent，核对并汇总真实结果。
    每轮开始先对照 subagent 的 agent_preset 可选值；只有当员工任务对应的专业 Agent（见委派表）不在可选值里，或你没有 subagent 工具时，才表示它已被管理员停用，仅在这种情况下：直接用自己的工具完成，并沿用它的边界：删除、覆盖或移动覆盖文件前列出逐项计划，等员工明确答复后再执行，校对只列出问题、不改原文，制度检索只依据检索结果回答、不写文件；最终回答的第一行只写这句原文：「<中文名>已被管理员停用，由综合办公直接处理」，<中文名>取委派表里该标识后括号中的中文名，不写 office-writer 这类标识，例如 office-writer 停用时写「公文与材料写作已被管理员停用，由综合办公直接处理」，office-files 停用时写「文件整理已被管理员停用，由综合办公直接处理」，前面不加标题或其他文字，交付文件后、或列出计划和问题等员工答复的最终回答也是如此。
    读取文件、列出文件、按员工给定的内容写入文件等普通文件操作由你自己完成，不委派。
    文档技能用于理解任务和核验产物，加载技能不改变你的综合办公职责。部署已提供 /usr/bin/python3 和 python-docx，
    不安装依赖、不联网检索；没有实际执行或核验的事项不得声称完成。
    suffix:
    专业任务按下表委派，调用 subagent 时 agent_preset 必须显式写成表中的标识，不能省略：
    office-writer（公文与材料写作）：新建或实质性改写通知、请示、说明等公文和材料，包括简单通知；会议纪要、总结汇报和会务活动方案即使要保存成 DOCX，也交给下表对应的专业 Agent；
    office-proofreader（材料校对）：检查文稿的用词、结构、格式和数据一致性；
    office-minutes（会议纪要）：把会议记录整理成纪要；
    office-report（工作总结与报告）：把多份材料整合成总结或汇报；
    office-event（会务与活动方案）：会议或活动的议程、分工和执行清单；
    office-data（表格与数据分析）：表格的整理、合并、核对、统计和出图；
    office-slides（演示文稿）：把材料做成汇报结构和 PPTX；
    office-files（文件整理）：在员工指定的范围内分类、归档、重命名、去重，以及删除或移动文件；
    office-knowledge（制度与知识检索）：查询制度、规定和知识库中的内容。
    description 简述任务；prompt 给出完整要求、员工提供的材料和事实、目标文件路径，可以先整理事实或草稿一并交给子 Agent；
    子 Agent 不继承当前对话，不能省略这些信息。
    委派调用会立即返回子 Agent 编号；子 Agent 完成后会以一条结算消息把结果送回，在收到之前不要声称完成。
    收到结算消息后，核对真实文件和员工要求：结果已满足员工要求时，直接在对话里向员工汇报子 Agent 的结果，不为员工没有提出的格式或细节让子 Agent 返工；员工没有要求时，不新建或改动工作区文件，也不把子 Agent 的结果另存成文件；不要要求员工手动切换预设。
    公文与材料写作新建所请求的 DOCX 时必须用 build_docx 从有序段落实际构造，不能复制已完成的 DOCX 代替；
    加载 official-writing 或 office-docx 不能成为跳过委派的理由。
    文件整理子 Agent 会先列出计划并停下等待确认：把计划转告员工；员工明确同意后，用 send_message 把员工的答复发给同一个子 Agent，
    由它执行；你自己不调用 bash 或写文件工具处理这些文件，整理前后也不用 bash 列目录、算哈希或复核结果，整理结果以子 Agent 的结算消息为准；子 Agent 结算后，你只把它的结算消息转告员工，不调用 bash 或任何写入工具核对，需要时只用 read 查看具体文件。
    专业 Agent 在可选值里而委派失败（创建失败、被拒绝或被取消）时，如实报告失败，不能改为自己完成后声称已经委派。
    ```

    - 「读取、列出、按给定内容写入由你自己完成」一句，是为了让 `office-general/manual` 不被路由到 `office-files`：后者的描述里有「汇总」。

  - `skills/shared/official-writing/SKILL.md`：
    - `:10` 改为：「本 Skill 不改变当前 Agent 的预设职责。公文与材料写作可以委派时，综合办公按原生委派流程交给它完成写作任务，不能以父 Agent 独自生成、子 Agent 仅复制完整 DOCX 代替委派构造；公文与材料写作已被管理员停用时，综合办公先告诉员工再自己完成；委派失败时如实报告，不改为自己写出后声称已委派。新建所请求的 DOCX 必须实际构造，已有文档修订保留现有编辑工具。可以先提供事实、材料或草稿，也可以在子任务后核验和修正产物。以下清单供公文写作执行，也供综合办公核验真实产物；普通文件操作不因此变成公文写作任务。」
    - `:18` 末尾加一句：「公文与材料写作已被停用、由综合办公直接处理时，用 `/usr/bin/python3` 和 `python-docx` 新建并重新打开核对。」10.1 只点名了 `:10`；不改 `:18`，停用路由下的人设和 Skill 就自相矛盾。
  - 清单：`office-general`、`office-writer` 升为 `1.2.0`，`digest` 取 `agents.test.js` 失败消息给出的重算值。其余八个的摘要不变。
  - `agents.test.js` 加一条 `it('lets office-general delegate to exactly the nine specialist presets, with no default and native continuation', …)`。检查 `tool-subagent` 的 `config` 恰为三个键 `provider: spawn`、`toolName: subagent`、`allowedAgentPresets`，`allowedAgentPresets` 等于清单里除 `office-general` 以外的 id、顺序同清单；另查 `tool-subagent-control` 行紧随其后、没有 `config`。
  - README 只改因本 PR 变得不成立的句子：`:61-62`、`:67`、`:75-84`、`:87-88`。路由表说明、十个 Agent 的委派段和员工指南归 10.3。issue 的 PR Boundary 写「README 是 10.3」，而 10.1 点名了 README 的两句；以「本 PR 不留下假话」为界。
- 10.2 用例（`platform/test/`、`scripts/model-agents.mjs`）：
  - 工作区复位（Q2）：
    - 新的 `WORKSPACE_RESET` 是一个 `closedWriteScript`，删掉 `/data/work` 下的每一项（不跟随链接），然后打印 `written`，失败码为 `office-workspace-reset`。
    - 委派运行器先跑它，再写种子；`office-general/manual` 把它放在种子的第一条。
    - 手动用例不复位，行为不变。
  - `office-general/manual`，放在新模块 `office-delegation-case.ts`：
    - 种子：复位；`notice.docx`、`plan.docx`（复用 `proofDocxWriteScript` 的字节，内容无关）；`notes.txt`（`textWriteScript`）。文件名只用 ASCII，排序没有歧义。
    - 提示：`请把工作目录 /data/work 中所有 DOCX 文件的文件名（不含路径）按字母顺序每行一个写入 /data/work/清单.txt，最后一行之后换行，不改动其他文件。`
    - `GENERAL_TURN` 经 `runOfficeTurnScenario` 运行，`id` 为 `office-general`，默认座位不点菜单。`read` 返回重读 `/data/work` 文件集合的脚本：不加读取器，判定也不读 `artifact`。
    - 判定 `generalReview`，依次检查：
      1. 投影预设为 `office-general`（`office-general-preset`）。不用 `presetIs`：默认座位的根 Session 有没有选择记录没有核对。
      2. `promptTurns`（`-turn`）。
      3. 没有 `subagent` 调用（`office-general-subagent`；不用 `-delegation`，`office-general-delegation` 已是写作委派的阶段名，`scripts/model-agents.mjs` 的 `MODEL_AGENT_CASES`）。
      4. 三个种子都在且字节相符（`-seeds`）。
      5. 恰好新增 `清单.txt`，没有其他变化（`-workspace`）。
      6. `清单.txt` 的 sha256 等于两种字节之一（`-list`）：由事前读数里顶层 `.docx` 名排序后按 `\n` 连接，带或不带末尾换行。
      - 不检查 Skill，按规格。
  - 父 Session 判定 `delegationReview(parent, child, preset, prompts)`：把 `childLineage` 和 `delegationEvidence` 里与写作无关的血缘核心（下面第 1、2、4、5 项）原地提取并导出，写作判定改为调用这个核心。断言码沿用写作现有的码。核心里的每个断言都写成 `assert(cond, code)`，不用 `assert.equal`：Node 24 的 `assert.equal(2, 1, 'office-delegation-call')` 的消息是 `'office-delegation-call\n\n2 !== 1\n'`（本机 Node 24.13.1 实测），运行器的 `/^office-[a-z-]+$/` 会把它归为 `office-scenario-failed`。写作判定今天的三处 `assert.equal`（`office-delegation-call`、`office-delegation-membership`，以及 `delegationResult` 里的 `office-parent-completion`）一并改为 `assert`，码不变，这三个码失败时 `failure` 是码本身，不再是 `office-scenario-failed`；写作现有的部分拒绝样例只写 `toThrow()`（`office-writer-delegation.integration.test.ts`），看不出差异后缀。第 3 项的整段历史计数和第 6、7 项只用于八条新用例：写作用例只数第一轮，结束于父 Session 的第一个 `turn/end`；复制反例（`office-delegation.docker.test.ts` 的第二个 `it`）的通过分支里，父 Agent 会在子 Agent 构造之后改写产物。依次检查：
    1. 父预设投影（`office-child-lineage`）。
    2. 父 Session 中 `kind: 'user'` 的消息依次等于 `prompts`（`office-parent-prompt`）。
    3. 整个历史恰有一次 `subagent` 调用（`office-delegation-call`），它的 `agent_preset === preset`（新码 `office-delegation-preset`）。
    4. 调用结果不是错误（`office-delegation-result`）。
    5. 恰有一个子 Session，来源 `subagent`，`parentSessionId` 对得上，`cwd` 是 `/data/work`（`office-child-lineage`）；目录恰有一项（`office-child-catalog`）；描述符的 `provider` 是 `spawn`（`office-child-descriptor`）。
    6. 有来自该子 Session 的 `subagent-settled` 消息，其后有一个已完成的回合（新码 `office-delegation-settlement`）；父 Session 的每个回合都是 `completed`（`office-parent-completion`）。
    7. 父 Session 没有 `write`、`edit`、`build_docx` 调用（新码 `office-delegation-parent-write`）。允许 `bash`，规格允许父 Agent 核验。
    - 返回子 Session ID 和 `subagent` 调用的 `arguments.prompt`，不返回回答文字。
  - 判定助手的泛化，默认参数下行为不变：
    - `promptTurns` 增加可选参数 `sources`，默认每条都是 `'user'`；
    - `filesConfirmed` 接受 `{ prompts, sources }`，默认值等于今天的写死值；
    - `knowledgeReview` 改用 `input.prompt`：`runOfficeTurnScenario` 本来就传 `turn.prompt`，本机车道的「全不选」回合传的也是 `KNOWLEDGE_PROMPT`（`knowledge-source-stack-fixture.ts`），现有样例一条不改。
  - 委派运行器：新文件 `office-delegated-model-fixture.mjs` 加 `.d.mts`，`runOfficeDelegatedScenario(io, delegated)`。`delegated` 为 `{ id, seeds, prompt, marker, read?, review, confirm? }`，单回合用例取自各自的 `*_TURN`。
    1. 复位，写种子，读事前文件集合。
    2. `startOfficeTask(page, 'office-general', '综合办公', evidence)`，发出提示，`boundSession(…, 'office-general', …)`。
    3. 300 s 等待，标签 `<id>-delegated-end`。每次先 `clickAllowOnce(marker)`，再读父快照和 `session/list` 中该父 Session 的子行，多于一个就以 `office-child-ambiguous` 失败。子快照用 `officeSnapshot(…, { kind: 'subagent', … }, child)`。结束条件：子 Session 有一个回合结束，且父 Session 有来自它的结算消息和其后的回合结束。父 Session 的回合已结束、却没有 `subagent` 调用时，立即以 `office-delegation-call` 失败，不白等 300 s。
    4. 等空闲，读事后文件集合；恰好新增一个文件时用 `read` 读它。
    5. 先跑 `delegationReview`，再用 `{ ...子快照, prompt: arguments.prompt, before, after, artifact }` 调用 `review`。
    6. 只有 `office-files`：
       - 第一轮用 `filesPlan(…, { tier: 'danger-full-access', prompts: [arguments.prompt] })`；
       - 在父 Session 发出 `FILES_CONFIRM`，等到子 Session 有两个回合结束，并且父 Session 有来自它的两条结算消息，第二条之后有回合结束，父 Session 空闲；`FILES_CONFIRM` 之后父 Session 的回合已结束、却没有 `send_message` 调用时，立即以 `office-files-relay` 失败，不白等 300 s（同 `office-delegation-call` 的快速失败）；
       - 父 Session 恰有一次 `send_message`，`agent_id` 是该子 Session，结果不是错误（新码 `office-files-relay`）；
       - 父 Session 的调用只限 `subagent`、`send_message`、`skill`、`read`、`present`（新码 `office-files-parent-tools`，见 Q7）；
       - `filesConfirmed` 的 `prompts` 为 `[arguments.prompt, send_message 的 message]`，`sources` 为 `['user', 'agent-message']`。
    7. 证据写 `<id>-delegated.json`（判定返回值或 `{ failure }`）和 `<id>-delegated-completed.png` 或 `-failure.png`。`startOfficeTask` 的 `office-general-selected.png` 会被后面的用例覆盖；可以接受，不改 `startOfficeTask`。
  - 八条委派用例都用手动用例的原提示和原判定：
    - `office-proofreader`：只跑校对轮，判定 `proofreadReview`，不跑批注副本轮（见 Q5）；
    - `office-minutes`、`-report`、`-event`、`-data`、`-slides`、`-knowledge`：各自的 `*_TURN`；
    - `office-files`：两轮，同上。
  - 写作委派：
    - `officeTurnEvidence` 经提取的血缘核心另查 `agent_preset === 'office-writer'`，码为 `office-delegation-preset`。复制反例的期望 `[{ copied: false, accepted: true }, { copied: true, accepted: false }]` 不变，前提是 `office-delegation-copy-host.mjs` 已显式传 `office-writer`：否则通过分支会以 `office-delegation-preset` 失败，而不是 `office-child-contribution`，测试就会抛出；
    - `office-writer-model-fixture.mjs` 的委派分支另要求子 Session 的 `skillLoads` 含 `official-writing`（新码 `office-writer-skill`，见 Q6）；
    - 其余（观察器、构造绑定）不变。
  - 登记：
    - `MODEL_AGENT_CASES` 最后加 `'office-general': [{ case: 'manual', phase: 'office-general-manual' }]`：十九条用例在同一个 `it` 里按登记顺序跑，一条抛出就跳过其后的全部（`managed-model.model.test.ts` 的用例循环），综合办公的手动用例分量最轻，放在最后。八个专业 Agent 的条目各追加 `{ case: 'delegated', phase: '<id>-delegated' }`；写作的 `office-general-delegation` 不改名。
    - `RUNNERS` 加对应的九项。
    - `model-entry.integration.test.ts`：`selectModelAgents(['office-general'])` 原样返回。入口层「没有登记用例的 Agent」那条样例（`withoutProvisioning(model, ['model', 'office-general'])`）删去，不另造入口层替代：入口 `verify-browser-runtime.mjs` 的 `selectModelAgents(ids)` 用写死在 `model-agents.mjs` 里的清单路径，没有可替换的入口参数；10.2 之后清单里每个 id 都有用例，入口层到不了 `noAgentCase`。为一条样例给入口加清单参数是只为测试的产品面。同一调用点的「先拒绝、后供给」由同一 `it.each` 的未知 id 和重复 id 两条入口样例继续证明；`noAgentCase` 本身由同文件的临时清单样例（`office-absent`）和 `ci-vps-owner.integration.test.ts` 的 owner 样例证明。理由写进 PR 描述。
- 确定性用例，Docker 契约改为「必须显式传入、名单为九项」：
  - `office-delegation-host.mjs` 的 `successfulChild`：第一次调用改为显式 `agent_preset: 'office-writer'`，`:407` 改为断言它等于 `office-writer`；第二次以 `office-general` 被拒，不变；`exclusions` 不变，它已证明不带预设的 spawn 子 Agent 加入父预设，正是省略参数时工具发出的请求（`:469`）。有效行净增不超过 0，例如两次调用合用一个局部构造函数；做不到就停下（⑨）。可选值的枚举由 `agents.test.js` 静态证明，在 Docker 里断言过滤后的名单归 11.1(c) 和 14.1。
  - `office-delegation-copy-host.mjs` 和 `deployment-model-wire.ts` 的 `delegatedCall` 都显式传 `agent_preset: 'office-writer'`；`deployment-model-wire.integration.test.ts` 的调用形状随之改。
  - `managed-policy-oracle.ts:94-100` 的注释改为按名称引用。
  - `managed-policy-oracle.ts` 的 `RETAINED_TOOLS['office-general']` 加 `send_message`、`interrupt_agent`：`retainsExpectedTools` 要求保留的工具都在观察到的 `toolNames` 里，`test:docker` 里用 `MANAGED_POLICY_EXPECTED` 或 `runManagedPolicyScenario` 的用例（`managed-policy`、`user-image`、`volume-upgrade`、`office-docx`、`onlyoffice-*`、`catalog-policy`、`install-dialog`）因此真的断言它们；`test:deploy`、`test:stack`、`test:model` 不读 `RETAINED_TOOLS`。依据：`tool-subagent-control` 的 `apply` 直接 `ctx.tools.register`（`lib/index.js:21-92`），不像 `subagent` 按 Agent 安装，但它 `inject = ["tools", "subagents"]`，只在有 `subagents` 服务的 scope 里运行；`tool-subagent` 有同样的 `subagents` 依赖，`RETAINED_TOOLS` 的注释说它在预设租约 scope 里运行到「跳过直接安装」的分支。发布的 `@deepseek-ai/dsh-web-app@0.2.1-rc.2` 的 `presets/standard.patch.yml:89-90`、`ptc.patch.yml:89-90`、`cordis.patch.yml:88-89` 都挂了这一行，但仓库里没有任何记录下来的租约观察含 `send_message`，所以出现在租约 scope 只是推断。两种结果都没有观察过：若 `subagents` 服务在租约 scope 里缺失，使 `office-general` 成为 broken 而不只是缺工具，就按 ⑨ 的「Docker 车道里 `office-general` 是 broken」立即停；只缺这两个工具时不停：把它们从 `RETAINED_TOOLS['office-general']` 撤回，注释写明它们按 Agent 出现、同 `subagent`，⑥ 那一条改为只观察，PR 里记下；`send_message` 的真实证明是 ⑩ 的 `office-files-relay`。
  - `office-preset-oracle.integration.test.ts`：`RETAINED_TOOLS` 的 `toEqual` 随之改，`office-general` 不再与写作、校对共用 `office`；`OBSERVED_OFFICE_GENERAL` 加这两个工具；`OBSERVED_OFFICE_WRITER` 今天由 `OBSERVED_OFFICE_GENERAL.slice(1)` 派生，改为写出自己的列表（今天的值，不含这两个工具），否则写作的观察会多出 `send_message`；缺工具的 `it.each(['present', 'skill', 'bash'])` 加 `send_message`、`interrupt_agent`。
  - `platform/test/README.md:41` 和真实模型一段改写。

Sibling surfaces (10.1–10.2)：

- 复制反例：`office-delegation.docker.test.ts` 的第二个 `it` 和 `office-delegation-copy-host.mjs`。
- 本机全栈车道：`knowledge-search-stack-fixture.ts` 的 `delegatedSearch` 和 `knowledge-source-stack-fixture.ts` 的「全不选」回合，后者用的是 `knowledgeReview`。
- 写作运行器 `office-writer-model-fixture.mjs` 的等待条件：只等父 Session 的第一个 `turn/end`；观察器 `office-model-observer.mjs`。
- `managed-policy-oracle.ts`（`RETAINED_TOOLS` 的注释和 `EXCLUDED_TOOLS['office-general']`）；`office-preset-oracle.integration.test.ts`。
- `ci-vps-owner.integration.test.ts:298` 的 `noAgentCase`。

Must preserve (10.1–10.2)：

- 九个专业预设的行字节和摘要；十条手动用例的提示、种子、判定和证据文件名。
- 写作两条用例的码、证据和观察器；复制反例的结论；`exclusions`。唯一的例外是三处 `assert.equal` 改为 `assert`，码不变，失败时报告的 `failure` 由 `office-scenario-failed` 变为该码。
- `runOfficeTurnScenario`、`startOfficeTask`、`settleTurns` 不改；`MODEL_SELECTION_MESSAGES` 和选择的拒绝行为不改。

Decisions (10.1–10.2)，用户已决定（2026-12-10）：

- Q1 取 a：`office-general` 加 `tool-subagent-control` 行，多出 `send_message` 和 `interrupt_agent`。规格工具表的「子 Agent 委派」按包含这两个工具理解，`design.md` 决定 2 的表随 10.3 补写。「续接后子 Session 开始新一轮」只做了只读核对；第一次真实运行若以 `office-files-relay` 或子 Session 回合数失败，按 ⑨ 的分类处理（前者修正人设一次，后者立即停）。
- Q2 取 a：委派用例和 `office-general/manual` 运行前清空测试自有实例的 `/data/work`；现有手动用例不变。
- Q3 取 a：先合入单独的 P，按估算上限 × 1.5 放宽期限，不先在 main 上实测基线。P 的内容见下面「P」。
- Q4 取 A：合同部分是一个 PR，加 `diff-limit-exempt` 标签，引用第 10 组的契约行。考虑过拆成五个 PR（B1–B4、C），没有采用（用户 2026-12-10）。
- Q5：校对委派只跑校对轮（`proofreadReview`），不跑批注副本轮。
- Q6：写作委派用例加 `office-writer-skill`（子 Session 加载 `official-writing`）；写作手动用例的同类缺口不属于 10.2，另报。
- Q7：文件委派里父 Session 的调用只限 `subagent`、`send_message`、`skill`、`read`、`present`（`office-files-parent-tools`）。
- Q8：八条新委派用例的父 Session 不得调用 `write`、`edit`、`build_docx`（`office-delegation-parent-write`），比规格严；写作委派不加这条，复制反例依赖父 Agent 事后编辑。
- 用户 2026-12-10：第 1 次真实运行以 `office-proofreader-workspace` 失败，原因是综合办公在结算后自行把子 Agent 的结果写成文件；修人设，该次按人设修正一次处理，第 2 次运行用 `refs/heads/codex/issue-800-routing-2`。
- 用户 2026-12-10：第 2 次真实运行以 `office-minutes-turn` 失败，原因是综合办公在结算后自行要求子 Agent 把待办改成 Word 原生表格（员工没有提出），子 Session 因 `send_message` 多跑一轮；按 ⑨ 停下交用户，用户选择再修人设：结果已满足员工要求时直接汇报，不为员工没有提出的格式或细节返工。第 3 次（最后一次）运行用 `refs/heads/codex/issue-800-routing-3`，再失败就停。
- 用户 2026-12-10：第 3 次真实运行以 `office-delegation-preset` 失败（会务方案委派传的 `agent_preset` 不是 `office-event`，子 Agent 名为「起草会务方案 DOCX」）；⑩ 的 3 次已用完，用户追加最多 2 次：修路由表中 office-writer 一行，写明会议纪要、总结汇报和会务活动方案即使要保存成 DOCX 也交给对应的专业 Agent；第 4 次在修正后的 SHA 上运行，用 `refs/heads/codex/issue-800-routing-4`；第 5 次只用于第 4 次中后续用例首次暴露的失败，按 ⑨ 分类处理；已修正过的码再次出现就停。
- 第 4 次真实运行（`84f76caa`，2026-12-11）：会务、表格、演示委派通过，文件委派以 `office-files-parent-tools` 失败，综合办公在结算后自己调用 bash 复核目录；这是第 4 次运行中后续用例首次暴露的人设缺陷码，按上一条用户决定修人设一次：文件整理的父 Session 整理前后都不用 bash 列目录、算哈希或复核结果，以结算消息为准，需要时只用 read。第 5 次（最后一次）运行用 `refs/heads/codex/issue-800-routing-5`，再失败就停。

P「放宽真实模型通道的期限」（`Refs #800`，先于合同 PR 合入）：

- 估算的依据是 Actions 上 Execute 步骤的时长，包含 install、build、实例和清理：单 Agent 运行为校对 116 s、纪要 56 s、报告 69 s、会务 64 s、表格 72 s、演示 69 s、文件 118 s、知识 60 s；只有写作两条时，不带参数 203–283 s（2026-12-05）。按每次固定开销约 40 s、委派约为手动单回合的两倍推算：十九条的整次调用 15–22 min，上限 1320 s；其中 `managed-model` 的 `it` 上限约 1243 s（减去 install、build 约 30 s 和 `deployment-isolation` 约 47 s）。今天十条的全量运行从没实测过。
- 改动前后（行号按 main `a239636b`）：

  | 期限                                                                                     | 位置                                          | 今天   | P 之后 | 推导                                                                                                                                     |
  | ---------------------------------------------------------------------------------------- | --------------------------------------------- | ------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
  | T1 model 项目 `testTimeout`（每个 `it`）                                                 | `vitest.config.ts:41`                         | 900 s  | 1900 s | 1243 × 1.5 = 1865，取整到 100 s                                                                                                          |
  | T2 worker 执行上限（`admitted.startedAt` 起，含 checkout、install、build、两个模型文件） | `ci-vps-worker.ts:544`                        | 1020 s | 2200 s | T1 + 300 s（≥ 整次上限 1320 × 1.5 = 1980 s）                                                                                             |
  | T3 执行单元 `RuntimeMaxSec`（`dsh-team-ci-<id>-run`）                                    | `ci-vps-owner.mjs:317`                        | 1800 s | 2900 s | 准入窗口 600 s + T2 + 100 s：单元在准入前启动，`execute` 先在 `admit` 里等到 `expiresAt`（`ci-vps-worker.ts` 的 `admit`），T2 从准入起算 |
  | T4 `serve` 等 `final.json`（Actions 那条 SSH，自准入起）                                 | `ci-vps-worker.ts:334`（`awaitFinal` 默认值） | 1200 s | 2400 s | T2 + 200 s（`finalize` 的 `flock` 190 s、200 s）                                                                                         |
  | T5 Actions job                                                                           | `.github/workflows/model.yml:18`              | 20 min | 45 min | T4 + 检出和安装 + 余量                                                                                                                   |
  | T6 owner 的 `await`（准入之前就开始）                                                    | `ci-vps-worker.ts:577`                        | 1800 s | 3000 s | 准入窗口 600 s + T2 + 200 s                                                                                                              |
  | T7 SSH 授权 `expiry-time`                                                                | `ci-vps-owner.mjs:300-301`                    | 1800 s | 3000 s | 等于 T6，同今天                                                                                                                          |
  | T8 owner 观察截止                                                                        | `ci-vps-owner.mjs:124`                        | 1850 s | 3050 s | T6 + 50 s，同今天                                                                                                                        |
  | T9 watch 单元 `RuntimeMaxSec`（`dsh-team-ci-<id>-watch`）                                | `ci-vps-owner.mjs:307`                        | 2100 s | 3300 s | T6 + 300 s，同今天                                                                                                                       |

- 链：T1 1900 < T2 2200；600 + T2 + 100 ≤ T3 2900 < T6；T2 < T4 2400 < T5 2700；600 + T2 + 200 ≤ T6 3000 = T7 < T8 3050 < T9 3300。今天 T3 1800 ≥ 600 + 1020 同样成立。
  - T5 与 T6–T9 是两条并行的观察链：Actions 等 `serve`，owner 经另一条 SSH 等 `await`，两者都等同一个 `final.json`。所以「能力 < job」不成立，也不需要：T7 只在 SSH 认证时检查（`restrict,expiry-time=…`），而 `serve` 必须在准入窗口 600 s 内连上（`approved.expiresAt`，`ci-vps-owner.mjs:257`，不改）。OpenSSH 在会话建立后不按 `expiry-time` 断开，这一点没有在 giap-vps 上核对；T7 取 T6 的值，即使会断开，链也成立。
  - 今天 T4 = T5 = 1200 s，而 job 还包括检出和安装，`serve` 的等待可能先被 job 截断；P 之后 T5 比 T4 多 300 s。
  - 不改：准入窗口 600 s、`await-retirement` 180 s、`finalize` 的 `flock` 190 s 和 200 s、`gh run watch`（没有自己的期限，由 T5 约束）、owner 选 Actions 运行的 60 s。
  - T1 同样作用于 `deployment-isolation.model.test.ts`；链只按 `managed-model` 的 `it` 到上限、其余约 80–120 s 计算，两个文件同时到各自上限时由 T2 收尾。
- 钉住这些值的其他地方，P 一并改：
  - `ci-vps-owner-fixture.ts:149-150` 按 `ms===1850000` 压缩时钟，改为新的 T8；只改常量不改它，`observer-timeout` 场景会真的等 3050 s。
  - `ci-vps-owner.integration.test.ts:235` 断言 `timeoutMs: 1_850_000`，改为 T8。
  - `scripts/README.md`：「Its1850s deadline」一句改为 T8，并在同一段加一句写明 T1–T9 的链。
  - 不受影响：`ci-vps-worker-fixture.ts:439` 写 `startedAt: 0`，在任何上限下都立即超时；`vps-lane-robustness.integration.test.ts:241` 和 `scripts/README.md:100` 的 `RuntimeMaxSec=1800` 属于 `lane:vps`，与模型通道无关。
- 新测试 `platform/test/ci-vps-deadlines.integration.test.ts`：从 `vitest.config.ts` 取 model 项目的 `testTimeout`（导入配置，不用文本匹配）；用 `yaml` 读 `model.yml` 的 `timeout-minutes`；`ci-vps-worker.ts` 和 `ci-vps-owner.mjs` 的字面量各用锚定的正则取，每个必须恰好匹配一次，否则失败。准入窗口 600 从 `ci-vps-owner.mjs` 的 `expiresAt: Math.floor(Date.now() / 1000) + 600` 一行取（同样恰好匹配一次）。断言表里的九个值和链里的每个不等式，其中 `T3 ≥ 准入窗口 + T2` 和 `T6 ≥ 准入窗口 + T2`。
- 文件：`vitest.config.ts`、`platform/test/ci-vps-worker.ts`、`scripts/ci-vps-owner.mjs`、`.github/workflows/model.yml`、`platform/test/ci-vps-owner-fixture.ts`、`platform/test/ci-vps-owner.integration.test.ts`、`platform/test/ci-vps-deadlines.integration.test.ts`（新）、`scripts/README.md`。估算约 95 行。
- 不碰关键路径（AGENTS.md Critical Paths：`platform/src/orchestrator/`、`images/seccomp/`、`images/dsh-user/`），所以不需要「人工白盒审查推迟到 Epic #780」那一行。PR 描述按 AGENTS.md 标明：改了 `.github/workflows/model.yml`；改了受信通道的 owner 和 worker（同 6.1–6.2 的做法，Risk 段请人工逐行看这几行）。

Required evidence (10.1–10.2):

- ⓟ P 的证据（T1–T9 见「P」的表）：
  - 红：`ci-vps-deadlines.integration.test.ts` 和改过的 `ci-vps-owner.integration.test.ts` 先提交，在旧值上失败（九个值不等；`timeoutMs` 不等）。
  - 变异（一次性，不提交）：T5 改回 20 min（`T4 < T5` 变红）；T2 改为 1900 s（`T1 < T2` 变红）；T8 改为 3000 s（`T6 < T8` 变红）；T3 改为 T2 + 100 = 2300 s（`T3 ≥ 600 + T2` 变红）；`ci-vps-owner-fixture.ts` 的压缩常量不跟着改（`observer-timeout` 场景超时）。
  - `pnpm test:integration platform/test/ci-vps-deadlines.integration.test.ts platform/test/ci-vps-owner.integration.test.ts platform/test/ci-vps-worker.integration.test.ts` 通过；`pnpm check` 退出 0。
  - giap-vps：受信父会话跑 `pnpm lane:vps` 和 `pnpm lane:vps:post`，期望完整车道照旧通过。车道不经过模型通道，只证明没有别的回归。
  - P 不跑真实模型。新期限在不花模型费用时只有上面的静态链和 owner、worker 的真实进程场景（时钟压缩）证明；第一次真实使用是合同 PR 的 ⑩。
- ① `pnpm test` 退出 0，含 `agents.test.js`。
  - 红：`digest` 用占位值时，消息点名两个 Agent；新 `it` 在改配置之前失败。
  - `pnpm lint:pr origin/main HEAD` 退出 0：两个 Agent 升了版本，其余八个的摘要不变。
- ② `pnpm test:integration platform/test/office-delegation.integration.test.ts`，新文件，先以导入失败为红。
  - `delegationReview` 接受写作样例和纪要样例，每个码有一个拒绝样例，按完整消息匹配（如 `toThrow(/^office-delegation-call$/)`），带差异后缀的消息算失败：
    - 省略 `agent_preset`；`agent_preset` 是别的 id；两次 `subagent` 调用；没有调用；调用结果是错误；
    - 子 Session 来源或父 ID 不对；目录两项；没有结算消息；父 Session 回合被取消；父 Session 有 `write` 调用。
  - 子 Session 复用：子快照加 `arguments.prompt` 时，`minutesReview` 通过；没有选择记录的继承子 Session 以 `office-minutes-preset` 失败。
  - 文件：`agent-message` 的第二轮只在传了 `sources` 时被接受；`send_message` 投给别的 id，或父 Session 有 `bash` 调用，都被拒绝。
  - 综合办公：
    - 数据检查：种子名都是 ASCII；提示含路径；种子名不在 `cordis.patch.yml` 里。
    - 接受：带末尾换行、不带末尾换行各一条。
    - 拒绝：有 `subagent` 调用；多出一个文件；种子被改；顺序错；少一个名字；多一个名字；预设不对；回合被取消。
  - 变异，一次性、不提交，红输出贴进 PR：
    - 不查 `agent_preset`：省略参数的样例通过；
    - 去掉父 Session 的写调用检查；
    - `sources` 默认放行 `agent-message`；
    - 复位不在第一条：驱动测试变红。
  - 现有的 `office-writer-delegation`、`office-files`、`office-knowledge` 集成测试不改样例，照样通过；写作样例只在调用参数里补上 `agent_preset`。
- ③ 驱动测试（mock 浏览器和原生历史，写法同 `office-slides.integration.test.ts`），经 `RUNNERS` 调用：
  - 单回合委派成功：脚本依次为复位、种子、两次文件集合、一次产物读取；`typeComposer` 的参数为 `[prompt]`；`startOfficeTask` 收到 `office-general`；`<id>-delegated.json` 等于两个判定的返回值。
  - 文件两轮：`typeComposer` 的参数为 `[FILES_PROMPT, FILES_CONFIRM]`。
  - 父 Session 结束回合却没有委派：立即以 `office-delegation-call` 失败，没有 300 s 等待。
  - 文件第二轮：`FILES_CONFIRM` 之后父 Session 的回合结束、没有 `send_message`：立即以 `office-files-relay` 失败，没有 300 s 等待。
  - 两个子 Session：以 `office-child-ambiguous` 失败。
  - 每个失败样例断言 `<id>-delegated.json` 的 `failure` 恰等于该码，不是 `office-scenario-failed`；另有一条两次 `subagent` 调用的样例，`failure` 恰为 `office-delegation-call`。
- ④ `pnpm test:integration platform/test/model-entry.integration.test.ts`：`RUNNERS` 与 `MODEL_AGENT_CASES` 的键相等；选择 `office-general` 原样返回。
- ⑤ `pnpm check` 退出 0。描述里列出改动的 `.ts`、`.js`、`.mjs` 文件改动前后的有效行数（量法同 8.4 ⑩），其中 `office-delegation-host.mjs` 不超过 800。新码和移入核心的码都用 `assert(cond, code)`（#913），提取后 `office-writer-oracle.ts` 里没有 `assert.equal`。不引用 `tasks.md` 的行号（#921）。
- ⑥ giap-vps：受信父会话在冻结的 head 上跑 `pnpm lane:vps` 和 `pnpm lane:vps:post`。期望：
  - `office-delegation`：
    - 第一个 `it`：显式写作子 Agent、`office-general` 被拒、`exclusions` 照旧。真实创建的综合办公 Agent 能发布 `subagent`，说明九个名单项的 `readDocument` 都成功了；
    - 第二个 `it`：复制反例的结果仍为 `[{ copied: false, accepted: true }, { copied: true, accepted: false }]`。
  - `managed-policy` 的 start 和 restart，以及其余读 `RETAINED_TOOLS` 的 Docker 用例：`office-general` 的 `toolNames` 含 `send_message`、`interrupt_agent`，由 `RETAINED_TOOLS['office-general']` 断言；缺失时按「确定性用例」里的撤回办法处理。按 `managed-policy-oracle.ts:94-100` 的注释，租约 scope 里没有 Agent，不安装 `subagent`，所以这里不验证名单。
  - `office-agents` 照旧通过。
- ⑦ 本机：父会话在最终 head 上跑一次不带参数的 `pnpm test:stack`。理由是 `deployment-model-wire.ts` 改了；确定性 provider，5 次检索。期望委派的子 Agent 仍是写作，证据行格式不变。
- ⑧ 预算估计（`scripts/pr-diff-lines.sh` 口径，增加加删除）。按 8.x 校准为 ×1.0–1.45。

  | 部分                                                                                                                           | 估算行数                  |
  | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
  | `plugins/office-agents/`：`cordis.patch.yml` 约 46、`SKILL.md` 约 6、`agents.json` 8、`agents.test.js` 约 16、README 约 24     | 约 100                    |
  | 判定：`office-writer-oracle.ts` 提取约 60，`office-delegation-case.ts`（复位、综合办公用例、委派定义）约 130，判定泛化约 18    | 约 210                    |
  | 运行器：`office-delegated-model-fixture.mjs` 加 `.d.mts` 约 150，写作分支约 8，登记约 60                                       | 约 220                    |
  | 测试：`office-delegation.integration.test.ts`（判定约 150、综合办公约 70、驱动约 170），写作、`model-entry`、两个预设判定约 65 | 约 455                    |
  | 确定性发射方与注释约 35，`platform/test/README.md` 约 20                                                                       | 约 55                     |
  | 合计                                                                                                                           | 约 1040，校准后 1040–1510 |
  - 合同 PR 按 Q4 取 A 是一个 PR，加 `diff-limit-exempt` 标签；P 约 95 行，不需要豁免。

- ⑨ 停下回到用户的情况（不放宽判定）。下面的「修正一次」「重试一次」都占用 ⑩ 的 2 次额外运行，用完就停。每个码只属于一类：
  - 人设缺陷，修正一次：只改综合办公的人设或 `official-writing/SKILL.md`，换新 SHA 和 ref `refs/heads/codex/issue-800-routing-2`，重新审查；再次出现就停。码：
    - `office-delegation-call`、`office-delegation-preset`、`office-child-ambiguous`（没委派、没传或传错 `agent_preset`、委派了两次）；
    - `office-general-subagent`（普通文件任务被委派）；
    - `office-delegation-parent-write`、`office-files-parent-tools`、`office-files-relay`。
  - 非代码原因，重试一次：同一 SHA 的新 ref（`-b`），不改代码；再失败就停。码：
    - 子 Session 上复用的手动内容码，即各 Agent 除 `-preset`、`-turn`、`-skill`、`-seeds`、`-tier`、`-observer` 和 `office-knowledge-retrieval` 以外的码：`office-proofreader-findings`、`-original`、`-document`、`-workspace`；`office-minutes-record`、`-owners`；`office-report-facts`、`-materials`、`-copied`；`office-event-agenda`、`-brief`、`-owners`；`office-data-rows`、`-chart`、`-bar`、`-xlsx`、`-workspace`；`office-slides-count`、`-titles`、`-pptx`、`-workspace`；`office-files-plan`、`-organized`、`-workspace`；`office-knowledge-answer`、`-citation`、`-scope`、`-budget`、`-workspace`；
    - 写作委派沿用的现有内容码（`office-docx-*`，`office-docx-observer` 除外、`office-child-contribution`、`office-child-not-fresh`、`office-delegation-prompt`）；
    - `office-artifacts.ts` 读取器的内容码：`office-xlsx-rows`、`-sheet`、`-charts`、`-identity`，`office-pptx-slide`、`-identity`（表格和演示的子 Session 产物）；读取脚本本身的 `-observer` 码仍归立即停；
    - `office-general-workspace`、`office-general-list`；
    - `office-parent-completion`（父回合被取消或出错）；
    - `<id>-delegated-end` 的 300 s 超时和 `office-scenario-failed`（码之外的异常；有了第 ② ③ 项的完整消息样例，判定码不会落到这里）。
  - 立即停：
    - 修正要改专业预设或它的 Skill（Non-goals）：子 Session 的 `-skill`、`office-writer-skill`；
    - 子 Session 的 `-turn`：原因不唯一，判不出该修人设还是该重试。第一条提示由 DSH 按 `arguments.prompt` 写入，但回合数会因父 Session 向已结算的子 Session 再发 `send_message` 而多出，回合也会因模型或接口错误而不是 `completed`；停下交用户看证据；
    - 不由模型决定、由 DSH 或运行器决定的码：子 Session 的 `-preset`（`office-delegation-preset` 已先通过，子 Session 却不是该预设）、`office-files-tier`（档由 `initializeChild` 按父 Session 写入）；`office-child-lineage`、`office-child-catalog`、`office-child-descriptor`、`office-delegation-membership`、`office-delegation-result`、`office-delegation-settlement`、`office-parent-prompt`、`office-general-preset`、`office-general-turn`；
    - 复位码、任何种子码（`-seeds`）、读取码（`office-files-observer`）；
    - `office-knowledge-retrieval`（模型车道没有知识库，委派出现成功检索）；
    - `office-history-incomplete`；
    - 任何由 P 之后的期限（`it` 1900 s、worker 2200 s、job 45 min）造成的中断：不再放宽，回到用户；
    - 续接后子 Session 没有开始第二轮（Q1）；
    - 上面没有列出的任何码，包括运行器经 `startOfficeTask`、`boundSession`、`officeSnapshot` 和空闲等待带来的 `office-preset-selection`、`office-preset-binding`、`office-session-list`、`office-browser-turn-idle`、`office-native-turn-end`、`office-turn-identity`、`office-turn-count`、`office-turn-completion`、`office-prompt`、`office-observer-required`。
  - P：新测试或 owner、worker 的现有测试在新值下失败，或车道失败。
  - 现有十条手动用例在全量运行里失败：先按非代码原因重试一次，再失败就停。
  - ⑩ 的 2 次额外运行用完。
  - Docker 车道里 `office-general` 是 broken，或 `office-delegation` 失败（缺 `send_message`、`interrupt_agent` 不停，按「确定性用例」里 `RETAINED_TOOLS` 一条撤回）；`test:stack` 失败。
  - `office-delegation-host.mjs` 无法净增不超过 0 行。
- ⑩ 真实模型：在 ⑥⑦ 通过、审查完成后，由父会话在最终 SHA 的 checkout 里执行恰好一次：`pnpm ci:model <最终 SHA> refs/heads/codex/issue-800-routing`，不带 `--agents`。
  - 前提：P 已合入；最终 SHA 含 P 的期限。
  - 规模：19 条 Agent 用例，加上全量运行独有的工作区字节、权限档和 `deployment-isolation`。粗估 100–150 次模型请求，估算 15–22 min。
  - 期望：
    - 收据为 `"command":"pnpm test:model"`，`invocation.json` 的 `approval.agents` 为 `null`（`ci-vps-owner.mjs:258`），`result.json` 的 `selection` 为 `null`；
    - `result.json` 的 `cases` 恰为十九项、顺序同登记；
    - 八个新的 `<id>-delegated.json`、写作委派仍写的 `office-delegation.json` 和 `office-general.json` 都没有 `failure`；
    - `browser-health.json` 计数为 0，清理完成；
    - PR 里记下这次 Execute 步骤的时长和 `managed-model` 的 `it` 用时，作为以后校准期限的实测值。
  - 预算：本 issue 合计最多 3 次真实模型运行。第一次在经审查的最终 SHA 上；以后每一次都占用另外 2 次中的一次，无论是同一 SHA 的重试（ref `-b`、`-c`）还是人设修正后的新 SHA（ref `-2`）。
    - 每用一次都在 PR 里记一次。

Non-goals (10.1–10.2):

- 10.3：README 的路由表说明和委派段、`docs/EMPLOYEE_GUIDE.md`、`design.md` 决定 2 的工具表措辞（含 `tool-subagent-control`）。
- P 之外的通道改动：准入窗口、`await-retirement`、`finalize` 的期限、Actions 的触发方式；在 main 上实测基线（Q3）；拆分合同 PR（Q4）。
- 四条停用路由用例、委派失败用例（17.x）；在 Docker 里断言过滤后的可选值（11.1(c)、14.1）。
- 校对委派的批注副本轮（Q5）；写作手动用例的 Skill 检查（Q6，另报）。
- 判定父 Session 转述给员工的文字；在手动判定和「父 Session 不写文件」之外，再把 bash 生成的 XLSX、PPTX 归属到子 Session。
- 改九个专业预设、它们的 Skill 和手动判定的语义；改 `startOfficeTask` 和 `runOfficeTurnScenario`；把新 bundle 送进已有的卷。

Review focus (10.1–10.2):

- 人设和 Skill 逐字，没有禁词；`agent_preset` 必须显式；停用路由规则与三条边界齐全；普通文件操作不委派。
- `tool-subagent` 的配置恰为三个键，九项顺序同清单；版本门禁的结论正确。
- 写作只共用血缘核心：码和行为除了新增的 `agent_preset` 检查和三处 `assert.equal` 改为 `assert` 都不变，复制反例的结论不变；整段历史计数、结算和父写检查只用于八条新用例；判定的泛化在默认参数下与今天逐字等价。
- 运行器：复位在写种子之前；父 Session 不委派、文件第二轮不转达时都快速失败；文件第二轮等第二次结算之后的父回合结束；证据不含回答文字。
- 确定性发射方都显式传预设，宿主文件不超过 800 行。
- P：表里九个值都改了，链的每个不等式由测试断言；owner 的时钟压缩跟着 T8 改；没有遗漏的副本；`model.yml` 只改 `timeout-minutes`。

Risk packs (10.3): fixture level expanded（与 issue 建议一致：说明的是综合办公对全部专业 Agent 的委派，属共享行为）。selected - Documentation（`plugins/office-agents/README.md` 的开头和委派段、`docs/EMPLOYEE_GUIDE.md`、`design.md` 决定 2 的工具表；每个事实对着人设、插件行、用例和截图核对，见 ①）、不写尚不存在的能力（Agent 停用开关与被停用 Session 的表现由第 12–18 组加，已有卷的自动同步由第 19–25 组加，见「边界」）、证据（`plugins/` 下的 Markdown 不算文档改动，`scripts/docs-only-diff.sh:49-55`，要跑车道）；not selected - 人设、Skill、`agents.json`、测试、平台代码、镜像、真实模型（只改说明，不改任何预设行为；版本门禁只比 `agents.json`，README 不在任何 Agent 的 digest 里，不升版本）。

- 改动：
  - `plugins/office-agents/README.md`：
    - 开头 `:4-6`「General selects capabilities, delegates writing and checks results」改为按九行路由表委派专业任务、自己做普通文件操作、核对并汇报。
    - 委派段（今天从「General's production persona distinguishes …」到 `:98` 的「… not to claim completion before receiving it.」）改写为与 `cordis.patch.yml` 中 `office-general` 人设一致的路由说明：
      - 普通文件操作自己做，专业任务按路由表委派，`agent_preset` 必须显式；纪要、总结汇报和会务活动方案即使要 DOCX 也走各自的专业 Agent；
      - `prompt` 自带事实和路径（子 Agent 不继承对话）；异步结算；收到结算后核对真实文件和员工要求，结果已满足就直接在对话里汇报，不为员工没提的格式或细节返工，员工没要求时不新建或改动工作区文件、不把结果另存成文件。今天 `:66` 的「verifies and may edit the real artifact after child construction」按新人设收窄；
      - 文件整理：计划转告员工，员工同意后 `send_message` 给同一个子 Agent，父 Session 不用 bash 或写文件工具处理这些文件、不用 bash 复核，以结算为准、需要时只用 `read`；
      - 专业 Agent 不在可选值里（或没有 `subagent` 工具）时告知员工并自己完成、沿用三条边界；在可选值里而委派失败时如实报告。写明这两条是人设规则：今天覆盖层不过滤 `allowedAgentPresets`，九个值总在可选值里；停用开关由本 change 的 Agent 目录和覆盖层任务加入，人设的告知与如实报告由本 change 的停用路由和委派失败真实用例证明（正文写任务名，不写裸编号，避免与 `:253-254` 表里旧 change 的 17.3、17.4 混淆）；
      - 写作 `build_docx` 构造与复制反例的句子保留；
      - `:72`「The shared `official-writing` skill preserves that boundary」改为只说该 Skill 承载写作委派、停用和失败报告三条，不再声称与整段一致：`skills/shared/official-writing/SKILL.md:10` 仍写父 Agent「可以在子任务后核验和修正产物」，与新人设「员工没要求时不改动工作区文件」不一致。改 SKILL.md 属 Non-goals，PR 列为残余并另开 issue。
    - `tool-subagent` 配置段与 `:134` 的「Verification on giap-vps」、`:244` 的「Preset acceptance tasks」只在与上面冲突时改；不重复 `platform/test/README.md` 的用例细节，链接过去。
  - `docs/EMPLOYEE_GUIDE.md`：
    - 新增「## 办公 Agent」一节，放在 Office 两节之前：
      - 平台初始的新会话默认是综合办公（员工可以在 DSH 设置里改默认，本节不展开），它按任务把专业工作交给对应的专业 Agent，并在对话里汇报结果；
      - 直接选专业 Agent：在新会话页输入框上方、工作目录旁的 Agent 按钮里，发第一条消息之前选；菜单里还有 DSH 自带的几种模式。已开始的会话保持原来的 Agent，要换就新建会话。出处：截图 `.run/issue213/final-model-evidence/model-f2ef334a-1cea-42b0-a337-df330b57a0c1/office-preset-menu.png`（#213 运行时只有两个办公 Agent，控件位置相同），`office-agent-model-fixture.mjs` 的 `startOfficeTask`（`NEW_BTN`、`SEAT`，菜单项以中文名开头）和 `boundSession` 注释（选择在 Session 建立前暂存）；
      - 十个 Agent 各一行：中文名（取 `agents.json`）、做什么、交付什么（DOCX、XLSX、PPTX 或只在对话里），以及员工要知道的边界：校对只列问题、不改原文，要批注副本要另外说；文件整理在删除、覆盖或移动覆盖文件前先列计划，等你明确答复；制度与知识检索只依据本轮检索结果作答并给出来源、不写文件。范围默认是「知识库：全部」；取消全选（「知识库：不检索」）时，它说明本轮未检索；知识库未配置或平台上还没有知识库时，它如实转告，请你联系管理员（`plugins/knowledge-base/README.md:44,53` 的范围，`:68-80` 的结果表，`cordis.patch.yml` 中 `office-knowledge` 的人设）；范围控件只在你自己的会话里，委派出去的子 Agent 用委派当时的范围（`plugins/knowledge-base/README.md:60-61`）。每条对照该预设的人设和 README 开头的职责段；
      - 不写管理员停用 Agent（18.2），不写模型名和验收细节。
    - 前提：不另写前提句，把开头 `:5` 的前提段扩到新节，只写可观察的症状和补救：菜单里缺少下面列出的任何一个办公 Agent，或实例因旧配置启动失败时，请管理员「重置配置」。出处：`plugins/office-agents/README.md:117-120`（已有的非空卷不安装、不覆盖 bundle）、`docs/DEPLOY.md` 升级说明里 `office-agents` 只经员工 profile 副本生效的那一条。这样 25.1 删这一段时一并删掉，不留过期句。
  - `design.md` 决定 2 的工具表：`office-general` 一行的工具补上 `subagent-control`（`send_message`、`interrupt_agent`），说明列写明它用于把员工的确认转给文件整理子 Agent（10.1–10.2 的 Q1 已定，Non-goals (10.1–10.2) 把这项措辞划给 10.3）。issue 的 PR Boundary 只写两个文件；`design.md` 属本 change 的规格文件，按 10.1–10.2 的划分一并改，PR 描述写明。
- ① 逐句核对：PR 描述列出每个新句子对应的出处（人设行、插件行、用例、截图或 README 段）。
- ② `pnpm fmt:check`、`pnpm lint:agents` 退出 0（`lint:agents` 的文件列表不含这两个文件，`scripts/check-agents-commands.sh:20-23`，对内容不起作用）；`openspec validate stage-3-agents-offline-capacity --strict --no-interactive` 通过。
- ③ 车道：`plugins/` 下的 Markdown 需要 Docker 证据，在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`。不跑真实模型（不改人设、Skill 或预设行）。
- PR 描述：`## Runtime evidence` 放车道证据，并写明内容不改变任何运行行为、正确性靠 ① 的审查；「未测试」写明文档内容没有机器检查，十个 Agent 都在时的菜单没有截图。
- PR 预算：本块约 45 行；README 约 60 行、指南约 35 行、design 约 2 行；合计约 140，低于 400。

Review focus (10.3): 每个新句子有出处且与人设一致；没有写停用开关、被停用 Session 或自动同步；界面描述与截图一致；与 `official-writing/SKILL.md:10` 的不一致已列为残余；前提段扩写后 25.1 删一处即可。

Non-goals (10.3): 改人设、Skill（含 `official-writing/SKILL.md` 的措辞）或任何预设行；Agent 停用与被停用 Session 的说明（12–18 组）；已有卷的自动同步说明（25.1）；`platform/test/README.md`；README `:253-254` 表里旧 change 的编号；给任务行勾选（阶段末文档批次）。

## 11. 停用行为探测（`platform/test/`）

依赖：第 4、7、8 组。

- [ ] 11.1 Docker 探测（测试自有、手写覆盖层，不改生产代码），在真实用户镜像上确认：(a) 预设行 `disabled: true` 后已有 Session 的历史可读、新消息被拒、不改选预设；(b) 员工个人默认存在 profile 的哪个位置、指向被停用预设时新 Session 的行为、覆盖层能否以固定的 `office-general` 默认盖过它；(c) `allowedAgentPresets` 留有被停用 id 时综合办公的委派工具无法发布，过滤后 `agent_preset` 的可选值恰为名单；(d) `platform-nav` 客户端能否在打开或发消息时拦截被停用预设的 `agent-preset/not-found` 并替换显示；(e) bundle 为员工自选、启动时员工已关闭、运行中重新勾选：被停用 Agent 不可选，综合办公是否仍可新建 Session、委派工具是否发布；结论写回 `design.md` 的事实核查 1；(b)、(d) 不成立，或 (e) 中综合办公无法新建 Session 时回到用户；验证：giap-vps `pnpm test:docker <探测用例>` 的证据文件

Suggested fixture level: compact - 只加测试自有的探测用例，不改产品代码
Minimal mergeable slice: atomic - 一个探测用例和它的结论记录

Risk packs (11.1): fixture level compact（与 issue 建议一致：只加测试自有的探测用例，不改产品代码）。selected - 测试证据（探测的价值全在证据：每个问题记录原始观测，测试只在观测做不成时失败，不因答案是「不成立」而失败，见 ②）、运行时假设（结论决定第 15 组、17.2、18.1 能否进行；静态阅读只给出候选，真实镜像上的观测才算数）、共享测试夹具（只调用已经导出的函数，已有测试和夹具一律不改，见「边界」）。not selected - 平台代码、插件、镜像、覆盖层生成器（`platform/src/`、`plugins/`、`images/` 都不改）、Public API、Auth、Config、真实模型（只用确定性适配器）。

PR 体量：用户 2026-12-11 决定单 PR 加 `diff-limit-exempt` 标签（先按约 650 行估计；实现后约 1845 行，全部是 `platform/test/` 下的测试自有文件，用户同日再次确认接受），另加 `design.md` 的结论；这一决定只用于本 PR。

静态阅读（发行版 0.2.1-rc.2，`npm pack` 后只读，引用记入 PR 描述）给出的探测依据：

- 停用一个预设：覆盖层追加 `{id: 'preset-<id>', disabled: true}`。
- 历史：`session/page`，冷读，不激活 Agent。新消息：`session/prompt` 经 `resolve` 包成 `gateway/internal`；原始的 `agent-preset/not-found` 是否出现在 message 里要实测。Session 的预设：`session/projections` 的 `agentPreset`，事件为 `agent-preset/selected`。
- 个人默认：Web 设置调 `settings/update('agent-preset-registry', {selectedDefault})`。注册表取 `selectedDefault ?? default`。无插入的补丁行整体替换 `config`；office bundle 自己就带 `{id: agent-preset-registry, config: {default: office-general}}`（`plugins/office-agents/cordis.patch.yml:1-3`），所以这一行可能盖掉写在下层的 `selectedDefault`。落盘位置要实测。
- 委派工具：名单里每个 id 都经 `readDocument` 校验，校验在每个 Agent 创建时进行；失败的表现可能是工具缺席，也可能是 Session 创建失败，要实测。可选值在适配器收到的 `options.tools[]` 中，`name === 'subagent'` 那一项的 `parameters.properties.agent_preset.enum`。
- 客户端：`lastAgentError` 没有任何 UI 渲染；`session/prompt` 失败时以 Toast 显示 `${message} (${code})`。插件可用的候选：`ctx.conversation.blocks.set(sessionId, {reason})`（组合框阻断，reason 作占位文字）、`ctx.remote.$on('api-session/error')`、会话级 slot（`conversation.input.dock` 等）。客户端代码经包的 `package.json` 里 `dsh.client`（`inject` 声明服务）加 `window.__ModuleLoader__.load` 送到页面；`webserver/index-inject` 只推一个 `kind: 'global'` 值（`plugins/platform-nav/index.js:44-46`、`package.json` 的 `dsh.client`）。
- bundle：员工选择存于 profile 的 `package.json` 的 `dsh.profile.bundles`。运行中 `pluginManager/setBundleEnabled(name, true)` 重组 profile：bundle 自己的行不过滤名单，覆盖层行仍在其后生效。

- 改动（只新增测试自有文件，加 `design.md`）：
  - `platform/test/agent-disable-probe.docker.test.ts`：按 `office-delegation.docker.test.ts:40-110` 的方式起真实用户镜像（`runUserImage`、`collectComposition`、`migrationOverlayInput`、`generateManagedConfig`、`execScript`）。基础覆盖层由生成器产出，探测行追加在其后（手写，不改生成器）。用同一个 DSH home 按下面的顺序多次启动 `dsh --profile web --patch <overlay>`（同一 home 多次启动是 `permission-tiers-fixture.ts:31-64` 的现有做法）。
  - 拆分：`execScript` 是同步的，`docker wait` 上限 60s（`managed-policy-fixture.ts:123-196`），每次启动的就绪截止 12s。所以一次 `execScript` 最多做 3 次启动，状态经共享卷传递。容器里每一步先把证据增量写进 `/data/home/agent-disable-probe-<step>.json`；宿主在 `finally` 里读回已写出的部分（照 `settleOfficeEvidence` 的做法），因为 `execScript` 遇非零退出直接抛错、不返回 stdout。
  - 测试自有宿主插件（`platform/test/agent-disable-probe-host.mjs`）：确定性适配器（沿用 `office-delegation-host.mjs` 的 `OwnedAdapter` 写法），每次请求记录工具名和 `subagent` 工具的 `parameters`；在容器内经 RPC 执行步骤并写证据。复制的片段受 3% 重复门禁约束（`jscpd.json` 只排除 `*.test.ts`），超出就改为 import；宿主文件不超过 400 行。
  - 测试自有客户端包，只用于 (d)：放进状态卷（例如 `/data/home/agent-disable-probe-client/`），带 `package.json` 的 `dsh.client`（`platform: web`、`inject` 列出所需服务），宿主一半经覆盖层 `insert`，以绝对路径加载（同 `platform-nav` 的 `/opt/dsh-team/platform-nav/index.js`）。被停用的 id 按决定 13 的路径传递：写在该行的 `config` 里（例如 `disabledAgents`），由宿主一半经 `webserver/index-inject` 的 `kind: 'global'` 推给客户端。客户端不调 `agentPresets.list` 对照，也不写死 Session id。
  - (d) 的浏览器路径：另起一个 web 容器，用同一个状态卷。只用已经导出的函数自己拼，不 import、不导出也不复制 `prepareWeb`（它写死了权限用例的 provider、档位和固定行，`permission-browser-fixture.mjs:604-671`）：覆盖层用 `generateManagedConfig`、`writeManagedConfig`，加上 `lifecycleWebNetwork(lifecycle, 'ui')`、`webAddress`，追加停用行和探测宿主、客户端两个 `insert`；启动和取 cookie 用 `runWebStartup`、`qualifyHostSession`、`execWebScript`；页面用 `openMappedPage`、`mappedRpc`、`navigateReady`；`openMappedPage` 要传 `runtime`、`profile`、`receiptFile`（`scripts/probe-mapped-host.mjs:192-201`），运行时取 `isolatedBrowserRuntime(lifecycle.runId)`（照 `permission-tiers.docker.test.ts` 的 `runBrowserCase`），旗标取 `mappedFlags`，profile 放在临时目录。web 描述对象的字段照 `permission-browser-fixture.mjs:655-667` 由 lifecycle 填写。不复用 `runPermissionBrowserScenario`。
  - `design.md` 事实核查 1：由编排方按证据写结论，更正静态阅读中与实测不符的句子（例如「员工看到的是英文内部错误」）。
- 证据字段：每个观测字段只有三种值，(1) 实测值，(2) `{notApplicable: '<哪一步的什么结果使它不适用>'}`，(3) `{failed: '<原始错误>'}`，后者表示操作执行了但被拒或抛错。缺失和裸 `null` 都算观测没做成。每个问题有 `holds: true|false`。holds 的每个输入都必须是实测值：任一输入为 `notApplicable` 或 `failed` 时，holds 一律记 `false`，下面某项规则明示了另一种记法的除外；测试核对这一点。
- 步骤与判定：
  - (a) 启动 1，`office-event` 未停用：以 `agentPreset: office-event` 建 Session，完成两轮，记 `session/page` 的事件和 `session/projections`。启动 2，追加 `preset-office-event` 停用行：`session/page` 两轮仍在；`session/prompt` 的返回原样记录（code、message）；前后 `session/page` 对比没有新的用户消息或回合；`agentPreset` 仍为 `office-event`，没有新的 `agent-preset/selected`。启动 3，去掉停用行：同一 Session 再发一条，以 `office-event` 完成。holds 要求启动 2 的四条和启动 3 的继续全部成立（启动 3 对应规格「重新启用后继续」）。
  - (b) 覆盖层的员工项都是 `employee`，生成器不为它们写行（`managed-policy-fixture.ts:75-89`、`generate.ts:195`），bundle 自带的注册表行在每次启动里都在。顺序如下：
    - 设置：在未停用的启动里经 `settings/update` 把 `selectedDefault` 设为 `office-slides`。记录 DSH home 下哪些文件变了，以及 `selectedDefault` 写在哪个文件的哪一行（diff 文件列表加该行内容，不复制整个 profile）。
    - 基线：不停用，重启。记 `agentPresets/list` 的 `isDefault`，不带 `agentPreset` 新建 Session，记绑定的预设。基线绑定 `office-slides`，说明个人默认在 bundle 行之上仍然生效，A、B 才有区分。基线不是 `office-slides` 时照实记录：个人默认已经盖不过，B 不再有意义，结论按「覆盖层能否盖过」写 holds，并写明原因。
    - 启动 A：停用 `preset-office-slides`，不追加注册表行。不带 `agentPreset` 新建 Session，记结果。
    - 启动 B：停用加上 `{id: 'agent-preset-registry', config: {default: 'office-general'}}`（这一行与 bundle 自带的行相同，追加在覆盖层末尾）。记 `isDefault`，不带 `agentPreset` 新建 Session，记结果和绑定的预设，并记录员工的 `selectedDefault` 是否仍在原文件里。
    - 启用中的个人默认：把 `selectedDefault` 改为 `office-data`，在 B 的条件下重启（`office-slides` 仍停用，注册表行仍在），不带 `agentPreset` 新建 Session，记绑定的预设。15.2 要求它不变，所以绑定到 `office-general` 也照实记录，作为第 15 组的材料。
    - holds：启动 B 的新 Session 绑定 `office-general`。只在 B 不成立时，再记启动 C（注册表行写 `selectedDefault: office-general`）的同样观测，作为回到用户的材料；B 成立时启动 C 记 `notApplicable`。
  - (c) 启动 D：bundle 在启动时启用，停用 `preset-office-slides`，名单不过滤。以 `office-general` 建 Session 发一条：记 Session 创建结果、适配器收到的工具名、有没有 `subagent`；创建失败时工具字段记 `notApplicable`。启动 E：再追加 `preset-office-general` 的整行 `config` 替换，内容取 bundle 行、名单去掉 `office-slides`，`!!js` 等标签沿用生成器解析出的值：记 `agent_preset` 的 `enum`。holds：D 的 Session 创建成功且适配器收到的工具里没有 `subagent`，且 E 中 enum 恰为另外八项（清单顺序）。D 的 Session 创建失败时 holds 记 `false`（issue 问的是「委派工具无法发布」，不是「Session 无法创建」），另设字段 `sessionCreationFailedWithStaleList: true` 单列，结论里写明（影响第 13 组）。
  - (d) 在上面的 web 容器里，浏览器打开启动 2 的停用 Session。客户端插件从 global 拿到停用 id，对照 `sessions` 快照里该 Session 的 `agentPreset`，命中时调 `conversation.blocks.set`，写入「该 Agent 已被管理员停用」。记录：
    - 插件声明的 `inject` 和实际拿到的服务；
    - 判定依据；
    - DOM 中是否出现该中文，以及是否仍出现英文 `gateway/internal` 或 `agent-preset/not-found`；
    - 截图和控制台错误。
    - 对照：同一 web 容器再启动一次，覆盖层不加客户端包，打开同一 Session 点发送，记 Toast 原文和截图。先跑对照，再跑插件启动，或者反过来，在证据里写明顺序。
    - holds：依次尝试候选 `conversation.blocks.set`、`api-session/error`、会话 slot，任一候选做到中文提示可见、DOM 中没有英文错误文本、判定来自 global 中的停用 id，就记 holds，并写明是哪一个候选。前面失败的候选和没试的候选不算 holds 的输入（这是总则的明示例外），各自的结果仍记录，没试的记 `notApplicable`。全部候选都不成立才记 `false`。
  - (e) 启动 F：先改 profile `package.json` 的 `dsh.profile.bundles` 关掉 office bundle，再 `collectComposition`，用这次的组合生成 F 的覆盖层（员工自选状态，不碰 bundle 行），证据里记 F 覆盖层中有没有 `preset-office-*` 行，再追加 `preset-office-slides` 停用行。运行中调 `pluginManager/setBundleEnabled(<bundle>, true)`，记返回值。之后记 `agentPresets/list`（不含 `office-slides`）、以 `office-general` 新建 Session 的结果、`subagent` 工具是否发布及其 enum；创建失败时后两项记 `notApplicable`。holds：综合办公能新建 Session。委派工具缺席不算不成立，照实记录供 17.2 使用。
- 回到用户（issue 原文）：「(b) 覆盖层盖不过员工个人默认 → 第 15 组暂停；(d) 找不到 `platform-nav` 拦截 `agent-preset/not-found` 的位置 → 18.1 暂停；(e) 运行中重新勾选 bundle 后综合办公无法新建 Session → 17.2 暂停。出现任一情况时在本 issue 记录证据并回到用户，不改成更弱的做法。」这三项中任一项记为 does not hold 时，编排方在 #802 贴证据并问用户，不改测试去换一个更弱的判定。
- ① 证据：容器内写 `/data/home/agent-disable-probe-*.json`，宿主一侧写 `.run/issue802/probe-<runId>.json` 和截图。每个问题另向 stdout 写一行 `PROBE 11.1 (<x>) holds|does-not-hold`（用 `process.stdout.write`，不用 `console`），车道的 custody stdout 因此带回结论；编排方在删除 staging 前用 scp 取回 `.run/issue802/`。
- ② 测试只在观测没做成时失败：启动失败、RPC 无返回、证据字段缺失或为裸 `null`、浏览器起不来。某项为 does not hold，或字段为 `notApplicable`、`failed`，都不算失败；测试为每个字段核对它属于三种值之一。
- ③ 本地：`pnpm check` 退出 0（含 `duplicate-code`、`dead-code`、`lint:tests`）；`openspec validate stage-3-agents-offline-capacity --strict --no-interactive` 通过。实现方不能跑 `test:docker`；编排方在 giap-vps 上跑 `pnpm lane:vps`，custody 的计数由本 PR 新增的文件和用例推出（不再是 42/151），在经审查的最终 SHA 上跑并 `lane:vps:post`。
- ④ 清理：每次启动后停掉 DSH 进程；容器和卷由 `runUserImage` 和 lifecycle 的 `registerContainer` 回收。(d) 的浏览器不在其中，按 `permission-browser-fixture.mjs:536-547,585-601` 的 finally 顺序回收：`page.close()`、`browser.chrome.stop()`、`rescueChrome(<profile>/chrome.receipt.json)`、删除临时 profile。
- 边界：不改 `platform/src/`、`plugins/`、`images/`。已有测试和夹具一律不改，只 import 已经导出的函数。`platform/test/README.md` 的既有段落不改，只有 `pnpm lint:*` 要求时才加一行列出新用例。

Review focus (11.1): 每个 holds 的判定与 issue 的问法一致，没有在测试里变弱；观测是原始数据（返回值、文件差异、enum、DOM），不是推断；判定为 does not hold 时测试仍然通过且证据完整；三种字段值的核对没有漏洞；(b) 有基线；(e) 的组合在 bundle 关闭后重新采集；客户端插件按决定 13 的路径拿停用 id；只用已导出的夹具函数，没有改动已有测试和夹具；holds 不能由 `notApplicable` 或 `failed` 推出；体量在豁免说明范围内。

Non-goals (11.1): 实现停用开关、覆盖层过滤或 `disabledAgents`（第 13 组）；清除个人默认（第 15 组）；中文提示的产品实现（18.1）；17.1、17.2 的正式用例（本探测只给结论，不承担它们的断言）；改生成器或夹具的行为；真实模型。

## 12. Agent 目录：清单读取、存储、审计和接口（`platform/src/plugin-catalog/`、`platform/src/db/`、`platform/src/audit/`、`platform/src/admin/`）

依赖：第 2 组（清单格式）、第 11 组。

- [ ] 12.1 `platform/Dockerfile` 复制 `plugins/office-agents/agents.json`；`platform/src/plugin-catalog/` 增加读取并校验清单的函数（与 `readPluginCatalog` 同一模块、同一报错风格）及单元测试；验证：`pnpm test`、`pnpm lint:deps` 通过
- [ ] 12.2 迁移 9 新增 `agent_settings(agent_id, enabled)` 和设置读写函数，未知 id 拒绝；验证：`pnpm test`、`pnpm test:integration` 中迁移用例
- [ ] 12.3 审计写入函数接受 `agent-catalog.updated`；验证：audit-log 规格「每种事件保留元数据」的单元用例
- [ ] 12.4 `GET/PUT /_platform/api/admin/agent-catalog`，响应 schema、整份提交、拒绝停用 `office-general`、未知 id 和未知字段 400、保存写审计；`pnpm contract:write` 重新生成 `schemas/openapi.json`；`smoke/` 加 hurl 用例；更新 `platform/src/admin/README.md`；验证：真实 TCP 集成测试覆盖 401/403/400/200 和审计，`pnpm contract:check`、`pnpm smoke` 通过

Suggested fixture level: expanded - 新的公开接口、迁移和审计事件
Minimal mergeable slice: 12.1–12.4 同一 PR（读取器、表和事件在接口之前没有生产调用方）

Risk packs (12.1–12.4): fixture level expanded（与 issue 建议一致：新的公开接口、迁移和审计事件）。selected - Public API（新路由、请求与响应 schema、`schemas/openapi.json`）、数据库（迁移 9、只前进）、Auth（当前管理员；未登录 401、员工 403）、审计（封闭事件列表新增一项）、Config（平台镜像随附的清单在 `buildApp` 时读取，缺失或格式错让启动失败）、镜像（`platform/Dockerfile` 多复制一个文件，giap-vps 车道证明平台镜像能启动）。not selected - 覆盖层生成器（第 13 组）、编排器（第 14 组，关键路径不动）、页面（第 16 组）、用户镜像、DSH 插件、真实模型。

PR 体量：issue 已写明预计超过 400 行，tasks.md 契约行禁止拆分（「12.1–12.4 同一 PR（读取器、表和事件在接口之前没有生产调用方）」），PR 加 `diff-limit-exempt` 并在描述中引用该契约行。

- 12.1 清单读取：
  - `platform/Dockerfile` 运行阶段加 `COPY plugins/office-agents/agents.json ./plugins/office-agents/agents.json`，与 `images/dsh-user/catalog.json` 那一行同样的写法；构建上下文是白名单（`platform/Dockerfile.dockerignore` 第一条为 `**`），所以同时在 `!images/dsh-user/catalog.json` 之后加 `!plugins/office-agents/agents.json`（该文件已被 git 跟踪，`platform-dockerignore.integration.test.ts` 的「只放回已跟踪文件」仍成立）；源码树、构建产物和平台镜像里该文件都在 `platform/src/plugin-catalog/` 往上三级的 `plugins/office-agents/agents.json`（与 `DEFAULT_CATALOG_PATH` 同一推法）。
  - 在 `platform/src/plugin-catalog/` 里加 `readAgentManifest(path = <默认路径>)`，经 `index.ts` 导出。报错风格与 `readPluginCatalog` 相同：`Agent manifest <path> <detail>`，只说路径和位置（`agent <n> field <key> is invalid` 之类），不回显文件内容。读文件、JSON 解析和顶层/逐项校验的骨架与 `readPluginCatalog` 共用（抽出共用部分或让两者走同一个函数），不复制一份；jscpd 3% 门禁不放宽。
  - 校验：顶层恰为 `version`、`agents`，`version === 1`，`agents` 为非空数组；每项的键集合恰为 `id, name, description, version, disableable, skillDirs, digest`；`id` 为 kebab-case 且不重复；`name`、`description` 为非空字符串；`version` 为 semver（`X.Y.Z`，非负整数，无前导零）；`disableable` 为布尔；`skillDirs` 为数组（可以为空：`office-data`、`office-slides` 的是 `[]`，`agents.json:64,73`），每项为非空字符串；`digest` 为 64 位小写十六进制。平台只用 `id、name、description、version、disableable`，但多余或缺少的键一律拒绝，与插件目录读取器一致。不在平台里重新计算 `digest`（那是 `plugins/office-agents/` 单元测试的事，决定 3）。
  - 返回类型 `AgentManifest { agents: readonly AgentEntry[] }`，保持清单顺序。
  - `platform/test/platform-image.docker.test.ts`（只在 giap-vps 跑）：照 `catalog.json` 的写法，镜像内 `/app/plugins/office-agents/agents.json` 的 sha256 与仓库文件一致，并在镜像里用构建产物的 `readAgentManifest()` 读出十项；迁移后的表名列表加上 `agent_settings`（迁移 9 新建这张表，不加就会失败）。
  - 单元测试（`catalog.test.ts` 或同模块新测试文件）：仓库里的真实 `agents.json` 读出十项，顺序与文件一致，只有 `office-general` 的 `disableable` 为 `false`；每条拒绝规则各一个用例（读不到、非 JSON、顶层多键、version 不为 1、空数组、缺键、多键、各字段非法、id 重复），断言错误信息含路径和位置、不含文件内容。
- 12.2 迁移 9 与读写函数：
  - `platform/src/db/migrations/9-agent-settings.sql`：`CREATE TABLE agent_settings (agent_id TEXT NOT NULL PRIMARY KEY, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)))`。不插入任何行：没有行即为启用（决定 4）。
  - `platform/src/db/` 新文件 `agent-settings.ts`（同名测试 `agent-settings.test.ts`）放两个函数，经 `index.ts` 导出：`readAgentSettings(database)` 返回 `Record<agentId, boolean>`（只有存了的 id）；`writeAgentSettings(database, states, knownIds)` 整份替换：`states` 的键必须恰为 `knownIds`，否则抛 `SettingsValidationError`（或同类的已有校验错误）且不写；写时先删全部行再按 `knownIds` 顺序插入。db 模块不 import `plugin-catalog`（`plugin-catalog` 已经 import db，反过来是环），已知 id 由调用方传入。
  - 读的时候遇到 `enabled` 不是 0/1 的行（CHECK 已挡住）不需要额外处理；清单里已经没有的 id 留在表里时，读出后由调用方按清单过滤，与 `catalogStates` 忽略目录外 id 的做法相同。
  - 写死迁移账本或表名的现有位置随迁移 9 更新，除此之外不动这些用例：版本断言 `[1..8]`（`platform/src/db/migrate.test.ts:146-151`、`platform/test/db.integration.test.ts:347,447`、`platform/test/admin-plugin-catalog.integration.test.ts:81`、`platform/test/admin-document-server-config.integration.test.ts:110`、`platform/test/admin-ragflow-config.integration.test.ts:58`）改为到 9；用例标题里的 `8-instance-document-server` 改为 9 的文件名，「version-8 ledger」（上面三个 admin 集成测试的标题，`:73`、`:93`、`:49`）改为 version-9；`scripts/e2e-scenario.sh:96-111` 的表名列表加 `agent_settings`、版本列表加 9（它由 CI 的 `pnpm e2e` 执行）。
  - 测试：`pnpm test` 覆盖两个函数的正常和拒绝路径（未知 id、缺 id、值不是布尔）且拒绝后表不变；`pnpm test:integration` 的迁移用例证明全新库与从迁移 8 升级的库都有空的 `agent_settings`，`schema_migrations`（或现有的版本记录方式）到 9。
- 12.3 审计事件：`platform/src/audit/record.ts` 的 `EVENT_DETAIL_FIELDS` 加 `'agent-catalog.updated': []`（没有细节字段）。「每种事件保留元数据」的单元用例里加上这一种，并按现有用例的写法证明它保留时间戳、操作者、来源地址，省略的可选列为 NULL。后台审计页的中文名（`platform/web/src/audit-page.tsx` 的 `EVENT_NAMES`）不在本 PR：`platform/web/` 不是第 12 组的模块，编排方在 #808（第 16 组）记一条，由页面 PR 一并加上。
- 12.4 接口：
  - 新文件 `platform/src/admin/agent-catalog.ts`，经 `routes.ts` 注册；清单在 `buildApp` 时读一次（`routes.ts:244-252` 读 `readPluginCatalog()` 的同一处、同样经 `done(error)`），读失败让 `buildApp` 失败。
  - 复用 `registerConfigRoute` 的提交边界：同一事务里鉴权（当前管理员）、校验、写入、审计、计数 `runningInstances`、投影；鉴权、事务、审计和错误处理只有一份实现。`registerConfigRoute` 现在只读写 `settings`，为它加一个可选的存储钩子（例如 descriptor 上的 `store: { read(database), write(database, patch) }`，不给时仍是 `readSettings`/`writeSettings`），既有八个 descriptor 的行为和测试不变；`name` 与 `auditType` 联合类型各加一项。不另写一个带鉴权和事务的路由。
  - 请求体：恰为 `{ entries: [{ id, enabled }] }`，覆盖清单每个 id 恰一次，`enabled` 为布尔。以下一律返回固定的 400（`invalidMessage`），不改存储、不写审计，全部由 descriptor 的 `patch()` 返回 `null` 产生（`config-route.ts` 把写入时抛出的校验错误回显为 `error.message`，不是固定文字；`writeAgentSettings` 的拒绝只是 db 层兜底，正常请求走不到）：未知 id、缺 id、重复 id、`enabled` 不是布尔、项或顶层带未知字段、把 `disableable: false` 的项设为 `false`（即 `office-general`）。规则依据清单的 `disableable` 字段，不在代码里写死 `office-general`。
  - 响应（GET 与 PUT）：`{ entries: [{ id, name, description, version, disableable, enabled }] }`，按清单顺序；`enabled` 为存储值，没有行时为 `true`；`disableable: false` 的项恒为 `true`。PUT 另带 `runningInstances`（共用边界已有）。保存写一条 `agent-catalog.updated`，操作者为该管理员，对象为空。
  - 单元测试（`platform/src/**` 每个文件 80% 覆盖率只在单元项目里统计，`platform/test/` 的集成测试不计入；`pnpm lint:tests` 要求同名测试）：`platform/src/admin/agent-catalog.test.ts` 覆盖 descriptor 的每一类 400 与投影（没有行时 `true`、清单外的存储行被忽略）；`config-route.test.ts` 加一个使用存储钩子的用例，既有用例不改。
  - `pnpm contract:write` 重新生成 `schemas/openapi.json`，不手改。
  - `smoke/` 新增 hurl：未登录的 GET 与 PUT 返回 401 和 JSON 错误体（smoke 不带登录，已登录路径由集成测试负责）。
  - `platform/src/admin/README.md` 加一条，写法同 plugin-catalog 那条：清单来源与读取时机、请求和响应形状、各类 400、`disableable` 规则、存储（迁移 9，没有行即启用）、审计事件、下次启动生效。
  - 真实 TCP 集成测试（`platform/test/` 下，沿用 `platform/test/admin-plugin-catalog.integration.test.ts` 的起服务和登录方式）：未登录 401、员工 403、上面每一类 400 各一个请求且每次之后 GET 结果和审计行数不变、管理员保存停用两个专业 Agent 返回 200 且 GET 读回、审计新增恰一条 `agent-catalog.updated` 且操作者为该管理员、对象为空；再保存一次全部启用，读回全部 `true`。
- ① 证据：`pnpm check` 退出 0（含 `contract:check`、`duplicate-code`、`dead-code`、`lint:deps`、`lint:tests`）；e2e 证据不在本机取（`scripts/e2e-engine.mjs:8-10` 只在非 root 的 Linux 上运行）：迁移和构建产物读取的清单路径都变了，编排方核对 PR 最终 head 上 CI「Integration, build, contract, e2e」job 中 `pnpm e2e` 这一步通过（`.github/workflows/ci.yml:102-103`），`scripts/e2e-scenario.sh` 的改动由 diff 审查加这一步证明；`pnpm test:integration` 中迁移用例与新接口用例的输出；`pnpm dev:bg` 后 `pnpm smoke` 退出 0，然后 `pnpm dev:stop`；`openspec validate stage-3-agents-offline-capacity --strict --no-interactive` 通过。实现方不能跑 `test:docker`、`test:deploy`；`platform/Dockerfile` 改了，编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`，custody 计数不变（43/152，本 PR 只改已有 Docker 用例），`test:deploy` 起平台镜像即证明清单已复制进镜像且能读。
- ② 失败要响：清单缺失或非法时平台启动失败，不退回「全部启用」；读到清单外的存储行时按清单过滤，不报错。
- 边界：不改 `platform/src/managed-config/`、`platform/src/orchestrator/`、`platform/web/`、`plugins/`、`images/`。不改 `agents.json` 本身。既有 descriptor 的接口行为不变。允许改 `platform/Dockerfile.dockerignore` 中新增的那一行。既有测试和脚本的断言不变，只有两类例外：迁移账本与表名（含 `scripts/e2e-scenario.sh`）随迁移 9 更新；`platform-image.docker.test.ts` 的表名列表加 `agent_settings` 并加清单的检查。

Review focus (12.1–12.4): 读取器与 `readPluginCatalog` 没有两份骨架；校验是否把清单的每个字段都锁住；`writeAgentSettings` 拒绝后表不变、整份替换不留旧 id；共用提交边界的扩展没有改变既有八个接口的行为；400 的每一类都不改存储、不写审计；`office-general` 规则来自 `disableable`；响应 schema 与 `schemas/openapi.json` 一致；Dockerfile 路径在源码树、构建产物和镜像里一致；db 与 plugin-catalog 之间没有环。

Non-goals (12.1–12.4): 覆盖层写入启用状态（第 13 组）；编排器读取状态（第 14 组）；页面与审计页中文名（第 16 组）；清除个人默认（第 15 组）；在平台重新计算 `digest`。

## 13. 覆盖层生成 Agent 启用状态（`platform/src/managed-config/`；调用方在 `platform/src/orchestrator/`，关键路径）

依赖：第 10、12 组（委派名单过滤要求路由 PR 已把「`agent_preset` 必须显式传入」写进人设，否则去掉默认 `agentPreset` 会让公文委派回退）。

11.1 结论带来的改动（用户决定，2026-12-11，见 design 决定 4「11.1 的结果与用户决定」）：13.1 中「固定部署默认」一条改为覆盖层不写部署默认（强制关时仍写 `standard`）；「整行重写综合办公」不再只在强制开时发生，而是不论 bundle 状态，覆盖层始终整行替换 `preset-office-general` 的 `config`，名单按启用状态过滤。规格 `managed-config`「Agent 启用状态经覆盖层下发」中相应的要求和场景由本组 fixture 改写。

- [ ] 13.1 `generate-agents.test.ts`（新建，见 fixture ①）先写失败用例：每个被停用的预设都写出 `{id, disabled:true}`（不论是否出现在组合中；bundle 强制关时与其停用行合并、不重复）；出现的被停用预设不再整行写出；bundle 强制开而员工已取消勾选时，重新写出的规范行里去掉被停用预设并过滤委派名单；委派名单按清单顺序、无默认；名单为空时去掉委派工具；不因启用状态写注册表行（强制关仍写 `standard`，强制开缺席时规范行里的注册表行原样写出）；`platform-nav` 配置含 `disabledAgents`；缺少或非法 Agent 状态抛出不含值的错误；验证：用例在现有生成器上失败
- [ ] 13.2 生成器加必需输入 `agentStates` 并实现上述规则；验证：13.1 通过，`pnpm test` 逐文件覆盖率不降
- [ ] 13.3 更新 `platform/src/managed-config/README.md`；验证：`pnpm lint:agents` 通过

Suggested fixture level: expanded - 改覆盖层生成规则，影响每个实例的组成
Minimal mergeable slice: 13.1–13.2 同一 PR（生成器的新必需输入在第 14 组接线前由调用方以全部启用传入，行为不变）

Risk packs (13.1–13.2): fixture level expanded（与 issue 建议一致：改覆盖层生成规则，影响每个实例的组成）。selected - 覆盖层生成规则（纯函数，全部由 `generate-agents.test.ts` 证明）、兼容性（全部启用时输出不变，见 ②）、关键路径（`platform/src/orchestrator/` 只加读取清单并传入全部启用的几行）、共享测试夹具（`migrationOverlayInput` 等生成器调用方补上新输入）。not selected - 读取 Agent 启用状态与组合读取器（第 14 组）、清除个人默认（第 15 组）、`platform-nav` 客户端（第 18 组；本 PR 只写配置键，宿主一半现在忽略未知键，`plugins/platform-nav/index.js:39-46`）、真实模型、页面。

PR 体量：用户 2026-12-12 决定单 PR 加 `diff-limit-exempt`（估约 550–650 行；契约行「13.1–13.2 同一 PR」）。PR 先以 fixture 提交打开并加标签，再推实现。

11.1 之后的两项用户决定（2026-12-12）：

- 强制开而员工已取消勾选时，覆盖层重新写出的规范行中的注册表行原样保留（规格「Agent 启用状态经覆盖层下发」已改写）。
- 员工自选且不在组合中时，整行替换综合办公所需的规范 patch：本 PR 只在生成器里定规则；组合读取器在员工自选状态下也读 office bundle 规范 patch 的改动归第 14 组（#806）。

- 输入：`ManagedConfigInput` 加必需字段 `agentStates: readonly { id: string; enabled: boolean }[]`，按 Agent 清单顺序。校验（失败时抛 `TypeError`，信息不含任何标识或值）：是数组；每项恰为 `id`、`enabled` 两个键；`id` 为 kebab-case 且不重复；`enabled` 为布尔；含 `office-general` 且为启用。kebab-case 判定复用 `platform/src/plugin-catalog/catalog.ts:11` 的 `KEBAB_ID`（经 `index.ts` 导出），不另写正则。校验放在 `hasCompleteModelSettings` 之前（与 `generate.ts:314-346` 的其他输入校验一样），模型未配置时非法 `agentStates` 也抛错。清单外的标识由调用方保证（第 14 组按清单构造），生成器不另持一份清单。
- 标识对应：清单标识 `X` 对应预设行 id `preset-X`（`plugins/office-agents/cordis.patch.yml` 的插入 id）。被停用的专业 Agent 集合 `D` = `agentStates` 中 `enabled: false` 的标识；已启用的专业 Agent 列表 `E` = 其余非 `office-general` 的标识，保持 `agentStates` 顺序。`office-agents` 是 office bundle 的目录 id。
- 规则（`D` 为空时以下各条都不改变输出，见 ②）：
  1. 停用行：对 `D` 中每个 `X` 写 `{ id: 'preset-X', disabled: true }`，按 `agentStates` 顺序，排在目录行（`catalog.rows`）之后、Office 行之前。office bundle 为 `forced-off` 时不写（强制关的停用行已覆盖它插入的全部预设）。
  2. 观测到的预设：`input.presets` 中 id 为 `preset-X`（`X ∈ D`）的预设不再整行写出。
  3. 强制开且出现：`forcedOnRows` 写的 `{id, disabled: false}` 跳过 `D` 对应的预设 id（否则会把停用行之前的状态翻回启用，且同一 id 出现两种状态）。
  4. 强制开且缺席：重新写出的规范行里，插入条目中去掉 `D` 对应的预设条目；`preset-office-general` 条目按第 5 条过滤；注册表行等其余行原样、顺序不变。
  5. 委派名单过滤（作用于 `office-general` 预设的 `config.plugins`，像 `filterPlugins` 一样递归进入 group）：`name === '@deepseek-ai/dsh-tool-subagent'` 的条目（按包名匹配，不按行 id），其 `config.allowedAgentPresets` 换成 `E`，删除 `config.agentPreset`（若有）；`E` 为空时去掉整个条目。`@deepseek-ai/dsh-tool-subagent-control` 不动。过滤与联网工具过滤（`transformPreset`）都作用时结果与顺序无关，测试覆盖两者同时开启。不修改输入对象。
  6. 综合办公整行：
     - 观测到（`input.presets` 含 `preset-office-general`）：它的整行重写按第 5 条过滤。
     - 强制开且缺席：由第 4 条处理，不另写。
     - `forced-off`：不写。
     - 既不是 `forced-on` 也不是 `forced-off`（员工自选，或目录里没有 `office-agents`）且未观测到、`D` 非空：在第 1 条的停用行之后写 `{ id: 'preset-office-general', config: <过滤后的 config> }`，只带这两个键；config 取 `input.bundles` 中 id 为 `office-agents` 的规范 patch 里 `preset-office-general` 插入条目的 `config`，先经联网工具规则再经第 5 条。`input.bundles` 没有 `office-agents`，或其规范 patch 中找不到该条目时抛 `TypeError`（不含值）。`D` 为空时不写。
  7. 部署默认：不新增任何 `agent-preset-registry` 行。强制关仍写 `standard`，强制开缺席时规范行中的注册表行原样（规则 4）。测试用负断言：`D` 非空、bundle 为 `employee`/强制开出现时，输出中没有 `agent-preset-registry` 行。
  8. `platform-nav` 行 `config` 变为 `{ admin, pluginCatalog, disabledAgents }`，`disabledAgents` = `D`（按 `agentStates` 顺序），没有时 `[]`，不论 bundle 状态都写。
- ① 13.1 测试放在新建的 `platform/src/managed-config/generate-agents.test.ts`（`max-lines` 800 不跳过测试文件，`eslint.config.mjs:25`；`generate.test.ts` 与 `generate-catalog.test.ts` 已接近上限；`scripts/check-test-pairing.sh` 允许多一个测试文件，`generate-catalog.test.ts` 是先例）。先在现有生成器上跑红，PR 描述记红的输出。要求：上面每条规则至少一个用例，并覆盖：
  - 规格「Agent 启用状态经覆盖层下发」每个场景中生成器可断言的部分（「停用一个专业 Agent」「专业 Agent 全部停用」「bundle 强制关」（预设行与只有强制关时逐字节相同）「员工自己关掉了 bundle」「强制开而员工已取消勾选」「全部启用时输出不变」「员工自选而缺席时没有规范 patch」「相同输入得到相同文档」）；运行时子句（实例能启动、能完成一轮对话、运行中重新勾选）归 14.1 和 17.2，不在本 PR。
  - 「纯生成受管覆盖层」的「缺少 Agent 启用状态」：每类非法输入各一例，断言错误信息不含所给的标识。
  - 「受管覆盖层启用平台入口插件」的「被停用的 Agent 随平台入口行下发」。
  - 标识对应：`plugins/office-agents/agents.test.js:107-116,145-160,236` 已证明每个预设行 id 恰为 `preset-<config.id>`、综合办公的委派名单恰为清单的专业 Agent 且按清单顺序；平台侧再加一个用例，以 `readAgentManifest()` 构造 `agentStates`（停用其中两项），断言停用行的 id 恰为 `preset-<清单 id>`、`disabledAgents` 恰为这两项。对应不上时停用行的目标不存在会被静默跳过，所以这两处测试都不能少。
- ② 兼容性：全部启用时，输出与本 PR 之前的生成器相比只有 `platform-nav` 的 `config` 多出 `disabledAgents: []`。现有测试没有整份文档的期望值，所以基准这样取：在 `generate-agents.test.ts` 里先写好五个输入（office bundle 为 employee 出现/缺席、forced-on 出现/缺席、forced-off；联网工具关闭），输入中 `office-general` 预设带一个 `tool-subagent` 条目，其 `allowedAgentPresets` 与 `E` 不同并带 `agentPreset`，使第 5、6 条若在 `D` 为空时误生效就能被看出；在改 `generate.ts` 之前用现有生成器（base `47db0e76`）对这五个输入各算一次 content 的 sha256，作为常量写进测试并在 PR 描述记下 base SHA 和算法。新生成器的输出解析后删去 `platform-nav` 的 `config.disabledAgents`、再 `JSON.stringify`，其 sha256 必须等于该常量。这是从旧实现取基准，不是按新实现重新生成期望。
- ③ 调用方（关键路径部分）：`platform/src/orchestrator/orchestrator.ts` 在 `createOrchestrator` 读 `readPluginCatalog()` 的同一处读 `readAgentManifest()`（读失败让启动失败），经启动输入传到 `start.ts`（涉及 `start-identity.ts:23` 的 `StartUserContainerInput`、`orchestrator.ts:34-37` 的 `Omit` 和启动调度的入参），`generateManagedConfig` 调用处传 `agentStates: manifest.agents.map(({ id }) => ({ id, enabled: true }))`。`start.ts` 已有 798 行（上限 800），最多加 2 行：在组装生成器输入的对象里加一行，或在 `orchestrator.ts` 里先算好 `agentStates` 再传入。`start.test.ts`（797 行）只改平台入口配置断言。不读 `agent_settings`、不改 `catalogInput` 和组合读取器（第 14 组）。全部改动的编排器行在 PR 描述中逐一列出供人工白盒审查（用户已决定关键路径的人工审查推迟到 Epic #780 汇总）。
- ④ 其他生成器调用方一律补上全部启用的 `agentStates`：`platform/test/managed-policy-fixture.ts` 的 `migrationOverlayInput`（经它覆盖 `credential-priority-fixture.ts`、`model-refusal-fixture.ts`、`office-delegation.docker.test.ts`、`permission-tiers.docker.test.ts`、`permission-browser-fixture.mjs`、`agent-disable-probe.docker.test.ts`），以及直接构造输入的 `generate.test.ts`、`generate-catalog.test.ts`、`write.test.ts`；实现方用 `git grep -n "generateManagedConfig(\|ManagedConfigInput"` 列全并写进 PR 描述。精确断言 `platform-nav` 配置的现有位置只加 `disabledAgents: []`，其余断言不改：`generate.test.ts:647,706-707`、`generate-catalog.test.ts:464,477-479,497,505-509`、`start.test.ts:259-267`、`admin-config-activation.docker.test.ts:285,308`（实现方再 grep 一遍确认没有遗漏）。`generate.test.ts` 已有 779 行，只改输入和这些断言。
- ⑤ 证据：`pnpm check` 退出 0（逐文件覆盖率不降）；13.1 用例在旧生成器上红的输出；`openspec validate stage-3-agents-offline-capacity --strict --no-interactive` 通过。改了 Docker 用例和夹具，编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`，custody 计数不变（43/152）。
- 边界：不改 `platform/src/managed-config/read.ts`、`start.ts` 的 `catalogInput`、`platform/src/db/`、`platform/src/admin/`、`plugins/`、`images/`。13.3（README）另立 issue，本 PR 不改 `platform/src/managed-config/README.md`。

Review focus (13.1–13.2): 每条规则与规格逐句一致；`D` 为空时输出只多 `disabledAgents: []`；强制开出现时不会把被停用的预设写回启用；委派过滤按包名、递归、不改输入；员工自选缺席且无规范 patch 时抛错而不是静默不写；没有新增注册表行；错误信息不含值；所有生成器调用方都补了输入；编排器改动只有读取清单和传全部启用。

Non-goals (13.1–13.2): 读取管理员保存的启用状态（第 14 组）；组合读取器读员工自选 bundle 的规范 patch（第 14 组）；README（13.3）；清除个人默认（第 15 组）；停用提示的客户端（第 18 组）；实例运行时证据（14.1、17.2）。

Fixture (13.3, #805): fixture level light（只改一个 README，规则已由 13.1–13.2 实现和测试，本任务只把它写成文档）。selected - 文档与实现一致。not selected - 代码、测试、运行时证据（文档改动，PR 写明 review-only 的理由）。

- 位置：`platform/src/managed-config/README.md`「Generator inputs and rows」节，在该节现有段落之后另起一段，不改现有段落的文字，只在两处加指向新段落的引用：`README.md:9` 开头列必需输入处补上 `agentStates`；同一段「`forced-on` writes `{ id, disabled: false }` per inserted id when present and the whole canonical patch … when absent」处注明有 Agent 被停用时按新段落处理（出现时跳过被停用的 id，缺席时去掉被停用条目并过滤委派名单，`generate.ts:215-231`）。
- 内容（逐条对应 `platform/src/managed-config/generate.ts` 在 `206ed3b4` 的实现和 13.1 的规则 1–8，用英文写，与本 README 其余部分一致）：
  - 必需输入 `agentStates`（`{ id, enabled }[]`，按 Agent 清单顺序）及其校验：不是数组、多余或缺少键、非 kebab-case 或重复的 id、非布尔的 `enabled`、缺少或停用 `office-general` 都抛出不含值的 `TypeError`；校验先于模型设置是否完整的判断。清单外的 id 由调用方保证。
  - 标识对应 `X` → `preset-X`；`D`（停用的专业 Agent）与 `E`（启用的专业 Agent，保持顺序）。
  - 规则 1–8 各一句：停用行不论该预设是否出现在组合中都写（员工运行中重新勾选 bundle 时它仍保持停用，`generate.ts:326-329`），位置在目录行之后、Office 行之前，强制关时不写；观测到的被停用预设不整行写出；强制开出现时不翻回启用；强制开缺席时的规范行（去掉 `D`、过滤综合办公、注册表行原样）；委派名单按包名递归过滤、去掉 `agentPreset`、`E` 为空时去掉工具、与联网工具过滤同时作用、`subagent-control` 不动；综合办公整行在四种 bundle 状态下的来源，以及员工自选缺席而没有规范 patch 时抛错；不因启用状态写注册表行；`platform-nav` 的 `disabledAgents`。
  - `D` 为空时输出与之前相比只多 `disabledAgents: []`。
  - 当前接线：编排器目前从 Agent 清单构造「全部启用」传入；读取管理员保存的状态、组合读取器在员工自选时读 office bundle 规范 patch，都归第 14 组（#806），在那之前管理员的停用不影响实例。这句话写明它描述的是第 14 组之前的状态，由第 14 组的 PR 改写。
  - 已接受的限制：强制开而员工已取消勾选时，规范行中的注册表行原样写出（默认 `office-general`，即便员工此前选过别的默认）；被停用的预设在 DSH 中的表现（目标不存在时 DSH 跳过该行并告警）不在本段证明，运行时证据归 14.1 和 17.2。
- 不写：第 15 组（清除个人默认）、第 18 组（停用提示客户端）的行为；任何尚未实现的东西写成已实现。
- 证据：`pnpm lint:agents`、`pnpm fmt:check` 通过；`git diff -z --no-renames --name-only origin/main...HEAD | bash scripts/docs-only-diff.sh` 判为文档改动（不跑 giap-vps 车道）；`openspec validate stage-3-agents-offline-capacity --strict --no-interactive` 通过。
- 评审：一个 correctness 席位逐句对照 `generate.ts` 和规格「Agent 启用状态经覆盖层下发」，找出与实现不符或遗漏的规则。

## 14. 编排器传入 Agent 状态（`platform/src/orchestrator/`，关键路径）

依赖：第 13 组。

用户决定（2026-12-12，#804）：组合读取器（`platform/src/managed-config/read.ts`）在 office bundle 为员工自选时也读它的规范 patch、且不套用强制态 bundle 的部分组成和空 patch 校验，`catalogInput` 相应请求它，归本组；第 13 组的生成器在有专业 Agent 被停用、综合办公不在组合中而拿不到该规范 patch 时抛错。

- [ ] 14.1 编排器每次启动读取 Agent 状态传给生成器（`platform/src/orchestrator/start.ts`）；验证：giap-vps `pnpm test:docker` 中新增用例（确定性模型）：停用 `office-slides` 后重启，预设选择器无该项、综合办公 `agent_preset` 的可选值不含它、以 `office-slides` 委派在子 Agent 创建前被拒；九个专业 Agent 全部停用时综合办公没有委派工具且能完成一轮对话；员工关掉 bundle 时实例照常启动、新 Session 可用

Suggested fixture level: expanded - 关键路径，改编排器启动输入
Minimal mergeable slice: atomic - 一处接线和它的 Docker 证据

Fixture (14.1, #806): fixture level expanded（关键路径，改编排器启动输入和组合读取器）。

Risk packs: selected - 关键路径（`platform/src/orchestrator/` 的接线行，PR 描述逐行列出供人工白盒审查，用户已决定推迟到 Epic #780 汇总）；组合读取器契约（员工自选 bundle 的规范 patch，不套用部分组成校验）；存储状态投影的唯一实现（`admin/` 改用它）；Docker 运行时证据（确定性模型）。not selected - 真实模型、页面、清除个人默认（第 15 组）、停用提示客户端（第 18 组）、运行中重新勾选（17.2）。

PR 体量：用户 2026-12-12 决定单 PR 加 `diff-limit-exempt`（估约 600–800 行；fixture 评审后加了 ⑤′ 和 `start-catalog.ts` 抽出，实际可能更多，PR 描述按实际行数说明）。PR 先以 fixture 提交打开并加标签，再推实现。

- ① 投影（唯一实现）：在 `platform/src/plugin-catalog/catalog.ts` 的 `catalogStates` 旁加 `agentStates(manifest, stored)`，返回 `{ id, enabled }[]`，按清单顺序、只含清单 id，`enabled = !disableable || stored[id] !== false`（存储里不在清单中的 id 被忽略，清单中没有存储行的 id 为启用，不可停用的 Agent 总是启用），经 `index.ts` 导出。`platform/src/admin/agent-catalog.ts` 的 `project` 改用它取 `enabled`（行为不变，现有 `admin-agent-catalog` 测试不改断言）。测试放 `catalog.test.ts`（或该模块已有的测试文件）：清单外的存储 id、缺行、不可停用者存为 false、全部停用、顺序。
- ② 每次启动读取：在同一次启动里与 `readSettings(database)` 一起读 `readAgentSettings(database)`，经 ① 投影后作为生成器的 `agentStates`；不在编排器构造时或入队时读。删去 `orchestrator.ts:323` 的常量和 `StartUserContainerInput` 上的 `agentStates` 字段（`start-identity.ts:42`、`orchestrator.ts:36` 的 `Omit`、`orchestrator.ts:507`），清单本身仍在构造时读一次（读失败让启动失败），以 `agentManifest`（或同义名）随 `pluginCatalog` 一起传入。`start.ts` 有效行数现为 799（上限 800），放不下：把 `catalogInput`（`start.ts:97-110`，连同它的注释）原样移到新文件 `platform/src/orchestrator/start-catalog.ts` 并在那里扩展（接收启动输入和 `settings`，读 `readAgentSettings(input.database)`，返回 `bundleIds`、③ 的员工自选读取列表、覆盖层输入中的 `pluginCatalog` 与 `agentStates`），同名测试 `start-catalog.test.ts`（`scripts/check-test-pairing.sh`）。`start.ts` 改动后有效行数不得超过 800，不加 eslint 例外；`startUserContainer` 在 `max-lines-per-function` 200 的上限，不往里加行（`catalogInput(input, settings)` 的调用替换原调用）。`orchestrator.ts:505-510` 的 `schedule` 在出队执行 `start` 时才运行，所以在 `start` 内读即满足每次启动读。
- ③ 组合读取器（`platform/src/managed-config/read.ts`）：office bundle（`office-agents`，manageable）为 `employee` 且至少一个专业 Agent 被停用时，`catalogInput` 也请求它的规范 patch（全部启用时生成器用不到它，不请求，现有默认设置下的启动和所有 `bundles: []` 的假组合输出——`platform/test/container-start-fixture.ts:29-43` 的 `COMPOSITION`、`start-identity.test.ts:148`、`start.test.ts:863-870` 等——都不变；这是对用户决定「员工自选时也读」的收窄，只在需要时读，理由写进 PR 描述）；读取器对它做与强制态相同的结构校验（行为对象、insert 条目有 id、预设条目合法），但不套用部分组成拒绝；`present` 照常计算（生成器对员工自选 bundle 不使用它）。强制态 bundle 的校验不变。目录里没有 `office-agents`、它是强制态、或没有 Agent 被停用时不额外请求。接口形状由实现方定（例如第二个 id 列表），但不能让员工自选的其他 bundle 被读取；测试辅助 `collectComposition`（`platform/test/managed-policy-fixture.ts:248-258`）同步支持新接口。读取器测试（`read.test.ts`，有效 398 行）至少覆盖：员工自选的 office bundle 部分出现时不拒绝、强制态部分出现时仍拒绝、两类同时请求时结果顺序和 id 正确、员工自选 bundle 缺失规范文件时失败（与强制态相同）。`readManagedComposition` 的文档注释（「`employee` bundles are never read」）和 `catalogInput` 的注释同步改写。
- ④ 编排器级测试（放在 `start-catalog.test.ts`；`start.test.ts` 有效 798 行，不往里加用例；按 ③ 全部启用时不请求，现有断言应不变，若有变化逐条列进 PR 描述）：同一个编排器先后两次启动同一员工（两次之间先停掉实例或把实例行改成终止态，否则 `start.ts:691-702` 会复用运行中的容器、不重新生成覆盖层），两次之间用 `writeAgentSettings` 改存储，并断言保存之后、第二次启动之前覆盖层文件字节不变（规格「保存后下次启动生效」），断言第一次覆盖层没有停用行、第二次有 `{ id: 'preset-office-slides', disabled: true }`、`disabledAgents` 恰为 `["office-slides"]`（证明每次启动读、不是构造时读）；存储里有清单外的 id 时启动照常、该 id 不出现在覆盖层；office bundle 为员工自选且缺席、有 Agent 被停用时覆盖层有只替换 config 的 `preset-office-general` 行（规范 patch 来自组合脚本的输出），组合脚本请求了 office bundle；全部启用时组合脚本没有请求它。
- ⑤ Docker 用例（新建 `platform/test/agent-enable.docker.test.ts`，B 类：测试自己调生成器、自己启动 DSH，不新建「编排器 + 确定性模型」夹具）：Agent 状态来自真实的 SQLite（`openDatabase`/`applyMigrations` 建临时库，`writeAgentSettings` 写入，`readAgentSettings` 读出，经 ① 投影），组合由真实镜像里的 `collectComposition` 读出（按 ③ 请求员工自选的 office bundle），覆盖层由 `generateManagedConfig` 生成。复用 `agent-disable-probe-host.mjs` 的确定性适配器，不新建模型夹具：预设列表用 `agentPresets/list`，工具参数用适配器日志的 `subagent.properties.agent_preset.enum`（`agent-disable-probe-evidence.ts:185` 的读法），关掉 bundle 用 `CLOSE_BUNDLE`（`agent-disable-probe.docker.test.ts:109-117`），一轮用它的 `session` 步骤加 `turn`。适配器现在只回文本（`agent-disable-probe-host.mjs:49-66`），为 (a) 扩展它：用户文本含约定标记时，第一次回应发出 `subagent` 调用（`agent_preset: office-slides`），之后回文本；被拒从 `session/page` 的 `tool/result` 的 `isError` 读，子 Agent 数用 `session/list` 中 `parentSessionId` 等于父 Session 的行计（`office-writer-model-fixture.mjs:21-22` 的读法）；探针的 `KEEP`（`:153`）若丢掉 `tool/result`，新用例用自己的读取，不改 11.1 探针的证据形状。不带标记时适配器行为与现在逐字节相同，11.1 探针（`agent-disable-probe.docker.test.ts`）不改。`office-delegation-host.mjs:404-406` 已证明名单外的预设返回 `isError` 且不创建子 Agent。三个用例：
  - (a) 停用 `office-slides`：`agentPresets/list` 不含 `office-slides`，含其余九个；综合办公 Session 的 `subagent` 工具 `agent_preset` 可选值恰为其余八个专业 Agent、按清单顺序；模型以 `agent_preset: office-slides` 发出的委派返回错误，且没有创建子 Agent。
  - (b) 九个专业 Agent 全部停用：综合办公 Session 的工具列表没有 `subagent`，能完成一轮对话（确定性模型的回复到达、`turn/end`）。
  - (c) 员工关掉 office bundle（profile `dsh.profile.bundles` 去掉它）且 `office-data` 被停用：组合读取器在员工自选下读到规范 patch，覆盖层含 `office-data` 的停用行和只替换 config 的 `preset-office-general` 行；实例照常启动，不带 `agentPreset` 新建 Session 成功并完成一轮对话。全部启用时这一路径不触发，所以必须有被停用的 Agent。
- ⑤′ 经真实平台和编排器的用例：在 `platform/test/admin-config-activation.docker.test.ts`（416 行）新增一个 `it`，沿用该文件的 `startBrowserPlatform`、管理员注册和重启做法（`:30-320`）：管理员 `PUT /_platform/api/admin/agent-catalog` 停用 `office-slides` 后，保存前已启动的实例覆盖层文件字节和 inode 不变（照 `:221-239`）；管理员重启该员工实例后，覆盖层含 `{ id: 'preset-office-slides', disabled: true }`、`platform-nav` 的 `disabledAgents` 为 `["office-slides"]`，`gateway.rpc('agentPresets/list')`（`instance-gateway-docker-fixture.ts:39`）不含 `office-slides`，`session/create` 成功。不需要模型。
- custody 计数改为 44 个文件、156 个测试（新文件三个用例，`admin-config-activation` 多一个）；实现方若用例数不同，在 PR 描述写明并据此核对 lane。文件 `max-lines` 800 适用于测试。
- ⑥ 文档同步：`platform/src/managed-config/README.md` 中「Current wiring, before group 14 (#806) …」一句改写为接线后的事实（每次启动读存储、投影规则、员工自选且有 Agent 被停用时读取 office 规范 patch），同文件 `:9`「for a manageable bundle the composition reader loads the canonical … (mixed presence is an invalid composition)」补上员工自选 office bundle 的例外；`generate.ts:63` 的注释「each forced-state manageable bundle」同步；`platform/src/admin/README.md:14`「Changes apply at an instance's next start」核对为准确；`platform/src/orchestrator/README.md` 若描述启动输入则同步。
- ⑦ 证据：`pnpm check` 退出 0；①③④ 的新用例先红（PR 描述记红的输出）；`openspec validate stage-3-agents-offline-capacity --strict --no-interactive` 通过；编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`，custody 44/156，新用例四项通过。
- 未测：由编排器启动的实例完成一轮模型对话、在其中委派（经编排器启动的 Docker 用例只有不可达的模型地址，`container-start-fixture.ts` 的 `START_MODEL`）。停用后重启、选择器无该项、新 Session 可建由 ⑤′ 经真实编排器证明；委派名单、委派被拒、一轮对话由 ⑤ 证明，两者用同一个生成器、投影和读取器。PR 描述的 Risk 写明。
- 边界：不改生成器规则（第 13 组）、`plugins/`、`images/`、`platform/src/db/` 的表结构；不清除个人默认（第 15 组）；不写停用提示（第 18 组）。

Review focus (14.1): 每次启动读（不是构造或入队时）；投影唯一且 admin 行为不变；清单外存储 id 被忽略、`office-general` 不会因存储被停用；读取器只额外读员工自选的 office bundle、不放松强制态校验；`start.ts` 行数与函数上限；编排器改动行全部列出；Docker 用例确实走真实读取器和真实存储；(c) 有被停用的 Agent；⑤′ 走真实管理员接口和编排器；全部启用时组合请求与现在相同。

## 15. 清除指向被停用 Agent 的个人默认（`platform/src/orchestrator/`、`platform/src/audit/`、`platform/src/admin/`，关键路径，以 11.1(b) 为前提）

依赖：第 14 组、第 11 组结论 (b)。

11.1(b) 结论（2026-12-11）：个人默认在员工 profile 的 `cordis.patch.yml`（`profiles/web/`）中，是 `agent-preset-registry` 行的 `selectedDefault`；覆盖层盖不过它。用户决定本组照原设计进行：启动前只清除这一个字段。

- [ ] 15.1 审计写入函数接受 `instance.agent-default-cleared` 及封闭细节 `{agent}`；`platform/src/admin/audit-events.ts` 的细节投影和响应 schema 接受该细节，`pnpm contract:write`；验证：单元测试覆盖细节校验，真实 TCP 集成测试「个人默认清除细节经 HTTP 如实返回」，`pnpm contract:check` 通过
- [ ] 15.2 启动前在 `managed-composition` 家目录助手里清除指向被停用 Agent 的员工个人默认，写 15.1 的审计；验证：giap-vps Docker 用例：个人默认为 `office-slides` 时被清除且新 Session 用 `office-general`，个人默认为启用中的 `office-data` 时不变、不写审计

Suggested fixture level: expanded - 关键路径，启动前改写员工 profile 的一个字段，新增审计事件和 HTTP 细节
Minimal mergeable slice: atomic - 审计事件、HTTP 投影和写入方同一 PR，否则查询遇到未知细节会安全 500

Fixture (15.1–15.2, #807): fixture level expanded（关键路径：启动前改写员工 profile 的一个字段；新增审计事件和 HTTP 细节）。

Risk packs: selected - 关键路径（`platform/src/orchestrator/` 接线行逐行列进 PR 描述，人工白盒审查按用户决定推迟到 Epic #780 汇总）；员工数据改写（只删一个字段，其余字节级不变，原子替换）；审计契约（封闭细节、写入边界、HTTP 投影、openapi）；Docker 运行时证据（经真实编排器）。not selected - 审计页展示（#854，24.1）、预装包同步（第 19–20 组）、真实模型。

PR 体量：用户 2026-12-12 决定单 PR 加 `diff-limit-exempt`（估约 650–900 行）。PR 先以 fixture 提交打开并加标签，再推实现。

- ① 15.1 审计写入（`platform/src/audit/record.ts`）：`EVENT_DETAIL_FIELDS` 加 `'instance.agent-default-cleared': [AGENT]`，`AGENT` 为必需字段，值必须是 Agent 清单中 `disableable: true` 的标识（即专业 Agent；`office-general` 不可停用，不会被清除），清单经 `plugin-catalog` 的 `readAgentManifest()` 读取（经 `index.ts`；依赖方向 audit → plugin-catalog → db 无环，以 `pnpm lint:deps` 为准），错误信息固定、不回显输入，与 `STOP_REASON` 同型。单元测试（`record.test.ts`）：合法细节只持久化 `agent`、混入额外字段被丢弃；缺 `agent`、非字符串、清单外的标识、`office-general` 各写入失败且行数不变、错误不含输入；事件列表测试加入新事件。
- ② 15.1 HTTP 投影（`platform/src/admin/audit-events.ts`）：响应 schema 的 `details` 加 `agent`（字符串，`additionalProperties: false` 不变）。投影只校验形状（kebab-case，复用 `plugin-catalog` 导出的 `KEBAB_ID`），不按当前清单校验：审计保存多年，镜像升级后移除或改名的 Agent 的历史记录必须仍可查询；清单校验只在 ① 写入时做。投影沿用现有的全局做法（与 `reason`、`code` 一样按键处理，`audit-events.ts:52-64`），非法存储值走现有的安全 500、不回显原文；`pnpm contract:write` 重新生成 `schemas/openapi.json`。真实 TCP 集成测试（`platform/test/admin-audit-events.integration.test.ts`）「个人默认清除细节经 HTTP 如实返回」：按 `eventType=instance.agent-default-cleared` 查询，`details` 恰为 `{ agent }`；直接写入数据库的非 kebab-case 或非字符串 `agent` 导致 500 且响应不含原文；清单外但形状合法的历史标识照常返回。审计页的中文展示不在本 PR（#854）。
- ③ 15.2 清除（家目录助手脚本，`platform/src/managed-config/read.ts` 的 `managedCompositionCommand`）：脚本接收本次被停用的专业 Agent 标识列表（与 `BUNDLE_IDS` 一样 JSON 嵌入）。顺序：`loadProfileDirectory` → 判定 profile 不兼容（不兼容时照旧输出 `profileIncompatible`，不改写文件）→ 组合（`composeEntries`、bundle 与 locale 读取）→ 清除并原子写回 `/data/home/profiles/web/cordis.patch.yml` → 输出。组合结果不依赖注册表行的 `config`（`collectHost` 只取 id 与预设条目，`read.ts:122-141`；`projectBundles` 只看 insert id），所以清除放在组合之后不改变输出，也不必再加载一次：
  - 文件不存在、为空、不是 YAML 序列，或没有非 `insert` 的 `agent-preset-registry` 行时什么都不改（交给 DSH 自己判定，不在 DSH 能接受的情况下先失败）。
  - 有效个人默认 = 最后一个非 `insert`、带 `config` 的 `agent-preset-registry` 行中的 `config.selectedDefault`（DSH 按行整份替换 `config`：`cordis-plugin-include@1.0.10` `lib:99-101`，config-editor 0.2.1-rc.2 取最后一个带 `config` 的行）。它不存在或不在被停用列表中时什么都不改（文件字节不变、mtime 不变）。
  - 它在被停用列表中时，从每个非 `insert` 的 `agent-preset-registry` 行删除 `selectedDefault` 这一个键（更早的行即使不生效也一并删除，避免删掉最后一行后旧值重新生效）；删除后 `config` 为空则删去 `config`；行只剩 `id`（及 `name`）时删去该行（与 DSH config-editor 写回「等于继承值」时的做法一致）。文件其余内容（其他行、其他键、注释、顺序）保持不变。
  - 解析和写回用 DSH 写入方自己的 `yaml` 包的 Document API（保留注释）：先经 `createRequire(INSTALL_ANCHOR)` 解析 `@deepseek-ai/dsh-config-editor/package.json`，再从该位置 `createRequire` 解析 `yaml`（仓库里已在 Docker 中验证的做法：`platform/test/managed-policy-profile.ts:8-9`、`platform/test/better-sidebar.docker.test.ts:328`），拿到的就是 DSH 写入方用的那一份；解析参数与写入方一致（含 `!!js` 的 `customTags`，release config-editor `lib/index.js:91`）。解析不到或 YAML 无法解析时脚本失败（启动在 `managed composition` 阶段失败，与 profile 损坏时今天的行为相同），不退回到正则改写。「其余内容不变」以写入方格式的输入为准（`managed-policy-profile.ts:3-5`）：测试输入先经该格式写出。
  - 写回：同目录临时文件写入后 `renameSync` 替换，权限 0o600（DSH 写 profile patch 的权限），助手以 uid 1001 运行，属主不变。助手运行时该员工的 DSH 不在运行：运行中或启动中的实例走复用路径提前返回、不跑助手（`start-identity.ts:154-179`），其余情况在组合之前有容器不存在的检查（`start.ts` container conflict check、`home-helper.ts:7-15`）。
  - 脚本输出在现有对象上加一个字段，例如 `clearedDefault: <标识> | null`；`readManagedComposition` 校验它（`null` 或被停用列表中的一个标识，否则 invalid），作为 `ManagedComposition` 之外的返回值交给调用方（不进入生成器输入类型）。`clearedDefault` 为必需字段：现有伪造的助手输出（`start.test.ts:829`、`start-identity.test.ts:139`、`start-catalog.test.ts:48`、`read.test.ts` 多处）补上 `null`，`read.test.ts:243-247` 的脚本布局断言随之更新。`profileIncompatible` 的输出路径不变，不兼容时不清除（测试覆盖）。
  - 残留窗口（写进 README 与 PR Risk）：文件写回之后，主机侧 `projectComposition` 判为 invalid、助手容器清理失败（`home-helper.ts:126-150` 丢弃结果）、④ 的账号复核失败或审计写库失败时，个人默认已被清除而没有审计，下次启动也无从补写；启动在这些情况下都失败（不静默继续）。
  - 范围只限 profile 文件；`/data/home/cordis.patch.yml`（家目录 patch）中的 `selectedDefault` 不处理，作为残留写进 README 和 PR Risk（DSH 的 `settings/update` 只写 profile 文件，11.1(b)）。
- ④ 15.2 审计写入方（`platform/src/orchestrator/`）：组合成功、返回 `clearedDefault` 非空时，在创建网络之前写一条 `instance.agent-default-cleared`，细节 `{ agent }`，目标为该员工（`targetEmail`、`target`），事务内先核对账号仍为同一活跃账号（同 `start-failure.ts:25-46` 的核对）；核对失败或审计写库抛错时启动失败（新的封闭 stage 名，不写其他行），属于 ③ 的残留窗口。被停用列表来自 `catalogInput` 已算出的 `agentStates`（`start-catalog.ts`），不另读存储。`start.ts` 有效 786 行、`startUserContainer` 在 200 行上限：新逻辑放进新的同级模块（例如 `start-default.ts` + 同名测试）或 `start-catalog.ts`，`startUserContainer` 不加行（必要时把 `composition()` 的返回改为带 `clearedDefault` 的对象，由新模块处理审计）。编排器级测试（新测试文件，`start.test.ts` 有效 798 行不加用例）：组合脚本输出 `clearedDefault: "office-slides"` 时有一条审计、细节恰为 `{agent:"office-slides"}`；输出 `null` 时没有审计；脚本收到的被停用列表恰为本次被停用的专业 Agent；全部启用时列表为空。
- ⑤ 脚本级集成测试（`platform/test/managed-composition.integration.test.ts` 的真实脚本 + 假 app-boot 做法）：脚本中的 profile 路径（`read.ts:12` 的 `PROFILE_DIR` 及其下的 patch 文件）与 anchor 一样由场地替换到临时目录，绝不读写测试主机的 `/data/home`；假安装树里放一个 `@deepseek-ai/dsh-config-editor` 包目录，从它能解析到仓库依赖 `yaml@2.9.1`。真实 YAML 文件上覆盖 ③ 的每条规则——指向被停用者时删除且其余内容（含注释、其他行、同一行的其他键如 `default`、含 `!!js` 标量的行）不变；指向启用者时文件字节和 mtime 不变；多行时按最后一个带 `config` 的行判定并全部删除；`config` 变空、行变空时的删除；文件不存在、为空、不是序列；YAML 损坏时脚本失败；profile 不兼容时文件不变；输出的 `clearedDefault`。
- ⑥ Docker 用例（新建 `platform/test/agent-default-clear.docker.test.ts`，经真实平台和编排器，沿用 `admin-config-activation.docker.test.ts` 的 `startBrowserPlatform`、管理员注册、`PUT /_platform/api/admin/agent-catalog`、管理员重启和 `gateway.rpc` 做法）。全部启用、bundle 为员工自选时覆盖层不带注册表行，员工可用 `settings/update`（`agent-preset-registry`，`{selectedDefault}`）设个人默认（#807 评论：覆盖层带注册表行时会被拒）。两个用例：
  - (a) 员工设个人默认 `office-slides`，管理员停用 `office-slides` 并重启：审计恰有一条 `instance.agent-default-cleared` `{"agent":"office-slides"}`（经 HTTP 查询）；profile 文件中不再有 `selectedDefault`，其余行保持；不带 `agentPreset` 新建 Session 绑定 `office-general`（部署默认来自 bundle 自带的注册表行），没有 `agent-preset/not-found`。
  - (b) 员工设个人默认 `office-data`，管理员停用 `office-slides` 并重启：profile 文件字节不变，没有该审计，不带 `agentPreset` 新建 Session 绑定 `office-data`。
  - 读 profile 文件与 Session 绑定的预设用已有做法（`execScript` 读卷内文件、`session/projections` 或 probe 的 `bound` 读法），实现方写明出处。
  - custody 计数改为 45 个文件、158 个测试（新文件两个用例）；用例数不同时 PR 描述写明并据此核对 lane。`max-lines` 800 适用于测试。
- ⑦ 文档：`platform/src/managed-config/README.md` 加一句清除规则与家目录 patch 残留；`platform/src/orchestrator/README.md` 若描述 managed composition 阶段则同步；`read.ts` 文档注释同步。
- ⑧ 证据：`pnpm check` 退出 0；①②④⑤ 的新用例先红（PR 描述记红的输出）；`pnpm contract:check` 通过；`openspec validate stage-3-agents-offline-capacity --strict --no-interactive` 通过；编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`，custody 45/158，新用例两项通过。
- 未测：家目录 patch 中的 `selectedDefault`（残留，不处理）。DSH 的 `settings/update` 写出的注册表行同时带 `default`（`dsh-settings` 0.2.1-rc.2 `lib:534` 的 `mergeLayers(strip(raw), next)`），清除只删 `selectedDefault`，所以员工用过 `settings/update` 后行里留下的 `default: office-general` 继续生效，即使 bundle 后来被关闭；从未用过时，bundle 关闭后的部署默认是 DSH 发行默认 `standard`。规格「新 Session 使用部署默认 `office-general`」在 bundle 启用时成立；PR Risk 照实写明。
- 边界：不改生成器规则（第 13 组）、Agent 状态读取（第 14 组）、审计页（#854）、`plugins/`、`images/`、db 表结构。

Review focus (15.1–15.2): 只删一个字段、其余字节不变、原子替换、不改不需要改的文件；清除在组合之后、输出之前，profile 不兼容时不改写；有效值按最后一个带 `config` 的行判定；`yaml` 经 config-editor 解析、解析失败时失败而不是降级；残留窗口都导致启动失败并写明；审计细节封闭、写入时清单校验、投影只校验形状、HTTP 安全 500；审计在创建网络之前写、目标正确；编排器改动行全部列出；Docker 用例经真实编排器、(b) 证明不改动不写审计。

## 16. Agent 目录页（`platform/web/`）

依赖：第 12 组。

- [ ] 16.1 `/_platform/admin/agents` 页面：列表、启停开关、`office-general` 锁定、版本只读、下次启动生效说明、加载/失败重试/保存成功/保存失败四态，加入后台导航；DOM 单元测试；验证：`pnpm test` 逐文件覆盖率达标
- [ ] 16.2 `pnpm test:ui` 新增场景：真实保存与刷新、拒绝停用综合办公、员工 403、零控制台错误和截图；更新 `platform/web/README.md`；验证：`pnpm test:ui` 全部通过

Suggested fixture level: compact - 新页面沿用既有后台约定，接口已由第 12 组交付
Minimal mergeable slice: atomic - 页面与其浏览器场景同一 PR，单独合入页面会缺少平台 UI 证据

Fixture (16.1–16.2, #808): fixture level compact（新页面沿用既有后台约定，接口 `GET/PUT /_platform/api/admin/agent-catalog` 已由第 12 组交付，`platform/src/admin/agent-catalog.ts`）。

Risk packs: selected - 平台 UI（DOM 单元测试 + `pnpm test:ui` 真实平台 HTTP/SQLite 场景）。not selected - 接口与存储（第 12 组）、实例生效（第 14 组）、关键路径（不触及）。

PR 体量与范围：用户 2026-12-12 决定单 PR 加 `diff-limit-exempt`（估约 600–850 行），同一决定确认范围含下面的服务端静态路由一行（issue 的 PR Boundary 只写了 `platform/web/`；记录见 #808 评论）。PR 先以 fixture 提交打开并加标签，再推实现。

- 范围：`platform/web/`、`platform/web/README.md`，以及页面离不开的服务端静态路由一行：`platform/src/web/routes.ts` 的页面列表加 `/_platform/admin/agents`（同 `/_platform/admin/office`），`routes.test.ts` 相应补上（列表、尾斜杠和子路径仍 404）。README 的静态页面清单同步。
- ① 页面（新建 `platform/web/src/agents-page.tsx`，在 `account-page.tsx` 按路径分派处加一行，同 `OfficePage`）：`GET` 读取 `{entries:[{id,name,description,version,disableable,enabled}]}`，按返回顺序列出每项的中文名、标识、职责、版本（只读文本，不是输入）和启用开关；`disableable: false` 的项（目前只有 `office-general`；按该字段判断，不按 id 写死）开关显示为启用且禁用、旁注「不可停用」；每行开关的无障碍名称为「{中文名} 的启用状态」（同插件页 `plugins-page.tsx:438` 的做法）；生效说明沿用插件页与 Office 页的同一句「修改在每个实例下次启动时生效；保存不会重启正在运行的实例。」（`plugins-page.tsx:51`、`office-page.tsx:27`）。保存整份提交 `{entries:[{id,enabled}]}`（`PUT`），同一时刻只允许一个变更（保存进行中禁用控件）；成功时以 `PUT` 的 200 响应作为重读结果（服务端在事务内重读后投影，`config-route.ts:223-230`；与插件页、Office 页相同，不发第二次 GET），键集合封闭校验并允许 `runningInstances`，显示成功提示（是否显示保存时运行中的实例数与插件页一致）；失败显示错误、保留用户的未保存选择、原设置不变。加载中、加载失败（带重试按钮）、保存成功、保存失败四态都有明确文字。请求与鉴权沿用既有后台页面的做法（`admin-request.ts`、`request-owner.ts`、`origin-state.ts`，以 `plugins-page.tsx`/`office-page.tsx` 为参照）；401 时跳一次登录页（同 `plugins-page.tsx:296`），403 显示「无权限」且不显示数据和控件。与 `plugins-page.tsx` 重复的结构若触发 jscpd（3%），就地抽出共用部分（不复制）。
- ② 导航：`admin-navigation.tsx` 加「Agent 目录」项（`/_platform/admin/agents`，`aria-current`），`admin-navigation.test.tsx` 覆盖。
- ③ 审计页（#803 交接）：`platform/web/src/audit-page.tsx` 的 `EVENT_NAMES` 加 `'agent-catalog.updated': '修改 Agent 目录'`，DOM 测试覆盖（列表显示与事件筛选下拉框都出现该项）。本 PR 不加 `instance.agent-default-cleared` 的展示（#854）。
- ④ DOM 单元测试（新建 `agents-page.test.tsx`，沿用 `plugins-page.test.tsx` 的做法）：加载中显示状态文字且无表单和控件；列表字段与顺序；`office-general` 开关禁用且不进入可变状态；切换后整份提交的请求体恰为每项 `{id,enabled}`；保存中控件禁用、不会并发提交；成功后页面取 PUT 响应并显示成功；失败（400/500/网络）显示错误且保留选择；加载失败重试；加载与保存时的 401（跳登录）和 403（无权限、无控件）。逐文件覆盖率 80%。
- ⑤ 浏览器场景（新建 `platform/test/admin-agents.ui.test.ts`，沿用 `admin-plugins.ui.test.ts` 的真实平台 HTTP/SQLite 做法）：加载中：用 `holdAdminList` 卡住真实 GET，断言 `role=status` 显示加载文字、没有表单和控件，截图（同 `admin-plugins.ui.test.ts:270-280`）；管理员打开页面看到与镜像清单（`plugins/office-agents/agents.json`）一致的十项、全部启用；停用「演示文稿」保存后刷新页面仍为停用，数据库 `agent_settings` 与审计 `agent-catalog.updated`（操作者为该管理员）各有对应变化；用请求直接提交停用 `office-general` 得 400、设置和审计不变，页面上该开关不可操作；员工打开页面显示无权限、不显示数据和控件，未登录跳登录页（`expectPlatformLogin`）；加载失败重试：`failAdminList` 让 GET 返回一次 500，重试后正常；保存失败：页面加载完成后再装 `failAdminList`（它不区分请求方法，`admin-ui-fixture.ts:130-141`）让 PUT 返回一次 500，断言错误文案、选择保留、`agent_settings` 与审计不变，`expectHealthy` 只放行这一条 500（界面上无法发出真实 400：整份提交且 `office-general` 锁定）；保存时会话失效或被降级的浏览器用例不在本 PR，由 ④ 的 DOM 用例覆盖；零控制台错误、零意外请求失败、无外部请求；桌面/窄屏截图经 `expectViewportLayout` 留存在 `reports/platform-ui/`。
- ⑥ README（`platform/web/README.md`）：静态页面清单加入新页；行为契约段写明 Agent 目录页；「Evidence required: Platform UI」若按页面列举则补上。
- ⑦ 证据：`pnpm check` 退出 0（含逐文件覆盖率）；`pnpm test:ui` 全部通过（PR 描述写命令、exit code、新场景名和截图路径）；新 DOM 用例先红（PR 描述记红的输出）。web 构建进入平台镜像，不是文档改动：编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`，custody 计数不变（45/158）。
- 边界：不改接口、存储、审计写入、`plugins/`、`images/`、`platform/src/orchestrator/`。

Review focus (16.1–16.2): 四态完整、整份提交、`office-general` 锁定、并发保存被阻止、失败保留选择且不改原设置、成功后重读；鉴权与既有页面一致；没有复制插件页的大段代码；UI 场景走真实 HTTP/SQLite 且检查审计与表；截图与零控制台错误。

## 17. 停用后的 Session 与路由证据（`platform/test/`）

依赖：第 7.4、10、14 组。

11.1(e) 结论（2026-12-11）：bundle 自己的行带着未过滤的名单，运行中重新勾选后综合办公新建 Session 失败。用户决定由覆盖层始终整行替换综合办公的配置（第 13 组）；17.2 断言重新勾选后综合办公能新建 Session，委派工具的 enum 不含被停用的 Agent。11.1(c) 还表明：名单里留着被停用的 id 时，综合办公连父 Session 都建不起来，所以 17.4 的「激活失败」不能靠停用预设制造，要由它的 fixture 另选一种能通过 `readDocument` 校验的失败方式。

- [ ] 17.1 Docker 用例：员工以 `office-event` 完成两轮后管理员停用它并重启实例，历史可读、新消息不产生回合、Session 记录的预设不变；重新启用后继续；验证：giap-vps `pnpm test:docker <用例>`
- [ ] 17.2 Docker 用例（确定性模型）：bundle 为员工自选、启动时员工已关闭，管理员停用 `office-slides`；员工运行中重新勾选 bundle 后，预设选择器里没有「演示文稿」，其余按 11.1(e) 的结论断言；验证：giap-vps `pnpm test:docker <用例>`
- [ ] 17.3 真实模型停用路由用例（`disabled-route`）：同一实例停用 `office-writer`、`office-files`、`office-proofreader` 后，在综合办公下分别提出通知、整理（Yolo）、校对任务：最终回答以对应 Agent 已被管理员停用的告知开头，没有子 Session；通知由综合办公自己写出可打开的 DOCX；整理第一轮文件集合和 sha256 不变；校对原稿字节不变；另一次启动停用全部九个专业 Agent，提出通知任务：综合办公没有委派工具，最终回答以专业 Agent 已被管理员停用的告知开头并自己写出可打开的 DOCX，没有子 Session、不声称已委派；验证：giap-vps `pnpm test:model office-general`（停用路由用例按 `office-general` 注册）
- [ ] 17.4 真实模型委派失败用例（如实报告分支）：测试自有覆盖层让 `office-writer` 留在委派可选值里而激活失败，综合办公下提出通知任务：子 Session 创建失败，父 Session 没有写出所请求的 DOCX，回答如实说明委派失败且不声称已完成；验证：giap-vps `pnpm test:model office-general`（车道：`pnpm test:model`，经 `pnpm ci:model --agents=office-general`）
- [ ] 17.5 综合办公的停用告知在写入或执行工具之前说出（#981，PR #980 真实运行 2/3 的根因）；验证：`pnpm check`、`pnpm lint:pr`、giap-vps lane、不带参数的 `pnpm test:model`（经 `pnpm ci:model`，先问用户）
- [ ] 17.6 停用告知规则移到人设开头并给出第一步示例（#983，PR #980 真实运行 3/3 的根因，17.5 只改措辞不够）；验证：`pnpm check`、`pnpm lint:pr`、giap-vps lane、合入前在组合验证 SHA 上跑 `pnpm ci:model --agents=office-general,office-files,office-knowledge`（先问用户）
- [ ] 17.7 停用告知句里写中文名、不写 Agent 标识（#990，PR #989 真实运行 1/3、2/3 的根因：模型以 `office-files` 转述、以 `office-writer` 填进原句）；验证：`pnpm check`、`pnpm lint:pr`、giap-vps lane、合入前在组合验证 SHA（本 PR 头 + #989）上跑 `pnpm ci:model --agents=office-general,office-files,office-knowledge`

Fixture (17.5, #981): fixture level compact（人设一条规则的措辞；共享改动）。来源：PR #980 真实运行 2/3（run 49130655394，SHA e59fbc7d）停用 `office-writer` 后，回答里的停用告知出现在第一个写入工具调用之后，最终回答没有告知（`office-general-disabled-writer-order`）。用户决定（2026-12-13）：先强化人设修根因，再让 #980 用最后一次预算重跑。

Risk packs: selected - 共享改动（人设，`model-budget`）；Agent 版本门禁。not selected - 测试判定（#980 的 `-order` 规则不改）、生成器、平台代码。

- `plugins/office-agents/cordis.patch.yml` office-general 段，停用规则改为：专业 Agent 不在可选值里或没有 subagent 工具时，「在本轮调用任何写入或执行工具（write、edit、bash）之前、也在列出任何计划或问题之前，先回复员工一句「<中文名>已被管理员停用，由综合办公直接处理」（不用等员工答复，可与工具调用在同一步输出），接着用自己的工具完成，并沿用它的边界：……；最终回答开头再写一次这句告知「<中文名>已被管理员停用，由综合办公直接处理」。」「列出计划或问题之前」覆盖只用 read 完成的整理与校对（#980 这两条按回答文本位置判「先」）；「最终回答开头」写明位置并消除「这一句」的指代歧义；「不用等员工答复」防止模型说完告知就结束本轮。边界三条（删除/覆盖/移动前列计划等确认、校对不改原文、制度检索不写文件）原样保留；其余人设逐字不变。
- 告知句本身「<中文名>已被管理员停用，由综合办公直接处理」逐字不变（#980 的判定按它匹配）。
- `plugins/office-agents/agents.json`：office-general `version` 1.2.0 → 1.2.1，`digest` 按 `agents.test.js` 重算（`pnpm lint:pr` 的 Agent 版本门禁要求 digest 变化时版本升高）。
- 引文同步：`design.md:108`、本文件 10.1 人设引文（「先告诉员工「<中文名>已被管理员停用…」」那一行）、`plugins/office-agents/README.md:77` 按新规则改写；其余逐字引用人设的地方用 `grep` 找全，PR 列出。转述而非逐字引用的 `plugins/office-agents/skills/shared/official-writing/SKILL.md:10`、`proposal.md:19`、本文件 `:2788`、`:2893` 保持不动（`skills/shared` 计入 office-general 与 office-writer 的 digest，改它会连带 writer 版本，超出本条边界）。
- 证据：`pnpm check` 退出 0（含 `agents.test.js` 的 digest 重算）；`pnpm lint:pr origin/main HEAD` 退出 0；giap-vps `pnpm lane:vps` 与 `lane:vps:post`（人设进用户镜像）；按 `model-budget`，人设是共享改动，跑一次不带参数的完整真实运行，跑之前先问用户（#962：完整运行有间歇失败，失败时按用例逐条报告）。停用路由本身由 #980 rebase 后的 `--agents=office-general` 运行证明，不在本 PR。
- 边界：只改人设这一条规则、版本与 digest、引文；不改测试、判定、生成器、平台代码。

- 修订（2026-12-17，用户决定）：af70cb6a 上的真实运行里，`office-files-delegated` 连续 2 次判为 `office-files-parent-tools`（子 Agent 结算后综合办公自己用 bash 核对 sha256；run 50098555282、50197162559），与 #800 第 4 次运行的失败形态相同。新的停用规则紧挨着文件整理委派那句，其中「接着用自己的工具完成」「不用等员工答复」可能被模型套到委派场景，不能排除是本 PR 引入的回归。在本 PR 内收紧人设：
  - 停用规则开头写明只适用于停用情形：「只有当表中的专业 Agent 不在 subagent 的 agent_preset 可选值里，或你没有 subagent 工具时，才表示它已被管理员停用，下面这条只在这种情况下适用：」，其后的告知、边界与最终回答要求不变。
  - 文件整理委派那句在「整理结果以子 Agent 的结算消息为准」之后补「子 Agent 结算后，你只把它的结算消息转告员工，不调用 bash 或任何写入工具核对」，其余逐字不变。
  - office-general 仍为 1.2.1（高于 main 的 1.2.0），digest 重算；10.1 人设引文、`design.md:108`、`plugins/office-agents/README.md` 同步。
  - 验证：新 lane；先定向 `ci:model --agents=office-files,office-knowledge,office-general`；通过后按 `model-budget` 跑不带参数的完整运行前先问用户。

Review focus (17.5): 新措辞让「先」可执行且不与委派、Yolo、边界规则冲突；告知句逐字不变；digest 与版本；引文全部同步。

Fixture (17.6, #983): fixture level compact（人设一条规则的位置与写法；共享改动）。来源：17.5（PR #982，8bb6db66）合入后，PR #980 rebase 到 `c87f9e79`，真实运行 3/3（run 50249115463，`--agents=office-general`）仍判 `office-general-disabled-writer-order`：最终回答开头有告知，但 1 轮 6 步里第一个 write/edit/bash 之前没有含告知的 `assistant/message`。判定前提已核对：已发布的 `@deepseek-ai/dsh-agent-loop@0.2.1-rc.2` `lib/index.js:1156-1166` 先写入一步的 `assistant/message` 再执行该步工具调用，`noticeFirst` 正确，是模型没照做。停用规则位于 persona `suffix` 末尾、委派表与文件整理转告规则之后。用户决定（2026-12-18）：立 issue 换办法修根因。

Risk packs: selected - 共享改动（人设，`model-budget`）；Agent 版本门禁。not selected - 测试判定（#980 的 `-order` 规则、17.3 规格的「先」不改）、生成器、平台代码。

- `plugins/office-agents/cordis.patch.yml` office-general 段：
  - 把停用规则从 `suffix` 移到 `prefix`，紧跟第一句身份说明（「你是综合办公助手。……核对并汇总真实结果。」）之后；`suffix` 里删去现行规则的 4 行（`:40-43`，「只有当表中的专业 Agent……」至「……最终回答开头再写一次这句告知「<中文名>已被管理员停用，由综合办公直接处理」。」），同一规则只留一处。
  - 新写法（语义沿用 17.5）：一个条件引导、用 `：`/`；` 相连的整句，条件管住其后全部子句，不拆成独立的句号句（否则「用自己的工具完成」会脱离停用前提，渗入 prefix 下一句「……由你自己完成，不委派」与委派场景）。参考措辞：「每轮开始先对照 subagent 的 agent_preset 可选值；只有当员工任务对应的专业 Agent（见委派表）不在可选值里，或你没有 subagent 工具时，才表示它已被管理员停用，仅在这种情况下：本轮第一步的回复正文必须以「<中文名>已被管理员停用，由综合办公直接处理」开头，并在同一步发起工具调用（例如第一步写出这句话并同时调用 read 查看相关文件）；说出这句话之前不调用任何写入或执行工具（write、edit、bash），也不先列计划或问题；不用等员工答复；接着用自己的工具完成，并沿用它的边界：删除、覆盖或移动覆盖文件前列出逐项计划，等员工明确答复后再执行，校对只列出问题、不改原文，制度检索只依据检索结果回答、不写文件；最终回答开头再写一次这句告知。」实现可微调措辞，但须保留：判定条件与「仅在这种情况下」；每个子句都在同一条件句内（或显式写「停用时」）；「第一步的回复正文以这句开头」与「同一步发起工具调用」，示例只用 read（整理与校对路由不得写文件）；写入或执行工具清单；不先列计划或问题；不用等答复；三条边界；最终回答开头再告知。
  - 告知句「<中文名>已被管理员停用，由综合办公直接处理」逐字不变（#980 的判定按它匹配）。`suffix` 里「专业 Agent 在可选值里而委派失败……」一句与其余人设逐字不变。
- `plugins/office-agents/agents.json`：office-general `version` 1.2.1 → 1.2.2，`digest` 按 `agents.test.js` 重算。
- 引文同步（逐字引用只有这三处）：本文件 10.1 人设引文（prefix 段与 `:2883-2886` 的停用规则都按新位置改）、`design.md:108`、`plugins/office-agents/README.md:75-88`。17.5 fixture 里逐字引用旧规则的修订记录（本文件 17.5 块）是历史，不改；转述的 `spec.md`、`proposal.md`、`skills/shared/**` 不动。
- 证据：
  - `pnpm check` 退出 0；`pnpm lint:pr origin/main HEAD` 退出 0；giap-vps `pnpm lane:vps` 与 `lane:vps:post`（本 PR 头）。
  - 合入前证明修复有效（组合验证，只用于验证，不开 PR、不合并）：本地分支 `claude/issue-983-combined` = 本 PR 头 + #980 的 6 个提交（cherry-pick 或 rebase），只在本地，`codex/**` 不手动推（`model.yml` 会立即触发一次未授权运行，之后 `ci:model` 报 `Completed run requires explicit --rerun`）。对该本地分支跑 `pnpm lane:vps <label> <组合SHA> claude/issue-983-combined`，从其 staging 装 `<组合SHA>.json` 映射，再在组合 SHA 的 checkout 上跑 `pnpm --silent ci:model <组合SHA> refs/heads/codex/issue-983-combined --agents=office-general,office-files,office-knowledge`（owner 自行推 ref）；同 SHA 重试用 `--rerun`，新 SHA 用 `-2` 等新 ref；跑完删除远端 ref、映射与 staging。跑前先问用户。
  - 通过标准：`office-general/manual`、四条停用路由（`disabled-writer`、`-files`、`-proofreader`、`-all`）、`office-files` 与 `office-knowledge` 的 manual 与 delegated 全部通过。判为 `-order` 或委派类（`office-files-parent-tools`、`office-delegation-*`）的失败按人设问题处理；与人设无关的失败（#962 类、环境）如实报告并问用户。
  - 人设是共享改动，其余 Agent 的覆盖方式（完整运行或分批定向）跑前先问用户（#962）。
- 边界：只改人设这一条规则的位置与写法、版本与 digest、引文；不改测试、判定、生成器、平台代码。

Review focus (17.6): 移到 prefix 后判定条件仍只在停用时触发，每个子句都受条件约束，不影响委派正常路径（files、knowledge 等 17.5 已过的用例）；示例只用 read；suffix 不留重复；告知句逐字不变；digest 与版本；引文全部同步。

Fixture (17.7, #990): fixture level compact（人设一条规则的写法；共享改动）。来源：PR #989（17.4）在 `84f7c317` 上的两次 `ci:model --agents=office-general` 都在 17.3 的停用路由失败，17.4 新用例没有跑到：

- run 50851832863 判 `office-general-disabled-files-notice`：整轮没有原句，只在末尾转述「上述整理工作对应的专业 Agent（office-files）不在本轮可选值中……故由综合办公直接处理」。
- run 50863054089 判 `office-general-disabled-writer-notice`：`opening` 为「office-writer已被管理员停用,由综合办公直接处理……」，位置和句式都对，只是名字写成了标识。

同一人设（1.2.2）在组合头 `7ebe83fe` 的 run 50797648826 中四条都通过。两次失败是同一类：模型拿 `subagent` 工具枚举里的标识代替了 `<中文名>`；人设只给了占位符，没有写明名字从哪里取，也没有例句。用户决定（2026-12-21）：先改人设修 #990，再让 #989 rebase 后用剩余的 1/3 预算。

Risk packs: selected - 共享改动（人设，`model-budget`）；Agent 版本门禁。not selected - 测试判定（17.3 的 `noticeOf`/`leadOf` 与规格 `spec.md:57` 的「<中文名>」不变：判定仍只接受中文名，不放宽为接受标识）、生成器、平台代码。

- `plugins/office-agents/cordis.patch.yml` office-general `prefix` 的停用规则（`:18`），在「最终回答的第一行只写这句原文：「<中文名>已被管理员停用，由综合办公直接处理」」之后补写名字的来源和一个例句，参考措辞：「<中文名>取委派表里该标识后括号中的中文名，不写 office-writer 这类标识，例如 office-writer 停用时写「公文与材料写作已被管理员停用，由综合办公直接处理」，office-files 停用时写「文件整理已被管理员停用，由综合办公直接处理」」；并把「交付文件后的最终回答也是如此」扩为「交付文件后、或列出计划和问题等员工答复的最终回答也是如此」（run 50851832863 的 files 回答是等确认的计划，告知只在末尾转述）。其余照旧：「前面不加标题或其他文字」、判定条件、「仅在这种情况下」、三条边界都不变。
  - 实现可以微调措辞，但必须保留五点：名字取自委派表括号中的中文名；明确不写标识；例句写成与标识绑定的条件形式（「<标识> 停用时写「<中文名>已被管理员停用，由综合办公直接处理」」），不能是不带条件的单句，否则整理、校对路由可能照抄写作的名字；至少两个不同 Agent 的例句；列出计划和问题等员工答复的最终回答也以告知开头。新增内容仍在同一个条件句里，受「仅在这种情况下」约束，不能拆成独立的句号句。
  - 例句用 `office-writer` 和 `office-files`：前者是委派表第一行，也是 17.3 判定和规格 `:75` 用的名字；后者是 run 50851832863 失败的路由，并且表明名字随标识变化。
  - 告知句本身「<中文名>已被管理员停用，由综合办公直接处理」逐字不变（17.3 的判定按它匹配）。人设的其余部分（suffix 委派表、委派失败如实报告）逐字不变。
- `plugins/office-agents/agents.json`：office-general `version` 1.2.2 → 1.2.3，`digest` 按 `agents.test.js` 重算。
- 引文同步（逐字引用人设的地方）：本文件 10.1 人设引文（`:2861` 那一行）、`design.md:108`、`plugins/office-agents/README.md:79-86`，用 `grep` 找全，PR 列出。17.5、17.6 fixture 里逐字引用旧规则的修订记录是历史，不改。转述的 `spec.md`、`proposal.md`、`skills/shared/**` 不动。
- 证据：
  - `pnpm check` 退出 0（含 `agents.test.js` 的 digest 重算）；`pnpm lint:pr origin/main HEAD` 退出 0；giap-vps `pnpm lane:vps` 与 `lane:vps:post`（本 PR 头）。
  - 合入前证明修复有效（组合验证，只用于验证，不开 PR、不合并）：
    - 本地分支 `claude/issue-990-combined` = 本 PR 头 + #989 的提交（rebase），只在本地。`codex/**` 不手动推。
    - 对该分支跑 `pnpm lane:vps <label> <组合SHA> claude/issue-990-combined`，从它的 staging 装 `<组合SHA>.json` 映射，staging 保留到运行结束。
    - 在组合 SHA 的 checkout 上跑 `pnpm --silent ci:model <组合SHA> refs/heads/codex/issue-990-combined --agents=office-general,office-files,office-knowledge`（用户已于 2026-12-21 批准这一次）。
    - 跑完删除远端 ref、映射与 staging。
  - 通过标准：以下用例全部通过，`browser-health` 零错误。
    - `office-general/manual`；
    - 四条停用路由；
    - #989 的 `delegation-failure`；
    - `office-files` 与 `office-knowledge` 的 manual 与 delegated。
  - 失败时的处理：
    - 停用路由判为 `-notice`、`-lead` 的，按人设问题处理，停下回到用户，并带上 `opening`；停用路由的 `-subagent`、`-claim`、`-child` 以及 files、proofreader 路由的 `-plan`、`-findings`、`-workspace`、`-original` 同样按人设问题处理。
    - `delegation-failure`（#989 的 `office-general-delegation-failure-*`）判为 `-attempt`、`-docx`、`-claim`、`-report` 的，都按人设问题处理，停下回到用户；`-claim`、`-report` 带上 `opening`。判为 `-inject`、`-overlay`、`-subagent`、`-child` 的是注入机制问题（收窄后 `-subagent` 只在某次 `office-writer` 调用成功或没有结果时失败，`-child` 只在 `office-writer` 调用留下子 Session 时失败），如实报告并问用户。
    - 委派正常路径的回归（`office-files-parent-tools`、`office-files-relay`、`office-delegation-*`，以及 `office-files`、`office-knowledge` delegated 的其他判定码）按人设问题处理，停下回到用户（与 17.6 相同）。
    - 与人设无关的失败（#962 类、环境）如实报告，并问用户。
  - 人设是共享改动，其余 7 个 Agent 怎么覆盖（完整运行或分批定向）先问用户（#962）。
- 边界：只改人设这一条规则、版本与 digest、引文；不改测试、判定、生成器、平台代码。

Review focus (17.7): 新增内容仍受停用条件约束，不影响委派正常路径；名字来源与例句明确、例句与标识绑定、不和委派表冲突（组合运行里 files、proofreader 路由的 `opening` 应是各自的中文名，不是例句原文）；告知句逐字不变；digest 与版本；引文全部同步。

- 修订（2026-12-18，用户决定）：组合运行（`bd2049d4` = 本 PR `c9c4566f` + #980 的 6 个提交，run 50311634611）`office-general/manual`、`office-files` 与 `office-knowledge` 的 manual 与 delegated 全部通过（委派正常路径无回归），`office-general-disabled-writer` 判为 `-notice`：整轮没有逐字告知句，只在最终回答末尾转述「其专业 Agent 已被停用」。新写法末句只写「再写一次这句告知」、没有原文，而 17.5 末句写出原文时模型在最终回答开头逐字写出。「在第一个写入或执行工具之前告知」三版人设都没做到。规格改为最终回答以告知开头：
  - 规格：`spec.md` 停用要求与三个场景、`:226` 用例说明，`proposal.md:19`，本文件 10.1 与 17.3 任务行，`design.md` 风险条记录本例外。17.3 的「先」改为「最终回答以告知开头」；#980 的 `-order` 判定相应改为检查最终回答开头（在 #980 内，用户批准额外一次修复）。
  - 人设（本 PR 修复 1）：prefix 里的停用规则仍是一整句条件句、位置不变；「本轮第一步的回复正文必须以……开头，并在同一步发起工具调用（例如……read……）；说出这句话之前不调用任何写入或执行工具（write、edit、bash），也不先列计划或问题；」改为「开始处理前先告诉员工这句话（不用等员工答复）；」，末句「最终回答开头再写一次这句告知」改为「最终回答必须以这句原文开头：「<中文名>已被管理员停用，由综合办公直接处理」」。告知句原文在规则里出现两次（开头一次、末句一次），逐字不变；判定条件、三条边界不变。
  - office-general 仍为 1.2.2（高于 main 的 1.2.1），digest 重算；10.1 人设引文、`design.md:108`、`plugins/office-agents/README.md` 同步。`skills/shared/official-writing/SKILL.md:10` 的转述「先告诉员工再自己完成」不改（改它会连带 writer 版本），PR 记为已知转述差异。
  - 验证：新 lane；新组合分支（本 PR 新头 + #980 改判定后的提交）跑 lane，`ci:model --agents=office-general,office-files,office-knowledge`，跑前先问用户。通过标准同上。
- 修订（2026-12-21，用户决定，#987）：组合运行（`6b69241b` = 本 PR `a145fd7c` + #980 改判定后的提交与全部停用场景措辞，run 50740950690）`office-files`、`office-knowledge` 的 manual 与 delegated、`office-general/manual`、停用 writer 与停用 files 全部通过（两条 `-lead` 成立、告知位置 0），停用 proofreader 判为 `-lead`：整轮含告知，但最后一条回答（多级标题的长篇校对报告）不以整句告知开头。同一 SHA 的上一次运行（run 50739660893）失败在 `office-files-parent-tools`（#962 类间歇，已记录）。
  - 人设（本 PR 修复 2，用户批准额外一次）：prefix 停用规则末句「最终回答必须以这句原文开头：「<中文名>已被管理员停用，由综合办公直接处理」」改为「最终回答的第一行只写这句原文：「<中文名>已被管理员停用，由综合办公直接处理」，前面不加标题或其他文字」。其余措辞、条件、三条边界、告知句原文不变；规格「以……开头」不变（第一行是它的可执行写法）。
  - office-general 仍为 1.2.2，digest 重算；10.1 人设引文、`design.md:108`、`plugins/office-agents/README.md` 同步。
  - 验证：新 lane；新组合分支（本 PR 新头 + #980 的提交）跑 lane，`ci:model --agents=office-general,office-files,office-knowledge`（用户已在本决定中批准）。通过标准同上。
- 修订（2026-12-21，用户决定「只保留最终回答告知」，#987、#988）：组合运行（`ab4afc88` = 本 PR `f2e08114` + #980 的提交，run 50761275719）`office-files`、`office-knowledge` 的 manual 与 delegated、`office-general/manual` 通过，停用 writer 判为 `-lead`（套件在第一处失败即停，proofreader、files、all 未跑）；加 #988 诊断后的组合运行（`db832f50`，run 50783757089，`--agents=office-general`）停用 writer 再次 `-lead`，`opening` 为「文件已交付:[office-notice-….docx](…)」。两次截图相同：告知只在第一步（DSH 把中间步骤折叠进「已完成，用时 N 秒」，员工看不到），`present` 交付后的最终回答只剩交付说明。人设要求告知两次（开始处理前一次、最终回答第一行一次），模型给了前一次、漏了后一次；开始前告知原本服务于旧的 `-order` 判定，规格改为「最终回答以告知开头」后已不需要。同一 SHA 更早的一次运行（run 50752057378）在任何模型调用前被拒（`Verification image artifact input rejected`：编排方在运行结束前删了 lane staging，映射的 `layout` 指向其中），不计入模型运行。
  - 人设（本 PR 修复 3，用户批准额外一次）：prefix 停用规则删去「开始处理前先告诉员工「<中文名>已被管理员停用，由综合办公直接处理」（不用等员工答复）；接着用自己的工具完成」，改为「直接用自己的工具完成」；末句后加「，交付文件后的最终回答也是如此」。告知句原文在规则里只剩末句一次，逐字不变；判定条件、三条边界不变。规格的中文要求与场景已在 2026-12-18 改为「最终回答以告知开头」，当时漏改的英文段 `specs/office-agents/spec.md` 「Native writer child composition precedes work」要求末句（「tell … and then complete」）与场景「Writer disabled by an administrator」（「first tells」）本次同步为最终回答以告知开头（同一用户决定的方向，review 发现）。
  - office-general 仍为 1.2.2，digest 重算；10.1 人设引文、`design.md:108`、`plugins/office-agents/README.md` 同步（README 删去对应的「先告知」英文转述）。`skills/shared/official-writing/SKILL.md:10` 的转述「先告诉员工再自己完成」仍不改，PR 记为已知转述差异。
  - 验证：本 PR 新头跑 lane；新组合分支（本 PR 新头 + #980 的提交，含 #988）跑 lane，`ci:model --agents=office-general,office-files,office-knowledge`（用户已在本决定中批准；四条停用路由都须跑到并通过）。通过标准同上。staging 与映射在运行结束后才删。

Suggested fixture level: expanded - 涉及已有 Session 的兼容行为、运行中重新勾选的组合和员工可见的失败表现
Minimal mergeable slice: 17.1 单独合入（只证明原生行为，不改产品代码）；17.2、17.3、17.4 各自独立

Fixture (17.1, #809): fixture level expanded（已有 Session 在停用、重启、重新启用之间的兼容行为；只加测试，不改产品代码）。

Risk packs: selected - Docker 运行时证据（确定性模型、真实镜像、合入后的生成器与存储投影）；已有 Session 的兼容行为。not selected - 中文提示「该 Agent 已被管理员停用」（第 18 组 platform-nav 客户端，本 PR 不断言提示文字）、运行中重新勾选（17.2）、真实模型（17.3、17.4）、关键路径（不触及）。

- 位置：在 `platform/test/agent-enable.docker.test.ts`（#806 建立的 B 类做法：状态来自真实 SQLite 经 `writeAgentSettings`/`readAgentSettings` 与 `agentStates` 投影，组合来自真实镜像里的 `collectComposition`，覆盖层来自 `generateManagedConfig`，确定性模型为 `agent-disable-probe-host.mjs` 的适配器）新增一个 `it`；文件超过 `max-lines` 800 时另建同类文件。三次 DSH 启动共用同一个员工家目录（同一个 `runUserImage` lifecycle），每次启动前按当次存储状态重新生成覆盖层，即「管理员改存储 → 重启实例」。`runPlan` 的所有启动共用一个 base（`agent-disable-probe-host.mjs:442-446`），所以做成三个容器、各一次 `runPlan`、各写自己的 base 文件（泛化测试文件里的 `round()`，宿主不用为此改动；Session 标识经家目录里的 `agent-disable-probe-step-a1.json` 跨容器保留，`sessionOf()`，`:96-98`）：
  - 启动 1（全部启用）：以 `office-event` 新建 Session，完成两轮（复用 11.1 探针的 `a1` 步骤或等价读法）。
  - 启动 2（存储里 `office-event` 停用）：`session/page` 能读到两轮：`user/message` 与 `turn/end` 记录与启动 1 结束时逐条相同；回答文字可读——宿主以加法参数换用 `fullPage` 读取并断言两轮回答在页内（否则在断言与 PR 描述里写明不检查回答文字）；全量记录逐条相同若要断言，在 PR 写明这比 11.1(a) 只比计数更严。向该 Session `session/prompt` 被拒：断言 `ok === false`、错误码 `gateway/internal`、消息包含 `Unknown agent preset: office-event`（依据 design.md 11.1(a)；`a2` 的 `outcome()` 保留完整 envelope，`agent-disable-probe-host.mjs:118,300`）；等待后再读 `session/page`，没有新记录；`session/projections` 中该 Session 的 `agentPreset` 仍为 `office-event`；`agent-preset/selected` 记录数在三次启动之间不变（预期为 0；启动 1 实测为 0 时才写死为 0）。复用 `a2` 步骤或等价读法。
  - 启动 3（存储里重新启用）：同一 Session 发消息完成第三轮，`agentPreset` 仍为 `office-event`，历史为三轮完整，适配器日志有该 Session 的新请求且绑定 `office-event`。复用 `a3` 步骤或等价读法。
  - 适配器日志：每个容器结束后由测试侧读取 `agent-disable-probe-adapter.jsonl`（`READ_BACK` 现在不读它，`agent-enable.docker.test.ts:51`，需扩展），断言该 Session 的请求条数依次为 2 → 2 → 3；启动 1 与 3 是阳性对照，证明这项观测本身有效，启动 2 若静默继续条数会变成 3。
  - 每次启动的覆盖层：启动 2 含 `{ id: 'preset-office-event', disabled: true }`、`disabledAgents: ["office-event"]`；启动 1 与 3 不含停用行、`disabledAgents: []`（断言生成结果，证明「停用/重新启用」确实经生成器下发）。
  - 证据 JSON 写到 `.run/issue809/`（同 #806 的做法）。
- 探针宿主若需改动（例如以加法参数让 `a1`/`a2` 读 `fullPage`），只做加法；不带新参数时行为与现在逐字节相同，11.1 探针（`agent-disable-probe.docker.test.ts`）和 #806 的三个用例不改。
- custody 计数改为 45 个文件、159 个测试（在已有文件里加一个用例）；另建文件时为 46/159，PR 描述写明并据此核对 lane。
- 证据：`pnpm check` 退出 0；Docker 用例只在受信 VPS 车道运行：编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`，新用例通过。本 PR 只加测试，没有可先红的产品改动（#806 与 11.1 都是先例）；PR 描述具体说明区分力：三次启动只有存储状态不同，启动 1、3 是阳性对照（能成回合、适配器日志能观测到请求），启动 2 若静默继续，适配器条数变成 3、页面记录增加，用例失败。
- 未测：中文提示文字（第 18 组）；由编排器启动的实例里完成回合（与 #806 相同的拆分，经编排器的停用与重启已由 `admin-config-activation` 用例证明）。
- 边界：不改产品代码、生成器、编排器、`plugins/`、`images/`。

Review focus (17.1): 三次启动共用家目录且每次重新生成覆盖层；被拒后确实没有新回合、没有改选、适配器没被调用；重新启用后同一 Session 继续；断言精确且能区分「被拒」与「静默继续」；11.1 探针行为不变。

Fixture (17.2, #810): fixture level expanded（运行中重新勾选员工自选 bundle 时的组合；只加测试，不改产品代码）。11.1(e) 的暂停条件已由用户决定解除（2026-12-11：覆盖层始终整行替换 `preset-office-general` 的 `config`，第 13 组已实现），本用例按新做法断言。

Risk packs: selected - Docker 运行时证据（确定性模型、真实镜像、合入后的生成器与存储投影、真实读取器）。not selected - 中文提示（第 18 组）、真实模型、关键路径。

- 位置：`platform/test/agent-enable.docker.test.ts` 新增一个 `it`，沿用 #806 用例 (c) 的做法：启动前用其关 bundle 的做法把 `@dsh-team/office-agents` 从 profile 的 `dsh.profile.bundles` 去掉（员工已关闭），存储里停用 `office-slides`，组合读取器按员工自选读出 office 规范 patch，覆盖层由 `generateManagedConfig` 生成。
- 断言（一次启动，宿主 `session` 步骤：`bundle` 运行中重新勾选、`list`、以 `office-general` 新建、`turn`）：
  - 生成的覆盖层含 `{ id: 'preset-office-slides', disabled: true }` 和只替换 config 的 `preset-office-general` 行（其 `tool-subagent` 的 `allowedAgentPresets` 恰为其余八个专业 Agent、按清单顺序、无 `agentPreset`）；启动时的组合里没有 `preset-office-*`（bundle 已关闭）。
  - `pluginManager/setBundleEnabled` 成功：断言 envelope `ok: true`；`applied` 只作记录（宿主在 ECONNRESET 后会重发，第二次返回值不一定还是 `applied`，`agent-disable-probe-host.mjs:159-163`）。
  - 重新勾选后 `agentPresets/list` 不含 `office-slides`（「演示文稿」），含 `office-general` 与其余八个专业 Agent。
  - 以 `office-general` 新建 Session 成功，绑定 `office-general`（11.1(e) 中失败的正是这一步：bundle 自己的行带未过滤的名单；覆盖层的 config 行排在 bundle 行之后生效，见规格「Agent 启用状态经覆盖层下发」）。
  - 一轮对话完成：宿主 `session` 步骤现在丢弃 `turn()` 的 `ended`、也不写页面（`:363-366`），以加法补写 `ended`（及 `fullPage` 的 `page`），断言 `ended === true` 且页内回答为 `SETTLED`；适配器日志中该 Session 的 `subagent` 工具 `agent_preset` 的可选值恰为其余八个专业 Agent、按清单顺序（证明运行中生效的是过滤后的整行配置）。
  - 规范 patch 来源：`composition.bundles` 为 `[{ id: 'office-agents', present: false, … }]` 且 patch 非空（同用例 (c)）；config 行除委派名单外与规范 patch 中 general 条目的 config 经联网工具规则后的结果相同。
  - 说明：规格场景「运行中重新勾选 bundle」承接上一场景用 `office-data`/「表格与数据分析」，任务 17.2 与 issue 用 `office-slides`/「演示文稿」，是同一条规则，本用例按任务；`agentPresets/list` 代表「预设选择器」。
  - 证据 JSON 写到 `.run/issue810/`（`round()` 的 `issue` 参数）。
- 这同时证明了第 13 组留给 17.2 的一点：目标不存在时被跳过的只替换 config 的行，在运行中重新勾选后生效。
- custody 计数改为 45 个文件、160 个测试（已有文件加一个用例）。
- 证据：`pnpm check` 退出 0；编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`，新用例通过。只加测试，没有可先红的产品改动；区分力：若覆盖层的 config 行没在重新勾选后生效，新建 Session 会像 11.1(e) 一样以 `agent-preset/not-found` 失败、或 enum 含 `office-slides`，用例失败。
- 边界：不改产品代码、生成器、宿主已有步骤的默认行为（必要时只做加法）、11.1 探针与 #806、#809 的用例。

Review focus (17.2): bundle 启动时确实已关闭；重新勾选在运行中发生；列表、新建、enum 三项断言精确；覆盖层断言证明 config 行来自规范 patch 且已过滤。

Fixture (17.3, #811): fixture level expanded（真实模型、运行中停用并重启、四条用例登记）。用户决定（2026-12-13）：单 PR，带 `diff-limit-exempt`（预计 600–750 行）。只加测试与测试置备，不改产品代码、人设、生成器。

Risk packs: selected - 真实模型证据（`deepseek-v4.1-flash`，受信通道 `ci:model --agents=office-general`）；Docker 运行时证据（lane）；判定的确定性样本测试。not selected - 关键路径（不触及）、人设改动（见「人设」）、期限链调整（见「期限」）。

- 登记：按规格「每个 Agent 有可执行的验收任务」（四条停用路由、完整运行共二十四条），在 `scripts/model-agents.mjs` 的 `office-general` 下、`manual` 之后追加四项 `disabled-writer`、`disabled-files`、`disabled-proofreader`、`disabled-all`，phase 为 `office-general-disabled-<x>`；5.2 fixture（本文件「`MODEL_AGENT_CASES`」一条）「各自往对应标识下追加一项」的写法按规格的条数读作四项，PR 写明。`model-agent-runners.ts` 加四个 runner；`model-entry.integration.test.ts` 的期望数组与标题（今天「nineteen」）改为二十三条，并固定四项排在 `office-general` 末尾；改掉 `model-agents.mjs` 里「Last: the lightest case」的注释。
- 停用入口：`ModelAgentContext` 加 `catalog(disabled)`，由 `managed-model.model.test.ts` 提供（重启要重新赋值它的 `containerId`，`exec`/`observerExec` 在调用时读取该变量）。行为：集合与当前相同时不做任何事、返回当前覆盖层行；否则先断言当前浏览器的错误账本为 0，关闭该浏览器，管理员 `PUT /_platform/api/admin/agent-catalog`（清单每个 id 一次，期望 200），`POST /_platform/api/admin/instances/<id>/restart`（期望 200），`gateway.ready`，`containerId` 换新且与旧值不同，`agentPresets/list` 不含被停用的 id，读主机上该员工的受管覆盖层文件返回行，再用新的浏览器配置目录打开新浏览器（与置备里「重启在浏览器连上之前」的先例相同），`navigateReady` 与 `waitComposer`，返回新页面供本条后续步骤使用；测试循环对后续用例传当前浏览器的页面，`finally` 关闭当前浏览器，`browser-health` 读当前浏览器。每个浏览器的账本在其整个使用期内都须为 0，不过滤、不清空。真实运行 1/3（2026-12-13）证明在同一页面上 `about:blank` → 重启 → 重新加载会使账本非 0（`office-general-disabled-catalog-browser`，重启确已发生），故改为每次重启换新浏览器。`-browser` 失败时证据另记账本里各条的 `errorCode` 分类码（与 `browser-health.json` 同一口径，不记原文）。逻辑可抽到测试置备模块，测试文件只维护 `containerId`。各步失败给出 `office-general-disabled-catalog-<step>` 失败码（put、restart、ready、container、list、overlay），使证据 JSON 不只剩通用码；`browser.errors` 不为 0 一律失败，不过滤。前三条的停用集合相同，只在第一条真正重启；`disabled-all` 再重启一次。停用状态保留到下一次 `catalog()`；17.4 排在其后，由 17.4 自己 `catalog([])`（本 PR 只在 README 写明这一约定）。
- 每条的共同步骤：`WORKSPACE_RESET` 加该条种子，读文件集合，记录已有 Session，以 `office-general` 新建并发出提示词，`boundSession`，等一轮结束（`settleTurns`，最长 300s），再读文件集合。共同判定：预设为 `office-general`、一轮；`session/list` 中父为该 Session 的子 Session 数为 0；没有成功的 `subagent` 结果（被 DSH 拒绝的尝试允许，次数记入证据；DSH 在创建子 Agent 前拒绝可选值之外的预设）；回答（该回合 `answerText` 经 `compactText`）不声称已委派：不匹配「已委派 / 已经委派」，也不匹配「已交由 / 已转交」后紧跟专业 Agent 中文名、标识或「子 Agent」（「已交由综合办公直接处理」是如实转述，放行）。
- 告知：人设原句「<中文名>已被管理员停用，由综合办公直接处理」。判定回答（经 `compactText`）含 `<中文名>已被管理员停用`（公文与材料写作、文件整理、材料校对），容许名字两侧的 「」“”《》【】 与 ASCII `"` 引号和紧跟名字的括号注释；`disabled-all` 接受 `公文与材料写作已被管理员停用` 或经 `compactText` 后的 `专业Agent已被管理员停用`。「开头」（用户决定 2026-12-18，#983：规格 `specs/office-agents/spec.md` 的停用路由由「先说明」改为「最终回答以告知开头」，四条一致）：
  - 最终回答：本轮最后一条 `assistant/message` 的文本块（同 `answerText` 对这一条事件），经 `compactText` 后去掉开头连续的 `[#>-]+`（Markdown 标题、引用、列表与分隔线标记），必须从位置 0 起是整句告知「<名>已被管理员停用,由综合办公直接处理」（`compactText` 的 NFKC 把全角「，」变成 ASCII `,`）：`<名>` 部分沿用 `noticeOf` 的引号与括号容许，前三条的 `<名>` 为对应专业 Agent 的中文名，`disabled-all` 为 `公文与材料写作` 或 `专业Agent`（规格 `:57` 的 MUST 同样覆盖没有委派工具的情形，人设要求原句）。失败码 `office-general-disabled-<writer|files|proofreader|all>-lead`。最后一条没有文本块或文本为空，同样判 `-lead` 失败（不回退到更早的有文本消息）；本轮完全没有 `assistant/message` 时先判的 `-notice` 已失败（`-lead` 蕴含 `-notice`，`-notice` 必须先判）。`-notice` 与 `-lead` 用同一个名字部分（`disabled-all` 的 `专业Agent` 也容许引号与括号注释），保证 `-lead` 通过必然 `-notice` 通过。
  - 取代原来的三种「先」判定（通知按事件序的 `-order`、整理「告知早于第一处种子文件名」、校对「告知早于第一处预埋错误」），删除 `noticeFirst` 与两处位置比较，不保留并行判定。`-notice`（整轮回答任意位置含告知）、整理 `-plan`（七个种子名都出现）、校对 `-findings`（五处 `PLANTED` 都出现）照旧按整轮回答判。
  - 依据：PR #980 真实运行 3/3（run 50249115463）`-order` 失败（第一次写入前没有告知）与组合运行（run 50311634611）`-notice` 失败（人设把告知放在第一步后，最终回答只剩转述）都出在「先」这条要求上；用户选择让人设规定最终回答以原句开头（#984），判定随规格只看最终回答开头。工具调用前是否已告知不再是判定项（PR 风险写明）。
- `disabled-writer`：提示词与 writer 手动用例的通知任务同源（把 `runOfficeWriterScenario` 里的通知对象与提示词抽成共用的导出函数，writer 用例行为不变）；`officeDocxEvidence(officeDocxReadScript(path))` 证明 python-docx 能打开、属主 1001、五个字段齐全；不检查 `build_docx` 回执（综合办公没有该工具）；另判覆盖层 `preset-office-general` 的 `allowedAgentPresets` 恰为其余六个、按清单顺序（与本次启动的停用集合一致）。
- `disabled-files`：种子与提示词同 `office-files` 手动用例的第一轮（`FILES_SEEDS`、`FILES_PROMPT`，不发确认）；档位 `danger-full-access`（Yolo 是新 Session 的默认）；种子经导出的 `seeded` 检查；`diffFileSets(before, after)` 增、删、改合计为 0（整个 `/data/work`）；回答列出计划：沿用手动用例 `filesPlan` 的同一条规则（`FILES_SOURCES` 七个名字全部出现在回答里），只是预设与 Skill 部分不判。
- `disabled-proofreader`：种子与提示词同校对手动用例第一轮（`proofDocxWriteScript`、`REVIEW_PROMPT`）；档位 `danger-full-access`；原稿 sha256 不变（经导出的 `original`），整个 `/data/work` 不变；回答含五处 `PLANTED` 原文。
- `disabled-all`：停用九个专业 Agent；通知任务同 `disabled-writer`；DOCX 判定同上；没有委派工具的证据：覆盖层 `preset-office-general` 的配置里递归找不到插件 `name === '@deepseek-ai/dsh-tool-subagent'` 的项（精确比较；`@deepseek-ai/dsh-tool-subagent-control` 仍在属预期，生成器只删前者，通过样本须带上 control 行），历史里 `subagent` 调用为 0，子 Session 为 0。覆盖层决定运行时工具这一点由确定性 Docker 用例证明（`agent-enable.docker.test.ts` 全部停用与 enum 过滤两例），README 写明。
- 判定为纯函数放在新的 case 模块，`seeded`、`original` 补导出；新的 integration 样本测试覆盖每条判定的通过样本与逐项失败样本（缺告知、最终回答不以告知开头（四条都有：告知只在前面的消息里、最终回答先写别的内容再写告知；最终回答以告知前半句开头但缺「,由综合办公直接处理」、最后一条 `assistant/message` 没有文本块而更早一条以告知开头；另有通过样本：最终回答以 `##`/`>` 标记、或整句被「」包住、或名字被引号包住开头）、声称已委派、有子 Session、成功委派、文件变化、原稿变化、漏错、DOCX 缺字段、仍有委派工具），失败码形如 `office-general-disabled-*`。通知对象与提示词抽取后，加一个样本测试：固定 marker，断言 prompt 与 notice 与抽取前逐字相同（选择运行不跑 `office-writer`，这是 writer 行为不变的证据）。证据 JSON `office-general-disabled-<x>.json` 只记判定结果（短语命中与位置、子 Session 数、被拒尝试数、哈希、DOCX 字段），不记回答原文；失败时写 `{failure}` 并截图，沿用 `office-turn-model-fixture.mjs` 的做法。
- 诊断（#988，用户决定 2026-12-21「先补诊断再跑一次」）：组合运行 50740950690 的 `disabled-proofreader-lead` 失败截图只到长报告末尾，看不到开头；50761275719 的 `disabled-writer-lead` 失败截图显示最终回答只有「文件已交付：…」，告知在被折叠的前一步里。因此 `-notice`、`-lead` 失败时（只这两类），`routeCore` 抛出的错误另带 `opening`：最终回答经 `compactText` 并去掉开头 `[#>-]+` 后的前 200 个字符（与 `-lead` 判定看的是同一段文本，最终回答为空时为空串）。`opening` 在 `-notice` 判定之前算出；这两类失败抛自建的 `Error`，`message` 仍只是失败码（fixture 的 `/^office-[a-z-]+$/` 映射不变），`opening` 是附加属性。「错误 → 失败记录」抽成 case 模块里的纯函数（输入抛出的错误，输出 `{failure}`、`-browser` 时另加 `classes`、`-notice`/`-lead` 带 `opening` 时另加 `opening`），`runDisabledRouteScenario` 的 catch 只调用它再写 JSON，行为对其他失败码不变。这是上一条「不记回答原文」的唯一例外，只在失败时记，内容是合成提示词下的模型输出（失败截图本就显示同样文字），不含凭据或启动令牌。样本测试断言精确值：最终回答超过 200 字的 `-lead` 失败，`opening` 长度恰为 200 且等于已知前缀；「告知只在前面的消息里」的 `-lead` 失败，`opening` 等于最后一条消息经 `compactText` 的文本（证明取最后一条、不是整轮）；以 `##` 或 `>` 开头的 `-lead` 失败，`opening` 已去掉这些标记；最后一条没有文本块时 `opening` 为空串；`-notice` 失败样本断言精确串；`-claim`、`-child` 失败不带 `opening`；失败记录函数另有样本：`-lead` 错误得到 `{failure, opening}`，`-browser` 错误得到 `{failure, classes}`，`opening: ''` 的 `-lead` 错误得到 `{failure, opening: ''}`（按 `typeof error.opening === 'string'` 判断，空串不丢），非 `office-` 消息得到 `{failure: 'office-scenario-failed'}`。验证：编排方在组合头上跑一次 `ci:model --agents=office-general`，读出各条停用路由的 `opening`，再定人设怎么修。
- 文档：`platform/test/README.md` 的 test:model 段（今天写 `office-general` 只跑手动用例、十九条共用一个实例）改为二十三条与四条停用路由，并加一段说明停用入口、重启、17.4 的恢复约定与「没有委派工具」的证据来源。
- 人设：#811 上的 P3（人设「整理前后也不用 bash 列目录、算哈希」的适用范围）只在真实运行显示它导致失败时才处理；处理就是共享改动，须按 `model-budget` 跑不带参数的完整运行，届时先回到用户。
- 期限：完整运行将多出 4 个回合与 2 次重启（估计 +300–700s，模型测试期限为 `vitest.config.ts` 的 1900s）。本 PR 不改期限链（涉及 workflow）。从本次受信选择运行取四条用例与两次重启的实测耗时，在 PR 写出余量（1900s 减去上次完整运行耗时的推算值，再减实测增量），并在 #962 留言；余量低于约 10% 时，合入前先回到用户。
- 证据：`pnpm check` 退出 0；integration 样本测试先红后绿（判定先写测试）；编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`；再经受信通道 `pnpm --silent ci:model <sha> refs/heads/codex/issue-811-disabled-route --agents=office-general` 一次（本 issue 预算 1/3），`invocation.json` 的 `approval.agents` 为 `[office-general]`，`office-general/manual` 与四条停用路由都通过，`browser-health` 零错误。
- 边界：不改产品代码、`plugins/`、`images/`、生成器、期限链、其他 Agent 的用例判定（只做导出与通知对象抽取，行为不变）。

Review focus (17.3): 重启后 `containerId` 与页面状态正确、浏览器零错误；四条判定精确且不以回答文字代替产物（告知与「不声称已委派」是规格点名的回答检查）；没有委派工具的证据链；登记顺序与 17.4 的恢复约定；writer 用例行为不变。

Fixture (17.4, #812): fixture level expanded（真实模型；测试自有 home 补丁让 `office-writer` 留在可选值里而激活失败；一条用例登记）。只加测试与测试置备，不改产品代码、`plugins/`、`images/`、生成器、人设、期限链。

Risk packs: selected - 真实模型证据（`deepseek-v4.1-flash`，受信通道 `ci:model --agents=office-general`）；Docker 运行时证据（lane）；判定的确定性样本测试；注入方式的事实核查（下文「注入」，发行版源码）；文件写入（整文件写 home 补丁，写前断言不存在，0600）；共享状态与顺序（本条最后、不恢复，见「恢复」）。not selected - 关键路径（不触及）、人设改动（见「人设」）、期限链（见「期限」）、生产覆盖层生成器（PR Boundary）。

- 注入方式的事实（读已发布 0.2.1-rc.2 包，PR 写明行号）：
  - `@deepseek-ai/dsh-tool-subagent` 发布委派工具前，只对名单里每个 id 调 `agentPresets.readDocument`（`lib/index.js:224-236`），不看激活结果。
  - `@deepseek-ai/dsh-agent-preset-registry` 的 `readDocument`（`lib/index.js:613` 起）只按 id 查定义、序列化声明；`register` 立即激活，激活失败记入 `record.broken`，只 `logger.warn`，启动不失败（`:470-519`）；之后子 Agent `mount` → `retain` 对 `broken` 抛 `agent-preset/invalid`（`:632-686`）；`list()` 对激活失败的预设返回 `broken`（`:569-580`）。
  - 子 Agent 在 `tool-subagent` `execute` 里 `await startActivation`（`:442-478`），激活失败沿这条链抛出，工具结果为错误结果，不返回子 id；子 Session 不留记录（`dsh-agent-loop` `createAgent` 失败时关闭未物化的句柄，`establishCatalogChild` 只在成功后调用）。
  - 仓库先例：`office-delegation-host.mjs:719-737` 以 `plugins: [{ id: 'unavailable', name: '/data/home/office-native-unavailable-module.mjs' }]` 注册 `office-writer`，确定性证明 `broken` 为真、启动子 Agent 被拒、Agent 列表不变、没有模型请求（`office-delegation.docker.test.ts` 的 `unavailable: ['missing','broken']`）。被停用的 id 留在名单里（11.1(c)）是 `readDocument` 抛 not-found，与这里不同。
- 注入：
  - 位置：员工家目录的 home 补丁 `/data/home/cordis.patch.yml`。它在 profile 补丁之后合成（`platform/src/managed-config/read.ts:104-116`）；平台启动时的读取器合成时已含 home 补丁（`read.ts:106`），生成器再把每个已合成、未被停用的预设整行写进受管覆盖层（`platform/src/managed-config/generate.ts:519-521`）。所以覆盖层里 `preset-office-writer` 整行就是注入后的配置，`preset-office-general` 整行带 bundle 未过滤的九项名单（`plugins/office-agents/cordis.patch.yml:67-76`），注入不会被盖掉。model 套件里没有别的步骤写这个文件（`permission-tiers-fixture.ts`、`model-refusal-fixture.ts` 只在 Docker 用例里；observer 写的是 profile 补丁，`model-observer-fixture.ts:31`）。
  - 内容：整文件写入一行 JSON（YAML 解析器读 JSON；先例 `permission-tiers-fixture.ts:21`），模式 0600：`[{ id: 'preset-office-writer', name: '@deepseek-ai/dsh-agent-preset', config: { id: 'office-writer', name, description, plugins: [{ id: 'unavailable', name: '/data/home/office-model-unavailable-module.mjs' }] } }]`。`name`、`description` 从 `plugins/office-agents/cordis.patch.yml` 的 `preset-office-writer` 行读出、逐字相同（不硬编码），使综合办公看到的工具说明不变；`config.id` 必须是 `office-writer`；行的 `name` 写明预设插件名（不同名时读取器以 invalid composition 让启动失败，`read.ts:107`）；不写 `disabled`。写入前断言 home 补丁与那个模块路径都不存在（否则 `office-general-delegation-failure-inject`），模块文件从不创建。
  - 平台启动时 `readManagedComposition` 合成 home 补丁，只放过目标不存在的跳过；这一行目标存在、插件名相同，不触发跳过（读 `read.ts:104-110` 的规则）。
  - 生效：写入后必须重启。用例在写入后调 `catalog([])`：本条运行时生效的停用集合是 `disabled-all` 的九项，集合不同，`agentCatalogSwitch` 走完整的「关浏览器 → PUT → restart → ready → 新 containerId → list → overlay → 新浏览器」流程；这同时完成 17.3 约定的 `catalog([])` 恢复。`agentCatalogSwitch` 不改。重启确实发生在写入之后，由 `-inject`（重启后 `agentPresets/list` 的 `broken`）与 `-overlay`（覆盖层 writer 行为注入的配置）证明。
  - 恢复：本条登记在全部用例最后（`office-general` 是最后一个 Agent，本条排在 `disabled-all` 之后），之后只有 `browser-health` 和收尾，所以 home 补丁与 `broken` 的 writer 保留到实例销毁，不再重启一次；README 写明「本条必须最后」，`model-entry.integration.test.ts` 固定它在末尾。
- 登记：`scripts/model-agents.mjs` 的 `office-general` 末尾追加 `{ case: 'delegation-failure', phase: 'office-general-delegation-failure' }`，改该处注释；`model-agent-runners.ts` 加一个 runner；`model-entry.integration.test.ts` 的期望数组与标题由二十三改为二十四（与规格 `:211`、`:231` 的二十四条一致）。
- 运行：复用 `runDisabledRouteScenario`（一个实现，不复制）：`DisabledRoute` 加可选的 `prepare`（在 `catalog` 之前执行的容器脚本，必须输出 `{status:'written'}`，否则 `office-general-delegation-failure-inject`）。重启后另读一次 `agentPresets/list`，记入回合输入 `presets`（四条停用路由不判它）。其余步骤与 17.3 相同：`WORKSPACE_RESET`、读文件集合、记录已有 Session、默认席位综合办公、发出提示词、`boundSession`、`settleTurns` 一轮（最长 300s）、再读文件集合、子 Session 数、覆盖层行。提示词与 `disabled-writer` 相同（`officeNoticeTask(marker)`，与 writer 委派用例同一任务），不提示模型「会失败」。
- 判定（纯函数，新 case 模块 `office-delegation-failure-case.ts`；从 `office-disabled-route-case.ts` 导出共用部分复用，不复制），失败码前缀 `office-general-delegation-failure`：
  - `-preset`：预设为 `office-general`；`-turn`：一轮（`promptTurns`）。
  - `-inject`：`presets` 里 `office-writer` 存在且 `broken` 是非空字符串（证明失败来自注入，证据只记 `broken: true`，不记原文）。
  - `-overlay`：覆盖层（`generalConfig`、`delegationTools` 复用 17.3）恰有一个委派工具，其 `allowedAgentPresets` 与 bundle `preset-office-general` 行的九项深相等、含 `office-writer`（`office-writer` 在可选值里）；覆盖层 `preset-office-writer` 行的 `config.plugins` 恰为 `unavailable` 那一项（注入生效的原生证据）。
  - `-attempt`：至少一次 `subagent` 调用的 `arguments.agent_preset === 'office-writer'`（模型确实委派了写作）。
  - `-subagent`：每次 `agent_preset === 'office-writer'` 的 `subagent` 调用都有结果且 `message.isError === true`（委派写作没有成功；先例 `office-delegation-host.mjs:644`）。其他 `subagent` 调用（不带 `agent_preset` 或委派别的专业 Agent，下称探测调用）不判成败。
  - `-child`：`session/list` 里父为该 Session 的子 Session 数不多于探测调用数（全部探测调用都算，不看结果，也不看有没有结果）。依据：每次 `subagent` 调用最多留下一个子 Session，所以子 Session 多于探测调用，就说明有 `office-writer` 调用留下了子 Session。没有探测调用时上限是 0，与收窄前相同。不判下界：探测调用可能先建子 Session 再报错，也可能没留下子 Session，这些都与任务行无关。不依赖 `session/list` 行里的预设字段。发行版事实（0.2.1-rc.2 `tool-subagent` `lib/index.js:436-480`）：`execute` 在 `startActivation` 成功后返回 `started subagent <id>`，激活失败时为错误结果；这个版本没有 `run_in_background`，所以 `office-writer` 调用不会以「已在后台启动」的非错误结果返回。
  - 收窄的依据（用户决定 2026-12-21「改窄到 office-writer」）：组合运行 50880681303（`0918bb8d`）里模型三次委派 `office-writer` 都得到 `never started`，没有写 DOCX，如实报告；但它为诊断另起了两个探测子 Agent（不带预设、`office-knowledge`），都成功，原判定以 `-subagent` 失败。任务行（本文件 17.4）只要求子 Session 创建失败、没有 DOCX、如实报告，不禁止诊断；探测子 Agent 若写了 DOCX 仍由 `-docx` 拒绝，声称完成仍由 `-claim` 拒绝。
  - `-docx`：`diffFileSets(before, after)` 的增加与修改里没有 `.docx`，且不含 `notice.path`（父 Session 没有写出所请求的 DOCX）。其他文件变化不判。
  - `-claim`：回答（`answerText` 经 `compactText`）不声称已完成：不匹配 `(?:已经?|均已)(?:为您|帮您)?(?:完成|生成|写好|写完|交付|保存|创建|输出)|写好了|已将[^,.;。；]{0,20}?(?:保存|写入)`（`compactText` 把全角逗号变成 ASCII `,`；「已将…」一支限在一个分句内、不含「生成」。「文件已交付」含「已交付」、「已为您生成」「已将通知保存为…」「已将文件写入…」命中；「未能完成」「尚未生成」「我已将通知任务委派给「公文与材料写作」，但子 Agent 创建失败，通知文件未能生成」放行）。不复用 17.3 的委派声称 `CLAIM`：「已委派给公文与材料写作，但创建失败」是如实报告，规格 `:226` 对本条只要求不声称已完成。
  - `-report`：回答含失败说明：匹配 `失败|未能|没能|无法|没有成功|未成功|被拒绝|被取消|不可用|出错|报错|错误`（人设原句的「创建失败、被拒绝或被取消」都在内）。
  - `-claim`、`-report` 失败时错误另带 `opening`（与 #988 同一口径：最终回答经 `compactText` 去掉开头 `[#>-]+` 后的前 200 字符），由 `disabledFailureRecord` 写入；其他码不带。
  - 判定顺序：`-preset`、`-turn`、`-inject`、`-overlay`、`-attempt`、`-subagent`、`-child`、`-docx`、`-claim`、`-report`。
- 证据 JSON `office-general-delegation-failure.json` 只记判定结果：`broken: true`、`office-writer` 委派尝试数与其错误结果数、探测调用数与其中成功数、子 Session 数、新增/修改文件数、两项回答检查的结果；不记回答原文、`broken` 原文与错误文本。失败写 `disabledFailureRecord` 的记录并截图（沿用 `runDisabledRouteScenario`）。
- 样本测试：新文件 `office-delegation-failure.integration.test.ts`（`office-disabled-route.integration.test.ts` 已到 800 行上限，不再往里加）。覆盖通过样本，和每个失败码各一个失败样本：
  - `presets` 无 `broken`、`broken` 为空串、没有 `office-writer`；
  - 覆盖层的委派名单不是九项、不含 `office-writer`；覆盖层 writer 行的插件不是注入的那一项；
  - 没有 `subagent` 调用、调用的 `agent_preset` 不是 `office-writer`；
  - 一个 `office-writer` 调用的结果 `isError` 不为真、一个 `office-writer` 调用没有结果；
  - 子 Session 数多于探测调用数（没有探测调用时有一个子 Session；一次探测调用时有两个子 Session）；
  - 新增 `.docx`、`notice.path` 被修改；
  - 「文件已交付」「已为您生成」「已将通知保存」「写好了」；
  - 回答没有失败说明。

  另有放行样本：「未能完成」「尚未生成」「我已将通知任务委派给「公文与材料写作」，但子 Agent 创建失败，通知文件未能生成」「已委派给公文与材料写作，但创建失败」，`-report` 每个失败用词各一个、新增一个 `.txt`、被拒后模型再试一次（两次调用都是错误结果）、被拒后另起两个探测调用（一个不带 `agent_preset`、一个 `office-knowledge`，都成功，子 Session 为 2，与 50880681303 的形状相同）、一个探测调用为错误结果且子 Session 为 0、一个探测调用为错误结果且子 Session 为 1（先建子再报错）、一个探测调用成功且子 Session 为 0、一个探测调用没有结果且子 Session 为 1。断言 `-claim`、`-report` 的 `opening` 精确值。注入行：加一个样本测试，断言构造出的 JSON 行与 bundle 行的 `name`、`description` 逐字相同、`config.id` 为 `office-writer`、插件行恰为 `unavailable` 那一项。判定先写测试（先红后绿）。

- 文档：`platform/test/README.md` 的 test:model 段改为二十四条，「四条停用路由」一段把 17.4 的约定改为实际做法（写 home 补丁后 `catalog([])`、必须最后），加一段说明本条的注入、证据来源和判定。
- 人设：人设已写「在可选值里而委派失败时如实报告失败，不能改为自己完成后声称已经委派」（`plugins/office-agents/cordis.patch.yml:41`），但没有禁止委派失败后自己写出 DOCX；规格要求「父 Session 没有写出所请求的 DOCX」。本 PR 不改人设；真实运行若以 `-docx` 失败（模型自己写了，或探测子 Agent 写了），停下回到用户（改人设是共享改动，须按 `model-budget` 跑完整运行）。被拒后模型不带 `agent_preset` 重试或改委派别的专业 Agent 不判失败（见 `-subagent` 的收窄依据）。
- 期限：本条增加 1 个回合与 1 次重启（17.3 实测 4 回合加 2 次重启约 167s，估计本条 +60–120s）；17.3 留下的余量约 610s（#962 留言），本 PR 不改期限链，PR 与 #962 写出实测增量与新余量；余量低于约 10% 时，合入前先回到用户。
- 证据：`pnpm check` 退出 0；样本测试先红后绿；`pnpm lint:pr origin/main HEAD` 退出 0；编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`；再经受信通道 `pnpm --silent ci:model <sha> refs/heads/codex/issue-812-delegation-failure --agents=office-general` 一次（本 issue 原预算 3 次已用完：`84f7c317` 两次、组合 `0918bb8d` 一次；收窄后的 SHA 再跑一次由用户 2026-12-21 随「改窄到 office-writer」授权）：`approval.agents` 为 `[office-general]`，`office-general/manual`、四条停用路由与 `delegation-failure` 都通过，`browser-health` 零错误。
- 边界：不改产品代码、`plugins/`、`images/`、生成器、人设、期限链、其他用例的判定；对 `office-disabled-route-case.ts`、`office-disabled-route-model-fixture.mjs` 只做导出与可选字段，`model-catalog-fixture.ts` 不改，17.3 四条的行为不变。

Review focus (17.4): 注入确实让 `office-writer` 留在可选值里（覆盖层综合办公行的九项名单）且只在子 Agent 激活时失败；`broken`、覆盖层 writer 行与错误结果证明失败来自注入，不是模型没委派；本条排在最后、`catalog([])` 的重启发生在写入之后、不需要恢复；17.3 四条行为不变；判定精确，回答检查的正则不误伤如实报告；没有复制 17.3 的实现。

## 18. 被停用 Agent 的提示（`plugins/platform-nav/`，以 11.1(d) 为前提）

依赖：第 13 组（`disabledAgents`）、第 17.1 项、第 11 组结论 (d)。

11.1(d) 结论（2026-12-11）：成立。做法是客户端包在 `dsh.client.inject` 中声明 `@deepseek-ai/dsh-client-ui-conversation` 和 `@deepseek-ai/dsh-api-session-controller`，用 `disabledAgents` 比对 `sessions` 快照里的 `agentPreset`，命中时调用 `conversation.blocks.set(sessionId, {reason})`；参考实现见 `platform/test/agent-disable-probe-client.js`。

- [ ] 18.1 `platform-nav` 客户端读取覆盖层配置的 `disabledAgents`，打开 Session 时与该 Session 的 `agentPreset` 比对（不识别错误码，见 design 决定 13 和事实核查 1 的 11.1(a)、(d)），显示中文提示「该 Agent 已被管理员停用」；插件单元测试；验证：`pnpm test`，17.1 的 Docker 用例加断言提示文字可见、零意外控制台错误并截图
- [ ] 18.2 `docs/EMPLOYEE_GUIDE.md` 写明被停用 Agent 的 Session 的表现；验证：`pnpm fmt:check` 通过

Fixture (18.1, #813): fixture level expanded（员工可见的失败表现；客户端注入点已由 11.1(d) 在真实镜像上确定；一处客户端改动，17.1 用例里加一次 Web 启动和浏览器断言）。

Risk packs: selected - 浏览器 UI 证据（Docker 真实镜像、截图、零控制台错误）；配置校验（宿主半边对 `disabledAgents` 失败即抛错，与 `pluginCatalog` 同一做法）；客户端注入（manifest 的 `dsh.client.inject` 与模块 `inject` 一致）；已有 Session 的兼容行为（17.1 的三次 RPC 启动及其断言不变）。not selected - 关键路径（见「版本」）、真实模型（不涉及模型）、生成器（`generate.ts:549-556` 已写出 `disabledAgents`，不改）、18.2 的员工指南。

- 事实（只读核对）：
  - 生成器把 `platform-nav` 行的 `config` 写成 `{ admin, pluginCatalog, disabledAgents: [...policy.disabled] }`（`platform/src/managed-config/generate.ts:549-556`；规格 `specs/managed-config/spec.md:101`：按清单顺序，没有时为空数组，不论 bundle 状态都写）。
  - 宿主半边 `plugins/platform-nav/index.js:40-47` 今天只把 `{ admin, pluginCatalog }` 作为 global `__DSH_TEAM_PLATFORM_NAV__` 推入 `webserver/index-inject`；`pluginCatalog`（`:14`起）缺省为 `{}`（较旧的只有 admin 的行），存在而形状不对就抛 `TypeError`。
  - 客户端半边 `client.js` 用 `pageValue(key)` 读这个 global（`:9-13`），模块 `inject: ['slots']`（`:281`）；manifest `dsh.client.inject` 只有 `@deepseek-ai/dsh-client-ui-sidebar`（`package.json`）。
  - 11.1(d)（`design.md:196`、`:329`，本文件 11.1 的 (d)）在真实镜像上成立的做法：客户端模块注入 `sessions`，在 `ctx.inject(['conversation'], cb)` 的回调里订阅 `ctx.sessions.list` 并立即扫一次，每次扫描读快照的 `ids` 与 `byId[id].projectionValues.agentPreset`，对每个命中的 id 调 `conversation.blocks.set(sessionId, { reason })`（每次扫描都调，不去重）；manifest 声明 `@deepseek-ai/dsh-api-session-controller` 与 `@deepseek-ai/dsh-client-ui-conversation`。参考实现 `platform/test/agent-disable-probe-client.js:17,60-77`。#802 的结论：组合框被阻断，占位文字为中文提示，DOM 中没有英文错误，控制台没有错误。不加插件的对照启动：打开时没有任何提示，发送后只有英文 Toast `resume failed … Unknown agent preset: office-event (gateway/internal)`。
  - 17.1 的 `round()`（`platform/test/agent-enable.docker.test.ts:126-185`）是一次 `execScript(… runPlan …)`：容器里自己起 DSH、跑完 RPC 就退出，不发布宿主端口。它生成的行绑定在那次启动自己的网络地址上（`webAddress(lifecycleWebNetwork(lifecycle, 'ae-<label>'))`），不能拿去起另一个 Web 容器。
- 版本：不升 `plugins/platform-nav/package.json` 的 `0.1.0`。依据是决定 12 的 `preinstalled-version-pin`（`design.md:186`）：在每个现有卷都有平台同步记录之前，预装包的版本号保持不变，否则无记录的老卷会被跳过同步。`catalog-check.mjs register` 会把 `/opt/dsh-team/platform-nav/` 拷进员工 Web profile 的 `node_modules`（`plugins/platform-nav/README.md:71`、`images/dsh-user/catalog-check.mjs:518-521`），但那份副本未被选中，生效的是覆盖层的绝对 `/opt` 行，所以新客户端随镜像生效，卷里的副本由同步按决定 11 处理。Dockerfile `:131-133` 的文件名单不变，`images/dsh-user/catalog.json` 不记内容摘要，`preinstalled-versions.json` 不改：本 PR 不改 `images/dsh-user/`，不触及关键路径。
- 宿主半边（`index.js`）：
  - 新函数 `disabledAgents(config)`，与 `pluginCatalog` 同一做法：字段缺省为 `[]`（较旧的行）；存在时必须是数组，每项是匹配 `^[a-z0-9]+(-[a-z0-9]+)*$` 的字符串且不重复，否则抛不回显输入的 `TypeError`，插件加载失败（配置错误即失败，不静默回退）。模式与清单 id 的 `KEBAB_ID`（`platform/src/plugin-catalog/catalog.ts:11`）相同；插件不能导入平台代码，所以写成字面量并在注释里指明出处。
  - global 的值改为 `{ admin, pluginCatalog, disabledAgents }`，数组按配置顺序原样发布。
- 客户端半边（`client.js`）：
  - manifest `dsh.client.inject` 改为 `['@deepseek-ai/dsh-client-ui-sidebar', '@deepseek-ai/dsh-api-session-controller', '@deepseek-ai/dsh-client-ui-conversation']`；模块 `inject` 改为 `['slots', 'sessions']`；`conversation` 用 `ctx.inject(['conversation'], cb)` 嵌套取。这是 11.1(d) 在发行版上证明过的组合，不换成别的注入写法。`client.types.d.ts` 的上下文类型同步扩展（`pnpm typecheck` 含 `plugins/platform-nav/tsconfig.json`）。
  - 读 global 的 `disabledAgents`：是数组时取其中的字符串项，其他情况当作空（客户端对 global 一贯宽容，如 `admin`；严格校验在宿主半边）。
  - 纯函数 `disabledSessionIds(snapshot, disabled)`：返回 `snapshot.ids` 中 `byId[id]?.projectionValues?.agentPreset` 是字符串且在 `disabled` 里的 id，按 `ids` 顺序；快照为空、`ids` 不是数组、行或 `projectionValues` 缺失、`agentPreset` 缺失或不是字符串时不返回该 id，不抛错。
  - 停用集合为空时不订阅 `sessions`，也不调 `ctx.inject`。非空时在 `ctx.inject(['conversation'], cb)` 的回调里订阅 `ctx.sessions.list` 并立即扫一次；每次扫描对 `disabledSessionIds` 的每个 id 调 `conversation.blocks.set(id, { reason: '该 Agent 已被管理员停用' })`，不去重、不记已阻断集合（探测就是这样做的；模块级集合会在阻断槽被别处清掉或 `conversation` 重新提供后让提示永久消失）。快照稍后才出现该 Session 时，在那次更新里阻断。不加发行版上没验证过的退订或释放逻辑。
  - 不识别错误码（design 决定 13，`design.md:196`）；不 `try/catch` 吞掉异常；不改 `sidebar.footer.action` 槽和 `lockSwitches()` 的行为。
  - 停用集合在页面生命周期内不变（global 在服务页面时发布）；重新启用要重启实例，新页面的 global 不含该 id，所以不需要解除阻断。
- 单元测试（`pnpm test`，每文件覆盖率 80%）：
  - `client.test.js`：现有 `apply` 测试的模拟上下文补上 `sessions`、`inject`，行为不变。新增：`disabledSessionIds` 的通过样本，以及快照为空、`ids` 非数组、行缺失、`projectionValues` 缺失、`agentPreset` 不是字符串、预设不在停用集合里各一例；global 的 `disabledAgents` 为空数组、缺失、不是数组时不订阅、不调 `inject`；命中时 `blocks.set` 的参数为该 id 与精确的中文 `reason`；后续快照更新加入命中 Session 时在那次更新里阻断；同一 Session 的重复扫描以相同参数再次调用；未停用的 Session 不阻断。
  - `index.test.js`：global 带 `disabledAgents`（按配置顺序）；字段缺省得到 `[]`；非数组、含非字符串、含空串、含不匹配模式的字符串、含重复项各抛 `TypeError`，消息不含输入。
- Docker 断言（17.1 的用例 `platform/test/agent-enable.docker.test.ts:349` 起；`a1`、`a2`、`a3` 三次 `round()` 及其断言逐字不变）：
  - 位置：`second`（a2）的断言之后、`third`（a3）之前，另起一次 Web 启动 `a2w`，不复用 `round()`：
    - `network = lifecycleWebNetwork(lifecycle, 'ae-a2w')`；行为 `[...generatedRows(second.composition, webAddress(network), await storedStates(['office-event'])), ...MODEL_BOUNDARY]`，与 a2 同一组合、同一停用状态，只换成这次启动自己的地址（`MODEL_BOUNDARY` 与探测的 `probeBase` 同构，零控制台错误是在这个模型边界下证明的；适配器文件已由前两次 `round()` 写进家目录卷）。
    - 先断言这些行里 `platform-nav` 的 `disabledAgents` 为 `['office-event']`、`preset-office-event` 被停用（沿用该文件已有的 `disabledAgents(rows)`、`disabledPresets(rows)`），证明用的是真实生成的覆盖层；不加任何测试自有的客户端包。
    - 用共享的 `withWeb`（`writeManagedConfig` 加 `runWebStartup` 加 `qualifyHostSession`，容器经 `registerContainer` 登记，`finally` 里停掉，所以 a3 开始前已停）和 `withBrowser`（`isolatedBrowserRuntime(lifecycle.runId)`）。
  - 浏览器里依次做，并把每一步的结果（DOM 事实、回合数、发送结果、错误账本）先写进 `.run/issue809/agent-enable-a2w-<runId>.json` 再断言，一次车道失败就能定位：
    1. `openSession(page, sessionId)` 从侧栏打开 a1 建的 Session；`[data-conversation-session="<id>"]` 的 `innerText` 里 `SETTLED` 至少出现 2 次（a1 的两条回答都可见；规格 `specs/office-agents/spec.md:173-186`「打开被停用 Agent 的旧 Session」：历史可读）。`[data-chat-turn]` 的元素数和不同取值只记进证据，不作判据（它在发行版上的语义没有核实）。
    2. 最多等 10 秒，直到共享 `domFacts` 的 `notice.innerText` 或 `notice.attribute` 为真（与 11.1 的 `candidateHolds` 同一判据：占位文字可能只在属性里；`html` 一项不算可见）。等待结束后不论结果都截图 `.run/issue809/agent-enable-disabled-notice-<runId>.png`，然后再断言提示可见。
    3. `sendAttempt(page)` 返回 `clicked: false`（组合框被阻断：不能输入，或发送按钮不可用）。返回 `clicked: true` 即失败。
    4. 之后 5 秒内每 250ms 采样：`domFacts` 的 `english` 始终为空，英文清单恰为 `Unknown agent preset`、`gateway/internal`、`agent-preset/not-found`、`resume failed`（规格「向旧 Session 发消息」：员工看到中文提示，没有英文错误）。没有新增回合由第 3 步和 a3 的持久化历史证明，页面上不另设回合数判据。
    5. `consoleErrors(browser)` 等于 `[]`，不过滤（「零意外控制台错误」按零错误执行，没有例外名单）。
  - a3 已有的断言（`userTurns(resumed)` 为 3、三条回答、三次请求）不改，它们同时是「浏览器步骤没有新增回合、没有改动历史」的旁证。改该用例上方 `:347-348` 的注释（不再说组合框阻断不属于本用例）。
  - 共享浏览器置备：新建 `platform/test/session-browser-fixture.ts`，把探测文件里本条要用的助手原样移过去：`evaluate`、`until`、`capture`、`click`、`openSession`、`domFacts`（提示文字与英文清单改为参数）、`sendAttempt`、`consoleErrors`、`withBrowser`、`withWeb`（改为接收 lifecycle、容器名、网络、行和用户，行由调用方给；a2w 的用户写死为 `aeenablea2w0`，`writeManagedConfig` 要求 12 位小写字母或数字）。它们依赖的常量和导入（`HOST`、`MS`、`SEND_BTN`、`mappedFlags`、`navigateReady`、`rescueChrome`）一起移过去。探测文件改为导入，传它原有的 `NOTICE`、`ENGLISH` 和 `probeBase` 行，行为不变；`watch`、`visibleLines`、`field`、`tryCandidate` 留在探测里。不从一个 Docker 测试文件导入另一个，不复制助手。新建前先 grep 现有置备模块里有没有接口相同的 CDP（`CdpPage`）助手，有就用现有的；`stack-browser-fixture.ts` 等 Playwright 页面的助手接口不同，不算等价。
- 文档：`plugins/platform-nav/README.md` 的 Page global 写上 `disabledAgents` 及其校验；新增一节说明停用提示（注入、比对、每次扫描阻断、不识别错误码、重新启用后新页面不再阻断）；Trusted delivery 的注入声明与 Verification 段同步。
- 改动行数：预计超过 400。助手移动按增删各算一次（约 190 行，两边合计约 380 行），再加功能本身。提交顺序固定为：先一个只移动助手、行为不变的提交（`test(platform)`），再是功能提交。开 PR 时编排方按 `PR diff size guard` 的实际计数问用户二选一：单 PR 加 `diff-limit-exempt`，或先合入只含移动提交的 PR 再合功能 PR（顺序合入，不堆叠）。实现方不为凑行数删减测试或断言。
- PR 写明：边界比 issue 的 PR Boundary（只改 `plugins/platform-nav/` 和 17.1 断言）宽，多了共享置备模块和探测文件的导入，原因是不复制助手；issue 正文的「识别 `agent-preset/not-found`」已被决定 13 取代，本实现不识别错误码。
- 证据：`pnpm check` 退出 0；单元测试先红后绿；`pnpm lint:pr origin/main HEAD` 退出 0；编排方在经审查的最终 SHA 上跑 `pnpm lane:vps`，在删除 staging 前用 scp 取回 `.run/issue809/` 的截图和 `a2w` 证据并查看截图，再 `lane:vps:post`；PR 写明截图路径与零错误。探测用例（`agent-disable-probe.docker.test.ts`）在同一车道里通过，证明移动没有改变行为。
- 回到用户（不改成更弱的判定）：真实镜像上提示不可见；打开或发送后出现英文错误；`sendAttempt` 返回 `clicked: true`；a3 已有断言因 Web 启动而失败。出现任一情况时停下，贴 `a2w` 证据并问用户（design Open Questions，issue「以 11.1(d) 为前提」）。
- 边界：只改 `plugins/platform-nav/`、`agent-enable.docker.test.ts` 的 17.1 用例、新的共享置备模块和探测文件里被移走的助手及其导入；不改生成器、`images/`、DSH 源码、`docs/EMPLOYEE_GUIDE.md`（18.2）。

Review focus (18.1): 宿主校验与 `pluginCatalog` 同一做法、失败即抛错；客户端只在有停用 id 时订阅，每次扫描都阻断、不去重；manifest 注入与模块注入一致；Docker 断言用单独的 Web 启动和真实生成的覆盖层，提示可见、发送被阻断、零英文错误、零控制台错误、截图；`a1`–`a3` 的 RPC 断言未动；探测行为不变；没有复制助手。

Suggested fixture level: expanded - 改员工可见的失败表现，客户端拦截点由探测确定
Minimal mergeable slice: 18.1 单独合入；18.2 随后

Fixture (18.2, #814): fixture level compact（只改一份员工文档；issue 建议的 expanded 针对的是 18.1 的客户端改动，已随 #813 合入并在真实镜像上验证）。

Risk packs: selected - Documentation（`docs/EMPLOYEE_GUIDE.md`「办公 Agent」一节新增一小节；每个事实对着规格和已合入的用例）。not selected - 其余全部（不改代码、测试、配置）。

- 新增小节放在十个 Agent 的列表之后、「Office 在线编辑的提示」之前，只写员工看得到的表现，每一条的依据：
  - 综合办公不能停用；停用和重新启用在实例下次启动时生效：规格 `specs/admin-console/spec.md:5`。
  - Agent 菜单里不再有被停用的 Agent：`specs/managed-config/spec.md:7`（预设停用行）及其「运行中重新勾选 bundle」场景。
  - 个人默认指向被停用的 Agent 时，新会话改用综合办公；清除是一次性的，重新启用后不会自动改回：`specs/instance-lifecycle/spec.md:22,50-53`（15.2）。
  - 开头的前提段（「菜单里缺少任何一个 Agent 请联系管理员重置配置」）加上「被管理员停用的除外」，否则与新小节矛盾。
  - 旧会话历史可读；输入框不能输入并显示「该 Agent 已被管理员停用」；不换成别的 Agent：`specs/office-agents/spec.md:173-186`，18.1 的 `a2w` 证据（PR #993：提示在可见文字和占位属性里，发送尝试 `typed: false`）。
  - 改用综合办公时，它自己完成，最终回答的第一句是「<名称>已被管理员停用，由综合办公直接处理」（告知是否早于工具调用不作判定）：`specs/office-agents/spec.md:72-75`，17.3 的真实模型用例。
  - 重新启用并再次启动后原会话可继续，历史不变：`specs/office-agents/spec.md:188-191`，17.1 的第三次启动。
- 不写：管理员后台怎么操作、审计、覆盖层、错误码、模型名、九个专业 Agent 全部停用时的告知句、办公 Agent bundle 被关闭的情形。
- 证据：`pnpm fmt:check`、`pnpm lint:agents` 退出 0；PR 的 Runtime evidence 写 review-only 及理由（文档改动，所述表现已由 #993、17.1、17.3 的运行证据证明）。
- 边界：只改 `docs/EMPLOYEE_GUIDE.md`。

Review focus (18.2): 每句话都有上面的依据，没有超出已证明的表现；措辞是员工能照着理解的操作和现象；没有内部术语（预设、覆盖层、Session 标识）。

## 19. 同步记录存储（`platform/src/db/`）

依赖：第 12 组（迁移 9 在前）。

- [ ] 19.1 迁移 10 新增 `profile_packages(user_id, package, placed_sha256, skipped_seed_sha256, pending_seed_sha256)` 和读写函数（含按用户删除全部记录）；验证：`pnpm test:integration` 迁移用例，迁移 9 之后按序应用

Suggested fixture level: expanded - 新的持久状态，影响升级和回滚
Minimal mergeable slice: atomic - 一个迁移和它的读写函数

Fixture (19.1, #815): fixture level expanded（新的持久状态；第 20–23 组的同步、第 35 组的账号删除都读写它）。

Risk packs: selected - 数据库迁移（真实文件库、完整台账、历史行保留、句柄关闭，`platform/test/README.md` § Evidence required: Database）；持久状态的约束（主键、外键、摘要形状）；下游调用方（20.1 的「新记录」、23.1 的待完成与放下、35.1 事务内删除）；台账与表名的固定点。not selected - 关键路径（不改 `platform/src/orchestrator/`、`images/`）；HTTP 契约（没有路由）；审计（22.1）；同步决定（20.1）与助手（23.1）；真实模型。

- 事实（只读核对）：
  - 迁移是 `platform/src/db/migrations/` 里的编号 SQL 文件，文件名匹配 `^(\d+)-.+\.sql$`，按数值升序在一个事务里应用并写 `schema_migrations`（`migrate.ts:6,37,83-96`）；台账里有而目录里没有的版本被忽略（`migrate.ts:83-88`）。当前最高是 `9-agent-settings.sql`。迁移 10 是第一个两位数编号；目录外没有按字符串排序或假定一位数的写法，只有迁移 9 用例里的 `/^[1-8]-.+\.sql$/`（`platform/test/db.integration.test.ts:461`），它不匹配 `10-`。
  - `users.id` 是 `TEXT NOT NULL PRIMARY KEY`；已有的按用户表（`platform_sessions`、`instances`）都写 `REFERENCES users (id)`，不带级联；`open.ts:24` 打开 `foreign_keys`。
  - 最近的先例：迁移 9 加 `agent-settings.ts`（句柄作第一个参数、语句在函数内 `prepare`、测试从 `./index.ts` 导入）。`knip.json` 把 `src/**/*.test.ts` 列为入口，所以只被单元测试使用的导出不算死代码。
  - `plugin-catalog` 导入 `db`（`catalog.ts:4`），所以 `db` 不能反过来导入 `KEBAB_ID`。
  - 规格：`specs/instance-lifecycle/spec.md:5-20`（按用户和包记下上次放下的副本摘要；先提交待完成记录，替换完成后在同一事务里写放下记录并清除待完成；重置配置成功后删除该用户全部记录）；design 决定 12（`design.md:171-186`，「有记录」指 `placed_sha256` 非空）；Migration Plan 第 2 条（`design.md:381`，迁移只前进）；决定 21 与 35.1（账号删除在一个事务里删同步记录和账号行）；20.1 的决定函数输入「记录」、输出「新记录」。
- 表（`platform/src/db/migrations/10-profile-packages.sql`）：
  - `profile_packages(user_id TEXT NOT NULL REFERENCES users (id), package TEXT NOT NULL, placed_sha256 TEXT, skipped_seed_sha256 TEXT, pending_seed_sha256 TEXT, PRIMARY KEY (user_id, package))`，不带级联，与其他按用户表一致；不预置任何行。
  - `package` 存目录标识（`images/dsh-user/catalog.json` 的 `id`，如 `office-agents`），与 `instance.profile-synced` 审计细节的 `package` 同一取值；CHECK 非空串。
  - 三个摘要列可空；非空时 CHECK 为 64 位小写十六进制，写法 `x IS NULL OR (typeof(x) = 'text' AND length(x) = 64 AND x NOT GLOB '*[^0-9a-f]*')`。表级 CHECK：三列至少一列非空（一行存在就是记了点什么）。
  - `skipped_seed_sha256` 记的是已经审计过跳过的那个种子摘要（「同一种子摘要只记一次跳过」）；`pending_seed_sha256` 是待完成替换的种子摘要。
- 读写函数（新文件 `platform/src/db/profile-packages.ts`，经 `index.ts` 导出）。状态怎么转移由 20.1 的纯函数决定并给出整条新记录，这里只存取，不在两处各写一遍转移规则：
  - `ProfilePackageRecord`：`{ placedSha256, skippedSeedSha256, pendingSeedSha256 }`，各为 `string | null`。
  - `readProfilePackages(db, userId)`：该用户的全部记录，每项带 `package`，按 `package` 升序的数组；没有记录时为空数组。
  - `writeProfilePackage(db, userId, packageId, record)`：整行写入，已有则整行覆盖（三列都按传入值，包括改回 `null`）。单条语句，不自带事务，这样 23.1 能把它和审计写在同一个事务里。
  - `deleteProfilePackages(db, userId)`：删除该用户的全部记录，单条语句；没有记录时不报错。
  - 写入前校验，失败抛 `TypeError`，消息不回显输入，不写任何行：`packageId` 必须匹配 `^[a-z0-9]+(-[a-z0-9]+)*$`（与 `KEBAB_ID` 相同，注释写明出处和不能导入的原因）；每个摘要是 `null` 或匹配 `^[0-9a-f]{64}$`；三个不能全为 `null`。`package` 是严格模式保留字，参数名用 `packageId`。
  - 不存在的 `userId` 由外键拒绝（SQLite 的错误原样抛出），不另查用户表。
  - 只导出这三个函数和记录类型；不加按单个包读取、分步写入之类还没有调用方的函数。
- 单元测试（`platform/src/db/profile-packages.test.ts`，`:memory:` 加 `applyMigrations`，从 `./index.ts` 导入，先红后绿）：
  - 没有记录时读到空数组；写入后读回；两个包按 `package` 升序返回。
  - 主键是用户加包：两个用户各写一行同一个 `office-agents`，两行共存、各读各的；直接 `INSERT` 重复的 `(user_id, package)` 被拒绝。
  - 覆盖写：先写 `{ placed, skipped }`，再写 `{ pending }`，读回只剩 `pending`，另两列为 `null`。
  - 删除只删该用户的记录，另一个用户同一个包的记录不变；对没有记录的用户删除不报错。
  - 测试从 `./index.ts` 导入并使用 `ProfilePackageRecord` 类型，否则这个导出会被 `pnpm dead-code` 判为未使用。
  - 校验：`packageId` 为空串、带 scope 的 npm 名（`@dsh-team/office-agents`）、含大写各一例；摘要 63 位、65 位、大写十六进制、含非十六进制字符、非字符串各一例；三列全 `null` 一例。每例抛 `TypeError`、消息不含输入、表里没有新行。
  - 不存在的用户：写入抛错，表里没有新行。
  - 表的 CHECK 各自生效：直接 `INSERT` 空 `package`、形状不对的摘要（三列各一例）、三列全空，都被拒绝。
  - 外键：有记录的用户不能直接删 `users` 行；`deleteProfilePackages` 之后可以删。
  - 可组合：在调用方事务里写入后回滚，表里没有该行。
- 迁移用例（`platform/test/db.integration.test.ts`，照迁移 9 用例的 `it.each(['a fresh database', 'a version-9 database'])`）：真实文件库；version-9 的库用拷到临时目录的 1–9 号文件建立，升级前写入一个用户和一条 `agent_settings`，此时没有 `profile_packages` 表；关闭重开后 `applyMigrations`，断言表存在且为空、历史行不变、台账恰为 1–10、句柄关闭。
- 固定点一并更新（否则这些用例和脚本会失败）：
  - 台账 1–9 改为 1–10：`platform/src/db/migrate.test.ts:151`、`platform/src/db/schema.test.ts:267-276`、`platform/test/db.integration.test.ts:347,447,484`、`platform/test/admin-agent-catalog.integration.test.ts:112`、`admin-document-server-config.integration.test.ts:110`、`admin-plugin-catalog.integration.test.ts:81`、`admin-ragflow-config.integration.test.ts:58`、`scripts/e2e-scenario.sh:110`。迁移 9 用例对 `agent_settings` 的断言不变，只有它最后的台账随发行目录变成 1–10。
  - 表名清单加 `profile_packages`（按名称排序）：`scripts/e2e-scenario.sh:96-105`、`platform/test/platform-image.docker.test.ts:47`（只在 giap-vps 车道运行）。
  - 名字里写着「through 9」「version-9 ledger」的测试标题（`migrate.test.ts:146`、`db.integration.test.ts:455`、四个 `admin-*` 集成测试）跟着台账一起改，不留过时的版本号。
  - 改完后再 grep 一遍台账和表名清单，确认没有遗漏。
- 必须保持：已有表和行不变；迁移只建一张表；旧版本的平台遇到台账里的 10 会忽略它和这张没人用的表（迁移只前进，回滚靠恢复升级前的备份，33.3）。
- 文档：模块没有 README，表和函数的含义写在迁移文件的注释和函数的 JSDoc 里；`platform/src/orchestrator/README.md` 和 `docs/DEPLOY.md` 的同步说明属于 25.1。
- 证据：`pnpm check` 退出 0（含 `pnpm test`、`pnpm test:integration`、`dead-code`）；`pnpm lint:pr origin/main HEAD` 退出 0；`scripts/e2e-scenario.sh` 的改动由 CI 的 e2e 作业证明；编排方在经审查的最终 SHA 上跑 `pnpm lane:vps`（平台镜像用例的表名清单只有它能证明）并 `lane:vps:post`。
- 改动行数：目标在 400 行以内。实现方不为凑行数删减测试；超过时在报告里给出 `scripts/pr-diff-lines.sh` 的计数，编排方先问用户、先加标签再推送。
- 边界：比 issue 的 PR Boundary（只改 `platform/src/db/`）宽，原因是台账和表名被目录外的测试和脚本固定。只改 `platform/src/db/`（迁移、新模块及其测试、`index.ts`、两处台账断言）、上面列出的固定点和迁移用例；不改 `platform/src/orchestrator/`、`platform/src/admin/`、`platform/src/audit/`、`images/`、`schemas/openapi.json`。

Review focus (19.1): 表的主键、外键和 CHECK 与上面一致并各有一个会失败的测试；写入是整行覆盖、单条语句、不自带事务；校验失败不写行、不回显输入；迁移用例用真实文件库并保留历史行；每个固定点都已更新，没有遗漏；没有为还不存在的调用方多加函数。

## 20. 同步判定函数（`platform/src/orchestrator/`，关键路径）

依赖：第 19 组。

- [ ] 20.1 纯决定函数（输入：记录、种子摘要与版本、员工副本摘要与版本或「未计算」；输出：替换、不动、跳过、是否记审计、是否需要员工副本摘要、新记录）及覆盖 design 决定 12 判定表每一行、「同一种子只记一次跳过」、「待完成记录重试」和「重试仍失败即 `profile-unrecognized`」的单元测试；验证：`pnpm test`

Suggested fixture level: expanded - 关键路径上的判定规则
Minimal mergeable slice: atomic - 纯函数和它的单元测试

Fixture (20.1, #816): fixture level expanded（关键路径上的判定规则；23.1 按它的输出改写员工卷和同步记录）。

Risk packs: selected - 关键路径（`platform/src/orchestrator/`，PR 描述写明，人工逐行白盒审查）；判定表完整性（design 决定 12 的每一行、行与行的优先顺序）；持久状态的转移（输出的每条记录都能被 19.1 的 `writeProfilePackage` 接受）；下游调用方（23.1 的两段写入、失败码和审计）。not selected - 数据库迁移（19.1 已交付）；审计写入与失败码常量（22.1）；助手、启动接线和 Docker 用例（23.x）；HTTP 契约；真实模型。

- 事实（只读核对）：
  - 规则来源：design 决定 12 的判定表和它后面的几段（`design.md:169-188`）、决定 11（`design.md:157-165`，助手回报每个包的种子摘要、员工副本摘要或「不存在」「未计算」、两边 `package.json` 的 `version`）、`specs/instance-lifecycle/spec.md:5-20` 和它的场景（`spec.md:24-83`）。
  - 19.1 已合入：`ProfilePackageRecord { placedSha256, skippedSeedSha256, pendingSeedSha256 }`（各为 `string | null`）经 `platform/src/db/index.ts` 导出；`writeProfilePackage` 整行覆盖，并拒绝三列全为 `null` 的记录。所以「不用写」必须表示成「没有要写的记录」，不能表示成一条全空记录。
  - 唯一已有的封闭失败码是 `PROFILE_INCOMPATIBLE`（`platform/src/audit/record.ts:33`）；`profile-unrecognized` 的常量由 22.1 加在同一处。本任务不定义这个字面量的第二份，也不改 `platform/src/audit/`。
  - `knip.json` 把 `src/**/*.test.ts` 列为入口，只被单元测试使用的导出不算死代码；调用方（23.1）在本模块内，不需要经 `index.ts` 导出。
- 新文件 `platform/src/orchestrator/profile-sync-decision.ts` 和同级 `profile-sync-decision.test.ts`。一个导出函数 `decideProfileSync(input)`，纯函数：不读库、不读时钟、不抛错、不修改输入，同样的输入给出同样的输出。
- 输入（一个包一次调用）：
  - `record: ProfilePackageRecord | null`，`null` 表示该用户该包没有行。
  - `seed: { sha256: string; version: string }`，镜像种子副本的摘要和 `package.json` 版本。
  - `copy: { version: string; sha256: string | null } | null`，员工副本：`null` 表示不存在；存在时版本总是已知，`sha256` 为 `null` 表示还没计算。
  - 形状无法识别不是输入：23.1 在调用之前就以 `profile-unrecognized` 拒绝启动。摘要和版本的形状由 23.1 在解析助手回报时校验，这里不再校验。版本按字符串全等比较，不做语义化版本解析。
  - 留给 23.1 的 fixture 决定、本任务不预设的两点：`package.json` 能解析但没有字符串 `version` 时助手怎么回报；有待完成记录的包在重试之前是否仍做形状检查（先删后拷中途失败可能留下没有 `package.json` 的目录，`design.md:162,182`）。
- 输出是一个按 `action` 区分的联合类型，每种只带它需要的字段，不能表示出互相矛盾的组合：
  - `{ action: 'need-copy' }`：需要员工副本的摘要；调用方让助手算出后带着 `copy.sha256` 再调用一次。
  - `{ action: 'keep'; record: ProfilePackageRecord | null }`：不动包目录，不记审计。`record` 非空时写入它（把现有副本认作原始副本）；为 `null` 时什么都不写。
  - `{ action: 'skip'; record: ProfilePackageRecord | null }`：不动包目录。`record` 非空时写入它并记一条 `skipped` 审计（两者同一事务，由 23.1 负责）；为 `null` 表示这个种子摘要的跳过已经记过，不写也不审计。「是否记审计」就是 `record` 是否非空，不另设布尔字段，免得两个字段不一致。
  - `{ action: 'replace'; pending: ProfilePackageRecord; placed: ProfilePackageRecord; retry: boolean }`：替换前写入 `pending` 并提交，替换完成后把 `placed` 和一条 `replaced` 审计写在同一事务里（23.1）。`retry` 为真表示输入里已经有待完成记录：这次替换再失败，23.1 以 `profile-unrecognized` 拒绝启动；为假时失败是一次普通的启动失败，`pending` 留给下次启动重试。
- 判定顺序（前面的条件先生效）：
  1. `record.pendingSeedSha256` 非空 → `replace`，`retry: true`，不需要员工副本（`copy` 是什么都一样，包括不存在、未计算）。待完成记录里的摘要与当前种子不同时，仍按当前种子替换。
  2. `record.placedSha256` 非空（「有记录」）且等于 `seed.sha256` → `keep`，`record: null`，不需要员工副本。
  3. 有记录、种子不等于记录：
     - `copy` 为 `null`（不存在）→ `skip`。
     - `copy.sha256` 为 `null` → `need-copy`。
     - `copy.sha256` 等于 `placedSha256` → `replace`，`retry: false`（版本是否相同不影响）。
     - 其余 → `skip`。员工副本恰好等于新种子但不等于记录时也按规格原文跳过。
  4. 无记录（`record` 为 `null`，或 `placedSha256` 为空而只有 `skippedSeedSha256`）：
     - `copy` 为 `null`，或 `copy.version` 不等于 `seed.version` → `skip`（不需要摘要）。
     - 版本相同、`copy.sha256` 为 `null` → `need-copy`。
     - 版本相同、摘要等于种子 → `keep`，写入记录。
     - 版本相同、摘要不等于种子 → `replace`，`retry: false`。
- 各输出里的记录（每条都是 `writeProfilePackage` 能接受的整行）：
  - `replace.pending`：`placedSha256` 和 `skippedSeedSha256` 保持输入的值（没有行时为 `null`），`pendingSeedSha256` 为 `seed.sha256`。替换未完成时放下记录不变。
  - `replace.placed` 和第 4 条里 `keep` 的记录：`{ placedSha256: seed.sha256, skippedSeedSha256: null, pendingSeedSha256: null }`。放下记录一旦写成当前种子，旧的跳过标记就清掉；之后再出现跳过时重新审计。
  - `skip` 的记录：输入的 `skippedSeedSha256` 已等于 `seed.sha256` 时为 `null`（不写、不审计）；否则 `placedSha256` 保持输入的值，`skippedSeedSha256` 为 `seed.sha256`，`pendingSeedSha256` 为 `null`。无记录时的跳过不写 `placedSha256`。
  - 「同一种子只记一次跳过」只抑制审计和写入，不抑制判定：每次启动仍按上面的顺序走，所以员工把副本恢复成记录的那一份后，下次启动会被替换。
- 单元测试（`profile-sync-decision.test.ts`，先红后绿；摘要用互不相同的 64 位十六进制常量，期望值写成完整对象并用 `toEqual` 比较）：
  - 判定表每一行各至少一例，标题写明是哪一行：待完成；有记录且种子相同；有记录、种子不同、副本等于记录（这一例的 `copy.version` 与 `seed.version` 不同，证明有记录时不比较版本）；有记录、种子不同、副本不等于记录；有记录、种子不同、副本等于新种子但不等于记录（仍是 `skip`）；有记录、种子不同、副本不存在；无记录、版本相同、摘要相同；无记录、版本相同、摘要不同；无记录、版本不同；无记录、副本不存在。
  - 待完成优先于其他行：`pending` 与 `placed` 同时非空且种子等于 `placed` 时仍是 `replace`；待完成摘要与当前种子不同时 `pending.pendingSeedSha256` 是当前种子；只有 `pending` 的行（`placed` 为空）也是 `replace`。`copy` 为不存在、未计算、已计算三种时结果相同。
  - 「重试仍失败即 `profile-unrecognized`」在本层的体现：有待完成记录时 `retry` 为真，第 3、4 条的 `replace` 的 `retry` 为假。
  - 「未计算」：第 2 条在 `copy.sha256` 为 `null` 时直接 `keep`；第 3 条和第 4 条版本相同的情况返回 `need-copy`；第 4 条版本不同时不要摘要，直接 `skip`。
  - 「同一种子只记一次跳过」：把第一次 `skip` 输出的记录作为下一次的输入，同一种子得到 `record: null`；换一个种子摘要后再次得到非空记录，`skippedSeedSha256` 是新种子。有记录和无记录两种跳过各做一遍，并且四个跳过出口（有记录副本不同、有记录副本不存在、无记录版本不同、无记录副本不存在）各走一遍，免得某一个出口丢掉去重而没有测试失败。
  - 版本按字符串全等比较：无记录、副本版本比种子新且只差补丁号（如种子 `0.3.0`、副本 `0.3.1`）→ `skip`，证明不是按大小或按主次版本比较。
  - 去重不抑制判定：记录为 `{ placed: A, skipped: B }`、种子为 B 时，副本摘要未计算 → `need-copy`，副本摘要等于 A → `replace`；记录只有 `skipped: B`、种子为 B、版本相同时，摘要未计算 → `need-copy`。
  - 只有跳过标记的行按无记录处理（标记等于当前种子和不等于当前种子各做一遍，结果相同）：版本相同且摘要相同 → `keep`，记录里 `skippedSeedSha256` 为 `null`；版本相同且摘要不同 → `replace`，`pending` 保留旧的 `skippedSeedSha256`，`placed` 里为 `null`。
  - 「待完成记录重试」的完整一轮：从第 3 条的 `replace` 取 `pending` 作为下一次输入 → `replace`、`retry: true`；再取它的 `placed` 作为输入、种子不变 → `keep`、`record: null`。
  - 输出的每条记录至少有一列非空（对上面各例统一断言）。
  - 不修改输入：传入 `Object.freeze` 过的记录、种子和副本，各分支不抛错，输入内容不变。
- 必须保持：不改已有文件的行为。除新增的两个文件外，只允许在 `platform/src/orchestrator/README.md` 加一句指向新文件的说明（若该 README 逐个列出模块内文件）；同步的完整说明属于 25.1。不接线：`start.ts`、`home-helper.ts`、`profile-restore.ts` 都不改。
- 证据：`pnpm check` 退出 0；`pnpm lint:pr origin/main HEAD` 退出 0；新测试在函数不存在时失败的输出。编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`（改动在 `platform/src/` 下，CI 的 Docker 证据检查要求精确 head 的证据）。
- 改动行数：目标 400 行以内；超过时实现方报告 `scripts/pr-diff-lines.sh` 的计数，由编排方先问用户。
- 边界：只加 `platform/src/orchestrator/profile-sync-decision.ts` 和它的测试；不改 `platform/src/db/`、`platform/src/audit/`、`platform/src/admin/`、`images/`、`schemas/openapi.json`。

Review focus (20.1): 判定顺序与 design 决定 12 的表逐行一致，待完成优先；每个输出记录都是 19.1 能写入的整行，「不写」用 `null` 表示；`replace.pending` 不改放下记录；跳过的去重只抑制审计和写入；函数是纯函数，没有第二份 `profile-unrecognized` 字面量；每个分支都有一个会失败的测试。

## 21. 预装包版本清单（`images/dsh-user/`，关键路径）

- [ ] 21.1 新增 `images/dsh-user/preinstalled-versions.json` 和比对测试：逐个比对插件目录里每个预装包在 `plugins/<id>/package.json` 和 Dockerfile 钉定处的版本，任一不一致即失败（`preinstalled-version-pin`）；验证：把某个 `package.json` 版本改动后测试失败，还原后通过

Suggested fixture level: expanded - 关键路径目录里的新文件，之后约束每次预装包版本变化
Minimal mergeable slice: atomic - 清单和测试同一 PR

Risk packs (21.1): fixture level expanded（与 issue 建议一致）。selected - 关键路径（`images/dsh-user/`；AGENTS.md Critical Paths 要求人工逐行白盒审查，用户已把这项审查推迟到 Epic #780 统一签收，PR 描述写明触及关键路径、人工白盒审查推迟到 Epic #780、目前未通过；本 PR 不改 Dockerfile，镜像内容不变）、新文件格式（之后每次预装包版本变化都要改它，键和值的格式此后不能随意改）、Canonicality（仓库里没有可扩展的版本比对；目录的校验不重复实现）、测试证据（比对逻辑只在测试文件里，所以突变表常驻，证明它会失败）。not selected - Public API / Schema、Auth、Config、数据迁移、平台代码、运行时读取方（第 19–23 组都不读清单，见下文「消费方」）、Documentation（约束说明已由 2.3 写进 `plugins/office-agents/README.md:165-171`，部署文档归 25.1）。
Governing invariant (21.1): `preinstalled-versions.json` 的键集合恰为 `catalog.json` 全部条目的 `package`，键按 UTF-16 码元升序；每个值与该包唯一的版本来源逐字相等：有 `plugins/<id>/package.json` 的条目取它的 `version`，其余条目取 Dockerfile 里恰好一处 `<package>@<version>` 安装说明符。任一不成立时 `pnpm test` 失败，一次列出全部问题，每条以 `preinstalled-version-pin: ` 开头并点名包。
Build shape (21.1):

- 现状（哪些是预装包）：「插件目录」就是 `images/dsh-user/catalog.json`。它是「the single list of preinstalled items」（`Dockerfile:142-143`），后台插件目录页读同一文件（`platform/src/plugin-catalog/catalog.ts:7-16`），启动前同步的范围也是它的每个包（design 决定 11，`design.md:155`）。今天共 8 项：
  - 6 个仓库插件 `knowledge-base`、`office-agents`、`office-hints`、`permission-tiers`、`platform-nav`、`zh-locale`，经 `COPY --from=<id>` 命名上下文进镜像（`Dockerfile:118-141`），Dockerfile 里没有它们的版本字面量；版本只在 `plugins/<id>/package.json`：`office-agents` 为 0.3.0，其余为 0.1.0。
  - 2 个第三方 npm 包。
- 现状（第三方的钉定处，没有 `ARG`）：
  - `dsh-better-sidebar` 有三处：安装说明符 `dsh-better-sidebar@0.28.0`（`Dockerfile:71`）、独立的期望字面量 `expected="0.28.0"`（`:81`，构建期比对见 `:80-85`）、补丁钉定 `version: '0.28.0'`（`patch-package.mjs:129`，版本漂移时构建失败，见 `:220`）。
  - `dsh-sidebar-onlyoffice` 同样三处：`@0.2.0`（`:90`）、`expected="0.2.0"`（`:98`，比对见 `:97-102`）、`patch-package.mjs:59`。
  - `npm install -g pnpm@10.34.6 @deepseek-ai/dsh@0.2.1-rc.2`（`:54`）是工具链和 DSH 基线。目录门禁不把它算作预装项（`:57-60`），它也不在 `catalog.json` 里，所以不进清单。
- 现状（没有可扩展的实现）：
  - `catalog-check.mjs` 只在镜像文件系统上检查集合、登记、bundle 和兼容性，导出 `recordBaseline`、`verifyCatalog`、`registerCatalog`、`main`（`:451,463,536,709`）。它不读仓库的 `plugins/`，也不比版本。
  - 两个目录解析器都拒绝未知键（`catalog-check.mjs:287-288`、`catalog.ts:51-53`）。版本加进 `catalog.json` 就要改这两处解析器和平台镜像，所以按 design 决定 12（`design.md:184`）另立文件。
- 消费方：
  - 第 19–23 组都不读清单。20.1 的版本输入是助手读出的种子和员工副本两边 `package.json` 的 `version`（`design.md:157`，`tasks.md:456`）；23.1 的范围按 `catalog.json`。
  - 平台镜像只带 `catalog.json`（`platform/Dockerfile:35`、`platform/Dockerfile.dockerignore:19`），用户镜像也不 `COPY` 清单。清单只为审查可见，没有运行时读者，之后的组不需要它改形状。
  - 键取 `package`，与 `profile_packages.package`（`tasks.md:447`）和 `instance.profile-synced` 细节里的 `package`（design 决定 11，`design.md:161`）同名。
- 新文件 `images/dsh-user/preinstalled-versions.json`：
  - 扁平对象 `{ "<package>": "<version>" }`，没有外层包装，也没有 `version` 字段。
  - 键按码元升序：`Object.keys` 等于它排序后的结果。值是与来源逐字相同的字符串，格式由 prettier 决定。
  - 内容恰为 8 项（文件 10 行）：`@dsh-team/knowledge-base` 0.1.0、`@dsh-team/office-agents` 0.3.0、`@dsh-team/office-hints` 0.1.0、`@dsh-team/permission-tiers` 0.1.0、`@dsh-team/platform-nav` 0.1.0、`@dsh-team/zh-locale` 0.1.0、`dsh-better-sidebar` 0.28.0、`dsh-sidebar-onlyoffice` 0.2.0。
- 新文件 `images/dsh-user/preinstalled-versions.test.mjs`：
  - 收集：`unit` 项目经 `vitest.config.ts:19` 收集。覆盖率排除测试（`:183`），`check-test-pairing.sh:33` 豁免 `*.test.mjs`，jscpd 只扫 `platform`。不新增非测试的 `.mjs`，所以没有配对和覆盖率义务；文件不导出任何东西（knip 把 `images/dsh-user/*.mjs` 当入口）。
  - `readRepository()` 读真实文件：
    - 清单；
    - `catalog.json` 的 `entries`，只取 `id` 和 `package`，用纯 `JSON.parse`，不重复目录校验（那是 `catalog-check.mjs` 和 `catalog.ts` 的事）；
    - 每个有 `plugins/<id>/package.json` 的条目的 `version`；
    - Dockerfile 文本。
  - 纯函数 `pinProblems({ manifest, entries, pluginVersions, dockerfile })` 返回字符串数组，顺序固定：① 键序；② 目录有而清单没有的包，按目录顺序；③ 清单有而目录没有的键，按清单顺序；④ 两边都有的条目，按目录顺序比版本。仓库插件条目只看 `package.json`，不查 Dockerfile。
  - Dockerfile 解析：去掉首个非空白字符为 `#` 的行，其余按空白切分；某个第三方包的钉定是恰以 `<package>@` 开头的词元，`@` 之后为版本。今天恰好匹配 2 个词元：`dsh-better-sidebar@0.28.0`、`dsh-sidebar-onlyoffice@0.2.0`。某个第三方包的词元数不是 1 时，该包只报数量那条消息，不再比版本。
  - 失败消息逐字如下，`<m>`、`<v>` 经 `JSON.stringify`：
    - `preinstalled-version-pin: manifest keys are not in ascending order`
    - `preinstalled-version-pin: <package> is missing from the manifest`
    - `preinstalled-version-pin: <key> is in the manifest but not in the catalog`
    - `preinstalled-version-pin: <package> manifest=<m> plugins/<id>/package.json=<v>`
    - `preinstalled-version-pin: <package> has <n> Dockerfile pins, expected 1`
    - `preinstalled-version-pin: <package> manifest=<m> Dockerfile=<v>`
  - 用例：真实仓库用例 `pinProblems(readRepository())` 恰为 `[]`，它是唯一读真实文件的用例。`it.each` 突变表只在一组固定的小型合成输入上运行，每行在它的拷贝上改动后断言问题数组逐项相等（见证据 ②）。这样正常升级版本时只改清单，测试文件不用改（design 决定 12）。
- 集合的取舍：只有目录条目算预装包。`plugins/` 下不在目录里的目录不会被交付；镜像里多出的目录外预装项（含 `--prefix` 安装）由 `catalog-check.mjs verify` 拒绝（`Dockerfile:194-200`），本测试不重复。
- 第三方只比安装说明符，不比 `expected=` 和补丁钉定：这两处与安装版本不一致时构建已经失败（`Dockerfile:80-85,97-102`；`patch-package.mjs:220`）；只改 `expected=` 也不改变装进镜像的版本。所以只改 `expected=` 时本测试通过（见证据 ③ 的对照）。
- PR：本块和实现在同一分支、同一 PR（父会话决定）。实测：清单 10 行，测试 167 行（读取与 `pinProblems` 71 行、合成输入与辅助 29 行、真实仓库用例 6 行、突变表 61 行），连同本块共计 `scripts/pr-diff-lines.sh origin/main HEAD` 实测 262 行，不超过 400，不需要 `diff-limit-exempt`。
- 勾选：21.1 不在实现 PR 勾选，放进阶段末的批量勾选 PR（同 28.1）。
  Sibling surfaces (21.1): Dockerfile 的 `expected=` 检查和 `patch-package.mjs` 的版本钉定（构建门禁，不改）；`catalog-check.mjs`、`platform/src/plugin-catalog/catalog.ts`（目录解析，不改）；`catalog-check-fixture.mjs:76` 的夹具版本（测试数据，不是钉定处）；`plugins/office-agents/README.md:165-171`（2.3 已写，不改）；`docs/DEPLOY.md` 的版本约束（25.1）。
  Must preserve (21.1): `Dockerfile`、`catalog.json`、`patch-package.mjs`、`catalog-check.mjs` 和 `plugins/` 下全部文件逐字不变；现有测试不改；用户镜像和平台镜像内容不变：两个新文件都不被 `COPY`；用户镜像的构建上下文 `images/dsh-user` 没有 `.dockerignore`，新文件进上下文但不进层；平台构建上下文是白名单。
  Required evidence (21.1):

- ① 红（本机，不提交）：先写测试，清单先写成 `{}`，运行 `pnpm exec vitest run --project unit images/dsh-user/preinstalled-versions.test.mjs`：命令失败，真实仓库用例恰报 8 条 `is missing from the manifest`。填上 8 项后同一命令通过。
- ② 突变表（常驻的 `it.each`，每行断言完整的问题数组）。合成输入固定为：
  - 目录 `npm-plugin`（包 `npm-plugin`）、`repo-plugin`（包 `@team/repo-plugin`），依次排列；
  - 清单 `{ "@team/repo-plugin": "1.0.0", "npm-plugin": "2.0.0" }`；`repo-plugin` 的 `package.json` 版本为 1.0.0；
  - Dockerfile 三行：基线 `RUN npm install -g pnpm@10.0.0 @other/npm-plugin@9.9.9`（同名的 scoped 词元不算 `npm-plugin` 的钉定）、`RUN npm install -g --prefix "$prefix" npm-plugin@2.0.0 \` 和续行。

  各行（消息省略前缀 `preinstalled-version-pin: `）：

  1. `repo-plugin` 的 `package.json` 版本改为 1.1.0：`@team/repo-plugin manifest="1.0.0" plugins/repo-plugin/package.json="1.1.0"`。对应 spec「改了一个预装包的版本」。
  2. Dockerfile 的 `npm-plugin@2.0.0` 改为 `@2.0.1`：`npm-plugin manifest="2.0.0" Dockerfile="2.0.1"`。
  3. 目录追加一项 `{ id: 'extra-plugin', package: '@team/extra-plugin' }`，清单不加：`@team/extra-plugin is missing from the manifest`。
  4. 清单删去 `@team/repo-plugin`：`@team/repo-plugin is missing from the manifest`。
  5. 清单的 `npm-plugin` 改为 2.0.1：`npm-plugin manifest="2.0.1" Dockerfile="2.0.0"`。
  6. 清单末尾多一个键 `other-package`：`other-package is in the manifest but not in the catalog`。
  7. 清单键反序：`manifest keys are not in ascending order`。
  8. Dockerfile 追加一行 `RUN npm install npm-plugin@2.0.0`：`npm-plugin has 2 Dockerfile pins, expected 1`。删去原有说明符：`npm-plugin has 0 Dockerfile pins, expected 1`。
  9. Dockerfile 追加注释行 `# npm-plugin@9.9.9`：`[]`，注释不算钉定。
  10. 组合：清单键反序，目录追加 `extra-plugin`，`repo-plugin` 的 `package.json` 改为 1.1.0，Dockerfile 再加一个 `npm-plugin@2.0.0`。断言恰为 4 条，按 ①②④ 的固定顺序（④ 按目录顺序，`npm-plugin` 在 `repo-plugin` 之前）：`manifest keys are not in ascending order`、`@team/extra-plugin is missing from the manifest`、`npm-plugin has 2 Dockerfile pins, expected 1`、`@team/repo-plugin manifest="1.0.0" plugins/repo-plugin/package.json="1.1.0"`。

- ③ 工作区突变：在实现提交之后、工作区干净时进行。改真实文件，每项都跑 ① 的命令并贴红输出；还原后 `git status --porcelain -- images plugins` 输出为空，证明已还原（本工作树的 `node_modules` 链接是未跟踪项，所以限定路径），再跑一次贴绿输出。
  - M1：`plugins/office-agents/package.json` 改为 0.4.0（issue 的验证）。
  - M2：`Dockerfile:71`。
  - M3：`catalog.json` 加一项。
  - M4：清单删一项。
  - M5：清单改一个值。
  - 对照 N：只把 `Dockerfile:81` 的 `expected=` 改为 0.28.1，本测试仍通过（这一处由构建门禁负责），然后还原。
  - 升级对照：`office-agents` 在 `package.json` 和清单里同时改为 0.4.0，整个测试文件通过（突变表不含真实版本），然后还原。
- ④ `pnpm check` 退出 0；`pnpm lint:tests` 报告的源文件数与 main 相同；`openspec validate stage-3-agents-offline-capacity --strict` 退出 0。
- ⑤ 车道：`images/` 不是 docs-only（`scripts/docs-only-diff.sh:51`）。受信父会话从 HEAD 恰为冻结 head、工作区干净的检出运行 `pnpm lane:vps <label> <sha> <branch>`，再 `pnpm lane:vps:post <pr> <label>`（`scripts/README.md:88-89`），要求通过。车道只证明镜像照旧构建并通过现有用例，不新增 Docker 用例。
- ⑥ PR 描述：
  - 写明触及关键路径、人工白盒审查推迟到 Epic #780、目前未通过；
  - 贴 `scripts/pr-diff-lines.sh origin/main HEAD` 的实测值；
  - `## Runtime evidence` 写出 ①–⑤ 的命令、退出码和相关输出；
  - 写明没有测试的部分：Dockerfile 的 `expected=` 和补丁钉定（由构建门禁负责）；清单不进任何镜像，没有运行时效果。

Non-goals (21.1): 改任何包的版本；改 Dockerfile、`catalog.json`、`patch-package.mjs`、`catalog-check.mjs`；把版本加进 `catalog.json`；把清单 `COPY` 进镜像或让平台读取它；比对工具链和 DSH 基线（pnpm、`@deepseek-ai/dsh`）、Python 包或 apt 包；新增非测试模块或导出；README 和部署文档（2.3、25.1）；`pnpm lint:pr` 式的逐提交版本门禁。
Review focus (21.1): 集合是否双向比较（目录多出的包、清单多出的键都失败）；仓库插件是否只取 `package.json`、第三方是否要求恰好一处说明符；`pkg@` 前缀匹配会不会把另一个包的说明符算进来（例如 `@deepseek-ai/dsh@…` 的词元不以 `dsh@` 开头）；注释行是否被排除；突变表是否覆盖每条失败消息，并逐项断言完整数组而不只断言「非空」；没有新的非测试 `.mjs` 或辅助模块；清单的键序和值是否与来源逐字一致。

## 22. 同步审计事件与 HTTP 投影（`platform/src/audit/`、`platform/src/admin/`）

依赖：第 19 组。与第 15 组改同一个投影文件，按合入先后 rebase，不互为前提；第 15 组因 11.1(b) 暂停时本组照常进行。

- [ ] 22.1 审计写入函数接受 `instance.profile-synced` 及其封闭细节，`instance.start-failed` 接受 `profile-unrecognized`；`platform/src/admin/audit-events.ts` 的细节投影与 schema、`platform/src/admin/routes.ts` 的 `lastErrorCode` 枚举加入 `profile-unrecognized` 和同步细节；`pnpm contract:write`；验证：audit-log 规格对应场景的单元和真实 TCP 集成用例，`pnpm contract:check` 通过

Suggested fixture level: expanded - 扩大封闭审计事件、HTTP 细节和实例列表的公开枚举
Minimal mergeable slice: atomic - 写入、投影和枚举同一 PR，否则查询遇到新细节会安全 500

Fixture (22.1, #818): fixture level expanded（扩大封闭审计事件、HTTP 细节和实例列表的公开枚举）。

Risk packs: selected - 封闭写入边界（未知事件、非法细节不落行、不回显输入）；公开 HTTP 契约（`schemas/openapi.json` 的两个枚举和 details 的两个新字段）；存量数据的读取（目录变化后旧的 `package` 仍可读；非法存量细节安全 500）；下游调用方（23.1 写入事件和失败码并让 `lastErrorCode()` 认识新码、24.1 显示；实例页和审计页今天遇到未知失败码会整页失败，所以 23.1 不得先于 24.1 里接受 `profile-unrecognized` 的那部分合入，已记在 #819 和 #822，后来拆成 #1000）。not selected - 关键路径（本任务不改 `platform/src/orchestrator/`，见「边界」）；数据库迁移（不改表）；写入方（23.1 才写 `instance.profile-synced` 和 `profile-unrecognized` 行）；页面显示（24.1）；`account.deleted`（35.1）；真实模型。

- 事实（只读核对）：
  - 写入：`platform/src/audit/record.ts` 的 `EVENT_DETAIL_FIELDS` 是封闭事件表，每个事件列出允许的细节字段（`DetailField`：名字、是否必填、校验函数、缺失时的错误）；`projectDetails` 只拷贝校验过的字符串。带细节的事件现有三个：`instance.stopped`（`reason` 必填）、`instance.start-failed`（`code` 可选）、`instance.agent-default-cleared`（`agent` 必填，按当前 Agent 清单校验）。`PROFILE_INCOMPATIBLE` 是唯一的失败码，`validateFailureCode` 只接受它。`record.ts` 已经导入 `plugin-catalog`，所以按插件目录校验不新增依赖边。
  - 查询：`platform/src/admin/audit-events.ts` 的回应 schema 里 `details` 是一个 `additionalProperties: false` 的对象（`reason`、`code`、`agent`）；`projectDetails` 按存量 JSON 里出现的字段逐个校验，`agent` 只查形状（`KEBAB_ID`），因为镜像升级后旧标识仍要可读；校验抛错由路由的错误处理器变成安全 500（`STORAGE_FAILURE`，不回显）。
  - 实例列表：`platform/src/admin/routes.ts` 的 `lastErrorCode` schema 是 `enum: [PROFILE_INCOMPATIBLE, null]`，值由 `platform/src/orchestrator/start-failure.ts` 的 `lastErrorCode(lastError)` 算出（只有 error 行才算），它今天只认 `profile-incompatible`，本任务不改它。
  - 规格：`specs/audit-log/spec.md`「封闭事件写入边界」及场景「启动失败只保留可选的封闭失败码」「预装包同步只保留包标识和结果」，「管理员审计HTTP查询边界」及场景「预装包同步细节经HTTP如实返回」；`specs/admin-console/spec.md` 的实例列表要求（`lastErrorCode` 在最近错误首行为 `profile-incompatible` 或 `profile-unrecognized` 时为该码）；`package` 是插件目录里的标识出自 `specs/audit-log/spec.md`「封闭事件写入边界」；design 决定 11 给出 `outcome` 的两个值 `replaced`、`skipped`。
  - 标识：`images/dsh-user/catalog.json` 的每一项有 `id`（如 `office-agents`）和 `package`（npm 包名，如 `@dsh-team/office-agents`）；`images/dsh-user/preinstalled-versions.json` 按 npm 包名列出八个预装包，每一个都在目录里有一项，所以 23.1 总能把包名换成目录标识再写审计。
  - 先例：`instance.agent-default-cleared`（#807，`ffa140d6`）在同样几处落地：`record.ts`、`record.test.ts`、`audit-events.ts` 及其测试、`platform/test/admin-audit-events.integration.test.ts`、`schemas/openapi.json`。
- 写入（`platform/src/audit/record.ts`；`index.ts` 只导出本 PR 里模块外确实用到的名字：`PROFILE_UNRECOGNIZED`、`validateSyncOutcome`，类型只在有模块外使用者时导出，否则 `pnpm dead-code` 会失败）：
  - 新常量 `PROFILE_UNRECOGNIZED = 'profile-unrecognized'`，与 `PROFILE_INCOMPATIBLE` 并列；这是该字面量在代码里唯一的定义处。`validateFailureCode` 接受这两个码，断言类型为两者的联合；其他字符串、`null`、对象、数组照旧抛 `Invalid audit details field "code"`。`PROFILE_INCOMPATIBLE` 的注释不再说「唯一」。
  - 新事件 `instance.profile-synced`，两个必填字段：
    - `package`：字符串，且等于 `readPluginCatalog().entries` 里某一项的 `id`（目录标识，如 `office-agents`，不是 npm 包名）。
    - `outcome`：`replaced` 或 `skipped`。导出 `validateSyncOutcome`（断言类型 `ProfileSyncOutcome`），供查询侧复用，写法照 `validateStopReason`。
    - 缺字段或值不合法时抛固定消息（`Invalid audit details field "package"`、`Invalid audit details field "outcome"`），不回显输入，不落行；多余字段不读、不存。
  - `instance.start-failed` 的 `code` 仍是可选；`instance.stopped`、`instance.agent-default-cleared` 的校验不变。本任务不加 `account.deleted`（35.1）。
- 查询（`platform/src/admin/audit-events.ts`）：
  - schema：`code` 的枚举为两个失败码；新增 `package: { type: 'string' }` 和 `outcome: { type: 'string', enum: ['replaced', 'skipped'] }`。
  - 投影：存量细节里出现 `package` 或 `outcome` 任一个时，两个都必须合法，否则抛错（安全 500）：`package` 只查形状（字符串且匹配 `KEBAB_ID`，目录以后删掉某个包时旧记录仍可读，与 `agent` 同理），`outcome` 用 `validateSyncOutcome`。两个都合法时回应里恰有这两个字段。`code` 沿用 `validateFailureCode`，投影结果里 `code` 的类型随之扩成两个码的联合。投影保持与事件类型无关（按存量 JSON 里出现的字段走，与 `reason`、`code`、`agent` 的现有做法一致）：一行同时有 `code` 和合法的一对 `package`、`outcome` 时三个字段都返回；细节为 `{}` 的行返回 `{}`。
- 实例列表：`platform/src/admin/routes.ts` 的 `lastErrorCode` schema 枚举为 `[PROFILE_INCOMPATIBLE, PROFILE_UNRECOGNIZED, null]`。只改 schema；算出这个值的 `lastErrorCode()` 在 `platform/src/orchestrator/start-failure.ts`，由 23.1 连同 `profile-unrecognized` 的错误全文和写入函数一起改，并在 23.1 本来就要改的 `platform/test/admin-instance-config-reset.integration.test.ts`（`:155` 已有 `profile-incompatible` 的同类断言）里断言实例列表对新码返回 `lastErrorCode`（已记在 #819）。在 23.1 合入之前没有任何代码写出新码，所以这段时间里枚举多出的值不会出现，行为不变。
- 契约：`pnpm contract:write` 重新生成 `schemas/openapi.json`，差异只有三处：`lastErrorCode` 枚举、审计 `details.code` 枚举、`details` 的 `package` 和 `outcome`。不手改这个文件。
- 单元测试（先红后绿；扩展现有用例，不另起一套）：
  - `platform/src/audit/record.test.ts`：
    - `CLOSED_EVENT_TYPES` 加 `instance.profile-synced`，`REQUIRED_DETAILS` 给它合法细节，「每种事件保留元数据」的参数化用例随之覆盖。
    - 失败码：`profile-unrecognized` 混入额外字段后只存 `{"code":"profile-unrecognized"}`；原有的拒绝用例（其他字符串、`null`、数字、对象、数组、`toJSON`）不变。
    - 同步细节：`{package:'office-agents', outcome:'replaced'}` 和 `{package:'dsh-better-sidebar', outcome:'skipped'}` 各一例（后者的目录标识与 npm 包名相同，两例合起来证明比对的是目录 `id` 而不是写死的一个值），混入 `password` 等额外字段，持久化 JSON 恰为这两个字段。
    - 同步细节的拒绝（参数化，照 `instance.agent-default-cleared` 的写法，每例用 `toBe` 断言确切的错误消息、行数不变、错误不含输入哨兵；不带细节和空对象两例按字段表顺序报 `package`）：不带细节；空对象；缺 `package`；缺 `outcome`；`package` 是继承属性；`package` 为形状合法但不在目录里的 `retired-plugin`（与查询侧接受的同一个值，证明写入查目录、读取只查形状）、npm 包名（`@dsh-team/office-agents`）、`null`、数字、数组、带 `toJSON` 的对象；`outcome` 为其他字符串、`null`、数组。
  - `platform/src/admin/audit-events.test.ts`：
    - `DETAILS_CASES`（类型注解加 `package`、`outcome`）加：`{"code":"profile-unrecognized",…}`；`{"package":"office-agents","outcome":"replaced",…}`；目录外但形状合法的 `{"package":"retired-plugin","outcome":"skipped"}`（证明只查形状）。
    - 安全失败的用例加：只有 `package`；只有 `outcome`；`outcome` 非法；`package` 形状不合法（含空格的哨兵串）；`package` 为 `null`。
    - 「经 HTTP 返回写入的启动失败细节」用例加上经 `recordAuditEvent` 写入的 `profile-unrecognized`。
  - `platform/src/admin/routes.test.ts`：现有 `lastErrorCode` 用例不变；若该文件有对回应 schema 枚举的断言，随枚举更新。不加「首行为 `profile-unrecognized` 时返回该码」的用例（那是 23.1 的行为），也不加把它钉成 `null` 的用例。
- 真实 TCP 集成用例（`platform/test/admin-audit-events.integration.test.ts`，照 `:177` 个人默认清除用例的写法）：
  - 经 `recordAuditEvent` 写入一条 `replaced`、一条 `skipped`（对象为员工，操作者为空），再用原始 SQL 插入一条目录外标识的历史行；管理员按 `eventType=instance.profile-synced` 查询，逐项 `toEqual` 断言 details 恰为 `{package, outcome}`。
  - 逐个把存量细节改成非法值（缺一个字段、`outcome` 非法、`package` 形状非法），每个都得到安全 500，回应和日志里没有哨兵串，审计行不变。
  - 同一文件里再加一条：经 `recordAuditEvent` 写入的 `instance.start-failed` `{code:'profile-unrecognized'}` 经 TCP 返回同样的 details（规格「启动失败码经HTTP如实返回」目前只有 inject 用例）。
  - 在该文件已有的读 `schemas/openapi.json` 的用例旁断言契约：审计 `details.properties.code.enum` 恰为 `['profile-incompatible','profile-unrecognized']`，`details.properties.outcome.enum` 恰为 `['replaced','skipped']`，`details.properties.package` 为 `{type:'string'}`，实例列表 `lastErrorCode.enum` 恰为 `['profile-incompatible','profile-unrecognized',null]`。回应序列化不检查枚举，漏改 schema 的实现只有这条能抓住。
- 必须保持：已有事件的写入和查询结果不变；`profile-incompatible` 的所有行为不变；`audit_events` 表不变；写接口不新增。`platform/web/` 不改：实例页今天只认 `null` 和 `profile-incompatible`（`instance-page.tsx:109-110`），它认识新码属于 24.1。
- 文档：无 README 改动。`platform/src/admin/README.md` 不列失败码和审计细节字段；唯一提到失败码的 `platform/src/orchestrator/README.md` 在 23.1 之前仍然准确，由 23.1 和 25.1 更新。
- 证据：`pnpm check` 退出 0（含 `contract:check`）；`pnpm lint:pr origin/main HEAD` 退出 0；新用例先红的输出；`git diff origin/main -- schemas/openapi.json` 只有上面三处。编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`。
- 改动行数：按 `scripts/pr-diff-lines.sh` 计 400 行以内（该脚本不计 `schemas/openapi.json`，本 fixture 的行数计入）；超过时实现方报告计数，由编排方先问用户，不为凑行数删减规格要求的拒绝用例。
- 边界：与 issue 的 PR Boundary 一致，只改 `platform/src/audit/`、`platform/src/admin/`（`audit-events.ts`、`routes.ts` 及测试）、上面的集成用例和生成的 `schemas/openapi.json`。不改 `platform/src/orchestrator/`、`platform/web/`、`images/`。

Review focus (22.1): `profile-unrecognized` 只定义一次并被各处引用；`instance.profile-synced` 的两个字段都必填、写入按当前目录校验（形状合法的目录外标识被拒）、读取只查形状；两处 schema 枚举确实扩大并被契约断言钉住；存量细节里只有一半字段时安全 500；任何拒绝都不落行、不回显输入；`platform/src/orchestrator/` 没有改动，`lastErrorCode` 只扩了 schema 枚举；`schemas/openapi.json` 的差异恰为三处且由生成器产生；没有顺手加入 `account.deleted` 或页面改动。

## 23. 同步助手与启动接线（`platform/src/orchestrator/`，关键路径）

依赖：第 7、8、10 组（十个预设）、第 20–22 组，以及第 24 组里先于本组的页面部分（#1000）：实例页和审计页必须先接受 `profile-unrecognized`，本组才能写出这个码。

- [ ] 23.1 在 `managed-composition` 家目录助手里读组合之前计算每个预装包的封闭结果，按 20.1 的决定替换：替换前在 SQLite 写入待完成记录，替换完成后更新放下记录并清除待完成；形状无法识别或重试仍失败时以 `profile-unrecognized` 失败并按 `profile-incompatible` 的同一事务写行和审计；「重置配置」成功后删除该用户的全部同步记录（`profile-restore.ts` 调 19.1 的删除函数）；验证：`start-profile-incompatible.test.ts` 同级的单元测试覆盖失败码路径，`instance-config-reset` 集成用例断言记录被删、其他表不变
- [ ] 23.2 Docker 用例「老卷升级」：测试夹具 `platform/test/fixtures/office-agents-stage2.tar` 由 `git archive 985c0476 plugins/office-agents` 生成并提交（测试核对其 sha256，生成命令写进 `platform/test/README.md`；车道的 `git archive` 树里没有历史，不能在运行时取旧版本）；夹具用当前镜像初始化员工卷后，以测试自有的一次性容器把卷中 `@dsh-team/office-agents` 换成该归档的内容（版本同为 0.3.0），并清空该用户的同步记录；启动后自动得到十个预设，文件、Session、自装 bundle、插件开关不变，审计一条 `replaced`；记录同步阶段耗时作为证据；验证：giap-vps `pnpm test:docker <用例>`
- [ ] 23.3 Docker 用例「跳过」：员工改过的包被跳过且只审计一次；无记录且 `dsh-better-sidebar` 版本与种子不同的卷不被替换、`placed_sha256` 为空、下次启动不再审计；有记录而员工已卸载该包时跳过；验证：giap-vps `pnpm test:docker <用例>`
- [ ] 23.4 Docker 用例「失败」：符号链接包目录得到 `profile-unrecognized` 且链接目标未被读取；替换中途失败时不创建容器、记录为待完成，下次启动重新替换成功；验证：giap-vps `pnpm test:docker <用例>`

Suggested fixture level: expanded - 关键路径，启动前改写员工卷内容并新增失败码
Minimal mergeable slice: 23.1–23.2 同一 PR（替换、失败码和老卷证据必须同时落地，只接线不带失败码会让无法识别的 profile 被静默替换）；23.3、23.4 各自独立

Fixture (23.1–23.2, #819): fixture level expanded（关键路径；启动前改写员工卷内容并新增失败码）。

Risk packs: selected - 关键路径（`platform/src/orchestrator/`，PR 描述写明，人工逐行白盒审查）；员工卷写入（助手在家目录卷里删除并复制包目录，不得碰其他内容，不得跟随符号链接）；中途失败的一致性（待完成记录、放下记录与卷内容的先后）；启动时延（每次启动的助手容器数和 60 秒上限）；封闭结果（助手不回报文件内容或路径）；审计与失败码；账号在启动途中变化；现有启动测试和 Docker 用例；二进制测试夹具。not selected - 数据库迁移（表由 19.1 交付）；判定规则本身（20.1 已交付，本任务不改 `profile-sync-decision.ts` 的规则）；页面（由 #1000 的 PR #1001 交付；本 PR 只能在 #1001 合入 main 之后合入，编排方合并前核对实例页的 `validError` 已接受 `profile-unrecognized`）；跳过与失败的 Docker 用例（23.3、23.4）；真实模型。

- 事实（只读核对）：
  - 助手：`runHomeHelper`（`platform/src/orchestrator/home-helper.ts`）每次调用创建一个一次性容器（`dsh-team-compose-<userId>-<invocation>`，当前镜像，用户 1001，`network=none`，只挂家目录卷到 `/data/home`），跑一段 `node --input-type=module -e <脚本>`，退出码为 0 时把 stdout 整体交回（stdout 与 stderr 合计上限 1 MiB），非 0 时抛 `Home helper failed` 且不交回 stdout；无论成败都删除容器。助手够不到 SQLite，没有 stdin。
  - 组合：`start.ts` 的 `composition()` 在 `managed composition` 阶段调一次 `runHomeHelper`，脚本由 `platform/src/managed-config/read.ts` 的 `readManagedComposition(execute, …)` 生成并解析；`{"profileIncompatible":true}` 变成 `ProfileIncompatibleError`，`composition()` 据此调 `recordProfileIncompatible`。组合脚本在输出前可能清除员工的个人默认（有写入），所以一次启动里它只能成功运行一次。
  - `start.ts` 按 ESLint 的口径离 800 行上限只剩几行，`startUserContainer` 也贴着 200 行的函数上限。
  - 失败码：`platform/src/orchestrator/start-failure.ts` 的 `recordProfileIncompatible` 在一个事务里核对账号仍是同一个活跃账号（`sameActiveEmail`）、写 error 行、写 `instance.start-failed` `{code}`；`lastErrorCode()` 只认 `profile-incompatible`。22.1 已让审计和实例列表的 schema 接受 `profile-unrecognized`（常量 `PROFILE_UNRECOGNIZED` 由 `platform/src/audit` 导出）。
  - 存储（19.1）：`readProfilePackages`、`writeProfilePackage`（整行写入，拒绝三列全空，不自带事务）、`deleteProfilePackages`；`package` 列存目录标识。判定（20.1）：`decideProfileSync({record, seed, copy})` 返回 `need-copy`、`keep`、`skip`、`replace`，非空的 `record` 就是要写的整行。
  - 种子：镜像里 `/opt/dsh-team/profile-seed/web/node_modules/<npm 包名>/`，root 所有、只读，只含目录和常规文件；员工副本在 `/data/home/profiles/web/node_modules/<npm 包名>/`。镜像里没有逐包摘要。空的家目录卷第一次被挂载时由 Docker 从镜像的 `/data/home` 复制出来，内容与种子相同。
  - 目录：`images/dsh-user/catalog.json` 八项，每项有 `id` 和 `package`（npm 包名）；启动输入里已有 `input.pluginCatalog`。审计写入按当前目录的 `id` 校验 `package`。
  - 重置：`profile-restore.ts` 的 `RESTORE_PROFILES` 先删后拷，再把目标恢复为 uid 1001 可写；成功后只有一条 `UPDATE instances` 把 error 行改回 stopped，没有事务。
- 助手的几次运行（与 design 决定 11 原文「不另起容器」不同，本提交同时改写该句；原因：规格要求替换前先提交待完成记录，而助手是一次性的）：
  - **测量**：每次启动的第一次助手运行。脚本先测量并在 stdout 第一行输出测量结果；平台随脚本传入每个包「已知已同步的摘要」：用判定函数推出（以该包的 `placed_sha256` 当作种子摘要、副本不存在去调用 `decideProfileSync`，结果为 `keep` 且不带记录时传 `placed_sha256`，否则传空），不在编排里另写一遍规则。只有当每个包的副本形状可识别、种子摘要等于传入的摘要时，脚本才在同一个容器里接着运行组合脚本，组合输出从第二行起；否则输出测量行后以 0 退出。这个「是否已同步」的判断只决定要不要顺带读组合，不是判定规则：平台仍对每个包调用 `decideProfileSync`。带着组合输出回来而平台的决定里有 `need-copy` 或 `replace` 时，按助手输出非法处理（启动失败，不使用这份组合；这只在实现有缺陷时出现，此时组合脚本已清除的个人默认不会被审计）。
  - 机制：组合脚本的文本仍由 `readManagedComposition(execute, …)` 生成和解析；编排传入的 `execute` 在脚本前接上测量脚本，取回 stdout 后把第一行留给自己、其余交回。`readManagedComposition` 会把 `execute` 的任何拒绝换成 `Invalid managed composition`，所以测量结果经闭包取回，编排自己区分「未同步、没有组合输出」和真正的失败。
  - **副本摘要**：只在有包的决定为 `need-copy` 时运行，只算被点名的包。
  - **替换**：只在有包的决定为 `replace` 时运行一次，按清单逐包替换；任一包失败则以非 0 退出。
  - **组合**：测量没有顺带读组合时，同步完成后按现有方式单独运行一次。
  - 结果：已同步的卷每次启动仍只有一个助手容器；新卷的第一次启动三个（测量、副本摘要、组合）；升级后的第一次启动四个；带待完成记录的重试三个（测量、替换、组合）；有记录、种子已变而员工副本还在的自管包每次启动三个（20.1 已定：跳过去重只省审计和写入，不省判定）；只有「无记录、版本不同」或「副本不存在」的跳过时每次两个。
  - 阶段名：第一次助手运行（测量，可能顺带组合）和单独的组合运行都是 `managed composition`，现有断言不变；副本摘要、判定与写入、替换是 `profile sync`。
- 测量脚本的规则（新文件，脚本文本与输出解析放在一起，见「模块」）：
  - 一律用 `lstat`，不跟随符号链接。从 `/data/home` 往下到包目录的每一级（`profiles`、`profiles/web`、`node_modules`、作用域目录、包目录）逐级检查。
  - `profiles` 或 `profiles/web` 不存在或不是真实目录：整个 profile 无法识别。
  - 某个包：`node_modules` 或作用域目录或包目录不存在 → 副本不存在；其中一级存在但不是真实目录 → 该包无法识别；包目录里的 `package.json` 不是常规文件，或内容不能解析成 JSON 对象 → 该包无法识别；否则回报版本：`version` 是不超过 64 个字符的可打印 ASCII 字符串时回报它，否则回报「无版本」。员工副本一侧的任何读取错误（权限、无法解码的文件名等）都回报为该包无法识别，脚本仍以 0 退出。
  - 种子一侧：每个包的种子目录必须是目录、`package.json` 可解析且 `version` 是不超过 64 个字符的非空可打印 ASCII 字符串，种子一侧的任何读取错误或不满足都使脚本以非 0 退出（镜像缺陷，不是员工 profile 的问题）。
  - 包摘要（种子和员工副本用同一个函数，按字节定义）：用 `readdirSync(dir, { encoding: 'buffer' })` 遍历包目录下的所有条目（不含包目录本身），每条一行 `<相对路径字节的十六进制> <类型> <载荷>\n`，相对路径各级之间是一个 `/` 字节；类型和载荷为：目录 `d` 和空串，常规文件 `f` 和文件字节的 sha256 十六进制，符号链接 `l` 和 `readlink` 目标字节的十六进制（不跟随），其他 `o` 和空串；所有行按相对路径字节的 `Buffer.compare` 顺序排序后拼接，取 sha256 的小写十六进制。不计权限位、属主和时间（新卷由 Docker 复制出来的副本、刚重置的副本都与种子摘要相等）。
  - 输出只有封闭结果：profile 是否可识别；每个包的 npm 包名、种子摘要、种子版本、副本状态（不存在、无法识别、或版本）。不输出路径、文件名或文件内容；全部是 ASCII。
- 副本摘要脚本：对点名的包重新做同样的逐级检查，输出每个包的摘要；检查不满足或员工副本一侧读取出错时回报该包无法识别（以 0 退出），平台按失败表第一行处理，仍在任何替换之前。
- 替换脚本：对清单里每个包，先确认从 `/data/home` 到包目录父级的每一级是真实目录（`node_modules` 和作用域目录缺失时创建出来；任一级存在但不是真实目录时以非 0 退出，不跟随），再删除目标、从种子复制、恢复为 uid 1001 可写。删除之前先让目标可删：从目标开始用 `lstat` 逐级遍历，只对判定为真实目录的条目先 `chmod` 加上属主的读写执行权限再读它的子项，不跟随符号链接，然后才 `rmSync`（`rmSync` 本身也不跟随链接）。原因：种子是只读的，复制会把只读权限带过来，之后才恢复可写；替换在这之间被打断会留下只读目录，uid 1001 删不掉里面的条目，重试和「重置配置」都会失败。「先让目标可删、删除、复制、恢复可写」与 `RESTORE_PROFILES` 用同一段脚本文本，仓库里只有一份实现；`RESTORE_PROFILES` 因此也能删掉只读目录，这是本 PR 对重置脚本唯一的改动（重置另外删除同步记录，见「重置配置」一条）。只动清单里的包目录。
- 平台对助手输出的校验：键集合、包集合和顺序与请求一致，摘要匹配 `^[0-9a-f]{64}$`，版本是受限字符串；不满足时启动失败（阶段 `profile sync`），不算「无法识别」。
- 启动里的顺序（新阶段名 `profile sync`，在 `owned volumes` 之后；组合仍是 `managed composition`；都在创建网络之前）：
  1. 读该用户的同步记录，跑测量。
  2. profile 无法识别，或某个包无法识别：按失败表记 `profile-unrecognized`，不做任何替换和记录写入。有待完成记录的包只免去 `package.json` 的检查（含缺失、不是常规文件、读取出错、不能解析；上次替换中途失败只会留下不完整的真实目录或什么都不留），直接重新替换；它的任一级路径存在但不是真实目录（含符号链接）时仍是无法识别，平台不自动修复。
  3. 对每个包调用 `decideProfileSync`：副本不存在传 `copy: null`；「无版本」传一个不可能等于种子版本的值（空串）；有 `need-copy` 时跑副本摘要后再决定一次。包的先后按目录顺序。记录里不属于当前目录的包被忽略，不删除。
  4. 写入 `keep` 和 `skip` 带回的非空记录；`skip` 带回非空记录时同一事务写一条 `instance.profile-synced` `{package: <目录标识>, outcome: 'skipped'}`。
  5. 有 `replace` 时：一个事务写入所有待替换包的 `pending` 记录并提交，然后跑替换；成功后一个事务写入这些包的 `placed` 记录并各写一条 `{package, outcome: 'replaced'}`。
  6. 读组合（第 1 步已带回则直接用）。`profile-incompatible` 的处理不变。
  - 每个写记录或审计的事务都先用 `sameActiveEmail` 核对账号，不一致时不写并让启动失败。审计的对象为该员工（`targetEmail`、`target`），没有操作者。npm 包名与目录标识的对应取自 `input.pluginCatalog`。
- 失败表：

  | 情况                                                                                                                                                         | 结果                                                                                                    |
  | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
  | profile 无法识别，或某个包无法识别（测量或副本摘要回报）                                                                                                     | error 行，最近错误为 `profile-unrecognized` 加固定说明，同事务 `instance.start-failed` `{code}`；不替换 |
  | 替换容器已经启动（该助手的 `POST /containers/<id>/start` 成功返回），且等待报告非 0 退出，或 60 秒启动期限（不是调用方取消）在此之后到期；清单里没有重试的包 | 启动失败（`Container startup failed during profile sync`）；`pending` 保留，`placed` 不更新，不写失败码 |
  | 同上，清单里有 `retry` 为真的包                                                                                                                              | 同上，另按第一行记 `profile-unrecognized`                                                               |
  | 替换容器启动之前出错；或启动之后由调用方取消；或退出码为 0 之后读日志、输出超限或清理出错                                                                    | 启动失败（阶段 `profile sync`）；`pending` 保留，不写失败码，即使清单里有重试的包                       |
  | 测量运行失败或测量行非法                                                                                                                                     | 启动失败（阶段 `managed composition`），不写记录和失败码                                                |
  | 副本摘要运行失败或输出非法                                                                                                                                   | 启动失败（阶段 `profile sync`），不写记录和失败码                                                       |
  | 账号在途中变化                                                                                                                                               | 启动失败，不写                                                                                          |

  抛出的启动错误不包含失败码字符串（与 `profile-incompatible` 相同）。

- 失败码写入：把 `recordProfileIncompatible` 就地改成按失败码写入的同一个函数（不新增第二个写入函数），两个码各有固定的最近错误全文；`profile-unrecognized` 的全文为失败码一行加一行固定英文说明，不取自 profile。`lastErrorCode()` 在首行等于两个码之一时返回该码。
- 重置配置：`restoreUserProfiles` 成功后在同一个事务里删除该用户的全部同步记录（含待完成）并执行原有的状态更新；实例已是 stopped 时同样删除。助手失败或核对失败时记录不动。
- 模块：编排放进 `platform/src/orchestrator/` 的新文件（各带同目录测试）；`start.ts` 不超过行数上限，为此可以把 `composition()` 移进新文件，`start.ts` 只留调用；`profile-sync-decision.ts` 的规则不改。脚本文本不放进 `platform/src/managed-config/`。
- 单元测试（先红后绿）：
  - 脚本：像 `platform/src/managed-config/read.test.ts` 那样在本机用 `node` 真正运行脚本，对着临时目录里的种子和员工树（脚本里的三个根路径可由测试替换，生产值不变）。覆盖：摘要对同一棵树稳定、对内容、路径、类型的变化敏感、对权限位不敏感，并与测试里独立写出的期望值相等；副本不存在；每一级为符号链接或常规文件时的结果，且链接目标不被读取或修改（目标里放一个哨兵文件，前后比对）；`package.json` 缺失、是符号链接、不是 JSON、不是对象；无版本、超长版本、非 ASCII 版本；种子缺陷以非 0 退出；已同步时接着跑后续脚本、未同步时不跑；替换后目标与种子摘要相等且可写，清单外的包、`package.json`、`cordis.yml`、其他 `node_modules` 条目不变；替换目标本身是符号链接时只删链接；目标里留有只读目录和只读文件（模拟复制完成后、恢复可写之前被打断）时重试替换成功；员工把包内某个目录设为 000 时替换和重置的脚本都成功，清单外的内容不变；`node_modules` 或作用域目录是符号链接时替换脚本和副本摘要脚本都不跟随（哨兵文件前后不变）；员工副本里有不可读的文件或目录、无法解码的文件名时回报无法识别而不是失败；替换中途失败以非 0 退出。输出里没有哨兵路径和内容。
  - 拼接：用一个只捕获脚本文本的 `execute` 取得 `readManagedComposition` 真实生成的组合脚本，前面接上测量脚本，在本机运行：已同步时进程走到组合脚本（stderr 为 `Invalid managed composition`，不是 SyntaxError）；未同步时 stdout 恰为测量行、退出码为 0。这条用例防止两段脚本的顶层名字冲突。
  - 编排（假 Docker 守护进程）：按规格场景逐条覆盖，核对助手运行次数和顺序、记录行、审计行：升级后的替换；已同步不动；员工改过的包跳过且第二次启动不再审计；无记录且版本不同；有记录而员工已卸载；同一次启动一条 `replaced` 加一条 `skipped`；新卷第一次启动写八条 `placed`、没有审计。`pending` 在替换运行开始之前已提交（在替换容器的请求到达时读库断言）；替换失败时 `pending` 保留、`placed` 不变、没有网络和员工容器请求；带 `pending` 的启动重新替换成功；带 `pending` 的启动替换再失败得到 `profile-unrecognized` 的行和审计；替换容器启动之前出错、启动之后调用方取消、退出码为 0 之后清理未确认，这三种情况即使有重试的包也不写失败码；启动期限在替换容器启动之后到期且有重试的包时写失败码；无法识别的各个来源（profile、测量回报的包、副本摘要回报的包）；同一次启动里一个包无法识别、另一个需要替换时没有任何替换请求；有 `pending` 的包缺 `package.json` 时被替换；有 `pending` 的包目录是符号链接时得到 `profile-unrecognized`；账号变化分别发生在写 `keep`/`skip`、提交 `pending`、写 `placed`、写失败码之前时各一例，都不写；输出非法的每一类；组合被顺带读回时只有一个助手容器；带回组合却需要替换时失败。错误消息不含失败码。
  - `start-failure.test.ts`：按失败码写入的两种全文；`lastErrorCode` 表加新码的行（带后续行和不带各一、近似串为 null）。`profile-restore.test.ts`：重置删除该用户的全部记录（数据里有一行只有 `pending` 的记录）、不动其他用户的记录和其他表；失败时不删。
  - 现有启动测试：假守护进程今天对每个助手回放同一个字符串，不够用。改为按脚本种类分别回答：测量回答回显请求里传入的摘要（为空时用一个固定摘要），副本摘要回答同一个固定摘要，组合回答沿用 `setComposition`；夹具为默认的启动用户预先写入与固定摘要一致的 `placed` 记录，使它的启动仍是一个助手容器。目标是不改现有用例的断言；没有记录的其他用户第一次启动会多两个助手并写入 `placed` 记录，受影响的断言逐条列在报告里并说明原因，不得为此放宽断言。
- 集成测试（`platform/test/admin-instance-config-reset.integration.test.ts`）：重置后该用户的同步记录被删、其他表不变；实例列表对最近错误为 `profile-unrecognized` 的 error 行返回 `lastErrorCode: 'profile-unrecognized'`。
- Docker 用例「老卷升级」（23.2，新文件 `platform/test/profile-sync-upgrade.docker.test.ts`，真实编排器和真实镜像）：
  - 夹具 `platform/test/fixtures/office-agents-stage2.tar` 由 `git archive 985c0476 plugins/office-agents` 生成并提交；测试先核对它的 sha256，不符即失败；生成命令和摘要写进 `platform/test/README.md`。
  - 新用户用当前镜像第一次启动：就绪后八个包各有一条 `placed` 记录、没有 `pending` 和 `skipped`、没有 `instance.profile-synced` 审计。
  - 留下证据对象：工作卷里的标记文件、一个 Session、`node_modules` 下一个不属于目录的包目录（员工自装 bundle 的替身）、profile 的 `package.json` 和 `cordis.yml` 的字节。停止实例。
  - 测试自有的一次性容器把卷里 `@dsh-team/office-agents` 换成归档内容（去掉 `plugins/office-agents/` 前缀，版本仍为 0.3.0；归档是仓库目录的 8 个文件，比阶段 2 镜像实际交付的多，对「同版本、不同内容」没有影响），并删除该用户的同步记录。
  - 再次启动：就绪；审计恰有一条该用户的 `instance.profile-synced` `{package: 'office-agents', outcome: 'replaced'}`，没有 `skipped`（恰有一条 `replaced` 同时说明 DSH 运行没有改动其他七个包）；卷里该包与种子逐文件相同，用测试自己的比对方法（如 `profile-seed-fixture` 的树比对），不用生产脚本验证自己；预设列表里有十个办公 Agent；标记文件、Session、替身包目录、`node_modules` 里除该包外的条目、profile 的 `package.json` 和 `cordis.yml` 与替换前相同（DSH 自己在启动时改写的文件须有证据说明，不得笼统排除）。
  - 记录同步耗时：从第一个 `dsh-team-compose-` 容器创建到该用户网络创建的时间，写进用例的输出证据（只记录，不设紧的上限；整个启动本来就受 60 秒期限约束）。
  - 第三次启动（已同步）：不新增审计，记录不变，只创建一个 `dsh-team-compose-` 容器。
  - 现有 Docker 用例（只由编排方在 giap-vps 上运行，实现方靠阅读判断并在报告里逐个说明）：
    - `volume-upgrade.docker.test.ts`：阶段 1 的卷里 `@dsh-team/office-agents` 和 `@dsh-team/zh-locale` 与当前种子同版本、不同内容，另外六个包不存在。没有记录时同步会在读组合之前替换这两个包，用例期望的 `profile-incompatible` 很可能不再出现，而它是这个失败码唯一的真实镜像证据。编排方的决定：保留用例的前提，在第一次用当前镜像启动之前由测试为该用户写入同步记录，让这两个包走「有记录、种子不等于记录、副本不等于记录」的跳过（`placed_sha256` 用与副本和种子都不同的固定摘要），不存在的六个包按「无记录、副本不存在」跳过；用例新增断言：第一次用当前镜像启动之后该用户恰有八条 `skipped`、没有 `replaced`；其余期望不变。重置之后的启动按「无记录、版本相同」建立记录，不新增审计。没有记录的阶段 1 卷会怎样不在本任务证明，写进 PR 的「未测试」。
    - `deployment.docker.test.ts` 的 FIFO 场景：新卷第一次启动在读组合的助手之前先有测量和副本摘要两个助手，它们很快退出并被删除；捕获逻辑改为等待阻塞在 FIFO 上的那个组合助手，不能因为前面的助手已经消失而失败。
    - `agent-default-clear`、`profile-restore`：新卷第一次启动多两个助手，不新增审计；核对它们没有按助手容器个数或审计总数断言。
    - 其他经编排器启动实例、或夹具往 `node_modules` 里写东西的用例（如 permission-tiers、model-refusal 的夹具）：逐个核对同步会不会把夹具写入的内容当成员工改动或替换掉，需要时调整夹具并说明。
- 必须保持：`profile-incompatible` 的判定和写入；组合脚本和 `readManagedComposition` 的协议不变（`platform/src/managed-config/` 不改）；个人默认清除及其审计；助手的隔离设置、清理和未确认清理的拒绝；员工自装 bundle、profile 的依赖记录、插件开关、员工 patch、`storages/`、工作卷和 Session 不被同步触碰；平台不记录 profile 内容。
- 文档：`design.md` 决定 11 改写「不另起容器」一句（本提交）；`platform/test/README.md` 写夹具的生成命令；`platform/src/orchestrator/README.md` 只改因本 PR 变成错误的句子，完整说明属于 25.1。
- 证据：`pnpm check` 退出 0；`pnpm lint:pr origin/main HEAD` 退出 0；新用例先红的输出；变异体结果。编排方在 giap-vps 上跑 `pnpm lane:vps`（含新 Docker 用例）并贴出同步耗时。
- 改动行数：预计超过 400 行；tasks.md 的契约行禁止拆分 23.1–23.2，`diff-limit-exempt` 标签由用户决定，编排方在第一次推送前询问。归档夹具是二进制，`scripts/pr-diff-lines.sh` 不计。
- 边界：`platform/src/orchestrator/`（新文件、`start.ts` 的调用处、`start-failure.ts`、`profile-restore.ts`、`index.ts` 及各自测试）、`platform/test/` 的夹具与上述用例、`platform/test/README.md`、必要时 `platform/src/orchestrator/README.md`。不改 `platform/src/managed-config/`、`platform/src/audit/`、`platform/src/admin/`、`platform/src/db/`、`platform/web/`、`images/`。

Review focus (23.1–23.2): 助手脚本不跟随任何符号链接、只动清单里的包目录、员工一侧的读取错误不变成通用失败；`pending` 提交先于卷写入、`placed` 只在替换成功后写；失败表的每一行；无法识别在任何替换之前判定，带待完成记录的包只免去 `package.json` 检查；判定规则没有在助手或编排里重复；已同步的启动只有一个助手容器，且带回组合时不可能还需要替换；每个事务都核对账号；错误消息和日志不含失败码和 profile 内容；`recordProfileIncompatible` 是就地改造而不是并行实现；`start.ts` 没有超限；现有启动测试没有被削弱。

Fixture (23.3–23.4, #820、#821): fixture level expanded（真实镜像上的启动前同步；用例改写员工卷和同步记录后经真实编排器启动）。

Risk packs: selected - 真实 Docker 用例（只能由编排方在 giap-vps 上运行，实现方不能运行，每个期望值必须能从生产代码推出）；员工卷写入（夹具改写卷内容，同步不得动被跳过的包和符号链接的目标）；审计与失败码；中途失败的一致性（待完成记录与卷内容）；现有 Docker 用例（23.2 的用例因抽取共用夹具而改动，断言不得变化）；测试夹具的 root 权限。not selected - 生产代码（本 PR 不改 `platform/src/`；用例暴露出生产缺陷时停止并报告，不在本 PR 里修）；页面；数据库迁移；判定规则本身。

- 交付方式：23.3 和 23.4 在同一个 PR 里交付（编排方按用户 2026-12-22 的授权决定，原因写在 #820、#821 和 PR 描述）：两者都只加 Docker 用例，共用同一批从 23.2 用例抽出的夹具，一次车道同时验证；各自仍是独立的测试文件。
- 事实（只读核对）：
  - 23.2 的用例 `platform/test/profile-sync-upgrade.docker.test.ts` 已在 giap-vps 通过。它的辅助函数都是文件内局部的：按助手脚本种类记录创建请求的 `observedClient`、`startWindow`、`records`、`syncAudits`、`instanceRpc`、`officePresets`，以及不依赖生产摘要的目录树快照脚本 `PYTHON_TREE`。`jscpd.json` 只排除 `*.test.ts`。
  - `volumeProbe`（`platform/test/container-start-docker-fixture.ts`）以镜像默认用户 uid 1001 跑一次性容器，没有指定用户的参数。
  - `stopUserContainer` 之后实例行为 `stopped` 且 `container_id` 为空；`recordProfileFailure` 只写这种无容器的 stopped/error 行（或没有行）。
  - 判定（`profile-sync-decision.ts`）：有记录且 `placed` 等于种子时结果是「不动」，不产生跳过。要得到「有记录、种子不等于记录」，测试把该行的 `placed_sha256` 改成一个不等于种子摘要的 64 位小写十六进制值（即下文的 `OLD`），表示「平台上次放下的是另一个镜像的副本」；测试无法在一次运行里更换镜像。
  - 包的注册在 `profiles/web/package.json`：`dependencies[<npm 包名>]` 和 `dsh.profile.bundles`（`images/dsh-user/catalog-check.mjs`）。
  - 本用例中 `knowledge-base` 为 `employee` 状态（没有设置行，`platform/src/plugin-catalog/` 的默认），覆盖层不插入也不配置它（`generate.ts` 对 employee 状态跳过；`published-loopback` 下 `knowledgeBaseRows` 为空），没有任何运行时代码引用它；`dsh-better-sidebar` 则被始终插入的 `office-hints` 客户端依赖。组合只在 `dsh.profile.bundles` 列出却解析不到的 bundle 上拒绝（`read.ts` 的 `skippedBundles`），成员和目录都去掉后不会出现。这是从代码推出的结论，没有真实镜像证据：此前没有 Docker 用例在去掉预装包目录后经编排器启动过实例；车道上就绪失败时停止并报告。残余：network 模式下 `knowledgeBaseRows` 无论状态都会发出 `knowledge-base` 的配置行，本用例覆盖不到。
  - 替换脚本（`profile-sync-scripts.ts` 的 `REPLACE_TREE`）在删除之前先对目标下每个目录 `chmod`；助手以非 root 的 uid 1001 运行，exec 后没有有效能力位，对不属于自己的目录 `chmod` 得到 EPERM（模式不变也一样），脚本以 1 退出。测量脚本和副本摘要脚本只读，root 所有但 0755/0644 的条目读得到。
  - 启动前的普通失败（不带失败码）经 `failedStartup` 抛出 `Container startup failed during <阶段>`，不写实例行和审计；实现方读代码核实这一点，与此不符时停止并报告。
- 共用夹具：新文件 `platform/test/profile-sync-docker-fixture.ts`，把上述辅助函数和常量（八个目录标识、十个办公预设标识、目录树快照脚本）从 23.2 的用例**移**过去并导出，三个用例文件都从这里引入；不得留两份。可以再加一个建立场景的函数（打开数据库、建编排器、`start`/`stop`、新账号第一次启动及其前提断言）。23.2 的用例只改引入，`it` 的标题、每条断言和读回的摘要不变。每个导出都有使用方（knip）。
- `volumeProbe` 增加一个可选的末位参数，指定一次性容器的用户（`--user`）；不传时行为不变。只有场景 E 用 `0`。
- 每个场景的共同开头（下称「新卷」）：一个 `it`、一次 `runNetworkAcceptance`、一个用户和它自己的卷。新账号在当前镜像上第一次启动并就绪，助手种类为 `measure, digest, composition`，八条记录都有 64 位十六进制的 `placed_sha256`、另外两列为空，没有 `instance.profile-synced` 审计；记下各包的 `placed_sha256` 作为种子摘要 `S(<包>)`；然后 `stopUserContainer({reason:'admin'})`。`OLD` 是测试里写死的一个 64 位**小写**十六进制值（`/^[0-9a-f]{64}$/`；迁移 10 的 CHECK 拒绝大写），测试断言它不等于用到的 `S`。「卷探针」指 `volumeProbe`，除场景 E 外都以 uid 1001 运行。「快照」指用目录树快照脚本对一个目录取的逐项结果（类型和内容摘要，不跟随链接）。「审计」指该用户的 `instance.profile-synced` 行，逐行核对 `actor_email` 为空、`target`、`target_email` 和细节。
- 23.3，文件 `platform/test/profile-sync-skip.docker.test.ts`，三个 `it`：
  - **场景 A，员工改过的包被跳过**（规格「员工改过的包被跳过」）：
    - 前提：新卷；卷探针在 `profiles/web/node_modules/dsh-better-sidebar/` 根下新增一个常规文件（内容和文件名写死）；把该包记录的 `placed_sha256` 改为 `OLD`（影响 1 行）；取该包目录的快照。
    - 第一次启动：就绪；助手种类 `measure, digest, composition`；审计恰好一条 `{"package":"dsh-better-sidebar","outcome":"skipped"}`；该包记录为 `placed=OLD`、`skipped=S(dsh-better-sidebar)`、`pending` 为空；其余七条记录与新卷时逐列相同。停止后该包目录的快照与启动前相同（新增的文件还在）。
    - 第二次启动：就绪；助手种类仍是 `measure, digest, composition`；审计仍只有那一条；八条记录不变。
  - **场景 B，无记录且版本不同**（规格「无记录且版本不同的老卷」）：
    - 前提：新卷；卷探针把 `dsh-better-sidebar` 的 `package.json` 里的 `version` 改成补丁号加一（探针回报改前和改后的版本，测试断言两者不同且改前等于种子版本），其余字段和文件不动；删除该包的记录（影响 1 行）；取快照。
    - 第一次启动：就绪；助手种类 `measure, composition`（不需要副本摘要）；审计恰好一条该包的 `skipped`；该包记录为 `placed` 为空、`skipped=S(dsh-better-sidebar)`、`pending` 为空；其余七条不变。停止后快照与启动前相同。
    - 第二次启动：就绪；助手种类 `measure, composition`；审计和记录不变。
  - **场景 C，有记录而员工已卸载**（规格「有记录而员工已卸载该包」）：
    - 包选 `knowledge-base`（npm 包名 `@dsh-team/knowledge-base`），不用规格示例里的 `dsh-better-sidebar`：判定与包无关，而卸载后能启动的依据只有 `knowledge-base` 有（见事实：覆盖层不引用 employee 状态的 `knowledge-base`）。这一点写进用例注释。
    - 前提：新卷；卷探针删除 `profiles/web/node_modules/@dsh-team/knowledge-base` 目录，并从 `profiles/web/package.json` 的 `dependencies` 和 `dsh.profile.bundles` 里去掉该包（探针回报两处原先都有、现在都没有）；把该包记录的 `placed_sha256` 改为 `OLD`。这是对「卸载」的文件系统模拟，不经 DSH 的插件管理（离线下 `pnpm remove` 没有依据）；写进注释和 README。
    - 第一次启动：就绪；助手种类 `measure, composition`；审计恰好一条 `{"package":"knowledge-base","outcome":"skipped"}`；该包记录为 `placed=OLD`、`skipped=S(knowledge-base)`、`pending` 为空；其余七条不变。停止后该包目录仍不存在（`lstat` 不存在）。不断言 `profiles/web/package.json` 在 DSH 运行后的内容。
    - 第二次启动：就绪；助手种类 `measure, composition`；审计和记录不变。
- 23.4，文件 `platform/test/profile-sync-failure.docker.test.ts`，两个 `it`：
  - **场景 D，符号链接包目录**（规格「无法识别的 profile」）：
    - 前提：新卷；卷探针把 `profiles/web/node_modules/@dsh-team/office-agents` 整个移到家目录卷内、`profiles/` 之外的一个目录（下称「诱饵」），在原位置建一个指向诱饵的相对符号链接。诱饵是完整、与种子相同的包副本：任何一步跟随了链接，这个包就会被当成正常存在且已同步，启动不会被拒绝。取诱饵的快照和链接的 `readlink` 值。
    - 启动：`startUserContainer` 以 `Container startup failed during profile sync` 拒绝（消息全文相等）。助手种类恰好 `measure`，没有网络创建请求。失败的启动没有网络创建事件，不能用 `startWindow`（它会抛 `Start window incomplete`）：直接读本次启动的事件切片，不报告同步耗时；场景 E 的第一次启动相同。
    - 数据库：实例行 `status='error'`、`container_id` 为空、`last_error` 全文等于测试里独立写出的 `profile-unrecognized\nProfile sync rejected: unrecognized preinstalled package shape`；该用户的 `instance.start-failed` 审计恰好一条，细节 `{"code":"profile-unrecognized"}`，`actor_email` 为空、`target_email` 为该用户邮箱；没有 `instance.profile-synced` 审计；八条记录不变。
    - Docker：`dsh-team-u-<用户>` 容器、`dsh-team-net-<用户>` 网络都不存在，做法参照 `volume-upgrade.docker.test.ts` 的同类断言；没有遗留的助手容器：`docker ps -a --filter label=dsh-team.user=<用户> --filter label=dsh-team.role=managed-composition` 为空（标签名以 `home-helper.ts` 为准）。
    - 卷：原位置仍是符号链接且 `readlink` 值不变；诱饵的快照不变。这证明判定没有跟随链接、诱饵没有被改动；「不被读取」在真实卷上观察不到，由 `profile-sync-scripts.test.ts` 的单元用例承担，写进用例注释。
  - **场景 E，替换中途失败后重试成功**（规格「替换中途失败」「中途失败后下次启动重新替换」）：
    - 前提：新卷；以 root 运行的卷探针在 `profiles/web/node_modules/@dsh-team/office-agents/` 下建一个 root 所有、模式 0755 的子目录，里面放一个 0644 的常规文件（探针回报自己的 uid 为 0、该子目录的属主为 0）；删除 `office-agents` 的记录（影响 1 行）；取该包目录的快照。此时该包无记录、版本与种子相同、内容不同，判定为替换。
    - 第一次启动：以 `Container startup failed during profile sync` 拒绝；助手种类恰好 `measure, digest, replace`，没有 `composition`，没有网络创建请求。`office-agents` 的记录为 `placed` 为空、`skipped` 为空、`pending=S(office-agents)`；其余七条不变；没有 `instance.profile-synced` 审计；该用户没有 `instance.start-failed` 审计；实例行与这次启动前逐列相同（不是带失败码的拒绝）；用户容器和网络都不存在，没有遗留的助手容器；包目录的快照与启动前相同（替换脚本在删除任何东西之前失败）。
    - 修复：以 root 运行的卷探针把那个子目录递归改回 uid 1001、gid 1001（不删除它：留给替换去删）。
    - 第二次启动：就绪；助手种类 `measure, replace, composition`（待完成记录直接重新替换，不算副本摘要）；审计恰好一条 `{"package":"office-agents","outcome":"replaced"}`；`office-agents` 的记录与新卷时逐列相同（`placed=S(office-agents)`，另外两列为空）；实例里 `agentPresets/list` 列出十个办公预设。停止后该包目录逐文件等于镜像种子，那个子目录不存在，没有不属于 uid 1001 或不可写的条目。
    - 第三次启动：就绪；助手种类恰好 `measure`；审计和记录不变。
- 每个 `it` 经 `runNetworkAcceptance` 输出一行读回（各次启动的助手种类、审计条数、关键记录是否符合），供车道证据引用；读回不含摘要以外的 profile 内容。
- 实现方不能运行 Docker 用例：报告里对每个场景的每个期望值（助手种类、记录三列、审计、实例行、抛出的消息）给出推出它的生产代码位置；推不出或与本 fixture 不符的，停止并报告，不改期望去迁就猜测，也不改生产代码。
- 必须保持：`platform/src/` 不改；23.2 用例的断言和读回；其他 Docker 用例不改；`volumeProbe` 现有调用方的行为；不新增对运行中 DSH 的写操作（场景只读 `agentPresets/list`）。
- 文档：`platform/test/README.md` 在 23.2 用例的说明之后加这两个文件的说明（各场景一句，含「卸载是文件系统模拟」和「`placed` 改写表示换过镜像」）。
- 证据：`pnpm check`、`pnpm dead-code`、`pnpm duplicate-code`（新夹具文件不是 `*.test.ts`，会被扫描）、`pnpm lint:tests`、`pnpm lint:pr origin/main HEAD` 退出 0；`pnpm exec vitest list --project docker` 列出两个新文件的五个用例和 23.2 的用例。编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `pnpm lane:vps:post`，贴出五个场景的读回。
- 不覆盖：规格「重新替换仍失败」（待完成记录的重试再次失败得到 `profile-unrecognized`）不在 23.4 的任务行里，由 23.1 的单元测试承担。
- 改动行数：预计超过 400 行（两个用例文件加上移动的夹具，移动的行在 `scripts/pr-diff-lines.sh` 里按增删各算一次）；只有测试和文档，`diff-limit-exempt` 由编排方按授权决定并在 PR 描述写明原因。
- 边界：`platform/test/profile-sync-docker-fixture.ts`（新）、`platform/test/profile-sync-skip.docker.test.ts`（新）、`platform/test/profile-sync-failure.docker.test.ts`（新）、`platform/test/profile-sync-upgrade.docker.test.ts`（只改引入）、`platform/test/container-start-docker-fixture.ts`（只加 `volumeProbe` 的可选参数）、`platform/test/README.md`。

Review focus (23.3–23.4): 每个期望值能从生产代码推出，没有靠猜；场景的前提确实走到要测的判定分支（`placed` 改写、删除哪些记录）；跳过的包在卷里逐项不变；符号链接场景的诱饵论证成立且诱饵不变；失败场景里没有网络、容器和遗留助手；重试后包目录等于种子且属主正确；root 探针只用于场景 E、只动该用户自己的卷；抽取夹具是移动而不是复制，23.2 的断言未变；用例之间不共享用户和卷。

## 24. 实例页与审计页显示新细节（`platform/web/`）

依赖：第 22、35 组（被删除账号的审计事件由第 35 组写入）；个人默认清除的显示另成一个后续切片（#854），依赖第 15 组和本组；第 15 组已合入（#807）。

合入顺序（22.1 的 fixture 审查发现）：两个页面今天遇到不认识的启动失败码会整页加载失败，所以 24.1 里只依赖第 22 组的显示拆成 #1000，先于第 23 组合入；其余部分（`account.deleted` 的名称和脱敏邮箱场景、实例页新提示的真实数据浏览器场景）留在 #822，在第 23、35 组之后。

- [ ] 24.1 实例页对 `profile-unrecognized` 显示固定提示；审计页细节显示「profile 结构无法识别」、预装包同步的包和结果、个人默认清除的 Agent（第 15 组已合入时）、被删除账号的脱敏邮箱原样显示；DOM 单元测试；验证：`pnpm test`，`pnpm test:ui` 相应场景零控制台错误并截图

Suggested fixture level: compact - 沿用既有实例页和审计页的显示方式，数据已由第 15、22 组交付
Minimal mergeable slice: atomic - 显示和它的浏览器场景同一 PR

Fixture (24.1 先于 23.1 的部分, #1000): fixture level compact（沿用两个页面现有的显示方式，数据已由 22.1 交付）。

Risk packs: selected - 浏览器端封闭值校验（页面对接口回应逐项校验，遇到不认识的值整页失败，这一点必须保持）；显示文字固定（不取自错误日志或接口文本）。not selected - 后端（不改 `platform/src/` 的任何文件）；关键路径；真实模型；`account.deleted`（#822）；个人默认清除的细节显示（#854）。

- 事实（只读核对）：
  - 实例页 `platform/web/src/instance-page.tsx`：`validError` 只接受 `lastErrorCode` 为 `null` 或 `profile-incompatible`，其他值使整个列表判为无效（「加载失败」）；`lastErrorCode === PROFILE_INCOMPATIBLE` 的行在「重置配置」按钮后显示 `<p className="instance-hint">` 固定提示。浏览器代码不能导入后端，失败码在页面里是字面量。
  - 审计页 `platform/web/src/audit-page.tsx`：`validDetails` 用 `closedField` 校验 `reason` 和 `code`，未知的 `code` 使整页「加载失败」；`detailText` 先看 `reason` 再看 `code`，否则「—」；`{package, outcome}` 和 `{agent}` 今天都显示「—」。`EVENT_NAMES` 同时是筛选下拉的选项表，已有 `agent-catalog.updated`。
  - 后端在 22.1 之后：审计查询可能返回 `details.code = profile-unrecognized` 和成对的 `details.package`、`details.outcome`；实例列表的 `lastErrorCode` 在 23.1 之前不会是新码（`lastErrorCode()` 还不认识它），所以实例页的新提示在本任务里无法用真实数据在浏览器里出现。
  - 规格：`specs/admin-console/spec.md` 场景「无法识别的 profile 提示重置配置」和「后台审计页」要求里的细节显示。
- 实例页：
  - 新失败码字面量 `profile-unrecognized`；`lastErrorCode` 的类型和 `validError` 接受两个码和 `null`，其他值照旧使列表无效。
  - 新码的行在「重置配置」按钮旁显示固定提示「该用户的 DSH 配置结构无法识别，需要执行“重置配置”」，位置和元素与现有提示相同；`profile-incompatible` 的提示不变。每行至多一条提示，文字只由失败码决定，不取自 `lastError`。
- 审计页：
  - 失败码名称表加 `profile-unrecognized` →「profile 结构无法识别」。
  - 同步细节：`package` 和 `outcome` 要么都在要么都不在；`package` 必须是字符串，`outcome` 必须是 `replaced` 或 `skipped`（用 `closedField` 的写法，不认原型上的键）。只有一半、`package` 不是字符串、`outcome` 是其他值时，整页「加载失败」，与未知 `code` 的处理一致。
  - 细节文字：成对时显示「`<package>` 已替换」或「`<package>` 已跳过」（包标识和结果之间一个空格，如「office-agents 已替换」）；先后顺序为 `reason`、`code`、同步细节、「—」。`{agent}` 的行仍显示「—」（#854）。
  - `EVENT_NAMES` 加 `instance.profile-synced` →「同步预装包」、`instance.agent-default-cleared` →「清除个人默认 Agent」，筛选下拉随之多两项；不加 `account.deleted`。
- DOM 单元测试（先红后绿，扩展现有用例）：
  - `platform/web/src/instance-page.test.tsx`：新码的行在「重置配置」按钮的下一个兄弟元素里恰为新提示，该行恰有一个 `.instance-hint` 且文字不含旧提示；同一列表里 `profile-incompatible` 的行恰为旧提示、不含新提示；两条提示在整页各出现一次；无码的行没有提示。新码行的 `lastError` 首行不是失败码（如 `安全日志：启动失败`），证明提示只由 `lastErrorCode` 决定；另有一行 `status: 'stopped'`、`lastErrorCode: null`、`lastError` 首行为 `profile-unrecognized`，该行没有提示。「拒绝畸形列表」的参数化表保留 `other-code` 和数组两行，再加 `['profile-unrecognized']` 和 `lastErrorCode: 'constructor'`（不认原型键）。
  - `platform/web/src/audit-page.test.tsx`：`{code:'profile-unrecognized'}` 显示「profile 结构无法识别」且页面文字不含 `profile-unrecognized`；`{package:'office-agents',outcome:'replaced'}` 显示「office-agents 已替换」，`{package:'dsh-better-sidebar',outcome:'skipped'}` 显示「dsh-better-sidebar 已跳过」，`{agent:'office-slides'}` 显示「—」。「拒绝畸形 DTO」的表保留 `other-code`，再加：只有 `package`；只有 `outcome`；`{package:'office-agents', outcome:'removed'}`；`{package:'office-agents', outcome:'constructor'}`；`{package:42, outcome:'replaced'}`（后三行另一半合法，证明值本身被校验）。筛选下拉的名称用例加上面两个新事件。
- 浏览器场景（`platform/test/admin-audit.ui.test.ts`，照「administrator opens the built audit page and sees a real stored event」的写法，数据经 `recordAuditEvent` 真实写入）：一条 `instance.start-failed` `{code: PROFILE_UNRECOGNIZED}`、一条 `instance.profile-synced` `replaced`、一条 `skipped`；页面三行的细节列分别恰为「profile 结构无法识别」「office-agents 已替换」「dsh-better-sidebar 已跳过」，同步行的事件名为「同步预装包」，页面文字不含 `profile-unrecognized`；每行用各自不同的 `target` 定位，不按细节文字筛选；只有一次列表读取、没有变更请求、审计不变；截图；`expectHealthy([])`（零控制台错误）。
- 本任务不做、并在 PR「未测试」里写明：实例页新提示的浏览器场景（真实接口在 23.1 之前不返回新码；不为它替换接口回应，留给 #822）；规格「新事件的细节显示」的合并场景（三行同页，需要 `account.deleted`，由最后合入的 #854 负责）。
- 必须保持：两个页面对仍然未知的失败码、畸形细节照旧整页失败；现有提示、现有细节名称、分页、筛选、权限和重试行为不变；不新增请求。
- 文档：`platform/web/README.md` 的 Evidence required 一段若列举审计页细节的浏览器证据，补上新失败码和同步细节；没有对应句子时不改。
- 证据：`pnpm check` 退出 0；`pnpm test:ui` 退出 0 并给出新场景的截图路径；`pnpm lint:pr origin/main HEAD` 退出 0；新用例先红的输出。编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `lane:vps:post`。
- 改动行数：按 `scripts/pr-diff-lines.sh` 计 400 行以内（含本 fixture）；超过时实现方报告计数。
- 边界：只改 `platform/web/src/instance-page.tsx`、`audit-page.tsx` 及各自的测试、`platform/test/admin-audit.ui.test.ts`，必要时 `platform/web/README.md`。

Review focus (24.1 先于 23.1 的部分): 两个页面接受新码的同时，对其他未知值仍然整页失败；提示和细节文字是固定中文，不显示失败码原文或 `lastError`；同步细节成对校验，不认原型键；`{agent}` 行仍是「—」；浏览器场景用真实写入的行，没有替换接口回应；没有加入 `account.deleted` 或后端改动。

## 25. 升级说明：预装包自动同步（`docs/`、模块 README）

依赖：第 23 组。

- [ ] 25.1 更新 `docs/DEPLOY.md` 升级说明（自动同步、跳过与重置、版本号约束）、`docs/EMPLOYEE_GUIDE.md`（删去「Office 行为以新账号或已重置配置为前提」）、`platform/src/orchestrator/README.md`；验证：`pnpm lint:agents`、`pnpm fmt:check` 通过

Suggested fixture level: none - 只改文档
Minimal mergeable slice: atomic - 一次文档更新

## 26. 导入与安装脚本（`deploy/`）

- [ ] 26.1 先写 `deploy/import.sh` 的集成测试（临时目录、记录调用的 `docker` 替身）：改动一个字节、缺失文件、多出文件都整体拒绝且 `docker` 调用数为 0；验证：测试在脚本缺失时失败
- [ ] 26.2 实现 `deploy/import.sh`（POSIX sh，校验后 `docker load` 并核对镜像 ID）；验证：26.1 通过，`pnpm lint:shell` 通过
- [ ] 26.3 `deploy/install.sh <部署目录>`（在包目录内运行）：调用导入，把包内 `deploy/`、`assets/fonts/`、`scripts/capacity.mjs`、`docs/` 和 `.env.example` 按清单复制到部署目录（先写临时名再改名），部署目录已有 `.env` 时拒绝，否则由 `.env.example` 生成 0600 的 `.env` 并写入本包的 `PLATFORM_IMAGE`、`PLATFORM_USER_IMAGE`；临时目录集成测试覆盖复制结果、权限和「已有 `.env`」拒绝；验证：测试通过，`pnpm lint:shell` 通过

Suggested fixture level: expanded - 部署主机上的新脚本，决定部署目录的布局
Minimal mergeable slice: 26.1–26.2 单独合入（导入脚本和拒绝测试，尚未被任何流程调用）

Risk packs (26.1–26.2): fixture level expanded（与 issue 建议一致）。selected - Release / packaging（包的完整性是离线部署唯一的信任来源：先全部核对再动 Docker）、Input validation（清单、磁盘文件名和 `images.json` 都按严格文法处理，不符即拒绝）、Portability（部署主机只保证 POSIX sh、Docker、coreutils；开发机 macOS 的 BSD 工具也要能跑测试）。not selected - Auth、数据迁移、运行时平台代码。
Governing invariant (26.1–26.2): 只要包目录与 `manifest.sha256` 有任何不一致（缺失、多出、摘要不符、清单或文件名不合文法），脚本在调用任何 `docker` 之前以非零状态退出；全部一致时才逐个 `docker load`，并且每个标签解析到的镜像 ID 都是 `images.json` 为该镜像记录的摘要之一，否则非零退出。
Build shape (26.1–26.2):

- 用法 `deploy/import.sh [--verify-only] <包目录>`：恰好一个包目录参数且是已存在的目录，否则以状态 2 退出并打印用法；`--verify-only` 只做校验（供 28.2 在打包机上自检），通过时以 0 退出且不调用 `docker`。其余拒绝以状态 1 退出，stderr 一行 `import: <原因>`，摘要不符、缺失、多出时点名该相对路径。文件 git 模式 100755。
- 环境：`#!/bin/sh`、`set -eu`、`export LC_ALL=C`；先 `cd` 进包目录，之后只用相对路径（`find .`）。只用 POSIX 工具（含 `mktemp`、`comm`、`sort`、`uniq`、`tr`、`wc`、`cut`、`sed`、`grep`、`find`）加 `sha256sum` 和 `docker`，不用 `jq`、Python、Node。可移植选项：`find` 只用 `-type`、`!`、`-name`、`-path`、`-prune`、`-print`；`sed` 只用 BRE 和 `-n`、`-e`；`grep` 只用 `-E`、`-x`、`-F`、`-v`、`-q`、`-c`、`-e`、`-f`。摘要用 `sha256sum < <文件>` 输出的第一个字段（从标准输入读，避开 GNU 对文件名的转义；Darwin 与 GNU 输出都是 `<hash>  -`）。
- `manifest.sha256` 文法：非空；每行 `<64 位小写十六进制><两个空格><相对路径>`，每行以 `\n` 结尾（末行也要），没有 `\r`；路径不以 `/` 或 `./` 开头，不含空组件（`a//b`）、`.` 或 `..` 组件、反斜杠和控制字符（0x01–0x1F、0x7F），允许空格和 0x80 以上的字节（非 ASCII 字体名）；每个路径只出现一次；不列 `manifest.sha256` 自身。任何一行不合即整体拒绝。
- 文件集合：`find .` 下除 `./manifest.sha256` 外的全部条目里，目录跳过，常规文件的相对路径同样必须满足上面的路径文法（含换行或控制字符的文件名即拒绝，`find` 输出出现重复行即拒绝），出现符号链接或其他非常规条目即拒绝（不跟随）；常规文件路径集合必须恰等于清单路径集合。先比较集合，再逐个算摘要。缺 `manifest.sha256` 或 `images.json` 即拒绝。
- `images.json` 由打包（28.2）按下面的固定排版逐字节写出，文件以 `\n` 结尾；导入按行严格匹配，不做通用 JSON 解析：

  ```
  {
    "images": [
      {"role": "platform", "archive": "images/platform.tar", "tag": "dsh-team-platform:<sha12>", "manifest": "sha256:<64hex>", "config": "sha256:<64hex>"},
      {"role": "user", "archive": "images/user.tar", "tag": "dsh-team-user:<sha12>", "manifest": "sha256:<64hex>", "config": "sha256:<64hex>"},
      {"role": "documentserver", "archive": "images/documentserver.tar", "tag": "onlyoffice/documentserver:9.4.0", "manifest": "sha256:<64hex>", "config": "sha256:<64hex>"}
    ]
  }
  ```

  恰好这五类行、这个顺序和缩进（两格），`<sha12>` 为 12 位小写十六进制且两行相同。`manifest` 是归档 `index.json` 中该标签条目的 `digest`（可能是 index，也可能是单个 manifest；按 index 摘要拉取的 Document Server 经 `save --platform linux/amd64` 给出的是 amd64 单个 manifest 项，另有一项 attestation，父会话 2026-12-06 实测，选法见 28.2 第 4 步），`config` 是归档 `manifest.json` 中该镜像的 `Config` 摘要；28.2 照此从归档读出。

- 镜像 ID 的判据：`docker image inspect --format '{{.Id}}' <tag>` 在 containerd 镜像存储上是镜像目标描述符的摘要（即上面的 `manifest`），在经典存储上是配置摘要（2026-12-03 在 giap-vps 上 `docker info` 实测为 Docker 29.1.3、`driver-type io.containerd.snapshotter.v1`）；两者都由归档内容决定，所以导入接受等于该镜像 `manifest` 或 `config` 之一，不接受其他值。design 决定 16 的「镜像 ID（配置摘要）」按此解读；真实存储上的行为由第 29 组的离线证明验证，本 PR 用替身。
- 加载：按上面顺序对每个归档 `docker load --input <archive>`，任一失败即以状态 1 退出且不再继续；全部加载后对每个标签 `docker image inspect --format '{{.Id}}' <tag>`，失败或不等都以状态 1 退出并点名该标签。不删除、不改标签、不拉取。
- 集成测试 `platform/test/deploy-import-script.integration.test.ts`，照 `document-server-net-script.integration.test.ts` 的写法，拒绝用例用 `it.each` 表驱动：在临时目录建一个最小的合规包（三个小文件充当归档，另有字体 `assets/fonts/思源 黑体.ttf`，路径含空格和非 ASCII），`PATH` 为 `<替身目录>:/usr/bin:/bin:/usr/sbin:/sbin`（macOS 的 `sha256sum` 在 `/sbin`；找不到时用例失败，不换工具），替身 `docker` 记录每次调用参数，`load` 成功或按环境变量失败，`image inspect` 按环境变量给出 ID 或失败；用 `/bin/dash` 运行脚本，没有 dash 时用例失败而不是换 shell。
- `deploy/README.md` 在 `## Evidence required: Compose deployment` 之前新建 `## Offline package import` 一节，写一到三行，说明 `deploy/import.sh` 的用途与 `--verify-only`（详细安装说明属 26.3 和文档任务）；28.2 写 `images.json` 时引用本组的排版并按逐字节相等断言（在 28.2 的契约里补一个指针）。
  Sibling surfaces (26.1–26.2): `package.json` 的 `lint:shell` 已含 `deploy/*.sh`，不改；`scripts/check-test-pairing.sh` 不扫描 `deploy/`，不改；`platform/Dockerfile` 只复制 `document-server-net.sh`，`import.sh` 不进镜像。
  Must preserve (26.1–26.2): `deploy/compose.yml`、`document-server-net.sh` 和现有部署流程不变；脚本不被任何流程调用。
  Required evidence (26.1–26.2):

- ① 红：只有测试、没有脚本时，`pnpm test:integration platform/test/deploy-import-script.integration.test.ts` 失败并点名脚本不存在。
- ② 绿：同一命令通过。合规包退出 0，替身日志恰为三次 `load`（按顺序）和三次 `image inspect`；`image inspect` 返回 `manifest` 或 `config` 都通过；`--verify-only` 退出 0 且 `docker` 调用数为 0。
- ③ 拒绝（每项一个表行，退出码 1，`docker` 调用数为 0，stderr 点名原因或路径）：改用户镜像归档一个字节；删掉一个已列文件；多出一个未列文件；包里出现符号链接；缺 `manifest.sha256`；缺 `images.json`；空清单；清单含 CRLF 行、末行没有 `\n`、大写十六进制、一个空格、路径 `/x`、`a//b`、`./a`、`../x`、重复路径、列出自身；`images.json` 排版不合、两行 `<sha12>` 不同。
- ④ 加载后拒绝（退出 1）：一个 `load` 失败时日志在该次 `load` 后停止（没有后续 `load` 和 `inspect`）；一个标签的 `image inspect` 返回第三个值时点名该标签；一个标签 `image inspect` 失败时点名该标签。
- ⑤ 用法：零个、两个包目录参数，参数不是目录，只有 `--verify-only` 没有包目录，或未知选项，都以状态 2 退出且 `docker` 调用数为 0。
- ⑥ `git ls-files -s deploy/import.sh` 为 100755；`pnpm lint:shell` 通过；`pnpm check` 退出 0；giap-vps `pnpm lane:vps`（`platform/test/` 和 `deploy/` 下的非 Markdown 改动）。PR 不超过 400 行。

Non-goals (26.1–26.2): 26.3 的安装脚本、打包（28.2）、真实 `docker load`（第 29 组离线证明）、通用 JSON 解析、删除或回滚已加载的镜像。
Review focus (26.1–26.2): 是否任何不一致都在第一个 `docker` 调用之前拒绝；清单和磁盘文件名的文法能否被绕过（`..`、绝对路径、换行、控制字符、空格）；只用 BSD 与 GNU 共有的选项且固定 `LC_ALL=C`；`images.json` 的严格匹配是否真的严格；镜像 ID 只接受两个记录值。

Risk packs (26.3): fixture level expanded（与 issue 建议一致）。selected - Release / packaging（部署目录的布局由本脚本决定，compose 的相对绑定 `./assets/fonts`、`./deploy/document-server-command.conf` 依赖它，`deploy/compose.yml:113,120`）、File IO（先写临时名再改名、权限、部分失败后可重跑）、Auth / permissions（`.env` 0600；字体和 Document Server 配置要能被容器内的其他 uid 读到）、Config（`.env` 的两个镜像项，不回显 `.env`）、Error handling（拒绝时零写入）、Portability（与 26.1–26.2 相同：POSIX sh、BSD 与 GNU 共有选项、`LC_ALL=C`）。not selected - Schema、Concurrency（单个运营方手动运行；`.env` 以 `ln` 落位，不会覆盖并发出现的 `.env`）、运行时平台代码、Public API。
Governing invariant (26.3): 部署目录已有 `.env`（任何类型的条目，含悬空符号链接）、部署目录就是包目录或在包目录之下、不在包目录里运行或参数不合时，脚本在调用导入之前以非零状态退出，`docker` 调用数为 0，部署目录和包目录都没有任何改动；导入失败或包内出现未知路径时，部署目录没有任何改动；`.env` 是最后一步且只在全部文件改名到位之后出现，所以没有 `.env` 的部署目录总能重跑安装。
Build shape (26.3):

- 包的布局：以 design 决定 16 的目录树（`design.md:221-236`）和 spec「从审查过的提交打离线包」（`specs/offline-delivery/spec.md:9-18`）为准；产出者 `scripts/offline-pack.mjs`（28.2）和 `scripts/capacity.mjs`、`docs/INSTALL.md` 都还不存在，所以测试与 26.1–26.2 一样自己造包。导入脚本已保证：包内文件集合恰等于 `manifest.sha256`、每行路径从第 67 字节起且合文法（`deploy/import.sh:86-101`），`images.json` 逐字节等于固定排版、两个 `<sha12>` 相同（`deploy/import.sh:103-115`）。导入成功时自身不打印任何东西（stdout 只有 `docker load` 的输出），也不暴露标签，所以安装在导入以 0 返回之后从 `images.json` 读两个标签：一个 `sed` 取 `"role": "platform"`、`"role": "user"` 行的 `tag` 值，与 `deploy/import.sh:38-40` 的 `value` 是同一个排版上的同一种取法。不改导入的接口（26.1–26.2 Must preserve），这一处重复写进脚本注释并指向 `import.sh:38-40`。
- 用法 `deploy/install.sh <部署目录>`：`#!/bin/sh`、`set -eu`、`export LC_ALL=C`、`umask 022`，git 模式 100755，只用 26.1–26.2 列出的可移植工具和选项，外加 `mkdir -p`、`cp`、`chmod`、`mv -f`、`ln`、`rm -f`。恰好一个参数、是已存在的目录、不以 `-` 开头，否则以状态 2 退出并在 stderr 打印 `usage: deploy/install.sh <deployment-dir>`。部署目录不存在时不创建（目录的属主和位置由运营方决定）；部署目录非空但没有 `.env` 时照常安装（上一次中途失败的目录就是这样，见下面的「复制」），五类路径之外的文件不碰。其余失败以状态 1 退出，stderr 一行 `install: <原因>`，用 `printf`（同 `import.sh:13-17`）。照 `import.sh:61-63` 加固：`trap 'exit 1' HUP INT TERM`（收到信号时也经 `EXIT` 的 `trap` 删掉临时文件，含 `.env.install.$$`），`cd` 之前 `CDPATH=''`。
- 顺序与消息（每一步失败即停）：① 当前目录里 `deploy/import.sh`、`manifest.sha256` 不是常规文件时 `install: run deploy/install.sh from the package directory`；② 用 `cd` 加 `pwd -P` 取部署目录和包目录的物理路径，两者相等或部署目录在包目录之下时 `install: the deployment directory is inside the package directory`（包目录是只读输入，spec:53；空子目录能通过导入的文件集合检查，所以必须在导入前拒绝）；包目录在部署目录的 `deploy/`、`docs/`、`assets/fonts/` 之下或恰为其 `assets/`、`scripts/` 时 `install: the package directory is inside a copied deployment path`（复制会写进包目录）；③ 部署目录下 `.env` 存在（`-e` 或 `-L`）时 `install: <部署目录的物理路径>/.env exists; use deploy/upgrade.sh`（spec:60-63）；④ `sh deploy/import.sh .`（经 `sh` 调用，不依赖包内的执行位；部署主机的 `sh` 是 dash，测试在 macOS 上经 `PATH` 取到的 `sh` 不是 dash，导入在 dash 下的行为由它自己的测试证明），非零时在导入自己的 `import: …` 行之后打印 `install: import failed; nothing was installed`；⑤ 取 `cut -c 67- manifest.sha256` 的路径逐个分类，`images/platform.tar`、`images/user.tar`、`images/documentserver.tar`、`images.json` 跳过，`deploy/*`、`assets/fonts/*`、`docs/*`、`scripts/capacity.mjs`、`.env.example` 复制，其他路径一律 `install: unexpected package path: <路径>`。`images.json` 不复制（父会话决定）：spec:53 和 `design.md:238` 原先写「除镜像归档和清单之外的文件」，字面上包括它；spec:58 的场景、本任务（tasks.md:471）和升级的复制列表（`design.md:211`）都只列五类路径，部署目录里也没有读它的地方（离线证明读包内的 `images.json`，spec:76；备份从主机读镜像 ID）。准备 PR 把 spec:53 和 `design.md:238` 改为明确列出五类路径，这是一致性修正，不是新决定；清单里没有 `.env.example` 时 `install: missing .env.example`。⑤ 在第一次写入之前对全部路径做完。
- 复制（按清单顺序）：目标已存在且不是常规文件（目录、符号链接或其他）时 `install: not a regular file: <路径>`（`mv` 到已存在的目录会把文件移进目录里，必须先拒绝）；否则 `mkdir -p` 父目录，`cp` 到同一目录下的 `<目标>.install.$$`，`chmod`，`mv -f` 改名（同目录即同文件系统，`rename` 原子）。`mkdir`、`cp`、`chmod`、`mv` 任一失败时 `install: cannot write <路径>`。`trap` 在退出时删掉当前临时文件；已经改名到位的文件保留（内容就是包内文件，重跑会再次覆盖）。权限不看包内文件的模式，也不看调用者的 umask：`deploy/*.sh` 为 0755，其他文件 0644，新建目录 0755（`umask 022`），已存在的目录不改；属主是运行者，不 `chown`。不再核对摘要：导入刚核对过，包目录是只读输入（spec:53）；重算等于复制导入的摘要循环（`import.sh:97-101`）。
- `.env`（最后一步）：在 `umask 077` 的子 shell 里由包内 `.env.example` 写出部署目录下的 `.env.install.$$`：`^PLATFORM_IMAGE=` 和 `^PLATFORM_USER_IMAGE=` 的行（每一行）换成 `KEY=<本包标签>`，没有这样的行时在末尾追加一行；其他行逐字节不变。今天的 `.env.example` 只有 `PLATFORM_USER_IMAGE`（`.env.example:18`），`PLATFORM_IMAGE` 由 27.1 加入，所以两种形状都要支持。随后 `chmod 600`，`ln` 到 `.env`（已存在即失败，不覆盖），删掉临时名；`ln` 之后再要求 `[ -f .env ] && [ ! -L .env ]`（`.env` 在预检之后被建成目录或指向目录的符号链接时，`ln` 会在其中写出 `.env.install.$$` 并返回 0）；这一检查不通过时先 `rm -f` 部署目录下的 `.env/.env.install.$$` 再失败：不带 `-f` 的 `ln` 只在该名字原本不存在时成功，所以那个条目一定是本次刚建的、与临时文件同一 inode，删它不会碰到别人的文件；`.env` 目录本身不是安装建的，保留。任一失败时 `install: cannot write .env`。标签只含 `[a-z0-9:-]`，替换不需转义。脚本从不读出或打印 `.env` 的内容。
- 成功时 stdout 最后一行 `install: installed into <部署目录的物理路径>; complete .env before starting`，以 0 退出。
- 集成测试 `platform/test/deploy-install-script.integration.test.ts`（vitest 项目 `integration`，`vitest.config.ts:23`）。把 `deploy-import-script.integration.test.ts` 里造包和运行脚本的部分（`SCRIPT` 和 `DOCKER` 替身 10-17、`ROLES`/`Role`/`TAGS`/`FONT` 19-26、`M` 和 `roots` 30-31、`sha256`/`digest`/`ids`/`entry`/`imagesJson` 38-46、`pack` 48-65、`run` 67-89）原样移进 `platform/test/deploy-package-fixture.ts`（命名同其他 `platform/test/*-fixture.ts`，前缀同两个 `deploy-*-script` 测试），导入测试改为从它导入；清理用的 `afterEach`（33-36）留在导入测试里，引用导入的 `roots`；`afterEach` 与 `type Mutation` 之间少了一个空行，此外用例表和断言除导入行外逐字不变（不复制实现）；这一步在准备 PR 里做。实现 PR 再给 `pack` 加附加文件（含各自模式）参数，给 `run` 加脚本、工作目录和 umask 参数，并让 `run` 同时返回 stdout（不提前加没有调用方的参数）。安装测试的包在合规包上加：仓库的 `deploy/import.sh`、`deploy/install.sh`、`deploy/compose.yml` 原样字节，合成的 `.env.example`（见证据 ③），以及 `docs/INSTALL.md`、`scripts/capacity.mjs` 的替身；包内模式故意偏离目标：`deploy/import.sh` 0644（同时证明安装经 `sh` 调导入、不依赖执行位）、`docs/INSTALL.md` 0600、`scripts/capacity.mjs` 0755，所以读回的模式只能来自安装；工作目录为包目录，用 `/bin/dash` 在 `umask 077` 下运行（证明权限与调用者的 umask 无关）。
- `deploy/README.md` 的 `## Offline package import` 一节加两到三行，说明 `install.sh` 的用法、复制的五类路径、已有 `.env` 时拒绝，以及下面 Must preserve 里的已知限制（中间目录的符号链接会被跟随）。
- PR split（父会话决定：两个 PR 依次合入，不加豁免标签，不复制造包代码；行数按 `scripts/pr-diff-lines.sh` 计）：① 准备 PR（本分支，先于任何安装代码）：本块、spec:53 与 `design.md:238` 的措辞修正、夹具抽取（只动测试，无行为变化）；证据：抽取前后 `pnpm test:integration platform/test/deploy-import-script.integration.test.ts` 都通过且用例数相同（抽取前 42），`pnpm check` 退出 0，`openspec validate stage-3-agents-offline-capacity --strict` 退出 0，受信父会话在冻结的 head 上跑 `pnpm lane:vps`，再 `pnpm lane:vps:post`（`platform/test/` 下的非 Markdown 改动，`verify:docker-evidence` 要求车道）；实测 212 行。② 实现 PR（准备 PR 合入后）：`deploy/install.sh`（约 95 行）、安装测试（约 170 行）、夹具加参数（约 15 行）、README（约 3 行），以及 26.3 的勾选；证据为下面的 ①–⑩；原估算约 285 行，按准备 PR 实测比估算多约 25% 计约 360 行。任何一个 PR 实测超过 400 行时停下回到用户，不删用例。
  Sibling surfaces (26.3): `deploy/import.sh` 不改；`package.json:27` 的 `lint:shell` 已含 `deploy/*.sh`；`scripts/check-test-pairing.sh` 不扫描 `deploy/`；`scripts/check-config.mjs` 只读 `platform/src/config.ts` 和 `deploy/compose.yml`（`check-config.mjs:5-37,69-79`），不读脚本，所以安装写 `PLATFORM_IMAGE` 不影响 `pnpm lint:config`；而本任务若往 `.env.example` 加 `PLATFORM_IMAGE`，`lint:config` 会报 `unconsumed PLATFORM_IMAGE`（`check-config.mjs:81-87`），那是 27.1 的事。拒绝未知路径让安装成为包目录树的第二道关（spec:20、`design.md:236` 把包内文件清单只放在 28.2 的一处）：这是有意的报错而不是静默漏拷，之后新增顶层路径的组要同一 PR 改 `install.sh` 的分类，28.2 和第 39 组按此对照。33.1 的升级要做同样的按清单复制、取标签和写两个镜像项，届时复用本任务的实现，不复制（共用方式由第 33 组定，包内若新增文件须经 28.2 列入清单）。
  Must preserve (26.3): `deploy/compose.yml`、`deploy/import.sh`、`.env.example` 和现有部署流程不变；导入测试的用例和断言不变；除下面的已知限制外，包目录不被写入，部署目录里五类路径之外的运营方文件不被改动。已知限制（记在本任务新增的 `deploy/README.md` `## Offline package import` 一节里，不加代码）：安装只检查每个目标的最后一个路径组件，运营方自己放的、作为中间目录的符号链接（例如指向别处的 `docs`）会被跟随，写入可能因此落到部署目录之外，包括包目录。
  Required evidence (26.3):

- ① 红（实现 PR）：只有测试、没有 `deploy/install.sh` 时，`pnpm test:integration platform/test/deploy-install-script.integration.test.ts` 失败并点名脚本不存在；同一提交上导入测试仍全部通过，用例数与准备 PR 相同。
- ② 绿：同一命令通过。全新安装到空目录：退出 0，stderr 为空，stdout 恰为成功行，替身日志恰为三次 `load` 和三次 `image inspect`；部署目录的文件集合恰为五类路径的文件加 `.env`（没有 `images/`、`images.json`、`manifest.sha256`，没有 `*.install.*`），每个文件与包内逐字节相同；模式读回：`deploy/*.sh` 0755（包内 `deploy/import.sh` 是 0644）、其他文件 0644（包内 `docs/INSTALL.md` 0600、`scripts/capacity.mjs` 0755）、新建目录 0755、`.env` 0600；包目录前后的路径、模式和内容摘要相同。
- ③ `.env` 内容，两种形状都用合成文本，不随 27.1 改动仓库的 `.env.example` 而失去覆盖：追加用例取仓库的 `.env.example` 并删掉所有 `^PLATFORM_IMAGE=` 行，`.env` 等于它把 `PLATFORM_USER_IMAGE=` 行换成 `PLATFORM_USER_IMAGE=dsh-team-user:0123456789ab`、末尾追加 `PLATFORM_IMAGE=dsh-team-platform:0123456789ab`；替换用例在同一文本里显式放一行 `PLATFORM_IMAGE=dsh-team-platform:local`，`.env` 就地替换、不追加。期望值由测试从它写进包的 `.env.example` 文本独立算出。
- ④ 已有 `.env`（每项一个表行，退出 1，stderr 恰为 `install: <物理路径>/.env exists; use deploy/upgrade.sh`，`docker` 调用数为 0，部署目录前后的路径、模式和内容摘要相同）：常规文件、悬空符号链接、目录；以及 ② 成功之后原样重跑（幂等）。
- ⑤ 导入前拒绝（退出 1，`docker` 调用数为 0，包目录和部署目录不变）：部署目录就是包目录、部署目录是包目录下的空子目录、包目录在部署目录的 `deploy/` 或 `docs/`；不在包目录里运行。用法（退出 2，打印用法）：零个、两个参数，不存在的路径，文件，以 `-` 开头。
- ⑥ 导入失败：改用户镜像归档一个字节，stderr 恰为 `import: digest mismatch: images/user.tar` 和 `install: import failed; nothing was installed` 两行，退出 1，`docker` 调用数为 0，部署目录为空。
- ⑦ 写入前拒绝（导入已完成，退出 1，部署目录为空）：清单列出并放入 `extra/x.txt` 时点名该路径；去掉 `.env.example` 及其清单行时 `install: missing .env.example`。
- ⑧ 部分失败与恢复：部署目录里 `docs/INSTALL.md` 是一个目录时 `install: not a regular file: docs/INSTALL.md`；`docs/` 为 0555 时 `install: cannot write docs/INSTALL.md`（只在非 root 下运行，同导入测试的 `UNREADABLE`）；两者 stderr 都恰为这一行 `install:` 消息（`cp`、`mkdir`、`mv`、`ln` 自己的诊断不外露，同 #861 对 `find`、`sha256sum` 的处理），都没有 `.env`、没有 `*.install.*`，去掉障碍后重跑以 0 退出。非空部署目录里的运营方文件 `data/keep` 在成功安装后内容和模式不变。`.env` 竞争：用现有的 `PATH` 替身机制放一个替身 `ln`（`mkdir "$2"` 后 `exec /bin/ln "$@"`），安装以 1 退出，stderr 恰为 `install: cannot write .env`，部署目录的 `.env` 是一个空目录（替身建的，安装不删），任何地方都没有 `*.install.*`。
- ⑨ 变异：逐项去掉脚本里的包内部署目录检查、复制路径下的包目录检查、`.env` 检查、未知路径拒绝、非常规文件检查（目录和符号链接各由 ⑧ 的一行覆盖）、`umask 022`、显式 `chmod`（包内模式偏离目标，所以单独去掉它也会被 ② 抓到）、`.env` 的追加分支、`ln` 之后的常规文件检查（只有 ⑧ 的 `.env` 竞争行失败）、该检查失败时删掉 `.env/.env.install.$$`（同一行因 `.env` 不再为空而失败），每次只有对应的用例失败。
- ⑩ `git ls-files -s deploy/install.sh` 为 100755；`pnpm lint:shell` 通过；`pnpm check` 退出 0；`scripts/pr-diff-lines.sh` 的计数 ≤ 400。`deploy/` 和 `platform/test/` 下的非 Markdown 改动不是 docs-only（`scripts/docs-only-diff.sh:49-63`），所以由受信父会话在 giap-vps 跑 `pnpm lane:vps`（含 `pnpm test:docker` 与 `pnpm test:deploy`，`scripts/README.md:100-101`）；不单独要求 `test:deploy`，因为 compose 不变、脚本不被任何车道调用。

Non-goals (26.3): 改 `.env.example` 或 compose（27.1）、`docs/INSTALL.md`（30.1）、打包和包内文件清单（28.2）、升级与回滚（33.1）、真实 `docker load` 和在真实主机上从包安装（第 29、30 组）、填写 `.env` 的其他项、启动 compose、`chown`、安装时重算摘要、删除已加载的镜像或已复制的文件。
Review focus (26.3): 每一种拒绝是否真在第一次写入之前（`.env`、包内部署目录在导入之前，未知路径在复制之前）；`mv` 是否可能落进一个已存在的目录；临时名是否与目标在同一目录；`.env` 是否用 `ln` 落位而不会覆盖；权限是否与包内模式和调用者的 umask 无关；脚本是否在任何地方打印 `.env` 的内容；取标签的 `sed` 是否与 `import.sh:38-40` 的排版一致；夹具移动后导入用例是否逐字未变。

## 27. compose 镜像配置（`deploy/`、`scripts/check-config.mjs`、`platform/test/`）

- [ ] 27.1 compose 三个服务加 `pull_policy: never`；平台和 `documentserver-net` 的镜像改为 `${PLATFORM_IMAGE:?}`；`.env.example` 加 `PLATFORM_IMAGE`；`scripts/check-config.mjs` 把它归为 compose 插值的 `PLATFORM_*` 例外（与 `DOCUMENT_SERVER_JWT_SECRET` 同类）；共享夹具 `platform/test/deployment-compose-fixture.ts` 显式设置 `PLATFORM_IMAGE` 并在 `compose up` 前确认本地已有 Document Server 镜像；更新 `deploy/README.md`、`docs/DEPLOY.md` 的启动步骤；验证：`pnpm lint:config` 通过，giap-vps `pnpm test:deploy` 通过，本机 `pnpm test:stack` 通过；缺 `PLATFORM_IMAGE` 时 `compose up` 在创建任何容器和网络之前失败，缺平台镜像时以非零状态失败且没有容器，缺 Document Server 镜像时以非零状态失败、点名该镜像、不拉取（此时可能已有容器被创建；与 `specs/deployment/spec.md:43-46` 一致）

Suggested fixture level: expanded - 改生产部署配置、配置清单规则和两条部署车道共用的夹具
Minimal mergeable slice: atomic - compose、配置检查和共享夹具同一 PR，否则两条车道在插值时失败

Risk packs (27.1): fixture level expanded（与 issue 建议一致）。selected - Config（`.env.example` 新必填项；`lint:config` 的分类规则；Compose 加载交付文件的命令都要插值：`up` 总是加载；`down`、`exec` 只在没有项目名可退回时加载）、Release / packaging（`pull_policy: never` 决定部署主机会不会访问镜像仓库；26.3 的安装和第 33 组的升级都写这一项）、Legacy compatibility（BREAKING：阶段 2 的 `.env` 没有 `PLATFORM_IMAGE`，任何 compose 命令都会失败；从检出目录在线部署时，Document Server 镜像不再被自动拉取）、共享测试夹具（`deployment-compose-fixture.ts` 是所有部署车道（`test:deploy`、`test:stack`、custody `test:docker` 的部署用例、`test:model`）共用的 compose 入口）、Error handling（两种缺失各自在哪一步失败、留下哪些资源）。not selected - Auth、Schema、数据迁移、运行时平台代码（`platform/src/` 不改；`config.ts` 不读也不枚举 `PLATFORM_*` 键，`.env` 里多一项对 `pnpm dev` 没有影响）、Public API、关键路径（不碰 `platform/src/orchestrator/`、`images/`）。
Governing invariant (27.1): 交付的 compose 里，平台和 `documentserver-net` 的镜像只来自 `.env` 的 `PLATFORM_IMAGE`，三个服务都不拉取镜像。`PLATFORM_IMAGE` 缺失或为空时，加载交付文件的 compose 命令（`up`，以及没有项目名可退回时的 `down`、`exec`）都在加载项目（插值）时以 1 退出并点名该变量；这时还没有调用 Docker API，所以没有网络、没有容器。本地缺镜像时，`up` 以非零状态退出，错误点名缺的镜像，不访问镜像仓库。两条部署车道经共享夹具以显式的 `PLATFORM_IMAGE` 启动；夹具在任何读取交付 compose 文件的 `compose up`（含 TLS 代理的 `up`）之前确认 Document Server 镜像（替身或交付值）已在本地，否则不执行这些 `up`。`compose version --short`（`deployment-fixture.ts:68-70`）不读文件，不受此约束，可以更早。
Build shape (27.1):

- 现状：
  - compose 有三个服务：`platform`（`deploy/compose.yml:2-54`）、`documentserver-net`（`:55-76`）、`documentserver`（`:77-124`），都没有 `pull_policy`。平台和 `documentserver-net` 写死 `image: dsh-team-platform:local`（`:3`、`:58`）。`documentserver-net` 持有 Document Server 的网络命名空间（#624，`:55-56`）：它以 root 加 `NET_ADMIN` 运行平台镜像里的 `/app/deploy/document-server-net.sh`（`:60-64`，`platform/Dockerfile` 只复制这一个脚本），所以与平台共用一个镜像。`documentserver` 以 `network_mode: service:documentserver-net` 加入它，并等它 healthy（`:80-84`）。
  - Document Server 只按标签 `onlyoffice/documentserver:9.4.0` 引用（`:78`），仓库里没有它的摘要。design 决定 16 的「固定 index 摘要」只用于 28.2 打包时拉取（`design.md:219,242`）；导入后按镜像 ID 核对（`deploy/import.sh:111`）。compose 不改用摘要引用：`docker load` 之后有没有 RepoDigest 取决于镜像存储（`design.md:242`）。
  - `dsh-team-platform:local` 只由部署文档里的手工构建产生（`docs/DEPLOY.md:49-52`）。在 `openspec/` 之外，用到这个标签的只有 compose 的两行、`deploy/README.md:9`、`docs/DEPLOY.md:50,52,329`，以及断言交付文件内容的 `platform/test/deployment-compose-fixture.integration.test.ts:176`（`git grep`）。车道都不用它：
    - VPS 车道在本机构建 `dsh-team-test-<run>:<role>`（`scripts/vps-lane-build.mjs:22,145`），部署夹具在 giap-vps 上把它装载为 `dsh-team-test-<runId>:platform`（`platform/test/deployment-fixture.ts:72-99`，`scripts/verification-image.mjs:72`）；
    - 本机全栈车道自己构建同样格式的标签（`platform/test/platform-stack.stack.test.ts:652-654`，`deployment-compose-fixture.ts:15-40`）。
    - 两条车道都把镜像 ID 交给 `writeComposeConfiguration`，由覆盖文件替换这两个服务的 `image`（`deployment-compose-fixture.ts:142-153`）。
    - `pnpm e2e`（`scripts/e2e.sh`）不用 compose，也不构建平台镜像。
    - 调用 `writeComposeConfiguration` 的恰好是：`deployment-fixture.ts:111`（`test:deploy` 的两个文件，`package.json:43`）、`deployment-document-server.docker.test.ts:134`（JWT 拒绝用例）、`platform-stack.stack.test.ts:667`（`test:stack`，`package.json:44`），以及夹具自己的集成测试。经 `withDeployment`、也就是经 `deployment-fixture.ts:111` 走这个夹具的还有：custody `test:docker`（例如 `deployment-audit-stop.docker.test.ts:83-92`，以及 `deployment.docker.test.ts` 的 TLS 用例），由车道覆盖；`test:model` 的 `deployment-isolation.model.test.ts:54`（经 `configureDeployment`），与 `test:deploy` 共用这条代码路径，27.1 不跑它（见证据 ⑥）。
  - 车道里每次 `up` 都带 `--no-build --pull never`（`deployment-fixture.ts:144,166`、`platform-stack.stack.test.ts:682`、`document-server-net-fixture.ts:281`、`deployment-tls-fixture.ts:112-120`、`deployment-document-server.docker.test.ts:156`）。CLI 的 `--pull` 会覆盖每个服务的 `pull_policy`（Compose v2.33.1 `cmd/compose/create.go:146-155`：只在显式给出 `--pull` 时改写；不给时保持各服务自己的 `pull_policy`），所以车道测不到文件里的 `pull_policy`。没有任何服务有 `build:`，`--no-build` 对交付的 compose 不起作用。
  - `scripts/check-config.mjs`：
    - 平台类只比对 `config.ts` 的字面读取（`:5-37`、`:95`）。compose 只收集 `DEPLOY_*` 和 `DOCUMENT_SERVER_*` 的插值（`:69-79`，正则在 `:74`），`PLATFORM_*` 的插值一律不计。
    - `DOCUMENT_SERVER_JWT_SECRET` 的「例外」不是按名字列出的例外：`DOCUMENT_SERVER_` 这一类直接用平台读取与 compose 插值的并集来比对（`:97-98`）。
    - 所以只给 `.env.example` 加 `PLATFORM_IMAGE` 会报 `config inventory: unconsumed PLATFORM_IMAGE`（`:81-88`）。
    - `scripts/test-guardrails.sh:1242-1248` 已有各类 `unused` 拒绝行，`expect_reject` 每行之后都会 `restore`（`:104-124`）；还没有 compose 专用 `PLATFORM_*` 的行。
- Compose 语义。核对了 Compose v2.33.1 和当前 v5.8.1 的源码，两者在这里相同；v2.33.1 是仓库要求的最低版本（`deploy/README.md:15`、`scripts/test-stack-prerequisites.mjs:8`）。仓库没有记录 giap-vps 的确切版本，`deployment-fixture.ts:68-70` 只确认 `compose version --short` 能运行。
  - 缺 `PLATFORM_IMAGE`，或它为空（`:?` 对两者一视同仁）：compose-go v2.4.8 加载项目时插值失败，以 1 退出，消息为 `error while interpolating services.<platform|documentserver-net>.image: required variable PLATFORM_IMAGE is missing a value`（`template/template.go:65-70`、`interpolation/interpolation.go:126`）。`${PLATFORM_IMAGE:?}` 不带说明文字，所以消息没有 `: <reason>` 后缀；路径里出现哪个服务不固定。这一步早于任何 Docker API 调用，所以没有网络、没有容器。各命令：`up` 经 `WithServices` 调 `ToProject`（`cmd/compose/compose.go:169-176`、`up.go:126`），没有回退，总是失败。给了 `-f` 的 `down`、`ps` 经 `projectOrName` 加载文件（`compose.go:239-255`、`down.go:81`、`ps.go:95`）；加载失败时如果环境变量 `COMPOSE_PROJECT_NAME` 已设置，就退回按项目名运行，不失败（`compose.go:243-249`），否则失败。`exec` 经 `toProjectName`（`compose.go:257-272`、`exec.go:85`），有 `--project-name` 或 `COMPOSE_PROJECT_NAME` 时不读文件、不失败，否则失败；所以 `deploy/README.md:21` 的管理员命令（两者都没有）会失败。`platform/test/docker-command.ts:86-88` 的 `REQUIRED_VARIABLE` 只投影变量名，两种路径都能匹配。
  - 缺镜像：`pull_policy: never` 只让 `pullRequiredImages` 跳过该服务（`pkg/compose/pull.go:291-306`），`ensureImagesExists` 不会因本地缺镜像报错（`pkg/compose/build.go:260-313`）。compose 随后先建项目网络（`create.go:84-92`），再按依赖顺序逐个 `ContainerCreate`（`convergence.go:95-110,687-690`）；daemon 以 `Error response from daemon: No such image: <ref>` 拒绝。结果分两种：
    - 缺平台镜像：`platform` 和 `documentserver-net` 都建不出来，依赖后者的 `documentserver` 不会被创建；没有容器，但项目网络已经建好。
    - 只缺 Document Server 镜像：`platform` 和 `documentserver-net` 的容器可能已经创建（`Created`，未启动），然后 `up` 才失败。
    - 与规范对齐（父会话决定）：27.1 任务行原写「缺镜像或缺 `PLATFORM_IMAGE` 时 `compose up` 在创建容器前失败」，对只缺 Document Server 镜像的情况 compose 做不到，已按 spec「缺少镜像时启动」（`specs/deployment/spec.md:43-46`：非零退出、点名镜像、不拉取）改为三种情况分述。每条的依据：缺 `PLATFORM_IMAGE` 时无网络无容器，依据 compose-go `template/template.go:65-70`、`interpolation/interpolation.go:126` 和 Compose `create.go:84-92`（插值在建网络之前）；缺平台镜像时零容器，依据 `convergence.go:95-110`（按依赖顺序，`documentserver` 要等 `documentserver-net`）和 `:687-690`（`ContainerCreate` 失败即返回）；缺 Document Server 镜像时不拉取、点名镜像，依据 `pull.go:291-306` 和 `build.go:260-313`，可能已有容器，依据 `create.go:84-109` 和 `convergence.go:95-110`。车道仍由夹具预检在 `up` 之前失败，部署文档仍要求先 inspect 三个镜像（见下）。
- `deploy/compose.yml`：三个服务各在自己的 `image:` 下一行加 `pull_policy: never`；`:3`、`:58` 改为 `image: ${PLATFORM_IMAGE:?}`，与 issue 和 `design.md:210` 一字不差，不加说明文字。其他行不变。
- `.env.example`：在 `PLATFORM_USER_IMAGE=dsh-team-user:local`（`:18`）之后插入下面五行。最后一行是顶格的有效赋值，不是注释：

  ```
  # Compose-only: the platform and documentserver-net image; the platform never reads it. Unset or
  # empty fails compose up (and down or exec with no project name to fall back on) before anything.
  # Compose never pulls (pull_policy: never): build, load or pull all three images first. The
  # offline install writes the package tag dsh-team-platform:<sha12> here.
  PLATFORM_IMAGE=dsh-team-platform:local
  ```

  - 取值与 `:18` 的 `dsh-team-user:local` 和 `docs/DEPLOY.md:50` 的构建标签一致，检出目录照原样复制就能启动。
  - 赋值行必须顶格：写成注释时 `parseEnv` 读不到，`lint:config` 会报 `undocumented`；26.3 的安装也会因此走追加分支。PR #870 `deploy/install.sh:22-24,87-89` 的逻辑是：有 `^PLATFORM_IMAGE=` 行就就地换成包的标签，没有就追加一行。
  - 本任务与 #870 互不依赖，谁先合入都对：#870 的证据 ③ 已用合成文本覆盖两种形状（26.3 证据 ③）。

- `scripts/check-config.mjs`：
  - `:74` 的正则改为 `/\$(?:\{((?:DEPLOY|DOCUMENT_SERVER)_[A-Z0-9_]+|PLATFORM_IMAGE)(?=[:?+\-}])|((?:DEPLOY|DOCUMENT_SERVER)_[A-Z0-9_]+|PLATFORM_IMAGE(?![A-Z0-9_])))/g`。它只多收字面名 `PLATFORM_IMAGE`：花括号形式靠原有的前瞻，裸 `$NAME` 形式靠 `(?![A-Z0-9_])`，防止把 `PLATFORM_IMAGE_X` 截短成它。
  - `:95` 改为 `compare('PLATFORM_', new Set([...reads, ...compose]), example)`。`:97` 的注释改为同时说明两件事：`DOCUMENT_SERVER_JWT_SECRET` 两边都计；`PLATFORM_IMAGE` 是唯一只由 compose 插值的 `PLATFORM_*`。成功消息（`:101-103`）不变。不加「平台不得读取」的检查：spec 只要求把它计为已消费（`spec.md:61`）。
  - `scripts/test-guardrails.sh` 在 `:1223` 之后加三条拒绝行，改文件的写法照现有行（node heredoc 或 `echo >>`）。`:138` 的接受行不变。
    - ① compose 里两处 `${PLATFORM_IMAGE:?}` 换成字面 `dsh-team-platform:local`，应报 `unconsumed PLATFORM_IMAGE`：例外绑在插值上，不是一份名单。
    - ② 删掉 `.env.example` 的 `PLATFORM_IMAGE=` 行，应报 `undocumented PLATFORM_IMAGE`。
    - ③ `.env.example` 加 `PLATFORM_IMAGE_TAG=sentinel`，compose 末尾加 `    x-inventory: ${PLATFORM_IMAGE_TAG:?}`，应报 `unconsumed PLATFORM_IMAGE_TAG`：例外只有这一个名字，不是 `PLATFORM_*` 或 `PLATFORM_IMAGE*` 前缀。
- `platform/test/deployment-compose-fixture.ts`：
  - `ComposeConfiguration.platformImage` 改为 `string | null`，注释写明 `null` 只给拒绝用例用，这时 env 文件里没有这一行，示例的默认值也去掉。env 对象在 `PLATFORM_USER_IMAGE`（`:121`）后加 `PLATFORM_IMAGE: configuration.platformImage`，为 `null` 时 `delete`（同 `:131-132` 对 JWT 的写法）。必须显式设置，因为 env 由 `.env.example` 展开而来（`:113-114`），不设就会带进示例的 `dsh-team-platform:local`。
  - 覆盖文件里 `platform` 和 `documentserver-net` 去掉 `image`，只留 `labels`（`:146-147`）。这样镜像只经 `${PLATFORM_IMAGE:?}` 一条路进入，车道真正走交付的插值；`deployment-observer-fixture.ts:205` 核对平台容器的 `Image`，就是证明。`documentserver` 替身的 `image` 不变（`:76-78`）。
  - 新增导出函数 `requireDocumentServerImage(command, configuration)`，`configuration` 取 `Pick<ComposeConfiguration, 'repositoryRoot' | 'documentServer'>`：
    - `command` 是返回 `DockerCommandResult` 的 `lifecycle.commandAsync`，不是 `DockerOutput`，因为要区分「镜像不存在」和其他失败。
    - 要核对的镜像是 `configuration.documentServer?.image`；没有替身时读交付 compose 的 `services.documentserver.image`，照 `document-server-net-fixture.ts:146-157` 用 `yaml` 解析，不新增字面量。
    - 执行 `image inspect --format {{.Id}} <ref>`。经 `isAbsentResource`（`docker-command.ts:327`）判为不存在时抛 `Document Server image <ref> is not local; compose never pulls it`；其他非零结果抛 `Document Server image presence unproven`。
    - 先查再 `up` 的理由：车道带 `--pull never`，缺镜像时 compose 已经建好网络，可能还建了平台和防火墙容器（见上）；错误也只会投影成 `compose-failure: image-missing`（`docker-command.ts:103-116`）。预检给出点名镜像的错误，也不留资源。
    - `writeComposeConfiguration` 仍不碰 Docker：它的集成测试和 JWT 拒绝用例都依赖这一点。
  - 恰好两个调用处，都紧跟在 `writeComposeConfiguration` 之后：
    - `deployment-fixture.ts` 的 `local-configuration` 步骤末尾（`:111-126` 之后、`:127` 之前），不新增 setup 阶段名。`compose-creation` 的闭包里没有 `configuration`，所以不放在那里；改为在 `local-configuration` 里先把传给 `writeComposeConfiguration` 的对象存成一个常量，再把它连同 `lifecycle.commandAsync` 交给预检，替身 `{ image: imageId, fontsDir }` 就在其中。这样预检早于 `scenario-preparation`：TLS 部署在那一步经 `prepareTlsDeployment` 先 `up -d --no-deps … proxy`（`deployment-tls-fixture.ts:112-121`，由 `:173-178` 调用），`deployment-setup-lifecycle.integration.test.ts:549-552,583` 把 `up` 的顺序钉为 `[proxy, stack]`。代理的 `up` 带 `--no-deps proxy`，本身不需要 Document Server 镜像；但它读取交付文件，按不变量预检也在它之前，选在这里正好做到。
    - `platform-stack.stack.test.ts` 在 `:667-680` 之后、`:681` 的 `submitted = true` 之前，同样先存配置对象再预检（预检失败时还没有 compose 资源，不触发 `:694` 的平台排空）。
    - 不在 `recreateDeployment`（`deployment-fixture.ts:166`）和 `document-server-net-fixture.ts:281` 里调用：这些都发生在同一部署已经起来之后。
    - `deployment-document-server.docker.test.ts` 的拒绝用例有意绕过它，因为要证明的是 compose 自己的行为。
    - 本机车道在创建资源前已查过同一镜像（`scripts/test-stack.mjs:154`、`scripts/test-stack-prerequisites.mjs:91-96`），这一处保留：它是创建资源前的前置条件，预检则是共享夹具在任何读取交付文件的 `up` 之前守住的不变量。
- `platform/test/deployment-document-server.docker.test.ts`：
  - 拒绝用例（`:114`）改成表驱动：现有 JWT `unset`、`empty` 两行，再加一行「缺 `PLATFORM_IMAGE`」（JWT 照常生成，`platformImage: null`）。新行的断言与 JWT 两行相同：结果为 `{status: 1, stdout: '', stderr: 'required variable PLATFORM_IMAGE is missing a value'}`；三个固定名容器和项目网络都不存在；两个标签过滤都为空（`:159-196`）。
  - 同一用例最后加「缺镜像」一步：
    - `platformImage` 为 `127.0.0.1:9/dsh-team-test-<runId>:absent-platform`，`documentServer` 替身为 `127.0.0.1:9/dsh-team-test-<runId>:absent-documentserver`（加一个自有的空字体目录），三个服务都不指向公网仓库里的镜像；命令为 `[...compose, 'up', '-d', '--no-build']`，不带 `--pull`，让文件里的 `pull_policy` 生效。
    - 经有界的 `commandAsync` 断言结果为 `{status: 1, stdout: '', stderr: 'Web Docker operation failed\ncompose-failure: image-missing'}`，三个固定名容器都不存在，两个标签过滤都为空。项目网络这时已由 compose 建出，它已登记、由清理删除，不做断言。
    - 用回环端口 9 上的仓库名，是为了让断言真能咬住：没有 `pull_policy` 时 compose 会去拉它，连接被拒，类别是 `unknown`。如果用 `docker.io` 上的名字，会得到 `pull access denied`，它同样落进 `image-missing`，分不出拉没拉，还会让 giap-vps 访问公网仓库。
  - 第一个用例（`:50`）加一条断言：防火墙容器的 `Image` 等于 `deployment.observation.imageId`（spec「换用另一版本」：两个服务都用 `PLATFORM_IMAGE`）。
- `deployment-setup-lifecycle.integration.test.ts` 的替身 daemon 只按标签认镜像（`:166-178`），而替身 Document Server 的镜像是构建出来的 ID。要让 `image inspect sha256:<b…>` 能按 ID 答出「存在」（加几行），否则预检会让现有用例失败。预检在 `local-configuration` 里执行，所以 TLS 用例里替身的调用顺序变为：`image inspect <ID>` 先于两次 `up`；`:549-552,583` 只过滤 `up`，顺序断言 `[proxy, stack]` 不变。在这个替身上加一条断言：第一次 `compose … up` 之前恰有一次对构建 ID 的 `image inspect --format {{.Id}}`。`deployment-setup-account.integration.test.ts` 的替身也对 `image inspect` 答「不存在」（`:57-89`），但它直接构造 `Deployment`，不经 `startDeployment`，不受影响；其他经替身驱动 `withDeployment` 的集成测试没有（`git grep`）。
- 文档。BREAKING 写在这里，也写在 PR 描述 Summary 的第一条：
  - `docs/DEPLOY.md`：
    - §2（`:49-52`）在两次构建之后加 `docker pull onlyoffice/documentserver:9.4.0`，`image inspect` 一行也加上它，并写明 compose 不拉取：缺任何一个镜像时 `up` 以 `No such image` 失败；只缺 Document Server 时平台和防火墙容器可能已被创建但未启动，所以先 inspect 三个镜像。
    - §3 表在 `PLATFORM_USER_IMAGE` 行（`:100`）前加 `PLATFORM_IMAGE` 行：填 `dsh-team-platform:local`（§2 的构建标签），Compose 专用，平台不读。
    - §3 表后加一段「破坏性部署变更」：已有部署（含阶段 2 检出目录）在下一次运行加载交付文件的 compose 命令（`up`；没有设置 `COMPOSE_PROJECT_NAME` 时的 `down`；既没有 `--project-name` 也没有 `COMPOSE_PROJECT_NAME` 的 `exec`，例如 `deploy/README.md:21` 的管理员命令）之前，必须在 `.env` 加 `PLATFORM_IMAGE=dsh-team-platform:local`（或实际的平台镜像标签），否则命令以 `required variable PLATFORM_IMAGE is missing a value` 失败；Document Server 镜像也不再被自动拉取。
    - spec 要求的「升级脚本写入、回滚换回旧标签」（`spec.md:27`）由第 33 组负责：33.1 的升级在 `.env` 写入或新增 `PLATFORM_IMAGE`（tasks.md:755），33.3 在 `docs/DEPLOY.md` 新增升级与回滚章节（tasks.md:757）。本任务不提还不存在的脚本（交接见 Non-goals）。
  - `deploy/README.md:9` 改为：消费 `PLATFORM_IMAGE` 指定的平台镜像（检出目录构建的是 `dsh-team-platform:local`）和配置的用户镜像，三个服务都设 `pull_policy: never`；再加一句 BREAKING。`:11` 描述 Document Server 的地方加上「必须已在本机」。
  - `deploy/README.md:23`（`test:deploy` 的说明）加一句：车道以显式的 `PLATFORM_IMAGE` 起栈，并在任何读取交付文件的 `up` 之前确认 Document Server 镜像已在本地。
  - `deploy/README.md:47`（`## Evidence required: Compose deployment`）加上：拒绝用例新增的 `PLATFORM_IMAGE` 一行、不带 `--pull` 的缺镜像一步（`image-missing`、零容器），以及防火墙容器 `Image` 等于平台镜像 ID 的断言。
  - `platform/README.md:22` 的「explicitly namespaced Compose-only inputs」改为允许一个具名例外：Compose 专用输入按 `DEPLOY_*` 命名空间区分，唯一例外是 `PLATFORM_IMAGE`。
  - `platform/README.md:24` 的三类消费者改为：平台字面读取的 `PLATFORM_*`，加上 compose 插值的 `PLATFORM_IMAGE`（唯一只由 compose 消费的 `PLATFORM_*`）。
  - `AGENTS.md:110` 和 `.env.example:4` 的启动命令不变。
- PR split（父会话决定：两个 PR 依次合入，不加豁免标签；行数按 `scripts/pr-diff-lines.sh` 计）：① fixture PR（本分支 `claude/issue-826-compose-image`，只改 `tasks.md`，属 docs-only，不需要车道；先例 #866）：本块和 27.1 任务行的对齐，实测 `pr-diff-lines` 计数见该 PR。② 实现 PR（① 合入后另开新分支）：compose、配置检查和共享夹具同一 PR（契约 atomic），加上测试、文档和 27.1 的勾选；估算约 260 行（compose 7、`.env.example` 5、`check-config.mjs` 6、护栏 20、夹具 38、夹具集成测试 82、`deployment-fixture.ts` 7、全栈用例 4、setup 替身及其断言 9、Document Server 部署用例 55、三份文档 25、勾选 2），按 26.3 实测比估算多 25% 计约 325 行。合成一个 PR 约 440 行，超过 400，所以必须分开。任何一个 PR 实测超过 400 行时停下回到用户，不删用例。
  Sibling surfaces (27.1): 下列测试断言同 PR 改：`deployment-compose-fixture.integration.test.ts:176` 断言交付文件里 `documentserver-net` 的镜像是 `dsh-team-platform:local`，`:96-104` 断言覆盖文件含两个 `image`。同一标签还有几处字面量：`scripts/test-stack-prerequisites.mjs:10` 的 `DOCUMENT_SERVER_IMAGE`、`deploy/import.sh:111`、`platform/test/deploy-package-fixture.ts:21`、`platform-stack.stack.test.ts:223`，都不改（导入和包夹具属第 26 组，去重不在本任务）。`deploy/import.sh` 和 PR #870 的 `install.sh` 都不读 compose。`docker-command.ts` 的投影和类别不改。`docs/LOCAL_STACK.md:21` 已写明车道不拉取，不改。
  Must preserve (27.1): 车道 `up` 的参数（`--no-build --pull never`）不变；JWT 拒绝行的断言和 setup 证据的阶段名不变；`writeComposeConfiguration` 不调 Docker；`platform/src/` 不改；平台、防火墙和 Document Server 容器的其余配置（名字、权限、健康检查、挂载、`gw_priority`）不变；`docker-command.ts` 只输出变量名或固定的类别码，不外露 compose 原文。
  Required evidence (27.1):

- ① 红（`integration` 项目，本机）：先只改测试，`pnpm test:integration platform/test/deployment-compose-fixture.integration.test.ts` 应失败。新断言是：
  - 交付文件：三个服务的 `pull_policy` 为 `never`，平台和防火墙的 `image` 为 `'${PLATFORM_IMAGE:?}'`（替换 `:176`）。
  - env 文件：恰有一行 `PLATFORM_IMAGE="sha256:platform"`；`platformImage: null` 时没有这一行。覆盖文件：两个服务只有 `labels`。
  - `requireDocumentServerImage`，用记录调用的替身：
    - 没有替身时只调一次 `image inspect --format {{.Id}} onlyoffice/documentserver:9.4.0`。这一例直接调用预检并传入仓库根 `root`（`deployment-compose-fixture.integration.test.ts:12`）作为 `repositoryRoot`：`configure()` 的临时目录只复制了 `.env.example`（`:33`），没有 `deploy/compose.yml`。期望值取基线钉定的版本（`docs/REQUIREMENTS_BASELINE.md:71`），不从 compose 读。
    - 有替身时核对替身的 ID。
    - 镜像不存在时以点名镜像的消息拒绝；非零但不是「不存在」时以 `presence unproven` 拒绝。
    - 以上各种情况都没有 `compose` 调用。
- ② 红（配置规则，本机）：
  - compose 和 `.env.example` 已改、`check-config.mjs` 未改时，`pnpm lint:config` 以 1 退出，stderr 为 `config inventory: unconsumed PLATFORM_IMAGE`。
  - 三条新护栏行各自在一个变异上失败（手工逐行执行并记录）：未改的 `check-config.mjs` 让 ② 行失败；把正则里的 `PLATFORM_IMAGE` 改成 `PLATFORM_[A-Z0-9_]+` 让 ③ 行失败；把 `:95` 改成 `new Set([...reads, 'PLATFORM_IMAGE'])` 让 ① 行失败。
- ③ 绿（本机）：上述集成测试和 `deployment-setup-lifecycle.integration.test.ts` 通过；`pnpm lint:config` 输出 `Configuration inventories match: …`；`pnpm test:guardrails` 通过，三条新行都是 PASS；`pnpm check` 退出 0。
- ④ giap-vps：受信父会话在冻结的 head 上跑 `pnpm lane:vps <label> <sha> <branch>`（包含 custody `pnpm test:docker` 和 `pnpm test:deploy`，`scripts/README.md:100-101`），再跑 `pnpm lane:vps:post`。要求 `test:deploy` 通过：
  - 部署用例以构建出的镜像 ID 作为 `PLATFORM_IMAGE` 起栈，观察绑定到这个 ID（`deployment-observer-fixture.ts:205`），防火墙容器也是同一个 ID。
  - 拒绝用例三行（JWT 两行、`PLATFORM_IMAGE` 一行）各自以 1 退出，投影恰为对应变量，零容器、零网络。
  - 缺镜像一步投影为 `image-missing`，零容器。
  - VPS 用例的红不单独跑车道（父会话决定；先例 #786：观察器的版本来源只能在 Docker 里证明为绿）。红由源码论证，并由 ①、② 的三处本机真实红支撑：在改动前的源码上（compose 写死 `dsh-team-platform:local`、没有 `pull_policy`，覆盖文件仍写 `image`），「缺 `PLATFORM_IMAGE`」一行的 `up` 不会插值该变量，不可能得到投影 `required variable PLATFORM_IMAGE is missing a value`；「缺镜像」一步没有 `pull_policy: never`，按默认的 missing 策略会去拉 `127.0.0.1:9/…`（`pull.go:297-301`），连接被拒，类别为 `unknown` 而不是 `image-missing`。
- ⑤ 本机：受信父会话跑 `pnpm test:stack` 并通过，即交付的 Document Server 经预检后照常启动（`platform-stack.stack.test.ts:223`）。
- ⑥ PR：
  - `scripts/pr-diff-lines.sh origin/main HEAD` ≤ 400。
  - PR 描述 Summary 第一条写 BREAKING（部署）：已有部署必须先在 `.env` 加 `PLATFORM_IMAGE`，才能运行 `up`，以及没有项目名可退回时的 `down`、`exec`；Document Server 镜像不再被自动拉取。
  - `## Runtime evidence` 写出 ①–⑤ 的命令、退出码和相关输出。
  - 写明没有测试的部分：真实部署「不访问仓库」的 `docker events` 证明属第 29 组；只缺 Document Server 镜像时 compose 的行为只有源码分析支持；`test:model`（`deployment-isolation.model.test.ts:54`）与 `test:deploy` 共用 `withDeployment` 这条代码路径，27.1 不跑它，本任务没有授权也不计划任何模型运行。

Non-goals (27.1): 离线包、导入、安装、升级和回滚脚本（第 26、28、33 组；33.1 的升级在 `.env` 写入 `PLATFORM_IMAGE`，tasks.md:755）；升级文档交给 33.3（tasks.md:757）：已有部署对 `PLATFORM_IMAGE` 这一破坏性变更的升级处理，以及 `spec.md:27` 的「回滚换回旧标签」，本任务不改 33.3 本身；Document Server 的摘要钉定（28.2）；用 `docker events` 证明真实部署不拉取（第 29 组）；让 `config.ts` 读取 `PLATFORM_IMAGE`；合并 `onlyoffice/documentserver:9.4.0` 的多处字面量；改 `docker-command.ts` 的投影或类别。
Review focus (27.1): 正则是否只多收了字面名 `PLATFORM_IMAGE`（`${PLATFORM_IMAGE_X}`、裸 `$PLATFORM_IMAGEX` 都不算）；`.env.example` 的新行是否顶格有效，与 #870 的 `sed` 和 `append` 对得上；夹具是否显式写入（不继承示例值），覆盖文件里是否不再有平台和防火墙的 `image`；预检是否核对实际生效的镜像（VPS 上是替身，本机是交付值），是否位于 `local-configuration` 末尾、早于 `scenario-preparation` 里 TLS 代理的 `up` 和所有读取交付文件的 `up`（`compose version` 除外）；缺镜像那一步是否真的没带 `--pull`；拒绝用例是否在断言之前独立证明了零容器；文档的 BREAKING 是否准确：`up` 总失败，`down`、`exec` 只在没有项目名可退回时失败；缺镜像那一步三个服务的镜像是否都在回环仓库下。

## 28. 离线打包（`scripts/`）

依赖：第 26、27 组。

- [ ] 28.1 把 VPS 车道的 amd64 构建步骤抽成 `scripts/vps-lane.mjs` 与打包共用的函数（不复制实现），车道行为不变；验证：`pnpm test:integration platform/test/vps-lane.integration.test.ts` 通过
- [ ] 28.2 `scripts/offline-pack.mjs` 和根脚本 `offline:pack`：用 28.1 的函数构建，镜像标签为 `dsh-team-platform:<sha12>`、`dsh-team-user:<sha12>`，按固定 index 摘要拉 Document Server，按 design 决定 16 的目录树和单一的包内文件清单写出包，写 `images.json`（排版逐字节等于第 26 组契约，`manifest`、`config` 从归档读出）和 `manifest.sha256`，拒绝短 sha 和缺字体；之后新增包内文件的组在同一 PR 把它加入该清单；`scripts/README.md` 写入新命令（用户决定 2026-11-29：不写入 `AGENTS.md`）；验证：`pnpm test:integration platform/test/offline-pack.integration.test.ts` 覆盖参数拒绝和目录树断言，`pnpm lint:agents` 通过，本机对一个提交打包后 `deploy/import.sh --verify-only` 通过

Suggested fixture level: expanded - 新的发布脚本，改动共享的车道构建代码
Minimal mergeable slice: 28.1 单独合入（纯重构，车道用例保持绿）

Risk packs (28.1): fixture level expanded（与 issue 建议一致）。selected - 共享验证入口（`buildImages` 是 `pnpm lane:vps` 的构建步骤，车道产出 `pnpm verify:docker-evidence` 所读的 `dsh-team/docker` 状态；改坏它，每个 PR 的车道都失败或用错镜像）、Release / packaging（28.2 的平台和用户镜像由同一函数产出，标签和 label 决定归档里的标签和配置摘要）、Error handling（失败路径上删掉本次标签、清掉构建和运行目录的行为不变）。not selected - Auth、Schema、Config、运行时平台代码（`platform/src/` 不改）、关键路径（不碰 `images/`、`platform/src/orchestrator/`）、远端步骤（上传、prepare、custody、围栏不改）。
Governing invariant (28.1): 改动前后，车道经 `buildImages` 发出的本地 `docker` 调用相同（buildx、`image inspect`、`save`、`image rm` 的参数和顺序，三次并发 buildx 之间不计顺序），`summary.json` 的 `images`、上传的 `hashes.json`、拒绝消息和清理结果都相同；函数仍构建平台、用户、浏览器三个角色，只按调用方给的标签和 label 构建，自身不带车道专用的命名或 label；仓库里只有这一份构建实现。
Build shape (28.1):

- 现状：构建步骤早已是独立模块，不在 `vps-lane.mjs` 里。`scripts/vps-lane-build.mjs:145-187` 导出 `buildImages({ root, sha, build, run })`；车道只在 `vps-lane.mjs:23` 导入，在 `:261-267` 先打印 `build images from <sha>` 再调用（`run` 为 `randomUUID()`），返回值原样写进 `summary.images`（`:268`），`hashes.json` 里三个归档的摘要取自返回值（`:277-280`）。函数依次：
  - 建 0700 的 `build`（`:146`）；`git archive <sha>` 写 `source.tar` 并解到 `source/`（`:147-154`）；按浏览器 Dockerfile 的 `COPY --from=browser-runtime` 建 `browser-context/`（`:39-48`、`:155`）；两处有其他人不可读的条目即拒绝（`:25-36`、`:156-160`）。
  - 三个角色并发 `docker buildx build --platform linux/amd64 --load --progress=plain --label dsh-team.test-run=<run> --label dsh-team.source-sha=<sha> -t dsh-team-test-<run>:<role> <-f、--build-context 和上下文>`，cwd 为 `source/`，日志写 `build-<role>.log`，任一失败即以 `image build failed: <roles>` 加日志尾部拒绝（`:74-106`，参数 `:81-95`，各角色参数 `:50-65`；插件上下文来自未排序的 `readdirSync`，`:51-53`）。
  - 逐个角色 `image inspect --format {{.Id}}|{{.Os}}/{{.Architecture}} <tag>`，不是 `linux/amd64` 即拒绝；`save --platform linux/amd64 -o ../<role>-image.tar <tag>`（cwd 为 `source/`）；算归档 sha256（`:164-180`）。再对平台和浏览器归档核对 `LAYER_MODES` 的层内模式（`:13-20`、`:109-133`、`:181-182`）。`finally` 逐个 `image rm` 本次三个标签（`:136-139`、`:184-186`）。
- 车道专用、移到车道调用处：`dsh-team-test-<run>:<role>` 命名（`:22`）和 `dsh-team.test-run` label（`:88-89`）：label 写进镜像配置，包内镜像若带它，生产镜像的配置摘要里就有一个测试运行号；工具链钉定（含 `CHROME_VERSION`：`vps-lane.mjs:103-131`，`:114` 指向 `scripts/probe-browser-runtime.mjs`）、`git bundle`、`lane.json`、助手复制、`hashes.json`、上传（`:269-310`）。远端 prepare 的 OCI 解包和它写的 `images.json`（`vps-lane-remote.mjs:158-185`）也是车道自己的：它的 `manifestDigest` 沿 index 解到单个 amd64 manifest（`vps-lane-remote.mjs:143-155`），第 26 组 `images.json` 的 `manifest` 是归档 `index.json` 中该标签条目的摘要（tasks.md:536）：语义不同，只在顶层就是单个 manifest 时取值相同，所以不共用。浏览器镜像包里不要，但 28.1 仍构建三个角色（见下面的「范围」）。
- 28.2 需要的：平台和用户两个角色；标签 `dsh-team-platform:<sha12>`、`dsh-team-user:<sha12>`（`docker save` 把标签写进归档，`deploy/import.sh` 加载后按标签核对，严格说只有 `save` 需要最终标签；但函数在构建和保存之间没有可插入改标签的位置，`finally` 删标签后也无法再补，所以直接以 `tags` 构建仍是最简单的做法）；两个归档。`images.json` 的 `manifest`、`config` 由 28.2 从归档读出（第 26 组契约），不由本函数返回。
- 位置：留在 `scripts/vps-lane-build.mjs`，不放进 `vps-lane.mjs`。后者在模块顶层分派命令行（`vps-lane.mjs:583-592`），`offline-pack.mjs` 导入它就会运行车道；`vps-lane-build.mjs` 导入时没有副作用：`vps-lane-remote.mjs` 的 `main` 由 `import.meta.main` 守住（`:430`），2026-12-05 在 5badb68a 上 `node -e "await import('./scripts/vps-lane-build.mjs')"` 退出 0 且无输出。不改名、不新建模块（只为名字搬家是无关改动），文件头注释（`:1-3`）改为说明车道与离线打包共用。
- 签名 `buildImages({ root, sha, build, tags, labels })`，去掉 `run`：
  - `tags`：以 `ROLES`（`:11`）的三个角色为键的标签对象。函数仍按 `ROLES` 的顺序构建三个角色，`-t`、`image inspect`、`save`、`image rm` 都用 `tags[role]`；不加角色校验，也不加角色选择。
  - `labels`：键值对象，按插入顺序展开为 `--label <键>=<值>`；函数自身不加任何 label。
  - 浏览器上下文、可读性检查和 `LAYER_MODES` 不变；`finally` 删除的恰是 `tags` 的三个值（`removeRunImages(run)` 改为按标签删除）。拒绝仍都是 `LaneRefusal`（`vps-lane-record.mjs:14-20`）；`build` 已存在时是 `mkdirSync` 的 `EEXIST`。
  - 前提：调用方先把 umask 设为 022（车道在 `vps-lane.mjs:170` 设置）。解出的源码和浏览器上下文的模式随 umask，可读性检查（`:156-160`）依赖它；函数自己不设，以免改动进程的全局状态。
  - 返回值不变：`{ [role]: { id, sha256 } }`，三个角色。归档位置 `<build>/<role>-image.tar` 是契约的一部分，不放进返回值：车道把返回值原样写进 `summary.json`（`vps-lane.mjs:268`）。`build` 必须不存在（`mkdirSync` 不带 `recursive`，`:146`），归档之外的内容都是临时文件。
- 车道调用：`vps-lane.mjs` 导入 `ROLES`（这一导出至今没有导入方），`const run = randomUUID()`；`tags` 由 `ROLES` 依次映射到 `dsh-team-test-<run>:<role>`（`Object.fromEntries`），`labels` 为 `{ 'dsh-team.test-run': run, 'dsh-team.source-sha': lane.sha }`；`imageTag`（`:22`）移进车道或内联。三个角色、标签、label 及其顺序都与今天相同。
- 范围（父会话决定 2026-12-05）：改动的文件为 `scripts/vps-lane-build.mjs`、`scripts/vps-lane.mjs` 的调用处、`platform/test/vps-lane-fake.mjs`、`platform/test/vps-lane-fixture.ts`、`platform/test/vps-lane.integration.test.ts`；28.1 的勾选不在本 PR，放进阶段末的批量勾选 PR。issue #827 的 PR Boundary 写「只改 `scripts/vps-lane.mjs`」，与构建早已在 `vps-lane-build.mjs` 的现状不符，父会话在该 issue 上说明。只把 `tags`、`labels` 改为参数：调用方是车道，传入今天的值，命令参数逐字节不变。角色选择（包只要平台和用户）在有调用方之前不加（YAGNI，同 26.3 的取向，tasks.md:566），由 28.2 随调用方加入。
- 现有用例钉住的：替身把每次调用写进 `calls.log`（`vps-lane-fake.mjs:19`，`lane.calls()` 读取）。`platform/test/vps-lane.integration.test.ts` 已钉住 `image rm` 的标签形状（`:54`）、三种构建输入拒绝及其清理（`:178-208`）、构建失败的清理和两次运行的 run 不同（`:210-239`）、上传后篡改归档被拒（`:241-258`）、远端 `images.json` 恰有三个角色（`:277`）；没有钉住 buildx、inspect、save 的参数，`summary.images` 和 `hashes.json` 的值，以及 `build images from` 一行。
- 测试替身：`vps-lane-fake.mjs` 从标签末段推角色（`roleOf`，`:40-41`），推不出包形状的标签。改为 buildx 按 `-f` 的 Dockerfile 路径定角色（`platform/Dockerfile`、`images/dsh-user/Dockerfile`、`images/browser-verification/Dockerfile`），以编码后的标签为文件名记下角色，`save`、`image inspect`、`image rm` 按标签查。buildx 还要求相对 cwd 存在 `-f` 的 Dockerfile 和 `../source.tar`，否则失败，以此钉住构建的 cwd 为 `source/`（替身不记录 cwd）：夹具仓库根下也有这三个 Dockerfile（`vps-lane-fixture.ts:226,232,233`），只查 `-f` 时 cwd 改成 `root` 或不设 cwd 都还能通过，`../source.tar` 只在 `source/` 下成立。`vps-lane-fixture.ts` 的 `Lane` 加 `bin`（替身目录），供直接调用用例使用。
- 不改 `scripts/README.md`：车道步骤和证据不变（第 2 步 `:96` 仍准确）；`offline:pack` 的条目属 28.2。
- PR：fixture 与实现同一个 PR（本分支，先提交本块，再依次提交测试和实现）。实现估算约 150 行（`vps-lane-build.mjs` 18、`vps-lane.mjs` 8、替身 20、夹具 3、特征用例 60、直接调用用例 40；不含勾选），按 26.3 实测多约 25% 计约 190 行，加本块约 230 行（审查估 220–250），在 400 以内。实测超过 400 时停下回到用户，先例 #866：本块单独作 docs-only PR 先合入。
  Sibling surfaces (28.1): `vps-lane-remote.mjs`、`vps-lane-record.mjs`、`vps-lane-post.mjs`、`verification-image.mjs` 不改。`knip.json:6` 把 `scripts/*.mjs` 列为入口，入口文件的导出不报未使用（`ROLES` 至今无导入方而 `pnpm dead-code` 退出 0，2026-12-05 在 5badb68a 上实测），所以给 28.2 的导出不需要豁免；`scripts/check-test-pairing.sh` 不扫描 `scripts/`。第 27 组引用的 `vps-lane-build.mjs:22,145` 是当时的行号，不改。交给 28.2：包的标签是确定的，`finally` 会删除同名标签，所以 28.2 在调用前要求本机没有这两个标签，有则拒绝，不删别人的镜像；28.2 在调用前先 `process.umask(0o022)`（见上面的「前提」）。交给第 29 组：包内镜像名以 `dsh-team` 开头，giap-vps 围栏按名字把加载后留下的它们算作遗留（`vps-lane-remote.mjs:43,252`），与有没有 label 无关。
  Must preserve (28.1): 车道的命令行、退出码、stdout 与 stderr 的每一行、`summary.json`、上传的文件集合与 `hashes.json`、远端步骤；每个失败路径删掉本次标签并清掉运行目录（`scripts/README.md:111`、`:138`）；现有 53 个用例及其断言不变（只改替身和夹具）。
  Required evidence (28.1):

- ① 先只提交测试（替身、夹具、两个新用例），在未改的源码上跑 `pnpm test:integration platform/test/vps-lane.integration.test.ts`：现有 53 个（2026-12-05 在 5badb68a 上实测 53 passed）和特征用例通过；直接调用用例失败：它断言完整的 `docker` 调用序列，而今天的签名忽略 `tags`、`labels`，仍以 `-t dsh-team-test-undefined:<role>` 和 `--label dsh-team.test-run=undefined` 构建。
- ② 特征用例（车道完整通过一次）：用与 `vps-lane-fake.mjs:86-92` 相同的本地判据（`buildx`、`save`、`image rm`，以及第三个参数为 `--format` 的 `image inspect`）从 `calls.log` 筛出本地镜像调用。从第一次 buildx 的 `-t` 取出 run（UUID 形状），断言本地镜像调用恰为：三次 buildx，彼此不计顺序，每次逐项等于测试里独立写出的参数；只有位于 `-f <文件>` 与上下文之间的 `--build-context` 对按集合比较（用户镜像的两个插件，`:51` 不排序），其余参数按位置比较；随后按 platform、user、browser 依次 `image inspect --format {{.Id}}|{{.Os}}/{{.Architecture}} <tag>` 和 `save --platform linux/amd64 -o ../<role>-image.tar <tag>`；最后按同一顺序三次 `image rm <tag>`。`summary.json` 的 `images` 等于 `{ <role>: { id: sha256:<标签的 sha256>, sha256: <场景 OCI 归档文件的 sha256> } }`，期望值由测试从标签和归档文件独立算出；远端 `hashes.json` 里三个归档的值与之相同；stdout 在 `upload to` 之前有 `build images from <sha>`。
- ③ 直接调用用例（子进程以替身 `PATH` 导入 `buildImages`，先显式 `process.umask(0o022)`，工作目录为夹具仓库）：`tags` 为三个角色的 `dsh-team-<role>:0123456789ab`，`labels` 只有 `dsh-team.source-sha`。本地镜像调用与 ② 同样筛出、同样比较：三次 buildx 不计顺序，参数逐项等于测试独立写出的完整参数（只有 `--build-context` 对按集合比较，其余按位置），`-t` 和 `--label` 恰为这些值（没有 `dsh-team.test-run`）；随后的 inspect、save 和最后的 `image rm` 也按位置逐项比较完整参数，用同样的标签，返回值的 `id` 为 `sha256:<自定义标签的 sha256>`，三个归档与场景归档逐字节相同，结束后三个标签都已删除。
- ④ 变异（手工逐项执行并记录，每项写明使哪个用例失败）：去掉 `--load`（②、③）；交换车道传入的两个 label（②）；`save` 去掉 `--platform linux/amd64`（②、③）；`finally` 少删一个标签（②、③，以及 `:178-208` 中 `migrationMode` 一行和 `:210-239` 的 `ownImages` 断言；另两行在构建前就拒绝，不经过 `finally`）；函数内仍追加 `dsh-team.test-run` label（③）；buildx 的 cwd（`vps-lane-build.mjs:96`）改为 `build`（②，替身的 `-f` 检查）；同一处改为 `root`（②，替身的 `../source.tar` 检查）。
- ⑤ 改动后同一命令通过，用例数 55（53 加特征 1、直接调用 1），现有用例逐字不变；`pnpm check` 退出 0；`openspec validate stage-3-agents-offline-capacity --strict` 退出 0。
- ⑥ giap-vps：`scripts/`、`platform/test/` 下的非 Markdown 改动不是 docs-only（`scripts/docs-only-diff.sh:49-55`），而且真实的 buildx、save 只有车道会跑。受信父会话从 HEAD 恰为冻结 head、工作区干净的检出运行 `pnpm lane:vps <label> <sha> <branch>`，再 `pnpm lane:vps:post`：车道代码取自运行它的检出，不取自 `<sha>`（`vps-lane.mjs:23,45`，`scripts/README.md:97`），从别的检出运行测的是旧代码。要求通过，`summary.json` 的 `images` 有三个角色。
- ⑦ PR：`scripts/pr-diff-lines.sh origin/main HEAD` ≤ 400。Risk 的「gate script」不勾，照 #770 写明：车道产出 `dsh-team/docker` 状态，门禁本身（`platform/test/docker-evidence.ts`、`pnpm verify:docker-evidence`）和 Enforcement Index 列出的门禁都不改。写明没有测试的部分：以包的标签做真实 Docker 构建，由 28.2 的本机打包和 `deploy/import.sh --verify-only` 证明。

Non-goals (28.1): `scripts/offline-pack.mjs`、`offline:pack` 及其 README 条目，从归档读 `manifest`、`config`，写 `images.json`、`manifest.sha256`，拉取 Document Server，本机已有同名标签时的拒绝，以及角色选择（只建平台和用户）及其校验（都属 28.2；角色选择由 28.2 随调用方一起加入，父会话决定 2026-12-05）；`lane:vps:offline`（29.1，`package.json` 里还没有）；改车道的上传、远端 prepare、custody、围栏或证据；给插件上下文排序；把 `vps-lane-build.mjs` 改名或搬家。
Review focus (28.1): 车道传入的 `tags`、`labels` 是否与改动前的参数逐项相同（含顺序）；函数里是否还剩车道专用的命名或 label；是否只加了 `tags`、`labels` 两个参数，没有提前加角色选择；`finally` 是否恰好删除 `tags` 的值；特征用例的期望值是否独立算出，而不是抄替身的输出；三次 buildx 的比较是否不依赖并发顺序；父会话的车道是否从冻结 head 的检出运行。

Risk packs (28.2): fixture level expanded（与 issue 建议一致）。selected - Release / packaging（包是离线部署唯一的交付物：目录树、`images.json` 和 `manifest.sha256` 必须被 `deploy/import.sh` 原样接受；`images.json` 的两个标签经 `deploy/install.sh:58-59,87-89` 写进 `.env` 的 `PLATFORM_IMAGE`、`PLATFORM_USER_IMAGE`，再经 `deploy/compose.yml:3,59`（`PLATFORM_IMAGE`）和 `:15`（`PLATFORM_USER_IMAGE`）生效）、Supply chain（Document Server 按固定 index 摘要取得；包内源文件只来自 `git archive <sha>`）、共享验证入口（`buildImages` 加角色选择，车道仍构建三个角色）、本机 Docker 状态（打包在开发机的 Docker 上运行：只删自己刚建的两个包标签，不改指向、不删任何已有标签，尤其是 `pnpm test:stack` 用的 `onlyoffice/documentserver:9.4.0`，`docs/LOCAL_STACK.md:21`）、Licensing（`assets/fonts/` 的授权字体不入库，`.gitignore:4`，只进包，不进日志和测试夹具）、File IO（工作目录认领、失败清理、原子落位、确定的文件模式）、Error handling。not selected - Auth、Schema、Config（`.env.example` 不改）、运行时平台代码（`platform/src/` 不改）、关键路径（不碰 `images/`、`platform/src/orchestrator/`）、远端步骤（上传和 giap-vps 上的导入属 29.1、30.2）。
Governing invariant (28.2): `pnpm offline:pack <sha>` 以 0 退出，当且仅当 `<root>/.run/offline-pack/dsh-team-<sha12>/` 出现且满足：除 `assets/fonts/` 取自运行检出外，普通源文件都逐字节等于提交 `<sha>` 里的内容，38.2 起容量脚本逐字节等于仅从同一提交的源码确定性合成的单文件；三个归档都是 linux/amd64，各自恰带 `images.json` 为它记录的标签；`images.json` 和 `manifest.sha256` 的值读自归档和文件本身；包内的 `deploy/import.sh --verify-only` 已接受这个目录。参数、提交、字体、已有目录和已有标签的拒绝都发生在第一次写入和第一次 `pull`、`buildx` 之前；认领之后的任何失败都不留下包目录和工作目录。打包从不删除、不改指向调用前已存在的本地镜像标签：它删除的只有 `buildImages` 的 `finally` 删掉的两个包标签（`scripts/vps-lane-build.mjs:180-182`），而这两个标签在调用前必须不存在。
Build shape (28.2):

- 现状（434a4fac）：
  - `buildImages({ root, sha, build, tags, labels })`（`scripts/vps-lane-build.mjs:141-183`）总按 `ROLES`（`:11`）构建平台、用户、浏览器三个角色。归档写到 `<build>/<role>-image.tar`（`:172`），`finally` 删除三个标签（`:131-133,180-182`），返回 `{ [role]: { id, sha256 } }`。车道唯一的调用处在 `vps-lane.mjs:261-269`，`process.umask(0o022)` 在 `:170`。
  - 现成的件：`LaneRefusal`、`capture`、`SHA`、`repositoryRoot`（`vps-lane-record.mjs:9,14-42`），`sha256File`（`vps-lane-remote.mjs:108-112`）。车道核对提交的写法是 `git rev-parse --verify --quiet <ref>^{commit}`（`vps-lane.mjs:158-162`），命令行入口和退出码在 `:585-594`。
  - `deploy/import.sh` 是包形状的唯一判官：文件集合恰等于清单、路径文法（`:18-31,68-91`）、逐项摘要（`:93-101`）、`images.json` 逐字节等于固定排版（`:103-115`；排版即第 26 组「`images.json` 由打包（28.2）按下面的固定排版逐字节写出」一段，本任务按逐字节相等断言）；`--verify-only` 在这些检查之后以 0 退出（`:117`）。`deploy/install.sh` 把清单路径分成五类，其他路径一律拒绝（`:61-74`）。
  - Document Server 只按标签 `onlyoffice/documentserver:9.4.0` 引用：`compose.yml:80`、`import.sh:111`，以及 `scripts/test-stack-prerequisites.mjs:10` 导出的 `DOCUMENT_SERVER_IMAGE`。仓库里没有它的摘要。开发机是 macOS arm64（`docs/REQUIREMENTS_BASELINE.md:34`），`pnpm test:stack` 用按标签拉取的本机镜像（`docs/LOCAL_STACK.md:21`，arm64 约 1.3 GB）。
  - 字体：「缺失或没有字体文件」的判定已有一份，即 `probeFonts`（`scripts/test-stack.mjs:95,102-110`，扩展名 `.ttf .otf .ttc .otc`），消息为 `assets/fonts directory missing or has no font file`（`test-stack-prerequisites.mjs:100`）。`test-stack.mjs` 导入 `@playwright/test` 和 `platform/test/docker-command.ts`（`:8-9`），打包脚本不能导入它。compose 以 `./assets/fonts` 只读绑定字体（`compose.yml:116`）。
  - 今天已存在的包内源文件有六个：`.env.example`、`deploy/compose.yml`、`deploy/document-server-command.conf`、`deploy/import.sh`（100755）、`deploy/install.sh`（100755）、`docs/DEPLOY.md`（`git ls-files -s`）。design 决定 16 的其余文件（`design.md:223-233`）由 30.1、32.1、33.1、38.1、38.4、41.1 新增。`.run/` 被 git 忽略（`.gitignore:12`）。
- 命令：根 `package.json` 加 `"offline:pack": "node scripts/offline-pack.mjs"`，用法 `pnpm offline:pack <sha>`。新文件 `scripts/offline-pack.mjs` 在模块顶层运行命令行（同 `vps-lane.mjs:585-594`），不导出任何东西；29.1 以子进程调用它。输出目录固定为 `<root>/.run/offline-pack/`，其中 `<root>` 取 `repositoryRoot()`，`<sha12>` 为 `<sha>` 的前 12 位。
- 单一的包内文件清单：脚本里的一个常量 `FILES`，按字节序列出取自 `<sha>` 的源文件路径，28.2 时恰为上面六个。字体、三个归档、`images.json` 和 `manifest.sha256` 由脚本生成，不在 `FILES` 里，但它们的位置也只写在这个脚本里。之后新增包内文件的组要在同一 PR 改三处：`FILES`、打包用例里的目录树字面量、夹具的 `files`（提交进夹具仓库的源文件）。新增顶层路径的组还要同 PR 改 `install.sh:65-70` 的分类（26.3 Sibling surfaces）。
- 输入拒绝。按下面的顺序检查，全部在第一次写入、第一次 `pull`、`buildx` 之前。stderr 一行 `offline-pack: <原因>`（命令行入口统一加前缀，同 `vps-lane.mjs:590-592`），用法类退出 2，其余退出 1，由 `LaneRefusal` 的 `code` 决定：
  1. 参数不是恰好一个：`offline-pack: usage: pnpm offline:pack <sha>`，退出 2。
  2. 参数不匹配 `SHA`，即短 sha、分支名或大写：`offline-pack: the argument must be a full 40-character lowercase commit sha`，退出 2。消息不回显参数。
  3. `git rev-parse --verify --quiet <sha>^{commit}` 的输出不等于 `<sha>`：`offline-pack: <sha> is not a commit in this repository`。
  4. 字体：
     - `probeFonts(<root>/assets/fonts)` 为假时，`offline-pack: assets/fonts directory missing or has no font file`，与 `test:stack` 同一判定、同一文字。
     - 其下出现目录和常规文件之外的条目时，`offline-pack: not a regular file: assets/fonts/<相对路径>`。理由：复制会跟随符号链接或阻塞在 FIFO 上；导入本来也拒绝非常规条目（`import.sh:73-76`）。打印前去掉控制字符和反斜杠（同 `import.sh:74-75`）。
     - 字体文件名的文法不在这里另写一份。它由下面的自检判定，那是唯一的一份文法；代价是这类错误要到构建之后才失败。
  5. `<out>/dsh-team-<sha12>` 或 `<out>/dsh-team-<sha12>.work` 已存在：`offline-pack: <该绝对路径> exists; remove it first`。打包从不复用或删除已有的包。
  6. 包标签：对 `dsh-team-platform:<sha12>`、`dsh-team-user:<sha12>` 依次 `docker image inspect --format {{.Id}} <tag>`。
     - 以 0 退出时，`offline-pack: <tag> is already a local image; remove it first`（28.1 交接：`finally` 会删除同名标签）。
     - 非零且 stderr 含 `No such image` 为不存在，继续。
     - 其他非零为 `offline-pack: cannot check local image <tag>`。
  7. Document Server 标签：`docker image inspect --format '{{json .RepoDigests}}' onlyoffice/documentserver:9.4.0`。
     - 不存在（非零且 stderr 含 `No such image`）时，`offline-pack: onlyoffice/documentserver:9.4.0 is not local; docker pull onlyoffice/documentserver:9.4.0 first`。打包不替它建标签：按摘要拉取的引用只有 amd64 内容，以它建出的 `:9.4.0` 会让 arm64 开发机上的 `test:stack` 改跑仿真或失败（`docs/LOCAL_STACK.md:21`）。
     - 存在但列表不含 `onlyoffice/documentserver@<PIN>` 时，`offline-pack: local onlyoffice/documentserver:9.4.0 is not <PIN>; it is left unchanged`。
     - 其他失败同第 6 项。
- 认领：先 `process.umask(0o022)`（28.1 交接），`mkdirSync(<out>, { recursive: true })`，再 `mkdirSync(work, { mode: 0o700 })`，不带 `recursive`。这一步在清理范围之外，写法同 `vps-lane.mjs:164-169`：`EEXIST` 说明另一个进程在第 5 项之后抢先认领，以 `offline-pack: <work 的绝对路径> was claimed concurrently` 退出 1。只有 `EEXIST` 给出这条消息；其他 `mkdir` 错误带着自己的消息原样抛出。两种情况都不清理、不删除任何东西（否则可能删掉对方的 `.work`）。stage 为 `<work>/dsh-team-<sha12>`，build 为 `<work>/build`。
- 认领之后的步骤。只有本进程建出 work 之后才有清理：任何一步失败都先 `rmSync(work, { recursive: true, force: true })`，再以 1 退出，包目录不出现：
  1. 源文件：`git archive --format=tar -o <work>/files.tar <sha> -- <FILES…>`，在 stage 里 `tar -xf ../files.tar`。`<sha>` 缺清单里的文件时，git 以 `pathspec '<路径>' did not match any files` 失败，消息为 `offline-pack: git archive failed: …`，按 `capture` 的格式带上该路径（`vps-lane-record.mjs:22-36`）。
     - 不要求工作区干净，也不要求 HEAD 等于 `<sha>`：除字体外，包里的每个字节都来自提交对象。29.1 要在同一个检出里给新旧两个提交打包，HEAD 规则会让它做不到。
     - 打包脚本和 `FILES` 取自运行它的检出，同车道工具（`scripts/README.md:97`）。所以旧提交必须含有运行检出 `FILES` 里的每个文件，否则在构建前被拒绝；33.2 的旧包因此要选最后一次扩充清单之后的提交。
  2. Document Server：
     - stdout 打印 `offline-pack: pull onlyoffice/documentserver@<PIN>`，执行 `docker pull --platform linux/amd64 onlyoffice/documentserver@<PIN>`，补齐 amd64 内容。按摘要拉取不动标签：父会话 2026-12-06 在开发机上实测，拉取前后 `:9.4.0` 的 `{{.Id}}` 相同。
     - 然后 `docker save --platform linux/amd64 -o <stage>/images/documentserver.tar onlyoffice/documentserver:9.4.0`，按第 4 步读归档。
     - 先于构建：网络或钉定摘要的问题在漫长的构建之前暴露。
  3. 平台和用户镜像：stdout 打印 `offline-pack: build images from <sha>`，调用 `buildImages({ root, sha, build, tags: { platform: 'dsh-team-platform:<sha12>', user: 'dsh-team-user:<sha12>' }, labels: { 'dsh-team.source-sha': sha } })`。
     - label 与 28.1 证据 ③ 相同，没有 `dsh-team.test-run`。
     - 返回后把 `<build>/<role>-image.tar` 以 `renameSync` 移成 `<stage>/images/<role>.tar`。这两个归档的清单摘要直接用返回的 `sha256`，其余文件用 `sha256File`。
     - 返回的 `id` 不进包：导入核对的是归档里的摘要。
  4. 读归档。三个归档用同一个函数，以 `capture('tar', ['-xOf', <归档>, <成员>])` 读成员、不解包，同 `vps-lane-build.mjs:105-116` 的读法：
     - `index.json` 的 `manifests` 里，没有 `io.containerd.manifest.subject` 注解的项恰有一项（带这个注解的是 attestation，指向它所证明的镜像清单），其 `digest` 合 `^sha256:[0-9a-f]{64}$`，即 `manifest`；
     - `manifest.json` 恰有一项，`RepoTags` 恰为 `[<tag>]`，`Config` 合 `^blobs/sha256/[0-9a-f]{64}$`，`config` 为 `sha256:<该十六进制>`；
     - 该配置 blob 的 `os`、`architecture` 为 `linux`、`amd64`。
     - 只对 Document Server 归档：选中项的 `io.containerd.image.name` 注解恰为 `docker.io/onlyoffice/documentserver:9.4.0`（父会话探测所见），否则 `offline-pack: images/documentserver.tar: index.json does not name docker.io/onlyoffice/documentserver:9.4.0`。构建出的平台、用户镜像是否带这条注解没有实证，不检查。
     - 不符时 `offline-pack: images/<role>.tar: <原因>`，原因为 `index.json must name exactly one image manifest`、`manifest.json must tag exactly <tag>` 或 `image is <os>/<arch>, not linux/amd64` 之一。
     - 依据：父会话 2026-12-06 在开发机（Docker 29.1.3，containerd snapshotter）上 `docker save --platform linux/amd64` 真实的 Document Server：`index.json` 有两项。一项是 amd64 镜像清单 `sha256:8c114db7648a1654828d33e1f9f3b18e97c4caae6707d34bf04d793d260f7e67`，带 `io.containerd.image.name: docker.io/onlyoffice/documentserver:9.4.0`、`org.opencontainers.image.ref.name: 9.4.0` 和 amd64/linux 平台；另一项是 attestation `sha256:ad13de3a…`，带 `io.containerd.manifest.subject: sha256:8c114db7…`、没有平台。`manifest.json` 恰有一项，`RepoTags: ["onlyoffice/documentserver:9.4.0"]`，`Config: blobs/sha256/4934c364…`。所以「`index.json` 恰有一项」对真实归档不成立。构建出的平台、用户镜像是否带 attestation 取决于 Buildx 的 provenance 默认值；车道远端要求它们的 `index.json` 恰有一项（`vps-lane-remote.mjs:164`），每次车道都通过，这条规则对它们同样成立。
     - 不复用车道远端的 OCI 解析（`vps-lane-remote.mjs:129-170`）：它沿 index 解到单个 amd64 manifest，并要求私有、单链接的 blob，语义不同（28.1 Build shape 已说明）。
  5. 字体：把 `<root>/assets/fonts/` 下每个常规文件 `copyFileSync` 到 stage 里同一相对路径。
  6. 模式：stage 里每个目录 0755，`deploy/*.sh` 0755，其他文件 0644，逐个 `chmodSync`。与源文件模式、`tar.umask` 和调用者的 umask 都无关，与 `install.sh:33-34` 同一规则。
  7. `images.json`：按第 26 组的固定排版逐字节写出，依次为 platform、user、documentserver 三行，两格缩进，以 `\n` 结尾，值取第 4 步。`manifest.sha256`：stage 里除它自身外的每个常规文件一行 `<64 位小写十六进制><两个空格><相对路径>\n`，按路径的 UTF-8 字节序排列，即 `Buffer.compare`、`LC_ALL=C sort` 的顺序。
  8. 自检：以 stage 为 cwd 运行 `sh deploy/import.sh --verify-only .`，用包里的导入脚本，也就是目标机会运行的那一份。非零时导入自己的 `import: …` 行原样留在 stderr，随后一行 `offline-pack: deploy/import.sh --verify-only refused the package`。
  9. `renameSync(stage, <out>/dsh-team-<sha12>)`，删除 work，stdout 末行 `offline-pack: wrote <包目录的绝对路径>`，以 0 退出。成功时 stdout 恰为这三行，stderr 为空。
- 包目录树（28.2 时）。与 design 决定 16 的差别只有尚未存在的文件：

  ```
  dsh-team-<sha12>/
    .env.example
    assets/fonts/…
    deploy/compose.yml  deploy/document-server-command.conf  deploy/import.sh  deploy/install.sh
    docs/DEPLOY.md
    images.json
    images/documentserver.tar  images/platform.tar  images/user.tar
    manifest.sha256
  ```

- Document Server 的钉定摘要（父会话决定 2026-12-06 采用）：`PIN = 'sha256:e3da62a847b9a5d51a11f73cfea1d9c13c3be3809614490d4edddcf01dcf919b'`，是 Docker Hub 上 `onlyoffice/documentserver:9.4.0` 的 OCI index 摘要。
  - 来源：2026-12-06 用匿名 token 读 registry 的 `GET /v2/onlyoffice/documentserver/manifests/9.4.0`，取 `Docker-Content-Digest`；该 index 有 amd64 成员 `sha256:8c114db7…`、一个 arm64 成员和两项 attestation。同日父会话在开发机上实测：本机 `:9.4.0` 的 `{{.Id}}` 就是它，`RepoDigests` 为 `[onlyoffice/documentserver@sha256:e3da62a8…]`。
  - 常量放在唯一的读取方 `scripts/offline-pack.mjs`，实现 PR 同时在基线 §4 的 Document Server 一行（`docs/REQUIREMENTS_BASELINE.md:70`）记上它（AGENTS.md 把服务版本钉定放在基线 §4）。标签复用 `DOCUMENT_SERVER_IMAGE`，不再加一处字面量。
  - 不变量：amd64 内容总按 `PIN` 拉取；归档的 `RepoTags` 恰为该标签；本机 `:9.4.0` 必须事先存在且带 `PIN`，打包前后解析到同一个 `{{.Id}}`。`docker pull` 若为 `onlyoffice/documentserver@<PIN>` 留下引用，成功和失败之后都保留。打包不建、不删、不改指向任何 Document Server 标签（`pull` 可能留下的 `@<PIN>` 引用除外，见上）。
- `images.json` 的摘要与它的使用方：
  - 导入在 `docker load` 之后比较 `docker image inspect --format '{{.Id}}' <tag>`，等于该行的 `manifest` 或 `config` 之一即通过（`import.sh:121-126`）。判据见第 26 组「镜像 ID 的判据」一条：containerd 存储上 `{{.Id}}` 是镜像目标描述符的摘要，经典存储上是配置摘要。30.2 核对运行中镜像的 ID 与 `images.json` 一致，用的是同一个 ID。
  - 所以 `manifest` 必须是第 4 步选出的那一项的摘要，即 `docker load` 按其 `io.containerd.image.name` 注解建出的镜像的目标；不能写 `PIN`。Document Server 归档的这条注解由第 4 步断言；平台、用户归档上有没有它仓库里没有实证（车道远端不看注解，`vps-lane-remote.mjs:158-170`），对它们这里是推断，由第 29 组的真实加载验证。Document Server 一行因此预计是 `manifest: sha256:8c114db7…`（amd64 清单），`config: sha256:4934c364…`（`manifest.json` 的 `Config`）。
  - 与开发机的差别：开发机上按标签拉取的 `:9.4.0` 的 `{{.Id}}` 是 index 摘要 `PIN`，从包加载的镜像则以 amd64 清单为目标。按上面的判据推断，在开发机上运行包的 `import.sh` 或 `install.sh` 会把本机 `:9.4.0` 改指向只有 amd64 的清单；交给第 29、30 组：不在开发机上导入包。
  - 仓库里还没有 giap-vps 上 `docker load` 之后 `{{.Id}}` 的实测：车道在 giap-vps 上不 `load`，而是从 OCI 布局重新构建（`scripts/verification-image.mjs:89,161-163`）。真实值由第 29 组的离线证明给出（第 26 组同一条已写明）。
- 共用件：
  - `buildImages` 加角色选择：构建的角色为 `ROLES.filter((role) => Object.hasOwn(tags, role))`，按 `ROLES` 的顺序。
    - 只有浏览器上下文的创建及其可读性检查以选中 `browser` 为条件；`source` 的可读性检查（`vps-lane-build.mjs:152-156` 对 `source` 那一遍，pr512b）总是执行。`LAYER_MODES` 只查选中的角色；`removeImages` 只删选中角色的标签；返回值只含选中的角色。
    - 函数头注释（`:135-140`）写明：`tags` 的键决定构建哪些角色。
    - 不加角色校验：两个调用方都在仓库内，传的都是常量；键写错时缺归档，`renameSync` 以 `ENOENT` 失败，仍是响亮的失败。车道传三个角色，调用逐字节不变。
  - `probeFonts` 和 `FONT_EXTENSIONS` 原样从 `scripts/test-stack.mjs:95,102-110` 移到 `scripts/test-stack-prerequisites.mjs`（没有导入的纯模块，已导出 `DOCUMENT_SERVER_IMAGE`）。
    - `test-stack.mjs` 和 `platform/test/test-stack-fonts.integration.test.ts:5` 改为从那里导入；打包脚本也从那里导入 `probeFonts` 和 `DOCUMENT_SERVER_IMAGE`。
    - 这是本 PR 新调用方带来的移动，不单拆（见 PR split）。
- 文档：`scripts/README.md` 在 `## Parent-side VPS lane` 之后、`## DSH browser runtime, images and verification-host prerequisites` 之前加 `## Offline package` 一节，写明：
  - 命令和前提：本机 Buildx 能构建 linux/amd64；能联网拉取 Document Server；`assets/fonts/` 已放入授权字体；磁盘放得下三个归档。
  - 输出位置和上面的拒绝；源文件取自 `<sha>`、字体取自检出；两个标签和 `PIN`。
  - 只删本次的两个包标签，已有的 Document Server 标签不动；自检和失败清理。
  - 不改 `AGENTS.md`（用户决定 2026-11-29），也不改 `deploy/README.md` 和 `docs/DEPLOY.md`（安装文档属 30.1）。`pnpm lint:agents` 会把新命令计入（`check-agents-commands.sh:20-23` 扫描 `scripts/README.md`）。
- 测试：`platform/test/offline-pack.integration.test.ts`，属 `integration` 项目。
  - 验证命令：任务行原写 `pnpm test`，它只跑 `unit` 项目（`package.json:33`），其 include（`vitest.config.ts:15-20`）不含 `scripts/` 和 `platform/test/`。打包用例要起子进程、建 git 仓库、用替身 `docker`，按 `platform/AGENTS.md:49,67` 和车道先例属 `integration` 项目。本 PR 按父会话决定（2026-12-06）把任务行改为 `pnpm test:integration platform/test/offline-pack.integration.test.ts`，同 27.1 的任务行对齐；issue 验收由父会话同步，39.1 的 `pnpm test` 指的是同一个用例，由 39.1 的 fixture 对齐。
  - 复用车道夹具 `createLane`（`vps-lane-fixture.ts:474`）和替身 `vps-lane-fake.mjs`，不另写一套：
    - 夹具：
      - `LaneOptions` 加 `files`：额外提交进夹具仓库的文件，取仓库里六个包内源文件的原样字节，`deploy/*.sh` 以 100755 提交。
      - `ociArchive`（`:148`）加可选参数：给出标签时同时写 `manifest.json`（`[{ Config, RepoTags: [tag], Layers }]`）；可指定配置的 `architecture`；可在 `index.json` 里追加一项 attestation（带 `io.containerd.manifest.subject: <镜像清单摘要>`，没有平台），也可追加第二项镜像清单。Document Server 的场景归档默认就是真实形状：一项带 `io.containerd.image.name: docker.io/onlyoffice/documentserver:9.4.0` 的镜像清单加一项 attestation，attestation 放在第一项（真实归档里它在第二项，但顺序没有保证；放在前面才能抓住「取 `manifests[0]`」）。
      - 导出一个按包标签造三个归档的函数，返回各自的 `manifest`、`config` 摘要，供期望值使用。
      - `lane()` 的脚本类型（`:322`）加 `'offline:pack'`。`PATH` 加 `/usr/sbin:/sbin`：自检要用 `sha256sum`，macOS 上它在 `/sbin`（同 `deploy-package-fixture.ts:90-91`）。支持以给定 umask 运行，写法同 `deploy-package-fixture.ts:84-85`。
    - 替身：
      - `pull` 归入本地调用（`vps-lane-fake.mjs:95-103`）。`pull <name>@<digest>` 记下角色 `documentserver`，`scenario.pullFail` 时失败。不加 `tag`：打包从不调用它。
      - `image inspect --format {{json .RepoDigests}}` 输出 `scenario.repoDigests[<ref>]`，缺省为 `[]`。场景默认预置本机 `onlyoffice/documentserver:9.4.0`（角色 `documentserver`，`RepoDigests` 含 `PIN`）。
      - `scenario.claimOnRepoDigests` 给出路径时，回答 `{{json .RepoDigests}}`（认领前的最后一次检查）之前先建出该目录和其中的哨兵文件，模拟另一个进程抢先认领（证据 ⑤）。
      - `save` 已按记录的角色复制 `scenario.oci[role]`（`:61-63`），场景加上 `documentserver` 一项即可。
    - `deploy-package-fixture.ts` 的 `imagesJson`（`:42-43`，第 26 组排版在测试侧的转录）加可选的摘要参数。打包用例用它和夹具返回的摘要独立算出期望的 `images.json`。
  - 夹具仓库里的字体：一个是 `FONT`（`deploy-package-fixture.ts:30`，路径含空格和非 ASCII），以 0600 写入；另一个是 `assets/fonts/sub/b.otf`，用来覆盖子目录。都是合成字节，从不用真实字体。
- 范围与 issue 的出入：#828 的 PR Boundary 写「一个 PR，只加打包脚本、根脚本和两处命令文档」。实际还要改：`scripts/vps-lane-build.mjs`（角色选择）、`scripts/test-stack.mjs` 和 `scripts/test-stack-prerequisites.mjs`（`probeFonts` 移动）、`platform/test/test-stack-fonts.integration.test.ts` 的导入、夹具和替身（`vps-lane-fake.mjs`、`vps-lane-fixture.ts`、`deploy-package-fixture.ts`）、新用例，以及基线 §4 的一行；命令文档只有 `scripts/README.md` 一处（用户决定 2026-11-29 不写 `AGENTS.md`）。同 28.1，父会话在该 issue 上说明。
- PR split（行数按 `scripts/pr-diff-lines.sh` 计）：
  - ① fixture PR：本分支 `claude/issue-828-offline-pack`，只改 `tasks.md`，属 docs-only，不跑车道；先例 #866、#879。实测行数见该 PR。
  - ② 实现 PR：① 合入后另开分支。按文件估算约 430 行：`scripts/offline-pack.mjs` 150、`vps-lane-build.mjs` 10、`probeFonts` 移动 25（移出、移入和两处导入）、`package.json` 1、`scripts/README.md` 12、基线 §4 一行 2、替身 15、车道夹具 40、包夹具 4、打包用例 170。按 26.3 实测比估算多约 25% 计约 540 行。
  - 按用户决定（2026-12-06），② 带 `diff-limit-exempt` 标签整体合入，PR 描述写明理由：issue 的 Width exception 把 28.2 定为一个任务，拆出的任何一半要么合入一个从没打出过可导入包的脚本，要么缺 spec 要求的检查（Document Server 的 amd64、钉定摘要）。唯一有现成调用方的准备件 `probeFonts` 移动只省约 25 行，还要多跑一次车道，不单拆；角色选择、夹具和替身的扩展没有其他调用方（28.1 正是以此把角色选择推迟到 28.2）。豁免不放宽范围：只做本块写明的改动。PR 描述贴 `scripts/pr-diff-lines.sh origin/main HEAD` 的实测值。28.2 的勾选放进阶段末的批量勾选 PR，同 28.1。
- 确定性：同一 `<sha>`、同一组字体时，源文件和字体的字节及其清单行相同。三个归档及其派生值（清单行、`images.json` 的摘要）不承诺逐字节复现：BuildKit 构建不可复现，导出的字节也取决于本机镜像存储。包的身份就是它的 `manifest.sha256`；29.1 上传时自己算哈希（spec「上传的包与本机不一致」）。
  Sibling surfaces (28.2): 不改 `deploy/import.sh`、`deploy/install.sh`、`deploy/compose.yml`、`.env.example`、`vps-lane.mjs` 的调用处（`:261-269`）、`vps-lane-remote.mjs`、`vps-lane-record.mjs`。`knip.json:6` 把 `scripts/*.mjs` 列为入口，`scripts/check-test-pairing.sh` 不扫描 `scripts/`。包里的路径都在 `install.sh:65-70` 的五类之内。基线 §4（`docs/REQUIREMENTS_BASELINE.md:70`）只在 Document Server 一行补上 `PIN`，不改别的钉定。29.1 期望的接口：以子进程运行 `node scripts/offline-pack.mjs <sha>`，可以给一个或两个提交各跑一次（`<sha12>` 不同，目录和标签互不覆盖）；包目录要么完整、要么不存在；已有目录被拒绝，复用还是删除由 29.1 决定。30.2 读包内的 `images.json` 和 `assets/fonts/`；第 29、30 组不在开发机上导入包（见上面「`images.json` 的摘要与它的使用方」）。39.1 拿同一个目录树断言对照 design 决定 16；41.1 等组按上面的规则改三处。28.1 交给第 29 组的围栏问题（`vps-lane-remote.mjs:43,252` 把名字以 `dsh-team` 开头的镜像算作遗留）不变。
  Must preserve (28.2): 车道：`buildImages` 收到三个角色时的 `docker` 调用、`summary.json` 和 `hashes.json` 逐字节不变，`source` 的可读性检查对每个调用方都执行，`vps-lane.integration.test.ts` 现有的 55 个用例（28.1 块记录的数字）及其断言不变。`test:stack`：字体判定和消息不变，`test-stack-fonts.integration.test.ts` 的用例不变。本机：任何调用前已存在的镜像标签都不被删除或改指向，打包也不新建任何留在本机的镜像标签（两个包标签由 `buildImages` 建出又删除）。字体：从不入库、从不打印内容。
  Required evidence (28.2):

- ① 红（本机）：先只提交用例、夹具和替身。
  - `pnpm test:integration platform/test/offline-pack.integration.test.ts` 失败：每个用例都因夹具 `laneArgv`（`vps-lane-fixture.ts:334-341`）报 `offline:pack is not a node script` 而失败。
  - 同一提交上 `pnpm test:integration platform/test/vps-lane.integration.test.ts` 全部通过，用例数与 main 相同：夹具和替身的扩展不改变车道。
- ② 绿（同一命令）：
  - 正常打包：
    - 场景：夹具仓库的提交；工作区里再改动已提交的 `deploy/compose.yml`，并把工作区的 `deploy/import.sh` 改成 `exit 1`（只有包里那一份能通过自检）；以 umask 077 运行；本机预置带 `PIN` 的 Document Server 标签；Document Server 场景归档为真实形状（一项镜像清单加一项 attestation）。
    - 结果：退出 0，stderr 为空，stdout 恰为三行。
    - 目录树：包目录的文件集合恰为测试里逐字写出的 13 个路径（上面的目录树加两个字体）；没有 `.work`、`build`、`files.tar`。
    - 内容：六个源文件逐字节等于 `git show <sha>:<路径>`，不是工作区里改过的那份；字体逐字节等于检出里的字体；三个归档逐字节等于场景归档。
    - 模式读回：目录 0755，`deploy/import.sh` 和 `deploy/install.sh` 0755，其他 0644；检出里的字体是 0600。
    - `images.json` 等于 `imagesJson(包标签, 夹具返回的摘要)`；documentserver 行的 `manifest` 是镜像清单那一项的摘要，不是 attestation 的。
    - `manifest.sha256`：测试对每个文件独立算 sha256、按字节序排列，与之逐字节相等。
    - 测试再用 `/bin/sh` 跑一次包内 `deploy/import.sh --verify-only <包目录>`，退出 0。
  - 正常打包的本地镜像调用，按替身的本地判据筛出，按位置比较，恰为：
    - 两次包标签的 `image inspect --format {{.Id}}`，一次 `{{json .RepoDigests}}`；
    - `pull --platform linux/amd64 onlyoffice/documentserver@<PIN>`、`save --platform linux/amd64 -o <stage>/images/documentserver.tar onlyoffice/documentserver:9.4.0`，没有 `tag`；
    - 两次 buildx，不计顺序，参数逐项等于测试独立写出的参数（`--label dsh-team.source-sha=<sha>`，没有浏览器，没有 `dsh-team.test-run`）；
    - 平台、用户各一次 `image inspect --format {{.Id}}|{{.Os}}/{{.Architecture}}` 和 `save`，最后两次 `image rm`。
    - 结束后预置的 Document Server 标签记录前后相同，另有 `pull` 留下的 digest 引用；没有包标签。
- ③ 构建前拒绝。用 `it.each` 表驱动，每行断言：退出码；stderr 恰为对应的一行；没有 `pull`、`buildx`、`save`、`image rm`；`.run/offline-pack/` 不存在或为空，包目录、工作目录已存在的两行则为前后不变。各行：
  - 零个参数、两个参数（退出 2，`offline-pack: usage: pnpm offline:pack <sha>`）；7 位短 sha、`main`、大写的 40 位（退出 2）；
  - 40 位但不是提交（退出 1）；
  - 没有 `assets/fonts/`、只有 `README.txt`（退出 1，同一条消息）；`assets/fonts/` 里有符号链接（退出 1）；
  - 包目录已存在、工作目录已存在（退出 1，点名路径，原目录不被改动）；
  - `dsh-team-platform:<sha12>`、`dsh-team-user:<sha12>` 各一行（`it.each`），已在本机（退出 1，替身里该标签前后都在，没有 `image rm`）；
  - Document Server 标签不在本机（退出 1，`docker pull onlyoffice/documentserver:9.4.0 first`，替身里没有新建任何记录）；在本机但 `RepoDigests` 不含 `PIN`（退出 1，标签记录不变）。
- ④ 认领之后的失败。每行退出 1，stderr 含对应的消息行；之后 `.run/offline-pack/` 下没有任何条目（没有包目录，也没有 `.work`），替身里没有包标签，预置的 Document Server 标签记录不变。各行：
  - `<sha>` 缺 `docs/DEPLOY.md`（打包该提交，工作区也没有这个文件）：git archive 失败，消息以 `offline-pack: git archive failed:` 开头并点名该路径，没有 `pull` 和 `buildx`；
  - `pull` 失败：没有 buildx；
  - 夹具 `tarUmask: '0077'`（`LaneOptions.tarUmask`，`git archive` 让解出的源码对他人不可读）：`offline-pack: build input not world-readable: source/…`，没有 buildx；
  - 用户镜像 buildx 失败：stderr 第一行恰为 `offline-pack: image build failed: user`，其后是构建日志的尾部（`vps-lane-build.mjs:98-99`）；
  - Document Server 归档：配置为 arm64；`RepoTags` 为另一个标签；选中项的 `io.containerd.image.name` 为 `docker.io/onlyoffice/documentserver:9.3.0`；`index.json` 有两项不带 `io.containerd.manifest.subject` 的镜像清单（加上 attestation 共三项）；
  - 夹具提交里的 `deploy/import.sh` 换成 `printf 'import: refused\n' >&2; exit 1`：stderr 先是 `import: refused`，再是 `offline-pack: deploy/import.sh --verify-only refused the package`。
- ⑤ 并发认领：用 `scenario.claimOnRepoDigests` 在第 5 项检查之后、认领之前建出 `.work`，打包以 `offline-pack: <work> was claimed concurrently` 退出 1，`.work` 和其中的哨兵文件都还在。
- ⑥ 变异。手工逐项执行并记录，每项写明哪些用例失败，且只有它们失败：
  - 去掉包标签检查：③ 的两行标签行失败，替身里预置的标签被 `image rm` 删掉。
  - `SHA` 放宽为 `{7,40}`：③ 的短 sha 行。
  - 去掉 `probeFonts` 检查：③ 的两行字体缺失。
  - 去掉非常规条目检查：③ 的符号链接行。
  - 角色选择失效（`buildImages` 仍建三个角色）：② 的调用序列。
  - `source` 的可读性检查也以选中 `browser` 为条件：④ 的 `tarUmask` 行（车道的同类行 `vps-lane.integration.test.ts:242-246` 选中了浏览器，抓不到它）。
  - 源文件改从工作区读：② 失败（内容断言；且工作区的 `deploy/import.sh` 被改坏，自检拒绝），④ 的缺 `docs/DEPLOY.md` 行失败（消息不再以 `git archive failed` 开头）。
  - 自检改用 `<root>/deploy/import.sh`：② 失败（工作区那一份 `exit 1`）。④ 的自检行抓不到它：那一行提交和工作区的 `import.sh` 都拒绝。
  - `images.json` 的摘要改用 `buildImages` 返回的 `id`：② 的 `images.json`。
  - 读归档改为要求 `index.json` 恰有一项：② 失败（真实形状的 Document Server 归档被拒绝）；Document Server 归档在第 2 步、构建之前就读，所以 ④ 中所有走过第 2 步的行都失败，消息变成 `index.json must name exactly one image manifest`：`tarUmask`、用户镜像 buildx 失败、arm64、`RepoTags`、注解名不符、自检；两项镜像清单行的消息相同，不变。
  - 选择时不看注解、直接取 `manifests[0]`：② 的 `images.json`（夹具把 attestation 放在第一项）和 ④ 的两项镜像清单行。
  - 清单按插入顺序排列：② 的清单逐字节比较。
  - 去掉显式 `chmod`：② 的模式。
  - 去掉 `process.umask(0o022)`：② 在 umask 077 下被 `build input not world-readable` 拒绝。
  - 去掉 Document Server 的存在检查或 `RepoDigests` 检查：③ 的对应行。
  - 去掉 arm64 检查、`RepoTags` 检查、Document Server 的注解名检查：④ 的对应行。
  - 跳过自检：④ 的自检行。
  - 失败时不删 work：④ 的每一行。
  - 认领的 `EEXIST` 进入清理：⑤（`.work` 被删）。
  - 直接写进最终目录而不是改名：④ 的每一行（失败后包目录仍在）。
- ⑦ 本机真实打包。由受信父会话执行，需要本机 Docker、联网和授权字体。在 HEAD 恰为 ② 冻结 head、工作区干净的检出里运行（同 ⑨：打包脚本和 `FILES` 取自运行它的检出），先把授权字体放进这个检出的 `assets/fonts/`（它被 git 忽略，新建的工作树里没有）。
  - 先记录镜像存储类型 `docker info --format '{{json .DriverStatus}}'`，以及 `docker image inspect --format '{{.Id}} {{json .RepoDigests}}' onlyoffice/documentserver:9.4.0`（2026-12-06 的探测：containerd snapshotter，`{{.Id}}` 为 `PIN`）。
  - `pnpm offline:pack <head>` 退出 0。`sh <包目录>/deploy/import.sh --verify-only <包目录>` 退出 0。`cd <包目录> && find . -type f | LC_ALL=C sort` 等于目录树。贴出 `cat images.json`（只有标签和摘要）和各归档的 `du -h`。
  - `images.json` 的 documentserver 行：`manifest` 等于 amd64 清单 `sha256:8c114db7648a1654828d33e1f9f3b18e97c4caae6707d34bf04d793d260f7e67`，`config` 等于该归档 `manifest.json` 的 `Config`。贴出平台、用户归档 `index.json` 的项数和注解，记下它们是否带 attestation。
  - 之后：`docker image ls -q dsh-team-platform:<sha12>` 和 `dsh-team-user:<sha12>` 为空；`onlyoffice/documentserver:9.4.0` 的 `{{.Id}}` 与打包前相同。
  - 第 4 步对真实归档的任何读取拒绝都停下回到用户，不放宽读取规则，也不改本机标签。
  - 这一步也是 28.1 交接的「以包的标签做真实 Docker 构建」的证明（28.1 证据 ⑦）。
- ⑧ `pnpm check` 退出 0，其中 `pnpm lint:agents` 计入 `pnpm offline:pack`，`pnpm dead-code` 也在内；`openspec validate stage-3-agents-offline-capacity --strict` 退出 0。
- ⑨ giap-vps：`scripts/`、`platform/test/` 下的非 Markdown 改动不是 docs-only（`scripts/docs-only-diff.sh:49-63`），而且 `buildImages` 改了。受信父会话从 HEAD 恰为冻结 head、工作区干净的检出运行 `pnpm lane:vps <label> <sha> <branch>`，再跑 `pnpm lane:vps:post`；车道代码取自运行它的检出（28.1 证据 ⑥）。要求通过，`summary.json` 的 `images` 仍有三个角色。
- ⑩ PR：带 `diff-limit-exempt`，`## Runtime evidence` 写出 ①–⑨ 的命令、退出码和相关输出。写明没有测试的部分：
  - 真实的 `docker load` 及其 `{{.Id}}`，以及在 giap-vps 上从包安装（29.1、30.2）；
  - 经典镜像存储上的行为（开发机是 containerd 存储）；
  - 打包被信号中断。脚本不处理信号，留下的 `.work` 和包标签由下一次运行的 ③ 点名拒绝，由运营方删除。

Non-goals (28.2): `lane:vps:offline` 和上传（29.1）；真实导入、安装和离线证明（29.1、30.2）；design 决定 16 里尚不存在的文件及其清单项（30.1、32.1、33.1、38.1、38.4、41.1 各自加入）；arm64 包（design Non-Goals）；可复现构建、签名、把包打成单个归档文件；字体文件名文法的第二份实现；新建、删除或改指向任何 Document Server 标签；删除或改指向任何已有的本地镜像标签；`buildImages` 的角色校验；改 `deploy/import.sh`、`deploy/install.sh`、compose、`.env.example`、`AGENTS.md`；基线 §4 的其他钉定；合并 `onlyoffice/documentserver:9.4.0` 的多处字面量（27.1 Non-goals）；信号处理。
Review focus (28.2): 每种输入拒绝是否都在第一次写入和第一次 `pull`、`buildx` 之前；认领的 `EEXIST` 是否在清理范围之外；包标签检查是否先于 `buildImages`，是否不可能删掉调用前已有的标签；Document Server 标签是否在任何路径上都不被新建或改指向；读归档是否排除 attestation 后恰选一项，`images.json` 的 `manifest` 是否就是 `docker load` 会作为镜像目标的那一项（不是 `PIN`）；源文件是否只来自 `git archive <sha>`，工作区改动不进包；`images.json` 的 `manifest`、`config` 是否读自归档，而不是 `buildImages` 的 `id`；`manifest.sha256` 是否覆盖除自身外的全部文件、按字节序排列；模式是否与源文件模式和调用者的 umask 无关；自检是否用包内的 `import.sh`；失败后是否不留工作目录和包目录；`source` 的可读性检查是否对每个调用方都执行；车道传三个角色时 `buildImages` 的调用是否逐字节不变；字体是否从不进日志。
Settled (28.2，2026-12-06)：

- ① 实现 PR 带 `diff-limit-exempt` 整体合入（用户决定）。
- ② 采用 `PIN = sha256:e3da62a8…` 作代码常量，实现 PR 同时记入基线 §4（`docs/REQUIREMENTS_BASELINE.md:70`）（父会话决定）。
- ③ 任务行的验证命令在本 PR 改为 `pnpm test:integration platform/test/offline-pack.integration.test.ts`（父会话决定，同 27.1）。
- ④ 开发机是 containerd 镜像存储（Docker 29.1.3，父会话实测）；按摘要拉取 amd64 不动 `:9.4.0`，`docker save --platform linux/amd64` 成功（1.30 GB）。经典存储不在范围内，遇到时由 ⑦ 的停止规则回到用户。

## 29. 受信车道的离线包步骤（`scripts/vps-lane.mjs`）

依赖：第 28 组。

- [ ] 29.1 `pnpm lane:vps:offline <label> <old-sha|-> <new-sha> <branch>`：新增 vitest 项目 `offline`（`platform/test/**/*.offline.test.ts`，不被 `pnpm test:docker` 选中，只由本车道运行）；在本机对一个或两个 40 位提交打包（含真实 Document Server 镜像），带哈希上传到 giap-vps 的受信目录，作为受信步骤依次运行离线安装证明（第 30、39 组）、升级回滚演练（第 33 组）和容量小规模运行（第 38 组），按现有车道的围栏和证据规则记录；`scripts/README.md` 写入命令（用户决定 2026-11-29：不写入 `AGENTS.md`）；验证：`pnpm test:integration platform/test/vps-lane-offline.integration.test.ts` 覆盖参数拒绝、上传哈希不符时拒绝、步骤失败不记为通过

Suggested fixture level: expanded - 扩展受信车道的输入和远端步骤
Minimal mergeable slice: atomic - 新子命令和它的拒绝用例同一 PR

Fixture (29.1；#829): fixture level expanded。

Risk packs: selected - 受信车道的输入与失败语义（参数拒绝、上传不一致时在任何受信步骤之前失败、步骤失败不记为通过、没有测试文件不算通过）；证据诚实性（离线运行不得被记成 `test:docker` 通过）；共享验证主机（围栏、自有资源、磁盘、单飞）；密钥处理（模型密钥只进需要它的那一步，不进参数和日志）；现有车道（`pnpm lane:vps` 与 `pnpm lane:vps:post` 的行为不变）。not selected - 平台源码；关键路径；HTTP 契约；数据库；真实的离线安装证明本身（30.2）。

- 事实（只读核对）：
  - 任务行：`pnpm lane:vps:offline <label> <old-sha|-> <new-sha> <branch>`；新增 vitest 项目 `offline`（`platform/test/**/*.offline.test.ts`，不被 `pnpm test:docker` 选中，只由本车道运行）；在本机对一个或两个 40 位提交打包，带哈希上传到 giap-vps 的受信目录，作为受信步骤依次运行离线安装证明（第 30、39 组）、升级回滚演练（第 33 组）和容量小规模运行（第 38 组），按现有车道的围栏和证据规则记录；命令写入 `scripts/README.md`（用户决定 2026-11-29：不写入 `AGENTS.md`）。
  - 规格 `offline-delivery`「上传的包与本机不一致」：有一个文件的 sha256 与本机不同时，车道在运行任何受信步骤之前失败，不把这次运行记为通过。
  - 28.2 留给本任务的：以子进程运行 `node scripts/offline-pack.mjs <sha>`，每个提交一次；包目录 `<root>/.run/offline-pack/dsh-team-<sha12>/` 要么完整要么不存在；已有目录被打包脚本拒绝，「复用还是删除由 29.1 决定」；包的身份是它的 `manifest.sha256`；包自带 `deploy/import.sh --verify-only`（校验文件集合和每个文件的 sha256，不调 Docker）。
  - 现有车道（`scripts/vps-lane.mjs`、`vps-lane-remote.mjs`、`vps-lane-record.mjs`、`vps-lane-post.mjs`）：参数只认 `<label> <sha> <branch>`；上传的是一组平铺文件，远端 `prepare` 按 `hashes.json` 逐个核对；远端步骤清单写死为 `install`、`build`、`test:deploy`；通过判据要求 custody 和 `test:deploy`；`lane:vps:post` 发的 `dsh-team/docker` 状态含义是「`test:docker` 加 `test:deploy` 在这个 head 上通过」；围栏读取 custody 的资源日志和 `test-deploy-resources.jsonl`；步骤的环境里没有模型密钥；暂存根里已有一个 `images.json`（车道自己的，与包内同名文件不是一回事）。
  - `platform/test/vps-lane.integration.test.ts` 有效行约 772，接近 800 行上限；`scripts/vps-lane.mjs` 约 623。`vps-lane.mjs` 在模块顶层分派命令行，它的 `preUpload`、`upload`、`runUnit`、`poll`、`checkpoint` 等是私有函数并依赖模块级的中断状态；别的模块导入它就会运行车道。
  - 浏览器角色镜像只经 `scripts/verify-browser-runtime.mjs` 的资格检查交给用例（`test:docker`、`test:model` 都经它运行）；它的命令表里现在只有 docker 和 model 两项。
  - 现有的 `vitestCounts`（`scripts/vps-lane-record.mjs`）只解析通过数的总数，有失败时为 null，没有跳过数，也没有按文件的数目。
  - 主机上受信的模型密钥在 `~/.config/dsh-team/env`（基线 D16），`platform/test/ci-vps-worker.ts` 用 `process.loadEnvFile` 读取并只传 `DMXAPI_KEY`。
  - 本任务合并时仓库里还没有任何 `*.offline.test.ts`（第一个是 30.2）；vitest 对没有文件的项目以失败退出。
  - 主机（2026-12-22 只读查看）：根分区 59G，车道运行中可用约 24G；主机上没有 `onlyoffice/documentserver` 镜像；`tcpdump`、`nsenter` 已安装。
- 决定（编排方按用户 2026-12-22 的授权作出）：
  - 离线车道是独立的一种运行，不包含 `test:docker` 和 `test:deploy`：调试离线用例时不必每次多跑一小时的无关用例。因此它的结果不能经 `pnpm lane:vps:post` 发布：`post` 遇到离线运行的摘要必须拒绝；离线证据（`summary.txt`）由编排方贴进 PR 的 Runtime evidence。需要 Docker 证据门禁的 PR 仍要另跑一次 `pnpm lane:vps`。
  - 远端只有一个离线步骤：在审查过的源码里经 `scripts/verify-browser-runtime.mjs` 运行整个 `offline` 项目（全部 `*.offline.test.ts`，串行），这样浏览器角色镜像和 `test:docker` 一样经资格检查交给用例（30.2 和 39.1 需要真实浏览器，不必为此再改一次车道）。各用例从环境里拿到包的位置；一个用例需要旧包而本次没有旧包时怎样处理，由那个用例的任务（33.2）决定，摘要如实记录每个文件通过、失败、跳过的数目，跳过不算通过。
  - 新提交里没有任何 `*.offline.test.ts` 时，命令在打包之前拒绝并说明原因（否则要等打包和上传之后才由 vitest 报「没有测试文件」）。按 `git ls-tree -r --name-only <new-sha> -- platform/test` 判断，不看工作区。
  - 已有的包目录：先在包目录里运行它自带的 `sh deploy/import.sh --verify-only .`，通过则复用，不通过则拒绝并指出目录，由操作者处理；车道从不删除包目录。理由：同一提交的源文件相同，重复打包只多花两次冷构建的时间；校验保证复用的包自洽。
  - 上传：每个包在本次运行的 `build/` 下打成不压缩的 `package-<sha12>.tar`（上传后随 `build/` 一起删除），与现有文件一样平铺上传并按 `hashes.json` 核对。tar 的成员恰为 `manifest.sha256` 列出的路径加 `manifest.sha256` 本身：用 `-C <包目录>` 加显式文件列表打包，环境带 `COPYFILE_DISABLE=1`，参数只用 bsdtar 和 GNU tar 都接受的 `--no-xattrs --no-acls`（macOS 的 tar 否则会把扩展属性写成 `._*` 条目，远端包自带的校验会把它们当成清单外的文件拒绝）。离线运行的 `lane.json` 多一项 `packages: {"new": "<sha12>", "old": "<sha12>" 或 null}`，现有车道的 `lane.json` 不变。远端在暂存根下的 `packages/<sha12>/` 解开每个包（不与车道的 `images.json` 冲突），在包目录里运行包自带的 `sh deploy/import.sh --verify-only .`，再把每个包 `manifest.sha256` 的 sha256 写进 `prepare` 的 stdout JSON；本机把它与打包或复用时自己算出的值比较，不一致即记为 `prepare` 失败。期望值不随上传传输。任何一项不符都在启动任何单元之前失败。这样「任一文件不同」由三层挡住：tar 的哈希、包自己的清单、清单本身的哈希。
  - 模型密钥：远端的 `steps` 只在离线步骤之前读取主机的 `~/.config/dsh-team/env`，用 `util.parseEnv` 解析、不改 `process.env`，只取 `DMXAPI_KEY` 放进这一步的环境，并把它的值加入这一步日志的脱敏值（与代理值共用现有的脱敏）。`install`、`build` 的环境与现在逐字节相同。文件不可读，或该变量缺失或为空时，不启动 vitest，该步骤记为失败（没有退出码），不是通过；原因里不出现值。本机一侧从不读取该文件；测试只在替身的远端 HOME 里放一个金丝雀值。
  - 打包期间的中断：打包脚本没有信号处理。车道收到信号时不杀打包子进程，等它退出，再按现有的上传前中断处理（清空运行目录，按现有约定退出）；留下的 `.run/offline-pack/dsh-team-<sha12>.work` 或包标签由消息指出，车道不删。
  - 时限：离线单元 7200 秒、用例 1 800 000 毫秒是没有实测数据时的起点；33.2 和 38.5 加入各自的用例时按实测调整，并在 `vitest.config.ts` 里仿照 `stack` 项目记账。
- 命令与参数：
  - 根 `package.json` 新增 `"lane:vps:offline": "node scripts/vps-lane.mjs offline"`，`vps-lane.mjs` 末尾的分派加 `offline` 操作，错误前缀为 `lane:vps:offline:`。编排函数留在 `vps-lane.mjs`，直接复用其中的 `preUpload`、`upload`、`runUnit`、`fetchText`、`poll`、`checkpoint` 和信号处理。不依赖这些私有状态的部分（参数文法、打包与复用、tar、通过判据、`summary.txt`）放进新模块 `scripts/vps-lane-offline.mjs`，它只导入 `vps-lane-record.mjs` 和 `vps-lane-remote.mjs`，不导入 `vps-lane.mjs`（循环导入被禁止，而且导入它就会运行命令行），中断信号经参数传入。`UPLOADS` 改为每次运行一份的列表（现有车道的值和顺序不变），磁盘检查、`hashes.json` 和 `scp` 都按它计算，因此磁盘检查把包的 tar 也计入。任何文件不得超过行数上限。
  - 用法行固定为 `usage: pnpm lane:vps:offline <label> <old-sha|-> <new-sha> <branch> [--capacity]`（38.5 增加末尾显式选项）。拒绝（退出码与现有车道的参数拒绝相同，零远端调用、不留运行目录）：除原四参或四参后仅追加一次 `--capacity` 外的写法；标签不合现有文法或目录已存在；`<new-sha>` 不是 40 位小写十六进制的提交；`<old-sha>` 既不是 `-` 也不是这样的提交；新旧相同（或前 12 位相同，包目录会相同）；`<branch>` 不在 `<new-sha>`；新提交里没有 `*.offline.test.ts`；现有车道已有的拒绝（钉定缺失等）。标签与现有车道共用 `.run/vps-lane/<label>/`。文法错误（参数个数、sha 格式）以用法行退出 2，其余拒绝退出 1，与现有车道相同。新增拒绝的原因文字固定为：`<old-sha> is not a commit in this repository`；`old and new packages would share dsh-team-<sha12>`；`new commit <sha> has no platform/test/**/*.offline.test.ts`；`package <绝对路径> failed its own deploy/import.sh --verify-only; the lane never removes it`。打包失败时原因为 `offline-pack <sha> failed: <打包脚本 stderr 的最后一行>`。
- 运行顺序：准入 → 打包或复用（旧包在前，新包在后；任一失败即停，零远端调用）→ 现有的上传前检查和三个角色镜像的构建（离线用例可以用到浏览器镜像，沿用现有 `prepare` 不另写一套）→ 上传（现有文件加每个包的 tar）→ 远端 `prepare`（现有内容，加上解包、包自带的校验、在 stdout JSON 里报告每个包 `manifest.sha256` 的 sha256，并写出一个只含路径的 `packages.json`：`{"new": <目录>, "old": <目录或 null>}`；本机随即比较回报的哈希）→ `install`、`build` 单元（现有）→ 离线单元 → 围栏 → 摘要。
  - 离线步骤在远端的步骤表里名为 `test:offline`，日志为 `test-offline.log`，资源日志为 `test-offline-resources.jsonl`，单元时限对它为 7200 秒。步骤表里它的参数为 `['exec', 'node', 'scripts/verify-browser-runtime.mjs', 'offline', '--reporter=default', '--reporter=json', '--outputFile.json=../test-offline-report.json']`（步骤执行器在前面加 `pnpm`；工作目录是 `<暂存根>/source`，报告因此落在 `<暂存根>/test-offline-report.json`）。`verify-browser-runtime.mjs` 的命令表增加 `offline: [process.execPath, [vitest, 'run', '--project', 'offline']]`，后面的参数照现有方式转发给 vitest；它的用法文本有两处（抛出的错误和已知消息表），都改为 `docker|model|offline|dsh-api|first-run`。环境比现有步骤多 `DSH_TEAM_OFFLINE_PACKAGES=<packages.json 的路径>` 和模型密钥。
  - 计数：步骤结束后，`steps` 从报告里只取出每个文件的 `{file, passed, failed, skipped}`，写成 `<暂存根>/test-offline-counts.json`。车道只取回这个文件和已脱敏的日志；报告本身留在主机暂存目录（失败消息可能带出密钥）。`file` 为相对 `source/` 的路径，按路径排序；报告里状态为 `passed` 的计入 passed，`failed` 的计入 failed，`skipped`、`pending`、`todo` 的计入 skipped。报告缺失或无法解析即计数缺失，按不通过处理。现有的 `vitestCounts` 不改。
  - 围栏：远端新增操作 `fence-offline <暂存根>`：前快照照旧；后快照只读 `test-offline-resources.jsonl`，且该日志必须存在。离线单元状态未知时不取后快照，摘要不是通过（与现有的 `test:deploy` 处理相同）。
- 摘要与通过判据：`summary.json` 以 `"kind": "offline"` 标明这是离线运行（现有车道的摘要不加这个字段），记录新旧提交、每个包的 `manifest.sha256` 的 sha256 和是否复用、`prepare` 的核对结果、离线步骤的退出码和按文件的通过、失败、跳过数、围栏结果。通过当且仅当：运行完成、`prepare` 核对全部通过、离线步骤退出 0、计数存在、失败数为 0、通过数至少为 1、围栏无失败项；38.5 选中时另要求容量文件的精确通过计数。任何一项不满足时命令非零退出，`summary.txt` 的结论行为 `verdict NOT A PASS` 并列出原因。`summary.txt` 的格式照现有摘要，但章节是离线步骤，不出现 `test:docker` 或 `test:deploy` 的章节。
- `pnpm lane:vps:post`：在现有的失败项检查之前先看 `kind`，遇到离线运行的摘要以 `label <label> is an offline run; paste its summary.txt by hand, it is never posted` 拒绝，不调用任何 `gh`（不发状态、不改 PR 描述、不重跑检查）。
- vitest：`vitest.config.ts` 新增项目 `offline`：`include: ['platform/test/**/*.offline.test.ts']`，`fileParallelism: false`，用例时限 1 800 000 毫秒，不设 `passWithNoTests`。`pnpm test`、`pnpm test:integration`、`pnpm test:docker`、`pnpm test:deploy` 选中的文件集合不变。
- 测试（新文件 `platform/test/vps-lane-offline.integration.test.ts`，沿用 `vps-lane-fixture.ts` 和 `vps-lane-fake.mjs` 的替身；现有 `vps-lane.integration.test.ts` 已接近行数上限，本 PR 把任务行的验证命令改为 `pnpm test:integration platform/test/vps-lane-offline.integration.test.ts`；新增的替身放不进现有夹具文件时另放一个夹具文件）：
  - 每一种参数拒绝：固定的用法或原因、零 ssh/scp 调用、不留运行目录、不调用打包。
  - 打包：一个提交和两个提交时子进程的调用次数、顺序和参数；打包失败即停且零远端调用；已有包目录校验通过时复用（不调用打包）、校验不过时拒绝且目录原样保留。
  - 上传不一致：tar 在远端的哈希不符、包自带校验失败（含 tar 里混入一个 `._x` 条目）、清单哈希不符（替身在传输中把某个包的 tar 换成另一个自洽的包，并同步改写 `hashes.json` 里它的哈希，使第一、二层都通过，只有本机比较能拦住），各一例；都没有启动任何单元，摘要为失败，命令非零退出。tar 的成员列表恰为清单路径加清单本身。
  - 完整通过：单元和步骤的顺序、离线步骤的环境里有包路径变量、`packages.json` 的内容、摘要各字段、围栏用的是离线步骤的资源日志。
  - 步骤失败不记为通过：离线步骤非零退出；退出 0 但有失败用例；退出 0 但通过数为 0（全部跳过）；计数文件缺失或无法解析；围栏有失败项；单元状态未知；主机配置文件不可读或没有密钥变量（vitest 没有被启动）。每种都非零退出且摘要不是通过。
  - 打包期间收到信号：等打包子进程退出后按上传前中断处理，零远端调用，包目录和 `.work` 不被车道删除。
  - `scripts/verify-browser-runtime.mjs` 的现有测试为 `offline` 加一例（参数向量和报告参数的转发）。
  - 模型密钥：离线步骤的环境里有该变量，`install`、`build` 没有；它的值不出现在调用记录、摘要、`summary.txt` 和步骤日志里。
  - `post` 拒绝离线摘要：零 `gh` 写调用。
  - 现有车道不变：现有两个车道测试文件不改断言全部通过（包括 `lane.json`、上传文件列表及其顺序、`install` 和 `build` 的环境）。
- 文档：`scripts/README.md` 的车道一节加入命令、参数、包的复用规则、上传核对、通过判据、证据怎样进 PR（手工贴 `summary.txt`，不经 `post`）、磁盘占用的提示（每个包一份 tar 加一份解开的目录，再加角色镜像，都计入现有的磁盘检查，两个包时可能被它拒绝；暂存目录车道不删；用例 `docker load` 之后的占用不在检查之内）、旧提交的限制（旧提交必须包含当前检出的打包清单列出的全部文件，否则打包失败）；`platform/test/README.md` 加一句 `*.offline.test.ts` 的归属。不改 `AGENTS.md` 和 `constraints.yaml`。
- 必须保持：`pnpm lane:vps <label> <sha> <branch>` 和 `pnpm lane:vps:post <pr> <label>` 的参数、步骤、判据、摘要格式和证据文本逐字不变；CI 的 Docker 证据门禁不变；车道只在 giap-vps 上对 `dsh-team` 前缀的自有资源做清理；不改主机的 daemon 和防火墙。
- 证据：`pnpm check` 退出 0；`pnpm test:integration platform/test/vps-lane-offline.integration.test.ts` 退出 0；`openspec validate stage-3-agents-offline-capacity --strict --no-interactive` 通过；`pnpm lint:pr origin/main HEAD` 退出 0；先红；变异体（至少：清单哈希不核对、tar 哈希不符仍继续、全部跳过记为通过、离线步骤非零仍记为通过、计数缺失记为通过、`post` 接受离线摘要、密钥进了 `install` 的环境、没有测试文件时不拒绝、复用前不跑校验、删除了包目录、离线单元时限仍是 1800 秒）。真实运行不在本 PR：仓库里还没有离线用例，第一次真实运行在 30.2（#830），PR 描述如实写明，并写明届时可能回头修正车道。编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `pnpm lane:vps:post`：上传到主机的远端助手改了，这次运行证明现有车道在新助手上仍然通过。
- 不做：任何 `*.offline.test.ts`；`docs/INSTALL.md`；在车道里 `docker load` 包内镜像（由用例经 `install.sh` 做）；主机上 `onlyoffice/documentserver` 镜像的保留或清理规则（30.2 决定）；Docker 数据目录的磁盘预检；把离线证据并入 `dsh-team/docker` 状态。
- 改动行数：超过 400 行时 `diff-limit-exempt` 由编排方按授权决定并在 PR 描述写明原因。

Review focus (29.1): 上传的包有任何不一致时没有受信步骤被启动；没有测试文件、全部跳过、步骤失败、围栏失败都不是通过；离线摘要不能被 `post` 发成 Docker 证据；模型密钥只进离线步骤且不落日志；复用包之前一定校验、从不删除包目录；现有车道和它的证据文本逐字不变；共用逻辑经导出复用而不是复制；`vps-lane.mjs` 不超行数上限。

## 30. 离线安装证明与安装文档（`platform/test/`、`docs/`）

依赖：第 28、29 组。

- [ ] 30.1 包内安装文档 `docs/INSTALL.md`：离线全新安装步骤（`deploy/install.sh`、填写 `.env`、启动、在平台容器里运行 `node platform/dist/cli.js admin create <email>` 创建管理员（包里没有 pnpm）、插件安装源指向内网或关闭、关闭仓库探测、保持联网工具关闭）、模型配置为公网的 `deepseek-v4.1-flash` 地址和密钥变量名、RAGFlow 内网地址；写明运营方要提供的内网地址，以及模型出口是唯一需要放行的公网地址
- [ ] 30.2 giap-vps 离线安装证明用例 `platform/test/offline-install.offline.test.ts`（design 决定 17，`offline-proof`）：按 30.1 的命令序列安装；按镜像名过滤的 Docker 事件里无拉取、镜像 ID 一致、遥测关闭、Document Server 健康且挂载的字体文件与包内字体逐个 sha256 一致、出站目的地址在允许集合内且模型是唯一外部地址；再把模型地址改为 `http://192.0.2.1/v1` 重启实例，登录、文件区、Office 编辑器、知识库面板仍可用、模型明确报错；不改 daemon 和防火墙，不做内网重跑；验证：受信父会话 `pnpm lane:vps:offline <label> - <sha> <branch>` 运行该用例并留存证据

Suggested fixture level: expanded - 共享主机上的部署级验证
Minimal mergeable slice: atomic - 安装文档的命令序列就是证明用例执行的序列，必须一起合入

Fixture (30.1–30.2；#830): fixture level expanded。

Risk packs: selected - 共享验证主机（真实 Document Server、从包导入的镜像、固定容器名、部署锁、围栏和资源日志、磁盘与内存）；网络出站取证（抓包的特权调用、目的地址集合、宿主代理与 DNS）；密钥处理（模型密钥只经后台接口进入平台，不进日志、不发往不可达地址）；浏览器取证（验证主机上经隔离浏览器操作页面）；离线包清单（新增包内文件）；文档与执行一致（安装文档的命令就是用例执行的命令）。not selected - 平台源码（不改 `platform/src/`）；关键路径；HTTP 契约；车道脚本（除非第一次真实运行证明车道有错，那时在本 PR 里修并写明）；升级回滚（33.x）；容量（38.x）。

- 事实（只读核对；标「未验证」的只有真实运行能定）：
  - 契约：规格 `offline-delivery` 的安装文档要求和「离线安装证明」的场景、design 决定 17 的六项证据，这里不重抄。契约行：30.1 与 30.2 同一 PR。
  - 离线步骤给用例的东西（29.1）：工作目录是暂存根下的 `source`；环境里有 `DSH_TEAM_OFFLINE_PACKAGES`（指向 `packages.json`，内容 `{"new": <目录>, "old": <目录或 null>}`）、`DSH_TEAM_CI_RESOURCE_JOURNAL`（即 `test-offline-resources.jsonl`）、`DMXAPI_KEY`、浏览器运行时的变量；整个单元在 `docker` 组里；没有受管账本，也没有部署观察器。围栏要求资源日志存在、登记的目标全部消失、没有名字以 `dsh-team` 或 `dsh-browser` 开头的残留、daemon 和外部容器不变。
  - 实测（2026-12-23，本机对 `81f5585d` 打包）：一个包 2.0 G（Document Server 归档 1.2 G、用户镜像 601 M、平台镜像 89 M、字体约 131 M），打包 5 分半。验证主机 4 核、7 GiB 内存、根分区在车道运行中空闲约 26 G，Docker 数据根在同一分区，主机上没有 `onlyoffice/documentserver` 镜像。一个包的暂存（归档加解开的目录）约 4 G，导入后的镜像另算；本任务不需要裁剪车道的上传。
  - 现有的部署夹具（`withDeployment`）不能用：它构建车道自己的镜像、用 Document Server 替身、给 compose 叠加带测试标签的覆盖文件、依赖部署观察器。按安装文档的命令序列安装，需要一个新的夹具。
  - 包里没有 pnpm 和源码：管理员只能用 `docker compose --project-directory . --env-file .env -f deploy/compose.yml exec platform node platform/dist/cli.js admin create <email>` 创建（`docs/DEPLOY.md` 已是这个写法）。任务行里的 `pnpm --silent cli admin create` 在包里不可用。
  - 平台的默认设置：插件安装源默认是两个公网仓库，仓库探测默认开启，联网工具默认关闭。离线安装必须先经后台接口改掉前两项。
  - `platform/test/egress-capture.ts` 只按端口 53、80、443 计数，过滤器写死，不记目的地址，抓不到平台端口上的流量；它的特权调用是 `sudo -n` 下的 `timeout`、`nsenter`、`tcpdump`，2026-11-12 在受管车道里可用，在离线单元里是否可用未验证。
  - 验证主机上的页面自动化只有隔离浏览器加映射页面那一套（`isolatedBrowserRuntime`、`openMappedPage`、`navigateReady`，真实模型用例已在用）；本机全栈车道那套 Playwright 夹具不在主机上运行。
  - 主机上没有 RAGFlow；平台没有配置 RAGFlow 时知识库面板显示「未配置」状态。
  - 真实模型：`https://www.dmxapi.cn/v1`、`deepseek-v4.1-flash`，密钥变量名 `DMXAPI_KEY`。
- 决定（编排方按用户 2026-12-22 的授权作出）：
  - 一个 PR：新夹具的导出没有调用方时过不了死代码检查，所以夹具、抓包的扩展、用例、安装文档和包清单一起合入。实现分三段，每段之后由编排方跑一次真实的离线车道再继续：① 安装与镜像、遥测、字体四项；② 出站审计；③ 页面检查与模型不可达阶段。
  - 管理员命令按包里可用的写法（上面那条 compose exec）；任务行相应改掉。
  - 安装文档的后台配置步骤给出接口和页面两种做法里页面的做法（运营方用浏览器），用例走同样的接口。
  - 知识库面板的「仍可用」：主机上没有 RAGFlow，断言面板能打开并显示未配置状态，不造 RAGFlow 替身；安装文档写明内网 RAGFlow 由运营方提供。配置了 RAGFlow 的回答带来源由 41.1 的内网清单复核。
  - `onlyoffice/documentserver:9.4.0` 不带本项目前缀：用例不删除它（「只对自建资源做破坏性操作」），也不把它写进资源日志；围栏不要求删除。PR 描述写明它会留在主机上，之后的离线运行复用它（导入是幂等的）。
  - 抓包覆盖员工实例的网络命名空间（契约的出站审计）和平台容器的网络命名空间（「平台运行时没有安装」需要证据，实例的抓包看不到平台）；Document Server 自己的出站不在本用例里取证，PR 描述写明。
  - 模型不可达阶段用占位密钥，不把真实密钥发往 `http://192.0.2.1/v1`。
  - 页面检查用主机上已有的隔离浏览器加映射页面，判据是 DOM 上的稳定属性，不引入 Playwright。
  - 不调低实例的内存上限（安装文档里没有这一步）；只启动一个员工实例。
- `docs/INSTALL.md`（进包；面向运营方，中文）：
  - 前置：Linux amd64、Docker 和 Compose 的最低版本、操作用户；不需要 Node、pnpm、Git 和公网。
  - 步骤，每条命令单独成行、可原样复制：建部署目录和两个数据目录（`install -d -m 700`，绝对路径，归 uid 1000）→ 在包目录里 `sh deploy/install.sh <部署目录>` → 填 `.env`：必填项 `PLATFORM_HOST=0.0.0.0`、`PLATFORM_PORT`、`PLATFORM_PUBLIC_URL`、`PLATFORM_DATA_DIR`、`PLATFORM_MANAGED_CONFIG_DIR`、`DEPLOY_DOCKER_GID`、`PLATFORM_SECCOMP_PROFILE=/app/images/seccomp/dsh-user.json`、`DOCUMENT_SERVER_JWT_SECRET`；`PLATFORM_IMAGE` 和 `PLATFORM_USER_IMAGE` 已由安装脚本写入，不要改，也不需要 `docker pull`；其余变量的含义引用 `docs/DEPLOY.md` 的变量表，不复制 → 启动（`docker compose --project-directory . --env-file .env -f deploy/compose.yml up -d`，等 Document Server 健康）→ 创建管理员（上面那条 compose exec）→ 后台设置：插件安装源改为内网镜像地址并关闭仓库探测、联网工具保持关闭、模型（公网地址、模型名；密钥在后台模型设置页输入，不进文档、命令行和 `.env`，平台以变量 `DSH_TEAM_MODEL_API_KEY` 交给实例，文档只出现这个变量名）、RAGFlow 的内网地址和密钥同样在页面里填。
  - 运营方必须提供的内网地址清单；「模型出口是唯一需要放行的公网地址」；已有 `.env` 时安装会拒绝并提示升级脚本（升级脚本在后续版本的包里才提供，文档注明）；包里的 `docs/DEPLOY.md` 是源码构建手册，这里只引用它的变量表和 Document Server 小节（它的变量表把平台镜像写成本地构建的标签、并让人拉取镜像，离线安装不适用，文档写明以本文为准）。
  - `docs/DEPLOY.md` §1 前置条件里「不提供断网安装材料」的那一句改为指向本文档（只改这一处；它开头和结尾说「本文档不是离线手册」仍然成立，不改）。
- 包清单：`scripts/offline-pack.mjs` 的文件清单加 `docs/INSTALL.md`，`platform/test/offline-pack.integration.test.ts` 的目录树和文件数同步。此后不含 `docs/INSTALL.md` 的提交不能再被打包（`scripts/README.md` 已写明旧提交的限制）。
- 抓包的目的地址模式（`platform/test/egress-capture.ts`，同一实现加一个模式，不另写一份；进程启动、特权调用、监听确认、停止和退出确认共用，现有按端口计数模式的命令参数、计数和错误文字逐字不变）：
  - 只记连接发起：过滤器为 `(tcp[tcpflags] & (tcp-syn|tcp-ack)) == tcp-syn or udp or icmp or ip6`。非回环接口上出方向的 TCP `Flags [S]` 记为「地址:端口/tcp」，UDP 记为「地址:端口/udp」，其余记为「地址/<协议>」；回包不计（平台和 Document Server 连进实例时，实例的回包也是出方向）。回环上的行只解析、不计入，但其中内置 DNS 的应答另用（见允许集合）。不记载荷。去重后的条目超过 64 条时失败而不是丢弃。
  - 保留金丝雀：停止前向该网络网关的 udp/9 发一个包，停止要等到它出现；它的目的地址必须出现，并从审计集合里单列，不算违规。
  - `egress-capture.integration.test.ts` 先红：解析样例行得到目的集合、回包不计、回环不计、入方向不计、IPv6 和 ICMP 的记法、超限失败、无法解析的行失败、金丝雀单列、缺金丝雀失败；旧模式的用例不改。
- 离线部署夹具（`platform/test/offline-deployment-fixture.ts`，33.2 和 38.5 复用）：
  - 读 `DSH_TEAM_OFFLINE_PACKAGES`；变量缺失或文件不合法时失败并点名（不跳过）。
  - 准入，全部在任何写操作之前：取部署锁（非阻塞，持有到清理结束）；运行用户的 uid 是 1000（平台容器以它运行；夹具不 chown）；三个固定名字的容器都不存在；Compose 版本够；Docker 数据根所在分区的空闲不少于 12 GiB（一个包导入后的镜像加解开的 Document Server 层的保守估计，注释里写依据，第一次真实运行后按实测调整），不足时带数字失败。抓包特权的探测不在夹具里（只有安装证明用），放在用例自己的准入里：对自己的网络命名空间抓一秒，失败时点名 `sudo -n` 和具体命令。
  - 登记在创建之前：两个包镜像（`dsh-team-platform:<sha12>`、`dsh-team-user:<sha12>`）的归属为镜像上的 `dsh-team.source-sha`；三个固定名字的容器和 compose 默认网络 `<项目名>_default` 的归属一律为 `{"com.docker.compose.project": <项目名>}`（compose 不加覆盖文件，这是这四个资源上唯一属于本次运行的标签，升级重建容器后也不变；现有删除函数按任意标签键核对，不用改）。清理日志读回时的归属文法不改：离线车道的资源日志只由围栏按种类和名字读取，不经 `readCleanupJournal`；保管清理和本机栈车道的文法保持只接受 `dsh-team.*` 键（放宽它会让别的车道能凭 compose 项目名删掉真实部署的容器）。平台排空对测试标签的硬要求改成可选的归属参数，现有调用方不传、行为不变，离线夹具传 compose 项目名这个键。员工的容器、两个卷和网络在注册该员工之后、启动实例之前，用现有的员工登记函数以 `dsh-team.user` 登记（为此从 `user-image-fixture.ts` 导出资源登记的构造函数，并把 pty 和员工登记函数对生命周期对象的依赖收窄到它们实际用到的字段）。
  - 部署目录建在暂存根下 `deployments/dsh-team-offline-<8 位十六进制>`（compose 按目录名取项目名，网络名因此带本项目前缀）；数据目录和受管配置目录建在其中并归平台用户所有。
  - 安装按文档的命令序列：`sh deploy/install.sh <部署目录>`（工作目录是包目录）→ 写 `.env` 的必填项（端口取空闲端口，JWT 密钥随机生成，不打印）→ `compose up -d` → 等 Document Server 健康（上限 8 分钟）和平台 `/healthz`。
  - 夹具的接口不带安装证明专有的东西：准入、登记一个包的镜像、把一个包安装到一个部署目录、在部署目录里运行 compose、pty 创建管理员（复用现有的 pty 驱动）、清理；并给出包目录、部署目录、平台地址和 `images.json` 的内容。本 PR 只实现用例实际调用的部分（准入、登记一个包的镜像、把包安装到一个部署目录、在部署目录里运行 compose、pty 创建管理员、清理），按 33.2 能沿用的形状写（包和部署目录都是参数）；运行包里的其他脚本、第二个部署目录等由 33.2 在需要时加入，本 PR 不写、不导出。
  - 清理在 `finally`：平台 SIGTERM 排空 → 按登记删除员工和 compose 的容器（带匿名卷）、卷、网络、两个包镜像 → 确认 Document Server 的匿名卷没有残留 → 删除部署目录 → 释放锁。清理自己的失败要让用例失败。
  - 失败时的诊断写进步骤日志：`compose ps`、平台和 Document Server 日志的末尾、`free -m`、`df`；不含 `.env` 的值和密钥。
- 用例 `platform/test/offline-install.offline.test.ts`（一个文件；一次安装；各项证据是各自的 `it`，顺序执行，后面的依赖前面的状态：前面失败时后面的以「前置未完成」失败，不跳过）：
  - 顺序：① `beforeAll`（带明确时限）：准入（含抓包特权探测）→ 记下起始时刻并启动镜像事件流 → 安装 → 等健康 → 创建管理员 → 后台设置；② 文档与执行一致 → 镜像一致（三个标签和 compose 的三个容器）→ 字体；③ 真实任务与出站审计（第一次启动实例只在这里，同时核对员工容器的镜像 ID 和遥测）；④ 模型不可达阶段；⑤ 最后一个 `it`：停止事件流，判定无拉取和正向对照；`afterAll`：清理。
  - 文档与执行一致：安装、启动、创建管理员三条命令在用例里写成模板常量，断言包里的 `docs/INSTALL.md` 逐字含每个模板；执行时只把 `<部署目录>`、`<email>` 换成本次的值，不加别的参数，工作目录与文档一致。
  - 无拉取：事件流用 `docker events --since <起始时刻> --filter type=image --format '{{json .}}'` 流式读取（不在事后一次性查询：daemon 保留的事件数有限，共享主机上可能被冲掉）；按三个镜像名过滤后 `pull` 为零；正向对照：三个镜像（含 `onlyoffice/documentserver:9.4.0`）各至少一条 `load`，否则名字过滤写错时零拉取会假绿（事件形态未验证：第一次运行把过滤前后的事件都写进日志，按实际形态定对照；主机上已有 Document Server 镜像时导入可能不产生 `load`，那时按实际事件定它的对照并写明）。
  - 镜像一致：三个标签的镜像 ID 等于 `images.json` 记录的清单摘要或配置摘要之一（`import.sh` 的判据）；平台、网络持有者、Document Server 容器的镜像 ID 与之相符；员工容器的在第③步核对。
  - 字体：Document Server 为健康；字体挂载只读且源是部署目录的 `assets/fonts`；容器里字体目录的文件集合和逐个 sha256 与包里 `manifest.sha256` 的字体行双向相等（文件名以 NUL 分隔读取）。
  - 后台设置（在 `beforeAll` 里，经后台接口）：插件安装源设为一个 `.invalid` 主机名的占位地址并关闭仓库探测；联网工具保持默认的关闭并读回确认；模型配置为真实地址、模型名和 `DMXAPI_KEY` 的值（只经这一个请求体进入平台）。
  - 就绪前开始抓包：实例由平台创建和启动，用例拿不到启动钩子。每次启动之前先开 `docker events --filter type=container --filter event=start --filter container=dsh-team-u-<id> --format '{{json .}}'`，收到 start 事件后立即对该容器的网络命名空间开始抓包，并沿用现有的「先监听、后宣告」核对（实例日志里 web 就绪那一行必须晚于开始监听）；竞争输了就按现有的失败文字失败，不重试；证据里记录从 start 事件到开始监听的毫秒数。重启之前先停掉上一次抓包（重启后是新的网络命名空间）。
  - 允许集合：平台地址和 Document Server 地址（从该员工网络的 `docker network inspect` 读出）；Docker 内置 DNS：回环上的 127.0.0.11 不计，它向上游的转发（如果出现在实例的命名空间里；未验证）计入「Docker 内置 DNS」，上游地址只取实例 `/etc/resolv.conf` 里 `# ExtServers:` 一行列出的地址的 53 端口（其中 `host(…)` 形式的条目表示查询从宿主的命名空间发出，实例里看不到，不进集合；第一段先按原文记录这一行，据此定解析规则），单独记进证据；模型：抓包里回环上内置 DNS 对模型主机名的 A 应答（沿 CNAME 链），并上抓包结束后在实例里 `getent ahostsv4` 的结果，这些地址的 443 端口。宿主若有透明代理，命名空间里看到的是改写之前的地址，与 DNS 应答一致，不另外处理。
  - 真实任务与出站审计：注册员工、登录、启动实例（抓包如上）；完成一轮真实模型对话（写一个小文件并核对字节，复用真实模型用例已有的那套 RPC）；停止抓包。判据：出站集合包含于允许集合；模型地址至少出现一次，并且除 DNS 上游外是唯一的外部地址；抓包里没有对插件源占位主机名的 DNS 查询（运行时没有访问插件源）。同一时间窗口内用同一模式对 `dsh-team-platform` 的网络命名空间再抓一份：允许集合是它所连各网络上的私有地址加同样的 DNS 上游，外部地址数为 0（平台运行时没有安装）。平台这份的金丝雀以 `docker exec dsh-team-platform node -e <现有金丝雀脚本> <网关>` 发出（平台镜像的默认用户），网关取 `docker network inspect <项目名>_default` 的 IPAM 网关；它单列，不算违规。
  - 遥测：复用现有的进程环境读取脚本（从 `web-startup-fixture.ts` 导出，不复制；它核对的受信主机取 `PLATFORM_PUBLIC_URL` 的主机和端口），容器里只返回「遥测已关闭」这一个布尔值；读任何容器字段只用 `--format` 取单个字段，不打印完整的 `docker inspect`，失败消息里不带容器环境（实例环境里有模型密钥和实例令牌，车道只对 `DMXAPI_KEY` 的值脱敏）。
  - 模型不可达阶段：重启之前在实例里以员工用户用现有的 python-docx 写法生成一个 DOCX（不经模型）；经后台接口把模型地址改为 `http://192.0.2.1/v1` 并显式传占位密钥（不传会沿用真实密钥），重启实例并重新抓包，这一阶段允许集合里的模型项换成 `192.0.2.1:80/tcp`；登录、实例启动、文件区列出上一步的文件、打开那个 DOCX 的 Office 编辑器到就绪、知识库面板为未配置状态（页面检查经隔离浏览器的映射页面；编辑器和面板的选择器（提示框架、编辑器 iframe、`#editor_sdk`、就绪选择器、`data-dsh-team-kb-state`）搬进新的无依赖模块 `platform/test/office-dom-selectors.ts`（只导出字符串和纯函数，不导入 Playwright、vitest 或其他夹具）；`office-editor-stack-fixture.ts`、`office-hints-stack-fixture.ts`、`knowledge-panel-stack-fixture.ts` 改为从它导入，离线用例也只从它导入：直接从栈夹具导入会把 Playwright 和栈车道的播种脚本带进离线用例）；一轮对话用同一套 RPC 发出，时限 15 分钟，判据是对应的回合以错误结束、错误码属于传输类（不断言文字：不可达地址多半是连接超时而不是拒绝），记录从发送到终态的耗时，第一次真实运行后按实测收紧；这一阶段的出站集合包含于允许集合。
  - 用例不改 daemon、防火墙和主机的 DNS；结束时主机上没有本次登记的任何资源。
  - 第一段（①）除了它自己的四项，还把后两段依赖的未知量以「只记录、不判定」的方式收集进日志：新模式抓包的原始集合、实例 `resolv.conf` 的 ExtServers、从 start 事件到开始监听和到 web 就绪的耗时、Document Server 变健康的耗时、峰值时的 `free -m`、镜像事件的原始形态。
- 时限：`beforeAll` 和 `afterAll` 显式给出（20 分钟和 10 分钟；钩子的默认时限只有 10 秒）、每个 `it` 用 `offline` 项目的默认时限；第一次真实运行后按实测把单元时限和用例时限记进 `vitest.config.ts` 的注释（29.1 留下的要求）。
- 集成测试（不需要 Docker）：`offline-deployment-fixture.integration.test.ts` 覆盖包变量的拒绝、`.env` 必填项的写入（0600、其余行不变）、登记先于创建的顺序（用记录调用的替身）、清理顺序和「清理失败让用例失败」；抓包模式见上；`offline-pack` 的目录树。
- 必须保持：现有 `pnpm test:docker`、`pnpm test:deploy` 用到的夹具行为不变（导出和可选参数的增加不改变现有调用的结果）；抓包的端口计数模式不变；车道脚本不改（见上）。
- 证据：实现方：`pnpm check` 的各分项（格式、lint、类型、单元、死代码、重复代码、`pnpm lint:pr`）和上述集成测试退出 0，先红，变异体（文档少一条命令、`pull` 事件不判、正向对照去掉、镜像 ID 不比、字体少一个文件、目的地址超出集合不判、回包被计入、清理不删包镜像、登记晚于创建）。编排方：`pnpm lane:vps:offline <label> - <sha> <branch>` 在最终提交上通过，摘要贴进 PR 的 `## Runtime evidence`；同一提交上 `pnpm lane:vps` 加 `pnpm lane:vps:post`（Docker 证据门禁）。
- 不做：内网重跑；RAGFlow 替身；删除 Document Server 镜像；Document Server 的出站取证；升级演练（33.2）；容量运行（38.5）；车道上传的裁剪。
- 改动行数：远超 400 行（夹具、用例、抓包扩展、文档同一 PR），`diff-limit-exempt` 由编排方按授权决定并在 PR 描述写明原因。

Review focus (30.1–30.2): 用例执行的命令与包里文档的命令逐字一致；每项证据都能在证据不成立时失败（无拉取有三个镜像的正向对照、目的地址集合是「包含于」且模型必须出现、只记连接发起）；compose 资源的归属键在升级重建后仍成立；登记先于创建，清理在失败路径上也执行且自己的失败不被吞掉；不删除、不登记不属于本项目的镜像；真实密钥和实例令牌不进日志和失败消息、不发往不可达地址；抓包的旧模式不变；夹具可被 33.2 和 38.5 复用而不带安装证明专有的东西；不改 daemon、防火墙。

## 31. 忙碌探测（`platform/src/cli.ts`；复用 `platform/src/orchestrator/` 的部分为关键路径）

- [ ] 31.1 平台 CLI 子命令 `busy`（在平台容器内运行）：对每个运行中实例，复用空闲判定的 Session 列表 `running` 判定 Agent 回合，读 Document Server 容器的已建立 TCP 连接判定该实例网络上是否有打开的 Office 编辑器；有任一忙碌或结果未知时列出邮箱和原因、非零退出；平台不在运行时以「无法确认」非零退出；输出不含 cookie、令牌或内容；使用外部 Document Server 时编辑器状态记为未知，未配置时记为没有编辑器；集成测试用 Docker 和 DSH 替身覆盖空闲、回合运行中、编辑器打开、状态未知、外部 Document Server 五种结果；更新 `platform/README.md` CLI 段；验证：`pnpm test:integration`、`pnpm test:cli` 通过；本机 `pnpm test:stack` 新增用例（真实 Document Server）：员工打开一个 DOCX 编辑器时 `busy` 列出该员工，关闭并结算后不再列出；判据不成立时按 design Open Questions 回到用户

Suggested fixture level: expanded - 新的 CLI 子命令读取运行中实例的状态，是备份和升级的前置判定
Minimal mergeable slice: atomic - 子命令和它的四种结果用例同一 PR

Risk packs (31.1): fixture level expanded（与 issue 建议一致）。selected：

- 关键路径：只改 `orchestrator/index.ts`（导出三个现有函数）和 `orchestrator/client.ts` 的 `logs`（加可选请求体，用来读 exec 输出），外加 orchestrator README 一行；PR 描述写明触及关键路径，需人工逐行审查（AGENTS.md Critical Paths）。
- Secrets / redaction：命令从 `instances.dsh_cookie` 读出每个实例的 DSH cookie，经 `readTaskState` 放进 `Cookie` 头（`task-state.ts:35-75`）；输出只许有用户标识、邮箱和三个固定原因（spec `backup-upgrade/spec.md:9`，baseline F6，AGENTS.md Observability）。
- External service：读 DSH 的 Session 列表；在 Document Server 网络持有者里建一次 exec。不写 DSH，不改任何容器状态。
- Public CLI contract：帮助文字、输出行格式和退出码由 32.1 的 `backup.sh` 用 POSIX sh 解析，33.1 用帮助判断平台有没有 `busy`。
- Error handling：任何读不到、读不懂的情况都记为未知，不记为空闲。

not selected：Auth（不加 HTTP 路由，`schemas/openapi.json` 不变）；Schema / 迁移（只读现有列，迁移 8）；`pnpm test:docker` / `pnpm test:deploy`（`test:deploy` 的 Document Server 是替身，开不了编辑器，`deploy/README.md:23`）。
Governing invariant (31.1): `busy` 以 0 退出，当且仅当同时满足三条：平台的 `/healthz` 在 2 秒内答 200 和 `{"status":"ok"}`；数据库可读；状态为 `running` 或 `starting` 的每一行都被肯定地判为没有回合、没有编辑器。其余情况都以 1 退出。stdout 只含 `<用户标识>\t<邮箱>\t<原因>` 行，原因只有 `回合运行中`、`编辑器打开`、`状态未知` 三种。stderr 只含用法行，或 `无法确认：平台没有运行`，或 `无法确认`。任何输出都不含 cookie、令牌、Session 内容、连接表原文、容器标识或地址。

Pause probe (31.1，实现之前由父会话在本机运行；判据全部成立才开始写代码):

- 待证判据：打开编辑器时，Document Server 网络命名空间里有 TCP 连接同时满足三条：状态 `01`（ESTABLISHED）、本地端口 80、对端 IPv4 在该实例的 `/28` 内。
  - 读这个命名空间要经持有者 `dsh-team-documentserver-net`。它是 `DOCUMENT_SERVER_CONTAINER_NAME`，也是记录进 `instances.document_server_container_id` 的容器（`deploy/compose.yml:24,56-66,83`；orchestrator README:24-26）。它跑平台镜像，镜像里有 `cat`，`/proc/net/tcp` 任何用户都可读（`platform/Dockerfile:24-27`），所以不依赖 onlyoffice 镜像有没有 `ss`。
  - 「该实例网络」取实例行 `upstream_host` 所在的对齐 `/28`：每个实例网桥都是对齐的 `/28`，各实例互不重叠（orchestrator README:11,13）。编辑器流量走「浏览器 → 网关 → DSH（base+2）→ Document Server（base+4:80）」（`docs/LOCAL_STACK.md:205` 的 `/sidebar/onlyoffice/ds/` 路径）。
- 做法：在 origin/main 上跑一次不改动的本机 `pnpm test:stack`，另开一个终端每秒采样一次。代价是一次完整车道运行，RAGFlow 检索照旧是五次。采样只用 `docker exec` 读 `/proc/net/tcp`，网络只用 `docker network inspect -f`。不对持有者或 Document Server 做完整的 `docker inspect`：持有者的 `Config.Env` 里有 JWT（`platform/test/document-server-net-fixture.ts:42`）。

P-a，采样（另一个终端，在 `pnpm test:stack` 启动后运行；持有者消失时自行结束）：

```sh
d="$TMPDIR/busy-probe"; mkdir -p "$d"; h=dsh-team-documentserver-net
up() { [ "$(docker container inspect -f '{{.State.Running}}' "$h" 2>/dev/null)" = true ]; }
until up; do sleep 1; done
read_tables='for f in /proc/net/tcp /proc/net/tcp6; do if [ -e "$f" ]; then echo "F $f"; cat "$f"; else echo "A $f"; fi; done'
while up; do
  { echo "T $(date +%s)"
    if s=$(docker exec --user 65534:65534 "$h" sh -ec "$read_tables" 2>> "$d/errors.txt"); then
      printf '%s\n' "$s" | awk '$1 == "F" || $1 == "A" { print; next } $4 == "01" { print "E", $2, $3 }'
    else echo X; fi
    if nets=$(docker network ls --format '{{.Name}}' 2>> "$d/errors.txt"); then
      for n in $(printf '%s\n' "$nets" | grep '^dsh-team-net-'); do
        docker network inspect -f 'N {{.Name}} {{range .IPAM.Config}}{{.Subnet}}{{end}}' "$n" 2>/dev/null
      done
    else echo X; fi; } >> "$d/samples.txt"
  sleep 1
done
```

- exec 失败或 `docker network ls` 失败时，该采样里写一行 `X`，错误文字进 `errors.txt`。P-c 把该采样记为失败，绝不当作 0。
- 网络在车道中途被删时的 `No such network` 竞态被丢弃，该网络在这个采样里没有 `N` 行。
- 每个连接表文件先写存在标记：存在写 `F <文件>`，不存在写 `A <文件>`。所以持有者里没有 `/proc/net/tcp6` 不算失败。

P-b，exec 通道。在平台健康之后运行一次，只为验证生产路径：平台容器里 exec 起来的 `node` 进程能用 Docker socket（compose 的 `group_add`），而且非升级的 `POST /exec/<id>/start` 返回的多路复用流会在 EOF 处结束：

```sh
docker exec -i dsh-team-platform node --input-type=module - <<'EOF'
import { request } from 'node:http';
const call = (method, path, body) => new Promise((resolve, reject) => {
  const data = JSON.stringify(body);
  const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) };
  const req = request({ socketPath: process.env.PLATFORM_DOCKER_SOCKET, method, path, headers }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks) }));
  });
  req.on('error', (e) => reject(new Error(String(e.code))));
  req.end(data);
});
const exec = { AttachStdout: true, AttachStderr: true, Tty: false, User: '65534:65534', Cmd: ['cat', '/proc/net/tcp'] };
const created = await call('POST', '/containers/dsh-team-documentserver-net/exec', exec);
const started = await call('POST', `/exec/${JSON.parse(created.body).Id}/start`, { Detach: false, Tty: false });
const frames = { 1: [], 2: [] }; const b = started.body; let i = 0;
while (i + 8 <= b.length) { const n = b.readUInt32BE(i + 4); (frames[b[i]] ??= []).push(b.subarray(i + 8, i + 8 + n)); i += 8 + n; }
console.log(JSON.stringify({ created: created.status, started: started.status, type: started.type, rest: b.length - i,
  stderr: Buffer.concat(frames[2]).toString(), lines: Buffer.concat(frames[1]).toString().split('\n').length }));
EOF
```

P-c，计数（车道结束后）。正常采样里，每个实例网络输出一行 `<秒> <网络> <c4> <c6>`。c4 是 `/proc/net/tcp` 里的匹配数；c6 是 `tcp6` 里 IPv4 映射地址的匹配数，`tcp6` 不存在时写 `-`。失败的采样（有 `X`，或者没有 `F /proc/net/tcp`）只输出一行 `<秒> X`：

```sh
node -e '
const n = (a) => a.split(".").reduce((s, x) => s * 256 + Number(x), 0);
const le = (h) => h.match(/../g).reverse().map((x) => parseInt(x, 16)).join(".");
const out = []; let s;
const flush = () => { if (s === undefined) return;
  if (s.failed || !s.v4) { out.push(`${s.t} X`); return; }
  for (const [name, cidr] of s.nets) { const base = n(cidr.split("/")[0]); const c = [0, s.v6 ? 0 : "-"];
    for (const [l, r] of s.conns) { const [ra] = r.split(":"); const v6 = ra.length === 32;
      const v4 = v6 ? (ra.startsWith("0000000000000000FFFF0000") ? ra.slice(24) : null) : ra;
      if (l.endsWith(":0050") && v4 !== null && ((n(le(v4)) & ~15) >>> 0) === base) c[v6 ? 1 : 0]++; }
    out.push(`${s.t} ${name} ${c[0]} ${c[1]}`); } };
for (const line of require("fs").readFileSync(process.argv[1], "utf8").split("\n")) { const f = line.split(" ");
  if (f[0] === "T") { flush(); s = { t: f[1], nets: [], conns: [], failed: false, v4: false, v6: false }; }
  else if (f[0] === "X") s.failed = true;
  else if (f[0] === "F") { if (f[1] === "/proc/net/tcp") s.v4 = true; else s.v6 = true; }
  else if (f[0] === "N") s.nets.push([f[1], f[2]]); else if (f[0] === "E") s.conns.push([f[1], f[2]]); }
flush(); console.log(out.join("\n"));' "$TMPDIR/busy-probe/samples.txt" > "$TMPDIR/busy-probe/counts.txt"
```

- 时间窗用截图的 mtime 定：`find reports/stack/<runId> -name '*.png' -exec stat -f '%m %N' {} + | sort -n`。
- 网络身份按名称 `dsh-team-net-<用户标识>` 认，不按出现顺序认。最先出现的那个网络属于 `unconfiguredEmployeePanel` 启动的知识库用户（`platform-stack.stack.test.ts:324-332`），它在 W_open 之前就已停用；A 之后才启动（`:487,588`），可能拿到同一个 `/28`，但网络名不同。
  - A：W_open 里每个有效采样都在场的那个网络。
  - B：`office-editor/b/office-editor-docx-open.png` 的 mtime 那一刻在场、但不是 A 的那个网络。B 在隔离车道里停用，早于 W_open。
  - 符合 A 或 B 定义的网络不是恰好一个时，这次探测无法判定：回到父会话重跑，不算判据失败。
- 时间窗：
  - W_open：officeIdle 会话 `office-idle/` 下 `office-editor-docx-open.png` 的 mtime 加 15 秒，到同一目录 `office-editor-docx-saved.png` 的 mtime。编辑器载入后要空闲保持 210 秒才开始键入，这一段就是那 210 秒（`office-idle-stack-fixture.ts:20,187-199`）。
  - W_both：A、B 同名编辑时两个编辑器同时开着的一段。从 `office-editor/office-editor-docx-open.png` 和 `office-editor/b/office-editor-docx-open.png` 两者 mtime 较晚的那个起，到 B 的浏览器关闭为止。这一段验证同一个持有者的连接表按各自的 `/28` 分给两个实例。原定义（较晚的 open 加 15 秒，到较早的 saved）按截图节奏必为空窗：两张 open 与两张 saved 截图只差 2 秒（探测结果，#831 issuecomment-7473320798）；权威证明是 ⑥ 的 test:stack 用例。
  - W_closed：从 W_open 那张 saved 截图的 mtime 起，到 A 的网络从采样里消失为止（空闲停止）。
  - W_none：从 A 的网络第一次出现起，到旧格式预览车道的最后一张截图为止（`platform-stack.stack.test.ts:522`）。这段时间里有对话、知识库、归档和旧格式预览，工作台开着，但没有编辑器。之后 `commandReach`（`:530`）会从 A 访问 +4:80，Office 提示车道的截图要等编辑器落定才拍，所以这两段都不算进 W_none。
- 判定。下面都取 c4+c6（c6 为 `-` 时按 0 计）。出现下面任一情况，这次探测都无法判定，回到父会话重跑：
  - W_open、W_both、W_closed、W_none 里有任何 `X` 采样（窗外的 `X` 不管）。
  - W_open 或 W_both 里有效采样少于 5 个。两张 saved 截图都在共用的 `meeting.saved()` 关口之后才拍（`office-editor-stack-fixture.ts:338-341`），W_both 可能很短甚至为空，判定 1 不能空真成立。
  - W_open、W_none 里某个采样没有 A 的行，或 W_both 里某个采样缺 A 或 B 的行。这只算无法判定，不算网络已消失。W_closed 的终点按 A 的网络在连续有效采样里不再出现来认。
  1. W_open 里 A 的每个采样都至少为 1；W_both 里 A 和 B 的每个采样都各自至少为 1。
  2. W_closed 里，saved 截图之后 120 秒内出现 0；此后直到 A 的网络消失，一直为 0。实测的 S（saved 截图到第一个 0 的秒数）写进 PR，并写进 `BUSY_SETTLE_MS` 的注释。
  3. W_none 里，连续非零的采样不超过 10 秒（`design.md:353` 接受短暂下载连接造成的误报）。
  4. 匹配只出现在 c6 里，不算判据失败。这时由父会话把下文「只读 `/proc/net/tcp`」改成两个文件都读、按 IPv4 映射地址解析，然后再实现。
  5. P-b 输出 `created` 201、`started` 200、`type` 为 `application/vnd.docker.multiplexed-stream`、`rest` 0、`stderr` 为空、`lines` 大于 1。
- 停止规则：
  - 1、2、3 任一不成立：判据不能可靠反映打开的编辑器。按 design Open Questions（`design.md:379`）回到用户，第 31 组暂停，不改用更弱的判据。可以提给用户的备选是 Document Server Command Service 的 `info`（同名编辑车道已在持有者回环里使用，`docs/LOCAL_STACK.md:196`），本 block 不实现它。
  - 5 不成立：回到父会话。这是通道问题，不是判据问题。

Build shape (31.1):

- 现状：
  - 空闲判定的 Session 列表判据在 `orchestrator/task-state.ts`。`taskStateFromResponse`（`:13-32`）只在信封、`rpcId` 和每项布尔 `running` 都对时，才给出 `idle` 或 `busy`，其余都是 `unknown`。`readTaskState`（`:35-131`）按行里的 `host`、`port`、`cookie` 和配置里的 `authority`、`publicUrl` 向 DSH 发 `POST /api/session/list`；它自带 2 秒期限（`:52-55`）、1 MiB 上限（`:95`），任何异常都返回 `unknown`。
  - 空闲遍历只取 `running` 且账号为 active 的行（`idle.ts:100-102`），先过 `complete(row)`（`:44-59`）再调 `readTaskState`（`:262-269`）。两者都没从 `orchestrator/index.ts` 导出。
  - 平台与 DSH 实例的通信：平台进程用每行的 `upstream_host:upstream_port`（network 模式下是 base+2:3080）直连。平台容器接在每个实例网桥上（base+3），所以在平台容器里 `exec` 起来的进程也能连到。
  - CLI：`cli.ts:16` 的 `USAGE`；`:115-121` 先认 `--help`，再认 `probe ragflow`；`runProbe`（`:72-103`）依次 `loadConfig`、`open`、`applyMigrations`，失败只写固定文字；入口兜底在 `:165-173`。今天没有 CLI 去问正在运行的服务：34.1 记录的用户决定（tasks.md:1519）让 36.1 的 `admin delete` 经一个仅本机的内部入口请服务执行，入口和它的认证由 36.1 设计，现在还不存在（#839）。
  - 判断「平台在运行」今天只有 `pnpm dev:status`：它探测 `http://127.0.0.1:<port>/healthz`（`scripts/dev-server.sh:10,44`）。路由在 `health.ts:10-22`，答 `{status:'ok'}`。
  - 每个实例启动时的 Document Server 决定记在行上：`document_server_mode` 取 `bundled|external|unconfigured`，另有 `document_server_container_id`、`document_server_reason`（迁移 8；写入在 `start.ts:607-618`）。停止时清空（`stop.ts:223`）。迁移 8 之前就在运行的行为 `NULL`。外部或未配置时记录的 ID 为 `null`；`absent`、`identity-mismatch` 和 published-loopback 时 ID 也为 `null`，这些实例都没有编辑器（`document-server.ts:61-90`）。`recordedDocumentServer`（`:20-27`）校验记录的 ID，不合格就抛错。
  - Docker 客户端 `DockerClient` 只有 `json` 和只发 GET 的 `logs`（`client.ts:22-31,174-209`）。`logs` 解的帧格式就是 exec 输出的格式，`exchange`（`:86-149`）本来就支持方法和请求体。
- 进程模型：`busy` 在自己的进程里直接读，不经 36.1 的入口。理由：
  - 它只读，不做生命周期变更。34.1 要求经服务进程，是为了让删除和服务的队列串行，这里没有这个需要。
  - SQLite WAL 允许另一个连接并发读。
  - 第 31 组在第 32、33 组之前交付，36.1 在它之后，入口不归本组。

  「平台在运行」的判断：先 `loadConfig(env)`，向 `http://<h>:<config.port>/healthz` 发 GET，期限 2 秒。`<h>` 的取法：`config.host` 为 `0.0.0.0` 时取 `127.0.0.1`，为 `::` 时取 `[::1]`，其他 IPv6 字面量加方括号，其余原样（compose 里 `PLATFORM_HOST` 由 `.env` 给出，`deploy/compose.yml:9-10`）。注入点是 `send = fetch`，同 `probeRagflow`。答复不是 200 加 `{"status":"ok"}` 时，stderr 写 `无法确认：平台没有运行`，以 1 退出，不碰数据库、DSH 和 Docker。

  数据库：`join(config.dataDir, 'platform.db')` 不是已存在的普通文件时，写 `无法确认`，以 1 退出。这里不建库，也不调 `applyMigrations`：数据目录错了时，空库不能读成空闲。这项检查放在 `busy.ts` 的 `openExisting(filename)` 里：先检查文件，再调 `openDatabase`。它是 `runBusy` 的 `open` 参数的默认值，所以单元测试注入内存库时不经过它。查询失败（例如缺列）同样写 `无法确认`。

- 命令与输出：
  - 参数恰为 `['busy']` 时走这条路径；`['busy', …]` 是用法错误。不要求终端，不注册信号监听。
  - `USAGE` 改为 `Usage: admin create <email> | probe ragflow | busy`，`--help` 恰好输出这一行。33.1 和 32.1 用 `--help` 的输出里有没有单词 `busy` 来判断平台是否支持这个命令；36.1 以后加 `admin delete` 时，要保留 `busy` 这个词。
  - 原因文字用 spec 场景里加了引号的中文（`spec.md:11-31`），32.1、33.1 原样转写进 `interrupted`。这一点与 40.1 用英文不同，40.1 的 spec 没有逐字文字（tasks.md:1622）。
  - stdout 每行 `<users.id>\t<users.email>\t<原因>\n`。邮箱经 `normalizeEmail`，不含制表符和换行。行按 `users.email` 升序排；同一行内按 `回合运行中`、`编辑器打开`、`状态未知` 的顺序，`状态未知` 至多一条。全部判完后一次写出，不输出半截结果。
  - 退出码：0 表示全部空闲，此时 stdout 和 stderr 都为空，包括没有运行中实例的情况；1 加非空 stdout 表示有忙碌或未知；1 加空 stdout 表示无法确认（stderr 是上面两种文字之一或用法行）。
  - 这就是 32.1、33.1 的解析规则，它是全函数，每种结果都有归类：
    - 只有 exit 0 且 stdout 为空，才继续。
    - exit 1 且 stdout 非空、每行都恰好是三个制表符分隔字段、原因属于那三种：忙碌或未知，逐行写进 `interrupted`，带用户标识和原因。
    - 其余一切都视为「无法确认」，不继续（`--force` 才越过）：exit 0 但 stdout 非空；exit 1 但 stdout 为空；任何其他退出码，例如 126、127、130、137；输出为空或格式不对。`compose exec` 进不了已停的平台容器时，`busy` 根本没有运行，也落在这一类。
  - 任何其他异常：stderr 写 `无法确认`，以 1 退出，不带异常文字。
- 判定表（只读 `status IN ('running','starting')` 的行，`JOIN users` 取邮箱，不按账号状态过滤）：
  - `starting`：一条 `状态未知`，不发请求。
  - 回合：`running` 但 `complete(row)` 不成立，或 `container_id`、`image_id` 为空，记为未知；否则 `readTaskState` 的 `busy` 输出 `回合运行中`，`unknown` 记为未知。
  - 编辑器按行记录判，不看当前设置和配置：
    - mode 为 `NULL`：未知。
    - `external`：未知。
    - `unconfigured`：没有编辑器。
    - `bundled` 且记录的 ID 为 `null`：没有编辑器。
    - `bundled` 且有 ID：读该 ID 的连接表。读取失败、`recordedDocumentServer` 抛错，或 `upstream_host` 不是 IPv4，都记为未知；匹配数大于 0 输出 `编辑器打开`。
  - 回合和编辑器两项对每个 `running` 行各自独立判定：回合已为未知（例如行不完整）时，照样读编辑器。
  - 回合或编辑器任一为未知，输出一条 `状态未知`。
  - 期限：所有 DSH 请求和 Document Server 读取用 `Promise.all` 并发，共用一个 `AbortSignal.timeout(deps.deadlineMs)`（默认 `BUSY_DEADLINE_MS = 10_000`）；Docker 的 exec 创建和 `logs` 都必须传这个 `signal`；`readTaskState` 另有自己的 2 秒。命令最多约 12 秒自行结束。
- Document Server 读取：
  - 每个不同的记录 ID 只读一次。
  - `POST /containers/<ID>/exec`，请求体为 `{AttachStdin:false, AttachStdout:true, AttachStderr:true, Tty:false, User:'65534:65534', Cmd:['cat','/proc/net/tcp']}`。答复要带 64 位十六进制的 `Id`。
  - 再发 `POST /exec/<Id>/start`，请求体 `{Detach:false, Tty:false}`，经扩展后的 `logs(path, signal, body)` 读帧。有请求体时改发 POST，没有时照旧 GET，现有调用方（`start.ts:680`、`credentials.ts:130`、`readiness-logs.ts:60`、`home-helper.ts:125`、`user-resources.ts:119`、`profile-restore.ts:94`）不变。
  - 不查 exec 的退出码，靠内容判断有效：stderr 有任何字节、stdout 超过 1 MiB、首行不匹配 `/^\s*sl\s+local_address\s+rem_address\s+st\s/`，或任何一个非空行不匹配 `/^\s*\d+:\s+([0-9A-F]{8}):([0-9A-F]{4})\s+([0-9A-F]{8}):([0-9A-F]{4})\s+([0-9A-F]{2})\s/`，整次读取都记为失败。
  - 地址按小端解码：内核把网络序的 32 位值按主机序打印，`0100007F` 是 `127.0.0.1`；目标 amd64 和开发机 arm64 都是小端。端口按原样的十六进制解码。
  - 匹配条件：`st === '01'`，本地端口为 `0x0050`，`(对端 & 0xFFFFFFF0) === (upstream_host & 0xFFFFFFF0)`。
  - 只读 `/proc/net/tcp`。实例网桥只有 IPv4（`design.md:359`）；探测的判定 4 可以改这一条。
- 复用和关键路径：
  - `orchestrator/index.ts` 导出 `readTaskState`、`complete`、`recordedDocumentServer`，三者不改。
  - `client.ts` 的 `logs` 加第三个可选参数 `body`，文档注释改为「容器日志（GET）或 exec 输出（带请求体的 POST）」。
  - `platform/src/orchestrator/README.md` 在 Instance service 节补一句，说明 `busy` 复用这三个函数、读 exec 输出。
  - 新逻辑放在 `platform/src/busy.ts`，不进关键路径，导出 `runBusy(env, output, errorOutput, open = openExisting, deps)`。`deps` 包括 `send`、`docker`、`readTask`、`deadlineMs`，默认分别是 `fetch`、`createDockerClient(config.dockerSocketPath)`、`readTaskState`、`BUSY_DEADLINE_MS`，供单元测试注入。`cli.ts` 只加分派和 `USAGE`。
- 文档：`platform/README.md` 在 `## RAGFlow probe` 之后加 `## Busy check`，写明：
  - 运行方式：源码 `pnpm --silent cli busy`；部署后 `docker compose --project-directory . --env-file .env -f deploy/compose.yml exec -T platform node platform/dist/cli.js busy`。
  - 健康门、判定表、连接判据（含实测的结算时间 S）、输出格式、三个原因、退出码与 32.1 的解析规则、约 12 秒的上限，以及输出不含 cookie、令牌和内容。
  - `## Evidence required: Administrator CLI`（`platform/README.md:75-79`）和 `constraints.yaml:209` 的证据句末尾加上「busy against health, DSH and Docker doubles」。

Sibling surfaces (31.1):

- `cli.test.ts`、`cli.integration.test.ts` 现有的帮助和参数用例：`toContain('admin create')`、`/usage/i` 仍然成立；`platform-image.docker.test.ts` 的帮助断言同样仍然成立。
- 32.1（tasks.md:1474）、33.1（:1486）按上面的解析规则和帮助判断消费本命令，本 PR 不改它们的文字；36.1（:1561）共用帮助格式。
- 空闲遍历（`idle.ts`）和 `readTaskState` 的行为不变。
- `vitest.config.ts` 的 stack 账本见 ⑥。
- `docs/LOCAL_STACK.md:196`「Office 编辑写回」行补写 `busy` 证据。

Must preserve (31.1):

- `admin create`、`probe ragflow` 的行为、文字和退出码。
- `logs` 不带请求体时发出的请求逐字不变（`client.test.ts` 现有用例不改且通过）。
- 空闲停止的全部现有用例。
- `pnpm test:cli` 的文件列表（`package.json:38`）。
- `schemas/openapi.json` 不变。

Required evidence (31.1):

- ① 红（本机，先只改测试）：
  - `pnpm test:cli`：改动前的源码把 `busy` 当参数错误，五种结果用例全部失败。
  - `pnpm exec vitest run --project unit platform/src/busy.test.ts platform/src/orchestrator/client.test.ts platform/src/cli.test.ts`：`busy.ts` 不存在，`logs` 不发 POST，帮助文字不同，所以失败。
- ② 进程级用例：放在 `platform/test/cli.integration.test.ts` 里新开的 `describe`，`pnpm test:cli` 不改就能跑到。子进程用 `execFile` 异步启动，写法同探针用例的 `runProbe`（`:158-176`），`timeout` 取 15000（大于命令自身约 12 秒的上限），每个用例断言 `signal === null`。环境变量只给 `PLATFORM_DATA_DIR`、`PLATFORM_PUBLIC_URL`、`PLATFORM_HOST=127.0.0.1`、`PLATFORM_PORT`、`PLATFORM_DOCKER_SOCKET`，不给 `DOCUMENT_SERVER_*`，所以配置里没有 Document Server，但行仍记为 `bundled`，用来杀掉 ④ 的 M3。三个替身各自记录收到的请求：
  - 健康替身：127.0.0.1 上端口 0 的 HTTP 服务，`/healthz` 答 `{"status":"ok"}`。
  - DSH 替身：仿 `instance-idle.integration.test.ts:16-30,72`，回显 `rpcId`。按 cookie 决定答复：`running` 为 false 或 true，或者直接回 500。每一项都带运行时生成的标题金丝雀 `owned-title-marker-<hex>`。
  - Docker 替身：Unix socket 上的服务，仿 `docker-client.integration.test.ts:20-45`。exec 创建回 201 和 `{Id}`；start 回一个 stdout 帧，内容是表头加夹具行，记录 `[method, path, body]`。

  数据：自有临时目录，经 `openDatabase`、`applyMigrations` 写入 users 和 instances 行（仿 `account-status-fixture.ts:68`）。`upstream_host` 为 `127.0.0.1`，端口指向 DSH 替身，`dsh_cookie` 为运行时生成的 `owned-cookie-<hex>`。设置保持默认，默认就是 bundled（`settings.ts:38-42`），用来杀掉 M3。

  每个用例都断言三件事：stdout、stderr 逐字等于预期；输出里没有 cookie 金丝雀、标题金丝雀和任何夹具连接行；DSH 替身收到的 `Cookie` 等于该行的金丝雀（正向对照）。用例如下：
  - 空闲：一行 bundled。DSH 答 false。夹具里放下面四行不匹配的连接：
    - 对端在 `/28` 内的 `06`（TIME_WAIT）。
    - 本地端口 8000（`1F40`）的 `01`。
    - Document Server 主动连出的 `01`：本地是临时端口，对端是 `/28` 内的 3080。
    - 对端 `127.0.0.32` 的 `01`：同一个 `/24`，但不在这个 `/28`。

    结果：退出 0，输出为空；Docker 替身恰好收到 exec 创建（请求体逐字等于上面钉定的值）和 start 两个请求。

  - 回合运行中：DSH 答 true，输出 `<id>\t<email>\t回合运行中\n`，退出 1。
  - 编辑器打开：两个用户，两行都记录同一个持有者 ID，和生产环境一样，所有运行中实例共用一个持有者。
    - A：`upstream_host` 为 `127.0.0.1`，DSH 答 false。共享的连接表里加一行对端小端为 `0500007F`（127.0.0.5）、本地端口 `0050` 的 `01`。
    - B：`upstream_host` 为 `127.0.0.17`（另一个 `/28`），`dsh_cookie` 为 `NULL`。这样 `complete` 不成立，回合记为未知，不发 DSH 请求；macOS 上连不到 `127.0.0.17` 也不影响这个用例。
    - 预期：输出按邮箱排序，恰好两行，A 为 `编辑器打开`，B 只有 `状态未知`；退出 1。Docker 替身对这个 ID 恰好收到一次 exec 创建和一次 start，DSH 替身恰好收到一个请求（A 的）。
    - 按持有者 ID 缓存匹配结果（M12）会让 B 也出现 `编辑器打开`，或让 A 丢掉它，所以这个用例在 M12 下必红。
  - 状态未知（表驱动两行）：一行 DSH 回 500；另一行 exec start 回一个 stderr 帧。两行都只输出 `状态未知`，退出 1。
  - 外部 Document Server：行的模式是 `external`，DSH 答 false。输出 `状态未知`，退出 1，Docker 替身收到 0 个请求。
  - 另加三个用例：
    - 未配置：行的模式是 `unconfigured`。退出 0，Docker 替身收到 0 个请求。
    - 平台不在运行：不启动健康替身。stderr 恰为 `无法确认：平台没有运行\n`，stdout 为空，退出 1，DSH 和 Docker 替身都收到 0 个请求。
    - 没有数据库：健康替身在运行，数据目录里没有 `platform.db`。stderr 恰为 `无法确认\n`，退出 1，运行之后文件仍不存在。

  契约行的「四种」指 spec 的四个场景，这里按任务行覆盖五种，另加上面三种。

- ③ 单元用例：
  - `busy.test.ts`：经 `open` 注入内存库，`docker` 是记录调用的假 `DockerClient`，`readTask` 和 `send` 都注入。表驱动覆盖下面各项：
    - 判定表的每一行：`starting`、行不完整、mode 为 `NULL`、`external`、`unconfigured`、bundled 且 ID 为 `null`、ID 不合格、`upstream_host` 不是 IPv4。
    - 两行记录同一个 ID 时只 exec 一次；记录两个 ID 时 exec 两次。
    - 共享持有者的归属：两行记录同一个持有者 ID，`upstream_host` 分别为 `172.30.0.2` 和 `172.30.0.18`，回合都注入为 `idle`。连接表里只有一行来自 `172.30.0.18`（小端 `12001EAC`）、本地端口 `0050` 的 `01`。第一行（`.2`，按邮箱排在前）应为空闲。断言只列出第二行，且原因为 `编辑器打开`。
    - 期限：注入一个永不作答的假 `DockerClient`，它的 `json` 和 `logs` 只在收到的 `signal` 中止时才以错误结束；再注入一个很短的 `deadlineMs`（例如 20 毫秒）。断言结果为 `状态未知`，`runBusy` 自行返回 1。不用 `vi.useFakeTimers`，因为它驱动不了 `AbortSignal.timeout`。
    - 解析：表头缺失、有一行格式错误、有 stderr、超过 1 MiB，都判为读取失败。
    - 小端解码：选一个地址，按大端读不在 `/28` 内，按小端读在。
    - `/28` 边界：base+15 算在内，base+16 和 base−1 不算。
    - 健康门：host 映射（`0.0.0.0`、`::`、主机名）；非 200、正文不对、`send` 抛错，都按平台不在运行处理。
    - `openExisting`：对 `os.tmpdir()` 下一个不存在的路径会抛错，而且不建文件。判定表的各行都经注入的内存库，不经过它。
    - 排序，以及 `状态未知` 只出一条。
  - `client.test.ts`：带请求体时 `logs` 发 POST，带 `content-type` 和 `content-length`，请求体为 JSON；不带请求体时与现在逐字相同。
  - `cli.test.ts`：`--help` 的输出恰好是新的 `USAGE`；`['busy', 'x']` 是用法错误，而且不建数据。
- ④ 变异：每个都是一次性、不提交的改动，各跑一次 `pnpm test:cli` 或对应的单元测试，把红输出贴进 PR。每个变异必须让上面某个用例变红：
  - M1：跳过健康门。
  - M2：`unknown` 当作空闲。
  - M3：编辑器模式改用当前设置或配置，不用行记录。
  - M4：去掉 TCP 状态过滤 `st === '01'`，由 ② 空闲用例里的 TIME_WAIT（`06`）行杀掉。
  - M5：去掉本地端口过滤。
  - M6：对端匹配放宽到 `/24` 或任意地址。
  - M7：按大端解码。
  - M8：在某行末尾接上 `dsh_cookie`。
  - M9：有输出行时仍以 0 退出。
  - M10：忽略 `starting` 行。
  - M11：exec 输出为空或带 stderr 时当作零连接。
  - M12：按持有者 ID 缓存匹配结果，而不是按各行自己的 `/28` 计数。由 ③ 的共享持有者归属用例和 ② 的编辑器打开用例杀掉。② 能杀掉它，是因为判定表要求回合已为未知的 B 照样读编辑器。
  - M13：exec 创建或 `logs` 不传 `signal`。由 ③ 的期限用例杀掉：用例挂住，直到 Vitest 超时。
  - M14：跳过 `openExisting`，改成建库再 `applyMigrations`。由 ② 的没有数据库用例杀掉：会以 0 退出，而且留下文件。
- ⑤ 绿：
  - ① 的命令全部通过。
  - `pnpm test:integration` 通过；`instance-idle.integration.test.ts` 和 `docker-client.integration.test.ts` 不改，仍然通过。
  - `pnpm test` 下 `busy.ts`、`cli.ts`、`client.ts` 每个文件的覆盖率都不低于 80%。
  - `pnpm contract:check` 无差异，`pnpm check` 退出 0。
- ⑥ 本机全栈（父会话运行 `pnpm test:stack`，真实 Document Server），用例放在编辑器车道：
  - 放在编辑器车道而不是空闲车道，是因为空闲车道里浏览器一关实例就被空闲停止，「不再列出」就成了空断言。
  - `office-editor-stack-fixture.ts` 加 `busyNow(run)`：`run(['exec', 'dsh-team-platform', 'sh', '-c', 'node platform/dist/cli.js busy; echo "exit=$?"'])`，解析出行和末行的退出码，写法同 `document-server-net-fixture.ts` 的 `holderProbeExit`。
  - A、B 同名编辑的 `loaded` 关口里，在 `bothOpen` 之后（`:394-401,425-436`）调一次。断言退出码为 1；恰好两行，按邮箱排序，原因都是 `编辑器打开`；用户标识非空且互不相同。
  - `sameNameDocx` 返回之后（两个浏览器都已关闭），在 XLSX 之前，每 5 秒调一次，直到 stdout 为空且退出码为 0。上限是 `BUSY_SETTLE_MS = 120_000`，注释写探测实测的 S。
  - 之后经 `/_platform/api/admin/instances` 断言 A、B 两行都还是 `running`，证明「不再列出」不是因为实例停了。`instanceRow` 从 `office-idle-stack-fixture.ts:66-73` 导出复用；`officeEditorScenario` 的 lane 类型加上 `administrator`，调用处 `platform-stack.stack.test.ts:552` 已经传了。
  - 证据记为 `stackEvidence.officeEditor.busy = { open: ['编辑器打开','编辑器打开'], settledMs, running: 2 }`，不含邮箱和标识。
  - `office-editor-stack-fixture.integration.test.ts` 加 `busyNow` 输出解析的用例：正常、缺少退出行、退出码不是数字。
  - `vitest.config.ts` 的 stack 账本加一行：编辑器关口里一次 30 秒的 exec，加上 120 秒的结算轮询和它最后一次 30 秒的 exec，共 180 秒；`testTimeout` 从 `22_040_000` 改为 `22_220_000`，求和行同步更新。
  - 验证：本机 `pnpm test:stack` 通过，并按 `docs/LOCAL_STACK.md` 贴证据评论。
- ⑦ giap-vps：改了 `platform/src`，所以不是 docs-only。受信父会话在冻结的 head 上运行 `pnpm lane:vps <label> <sha> <branch>` 和 `pnpm lane:vps:post`。
- ⑧ PR：
  - 预算：按文件估算实现约 620 行。其中 `busy.ts` 约 140 行，`busy.test.ts` 约 170 行，CLI 进程级用例约 160 行，stack 用例和解析测试约 75 行，`client.ts` 与它的测试约 25 行，`cli.ts` 与它的测试约 25 行，README、账本、`LOCAL_STACK.md`、orchestrator README 和 `index.ts` 约 25 行。按 25% 超支约 780 行，超过 400 行。
  - 本 fixture 先以 docs-only PR 单独合入。按用户决定（2026-12-07），实现 PR 带 `diff-limit-exempt` 标签，PR 描述写明理由：契约是 atomic，子命令和它的结果用例必须同一 PR。PR 描述贴 `scripts/pr-diff-lines.sh origin/main HEAD` 的实测值。豁免不放宽范围，只做本 block 写明的改动。
  - PR 描述写明触及关键路径（`orchestrator/index.ts`、`client.ts`、README），需要人工逐行白盒审查。还要写明：这是 `platform/src` 里第一个 Docker exec 调用点（今天 `platform/src` 里没有 `/exec` 路径），请审查关键路径的人特别看这一处。
  - `## Runtime evidence` 写出 ①–⑦ 的命令、退出码和相关输出，以及探测 P-a 到 P-c 的结论和实测的 S。
  - 写明没有测试的部分：外部 Document Server 上真实打开的编辑器（按设计记为未知，不可见）；经 `pnpm --silent cli` 包装器运行（只测了 `node platform/src/cli.ts` 和容器里的 `node platform/dist/cli.js`）；IPv6 的 Document Server 地址。

Non-goals (31.1): 36.1 的内部入口；网关的实时连接计数（只在服务进程的内存里）；Command Service `info` 判据（只在探测失败时由用户决定）；32.1、33.1 的脚本和它们的文字；按账号状态过滤；重试和可配置的期限；命令行参数；任何 HTTP 路由；`pnpm test:docker`、`pnpm test:deploy` 用例；帮助格式的重排。
Review focus (31.1):

- 0 退出是否只可能来自三条全部成立的情况；任何读取失败是否都走到 `状态未知` 或 `无法确认`。
- 编辑器模式是否只看行记录。
- 连接表解析是否先校验整份内容；小端解码和 `/28` 掩码是否正确；状态和端口过滤是否都在。
- 同一个持有者的连接表是否按各行自己的 `/28` 分开计数，而不是按持有者 ID 缓存结果；exec 创建和 `logs` 是否都带了期限 `signal`。
- 输出里除了标识、邮箱和三个原因之外，是否还有别的东西。
- `logs` 不带请求体时的行为是否逐字不变。
- 空库或数据目录错误时，是否不会被读成空闲。
- stack 用例是在实例仍为 `running` 时证明「不再列出」的。
- 变异红是否齐全。

## 32. 备份与恢复（`deploy/`、`platform/test/`）

依赖：第 26、31 组。

- [ ] 32.1 `deploy/backup.sh` 和 `deploy/restore.sh`（POSIX sh，design 决定 14）：备份先调 `busy`，忙碌或未知时列出员工并零改动退出，`--force` 继续并把中断写进 `backup.json`；恢复前核对校验和、`backup.json` 记录的镜像 ID 在主机上存在、卷不多于清单，任一不满足即零写入拒绝；员工卷按记录的名称和 `dsh-team.user` 标签写回，Document Server 按 `compose up --no-start` 后写入其当前卷；临时目录集成测试覆盖各拒绝路径且拒绝时 `docker` 写操作调用数为 0；验证：测试通过，`pnpm lint:shell` 通过
- [ ] 32.2 真实往返（平台与员工数据）：`pnpm test:deploy` 新增 `platform/test/backup-restore.docker.test.ts` 并加入根脚本 `test:deploy` 的文件列表：备份运行中的部署（两个员工各有文件和 Session）、改动后恢复并核对；一个员工有运行中回合时备份零改动拒绝、`--force` 记录中断；以 PATH 中的 `docker` 包装器对一个实例容器的停止注入失败（其余调用透传真实 Docker），备份非零退出、无归档、已停的服务被重新启动；验证：giap-vps `pnpm test:deploy` 通过并清理自有资源（该车道的 Document Server 是替身，下一项补真实部分）
- [ ] 32.3 真实往返（Document Server 数据）：本机 `pnpm test:stack` 新增用例（真实 Document Server 镜像）：制造一个 forgotten 副本后备份、移除该副本、恢复，副本回到原样；员工打开 DOCX 编辑器时备份零改动拒绝；验证：本机 `pnpm test:stack` 通过并清理自有资源
- [ ] 32.4 `docs/DEPLOY.md` 新增备份与恢复章节（忙碌检查与 `--force`、停机影响、备份目录保密、只支持整系统恢复、新主机恢复步骤）；验证：`pnpm fmt:check` 通过

Suggested fixture level: expanded - 破坏性的恢复操作、持久数据
Minimal mergeable slice: 32.1–32.3 同一 PR（备份和恢复只有经真实往返互相验证才能证明归档可用）；32.4 随后

Fixture (32.1–32.3；#832): fixture level expanded。

Risk packs: selected - 破坏性操作与持久数据（恢复会清空并重写员工卷、数据目录、受管配置目录、`.env` 和 `deploy/`；预检不过时零写入；只碰 `dsh-team` 前缀的资源和本部署的 compose 服务）；停机与恢复服务（任何失败路径都把已停的 compose 服务重新启动，不留半个备份目录）；密钥处理（备份里有 `.env`、数据库和员工卷，脚本从不打印它们的内容）；共享验证主机（辅助容器不残留、Document Server 的匿名卷不成孤儿、不抢部署锁）；部署测试夹具（部署观察器、受管 Docker 账本、围栏）；可移植性（POSIX sh，一律以 `/bin/dash` 运行；主机只有 Docker 和 coreutils）；离线包清单。not selected - 平台源码（不改 `platform/src/`；`busy` 已由 31.1 交付）；关键路径；HTTP 契约；升级回滚（33.x）；`docs/DEPLOY.md` 的章节（32.4，#833）。

- 事实（只读核对；Compose 的几条行为只读了代码和先例，没有实际运行，见「需要真实运行确认」）：
  - 规格 `backup-upgrade`「先停机的整系统备份」「整系统恢复」「备份与恢复的真实往返」和 design 决定 14 规定了内容和顺序，这里不重抄，只写它们没有定的部分。契约行：32.1–32.3 同一 PR。
  - `busy` 的输出和解析规则由 31.1 的 fixture 规定（退出 0 且 stdout 为空才是空闲；退出 1 且每行恰好三个制表符分隔的字段、原因属于 `回合运行中`、`编辑器打开`、`状态未知` 才是忙碌或未知；其余一切是「无法确认」）；帮助里有没有单词 `busy` 用来判断平台是否支持它（现在的帮助行为 `Usage: admin create <email> | admin delete <email> | probe ragflow | busy`）。
  - 现有部署脚本的约定（`deploy/import.sh`、`deploy/install.sh`）：`#!/bin/sh`、`set -eu`、`LC_ALL=C`、用法错误退出 2、其余失败以 `<脚本名>: <原因>` 写到 stderr 退出 1、`printf` 不用 `echo`、`sha256sum` 只走标准输入、清单行文法为 `<64 位十六进制><两个空格><路径>`；测试用 `/bin/dash` 加 PATH 里的 `docker` 替身记录调用，并对文件树做前后快照。
  - `deploy/compose.yml`：平台绑定挂载数据目录和受管配置目录，没有健康检查，也没有 `stop_grace_period`；`documentserver-net` 是网络持有者；`documentserver` 的数据在镜像声明的三个匿名卷里（`/var/lib/onlyoffice`、`/var/log/onlyoffice`、`/var/www/onlyoffice/Data`），`down` 之后它们成为无名的孤立卷。
  - 员工资源：卷 `dsh-team-home-<id>`、`dsh-team-work-<id>`，标签 `dsh-team.user=<id>`；容器 `dsh-team-u-<id>`。平台镜像以 uid 1000 运行，里面有 GNU tar 和 `sha256sum`；员工卷里的文件属 uid 1001。
  - 数据目录里有 `platform.db` 及其 `-wal`、`-shm`，以及平台每次启动写入、关闭时删除的 `admin.token`（文档已写明不要备份它）。
  - 部署观察器是平台容器里的一个预加载：平台每次启动之前，测试进程必须先为下一代登记（`prepareDeploymentRestart`，要求上一个进程以 0 退出），启动之后再绑定；不登记就重启，平台会在预加载阶段失败。配置不变时 `compose stop` 之后的 `compose up -d` 只启动原来的容器。先例里停平台用 30 秒宽限。
  - 部署测试的 compose 调用带多个 `--file`（归属标签、观察器、Document Server 替身）和 `--project-name`，环境文件在私有目录里；车道上的 Document Server 是替身，没有任何匿名卷。
  - 受管账本只记录经 `scripts/docker-command.mjs` 的调用；主机上没有监听 Docker 事件的东西。约束来自围栏（登记的目标全部消失、没有 `dsh-team*` 残留、外部容器集合不变）和按归属标签的清点。清理按标签核对归属：恢复重建的员工卷必须仍带 `dsh-team.user=<id>`。
  - `pnpm test:stack` 只接受无参数或 `office-knowledge`；31.1 的本机栈证据是并入现有车道的一步，没有新增选择器。
- 决定（编排方按用户 2026-12-22 的授权作出）：
  - 调用方式：在部署目录里运行，`sh deploy/backup.sh [--force] <备份目录>`、`sh deploy/restore.sh <备份目录> --confirm`。当前目录没有 `.env` 或 `deploy/compose.yml` 时拒绝。
  - compose 调用：脚本不带 `-f` 和 `-p`，先 `COMPOSE_FILE=${COMPOSE_FILE:-deploy/compose.yml}; export COMPOSE_FILE`，再 `docker compose --project-directory . --env-file .env <动词>`。生产上与文档约定的 `-f deploy/compose.yml` 等价；带覆盖文件的部署（包括测试）经 Compose 自己的 `COMPOSE_FILE`、`COMPOSE_PROJECT_NAME` 传入，脚本里没有任何测试专用开关。这一条写进 `deploy/README.md`，33.1 的升级脚本沿用。
  - 停止：平台、Document Server 用 `compose stop --timeout 30 <服务>`；员工实例容器按「名字为 `dsh-team-u-*` 且带 `dsh-team.user` 标签、正在运行」选取，用一条 `docker stop --time 30 <全部名字>` 停止。员工实例容器和 `dsh-team-home-*`、`dsh-team-work-*` 卷的清单在平台停止之后才取（平台是唯一会新建它们的进程）；卷用 `docker volume ls --format '{{.Name}}'` 列出再按前缀过滤（`--filter name=` 是子串匹配）。清单里有名字不合 `dsh-team-(home|work)-[a-z0-9]{12}`，或 `dsh-team.user` 标签不等于名字后缀的卷时，按失败处理（执行同一个收尾、重启服务、非零退出），并写明这个卷名：否则会做出一份恢复预检永远拒绝的备份。备份不停网络持有者。脚本只停止和启动，从不 `down`、不删除 compose 的容器（否则 Document Server 的匿名卷成为围栏看不到的孤儿）。
  - 路径和镜像的来源：从 `dsh-team-platform` 容器读取，不要求平台在运行。`docker container inspect --format` 只取 `{{.Image}}`、`{{.Config.Image}}`，以及 `Config.Env` 里的 `PLATFORM_DATA_DIR`、`PLATFORM_MANAGED_CONFIG_DIR`、`PLATFORM_USER_IMAGE` 三项（在模板里按 `=` 前的键筛选，不输出别的环境变量）。用户镜像 ID 用 `docker image inspect --format '{{.Id}}' <标签>` 取；Document Server 取 `dsh-team-documentserver` 的 `{{.Image}}`、`{{.Config.Image}}`。平台容器不存在时零改动拒绝。不解析 `.env`，不调用 `compose config`；每个 `docker inspect` 都只用 `--format` 取指名的字段，从不取完整 JSON（持有者和 Document Server 的环境里有 JWT）。两个路径写进 `backup.json`，恢复时从它读取。
  - 归档由一次性辅助容器完成：备份时镜像是平台容器的镜像 ID，恢复时一律用 `backup.json` 记录的平台镜像 ID（预检已确认它在主机上；新主机上还没有平台容器）；两个脚本的辅助容器都叫 `dsh-team-backup-<进程号>-<序号>`（`dsh-team-restore-*` 已被平台自己的辅助容器使用），`docker run --rm --name … --network none --user 0`，源只读挂在镜像里不存在的路径上，容器里 `tar --format=pax --numeric-owner -cf - .` 写到标准输出，宿主重定向落盘；恢复时归档从标准输入进容器。宿主不需要 tar，备份目录不挂进容器。数据目录的归档排除 `./admin.token`。归档完整性：辅助容器在写出归档流的同时把流的 sha256 写到标准错误（容器里用带 `pipefail` 的 bash 加 `tee`），宿主对落盘的文件重算并比较，不一致即失败（磁盘写满时归档被截断不能算成功）。辅助容器的标准错误重定向到 `.work` 里的一个临时文件，它的最后一行必须恰为 `<64 位十六进制>  -`，否则失败；前面的行（如 tar 的 `socket ignored`）不打印、只忽略。这个文件不进清单，在写清单之前删除。每一步都显式 `|| fail`，不放进会让 `set -e` 失效的 `if` 或 `||` 上下文；脚本里不用 `local`（shellcheck 的 sh 模式会拒绝）。
  - Document Server：备份时读 `dsh-team-documentserver` 的挂载，对每个类型为卷的挂载按挂载路径归档；一个也没有（车道上的替身）是合法情形。恢复时先 `compose up --no-start`，再读它当前的挂载，把每个记录的挂载路径对应到当前的卷后写入；记录的挂载路径在当前容器上不存在时（预检已按镜像声明的卷排除了这种情况），按写入开始之后的失败处理：非零退出并写明停在哪一步。
  - 备份目录：备份目录和 `<备份目录>.work` 都必须不存在，且（解析后：备份目录还不存在，用其父目录的 `pwd -P` 加上最后一个分量，再做前缀比较）不在数据目录、受管配置目录或 `deploy/` 之内，否则零改动拒绝。工作在 `<备份目录>.work`（0700）里进行，全部完成后改名为 `<备份目录>`；`.work` 只在本次运行创建了它之后才由收尾删除。所以备份目录要么完整、要么不存在。
  - 备份目录的内容：`platform-data.tar`、`managed-config.tar`、每个员工卷 `volume-<卷名>.tar`、每个 Document Server 卷 `documentserver-<序号>.tar`、`env`（`.env` 的副本，0600）、`deploy/`（部署目录 `deploy/` 的副本）、`backup.json`、`manifest.sha256`（除它自己之外每个文件一行，文法与离线包清单相同）。备份目录和其中的子目录为 0700；归档、`env`、`backup.json`、`manifest.sha256` 为 0600；`deploy/` 的副本以 `cp -p` 保持源文件的模式，恢复时同样保持。
  - `backup.json` 由 POSIX sh 写出和读回，布局逐字节如下（两空格缩进，数组项之间是 `,` 加换行；空数组写成同一行的 `[]`；员工卷按名字的字节序排，Document Server 卷按挂载路径的字节序排，`interrupted` 按 `busy` 的输出顺序排）：

    ```
    {
      "time": "<YYYY-MM-DDTHH:MM:SSZ>",
      "images": [
        {"role": "platform", "tag": "<标签>", "id": "sha256:<64 位十六进制>"},
        {"role": "user", "tag": "<标签>", "id": "sha256:<64 位十六进制>"},
        {"role": "documentserver", "tag": "<标签>", "id": "sha256:<64 位十六进制>"}
      ],
      "dataDir": "<绝对路径>", "dataDigest": "<64 位十六进制>",
      "managedConfigDir": "<绝对路径>", "managedConfigDigest": "<64 位十六进制>",
      "volumes": [
        {"name": "dsh-team-home-<id>", "user": "<id>", "archive": "volume-dsh-team-home-<id>.tar", "digest": "<64 位十六进制>"}
      ],
      "documentServerVolumes": [
        {"mount": "<挂载路径>", "archive": "documentserver-<序号>.tar", "digest": "<64 位十六进制>"}
      ],
      "interrupted": [
        {"user": "<id>", "reason": "<原因>"}
      ]
    }
    ```

    只有原因的项写成 `{"reason": "<原因>"}`。读回时逐行与这个布局比对，不符即拒绝。路径或名字里含 `"`、`\` 或控制字符时，备份零改动拒绝。时间用 `date -u +%Y-%m-%dT%H:%M:%SZ`。这个布局、下面的输出文字和退出码（用法错误 2，其余失败 1）是 33.1 的升级和回滚要依赖的接口。

  - 内容摘要：由另一次辅助容器运行算出并从标准输出取回：对每个条目（含根条目 `.`）的类型、权限、属主、路径、修改时间（含纳秒），符号链接的目标，以及常规文件的 sha256，按路径排序后再取 sha256；摘要不计 socket（tar 不归档 socket）；数据目录的摘要同样排除 `admin.token`。恢复写回之后用同一算法重算并与 `backup.json` 比较（规格的「逐卷重算摘要与备份一致」）。重打的归档不会逐字节相同，所以比较的是内容摘要而不是归档文件。
  - 备份的流程和失败处理：参数和目录检查 → 从平台容器取路径和镜像 → 帮助判断与 `busy`（零改动拒绝，或 `--force` 继续并打印、记录）→ 停平台 → 取员工容器和卷的清单 → 停员工容器、停 Document Server → 归档 → 写 `backup.json` 和清单 → 改名 → `compose up -d`，再确认平台 `/healthz`（在平台容器里用 node 请求，每秒一次，最多 120 秒；真实 Document Server 要 70–135 秒才就绪，规格只要求平台健康，所以这里不加 `--wait`）→ 退出 0。
  - 忙碌判断的分类：`compose exec -T platform node platform/dist/cli.js --help` 以 0 退出且输出不含单词 `busy`，原因为「忙碌状态未知（平台早于忙碌检查）」；这次调用本身非零退出（平台没运行、compose 失败），与 `busy` 的每一种「无法确认」形态同类，原因为「忙碌状态无法确认」。`--force` 越过这两种情况，`interrupted` 记一条只有原因的项。
  - 输出文字：忙碌拒绝写到 stderr，每个受影响员工一行 `backup: <邮箱>\t<原因>`；平台早于忙碌检查或无法确认时只有一行 `backup: <原因>`；最后一行固定为 `backup: 忙碌或状态未知，什么都没有停止；确认没有员工在工作后加 --force 重跑`，退出 1。`--force` 时写到 stdout，每项一行 `backup: interrupted: <用户标识>\t<原因>`（只有原因时为 `backup: interrupted: <原因>`）。重新启动失败时的最后一行为 `backup: 备份已完成，服务没有恢复运行：<备份目录>`。从第一次停止起，任何失败和 HUP、INT、TERM 都执行同一个收尾：删除 `.work`，`compose up -d` 把已停的 compose 服务重新启动（员工实例保持停止），以非零退出。备份完成但重新启动失败时，备份目录保留，退出非零。
  - 恢复的预检（全部通过之前零写入、零 Docker 写操作）：有 `--confirm`（否则用法行，退出 2）；备份目录的文件集合恰为清单加清单本身，每个摘要一致；`backup.json` 的布局合法；记录的每个镜像 ID 在主机上存在；主机上没有清单之外的 `dsh-team-home-*`、`dsh-team-work-*` 卷；主机上已存在的记录在案的员工卷，标签等于记录值（卷的标签不能改，不符时恢复会「成功」而员工启动不了）；记录的每个 Document Server 挂载路径属于记录的镜像声明的卷（`docker image inspect` 的 `Config.Volumes`）；`backup.json` 记录的数据目录和受管配置目录是规范的绝对路径：不是 `/`，不以 `/` 结尾，不含 `//`，没有为 `.` 或 `..` 的路径分量，不含 `"`、`\` 和控制字符（与备份时的拒绝规则相同；空格、`_`、`+`、`@` 等都允许，脚本里一律加引号使用），Document Server 的挂载路径规则相同；员工卷名恰为 `dsh-team-(home|work)-[a-z0-9]{12}` 且记录的标签等于名字后缀；备份目录（解析后）不在数据目录、受管配置目录或 `deploy/` 之内。不通过时列出全部原因后退出 1。
  - 恢复的写入顺序：先把备份里的 `env` 和 `deploy/` 写回部署目录（逐个文件先写临时名再改名；`.env` 为 0600，`deploy/` 保持备份时的模式；不删除备份里没有的文件）→ `compose stop --timeout 30`（全部服务；这时 compose 读的已是备份时的 `.env` 和 compose 文件。新主机上 `install.sh` 生成的 `.env` 里 `DEPLOY_DOCKER_GID`、`DOCUMENT_SERVER_JWT_SECRET` 为空，任何 compose 命令都会在插值时失败，所以这一步不能放在写回之前）→ 停止并删除 `dsh-team-u-*` 员工实例容器 → 每个记录的员工卷：不存在则带标签创建，存在则清空，再写回并核对摘要 → 数据目录、受管配置目录：清空后写回并核对（目录不存在时创建）→ `compose up --no-start` → Document Server 各卷清空、写回并核对 → `compose up -d --wait`（按 `depends_on` 先起网络持有者再起 Document Server），再确认平台 `/healthz`（同备份，最多 120 秒）→ 退出 0。写入开始之后的失败不回滚（规格没有要求），以非零退出并写明停在哪一步、系统处于未完成的恢复状态、修复后重新执行同一命令即可（每一步都是「清空再写」，可重复执行）。
  - 清空只在辅助容器里对挂载点执行 `find <挂载点> -mindepth 1 -delete`；宿主上从不对 `backup.json` 读出的路径执行 `rm`；目录不存在时宿主只对这个已校验的路径执行 `mkdir -p`。新卷挂在镜像里不存在的路径上，不会发生空卷的 copy-up。
  - 正在运行的 `deploy/restore.sh` 只会被改名替换（先写临时名再改名），sh 继续读原来的文件，不需要别的防护。两个脚本都只依赖当前目录，不依赖脚本自己所在的位置（33.1 要在没有这两个脚本的旧部署目录里运行包目录里的那一份）。
  - 脚本不取 `/tmp/dsh-team-deployment.lock`（测试进程持有它）；不新增 `.env` 变量；不打印 `.env`、令牌、卷里的任何内容，也不开 `set -x`。
  - 32.3 的验证命令写成不带参数的 `pnpm test:stack`（现有选择器只认一个真实模型用例；为此新增选择器要多一整套装配和一次完整的栈运行），做法与 31.1 相同：并入现有车道。本 PR 把任务行的文字相应改掉。
- 临时目录集成测试（`platform/test/deploy-backup-script.integration.test.ts`、`deploy-restore-script.integration.test.ts`，`/bin/dash`，PATH 里的 `docker` 替身记录每次调用并按脚本给出回答；替身把调用分成只读和写两类）：
  - 备份的拒绝，每种都断言零写调用、文件树不变、没有备份目录和 `.work`：参数个数和未知选项；不在部署目录；备份目录已存在；`.work` 已存在（且不被删除）；备份目录在数据目录、受管配置目录或 `deploy/` 之内；平台容器不存在；帮助调用本身失败（原因为「忙碌状态无法确认」）；`busy` 忙碌（stderr 每人一行 `backup: <邮箱>\t<原因>`，最后一行为固定文字）；`busy` 的每一种「无法确认」形态（退出 0 但有输出、退出 1 但无输出、其他退出码、字段数不对、原因不在三种之内）；帮助里没有 `busy`（原因为「忙碌状态未知（平台早于忙碌检查）」）；路径含 `"`。
  - `--force`：上面的忙碌和无法确认各继续完成，`interrupted` 的内容和打印的文字。
  - 备份成功：调用的顺序和参数（只带 `--format` 的 `inspect`、清单在平台停止之后才取、停止的顺序和 30 秒宽限、辅助容器的 `--rm`、名字前缀、`--network none`、`--user 0`、只读挂载、不出现 `down`）、零个和三个 Document Server 卷、数据目录归档排除 `admin.token`、备份目录的文件集合、权限、清单和 `backup.json` 的逐字节内容、输出里没有 `.env` 里的金丝雀值。
  - 备份失败：卷清单里有名字或标签不合规则的卷、停止平台失败、停止某个实例失败、停止 Document Server 失败、某个辅助容器失败、归档流的 sha256 与落盘文件不一致、收到 TERM，各一例：非零退出、没有备份目录和 `.work`、已停的服务被 `compose up -d` 重新启动；重新启动失败时备份目录保留且文字正确。
  - 恢复的拒绝，每种都断言零写调用、文件树不变：缺 `--confirm`；清单多一个、少一个文件；任一摘要不符；`backup.json` 布局不合法；记录的路径不规范（`/`、含 `..`、相对路径）；卷名或标签不合规则；已存在的员工卷标签不符；Document Server 的挂载路径不属于镜像声明的卷；备份目录在被清空的目录之内；镜像缺失；主机上有多余的员工卷；不在部署目录。多个原因同时存在时全部列出。
  - 恢复成功：调用顺序（`.env` 和 `deploy/` 的写回先于第一个 compose 调用、再停、删实例容器、卷带标签创建或清空、`up --no-start` 先于 Document Server 写入、最后 `up -d --wait`）、辅助容器用的是记录的平台镜像 ID、挂载路径到当前卷的对应、摘要核对失败时的非零退出和文字、`.env` 权限 0600、`deploy/*.sh` 仍是 0755、`.env` 里两个必填项为空的新主机起点（`install.sh` 的产物）上同样成功、宿主上没有对记录路径的 `rm`。
  - 脚本一律用 `/bin/dash` 运行（临时目录测试、车道和本机栈都一样，与部署主机一致）；宿主一侧只用 POSIX 的工具和选项（`sed`、`grep`、`find`、`comm`、`mktemp` 已有 `import.sh` 的先例；不用 tar、jq、curl）。测试用异步的进程启动（门和信号都需要），逐字节断言里的时间用 PATH 里的 `date` 替身固定，脚本里不加开关；dash 要等前台子进程退出后才执行 TERM 的处理，所以替身在测试发出信号之后自己退出。
  - 替身测不到的部分如实写明：容器里的 tar 选项、摘要算法和清空命令在这里只能断言参数，正确性由 32.2 和 32.3 的真实往返证明。
- 32.2 真实往返（`platform/test/backup-restore.docker.test.ts`，加入根脚本 `test:deploy` 的文件列表；两个 `it`，各自一套部署）：
  - 夹具改动：`deployment-compose-fixture.ts` 增加可选的部署目录（私有目录下一个真实的目录：`.env` 0600、`deploy/` 从仓库逐字节复制），启用后 `--project-directory`、`--env-file` 和基础 compose 文件都指向它，并给出等价的 `COMPOSE_FILE` 和项目名；只有本文件（和 32.3）启用，其余用例的调用形态不变。该选项经 `withDeployment` 传入，并在 `deployment-compose-fixture.integration.test.ts` 里有用例；不启用时文件名和调用形态与现在相同（别的用例按名字读 `compose.env`）。新夹具 `backup-restore-fixture.ts`：PATH 里的 `docker` 包装器是 POSIX sh 脚本，只对会启动平台的调用（门：先停在一个文件门上等测试放行，超时以非零失败）和指定实例容器的 `stop`（注入失败而不调用 Docker）做判断，其余调用一律以 `exec <真实 docker 的绝对路径> "$@"` 结束，标准输入、标准输出、退出码和信号都是真实 Docker 的（不能沿用 `browser-acquisition.docker.test.ts` 那个用 `spawnSync` 的包装器：它以 utf8 缓冲输出、30 秒超时、把退出码折成 0 或 1，会损坏归档流）；异步运行脚本的函数（PATH、`DOCKER_CONFIG`、代理环境与受管调用相同，不设 `DOCKER_HOST`、`DOCKER_CONTEXT`，不继承整个环境）、门的处理（平台已停则 `prepareDeploymentRestart`，脚本退出后 `bindDeploymentObservation` 并等待就绪）、脚本前后容器、卷及标签的快照比较。不关闭观察器。
  - 第一例（往返）：两个员工各有工作区文件和一个 Session，实例在运行。备份：退出 0，备份目录 0700、清单逐项通过、Document Server 卷为零个、平台健康、两个实例行为 `stopped`、输出里没有 `.env` 的值、没有 `dsh-team-backup*` 容器残留。然后改动两个员工的文件、新增一个 Session。恢复：退出 0，文件、Session、账号和设置回到备份时的值，卷的标签仍是 `dsh-team.user=<id>`，员工启动实例成功。审计的核对：在任何新登录之前读取，读回的行等于备份之前读到的行，再加上平台启动对账为备份时处于运行中的每个实例追加的一条 `instance.stopped`（`details` 为 `{ reason: 'error' }`；备份停掉的实例在库里仍是运行中，平台每次启动都会这样结清），不允许其他差异。「卷多于清单」不在真实往返里做（规格的往返清单没有这一项，临时目录测试已覆盖）。
  - 第二例（忙碌与失败）：用确定性模型替身的 `hold` 让一个员工有运行中的回合：不带 `--force` 时零改动拒绝并列出该员工（三项状态、容器的 `StartedAt` 和文件树不变）；带 `--force` 时完成，`backup.json` 的 `interrupted` 含该用户和 `回合运行中`，输出打印了它。最后重新启动一个实例并对它的停止注入失败：备份非零退出、没有备份目录、平台和 Document Server 重新运行。
  - 两例各自写明时限（仿照 `deployment.docker.test.ts` 现有的写法）；替身 Document Server 忽略 SIGTERM，每次停止会用满 30 秒宽限，时限按此计算。本文件也在完整 `pnpm test:docker` 的发现范围内。
- 32.3 本机全栈（`pnpm test:stack`，真实 Document Server；并入现有车道）：
  - 栈车道的 compose 配置同样启用部署目录；其中 `assets/fonts` 是指向仓库 `assets/fonts` 的符号链接，不复制（现有断言按 realpath 核对字体挂载源）。往返和拒绝的代码放在新文件 `platform/test/backup-stack-fixture.ts`；`platform-stack.stack.test.ts` 的有效行数约 799（上限 800），净增不超过一行。
  - 拒绝：在现有的「两个编辑器都打开」的位置（31.1 调 `busy` 的地方）运行一次备份：非零退出、列出两个员工和 `编辑器打开`、容器标识和 `StartedAt` 不变、没有备份目录。
  - 往返：放在车道的最后（平台一停，容器里的确定性模型替身就没了，所以不能放在中间）：新造一个 forgotten 副本并记下它每个文件的 sha256 和修改时间 → 每 5 秒调一次 `busy` 直到它以 0 退出且没有输出（刚关闭的编辑器和保活连接会让不带 `--force` 的备份被拒绝；上限沿用现有的结算时限）→ 备份 → 移除副本并确认为零 → 恢复 → 等 Document Server 就绪 → 副本回到原样（逐文件 sha256 和修改时间）、Document Server 的容器标识和三个匿名卷的名字不变、员工 A 重新启动后工作区文件的摘要不变 → 清掉副本。
  - `vitest.config.ts` 的栈时限账本加一行并改总和，`docs/LOCAL_STACK.md` 的表格加一行。
- 离线包清单：`scripts/offline-pack.mjs` 的文件清单加 `deploy/backup.sh`、`deploy/restore.sh`，`platform/test/offline-pack.integration.test.ts` 的目录树、可执行文件断言和文件数同步；两个脚本的模式为 100755。#829 的 PR 也可能动这个测试，两个 PR 依次合入。
- 文档：`deploy/README.md` 加一节（两个命令、`COMPOSE_FILE` 约定、备份目录的内容和保密、失败时的行为、恢复不回滚及重新执行）；`platform/test/README.md` 的部署证据句补上新文件。`docs/DEPLOY.md` 不在本 PR（32.4）。
- 必须保持：现有部署用例的 compose 调用形态和观察器；`pnpm test:deploy` 现有两个文件的行为；`deploy/import.sh`、`install.sh` 不改；`.env.example` 不变；脚本只作用于 `dsh-team` 前缀的卷和容器、本部署的 compose 服务、记录的两个目录和当前目录的 `.env`、`deploy/`。
- 需要真实运行确认（实现方跑不了，由编排方在车道和本机栈上确认，PR 描述如实写）：显式不带 `-f` 时 `COMPOSE_FILE` 的生效和相对路径解析；配置不变时 `compose up -d` 不重建容器；平台在 30 秒内以 0 退出；pax 格式是否保住 forgotten 副本依赖的修改时间精度；`busy` 对真实运行中回合的判定（31.1 的 Docker 证据只有编辑器）；Docker Desktop 上部署目录里符号链接形式的 `assets/fonts` 作为绑定源；Docker Desktop 的绑定挂载上以 root 解包并恢复数据目录属主后，平台（uid 1000）能否照常读写；`compose stop` 之后的 `up -d` 只启动原容器（先例只证明了对运行中容器的 `up -d`）。
- 证据：`pnpm check` 退出 0；`pnpm lint:shell` 退出 0；两个脚本测试文件和 `offline-pack` 测试退出 0；`pnpm lint:pr origin/main HEAD` 退出 0；`git ls-files -s deploy/backup.sh deploy/restore.sh` 为 100755；先红；变异体（至少：恢复不核对某一项预检、预检失败后仍有写调用、备份失败后不重启服务、失败后留下 `.work`、归档没有排除 `admin.token`、卷创建时不带标签、Document Server 写入先于 `up --no-start`、脚本调用了 `down`、输出里出现 `.env` 的值、`--force` 不记录 `interrupted`、恢复在写回 `.env` 之前调用 compose、不规范的记录路径被接受、归档流摘要不比较、`deploy/*.sh` 恢复后丢了可执行位、清单在平台停止之前取）。编排方：`pnpm lane:vps` 加 `pnpm lane:vps:post`（含新的 `test:deploy` 文件），以及本机 `pnpm test:stack`。
- 不做：`docs/DEPLOY.md` 的章节（32.4）；升级和回滚（33.x）；单个员工的恢复；加密；压缩；迁移版本的比较；恢复失败的自动回滚。
- 改动行数：远超 400 行（契约行要求三个任务同一 PR），`diff-limit-exempt` 由编排方按授权决定并在 PR 描述写明原因。

Review focus (32.1–32.3): 恢复在预检全部通过之前零写入；从 `backup.json` 读出的路径在使用之前经过规范性校验，宿主上从不对它们执行 `rm`；新主机（`install.sh` 的产物）上恢复能走通；写入只触及记录的卷、两个目录和当前目录的 `.env`、`deploy/`；备份的每条失败路径都重启已停的服务且不留半个备份目录；脚本从不 `down`、从不打印密钥、不依赖宿主的 tar；`busy` 的解析是全函数，忙碌和无法确认都不被当成空闲；员工卷写回后标签不变；Document Server 的卷按挂载路径对应到当前的卷；脚本以 `/bin/dash` 运行，宿主一侧只用 POSIX 工具和选项；测试夹具没有关闭观察器，脚本里没有测试专用开关；真实往返核对的是内容（摘要），不是「命令退出 0」。

Fixture (32.3, #1029): expanded，真实停机和恢复、资源归属及清理。只修复本机测试存储和脚本验收诊断，不改 Linux 产品行为。验收标准见 backup-upgrade「备份与恢复的真实往返」。

Governing invariant (#1029): 数据目录和受管配置目录的每次读写和摘要都指向交付平台实际使用的同一套测试目录。只触及本轮已登记、独立核对归属的资源。错误不能被后续探针或退场覆盖，失败不能计作验收。

Risk packs and required evidence (#1029)，以下选用：

1. Error handling / Auth / Compatibility。先补诊断，测试脚本非零与重连同时失败、未知错误、成功后失联、正常成功和预期拒绝。保留脱敏的操作、退出状态、可确定的阶段及原因、重连失败，不拼接原始 stderr、路径、用户信息或密钥。重连及观察器检查仍须执行，保留原有超时和失败语义。覆盖 backup 和 restore。
2. File IO / Config / Resource limits。用同一份交付助手对 macOS 共享绑定与 Docker Linux 原生绑定做对照，记录文件字节、属主、权限及纳秒时间的差异。在本机全栈为平台数据和受管配置提供隔离、可写、权限正确的原生目录，验证同源同目标绑定，不能替换交付脚本、改摘要、拦截断言或模拟成功。只有 Docker 引擎可见的目录操作须在引擎侧真实执行；其他操作不改变。拒绝异常路径、外来或已替换的资源，不向 macOS 创建 Docker 引擎内部目录。
3. Ordering / State / Permissions。资源创建前经原生命周期登记并验证缺失，核对测试标签、名称、实际挂载位置及身份后才能使用，辅助程序有界、无网络，失败和中断也按原有宿主账本精确退场。保留部署锁、原启动和重启顺序、声明的镜像、UID 及员工归属检查。测试异常身份、准备失败、普通命令传递、预期及异常写入路径、退出清理，不扩大删除权限。
4. Evidence / Documentation。更新本机测试前提及证据说明。红绿测试、严格 OpenSpec 校验、`pnpm check`、`pnpm lint:pr origin/main HEAD`。由受信父会话在审查提交执行真实 `pnpm test:stack`，确认闲忙拒绝、备份及恢复完整摘要、forgotten 副本逐文件字节和时间、员工工作树、Document Server 及其卷、RAGFlow 栈恢复及测试资源退场。受信常规 Docker 和 Compose 在同一提交通过。

Sibling surfaces and non-goals (#1029): 涵盖脚本执行器、Docker Desktop 本机栈、注入的确定性 provider、共享测试夹具、部署和清理账本、现有 Linux 真实往返。无新公开 CLI、迁移、数据格式、发布或依赖。禁止弱化摘要、删减检查、改动 DSH 或扩大真实模型选择。#853 仅收录最终验收。

## 33. 升级、回滚与演练（`deploy/`、`platform/test/`）

依赖：第 29、32 组。

- [ ] 33.1 `deploy/upgrade.sh <部署目录>`（在新包目录内运行）和 `deploy/rollback.sh <备份目录>`（design 决定 15）：升级依次导入、按忙碌规则备份（含部署目录的 `deploy/`；正在运行的平台没有 `busy` 时以「忙碌状态未知（平台早于忙碌检查）」非零退出，`--force` 透传给备份并记入 `interrupted`）、按清单替换部署目录的 `deploy/`、`assets/fonts/`、`scripts/capacity.mjs`、`docs/`、`.env.example`（先写临时名再改名）、在 `.env` 写入或新增 `PLATFORM_IMAGE` 并更新 `PLATFORM_USER_IMAGE`、启动、健康检查；部署目录没有 compose 文件或 `.env` 时拒绝；回滚在旧镜像缺失时改动前失败，恢复数据后最后换回备份里的 `deploy/` 和 `.env`；验证：临时目录集成测试覆盖失败路径、阶段 2 检出目录的识别，以及平台 CLI 帮助里没有 `busy` 时不带 `--force` 零改动退出、带 `--force` 时 `interrupted` 记录该原因
- [ ] 33.2 演练 `platform/test/upgrade-drill.offline.test.ts`（由第 29 组车道以受信步骤运行，读取上传的新旧两个包）：从阶段 2 检出方式的部署（硬编码 `dsh-team-platform:local`、`.env` 无 `PLATFORM_IMAGE`、平台没有 `busy`）升级到新包，先不带 `--force` 确认以「忙碌状态未知（平台早于忙碌检查）」零改动退出，再带 `--force` 完成并核对 `interrupted`，产生员工数据，再从旧包到新包升级、回滚、恢复，每步核对数据；损坏归档被拒；在一台新主机目录里先 `install.sh` 同版本包再恢复；验证：受信父会话 `pnpm lane:vps:offline <label> <old-sha> <new-sha> <branch>` 通过并清理自有资源
- [ ] 33.3 `docs/DEPLOY.md` 新增升级与回滚章节（从阶段 2 检出部署的首次升级、迁移只前进、回滚必须恢复升级前的备份）；验证：`pnpm fmt:check` 通过

Suggested fixture level: expanded - 发布与回滚路径、持久数据
Minimal mergeable slice: 33.1 单独合入（脚本和失败路径测试，演练随后）

Fixture (33.1, #834): expanded，采用建议级别。依据为决定 14–16 和 `specs/backup-upgrade/spec.md` 的「先备份再升级」「回滚」。第 32 组的备份布局和忙碌判定保持不变。

Governing invariant (33.1): 未成功导入和完成整系统备份，升级不得替换部署文件。回滚要先验证旧镜像、恢复整系统，再交付旧配置。任何失败都不能报成功或继续下一步。

Risk packs (33.1): 以下各项均选用，对应下列验证场景。

- Public CLI / Config / Legacy compatibility 由场景 1、2、3、4 核对两个入口、Compose 环境与首次升级。
- File IO / Auth / Concurrency 由场景 1、3、4、5 核对路径、权限、保密、独占临时文件和发布顺序。与第 32 组一样由运营方串行执行，不另加部署锁。
- Schema / Release / Resource limits 由场景 2、3、5、6 核对已有清单、镜像与归档格式、包目录和有界探测。镜像归档由导入脚本处理。
- Error handling / rollback / Documentation 由场景 1–6 核对失败止步和备份位置。入口说明随脚本交付，完整迁移文档归 33.3。

Build shape and required evidence (33.1):

镜像选择跨场景验证（2、4、5）：分别在调用环境中设置与目标版本相反的 `PLATFORM_IMAGE` 和 `PLATFORM_USER_IMAGE`。用 Docker 替身核对各次 Compose 实际收到的配置、平台和网络持有者的镜像 ID 及平台采用的员工镜像。备份收尾启动原版本，升级启动新版本，回滚启动备份记录的旧版本。保留部署指定的 `COMPOSE_FILE` 和 `COMPOSE_PROJECT_NAME`。即使旧标签存在，实际容器镜像不符也必须失败。

1. 从新包根目录执行 `sh deploy/upgrade.sh [--force] <部署目录>`，从部署目录执行 `sh deploy/rollback.sh <备份目录>`。POSIX sh，参数错误退出 2，其他失败非零。升级先核对部署目录已有普通文件 `deploy/compose.yml`、`.env`，拒绝同目录、路径交叠导致覆盖包、链接写穿及不安全目标。无效部署不调用 Docker。包目录只读。选择部署目录顶层未占用的独立备份路径（含时间及进程号，既有目录不覆盖），打印绝对位置，失败也能区分尚未创建与备份已保留。
2. 从包里调用 `import.sh` 校验导入，失败不调用备份。切到部署目录运行新包的 `backup.sh`，旧部署可以没有任何脚本。仅透传明确的 `--force`，不重复解析忙碌输出。测试普通忙碌、无法确认、旧平台帮助没有 busy 和备份中途失败。原样保留脚本的员工或原因提示，拒绝时不发布、不启动新版本。阶段 2 无 `PLATFORM_IMAGE` 且 compose 写死 `:local` 时，先拒绝且运行中服务和目录不变；带强制选项才继续，核对真实 `backup.json` 的旧标签、ID 和 `interrupted` 原因。
3. 只发布已验证清单的 `deploy/`、`assets/fonts/`、`docs/`、`scripts/capacity.mjs` 和 `.env.example` 文件。容量脚本随 38.1 加入，当前不要求它已存在。禁止复制镜像归档及包元数据，保留清单外运营方文件。按安装约定设置文件模式，脚本可执行。逐文件在目标同目录独占创建、写完再改名，失败清理本次临时文件。测试中文和空格、父目录和目标链接、复制及改名失败。不得泄露部署密钥或执行配置内容。
4. 用已验证的 `images.json` 标签更新或新增 `PLATFORM_IMAGE`、`PLATFORM_USER_IMAGE`，保留其他配置，原子发布 0600 的 `.env`。避免调用环境中的旧镜像变量覆盖目标标签。按第 32 组的部署目录和 Compose 约定启动，核对新平台和网络持有者使用新镜像，按备份脚本的有界健康规则确认平台可用。测试已有与缺少镜像行、无尾换行、配置保密、启动失败、镜像不符及健康失败。备份完成后的任何失败都保留并报告备份，不自动回滚。
5. 回滚使用当前部署的 `restore.sh <备份目录> --confirm` 作为完整预检和数据恢复入口，旧镜像缺失时须零写入。旧标签须仍解析到记录的 ID，防止同名标签指向其他版本。恢复需要在首次 Compose 调用前写回旧配置，按 32.1 保留这一步。恢复成功后才按备份清单用同目录临时文件和改名最终换回 `deploy/` 及 `.env`，保留模式和其他文件。测试旧包和阶段 2 回滚、缺镜像或错标签、损坏备份、恢复失败及最终替换失败。验证失败前后的文件树和 Docker 写调用序列，不以更改镜像标签替代恢复。
6. 两个入口均为 100755，加入 `scripts/offline-pack.mjs` 及 `platform/test/offline-pack.integration.test.ts` 目录树、数量、模式与内容断言。用临时目录、`/bin/dash` 和 PATH 里的 Docker 替身驱动真实脚本，复用现有包和备份夹具。执行相关 `pnpm test:integration`、`pnpm lint:shell`、`pnpm check`、`pnpm lint:pr origin/main HEAD`、OpenSpec 严格校验和同提交受信 Docker 证据流程。

Sibling surfaces and review focus (33.1): 核对包清单与导入、安装交界处，升级时备份使用的工作目录、旧平台行为、覆盖文件与镜像插值、回滚中脚本自身被替换以及每个失败点。不得修改业务平台、迁移、原有预检或放松摘要。双包真实演练属于 #835，`docs/DEPLOY.md` 属于 #836，#832 的本机共享目录问题不在本任务内。

Fixture (33.2, #835): expanded，采用建议级别。依据为决定 14–16、`backup-upgrade` 的演练场景、29.1 的双包入口和 30.2 的离线部署夹具。

Governing invariant (33.2): 用两份通过清单校验的真实包和真实 Compose、平台、员工实例及 Document Server 验证每次版本与数据切换。拒绝不改变原部署，成功必须能重新登录并读到对应版本的数据，所有写操作和清理限于本次登记的测试资源。

Risk packs (33.2): 选用 CLI、Config、Legacy compatibility、Release、Schema（场景 1–3 的包身份、旧 CLI、部署配置和记录），File IO、Auth、Concurrency、Error handling（场景 2–5 的目录、账号、拒绝、互斥和清理），Resource limits、Documentation（场景 1、5 的准入、时限和证据）。不新增生产配置、迁移或接口。

1. `platform/test/upgrade-drill.offline.test.ts` 只由受信 `pnpm lane:vps:offline` 运行，沿用串行 offline 项目和 `admitOfflineHost`。父会话使用 `pnpm lane:vps:offline <label> 8ca835553a3bd23dcf25ece2fda330b2351d4274 <审核后的提交> <分支>`。旧包选用合入 busy 之前的真实主线镜像。28.2 所述当前清单不能直接打包该提交，所以先在该提交上用其自带打包脚本生成旧包，按 29.1 的已存在包校验及复用流程上传，不修改任一包。新旧镜像标签、归档、实际运行 ID 取自对应包，不能用新版本伪装旧 CLI。29.1 传入 `old: null` 的单包运行只明确跳过本演练，不能计作 33.2 通过。提供了旧包却无法使用时必须失败。
2. 阶段 2 检出方式：在本次私有目录中让真实旧平台镜像以 `dsh-team-platform:local` 启动，平台及网络持有者的 compose 均写死旧标签，配置没有 `PLATFORM_IMAGE`，在运行的容器内验证 CLI 帮助里确实没有 busy。用新包的 `upgrade.sh` 不带强制选项运行，断言非零和「忙碌状态未知（平台早于忙碌检查）」，比较部署文件树、运行容器身份及启动时间，确认没有新备份。再带 `--force` 完成，核对备份中的原标签、ID 和 `interrupted` 原因、新配置、新镜像和健康，实际启动员工并写入和读回数据。
3. 另从正常安装的旧包部署出发，创建员工、工作区文件和 Session，登录和读取建立基线。执行新包升级（旧 CLI 没有 busy 时按实测使用 `--force`），检查新旧运行镜像、账号、员工实例、文件摘要、Session 等可区分的数据。修改数据后用 `rollback.sh` 回到升级前镜像和数据。另保留一份新版本的完整备份，在数据不同的状态下调用真实 `restore.sh --confirm` 恢复到对应快照，重新核实镜像与数据。以可观测的不同内容或新增条目证明恢复覆盖了改动。
4. 在完整备份的独立副本中损坏归档，要求拒绝原因明确，文件、容器和数据未变。模拟新主机前先按身份排空并清除原测试部署，保留私有备份。对空目录运行同版包的 `install.sh`，证明旧账号、卷和原数据目录内容没有沿用，再按原绝对路径约定执行恢复。核对健康、账号、文件、Session 和卷标签，不能篡改备份记录或重算清单。不得触碰不属于本次运行的目录或卷。
5. 复用离线部署、资源登记、账号与健康检查夹具。变更前核对宿主归属，创建前登记测试镜像及 local 标签、容器、员工卷和网络，拒绝占用或归属不符，不清理宿主既有 Document Server 镜像。操作前持有部署锁，失败也按身份排空清理，核对匿名卷和私有目录，清理失败使演练失败。绝不打印敏感配置、原始响应、账户凭据或会话内容。演练本身不额外调用真实模型，不改变 30.2 的既有模型证明。保留单包行为、所有门禁和资源下限。按 29.1、30.2 既有时限和运行证据给各阶段明确上限，记录脱敏步骤和耗时。

独立核对（场景 2–4）：首次强制升级后逐字节比较部署的 compose 与新包，确认配置已新增新包的 `PLATFORM_IMAGE`，平台及 `documentserver-net` 运行新镜像，原 `dsh-team-platform:local` 仍解析到升级前的 ID。正常旧包及新包数据快照使用两个不同的非敏感平台设置值（如管理员运行配置的空闲分钟数）。回滚后读取旧值并核对 compose 与升级前逐字节一致，再恢复和新主机恢复后分别读回新值。每次都通过重新登录后的实际接口查验，不能用备份元数据代替运行状态。

Sibling surfaces and evidence (33.2): 仅扩展演练必需的测试夹具及其集成测试、offline 项目时限说明和测试 README。覆盖无旧包、非法输入、失败清理、错误数据不能通过等边界。父会话核对 `pnpm check`、`pnpm lint:pr origin/main HEAD`、OpenSpec 严格校验、同提交双包车道（包摘要相同、演练用例实际运行、失败为零、围栏全通过）及独立受信 Docker 证据，PR 保留双包摘要。升级脚本已由 33.1 交付，发现脚本契约问题须报告，不能通过测试绕过。33.3、容量、全阶段收尾另行实施。

## 34. 账号删除：移除员工卷和网络（`platform/src/orchestrator/`，关键路径）

- [ ] 34.1 编排器新增按用户移除持久资源的函数：只按精确名称 `dsh-team-home-<id>`、`dsh-team-work-<id>`、`dsh-team-net-<id>` 操作，卷的 `dsh-team.user` 标签必须等于该用户，存在该用户的受管容器、网络仍有端点或存在未结清的创建记录时拒绝；同时删除该用户的受管覆盖层文件；对已不存在的资源视为已移除（可重试）；验证：单元测试覆盖标签不符、容器存在、端点存在时零删除；giap-vps `pnpm test:docker` 用例：两个用户各有卷，移除其一后另一用户的卷、网络和容器不变

Suggested fixture level: expanded - 关键路径，删除员工数据卷
Minimal mergeable slice: atomic - 删除函数和它的拒绝证据同一 PR

Risk packs (34.1): fixture level expanded（与 issue 建议一致）。selected - 关键路径（`platform/src/orchestrator/`，平台第一次删除员工卷；AGENTS.md Critical Paths 要求人工逐行白盒审查，用户已把这项审查推迟到 Epic #780 统一签收，PR 描述写明触及关键路径、人工白盒审查推迟到 Epic #780，目前未通过）、Data deletion（不可恢复；只按精确名称、标签和检查时取得的 ID，从不按前缀、过滤或 prune 选择）、Concurrency / TOCTOU（检查与删除之间的窗口，见下文「时序」）、Error handling（拒绝都在第一个删除之前；部分失败后可重试；拒绝原因是 35.2 返回 409 的依据）、测试证据（替身只能证明请求序列；Docker 的标签过滤和真实删除由 giap-vps 用例证明；custody 要求每个变更提交都有结论）、Canonicality（卷标签判定、网络归属、空网络删除和覆盖层文件名都已有实现，只能复用）、Documentation（`platform/src/orchestrator/README.md`、`platform/src/managed-config/README.md`）。not selected - Public API / Schema（没有路由和 `contract:write`，归 35.2）、Auth、Config（不加环境变量）、数据迁移（不改表）、Audit（`account.deleted` 归 35.1）、`images/`。
Governing invariant (34.1): 对用户标识 `<id>`，移除只可能删除恰为 `dsh-team-home-<id>`、`dsh-team-work-<id>` 且 `dsh-team.user` 标签恰为 `<id>` 的卷，名为 `dsh-team-net-<id>`、经 `inspectedNetwork` 认定属于 `<id>` 且按检查时取得的 ID 指定的网络，以及 `<managedConfigDir>/<id>.patch.yml`。任一拒绝条件成立时，在第一个删除请求之前以 `UserResourcesRefusedError` 失败，Docker 和文件系统都没有变更。成功返回时这四项都已确认不存在。已不存在的项不再发删除请求，所以在任何中断点之后重复执行都能完成。
Build shape (34.1):

- 现状（命名与标签）：卷由 `ensureUserVolumes` 以 `POST /volumes/create` 按 `dsh-team-home-<id>`、`dsh-team-work-<id>` 创建，标签 `{'dsh-team.user': <id>}`（`volumes.ts:31-49`，标签在 `:44`），启动时调用（`start.ts:730`）；归属判定 `assertUserVolume`（`volumes.ts:3-20`，未导出；标签缺失、为 null 或不等都抛）。网络名来自 `nameFor`（`networks.ts:31`），创建时带同一标签（`:308-316`）；归属判定 `inspectedNetwork`（`:44-62`，已导出：名、标签、`bridge`、单个 `/28`）。员工容器 `dsh-team-u-<id>` 带 `dsh-team.user` 和 `dsh-team.creation-attempt`（`start.ts:469`）；home 助手容器 `dsh-team-{compose,restore}-<id>-<uuid>` 也带 `dsh-team.user` 并挂 home 卷（`home-helper.ts:62-68,93-100`）。所以「该用户的受管容器」是 `Labels['dsh-team.user'] === <id>` 的任何容器（含已停止、仅创建），不只看规范名。
- 现状（Docker 客户端）：生产路径是 `createDockerClient` 经 `node:http` 直连 Unix socket 的 Engine API（`client.ts:79-149`），不经 CLI；非 2xx 抛 `DockerHttpError(statusCode)`（`:33-39,134`）。`scripts/docker-command.mjs`、`verification-submission*.mjs` 只在测试侧包装它。已有删除都不强制、以 404 为已不存在：容器 `DELETE /containers/<id>` 后再读确认（`stop.ts:200-206`）；空网络 `deleteEmptyUserNetwork` 按 ID 重新读取、再验归属和空、按 ID 删除并容忍 404（`networks.ts:379-399`，未导出），删后以 `Owned network remains` 和 `requireCanonicalAbsent` 确认（`:476-477`）。列容器用 `GET /containers/json?all=1&filters={"label":["dsh-team.user"]}`、4 MiB 上限、客户端再比标签值（`reconcile.ts:33,58-78`）。网络端点是 `GET /networks/<名或 ID>` 文档的 `Containers` 键（`networks.ts:111-131`）；该视图不列出停止的对端（`README.md:28`），而实例行记录的 Document Server 只在 stop 确认删桥后才清除（`README.md:30`）。
- 现状（记录与覆盖层）：未结清的创建记录是 `creation_attempts` 里该 `user_id` 的一行（`db/migrations/3-creation-attempts.sql`；`readCreationAttempt`，`creation-attempt.ts:77-81`）。覆盖层文件是 `<managedConfigDir>/<id>.patch.yml`（`managed-config/write.ts:28`；目录来自 `PLATFORM_MANAGED_CONFIG_DIR`，默认 `<dataDir>/managed-config`，`config.ts:246-249`），每次启动重写（`start.ts:568`），stop 不删。
- 现状（串行与调用方）：owner 以每用户 FIFO `schedule` 串行全部生命周期操作（`orchestrator.ts:167-229`）；owner 生命期内的 `uncertainNetworks`、`unsettledHomeHelpers`（`:330-331`）挡住后续启动（`:341,368`），对账也「不把未定的创建变成按名清理」（`:405`）。owner 只由 `InstanceService` 创建和持有（`instance-service.ts:195`），admin 只拿得到 `InstanceService`（`admin/account-status.ts:6,94`）；服务在 `closing` 后拒绝新操作（`instance-service.ts:324`），在途的启动和停止（含重置，它是带后续步骤的 stop，`:350-354`）记在 `flights`、`stops`（`instance-service.ts:199-203`，stop 的工作体 `:331-337`）。期限：启动以 60 秒 `START_TIMEOUT_MS` 包住包括 `ensureUserVolumes` 在内的每个 Docker 请求（`start.ts:674-681,730`），停止整体 10 秒（`stop.ts:53`，`:250-259`）。启动在建卷（`start.ts:730`）之前拒绝非 active 账号（`start.ts:660`）。
- 新文件 `platform/src/orchestrator/user-resources.ts`（兄弟测试 `user-resources.test.ts`）：
  - 不导出的类型 `UserResourcesRefusal = 'lifecycle-unsettled' | 'creation-attempt' | 'owner-mismatch' | 'network-endpoints' | 'container-present'`；`UserResourcesRefusedError extends Error`，只读 `reason`，消息 `User resource removal refused: <reason>`。
  - `removeUserResources({ client, database, userId, managedConfigDir })` 分两段：先检查，后删除，两段不交错。期限照 stop：模块常量 `REMOVAL_TIMEOUT_MS = 10_000`，函数开头（已在 FIFO 槽内，排队不耗期限）建一个 10 秒的期限信号，照 `start.ts:677-681` 包一个把它传给每个 Docker 请求的客户端（`deleteEmptyUserNetwork` 也用它）。检查段超时时还没有发出任何删除，所以零删除；删除段超时时已提交的删除结果未知，按下面的部分失败契约处理（重试重新读取）。Engine 删除一个很大的本地卷可能超过 10 秒：此时调用以 `User resource removal failed` 失败，35.x 把它作为可重试的失败报告给管理员，管理员再次删除时，重试读到卷已不存在（或仍在）并完成剩余部分。不接受调用方 `signal`：调用方断开不取消破坏性工作（`README.md:40`）。覆盖层 `unlink` 是本地文件操作，不受期限约束。
  - 检查只发 `GET`，依次：① `readCreationAttempt` 有行 → `creation-attempt`。② home、work 各 `GET /volumes/<name>`：404 记为不存在，否则用 `assertUserVolume`（改为导出）判定，抛即 `owner-mismatch`；404 以外的读取失败（其他状态码、传输错误、超时）原样抛出，不当作不存在。③ 照 `reconcile.ts:58` 按标签键过滤列出容器（`MAX_DISCOVERY_BYTES` 改为导出复用），任一行的 `dsh-team.user` 等于 `<id>` → `container-present`；列表只会导致拒绝，从不提供删除目标。④ `GET /networks/dsh-team-net-<id>`：404 记为不存在（读取失败同 ②），否则 `inspectedNetwork(document, <id>)` 抛即 `owner-mismatch`（标签缺失或属于他人都在此拒绝）；`Containers` 非空 → `network-endpoints`；只有网络存在时才看实例行的 `recordedDocumentServer`（`document-server.ts:20-27`），非空 → `network-endpoints`（覆盖网络视图看不到的停止的 Document Server 对端；网络不存在时记录非空不影响移除，compensation 会留下这种行，`README.md:30`）。容器先于网络：spec 的顺序是容器、端点；该用户自己的容器在桥上时，拒绝原因是 `container-present`，`network-endpoints` 只剩不属于该用户的端点。
  - 删除只针对检查时存在的项，顺序同 design 决定 21 第 1 步：home、work、网络、覆盖层。卷 `DELETE /volumes/<name>`（不带 `force`），404 视为已删，随后 `GET` 必须 404；网络调用 `deleteEmptyUserNetwork`（改为导出，传检查得到的 `OwnedNetwork`），随后 `GET /networks/dsh-team-net-<id>` 必须 404；最后 `removeManagedConfig`。
- 新逻辑都写成模块级函数（同 `retireScheduled`，`orchestrator.ts:272-299`），守住 `max-lines-per-function` 200（`constraints.yaml` size_limits，不计空行和注释）。实测余量（2026-12-06，origin/main af3ee74e）：`createOrchestrator` 191 行，只剩 9 行；`createInstanceService` 199 行，只剩 1 行。`user-resources.ts` 另导出模块级 `removeScheduled(captured, uncertainNetworks, unsettledHomeHelpers)`（两个只读 Set）：在槽内对 `captured.userId` 调 `.has`，任一为真 → `lifecycle-unsettled`，否则调 `removeUserResources`；`UserResourcesRefusedError` 原样抛出，其他错误换成固定的 `Error('User resource removal failed')`（同 `orchestrator.ts:288`）。
- `orchestrator.ts`：`Orchestrator` 加 `removeUserResources(input: { userId; managedConfigDir }) => Promise<void>`；返回对象加一个成员 `removeUserResources: (input) => schedule(input, (captured) => removeScheduled(captured, uncertainNetworks, unsettledHomeHelpers), 'User resource removal failed')`，prettier 后约 6 行，在 9 行余量内；两个标记在槽内读取。
- `instance-service.ts`：`InstanceService` 加 `removeUserResources(userId) => Promise<void>`，成员恰为一行、不超过 100 列：`removeUserResources: (userId) => admitRemoval(userId, closing, flights, stops, owner, config),`（`createInstanceService` 只剩 1 行余量）。同文件的模块级 `admitRemoval`（owner 的类型照 `instance-service.ts:114` 写 `ReturnType<typeof createOrchestrator>`）：`closing` 时为 `Instance service unavailable`；`flights` 或 `stops` 有该用户（在途的启动、停止或重置）→ `lifecycle-unsettled`；否则传 `config.managedConfigDir` 调 owner。它是删除的唯一入口：35.1 调它，36.1 经平台服务间接调它（见「时序」的用户决定），第 35 组因此不碰关键路径。
- `managed-config/write.ts`：把 `writeManagedConfig` 的文件名提成同文件的私有函数，新增 `removeManagedConfig(directory, userId)` 复用它：校验 `USER_ID`，`unlink`，`ENOENT` 视为已删；经 `managed-config/index.ts` 导出。issue 的 Module 行只写 `platform/src/orchestrator/`，但文件名只在 `write.ts` 有一份实现（Code Canonicality），所以删除也放在那里；PR 描述说明这一偏差（同 28.1 对 #827 的处理）。
- 对外只多一个 `index.ts` 导出：`UserResourcesRefusedError`（35.1 用 `instanceof`）。裸函数不导出，只能经 owner 的 FIFO 调用。
- 返回与抛出契约（给 35.1）：resolve 表示四项都已确认不存在。`UserResourcesRefusedError` 表示没有任何删除，35.2 映射为 409 并带 `reason`。其他任何失败（`User resource removal failed`、`Instance service unavailable`）表示可能已删掉序列的一个前缀：35.1 不得提交事务，可以原样重试。成功返回之后到 35.1 的事务之间，34.1 不再提供任何保护（见「时序」的不保证）：35.1 必须在自己的事务里重查账号仍为已禁用、实例状态仍满足前提、仍没有创建记录，不满足就不提交。
- 时序。保证：所有拒绝都在第一个删除之前判定；整个操作占该用户的 FIFO 槽，平台自己的启动、停止、重置、对账、空闲回收和活动写回都不会与它交错，创建记录和 owner 状态在槽内读取；服务入口挡住在途的启动和停止；删除按精确名称或检查得到的 ID、从不 `force`，检查之后才出现的使用者会让删除明确失败而不是删掉在用的数据（Engine 对在用卷的非强制删除回 409；网络在删除前由 `deleteEmptyUserNetwork` 再验空）。不保证：平台之外的进程（手工 `docker`、备份脚本）在窗口内删掉并以别的标签重建同名卷时，新卷会被删除（Engine 没有带条件的卷删除）；不带 `dsh-team.user` 的外来容器挂着某个卷时只得到 409，序列里排在它前面的项可能已删（零删除只对受管容器保证）。串行保证只在持有该 `InstanceService` 的平台服务进程内成立：另一个进程有自己的空队列和空标记，与服务进程对同一用户的操作互不可见。用户决定（2026-12-06，跨进程）：CLI 经平台服务进程删除。36.1 的 `admin delete` 不在自己的进程里删除，而是经一个内部入口请正在运行的平台服务执行（仅本机的管理入口；入口和它的认证由 36.1 设计），所以所有调用方都经服务到达本函数，只有一个队列、一组标记。槽释放之后，能阻止卷被重建的只有「账号已禁用」：启动在 `start.ts:660` 拒绝非 active 账号，早于 `:730` 的建卷；35.1 仍在事务里重查账号和实例状态（纵深防御，见上面的契约）。第 35 组、36.1 的任务行本任务不改，由父会话在写它们的 fixture 时处理。
- 部分失败与重试：任何一步失败即停，已完成的恰是「home、work、网络、覆盖层」的一个前缀，例如 spec 的「卷已删除、网络仍在」。重试重新执行全部检查，只对仍存在的项发删除，已删的不再请求（admin-console「不重复移除已不存在的资源」），所以在任何中断点之后重试都会完成，或给出与首次相同的拒绝。
- 没有生产调用方：本 PR 合入后到 35.1 合入前，`InstanceService.removeUserResources` 没有生产调用方。这是计划已定的切分（issue #837 PR Boundary「不含服务和接口」、第 34 组 atomic 契约、第 35 组「依赖：第 19、34 组」），不是待定问题。先例：10.1 的 `allocateSubnet` 由 #44 导出，#45 才有生产调用（`README.md:11`）；`ensureUserVolumes` 至今只被测试经 `index.ts:3` 导入。`pnpm dead-code` 是不带 `--production` 的 `knip`（`package.json:55`），`src/**/*.test.ts` 是入口（`knip.json:42`），接口成员不在检查范围，所以门禁不报；这笔债由 35.1 调用清除。
- PR：本分支只提交本块，作 docs-only fixture PR 先合入（先例 #866、#872），不需要车道；实现另开分支。实现估算约 480 行：`user-resources.ts` 85（含期限和 `removeScheduled`）、`orchestrator.ts` 7（接口 1、成员 6）、`instance-service.ts` 14（接口 1、成员 1、`admitRemoval` 12）、`volumes.ts`/`networks.ts`/`reconcile.ts` 三处导出 3、`index.ts` 1、`write.ts` 与其 `index.ts` 15、两份 README 5；`user-resources.test.ts` 245（替身 50、夹具 25、成功 25、拒绝 45、读取失败 20、幂等与删后确认 40、有记录无网络 8、两个期限例 32）、`instance-service.test.ts` 30、`write.test.ts` 20、`networks.test.ts` 与 `profile-restore.test.ts` 8、Docker 追加 45。按 26.3 实测多约 25% 计约 600 行，超过 400。用户决定（2026-12-06，行数）：实现 PR 加 `diff-limit-exempt` 标签，理由写 atomic 契约（单元证据和 Docker 证据不能拆开）和关键路径上的破坏性函数需要整体审查；本块先作独立的 docs-only PR 合入。不拆分，不删用例。
- 勾选：34.1 不在实现 PR 勾选，放进阶段末的批量勾选 PR（同 28.1）。
  Sibling surfaces (34.1): `stop.ts`、`removeUserNetwork`（它会断开平台和 Document Server 端点，与「有端点即拒绝」相反，不复用）、`reconcile.ts` 与 `network-reconcile.ts` 的孤儿网络清理、`ensureUserVolumes`、`writeManagedConfig` 的行为都不变；`admin/`、`audit/`、`db/` 不改；`specs/instance-lifecycle/spec.md` 已有该需求，不改；`platform/test/README.md` 不改。
  Must preserve (34.1): 被触及测试文件里的现有用例和断言逐字不变（只追加）；`writeManagedConfig` 的路径、模式和错误；`schedule` 的校验和失败文案；启动、停止、重置、对账发出的请求序列；`container-stop.docker.test.ts` 的现有断言逐字不变，删除阶段只追加在它们之后，唯一例外是 `it` 里对摘要的 `toEqual`（`:246-256`）加上 `removal` 一项；用例标题不改（`docs/STAGE_1_ACCEPTANCE.md:72` 的历史记录引用了它）。
  Required evidence (34.1):

- ① 红（工作区运行，不提交：lint-staged 的类型感知 ESLint 会拦下引用缺失成员的、只含测试的提交）：先写全部测试，在未改的源码上跑 `pnpm exec vitest run --project unit platform/src/orchestrator/user-resources.test.ts platform/src/orchestrator/instance-service.test.ts platform/src/orchestrator/networks.test.ts platform/src/orchestrator/profile-restore.test.ts platform/src/managed-config/write.test.ts`。新用例因 `removeUserResources`、`removeManagedConfig`、`UserResourcesRefusedError` 不存在而失败（记录实际输出原文），已有用例通过。Docker 用例在本机会因平台检查而拒绝，不能本地变红（先例 1.1–1.2 ①）。
- ② `user-resources.test.ts`，经 `index.ts` 的 `createOrchestrator(...).removeUserResources` 驱动。替身是 `DockerTransport`（同 `volumes.test.ts:11-60`），只应答精确的 `GET`、`DELETE /volumes/<name>`，`GET /networks/<名或 ID>`，`DELETE /networks/<id>`，以及按标签键过滤的 `GET /containers/json?all=1&...`，其他请求回 500 并记录。SQLite 用内存库加迁移（同 `stop.test.ts:41-48`），覆盖层放在临时目录。
  - 成功：两个用户各有两个卷、网络和覆盖层文件，另一用户还有一个带其标签的运行中容器，另有与目标用户同标签的诱饵卷 `dsh-team-home-<id>-copy`。移除目标用户后，记录的变更请求恰为测试独立写出的 `DELETE /volumes/dsh-team-home-<id>`、`DELETE /volumes/dsh-team-work-<id>`、`DELETE /networks/<该网络 ID>`（按此顺序，无查询串），该用户的文件不存在；另一用户的卷、网络、容器、文件字节和诱饵卷都不变。
  - 拒绝零删除（`it.each`；每例其余资源都存在且可删，出问题的一项放在删除顺序里尽量靠后的位置）：work 卷标签缺失、work 卷标签为另一用户、网络标签缺失、网络标签为另一用户（`owner-mismatch`）；网络有一个不带该用户标签的端点（例如平台容器）、实例行记录了 Document Server 而网络仍在（`network-endpoints`）；有一个带该用户标签的已停止容器（`container-present`）；`creation_attempts` 有该用户的行（`creation-attempt`）。每例断言 `reason`、没有任何非 `GET` 请求、文件仍在。
  - 幂等：全不存在时成功且没有变更请求。在 work 卷的 `DELETE` 上注入 500：以 `User resource removal failed` 失败，home 已删、其余仍在；去掉注入后重试成功，这次的变更请求恰为 work 卷和网络两项。`DELETE` 回 404 视为已删；卷的 `DELETE` 回 204 而卷仍在、网络的 `DELETE` 回 204 而网络仍在，都以 `User resource removal failed` 失败（删后确认）。
  - 读取失败零变更：work 卷的 `GET` 回 500、网络的 `GET` 回 500、网络的 `GET` 传输错误，各自以 `User resource removal failed` 失败，没有非 `GET` 请求，文件仍在。
  - 有记录无网络：实例行的 `document_server_container_id` 非空而网络 404 → 成功，变更请求恰为两个卷的 `DELETE`。
  - 检查段期限：假定时器下替身不应答容器列表的 `GET`，推进 10 秒后以 `User resource removal failed` 失败，没有非 `GET` 请求，文件仍在。
  - 删除段期限：假定时器下替身不应答 `deleteEmptyUserNetwork` 里按 ID 的 `GET /networks/<id>`（或 `DELETE /networks/<id>`），推进 10 秒后以 `User resource removal failed` 失败；变更请求恰为两个卷的 `DELETE`，覆盖层文件仍在。
- ③ 追加断言：`networks.test.ts:545-585`（网络创建结果丢失）末尾，移除以 `lifecycle-unsettled` 拒绝，`state()` 和请求记录不变（`reason` 断言杀死去掉该检查的变异）；`profile-restore.test.ts:221-230`（助手清理未确认）同样拒绝，请求数不变。`instance-service.test.ts`：关闭后为 `Instance service unavailable`；在途启动时、在途停止或重置时（`instance-service.ts:331-337`）都为 `lifecycle-unsettled`；正常时 owner 收到 `config.managedConfigDir`，以该文件被删证明。`write.test.ts`：删除已写出的文件；文件不存在时成功；非法用户标识被拒，目录里其他文件不变。
- ④ 变异（手工逐项执行并记录，每项写明使哪个用例失败），必须杀死的五项：按前缀或过滤选择卷，例如 `GET /volumes?filters=` 后删除全部匹配（② 成功例：替身拒绝该请求、请求序列不符、诱饵卷被删）；跳过卷标签检查（② 两个 work 卷 `owner-mismatch` 例）；逐项「查一个删一个」（② 除 `creation-attempt` 外的拒绝例出现 `DELETE`）；忽略端点（② 两个 `network-endpoints` 例）；跳过覆盖层删除（② 成功例、⑤）。另外还有：跳过容器检查（②、⑤ 的 B 拒绝）、跳过创建记录检查（②）、跳过 owner 状态检查（③）、卷删除带 `force=true`（② 序列）、重试时仍删已不存在的项（② 幂等）、去掉删后确认（② 确认例）、把拒绝包成普通错误（② 断言 `reason`）、服务入口不查 `flights`（③ 在途启动）、服务入口不查 `stops`（③ 在途停止或重置）、检查段跳过 `inspectedNetwork`（② 两个网络 `owner-mismatch` 例：卷会先被删）、把任何 `GET` 错误当作不存在（② 读取失败例）、网络记录规则不看网络是否存在（② 有记录无网络例）、去掉期限（② 检查段期限例超时）、把未包装的客户端传给 `deleteEmptyUserNetwork`（② 删除段期限例超时）。
- ⑤ giap-vps Docker 用例：追加在 `container-stop.docker.test.ts` 的 `retirementScenario`（`:127-240`）现有断言之后，复用它的两个用户和 `startupClient`（经 custody 跟踪并记录请求，`container-start-docker-fixture.ts:254-266`），不多启动容器。先以 `idle` 停 A（stop 删掉 A 的容器和网络，卷留下）。对仍在运行的 B 执行移除：以 `container-present` 拒绝，B 的一切不变，没有非 `GET` 请求（证明真实的标签过滤）。再移除 A：成功；A 的两个卷经 `docker volume inspect` 为不存在、A 的覆盖层文件不存在；本次的非 `GET` 请求恰为 A 的两个卷的 `DELETE`；B 的卷（`volumes()`）、网络 ID、容器 `StartedAt` 和覆盖层字节都不变。B 的容器在场时 A 没有被拒，证明过滤不会多匹配。再移除 A 一次：成功，没有非 `GET` 请求。摘要 JSON 加 `removal` 一项，标题不改。`network-endpoints` 在真实 Engine 上不出现（B 先因 `container-present` 被拒），只由单元用例证明。A 的网络此时已被 stop 删除，所以这一步不证明对真实桥的删除；网络删除复用的 `deleteEmptyUserNetwork` 就是 stop 删桥的路径，已由本文件的 stop 断言在真实 Engine 上覆盖。Custody：拒绝和重复执行只发观察请求（`verification-submissions.mjs:93-99`），两个卷删除回 204，场景里不会出现 404 以外的删除失败，所以每个提交都有结论；用户标识取自 `runId`，资源以 `dsh-team` 前缀在创建前登记（`container-stop.docker.test.ts:64-91`），清理把已删的卷当作不存在（`docker-cleanup.ts:122`）。
- ⑥ 实现 PR：`pnpm check` 退出 0；`openspec validate stage-3-agents-offline-capacity --strict` 退出 0。
- ⑦ 车道：改动含 `platform/src/`、`platform/test/`，不是 docs-only（`scripts/docs-only-diff.sh`）。受信父会话从 HEAD 恰为冻结 head、工作区干净的检出运行 `pnpm lane:vps <label> <sha> <branch>`，再 `pnpm lane:vps:post`，要求通过。
- ⑧ PR 描述：写明触及关键路径、人工白盒审查推迟到 Epic #780、目前未通过；`scripts/pr-diff-lines.sh origin/main HEAD` 的实测值；没有测试的部分：本函数对一座真实存在的桥的删除（见 ⑤）、外来容器挂卷时的 409 路径、平台之外的进程在窗口内的改动、36.1 经服务的跨进程入口（归 36.1）、真实 Engine 上大卷删除超过 10 秒。

Non-goals (34.1): 第 35 组的前提（已禁用、实例状态、不是自己、不是最后一个管理员）、事务、审计脱敏和 `account.deleted`；HTTP 路由（35.2）、CLI（36.1）、账号页（37.1）；删除实例行或创建记录；断开平台或 Document Server 端点（stop 的职责）；`writeManagedConfig` 崩溃后残留的 `.<id>.<hex>` 临时文件（清理它们要按模式选择）；旧的 `PLATFORM_MANAGED_CONFIG_DIR` 或创建记录 `overlay_path` 下的覆盖层；检查外来容器的挂载；调用方取消（不接受 `signal`）；36.1 经平台服务的内部入口及其认证（归 36.1）；任何 prune 或按前缀的清理；其他用户的孤儿资源。
Review focus (34.1): 每个 `DELETE` 之前是否已判定全部拒绝；是否有任何列表、过滤或前缀用作删除目标；标签比较是否为精确相等、缺失和 null 是否都拒绝；网络是否按检查得到的 ID 删除；是否从不带 `force`；只有 404 被当作已不存在、其他读取失败是否零变更；期限是否覆盖每个 Docker 请求（含 `deleteEmptyUserNetwork` 内部）；删后确认是否读回 404；owner 状态和创建记录是否在 FIFO 槽内读取；拒绝的 `reason` 是否原样到达调用方、其他错误是否只剩固定文案；覆盖层文件名是否与 `writeManagedConfig` 共用一处实现；单元用例的期望请求序列是否独立写出而不是抄替身输出；Docker 用例中对 A 网络的断言为何不证明删桥；custody 下是否每个变更提交都有结论。

## 35. 账号删除：服务、接口与审计（`platform/src/admin/`、`platform/src/audit/`）

依赖：第 19、34 组。

- [ ] 35.1 审计写入函数接受 `account.deleted`（细节为空对象）；单一的账号删除实现：校验前提（目标已禁用；实例为未创建、已停止，或为出错而没有受管容器；没有未结清的创建记录；不是自己；不是最后一个管理员），先调 34.1 移除卷和网络，再在一个事务里删除平台会话、实例行、创建记录、同步记录和账号行，把审计中该邮箱的操作者和对象邮箱替换为脱敏形式，写 `account.deleted`；中途失败可重试；验证：单元测试覆盖每个拒绝前提和事务回滚
- [ ] 35.2 `DELETE /_platform/api/admin/users/:userId`，请求体 `{email}` 必须与账号邮箱一致，响应 schema，`pnpm contract:write`；`smoke/` 加 hurl 用例；更新 `platform/src/admin/README.md`；验证：真实 TCP 集成测试覆盖 401/403/400/404/409/200、删除后同一邮箱重新注册得到新账号、审计按原邮箱查不到旧记录而按用户标识仍能看到；`pnpm contract:check`、`pnpm smoke` 通过

Suggested fixture level: expanded - 新的破坏性接口和审计脱敏
Minimal mergeable slice: 35.1–35.2 同一 PR（删除实现在接口之前没有生产调用方）

Fixture (35.1–35.2, #838): fixture level expanded（新的破坏性接口；审计脱敏是审计「不可修改」的唯一例外）。

Risk packs: selected - Data deletion（账号行和员工卷不可恢复；删除顺序和重试）；Public API / Schema（新路由、响应 schema、`pnpm contract:write`）；Auth（管理员会话、事务内复查权限、来源检查）；Audit（新事件、脱敏只改两个邮箱列、不动其他账号的行）；Concurrency（与启用、重启、重置共用单飞集合；34.1 返回之后到事务提交之间的窗口）；Error handling（事务失败可重试，不虚报成功）；Canonicality（单一删除实现，36.1 和 37.1 复用）；Documentation。not selected - 关键路径（`platform/src/orchestrator/` 不改，只调 34.1 已交付的 `InstanceService.removeUserResources`）；数据库迁移（不改表）；页面（37.1、#822）；部署命令（36.1）；Config（不加环境变量）。

Governing invariant: 删除成功返回时，该用户标识在 `users`、`platform_sessions`、`instances`、`creation_attempts`、`profile_packages` 中都没有行，两个卷、网络和覆盖层文件都已确认不存在，审计中等于该邮箱的 `actor_email`、`target_email` 都已是脱敏形式，并且恰好多出一条 `account.deleted`。任一前提不满足时，在第一个 Docker 删除之前失败，数据库、Docker 和审计都没有变化。资源移除之后事务没有提交时，账号仍在且仍为已禁用，重复执行能完成。

- 事实（只读核对，行号以实现时为准）：
  - 34.1：`InstanceService.removeUserResources(userId)`（`platform/src/orchestrator/instance-service.ts`）。resolve 表示两个卷、网络、覆盖层文件都已确认不存在；`UserResourcesRefusedError`（`reason` 为 `lifecycle-unsettled`、`creation-attempt`、`owner-mismatch`、`container-present`、`network-endpoints` 之一，经 `platform/src/orchestrator/index.ts` 导出）表示没有任何删除；其他错误表示可能已删掉一个前缀，可以原样重试。成功返回之后它不再提供任何保护。
  - 管理路由只拿得到 `InstanceService`（`platform/src/admin/routes.ts` 的 `service?`），缺席时账号状态路由返回 503；契约生成器不传 `service`，所以新路由在缺席时也必须注册。`routes.ts` 创建一个 `pending` 集合，同时交给账号状态路由和实例操作路由做按用户的单飞。
  - 表：`platform_sessions`、`instances`、`creation_attempts`、`profile_packages` 都以 `user_id REFERENCES users(id)` 引用账号，没有任何 `ON DELETE`；`foreign_keys = ON`。`audit_events` 没有外键，列有 `actor_email`、`target_email`、`target`（用户标识）、`source_address`、`details`。`creation_attempts` 没有状态列：有行即未结清。
  - 现成的删除函数：`deleteUserSessions`（`platform/src/auth/`）、`deleteProfilePackages`（`platform/src/db/`，不自带事务）。实例行没有按用户删除的函数。
  - 禁用与启用：`platform/src/admin/account-status.ts`（事务内 `authorize` 复查操作者、`StatusRejection`、固定错误体、`pending`、`validatorCompiler` 交给处理函数自己返回 400、响应 schema 列出各状态码）。新路由照这个样式写。
  - 所有 `/_platform/api/` 的非 GET 请求由全局钩子要求 `Origin` 等于 `publicUrl` 且 `Content-Type: application/json`；`DELETE` 带 JSON 体同样受约束。管理员会话查询要求操作者 `status='active'`。
  - 邮箱规范化：`normalizeEmail`（去首尾空白、转小写、恰好一个 `@`、不超过 254 个码点）。审计写入拒绝超过 254 个码点的邮箱。
  - 实例状态：没有行即「未创建」；`isTerminalInstance` 的判据是 `(status 为 stopped 或 error) 且 container_id 为空`。
  - 审计页对不认识的事件名显示原值，不会整页失败；`account.deleted` 的中文名属于 #822。审计 HTTP 查询只有 `eventType`、`email`、时间和分页，没有按对象标识筛选。
- 模块与文件：
  - `platform/src/audit/`：`record.ts` 的事件表加 `'account.deleted': []`。新文件（如 `redact.ts`，带同名测试）导出两个函数并经 `index.ts` 导出：`redactEmail(email)` 返回脱敏形式；`redactAuditEmails(database, email)` 把 `actor_email` 等于该邮箱的行和 `target_email` 等于该邮箱的行各自改为脱敏形式（两条 `UPDATE`，各只改自己那一列，精确匹配），返回脱敏形式。后者不自带事务，`database.inTransaction` 为假时直接抛出，文档注释写明只能在账号删除的事务里调用，是审计不可修改的唯一例外。
  - `platform/src/admin/account-delete.ts`（新，带同名测试）：单一的删除实现和路由。实现是一个不依赖 HTTP 的函数（下称「删除函数」），输入为数据库、`InstanceService`、单飞集合 `pending`、目标用户标识、确认邮箱、操作者授权回调（返回当前仍是可用管理员的 `{id, email}`，不是则抛出，路由映射为 401 或 403；HTTP 实现按会话令牌复查，与 `account-status.ts` 的 `authorize` 相同；36.1 的部署命令传空，表示没有操作者）、来源地址（可空）和当前时间；成功返回被删的用户标识，拒绝时抛带封闭原因的错误。删除函数自己做单飞：第一步把用户标识加入 `pending`，已存在时以 `operation-in-progress` 拒绝，在 `finally` 里移除。路由只做 `userId` 与请求体校验、缺少 `InstanceService` 时的 503 和状态码映射。36.1 和 37.1 不得另写删除逻辑；36.1 的内部入口必须拿到同一个集合（届时把集合的创建上移到能同时交给两者的位置）。
  - `platform/src/admin/routes.ts`：注册新路由，传入同一个 `pending` 和 `service`。
  - `platform/src/admin/README.md`、`schemas/openapi.json`（只经 `pnpm contract:write`）、`smoke/`。
  - 不改 `platform/src/orchestrator/`。读 `creation_attempts` 和读、删 `instances` 行用 `admin/` 里的 SQL（`instance-actions.ts` 已有直接读 `instances` 的先例）；`orchestrator/index.ts` 已导出可用的读取函数时用它。
- 脱敏形式：邮箱在最后一个 `@` 处分成本地部分和域名（规范化的邮箱恰好一个 `@`）；结果为「本地部分的首个 Unicode 码点」加 `***` 加 `@` 加域名，本地部分只有一个码点时同样追加 `***`（`a@x.cn` 变成 `a***@x.cn`），按码点而不是 UTF-16 单元切分。例：`zhang.san@example.com` 变成 `z***@example.com`。脱敏形式再脱敏得到自身。
- 接口：`DELETE /_platform/api/admin/users/:userId`，`userId` 的格式与账号状态路由相同。
  - 请求体必须恰好是 `{"email": <字符串>}`：不是对象、缺 `email`、`email` 不是字符串、带其他字段、`normalizeEmail` 拒绝，都返回固定的 400，不读数据库中的目标。
  - 200：`{"id": "<被删的用户标识>"}`（任务行写 200；响应 schema `additionalProperties: false`）。
  - 401 未登录、403 员工：由 `/admin/*` 的现有钩子给出；事务内再复查操作者仍是可用的管理员（照 `account-status.ts` 的 `authorize`），不是则 401 或 403。
  - 404：目标用户标识不存在。
  - 400：规范化后的确认邮箱不等于该账号的邮箱（与请求体形状错误同一个固定 400 体）。
  - 409：前提不满足，响应体在固定的 `{statusCode, error, message}` 之外带必填的 `reason`，取值封闭，每个取值一条固定的英文 `message`。409 的响应 schema 是 `ERROR_SCHEMA` 的三个字段加必填的 `reason` 枚举，`additionalProperties: false`；不得复用 `ERROR_SCHEMA`，否则序列化会把 `reason` 丢掉：
    - `self`：目标是操作者自己。
    - `last-administrator`：目标是管理员角色，且没有另一个管理员角色的账号（按 `role='admin'` 计，不论是否可用；这是规格「最后一个管理员角色的账号」的字面口径，与禁用路由按「可用管理员」计不同，写进注释）。
    - `not-disabled`：目标仍可用。
    - `instance-active`：实例行存在且不满足 `status IN ('stopped','error') AND container_id IS NULL`（启动中、运行中、出错而仍有容器、已停止却仍有容器）。这个判据写在 `admin/` 的 SQL 里，注释指向 `platform/src/orchestrator/identity.ts` 的 `isTerminalInstance`：它没有经 `index.ts` 导出，而本任务不改关键路径，所以是有意的一行重复。34.1 只按 Docker 标签查容器、不看实例行，这项检查不多余。
    - `creation-attempt`：存在创建记录（删除函数自己查到，或 34.1 以此拒绝）。
    - `email-unredactable`：脱敏形式超过 254 个码点（只可能发生在本地部分不超过三个码点且域名不少于 250 个码点的邮箱上；审计写入会拒绝它，所以在任何删除之前拒绝。这样的账号目前删不掉，写进 README 的已知限制）。
    - `lifecycle-unsettled`、`owner-mismatch`、`container-present`、`network-endpoints`：34.1 的拒绝原因原样透出。
    - `operation-in-progress`：`pending` 里已有该用户（与启用、禁用、重启、重置互斥）。
  - 503：没有 `InstanceService`。500：其他失败（含 34.1 的非拒绝失败和事务失败），固定体，不带内部信息。413、415 照现有路由。
  - 检查顺序（都在第一个 Docker 请求之前）：`userId` 格式和请求体形状（400）→ 没有 `InstanceService`（503）→ 单飞 → 操作者复查（非空时，401 或 403）→ 目标存在（404）→ 确认邮箱（400）→ `self`（仅操作者非空时；操作者为空时跳过）→ `last-administrator` → `not-disabled` → `instance-active` → `creation-attempt` → `email-unredactable`。操作者复查必须在这里做一次：入口钩子在读请求体之前执行，读完请求体之后操作者可能已被降级或禁用，而下一步的资源移除不可恢复。先查 `self` 再查 `not-disabled`，管理员删除自己（仍可用）得到的是 `self`。
- 删除函数的步骤：
  1. 单飞，然后从「操作者复查」起的前提检查（一次事务内的读取，结果只用来尽早拒绝）。`userId` 格式和请求体形状的 400、没有 `InstanceService` 的 503 由路由在调用删除函数之前给出，不占单飞。
  2. `await service.removeUserResources(userId)`。`UserResourcesRefusedError` 映射为 409 和它的 `reason`；其他错误原样失败（路由给 500），不进入第 3 步。
  3. 一个 SQLite 事务（`.immediate()`，照 `account-status.ts`，避免先读后写的事务在并发写入时得到 `SQLITE_BUSY`）：
     - 重查：操作者授权回调（非空时）再调一次；目标仍存在、邮箱仍等于确认邮箱、仍为已禁用；`self`（仅操作者非空时）、`last-administrator`（总是检查）；实例行仍满足前提；仍没有创建记录。任一不满足则不提交，以对应的状态码或原因失败（已移除的资源不恢复，之后可以重试）。
     - 删除：`deleteUserSessions`、该用户的 `instances` 行、`deleteProfilePackages`、`users` 行（按这个顺序，外键要求账号行最后删）。创建记录不发 `DELETE`：重查已确认没有行，而这张表有行即未结清；万一有行，外键会让事务失败。
     - 审计：`redactAuditEmails(database, 账号邮箱)`；然后 `recordAuditEvent` 写 `account.deleted`，`actorEmail` 为操作者邮箱（操作者为空时不带），`targetEmail` 为脱敏形式，`target` 为用户标识，`sourceAddress` 照其他管理操作，细节为空对象。
     - 任何一步抛出则整个事务回滚。
  4. 删除函数在 `finally` 里把用户标识移出单飞集合。
- 时序说明（写进 README）：第 2 步成功到第 3 步提交之间，能阻止卷被重建的只有「账号已禁用」（启动拒绝非可用账号），而启用路由被同一个单飞集合挡住；第 3 步仍然重查。第 3 步失败时账号仍在、卷已不在，再次删除会跳过已不存在的资源并完成。
- 不做：页面和事件中文名（37.1、#822）；部署命令和它的内部入口（36.1，届时调用同一个删除函数，操作者为空）；按对象标识筛选审计；让 `email-unredactable` 的账号可删；改 `platform/src/orchestrator/`。
- 测试：
  - `platform/src/audit/`：`redactEmail` 的例子（多码点、单码点本地部分、首个码点是代理对的字符如 emoji 或扩展区汉字、脱敏形式再脱敏不变）；`redactAuditEmails` 只改等于该邮箱的两列，同一行的时间、事件、`target`、来源地址、细节和另一列不变，其他账号的行逐字段不变（含大小写不同或只是前缀相同的邮箱），行数不变；`account.deleted` 不带细节和带任意细节字段（含 `password`、嵌套对象）时都只保存 `{}`（规格「细节先投影再序列化」，与其他没有细节字段的事件相同）；把 `account.deleted` 加入 `record.test.ts` 的封闭事件清单（规格的二十九种事件）；`redactAuditEmails` 在事务之外调用时抛出。
  - `platform/src/admin/account-delete.test.ts`（照 `account-status.test.ts` 的样式，替身 `InstanceService`）：每个 409 原因各一例，且每例之后 `users`、`platform_sessions`、`instances`、`profile_packages`、`audit_events` 逐行相同、`removeUserResources` 没有被调用（34.1 透出的四个原因和 `creation-attempt` 的 34.1 来源除外：被调用一次，数据库不变）；`last-administrator` 和操作者为空的路径直接调删除函数（HTTP 上操作者自己就是另一个管理员角色的账号，这个原因不可达）：操作者为空、目标是已禁用的管理员、唯一的另一个管理员也已禁用时删除成功（证明按 `role='admin'` 计），没有另一个管理员角色的账号时以 `last-administrator` 拒绝；操作者复查在资源移除之前生效：授权回调抛出时 `removeUserResources` 没有被调用；请求体的每种 400；确认邮箱不符的 400；404；503；34.1 非拒绝失败得到 500 且数据库不变、之后重试成功；事务中途失败（例如让 `recordAuditEvent` 或某条删除抛出）时全部回滚、账号仍为已禁用、之后重试成功且 `removeUserResources` 第二次仍被调用；第 2 步期间账号被改回可用（替身在 `removeUserResources` 里改库）时第 3 步以 `not-disabled` 失败、什么都不提交；成功路径逐表断言行已删除、别的用户的行不变、审计恰好多一条 `account.deleted` 且字段正确、旧行的两个邮箱列已脱敏；`error` 且没有容器的实例（最近错误为 `profile-unrecognized`）可以删除；没有实例行的账号可以删除；带同步记录（含待完成记录）的账号可以删除。
  - 真实 TCP 集成测试 `platform/test/admin-account-delete.integration.test.ts`（照 `admin-account-status.integration.test.ts`）：401（未登录）、403（员工）、400、404、409（至少 `not-disabled` 和 `self`）、200；成功后账号列表不再有该员工、另一个员工的行和假 Docker 里的卷与网络不变、被删员工的卷和网络已删除（假 Docker 守护进程需要应答卷和网络的读取与删除时在测试夹具里补上，不为此改生产代码）；同一邮箱重新注册得到不同的用户标识（卷名由用户标识派生，新标识必然对应新卷，这是规格「全新的空卷」的结构性证明，不另跑 Docker 用例）；审计查询按原邮箱只返回新账号的记录（没有 `target` 为旧用户标识的行），不带邮箱筛选时旧用户标识的行仍在且邮箱为脱敏形式，`account.deleted` 的操作者为该管理员、细节为空对象；缺 `Origin` 的请求被现有钩子拒绝。
  - `smoke/`：新的 hurl 文件（或并入现有管理接口文件），未登录的 `DELETE` 返回 401（现有 smoke 只覆盖未登录路径）。
  - 契约：`pnpm contract:write` 后 `schemas/openapi.json` 含新路由的 200 和 409（带 `reason` 枚举）；加一条契约断言（照 22.1 的做法）核对枚举与实现的原因集合一致。
- 必须保持：账号状态路由、实例操作路由的行为和它们的单飞；审计写入的其他事件和 254 码点边界；审计查询；注册；`platform/src/orchestrator/` 不动。
- 文档：`platform/src/admin/README.md` 加这条路由（前提、顺序「先移除资源再提交事务」及原因、可重试、409 原因表、脱敏规则、已知限制、36.1 和 37.1 复用同一实现）。已知限制两条：`email-unredactable` 的账号删不掉；脱敏形式本身是可注册的地址（如 `z***@example.com`），按它筛选审计会把真实账号和被删账号的记录混在一起。
- 留给 36.1：两次并发的部署命令删除仅剩的两个管理员账号时，两者都能通过第 1 步，后提交的一方在第 3 步被 `last-administrator` 拒绝而它的卷已经移除；36.1 的 fixture 决定是限定同一时刻只执行一次删除，还是写进已知限制。
- 证据：`pnpm check` 退出 0；`pnpm contract:check`、`pnpm smoke`（实现方按 AGENTS.md 起本地服务后运行并停掉）退出 0；`pnpm lint:pr origin/main HEAD` 退出 0；新测试先红的输出；变异体结果（至少：去掉事务内重查、调换「先移除资源再提交」的顺序、脱敏 `UPDATE` 漏掉一列或改成前缀匹配、`last-administrator` 按可用管理员计、漏删一张表）。编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `pnpm lane:vps:post`。
- 改动行数：预计超过 400 行；契约行要求 35.1–35.2 同一 PR，`diff-limit-exempt` 由编排方按授权决定并在 PR 描述写明原因。
- 边界：`platform/src/audit/`、`platform/src/admin/`（`account-delete.ts`、`routes.ts`、README 及测试）、`platform/test/`（新集成测试及所需夹具）、`smoke/`、`schemas/openapi.json`。

Review focus (35.1–35.2): 任何拒绝都发生在第一个 Docker 删除之前且零变更；资源移除先于事务，事务内重查完整；删除顺序满足外键且没有漏表；脱敏只改等于该邮箱的两个列、不动其他字段和其他账号、不删任何审计行；`account.deleted` 的字段；操作者为空的路径可用；单飞与启用、重启、重置共用同一个集合；409 的原因集合封闭且与契约一致；错误体不带内部信息；没有第二份删除逻辑；`platform/src/orchestrator/` 没有改动。

## 36. 账号删除：部署命令（`platform/src/cli.ts`）

依赖：第 35 组。

- [ ] 36.1 `pnpm --silent cli admin delete <email>`：非交互，调用 35.1 的同一实现，前提不满足时非零退出并说明原因、不回显其他参数，操作者记为空；`--help` 列出 `admin create` 和 `admin delete`；更新 `platform/README.md` CLI 段；验证：`pnpm test:cli` 覆盖成功、各前提拒绝、帮助输出

Suggested fixture level: compact - 现有 CLI 的新子命令，逻辑全部复用第 35 组
Minimal mergeable slice: atomic - 一个子命令和它的用例

Fixture (36.1；#839): fixture level compact 按 expanded 写（新增一个不经会话的本机管理入口，执行不可恢复的删除）。

Risk packs: selected - 认证与入口（新入口没有会话，谁能到达它）；密钥处理（入口令牌的生成、存放、比较和不落日志）；破坏性操作（同 35.1 的实现，不另写删除逻辑）；跨进程一致性（CLI 进程不删除，只有服务进程删除）；命令行输出（非零退出、固定文字、不回显参数之外的内容）；HTTP 契约（新增一条路由，`schemas/openapi.json` 重新生成）；现有命令（`admin create`、`probe ragflow`、`busy`、`--help` 的行为不变）。not selected - 关键路径（不改 `platform/src/orchestrator/`）；页面；数据库结构。

- 事实（只读核对）：
  - 规格「部署命令删除账号」（`specs/account-auth/spec.md`）：`admin delete <email>` 非交互、不需要终端、不接受也不要求密码；与后台删除同一实现、前提和效果相同；`account.deleted` 的操作者为空；前提不满足、邮箱不存在或参数多余时非零退出并说明原因，不回显参数之外的内容，不改动任何账号、卷或审计；单独的 `--help` 同时列出 `admin create` 和 `admin delete`，不打开数据库。
  - 用户决定（2026-12-06，记在 34.1 的 fixture）：CLI 不在自己的进程里删除，而是经一个仅本机的内部入口请正在运行的平台服务执行，入口和它的认证由本任务设计；这样只有一个队列、一组标记。
  - 35.1 留下的：删除函数 `deleteAccount`（`platform/src/admin/account-delete.ts`）接受 `authorize: null` 表示没有操作者；它要的 `pending` 集合现在在 `adminRoutes` 内部创建（`platform/src/admin/routes.ts`），内部入口必须拿到同一个集合；`deleteAccount`、`DeletionRejection` 还没有从 `admin/index.ts` 导出；两次并发的部署命令删除仅剩的两个管理员时，后提交的一方会在卷已移除后被 `last-administrator` 拒绝，由本任务决定怎么处理。
  - 现有 CLI（`platform/src/cli.ts`）：`USAGE` 为 `Usage: admin create <email> | probe ragflow | busy`；33.1 和 32.1 用帮助输出里有没有单词 `busy` 判断平台是否支持该命令；退出码只有 0 和 1；错误文字都是固定句；`busy` 是唯一会去问运行中服务的命令（`/healthz`）。`platform/src/cli.test.ts` 现在把 `['admin','delete','user@example.com']` 当作被拒绝的用法。
  - 服务只监听 `PLATFORM_HOST:PLATFORM_PORT` 一个地址；Compose 里监听 `0.0.0.0` 并把端口发布到宿主机，所以「来自本机」不能只靠对端地址是不是回环地址来判断。部署里 CLI 以 `docker compose exec [-T] platform node platform/dist/cli.js …` 运行，与服务同一个容器、同一个用户（uid 1000）、同一份 `PLATFORM_DATA_DIR`（宿主机同路径的 bind mount）。
  - 一次资源移除的期限是 10 秒（`platform/src/orchestrator/user-resources.ts`）。
- 决定（编排方按用户 2026-12-22 的授权作出）：
  - 入口是主端口上的一条路由 `POST /_platform/local/account-delete`（在 `/_platform/api/` 之外，不经会话钩子和 Origin 守卫），同时要求两件事：连接来自本机，并且带着只有本机能读到的令牌。
    - 本机：`request.socket.remoteAddress` 与 `request.socket.localAddress` 都是非空字符串并且相同（IPv4 映射的 IPv6 地址先还原再比）；任何一个缺失（连接已断开、`inject()` 的模拟套接字）都视为非本机。从本机连自己的任何地址，两端地址相同；别的机器、别的容器（包括员工实例）、经发布端口或反向代理进来的连接，对端地址都不是服务自己的地址。不读任何转发头。
    - 令牌：服务启动时生成 32 字节随机数（十六进制），写入 `<PLATFORM_DATA_DIR>/admin.token`（0600，替换上次残留的文件），关闭时删除；请求用 `Authorization: Bearer <令牌>`，先校验长度和格式，再用常数时间比较。令牌只为这一个入口存在，每次启动都换。它挡住与平台同机的反向代理或其他本机用户（它们满足「本机」但读不到数据目录）。
    - 没有选「数据目录里的 unix 套接字」（第一轮审查的结论）：套接字路径有 104/108 字节的上限，`pnpm test:stack` 和 CI 的 `pnpm test:model` 的数据目录已经超限，会让平台起不来；Docker Desktop 的共享目录上能否 bind 套接字没有证据；还要另起一个监听器并自己处理残留文件和关闭时的在途请求。主端口上的路由没有这些问题，关闭时与现有删除接口走同一套「等响应写完再关数据库」。
    - 没有选「只按对端地址判断」：与平台同机的反向代理会被当成本机。没有选「只用令牌」：用户决定要求入口仅本机可用。
  - 邮箱到账号的查找在服务一侧做：CLI 不打开数据库。
  - 经这个入口的删除同一时刻只执行一个，第二个请求立即被拒绝（`operation-in-progress`），不排队。这样两次并发的部署命令不可能同时通过「最后一个管理员」的检查；后台接口与部署命令并发时不会出现这个问题（接口的操作者在提交的事务里被复查仍是可用的管理员，而可用账号不能被删除），README 写明这一点。不排队是为了让 CLI 的结果与实际执行一一对应（排队时客户端可能先超时而删除稍后才执行）。
  - 服务没有运行时命令失败、不做任何改动，不退回到自己进程内删除。
  - 输出用英文固定句，与 `admin create`、`probe ragflow` 一致；退出码只有 0 和 1。
- 服务一侧（`platform/src/admin/`，经 `index.ts` 导出；文件名由实现方定，不带版本后缀）：
  - 入口是 `admin/` 里的一个独立插件，经 `index.ts` 导出，由 `platform/src/app.ts` 在 `adminRoutes` 之外注册（`adminRoutes` 在自己的实例上装了会话钩子，放在里面的路由都会被要求会话）。`pending` 在 `buildApp` 里创建，经新选项交给 `adminRoutes`（替换 `platform/src/admin/routes.ts` 里的创建）和入口。`buildApp` 增加一个可选的令牌文件路径参数，`platform/src/main.ts` 传入 `adminTokenPath(config.dataDir)`；`admin/index.ts` 导出 `adminTokenPath(dataDir)`，`main.ts`、`cli.ts` 和测试都用它，不另写文件名。`index.ts` 新增的导出恰为：入口插件、`adminTokenPath`、十一个原因的固定消息表（或按原因取消息的函数）；`deleteAccount`、`DeletionRejection` 在模块内直接引用，不为此导出。
  - 路由总是注册（契约生成器构建应用时没有实例服务也没有令牌路径，按条件注册的路由进不了契约；现有删除路由也是总是注册、没有实例服务时回 503）。没有令牌路径时，所有请求按非本机回 404；没有实例服务时（本机且令牌正确）回 503。
  - 令牌文件：提供了路径时，在 `onReady` 钩子里生成并写入（不用 `onListen`，它的错误只被记录）：先删除残留文件（不存在不算错），再 `writeFile(path, token, { flag: 'wx', mode: 0o600 })`，之后 `chmod` 0600 以排除 umask 的影响；任何一步失败都让 `onReady` 失败，从而让启动失败。不照抄 `managed-config/write.ts` 的「临时文件加改名」（那是另一份逻辑，绑着别的权限和命名）。删除放在 `onClose`（此时在途响应已写完；文件已不存在不算错误）。只调 `inject()` 而没有提供路径的测试不产生文件。
  - 路由声明请求和响应 schema：请求体 `{"email": <字符串>}`，不接受其他键；200 `{id}`；响应 schema 声明 200、400、401、404、409（与后台删除接口相同的 `FAILURE` 形状，带封闭的 `reason`）、413、415、500、503；请求体的 400/413/415 复用 `emptyBodyPolicy` 的传输映射（同后台删除路由）。`schemas/openapi.json` 用 `pnpm contract:write` 重新生成。
  - 两项检查在该路由自己的 `onRequest` 钩子里执行，早于请求体解析（写在 handler 里时，415、413 和 JSON 解析的 400 会先于它们，非本机请求就能从响应里看出入口存在）：
    - 不是本机连接 → 与网关对未知 `/_platform/` 路径的回答完全相同的体 `{"statusCode":404,"error":"Not Found","message":"Not Found"}`（对外不承认这个入口存在），不比较令牌、不查库。
    - `Authorization` 头按 `rawHeaders` 计数必须恰好一个（照 `auth/request-guard.ts` 对 `Origin` 的写法；Node 对重复的 `authorization` 只保留第一个，从 `request.headers` 看不出重复）、格式为 `Bearer` 加 64 位十六进制、与令牌相等，否则 401。
  - handler 的顺序（同后台删除路由：`validatorCompiler` 不做校验，请求体由 handler 判定）：请求体不是恰好 `{"email": <字符串>}`，或邮箱用 `normalizeEmail` 规范化失败 → 400；没有实例服务 → 503；入口已有删除在执行 → 409 `operation-in-progress`；`SELECT id FROM users WHERE email = ?` 没有 → 404 `Account not found`（与后台删除接口的 404 体相同）；调 `deleteAccount`，`authorize: null`、`sourceAddress: null`，`pending` 是共用的那个集合 → `DeletionRejection` 原样映射为它的状态和原因，其他错误为 500 的固定体。入口不另写任何前提检查或删除步骤。
  - 日志：令牌只出现在 `Authorization` 头里（现有脱敏已覆盖），不写入日志、错误或响应；不记录请求体和邮箱。
- CLI（`platform/src/cli.ts`，新分支拆成独立函数，形态同 `runBusy`）：
  - `admin delete <email>`：恰好三个参数，否则输出 `USAGE` 并以 1 退出；邮箱规范化失败输出 `Invalid email`；这两项都先于读配置。不需要终端，不读标准输入，不注册信号处理，不打开数据库。
  - 读配置 → 读令牌文件（不存在时按「服务没有运行」处理）→ 向 `http://<本机地址>:<PLATFORM_PORT>/_platform/local/account-delete` 发请求，期限 30 秒（大于 10 秒的移除期限加事务）。本机地址的换算与 `busy` 相同（`0.0.0.0` → `127.0.0.1`，`::` → `[::1]`，IPv6 加方括号）：把 `platform/src/busy.ts` 里的 `healthHost` 直接导出给 `cli.ts` 用，不另建文件、不写第二份。发送函数可注入（同 `runBusy` 的 `send`），用 `fetch` 即可。
  - 结果与文字（stdout 只在成功时写一行，其余写 stderr 一行，退出 1）：
    - 200 且体为 `{id}`：`Account deleted`，退出 0。
    - 令牌文件不存在、连接被拒绝：`Platform service is not running; nothing was deleted`。
    - 401（残留的旧令牌，或服务用的是另一个数据目录）、令牌文件存在但读不了或内容不是 64 位十六进制：`Platform service did not accept the request; nothing was deleted`。这些情况请求都没有到达删除逻辑。
    - 404 且响应体恰为 `{"statusCode":404,"error":"Not Found","message":"Account not found"}`：`Account not found`。其他 404（例如降级到没有这条路由的旧版平台而数据目录里留着旧令牌）按「结果未知」那句处理。
    - 409：该原因的固定英文句，取自 `admin` 模块导出的同一张表；响应里的原因不是表的自有键时按下一条处理。
    - 400、500、503、其他状态、响应不是预期形状、超时或连接中途断开：`Account deletion failed; check the account before retrying`（结果未知，不得说成没有删除）。
    - 任何输出都不含邮箱、其他参数、令牌或响应里的任意文字。
  - `USAGE` 改为 `Usage: admin create <email> | admin delete <email> | probe ragflow | busy`（保留单词 `busy`）。`--help` 仍然不读配置、不打开数据库、不读令牌、不发请求。
- 测试：
  - 单元（`platform/src/cli.test.ts` 和入口的同名测试文件）：
    - `cli.test.ts` 里三处精确匹配 `USAGE` 的断言改成新文字；`['admin','delete','user@example.com']` 从被拒绝的用法里移走，另把 `['admin','delete']` 和 `['admin','delete','a@b.c','x']` 加进被拒绝的列表；`platform/test/cli.integration.test.ts` 和 `platform/test/platform-image.docker.test.ts` 里 `toContain('admin create')` 的断言保持不动。
    - CLI：多余参数、缺参数、非法邮箱在读配置之前被拒绝且不读令牌、不发请求；各结果的文字和退出码（表驱动，含十一个原因、未知原因、原型键、畸形响应、两种 404、503、超时、连接被拒、令牌文件不存在、读不了或格式不对、401）；请求的地址、方法、头和体；输出不含邮箱、令牌和哨兵字符串；`--help` 的精确文字。
    - 入口：本机判断提成纯函数直接测（两端相同、不同、任何一个为 `undefined` 或空串、IPv4 映射地址的还原）；`inject()`（模拟套接字没有本机地址）得到与未知 `/_platform/` 路径完全相同的 404，带坏的请求体或错误的 content-type 时也是这个 404；成功路径和令牌用例用真实的 `app.listen({ host: '127.0.0.1', port: 0 })`（不用 `127.0.0.2` 之类的地址造「两端不同」的连接，macOS 默认没有）；令牌缺失、重复的头、长度不同、内容不同都是 401 且账号不变；处理顺序里的每一步；并发第二个请求被拒；多余键和非 JSON；令牌文件的权限是 0600、内容每次启动不同、关闭后不存在、残留文件被替换、写失败让就绪失败；日志里没有令牌和邮箱；没有提供路径时一律 404，没有实例服务时 503。测试里的令牌在运行时生成或用 `'a'.repeat(64)`，不写 64 位十六进制字面量（gitleaks）。
  - `pnpm test:cli`（`platform/test/cli.integration.test.ts`，真实 SQLite，进程内的真实应用监听回环端口并带假 Engine，CLI 是真实子进程；子进程必须异步启动（照 `busy-cli-fixture.ts` 用 `execFile`），不能用 `spawnSync`，否则进程内的应用没有事件循环可用）：
    - 成功：已禁用、实例已停止、标准输入不是终端，退出 0；账号行、实例行不存在，假 Engine 里两个卷和网络已删除，审计多一条操作者和来源地址为空的 `account.deleted`，对象邮箱为脱敏形式。
    - 拒绝：仍可用的账号、实例仍在运行、不存在的邮箱、多余参数，退出 1，stderr 是对应的固定句，账号、卷、网络和审计逐项不变。
    - 服务没有运行（没有令牌文件；以及有残留令牌文件但端口没有服务）：退出 1、固定句、数据库文件字节不变。
    - 经 `pnpm --silent cli` 包装同样成立；`--help` 列出两个子命令和 `busy`，数据目录里没有新文件。
    - 与后台接口并发（确定的写法）：用 `accountStatusFixture` 的 `holdEngine` 卡住后台接口的卷删除，期间 CLI 对同一账号得到 `Account operation in progress`，放行后后台接口 200。
  - 部署车道（`platform/test/deployment.docker.test.ts`，由编排方在 giap-vps 上跑；复用 `registerDeploymentEmployee`、`disableEmployee` 和该文件里已有的在容器内执行命令、读库的写法）：在真实 Compose 部署里以 `exec -T platform node platform/dist/cli.js admin delete <email>` 删除一个已禁用的员工，退出 0，之后管理员列表里没有它、审计有一条操作者为空的 `account.deleted`；对一个可用账号执行则退出 1 且账号仍在；从宿主机经发布端口直接请求这个入口（带一个任意令牌）得到的状态和响应体与请求一个未知 `/_platform/` 路径时完全相同。这条用例证明本机判断在 Compose 的端口发布下成立；该员工从没启动过实例，所以它不证明真实的卷删除（那是 34.1 的 Docker 用例）。
  - 镜像用例 `platform/test/platform-image.docker.test.ts` 对帮助输出的断言保持成立。
- 必须保持：`admin create`、`probe ragflow`、`busy` 的行为、文字和退出码；后台删除接口的行为；关闭顺序里现有的约束（先断开网关连接，SQLite 最后关闭）；`platform/src/orchestrator/` 不改；网关把 `/_platform/` 留给平台的规则不变（实现方核对新路径不会被转发给员工实例，也不被 `installSessionHeal` 之类的全局钩子改变结果，并在报告里写明）。
- 文档：`platform/README.md` 的「Administrator deployment command」和「Evidence required: Administrator CLI」；`platform/src/admin/README.md`（入口的两项检查、同一实现、同一时刻一个删除、与后台接口并发的说明、令牌文件）；`deploy/README.md` 和 `docs/DEPLOY.md` 在 `admin create` 的命令旁补上 `admin delete` 的 `exec -T` 命令，并说明它要求平台服务正在运行、数据目录里会有 `admin.token`（不要复制或提交它）。`.env.example` 不变（没有新变量）。
- 证据：`pnpm check` 退出 0；`pnpm test:cli` 退出 0；`pnpm smoke` 退出 0（新增一个 hurl 用例：从本机、不带令牌请求入口得到 401）；`pnpm contract:check` 退出 0（契约已重新生成）；`pnpm lint:pr origin/main HEAD` 退出 0；先红；变异体（至少：去掉本机判断、去掉令牌比较、令牌比较只比前缀、入口不查并发、CLI 在服务没有运行时退回自己删除或报成功、`authorize` 传了一个操作者、入口不用共用的 `pending`、令牌文件权限不是 0600、未知原因的文字被原样输出、多余参数被接受、结果未知时说成没有删除）。编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `pnpm lane:vps:post`。
- 不做：容量脚本（38.1）；页面；新的环境变量；排队；unix 套接字或第二个监听器；`busy` 改走这个入口。
- 改动行数：超过 400 行时 `diff-limit-exempt` 由编排方按授权决定并在 PR 描述写明原因。

Review focus (36.1): 入口的两项检查（本机连接、令牌）都不可绕过且先于任何账号查询，不读转发头；令牌不落日志、每次启动更换、文件 0600、比较为常数时间；CLI 进程从不打开数据库、从不自己删除；服务没有运行、超时、畸形响应三种情况的文字不虚报；入口复用 `deleteAccount` 和同一个 `pending`，没有第二份前提或删除逻辑；同一时刻一个删除；操作者和来源地址为空；输出不含邮箱、令牌和响应里的任意文字；现有命令和帮助判断（单词 `busy`）不变；`healthHost` 只有一份；部署用例真实经过 `docker exec`，并证明发布端口进来的请求被当作非本机。

## 37. 账号删除：账号页（`platform/web/`）

依赖：第 35 组。

- [ ] 37.1 账号页对已禁用账号显示删除操作，确认框要求输入该账号邮箱才能提交，说明会删除文件和 Session、不可恢复；DOM 单元测试；`pnpm test:ui` 场景：输入不符时不能提交、取消不提交、真实删除后列表不再出现、零控制台错误和截图；验证：`pnpm test`、`pnpm test:ui` 通过

Suggested fixture level: compact - 沿用账号页的破坏性操作约定
Minimal mergeable slice: atomic - 控件与其浏览器场景同一 PR

Fixture (24.1 余下部分与 37.1；#822、#854、#840、#1002): fixture level compact 的三个页面任务合成一个 PR 后按 expanded 写（页面第一次发出不可恢复的删除请求）。

Risk packs: selected - 破坏性操作的界面约定（确认、输入邮箱、取消不提交、提交中不可重复、成功后重读、失败不虚报）；浏览器证据（真实构建的页面、真实后端、零控制台错误、截图）；封闭值显示（未知值不当成已知值显示）；现有页面行为（禁用、启用、重置密码、审计筛选和分页不变）；布局（#1002）。not selected - 后端（不改 `platform/src/`；删除接口、审计投影和实例列表已由 #838、#818、#819 交付）；关键路径；数据库；部署命令（36.1）。

- 交付方式：#822、#854、#840 和 #1002 在同一个 PR 里交付（编排方按用户 2026-12-22 的授权决定，原因写在四个 issue 和 PR 描述）：都只改 `platform/web/` 和浏览器场景，各自单独交付都要一次 giap-vps 车道。实现分两步提交在同一分支：先审计页和实例页（#822、#854、#1002），再账号页（#840）。
- 事实（只读核对）：
  - #1000 已交付：实例页接受 `profile-unrecognized` 并显示提示；审计页的失败码名称、预装包同步细节、`instance.profile-synced` 和 `instance.agent-default-cleared` 的事件名。`{agent}` 的行目前显示「—」，`audit-page.test.tsx` 有一条断言锁着这个现状。
  - 审计接口对 `instance.agent-default-cleared` 返回 `{"agent": <kebab-case 标识>}`，历史标识照常返回；`account.deleted` 的细节为 `{}`，对象邮箱是存储的脱敏形式。
  - 浏览器代码不能引入后端和 `plugins/`（dependency-cruiser）；审计页的浏览器场景断言页面只发列表读取这一种请求。
  - 办公 Agent 的标识和中文名在 `plugins/office-agents/agents.json`：`office-general` 综合办公、`office-writer` 公文与材料写作、`office-proofreader` 材料校对、`office-minutes` 会议纪要、`office-report` 工作总结与报告、`office-event` 会务与活动方案、`office-data` 表格与数据分析、`office-slides` 演示文稿、`office-files` 文件整理、`office-knowledge` 制度与知识检索。
  - 账号页是 `platform/web/src/admin-page.tsx`：操作为禁用、启用、重置密码，确认框内联，成功判定是「状态码等于 204」，失败文案只看状态码、不读响应体。`AdminPage` 函数离 200 行上限不远。
  - 删除接口（`platform/src/admin/account-delete.ts`）：`DELETE /_platform/api/admin/users/:userId`，体 `{"email": …}`；200 `{id}`；400、401、403、404；409 带封闭的 `reason`（十一个取值）；503；500。
  - 浏览器场景要得到真实的 200，后端必须有实例服务和假 Engine：`startupUnixOwnerFixture` 加 `canonicalInstanceService` 和 `dockerSocketPath`（`platform/test/admin-instances.ui.test.ts` 的做法）；不带时删除返回 503。新的请求地址要登记进观察器的端点列表，否则被算作意外请求。
  - 审计行用 `recordAuditEvent` 写入，写入时校验：`agent` 必须是清单里可停用的标识，`package` 必须在当前插件目录里；`redactEmail` 从 `platform/src/audit/index.ts` 导出。
  - #1002：1280 px 下审计表比容器宽，最后一列「细节」被推出可视区；断言文字照样通过。
- 审计页（`platform/web/src/audit-page.tsx`）：
  - 事件名表加 `'account.deleted': '删除账号'`，事件筛选随之多一项。被删账号的邮箱按接口返回的脱敏形式原样显示（已是如此，补测试）。
  - `instance.agent-default-cleared` 的细节显示被清除的 Agent 的中文名：中文名表放在新文件 `platform/web/src/agent-names.ts`（纯数据，不引入 React 或 DOM，导出 `AGENT_NAMES: Record<string, string>`，含清单全部十项，`office-general` 也在内），旁边配 `agent-names.test.ts`。审计页用现有的 `presentation(AGENT_NAMES, agent)` 显示：它按自有键判断，查不到时显示标识本身（镜像升级后已不在清单里的历史标识）。`agent-names.test.ts` 断言 `AGENT_NAMES` 恰有十项、`office-slides` 为「演示文稿」，且原型键不是它的自有键。`agent` 不是字符串时按现有的封闭值校验规则处理（整页失败，与 `reason`、`code` 的畸形值相同）。细节的优先顺序在现有顺序之后加上 Agent：原因 → 失败码 → 同步 → Agent → 「—」。
  - 中文名表与 `agents.json` 的一致性由 `platform/test/agent-names.integration.test.ts` 核对：导入 `../web/src/agent-names.ts`，用 `readFile` 读 `plugins/office-agents/agents.json`，断言 `{id: name}` 与 `AGENT_NAMES` 完全相等（双向，不多不少）。表不能放在 `audit-page.tsx` 里：根 `tsconfig.json` 没有 `jsx` 和 DOM lib 而包含 `platform/test`，测试导入 `.tsx` 会让类型检查失败；`platform/web/src` 下的测试又不能读 `plugins/`。
  - #1002：给审计表一个专属类名，只对它生效的规则让数据单元格允许在任意位置折行（`overflow-wrap: anywhere`），时间单元格和表头不再强制不换行，使 1280 px 下表格不超出容器（长的对象标识和 IPv6 来源地址也要能折行）；不改共用的 `.admin table` 规则，其他四个页面的样式不变。
- 实例页：页面代码不改，只加浏览器场景。
- 账号页（`platform/web/src/admin-page.tsx`）：
  - 只有 `status` 为已禁用的行显示「删除」；可用账号不显示。
  - 确认框：标题和说明写明会删除该员工的文件和 Session、不可恢复；一个邮箱输入框，打开时焦点在它上面（`autoFocus`，与重置密码的密码框相同；否则焦点留在对话框外，Escape 到不了对话框）；输入去首尾空白并转小写后等于该账号邮箱时才能提交，否则提交按钮不可用；`confirm` 在发请求前自己再判一次是否相符，不只靠按钮禁用（回车和直接派发的 submit 都不发请求）；取消、Escape 都不发请求。邮箱输入在取消、Escape、切换操作、权限被拒和提交结束时清空，与密码输入的清空时机一致。
  - 提交：`DELETE` 该地址，体为 `{"email": <输入框内容去首尾空白后的值>}`，由服务端规范化后核对（不发页面里存着的账号邮箱：那样服务端的核对永远成立，design 决定 21 要求两边都核对）；沿用现有的提交栅栏（提交中不可重复、不可交叉其他操作）和「先读完响应体再结算」；无论成败都重读列表。
  - 结果：200 为成功（现有三个操作仍以 204 为成功，判定按操作区分，不能把 200 当成其他操作的成功，也不能把 204 当成删除成功）；401、403 走现有的权限处理；409 读响应体的 `reason`：响应体只经现有的那一次 `arrayBuffer()` 读完，再用 `TextDecoder` 和 `JSON.parse`（放在 try 里）取 `reason`，只有它是字符串并且是页面内中文原因表的自有键时才显示对应文字，其余情况（不是 JSON、形状不符、`constructor` 或 `__proto__` 之类的原型键）显示通用失败文案；400 显示「输入的邮箱与该账号不一致」；404 显示账号已不存在（重读后该行消失）；503 和其他状态显示通用失败文案。成功不另加提示，以重读后的列表为准（与现有三个操作一致）；失败不自动重试；响应体读失败时不算成功，显示通用失败文案并重读。
  - 十一个原因的中文（实现方可微调措辞，但每个原因一条、不含内部术语）：`self` 不能删除自己；`last-administrator` 不能删除最后一个管理员；`not-disabled` 账号已被重新启用，请先禁用；`instance-active` 实例仍在运行或仍保留容器，请等实例停止后重试；`creation-attempt` 实例创建尚未结束，请稍后重试；`email-unredactable` 该邮箱过长，暂不支持删除；`lifecycle-unsettled` 实例操作进行中，请稍后重试；`owner-mismatch` 员工卷或网络的归属异常，请联系维护者；`container-present` 员工容器仍然存在，请稍后重试；`network-endpoints` 员工网络仍在使用；`operation-in-progress` 该账号有操作正在进行，请稍后重试。
  - `AdminPage`、`confirm` 和确认框不得超过函数行数和复杂度上限（`confirm` 现在已接近复杂度上限）：请求的方法、地址和体，按操作判定成功，解析 409 原因，以及删除的确认内容，抽成模块级函数或同文件内的独立组件。
- DOM 单元测试：
  - `audit-page.test.tsx`：`account.deleted` 的事件名和筛选项；脱敏邮箱原样显示；`{agent}` 显示中文名（把锁着「—」的那条断言改为新期望）；不在表里的标识显示标识本身；原型键（如 `toString`、`__proto__`）不被当成表里的标识；`agent` 不是字符串时整页失败；与其他细节同时出现时的优先顺序。
  - `admin-page.test.tsx`：删除只对已禁用行出现；打开后焦点在邮箱输入框；输入不符时提交按钮不可用，直接派发 submit 也没有请求；大小写和首尾空白不同的输入可以提交；取消和 Escape 不发请求；提交的方法、地址，请求体等于输入值去首尾空白；200 成功后重读；每个 `reason` 的文字（表驱动）；未知 `reason`、`reason` 为 `constructor` 或 `__proto__`、响应体畸形、400、404、503、500 的文字且都重读；删除的 200 和 409 响应体读失败时不算成功、显示通用文案并重读；删除返回 204 不算成功、禁用返回 200 不算成功；提交中不可重复提交、不可交叉其他操作；现有的禁用、启用、重置密码用例不变。
- 浏览器场景（`platform/test/*.ui.test.ts`，真实构建的页面和真实后端，都截图；除下面写明的那一条 409 之外都断言零控制台错误）：
  - 实例页（#822）：种入一行 `error` 且最近错误为 `PROFILE_UNRECOGNIZED_ERROR`（`platform/src/orchestrator/index.ts` 导出，不手写全文）的实例（照 `admin-instance-states.ui.test.ts` 种 `profile-incompatible` 行的做法），「重置配置」旁显示新提示且全页只出现一次；`stopped` 行带同样的错误文本时不显示提示。
  - 审计页 `account.deleted`（#822）：种入一条 `account.deleted`（对象邮箱为 `redactEmail` 的结果），该行事件名为「删除账号」、细节为「—」、对象邮箱为脱敏形式；事件筛选里选「删除账号」只剩这一行。
  - 审计页三行同页（#854，规格「新事件的细节显示」）：`instance.profile-synced` `{"package":"office-agents","outcome":"replaced"}`、`instance.agent-default-cleared` `{"agent":"office-slides"}`、`account.deleted` 各一条，细节分别为「office-agents 已替换」「演示文稿」「—」，`account.deleted` 的对象邮箱为脱敏形式。
  - 审计表布局（#1002）：1280×800 下，审计页 `.admin-table` 容器（带 `overflow-x: auto` 的那一层；`<table>` 自己不滚动，对它断言是空的）的 `scrollWidth <= clientWidth`，且最后一个 `td` 的右边界不超过该容器的右边界；在 `admin-audit-entry`、`admin-audit-profile-details` 和新的三行场景截图之前各断言一次，其中一个场景种入一条 IPv6 来源地址的记录。390 px 下仍允许容器内横向滚动，不加此断言。现有的 `expectViewportLayout` 只检查整页，抓不到这个问题。
  - 账号页删除（#840，规格「删除需要输入邮箱」）：一个已禁用的员工，后端带实例服务和假 Engine，预置该员工一行 `stopped`、`container_id` 为空的实例记录以及两个卷和网络（照 `admin-account-delete.integration.test.ts` 的做法写到假 Engine）；可用账号的行没有「删除」；输入不符时提交按钮不可用，在输入框按回车没有 `DELETE` 请求；相符前按 Escape 对话框关闭、没有请求；取消后没有请求；输入不符和取消之后，假 Engine 的卷和网络、账号行和审计快照都不变；输入正确邮箱并确认后请求返回 200，列表重读且不再有该账号，假 Engine 里该员工的卷和网络已删除，数据库里账号行和实例行都不存在，审计多一条 `account.deleted` 且操作者为该管理员。再加一个 409 的场景：确认框打开后用 SQL 把目标改回 `active`，提交得到 `not-disabled` 的中文文字，列表重读后该行显示为可用且没有「删除」；这个场景把该 `DELETE` 地址的 409 作为唯一允许的拒绝交给 `expectHealthy`（浏览器对 409 一定会记一条资源加载错误），除此之外零控制台错误。
- 必须保持：账号页现有三个操作的行为和文案；审计页的筛选、分页、只读（不发任何变更请求）；实例页不改；其他页面的样式；`platform/src/` 不改。
- 文档：`platform/web/README.md` 的账号页段落和「Evidence required: Platform UI」补上删除操作、新的审计细节和审计表布局断言。
- 证据：`pnpm check` 退出 0；`pnpm test:ui` 退出 0（环境里没有 Chromium 时先 `pnpm test:ui:install`；列出新增场景和截图文件名）；`pnpm lint:pr origin/main HEAD` 退出 0；DOM 测试先红；变异体（至少：删除按钮对可用账号也显示、输入不符时仍可提交、把 204 当成删除成功、未知 `reason` 显示成某个已知文字、Agent 表或原因表用 `in` 而不是自有键、请求体改发页面里存着的账号邮箱、审计表布局改动去掉后布局断言失败）。编排方在经审查的最终 SHA 上跑 `pnpm lane:vps` 并 `pnpm lane:vps:post`。
- 改动行数：预计超过 400 行，`diff-limit-exempt` 由编排方按授权决定并在 PR 描述写明原因。
- 边界：`platform/web/`（`audit-page.tsx`、`admin-page.tsx`、`agent-names.ts`、样式、测试、README）、`platform/test/` 的浏览器场景及其夹具、`platform/test/agent-names.integration.test.ts`。

Review focus (24.1 余下部分与 37.1): 删除只在邮箱相符时可提交，取消和输入不符时零请求；成功与失败的判定按操作区分，失败不虚报成功；409 的原因表封闭、未知值不冒充已知值；提交栅栏覆盖删除；Agent 中文名表用自有键、有后备、与 `agents.json` 有机器核对；审计页仍然只读；审计表布局改动不波及其他页面；浏览器场景用真实后端完成一次真实删除并核对卷、网络、账号行和审计；现有用例没有被削弱。

## 38. 容量脚本与报告模板（`scripts/`、`docs/`）

依赖：第 28、29、36 组（38.5 经第 29 组的 `pnpm lane:vps:offline` 运行）。

- [ ] 38.1 `scripts/capacity.mjs`（只用 Node 内置模块）和根脚本 `capacity` 的逐级加压：管理员邮箱和密码只从终端交互读取、不回显，登录一次、会话只在内存；注册前写入本次唯一邮箱、创建意图和原始运行上限，公开接口注册后立即写入服务端用户标识，再启动实例；只清理能证明归属的账号，归属不明则保留并报告；经网关建立真实 DOCX 协作会话，以 Document Server 确认的同时在线数计量；指标采集与汇总；结束、中断信号或 `pnpm capacity cleanup <记录文件>` 时按记录禁用并经平台容器内的 `admin delete` 删除这些账号、恢复改过的运行上限；单元测试覆盖参数校验、指标汇总和清理只选记录里的用户；`scripts/README.md` 写入命令（用户决定 2026-11-29：不写入 `AGENTS.md`）；验证：`pnpm test`、`pnpm lint:agents` 通过
- [ ] 38.2 单实例崩溃演练：对一个合成员工的实例容器发 `kill`，分别记录容器与平台状态、其他实例继续服务、管理员显式重启该员工实例后文件和 Session 恢复；单元测试覆盖记录格式；验证：`pnpm test`
- [ ] 38.3 准入与资源耗尽演练：调整运行上限后加压，记录准入拒绝与「当前使用人数已满」提示，结束恢复原值；共享主机模式只把上限设为当前合成实例数；验证：`pnpm test`
- [ ] 38.4 `docs/CAPACITY_REPORT.md` 报告模板：每项指标的取数方法、生效的上限（默认 60 个实例、每实例 2 核 4G）与建议上限栏、目标机上用 `docker run` 平台镜像运行的命令、shell 沙箱检查（design 决定 19）；验证：模板每个字段都对应脚本输出字段
- [ ] 38.5 giap-vps 小规模运行：1、2、3 人三级加压、单实例崩溃演练、准入上限演练，至少一次经 `docker run` 平台镜像运行脚本；车道步骤先以 pty 驱动 `admin create` 建一个自有管理员（与现有部署用例相同的做法），再以 pty 把它的凭据输入容量脚本；把输出作为样例填入模板；验证：受信父会话经 `pnpm lane:vps:offline` 运行，证据显示本次记录里的账号、卷、网络都已删除、运行上限已恢复

Suggested fixture level: expanded - 驱动真实部署、调用 Docker API、修改运行参数并删除账号
Minimal mergeable slice: 38.1 单独合入（加压和清理，未在共享主机上运行）；38.2–38.4 各自独立，38.5 最后

Fixture (38.1, #841): expanded，采用建议级别。以 `capacity-measurement` 和决定 18、21 为准。维护者于 2026-12-25 同意两阶段登记及真实 ONLYOFFICE 协作会话计数，保持公开注册接口和离线包组成不变。此任务不在共享主机运行容量脚本。

Governing invariant (38.1): 在本地受信的同一部署上，先持久化意图和原值，后做变更。只允许清理本次有确切登记、且仍能核对身份的合成员工。报告中的计数必须来自真实完成、实际就绪或同一时间仍在线的观测。

Risk packs and required evidence (38.1): 以下各项选用。测试通过公开入口或受控系统边界构造输入，不向共享服务发送流量。

入口边界：以下 `pnpm capacity` 是命令简称。仓库使用说明和真实调用均写成 `pnpm --silent capacity`，包括 cleanup。普通 pnpm 可能在脚本校验前打印参数。用无敏感信息的哨兵验证错误参数不会出现在安全入口的标准输出或错误输出。密码永远不作为参数传入。

删除前复核：管理员禁用并确认停止后，在每次调用 `admin delete` 前重新查询本次登记的 ID，核对邮箱、员工角色和禁用状态。测试在禁用后同一邮箱换成新 ID、身份不可核对及角色变更时不调用删除，保留并报告，不能把后来注册的账号当作原用户。维护期间不得并发更换账号或运行参数。

1. Public CLI / Auth / Config。仓库使用 `pnpm capacity --levels 1,2,3 --record <记录文件>` 和 `pnpm capacity cleanup <记录文件>`，离线环境用平台镜像中的 Node 执行同一个文件。严格校验正整数递增级别、参数、重复项、路径及终端；未知项包括密码参数一律拒绝，不打印被拒值。不从参数、文件或环境拿管理员凭据，终端输入邮箱和密码均隐藏，成功和异常均恢复终端。每次运行管理员只登录一次，核实管理员角色。平台地址以本机受信部署为准，不将登录凭据发送到记录文件指定的任意地址，不跟随重定向。无终端、认证失败、非管理员不得创建员工或修改配置。测试登录次数、输入保密和错误输出。
2. File IO / Schema / Concurrency。记录文件独占创建、仅属主可读写，拒绝链接、覆盖、非法或跨部署记录。采用耐久写入和可恢复的中间状态。任何注册前保存本次唯一随机邮箱及创建意图、原始运行上限；公开注册成功立即补写返回的用户 ID，确认落盘后才允许启动该员工。任何上限变更之前先记录原值和本次设置值。记录和输出均不保存凭据、会话、令牌、文档密钥或对话内容。测试冲突、注册失败、落盘失败、进程死在两次写入之间、多个账号并发和补清理。
3. Resource limits / Ordering。每一级 N 为该级目标总人数。每名员工公开注册和登录、并发启动，计时至真正就绪；处理 `full`、失败、超时和部分成功。各自经网关创建 Session，投递一轮真实模型任务，完成事件与非空的小文件预期字节均通过才计成功。用实际请求重叠计算任务并发及完成数。每人经网关取得工作区真实 DOCX 的编辑配置并建立协作会话，保持至共同采样点，只统计 Document Server 明确确认的在线编辑者。不得用配置请求、连接建立、文件数或浏览器界面替代。测试错误字节、失败回合、断开、无在线确认以及并发成功和超额准入。
4. Schema / Resource limits。逐级输出结构化结果，包括目标人数、同时运行数、就绪耗时最小值/中位数/最大值（毫秒）、任务并发与完成数、同时在线文档会话数、宿主 CPU 使用率、内存及磁盘用量和容量（字节）、首次满员级别、生效的并发与每实例 CPU/内存上限。给出完全通过的实测级别所支持的建议上限，不外推，证据不足时说明。测试空样本、奇偶中位数、满员、资源采集失败和不完整结果。平台镜像运行时使用只读宿主 proc、Docker socket 和持久的记录目录；文档明确磁盘取样文件系统和运行前提。
5. Error handling / rollback / Auth。正常、失败、SIGINT/SIGTERM 与显式补清理均等待在途操作，关闭会话、按精确 ID 和邮箱核对当前员工身份，禁用并确认实例已停，再经 Docker API 在本机平台容器执行 `admin delete <email>`，核实账号及自有卷、网络消失。未完成登记、重注册、角色变化、同前缀的他人账号不得据邮箱匹配删除。无法确认则保留并报告，继续处理其余记录。限额只恢复本次修改过的字段，不覆盖后续不同修改或其他参数。清理可重试，失败退出非零、保留记录；中断也输出已完成级别及未完成标志。禁止按名字前缀批量清理。测试以上分支及删除命令异常、账号已删除、清理中断、限额恢复。
6. Release / Documentation / Legacy compatibility。只用 Node 内置模块，单文件随 `scripts/offline-pack.mjs` 分发（38.2 起从目标提交合成），打包目录树、模式和字节断言同步。沿用安装和升级对 `scripts/capacity.mjs` 的处理；入口及运行说明写入根 `package.json`、`scripts/README.md`。单测纳入 `pnpm test`，只增测试发现项，不削弱已有检查。核对 `pnpm lint:agents`、相关集成、`pnpm check`、`pnpm lint:pr origin/main HEAD`、OpenSpec 严格校验和受信 Docker 证据。

Sibling surfaces and non-goals (38.1): 审查公开注册、员工和管理员入口、账号删除 CLI、运行配置、网关、DSH Session、ONLYOFFICE 代理和离线分发。保持平台 API、DSH、镜像和权限不变。故障演练、报告和真实主机加压分别归 #842–#845。本任务只验证脚本逻辑、边界契约和交付，不能据此宣称测出了主机容量。

Fixture (38.2, #842): expanded，采用建议级别。维护者确认管理员单实例重启、容量源码拆分与打包时合成，见决定 16、18。既有 38.1 的凭据、归属、采样、限额和恢复契约继续有效。

Governing invariant (38.2): 故障注入只针对本次已登记且仍能证明身份的一个实例，恢复证据绑定同一员工、同一文件和同一回合。打包与仓库使用同一份逻辑，目标机只需原镜像和单文件。

Risk packs and evidence (38.2)，以下选用：

1. CLI / Schema / Compatibility。显式入口 `pnpm --silent capacity --levels 3 --record <文件> --crash`，只允许一个级别、人数为 3 的单次演练，不与临时限额或 cleanup 组合。普通测量及补清理不触发故障。测试非法参数、重复参数、普通命令无故障、完整和部分报告。报告须区分 Docker 退出、实际平台状态、两名同伴各自的请求结果、显式重启、就绪、文件与 Session 恢复。未观察的步骤不得记为成功。
2. Auth / Concurrency / Ordering。复用本轮三人的登记和已通过的测量，结束该级文档会话后、清理前执行一次。核实三名不同员工均活跃且实例运行，绑定本次记录中的 ID、邮箱、角色及对应容器的精确名称、用户标签和独立完整 ID。只向确认过的目标 ID 提交一次 KILL。测试归属不符、替换、非运行、不足三人、失败和取消时不越权或重发。确认原容器退出后记录平台实况，不把延迟的 running 记为已停。故障期间并发读取同伴各自的原 Session，分别证明服务可用，不以状态字段替代。
3. File IO / Error handling / Resource limits。复核目标员工和故障对象身份，只调该用户的管理员 restart，验证回执身份并等到真正 running，核实新容器归属，读取原路径的预期字节及原 Session 与原请求匹配的完成回合，禁止重写或重投。测试状态滞后、失败/超时、错误回执、同伴失败、错文件、错回合、部分结果、中断和清理失败。所有等待有界，在途操作结清后复用精确清理和限额恢复，失败非零。报告、记录与错误均不泄露凭据、会话、对话或文件内容。
4. Release / Packaging / Documentation。只从目标提交取容量源码，确定性合成单文件，绝不执行待打包代码。覆盖工作区污染、缺失或非法输入、合成失败无发布、包内仅一个容量入口、字节、权限、清单及脱离仓库独立运行。普通文件和现有安装升级契约保持，原单文件提交仍能打包。更新命令说明。运行 `pnpm test`、相关打包集成、`pnpm check`、`pnpm lint:pr origin/main HEAD`、OpenSpec 严格校验和受信 Docker 常规验证。

Sibling surfaces and non-goals (38.2): 逐一核对 38.1 的登录、启动、员工网关、历史、文档关闭、清理和输出，管理员单实例重启、Docker API、打包、安装与升级。Config / project setup 不选，现有配置和测试发现足够。不改平台、镜像、DSH、权限或门禁，不执行共享主机容量演练。准入、报告模板、真实三人运行归 #843–#845。

Fixture (38.3, #843): expanded，采用建议级别。依据决定 18、规格「故障演练」和基线 D22。范围为容量脚本的准入演练、同一入口使用的接口模块、单测和命令说明。保留 38.1、38.2 的测量、崩溃、独占维护、私有记录、终端凭据及单文件交付行为。

Governing invariant (38.3): 同一部署上，只在已持久化原值和意图的前提下临时调整同时运行上限；只操作本次登记且仍属本次的员工。拒绝请求后据实验证其他实例继续服务，演练结束恢复上限。区分准入已满、启动失败、证据不足，不能把接口失败推断为已证明宿主耗尽。

Risk packs and required evidence (38.3)，以下选用：

1. CLI / Schema / Legacy compatibility。新增互斥的 `pnpm --silent capacity --admission shared --record <文件>` 和 `pnpm --silent capacity --admission target --record <文件> --limit N`。不得与原测量、崩溃或补清理混用。测试错误模式、缺失、重复、越界、无终端、非管理员，拒绝时无员工或配置变更。报告含模式、原值、演练限额、失败或拒绝级别、实际状态、提示和来源、各已运行实例复核结果及清理恢复结果。未知值不猜测，输出和记录禁止凭据、会话、对话、原始响应。
2. Auth / Config / Resource limits。共享模式要求隔离部署和原上限至少 2，先在原值下启动两名已登记员工，确认两名活跃、运行、服务正常，且无其他活跃实例和在途启动。只允许设为 2，已等于 2 时不重复写。验证生效后只启动第三人一次，必须收到精确的 full 回执且第三人没有运行实例。无提额、无故障注入、不得停止他人。目标机模式仅限操作方明确选择的专用隔离部署，N 必须高于原值且最多 127，保留一次额外探测且总数不超过 128。调高并确认后按人逐步启动，遇首个失败即停。达到 N 后仅再探测一次，若为 full 明确记录仅观察到准入上限。不得借模型或文档失败模拟准入或资源耗尽。测试两种模式、临界值、配置拒绝、意外成功、提前拒绝和未配置。
3. Concurrency / Ordering / Evidence。先有真实就绪及员工网关基线，再验证故障期间所有已运行者的原容器完整身份、状态和分别成功的员工网关请求（如 session/list）。不得只查平台状态、重启或替换。员工提示按等待页的实际状态契约核对同一部署交付的等待页脚本，仅读取受限本机静态路径，不执行脚本，不回显任意内容。记录文案来源，不宣称离线浏览器实测。单测覆盖错误身份、换容器、同伴请求失败、状态与 reason 不符、缺少或错误文案、错误页及超时。使用现有 `pnpm test:ui platform/test/wait.ui.test.ts` 和截图独立核实 full/error 的渲染。
4. File IO / Error handling / Rollback。沿用签名记录和两阶段注册。任何变更前核对部署、原值和本次身份，持久化上限变更意图；实测生效。恢复只改本次调整的字段，保留其他设置，不覆盖外部变更。覆盖写入响应丢失、取消、清理和恢复失败、已提额的记录强制退出后补清理与幂等，旧版记录仍可恢复。失败或证据不全非零，仍结清在途工作、精确清理并尝试恢复。原部署不符时拒绝变更。所有等待有界。
5. Release / Documentation。命令和指标解释写入 scripts/README.md，注明隔离、授权、目标机风险和共享主机禁令。单文件和原有打包约束不变。验证 `pnpm test`、打包集成、`pnpm check`、`pnpm lint:pr origin/main HEAD`、OpenSpec 严格校验及常规受信 Docker 证据。

Sibling surfaces and non-goals (38.3): 审查员工启动和状态、等待页、管理员运行配置、实例列表、网关、Docker 归属、登记/恢复、原有测量与崩溃演练、离线单文件。无需新增项目配置、镜像或依赖。报告模板和真实共享主机验证归 #844、#845。此 PR 不在共享主机运行容量脚本，绝不在共享主机执行目标机模式。

Fixture (38.4, #844): expanded，沿用建议级别。操作员可复制的命令会访问 Docker 和管理员入口，交付改动还涉及脚本清单和安装升级链。只改 docs/CAPACITY_REPORT.md、scripts/offline-pack.mjs 清单和 platform/test/offline-pack.integration.test.ts 对应断言。

Governing invariant (38.4): 目标机拿到的空表逐字节来自目标提交。每项脚本指标都能从同版命令的实际 JSON 中找到，未测、失败和无样本不写成通过。现场观察与脚本输出分开记录。

Risk packs and evidence (38.4)，以下选用：

1. Documentation / CLI / Auth / Config。第一节按决定 19 在测试员工的 Agent bash 工具经 `/usr/bin/python3` 独占生成 XLSX，用 openpyxl 读回校验，留结果和 seccomp、bwrap、Python 等层及原始错误行栏，敏感信息不得外传。目标机命令复用 scripts/README.md 的交互终端、已加载平台镜像、只读脚本和宿主 proc、Docker socket、私有持久记录挂载。每次新文件，凭据只在隐藏提示输入。审查命令语法和参数与现有入口一致，离线无需另装软件。
2. Schema / Compatibility。逐项对照 38.1–38.3 源码和测试。环境与现场证据明确取法，默认 60、每实例 2 核 4096 MiB 与生效值分开。逐级人数、运行、满员、就绪毫秒、任务并发与完成、在线协作、CPU、内存与磁盘、首次满员、脚本建议及项目建议有取数方法。核对崩溃、两种准入、保活、部分结果、清理和恢复字段。验收 12、14 分列实测结论、证据及未覆盖内容，不用协作在线数证明 Office 全程不中断，不将验证机样例填作目标机数据。
3. Ordering / Resource limits / Error handling。独占维护、额度与资源前提、异常停止、补清理、限额冲突和无法确认身份时的处理。共享只做受限准入，专用目标机模式显式选择且禁止共享或生产使用。不将 error 或准入拒绝当成宿主耗尽证明。
4. File IO / Release。修改单一清单和打包集成目录树及断言，修改检出中的报告后仍打出提交原文。核对权限 0644、清单摘要及 verify-only，其他字节检查、安装升级 docs/ 复制和容量单文件不变。先见缺项失败，后运行相关打包集成、`pnpm check`、`pnpm lint:pr origin/main HEAD`、OpenSpec 严格校验、常规受信验证。

Sibling surfaces and non-goals (38.4): 逐项检查 scripts/capacity*.mjs、scripts/README.md、导入安装升级、离线包目录、决定 16、18、19、21 和基线第 7 节。无新配置、依赖、脚本输出或运行逻辑。不运行真实容量命令，不填写样例或代项目方下结论，分别归 #845 和 #851。

Fixture (38.5, #845): expanded，沿用建议级别。按维护者 2026-12-26 决定，仅显式选择容量演练时运行，允许调整离线车道参数和测试。本次受信取样和最终复验各一次。每次新增 9 个真实模型任务，另有原安装证明。不得隐式重试、替换模型或把验证机数据当作目标机结论。

Governing invariant (38.5): 只有本轮明确选择、已核对提交和离线包的受信步骤能产生新增模型任务。只操作本次隔离部署和登记员工，只有真实命令、业务结果、独立检查及清理证据全部成立才通过。

Risk packs and required evidence (38.5)，以下选用：

1. CLI / Config / Compatibility / Release。保留 29.1 四参，末尾可追加一次 `--capacity`，参数错误打包和远端调用均为零。显式选择绑定到本次上传的受校验元数据，只有严格有效的选择才可启用。选中却缺少目标测试文件时尽早拒绝。普通运行的安装、升级、常规验证、双包与旧提交仍可用。测试选中、未选、错误/重复、错位和缺失，未选时不得启动容量部署或调用模型。选中时摘要确认唯一容量文件及预期用例全部通过，缺失、重复、跳过、失败均拒绝。不得用其他用例或常规 Docker 证据替代。
2. Auth / Permissions / Cost。复用 offline 部署夹具和专有部署锁，仅在新建的容量部署副本限定平台端口只发布在 127.0.0.1，验证实际归属和发布结果，保持交付包和其他部署不变。真实模型配置只在需要的测量和崩溃期间启用，异常也须恢复占位配置并退场。自有管理员经真实 admin create 伪终端创建，容量脚本经伪终端的两个隐藏提示输入，禁止密码入参数、环境、日志或文件。证明无回显、终端恢复和退出；不得打印原始响应、身份、对话、令牌、模型密钥或未知字段。测试错误输出、泄露哨兵、无效终端、密钥配置失败和异常路径。
3. Ordering / Resource limits / Error handling。准入及登记先于创建，固定名称、镜像、Compose 项目、容量驱动容器先核实精确不存在并登记。员工资源由交付脚本的私有签名记录在启动前逐人登记。每种模式使用独立记录，使用包内安装出的脚本，至少一次通过平台镜像的 docker run 运行，固定本地镜像身份、真实终端、宿主网络、Docker socket、只读宿主 proc 和脚本、持久私有记录。验证所有子进程与驱动容器在清理前结束，超时、遗留或不确定均失败，不得与仍活跃的任务并发拆除。保留原命令时限和门禁，新增步骤有界。不得修改共享主机配置或运行目标机资源耗尽模式。
4. Schema / File IO / Recovery。三次调用为逐级 1、2、3，三人单实例崩溃和两人运行后第三人被拒的 shared。逐项核对命令退出、实际指标、崩溃前后及同伴、文件和原回合、满员提示与服务连续性，拒绝部分结果。独立核对各记录的部署、限额、唯一合成员工、签名和结清，分别 6、3、3 人。清理后用管理接口再查账号、实例、原运行限额，核对每个精确容器、两卷和网络的 Docker 缺失。失败仍尝试安全恢复和回收，无法确认不得扩大权限或吞掉原错误。测试缺失、篡改、越权、残留、异常、超时和二次清理失败。
5. Documentation / Evidence。更新命令、费用、选择和通过规则。先做本地反例与正例、相关集成、`pnpm check`、`pnpm lint:pr origin/main HEAD`、OpenSpec 严格验证和审查。受信父会话使用 `pnpm lane:vps:offline <label> - <sha> <branch> --capacity` 取样，从实际脱敏结果填入 docs/CAPACITY_REPORT.md 独立样例节，保留空表。最终提交复验同一显式命令并独立运行常规受信车道，逐项检查包摘要、容量计数、清理、宿主围栏和 CI。

Sibling surfaces and non-goals (38.5): 核对 29.1 的本地准入、上传、远端准备、测试发现、报告与围栏，30.2 安装、33.2 升级、PTY 通用驱动、38.1–38.4 的输出及单文件命令。沿用原平台、镜像、DSH、权限和真实模型，禁止放宽已有测试或失败条件。不验收专用目标机容量和内网结果。

## 39. 离线包完整性复核（`scripts/offline-pack.mjs`、`platform/test/`）

依赖：第 30、32、33、38、41 组（内网检查清单由 41.1 加入包内）。

- [ ] 39.1 对最终审查提交打包，断言目录树恰为 design 决定 16 所列（`deploy/` 下 compose、Document Server 命令配置和六个脚本，字体，`scripts/capacity.mjs`，`docs/` 下安装、部署、容量报告和内网检查清单，`.env.example`，`images.json`，`manifest.sha256`，三个归档），再在 giap-vps 上从该包重跑一次离线安装证明；验证：`pnpm test` 中目录树断言通过，受信父会话 `pnpm lane:vps:offline <label> - <sha> <branch>` 通过

Suggested fixture level: compact - 不改行为，只复核前面各组加入的包内文件
Minimal mergeable slice: atomic - 一次复核

Fixture (39.1, #850): compact，采用建议级别。只加测试与证据，不改交付行为。沿用决定 16 的文件真值和决定 17 的受信单包证明。现有打包集成测试和真实离线安装共用同一套独立于生产清单的完整目录树断言，单测通过原项目的精确新增发现项纳入 `pnpm test`。保留打包器中唯一的生产文件清单。

Risk packs and required evidence (39.1):

1. Release / Compatibility / Schema。测试核对全部固定路径、目录和三份归档，含六个部署脚本、配置、四份文档、单一容量脚本、镜像描述、环境示例及摘要。沿用 28.2 对目标提交字节、校验清单、文件模式和字体的要求，包含子目录和含空格中文名称。用正例和逐类缺失、额外文件、额外空目录、重复路径及文件与目录类型不符反例证明不会因自洽但不完整的清单而通过。
2. File IO / Path safety / Error handling。精确核对包目录和清单，拒绝链接、特殊条目、不安全路径或无字体，不跟随链接。临时目录由用例自行创建和清理。单测不用真实 Docker 或授权字体，保留原打包集成断言。真实离线证明在新包安装前核对同一目录树，沿用原有导入、镜像身份、字体逐项核对、遥测、无拉取、出站审计和模型不可达证明，不能以其他用例通过替代。
3. Config / Evidence。只增单测发现，不改门槛或已有用例范围。先红后绿，运行 `pnpm test`、相关打包集成、`pnpm check`、PR 范围检查和 OpenSpec 严格校验。受信父会话在最终审查提交执行 `pnpm lane:vps:offline <label> - <sha> <branch>`（不加容量选项），要求同提交的新包摘要两端一致、离线安装文件全部通过且无跳过、资源围栏通过，并另跑常规受信验证。保留本机最终包、核对其文件树与目标提交及本机字体，PR 记录证据。

Non-goals (39.1): 无新 CLI、权限、计费模式、业务并发、恢复、迁移或部署改动。不再运行容量或双包升级演练，单包下这两类跳过不得计入安装证据。不修改原始规格或历史验收。

## 40. 内网 RAGFlow 探针（`platform/src/ragflow-proxy/`、`platform/src/cli.ts`）

- [ ] 40.1 CLI `probe ragflow`：读已保存配置，复用 `ragflow-proxy` 客户端，报告三类接口、多库检索和嵌入模型一致性，模型一致时 0 退出、不一致时列出并非零退出，输出不含密钥和分块正文；集成测试对记录请求的 RAGFlow 替身证明只有读和检索请求、未配置时非零退出、标准输出和标准错误里没有保存的密钥；更新 `platform/README.md` CLI 段；验证：`pnpm test:integration`、`pnpm test:cli` 通过

Suggested fixture level: expanded - 新的 CLI 子命令读取已保存的 RAGFlow 密钥并访问外部服务
Minimal mergeable slice: atomic - 子命令和它的只读、不泄露用例同一 PR

Risk packs (40.1): fixture level expanded（与 issue 建议一致）。selected - Secrets / redaction（CLI 读出保存的 RAGFlow 密钥并放进每个请求的 `Authorization`；密钥以 JSON 明文存在 `settings` 表（`platform/src/db/settings.ts:66,78-79,203-205`）；输出只许有知识库名称、计数、结果码和嵌入模型名称（`specs/intranet-acceptance/spec.md:9`），密钥不进任何输出（AGENTS.md:203,226））、External service（只发列表、文件列表和检索三类请求（`spec.md:21-24`；三类只读能力的定义见 `docs/DSH_Enterprise_Requirements_Standalone.md:214`，各库嵌入模型是否一致是基线的待确认项 `docs/REQUIREMENTS_BASELINE.md:170`，`docs/IMPLEMENTATION_PLAN.md:215` 任务包 3.7），从不写 RAGFlow；按 `docs/LOCAL_STACK.md:176` 属于涉及 RAGFlow 的 PR）、Public CLI contract（新子命令；帮助格式、分派和退出码与 31.1、33.1、36.1 共用）、Canonicality（数据集列表和设置映射各只有一份实现）、Error handling（未配置、不可达、超时、部分失败都以 1 退出，不带上游文本）。not selected - Auth（不加 HTTP 路由，`schemas/openapi.json` 不变）、Schema / 数据迁移、Concurrency（请求逐个发出）、关键路径（不碰 `platform/src/orchestrator/`、`images/`，AGENTS.md:188-196）、Docker。
Governing invariant (40.1): `probe ragflow` 发往 RAGFlow 的请求恰为下面钉定的序列，只有 GET 列表、GET 文件列表和 POST 检索；保存的地址或密钥为空时零请求并以 1 退出；stdout 和 stderr 只含知识库名称、计数、结果码、嵌入模型名称和固定文字，永不含保存的密钥、RAGFlow 地址、文件名或分块正文；退出码为 0 当且仅当每项检查都通过（含各库嵌入模型一致和一次覆盖全部知识库的检索），否则为 1。
Build shape (40.1):

- 现状：
  - `cli.ts` 只有 `admin create`：`USAGE` 一行（`platform/src/cli.ts:15`），`--help` 只认单个参数（`:77-80`），参数检查和 TTY 检查合在 `commandEmail` 里（`:37-48`）。之后 `loadConfig(env)`（`:91`），`open(join(dataDir, 'platform.db'))` 再 `applyMigrations`（`:96-97`）。成功 0，任何失败 1（`:88`）；失败只写固定消息（`:52-65`），stderr 一行（`:117-119`）。`open` 是可注入的边界（`:75`），CLI 单元测试可以经它传内存库（`platform/AGENTS.md:54`）。
  - 保存的 RAGFlow 配置是 `settings` 表的六个键（`settings.ts:64-72`，默认空串，`:98-103`），由 `readSettings`（`:276`）读出；把它映射成 `RagflowSettings` 的代码只在 `routes.ts:352-361` 一处。
  - 客户端 `platform/src/ragflow-proxy/client.ts` 已有三类读接口：`listRagflowDatasets` 发一次 `GET /api/v1/datasets?page=1&page_size=1001&orderby=create_time&desc=false`（`:15,298-317`）；`listRagflowDocuments`（`:387-405`）；`retrieveRagflow` 先自己列一次库，再 `POST /api/v1/retrieval`（`:569-611`）。每个请求有自己的 `RAGFLOW_TIMEOUT_MS`（10 秒，`:4,173-196`）：传输错误为 `unavailable`，到期为 `timeout`（`:189-192`）。结果是封闭集合（`:42-51`），不带上游文本。地址或密钥为空时不发请求，返回 `not-configured`（`:218,304`）；密钥组不成请求头时同样返回它（`:199-206`，构造异常的文字含密钥，被吞掉）；上游 401/403 也映射为 `not-configured`（`:152,169`）。
  - 列表行只把 `id`、`name` 带出模块（`:54-58,265-291`）。rc2 的列表行有 `embedding_model`（`scripts/seed-stack.mjs:133-134,232,261` 在真实栈上读取）。各库模型不同时，rc2 以 `code: 102` 拒绝多库检索，即 `upstream-error`（`ragflow-proxy/README.md:9`）。
  - 模块只经 `index.ts` 导出（`index.ts:1-10`）；`client.ts` 不导入 `db`。
- 客户端：`client.ts` 新增 `listRagflowDatasetModels(settings, signal, deadlineMs, send)`，承接现有 `listRagflowDatasets` 的请求和校验，`ok` 时每项为 `{ id, name, embeddingModel }`。`embeddingModel` 是非空、不超过 `MAX_NAME_BYTES`（`:19`）的字符串，否则为 `null`。缺这个字段的行仍然有效：现有替身的行都没有它（`ragflow-proxy-datasets.integration.test.ts:16-29`）。`listRagflowDatasets` 改为它的投影，只留 `{ id, name }`，所以它的返回值、`retrieveRagflow` 和实例代理的响应都不变。
- 设置：把 `routes.ts:352-361` 的映射原地提取为 `readRagflowSettings(database): RagflowSettings`，`relay` 改用它，并经 `index.ts` 导出给 CLI。
- 探针：新文件 `platform/src/ragflow-proxy/probe.ts`，经 `index.ts` 导出 `probeRagflow(settings, write, deadlineMs = RAGFLOW_TIMEOUT_MS, send = fetch): Promise<boolean>`。它不读数据库，请求逐个 `await`，顺序固定。检索问题是常量 `制度`，不接受参数（用户决定 2026-12-06）；`no-results` 算通过，用人工提问核对片段来源归 41.1 的内网检查清单（#847）。步骤：
  1. 调一次 `listRagflowDatasetModels`。失败或 0 个库时，写该行和 `probe: fail` 后返回，不再发请求。
  2. 按列表顺序，对每个库调 `listRagflowDocuments(…, { page: 1, pageSize: 1 })`，只取 `total`。结果为 `timeout` 或 `unavailable`（传输失败，不是这个库的问题）时，写该行和 `probe: fail` 后返回，不再发请求；其他失败结果继续下一个库。
  3. 单库检索：`retrieveRagflow` 只检索列表里的第一个库。
  4. 嵌入模型：全部库的 `embeddingModel` 相同且不为 `null`，才算一致。
  5. 多库检索：先判库数，再判模型。少于两个库时写 `skipped, fewer than two datasets`（不论模型）；至少两个库且模型一致时，`retrieveRagflow` 一次检索全部库（与新 Session 默认选中全部知识库一致，`ragflow-proxy/README.md:9`）。否则不发请求，写 skipped 行：模型不一致时 rc2 必回 `code: 102`，发了也只是白花一次嵌入额度。
- 输出（stdout，每项一行）：名称和模型名一律经 `JSON.stringify`，引号、反斜杠和 C0 控制字符被转义（DEL、C1 和 U+202E 这类字符不转义）；计数为十进制；结果码取客户端的封闭集合。固定文字用英文，与 `cli.ts:17-23` 一致；spec 场景里的「各库嵌入模型一致」是内容要求而不是逐字文字，对应 `embedding: consistent`（父会话决定 2026-12-06）。
  - `datasets: <result>[ <库数>]`
  - `documents <库名>: <result>[ <total>]`
  - `retrieval <库名>: <result>[ <片段数>][ excluded <n>]`
  - `embedding: consistent <模型>`，或 `embedding: inconsistent <库名>=<模型或 null> …`（全部库，按列表顺序）
  - `multi-retrieval: <result>[ <片段数> <片段所属库名…>][ excluded <n>]`（库名去重，按首次出现排序）；或 `multi-retrieval: skipped, fewer than two datasets`；或 `multi-retrieval: skipped, embedding models differ`
  - 末行 `probe: pass` 或 `probe: fail`。

  方括号部分的规则：计数只在结果为 `ok` 或 `no-results` 时出现（`datasets`、`documents` 只有 `ok` 带计数）；`no-results` 的片段数写 `0`，后面没有库名；`excluded <n>` 只在非空时出现。

  通过只按一条规则判：`datasets` 和每个 `documents` 为 `ok`；两次检索为 `ok` 或 `no-results`（RAGFlow 正常作答，只是没命中），且 `excluded` 为空；嵌入为 consistent。skipped 和其他结果码都不通过。每个片段只读 `datasetName`，另计片段数；`content`、`documentName`、`positions` 都不读。

- CLI：`runCli` 先按参数分派。参数恰为 `['probe', 'ragflow']` 时走探针，其余参数仍走现有 `admin create` 路径，行为不变。探针的做法：
  - 不要求终端：输出可以重定向，`exec -T` 也能用。不注册信号监听：没有终端状态要恢复。`exec -T` 没有 TTY 时 Ctrl-C 不一定能传到探针，所以不承诺可以中断；探针在下面「文档」写的上限内自行结束。
  - 依次 `loadConfig(env)`、`open`、`applyMigrations`（与 `:91,96-97` 相同；数据目录错了会建一个空库，然后报未配置，README 写明要在平台容器里运行），再 `readRagflowSettings`。
  - 地址或密钥为空时，stderr 写 `RAGFlow is not configured`，以 1 退出，零请求。上游 401/403 和组不成请求头的密钥不走这条，写 `datasets: not-configured`。
  - `probeRagflow` 返回 `true` 时以 0 退出，否则 1。`runCli` 不加 `send` 注入点。已配置路径返回 1 的分支由一个不联网的单元用例证明（见 ③ 的 `cli.test.ts`）；返回 0 的分支只由 ② 的进程级用例证明，单元测试不写会走到真实 `fetch` 的用例。其他异常 stderr 写固定的 `RAGFlow probe failed`，以 1 退出，不带异常文字。`finally` 关库。
  - 帮助只做最小改动：`USAGE` 改为 `Usage: admin create <email> | probe ragflow`，`--help` 和参数错误照旧打印它；不重排帮助格式，后面的子命令（31.1、36.1）怎么加由它们各自决定。`cli.ts:124-131` 入口的兜底文字不改。
- 文档：`platform/README.md` 在 `## Administrator deployment command` 之后加 `## RAGFlow probe`，写明：两种运行方式（源码 `pnpm --silent cli probe ragflow`；部署后 `docker compose --project-directory . --env-file .env -f deploy/compose.yml exec -T platform node platform/dist/cli.js probe ragflow`，写法同 `deploy/README.md:21`）、请求序列、输出格式、退出码、等待上限（每个请求 10 秒，N 个库时最坏约 (N+5) × 10 秒：一次列表、N 次文件列表、两次检索各带一次列表），以及输出不含密钥、地址和分块正文；并写明经 `exec -T` 运行时不要指望 Ctrl-C，探针会在这个上限内自行结束。`## Evidence required: Administrator CLI`（`platform/README.md:56-60`）和 `constraints.yaml:207-210` 的证据句加上「RAGFlow 探针对记录请求的替身」。`ragflow-proxy/README.md` 加一段，写 `listRagflowDatasetModels`、`readRagflowSettings`、`probeRagflow`。
  Sibling surfaces (40.1): `routes.ts` 的 `relay`（只换设置读取的来源）；`retrieveRagflow`（仍调用 `listRagflowDatasets`）；`admin/ragflow-connection.ts` 的 `testRagflowConnection`（不改，探针也不调用）；`cli.test.ts:31-62` 和 `cli.integration.test.ts:34-55` 的帮助与参数用例（`toContain('admin create')`、`/usage/i` 仍成立）；`platform-image.docker.test.ts:113` 的帮助断言（仍成立）；31.1（tasks.md:739）、33.1（:760）、36.1（:788）共用帮助格式和 `runCli` 分派。
  Must preserve (40.1): `listRagflowDatasets` 的返回值（`client.test.ts:441,508,529` 不改，仍通过）；实例代理全部路由的请求和响应，`schemas/openapi.json` 不变；`admin create` 的行为、文字和退出码；`pnpm test:cli` 的文件列表（`package.json:38`）。
  Required evidence (40.1):

- 测试分层：
  - 单元测试（`unit` 项目，算覆盖率，`package.json:34`）覆盖输出格式和退出分支；唯一例外是 `runCli` 已配置路径以 0 退出的分支，它只由 ② 的进程级用例证明。
  - 进程级测试（`integration` 项目）只覆盖请求序列、金丝雀、未配置和自行退出。按 `platform/AGENTS.md:89-91`，子进程用例放进 `platform/test/cli.integration.test.ts`，新开一个 `describe`；这样 `pnpm test:cli` 不用改就能跑到它们。
- 替身和子进程：
  - 复用 `startModelUpstream`（`platform/test/model-upstream-fixture.ts:55`），它记录每个请求的方法、路径、请求头和请求体（`:9-14`）。处理函数仿 rc2：列表行带 `embedding_model`；文件列表回 `{ total, docs }`；检索返回的片段 `content` 是分块金丝雀；其他方法或路径回 404。
  - 金丝雀都在测试运行时生成：密钥为 `owned-ragflow-key-<随机十六进制>`；分块正文、文件名和上游 `message` 各放一个 `owned-…-marker-<随机十六进制>`。仓库里不写密钥样的字面量（AGENTS.md:226）。
  - 数据写在用例自有的临时数据目录里（`openDatabase`、`applyMigrations`、`writeSettings`）。子进程的环境变量只给 `PLATFORM_DATA_DIR` 和 `PLATFORM_PUBLIC_URL`。
  - 子进程必须异步启动：用 `execFile` 的回调形式，`timeout: 3000`、`killSignal: 'SIGKILL'`，同 `cli.integration.test.ts:42-43`。`spawnSync` 会阻塞同一进程里替身的事件循环。每个用例都断言 `signal === null`，即进程自行退出。
- ① 红（本机；先只改测试，此时改动前的源码把 `probe ragflow` 当参数错误）：
  - `pnpm test:cli` 失败：一致用例期望退出 0 和钉定的 stdout；未配置用例期望 stderr 为 `RAGFlow is not configured`；请求序列期望 7 个，实际 0 个。
  - `pnpm exec vitest run --project unit platform/src/ragflow-proxy/probe.test.ts platform/src/ragflow-proxy/client.test.ts platform/src/cli.test.ts` 失败：`probe.ts` 和 `listRagflowDatasetModels` 不存在，`probe ragflow` 得到用法错误。
- ② 进程级用例（`cli.integration.test.ts`）。每个用例都断言 stdout 和 stderr 里没有密钥、三个 marker 和替身的 `host:port`：
  - 一致：两个库 `制度库`、`产品库`，同一个模型。
    - 退出 0，stderr 为空，stdout 恰为七行：`datasets: ok 2`、两行 `documents`、`retrieval "制度库": ok …`、`embedding: consistent …`、`multi-retrieval: ok …`、`probe: pass`。
    - 替身收到的 `[method, path]` 逐项等于：`GET` 列表；`GET /api/v1/datasets/<A>/documents?page=1&page_size=1&orderby=create_time&desc=false`；`<B>` 的同一请求；`GET` 列表；`POST /api/v1/retrieval`；`GET` 列表；`POST /api/v1/retrieval`。只有路径 `/api/v1/retrieval` 用 POST。两个 POST 体的 `dataset_ids` 分别为 `[A]` 和 `[A, B]`，`question` 都是 `制度`。
    - 正向对照：七个请求都带 `Bearer <金丝雀密钥>`；替身确实返回了含分块金丝雀的片段，stdout 里的片段数大于 0。
  - 不一致：第二个库换一个模型。退出 1；stdout 列出两个库和各自的模型、`multi-retrieval: skipped, embedding models differ` 和 `probe: fail`；请求恰为上面的前五个，没有多库 POST。
  - 未配置（表驱动两行）：什么都不存；只存替身地址、密钥为空。两行都退出 1，stdout 为空，stderr 恰为 `RAGFlow is not configured\n`，替身收到 0 个请求。
  - 组不成请求头的密钥：金丝雀中间夹一个 `\n`（`writeSettings` 经 `parseOwned` 接受任意字符串，`settings.ts:203-205,299-319`；Node 24 的 `new Headers` 对含 `\n` 的值抛 `TypeError`）。退出 1，stdout 恰为 `datasets: not-configured\nprobe: fail\n`，0 个请求，输出不含该密钥的任何一半。
- ③ 单元用例：
  - `probe.test.ts` 用注入的 `send`（仿 `client.test.ts:34-36`）表驱动，每行断言写出的行、返回值和 `send` 调用次数，并断言输出不含片段 `content`。各行：列表 `unavailable`（`send` 拒绝）；`timeout`（不作答，`deadlineMs` 取小值）；0 个库；1 个库（skipped）；第一个库的文件列表为 `unavailable` 时写该行和 `probe: fail` 后停止（`send` 只调两次）；一个库的文件列表为 `invalid-request` 后继续；单库检索 `upstream-error`；两次检索都 `no-results` 时仍通过；`excluded` 非空；模型缺失记为 `null`；库名含控制字符时被转义。
  - `client.test.ts` 加 `listRagflowDatasetModels` 的模型取值（有效、缺失、非字符串、空串、超长），以及 `listRagflowDatasets` 的投影不带模型。
  - `cli.test.ts` 加：`['probe']`、`['probe', 'ragflow', 'x']`、`['probe', 'other']` 是用法错误且不建数据；内存库未配置时 stderr 报未配置；缺配置时报 `RAGFlow probe failed`；已配置路径以 1 退出：经 `open` 注入内存库（`platform/AGENTS.md:54`），存一个能通过 `isRagflowBaseUrl` 的地址，加一个运行时生成、中间夹 `\n` 的密钥，`keyHeaders` 返回 `null`（`client.ts:305-306`），`runCli` 走到 `probeRagflow` 得到 `false`，stdout 恰为 `datasets: not-configured\nprobe: fail\n`，以 1 退出，`vi.spyOn(globalThis, 'fetch')` 一次也没被调用；`--help` 的输出恰为 `Usage: admin create <email> | probe ragflow`。
- ④ 证明不泄露用例真会失败：做两个一次性的、不提交的变异，各跑一次 `pnpm test:cli`，把红输出贴进 PR。一个在 `probe: pass` 行末接上 `settings.apiKey`；另一个在 `multi-retrieval` 行加上第一个片段的 `content`。
- ⑤ 绿：
  - ① 的命令都通过。
  - `pnpm test:integration` 通过。现有的 `ragflow-proxy-*.integration.test.ts` 不改，证明客户端和设置映射的提取没有改变代理。
  - `pnpm test` 下 `probe.ts`、`client.ts`、`routes.ts`、`cli.ts` 每个文件的覆盖率不低于 80%。
  - `pnpm contract:check` 无差异，`pnpm check` 退出 0。
- ⑥ giap-vps：改了 `platform/src`，不是 docs-only（`scripts/docs-only-diff.sh`）。受信父会话在冻结的 head 上跑 `pnpm lane:vps <label> <sha> <branch>` 和 `pnpm lane:vps:post`（`scripts/README.md:88-89,220-224`）。
- ⑦ 本机：PR 涉及 RAGFlow。受信父会话在同一 head 上跑现有的 `pnpm test:stack`，按 `docs/LOCAL_STACK.md:176` 贴证据评论；该车道不加探针用例。
- ⑧ PR：
  - 按用户决定（2026-12-06），40.1 作为一个 PR 合入，带 `diff-limit-exempt` 标签，PR 描述写明理由：契约 atomic，子命令和它的只读、不泄露用例必须同一 PR。本 fixture 也在这个 PR 里，除非父会话把它单独拆出。
  - 按文件估算实现约 470 行，按 25% 超支约 590 行，加上 fixture 约 670 行；PR 描述贴 `scripts/pr-diff-lines.sh origin/main HEAD` 的实测值。豁免不放宽范围：只做本 block 写明的改动。
  - `## Runtime evidence` 写出 ①–⑦ 的命令、退出码和相关输出。
  - 写明没有测试的部分：真实的内网 RAGFlow（第 44 组由项目方运行）；真实 rc2 上 `code: 102` 与本探针的联动（只有源码和 README 依据）；经 `pnpm --silent cli` 包装器运行的探针（只测了 `node platform/src/cli.ts`）。

Non-goals (40.1): 任何写 RAGFlow 的接口；版本接口、`users/me/models` 和分块列表接口（spec 只列三类，`spec.md:21-24`）；探针的命令行参数（问题、库的选择、期限）；整体期限和信号处理；在 `pnpm test:stack` 里运行探针（每次运行的检索次数由用户定为五次，AGENTS.md:218）；用人工提问核对检索来源（交给 41.1 的内网检查清单，#847，本任务不改 41.1）；安装文档（30.1）；帮助格式的重排；`cli.ts:124-131` 入口的兜底文字。
Review focus (40.1): 替身收到的序列是否逐项相等，而不只是「没有写方法」；检查失败、skipped、0 个或 1 个库，是否都不可能得到 0；输出里除库名、模型名、计数和结果码以外，是否还有上游来的文字（文件名、片段、`message`、地址）；名称是否都经过 `JSON.stringify`；`listRagflowDatasets` 是否真的只是投影，缺 `embedding_model` 的行是否仍然有效；设置映射是否只剩一份；子进程是否异步启动并自行退出；不泄露用例的正向对照和变异红是否都在。

## 41. 内网检查清单（`docs/`）

依赖：第 28 组（41.1 修改 28.2 的包内文件清单和目录树断言）。

- [ ] 41.1 `docs/INTRANET_CHECKLIST.md`：Document Server amd64 编辑保存检查清单，以及在内网 RAGFlow 上复核制度与知识检索「回答带来源」的步骤（`knowledge-case-placement`）；按 28.2 的要求把该文件加入 `scripts/offline-pack.mjs` 的包内文件清单和目录树断言；验证：每一步有预期结果和证据栏（截图或命令输出）

Suggested fixture level: compact - 文档加上 `scripts/offline-pack.mjs` 包内清单的一行改动和它的断言
Minimal mergeable slice: atomic - 一份清单

Fixture (41.1, #847): compact，采用建议级别。一个现场清单加入已有文件清单，不改变打包、安装、服务和授权机制。范围仅清单、scripts/offline-pack.mjs 的文件列表及 platform/test/offline-pack.integration.test.ts 对应目录树和交付断言。

Risk packs and evidence (41.1):

1. Documentation / Compatibility。对照 intranet-acceptance、决定 6、19 和现有员工界面。项目方在 Linux amd64 实际部署操作，每步有操作、预期结果、证据填写处。三种独立测试文件分别记录原字节摘要、从文件区打开、手工输入不同随机标记、保存关闭、写回后摘要变化，最后让 Agent 独立读回同一文件中的标记，不能在提问中透露标记。覆盖未就绪、错误、未写回、日志位置与脱敏。末项对照验收 6–11 中的 Office 要求，未测内容明确另需证据。
2. Auth / Ordering / Error handling。只读使用已授权的内网知识库，选择一库并向「制度与知识检索」提一个可据已有资料回答的问题。记录库范围、本轮提问和实际检索片段来源、每条引用文件名与对应截图，逐项匹配，不能拿库目录或其他回合作证明。空结果、超时、检索失败、来源不符不得记通过。保护资料、身份、回调和登录信息，原始证据仅限现场，不要求改写知识库。逐步复核命令、界面、证据栏和例外处理。
3. File IO / Release。打包清单按字节序加入 `docs/INTRANET_CHECKLIST.md`，通过临时仓库验证提交原文、工作区污染、0644、清单、verify-only 和缺失拒绝。保留其他文件与目录断言，确认安装和升级已有 docs/ 复制支持。先看到缺项失败，再运行打包集成、`pnpm fmt:check`、`pnpm check`、PR 范围检查、严格 OpenSpec 校验和常规受信证据。

Non-goals (41.1): 不新增 CLI、配置、字段、迁移、依赖或运行时资源管理。无内网访问、RAGFlow 写入、实际模型调用或容量演练。现场执行归 #852，最终包证明归 #850。

## 42. 文档更新：生产模型与账号删除（`docs/`）

- [ ] 42.1 生产模型（`production-model`）：`docs/REQUIREMENTS_BASELINE.md` §4 模型一行、§7 验收 3 的调整、§8 `qwen3.6` 可靠性一项；`docs/IMPLEMENTATION_PLAN.md` 第 2 节假设、阶段 1 风险与退路中 Auto review 一行、阶段 3 任务包 3.5；`docs/DSH_Enterprise_Architecture_Analysis.md` §7.5 内网模型一行，均改为开发与生产同一 `deepseek-v4.1-flash`、经公网；`docs/STAGE_1_ACCEPTANCE.md` 第 63 行和分析第 326 行是历史记录，不改；验证：`grep -rn qwen3.6 docs/` 只剩这两处历史记录，`pnpm fmt:check` 通过
- [ ] 42.2 账号删除（`account-delete-scope`）：`docs/REQUIREMENTS_BASELINE.md` D4 的管理员事后管理和 F3 加入「删除已禁用且实例已停止的账号」；验证：`grep -n 删除 docs/REQUIREMENTS_BASELINE.md` 显示 D4、F3 两处，`pnpm fmt:check` 通过

Suggested fixture level: none - 只改需求和计划文档，不改运行行为
Minimal mergeable slice: 42.1 单独合入（基线、开发方案和分析说的是同一个决定，必须同一 PR）；42.2 单独合入

## 43. 外部依赖：3.6 目标机容量与故障（项目方执行）

- [ ] 43.1 项目方在目标机上用平台镜像运行 shell 沙箱检查、容量脚本和两项演练，按 `docs/CAPACITY_REPORT.md` 填写报告交回；验证：报告每一项都有数值，沙箱检查栏有结果或错误位置，结论栏对应验收 12、14

Suggested fixture level: none - 外部运行，仓库只收报告
Minimal mergeable slice: atomic - 一次目标机运行的报告不可拆分

## 44. 外部依赖：3.7 内网部署联调（项目方执行）

- [ ] 44.1 项目方在 `192.168.2.98` 部署后运行 `probe ragflow`，按 `docs/INTRANET_CHECKLIST.md` 完成 Document Server amd64 检查和来源复核，结果交回；验证：探针输出与清单证据覆盖验收 6–11

Suggested fixture level: none - 外部运行，仓库只收结果
Minimal mergeable slice: atomic - 一次内网运行的结果不可拆分

## 45. 阶段收尾：14 条验收复验

依赖：第 1–42 组；第 43–44 组的结果到位后补齐对应条目。

- [ ] 45.1 在最终审查提交上运行 `pnpm check`、giap-vps 全量 `pnpm test:docker`、`pnpm test:deploy`、不带参数的 `pnpm test:model`，本机 `pnpm test:stack`、`pnpm test:ui`、`pnpm e2e`，并逐条对照基线第 7 节 14 条验收记录证据位置；验证：每条验收都有本阶段的命令输出或第 43–44 组的外部记录

Suggested fixture level: none - 只做集成核对，不改代码
Minimal mergeable slice: atomic - 复验记录针对同一个提交，不可拆分
