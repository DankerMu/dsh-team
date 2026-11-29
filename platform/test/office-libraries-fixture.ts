import { deepStrictEqual } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Each section is its own `/usr/bin/python3 -I -c` process and prints one ASCII JSON value. It
// imports the library it proves first, so a missing library is the one its error names.
const sections = {
  // openpyxl drops charts on read, so the chart is judged in the ZIP: every step follows the r:id
  // of an element through that part's relationships, from the worksheet to the chart part.
  openpyxl: `
import openpyxl
from openpyxl.chart import BarChart, Reference
import json, posixpath, re, zipfile
from xml.etree import ElementTree
path = "/data/work/offline.xlsx"
book = openpyxl.Workbook()
sheet = book.active
for row in (["部门", "金额"], ["财务部", 1200], ["人事部", 800]):
    sheet.append(row)
chart = BarChart()
chart.add_data(Reference(sheet, min_col=2, min_row=1, max_row=3), titles_from_data=True)
chart.set_categories(Reference(sheet, min_col=1, min_row=2, max_row=3))
sheet.add_chart(chart, "D2")
book.save(path)
SCHEMAS = "http://schemas.openxmlformats.org/"
CHART = "{" + SCHEMAS + "drawingml/2006/chart}"
with zipfile.ZipFile(path) as archive:
    def referenced(part, tag):
        folder, name = posixpath.split(part)
        rels = ElementTree.fromstring(archive.read(folder + "/_rels/" + name + ".rels"))
        targets = {rel.get("Id"): rel.get("Target") for rel in rels}
        ids = [element.get("{" + SCHEMAS + "officeDocument/2006/relationships}id")
               for element in ElementTree.fromstring(archive.read(part)).iter(tag)]
        return [posixpath.normpath(posixpath.join("/" + folder, targets[id])).lstrip("/") for id in ids]
    charts = [target
              for drawing in referenced("xl/worksheets/sheet1.xml", "{" + SCHEMAS + "spreadsheetml/2006/main}drawing")
              for target in referenced(drawing, CHART + "chart")]
    parts = [name for name in archive.namelist() if re.fullmatch("xl/charts/chart[0-9]+[.]xml", name)]
    bars = [len(list(ElementTree.fromstring(archive.read(part)).iter(CHART + "barChart"))) for part in charts]
rows = [list(row) for row in openpyxl.load_workbook(path).active.values]
print(json.dumps({"rows": rows, "chartParts": parts, "referencedCharts": charts, "barCharts": bars}))
`,
  pandas: `
import pandas
import json, numpy, openpyxl
columns = ["部门", "项目", "金额"]
tables = {
    "/data/work/first.xlsx": [["财务部", "差旅", 1200], ["人事部", "培训", 800]],
    "/data/work/second.xlsx": [["信息部", "设备", 900], ["财务部", "审计", 300], ["人事部", "招聘", 500]],
}
for path, rows in tables.items():
    pandas.DataFrame(rows, columns=columns).to_excel(path, index=False)
frames = [pandas.read_excel(path) for path in tables]
merged = "/data/work/merged.xlsx"
pandas.concat(frames).sort_values("部门", kind="stable").to_excel(merged, index=False)
print(json.dumps({
    "versions": {"pandas": pandas.__version__, "numpy": numpy.__version__},
    "inputRows": [len(frame) for frame in frames],
    "merged": [list(row) for row in openpyxl.load_workbook(merged).active.values],
}))
`,
  pptx: `
from pptx import Presentation
import json
path = "/data/work/offline.pptx"
deck = Presentation()
for title in ("季度汇报", "工作进展", "下步计划"):
    deck.slides.add_slide(deck.slide_layouts[5]).shapes.title.text = title
deck.save(path)
print(json.dumps([slide.shapes.title.text for slide in Presentation(path).slides]))
`,
  // Everything the wheels installed, judged as distinct owner and mode strings (files, bytecode
  // and directories, then every parent up to /), and every way uid1001 could replace a module.
  wheels: `
import pptx, typing_extensions
import json, stat
from pathlib import Path
modules = [Path(pptx.__file__), Path(typing_extensions.__file__)]
root = modules[1].parent
infos = [path.lstat() for path in [*root.rglob("*"), root, *root.parents]]
def attempt(operation):
    try:
        operation()
        return 0
    except OSError as error:
        return error.errno
print(json.dumps({
    "modules": [str(module) for module in modules],
    "installed": sorted(path.name for path in root.glob("*.dist-info")),
    "owners": sorted({f"{info.st_uid}:{info.st_gid} {stat.filemode(info.st_mode)}" for info in infos}),
    "denied": [attempt(operation) for module in modules for operation in (
        lambda: module.open("a"),
        lambda: module.with_name("employee.py").touch(),
        lambda: module.rename(module.with_name("employee.py")),
    )],
}))
`,
  pip: `
import json, shutil, subprocess
run = subprocess.run(["/usr/bin/python3", "-m", "pip"], capture_output=True, text=True)
commands = [shutil.which("pip"), shutil.which("pip3")]
print(json.dumps({"commands": commands, "module": [run.returncode, run.stderr.strip()]}))
`,
};

/** One stdout JSON with every section's readback or error; any error makes the exit status 1. */
export const officeLibrariesScript = `
import json, os, subprocess, sys
readback = {"effectiveUid": os.geteuid()}
errors = {}
for name, section in ${JSON.stringify(sections)}.items():
    run = subprocess.run(["/usr/bin/python3", "-I", "-c", section], capture_output=True, text=True)
    if run.returncode == 0:
        readback[name] = json.loads(run.stdout)
    else:
        errors[name] = {"status": run.returncode, "error": run.stderr.strip().splitlines()[-1:]}
print(json.dumps({**readback, "errors": errors}, ensure_ascii=False))
sys.exit(1 if errors else 0)
`;

const packages = '/usr/local/lib/python3.11/dist-packages';

/** The exact readback, as literals from the spec, the pins and the script's own inputs. */
export const officeLibrariesReadback = {
  effectiveUid: 1001,
  openpyxl: {
    rows: [
      ['部门', '金额'],
      ['财务部', 1200],
      ['人事部', 800],
    ],
    chartParts: ['xl/charts/chart1.xml'],
    referencedCharts: ['xl/charts/chart1.xml'],
    barCharts: [1],
  },
  pandas: {
    versions: { pandas: '1.5.3', numpy: '1.24.2' },
    inputRows: [2, 3],
    merged: [
      ['部门', '项目', '金额'],
      ['人事部', '培训', 800],
      ['人事部', '招聘', 500],
      ['信息部', '设备', 900],
      ['财务部', '差旅', 1200],
      ['财务部', '审计', 300],
    ],
  },
  pptx: ['季度汇报', '工作进展', '下步计划'],
  wheels: {
    modules: [`${packages}/pptx/__init__.py`, `${packages}/typing_extensions.py`],
    installed: ['python_pptx-1.0.2.dist-info', 'typing_extensions-4.12.2.dist-info'],
    owners: ['0:0 -rw-r--r--', '0:0 drwxr-xr-x'],
    // EACCES for each of the two modules' append, sibling creation and rename.
    denied: [13, 13, 13, 13, 13, 13],
  },
  pip: { commands: [null, null], module: [1, '/usr/bin/python3: No module named pip'] },
  errors: {},
};

/** Exact oracle shared by real Docker and invalid-readback regressions. */
export function assertOfficeLibrariesReadback(stdout: string): void {
  const readback: unknown = JSON.parse(stdout);
  const message = 'Offline office library readback must match exactly';
  deepStrictEqual(readback, officeLibrariesReadback, message);
}

/** Replace one occurrence in a file of a primary-context copy; any other count is an error. */
function replaceOnce(file: string, literal: string, replacement: string) {
  return (directory: string): void => {
    const path = join(directory, file);
    const original = readFileSync(path, 'utf8');
    if (original.split(literal).length !== 2)
      throw new Error(`${file} copy must contain exactly one ${literal}`);
    writeFileSync(path, original.replace(literal, replacement));
  };
}

const requirements = 'python-requirements.txt';
const pptxHash = '160838e0b8565a8b1f67947675886e9fea18aa5e795db7ae531606d68e785cba';

/** Rejected builds: name, the one change to the primary-context copy, the required stderr. */
export const libraryRejections: [string, (directory: string) => void, string][] = [
  [
    'the python-pptx wheel does not match its pinned hash',
    replaceOnce(requirements, pptxHash, `0${pptxHash.slice(1)}`),
    'THESE PACKAGES DO NOT MATCH THE HASHES FROM THE REQUIREMENTS FILE',
  ],
  [
    'the installed pandas is not the expected version',
    // Only the gate's expected literal changes; the Debian package still installs 1.5.3.
    replaceOnce('Dockerfile', 'pandas=1.5.3', 'pandas=1.5.4'),
    'pandas version mismatch: installed=1.5.3 expected=1.5.4',
  ],
  [
    'the python-pptx wheel is not installed',
    replaceOnce(requirements, `python-pptx==1.0.2 --hash=sha256:${pptxHash}\n`, ''),
    "ModuleNotFoundError: No module named 'pptx'",
  ],
];
