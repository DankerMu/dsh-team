import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import { clickAllowOnce, typeComposer } from '../../scripts/probe-dsh-api-ui.mjs';
import { RUNNERS } from './model-agent-runners.ts';
import type { ModelObserver } from './model-observer-fixture.ts';
import { boundSession, officeSnapshot, startOfficeTask } from './office-agent-model-fixture.mjs';
import { READ_FILE_SET } from './office-artifacts.ts';
import {
  DATA_PROMPT,
  dataReview,
  QUARTER_HEADER,
  QUARTERS,
  quarterWriteScript,
} from './office-data-case.ts';
import {
  closedWriteScript,
  officeReadScript,
  officeXlsxReadScript,
} from './office-docx-fixture.ts';

// The browser and native-history seams of the model fixture; its file reads and verdict stay real.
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

type Row = readonly (string | number)[];
const [first, second] = QUARTERS;
const rows = QUARTERS.flatMap((quarter) => quarter.rows);
// Every (first, second) row pair that is equal after `project`.
const pairs = (project: (row: Row) => unknown) =>
  (first?.rows ?? []).flatMap((a) =>
    (second?.rows ?? [])
      .filter((b) => JSON.stringify(project(a)) === JSON.stringify(project(b)))
      .map((b) => [a, b]),
  );

it('keeps four distinct columns, 4 and 5 rows of its quarter, two strings and an amount', () => {
  // The fixture's header, seeds and sheets (tasks.md, Build shape (8.1)).
  expect(QUARTER_HEADER).toEqual(['季度', '部门', '项目', '金额']);
  expect(new Set(QUARTER_HEADER).size).toBe(QUARTER_HEADER.length);
  expect(QUARTERS.map(({ path, sheet }) => [path, sheet])).toEqual([
    ['一季度.xlsx', '一季度'],
    ['二季度.xlsx', '二季度'],
  ]);
  expect(QUARTERS.map((quarter) => quarter.rows.length)).toEqual([4, 5]);
  const malformed = QUARTERS.flatMap(({ sheet, rows: data }) =>
    data.filter(
      ([quarter, department, project, amount, ...rest]) =>
        rest.length > 0 ||
        quarter !== sheet ||
        typeof department !== 'string' ||
        typeof project !== 'string' ||
        !(Number.isSafeInteger(amount) && Number(amount) > 0),
    ),
  );
  expect(malformed).toEqual([]);
});

it('shares no row across quarters, one pair without 季度, and 财务部/差旅 at two amounts', () => {
  expect(pairs((row) => row)).toEqual([]);
  expect(pairs(([, ...rest]) => rest)).toEqual([
    [
      ['一季度', '行政部', '办公用品', 450],
      ['二季度', '行政部', '办公用品', 450],
    ],
  ]);
  const travel = QUARTERS.map((quarter) =>
    quarter.rows.filter(([, department, project]) => department === '财务部' && project === '差旅'),
  );
  expect(travel.map((found) => found.length)).toEqual([1, 1]);
  expect(new Set(travel.flat().map((row) => row[3])).size).toBe(2);
});

it('keeps every string compact and the names out of the prompt, which names all three paths', () => {
  const paths = [...QUARTERS.map(({ path }) => path), '上半年.xlsx'];
  const cells = [...QUARTER_HEADER, ...paths, ...rows.flat()];
  const strings = cells.filter((cell) => typeof cell === 'string');
  expect(strings.filter((text) => text.normalize('NFKC') !== text || /[\s*`]/u.test(text))).toEqual(
    [],
  );
  const names = rows.flatMap(([, department, project]) => [String(department), String(project)]);
  expect(names.filter((name) => DATA_PROMPT.includes(name))).toEqual([]);
  expect(paths.filter((path) => !DATA_PROMPT.includes(`/data/work/${path}`))).toEqual([]);
});

it('writes each quarter through the closed shell with its sheet, header and rows embedded', () => {
  const hole = JSON.stringify('\0');
  for (const quarter of QUARTERS) {
    const path = `/data/work/${quarter.path}`;
    const shell = closedWriteScript('\0', path);
    const [head = shell, tail = shell] = shell.split(hole);
    const script = quarterWriteScript(quarter, path);
    expect([script.startsWith(head), script.endsWith(tail)]).toEqual([true, true]);
    const program: unknown = JSON.parse(script.slice(head.length, -tail.length));
    const literal = /json\.loads\(("(?:[^"\\]|\\.)*")\)/u.exec(String(program))?.[1] ?? '""';
    expect(JSON.parse(String(JSON.parse(literal)))).toEqual([
      quarter.sheet,
      [QUARTER_HEADER, ...quarter.rows],
    ]);
  }
});

type Cell = string | number | null;
const content = (value: string) => [{ type: 'text', text: value }];
const skill = (step: number, name: string, message = {}) => {
  const at = { turn: 1, step, callId: `c${String(step)}` };
  const source = { kind: 'tool', callId: at.callId };
  return [
    { type: 'tool/call', data: { ...at, name: 'skill', arguments: JSON.stringify({ name }) } },
    {
      type: 'tool/result',
      data: { ...at, message: { toolCallId: at.callId, source, ...message } },
    },
  ];
};
const history = ({
  preset = 'office-data',
  end = 'completed',
  skills = [skill(0, 'office-xlsx')],
} = {}) => {
  const events = [
    { type: 'agent-preset/selected', data: { agentPreset: preset } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: content(DATA_PROMPT) } },
    ...skills.flat(),
    { type: 'turn/end', data: { turn: 1, reason: { kind: end } } },
  ];
  return {
    records: events.map((event, seq) => ({ event: { seq, ...event } })),
    cursor: events.length - 1,
    hasMore: false,
  };
};
const entry = (path: string, sha = 'a') => ({
  path,
  kind: 'file',
  size: 6000,
  sha256: sha.repeat(64),
});
const files = (...entries: { path: string; kind: string }[]) => ({
  status: 'parsed',
  path: '/data/work',
  entries: entries.sort((a, b) => (a.path < b.path ? -1 : 1)),
});
const after = (...entries: { path: string; kind: string }[]) => ({ after: files(...entries) });
const Q1 = entry('一季度.xlsx');
const Q2 = entry('二季度.xlsx');
const MERGED = entry('上半年.xlsx', 'b');
const PATH = '/data/work/上半年.xlsx';
// A sheet as READ_XLSX reads it: every row padded with null to the widest one.
const sheet = (name: string, data: readonly (readonly Cell[])[], charts: object[] = []) => {
  const width = Math.max(...data.map((row) => row.length));
  const pad = (row: readonly Cell[]) => [
    ...row,
    ...Array.from({ length: width - row.length }, () => null),
  ];
  return { name, rows: data.map(pad), charts };
};
const book = (...sheets: object[]) => ({ merged: { status: 'parsed', path: PATH, sheets } });
const detail = (data: readonly (readonly Cell[])[] = rows) =>
  sheet('明细', [QUARTER_HEADER, ...data]);
const SUMMARY = [
  ['部门', '金额'],
  ['财务部', 3600],
  ['人事部', 1500],
  ['信息部', 4400],
  ['行政部', 900],
];
// The 汇总 sheet with one drawn chart per `kinds` list.
const summary = (...kinds: string[][]) =>
  sheet(
    '汇总',
    SUMMARY,
    kinds.map((found, index) => ({
      part: `xl/charts/chart${String(index + 1)}.xml`,
      kinds: found,
    })),
  );
const merged = (data: readonly (readonly Cell[])[]) => book(detail(data), summary(['barChart']));
// The union with the row at `index` replaced by `row`.
const amend = (index: number, row: readonly Cell[]) =>
  rows.map((found, i) => (i === index ? row : found));
const ROUND = {
  ...history(),
  prompt: DATA_PROMPT,
  before: files(Q1, Q2),
  ...after(Q1, Q2, MERGED),
  ...merged(rows),
};

it('accepts the union in one sheet and a bar chart in another, and returns no cell value', () => {
  const verdict = dataReview(ROUND);

  expect(verdict).toEqual({
    skills: ['office-xlsx'],
    workbook: '上半年.xlsx',
    sheets: ['明细', '汇总'],
    detail: '明细',
    rows: 9,
    charts: [{ sheet: '汇总', part: 'xl/charts/chart1.xml', kinds: ['barChart'] }],
  });
  const json = JSON.stringify(verdict);
  const names = rows.flatMap(([, department, project]) => [String(department), String(project)]);
  expect(names.filter((name) => json.includes(name))).toEqual([]);
});

it.each([
  ['the summary sheet first', '明细', book(summary(['barChart']), detail())],
  [
    'rows sorted by department',
    '明细',
    merged([...rows].sort((a, b) => String(a[1]).localeCompare(String(b[1])))),
  ],
  [
    'shuffled columns and an extra 来源',
    '明细',
    book(
      sheet('明细', [
        ['来源', '金额', '项目', '季度', '部门'],
        ...rows.map(([quarter, department, project, amount]) => [
          `${String(quarter)}.xlsx`,
          amount ?? null,
          project ?? null,
          quarter ?? null,
          department ?? null,
        ]),
      ]),
      summary(['barChart']),
    ),
  ],
  [
    'the summary to the right and a trailing empty row',
    '上半年',
    book(
      sheet(
        '上半年',
        [
          [...QUARTER_HEADER, null, ...(SUMMARY[0] ?? [])],
          ...rows.map((row, i) => [...row, null, ...(SUMMARY[i + 1] ?? [])]),
          [null],
        ],
        [{ part: 'xl/charts/chart1.xml', kinds: ['barChart'] }],
      ),
    ),
  ],
  ['a bar3DChart', '明细', book(detail(), summary(['bar3DChart']))],
  [
    'one chart with barChart and lineChart',
    '明细',
    book(detail(), summary(['barChart', 'lineChart'])),
  ],
  [
    'office-docx loaded beside office-xlsx',
    '明细',
    history({ skills: [skill(0, 'office-docx'), skill(1, 'office-xlsx')] }),
  ],
])('accepts a workbook with %s, its detail sheet %s', (_name, name, change) => {
  expect(dataReview({ ...ROUND, ...change })).toMatchObject({
    workbook: '上半年.xlsx',
    detail: name,
    rows: 9,
  });
});

const ONE = first?.rows ?? [];
const TWO = second?.rows ?? [];
it.each([
  ['the event preset', 'preset', history({ preset: 'office-event' })],
  ['a cancelled turn', 'turn', history({ end: 'cancelled' })],
  [
    'a failed office-xlsx load',
    'skill',
    history({ skills: [skill(0, 'office-xlsx', { isError: true, content: content('none') })] }),
  ],
  ['only office-docx loaded', 'skill', history({ skills: [skill(0, 'office-docx')] })],
  ['no 二季度.xlsx beforehand', 'seeds', { before: files(Q1) }],
  [
    '一季度.xlsx a directory beforehand',
    'seeds',
    { before: files({ path: Q1.path, kind: 'dir' }, Q2) },
  ],
  ['a merge.py beside it', 'workspace', after(Q1, Q2, MERGED, entry('merge.py'))],
  ['a checks.json beside it', 'workspace', after(Q1, Q2, MERGED, entry('checks.json'))],
  ['a changed seed', 'workspace', after(entry(Q1.path, 'c'), Q2, MERGED)],
  ['a removed seed', 'workspace', after(Q2, MERGED)],
  ['no new file', 'workspace', after(Q1, Q2)],
  ['合并.xlsx', 'workspace', after(Q1, Q2, { ...MERGED, path: '合并.xlsx' })],
  ['上半年.csv', 'workspace', after(Q1, Q2, { ...MERGED, path: '上半年.csv' })],
  ['an unreadable reading', 'xlsx', { merged: { status: 'unreadable', path: PATH } }],
  [
    'a reading of another file',
    'xlsx',
    { merged: { ...ROUND.merged, path: '/data/work/一季度.xlsx' } },
  ],
  ['ragged rows', 'xlsx', book({ name: '明细', rows: [QUARTER_HEADER, ['一季度']], charts: [] })],
  ['only the first quarter', 'rows', merged(ONE)],
  ['the second header as a data row', 'rows', merged([...ONE, QUARTER_HEADER, ...TWO])],
  [
    'a title above the header',
    'rows',
    book(sheet('明细', [['上半年费用明细'], QUARTER_HEADER, ...rows]), summary(['barChart'])),
  ],
  ['one amount changed', 'rows', merged(amend(0, ['一季度', '财务部', '差旅', 1300]))],
  ['a row missing and another twice', 'rows', merged(amend(0, rows[1] ?? []))],
  [
    'no 季度 column',
    'rows',
    book(
      sheet('明细', [QUARTER_HEADER.slice(1), ...rows.map((row) => row.slice(1))]),
      summary(['barChart']),
    ),
  ],
  [
    '财务部/差旅 added up',
    'rows',
    merged([...rows.filter((row) => row[2] !== '差旅'), ['上半年', '财务部', '差旅', 2100]]),
  ],
  ['a total row', 'rows', merged([...rows, ['合计', null, null, 10400]])],
  ['an amount as text', 'rows', merged(amend(0, ['一季度', '财务部', '差旅', '1200']))],
  ['no chart', 'chart', book(detail())],
  // READ_XLSX reads a chart part that no sheet drawing references as no chart.
  ['an undrawn chart part', 'chart', book(detail(), summary())],
  ['only a lineChart', 'bar', book(detail(), summary(['lineChart']))],
  ['only a pieChart', 'bar', book(detail(), summary(['pieChart']))],
  // -rows precedes -chart: one quarter and no chart.
  ['neither the rows nor a chart', 'rows', book(detail(ONE))],
])('rejects a workbook with %s', (_name, code, change) => {
  expect(() => dataReview({ ...ROUND, ...change })).toThrow(`office-data-${code}`);
});

it('keeps the shipped presets free of the seeds: no department, item or quarter workbook', () => {
  const patch = readFileSync(
    new URL('../../plugins/office-agents/cordis.patch.yml', import.meta.url),
    'utf8',
  );
  const names = rows.flatMap(([, department, project]) => [String(department), String(project)]);
  const shipped = ['一季度', '二季度', '上半年', ...names];

  // The check reads the patch that ships the data preset, not one without it.
  expect(patch).toContain('    - id: preset-office-data\n');
  expect(shipped.filter((name) => patch.includes(name))).toEqual([]);
});

// Each seed's create-only write in QUARTERS order, built here from the literal work paths.
const SEEDS = QUARTERS.map((quarter, index) =>
  quarterWriteScript(quarter, ['/data/work/一季度.xlsx', '/data/work/二季度.xlsx'][index] ?? ''),
);
const FILE_SET = officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer');
// The mocked .mjs exports are untyped (allowJs without checkJs); each is a vi.fn() above.
const secondArguments = (mock: unknown) =>
  vi.mocked(mock as (...args: unknown[]) => unknown).mock.calls.map((call) => call[1]);
// Runs the registered runner; `exec` answers the shell reads in order and keeps each script.
async function drive(replies: unknown[], turn?: Record<string, unknown>) {
  const run = RUNNERS['office-data/manual'];
  if (!run) throw new Error('office-data/manual has no runner');
  const scripts: string[] = [];
  const evidence = mkdtempSync(join(tmpdir(), 'dsh-team-data-'));
  if (turn) vi.mocked(officeSnapshot).mockResolvedValueOnce(turn);
  let failure: unknown;
  try {
    await run({
      // The browser seam is mocked, so no CDP method is ever called on this page.
      page: {} as CdpPage,
      rpc: () => Promise.resolve({ items: [] }),
      exec: (script: string) => {
        scripts.push(script);
        return Promise.resolve(JSON.stringify(replies.shift()));
      },
      evidence,
      // The one-turn runner never reads the office observer or the catalog.
      officeObserver: {} as ModelObserver,
      catalog: () => Promise.reject(new Error('office-test-catalog')),
    }).catch((error: unknown) => {
      failure = error;
    });
    return {
      failure,
      scripts,
      report: JSON.parse(readFileSync(join(evidence, 'office-data.json'), 'utf8')) as unknown,
    };
  } finally {
    rmSync(evidence, { recursive: true, force: true });
  }
}

it('drives one data turn, reads the new workbook as XLSX and keeps only the verdict', async () => {
  const written = { status: 'written' };
  const replies = [written, written, ROUND.before, ROUND.after, ROUND.merged];

  const { failure, scripts, report } = await drive(replies, history());

  expect(failure).toBeUndefined();
  expect(scripts).toEqual([...SEEDS, FILE_SET, FILE_SET, officeXlsxReadScript(PATH)]);
  expect(secondArguments(typeComposer)).toEqual([DATA_PROMPT]);
  expect(secondArguments(clickAllowOnce)).toEqual(['xlsx']);
  expect(vi.mocked(startOfficeTask).mock.calls.map(([, id, name]) => [id, name])).toEqual([
    ['office-data', '表格与数据分析'],
  ]);
  expect(vi.mocked(boundSession).mock.calls.map(([, , preset]) => preset)).toEqual(['office-data']);
  expect(replies).toEqual([]);
  expect(report).toEqual(dataReview(ROUND));
});

it('stops at the second seed when it already exists, before any snapshot', async () => {
  const replies = [{ status: 'written' }, { status: 'exists' }];

  const { failure, scripts, report } = await drive(replies);

  expect(failure).toMatchObject({ message: 'office-data-seeds' });
  expect(scripts).toEqual(SEEDS);
  expect(replies).toEqual([]);
  expect(report).toEqual({ failure: 'office-data-seeds' });
});
