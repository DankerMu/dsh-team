import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { minutesRecordWriteScript } from './office-minutes-case.ts';
import { REPORT_MATERIALS, REPORT_PROMPT } from './office-report-case.ts';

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
