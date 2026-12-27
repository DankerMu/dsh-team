# 阶段 2：本机全栈验证通道

本机通道 `pnpm test:stack` 在开发机（macOS arm64）上构建当前提交的平台镜像和用户镜像，用交付的 `deploy/compose.yml` 拉起平台，连接本机的 RAGFlow 测试栈，并经平台网关用 Playwright Chromium 驱动真实 DSH。

它是**本机功能证据通道**：
- 浏览器是仓库钉定的 Playwright Chromium，不是 VPS 上的隔离 CfT 浏览器，不提供隔离证据。
- 对话模型是测试自有的确定性 provider，不调用外部模型；唯一的例外是显式选中的 `pnpm test:stack office-knowledge`（第 5 节），它只跑一条真实开发模型的用例。
- arm64 上的结果不代表 amd64 生产环境。

giap-vps 上 `pnpm test:docker` 与 `pnpm test:deploy` 的门禁不变，本机通道不替代它们，也不是 CI 必需检查。

## 1. 前提

`pnpm test:stack` 在创建任何资源之前按下面的顺序检查前提，任一项不满足就以非零状态退出并说明原因：

1. 没有设置 `DOCKER_HOST`、`DOCKER_CONTEXT`。
2. 主机是 macOS arm64。
3. 私有配置文件 `~/.config/dsh-team/stack.json` 存在、归当前用户所有、权限为 0600，格式见第 3 节。
4. 本机 Docker 可用，`docker info` 报告的 MemTotal 不低于 14 GiB（在 Docker Desktop 的 Resources 里调整）。本通道只在固定 PATH `/usr/local/bin:/usr/bin:/bin` 中查找 `docker`，所以 Docker Desktop 的 CLI 必须装在 `/usr/local/bin/docker`。只为当前用户安装 CLI 时，即使你自己的 shell 能运行 `docker info`，这一项也会以 Docker 不可用失败。
5. Docker Compose 2.33.1 或更新，`docker buildx` 可用。本通道使用私有的 Docker 配置目录，并从 `/usr/local/bin/docker` 的实际位置推出 Docker Desktop 自带的插件目录。
6. 本机已有 Document Server 镜像 `onlyoffice/documentserver:9.4.0`（arm64 约 1.3 GB）。通道不会自动拉取，首次使用前运行 `docker pull onlyoffice/documentserver:9.4.0`。
7. 仓库根下有运营方字体目录 `assets/fonts/`（不入库，见 `docs/IMPLEMENTATION_PLAN.md` §6）。交付的 compose 把它只读挂进 Document Server，并且不会自动创建这个目录。目录里（含子目录）至少要有一个 `ttf`、`otf`、`ttc` 或 `otc` 字体文件（扩展名不分大小写），否则前提检查失败。
8. `/usr/bin/python3` 可用，并且带 `fcntl` 模块。部署锁由它持有。
9. 钉定的 Playwright Chromium 已安装。首次使用前运行：

   ```bash
   pnpm install
   pnpm test:ui:install
   ```

10. 本机 RAGFlow 测试栈可达，版本接口报告 `v1.0.0-rc2`，部署方法见第 2 节。

用例还要求 Docker Desktop 的 Linux 引擎支持 `local` 卷和从卷内目录做同路径绑定。卷要没有驱动选项，挂载点为 `/var/lib/docker/volumes/<卷名>/_data`。测试先登记资源，再创建卷并核验。条件不满足时停止，不能退回 macOS 共享目录，否则写回后的属主或纳秒修改时间可能改变。

用例会停掉并重新启动测试栈的 `ragflow-rc2-ragflow-cpu-1`，以验证 RAGFlow 停机时平台照常工作（用户 2026-11-03 特批）。它只对这一个容器做 `docker stop` 和 `docker start`，不删除、不重建、不改配置；停之前核对容器的 compose 项目与服务标签，结束前等它恢复，并核对种子快照不变。

## 2. 部署本机 RAGFlow 测试栈

测试栈使用官方 `infiniflow/ragflow:v1.0.0-rc2`，上游文件保持原样，只加一个本机覆盖文件。下面以 `~/ragflow-rc2` 为工作目录。

```bash
mkdir -p ~/ragflow-rc2 && cd ~/ragflow-rc2
git clone --depth 1 --branch v1.0.0-rc2 https://github.com/infiniflow/ragflow.git src
```

在 `~/ragflow-rc2/compose.local.yml` 写入以下内容：

```yaml
# Local overlay for the arm64 dev host: emulated x64 Infinity (arm64 tags need glibc 2.38), and only the API + web UI
# are published, on loopback. Upstream files in src/docker stay as released.
services:
  infinity:
    image: infiniflow/infinity:v0.7.4-x64-v2
    platform: linux/amd64
    ports: !reset []
  mysql:
    ports: !reset []
  minio:
    ports: !reset []
  kvrocks:
    ports: !reset []
  nats:
    ports: !reset []
  ragflow-cpu:
    ports: !override
      - 127.0.0.1:19380:9380
      - 127.0.0.1:19080:80
```

这个覆盖文件做了两件事：
- Infinity 从上游的 `v0.7.4-x64-v3` 换成 `v0.7.4-x64-v2`，并固定 `platform: linux/amd64`，在 arm64 上经仿真运行（arm64 标签需要 glibc 2.38）。
- 只在 loopback 上发布 RAGFlow 的 API 端口 19380 和网页端口 19080；其他服务一律不发布端口。

启动和检查：

```bash
cd ~/ragflow-rc2
docker compose -p ragflow-rc2 -f src/docker/docker-compose.yml -f compose.local.yml up -d
docker compose -p ragflow-rc2 -f src/docker/docker-compose.yml -f compose.local.yml ps
curl -s http://127.0.0.1:19380/api/v1/system/version
```

- 上游自带的默认配置会选中 6 个服务：`ragflow-cpu`、`infinity`、`mysql`、`minio`、`nats`、`kvrocks`，不需要额外的 `--profile`。
- 版本接口应返回 `"data":"v1.0.0-rc2"`。

接着在浏览器打开 `http://127.0.0.1:19080` 完成三步：
1. 注册一个本机账号。
2. 在模型设置里配置嵌入模型的提供方与密钥，并把它设为租户默认的嵌入模型。种子脚本建库时不指定嵌入模型，直接使用这个默认值。
3. 在 API 设置里创建一个 API 密钥。

测试栈只服务本机验证。平台代码与测试只按第 3 节的私有配置访问它，不会删除或修改它的容器与数据卷。

## 3. 私有配置文件

`~/.config/dsh-team/stack.json` 归当前用户、权限 0600、不超过 16 KiB，必须恰好是下面三个键的 JSON 对象。先建目录和一个 0600 的空文件，再用编辑器写入内容：

```bash
mkdir -p ~/.config/dsh-team && chmod 700 ~/.config/dsh-team
touch ~/.config/dsh-team/stack.json && chmod 600 ~/.config/dsh-team/stack.json
```

```json
{
  "ragflowUrl": "http://127.0.0.1:19380",
  "ragflowApiKey": "<第 2 节创建的 RAGFlow API 密钥>",
  "embeddingApiKey": "<第 2 节配置的嵌入模型提供方密钥>"
}
```

规则：
- `ragflowUrl` 只接受字面 loopback 主机，即 `127.0.0.1` 或 `[::1]`，不接受要经解析的 `localhost`。这是「只写本机测试栈」的机械保证。
- 未知键、空值、控制字符、非法 JSON 都会被拒绝，错误信息里不含文件内容。
- `embeddingApiKey` 是封闭键集的一部分，但目前的脚本不会发送它。嵌入调用由 RAGFlow 以第 2 节配置的租户默认模型完成。
- 密钥不进命令参数、仓库文件、日志、测试报告、截图或证据评论。

## 4. 种子数据

```bash
pnpm seed:stack
```

- 种子脚本只对私有配置里的地址写入。它建立 3 个固定的库（`dsh-team-seed-policies`、`dsh-team-seed-products`、`dsh-team-seed-minutes`），每个库上传 2 个仓库内的小文本文件并解析。
- 已经存在并解析完成的数据会被复用。第二次运行不发出任何上传或解析请求。
- 可以带一个地址参数，例如 `pnpm seed:stack http://127.0.0.1:19380`。比较前两边各去掉一个结尾斜线，之后必须与私有配置字节相等；不一致时脚本在任何网络请求之前拒绝执行。
- 脚本没有删除、更新或停止解析的路径。解析失败时只报库名与文件名，并以非零状态结束。
- 库有 chunk 之后，RAGFlow 不允许再改嵌入模型。要换模型，先在 RAGFlow 界面删除这三个库，再重新运行 `pnpm seed:stack`。

## 5. 运行本机通道

```bash
pnpm test:stack
```

**一次运行做的事：**

1. 检查第 1 节的前提，然后把本次运行目录写到 stderr：`test:stack run directory <dir>`。
2. 运行 vitest 项目 `stack`，即 `platform/test/**/*.stack.test.ts`：
   1. 只读核对三个库共六个文件都已 `COMPLETED`，记下快照。
   2. 取得部署锁，在本机构建两个镜像。
   3. 为本轮新建 Linux 测试卷和无网络的辅助容器，在卷内准备 `platform-data`、`managed` 两个目录（均为 `1000:1000`、`0700`）。用交付的 Compose 同路径绑定这两个目录，检查 `/healthz` 和平台实际挂载。
   4. 在平台容器里启动确定性 provider，并把管理员模型配置指向它。
   5. 在保存 RAGFlow 配置之前，注册第二个员工并预先启动它的实例，在真实 DSH 里打开左侧栏「知识库」面板，看到「知识库未配置」并截图。关闭这个浏览器后，管理员禁用该账号（接口回 204 时实例已退役），运行中的实例数回到 0。
   6. 管理员保存 RAGFlow 地址（`host.docker.internal:<端口>`）和密钥，测试连接成功。
   7. 停掉 `ragflow-cpu`（停之前在 stderr 写出被停的容器和恢复命令）。
   8. 在 RAGFlow 停机期间让员工经网关登录真实 DSH 并发一条消息；核对回复显示在对话里，`/data/work` 下写出的文件与脚本逐字节一致；同时核对零控制台错误、没有对外 origin 的请求。管理员的 RAGFlow 设置接口照常读取，测试连接报告 `unavailable`；从员工实例内调用四个代理接口，都返回 `unavailable`。员工打开「知识库」面板，库列表显示「失败可重试」，点重试仍失败，截图。
   9. 重新启动 `ragflow-cpu` 并等待就绪，再从员工实例内调用五个代理接口：版本、三个种子库、库内文件与文件名筛选、`expense-policy.txt` 越过末页的一页分块（第 999999 页，结果 `ok`、0 个分块、总数大于 0；这是读取，不算检索）、检索（含剔除伪造库）。管理员把相似度阈值改为 1 之后，下一次检索立即变为 `no-results`。员工刷新「知识库」面板：三个种子库都在列表中，展开 `dsh-team-seed-policies` 看到 2 个文件，按文件名筛选 `expense` 看到 1 个文件，点击 `expense-policy.txt` 打开只读预览，看到文件名和种子文件的分块文本（含「琥珀报销台」），点「返回列表」回到筛选后的列表；再用 Playwright 的 `page.route` 只把 `api/knowledge-base.chunks` 的回答换成 `{"result":"unavailable"}`（RAGFlow 停机时库列表已失败，点不到文件，所以这一步不停 RAGFlow），打开同一个预览显示失败可重试（「重试」），返回列表后撤掉这个替换；最后按库名搜索一个随机字符串显示「无匹配」，每一步截图（返回列表不截图）。预览不调用检索。所有面板会话零控制台错误、零页面错误、零失败请求、零对外请求；面板会话收到的同源页面资源（DSH 文档、插件脚本、面板路由回答，含文件预览路由的回答）里不含已保存的 RAGFlow 密钥与地址、该员工的实例令牌和平台内部地址，这项检查先证明确实收到了带知识库数据的 HTML、脚本和路由回答。之后是输入区范围控件（#420）：新 Session 显示「知识库：全部」；Session 1 只选一个库后提交一条由 provider 挂起的消息，运行期间把范围改成另一个库，释放后该轮快照仍是第一个库、下一轮才用第二个库；Session 2 先发一条消息再取消全选，与 Session 1 互不影响，新建的 Session 3 仍是「全部」；浏览面板不改变范围；刷新、关闭浏览器重新登录、管理员重启实例后各 Session 的范围都恢复。对话记录里没有 `kb-scope` 文本，provider 收到的请求里没有范围或库 ID；范围会话同样零控制台错误、零页面错误、零失败请求、零对外请求，并做页面资源秘密扫描。最后是检索工具（#421）：恢复 RAGFlow 后，`proxyAfterRestore` 先只对 `dsh-team-seed-policies` 检索专用问题「在琥珀报销台报销需要上传哪些材料」作正对照（默认参数下，原问题「报销需要提交哪些材料」在该库单独检索时没有片段）；检索步骤前管理员恢复默认检索参数。新 Session 的范围设为 policies 库加一个伪造 ID，provider 让综合办公委派公文与材料写作，子 Agent 调用 `knowledge_base_search` 一次：结果为 `ok`，剔除 1 个库，所有片段都来自 policies 库，结果文本与卡片不含库 ID；在子 Agent 视图里展开折叠的那一轮和其中的「已调用工具」，点开唯一的检索卡片，看到「知识库检索：N 条结果」、剔除提示和「所属知识库：dsh-team-seed-policies」后截图（片段来源同时以原生历史为准）。接着是列出工具（#763）：同一员工新建两个根 Session，一个用 `/kb-scope` 只选 policies 库，一个保持全选；每个 Session 发一条带标记的消息，provider 让 Agent 先不带库名、再带 `dsh-team-seed-policies` 调用 `knowledge_base_list`。原生历史里恰好两次 `ok`：只选 policies 时库名恰为 `dsh-team-seed-policies`，全选时三个种子库都在列出的名称里（本机 RAGFlow 可能还有别的库）；第二次是该库的两个种子文件名，总数 2、共 1 页。结果文本和 meta 不含库 ID，会话截图 `list-files.png`，零控制台错误、零页面错误、零失败请求、零对外请求；之后 provider 的计数仍是零个带范围文本或库 ID 的请求。列出不检索。每次运行共 5 次付费检索。最后是文件区打包下载（#430）：以 uid1001 在 `/data/work` 写入两个文件（中文名的 UTF-8 文本、65536 字节固定种子二进制），在 better-sidebar 文件区多选两行，右键「压缩并下载（2 项）」，下载得到 `archive.tar.gz`；其中 GNU tar 条目恰为这两个文件，字节数与 sha256 与实例内读出的一致，实例 `/tmp` 的临时归档已释放。随后在二进制文件行上右键「下载」单独下载它（#559）：字节数与 sha256 一致，这次下载自己的 `/sidebar/file` 响应带 `content-security-policy: sandbox` 和 `attachment`，页面没有被导航走；这次导航转成下载时 Chromium 必定记一次 `net::ERR_ABORTED`，它是打包会话唯一的失败请求。provider 计数前后不变，用例结束时删除两个文件。随后打开三种旧格式（#433）：以 uid 1001 把 `platform/test/office-legacy/` 的三个样本写进 `/data/work`，分别命名为 `旧通知.doc`、`旧报表.xls`、`旧汇报.ppt`，然后在文件区逐个打开。DOC 和 PPT 在实例内转换成 PDF，各渲染 1 页；XLS 由 DSH 的浏览器表格视图打开，公式栏显示 `旧格式探针 XLS：部门`，工作表名为 `报表`。三个预览里都没有编辑或保存入口；在表格的 A1 上键入后按回车，值不变，也不进入编辑态。预览前后实例内文件的字节数和 sha256 不变，provider 计数不变，用例结束时删除三个文件。最后打开 Office 提示（#439）：以 uid 1001 在 `/data/work` 写一个 python-docx 生成的 `同写提示.docx`，先从宿主等 Document Server 的启动脚本跑完（`pgrep` 看到最后一步的 `xargs tail -F`；之前的 allfonts 会在 Document Server 自己的 `/healthcheck` 接口已返回 `true` 之后重启 docservice）。容器的 Docker 健康状态（`deploy/compose.yml` 的健康检查，与 `/healthcheck` 接口无关）另有一条时间线证据：`compose up` 之后立即开始每秒采样，每次先读 Docker 健康状态、再跑同一个 `pgrep`，在这里等待之前汇合；任何 `healthy` 样本都必须同时看到最后一步，最后一步出现之前至少有一个 `starting` 样本且其 `Health.Log` 里有失败的探测，首个 `healthy` 样本时记录的 docservice 启动次数必须等于所有 Office 用例结束后的次数（#648）。然后在实例内轮询 `/healthcheck` 接口直到返回 `true`，再在落地页的空白会话里从文件区打开它。文件由 better-sidebar 的编辑器 tab 交给 office-hints 包装的 ONLYOFFICE：编辑器上方依次显示两条提示：同写提示原文「请勿在 AI 修改此文件时同时编辑；人工修改保存完成后，再让 AI 继续处理。」和启动窗口说明「Office 服务刚启动或重启后约 2 分钟内，编辑器可能断开；如果断开，请稍后重新打开此文件，未保存的修改可能丢失。」（#648，截图里可见），没有无会话提示和加载或错误文案，容器里恰有一个指向同源 `/sidebar/onlyoffice/ds/` 的可见 iframe（只证明编辑器已挂载，不证明文档已载入）。浏览器关闭后文件的字节数和 sha256 不变，provider 计数不变，用例结束时删除文件。无会话提示在发布版 UI 里不可达，只由插件的单元测试覆盖。接着是对话里的文件链接（#760）：以 uid 1001 写入 `工作通知.docx`，员工在落地页会话里发一条带标记的消息，provider 只回复 `[工作通知.docx](工作通知.docx)` 这一个会话相对路径的链接；回合结束后点对话里渲染出的这个文件按钮（不经文件区），编辑器同样挂载、没有「无法获取编辑器配置」，观察到的每个 `/sidebar/onlyoffice/config` 请求带的 `path` 都正是 `工作通知.docx`。浏览器关闭后文件的字节数和 sha256 不变，用例结束时删除文件。Office 空闲场景之后是外部 Document Server 失效（#649）：管理员接口先读到自带模式、自带 Document Server 已配置，再保存外部地址 `http://127.0.0.1:9` 和一个随机 JWT（JWT 只出现在这次 PUT 的请求体里，不进日志、证据和截图），然后重启已被空闲停止的 A；A 容器内这个端口没有监听，检查与受管配置场景共用。以 uid 1001 写入 `外部失效.docx`，在落地页的空白会话里从文件区打开。等待编辑器落定最多 30 秒（插件加载编辑器脚本的 20 秒超时再加 10 秒），之后编辑器的位置恰好显示「打开失败」和「无法加载 ONLYOFFICE 编辑器脚本」，没有加载中文案、office-hints 的「Office 编辑器未加载」或别的失败说明，截图后输入区回到可用、文件区仍列出该文件。浏览器关闭后文件的字节数和 sha256 不变，provider 计数不变。会话的控制台错误恰好一条，是 Chromium 对 502 的资源加载失败；≥400 的响应也恰好一条，是同源 `/sidebar/onlyoffice/ds/web-apps/apps/api/documents/api.js` 的 502；失败请求也恰好一条，是对同一地址的 `GET`（Chromium 把应答 502 的脚本也记为失败请求，bf7c058 的实测如此）；页面错误、对外请求都是 0。无论成败，场景最后都把 Office 切回自带模式、读回确认、重启 A，并在 A 内轮询经代理的 `/healthcheck` 直到返回 `true`；恢复失败排在场景自身的失败之后，同样让用例失败。只实测拒绝连接时打开 DOCX 这一种情形；地址不应答时的 20 秒超时、应答的不是 Document Server，以及 XLSX、PPTX，都只依据插件 0.2.0 的源码。
   10. 排空并拆除部署、释放锁之后，再读一次种子快照，要求与开始时相同；6 个 `ragflow-rc2-*` 容器的 ID、状态与数据卷不变；`ragflow-cpu` 的 `StartedAt` 和重启次数会变（`docker start` 把重启次数清零），其他 5 个容器的 `StartedAt` 和重启次数不变。
3. 截图保存在 `reports/stack/<runId>/`。
4. 结束后，按账本精确退休本次创建的容器、网络、卷和镜像，固定名平台先排空再删除。

**选中运行 `office-knowledge`（真实模型）：**

```bash
pnpm test:stack office-knowledge
```

- 命令只接受零个或一个参数，唯一合法的参数是 `office-knowledge`。其他参数或多于一个参数是用法错误：打印 `test:stack usage: pnpm test:stack [office-knowledge]`，以非零状态退出。
- 需要环境变量 `DMXAPI_KEY`（只从环境读取，不写进私有配置文件或命令参数）。缺失或只有空白时打印 `test:stack prerequisite failed: DMXAPI_KEY is required for the office-knowledge case`，以非零状态退出。用法和密钥这两项检查都在创建运行目录、任何容器、网络、卷和浏览器之前。
- 之后照常检查第 1 节的前提、构建镜像、拉起平台，然后只跑这一条用例：不跑上面第 2 步的 4–9 小步（确定性车道），由用例自己保存模型配置和 RAGFlow 配置，也不停 `ragflow-cpu`；第 10 小步照常。同一个员工实例里有两个回合，都用预设「制度与知识检索」（`office-knowledge`）和模型 `deepseek-v4.1-flash`：
  1. 「带来源」：范围只选 `dsh-team-seed-policies`，提问「在琥珀报销台报销需要上传哪些材料」。证明检索成功、片段只来自该库，回答里每一处「来源：」后的文件名都在检索返回的片段来源里，且至少有一处。
  2. 「全不选」：范围为空。证明没有成功的检索，回答说明本轮未检索。

  每个回合发出提示之前，stderr 先写一行 `office-knowledge prompt sent <回合名>`。
- 花费：
  - 真实模型：每次运行两个回合，从第一行 `office-knowledge prompt sent` 起算一次运行。
  - 检索：「全不选」回合的检索在插件里返回 `no-scope`，不到 RAGFlow；「带来源」回合的每次检索都花 RAGFlow 测试栈的 embedding 额度，次数由模型决定，正常 1–2 次。一个回合超过 5 次时判定失败，但已经发生的检索拦不住。
- 证据：
  - 两份判定 `reports/stack/<runId>/office-knowledge-source.json` 和 `office-knowledge-none.json`；
  - 四张截图 `office-knowledge-source-scope.png`、`office-knowledge-source-answer.png`、`office-knowledge-none-scope.png`、`office-knowledge-none-answer.png`；
  - 用例打印的 `stackEvidence.officeKnowledge` 行。

  收尾时要求种子快照不变、Document Server 的卷已退休、6 个 `ragflow-rc2-*` 容器连同 `ragflow-cpu` 的 `StartedAt` 和重启次数都不变，浏览器没有控制台错误、页面错误、失败请求和对外请求。
- 不选时，驱动从传给用例进程的环境里删掉 `DMXAPI_KEY` 和内部选择变量 `DSH_TEAM_STACK_CASE`，模型请求只能到确定性 provider。
- 密钥会出现在父进程和用例进程的环境、保存模型配置的回环请求体、测试卷里的 `platform-data/platform.db` 以及员工实例的环境变量 `DSH_TEAM_MODEL_API_KEY`。平台日志会脱敏。进程组未结算或清理失败时，这些容器和卷可能仍含密钥。按下方清理规则核对账本后逐项退休。

**清理规则：**
- 资源都使用 `dsh-team` 前缀，并在创建之前写进账本，每条账本记录带着该资源的所有权标签：
  - 本次运行直接创建的镜像、探测容器、固定名平台 `dsh-team-platform`、固定名 Document Server `dsh-team-documentserver`（退休时连同它的匿名卷一起删除）、它的固定名防火墙容器 `dsh-team-documentserver-net` 和 compose 网络，带 `dsh-team.test-run=<runId>`。
  - 两种用例的测试卷 `dsh-team-test-<runId>-storage` 和持有该卷的辅助容器 `dsh-team-test-<runId>-storage-holder` 同样带运行标签。辅助容器使用本轮平台镜像，最多运行 8 小时。即使辅助容器已停止，也要保留它对卷的引用，直到确认所有使用者都已移除。不可直接操作引擎内部文件。
  - 平台为员工创建的实例资源 `dsh-team-u-<id>`、`dsh-team-home-<id>`、`dsh-team-work-<id>`、`dsh-team-net-<id>`，带 `dsh-team.user=<id>`，不带运行标签。
- 用例退场和父进程重放账本都在部署锁内先排空平台，再按排空确认的 ID 删除平台并复查 ID 和固定名称均不存在。其余已登记的使用者也须确认删除，随后只读核对所有容器的挂载，包含未登记的备份助手和已停止的容器。Docker 允许删除仅由目录绑定使用的卷，因此任何检查失败都要保留持卷容器和卷。若持卷容器本身删除失败，保留卷。
- vitest 自己结束后，它的进程组要在 2 秒内结算。没有结算、清理失败，或退休后按 `dsh-team.test-run` 标签清点仍有残留时，运行目录和账本会保留，命令以非零状态结束。按运行标签的清点看不到员工实例资源，它们由账本的精确退休删除。
- 账本保留后没有可以重新进入的退休入口，按以下顺序手工恢复：
  1. 确认这次运行的整个进程组都已不在，即入口进程不在，以 vitest 主进程为组长的进程组（forks 工作进程、docker CLI 子进程和持锁进程）也不在。例如先用 `ps -ax -o pid,pgid,command | grep -E 'scripts/test-stack.mjs|node_modules/vitest'` 找到 vitest 主进程或其工作进程所在的 PGID（工作进程与主进程同组），再确认 `ps -ax -o pid,pgid,command` 里没有这个 PGID 的进程。同时确认没有进程持有 `/tmp/dsh-team-deployment.lock`（`lsof /tmp/dsh-team-deployment.lock` 没有输出）。手工恢复期间不持有部署锁，期间不要启动任何部署入口。
  2. 若账本里有 `dsh-team-platform`，按代码的排空方式处理（`platform/test/docker-cleanup.ts` 的 `drainDeploymentPlatform`）：
     - 先 `docker inspect dsh-team-platform`。容器已不存在就跳过这一步；存在时核实它带本次 `dsh-team.test-run` 标签，不带就停止，什么都不删。
     - 状态为 `created`（从未启动）时不需要排空，直接进入第 3 步。
     - 正在运行时执行 `docker kill --signal SIGTERM <ID>`，然后 `docker wait <ID>` 必须输出 `0`。
     - 对所有不是 `created` 的情况，再用 `docker inspect` 确认 `Running=false`、`ExitCode=0`、`OOMKilled=false`。任一项不满足就停止，什么都不删。
     - 不要用 `docker stop`：它在宽限期后发 SIGKILL，强制终止不能证明平台已排空。
  3. 按容器、网络、卷、镜像的顺序，逐条处理账本列出的精确名。资源已不存在就视为已退休、跳过；存在时核对它的标签与账本同一条记录里的所有权标签一致（以账本记录为准，不要按名字推断），一致才删除，不一致就停止。
     - 账本若含测试卷或持卷容器，却缺少同次运行的平台登记，先停止并核实账本完整性。
     - 先移除平台并核实原 ID 和固定名称均已不存在，再处理持卷容器以外的登记容器。每次移除后复查，不能仅凭删除命令成功判断。
     - 用 `docker container ls --all --quiet --no-trunc` 清点，逐个用 `docker container inspect --format '{{json .Mounts}}' <ID>` 确认除已核验的持卷容器外，没有容器挂载该卷、其目录或目录下的文件。未能确认时保留持卷容器、卷和运行目录，不删除未登记的使用者。
     - 核实持卷容器挂载本次测试卷，按其 ID 移除并复查名称与 ID 均不存在后，才能继续处理网络、卷和镜像。
  4. 确认全部资源已清理后再删除运行目录。本次 `dsh-team-test-docker-*` 私有目录在运行目录内，未确认退场时保留。里面可能有私有部署配置、模型配置和含密钥的数据库备份。

  在此之前，遗留的 `dsh-team-platform` 会让下一次运行在准入时被拒绝。
- 用例停掉 `ragflow-cpu` 之后，只要 `docker stop` 已经提交，`finally` 就会重新启动它。但进程被强杀、`test-stack.mjs` 把 SIGINT/SIGTERM 转发给整个进程组，或 vitest 超时，都不会执行 `finally`，容器会停在停止状态，下一次运行的前提检查会以「RAGFlow test stack unreachable」失败。此时手工恢复：

  ```bash
  docker start ragflow-rc2-ragflow-cpu-1
  ```

  然后确认 `curl -s http://127.0.0.1:19380/api/v1/system/version` 报告 `v1.0.0-rc2`。中断时测试卷中的数据库和本次运行私有目录中的备份可能保存本机 RAGFlow 测试栈的密钥。按上面的步骤核对并清除本次运行的残留。

## 6. 证据评论格式

涉及 RAGFlow 或 Office 的 PR 合并之前，在 PR 中贴出该 PR 精确 head 上 `pnpm test:stack` 的证据评论。本机通道不新增 CI 必需检查，也不改 workflow。证据评论至少包含：

| 项 | 内容 |
| --- | --- |
| 提交 | 精确 head SHA；运行时工作树没有已跟踪的改动 |
| 命令 | `pnpm test:stack`，以及主机的 Docker Desktop 与 Compose 版本 |
| 退出码 | 命令的实际退出码 |
| 用例计数 | vitest 报告的文件数与用例数，以及用例打印的 `stackEvidence` 行 |
| 清理 | 运行目录已删除；带 `dsh-team.test-run` 标签的容器、网络、卷为 0；名字以 `dsh-team-` 开头的容器、网络、卷清单与运行前逐行相同（覆盖只带 `dsh-team.user` 的员工实例资源；`docker … --filter name=` 是子串匹配，按名字前缀筛选时容器用 `docker ps -a --format '{{.Names}}'`、网络和卷用 `--format '{{.Name}}'`，再加 `grep '^dsh-team-'`）；带运行标签的镜像清单与运行前相同；用例已断言 Document Server 容器的匿名卷在退休后不存在，运行前后的全部卷清单（`docker volume ls -q`）也逐行相同 |
| RAGFlow 测试栈 | 运行前后的 6 个 `ragflow-rc2-*` 容器 ID、状态与数据卷清单一致；只有 `ragflow-cpu` 的 `StartedAt` 和重启次数因用例自己的停启而改变（`docker start` 把重启次数清零），其他 5 个容器逐行一致 |
| 代理 | 用例打印的 `stackEvidence.proxy`：停机期间四个接口（版本、知识库、文件列表、检索；#762 的文件预览不在其中）与测试连接的结果、恢复后的版本、种子库数、文件数、检索结果与片段数、剔除数、改阈值后的结果 |
| 知识库面板 | 用例打印的 `stackEvidence.panel`：未配置、停机、恢复后各步（含文件预览与预览失败）的状态名、库数、文件数与截图名；面板会话的控制台错误、页面错误、失败请求与对外请求都是 0；页面资源秘密扫描通过（用例失败时只报针的种类与路径） |
| 检索范围控件 | 用例打印的 `stackEvidence.scope`：各步的按钮文字、选择的库数、快照的库数与截图名（`scope-default.png`、`scope-running.png`、`scope-restored.png`）；范围会话的控制台错误、页面错误、失败请求与对外请求都是 0；provider 的 `forbiddenRequests` 为 0 |
| 检索工具 | 用例打印的 `stackEvidence.search`：子 Agent 检索的结局、片段数、来源库名（取自原生历史）、剔除数、各步耗时与截图名（`search-sources.png`，子 Agent 视图里恰有一张展开的检索卡片）；provider 计数 `delegations` 与 `searches` 各为 1，`forbiddenRequests` 为 0；检索会话的控制台错误、页面错误、失败请求与对外请求都是 0 |
| 打包下载 | 用例打印的 `stackEvidence.archive`：两个条目的名字、字节数与 sha256，头部格式（`gnu`）加 `.tar.gz`，截图名 `archive-menu.png`；`single`：单文件下载的名字、字节数、sha256、`csp`（`sandbox`）、`disposition`（`attachment`）与 `aborted`（`net::ERR_ABORTED`）；打包会话的控制台错误、页面错误与对外请求都是 0，失败请求恰好是单文件下载导航那一条；provider 计数前后不变 |
| 旧格式预览 | 用例打印的 `stackEvidence.legacyPreview`：三个文件的名字、字节数、sha256 与预览类型（`office`/`excel`），DOC 和 PPT 的页数（各 1），XLS 的公式栏文字与键入后的 `{ cell, zIndex }`（值不变，`zIndex` 为 `-1`），截图 `legacy-doc.png`、`legacy-xls.png`、`legacy-xls-typed.png`、`legacy-ppt.png`；旧格式会话的控制台错误、页面错误、失败请求与对外请求都是 0（同源 `blob:` Worker 不算对外请求） |
| Document Server 启动 | 用例打印的 `stackEvidence.documentServer`：`startupMs` 从 DS 容器的 `StartedAt` 算到启动脚本跑完（allfonts 重启 docservice 之后），`spawns` 是这时 supervisord 日志里 `spawned: 'docservice'` 的次数；所有 Office 场景跑完后再数一次，必须与它相等，说明之后 docservice 没有再被拉起。`health` 是 `compose up` 起的 Docker 健康状态时间线（#648）：`samples` 样本总数、`beforeFinalStep` 未见最后一步的样本数（至少一个是 `starting` 且有失败的探测）、`healthy` 健康样本数、`finalStepMs` 与 `healthyMs` 分别是首次见到最后一步和首次 `healthy` 距 `StartedAt` 的毫秒数（前者不大于后者），`spawns` 是首次 `healthy` 时的 docservice 次数，必须等于最后的次数 |
| Command Service 可达性 | 用例打印的 `stackEvidence.commandService`，只有结果分类（`answered`/`timeout`/`refused`/`failed`）和状态码：`inside` 是在持有者里请求 `127.0.0.1:8000/command` 的正向对照，必须有应答；`outside` 是 A 的实例（uid 1001）对自己网桥上 +4 的请求：`:80/healthcheck` 回 200，`:8000/command` 3 秒内超时（`refused` 判失败，说明没有监听而不是被防火墙拦），`:80` 上的 `/command`、`/9.4.0-1/command%3F`、`/9.4.0-1/command%23`、`/9.4.0-1/coauthoring/CommandService.ashx%3F` 都回 403 |
| Office 提示 | 用例打印的 `stackEvidence.officeHints`：文件名、字节数、sha256（打开前后相同）、同写提示原文、启动窗口说明原文（`restart`，#648）与截图名 `office-hints-collab.png`（两条提示都在截图里）；Office 提示会话的页面错误、失败请求与对外请求都是 0（Document Server iframe 内的事件也计入）；控制台错误恰好是 Document Server 编辑器注册 `document_editor_service_worker.js` 时被网关 403 拒绝的那两条（网关对带 `Service-Worker` 头的请求一律拒绝），别的控制台错误都是 0；按来源放行的 unload 违规不算控制台错误，来源列在 `unloadViolations`（见表后「unload 违规放行」）；provider 计数前后不变 |
| Office 对话链接 | 用例打印的 `stackEvidence.officeHints.link`（随 Office 提示一行打印）：文件名、字节数、sha256（打开前后相同）、`paths`（config 请求带的 `path`，恰为 `['工作通知.docx']`）、截图名（`login.png`、`workbench.png`、`reply.png`、`office-link-open.png`，在 `office-link/` 下）与 `unloadViolations`；会话的页面错误、失败请求与对外请求都是 0，控制台错误恰好是 Office 提示一行所说的那两条 ServiceWorker 拒绝 |
| Office 编辑写回 | 用例打印的 `stackEvidence.officeEditor`：三个文件各自的文件名和编辑前后的字节数、sha256，`saved: true`，provider 计数增量，五次浏览器会话的截图名、错误计数和放行的 unload 违规来源 `unloadViolations`（见表后，读回对话为空），B 的同名文件 `sameName`（编辑前后的字节数、sha256，`distinctKeys: true`、`crossed: false`，`guessedKey` 是 Command Service `info` 的结果），不含 nonce 和 key：uid 1001 写入只有一段的 `编辑写回.docx`，以及取自 Document Server 镜像空白模板的 `编辑写回.xlsx`、`编辑写回.pptx`，逐个从文件区打开到 ONLYOFFICE 编辑器，键入同一个随机 nonce 并保存（表格按 Enter 提交单元格，演示点进第一张幻灯片的标题占位符）；120 秒内实例里的文件 sha256 变化、某个 XML 部件的 `t` 文本含 nonce，关闭浏览器后仍含。DOCX 与第二个员工 B 的同名、同内容 `编辑写回.docx` 同时编辑：两个编辑器都载入后才键入，两次保存都发生在两个编辑器都开着的时候，A、B 的注册表里这个文件的 key 不同。两个编辑器都载入后，再从 Document Server 网络命名空间的持有者 `dsh-team-documentserver-net` 内经回环 `127.0.0.1:80` 向 `/command` 发 `info`（#624 之后只有这个位置能用；共享的 DS JWT 由车道内存经 stdin 传入，不进 argv、日志和证据）：A、B 的 key 都回 `error: 0`、在线用户 `['dsh']`；按公开算法算的 k0，以及 `kCross`（在 B 的实例里用 B 自己的每实例密钥对 A 的 key 输入串算的 HMAC，先断言它不等于 A 的 key）都回 `error: 1`，即 Document Server 里没有这个会话，别的实例的密钥算出的 key 加入不了 A 正开着的会话；所有实例共用一个密钥时这两项检验都会失败。两个浏览器都关闭后，A、B 的文件各自只含自己的 nonce，B 的截图在 `office-editor/b/`。`busy`（#831）：两个编辑器都载入后在平台容器里跑一次 `node platform/dist/cli.js busy`，以 1 退出、按邮箱恰好列出 A、B 两行、原因都是 `编辑器打开`、用户标识互不相同；两个浏览器都关闭后每 5 秒再跑一次，120 秒内输出为空并以 0 退出，此时管理员实例列表里 A、B 仍为 `running`；证据 `busy` 为 `{ open: ['编辑器打开', '编辑器打开'], settledMs, running: 2 }`，不含邮箱和标识（探测实测结算约 4 秒）。B 一直运行到隔离场景里 B 的探测结束才停用。每个编辑会话的控制台错误是那两条 ServiceWorker 403（按来源放行的 unload 违规不算），外加至多一条 404：DS 启动时联网从插件市场装上 AI 插件，这个插件会请求上游缺失的 `translations/helpers/zh-ZH.json`。本机能联网才装得上，生产内网装不上。≥400 的响应也只能是这两处；截图 `office-editor/office-editor-<ext>-open.png`、`office-editor-<ext>-saved.png`。三个文件都保存后，另起一次对话，带读回 marker 的消息让 provider 发一次 `bash`，用同一个标准库读取器只打印三个文件共有的 nonce 形串，命令本身不含 nonce；工具结果带回 nonce，说明三个文件都读到了保存后的内容，`readBacks` 和 `readBackHits` 各加 1，检索和委派不变，读回会话的错误都是 0，截图在同一子目录。文件在场景结束时删除 |
| Office AI 改写 | 用例打印的 `stackEvidence.officeRewrite`，只有文件名、状态、字节数、sha256、计数、布尔值、毫秒数和脱敏的 `status path` 行，没有 nonce、key、提示原文或日志原文：`clean`、`unsaved` 是编辑器开着时 Agent 的 `bash` 用 python-docx 改写 `干净改写.docx`、`未保存改写.docx`（后者先键入不保存），各有 `notices`（三条插件提示各有五个布尔值：Agent 轮前是否显示、到窗口末是否出现过、保存前一刻是否显示（`atSave`）、到保存落地是否出现过、保存后提示清掉起的 15 s 静默窗口内是否出现过（`quiet`）；只有 `unsaved` 在窗口内、保存前一刻和保存落地前出现「保存未写回文件」，两个情形静默窗口内都没有提示）、`cleared`、`config`（打开、窗口后、保存后静默窗口结束时的 config 请求数：1、2、2）、`arrived`（Agent 改写后到刷新、`unsaved` 还有到「保存未写回文件」出现的毫秒数；以会话超时为上界等待，之后才开始 15 s 窗口，没等到为 `null`；毫秒数只记录，是否在上界内等到要断言：两个情形刷新都等到，只有 `unsaved` 等到「保存未写回文件」）、`reads`（改写后、保存后、关闭后的 `rewriteState`：`agent-only`、`both`、`both`，`unsaved` 未保存的 nonce 都不在；未保存的 nonce 去掉保存的 nonce 后再找（`heldApart`），因为保存时在同一处的键入可能把它拆开）（另由 `reads` 里保存后与关闭后的 sha256 断言 `closedRewrote`：两者不同，即关闭编辑器又改写了文件；#737 与 #716 的实测里每个情形都如此，各情形都断言为 true；两次实测不一致的情形只记为 `null`，不断言；这一项不单独打印）、`entries`（`/data/work` 没有新增或缺少的条目）、`allowed`、provider 增量和两次会话的截图名、错误计数与 `unloadViolations`（见表后）；`xlsx`、`pptx`（#657 A4）是编辑器开着时 Agent 的 `bash` 只用 Python 标准库 `zipfile`（用户镜像没有 openpyxl 和 python-pptx）原地改写从 Document Server 空白模板复制出的 `干净改写.xlsx`、`干净改写.pptx` 的一个 XML 部件：`xl/worksheets/sheet1.xml` 的空 `<sheetData/>` 换成 A1 单元格里的 nonce，`ppt/slides/slide1.xml` 副标题占位符的空段落里加一段 nonce（员工键入标题），锚点不是恰好一次就非零退出、文件字节不变，写回同一路径和 inode；字段和断言的事实与 `clean` 相同，截图 `office-rewrite-xlsx-open.png`、`office-rewrite-xlsx-saved.png`、`office-rewrite-pptx-open.png`、`office-rewrite-pptx-saved.png`；`unsaved-xlsx`、`unsaved-pptx`（#716）同样改写从空白模板复制出的 `未保存改写.xlsx`、`未保存改写.pptx`，但像 `unsaved` 一样先键入不保存：两次实测的事实都与 `unsaved` 相同（「保存未写回文件」在窗口内出现、保存前一刻仍显示，关闭后留下一个 forgotten 副本），字段和断言的事实也与 `unsaved` 相同，截图 `office-rewrite-unsaved-xlsx-open.png`、`-typed.png`、`-saved.png` 与 `office-rewrite-unsaved-pptx-open.png`、`-typed.png`、`-saved.png`；XLSX 的两次键入落在同一个中心单元格，保存时的键入会覆盖未保存的 nonce，留下的 nonce 无从看到，所以 `unsaved-xlsx` 的 `typed` 只是记录，不证明修改被丢弃，丢弃由刷新、被拒的保存和 forgotten 副本证明；`typing`（#652）没有 Agent 轮，provider 计数前后不变：员工在 `键入改写.docx` 里一直键入时实例里直接改写文件，`window` 是从第一次键入算起的 exec 起止、最后一次键入、过期提示首次出现与消失、dirty 变 false 的毫秒数，`notices` 是键入前、窗口末、保存后、结束时显示的提示（窗口末只有「保存未写回文件」，键入前、保存后与结束时都没有），`latched` 是到窗口末与到结束时出现过的提示（到窗口末出现过「文件已被外部修改」和「保存未写回文件」），`quietWindow` 是保存后提示清掉、上述结束时的事实读完之后重新装上锁存起 15 s 静默窗口内出现过的提示（都没有，#716），`config` 为 1、2、2、2（编辑器变干净时刷新一次），`dirty` 是 dirty 的变化与 `onRequestRefreshFile` 次数（0），`watch` 是 watch 事件按种类的计数（`change`、`saved`、`save-error` 各 1），`host` 是实例日志里保存行的计数（插件日志不进 `docker logs` 时为 `available: false`），`reads` 依次 `agent-only`、`both`、`both`，窗口内键入的内容都不在；截图 `office-rewrite-typing-open.png`、`office-rewrite-typing-window.png`、`office-rewrite-typing-saved.png`，「保存未写回文件」一栏在整个会话的截图里都被遮住 |
| Office 跨用户隔离 | 用例打印的 `stackEvidence.officeIsolation`，只有状态码、`{ error }`、连接结果和文件结果，没有任何 key、令牌或文件字节：A 自己的 config 回 200 并登记 k1、不登记 k0；第二个员工 B 在 3 秒内连不上 A 的 `:3080`，能连上自己的，B 同样登记自己的 k1、不登记 k0，B 的令牌在 B 的 file 路由回 404；`sign`：A 用自己的密钥签的令牌取来源文件，内容一致；`attack` 来自平台容器这个特权位置，不是 B 能直接站的位置，模拟 B 经 Document Server 代发的请求：A 的 config 回 403，公开常量和 B 的令牌取 file 都回 403 `invalid token: bad-signature`，k0、`kCross`（B 停用前在 B 里用 B 的密钥对 A 的 key 输入串算出，且不等于 A 的 k1）和 B 的 key 回调都回 `{ error: 1 }`，不带 JWT 回 403 `{ error: 4 }`，只有 A 的 k1 带 JWT 回调回 `{ error: 0 }`，`target` 为 `saved`；B 运行后被停用；provider 计数前后不变 |
| Office forgotten 副本 | 用例打印的 `stackEvidence.officeIsolation.forgotten`，只有请求结果（`refused`/`timeout`）、Document Server 的 `error`、列表条数、布尔值和 edit、recover 两次会话放行的 unload 违规来源 `unloadViolations: { edit, recover }`（见表后），没有任何 key、JWT 或文件字节：A 在 uid1001 写入的 `忘记恢复.docx` 里键入 nonce 不保存，随后改动文件 mtime，强制保存和会话关闭时的保存都被插件的过期检查拒绝，编辑只留在 Document Server 的 forgotten 存储里；`positive`：从 Document Server 网络命名空间的持有者经回环（JWT 经 stdin）发 `getForgottenList`，能看到 A 注册表里的那个 key；`attack`：B 在自己容器里（uid1001，JWT 取自 B 的受管覆盖层）对自己网桥上的 +4 `:80` 和插件代理依次发 `getForgottenList`、`getForgotten`，最后发 `deleteForgotten`，覆盖 `/command`、`/coauthoring/CommandService.ashx`、大小写、尾斜杠、`/9.4.0-1/` 版本前缀及其 `%3F`/`%23` 编码后缀和伪造的 `X-Forwarded-For`，全部 403，+4 `:8000` 在 3 秒内超时；B 看不到 key、拿不到下载地址、删不掉副本；`present`：攻击之后副本仍在；`recovered`：mtime 还原后 A 重新打开该文件，文件里有 A 失败前的 nonce |
| Office 受管配置 | 用例打印的 `stackEvidence.officeProfile`，只含状态码、`{ error }`、布尔值和健康检查正文，没有任何 key、密钥或改写值：员工在自己的 Web profile 里加一行 ONLYOFFICE 配置，把 `documentServerUrl` 改成 A 容器内没有监听的 `127.0.0.1:9`，把 `jwtSecret` 改成随机值，然后管理员重启 A。重启后改写行仍在 profile 里，但经代理的 Document Server 健康检查回 200 `true`；从平台容器发两次未登记 key 的回调，覆盖层密钥签的 JWT 回 `{ error: 1 }`，改写密钥签的回 403 `{ error: 4 }`，说明生效的仍是覆盖层的两个值。重启前登记的 key 仍在注册表里，同一文件按新的每实例密钥推出的 key 与它不同。profile 最后按原始字节还原；provider 计数前后不变 |
| Office 空闲 | 用例打印的 `stackEvidence.officeIdle`：`held`（`heldMs` 为两次读取实例行之间实测的毫秒数，`status: running`、`restarted: false`、`idleStops: 0`），`file` 为 `编辑写回.docx` 编辑前后的字节数和 sha256，`editor` 为编辑会话的截图名、错误计数和 `unloadViolations`（见表后），`stopped`（`stoppedMs`、`reason: idle`），`fonts` 为 `{ files, families }`，即运营方字体文件数，以及在编辑器字体表里命中的 family（去重排序），`restored: true` 为车道结束后读回的运行配置与车道开始前的快照完全一致，不含 nonce 和 key：打开编辑器前在 DS 容器里用 `fc-scan` 列出运营方字体目录的文件和 family；编辑器载入后、保持开始前读编辑器 frame 的字体表 `AscFonts.g_font_infos`，每个文件至少有一个 family 在表中，字体检查通过后管理员才把空闲分钟数调到 1，字体检查失败时运行配置不变；A 开着工作台和其中的 DOCX 编辑器（保活不归因到编辑器：#657 C2 实测只开工作台、不开编辑器同样保持 210 秒，A 仍为 `running`、没有空闲停止，期间没有 Document Server 连接；工作台自己的两条 WebSocket、一条 SSE 和约每秒一次的 `/sidebar/api` 请求就足以保活。用户已接受为残余）；编辑器载入后保持 210 秒，前后读管理员实例列表，A 一直是 `running`、`lastStartedAt` 不变，也没有新的 `instance.stopped` 审计；随后同一会话键入新 nonce、保存并写回，截图在 `office-idle/`。210 秒大于空闲停止的最坏界：平台每 60 秒扫一次，最后一个连接关闭后最多三个扫描周期（180 秒）再加停止本身的耗时。正向对照：浏览器关闭、文件删除后，240 秒内（每 5 秒读一次）A 被空闲停止，`instance.stopped` 审计恰好新增一条，`details` 为 `{ reason: 'idle' }`、`actorEmail` 为 null，证明扫描在跑、分钟数生效。场景开始前管理员读一次运行配置作快照，结束时整体恢复空闲分钟数后再读回，与快照逐字段相等 |
| Office 外部失效 | 用例打印的 `stackEvidence.officeExternal`，不含 JWT：`keys` 为 `['loadFailed', 'errApi']`，即面板上「打开失败」「无法加载 ONLYOFFICE 编辑器脚本」在插件 0.2.0 `locales.ts` 里的键；`hints` 为面板上方显示的 office-hints 提示种类；`failureMs` 为从点击文件行到编辑器落定的毫秒数（等待上限 30 秒，轮询可能多出一次）；`file` 为 `外部失效.docx` 的名字、字节数和 sha256，打开前后相同；`consoleErrors`、`responses` 与 `failedRequests` 恰好是那一组 502：一条控制台错误、一条 502 响应、一条对同一 `api.js` 地址的失败 `GET`；`browser` 为截图名 `office-external-failed.png`、错误计数和 `unloadViolations`（编辑器没有加载，为空）；`restored` 为 `{ config: 'bundled', healthcheck: true }`，即自带模式已读回、A 重启后经代理的 `/healthcheck` 回 `true` |
| 备份与恢复 | 通过断言和 `backup-restore` 步骤日志核验。脚本失败与平台重连失败同时出现时保留操作、退出状态、可确定的阶段和原因及重连失败，未知原因记为 `unknown`，不回显原始 stderr。栈车道的 compose 也启用部署目录（私有目录下的 `deployment/`，`assets/fonts` 是指向仓库的符号链接），脚本从平台容器的 Compose 标签（`working_dir`、`config_files`、项目名）找到它，以 `/bin/dash` 运行（#832，32.3）；每次运行脚本前检查卷、辅助容器、目录权限和同路径绑定，恢复前另核对备份中的两个路径。只将引擎内这两条路径的 `mkdir -p` 送到辅助容器里真实执行，部署文件仍在本机写入。每次运行脚本前先只读列出宿主上带 `dsh-team.user` 标签的容器、`dsh-team-home-*`/`dsh-team-work-*` 卷和 `dsh-team-net-*` 网络，有不属于本次运行平台账户列表的（管理员接口 `/_platform/api/admin/users` 的全部分页，含已停用的 `knowledge@` 员工，停用不删卷；例如开发者自己 `pnpm dev` 的平台留下的资源就不在其中），就拒绝运行并指名。拒绝：在 `busy` 的同一位置、两个编辑器都开着时跑一次 `deploy/backup.sh`：以 1 退出，stderr 恰为按邮箱排序的 A、B 两行 `编辑器打开` 加固定的最后一行，平台、Document Server、其网络命名空间持有者和运行中实例的容器标识与 `StartedAt` 前后相同，备份目录为空。往返在车道最后（平台一停，容器里的确定性模型替身就没了）：先做原来车道末尾的两项 docservice 启动次数检查（往返会重启 Document Server）；A 写入 `备份恢复副本.docx`，按 forgotten 车道的做法键入不保存、改 mtime，留下一个新的 forgotten 副本，等 15 秒落定后记下副本每个文件的 sha256 和修改时间（纳秒）、Document Server 的容器标识和三个匿名卷名、A 工作区所有文件的摘要；每 5 秒跑一次 `busy`，120 秒内以 0 退出且没有输出；备份（stdout 恰为 `backup: wrote <目录>`）→ 从宿主机通过原发布端口收到平台 HTTP 应答 → 删掉副本并确认为 0 → 恢复（stdout 恰为 `restore: restored <目录>`）→ 管理员重启 A → 经 A 的代理等 Document Server 就绪；副本逐文件回到原样，Document Server 容器和匿名卷不变，没有残留的 `dsh-team-backup-*` 辅助容器，A 的工作区摘要不变。最后删除副本和文件 |
| 凭据 | 运行日志中没有密钥 |

unload 违规放行（#671，用户 2026-11-23 决定）：Chromium 158 起，ONLYOFFICE 9.4.0 每次注册 `unload` 都报控制台错误 `Permissions policy violation: unload is not allowed in this document.`；实测未保存的修改不受影响。这条报告只在同时满足三个条件时不算控制台错误：来源在平台自身的 origin 上；路径是 `/sidebar/onlyoffice/ds/9.4.0-<hash>/` 下表中的脚本；行号是表中该脚本的行号（Playwright `location().line`，从 0 起）。放行的报告以 `<脚本>:<行号>` 记入该会话的 `unloadViolations`，不限次数；Office 提示、编辑写回、AI 改写、空闲、外部失效与 forgotten 的证据行打印这个列表。

| 脚本 | 行号 | 会话 |
| --- | --- | --- |
| `web-apps/apps/documenteditor/main/app/controller/Main.js` | 2145 | DOCX |
| `web-apps/apps/spreadsheeteditor/main/app/controller/Main.js` | 1785 | XLSX |
| `web-apps/apps/presentationeditor/main/app/controller/Main.js` | 1638 | PPTX |
| `sdkjs/cell/sdk-all.js` | 465226 | XLSX，每次重新拉取时再报 |
| `sdkjs-plugins/v1/plugins.js` | 39 | 每个编辑器 |

同一文本来自其他脚本、行号、版本或 origin，仍计入控制台错误，由各场景原有的白名单拒绝；Document Server 升级后要重新实测、重新决定。Chromium 158（Playwright 1.65）在编辑器、forgotten、改写和 idle 会话报这条；hints 会话只在关闭前编辑器已注册时报（d721634 的 exact-head 运行为空，此前的测量运行有）；external 会话不报。

最后注明：本机 arm64 结果只作功能证据，不代表 amd64 生产环境，也不作隔离证据。
