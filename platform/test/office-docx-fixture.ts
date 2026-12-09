import { LOAD, READ_PPTX, READ_XLSX } from './office-artifacts.ts';

// Used inside the owned image as uid1001; never creates or repairs the Agent's file.
const READ_DOCX = String.raw`
import hashlib, io, json, os, sys
from docx import Document
from docx.oxml.ns import qn
${LOAD}
path = sys.argv[1]
result = {'path': path, 'uid': os.geteuid(), 'status': 'unreadable'}
try:
    # Bound decompression and output before parsing model-produced bytes.
    data = load(path)
    document = Document(io.BytesIO(data))
    paragraphs = [''.join(node.text or '' for node in paragraph.iter(qn('w:t')))
                  for paragraph in document.element.body.iter(qn('w:p'))]
    if len(json.dumps(paragraphs, ensure_ascii=False).encode('utf8')) > 32768:
        raise ValueError('text size')
    result.update(status='parsed', bytes=len(data), sha256=hashlib.sha256(data).hexdigest(), paragraphs=paragraphs)
except Failure as failure:
    # Of load's failures only missing is its own status here; the rest stay unreadable.
    if failure.args[0] == 'missing':
        result['status'] = 'missing'
except Exception:
    pass  # Only fixed failure classification crosses the model credential boundary.
print(json.dumps(result, ensure_ascii=False))
`;

/**
 * A node script running `reader` on `path` as `/usr/bin/python3 -I -c`; the reading is printed as
 * is. Output beyond 64 KiB (the bounded exec's own cap) or a failed run throws `failure`.
 */
export function officeReadScript(reader: string, path: string, failure: string): string {
  return `import {spawnSync} from 'node:child_process';
const result=spawnSync('/usr/bin/python3',['-I','-c',${JSON.stringify(reader)},${JSON.stringify(path)}],{encoding:'utf8',timeout:10000,maxBuffer:65536});
if(result.error||result.status!==0)throw new Error('${failure}');
process.stdout.write(result.stdout);`;
}

/**
 * A node script running `program`, which writes `sys.argv[1]` and prints only `written` or
 * `exists`, on `path` as `/usr/bin/python3 -I -c`. Always exits 0 with a closed status: a non-zero
 * `docker exec` leaves a custody submission unsettled.
 */
export function closedWriteScript(program: string, path: string): string {
  return `import {spawnSync} from 'node:child_process';
const result=spawnSync('/usr/bin/python3',['-I','-c',${JSON.stringify(program)},${JSON.stringify(path)}],{encoding:'utf8',timeout:10000});
const status=result.status===0?result.stdout.trim():'';
process.stdout.write(JSON.stringify({status:['written','exists'].includes(status)?status:'failed'}));`;
}

/** A `closedWriteScript` creating `path` with exactly the UTF-8 bytes of `text`. */
export const textWriteScript = (text: string, path: string) =>
  closedWriteScript(
    // Creates the file exclusively; a missing directory raises, which the shell reports as failed.
    String.raw`
import sys
try:
    with open(sys.argv[1], "xb") as stream:
        stream.write(${JSON.stringify(text)}.encode("utf-8"))
    print("written")
except FileExistsError:
    print("exists")
`,
    path,
  );

export const officeDocxReadScript = (path: string) =>
  officeReadScript(READ_DOCX, path, 'office-docx-observer');

export const officeXlsxReadScript = (path: string) =>
  officeReadScript(READ_XLSX, path, 'office-xlsx-observer');

export const officePptxReadScript = (path: string) =>
  officeReadScript(READ_PPTX, path, 'office-pptx-observer');
