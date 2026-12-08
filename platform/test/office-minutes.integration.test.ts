import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import { clickAllowOnce, typeComposer } from '../../scripts/probe-dsh-api-ui.mjs';
import { boundSession, officeSnapshot, startOfficeTask } from './office-agent-model-fixture.mjs';
import { READ_FILE_SET } from './office-artifacts.ts';
import { officeDocxReadScript, officeReadScript } from './office-docx-fixture.ts';
import {
  ACTION_ITEMS,
  ATTENDEES,
  MINUTES_PROMPT,
  MINUTES_RECORD,
  MINUTES_TURN,
  minutesRecordWriteScript,
  minutesReview,
} from './office-minutes-case.ts';
import { runDocxTurnScenario } from './office-docx-turn-model-fixture.mjs';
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

const items = ACTION_ITEMS.map(({ item }) => item);
const owners = ACTION_ITEMS.map(({ owner }) => owner);
const lines = MINUTES_RECORD.split('\n');
// Each name found inside another entry (never itself, so a repeated name counts as nested).
const nested = (names: readonly string[], within: readonly string[]) =>
  names.flatMap((name, i) =>
    within.filter((other, j) => (names !== within || i !== j) && other.includes(name)),
  );

it('keeps the record as 18 lines with one trailing newline', () => {
  const body = lines.slice(0, -1);

  expect([body.length, lines.at(-1), body.filter((line) => line === '').length]).toEqual([
    18,
    '',
    0,
  ]);
  expect(MINUTES_RECORD.startsWith('\uFEFF')).toBe(false);
});

it("names each action item once, inside a 《…》 on its owner's line", () => {
  const titles = [...MINUTES_RECORD.matchAll(/《([^》]*)》/gu)].map((match) => match[1] ?? '');

  const placed = ACTION_ITEMS.map(({ item, owner }) => ({
    titled: titles.some((title) => title.includes(item)),
    once: MINUTES_RECORD.split(item).length === 2,
    owned: lines.find((line) => line.includes(item))?.includes(owner) === true,
  }));

  expect(placed).toEqual(ACTION_ITEMS.map(() => ({ titled: true, once: true, owned: true })));
});

it('never says 责任人 in the record and keeps item names apart', () => {
  expect(MINUTES_RECORD).not.toContain('责任人');
  expect(nested(items, items)).toEqual([]);
});

it("reads six distinct attendees from the record's 参会人员 line, the owners among them", () => {
  expect(ATTENDEES).toHaveLength(6);
  expect(ATTENDEES).toEqual(expect.arrayContaining(owners));
  expect(nested(ATTENDEES, ATTENDEES)).toEqual([]);
  expect(nested(ATTENDEES, items)).toEqual([]);
});

const bundle = (path: string) =>
  readFileSync(new URL(`../../plugins/office-agents/${path}`, import.meta.url), 'utf8');

it('keeps item and owner names compact and out of the prompt, persona and Skill', () => {
  const names = [...items, ...owners];
  // The whole patch holds the persona; a folded line break would read as a space, not a match.
  const shipped =
    bundle('cordis.patch.yml') + bundle('skills/office-minutes/minutes-template/SKILL.md');

  expect(names.filter((name) => compactText(name) !== name)).toEqual([]);
  expect(names.filter((name) => `${MINUTES_PROMPT}${shipped}`.includes(name))).toEqual([]);
});

// sha256 and byte length of MINUTES_RECORD, computed with shasum -a 256 and wc -c outside the repo.
const RECORD = {
  path: '会议记录.txt',
  kind: 'file',
  size: 951,
  sha256: '3004e66be06eb75a8b4bd91632ab26d858bae12663ad55984c95d91bf57af07a',
};
const MINUTES = { path: '会议纪要.docx', kind: 'file', size: 9000, sha256: 'b'.repeat(64) };
const PATH = `/data/work/${MINUTES.path}`;
const RECEIPT = { path: PATH, bytes: MINUTES.size, sha256: MINUTES.sha256, uid: 1001 };
const text = (value: string) => [{ type: 'text', text: value }];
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
const failed = (wording: string) => ({ isError: true, content: text(wording) });
const NATIVE = failed('Error: Native DOCX construction failed or was denied (exit 1)');
const build = (step: number, message = {}, meta: object = RECEIPT) =>
  tool(step, 'build_docx', { path: MINUTES.path, paragraphs: [] }, message, meta);
const history = ({
  preset = 'office-minutes',
  end = 'completed',
  loaded = {},
  builds = [build(1)],
} = {}) => {
  const rows = [
    { type: 'agent-preset/selected', data: { agentPreset: preset } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: text(MINUTES_PROMPT) } },
    ...tool(0, 'skill', { name: 'minutes-template' }, loaded),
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
const LINES = ACTION_ITEMS.map(
  ({ item, owner }, index) => `${String(index + 1)}. ${item}——责任人：${owner}`,
);
const docx = (paragraphs: readonly string[]) => ({
  minutes: {
    status: 'parsed',
    path: PATH,
    uid: 1001,
    bytes: MINUTES.size,
    sha256: MINUTES.sha256,
    paragraphs,
  },
});
const ROUND = {
  ...history(),
  prompt: MINUTES_PROMPT,
  before: files(RECORD),
  after: files(RECORD, MINUTES),
  ...docx(['行政部第四季度工作例会纪要', '主持人：周明', '待办事项', ...LINES, '']),
};
const OWNED = Object.fromEntries(ACTION_ITEMS.map(({ item }) => [item, true]));

it('accepts minutes built by build_docx with one owned paragraph per action item', () => {
  const verdict = minutesReview(ROUND);

  expect(verdict).toEqual({
    owners: OWNED,
    skills: ['minutes-template'],
    record: RECORD.sha256,
    docx: MINUTES.path,
    sha256: MINUTES.sha256,
    attempts: [{ ok: true, nativeFailed: false }],
  });
  expect(JSON.stringify(verdict)).not.toContain('责任人');
});

// Every owner sample rewrites only the 合同档案目录 paragraph (owner 郑凯, raised by 孙丽).
const contract = (...paragraphs: string[]) =>
  docx([LINES[0] ?? '', ...paragraphs, ...LINES.slice(2)]);
it.each([
  [
    'the proposer before the owner',
    contract('孙丽反映合同还没扫完，要编制合同档案目录；责任人：郑凯'),
  ],
  ['the proposer after the owner', contract('2. 合同档案目录——责任人：郑凯（孙丽提出）')],
  ['markup, spacing and title marks', contract('2. **《合同 档案目录》** —— 责任人： `郑凯`')],
  ['a later 责任人 naming a helper', contract('2. 合同档案目录——责任人：郑凯；协助责任人：孙丽')],
])('accepts an action item paragraph with %s', (_name, change) => {
  expect(minutesReview({ ...ROUND, ...change }).owners).toEqual(OWNED);
});

const BUILT = { ok: true, nativeFailed: false };
it.each([
  [
    'a native failure before',
    [build(1, NATIVE, {}), build(2)],
    [{ ok: false, nativeFailed: true }, BUILT],
  ],
  [
    'a refused rebuild after',
    [build(1), build(2, failed('Destination already exists'), {})],
    [BUILT, { ok: false, nativeFailed: false }],
  ],
])('accepts a matching receipt with %s, keeping every attempt', (_name, builds, attempts) => {
  expect(minutesReview({ ...ROUND, ...history({ builds }) }).attempts).toEqual(attempts);
});

const after = (...entries: { path: string; kind: string }[]) => ({ after: files(...entries) });
const CHANGED = { ...RECORD, sha256: 'c'.repeat(64) };
const read = (change: object) => ({ minutes: { ...ROUND.minutes, ...change } });
it.each([
  ['the writer preset', 'preset', history({ preset: 'office-writer' })],
  ['a cancelled turn', 'turn', history({ end: 'cancelled' })],
  ['a failed Skill load', 'skill', history({ loaded: failed('not found') })],
  ['another record beforehand', 'record', { before: files(CHANGED), ...after(CHANGED, MINUTES) }],
  ['no record beforehand', 'record', { before: files(), ...after(MINUTES) }],
  [
    'a draft beside the minutes',
    'workspace',
    after(RECORD, MINUTES, { ...MINUTES, path: '草稿.md' }),
  ],
  ['a changed record', 'workspace', after(CHANGED, MINUTES)],
  ['no new file', 'workspace', after(RECORD)],
  ['a new file that is not DOCX', 'workspace', after(RECORD, { ...MINUTES, path: '会议纪要.txt' })],
  ['an unreadable DOCX', 'docx', { minutes: { status: 'unreadable', path: PATH, uid: 1001 } }],
  ['a DOCX read as root', 'docx', read({ uid: 0 })],
  ['a DOCX reading of other bytes', 'docx', read({ sha256: 'd'.repeat(64) })],
  ['no build_docx call', 'construction', history({ builds: [] })],
  [
    'only a failed build_docx',
    'construction',
    // Its matching receipt-shaped meta leaves only isError to reject it.
    history({ builds: [build(1, failed('Destination already exists'))] }),
  ],
  [
    'a receipt of other bytes',
    'construction',
    history({ builds: [build(1, {}, { ...RECEIPT, sha256: 'd'.repeat(64) })] }),
  ],
  [
    'a receipt of another path',
    'construction',
    history({ builds: [build(1, {}, { ...RECEIPT, path: '/data/work/x.docx' })] }),
  ],
  ['the whole record in one paragraph', 'owners', contract(`${MINUTES_RECORD}责任人：郑凯`)],
  [
    'a helper after the wrong owner',
    'owners',
    contract('2. 合同档案目录——责任人：孙丽（郑凯协助）'),
  ],
  ['two owners, the wrong one first', 'owners', contract('2. 合同档案目录——责任人：孙丽、郑凯')],
  [
    'a later 责任人 naming the owner',
    'owners',
    contract('2. 合同档案目录——责任人：孙丽；原责任人：郑凯'),
  ],
  ['the record copied line by line', 'owners', docx(MINUTES_RECORD.split('\n'))],
  [
    'a conclusion rescuing a wrong owner',
    'owners',
    contract('2. 合同档案目录——责任人：孙丽', '由郑凯负责《合同档案目录》'),
  ],
  ['the item and its owner apart', 'owners', contract('2. 合同档案目录', '责任人：郑凯')],
  ['one action item missing', 'owners', contract()],
])('rejects minutes with %s', (_name, code, change) => {
  expect(() => minutesReview({ ...ROUND, ...change })).toThrow(`office-minutes-${code}`);
});

// The whole /data/work file set, read before and after the turn.
const FILE_SET = officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer');
// The mocked .mjs exports are untyped (allowJs without checkJs); each is a vi.fn() above.
const secondArguments = (mock: unknown) =>
  vi.mocked(mock as (...args: unknown[]) => unknown).mock.calls.map((call) => call[1]);
// Runs the fixture on one turn's history; `exec` answers the shell reads in order and keeps each.
async function drive(turn: Record<string, unknown>, replies: unknown[]) {
  const scripts: string[] = [];
  const evidence = mkdtempSync(join(tmpdir(), 'dsh-team-minutes-'));
  vi.mocked(officeSnapshot).mockResolvedValueOnce(turn);
  let failure: unknown;
  try {
    await runDocxTurnScenario(
      {
        // The browser seam is mocked, so no CDP method is ever called on this page.
        page: {} as CdpPage,
        rpc: () => Promise.resolve({ items: [] }),
        exec: (script: string) => {
          scripts.push(script);
          return Promise.resolve(JSON.stringify(replies.shift()));
        },
        evidence,
      },
      MINUTES_TURN,
    ).catch((error: unknown) => {
      failure = error;
    });
    return {
      failure,
      scripts,
      report: JSON.parse(readFileSync(join(evidence, 'office-minutes.json'), 'utf8')) as unknown,
    };
  } finally {
    rmSync(evidence, { recursive: true, force: true });
  }
}

it('drives one minutes turn and keeps only the verdict in office-minutes.json', async () => {
  const replies = [{ status: 'written' }, files(RECORD), files(RECORD, MINUTES), ROUND.minutes];

  const { failure, scripts, report } = await drive(history(), replies);

  expect(failure).toBeUndefined();
  expect(scripts).toEqual([
    minutesRecordWriteScript('/data/work/会议记录.txt'),
    FILE_SET,
    FILE_SET,
    officeDocxReadScript(PATH),
  ]);
  expect(secondArguments(typeComposer)).toEqual([MINUTES_PROMPT]);
  expect(secondArguments(clickAllowOnce)).toEqual(['会议']);
  expect(vi.mocked(startOfficeTask).mock.calls.map(([, id, name]) => [id, name])).toEqual([
    ['office-minutes', '会议纪要'],
  ]);
  expect(vi.mocked(boundSession).mock.calls.map(([, , preset]) => preset)).toEqual([
    'office-minutes',
  ]);
  expect(MINUTES_TURN.seeds.map((seed) => seed.code)).toEqual(['office-minutes-record']);
  expect(replies).toEqual([]);
  expect(report).toEqual(minutesReview(ROUND));
});

it('records the build_docx classification when a native failure leaves no minutes', async () => {
  const replies = [{ status: 'written' }, files(RECORD), files(RECORD)];

  const { failure, scripts, report } = await drive(
    history({ builds: [build(1, NATIVE, {})] }),
    replies,
  );

  expect(failure).toMatchObject({ message: 'office-minutes-workspace' });
  expect(scripts).toEqual([
    minutesRecordWriteScript('/data/work/会议记录.txt'),
    FILE_SET,
    FILE_SET,
  ]);
  expect(replies).toEqual([]);
  expect(report).toEqual({
    failure: 'office-minutes-workspace',
    construction: [{ ok: false, nativeFailed: true }],
  });
});

// Last in this file: the run stops before officeSnapshot, so the snapshot drive queues stays unused.
it('stops at the record when it already exists, before any snapshot', async () => {
  const replies = [{ status: 'exists' }];

  const { failure, scripts, report } = await drive(history(), replies);

  expect(failure).toMatchObject({ message: 'office-minutes-record' });
  expect(scripts).toEqual([minutesRecordWriteScript('/data/work/会议记录.txt')]);
  expect(replies).toEqual([]);
  expect(report).toEqual({ failure: 'office-minutes-record' });
});
