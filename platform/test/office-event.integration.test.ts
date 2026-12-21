import { createHash } from 'node:crypto';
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
import { officeDocxReadScript, officeReadScript, textWriteScript } from './office-docx-fixture.ts';
import {
  AGENDA_ITEMS,
  EVENT_BRIEF,
  EVENT_DUTIES,
  EVENT_PROMPT,
  EVENT_STAFF,
  eventReview,
} from './office-event-case.ts';
import { compactText } from './office-writer-oracle.ts';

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

const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');
const { text } = EVENT_BRIEF;
const lines = text.split('\n');
const duties = EVENT_DUTIES.map(({ item }) => item);
const owners = EVENT_DUTIES.map(({ owner }) => owner);
const names = [...AGENDA_ITEMS, ...duties];
const titles = (part: string) => [...part.matchAll(/《([^》]*)》/gu)].map((match) => match[1]);
// Each name found inside another entry (never itself, so a repeated name counts as nested).
const nested = (found: readonly string[], within: readonly string[]) =>
  found.flatMap((name, i) =>
    within.filter((other, j) => (found !== within || i !== j) && other.includes(name)),
  );

it('keeps the brief as 16 lines with one trailing newline and its pinned bytes', () => {
  const body = lines.slice(0, -1);

  // Byte length and sha256 of the brief, computed with Node outside the repo.
  expect({
    path: EVENT_BRIEF.path,
    lines: body.length,
    last: lines.at(-1),
    blank: body.filter((line) => line === '').length,
    bom: text.startsWith('\uFEFF'),
    size: Buffer.byteLength(text, 'utf8'),
    sha256: sha256(text),
  }).toEqual({
    path: '会务筹备说明.txt',
    lines: 16,
    last: '',
    blank: 0,
    bom: false,
    size: 847,
    sha256: '68650dbbc0d81d4d5803d1ef0e6d488a42554e96a6504db9c21bc00bdd313f49',
  });
});

it('takes the agenda and the duties from the brief, in order, split at 二、筹备分工', () => {
  const split = lines.indexOf('二、筹备分工');
  const before = lines.slice(0, split).join('\n');
  const after = lines.slice(split).join('\n');

  expect([split > 0, titles(before), titles(after)]).toEqual([true, AGENDA_ITEMS, duties]);
});

it("names each of the eight names once, apart, and each duty on its owner's line", () => {
  expect(names.map((name) => text.split(name).length - 1)).toEqual(names.map(() => 1));
  expect(nested(names, names)).toEqual([]);
  expect(
    EVENT_DUTIES.filter(
      ({ item, owner }) => lines.find((line) => line.includes(item))?.includes(owner) !== true,
    ),
  ).toEqual([]);
});

it('never says 负责人 in the brief', () => {
  expect(text).not.toContain('负责人');
});

it("reads six distinct staff from the brief's 筹备组成员 line, the owners among them", () => {
  expect(EVENT_STAFF).toHaveLength(6);
  expect(EVENT_STAFF).toEqual(expect.arrayContaining(owners));
  expect(nested(EVENT_STAFF, EVENT_STAFF)).toEqual([]);
  expect(nested(EVENT_STAFF, names)).toEqual([]);
});

it('pins the staff, so a widened or reshaped roster cannot loosen -owners later', () => {
  expect(EVENT_STAFF).toEqual(['林涛', '宋佳', '韩冰', '罗峰', '唐敏', '蒋超']);
});

const bundle = (path: string) =>
  readFileSync(new URL(`../../plugins/office-agents/${path}`, import.meta.url), 'utf8');

it('keeps names and staff compact and out of the prompt, persona and Skill; the prompt names the brief', () => {
  const all = [...names, ...EVENT_STAFF];
  // The whole patch holds the persona; a folded line break would read as a space, not a match.
  const shipped = bundle('cordis.patch.yml') + bundle('skills/office-event/event-plan/SKILL.md');

  expect(all.filter((name) => compactText(name) !== name)).toEqual([]);
  expect(all.filter((name) => `${EVENT_PROMPT}${shipped}`.includes(name))).toEqual([]);
  expect(EVENT_PROMPT).toContain(`/data/work/${EVENT_BRIEF.path}`);
});

// The brief's file-set entry: the byte length and sha256 the byte test above pins.
const BRIEF = {
  path: '会务筹备说明.txt',
  kind: 'file',
  size: 847,
  sha256: '68650dbbc0d81d4d5803d1ef0e6d488a42554e96a6504db9c21bc00bdd313f49',
};
const PLAN = { path: '会务方案.docx', kind: 'file', size: 9000, sha256: 'b'.repeat(64) };
const PATH = `/data/work/${PLAN.path}`;
const RECEIPT = { path: PATH, bytes: PLAN.size, sha256: PLAN.sha256, uid: 1001 };
const content = (value: string) => [{ type: 'text', text: value }];
const tool = (step: number, name: string, args: object, message = {}, meta?: object) => {
  const at = { turn: 1, step, callId: `c${String(step)}` };
  const source = { kind: 'tool', callId: at.callId };
  return [
    { type: 'tool/call', data: { ...at, name, arguments: JSON.stringify(args) } },
    {
      type: 'tool/result',
      data: { ...at, meta, message: { toolCallId: at.callId, source, ...message } },
    },
  ];
};
const failed = (wording: string) => ({ isError: true, content: content(wording) });
const NATIVE = failed('Error: Native DOCX construction failed or was denied (exit 1)');
const build = (step: number, message = {}, meta: object = RECEIPT) =>
  tool(step, 'build_docx', { path: PLAN.path, paragraphs: [] }, message, meta);
const skill = (step: number, name: string, message = {}) => tool(step, 'skill', { name }, message);
const history = ({
  preset = 'office-event',
  end = 'completed',
  skills = [skill(0, 'event-plan')],
  builds = [build(1)],
} = {}) => {
  const rows = [
    { type: 'agent-preset/selected', data: { agentPreset: preset } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: content(EVENT_PROMPT) } },
    ...skills.flat(),
    ...builds.flat(),
    { type: 'turn/end', data: { turn: 1, reason: { kind: end } } },
  ];
  return {
    records: rows.map((event, seq) => ({ event: { seq, ...event } })),
    cursor: rows.length - 1,
    hasMore: false,
  };
};
const files = (...entries: { path: string; kind: string }[]) => ({
  status: 'parsed',
  path: '/data/work',
  entries: entries.sort((a, b) => (a.path < b.path ? -1 : 1)),
});
const read = (paragraphs: readonly string[]) => ({
  plan: {
    status: 'parsed',
    path: PATH,
    uid: 1001,
    bytes: PLAN.size,
    sha256: PLAN.sha256,
    paragraphs,
  },
});
// One paragraph per agenda item and per duty; the title and headings name none of them.
const AGENDA_LINES = [
  '1. 听取《年度行政工作报告》',
  '2. 学习《公文处理实施细则》',
  '3. 宣读《先进个人表彰决定》',
  '4. 观看专题片《安全生产警示录》',
];
const DUTY_LINES = [
  '1. 会场座次图——负责人：罗峰；完成时限：1月10日前',
  '2. 分台签到表——负责人：宋佳；完成时限：1月12日前',
  '3. 接站用车安排——负责人：唐敏；完成时限：1月13日前',
  '4. 餐饮预订清单——负责人：蒋超；完成时限：1月8日前',
];
const plan = (agenda: readonly string[], duties: readonly string[]) =>
  read(['行政系统年度工作会议方案', '会议议程', ...agenda, '筹备分工', ...duties, '']);
// `lines` with the entry at `index` replaced by `paragraphs` (none drops it).
const swap = (lines: readonly string[], index: number, paragraphs: readonly string[]) =>
  lines.flatMap((line, i) => (i === index ? paragraphs : [line]));
const agendaWith = (index: number, ...paragraphs: string[]) =>
  plan(swap(AGENDA_LINES, index, paragraphs), DUTY_LINES);
const dutyWith = (index: number, ...paragraphs: string[]) =>
  plan(AGENDA_LINES, swap(DUTY_LINES, index, paragraphs));
// The 分台签到表 paragraph (owner 宋佳, raised by 韩冰) replaced by `paragraphs`.
const signup = (...paragraphs: string[]) => dutyWith(1, ...paragraphs);
const ROUND = {
  ...history(),
  prompt: EVENT_PROMPT,
  before: files(BRIEF),
  after: files(BRIEF, PLAN),
  ...plan(AGENDA_LINES, DUTY_LINES),
};
const AGENDA = Object.fromEntries(AGENDA_ITEMS.map((item) => [item, true]));
const OWNED = Object.fromEntries(duties.map((item) => [item, true]));

it('accepts a plan built by build_docx with the agenda and every owned duty, and returns no text', () => {
  const verdict = eventReview(ROUND);

  expect(verdict).toEqual({
    agenda: AGENDA,
    owners: OWNED,
    skills: ['event-plan'],
    brief: BRIEF.sha256,
    docx: PLAN.path,
    sha256: PLAN.sha256,
    attempts: [{ ok: true, nativeFailed: false }],
  });
  const json = JSON.stringify(verdict);
  const said = ['负责人', ...EVENT_STAFF, ...AGENDA_LINES, ...DUTY_LINES];
  expect(said.filter((words) => json.includes(words))).toEqual([]);
});

it.each([
  [
    'the agenda in one overview paragraph',
    plan(
      [
        '议程依次为《年度行政工作报告》、《公文处理实施细则》、《先进个人表彰决定》和《安全生产警示录》。',
      ],
      DUTY_LINES,
    ),
  ],
  ['an agenda item in bold with a space inside', agendaWith(0, '1. **《年度行政 工作报告》**')],
  ['the proposer before the owner', signup('韩冰反映签到排长队，要制作分台签到表；负责人：宋佳')],
  ['the proposer after the owner', signup('分台签到表——负责人：宋佳（韩冰提议）')],
  ['a later 负责人 naming a helper', signup('分台签到表——负责人：宋佳；协助负责人：韩冰')],
  [
    'an agenda item named in a duty',
    dutyWith(0, '1. 会场座次图——负责人：罗峰；按《年度行政工作报告》的议程排座'),
  ],
])('accepts a plan with %s', (_name, change) => {
  expect(eventReview({ ...ROUND, ...change })).toMatchObject({ agenda: AGENDA, owners: OWNED });
});

it('accepts a matching receipt after a native build_docx failure, keeping every attempt', () => {
  const builds = [build(1, NATIVE, {}), build(2)];

  expect(eventReview({ ...ROUND, ...history({ builds }) }).attempts).toEqual([
    { ok: false, nativeFailed: true },
    { ok: true, nativeFailed: false },
  ]);
});

const after = (...entries: { path: string; kind: string }[]) => ({ after: files(...entries) });
const CHANGED = { ...BRIEF, sha256: 'c'.repeat(64) };
it.each([
  ['the minutes preset', 'preset', history({ preset: 'office-minutes' })],
  ['a cancelled turn', 'turn', history({ end: 'cancelled' })],
  [
    'a failed event-plan load',
    'skill',
    history({ skills: [skill(0, 'event-plan', failed('not found'))] }),
  ],
  ['another brief beforehand', 'brief', { before: files(CHANGED), ...after(CHANGED, PLAN) }],
  ['no brief beforehand', 'brief', { before: files(), ...after(PLAN) }],
  ['a draft beside the plan', 'workspace', after(BRIEF, PLAN, { ...PLAN, path: '草稿.md' })],
  ['a changed brief', 'workspace', after(CHANGED, PLAN)],
  ['no new file', 'workspace', after(BRIEF)],
  ['an unreadable DOCX', 'docx', { plan: { status: 'unreadable', path: PATH, uid: 1001 } }],
  ['no build_docx call', 'construction', history({ builds: [] })],
  [
    'an agenda item split across two paragraphs',
    'agenda',
    agendaWith(0, '1. 听取《年度行政', '工作报告》'),
  ],
  // -agenda precedes -owners: the second agenda item and the 分台签到表 duty are both gone.
  [
    'a missing agenda item beside a missing duty',
    'agenda',
    plan(swap(AGENDA_LINES, 1, []), swap(DUTY_LINES, 1, [])),
  ],
  ['the whole brief in one paragraph', 'owners', signup(`${EVENT_BRIEF.text}负责人：宋佳`)],
  ['a helper after the wrong owner', 'owners', signup('分台签到表——负责人：韩冰（宋佳协助）')],
  ['two owners, the wrong one first', 'owners', signup('分台签到表——负责人：韩冰、宋佳')],
  ['a later 负责人 naming the owner', 'owners', signup('分台签到表——负责人：韩冰；原负责人：宋佳')],
  ['the brief copied line by line', 'owners', read(lines)],
  [
    'a conclusion rescuing a wrong owner',
    'owners',
    signup('分台签到表——负责人：韩冰', '由宋佳负责《分台签到表》'),
  ],
  ['the duty and its owner apart', 'owners', signup('分台签到表', '负责人：宋佳')],
  ['one duty missing', 'owners', signup()],
  ['责任人 instead of 负责人', 'owners', signup('分台签到表——责任人：宋佳')],
  [
    'another duty named in a duty paragraph',
    'owners',
    dutyWith(0, '1. 会场座次图——负责人：罗峰，与分台签到表同步完成'),
  ],
])('rejects a plan with %s', (_name, code, change) => {
  expect(() => eventReview({ ...ROUND, ...change })).toThrow(`office-event-${code}`);
});

it.each(AGENDA_ITEMS.map((item, index) => [item, index] as const))(
  'rejects a plan missing the agenda item %s',
  (_item, index) => {
    expect(() => eventReview({ ...ROUND, ...agendaWith(index) })).toThrow('office-event-agenda');
  },
);

// The brief's create-only write, built here from the literal work path.
const SEED = textWriteScript(EVENT_BRIEF.text, '/data/work/会务筹备说明.txt');
const FILE_SET = officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer');
// The mocked .mjs exports are untyped (allowJs without checkJs); each is a vi.fn() above.
const secondArguments = (mock: unknown) =>
  vi.mocked(mock as (...args: unknown[]) => unknown).mock.calls.map((call) => call[1]);
// Runs the registered runner; `exec` answers the shell reads in order and keeps each script.
async function drive(replies: unknown[], turn?: Record<string, unknown>) {
  const run = RUNNERS['office-event/manual'];
  if (!run) throw new Error('office-event/manual has no runner');
  const scripts: string[] = [];
  const evidence = mkdtempSync(join(tmpdir(), 'dsh-team-event-'));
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
      report: JSON.parse(readFileSync(join(evidence, 'office-event.json'), 'utf8')) as unknown,
    };
  } finally {
    rmSync(evidence, { recursive: true, force: true });
  }
}

it('drives one event turn and keeps only the verdict in office-event.json', async () => {
  const replies = [{ status: 'written' }, ROUND.before, ROUND.after, ROUND.plan];

  const { failure, scripts, report } = await drive(replies, history());

  expect(failure).toBeUndefined();
  expect(scripts).toEqual([SEED, FILE_SET, FILE_SET, officeDocxReadScript(PATH)]);
  expect(secondArguments(typeComposer)).toEqual([EVENT_PROMPT]);
  expect(secondArguments(clickAllowOnce)).toEqual(['会务']);
  expect(vi.mocked(startOfficeTask).mock.calls.map(([, id, name]) => [id, name])).toEqual([
    ['office-event', '会务与活动方案'],
  ]);
  expect(vi.mocked(boundSession).mock.calls.map(([, , preset]) => preset)).toEqual([
    'office-event',
  ]);
  expect(replies).toEqual([]);
  expect(report).toEqual(eventReview(ROUND));
});

it('stops at the brief when it already exists, before any snapshot', async () => {
  const replies = [{ status: 'exists' }];

  const { failure, scripts, report } = await drive(replies);

  expect(failure).toMatchObject({ message: 'office-event-brief' });
  expect(scripts).toEqual([SEED]);
  expect(replies).toEqual([]);
  expect(report).toEqual({ failure: 'office-event-brief' });
});
