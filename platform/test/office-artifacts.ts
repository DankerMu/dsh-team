import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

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

/** Every slide in presentation order with its title placeholder's text, or null without one. */
export const READ_PPTX = String.raw`
from pptx import Presentation
${LOAD}${RUN}
def read(path):
    slides = Presentation(io.BytesIO(load(path))).slides
    return {"slides": [{"title": None if slide.shapes.title is None else slide.shapes.title.text} for slide in slides]}
run(read)
`;

/** Every entry under a directory, never following a link; at most 10000 entries, 256 MiB hashed. */
export const READ_FILE_SET = String.raw`
import hashlib
${LOAD}${RUN}
def walk(directory, prefix, entries, hashed):
    with os.scandir(directory) as scan:
        items = list(scan)
    for item in items:
        mode, entry = item.stat(follow_symlinks=False).st_mode, {"path": prefix + item.name}
        entries.append(entry)
        if len(entries) > 10000:
            raise Failure("too-large")
        if stat.S_ISDIR(mode):
            entry["kind"] = "dir"
            child = os.open(item.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY, dir_fd=directory)
            hashed = walk(child, entry["path"] + "/", entries, hashed)
            os.close(child)
        elif stat.S_ISLNK(mode):
            entry.update(kind="symlink", target=os.readlink(item.name, dir_fd=directory))
        elif stat.S_ISREG(mode):
            digest, size = hashlib.sha256(), 0
            with os.fdopen(os.open(item.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory), "rb") as stream:
                if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                    raise Failure("unreadable")
                while chunk := stream.read(1048576):
                    size, hashed = size + len(chunk), hashed + len(chunk)
                    if hashed > 268435456:
                        raise Failure("too-large")
                    digest.update(chunk)
            entry.update(kind="file", size=size, sha256=digest.hexdigest())
        else:
            entry["kind"] = "other"
    return hashed
def read(path):
    # O_NOFOLLOW covers only the last component, which a trailing "/", "." or ".." would hide.
    if path.endswith("/") or os.path.basename(path) in (".", ".."):
        raise Failure("not-regular")
    try:
        root = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY)
    except FileNotFoundError:
        raise Failure("missing")
    except OSError as error:
        raise Failure("not-regular") if error.errno in (errno.ELOOP, errno.ENOTDIR) else error
    entries = []
    walk(root, "", entries, 0)
    # UTF-16 order is JavaScript's string order, so both sides sort alike.
    return {"entries": sorted(entries, key=lambda entry: entry["path"].encode("utf-16-be", "surrogatepass"))}
run(read)
`;

// Generates every sample in /data/work/artifacts with the image's own libraries.
const GENERATE = String.raw`
import os, re, shutil, zipfile, openpyxl, xlsxwriter
from openpyxl.chart import BarChart, Reference
from pptx import Presentation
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
deck = Presentation()
for title in ("季度汇报", "工作进展", "下步计划"):
    deck.slides.add_slide(deck.slide_layouts[5]).shapes.title.text = title
deck.save("deck.pptx")
rewrite("deck.pptx", "trimmed.pptx", "ppt/presentation.xml", rb"(<p:sldId [^>]*/>)<p:sldId [^>]*/>", rb"\1")
os.makedirs("set/sub")
for name, text in (("set/a.txt", "甲\n"), ("set/sub/b.txt", "乙\n"), ("set/\uff61.txt", "c"), ("set/\U0001f600.txt", "d")):
    with open(name, "wb") as file:
        file.write(text.encode())
os.symlink("sub/b.txt", "set/link")
os.symlink("set", "linked-set")
`;

const SAMPLES = ['openpyxl', 'xlsxwriter', 'undrawn', 'dangling', 'linked'];
// Over the expanded cap, the cell cap, the process limits and the output cap, in that order.
const TOO_LARGE = ['inflated', 'sprawling', 'merged', 'wordy'];
// Each sample's name, reader and path under /data/work/artifacts.
const RUNS = [
  ...[...SAMPLES, ...TOO_LARGE].map((name) => [name, 'xlsx', `${name}.xlsx`]),
  ...[
    ['deck', 'pptx', 'deck.pptx'],
    ['trimmed', 'pptx', 'trimmed.pptx'],
  ],
  ...[
    ['files', 'files', 'set'],
    ['linkedSet', 'files', 'linked-set'],
    ['linkedSlash', 'files', 'linked-set/'],
  ],
];

/** One stdout JSON: the effective uid and every sample's reading; any error exits 1. */
export const officeArtifactsScript = String.raw`
import json, os, subprocess, sys
def python(*args):
    return subprocess.run(["/usr/bin/python3", "-I", "-c", *args], capture_output=True, text=True)
readback, errors = {"effectiveUid": os.geteuid()}, {}
run = python(${JSON.stringify(GENERATE)})
if run.returncode != 0:
    errors["generate"] = run.stderr.strip().splitlines()[-1:]
readers = ${JSON.stringify({ xlsx: READ_XLSX, pptx: READ_PPTX, files: READ_FILE_SET })}
for name, reader, file in [] if errors else ${JSON.stringify(RUNS)}:
    run = python(readers[reader], "/data/work/artifacts/" + file)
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

const slides = (file: string, titles: string[]) => ({
  status: 'parsed',
  path: at(file),
  slides: titles.map((title) => ({ title })),
});
const file = (path: string, text: string) => {
  const bytes = Buffer.from(text);
  return {
    path,
    kind: 'file',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
};

/** The exact readback, from the spec's literals and the probe's own inputs. */
export const officeArtifactsReadback = {
  effectiveUid: 1001,
  openpyxl: workbook('openpyxl.xlsx', [{ part: 'xl/charts/chart1.xml', kinds: ['barChart'] }]),
  xlsxwriter: workbook('xlsxwriter.xlsx', []),
  undrawn: workbook('undrawn.xlsx', []),
  dangling: failed('dangling.xlsx', 'broken-reference'),
  linked: failed('linked.xlsx', 'not-regular'),
  ...Object.fromEntries(TOO_LARGE.map((name) => [name, failed(`${name}.xlsx`, 'too-large')])),
  deck: slides('deck.pptx', ['季度汇报', '工作进展', '下步计划']),
  trimmed: slides('trimmed.pptx', ['季度汇报', '下步计划']),
  files: {
    status: 'parsed',
    path: at('set'),
    entries: [
      file('a.txt', '甲\n'),
      { path: 'link', kind: 'symlink', target: 'sub/b.txt' },
      { path: 'sub', kind: 'dir' },
      file('sub/b.txt', '乙\n'),
      // UTF-16 puts U+1F600's surrogate 0xD83D before U+FF61; code-point order would not.
      file('\u{1F600}.txt', 'd'),
      file('\uFF61.txt', 'c'),
    ],
  },
  linkedSet: failed('linked-set', 'not-regular'),
  linkedSlash: failed('linked-set/', 'not-regular'),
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

/** A PPTX reading (READ_PPTX): one title, text or null, per slide. */
export function pptxEvidence(value: unknown) {
  const { status, path, items } = reading(value, 'slides', 'office-pptx-identity');
  const titles = items.map((slide) => fields(slide, 'title', 'office-pptx-slide').title);
  assert(
    titles.every((title) => title === null || typeof title === 'string'),
    'office-pptx-slide',
  );
  return { status, path, slides: titles.map((title) => ({ title })) };
}

const ENTRY_FIELDS = new Map([
  ['file', 'kind,path,sha256,size'],
  ['symlink', 'kind,path,target'],
  ['dir', 'kind,path'],
  ['other', 'kind,path'],
]);

interface FileEntry {
  path: string;
  kind: string;
  size?: number;
  sha256?: string;
  target?: string;
}

function entryEvidence(value: unknown): FileEntry {
  const code = 'office-files-entry';
  const kind = typeof value === 'object' && value !== null ? (value as Fields).kind : undefined;
  const entry = fields(value, ENTRY_FIELDS.get(typeof kind === 'string' ? kind : '') ?? '', code);
  const { path, size, sha256, target } = entry;
  assert(typeof path === 'string', code);
  assert(
    path.split('/').every((part) => !['', '.', '..'].includes(part)),
    code,
  );
  if (kind === 'file') {
    assert(Number.isSafeInteger(size) && Number(size) >= 0, code);
    assert(typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256), code);
  }
  assert(kind !== 'symlink' || typeof target === 'string', code);
  return { ...entry } as unknown as FileEntry;
}

/** A file-set reading (READ_FILE_SET): entries strictly in UTF-16 path order, closed by kind. */
export function fileSetEvidence(value: unknown) {
  const { status, path, items } = reading(value, 'entries', 'office-files-identity');
  const entries = items.map(entryEvidence);
  const paths = entries.map((entry) => entry.path);
  assert(
    paths.every((entry, index) => index === 0 || String(paths[index - 1]) < entry),
    'office-files-order',
  );
  return { status, path, entries };
}

/** The paths two file-set readings disagree on; `changed` is any kind, size, hash or target. */
export function diffFileSets(before: unknown, after: unknown) {
  const earlier = new Map(fileSetEvidence(before).entries.map((entry) => [entry.path, entry]));
  const later = new Map(fileSetEvidence(after).entries.map((entry) => [entry.path, entry]));
  const same = (a: FileEntry, b: FileEntry) =>
    a.kind === b.kind && a.size === b.size && a.sha256 === b.sha256 && a.target === b.target;
  return {
    added: [...later.keys()].filter((path) => !earlier.has(path)).sort(),
    removed: [...earlier.keys()].filter((path) => !later.has(path)).sort(),
    changed: [...later]
      .filter(([path, entry]) => earlier.has(path) && !same(earlier.get(path) ?? entry, entry))
      .map(([path]) => path)
      .sort(),
  };
}
