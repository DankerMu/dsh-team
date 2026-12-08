import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  AGENDA_ITEMS,
  EVENT_BRIEF,
  EVENT_DUTIES,
  EVENT_PROMPT,
  EVENT_STAFF,
} from './office-event-case.ts';
import { compactText } from './office-writer-oracle.ts';

const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');
const { text } = EVENT_BRIEF;
const lines = text.split('\n');
const duties = EVENT_DUTIES.map(({ item }) => item);
const owners = EVENT_DUTIES.map(({ owner }) => owner);
const names = [...AGENDA_ITEMS, ...duties];
const titles = (part: string) => [...part.matchAll(/《([^》]*)》/gu)].map((match) => match[1]);
// Each name found inside another entry (never itself, so a repeated name counts as nested).
const nested = (found: readonly string[], within: readonly string[]) =>
  found.flatMap((name, i) =>
    within.filter((other, j) => (found !== within || i !== j) && other.includes(name)),
  );

it('keeps the brief as 16 lines with one trailing newline and its pinned bytes', () => {
  const body = lines.slice(0, -1);

  // Byte length and sha256 of the brief, computed with Node outside the repo.
  expect({
    path: EVENT_BRIEF.path,
    lines: body.length,
    last: lines.at(-1),
    blank: body.filter((line) => line === '').length,
    bom: text.startsWith('\uFEFF'),
    size: Buffer.byteLength(text, 'utf8'),
    sha256: sha256(text),
  }).toEqual({
    path: '会务筹备说明.txt',
    lines: 16,
    last: '',
    blank: 0,
    bom: false,
    size: 847,
    sha256: '68650dbbc0d81d4d5803d1ef0e6d488a42554e96a6504db9c21bc00bdd313f49',
  });
});

it('takes the agenda and the duties from the brief, in order, split at 二、筹备分工', () => {
  const split = lines.indexOf('二、筹备分工');
  const before = lines.slice(0, split).join('\n');
  const after = lines.slice(split).join('\n');

  expect([split > 0, titles(before), titles(after)]).toEqual([true, AGENDA_ITEMS, duties]);
});

it("names each of the eight names once, apart, and each duty on its owner's line", () => {
  expect(names.map((name) => text.split(name).length - 1)).toEqual(names.map(() => 1));
  expect(nested(names, names)).toEqual([]);
  expect(
    EVENT_DUTIES.filter(
      ({ item, owner }) => lines.find((line) => line.includes(item))?.includes(owner) !== true,
    ),
  ).toEqual([]);
});

it('never says 负责人 in the brief', () => {
  expect(text).not.toContain('负责人');
});

it("reads six distinct staff from the brief's 筹备组成员 line, the owners among them", () => {
  expect(EVENT_STAFF).toHaveLength(6);
  expect(EVENT_STAFF).toEqual(expect.arrayContaining(owners));
  expect(nested(EVENT_STAFF, EVENT_STAFF)).toEqual([]);
  expect(nested(EVENT_STAFF, names)).toEqual([]);
});

it('pins the staff, so a widened or reshaped roster cannot loosen -owners later', () => {
  expect(EVENT_STAFF).toEqual(['林涛', '宋佳', '韩冰', '罗峰', '唐敏', '蒋超']);
});

it('keeps names and staff compact and out of the prompt, which names the brief', () => {
  const all = [...names, ...EVENT_STAFF];

  expect(all.filter((name) => compactText(name) !== name)).toEqual([]);
  expect(all.filter((name) => EVENT_PROMPT.includes(name))).toEqual([]);
  expect(EVENT_PROMPT).toContain(`/data/work/${EVENT_BRIEF.path}`);
});
