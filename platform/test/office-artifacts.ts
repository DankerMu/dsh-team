import assert from 'node:assert/strict';

// The one OOXML relationship follower: the targets of `part`'s `tag` elements, by their r:id. A
// part without relationships has no targets; an r:id its relationships lack is BrokenReference.
export const REFERENCED = String.raw`
import posixpath
from xml.etree import ElementTree
class BrokenReference(Exception):
    pass
def referenced(archive, part, tag):
    folder, name = posixpath.split(part)
    rels = folder + "/_rels/" + name + ".rels"
    if rels not in archive.namelist():
        return []
    targets = {rel.get("Id"): rel.get("Target") for rel in ElementTree.fromstring(archive.read(rels))}
    found = []
    for element in ElementTree.fromstring(archive.read(part)).iter(tag):
        target = targets.get(element.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"))
        if target is None:
            raise BrokenReference()
        found.append(posixpath.normpath(posixpath.join("/" + folder, target)).lstrip("/"))
    return found
`;

// The one open-and-cap section: a regular file opened without following a link or blocking on a
// FIFO, at most 1 MiB, a ZIP expanding to at most 4 MiB. Callers parse only the returned bytes.
export const LOAD = String.raw`
import errno, io, os, stat, zipfile
class Failure(Exception):
    pass
def load(path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        raise Failure("missing")
    except OSError as error:
        raise Failure("not-regular") if error.errno == errno.ELOOP else error
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise Failure("not-regular")
    with os.fdopen(fd, "rb") as stream:
        data = stream.read(1048577)
    if len(data) > 1048576:
        raise Failure("too-large")
    with zipfile.ZipFile(io.BytesIO(data)) as package:
        if sum(row.file_size for row in package.infolist()) > 4194304:
            raise Failure("too-large")
    return data
`;

// A reader runs as `/usr/bin/python3 -I -c <reader> <path>` and prints one ASCII JSON object of at
// most 1 MiB: `parsed`, or a fixed failure status with the path only (no exception text, no
// partial result). 1 GiB of address space and 10 s of CPU bound expansions inside the libraries.
const RUN = String.raw`
import json, resource, signal, sys
def exhausted(*_):
    raise Failure("too-large")
def run(read):
    path = sys.argv[1]
    try:
        signal.signal(signal.SIGXCPU, exhausted)
        resource.setrlimit(resource.RLIMIT_CPU, (10, 12))
        resource.setrlimit(resource.RLIMIT_AS, (1073741824, 1073741824))
        text = json.dumps({"status": "parsed", "path": path, **read(path)}, allow_nan=False)
        status = "too-large" if len(text) > 1048576 else None
    except Failure as failure:
        status = failure.args[0]
    except MemoryError:
        status = "too-large"
    except Exception:
        status = "unreadable"
    print(json.dumps({"status": status, "path": path}) if status else text)
`;

/** Every worksheet in workbook order: rows from openpyxl, charts by following the ZIP's drawings. */
export const READ_XLSX = String.raw`
import datetime, openpyxl
${REFERENCED}${LOAD}${RUN}
MAIN = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
CHART = "{http://schemas.openxmlformats.org/drawingml/2006/chart}"
def cell(value):
    if value is None or isinstance(value, (str, int, float)):
        return value
    if isinstance(value, (datetime.date, datetime.time)):
        return value.isoformat()
    raise TypeError()
def kinds(archive, part):
    area = ElementTree.fromstring(archive.read(part)).find(CHART + "chart/" + CHART + "plotArea")
    return [child.tag.rsplit("}", 1)[-1] for child in area if child.tag.endswith("Chart")]
def read(path):
    data = load(path)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = [sheet.get("name") for sheet in ElementTree.fromstring(archive.read("xl/workbook.xml")).iter(MAIN + "sheet")]
        try:
            parts = zip(names, referenced(archive, "xl/workbook.xml", MAIN + "sheet"))
            charts = {name: [{"part": chart, "kinds": kinds(archive, chart)}
                             for drawing in referenced(archive, part, MAIN + "drawing")
                             for chart in referenced(archive, drawing, CHART + "chart")] for name, part in parts}
        except BrokenReference:
            raise Failure("broken-reference")
    book = openpyxl.load_workbook(io.BytesIO(data), read_only=False, data_only=False)
    # .values fills every sheet's max_row x max_column rectangle, so bound it before reading.
    if sum(sheet.max_row * sheet.max_column for sheet in book.worksheets) > 100000:
        raise Failure("too-large")
    return {"sheets": [{"name": sheet.title, "rows": [[cell(value) for value in row] for row in sheet.values],
                        "charts": charts[sheet.title]} for sheet in book.worksheets]}
run(read)
`;

// Generates every sample in /data/work/artifacts with the image's own libraries.
const GENERATE = String.raw`
import os, re, shutil, zipfile, openpyxl, xlsxwriter
from openpyxl.chart import BarChart, Reference
os.makedirs("/data/work/artifacts")
os.chdir("/data/work/artifacts")
rows = [["部门", "金额"], ["财务部", 1200], ["人事部", 800], [None, "=SUM(B2:B3)"]]
book = openpyxl.Workbook()
sheet = book.active
sheet.title = "汇总"
for row in rows:
    sheet.append(row)
chart = BarChart()
chart.add_data(Reference(sheet, min_col=2, min_row=1, max_row=3), titles_from_data=True)
chart.set_categories(Reference(sheet, min_col=1, min_row=2, max_row=3))
sheet.add_chart(chart, "D2")
book.save("openpyxl.xlsx")
writer = xlsxwriter.Workbook("xlsxwriter.xlsx")
page = writer.add_worksheet("汇总")
for index, row in enumerate(rows):
    page.write_row(index, 0, row)
writer.close()
def rewrite(source, target, member, pattern, replacement):
    with zipfile.ZipFile(source) as old, zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as new:
        for item in old.infolist():
            data, count = re.subn(pattern, replacement, old.read(item), count=1)
            if (count == 1) != (item.filename == member):
                raise ValueError("expected one change in " + member)
            new.writestr(item, data)
rewrite("openpyxl.xlsx", "undrawn.xlsx", "xl/worksheets/sheet1.xml", rb"<drawing [^>]*/>", b"")
rewrite("openpyxl.xlsx", "dangling.xlsx", "xl/worksheets/sheet1.xml", rb'(<drawing [^>]*r:id=")[^"]*', rb"\1rIdMissing")
shutil.copy("openpyxl.xlsx", "inflated.xlsx")
with zipfile.ZipFile("inflated.xlsx", "a", zipfile.ZIP_DEFLATED) as package:
    package.writestr("padding.bin", bytes(4194304))
os.symlink("openpyxl.xlsx", "linked.xlsx")
sprawling = openpyxl.Workbook()
sprawling.active["XFD1048576"] = 1
sprawling.save("sprawling.xlsx")
rewrite("openpyxl.xlsx", "merged.xlsx", "xl/worksheets/sheet1.xml", rb"</sheetData>", rb'</sheetData><mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells>')
rewrite("xlsxwriter.xlsx", "wordy.xlsx", "xl/sharedStrings.xml", rb"<t>[^<]*</t>", b"<t>" + b"x" * 1100000 + b"</t>")
`;

const SAMPLES = ['openpyxl', 'xlsxwriter', 'undrawn', 'dangling', 'linked'];
// Over the expanded cap, the cell cap, the process limits and the output cap, in that order.
const TOO_LARGE = ['inflated', 'sprawling', 'merged', 'wordy'];

/** One stdout JSON: the effective uid and every sample's reading; any error exits 1. */
export const officeArtifactsScript = String.raw`
import json, os, subprocess, sys
def python(*args):
    return subprocess.run(["/usr/bin/python3", "-I", "-c", *args], capture_output=True, text=True)
readback, errors = {"effectiveUid": os.geteuid()}, {}
run = python(${JSON.stringify(GENERATE)})
if run.returncode != 0:
    errors["generate"] = run.stderr.strip().splitlines()[-1:]
for name in [] if errors else ${JSON.stringify([...SAMPLES, ...TOO_LARGE])}:
    run = python(${JSON.stringify(READ_XLSX)}, "/data/work/artifacts/" + name + ".xlsx")
    if run.returncode == 0:
        readback[name] = json.loads(run.stdout)
    else:
        errors[name] = run.stderr.strip().splitlines()[-1:]
print(json.dumps({**readback, "errors": errors}, ensure_ascii=False))
sys.exit(1 if errors else 0)
`;

const at = (file: string) => `/data/work/artifacts/${file}`;
const failed = (file: string, status: string) => ({ status, path: at(file) });
const workbook = (file: string, charts: { part: string; kinds: string[] }[]) => ({
  status: 'parsed',
  path: at(file),
  sheets: [
    {
      name: '汇总',
      rows: [
        ['部门', '金额'],
        ['财务部', 1200],
        ['人事部', 800],
        [null, '=SUM(B2:B3)'],
      ],
      charts,
    },
  ],
});

/** The exact readback, from the spec's literals and the probe's own inputs. */
export const officeArtifactsReadback = {
  effectiveUid: 1001,
  openpyxl: workbook('openpyxl.xlsx', [{ part: 'xl/charts/chart1.xml', kinds: ['barChart'] }]),
  xlsxwriter: workbook('xlsxwriter.xlsx', []),
  undrawn: workbook('undrawn.xlsx', []),
  dangling: failed('dangling.xlsx', 'broken-reference'),
  linked: failed('linked.xlsx', 'not-regular'),
  ...Object.fromEntries(TOO_LARGE.map((name) => [name, failed(`${name}.xlsx`, 'too-large')])),
  errors: {},
};

type Fields = Record<string, unknown>;

function fields(value: unknown, names: string, code: string): Fields {
  assert(
    typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).sort().join() === names,
    code,
  );
  return value as Fields;
}

function reading(value: unknown, list: string, code: string) {
  const parsed = fields(value, ['path', list, 'status'].sort().join(), code);
  assert(parsed.status === 'parsed' && typeof parsed.path === 'string', code);
  assert(Array.isArray(parsed[list]), code);
  return { status: 'parsed' as const, path: parsed.path, items: parsed[list] as unknown[] };
}

const isCell = (cell: unknown) =>
  cell === null || ['string', 'number', 'boolean'].includes(typeof cell);
const isRow = (row: unknown): row is unknown[] => Array.isArray(row) && row.every(isCell);

function sheetEvidence(value: unknown) {
  const { name, rows, charts } = fields(value, 'charts,name,rows', 'office-xlsx-sheet');
  assert(typeof name === 'string', 'office-xlsx-sheet');
  assert(
    Array.isArray(rows) && rows.every(isRow) && rows.every((row) => row.length === rows[0]?.length),
    'office-xlsx-rows',
  );
  assert(Array.isArray(charts), 'office-xlsx-charts');
  const found = charts.map((chart) => {
    const { part, kinds } = fields(chart, 'kinds,part', 'office-xlsx-charts');
    const texts = Array.isArray(kinds) && kinds.every((kind) => typeof kind === 'string');
    assert(typeof part === 'string' && texts, 'office-xlsx-charts');
    return { part, kinds };
  });
  return { name, rows, charts: found };
}

/** An XLSX reading (READ_XLSX), closed at every level: sheets with rectangular rows and charts. */
export function xlsxEvidence(value: unknown) {
  const { status, path, items } = reading(value, 'sheets', 'office-xlsx-identity');
  return { status, path, sheets: items.map(sheetEvidence) };
}
