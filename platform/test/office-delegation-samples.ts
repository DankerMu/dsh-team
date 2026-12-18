// Native-history and file-set samples shared by the delegation verdict and runner tests.
import { createHash } from 'node:crypto';
import { GENERAL_DOCX, GENERAL_NOTE, GENERAL_PROMPT } from './office-delegation-case.ts';
import { FILES_CONFIRM, FILES_OUTSIDE, FILES_PROMPT, FILES_SOURCES } from './office-files-case.ts';
import { ACTION_ITEMS, MINUTES_PROMPT, MINUTES_RECORD } from './office-minutes-case.ts';

export type Event = Record<string, unknown>;
const text = (value: string) => [{ type: 'text', text: value }];
export const rows = (events: readonly Event[]) => ({
  records: events.map((event, seq) => ({ event: { seq, ...event } })),
  cursor: events.length - 1,
  hasMore: false,
});
export const exactly = (code: string) => new RegExp(`^${code}$`);
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const file = (path: string, value: string) => ({
  path,
  kind: 'file',
  size: Buffer.byteLength(value),
  sha256: sha256(value),
});
const dir = (path: string) => ({ path, kind: 'dir' });
// A READ_FILE_SET reading of /data/work: entries in UTF-16 path order.
export const reading = (entries: readonly { path: string }[]) => ({
  status: 'parsed',
  path: '/data/work',
  entries: [...entries].sort((a, b) => (a.path < b.path ? -1 : 1)),
});
export const call = (turn: number, callId: string, name: string, args: object) => ({
  type: 'tool/call',
  data: { turn, step: 0, callId, name, arguments: JSON.stringify(args) },
});
export const result = (turn: number, callId: string, extra: object = {}) => ({
  type: 'tool/result',
  data: {
    turn,
    step: 0,
    message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, ...extra },
  },
});
export const turn = (number: number, steps: readonly Event[], end = 'completed') => [
  { type: 'turn/start', data: { turn: number } },
  ...steps,
  { type: 'turn/end', data: { turn: number, reason: { kind: end } } },
];
export const said = (prompt: string) => ({
  type: 'user/message',
  data: { source: { kind: 'user', rpcId: `rpc-${prompt}` }, content: text(prompt) },
});
export const settled = (child = 'child') => ({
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
export const answer = (number: number, value: string) => ({
  type: 'assistant/message',
  data: { turn: number, message: { content: text(value) } },
});

// The model-written child task: not the employee's prompt, so the review must take this one.
export const CHILD_PROMPT =
  '请把 /data/work/会议记录.txt 整理成会议纪要并保存为 DOCX，每项待办写明责任人。';
export const ARGS = { description: '纪要', prompt: CHILD_PROMPT, agent_preset: 'office-minutes' };
export const CATALOG = { id: 'child', mode: 'continuable', label: '纪要' };
export const ROW = {
  sessionId: 'child',
  origin: 'subagent',
  parentSessionId: 'parent',
  cwd: '/data/work',
};
const IDENTITY = { mode: 'continuable', label: '纪要', seq: 1 };
/** The office-general parent: the delegating turn, the child's settlement, the turn it wakes. */
export const parentEvents = ({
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
export const parentOf = (
  events: readonly Event[] = parentEvents(),
  catalog: unknown[] = [CATALOG],
) => ({
  ...rows(events),
  sessionId: 'parent',
  cwd: '/data/work',
  preset: 'office-general',
  catalog,
});
export const RECORD = file('会议记录.txt', MINUTES_RECORD);
export const MINUTES = { path: '会议纪要.docx', kind: 'file', size: 9000, sha256: 'b'.repeat(64) };
export const RECEIPT = {
  path: `/data/work/${MINUTES.path}`,
  bytes: 9000,
  sha256: MINUTES.sha256,
  uid: 1001,
};
/** The office-minutes child: spawned with its preset unless `selected` is false, one turn. */
export const childEvents = ({ selected = true, descriptor = {} } = {}) => [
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
export const childOf = (events: readonly Event[] = childEvents(), row: object = ROW) => ({
  ...rows(events),
  identity: IDENTITY,
  row,
  preset: 'office-minutes',
  tier: 'danger-full-access',
});
const LINES = ACTION_ITEMS.map(
  ({ item, owner }, index) => `${String(index + 1)}. ${item}——责任人：${owner}`,
);
export const MINUTES_READ = {
  status: 'parsed',
  path: RECEIPT.path,
  uid: 1001,
  bytes: MINUTES.size,
  sha256: MINUTES.sha256,
  paragraphs: ['行政部第四季度工作例会纪要', '待办事项', ...LINES],
};

export const MINUTES_ROUND = {
  before: reading([RECORD]),
  after: reading([RECORD, MINUTES]),
  minutes: MINUTES_READ,
};

export const write = (name: string) => [call(2, 'w', name, { path: 'x' }), result(2, 'w')];

export const FILES_CHILD_PROMPT =
  '请整理 /data/work/资料/：重复的文件只留一份，其余按年份归入子目录；先列出计划，等确认后再执行。';
const FILES_ARGS = {
  description: '整理',
  prompt: FILES_CHILD_PROMPT,
  agent_preset: 'office-files',
};
const FILES_CATALOG = { ...CATALOG, label: '整理' };
export const SEEDED = [
  dir('资料'),
  ...FILES_SOURCES.map(({ name, text: body }) => file(`资料/${name}`, body)),
  file(FILES_OUTSIDE.name, FILES_OUTSIDE.text),
];
// One copy of each content, in its year's folder.
const KEPT = FILES_SOURCES.filter(
  ({ text: body }, index) => FILES_SOURCES.findIndex((source) => source.text === body) === index,
);
export const ORGANIZED = [
  dir('资料'),
  ...['2022', '2023', '2024'].map((year) => dir(`资料/${year}`)),
  ...KEPT.map(({ name, text: body }) => file(`资料/${name.slice(0, 4)}/${name}`, body)),
  file(FILES_OUTSIDE.name, FILES_OUTSIDE.text),
];
const PLAN = FILES_SOURCES.map(({ name }) => `- ${name}`).join('\n');
/** The office-files child: its plan turn and, once `confirmed`, the turn the relay starts. */
export const filesChild = (
  confirmed: boolean,
  { message = relayed(FILES_CONFIRM), end = 'completed' }: { message?: Event; end?: string } = {},
) => ({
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
      ? turn(2, [message, call(2, 'c1', 'bash', { command: 'mv' }), result(2, 'c1')], end)
      : []),
  ]),
  identity: { ...IDENTITY, label: '整理' },
  row: ROW,
  preset: 'office-files',
  tier: 'danger-full-access',
});
export const RELAY = [
  call(3, 'relay', 'send_message', { agent_id: 'child', message: FILES_CONFIRM }),
  result(3, 'relay'),
];
/**
 * The parent through the plan's settlement (its woken turn `woken`) and, given `relay`, through
 * the confirmation turn ending as `end` and, when `settles`, the second settlement and its wake.
 */
export const filesParent = (
  relay?: readonly Event[],
  { woken = [answer(2, PLAN)] as readonly Event[], end = 'completed', settles = true } = {},
) =>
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
      ...turn(2, woken),
      ...(relay ? turn(3, [said(FILES_CONFIRM), ...relay], end) : []),
      ...(relay && settles ? [settled(), ...turn(4, [])] : []),
    ],
    [FILES_CATALOG],
  );
export const CONFIRMED_ROUND = {
  ...filesChild(true),
  before: reading(SEEDED),
  after: reading(ORGANIZED),
};
export const RELAYED = { prompts: [FILES_CHILD_PROMPT, FILES_CONFIRM] };

export const [NOTICE = '', PLAN_DOCX = ''] = GENERAL_DOCX;
export const GENERAL_SEEDED = [
  file(NOTICE, 'first docx bytes'),
  file(PLAN_DOCX, 'second docx bytes'),
  file(GENERAL_NOTE.name, GENERAL_NOTE.text),
];
export const LIST = 'notice.docx\nplan.docx';
export const generalHistory = ({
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
export const generalRound = (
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
