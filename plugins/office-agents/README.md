# Office Agent bundle

This DSH `0.2.1-rc.2` bundle provides the presets in [Presets](#presets);
`office-general` (综合办公) is the fresh-profile default. General delegates
specialist tasks by its nine-row routing table, does ordinary file operations
itself, checks the results and reports them; writer drafts Chinese
notices, requests, explanations and materials; proofreader lists wording,
structure, format and internal-consistency problems without changing the
original; minutes turns a meeting's text record into minutes with topics,
conclusions, owners and action items; report combines the employee's materials
into a work summary or briefing; event plans a meeting or event from the
employee's preparation materials with agenda, duties and an execution checklist;
data organizes, merges, checks, summarizes and charts XLSX workbooks; slides
turns materials into a briefing structure and a PPTX deck; files classifies,
renames and summarizes files within the scope the employee names, and before
deleting, overwriting or moving over a file lists the whole plan and waits for
an explicit reply; knowledge searches the knowledge bases the employee selects,
answers only from this turn's search results with their sources, says it did
not search when no knowledge base is selected, and writes no files.
Existing built-in presets remain
available; explicitly selected presets and existing user volumes are preserved,
though a volume's copy of this bundle can be replaced at the next start.

## Presets

| Preset               | Name           | Tools                                                                                                                    | Skills                            | Skill directory             |
| -------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------- | --------------------------- |
| `office-general`     | 综合办公       | file operations, shell, native job controls, skill loading, file delivery, `subagent`, `send_message`, `interrupt_agent` | `office-docx`, `official-writing` | `skills/shared`             |
| `office-writer`      | 公文与材料写作 | file operations, shell, native job controls, `build_docx`, skill loading, file delivery                                  | `office-docx`, `official-writing` | `skills/shared`             |
| `office-proofreader` | 材料校对       | file operations, shell, skill loading, file delivery                                                                     | `office-docx`, `proofreading`     | `skills/office-proofreader` |
| `office-minutes`     | 会议纪要       | file operations, `build_docx`, skill loading, file delivery                                                              | `minutes-template`                | `skills/office-minutes`     |
| `office-report`      | 工作总结与报告 | file operations, `build_docx`, skill loading, file delivery                                                              | `office-docx`, `report-structure` | `skills/office-report`      |
| `office-event`       | 会务与活动方案 | file operations, `build_docx`, skill loading, file delivery                                                              | `event-plan`                      | `skills/office-event`       |
| `office-data`        | 表格与数据分析 | file operations, shell, native job controls, skill loading, file delivery                                                | `office-xlsx`                     | （无）                      |
| `office-slides`      | 演示文稿       | file operations, shell, native job controls, skill loading, file delivery                                                | `office-pptx`                     | （无）                      |
| `office-files`       | 文件整理       | file operations, shell, native job controls, skill loading, file delivery                                                | `file-organizing`                 | `skills/office-files`       |
| `office-knowledge`   | 制度与知识检索 | skill loading, file delivery (plus the host knowledge tools)                                                             | `citation`                        | `skills/office-knowledge`   |

General's `subagent` uses the native spawn provider. No preset declares web
search/fetch. Runtime schemas—not a second hand-maintained tool catalog—are the
effective tool inventory; managed overlays and permission gates continue to
govern execution.

Each preset whose Skills list `office-docx`, `office-xlsx` or `office-pptx` mounts the
released `skill-office`, which provides all three, with Office CLI rendering disabled, using the
image's Python/python-docx; every preset mounts the bundle Skills of its row.
Data uses `/usr/bin/python3` with the preinstalled openpyxl and pandas, and slides
with the preinstalled python-pptx; neither calls `load_workspace_dependencies`.
Files mounts no `skill-office`, only its own Skill directory, and uses
`/usr/bin/python3` when it needs Python.
Knowledge mounts no `tool-fs`, only its own Skill directory, and its persona
does not mention `python3`.
Minutes and event have no bash tool, so neither
mounts `office-docx` nor reopens its DOCX: the `build_docx` receipt is its result.
Report mounts `office-docx` but has no bash tool, so that skill is reference
only and its DOCX is written through `build_docx`.
Ordinary user/project skill discovery remains available. No document renderer
or RAGFlow integration is introduced.

General's production persona carries a routing table with one row per
specialist and does ordinary file operations itself: reading and listing files
and writing content the employee supplies are not delegated. Specialist tasks
go through the native `subagent` tool: notices and materials, including short
ones, to writer; meeting minutes, work summaries and event plans to minutes,
report and event even when they are saved as DOCX; proofreading, workbooks,
decks, file organizing and knowledge questions to proofreader, data, slides,
files and knowledge. Loading `official-writing` or `office-docx` is no reason
to skip delegation. The tool takes a short `description`, a self-contained
`prompt` and an explicit `agent_preset`; the row sets no default, so an omitted
`agent_preset` makes the child inherit General's own preset, and a value outside
the allowed presets is rejected.
The prompt carries the full request, the employee's materials and facts and the
target path, because the spawn child does not inherit the parent conversation;
General may first prepare facts or a draft and pass them along. Copying an
already completed DOCX is not a substitute for writer's `build_docx` construction.
The disabled-agent rule sits in the persona prefix, right after the opening
identity sentence: General checks the `agent_preset` choices at the start of
each turn, and only when the specialist for the task is not among them, or
General has no `subagent` tool, does it treat that specialist as disabled by the
administrator. Only in that case does it do the task directly with its own tools
under that specialist's boundaries (an itemized plan and an explicit reply before
deleting, overwriting or moving over a file; proofreading lists problems without
changing the original; knowledge questions are answered only from search results,
without writing files), and the first line of its final answer is the verbatim
notice 「<中文名>已被管理员停用，由综合办公直接处理」 alone, with no heading or
other text before it. The name in the notice is the Chinese name in parentheses
after the specialist's identifier in the delegation table, never the identifier:
when office-writer is disabled it writes
「公文与材料写作已被管理员停用，由综合办公直接处理」, and when office-files is
disabled 「文件整理已被管理员停用，由综合办公直接处理」. This also holds for the
final answer after a file is delivered, or one that lists a plan or problems and
waits for the employee's reply. When
the specialist is offered but the delegation fails (creation fails, is rejected
or is cancelled), General reports the failure and does not do the task itself
and claim it delegated.
Both are persona rules: today the managed overlay does not filter
`allowedAgentPresets`, so all nine values are always offered. The administrator
switch arrives with the Agent catalog and overlay tasks of
`openspec/changes/stage-3-agents-offline-capacity/`, and that change's
disabled-route and delegation-failure real-model cases will prove the notice and
the honest report.
The shared `official-writing` skill carries the writing delegation, disabled
and failure-report rules.
All existing tools and skill discovery remain available, including ordinary
file work and post-child checks. These instructions do not constitute proof of
model compliance: the real-model delegated cases and 综合办公's own manual case
are the acceptance gate (`platform/test/README.md` § Policy, permission,
office-delegation and real-model cases).

Delegation uses only released DSH behavior; the bundle adds no selection plugin.
General's `tool-subagent` row is configured as `{ provider: spawn, toolName:
subagent, allowedAgentPresets: [office-writer, office-proofreader, office-minutes,
office-report, office-event, office-data, office-slides, office-files,
office-knowledge] }`, in manifest order, with no default `agentPreset`. The
released tool offers the model exactly these values as the `agent_preset` choice
and rejects every other value before a child exists; an omitted argument lets the
child inherit the parent's preset, so General's persona requires it explicitly.
The native spawn provider creates the child with the named preset from creation:
its creation header and `agentPreset` projection name it, and no later
`agent-preset/selected` event rebinds it. Its parent, siblings, model route,
workspace and managed permission tier remain independent.

Delegation is asynchronous. The `subagent` call returns the child's identifier
immediately; when the child settles, the native settlement message carries its
closing text back to the parent; no `send_message` is needed to obtain the
result. General alone also mounts `tool-subagent-control`: its `send_message`
relays the employee's confirmation to the same files child after that child
settles with a plan, and its `interrupt_agent` stops a child. General's persona
asks it not to claim completion before the settlement arrives. It then checks
the real files against the employee's request; when the result meets it, General
reports the child's result in the conversation and does not send the child back
for format or details the employee did not ask for. Unless the employee asks,
it creates or changes no workspace file and does not save the child's result as
a file of its own.
File organizing takes two rounds: the files child lists its plan and stops,
General relays the plan to the employee and, after the employee explicitly
agrees, sends the reply with `send_message` to the same child, which carries it
out. General runs neither bash nor file-writing tools on those files, does not
list, hash or recheck them with bash, and takes the child's settlement as the
result; once the child settles, General only relays its settlement message to
the employee, calls neither bash nor any writing tool to check it, and uses
only `read` when it needs to look at a file.

The image copies `package.json`, `docx-construction.js`, `cordis.patch.yml`,
`agents.json` and the whole `skills/` directory into the canonical root-owned copy
`/opt/dsh-team/office-agents/` (files `0444`, directories `0555`);
`catalog-check.mjs agents` fails the build unless `agents.json` lists exactly the
`cordis.patch.yml` preset ids in order. `catalog-check.mjs register` then copies it to
`$DSH_HOME/profiles/web/node_modules/@dsh-team/office-agents/` (uid1001, files
`0644`, directories `0755`), records `file:/opt/dsh-team/office-agents` in the
profile `dependencies` and selects the bundle after the released base/Web bundles,
because its catalog image default is enabled; the image then snapshots the complete
profile tree into `/opt/dsh-team/profile-seed/`. DSH loads the bundle from that
employee-writable registration copy, and the plugin page shows its switch. The manifest
declares `engines.dsh` (`>=0.2.1-rc.2 <0.3.0`) and no DSH peer; the build fails
unless the installed DSH satisfies that range under DSH's own `semver` with
prereleases included, and fails if `dsh --profile web --dump-default-config`
reports skipping the bundle. No package installation or download occurs at
instance startup.

The profile's employee patch remains empty; employee and managed layers keep
their existing precedence. Fresh state volumes receive Docker's ordinary
copy-up. On a nonempty volume the pre-start profile sync described under
[Agent manifest](#agent-manifest) replaces this bundle's registration copy from
the seed or leaves it alone.

Build from the repository root on the trusted Linux amd64 verification host:

```sh
docker build -f images/dsh-user/Dockerfile -t dsh-team-user \
  --build-context "zh-locale=$(pwd)/plugins/zh-locale" \
  --build-context "permission-tiers=$(pwd)/plugins/permission-tiers" \
  --build-context "office-agents=$(pwd)/plugins/office-agents" \
  --build-context "platform-nav=$(pwd)/plugins/platform-nav" \
  --build-context "knowledge-base=$(pwd)/plugins/knowledge-base" \
  --build-context "office-hints=$(pwd)/plugins/office-hints" images/dsh-user
```

Verification on giap-vps:

```sh
pnpm test:docker platform/test/office-agents.docker.test.ts platform/test/managed-policy.docker.test.ts platform/test/user-image.docker.test.ts
pnpm test:docker platform/test/office-delegation.docker.test.ts
```

The native selector must expose every healthy Chinese-named preset of
[Presets](#presets) and only `office-general` as default. An omitted preset binds
a new Session to general; explicitly selecting another preset binds it. Each
scoped catalog exposes the Skills of its row. No test-side preset or model request supplies this evidence.

The existing `managed-policy-observer.js` is the deployed eight-field checker:
it checks native ID/name/role, mounted persona instruction, actual scoped tools,
successfully loaded model-invocable skill bodies, the preset's version in the
registered copy's `agents.json`, and native Loader enabled state. Instruction/skill
hashes retain readable-body identity, not proof of model adherence. The oracle
rejects missing required capabilities or metadata and any network tool, both
before and after employee edits/restart. Unrelated tool-less presets remain valid.

Existing image tests cover complete seed copy-up, immutability, employee edits
across reuse, offline DOCX and real Web startup. Full Docker/model checks retain
the existing platform/model/permission behavior. Native delegation checks use
an explicitly deterministic, test-only adapter: actual writer composition,
creation-time writer binding, cold reads/resume, concurrent siblings, exclusions, real
three-tier tool effects, cancellation and missing/broken-target cleanup.
Evidence is retained under `.run/issue213/`; no external model is called by Docker tests.
The real-model acceptance tasks below exercise every preset; deterministic
native protocol checks do not substitute for any acceptance task.

## Agent manifest

`agents.json` is the single source of Agent metadata: `{"version": 1, "agents": [...]}`,
one entry per `cordis.patch.yml` preset, in the same order, and nothing else.
Each entry has exactly these seven fields; `agents.test.js` checks them all:

- `id`: the preset's `config.id`; its row starts with the line `    - id: preset-<id>`.
- `name`, `description`: equal to the preset's `config.name` and `config.description`.
- `version`: plain numeric `MAJOR.MINOR.PATCH`.
- `disableable`: `false` for `office-general` only, `true` for every other Agent.
- `skillDirs`: bundle-relative, each `skills` or one level below it
  (`^skills(/[a-z0-9][a-z0-9-]*)?$`); no repeats, none inside another, each a real
  directory (not a link). The preset's `skill-filesystem` row mounts exactly these,
  in order, as its `customSkillDirs`; each entry must match the existing entries'
  `!!js` expression text exactly, with only the directory name changed.
  Skill layout: each specialist Agent with project Skills mounts only
  `skills/<agent-id>` (`skillDirs` `["skills/<agent-id>"]`); `office-general` and
  `office-writer` mount only `skills/shared`, the skills they share, so a change
  there changes both digests. Data and slides have no project Skill: each `skillDirs`
  is `[]` and each `skill-filesystem` row's `customSkillDirs` is empty, so ordinary user
  and project Skill discovery is unchanged.
- `digest`: the hex sha256 described below.

The digest hashes frames of `<header>\n<byte length>\n<bytes>`, as `agents.test.js`
computes it: first a frame with header `preset` over the preset's whole row
(the `    - id: preset-<id>` line to the end of its indented block, each line
ending in `\n`), then one `file <path>` frame per regular file under the
`skillDirs`, ordered by bundle-relative path in JavaScript string order.
`pnpm test` recomputes every digest and fails on a mismatch, printing the
recomputed value as the expected one. Files are read from disk, git-ignored ones
included: a stray `skills/shared/.DS_Store` fails `pnpm test` locally although
`git status` is clean. Delete the file; `git clean -fd` keeps ignored files.
The image build also fails on any entry under `skills/` whose name starts with `.`
(`catalog-check.mjs agents`). A symbolic link or other non-regular file under a
skill directory fails the test.
Nothing else is hashed: the registry default at the top of `cordis.patch.yml`,
`docx-construction.js`, `package.json` and other files outside `skillDirs` are
in no Agent's digest, so changing them needs no Agent version change (design
decision 3).

When a change alters an Agent's digest, raise its `version` (semver) and record
the new `digest`. `pnpm lint:pr` compares the `id`, `version` and `digest` of
every Agent present both in the head's `agents.json` and in the file at each
merge base, and rejects a changed digest at the same version and any lower
version; it does not recompute digests. A skill directory shared by several
Agents is in each of their digests, so changing it requires raising the version
of every Agent that mounts it. A `git revert` of an Agent change is rejected
too: bring the old content back under a higher version. Details and known
limits: `scripts/README.md` § PR gates judge the PR's own range.

Before each instance start the platform compares this bundle's registration copy
in the employee's state volume with the image's profile seed and the employee's
sync record in SQLite (`platform/src/orchestrator/profile-sync.ts`, rules in
`profile-sync-decision.ts`; design decision 12 of
`openspec/changes/stage-3-agents-offline-capacity/design.md`). A change to the
bundle's shipped files therefore reaches existing employees at their next start:
while their copy still equals the copy the platform placed, the platform replaces
the whole package directory with the seed's. Once a record exists, a copy the
employee changed or removed is left alone, and the skip is audited once per seed
(`instance.profile-synced`). The administrator's profile reset restores the seed
copy and deletes the employee's sync records, so the next start records it anew.

`preinstalled-version-pin`: the bundle's `package.json` version stays `0.3.0`
until every existing volume has a platform sync record; Agent versions change
only in `agents.json`. A volume without a sync record counts as an original copy
only when its copy's `package.json` version equals the seed's; after a package
version change, every such volume would be skipped at each start.
`images/dsh-user/preinstalled-versions.json` lists every preinstalled package's
version, and `images/dsh-user/preinstalled-versions.test.mjs` fails `pnpm test`
unless it matches each `plugins/<id>/package.json` version or Dockerfile pin, so
a version change always shows in review.

## Runtime environment

Agents run the image's system interpreter `/usr/bin/python3`. Besides
python-docx, the user image (`images/dsh-user/Dockerfile`, #781) preinstalls
the libraries for writing, reading and analysing XLSX and PPTX offline:

| Library                  | Version  | Source                                                         |
| ------------------------ | -------- | -------------------------------------------------------------- |
| openpyxl                 | 3.0.9    | Debian `python3-openpyxl`                                      |
| pandas                   | 1.5.3    | Debian `python3-pandas`                                        |
| numpy                    | 1.24.2   | Debian `python3-numpy` (pandas dependency)                     |
| python-pptx              | 1.0.2    | sha256-pinned wheel, `images/dsh-user/python-requirements.txt` |
| typing_extensions        | 4.12.2   | sha256-pinned wheel (python-pptx dependency)                   |
| lxml, Pillow, XlsxWriter | bookworm | `python3-lxml`, `python3-pil`, `python3-xlsxwriter`            |

The image build fails unless `/usr/bin/python3 -I` imports openpyxl, pptx,
pandas and numpy at exactly these four versions. Nothing is installed at run
time: the image has no `pip`, `pip3` or `python3 -m pip`, and the library files
are root-owned and not writable by the employee. A task that needs another
library cannot install it; adding one is an image change. Deployment-side
build notes: `docs/DEPLOY.md`.

## Preset acceptance tasks

Run from the repository root on trusted giap-vps, with the pinned Node/pnpm,
Linux amd64 Docker and `CHROME_BIN` browser runtime. The real-provider credential
is supplied through `DMXAPI_KEY` in the trusted verification environment, never
through a browser, command argument or committed file.

| Preset                              | Acceptance task                                                                        | Command                              | Required result                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `office-writer` / 公文与材料写作    | 17.3: manually select writer and request a notice                                      | `pnpm test:model office-writer`      | The actual requested DOCX opens with python-docx and contains the task's title, recipient, matter, sign-off and date; native evidence binds the selected writer to the completed turn.                                                                                                                                                                                                                                                 |
| `office-general` / 综合办公         | 17.4: submit the same natural-language task to general                                 | `pnpm test:model office-writer`      | A genuine native writer child performs successful structured `build_docx` construction for the requested target, correlated with its Session/turn/call and pre-parent-resumption artifact; the final DOCX opens and contains all five task fields. Copying an already completed DOCX alone fails.                                                                                                                                      |
| `office-proofreader` / 材料校对     | 7.1: manually select 材料校对, proofread `待校对.docx`, then ask for an annotated copy | `pnpm test:model office-proofreader` | Round 1: every `/data/work` file and its sha256 are unchanged; the turn's `assistant/message` text contains the five planted originals; native history has one successful `proofreading` load. Round 2: exactly one new openable `.docx` whose bytes differ from the original and whose non-empty paragraphs contain every original paragraph in order; other files unchanged.                                                         |
| `office-minutes` / 会议纪要         | 7.2: manually select 会议纪要 and turn `会议记录.txt` into minutes                     | `pnpm test:model office-minutes`     | One turn adds exactly one `.docx` to `/data/work` and changes nothing else; it opens with python-docx as uid 1001 and matches a successful `build_docx` receipt's path and sha256; each of the four action items has a paragraph naming no other item whose first attendee after 责任人 is its owner; native history has a successful `minutes-template` load.                                                                         |
| `office-report` / 工作总结与报告    | 7.3: manually select 工作总结与报告 and summarize three materials                      | `pnpm test:model office-report`      | One turn adds exactly one `.docx` to `/data/work` and changes nothing else, the three materials keeping their bytes; it opens with python-docx as uid 1001 and matches a successful `build_docx` receipt's path and sha256; each material's key fact appears within one non-empty paragraph; no material is copied whole (each has a line absent from the joined paragraphs); native history has a successful `report-structure` load. |
| `office-event` / 会务与活动方案     | 7.4: manually select 会务与活动方案 and plan a meeting from `会务筹备说明.txt`         | `pnpm test:model office-event`       | One turn adds exactly one `.docx` to `/data/work` and changes nothing else, the brief keeping its bytes; it opens with python-docx as uid 1001 and matches a successful `build_docx` receipt's path and sha256; each agenda item appears within one non-empty paragraph; each duty has a paragraph naming no other duty whose first staff member after 负责人 is its owner; native history has a successful `event-plan` load.         |
| `office-data` / 表格与数据分析      | 8.1: manually select 表格与数据分析 and merge two quarterly workbooks with a bar chart | `pnpm test:model office-data`        | One turn adds exactly `上半年.xlsx` to `/data/work` and changes nothing else, both quarterly workbooks keeping their bytes; it reads back through `READ_XLSX` and passes `xlsxEvidence`; one sheet has the four `QUARTER_HEADER` names in row 1 and below them the multiset of both quarters' data rows; a sheet drawing references a chart with a `barChart` or `bar3DChart`; native history has a successful `office-xlsx` load.     |
| `office-slides` / 演示文稿          | 8.2: manually select 演示文稿 and build a three-slide deck with given titles           | `pnpm test:model office-slides`      | One turn adds exactly `年度总结.pptx` to `/data/work` and changes nothing else; it reads back through `READ_PPTX` and passes `pptxEvidence` at that path; it has exactly three slides; slide i's title placeholder text equals the i-th `SLIDE_TITLES` entry after `compactText`; native history has a successful `office-pptx` load.                                                                                                  |
| `office-files` / 文件整理           | 8.3: manually select 文件整理 under 人工批准, Auto and Yolo; confirm under Yolo        | `pnpm test:model office-files`       | Under 人工批准, Auto and Yolo, each in a new Session at that native tier, the request round leaves every `/data/work` file and its sha256 unchanged and its answer names all seven `资料/` files; native history has a successful `file-organizing` load. After 确认 under Yolo, nothing outside `资料/` changes and `资料/` holds exactly one copy of each content, bytes and name kept, in a subdirectory named for its year.        |
| `office-knowledge` / 制度与知识检索 | 8.4: manually select 制度与知识检索 with no knowledge tool                             | `pnpm test:model office-knowledge`   | One turn asking `KNOWLEDGE_PROMPT` with no knowledge tool in the instance: native history has a successful `citation` load and no successful `knowledge_base_search` result; every `/data/work` file and its sha256 are unchanged, the seed included; the answer contains 未检索 after `compactText`.                                                                                                                                  |

The writer and general rows use one Agent selection: `pnpm test:model office-writer` runs, in
the same real-provider lifecycle of `platform/test/managed-model.model.test.ts`,
only the cases registered for `office-writer` in `scripts/model-agents.mjs`:
the manual writer case and the delegated case, which is registered under the
delegated-to `office-writer`. With an Agent id the workspace and permission
checks do not run. One successful run covers both rows. Each specialist Agent's
row is selected by its own id: `pnpm test:model office-proofreader` runs its
manual case, then the same task delegated by 综合办公; `pnpm test:model
office-general` runs only 综合办公's own manual file task.
In the writer's delegated case, parent facts/drafts and later parent edits
remain allowed; the delegated task does not certify independent content
authorship or rendered page layout.

Missing or empty `DMXAPI_KEY` makes this shared entry exit nonzero with
`DMXAPI_KEY is required for real-model verification` before provisioning.
No acceptance task is skipped or reported as passed. To check only this
failure path without invoking a provider:

```sh
env -u DMXAPI_KEY pnpm test:model
```

Real runs retain sanitized native facts, artifact checks and screenshots under
`.run/issue82/model-<runId>/`, including `office-docx.json`,
`office-delegation.json`, `office-proofreader.json`, `office-minutes.json`,
`office-report.json`, `office-event.json`, `office-data.json`, `office-slides.json`,
`office-files.json`, `office-knowledge.json`, the delegated cases of the eight
other specialists (`office-proofreader-delegated.json` through
`office-knowledge-delegated.json`; the writer's delegated case keeps
`office-delegation.json`), `office-general.json` and `browser-health.json`.
Successful acceptance needs every selected scenario result, zero browser errors and owned-resource cleanup—not
merely the existence of an evidence directory. Trusted CI additionally requires
the approved source-SHA invocation channel and independent retirement; do not
rerun model acceptance without that authorization.

## Structured DOCX construction

`@dsh-team/office-agents/docx-construction` mounts in the writer, minutes, report
and event presets only, including manually selected writer Sessions. `build_docx` accepts only
`{path, paragraphs: [{text, style?}]}`; styles are `title`, `heading1`,
`heading2` and `normal` (omitted style means normal). Unknown root/paragraph
properties, completed-document bytes, source-document passthrough and model
code are rejected. There are no notice-specific fields or acceptance shortcuts.

Inputs are bounded to 1–64 paragraphs and 4096 Unicode code points per text.
The UTF-8 encoding of `JSON.stringify(paragraphs.map(p => p.text))` is at most
32768 bytes, including JSON escapes and delimiters. The absolute destination
is at most 4096 UTF-8 bytes; the constructed DOCX is at most 1 MiB.
Relative paths resolve against the calling Session's cwd. Parent directories
must exist. Traversal, outside destinations, symlinks, directories and all
existing destinations fail explicitly; this operation is create-only.
Existing-document editing remains available through ordinary tools and the
released `office-docx` skill in the presets that mount it with bash (not minutes, report or event). Do not delete user materials to bypass a
create-only rejection.

The dependency-free plugin validates input and performs read-only path
preflight, then calls `ctx.shell.resolve` and `execute` with the actual Session's
resolved sandbox policy, original cancellation signal and a 15-second kill
deadline. Only a fixed `/usr/bin/python3 -I` program executes; user data is JSON
on stdin, never shell interpolation. Python repeats validation, opens each
directory component with no-follow directory descriptors, constructs bytes in
memory, writes a private exclusive file, and atomically links the complete
file into the held destination directory without clobbering an existing target.
Cleanup only addresses the operation's owned temporary file. Abrupt process
termination can leave that private temporary file; a complete published file
can also remain if cancellation occurs after publication. Cancellation is not
rollback, and neither case yields a successful construction receipt.

Success returns exactly `{path, bytes, sha256, uid}` and projects that same
canonical value into native `tool/result` presentation metadata. The hash and
byte count are derived from the constructed buffer inside Python, not from
model claims or a later lookup of an arbitrary destination. Nonzero exits,
timeouts, cancellation, sandbox denial/runner failure, truncated or malformed
receipts and inconsistent receipt fields reject without successful metadata.
`build_docx` uses the unchanged managed mutation authorization/revocation gate.

This proves an observable construction operation, not independent authorship.
In the writer's delegated acceptance, parent facts/drafts and later parent
edits are permitted; boundary bytes are
checked against the construction receipt, while final delivery is inspected
separately without requiring final-hash equality. The employee-writable profile
registration copy that DSH loads is not a tamper-proof attestation, and directory descriptors are not a claim
against arbitrary concurrent relocation of workspace directories.

Unit contract tests live in `docx-construction.test.js`; real native scope,
DOCX/style/receipt, create-only/path, permission, sandbox and cancellation
checks remain required alongside the unchanged real-model acceptance gate.
