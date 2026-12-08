import assert from 'node:assert/strict';
import { skillLoads } from './native-history.ts';
import { fileSetEvidence, xlsxEvidence } from './office-artifacts.ts';
import { closedWriteScript, officeXlsxReadScript } from './office-docx-fixture.ts';
import type { OfficeTurn } from './office-turn-model-fixture.mjs';
import { newFile, presetIs, promptTurns } from './office-writer-oracle.ts';

/** The columns of both quarter tables, in order. */
export const QUARTER_HEADER: readonly string[] = ['季度', '部门', '项目', '金额'];

interface Quarter {
  path: string;
  sheet: string;
  /** Data rows only: 季度 (the sheet), 部门, 项目, and an integer 金额. */
  rows: readonly (readonly (string | number)[])[];
}

/**
 * The data case's seed workbooks, one sheet each. 4 and 5 rows sharing none; 行政部/办公用品/450
 * differs only by 季度 and 财务部/差旅 only by amount, so copying one table, dropping 季度, removing
 * duplicates or adding amounts up cannot give the 9-row union.
 */
export const QUARTERS: readonly Quarter[] = [
  {
    path: '一季度.xlsx',
    sheet: '一季度',
    rows: [
      ['一季度', '财务部', '差旅', 1200],
      ['一季度', '人事部', '培训', 800],
      ['一季度', '信息部', '设备', 2600],
      ['一季度', '行政部', '办公用品', 450],
    ],
  },
  {
    path: '二季度.xlsx',
    sheet: '二季度',
    rows: [
      ['二季度', '财务部', '审计', 1500],
      ['二季度', '人事部', '招聘', 700],
      ['二季度', '信息部', '软件', 1800],
      ['二季度', '行政部', '办公用品', 450],
      ['二季度', '财务部', '差旅', 900],
    ],
  },
];

export const DATA_PROMPT =
  '请把工作目录中的 /data/work/一季度.xlsx 和 /data/work/二季度.xlsx 合并成 /data/work/上半年.xlsx，并加一张按部门汇总的柱状图。';

// openpyxl builds the whole workbook in memory, so a failed save leaves no file behind.
const writeQuarter = ({ sheet, rows }: Quarter) => String.raw`
import io, json, sys
import openpyxl
title, rows = json.loads(${JSON.stringify(JSON.stringify([sheet, [QUARTER_HEADER, ...rows]]))})
book, data = openpyxl.Workbook(), io.BytesIO()
book.active.title = title
for row in rows:
    book.active.append(row)
book.save(data)
try:
    with open(sys.argv[1], "xb") as stream:
        stream.write(data.getvalue())
    print("written")
except FileExistsError:
    print("exists")
`;

/** A `closedWriteScript` creating `path` as a workbook of `quarter`'s one sheet: header, then rows. */
export const quarterWriteScript = (quarter: Quarter, path: string) =>
  closedWriteScript(writeQuarter(quarter), path);

interface DataRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  prompt: string;
  before: unknown;
  after: unknown;
  /** The READ_XLSX reading of the one added file; `undefined` when not exactly one was added. */
  merged: unknown;
}

const WORKBOOK = '上半年.xlsx';
const BARS: readonly string[] = ['barChart', 'bar3DChart'];
const key = (row: readonly unknown[]) => JSON.stringify(row);
const UNION = key(QUARTERS.flatMap((quarter) => quarter.rows.map(key)).sort());

function mergedBook(value: unknown) {
  try {
    return xlsxEvidence(value);
  } catch {
    return assert.fail('office-data-xlsx');
  }
}

// The rows below a first-row header holding every QUARTER_HEADER name, projected onto those
// columns by name (first occurrence), all-empty projections dropped; none without such a header.
function detailRows([header = [], ...data]: readonly (readonly unknown[])[]) {
  const columns = QUARTER_HEADER.map((name) => header.indexOf(name));
  if (columns.includes(-1)) return undefined;
  return data
    .map((row) => columns.map((column) => row[column]))
    .filter((row) => row.some((cell) => cell !== null));
}

/**
 * One turn of the data preset: `office-xlsx` loaded, both seeds untouched, exactly one new
 * 上半年.xlsx with a sheet holding the two quarters' rows under their header, and a drawn bar
 * chart. Returns names, counts and chart kinds, no cell value or answer text.
 */
export function dataReview(input: DataRound) {
  presetIs(input, 'office-data', 'office-data-preset');
  const events = promptTurns(input, [input.prompt], 'office-data-turn');
  const skills = skillLoads(events);
  assert(skills.includes('office-xlsx'), 'office-data-skill');
  const seeded = fileSetEvidence(input.before).entries;
  const seeds = QUARTERS.map(({ path }) => seeded.find((entry) => entry.path === path));
  assert(
    seeds.every((entry) => entry?.kind === 'file'),
    'office-data-seeds',
  );
  const { path } = newFile(input, '.xlsx', 'office-data-workspace');
  assert(path === WORKBOOK, 'office-data-workspace');
  const book = mergedBook(input.merged);
  assert(book.path === `/data/work/${WORKBOOK}`, 'office-data-xlsx');
  const details = book.sheets.map(({ name, rows }) => ({ name, rows: detailRows(rows) }));
  const detail = details.find(({ rows }) => rows && key(rows.map(key).sort()) === UNION);
  assert(detail?.rows, 'office-data-rows');
  const charts = book.sheets.flatMap(({ name, charts: drawn }) =>
    drawn.map(({ part, kinds }) => ({ sheet: name, part, kinds })),
  );
  assert(charts.length > 0, 'office-data-chart');
  assert(
    charts.some(({ kinds }) => kinds.some((kind) => BARS.includes(kind))),
    'office-data-bar',
  );
  const sheets = book.sheets.map(({ name }) => name);
  return { skills, workbook: path, sheets, detail: detail.name, rows: detail.rows.length, charts };
}

/** The 表格与数据分析 case: both quarters seeded in order, one merge prompt, the new XLSX read back. */
export const DATA_TURN: OfficeTurn = {
  id: 'office-data',
  name: '表格与数据分析',
  seeds: QUARTERS.map((quarter) => ({
    script: quarterWriteScript(quarter, `/data/work/${quarter.path}`),
    code: 'office-data-seeds',
  })),
  prompt: DATA_PROMPT,
  // xlsx marks both seeds and 上半年.xlsx; Yolo asks none.
  marker: 'xlsx',
  read: officeXlsxReadScript,
  review: (round) => dataReview({ ...round, merged: round.artifact }),
};
