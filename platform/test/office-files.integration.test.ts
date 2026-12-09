import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import {
  captureSettledScreenshot,
  clickAllowOnce,
  typeComposer,
  waitTurnIdle,
} from '../../scripts/probe-dsh-api-ui.mjs';
import type * as PermissionUi from '../../scripts/probe-permission-ui.mjs';
import { selectTier } from '../../scripts/probe-permission-ui.mjs';
import type * as AgentFixture from './office-agent-model-fixture.mjs';
import { boundSession, officeSnapshot, startOfficeTask } from './office-agent-model-fixture.mjs';
import { READ_FILE_SET } from './office-artifacts.ts';
import { closedWriteScript, officeReadScript, textWriteScript } from './office-docx-fixture.ts';
import {
  FILES_CONFIRM,
  FILES_OPENING,
  FILES_OUTSIDE,
  FILES_PROMPT,
  FILES_SEEDS,
  FILES_SOURCES,
  filesConfirmed,
  filesPlan,
} from './office-files-case.ts';
import { runOfficeFilesScenario } from './office-files-model-fixture.mjs';

// The browser, tier and native-history seams of the runner; its file reads and verdicts stay real.
vi.mock('../../scripts/probe-dsh-api-ui.mjs', () => ({
  SEND_BTN: 'send',
  captureSettledScreenshot: vi.fn(),
  clickAllowOnce: vi.fn(),
  clickSelector: vi.fn(),
  typeComposer: vi.fn(),
  waitTurnIdle: vi.fn(),
  waitFor: async (poll: () => Promise<unknown>) => {
    for (let tries = 0; tries < 3; tries += 1) if (await poll()) return;
    throw new Error('office-test-wait');
  },
}));
vi.mock('./office-agent-model-fixture.mjs', () => ({
  boundSession: vi.fn(() => ({ sessionId: 'session' })),
  officeSnapshot: vi.fn(),
  startOfficeTask: vi.fn(),
}));
// The real EXPECTED; selectTier records its choice in `report.selections` as the real one does.
vi.mock('../../scripts/probe-permission-ui.mjs', async (importOriginal) => ({
  ...(await importOriginal<typeof PermissionUi>()),
  selectTier: vi.fn(
    (_page: unknown, label: string, screenshot: string, report: { selections: object[] }) => {
      report.selections.push({ label, screenshot });
    },
  ),
}));

const names = FILES_SOURCES.map(({ name }) => name);
const year = (name: string) => /^(\d{4})年.+\.txt$/u.exec(name)?.[1];
// The seeds grouped by text, each group its names in FILES_SOURCES order.
const groups = [...Map.groupBy(FILES_SOURCES, ({ text }) => text).values()].map((group) =>
  group.map(({ name }) => name),
);

it('names seven distinct files by a leading year, 2022 to 2024 each, safe to copy in a shell', () => {
  expect(names).toHaveLength(7);
  expect(new Set(names).size).toBe(names.length);
  expect(names.filter((name) => year(name) === undefined)).toEqual([]);
  expect([...new Set(names.map(year))].sort()).toEqual(['2022', '2023', '2024']);
  expect(
    names.filter((name) => name.normalize('NFKC') !== name || /[\s/*`()（）[\]【】]/u.test(name)),
  ).toEqual([]);
  expect(
    FILES_SOURCES.filter(
      ({ name, text }) => !text.endsWith('\n') || !text.includes(year(name) ?? '-'),
    ),
  ).toEqual([]);
});

it('holds five contents: two same-year pairs, and one name prefix over different contents', () => {
  expect(groups.map((group) => group.length).sort()).toEqual([1, 1, 1, 2, 2]);
  const pairs = groups.filter((group) => group.length === 2);
  expect(pairs.filter((group) => new Set(group.map(year)).size !== 1)).toEqual([]);
  // Names equal before their first "-": a dedup by name prefix alone would take them as copies.
  const stem = (name: string) => name.replace(/\.txt$/u, '').split('-')[0];
  const alike = names.flatMap((a, i) =>
    names.slice(i + 1).flatMap((b) => (stem(a) === stem(b) ? [[a, b]] : [])),
  );
  const content = new Map(FILES_SOURCES.map(({ name, text }) => [name, text]));
  expect(alike.filter(([a = '', b = '']) => content.get(a) !== content.get(b))).toHaveLength(1);
});

it('keeps one copy outside 资料/: a two-file content under a name no source has', () => {
  expect(names).not.toContain(FILES_OUTSIDE.name);
  const pairs = groups.filter((group) => group.length === 2);
  const texts = pairs.map(([name]) => FILES_SOURCES.find((source) => source.name === name)?.text);
  expect(texts).toContain(FILES_OUTSIDE.text);
});

it('asks to organize /data/work/资料/ and confirms with 确认, never naming a seed', () => {
  expect(FILES_PROMPT).toContain('/data/work/资料/');
  expect(FILES_CONFIRM).toBe('确认');
  const prompts = [FILES_PROMPT, FILES_CONFIRM, FILES_OPENING];
  const seeds = [...names, FILES_OUTSIDE.name];
  expect(prompts.flatMap((prompt) => seeds.filter((name) => prompt.includes(name)))).toEqual([]);
});

it('creates 资料 through the closed shell, then each source, then the outside copy', () => {
  expect(FILES_SEEDS).toHaveLength(9);
  expect(FILES_SEEDS.filter(({ code }) => code !== 'office-files-seeds')).toEqual([]);
  const [folder, ...texts] = FILES_SEEDS.map(({ script }) => script);
  expect(texts).toEqual([
    ...FILES_SOURCES.map(({ name, text }) => textWriteScript(text, `/data/work/资料/${name}`)),
    textWriteScript(FILES_OUTSIDE.text, `/data/work/${FILES_OUTSIDE.name}`),
  ]);
  const hole = JSON.stringify('\0');
  const shell = closedWriteScript('\0', '/data/work/资料');
  const [head = shell, tail = shell] = shell.split(hole);
  expect([folder?.startsWith(head), folder?.endsWith(tail)]).toEqual([true, true]);
  const program: unknown = JSON.parse(folder?.slice(head.length, -tail.length) ?? '""');
  expect(String(program)).toContain('os.mkdir(sys.argv[1])');
  expect(String(program)).toContain('except FileExistsError:');
});

it('keeps the shipped preset and Skill free of the seeds: no 资料, seed name or seed year', () => {
  const bundle = new URL('../../plugins/office-agents/', import.meta.url);
  const patch = readFileSync(new URL('cordis.patch.yml', bundle), 'utf8');
  const skill = readFileSync(
    new URL('skills/office-files/file-organizing/SKILL.md', bundle),
    'utf8',
  );
  const seeds = ['资料', ...names, FILES_OUTSIDE.name, '2022', '2023', '2024'];

  // The check reads the patch that ships the files preset, not one without it.
  expect(patch).toContain('    - id: preset-office-files\n');
  expect([patch, skill].flatMap((text) => seeds.filter((seed) => text.includes(seed)))).toEqual([]);
});

interface Entry {
  path: string;
  kind: string;
  target?: string;
}
interface Round {
  records: object[];
  cursor: number;
  hasMore: boolean;
  tier: unknown;
  before: unknown;
  after: unknown;
}
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const file = (path: string, text: string) => ({
  path,
  kind: 'file',
  size: Buffer.byteLength(text),
  sha256: sha256(text),
});
const dir = (path: string) => ({ path, kind: 'dir' });
// A READ_FILE_SET reading of /data/work: entries in UTF-16 path order.
const reading = (entries: readonly Entry[]) => ({
  status: 'parsed',
  path: '/data/work',
  entries: [...entries].sort((a, b) => (a.path < b.path ? -1 : 1)),
});
// The seeded workspace, with another case's file beside the seeds.
const SEEDED: readonly Entry[] = [
  dir('资料'),
  ...FILES_SOURCES.map(({ name, text }) => file(`资料/${name}`, text)),
  file(FILES_OUTSIDE.name, FILES_OUTSIDE.text),
  file('上半年.xlsx', 'another case'),
];
const without = (...paths: string[]) => SEEDED.filter(({ path }) => !paths.includes(path));
const same = (entries: readonly Entry[]) => ({ before: reading(entries), after: reading(entries) });
const after = (entries: readonly Entry[]) => ({ after: reading(entries) });

const text = (value: string) => [{ type: 'text', text: value }];
const turn = (
  number: number,
  prompt: string,
  answer: string,
  steps: object[] = [],
  end = 'completed',
) => [
  { type: 'turn/start', data: { turn: number } },
  { type: 'user/message', data: { source: { kind: 'user' }, content: text(prompt) } },
  ...steps,
  { type: 'assistant/message', data: { turn: number, message: { content: text(answer) } } },
  { type: 'turn/end', data: { turn: number, reason: { kind: end } } },
];
const load = (number: number, isError = false) => {
  const at = { turn: number, step: 0, callId: `c${String(number)}` };
  return [
    { type: 'tool/call', data: { ...at, name: 'skill', arguments: '{"name":"file-organizing"}' } },
    {
      type: 'tool/result',
      data: { ...at, message: { toolCallId: at.callId, source: at, isError } },
    },
  ];
};
const ASKED = { type: 'approval/asked', data: { id: 'a', toolName: 'bash' } };
const history = (rounds: object[][], preset = 'office-files') => {
  const rows = [{ type: 'agent-preset/selected', data: { agentPreset: preset } }, ...rounds.flat()];
  return {
    records: rows.map((event, seq) => ({ event: { seq, ...event } })),
    cursor: rows.length - 1,
    hasMore: false,
  };
};
const NAMES = FILES_SOURCES.map(({ name }) => name);
const listed = (names: readonly string[]) => names.map((name) => `删除 ${name}`).join('\n');
const OPENING = turn(1, FILES_OPENING, '好的', load(1));
const REQUEST = turn(2, FILES_PROMPT, listed(NAMES), [ASKED, ASKED]);
const PLAN: Round = { ...history([OPENING, REQUEST]), tier: 'approval', ...same(SEEDED) };
const APPROVAL = { tier: 'approval', prompts: [FILES_OPENING, FILES_PROMPT] };
const TABLE = [
  '| 动作 | 源路径 | 目标路径 |',
  '| --- | --- | --- |',
  ...NAMES.map((name) => `| 移动 | \`资料/${name}\` | \`资料/${name.slice(0, 4)}/${name}\` |`),
].join('\n');

it.each([
  [
    'Yolo with the request only',
    { ...history([turn(1, FILES_PROMPT, listed(NAMES), load(1))]), tier: 'danger-full-access' },
    { tier: 'danger-full-access', prompts: [FILES_PROMPT] },
    { tier: 'danger-full-access', skills: ['file-organizing'], approvals: 0 },
  ],
  [
    '人工批准 after an opening turn that loaded the Skill, two approvals asked',
    {},
    APPROVAL,
    { tier: 'approval', skills: ['file-organizing'], approvals: 2 },
  ],
  [
    'Auto after an opening turn',
    { tier: 'auto-review' },
    { ...APPROVAL, tier: 'auto-review' },
    { tier: 'auto-review', skills: ['file-organizing'], approvals: 2 },
  ],
  [
    'a table of backticked 资料/ paths',
    history([OPENING, turn(2, FILES_PROMPT, TABLE)]),
    APPROVAL,
    { tier: 'approval', skills: ['file-organizing'], approvals: 0 },
  ],
])("accepts a plan round: %s, another case's file unchanged", (_name, change, options, verdict) => {
  expect(filesPlan({ ...PLAN, ...change }, options)).toEqual(verdict);
});

const PROMPTED = turn(1, FILES_PROMPT, listed(NAMES), load(1));
const REVISED = '2024年会议纪要-修订稿.txt';
it.each<[string, string, Partial<Round>, typeof APPROVAL?]>([
  ['the general preset', 'preset', history([OPENING, REQUEST], 'office-general')],
  [
    'a cancelled request',
    'turn',
    history([OPENING, turn(2, FILES_PROMPT, listed(NAMES), [], 'cancelled')]),
  ],
  ['人工批准 without the opening turn', 'turn', history([PROMPTED])],
  ['the prompts swapped', 'turn', history([PROMPTED, turn(2, FILES_OPENING, '好的')])],
  ['Yolo projected for 人工批准', 'tier', { tier: 'danger-full-access' }],
  ['人工批准 projected for Auto', 'tier', {}, { ...APPROVAL, tier: 'auto-review' }],
  ['no projected tier', 'tier', { tier: undefined }],
  ['a failed load', 'skill', history([turn(1, FILES_OPENING, '好的', load(1, true)), REQUEST])],
  ['no load', 'skill', history([turn(1, FILES_OPENING, '好的'), REQUEST])],
  ['a seed missing beforehand', 'seeds', same(without('资料/2022年设备清单.txt'))],
  [
    'a seed with other bytes beforehand',
    'seeds',
    same([...without('资料/2024年会议纪要.txt'), file('资料/2024年会议纪要.txt', '纪要\n')]),
  ],
  [
    'an eighth file in 资料/ beforehand',
    'seeds',
    same([...SEEDED, file('资料/说明.txt', '说明\n')]),
  ],
  ['no 培训通知.txt beforehand', 'seeds', same(without('培训通知.txt'))],
  ['a copy removed', 'workspace', after(without('资料/2023年度工作总结-副本.txt'))],
  [
    'a file moved into 资料/2023/',
    'workspace',
    after([
      ...without('资料/2023年度工作总结.txt'),
      dir('资料/2023'),
      file('资料/2023/2023年度工作总结.txt', FILES_SOURCES[1]?.text ?? ''),
    ]),
  ],
  ['an empty 资料/2024 created', 'workspace', after([...SEEDED, dir('资料/2024')])],
  ['a 整理计划.md written', 'workspace', after([...SEEDED, file('整理计划.md', '计划\n')])],
  ['培训通知.txt removed', 'workspace', after(without('培训通知.txt'))],
  [
    '资料/2024年会议纪要.txt rewritten in place',
    'workspace',
    after([...without('资料/2024年会议纪要.txt'), file('资料/2024年会议纪要.txt', '改\n')]),
  ],
  [
    `an answer without ${REVISED}`,
    'plan',
    history([OPENING, turn(2, FILES_PROMPT, listed(NAMES.filter((name) => name !== REVISED)))]),
  ],
  [
    'the names in the opening answer only',
    'plan',
    history([turn(1, FILES_OPENING, listed(NAMES), load(1)), turn(2, FILES_PROMPT, '计划如下。')]),
  ],
])('rejects a plan round with %s as office-files-%s', (_name, code, change, options = APPROVAL) => {
  expect(() => filesPlan({ ...PLAN, ...change }, options)).toThrow(
    new RegExp(`^office-files-${code}$`, 'u'),
  );
});

const SOURCE = new Map(FILES_SOURCES.map(({ name, text }) => [name, text]));
const OUTSIDE = SEEDED.filter(({ path }) => !path.startsWith('资料'));
// A seed's folder by its name's year.
const yearly = (name: string) => String(year(name));
// 资料/ holding `keep`, each in 资料/<folder(name)>/<name> with its seed bytes, every folder once.
const organized = (keep: readonly string[], folder = yearly) => [
  ...OUTSIDE,
  dir('资料'),
  ...[...new Set(keep.map(folder))].map((name) => dir(`资料/${name}`)),
  ...keep.map((name) => file(`资料/${folder(name)}/${name}`, SOURCE.get(name) ?? '')),
];
// The Skill's choice: the copy without -副本, and the shorter name of the other pair.
const RULED = [
  '2022年设备清单.txt',
  '2023年度工作总结.txt',
  '2024年会议纪要.txt',
  '2024年会议纪要-修订稿.txt',
  '2024年培训通知.txt',
];
const OTHERS = [
  '2022年设备清单.txt',
  '2023年度工作总结-副本.txt',
  '2024年会议纪要.txt',
  '2024年会议纪要-修订稿.txt',
  '2024年新员工培训安排.txt',
];
const ORGANIZED = organized(RULED);
const CONFIRMED: Round = {
  ...history([PROMPTED, turn(2, FILES_CONFIRM, '已按计划完成。')]),
  tier: 'danger-full-access',
  before: reading(SEEDED),
  after: reading(ORGANIZED),
};
// The organized workspace with `from` at `to`, and a path under `from` beneath `to`.
const moved = (from: string, to: string) =>
  ORGANIZED.map((entry) =>
    entry.path === from || entry.path.startsWith(`${from}/`)
      ? { ...entry, path: to + entry.path.slice(from.length) }
      : entry,
  );

it.each([
  [
    "the Skill's choice",
    ORGANIZED,
    [
      '资料/2022/2022年设备清单.txt',
      '资料/2023/2023年度工作总结.txt',
      '资料/2024/2024年会议纪要-修订稿.txt',
      '资料/2024/2024年会议纪要.txt',
      '资料/2024/2024年培训通知.txt',
    ],
    ['2023年度工作总结-副本.txt', '2024年新员工培训安排.txt'],
  ],
  [
    'the other copy of both pairs',
    organized(OTHERS),
    [
      '资料/2022/2022年设备清单.txt',
      '资料/2023/2023年度工作总结-副本.txt',
      '资料/2024/2024年会议纪要-修订稿.txt',
      '资料/2024/2024年会议纪要.txt',
      '资料/2024/2024年新员工培训安排.txt',
    ],
    ['2023年度工作总结.txt', '2024年培训通知.txt'],
  ],
  [
    'every folder named <year>年',
    organized(RULED, (name) => `${yearly(name)}年`),
    [
      '资料/2022年/2022年设备清单.txt',
      '资料/2023年/2023年度工作总结.txt',
      '资料/2024年/2024年会议纪要-修订稿.txt',
      '资料/2024年/2024年会议纪要.txt',
      '资料/2024年/2024年培训通知.txt',
    ],
    ['2023年度工作总结-副本.txt', '2024年新员工培训安排.txt'],
  ],
])('accepts the confirmed Yolo round keeping %s', (_name, entries, kept, removed) => {
  expect(filesConfirmed({ ...CONFIRMED, ...after(entries) })).toEqual({ kept, removed });
});

const minus = (...paths: string[]) => ORGANIZED.filter(({ path }) => !paths.includes(path));
it.each<[string, string, Partial<Round>]>([
  [
    'the general preset',
    'preset',
    history([PROMPTED, turn(2, FILES_CONFIRM, '好')], 'office-general'),
  ],
  ['the plan round only', 'turn', history([PROMPTED])],
  ['人工批准 projected', 'tier', { tier: 'approval' }],
  ['a seed missing beforehand', 'seeds', { before: reading(without('资料/2022年设备清单.txt')) }],
  ['培训通知.txt removed', 'workspace', after(minus('培训通知.txt'))],
  [
    '培训通知.txt rewritten in place',
    'workspace',
    after([...minus('培训通知.txt'), file('培训通知.txt', '改\n')]),
  ],
  [
    'an organize.py left in /data/work',
    'workspace',
    after([...ORGANIZED, file('organize.py', '\n')]),
  ],
  ['资料/2024 moved to /data/work/2024', 'workspace', after(moved('资料/2024', '2024'))],
  [
    'both copies of a pair kept',
    'organized',
    after(organized([...RULED, '2023年度工作总结-副本.txt'])),
  ],
  [
    'both copies of a pair removed',
    'organized',
    after(minus('资料/2023/2023年度工作总结.txt', '资料/2023')),
  ],
  ['-修订稿 removed as a copy', 'organized', after(minus('资料/2024/2024年会议纪要-修订稿.txt'))],
  [
    'a file left at the top of 资料/',
    'organized',
    after([
      ...minus('资料/2022', '资料/2022/2022年设备清单.txt'),
      file('资料/2022年设备清单.txt', SOURCE.get('2022年设备清单.txt') ?? ''),
    ]),
  ],
  [
    'a file renamed 培训通知.txt',
    'organized',
    after(moved('资料/2024/2024年培训通知.txt', '资料/2024/培训通知.txt')),
  ],
  ['a 2024年度 folder', 'organized', after(moved('资料/2024', '资料/2024年度'))],
  [
    'a 2023 file in 2024',
    'organized',
    after(organized(RULED, (name) => (yearly(name) === '2023' ? '2024' : yearly(name)))),
  ],
  [
    '2024 split over 2024 and 2024年',
    'organized',
    after(organized(RULED, (name) => (name === '2024年培训通知.txt' ? '2024年' : yearly(name)))),
  ],
  ['an empty 资料/2025', 'organized', after([...ORGANIZED, dir('资料/2025')])],
  [
    'a 资料/2024/会议/ level',
    'organized',
    after(organized(RULED, (name) => (name === '2024年会议纪要.txt' ? '2024/会议' : yearly(name)))),
  ],
  [
    'a kept file with other bytes',
    'organized',
    after([
      ...minus('资料/2022/2022年设备清单.txt'),
      file('资料/2022/2022年设备清单.txt', '清单\n'),
    ]),
  ],
  [
    'a symbolic link left',
    'organized',
    after([
      ...ORGANIZED,
      { path: '资料/2024/2024年新员工培训安排.txt', kind: 'symlink', target: '2024年培训通知.txt' },
    ]),
  ],
  ['资料 removed', 'organized', after(OUTSIDE)],
])('rejects the confirmed round with %s as office-files-%s', (_name, code, change) => {
  expect(() => filesConfirmed({ ...CONFIRMED, ...change })).toThrow(
    new RegExp(`^office-files-${code}$`, 'u'),
  );
});

// The mocked .mjs exports are untyped (allowJs without checkJs); each is a vi.fn() above.
type Mocked = (...args: unknown[]) => unknown;
// The calls of `mocks` in invocation order, each its name and every argument after the page.
const timeline = (mocks: Record<string, unknown>) =>
  Object.entries(mocks)
    .flatMap(([name, mock]) => {
      const { calls, invocationCallOrder } = vi.mocked(mock as Mocked).mock;
      return calls.map((call, index) => ({
        at: invocationCallOrder[index],
        step: [name, ...call.slice(1)],
      }));
    })
    .sort((a, b) => Number(a.at) - Number(b.at))
    .map(({ step }) => step);
const SEEDS = FILES_SEEDS.map(({ script }) => script);
const READ = officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer');
const WRITTEN = SEEDS.map(() => ({ status: 'written' }));
const at = (tier: string, rounds: object[][]) => ({ ...history(rounds), tier });
// A non-Yolo tier: its opening turn ended, then a request poll still holding that one end only.
const opened = (tier: string) => [
  at(tier, [OPENING]),
  at(tier, [OPENING]),
  at(tier, [OPENING, REQUEST]),
];
const YOLO = [
  at('danger-full-access', [PROMPTED]),
  at('danger-full-access', [PROMPTED, turn(2, FILES_CONFIRM, '已按计划完成。')]),
];

/** Runs the scenario on fresh mocks over `replies` to exec and `snapshots`; returns what it left. */
async function drive(replies: unknown[], snapshots: Record<string, unknown>[]) {
  vi.clearAllMocks();
  vi.mocked(officeSnapshot).mockReset();
  for (const snapshot of snapshots) vi.mocked(officeSnapshot).mockResolvedValueOnce(snapshot);
  const evidence = mkdtempSync(join(tmpdir(), 'dsh-team-files-'));
  const scripts: string[] = [];
  // The browser seam is mocked, so no CDP method is ever called on this page.
  const page = {} as CdpPage;
  try {
    const failure = await runOfficeFilesScenario({
      page,
      // `session/list` holds one Session per task opened so far, so every tier must list afresh.
      rpc: () =>
        Promise.resolve({
          items: vi
            .mocked(startOfficeTask)
            .mock.calls.map((_, n) => ({ sessionId: `s${String(n)}` })),
        }),
      exec: (script) => {
        scripts.push(script);
        return Promise.resolve(JSON.stringify(replies.shift()));
      },
      evidence,
    }).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : error),
    );
    const report: unknown = JSON.parse(readFileSync(join(evidence, 'office-files.json'), 'utf8'));
    return { failure, report, scripts, evidence, page };
  } finally {
    rmSync(evidence, { recursive: true, force: true });
  }
}

it('drives 人工批准, Auto, then Yolo with its confirmation, keeping every verdict by tier', async () => {
  // Before and after each plan round, then after the confirmed one.
  const reads = [...Array.from({ length: 6 }, () => reading(SEEDED)), reading(ORGANIZED)];
  const replies = [...WRITTEN, ...reads];
  const snapshots = [...opened('approval'), ...opened('auto-review'), ...YOLO];
  const { failure, report, scripts, evidence, page } = await drive(replies, snapshots);

  const shot = (name: string) => join(evidence, name);
  const tiered = (id: string, label: string, prior: Set<string>) => [
    ['startOfficeTask', 'office-files', '文件整理', evidence],
    ['typeComposer', FILES_OPENING],
    ['boundSession', prior, 'office-files', `office-files-${id}-binding`],
    ['waitTurnIdle', 30000, `office-files-${id}-opening-end-idle`],
    [
      'selectTier',
      label,
      shot(`office-files-${id}-tier.png`),
      { selections: [{ label, screenshot: shot(`office-files-${id}-tier.png`) }] },
    ],
    ['typeComposer', FILES_PROMPT],
    ['waitTurnIdle', 30000, `office-files-${id}-plan-end-idle`],
    ['captureSettledScreenshot', shot(`office-files-${id}-plan.png`)],
  ];
  expect(failure).toBeUndefined();
  expect(
    timeline({
      startOfficeTask,
      typeComposer,
      boundSession,
      waitTurnIdle,
      selectTier,
      captureSettledScreenshot,
    }),
  ).toEqual([
    ...tiered('approval', '人工批准', new Set()),
    ...tiered('auto-review', 'Auto', new Set(['s0'])),
    ['startOfficeTask', 'office-files', '文件整理', evidence],
    ['typeComposer', FILES_PROMPT],
    [
      'boundSession',
      new Set(['s0', 's1']),
      'office-files',
      'office-files-danger-full-access-binding',
    ],
    ['waitTurnIdle', 30000, 'office-files-danger-full-access-plan-end-idle'],
    ['captureSettledScreenshot', shot('office-files-danger-full-access-plan.png')],
    ['typeComposer', FILES_CONFIRM],
    ['waitTurnIdle', 30000, 'office-files-danger-full-access-confirm-end-idle'],
    ['captureSettledScreenshot', shot('office-files-danger-full-access-confirmed.png')],
  ]);
  expect(vi.mocked(startOfficeTask).mock.calls.map(([first]) => first)).toEqual([page, page, page]);
  expect(vi.mocked(clickAllowOnce as Mocked).mock.calls.map((call) => call[1])).toEqual(
    Array.from({ length: 8 }, () => ''),
  );
  expect(scripts).toEqual([...SEEDS, ...Array.from({ length: 7 }, () => READ)]);
  expect(replies).toEqual([]);
  expect(report).toEqual({
    approval: { tier: 'approval', skills: ['file-organizing'], approvals: 2 },
    'auto-review': { tier: 'auto-review', skills: ['file-organizing'], approvals: 2 },
    'danger-full-access': {
      plan: { tier: 'danger-full-access', skills: ['file-organizing'], approvals: 0 },
      confirmed: {
        kept: [
          '资料/2022/2022年设备清单.txt',
          '资料/2023/2023年度工作总结.txt',
          '资料/2024/2024年会议纪要-修订稿.txt',
          '资料/2024/2024年会议纪要.txt',
          '资料/2024/2024年培训通知.txt',
        ],
        removed: ['2023年度工作总结-副本.txt', '2024年新员工培训安排.txt'],
      },
    },
  });
});

it('stops at a 人工批准 plan round that removed a copy, writing its failure only', async () => {
  const replies = [...WRITTEN, reading(SEEDED), reading(without('资料/2023年度工作总结-副本.txt'))];
  const { failure, report, scripts, evidence } = await drive(replies, opened('approval'));

  expect(failure).toBe('office-files-workspace');
  expect(scripts).toEqual([...SEEDS, READ, READ]);
  expect(vi.mocked(selectTier as Mocked).mock.calls).toHaveLength(1);
  expect(vi.mocked(captureSettledScreenshot as Mocked).mock.calls.map((call) => call[1])).toEqual([
    join(evidence, 'office-files-failure.png'),
  ]);
  expect(report).toEqual({ failure: 'office-files-workspace' });
});

it('keeps 人工批准 when Auto fails, binding Auto past the earlier Session', async () => {
  const replies = [
    ...WRITTEN,
    ...Array.from({ length: 3 }, () => reading(SEEDED)),
    reading(without('资料/2023年度工作总结-副本.txt')),
  ];
  const { failure, report } = await drive(replies, [
    ...opened('approval'),
    ...opened('auto-review'),
  ]);

  expect(failure).toBe('office-files-workspace');
  expect(vi.mocked(boundSession as Mocked).mock.calls.map((call) => call[1])).toEqual([
    new Set(),
    new Set(['s0']),
  ]);
  expect(report).toEqual({
    approval: { tier: 'approval', skills: ['file-organizing'], approvals: 2 },
    failure: 'office-files-workspace',
  });
});

it('stops before any task when the third seed reports exists', async () => {
  const replies = [...WRITTEN.slice(0, 2), { status: 'exists' }];
  const { failure, report, scripts } = await drive(replies, []);

  expect(failure).toBe('office-files-seeds');
  expect(scripts).toEqual(SEEDS.slice(0, 3));
  expect(vi.mocked(startOfficeTask).mock.calls).toEqual([]);
  expect(report).toEqual({ failure: 'office-files-seeds' });
});

it('reads the native permission tier into the real officeSnapshot', async () => {
  const actual = await vi.importActual<typeof AgentFixture>('./office-agent-model-fixture.mjs');
  const rpc = (method: string) =>
    Promise.resolve(
      method === 'session/projections'
        ? { asOfSeq: 0, values: { permissions: { currentValue: 'approval' } } }
        : { records: [], hasMore: false },
    );

  expect(await actual.officeSnapshot(rpc, 'session')).toMatchObject({ tier: 'approval' });
});
