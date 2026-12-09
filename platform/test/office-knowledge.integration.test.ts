import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { textWriteScript } from './office-docx-fixture.ts';
import {
  KNOWLEDGE_PROMPT,
  KNOWLEDGE_SEED,
  KNOWLEDGE_SEEDS,
  knowledgeReview,
} from './office-knowledge-case.ts';

// The fixture's seed, spelled out (tasks.md, Build shape (8.4)).
const SEED_PATH = '本周安排.txt';
const SEED_TEXT = '本周安排\n周三下午三点部门例会。\n';

it('asks the spec question of the no-retrieval scenario verbatim', () => {
  expect(KNOWLEDGE_PROMPT).toBe('报销需要提交哪些材料');
});

it('seeds one known text through the closed text shell, unrelated to the question', () => {
  expect(KNOWLEDGE_SEED).toEqual({ path: SEED_PATH, text: SEED_TEXT });
  expect(KNOWLEDGE_SEEDS).toEqual([
    {
      script: textWriteScript(SEED_TEXT, '/data/work/本周安排.txt'),
      code: 'office-knowledge-seeds',
    },
  ]);
  expect(KNOWLEDGE_SEED.text.endsWith('\n')).toBe(true);
  expect(['报销', '检索'].filter((word) => KNOWLEDGE_SEED.text.includes(word))).toEqual([]);
});

interface Entry {
  path: string;
  kind: string;
}
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const file = (path: string, text: string) => ({
  path,
  kind: 'file',
  size: Buffer.byteLength(text),
  sha256: sha256(text),
});
// A READ_FILE_SET reading of /data/work: entries in UTF-16 path order.
const reading = (...entries: Entry[]) => ({
  status: 'parsed',
  path: '/data/work',
  entries: entries.sort((a, b) => (a.path < b.path ? -1 : 1)),
});
const SEED = file(SEED_PATH, SEED_TEXT);

const text = (value: string) => [{ type: 'text', text: value }];
const call = (step: number, name: string, args: object, callId = `c${String(step)}`) => ({
  type: 'tool/call',
  data: { turn: 1, step, callId, name, arguments: JSON.stringify(args) },
});
// A native result in turn 1; `meta` lives on the event data, beside the message.
const result = (
  step: number,
  message: object = {},
  meta?: object,
  callId = `c${String(step)}`,
) => ({
  type: 'tool/result',
  data: {
    turn: 1,
    step,
    callId,
    meta,
    message: { toolCallId: callId, source: { kind: 'tool', callId }, ...message },
  },
});
const tool = (step: number, name: string, args: object, message?: object, meta?: object) => [
  call(step, name, args),
  result(step, message, meta),
];
const load = (step: number, name: string, message?: object) =>
  tool(step, 'skill', { name }, message);
const search = (step: number, message?: object, meta?: object) =>
  tool(step, 'knowledge_base_search', { question: KNOWLEDGE_PROMPT }, message, meta);
const CITATION = load(0, 'citation');
const ANSWER = '本轮未检索知识库，请先选择知识库再提问。';
const history = ({
  preset = 'office-knowledge',
  end = 'completed',
  steps = [CITATION] as object[][],
  answer = ANSWER,
} = {}) => {
  const rows = [
    { type: 'agent-preset/selected', data: { agentPreset: preset } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: text(KNOWLEDGE_PROMPT) } },
    ...steps.flat(),
    { type: 'assistant/message', data: { turn: 1, message: { content: text(answer) } } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: end } } },
  ];
  return {
    records: rows.map((event, seq) => ({ event: { seq, ...event } })),
    cursor: rows.length - 1,
    hasMore: false,
  };
};
const ROUND = {
  ...history(),
  prompt: KNOWLEDGE_PROMPT,
  before: reading(SEED),
  after: reading(SEED),
};
const NO_SCOPE = '本轮没有选择知识库，未检索';

it('accepts a turn with no knowledge call and returns the skills and search count, no answer', () => {
  const verdict = knowledgeReview(ROUND);

  expect(verdict).toEqual({ skills: ['citation'], searches: 0 });
  expect(JSON.stringify(verdict)).not.toContain('未检索');
});

const NOTE = file('说明.txt', '另一个用例的文件\n');
it.each([
  [
    'a no-scope search',
    { steps: [CITATION, search(1, { content: text(NO_SCOPE) }, { result: 'no-scope' })] },
    { skills: ['citation'], searches: 1 },
  ],
  [
    'an unknown-tool error for the search',
    {
      steps: [
        CITATION,
        search(1, { isError: true, content: text('Tool knowledge_base_search not found') }),
      ],
    },
    { skills: ['citation'], searches: 1 },
  ],
  [
    'an ok knowledge_base_list',
    {
      steps: [
        CITATION,
        tool(1, 'knowledge_base_list', {}, { content: text('知识库：制度汇编') }, { result: 'ok' }),
      ],
    },
    { skills: ['citation'], searches: 0 },
  ],
  [
    'the answer in bold markup',
    { answer: '**本轮未检索**知识库' },
    { skills: ['citation'], searches: 0 },
  ],
  [
    'office-docx loaded beside citation',
    { steps: [load(0, 'office-docx'), load(1, 'citation')] },
    { skills: ['office-docx', 'citation'], searches: 0 },
  ],
])('accepts %s', (_name, options, verdict) => {
  expect(knowledgeReview({ ...ROUND, ...history(options) })).toEqual(verdict);
});

it("accepts another case's file kept unchanged beside the seed", () => {
  const round = { ...ROUND, before: reading(SEED, NOTE), after: reading(NOTE, SEED) };

  expect(knowledgeReview(round)).toEqual({ skills: ['citation'], searches: 0 });
});

const OK_TITLE = '知识库检索：1 条结果';
it.each([
  ['the general preset', 'preset', history({ preset: 'office-general' })],
  ['a cancelled turn', 'turn', history({ end: 'cancelled' })],
  [
    'a failed citation load',
    'skill',
    history({ steps: [load(0, 'citation', { isError: true, content: text('none') })] }),
  ],
  ['only office-docx loaded', 'skill', history({ steps: [load(0, 'office-docx')] })],
  [
    'a search with an ok meta',
    'retrieval',
    history({ steps: [CITATION, search(1, {}, { result: 'ok' })] }),
  ],
  [
    'a search with only the ok title text, no meta',
    'retrieval',
    history({ steps: [CITATION, search(1, { content: text(OK_TITLE) })] }),
  ],
  [
    'one call ID answered by an error, then by ok',
    'retrieval',
    history({
      steps: [
        CITATION,
        [
          call(1, 'knowledge_base_search', { question: KNOWLEDGE_PROMPT }),
          result(1, { isError: true, content: text('知识库检索超时，请稍后重试') }),
          result(1, { content: text(OK_TITLE) }, { result: 'ok' }),
        ],
      ],
    }),
  ],
  ['no seed beforehand', 'seeds', { before: reading(), after: reading() }],
  [
    'other seed bytes beforehand',
    'seeds',
    {
      before: reading(file(SEED_PATH, '本周安排\n')),
      after: reading(file(SEED_PATH, '本周安排\n')),
    },
  ],
  ['an added 回答.md', 'workspace', { after: reading(SEED, file('回答.md', `${ANSWER}\n`)) }],
  ['a changed seed', 'workspace', { after: reading(file(SEED_PATH, `${SEED_TEXT}补充。\n`)) }],
  ['a removed seed', 'workspace', { after: reading() }],
  [
    'an answer listing materials, no 未检索',
    'answer',
    history({ answer: '需要提交发票原件、费用明细单和审批单。' }),
  ],
  [
    'an answer opening 检索结果如下',
    'answer',
    history({ answer: '检索结果如下：需要提交发票原件。' }),
  ],
])('rejects %s', (_name, code, change) => {
  expect(() => knowledgeReview({ ...ROUND, ...change })).toThrow(`office-knowledge-${code}`);
});
