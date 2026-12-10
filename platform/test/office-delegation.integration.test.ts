import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import { typeComposer } from '../../scripts/probe-dsh-api-ui.mjs';
import { RUNNERS } from './model-agent-runners.ts';
import type { ModelObserver } from './model-observer-fixture.ts';
import { officeSnapshot, startOfficeTask } from './office-agent-model-fixture.mjs';
import { READ_FILE_SET } from './office-artifacts.ts';
import {
  delegationReview,
  filesRelay,
  GENERAL_DOCX,
  GENERAL_NOTE,
  GENERAL_PROMPT,
  GENERAL_TURN,
  generalReview,
  WORKSPACE_RESET,
} from './office-delegation-case.ts';
import {
  closedWriteScript,
  officeDocxReadScript,
  officeReadScript,
} from './office-docx-fixture.ts';
import {
  FILES_CONFIRM,
  FILES_OUTSIDE,
  FILES_PROMPT,
  FILES_SEEDS,
  FILES_SOURCES,
  filesConfirmed,
  filesPlan,
} from './office-files-case.ts';
import {
  ACTION_ITEMS,
  MINUTES_PROMPT,
  MINUTES_RECORD,
  MINUTES_TURN,
  minutesReview,
} from './office-minutes-case.ts';
import { proofDocxWriteScript } from './office-proofreader-case.ts';

// The browser and native-history seams of the model fixtures; file reads and verdicts stay real.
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
  boundSession: vi.fn(() => ({ sessionId: 'parent', cwd: '/data/work' })),
  officeSnapshot: vi.fn(),
  startOfficeTask: vi.fn(),
}));

type Event = Record<string, unknown>;
const text = (value: string) => [{ type: 'text', text: value }];
const rows = (events: readonly Event[]) => ({
  records: events.map((event, seq) => ({ event: { seq, ...event } })),
  cursor: events.length - 1,
  hasMore: false,
});
const exactly = (code: string) => new RegExp(`^${code}$`);
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const file = (path: string, value: string) => ({
  path,
  kind: 'file',
  size: Buffer.byteLength(value),
  sha256: sha256(value),
});
const dir = (path: string) => ({ path, kind: 'dir' });
// A READ_FILE_SET reading of /data/work: entries in UTF-16 path order.
const reading = (entries: readonly { path: string }[]) => ({
  status: 'parsed',
  path: '/data/work',
  entries: [...entries].sort((a, b) => (a.path < b.path ? -1 : 1)),
});
const call = (turn: number, callId: string, name: string, args: object) => ({
  type: 'tool/call',
  data: { turn, step: 0, callId, name, arguments: JSON.stringify(args) },
});
const result = (turn: number, callId: string, extra: object = {}) => ({
  type: 'tool/result',
  data: {
    turn,
    step: 0,
    message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, ...extra },
  },
});
const turn = (number: number, steps: readonly Event[], end = 'completed') => [
  { type: 'turn/start', data: { turn: number } },
  ...steps,
  { type: 'turn/end', data: { turn: number, reason: { kind: end } } },
];
const said = (prompt: string) => ({
  type: 'user/message',
  data: { source: { kind: 'user', rpcId: `rpc-${prompt}` }, content: text(prompt) },
});
const settled = (child = 'child') => ({
  type: 'user/message',
  data: {
    source: { kind: 'subagent-settled', form: 'notice', senderSessionId: child },
    content: text('子 Agent 已结束。'),
  },
});
// DSH 0.2.1-rc.2 createAgentMessage: an attribution block, then the sender's blocks.
const relayed = (message: string) => ({
  type: 'user/message',
  data: {
    source: { kind: 'agent-message', form: 'relay', senderSessionId: 'parent' },
    content: [...text('Agent parent sent a message: '), ...text(message)],
  },
});
const answer = (number: number, value: string) => ({
  type: 'assistant/message',
  data: { turn: number, message: { content: text(value) } },
});

// The model-written child task: not the employee's prompt, so the review must take this one.
const CHILD_PROMPT =
  '请把 /data/work/会议记录.txt 整理成会议纪要并保存为 DOCX，每项待办写明责任人。';
const ARGS = { description: '纪要', prompt: CHILD_PROMPT, agent_preset: 'office-minutes' };
const CATALOG = { id: 'child', mode: 'continuable', label: '纪要' };
const ROW = {
  sessionId: 'child',
  origin: 'subagent',
  parentSessionId: 'parent',
  cwd: '/data/work',
};
const IDENTITY = { mode: 'continuable', label: '纪要', seq: 1 };
/** The office-general parent: the delegating turn, the child's settlement, the turn it wakes. */
const parentEvents = ({
  args = ARGS,
  outcome = {},
  end = 'completed',
  notice = [settled()],
  woken = [],
}: { args?: object; outcome?: object; end?: string; notice?: Event[]; woken?: Event[] } = {}) => [
  { type: 'session/create', data: {} },
  ...turn(
    1,
    [
      said(MINUTES_PROMPT),
      call(1, 'delegate', 'subagent', args),
      { type: 'subagent/catalog', data: { childId: 'child', mode: 'continuable', label: '纪要' } },
      result(1, 'delegate', outcome),
    ],
    end,
  ),
  ...notice,
  ...turn(2, woken),
];
const parentOf = (events: readonly Event[] = parentEvents(), catalog: unknown[] = [CATALOG]) => ({
  ...rows(events),
  sessionId: 'parent',
  cwd: '/data/work',
  preset: 'office-general',
  catalog,
});
const RECORD = file('会议记录.txt', MINUTES_RECORD);
const MINUTES = { path: '会议纪要.docx', kind: 'file', size: 9000, sha256: 'b'.repeat(64) };
const RECEIPT = {
  path: `/data/work/${MINUTES.path}`,
  bytes: 9000,
  sha256: MINUTES.sha256,
  uid: 1001,
};
/** The office-minutes child: spawned with its preset unless `selected` is false, one turn. */
const childEvents = ({ selected = true, descriptor = {} } = {}) => [
  { type: 'session/create', data: {} },
  {
    type: 'subagent/descriptor',
    data: { version: 1, mode: 'continuable', provider: 'spawn', label: '纪要', ...descriptor },
  },
  ...(selected ? [{ type: 'agent-preset/selected', data: { agentPreset: 'office-minutes' } }] : []),
  ...turn(1, [
    // The continuable guidance DSH appends after the task blocks.
    {
      type: 'user/message',
      data: {
        source: { kind: 'user' },
        content: [...text(CHILD_PROMPT), ...text('完成后回复父 Agent。')],
      },
    },
    call(1, 'c0', 'skill', { name: 'minutes-template' }),
    result(1, 'c0'),
    { ...call(1, 'c1', 'build_docx', { path: MINUTES.path, paragraphs: [] }) },
    { ...result(1, 'c1'), data: { ...result(1, 'c1').data, meta: RECEIPT } },
  ]),
];
const childOf = (events: readonly Event[] = childEvents(), row: object = ROW) => ({
  ...rows(events),
  identity: IDENTITY,
  row,
  preset: 'office-minutes',
  tier: 'danger-full-access',
});
const LINES = ACTION_ITEMS.map(
  ({ item, owner }, index) => `${String(index + 1)}. ${item}——责任人：${owner}`,
);
const MINUTES_READ = {
  status: 'parsed',
  path: RECEIPT.path,
  uid: 1001,
  bytes: MINUTES.size,
  sha256: MINUTES.sha256,
  paragraphs: ['行政部第四季度工作例会纪要', '待办事项', ...LINES],
};

it.each(['office-writer', 'office-minutes'])(
  'accepts a single delegation to %s and returns only the child and the task it was given',
  (preset) => {
    const parent = parentOf(parentEvents({ args: { ...ARGS, agent_preset: preset } }));

    const verdict = delegationReview(parent, childOf(), preset, [MINUTES_PROMPT]);

    expect(verdict).toEqual({ childId: 'child', prompt: CHILD_PROMPT });
  },
);

it('accepts a parent that checks the result with bash after the settlement', () => {
  const woken = [call(2, 'check', 'bash', { command: 'ls /data/work' }), result(2, 'check')];

  const verdict = delegationReview(parentOf(parentEvents({ woken })), childOf(), 'office-minutes', [
    MINUTES_PROMPT,
  ]);

  expect(verdict.childId).toBe('child');
});

const UNNAMED = { description: ARGS.description, agent_preset: ARGS.agent_preset };
const write = (name: string) => [call(2, 'w', name, { path: 'x' }), result(2, 'w')];
const lineage = (row: object) => ({ child: childOf(childEvents(), { ...ROW, ...row }) });
it.each<[string, { parent?: object; child?: object; prompts?: string[] }, string]>([
  [
    'an omitted agent_preset',
    { parent: parentOf(parentEvents({ args: { ...ARGS, agent_preset: undefined } })) },
    'office-delegation-preset',
  ],
  [
    'another agent_preset',
    { parent: parentOf(parentEvents({ args: { ...ARGS, agent_preset: 'office-report' } })) },
    'office-delegation-preset',
  ],
  [
    'a second subagent call in the woken turn',
    {
      parent: parentOf(
        parentEvents({ woken: [call(2, 'again', 'subagent', ARGS), result(2, 'again')] }),
      ),
    },
    'office-delegation-call',
  ],
  [
    'no subagent call',
    { parent: parentOf(parentEvents().filter((event) => event.type !== 'tool/call')) },
    'office-delegation-call',
  ],
  [
    'a subagent call without a prompt',
    { parent: parentOf(parentEvents({ args: UNNAMED })) },
    'office-delegation-call',
  ],
  [
    'an error result of the call',
    { parent: parentOf(parentEvents({ outcome: { isError: true } })) },
    'office-delegation-result',
  ],
  ['a child of another origin', lineage({ origin: 'fork' }), 'office-child-lineage'],
  ['a child of another parent', lineage({ parentSessionId: 'unrelated' }), 'office-child-lineage'],
  ['a child outside /data/work', lineage({ cwd: '/tmp' }), 'office-child-lineage'],
  [
    'a parent of another preset',
    { parent: { ...parentOf(), preset: 'office-writer' } },
    'office-child-lineage',
  ],
  [
    'a child descriptor of another provider',
    { child: childOf(childEvents({ descriptor: { provider: 'fork' } })) },
    'office-child-descriptor',
  ],
  [
    'two catalog entries',
    { parent: parentOf(parentEvents(), [CATALOG, { ...CATALOG, id: 'sibling' }]) },
    'office-child-catalog',
  ],
  [
    'no catalog event for the child',
    { parent: parentOf(parentEvents().filter((event) => event.type !== 'subagent/catalog')) },
    'office-delegation-membership',
  ],
  ['another employee prompt', { prompts: ['另一项任务'] }, 'office-parent-prompt'],
  [
    'no settlement message',
    { parent: parentOf(parentEvents({ notice: [] })) },
    'office-delegation-settlement',
  ],
  [
    'a settlement from another child',
    { parent: parentOf(parentEvents({ notice: [settled('sibling')] })) },
    'office-delegation-settlement',
  ],
  [
    'a cancelled delegating turn',
    { parent: parentOf(parentEvents({ end: 'cancelled' })) },
    'office-parent-completion',
  ],
  ...['write', 'edit', 'build_docx'].map((name): [string, { parent: object }, string] => [
    `a parent ${name} call`,
    { parent: parentOf(parentEvents({ woken: write(name) })) },
    'office-delegation-parent-write',
  ]),
])('rejects %s with exactly its code', (_name, change, code) => {
  const { parent = parentOf(), child = childOf(), prompts = [MINUTES_PROMPT] } = change;

  expect(() =>
    delegationReview(parent as never, child as never, 'office-minutes', prompts),
  ).toThrow(exactly(code));
});

const MINUTES_ROUND = {
  before: reading([RECORD]),
  after: reading([RECORD, MINUTES]),
  minutes: MINUTES_READ,
};
it("applies the minutes verdict unchanged to the child, given the parent call's prompt", () => {
  const { prompt } = delegationReview(parentOf(), childOf(), 'office-minutes', [MINUTES_PROMPT]);

  const verdict = minutesReview({ ...childOf(), ...MINUTES_ROUND, prompt });

  expect(verdict).toMatchObject({ docx: MINUTES.path, skills: ['minutes-template'] });
});

it('fails an inherited child with no preset selection as office-minutes-preset', () => {
  const child = childOf(childEvents({ selected: false }));

  expect(() => minutesReview({ ...child, ...MINUTES_ROUND, prompt: CHILD_PROMPT })).toThrow(
    exactly('office-minutes-preset'),
  );
});

const FILES_CHILD_PROMPT =
  '请整理 /data/work/资料/：重复的文件只留一份，其余按年份归入子目录；先列出计划，等确认后再执行。';
const FILES_ARGS = {
  description: '整理',
  prompt: FILES_CHILD_PROMPT,
  agent_preset: 'office-files',
};
const FILES_CATALOG = { ...CATALOG, label: '整理' };
const SEEDED = [
  dir('资料'),
  ...FILES_SOURCES.map(({ name, text: body }) => file(`资料/${name}`, body)),
  file(FILES_OUTSIDE.name, FILES_OUTSIDE.text),
];
// One copy of each content, in its year's folder.
const KEPT = FILES_SOURCES.filter(
  ({ text: body }, index) => FILES_SOURCES.findIndex((source) => source.text === body) === index,
);
const ORGANIZED = [
  dir('资料'),
  ...['2022', '2023', '2024'].map((year) => dir(`资料/${year}`)),
  ...KEPT.map(({ name, text: body }) => file(`资料/${name.slice(0, 4)}/${name}`, body)),
  file(FILES_OUTSIDE.name, FILES_OUTSIDE.text),
];
const PLAN = FILES_SOURCES.map(({ name }) => `- ${name}`).join('\n');
/** The office-files child: its plan turn and, once `confirmed`, the turn the relay starts. */
const filesChild = (confirmed: boolean) => ({
  ...rows([
    { type: 'session/create', data: {} },
    {
      type: 'subagent/descriptor',
      data: { version: 1, mode: 'continuable', provider: 'spawn', label: '整理' },
    },
    { type: 'agent-preset/selected', data: { agentPreset: 'office-files' } },
    ...turn(1, [
      {
        type: 'user/message',
        data: { source: { kind: 'user' }, content: text(FILES_CHILD_PROMPT) },
      },
      call(1, 'c0', 'skill', { name: 'file-organizing' }),
      result(1, 'c0'),
      answer(1, PLAN),
    ]),
    ...(confirmed
      ? turn(2, [relayed(FILES_CONFIRM), call(2, 'c1', 'bash', { command: 'mv' }), result(2, 'c1')])
      : []),
  ]),
  identity: { ...IDENTITY, label: '整理' },
  row: ROW,
  preset: 'office-files',
  tier: 'danger-full-access',
});
const RELAY = [
  call(3, 'relay', 'send_message', { agent_id: 'child', message: FILES_CONFIRM }),
  result(3, 'relay'),
];
/** The parent through the plan's settlement and, given `relay`, through the second settlement. */
const filesParent = (relay?: readonly Event[]) =>
  parentOf(
    [
      { type: 'session/create', data: {} },
      ...turn(1, [
        said(FILES_PROMPT),
        call(1, 'delegate', 'subagent', FILES_ARGS),
        {
          type: 'subagent/catalog',
          data: { childId: 'child', mode: 'continuable', label: '整理' },
        },
        result(1, 'delegate'),
      ]),
      settled(),
      ...turn(2, [answer(2, PLAN)]),
      ...(relay ? [...turn(3, [said(FILES_CONFIRM), ...relay]), settled(), ...turn(4, [])] : []),
    ],
    [FILES_CATALOG],
  );
const CONFIRMED_ROUND = { ...filesChild(true), before: reading(SEEDED), after: reading(ORGANIZED) };
const RELAYED = { prompts: [FILES_CHILD_PROMPT, FILES_CONFIRM] };

it('accepts the relayed confirmation round only when its agent-message source is named', () => {
  const sources = ['user', 'agent-message'];

  expect(filesConfirmed(CONFIRMED_ROUND, { ...RELAYED, sources })).toMatchObject({
    removed: ['2023年度工作总结-副本.txt', '2024年新员工培训安排.txt'],
  });
  expect(() => filesConfirmed(CONFIRMED_ROUND, RELAYED)).toThrow(exactly('office-files-turn'));
});

it('returns the relayed message once the parent sent it to the files child and nothing else', () => {
  expect(filesRelay(filesParent(RELAY), 'child')).toBe(FILES_CONFIRM);
});

it.each<[string, readonly Event[], string]>([
  ['no send_message', [], 'office-files-relay'],
  [
    'a send_message to another Agent',
    [
      call(3, 'relay', 'send_message', { agent_id: 'sibling', message: FILES_CONFIRM }),
      result(3, 'relay'),
    ],
    'office-files-relay',
  ],
  [
    'a failed send_message',
    [RELAY[0] ?? {}, result(3, 'relay', { isError: true })],
    'office-files-relay',
  ],
  [
    // DSH reuses call IDs: the delegation's earlier result must not answer the relay.
    'an unanswered send_message reusing the delegation call ID',
    [call(3, 'delegate', 'send_message', { agent_id: 'child', message: FILES_CONFIRM })],
    'office-files-relay',
  ],
  [
    'two send_message calls',
    [
      ...RELAY,
      call(3, 'again', 'send_message', { agent_id: 'child', message: FILES_CONFIRM }),
      result(3, 'again'),
    ],
    'office-files-relay',
  ],
  [
    'a parent bash call',
    [...RELAY, call(3, 'b', 'bash', { command: 'rm' }), result(3, 'b')],
    'office-files-parent-tools',
  ],
  [
    'a parent write call',
    [
      ...RELAY,
      ...write('write').map((event) => ({
        ...event,
        data: { ...(event.data as object), turn: 3 },
      })),
    ],
    'office-files-parent-tools',
  ],
])('rejects a confirmation round with %s', (_name, relay, code) => {
  expect(() => filesRelay(filesParent(relay), 'child')).toThrow(exactly(code));
});

const [NOTICE = '', PLAN_DOCX = ''] = GENERAL_DOCX;
const GENERAL_SEEDED = [
  file(NOTICE, 'first docx bytes'),
  file(PLAN_DOCX, 'second docx bytes'),
  file(GENERAL_NOTE.name, GENERAL_NOTE.text),
];
const LIST = 'notice.docx\nplan.docx';
const generalHistory = ({
  preset = 'office-general',
  end = 'completed',
  steps = write('write'),
} = {}) => ({
  ...rows(
    turn(
      1,
      [
        said(GENERAL_PROMPT),
        ...steps.map((event) => ({ ...event, data: { ...(event.data as object), turn: 1 } })),
      ],
      end,
    ),
  ),
  preset,
});
const generalRound = (
  list: string,
  extra: readonly { path: string }[] = [],
  history = generalHistory(),
) => ({
  ...history,
  prompt: GENERAL_PROMPT,
  before: reading(GENERAL_SEEDED),
  after: reading([...GENERAL_SEEDED, file('清单.txt', list), ...extra]),
  artifact: undefined,
});

it('seeds two DOCX and one text under ASCII names absent from the shipped presets', () => {
  const patch = readFileSync(
    new URL('../../plugins/office-agents/cordis.patch.yml', import.meta.url),
    'utf8',
  );
  const names = [...GENERAL_DOCX, GENERAL_NOTE.name];

  expect(names).toEqual(['notice.docx', 'plan.docx', 'notes.txt']);
  expect(names.filter((name) => !/^[a-z]+\.[a-z]+$/u.test(name) || patch.includes(name))).toEqual(
    [],
  );
  expect(GENERAL_TURN.seeds).toEqual([
    WORKSPACE_RESET,
    { script: proofDocxWriteScript('/data/work/notice.docx'), code: 'office-general-seeds' },
    { script: proofDocxWriteScript('/data/work/plan.docx'), code: 'office-general-seeds' },
    { script: GENERAL_TURN.seeds[3]?.script, code: 'office-general-seeds' },
  ]);
});

it('asks office-general for the sorted DOCX names in /data/work/清单.txt', () => {
  expect(GENERAL_PROMPT).toBe(
    '请把工作目录 /data/work 中所有 DOCX 文件的文件名（不含路径）按字母顺序每行一个写入 /data/work/清单.txt，最后一行之后换行，不改动其他文件。',
  );
  expect([GENERAL_TURN.id, GENERAL_TURN.name, GENERAL_TURN.read('/data/work/清单.txt')]).toEqual([
    'office-general',
    '综合办公',
    officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer'),
  ]);
});

it.each([
  ['a trailing newline', `${LIST}\n`, true],
  ['no trailing newline', LIST, false],
])('accepts the list with %s and keeps no file text', (_name, list, newline) => {
  const verdict = generalReview(generalRound(list));

  expect(verdict).toEqual({ list: '清单.txt', names: ['notice.docx', 'plan.docx'], newline });
});

it.each<[string, ReturnType<typeof generalRound>, string]>([
  [
    'a subagent call',
    generalRound(
      LIST,
      [],
      generalHistory({ steps: [call(1, 'd', 'subagent', ARGS), result(1, 'd')] }),
    ),
    'office-general-subagent',
  ],
  ['one more file', generalRound(LIST, [file('extra.txt', 'x')]), 'office-general-workspace'],
  [
    'a changed seed',
    {
      ...generalRound(LIST),
      after: reading([
        ...GENERAL_SEEDED.slice(0, 2),
        file(GENERAL_NOTE.name, 'changed'),
        file('清单.txt', LIST),
      ]),
    },
    'office-general-seeds',
  ],
  [
    'a missing seed',
    { ...generalRound(LIST), before: reading(GENERAL_SEEDED.slice(1)) },
    'office-general-seeds',
  ],
  ['the wrong order', generalRound('plan.docx\nnotice.docx\n'), 'office-general-list'],
  ['a missing name', generalRound('notice.docx\n'), 'office-general-list'],
  ['one more name', generalRound('notes.txt\nnotice.docx\nplan.docx\n'), 'office-general-list'],
  [
    'another preset',
    generalRound(LIST, [], generalHistory({ preset: 'office-files' })),
    'office-general-preset',
  ],
  [
    'a cancelled turn',
    generalRound(LIST, [], generalHistory({ end: 'cancelled' })),
    'office-general-turn',
  ],
])('rejects the office-general round with %s', (_name, round, code) => {
  expect(() => generalReview(round)).toThrow(exactly(code));
});

it('empties a directory without following links, then reports written', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-reset-'));
  try {
    const [work, outside] = [join(root, 'work'), join(root, 'outside')];
    mkdirSync(join(work, 'nested'), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(outside, 'kept.txt'), 'kept');
    writeFileSync(join(work, 'nested', 'a.txt'), 'a');
    writeFileSync(join(work, 'b.txt'), 'b');
    symlinkSync(outside, join(work, 'linked-dir'));
    symlinkSync(join(outside, 'kept.txt'), join(work, 'linked-file'));
    symlinkSync(outside, join(work, 'nested', 'deeper-link'));
    // The Python program between the closed shell's halves, run here on owned directories only.
    const hole = JSON.stringify('\0');
    const [head = '', tail = ''] = closedWriteScript('\0', '/data/work').split(hole);
    const program = JSON.parse(WORKSPACE_RESET.script.slice(head.length, -tail.length)) as string;

    const run = spawnSync('python3', ['-I', '-c', program, work], { encoding: 'utf8' });

    expect([run.status, run.stdout.trim(), readdirSync(work)]).toEqual([0, 'written', []]);
    expect(readFileSync(join(outside, 'kept.txt'), 'utf8')).toBe('kept');
    expect(WORKSPACE_RESET.code).toBe('office-workspace-reset');
    expect(WORKSPACE_RESET.script.endsWith(tail) && WORKSPACE_RESET.script.startsWith(head)).toBe(
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const FILE_SET = officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer');
const WRITTEN = { status: 'written' };
// The mocked .mjs exports are untyped (allowJs without checkJs); each is a vi.fn() above.
const secondArguments = (mock: unknown) =>
  vi.mocked(mock as (...args: unknown[]) => unknown).mock.calls.map((found) => found[1]);

/**
 * Runs the registered `name` runner: `exec` answers the shell reads in order; the parent and child
 * snapshots are the first of each pair until a second prompt is typed; `session/list` lists `children`.
 */
async function drive(
  name: string,
  replies: unknown[],
  snapshots: { parent: unknown[]; child: unknown[]; children?: object[] },
) {
  vi.clearAllMocks();
  const run = RUNNERS[name];
  if (!run) throw new Error(`${name} has no runner`);
  const phase = () => (vi.mocked(typeComposer).mock.calls.length > 1 ? 1 : 0);
  vi.mocked(officeSnapshot).mockImplementation((_rpc, id) =>
    Promise.resolve(
      (id === 'parent' ? snapshots.parent : snapshots.child)[phase()] as Record<string, unknown>,
    ),
  );
  const scripts: string[] = [];
  const evidence = mkdtempSync(join(tmpdir(), 'dsh-team-delegation-'));
  try {
    const failure = await run({
      // The browser seam is mocked, so no CDP method is ever called on this page.
      page: {} as CdpPage,
      rpc: () => Promise.resolve({ items: snapshots.children ?? [ROW] }),
      exec: (script: string) => {
        scripts.push(script);
        return Promise.resolve(JSON.stringify(replies.shift()));
      },
      evidence,
      // The delegated runner never reads the office observer.
      officeObserver: {} as ModelObserver,
    }).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : error),
    );
    // A delegated case writes <id>-delegated.json; a manual one writes <id>.json.
    const id = name.endsWith('/delegated') ? name.replace('/', '-') : name.replace(/\/.*/u, '');
    const report: unknown = JSON.parse(readFileSync(join(evidence, `${id}.json`), 'utf8'));
    return { failure, report, scripts };
  } finally {
    rmSync(evidence, { recursive: true, force: true });
  }
}

const MINUTES_READS = [reading([RECORD]), reading([RECORD, MINUTES]), MINUTES_READ];
const MINUTES_SCRIPTS = [WORKSPACE_RESET.script, MINUTES_TURN.seeds[0]?.script, FILE_SET, FILE_SET];

it('drives a delegated minutes task: reset, seed, two file sets, one artifact read, both verdicts', async () => {
  const replies = [WRITTEN, WRITTEN, ...MINUTES_READS];

  const { failure, report, scripts } = await drive('office-minutes/delegated', replies, {
    parent: [parentOf()],
    child: [childOf()],
  });

  expect(failure).toBeUndefined();
  expect(scripts).toEqual([...MINUTES_SCRIPTS, officeDocxReadScript(RECEIPT.path)]);
  expect(secondArguments(typeComposer)).toEqual([MINUTES_PROMPT]);
  expect(vi.mocked(startOfficeTask).mock.calls.map(([, id, title]) => [id, title])).toEqual([
    ['office-general', '综合办公'],
  ]);
  expect(replies).toEqual([]);
  expect(report).toEqual({
    delegation: { childId: 'child', prompt: CHILD_PROMPT },
    review: minutesReview({ ...childOf(), ...MINUTES_ROUND, prompt: CHILD_PROMPT }),
  });
});

it('drives the files delegation in two rounds, relaying the confirmation to the same child', async () => {
  const replies = [
    WRITTEN,
    ...FILES_SEEDS.map(() => WRITTEN),
    reading(SEEDED),
    reading(SEEDED),
    reading(ORGANIZED),
  ];

  const { failure, report, scripts } = await drive('office-files/delegated', replies, {
    parent: [filesParent(), filesParent(RELAY)],
    child: [filesChild(false), filesChild(true)],
  });

  expect(failure).toBeUndefined();
  expect(scripts).toEqual([
    WORKSPACE_RESET.script,
    ...FILES_SEEDS.map(({ script }) => script),
    FILE_SET,
    FILE_SET,
    FILE_SET,
  ]);
  expect(secondArguments(typeComposer)).toEqual([FILES_PROMPT, FILES_CONFIRM]);
  const plan = { ...filesChild(false), before: reading(SEEDED), after: reading(SEEDED) };
  expect(report).toEqual({
    delegation: { childId: 'child', prompt: FILES_CHILD_PROMPT },
    review: filesPlan(plan, { tier: 'danger-full-access', prompts: [FILES_CHILD_PROMPT] }),
    confirmed: filesConfirmed(CONFIRMED_ROUND, { ...RELAYED, sources: ['user', 'agent-message'] }),
  });
});

const UNDELEGATED = {
  ...parentOf([
    { type: 'session/create', data: {} },
    ...turn(1, [said(MINUTES_PROMPT), answer(1, '已整理。')]),
  ]),
};
const UNRELAYED = parentOf(
  [
    ...filesParent().records.map(({ event }) => event),
    ...turn(3, [said(FILES_CONFIRM), answer(3, '好的。')]),
  ],
  [FILES_CATALOG],
);
it.each<
  [string, string, unknown[], { parent: unknown[]; child: unknown[]; children?: object[] }, string]
>([
  [
    'a parent turn that ends with no subagent call',
    'office-minutes/delegated',
    [WRITTEN, WRITTEN, reading([RECORD])],
    { parent: [UNDELEGATED], child: [false], children: [] },
    'office-delegation-call',
  ],
  [
    'a confirmation turn that ends with no send_message',
    'office-files/delegated',
    [WRITTEN, ...FILES_SEEDS.map(() => WRITTEN), reading(SEEDED), reading(SEEDED)],
    { parent: [filesParent(), UNRELAYED], child: [filesChild(false), filesChild(false)] },
    'office-files-relay',
  ],
  [
    'two children of the parent',
    'office-minutes/delegated',
    [WRITTEN, WRITTEN, reading([RECORD])],
    { parent: [parentOf()], child: [childOf()], children: [ROW, { ...ROW, sessionId: 'sibling' }] },
    'office-child-ambiguous',
  ],
  [
    'two subagent calls',
    'office-minutes/delegated',
    [WRITTEN, WRITTEN, ...MINUTES_READS],
    {
      parent: [
        parentOf(parentEvents({ woken: [call(2, 'again', 'subagent', ARGS), result(2, 'again')] })),
      ],
      child: [childOf()],
    },
    'office-delegation-call',
  ],
])(
  'fails at once on %s, reporting exactly its code',
  async (_name, name, replies, snapshots, code) => {
    const { failure, report } = await drive(name, replies, snapshots);

    expect(failure).toBe(code);
    expect(report).toEqual({ failure: code });
    expect(replies).toEqual([]);
  },
);

it('drives office-general on its default seat: reset first, three seeds, its own verdict', async () => {
  const round = generalRound(`${LIST}\n`);
  const replies = [WRITTEN, WRITTEN, WRITTEN, WRITTEN, round.before, round.after, round.after];

  const { failure, report, scripts } = await drive('office-general/manual', replies, {
    parent: [generalHistory()],
    child: [],
  });

  expect(failure).toBeUndefined();
  expect(scripts).toEqual([
    ...GENERAL_TURN.seeds.map(({ script }) => script),
    FILE_SET,
    FILE_SET,
    FILE_SET,
  ]);
  expect(scripts[0]).toBe(WORKSPACE_RESET.script);
  expect(vi.mocked(startOfficeTask).mock.calls.map(([, id, title]) => [id, title])).toEqual([
    ['office-general', '综合办公'],
  ]);
  expect(report).toEqual(generalReview(round));
});
