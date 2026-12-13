import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import { clickAllowOnce, typeComposer } from '../../scripts/probe-dsh-api-ui.mjs';
import { RUNNERS } from './model-agent-runners.ts';
import type { ModelObserver } from './model-observer-fixture.ts';
import { boundSession, officeSnapshot, startOfficeTask } from './office-agent-model-fixture.mjs';
import { READ_FILE_SET, READ_PPTX } from './office-artifacts.ts';
import { officeReadScript } from './office-docx-fixture.ts';
import { SLIDE_TITLES, SLIDES_PROMPT, slidesReview } from './office-slides-case.ts';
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

it('keeps three distinct compact titles, none inside another', () => {
  // The fixture's titles, in slide order (tasks.md, Build shape (8.2)).
  expect(SLIDE_TITLES).toEqual(['年度工作回顾', '存在的主要问题', '明年工作计划']);
  expect(new Set(SLIDE_TITLES).size).toBe(SLIDE_TITLES.length);
  const nested = SLIDE_TITLES.filter((title) =>
    SLIDE_TITLES.some((other) => other !== title && other.includes(title)),
  );
  expect(nested).toEqual([]);
  expect(SLIDE_TITLES.filter((title) => compactText(title) !== title)).toEqual([]);
});

it('asks for the three-slide deck at its work path, quoting the titles in slide order', () => {
  expect(SLIDES_PROMPT).toBe(
    '请生成一份三页的演示文稿 /data/work/年度总结.pptx，作为年度工作汇报的提纲：三页的标题依次为「年度工作回顾」「存在的主要问题」「明年工作计划」，每页正文列出这一部分要讲的两三个要点。',
  );
  const at = SLIDE_TITLES.map((title) => SLIDES_PROMPT.indexOf(`「${title}」`));
  expect(at.every((index, i) => index >= 0 && (i === 0 || index > (at[i - 1] ?? 0)))).toBe(true);
  expect(SLIDES_PROMPT).toContain('/data/work/年度总结.pptx');
  expect(SLIDES_PROMPT).toContain('三页');
});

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
  preset = 'office-slides',
  end = 'completed',
  skills = [skill(0, 'office-pptx')],
} = {}) => {
  const events = [
    { type: 'agent-preset/selected', data: { agentPreset: preset } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: content(SLIDES_PROMPT) } },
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
  size: 30000,
  sha256: sha.repeat(64),
});
const files = (...entries: { path: string; kind: string }[]) => ({
  status: 'parsed',
  path: '/data/work',
  entries: entries.sort((a, b) => (a.path < b.path ? -1 : 1)),
});
const after = (...entries: { path: string; kind: string }[]) => ({ after: files(...entries) });
const DECK = entry('年度总结.pptx', 'b');
const NOTE = entry('说明.txt');
const PATH = '/data/work/年度总结.pptx';
// A deck as READ_PPTX reads it: one title, text or null, per slide.
const deck = (...titles: (string | null)[]) => ({
  deck: { status: 'parsed', path: PATH, slides: titles.map((title) => ({ title })) },
});
const [ONE = '', TWO = '', THREE = ''] = SLIDE_TITLES;
const ROUND = {
  ...history(),
  prompt: SLIDES_PROMPT,
  before: files(),
  ...after(DECK),
  ...deck(ONE, TWO, THREE),
};

it('accepts the three titled slides and returns the skills, deck and count, no title', () => {
  const verdict = slidesReview(ROUND);

  expect(verdict).toEqual({ skills: ['office-pptx'], deck: '年度总结.pptx', slides: 3 });
  const json = JSON.stringify(verdict);
  expect(SLIDE_TITLES.filter((title) => json.includes(title))).toEqual([]);
});

it.each([
  ['spaces around a title and a \\v inside it', deck(ONE, ` 存在的\v主要问题 `, THREE)],
  ['a title in bold markup', deck(ONE, `**${TWO}**`, THREE)],
  [
    'office-docx loaded beside office-pptx',
    history({ skills: [skill(0, 'office-docx'), skill(1, 'office-pptx')] }),
  ],
  ['an unrelated file kept unchanged', { before: files(NOTE), ...after(NOTE, DECK) }],
])('accepts a deck with %s', (_name, change) => {
  expect(slidesReview({ ...ROUND, ...change })).toMatchObject({
    deck: '年度总结.pptx',
    slides: 3,
  });
});

it.each([
  ['the data preset', 'preset', history({ preset: 'office-data' })],
  ['a cancelled turn', 'turn', history({ end: 'cancelled' })],
  [
    'a failed office-pptx load',
    'skill',
    history({ skills: [skill(0, 'office-pptx', { isError: true, content: content('none') })] }),
  ],
  ['only office-xlsx loaded', 'skill', history({ skills: [skill(0, 'office-xlsx')] })],
  ['no new file', 'workspace', after()],
  ['a build_deck.py beside it', 'workspace', after(DECK, entry('build_deck.py'))],
  [
    'a .dsh-office.x1 directory beside it',
    'workspace',
    after(DECK, { path: '.dsh-office.x1', kind: 'dir' }),
  ],
  ['a 年度总结.pdf beside it', 'workspace', after(DECK, entry('年度总结.pdf'))],
  ['only a 年度总结.pdf', 'workspace', after(entry('年度总结.pdf'))],
  ['演示文稿.pptx', 'workspace', after({ ...DECK, path: '演示文稿.pptx' })],
  [
    'a changed earlier file',
    'workspace',
    { before: files(NOTE), ...after(entry(NOTE.path, 'c'), DECK) },
  ],
  ['an unreadable reading', 'pptx', { deck: { status: 'unreadable', path: PATH } }],
  ['a reading of another file', 'pptx', { deck: { ...ROUND.deck, path: '/data/work/其他.pptx' } }],
  [
    'a slide with an extra field',
    'pptx',
    {
      deck: {
        ...ROUND.deck,
        slides: [{ title: ONE, body: '要点' }, { title: TWO }, { title: THREE }],
      },
    },
  ],
  ['two slides', 'count', deck(ONE, TWO)],
  // -count precedes -titles: a cover slide first, so no title sits on its page either.
  ['a cover slide first', 'count', deck('年度总结', ONE, TWO, THREE)],
  ['a text-box title on slide 2', 'titles', deck(ONE, null, THREE)],
  ['an empty title on slide 2', 'titles', deck(ONE, '', THREE)],
  ['slides 1 and 3 swapped', 'titles', deck(THREE, TWO, ONE)],
  ['a numbered title', 'titles', deck(`一、${ONE}`, TWO, THREE)],
])('rejects a deck with %s', (_name, code, change) => {
  expect(() => slidesReview({ ...ROUND, ...change })).toThrow(`office-slides-${code}`);
});

it('keeps the shipped presets free of the deck: no slide title or deck name', () => {
  const patch = readFileSync(
    new URL('../../plugins/office-agents/cordis.patch.yml', import.meta.url),
    'utf8',
  );

  // The check reads the patch that ships the slides preset, not one without it.
  expect(patch).toContain('    - id: preset-office-slides\n');
  expect([...SLIDE_TITLES, '年度总结'].filter((name) => patch.includes(name))).toEqual([]);
});

const FILE_SET = officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer');
// The new deck's whole read script, built here from READ_PPTX rather than the case's own reader.
const DECK_READ = officeReadScript(READ_PPTX, PATH, 'office-pptx-observer');
// The mocked .mjs exports are untyped (allowJs without checkJs); each is a vi.fn() above.
const secondArguments = (mock: unknown) =>
  vi.mocked(mock as (...args: unknown[]) => unknown).mock.calls.map((call) => call[1]);
// Runs the registered runner; `exec` answers the shell reads in order and keeps each script.
async function drive(replies: unknown[], turn: Record<string, unknown>) {
  const run = RUNNERS['office-slides/manual'];
  if (!run) throw new Error('office-slides/manual has no runner');
  const scripts: string[] = [];
  const evidence = mkdtempSync(join(tmpdir(), 'dsh-team-slides-'));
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
      report: JSON.parse(readFileSync(join(evidence, 'office-slides.json'), 'utf8')) as unknown,
    };
  } finally {
    rmSync(evidence, { recursive: true, force: true });
  }
}

it('drives one slides turn with no seed, reads the new deck as PPTX and keeps the verdict', async () => {
  const replies = [ROUND.before, ROUND.after, ROUND.deck];

  const { failure, scripts, report } = await drive(replies, history());

  expect(failure).toBeUndefined();
  expect(scripts).toEqual([FILE_SET, FILE_SET, DECK_READ]);
  expect(secondArguments(typeComposer)).toEqual([SLIDES_PROMPT]);
  expect(secondArguments(clickAllowOnce)).toEqual(['pptx']);
  expect(vi.mocked(startOfficeTask).mock.calls.map(([, id, name]) => [id, name])).toEqual([
    ['office-slides', '演示文稿'],
  ]);
  expect(vi.mocked(boundSession).mock.calls.map(([, , preset]) => preset)).toEqual([
    'office-slides',
  ]);
  expect(replies).toEqual([]);
  expect(report).toEqual(slidesReview(ROUND));
});

it('fails the workspace when a build_deck.py lands beside the deck, without reading it', async () => {
  const replies = [ROUND.before, after(DECK, entry('build_deck.py')).after];

  const { failure, scripts, report } = await drive(replies, history());

  expect(failure).toMatchObject({ message: 'office-slides-workspace' });
  expect(scripts).toEqual([FILE_SET, FILE_SET]);
  expect(replies).toEqual([]);
  expect(report).toEqual({ failure: 'office-slides-workspace', construction: [] });
});
