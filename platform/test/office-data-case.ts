import { closedWriteScript } from './office-docx-fixture.ts';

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
