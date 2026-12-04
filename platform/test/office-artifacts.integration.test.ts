import { expect, it } from 'vitest';
import {
  LOAD,
  READ_XLSX,
  REFERENCED,
  officeArtifactsReadback as readback,
  officeArtifactsScript,
  xlsxEvidence,
} from './office-artifacts.ts';
import { officeDocxReadScript } from './office-docx-fixture.ts';
import { officeLibrariesScript } from './office-libraries-fixture.ts';

const { openpyxl } = readback;
const sheetWith = (change: object) => ({
  ...openpyxl,
  sheets: [{ ...openpyxl.sheets[0], ...change }],
});
// Embedded through JSON.stringify, so a section appears in its escaped form.
const escaped = (source: string) => JSON.stringify(source).slice(1, -1);

it('embeds the one relationship follower in the XLSX reader and the library probe', () => {
  expect(READ_XLSX.split(REFERENCED)).toHaveLength(2);
  expect(officeLibrariesScript.split(escaped(REFERENCED))).toHaveLength(2);
  expect(officeLibrariesScript.split('def referenced(')).toHaveLength(2);
});

it('embeds the one open-and-cap section in the XLSX and DOCX readers', () => {
  const docx = officeDocxReadScript('/data/work/notice.docx');

  expect(READ_XLSX.split(LOAD)).toHaveLength(2);
  expect(docx.split(escaped(LOAD))).toHaveLength(2);
  expect(docx.split('def load(')).toHaveLength(2);
  expect(docx.split('O_NOFOLLOW')).toHaveLength(2);
});

it('runs the exported XLSX reader in the probe', () => {
  expect(officeArtifactsScript.split(escaped(READ_XLSX))).toHaveLength(2);
});

it.each(['openpyxl', 'xlsxwriter', 'undrawn'] as const)(
  'accepts the %s workbook reading',
  (name) => {
    expect(xlsxEvidence(readback[name])).toEqual(readback[name]);
  },
);

it('accepts boolean, fractional and empty cells', () => {
  const rows = [[true, 1.5, null]];

  expect(xlsxEvidence(sheetWith({ rows }))).toEqual(sheetWith({ rows }));
});

it('expects a workbook over the cell cap to read back too-large', () => {
  expect(readback.sprawling).toEqual({
    status: 'too-large',
    path: '/data/work/artifacts/sprawling.xlsx',
  });
});

it.each([
  ['a failed reading', readback.dangling, 'office-xlsx-identity'],
  ['an extra field', { ...openpyxl, uid: 1001 }, 'office-xlsx-identity'],
  [
    'a parsed shape marked unreadable',
    { ...openpyxl, status: 'unreadable' },
    'office-xlsx-identity',
  ],
  ['a path that is not text', { ...openpyxl, path: null }, 'office-xlsx-identity'],
  ['sheets that are not a list', { ...openpyxl, sheets: {} }, 'office-xlsx-identity'],
  ['a sheet that is not an object', { ...openpyxl, sheets: ['汇总'] }, 'office-xlsx-sheet'],
  ['an unnamed sheet', sheetWith({ name: null }), 'office-xlsx-sheet'],
  ['a ragged row', sheetWith({ rows: [['部门', '金额'], ['财务部']] }), 'office-xlsx-rows'],
  ['an object cell', sheetWith({ rows: [[{ value: 1 }]] }), 'office-xlsx-rows'],
  ['a chart that is not an object', sheetWith({ charts: [null] }), 'office-xlsx-charts'],
  ['a numeric chart part', sheetWith({ charts: [{ part: 1, kinds: [] }] }), 'office-xlsx-charts'],
  [
    'a numeric chart kind',
    sheetWith({ charts: [{ part: 'x', kinds: [1] }] }),
    'office-xlsx-charts',
  ],
])('rejects an XLSX reading with %s', (_name, value, code) => {
  expect(() => xlsxEvidence(value)).toThrow(code);
});
