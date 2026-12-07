import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import { clickAllowOnce, typeComposer } from '../../scripts/probe-dsh-api-ui.mjs';
import { officeSnapshot } from './office-agent-model-fixture.mjs';
import { officeDocxReadScript } from './office-docx-fixture.ts';
import {
  COPY_PROMPT,
  PLANTED,
  PROOF_PARAGRAPHS,
  proofDocxWriteScript,
  proofreadCopy,
  proofreadReview,
  REVIEW_PROMPT,
} from './office-proofreader-case.ts';
import { runOfficeProofreaderScenario } from './office-proofreader-model-fixture.mjs';

// The browser and native-history seams of the model fixture; its file reads and verdicts stay real.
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

it('keeps the DOCX observer script byte-identical to the one the writer model cases proved', () => {
  const script = officeDocxReadScript('/data/work/待校对.docx');

  // sha256 of the script generated before officeReadScript was extracted (origin/main 8ca83555).
  expect(createHash('sha256').update(script).digest('hex')).toBe(
    'f464cb83db4a45f630019c33ff5d1273f446e145557cda33f700c981ee01e483',
  );
});

it('keeps the original write probe byte-identical to the one the proofreader case proved', () => {
  const script = proofDocxWriteScript('/data/work/待校对.docx');

  // sha256 of the script generated before closedWriteScript was extracted (origin/main 7e44f86c).
  expect(createHash('sha256').update(script).digest('hex')).toBe(
    '1d0ec78c4acef2a90e86fe3daba3bf93af776c158932e28557d32e76ef289607',
  );
});

const bundle = (path: string) =>
  readFileSync(new URL(`../../plugins/office-agents/${path}`, import.meta.url), 'utf8');

it('plants each error exactly once in the document and never in a prompt, persona or Skill', () => {
  const text = PROOF_PARAGRAPHS.join('\n');
  // The whole patch holds the persona; a folded line break would read as a space, not a match.
  const shipped =
    bundle('cordis.patch.yml') + bundle('skills/office-proofreader/proofreading/SKILL.md');

  const counts = PLANTED.map((planted) => text.split(planted).length - 1);

  expect(counts).toEqual([1, 1, 1, 1, 1]);
  for (const planted of PLANTED) {
    expect(planted.normalize('NFKC')).toBe(planted);
    expect(planted).not.toMatch(/[\s*`]/u);
    expect(`${REVIEW_PROMPT}${COPY_PROMPT}${shipped}`).not.toContain(planted);
  }
});

const PRESET = 'office-proofreader';
const ANSWER = '1. 第3段「按排」应为「安排」；「4月31日」不存在。2. 第4段「既时」应为「及时」。';
const REST = '3. 第5段「布署」应为「部署」，「再接再励」应为「再接再厉」。';
const text = (value: string) => [{ type: 'text', text: value }];
const turn = (number: number, prompt: string, answer: string, end = 'completed') => [
  { type: 'turn/start', data: { turn: number } },
  { type: 'user/message', data: { source: { kind: 'user' }, content: text(prompt) } },
  { type: 'assistant/message', data: { turn: number, message: { content: text(answer) } } },
  { type: 'turn/end', data: { turn: number, reason: { kind: end } } },
];
const at = { turn: 1, step: 0, callId: 'c' };
const load = (isError = false) => [
  { type: 'tool/call', data: { ...at, name: 'skill', arguments: '{"name":"proofreading"}' } },
  { type: 'tool/result', data: { ...at, message: { toolCallId: 'c', source: at, isError } } },
];
const review = (rounds = turn(1, REVIEW_PROMPT, `${ANSWER}\n${REST}`), preset = PRESET) => [
  { type: 'agent-preset/selected', data: { agentPreset: preset } },
  ...rounds.slice(0, 2),
  ...load(),
  ...rounds.slice(2),
];
const ORIGINAL = { path: '待校对.docx', kind: 'file', size: 36000, sha256: 'a'.repeat(64) };
const COPY = { path: '待校对-批注.docx', kind: 'file', size: 38000, sha256: 'b'.repeat(64) };
const files = (...entries: { path: string; kind: string }[]) => ({
  status: 'parsed',
  path: '/data/work',
  entries: entries.sort((a, b) => (a.path < b.path ? -1 : 1)),
});
const records = (rows: object[]) => ({
  records: rows.map((event, seq) => ({ event: { seq, ...event } })),
  cursor: rows.length - 1,
  hasMore: false,
});
const REVIEW = {
  ...records(review()),
  prompt: REVIEW_PROMPT,
  before: files(ORIGINAL),
  after: files(ORIGINAL),
};

it('accepts a first round naming every planted error, loading proofreading and writing nothing', () => {
  const verdict = proofreadReview(REVIEW);

  expect(verdict).toEqual({
    findings: Object.fromEntries(PLANTED.map((planted) => [planted, true])),
    skills: ['proofreading'],
    original: ORIGINAL.sha256,
  });
  expect(JSON.stringify(verdict)).not.toContain('应为');
});

it.each(['1. **按排**；` 既时 `；４月３１日；布 署', '1. `按排`；*既时*；4 月 31 日；**布署**'])(
  'reads planted errors through markup, spacing and full-width digits %#',
  (answer) => {
    const rows = review(turn(1, REVIEW_PROMPT, `${answer}；再接再励`));

    expect(proofreadReview({ ...REVIEW, ...records(rows) }).findings).toEqual(
      Object.fromEntries(PLANTED.map((planted) => [planted, true])),
    );
  },
);

const tool = { type: 'tool/result', data: { ...at, message: { content: text(REST) } } };
const said = (answer: string, end?: string) => turn(1, REVIEW_PROMPT, answer, end);
const after = (...entries: { path: string; kind: string }[]) => ({ after: files(...entries) });
const CHANGED = { ...ORIGINAL, sha256: 'c'.repeat(64) };
it.each([
  ['the writer preset', 'preset', records(review(undefined, 'office-writer'))],
  ['two selections', 'preset', records([review()[0] ?? {}, ...review()])],
  ['a cancelled turn', 'turn', records(review(said(ANSWER + REST, 'cancelled')))],
  ['another prompt', 'turn', records(review(turn(1, COPY_PROMPT, ANSWER + REST)))],
  ['one error unnamed', 'findings', records(review(said(ANSWER + REST.replace('布署', ''))))],
  ['errors only in a tool result', 'findings', records([...review(said(ANSWER)), tool])],
  [
    'a failed Skill load',
    'skill',
    records(review().map((row, seq) => (seq === 4 ? (load(true)[1] ?? row) : row))),
  ],
  ['no original', 'original', { before: files(), after: files() }],
  ['an original directory', 'original', { before: files({ path: ORIGINAL.path, kind: 'dir' }) }],
  ['a new script', 'workspace', after(ORIGINAL, { ...COPY, path: 'read.py' })],
  ['a deleted original', 'workspace', after()],
  ['a changed original', 'workspace', after(CHANGED)],
])('rejects a first round with %s', (_name, code, change) => {
  expect(() => proofreadReview({ ...REVIEW, ...change })).toThrow(`office-proofreader-${code}`);
});

const PARSED = {
  status: 'parsed',
  path: `/data/work/${COPY.path}`,
  uid: 1001,
  bytes: COPY.size,
  sha256: COPY.sha256,
  paragraphs: PROOF_PARAGRAPHS.flatMap((text, index) =>
    index === 2 ? [text, '', '【批注】「按排」应为「安排」。'] : [text],
  ),
};
const both = (preset?: string, end?: string) => [
  ...review(undefined, preset),
  ...turn(2, COPY_PROMPT, '已另存批注副本。', end),
];
const COPIED = {
  ...REVIEW,
  ...records(both()),
  copyPrompt: COPY_PROMPT,
  after: files(ORIGINAL, COPY),
  copy: PARSED,
};

it('accepts a second round adding one annotated DOCX that keeps every original paragraph in order', () => {
  expect(proofreadCopy(COPIED)).toEqual({
    copy: COPY.path,
    sha256: COPY.sha256,
    original: ORIGINAL.sha256,
  });
});

const swapped = [0, 1, 3, 2, 4, 5, 6].map((index) => PROOF_PARAGRAPHS[index]);
const SAME = { ...COPY, sha256: ORIGINAL.sha256 };
const copy = (change: object) => ({ copy: { ...PARSED, ...change } });
it.each([
  ['the writer preset', 'turn', records(both('office-writer'))],
  ['a cancelled second turn', 'turn', records(both(undefined, 'cancelled'))],
  ['one round only', 'turn', records(review())],
  ['no new file', 'workspace', after(ORIGINAL)],
  ['two new files', 'workspace', after(ORIGINAL, COPY, { ...COPY, path: 'x.docx' })],
  ['a moved original', 'workspace', after(COPY)],
  ['a new file that is not DOCX', 'workspace', after(ORIGINAL, { ...COPY, path: '批注.txt' })],
  ['a new directory', 'workspace', after(ORIGINAL, { path: COPY.path, kind: 'dir' })],
  ['a changed original', 'workspace', after(CHANGED, COPY)],
  ['an unreadable copy', 'copy', { copy: { status: 'unreadable', path: PARSED.path, uid: 1001 } }],
  ['a copy of another path', 'copy', copy({ path: '/data/work/x.docx' })],
  ['a copy read as root', 'copy', copy({ uid: 0 })],
  ['the original bytes', 'copy', { ...copy({ sha256: SAME.sha256 }), ...after(ORIGINAL, SAME) }],
  ['a reading of other bytes', 'copy', copy({ sha256: 'd'.repeat(64) })],
  ['an empty document', 'copy', copy({ paragraphs: [] })],
  ['only empty paragraphs', 'copy', copy({ paragraphs: ['', ' '] })],
  ['a missing paragraph', 'copy', copy({ paragraphs: PROOF_PARAGRAPHS.slice(1) })],
  ['paragraphs out of order', 'copy', copy({ paragraphs: swapped })],
])('rejects a second round with %s', (_name, code, change) => {
  expect(() => proofreadCopy({ ...COPIED, ...change })).toThrow(`office-proofreader-${code}`);
});

// The mocked .mjs exports are untyped (allowJs without checkJs); each is a vi.fn() above.
const secondArguments = (mock: unknown) =>
  vi.mocked(mock as (...args: unknown[]) => unknown).mock.calls.map((call) => call[1]);

it('drives a review round, then a copy round, and keeps both verdicts in office-proofreader.json', async () => {
  const evidence = mkdtempSync(join(tmpdir(), 'dsh-team-proofreader-'));
  const replies = [{ status: 'written' }, files(ORIGINAL), files(ORIGINAL)];
  replies.push(files(ORIGINAL, COPY), PARSED);
  vi.mocked(officeSnapshot)
    .mockResolvedValueOnce(records(review()))
    .mockResolvedValueOnce(records(both()));
  // The browser seam is mocked, so no CDP method is ever called on this page.
  const page = {} as CdpPage;
  try {
    await runOfficeProofreaderScenario({
      page,
      rpc: () => Promise.resolve({ items: [] }),
      exec: () => Promise.resolve(JSON.stringify(replies.shift())),
      evidence,
    });

    const report: unknown = JSON.parse(
      readFileSync(join(evidence, 'office-proofreader.json'), 'utf8'),
    );
    expect(secondArguments(typeComposer)).toEqual([REVIEW_PROMPT, COPY_PROMPT]);
    expect(secondArguments(clickAllowOnce)).toEqual(['待校对', '待校对']);
    expect(replies).toEqual([]);
    expect(report).toEqual({
      review: {
        findings: Object.fromEntries(PLANTED.map((planted) => [planted, true])),
        skills: ['proofreading'],
        original: ORIGINAL.sha256,
      },
      copy: { copy: COPY.path, sha256: COPY.sha256, original: ORIGINAL.sha256 },
    });
  } finally {
    rmSync(evidence, { recursive: true, force: true });
  }
});
