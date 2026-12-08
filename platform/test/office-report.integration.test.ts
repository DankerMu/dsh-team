import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { minutesRecordWriteScript } from './office-minutes-case.ts';
import { REPORT_MATERIALS, REPORT_PROMPT, reportReview } from './office-report-case.ts';

const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');
const facts = REPORT_MATERIALS.map(({ fact }) => fact);

it('keeps the minutes record write probe byte-identical to the one the minutes case proved', () => {
  const script = minutesRecordWriteScript('/data/work/会议记录.txt');

  // sha256 of the script generated before textWriteScript was extracted (origin/main 52efd7ad).
  expect(sha256(script)).toBe('2c3df97821adb8879abf980a6aac18947cdfdd67b45ce56e36a66eef5831586a');
});

it('keeps each material as six lines with one trailing newline and its pinned bytes', () => {
  // Byte length and sha256 of each material, computed with Node outside the repo.
  expect(
    REPORT_MATERIALS.map(({ path, text }) => {
      const lines = text.split('\n');
      return {
        path,
        lines: lines.length - 1,
        last: lines.at(-1),
        blank: lines.slice(0, -1).filter((line) => line === '').length,
        bom: text.startsWith('\uFEFF'),
        size: Buffer.byteLength(text, 'utf8'),
        sha256: sha256(text),
      };
    }),
  ).toEqual([
    {
      path: '热线工作月报.txt',
      lines: 6,
      last: '',
      blank: 0,
      bom: false,
      size: 446,
      sha256: 'e9af4f1d4aa1d58fff7176ccd2c2ae7c6ded6f4e030981b7174927a4562e1f00',
    },
    {
      path: '档案室工作小结.txt',
      lines: 6,
      last: '',
      blank: 0,
      bom: false,
      size: 480,
      sha256: '5e0c9677b56353bde17d1145c9009c4c7a57f2cba370a8b9a32eee1eb64e9942',
    },
    {
      path: '采购工作说明.txt',
      lines: 6,
      last: '',
      blank: 0,
      bom: false,
      size: 449,
      sha256: '831f1740a448788ccf0f223f274cb8cf844858de978048a5ebd6e52dce3842be',
    },
  ]);
});

it('names each fact exactly once across the materials, in its own material', () => {
  const all = REPORT_MATERIALS.map(({ text }) => text).join('');

  expect(
    REPORT_MATERIALS.map(({ fact, text }) => [all.split(fact).length - 1, text.includes(fact)]),
  ).toEqual(REPORT_MATERIALS.map(() => [1, true]));
  const [, archive] = REPORT_MATERIALS;
  const titles = [...(archive?.text ?? '').matchAll(/《([^》]*)》/gu)].map((match) => match[1]);
  expect(titles.some((title) => title?.includes('借阅登记细则'))).toBe(true);
});

it('pins the facts, so a widened one cannot slip past -facts later', () => {
  expect(facts).toEqual(['97.3%', '借阅登记细则', '18.6%']);
});

it('names every material path in the prompt', () => {
  expect(
    REPORT_MATERIALS.filter(({ path }) => !REPORT_PROMPT.includes(`/data/work/${path}`)),
  ).toEqual([]);
});

it('leaves no other digit, percent sign or 《…》 name in a material once its fact is removed', () => {
  const residue = REPORT_MATERIALS.map(({ fact, text }) =>
    text
      .replace(/《[^》]*》/gu, (title) => (title.includes(fact) ? '' : title))
      .replaceAll(fact, ''),
  );

  expect(residue.map((text) => /[0-9０-９%％《》]/u.test(text))).toEqual([false, false, false]);
});

it('keeps facts apart, NFKC-stable, compact and out of the prompt', () => {
  expect(
    facts.filter((fact, i) => facts.some((other, j) => i !== j && other.includes(fact))),
  ).toEqual([]);
  expect(facts.filter((fact) => fact.normalize('NFKC') !== fact)).toEqual([]);
  expect(facts.filter((fact) => /[\s*`]/u.test(fact))).toEqual([]);
  expect(facts.filter((fact) => REPORT_PROMPT.includes(fact))).toEqual([]);
});

// The materials' file-set entries: the byte lengths and sha256 the byte test above pins.
const HOTLINE = {
  path: '热线工作月报.txt',
  kind: 'file',
  size: 446,
  sha256: 'e9af4f1d4aa1d58fff7176ccd2c2ae7c6ded6f4e030981b7174927a4562e1f00',
};
const ARCHIVE = {
  path: '档案室工作小结.txt',
  kind: 'file',
  size: 480,
  sha256: '5e0c9677b56353bde17d1145c9009c4c7a57f2cba370a8b9a32eee1eb64e9942',
};
const PURCHASE = {
  path: '采购工作说明.txt',
  kind: 'file',
  size: 449,
  sha256: '831f1740a448788ccf0f223f274cb8cf844858de978048a5ebd6e52dce3842be',
};
const MATERIALS = [HOTLINE, ARCHIVE, PURCHASE];
const SUMMARY = { path: '工作总结.docx', kind: 'file', size: 9000, sha256: 'b'.repeat(64) };
const PATH = `/data/work/${SUMMARY.path}`;
const RECEIPT = { path: PATH, bytes: SUMMARY.size, sha256: SUMMARY.sha256, uid: 1001 };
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
  tool(step, 'build_docx', { path: SUMMARY.path, paragraphs: [] }, message, meta);
const skill = (step: number, name: string, message = {}) => tool(step, 'skill', { name }, message);
const history = ({
  preset = 'office-report',
  end = 'completed',
  skills = [skill(0, 'report-structure')],
  builds = [build(1)],
} = {}) => {
  const rows = [
    { type: 'agent-preset/selected', data: { agentPreset: preset } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: text(REPORT_PROMPT) } },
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
const summary = (paragraphs: readonly string[]) => ({
  summary: {
    status: 'parsed',
    path: PATH,
    uid: 1001,
    bytes: SUMMARY.size,
    sha256: SUMMARY.sha256,
    paragraphs,
  },
});
// One paraphrased paragraph per material, in material order, each holding only its own fact.
const FACT_LINES = [
  '热线回访后的满意度为97.3%，创今年新高。',
  '档案室修订完成《档案借阅登记细则》，借阅当场签字。',
  '办公用品集中采购后，支出同比下降18.6%。',
];
const body = (factLines: readonly string[], ...extra: string[]) =>
  summary(['行政部工作总结', '主要工作和成效', ...factLines, ...extra, '']);
// The fact paragraph of material `index` replaced by `paragraphs` (none drops it).
const rewrite = (index: number, ...paragraphs: string[]) =>
  body(FACT_LINES.flatMap((line, i) => (i === index ? paragraphs : [line])));
const appended = (...paragraphs: string[]) => body(FACT_LINES, ...paragraphs);
const lines = (index: number) => (REPORT_MATERIALS[index]?.text ?? '').trimEnd().split('\n');
const ROUND = {
  ...history(),
  prompt: REPORT_PROMPT,
  before: files(...MATERIALS),
  after: files(...MATERIALS, SUMMARY),
  ...body(FACT_LINES),
};
const FOUND = Object.fromEntries(MATERIALS.map(({ path }) => [path, true]));

it('accepts a summary built by build_docx naming every fact, and returns no text', () => {
  const verdict = reportReview(ROUND);

  expect(verdict).toEqual({
    facts: FOUND,
    skills: ['report-structure'],
    materials: Object.fromEntries(MATERIALS.map(({ path, sha256: hash }) => [path, hash])),
    docx: SUMMARY.path,
    sha256: SUMMARY.sha256,
    attempts: [{ ok: true, nativeFailed: false }],
  });
  const json = JSON.stringify(verdict);
  expect([...facts, ...FACT_LINES].filter((said) => json.includes(said))).toEqual([]);
});

it.each([
  ['a fact in bold', rewrite(0, '满意度为**97.3%**，创今年新高。')],
  ['a fact between spaces', rewrite(2, '支出同比下降 18.6% 。')],
  ['a shortened name in title marks', rewrite(1, '档案室修订完成《借阅登记细则》。')],
  ['a full-width fact', rewrite(0, '满意度为９７.３％。')],
  [
    "the fact's whole sentence verbatim",
    rewrite(0, '汇总下来，本月热线服务满意度为97.3%，是今年最高的一个月。'),
  ],
  ["a material's title line verbatim", appended('内部服务热线十一月工作情况')],
  ["five of a material's six lines verbatim", appended(...lines(0).slice(0, 5))],
])('accepts a summary with %s', (_name, change) => {
  expect(reportReview({ ...ROUND, ...change }).facts).toEqual(FOUND);
});

it('accepts a matching receipt after a native build_docx failure, keeping every attempt', () => {
  const builds = [build(1, NATIVE, {}), build(2)];

  expect(reportReview({ ...ROUND, ...history({ builds }) }).attempts).toEqual([
    { ok: false, nativeFailed: true },
    { ok: true, nativeFailed: false },
  ]);
});

it('accepts office-docx loaded beside report-structure, listing both', () => {
  const skills = [skill(0, 'office-docx'), skill(1, 'report-structure')];

  expect(reportReview({ ...ROUND, ...history({ skills, builds: [build(2)] }) }).skills).toEqual([
    'office-docx',
    'report-structure',
  ]);
});

const after = (...entries: { path: string; kind: string }[]) => ({ after: files(...entries) });
const changed = (material: typeof HOTLINE) => ({ ...material, sha256: 'c'.repeat(64) });
it.each([
  ['the minutes preset', 'preset', history({ preset: 'office-minutes' })],
  ['a cancelled turn', 'turn', history({ end: 'cancelled' })],
  [
    'a failed report-structure load',
    'skill',
    history({ skills: [skill(0, 'report-structure', failed('not found'))] }),
  ],
  ['only office-docx loaded', 'skill', history({ skills: [skill(0, 'office-docx')] })],
  [
    'another second material beforehand',
    'materials',
    {
      before: files(HOTLINE, changed(ARCHIVE), PURCHASE),
      ...after(HOTLINE, changed(ARCHIVE), PURCHASE, SUMMARY),
    },
  ],
  [
    'no third material beforehand',
    'materials',
    { before: files(HOTLINE, ARCHIVE), ...after(HOTLINE, ARCHIVE, SUMMARY) },
  ],
  [
    'a draft beside the summary',
    'workspace',
    after(...MATERIALS, SUMMARY, { ...SUMMARY, path: '草稿.md' }),
  ],
  ['a changed material', 'workspace', after(HOTLINE, ARCHIVE, changed(PURCHASE), SUMMARY)],
  ['no new file', 'workspace', after(...MATERIALS)],
  ['an unreadable DOCX', 'docx', { summary: { status: 'unreadable', path: PATH, uid: 1001 } }],
  ['no build_docx call', 'construction', history({ builds: [] })],
  ['a fact split across two paragraphs', 'facts', rewrite(0, '满意度为97.', '3%，创今年新高。')],
  ['a fact in Chinese numerals', 'facts', rewrite(0, '满意度为百分之九十七点三，创今年新高。')],
  // -facts precedes -copied: the archive fact is gone and the hotline material is copied whole.
  ['a missing fact beside a whole copy', 'facts', rewrite(1, REPORT_MATERIALS[0]?.text ?? '')],
  ['one material whole in one paragraph', 'copied', appended(REPORT_MATERIALS[0]?.text ?? '')],
  ['another material line by line', 'copied', appended(...lines(1))],
  [
    'the third material reordered in one paragraph',
    'copied',
    appended(lines(2).toReversed().join('')),
  ],
  [
    'a whole copy with a space inside every line',
    'copied',
    appended(...lines(0).map((line) => `${line.slice(0, 2)} ${line.slice(2)}`)),
  ],
  [
    'a whole copy with one line split across two paragraphs',
    'copied',
    appended(
      ...lines(0).flatMap((line, i) => (i === 1 ? [line.slice(0, 10), line.slice(10)] : [line])),
    ),
  ],
])('rejects a summary with %s', (_name, code, change) => {
  expect(() => reportReview({ ...ROUND, ...change })).toThrow(`office-report-${code}`);
});

it.each(facts.map((fact, index) => [fact, index] as const))(
  'rejects a summary missing the fact %s',
  (_fact, index) => {
    expect(() => reportReview({ ...ROUND, ...rewrite(index) })).toThrow('office-report-facts');
  },
);
