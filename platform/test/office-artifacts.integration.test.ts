import { expect, it } from 'vitest';
import {
  LOAD,
  READ_FILE_SET,
  READ_PPTX,
  READ_XLSX,
  REFERENCED,
  diffFileSets,
  fileSetEvidence,
  officeArtifactsReadback as readback,
  officeArtifactsScript,
  pptxEvidence,
  xlsxEvidence,
} from './office-artifacts.ts';
import { officeDocxReadScript } from './office-docx-fixture.ts';
import { officeLibrariesScript } from './office-libraries-fixture.ts';

const { openpyxl, deck, files } = readback;
const sheetWith = (change: object) => ({
  ...openpyxl,
  sheets: [{ ...openpyxl.sheets[0], ...change }],
});
const withEntries = (entries: unknown[]) => ({ ...files, entries });
// `wide` is two files whose names sort differently by UTF-16 code unit and by code point.
const [text, link, folder, nested, ...wide] = files.entries;
// Embedded through JSON.stringify, so a section appears in its escaped form.
const escaped = (source: string) => JSON.stringify(source).slice(1, -1);

it('embeds the one relationship follower in the XLSX reader and the library probe', () => {
  expect(READ_XLSX.split(REFERENCED)).toHaveLength(2);
  expect(officeLibrariesScript.split(escaped(REFERENCED))).toHaveLength(2);
  expect(officeLibrariesScript.split('def referenced(')).toHaveLength(2);
});

it('embeds the one open-and-cap section in the XLSX, PPTX and DOCX readers', () => {
  const docx = officeDocxReadScript('/data/work/notice.docx');

  expect(READ_XLSX.split(LOAD)).toHaveLength(2);
  expect(READ_PPTX.split(LOAD)).toHaveLength(2);
  expect(docx.split(escaped(LOAD))).toHaveLength(2);
  expect(docx.split('def load(')).toHaveLength(2);
  expect(docx.split('O_NOFOLLOW')).toHaveLength(2);
});

it.each([READ_XLSX, READ_PPTX, READ_FILE_SET])(
  'runs each exported reader in the probe %#',
  (reader) => {
    expect(officeArtifactsScript.split(escaped(reader))).toHaveLength(2);
  },
);

// The probe's own readings, and boolean, fractional and empty cells.
it.each([
  readback.openpyxl,
  readback.xlsxwriter,
  readback.undrawn,
  sheetWith({ rows: [[true, 1.5, null]] }),
])('accepts a workbook reading %#', (value) => {
  expect(xlsxEvidence(value)).toEqual(value);
});

it.each([
  ['a failed reading', readback.dangling, 'office-xlsx-identity'],
  ['an extra field', { ...openpyxl, uid: 1001 }, 'office-xlsx-identity'],
  ['an unreadable status', { ...openpyxl, status: 'unreadable' }, 'office-xlsx-identity'],
  ['a path that is not text', { ...openpyxl, path: null }, 'office-xlsx-identity'],
  ['sheets that are not a list', { ...openpyxl, sheets: {} }, 'office-xlsx-identity'],
  ['a sheet that is not an object', { ...openpyxl, sheets: ['汇总'] }, 'office-xlsx-sheet'],
  ['an unnamed sheet', sheetWith({ name: null }), 'office-xlsx-sheet'],
  ['a ragged row', sheetWith({ rows: [['部门', '金额'], ['财务部']] }), 'office-xlsx-rows'],
  ['an object cell', sheetWith({ rows: [[{ value: 1 }]] }), 'office-xlsx-rows'],
  ['a chart that is not an object', sheetWith({ charts: [null] }), 'office-xlsx-charts'],
  ['a numeric chart part', sheetWith({ charts: [{ part: 1, kinds: [] }] }), 'office-xlsx-charts'],
  ['a numeric kind', sheetWith({ charts: [{ part: 'x', kinds: [1] }] }), 'office-xlsx-charts'],
])('rejects an XLSX reading with %s', (_name, value, code) => {
  expect(() => xlsxEvidence(value)).toThrow(code);
});

// The probe's own readings, and a slide without a title placeholder.
it.each([deck, readback.trimmed, { ...deck, slides: [{ title: null }] }])(
  'accepts a presentation reading %#',
  (value) => {
    expect(pptxEvidence(value)).toEqual(value);
  },
);

it.each([
  ['a failed reading', readback.linked, 'office-pptx-identity'],
  ['slides that are not a list', { ...deck, slides: null }, 'office-pptx-identity'],
  ['a slide that is not an object', { ...deck, slides: [null] }, 'office-pptx-slide'],
  ['a numeric title', { ...deck, slides: [{ title: 1 }] }, 'office-pptx-slide'],
  ['an extra slide field', { ...deck, slides: [{ title: null, body: '' }] }, 'office-pptx-slide'],
])('rejects a PPTX reading with %s', (_name, value, code) => {
  expect(() => pptxEvidence(value)).toThrow(code);
});

it('accepts the file-set reading', () => {
  expect(fileSetEvidence(files)).toEqual(files);
});

it.each([
  ['a failed reading', readback.linkedSet, 'office-files-identity'],
  ['entries out of order', withEntries([link, text]), 'office-files-order'],
  ['a repeated path', withEntries([text, text]), 'office-files-order'],
  [
    'a file without its hash',
    withEntries([{ path: 'a', kind: 'file', size: 1 }]),
    'office-files-entry',
  ],
  ['a malformed hash', withEntries([{ ...text, sha256: 'A'.repeat(64) }]), 'office-files-entry'],
  ['a negative size', withEntries([{ ...text, size: -1 }]), 'office-files-entry'],
  ['a fractional size', withEntries([{ ...text, size: 1.5 }]), 'office-files-entry'],
  ['a 63-digit hash', withEntries([{ ...text, sha256: 'a'.repeat(63) }]), 'office-files-entry'],
  ['a 65-digit hash', withEntries([{ ...text, sha256: 'a'.repeat(65) }]), 'office-files-entry'],
  ['a kind that is not text', withEntries([{ ...text, kind: ['file'] }]), 'office-files-entry'],
  ['a symlink with a size', withEntries([{ ...link, size: 0 }]), 'office-files-entry'],
  ['a numeric symlink target', withEntries([{ ...link, target: 1 }]), 'office-files-entry'],
  ['a directory with a target', withEntries([{ ...folder, target: 'x' }]), 'office-files-entry'],
  ['an unknown kind', withEntries([{ path: 'a.txt', kind: 'device' }]), 'office-files-entry'],
  ['a numeric path', withEntries([{ ...folder, path: 1 }]), 'office-files-entry'],
  ['an absolute path', withEntries([{ ...folder, path: '/sub' }]), 'office-files-entry'],
  ['a parent segment', withEntries([{ ...folder, path: 'sub/../x' }]), 'office-files-entry'],
  ['a current segment', withEntries([{ ...folder, path: 'sub/./x' }]), 'office-files-entry'],
  ['code-point order', withEntries([...wide].reverse()), 'office-files-order'],
  ['an entry that is not an object', withEntries(['a.txt']), 'office-files-entry'],
])('rejects a file-set reading with %s', (_name, value, code) => {
  expect(() => fileSetEvidence(value)).toThrow(code);
});

it.each([
  // A changed hash or target, an added directory and other entry, a removed file.
  [
    [
      { ...text, sha256: 'b'.repeat(64) },
      { path: 'c', kind: 'dir' },
      { ...link, target: 'a.txt' },
      folder,
      { path: 'z', kind: 'other' },
      ...wide,
    ],
    { added: ['c', 'z'], removed: ['sub/b.txt'], changed: ['a.txt', 'link'] },
  ],
  [
    // A changed size alone, and a changed kind alone.
    [{ ...text, size: 0 }, link, { path: 'sub', kind: 'other' }, nested, ...wide],
    { added: [], removed: [], changed: ['a.txt', 'sub'] },
  ],
  [files.entries, { added: [], removed: [], changed: [] }],
])('reports added, removed and changed paths in path order %#', (entries, diff) => {
  expect(diffFileSets(files, withEntries(entries))).toEqual(diff);
});

it('rejects a file-set diff over an invalid reading', () => {
  expect(() => diffFileSets(files, withEntries([link, text]))).toThrow('office-files-order');
  expect(() => diffFileSets(withEntries([link, text]), files)).toThrow('office-files-order');
});
