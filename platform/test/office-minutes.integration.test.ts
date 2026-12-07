import { expect, it } from 'vitest';
import { ACTION_ITEMS, ATTENDEES, MINUTES_PROMPT, MINUTES_RECORD } from './office-minutes-case.ts';
import { compactText } from './office-writer-oracle.ts';

const items = ACTION_ITEMS.map(({ item }) => item);
const owners = ACTION_ITEMS.map(({ owner }) => owner);
const lines = MINUTES_RECORD.split('\n');
// Each name found inside another entry (never itself, so a repeated name counts as nested).
const nested = (names: readonly string[], within: readonly string[]) =>
  names.flatMap((name, i) =>
    within.filter((other, j) => (names !== within || i !== j) && other.includes(name)),
  );

it('keeps the record as 18 lines with one trailing newline', () => {
  const body = lines.slice(0, -1);

  expect([body.length, lines.at(-1), body.filter((line) => line === '').length]).toEqual([
    18,
    '',
    0,
  ]);
  expect(MINUTES_RECORD.startsWith('\uFEFF')).toBe(false);
});

it("names each action item once, inside a 《…》 on its owner's line", () => {
  const titles = [...MINUTES_RECORD.matchAll(/《([^》]*)》/gu)].map((match) => match[1] ?? '');

  const placed = ACTION_ITEMS.map(({ item, owner }) => ({
    titled: titles.some((title) => title.includes(item)),
    once: MINUTES_RECORD.split(item).length === 2,
    owned: lines.find((line) => line.includes(item))?.includes(owner) === true,
  }));

  expect(placed).toEqual(ACTION_ITEMS.map(() => ({ titled: true, once: true, owned: true })));
});

it('never says 责任人 in the record and keeps item names apart', () => {
  expect(MINUTES_RECORD).not.toContain('责任人');
  expect(nested(items, items)).toEqual([]);
});

it("reads six distinct attendees from the record's 参会人员 line, the owners among them", () => {
  expect(ATTENDEES).toHaveLength(6);
  expect(ATTENDEES).toEqual(expect.arrayContaining(owners));
  expect(nested(ATTENDEES, ATTENDEES)).toEqual([]);
  expect(nested(ATTENDEES, items)).toEqual([]);
});

it('keeps item and owner names compact and out of the prompt', () => {
  const names = [...items, ...owners];

  expect(names.filter((name) => compactText(name) !== name)).toEqual([]);
  expect(names.filter((name) => MINUTES_PROMPT.includes(name))).toEqual([]);
});
