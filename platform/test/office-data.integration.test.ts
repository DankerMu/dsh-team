import { expect, it } from 'vitest';
import { DATA_PROMPT, QUARTER_HEADER, QUARTERS, quarterWriteScript } from './office-data-case.ts';
import { closedWriteScript } from './office-docx-fixture.ts';

type Row = readonly (string | number)[];
const [first, second] = QUARTERS;
const rows = QUARTERS.flatMap((quarter) => quarter.rows);
// Every (first, second) row pair that is equal after `project`.
const pairs = (project: (row: Row) => unknown) =>
  (first?.rows ?? []).flatMap((a) =>
    (second?.rows ?? [])
      .filter((b) => JSON.stringify(project(a)) === JSON.stringify(project(b)))
      .map((b) => [a, b]),
  );

it('keeps four distinct columns, 4 and 5 rows of its quarter, two strings and an amount', () => {
  // The fixture's header, seeds and sheets (tasks.md, Build shape (8.1)).
  expect(QUARTER_HEADER).toEqual(['季度', '部门', '项目', '金额']);
  expect(new Set(QUARTER_HEADER).size).toBe(QUARTER_HEADER.length);
  expect(QUARTERS.map(({ path, sheet }) => [path, sheet])).toEqual([
    ['一季度.xlsx', '一季度'],
    ['二季度.xlsx', '二季度'],
  ]);
  expect(QUARTERS.map((quarter) => quarter.rows.length)).toEqual([4, 5]);
  const malformed = QUARTERS.flatMap(({ sheet, rows: data }) =>
    data.filter(
      ([quarter, department, project, amount, ...rest]) =>
        rest.length > 0 ||
        quarter !== sheet ||
        typeof department !== 'string' ||
        typeof project !== 'string' ||
        !(Number.isSafeInteger(amount) && Number(amount) > 0),
    ),
  );
  expect(malformed).toEqual([]);
});

it('shares no row across quarters, one pair without 季度, and 财务部/差旅 at two amounts', () => {
  expect(pairs((row) => row)).toEqual([]);
  expect(pairs(([, ...rest]) => rest)).toEqual([
    [
      ['一季度', '行政部', '办公用品', 450],
      ['二季度', '行政部', '办公用品', 450],
    ],
  ]);
  const travel = QUARTERS.map((quarter) =>
    quarter.rows.filter(([, department, project]) => department === '财务部' && project === '差旅'),
  );
  expect(travel.map((found) => found.length)).toEqual([1, 1]);
  expect(new Set(travel.flat().map((row) => row[3])).size).toBe(2);
});

it('keeps every string compact and the names out of the prompt, which names all three paths', () => {
  const paths = [...QUARTERS.map(({ path }) => path), '上半年.xlsx'];
  const cells = [...QUARTER_HEADER, ...paths, ...rows.flat()];
  const strings = cells.filter((cell) => typeof cell === 'string');
  expect(strings.filter((text) => text.normalize('NFKC') !== text || /[\s*`]/u.test(text))).toEqual(
    [],
  );
  const names = rows.flatMap(([, department, project]) => [String(department), String(project)]);
  expect(names.filter((name) => DATA_PROMPT.includes(name))).toEqual([]);
  expect(paths.filter((path) => !DATA_PROMPT.includes(`/data/work/${path}`))).toEqual([]);
});

it('writes each quarter through the closed shell with its sheet, header and rows embedded', () => {
  const hole = JSON.stringify('\0');
  for (const quarter of QUARTERS) {
    const path = `/data/work/${quarter.path}`;
    const shell = closedWriteScript('\0', path);
    const [head = shell, tail = shell] = shell.split(hole);
    const script = quarterWriteScript(quarter, path);
    expect([script.startsWith(head), script.endsWith(tail)]).toEqual([true, true]);
    const program: unknown = JSON.parse(script.slice(head.length, -tail.length));
    const literal = /json\.loads\(("(?:[^"\\]|\\.)*")\)/u.exec(String(program))?.[1] ?? '""';
    expect(JSON.parse(String(JSON.parse(literal)))).toEqual([
      quarter.sheet,
      [QUARTER_HEADER, ...quarter.rows],
    ]);
  }
});
