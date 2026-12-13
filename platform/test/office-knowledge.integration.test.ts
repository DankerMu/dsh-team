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
import { officeReadScript, textWriteScript } from './office-docx-fixture.ts';
import {
  KNOWLEDGE_PROMPT,
  KNOWLEDGE_SEED,
  KNOWLEDGE_SEEDS,
  knowledgeReview,
  knowledgeSourceReview,
} from './office-knowledge-case.ts';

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
  prompt = KNOWLEDGE_PROMPT,
  preset = 'office-knowledge',
  end = 'completed',
  steps = [CITATION] as object[][],
  answer = ANSWER,
} = {}) => {
  const rows = [
    { type: 'agent-preset/selected', data: { agentPreset: preset } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: text(prompt) } },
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
    'bold markup inside the phrase',
    { answer: '本轮**未**检索知识库' },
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

// The policies library and its two seed files (scripts/seed-stack.mjs), and the lane's question.
const POLICIES = 'dsh-team-seed-policies';
const EXPENSE = 'expense-policy.txt';
const ATTENDANCE = 'attendance-policy.txt';
const QUESTION = '在琥珀报销台报销需要上传哪些材料';
const CHUNK = '琥珀报销台须上传电子发票与行程单。';
const chunk = (documentName: string, datasetName = POLICIES) => ({
  content: CHUNK,
  documentName,
  datasetName,
});
const found = (step: number, chunks: object[], result = 'ok') =>
  search(
    step,
    { content: text(`知识库检索：${String(chunks.length)} 条结果`) },
    { result, chunks },
  );
const FOUND = found(1, [chunk(EXPENSE)]);
const BOTH = found(1, [chunk(EXPENSE), chunk(ATTENDANCE)]);
const CITED = `需上传发票原件（来源：${EXPENSE}，知识库：${POLICIES}）。`;
const FORMAT = '（来源：文件名，知识库：知识库名）';
const sourced = (options: Parameters<typeof history>[0] = {}) => ({
  ...ROUND,
  ...history({ prompt: QUESTION, steps: [CITATION, FOUND], answer: CITED, ...options }),
  prompt: QUESTION,
  dataset: POLICIES,
});
const SOURCED = { skills: ['citation'], searches: 1, sources: [EXPENSE], cited: [EXPENSE] };
const PAIR = { ...SOURCED, sources: [EXPENSE, ATTENDANCE], cited: [EXPENSE, ATTENDANCE] };

it.each([
  ["the Skill's own format", {}, SOURCED],
  [
    'ASCII punctuation',
    { answer: `需上传发票原件(来源:${EXPENSE},知识库:${POLICIES})。` },
    SOURCED,
  ],
  ['a space before the colon', { answer: `需上传发票原件（来源 ：${EXPENSE}）。` }, SOURCED],
  ['a bold, backticked name', { answer: `需上传发票原件（来源：**\`${EXPENSE}\`**）。` }, SOURCED],
  [
    'names in 「」 and 《》',
    { answer: `需上传发票原件（来源：「${EXPENSE}」；来源：《${EXPENSE}》）` },
    SOURCED,
  ],
  [
    'two citations of two retrieved files',
    {
      steps: [CITATION, BOTH],
      answer: `需上传发票原件（来源：${EXPENSE}）。考勤（来源：${ATTENDANCE}）。`,
    },
    PAIR,
  ],
  [
    'one citation listing two retrieved files with 、',
    { steps: [CITATION, BOTH], answer: `需上传发票原件（来源：${EXPENSE}、${ATTENDANCE}）。` },
    PAIR,
  ],
  [
    'the library named before the source',
    { answer: `需上传发票原件（知识库：${POLICIES}，来源：${EXPENSE}）。` },
    SOURCED,
  ],
  [
    "the Skill's format copied beside a real citation",
    { answer: `引用格式为${FORMAT}。${CITED}` },
    SOURCED,
  ],
  [
    'a no-results search, then an ok one',
    { steps: [CITATION, found(1, [], 'no-results'), found(2, [chunk(EXPENSE)])] },
    { ...SOURCED, searches: 2 },
  ],
])('accepts sources cited as %s and returns names only', (_name, options, verdict) => {
  const review = knowledgeSourceReview(sourced(options));

  expect(review).toEqual(verdict);
  expect(JSON.stringify(review)).not.toMatch(/发票|行程单/u);
});

it.each([
  [
    'no ok search',
    'retrieval',
    sourced({ steps: [CITATION, found(1, [chunk(EXPENSE)], 'no-results')] }),
  ],
  ['an ok search with no chunks', 'retrieval', sourced({ steps: [CITATION, found(1, [])] })],
  [
    'a chunk from another library',
    'scope',
    sourced({
      steps: [
        CITATION,
        found(1, [chunk(EXPENSE), chunk('product-catalog.txt', 'dsh-team-seed-products')]),
      ],
    }),
  ],
  ['an answer without 来源', 'citation', sourced({ answer: '需上传发票原件和费用明细单。' })],
  ["only the Skill's format copied", 'citation', sourced({ answer: `需上传发票原件${FORMAT}。` })],
  [
    'an empty name after 来源',
    'citation',
    sourced({ answer: `需上传发票原件（来源：，知识库：${POLICIES}）。` }),
  ],
  [
    'a seed file not retrieved, beside a retrieved one',
    'citation',
    sourced({ answer: `${CITED}考勤另见（来源：${ATTENDANCE}，知识库：${POLICIES}）。` }),
  ],
  [
    'a 、 list with one file not retrieved',
    'citation',
    sourced({ answer: `需上传发票原件（来源：${EXPENSE}、${ATTENDANCE}）。` }),
  ],
  [
    'a made-up file name',
    'citation',
    sourced({ answer: `需上传发票原件（来源：报销管理办法.docx）。` }),
  ],
  [
    'six searches',
    'budget',
    sourced({
      steps: [CITATION, ...[1, 2, 3, 4, 5, 6].map((step) => found(step, [chunk(EXPENSE)]))],
    }),
  ],
  ['an added file', 'workspace', { ...sourced(), after: reading(SEED, NOTE) }],
  ['the general preset', 'preset', sourced({ preset: 'office-general' })],
  ['no citation Skill loaded', 'skill', sourced({ steps: [FOUND] })],
])('rejects a sourced answer with %s', (_name, code, round) => {
  expect(() => knowledgeSourceReview(round)).toThrow(`office-knowledge-${code}`);
});

it('keeps the shipped preset and Skill free of the question and the seed', () => {
  const bundle = new URL('../../plugins/office-agents/', import.meta.url);
  const patch = readFileSync(new URL('cordis.patch.yml', bundle), 'utf8');
  const skill = readFileSync(new URL('skills/office-knowledge/citation/SKILL.md', bundle), 'utf8');
  const words = ['报销', '本周安排', '部门例会'];

  // The check reads the patch that ships the knowledge preset, not one without it.
  expect(patch).toContain('    - id: preset-office-knowledge\n');
  expect([patch, skill].flatMap((text) => words.filter((word) => text.includes(word)))).toEqual([]);
});

// The whole /data/work file set, read before and after the turn.
const FILE_SET = officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer');
const SEED_WRITE = textWriteScript(SEED_TEXT, '/data/work/本周安排.txt');
// The mocked .mjs exports are untyped (allowJs without checkJs); each is a vi.fn() above.
const secondArguments = (mock: unknown) =>
  vi.mocked(mock as (...args: unknown[]) => unknown).mock.calls.map((call) => call[1]);
// Runs the registered runner; `exec` answers the shell reads in order and keeps each script.
async function drive(replies: unknown[], turn: Record<string, unknown>) {
  const run = RUNNERS['office-knowledge/manual'];
  if (!run) throw new Error('office-knowledge/manual has no runner');
  const scripts: string[] = [];
  const evidence = mkdtempSync(join(tmpdir(), 'dsh-team-knowledge-'));
  vi.mocked(officeSnapshot).mockResolvedValueOnce(turn);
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
      report: JSON.parse(readFileSync(join(evidence, 'office-knowledge.json'), 'utf8')) as unknown,
    };
  } finally {
    rmSync(evidence, { recursive: true, force: true });
  }
}

it('drives one knowledge turn after the seed and keeps only the verdict', async () => {
  const replies = [{ status: 'written' }, ROUND.before, ROUND.after];

  const { failure, scripts, report } = await drive(replies, history());

  expect(failure).toBeUndefined();
  expect(scripts).toEqual([SEED_WRITE, FILE_SET, FILE_SET]);
  expect(secondArguments(typeComposer)).toEqual([KNOWLEDGE_PROMPT]);
  expect(secondArguments(clickAllowOnce)).toEqual(['报销']);
  expect(vi.mocked(startOfficeTask).mock.calls.map(([, id, name]) => [id, name])).toEqual([
    ['office-knowledge', '制度与知识检索'],
  ]);
  expect(vi.mocked(boundSession).mock.calls.map(([, , preset]) => preset)).toEqual([
    'office-knowledge',
  ]);
  expect(replies).toEqual([]);
  expect(report).toEqual(knowledgeReview(ROUND));
});

it('fails the workspace on one added 回答.md without a read script', async () => {
  const replies = [{ status: 'written' }, ROUND.before, reading(SEED, file('回答.md', ANSWER))];

  const { failure, scripts, report } = await drive(replies, history());

  expect(failure).toMatchObject({ message: 'office-knowledge-workspace' });
  expect(scripts).toEqual([SEED_WRITE, FILE_SET, FILE_SET]);
  expect(replies).toEqual([]);
  expect(report).toEqual({ failure: 'office-knowledge-workspace', construction: [] });
});

// Last in this file: the run stops before officeSnapshot, so the snapshot drive queues stays unused.
it('stops at the seed when it already exists, before starting the task', async () => {
  vi.mocked(startOfficeTask).mockClear();
  const replies = [{ status: 'exists' }];

  const { failure, scripts, report } = await drive(replies, history());

  expect(failure).toMatchObject({ message: 'office-knowledge-seeds' });
  expect(scripts).toEqual([SEED_WRITE]);
  expect(startOfficeTask).not.toHaveBeenCalled();
  expect(replies).toEqual([]);
  expect(report).toEqual({ failure: 'office-knowledge-seeds' });
});
