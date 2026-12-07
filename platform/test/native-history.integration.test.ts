import { expect, it } from 'vitest';
import { answerText, callsNamed, resultEvent, resultOf, skillLoads } from './native-history.ts';
import { historyEvents } from './office-writer-oracle.ts';

const call = (callId: string, name: string, args: unknown, turn = 1) => ({
  type: 'tool/call',
  data: {
    turn,
    step: 0,
    callId,
    name,
    arguments: typeof args === 'string' || Array.isArray(args) ? args : JSON.stringify(args),
  },
});
const result = (callId: string, message: object = {}, data: object = {}) => ({
  type: 'tool/result',
  data: {
    turn: 1,
    step: 0,
    ...data,
    message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, ...message },
  },
});
const SKILLS = [
  { type: 'turn/start', data: { turn: 1 } },
  call('a', 'skill', { name: 'docx' }),
  result('a', { content: [{ type: 'text', text: 'loaded' }] }),
  call('b', 'skill', { name: 'xlsx' }),
  result('b', { isError: false }),
  call('c', 'bash', { name: 'pptx' }),
  result('c'),
];
const events = (rows: readonly object[]) =>
  historyEvents({
    records: rows.map((event, seq) => ({ event: { seq, ...event } })),
    cursor: rows.length - 1,
    hasMore: false,
  });
const replaced = (index: number, row: object) =>
  SKILLS.map((event, position) => (position === index ? row : event));

it('pairs a call with its raw native result event, and nothing when none answers it', () => {
  const history = events(SKILLS);

  const calls = callsNamed(history, 'skill');

  expect(calls.map((found) => found.seq)).toEqual([1, 3]);
  expect(resultEvent(history, 'b')).toEqual({ seq: 4, ...SKILLS[4] });
  expect(resultEvent(history, 'missing')).toBeUndefined();
});

it('reduces a native result to its joined text, meta and error flag', () => {
  const content = [{ type: 'text', text: 'started ' }, { type: 'image' }, { text: 'child-1' }];
  const meta = { result: 'ok' };
  const history = events([
    ...SKILLS,
    result('d', { content, isError: true }, { meta }),
    result('e'),
  ]);

  expect(resultOf(history, 'd')).toEqual({ text: 'started child-1', meta, isError: true });
  expect(resultOf(history, 'e')).toEqual({ text: '', meta: undefined, isError: false });
  expect(resultOf(history, 'missing')).toBeUndefined();
});

it('lists the Skills the native skill tool loaded, in call order', () => {
  expect(skillLoads(events(SKILLS))).toEqual(['docx', 'xlsx']);
});

it.each([
  { case: 'a failed result', rows: replaced(2, result('a', { isError: true })) },
  { case: 'an extra argument', rows: replaced(1, call('a', 'skill', { name: 'docx', path: '/' })) },
  { case: 'a non-JSON argument', rows: replaced(1, call('a', 'skill', 'docx')) },
  { case: 'a non-string argument', rows: replaced(1, call('a', 'skill', ['{"name":"docx"}'])) },
  { case: 'a result from another step', rows: replaced(2, result('a', {}, { step: 1 })) },
  {
    case: 'a result naming another call',
    rows: replaced(2, result('a', { source: { kind: 'tool', callId: 'b' } })),
  },
  { case: 'no result', rows: SKILLS.filter((_, position) => position !== 2) },
  {
    case: 'a result before its call',
    rows: [0, 2, 1, 3, 4, 5, 6].map((index) => SKILLS[index] ?? {}),
  },
])('does not count a Skill load with $case', ({ rows }) => {
  expect(skillLoads(events(rows))).toEqual(['xlsx']);
});

it.each([
  { case: 'an error then a retry', first: { isError: true }, retry: 'docx', loaded: ['docx'] },
  { case: 'two Skills', first: {}, retry: 'xlsx', loaded: ['docx', 'xlsx'] },
  { case: 'an unanswered call', first: undefined, retry: 'xlsx', loaded: ['xlsx'] },
])('pairs a call ID reused in the next turn within its own turn: $case', (pair) => {
  const rows = [
    { type: 'turn/start', data: { turn: 1 } },
    call('call-0', 'skill', { name: 'docx' }),
    ...(pair.first === undefined ? [] : [result('call-0', pair.first)]),
    { type: 'turn/start', data: { turn: 2 } },
    call('call-0', 'skill', { name: pair.retry }, 2),
    result('call-0', {}, { turn: 2 }),
  ];

  expect(skillLoads(events(rows))).toEqual(pair.loaded);
});

it("joins only one turn's assistant text blocks, in event order", () => {
  const said = (type: string, turn: number, content: unknown) => ({
    type,
    data: { turn, step: 0, message: { role: 'assistant', content } },
  });
  const history = events([
    { type: 'turn/start', data: { turn: 1 } },
    said('user/message', 1, [{ type: 'text', text: 'asked' }]),
    said('assistant/message', 1, [
      { type: 'text', text: 'first' },
      { type: 'thinking', text: 'reasoned' },
    ]),
    said('tool/result', 1, [{ type: 'text', text: 'tool output' }]),
    said('assistant/message', 1, [{ type: 'image' }, { type: 'text', text: 'second' }]),
    said('assistant/message', 1, null),
    said('assistant/message', 2, [{ type: 'text', text: 'later' }]),
  ]);

  const answers = [answerText(history, 1), answerText(history, 2), answerText(history, 3)];

  expect(answers).toEqual(['first\nsecond', 'later', '']);
});
