import { expect, it, vi } from 'vitest';
import { probeRagflow } from './probe.ts';

const KEY = 'owned-nonsecret-ragflow-key';
const SETTINGS = {
  baseURL: 'https://kb.invalid',
  apiKey: KEY,
  retrievalTopK: 8,
  retrievalSimilarityThreshold: 0.2,
  retrievalKeywordsWeight: 0.7,
  retrievalRerankId: '',
};
const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const MODEL = 'BAAI/bge-m3@Builtin';
const CONTENT = 'owned-chunk-content-marker';
const FILE = 'owned-file-name-marker.pdf';

type Send = (request: Request, init: { signal: AbortSignal }) => Promise<Response>;
type Respond = (request: Request, signal: AbortSignal) => Promise<Response> | Response;
type Row = readonly [id: string, name: string, model?: string];

/** An rc2 list row; a missing model leaves `embedding_model` out. */
function listing(rows: readonly Row[]): Response {
  const data = rows.map(([id, name, model]) => ({ id, name, embedding_model: model }));
  return Response.json({ code: 0, data, total_datasets: data.length, message: FILE });
}
/** One chunk named after the file for every requested dataset, or none. */
async function chunks(request: Request, empty = false): Promise<Response> {
  const body = (await request.json()) as { dataset_ids: string[] }; // the client's own body
  const rows = empty
    ? []
    : body.dataset_ids.map((id) => ({ content: CONTENT, document_keyword: FILE, dataset_id: id }));
  return Response.json({ code: 0, data: { chunks: rows, total: rows.length } });
}
const documents = (request: Request) => {
  const id = new URL(request.url).pathname.split('/')[4];
  return Response.json({
    code: 0,
    data: { total: 3, docs: [{ id: 'f'.repeat(32), name: FILE, dataset_id: id }] },
  });
};
interface Routes {
  readonly list?: Respond;
  readonly documents?: Respond;
  readonly retrieval?: Respond;
}
/** A fake rc2 that routes by path: list, document page or retrieval. */
function rc2(rows: readonly Row[], routes: Routes = {}) {
  return vi.fn<Send>((request, init) => {
    const path = new URL(request.url).pathname;
    const respond = path.endsWith('/retrieval')
      ? (routes.retrieval ?? ((sent: Request) => chunks(sent)))
      : path.endsWith('/documents')
        ? (routes.documents ?? documents)
        : (routes.list ?? (() => listing(rows)));
    return Promise.resolve(respond(request, init.signal));
  });
}
const refused = () => Promise.reject(new TypeError('fetch failed'));
const silent: Respond = (_request, signal) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      reject(new Error('aborted'));
    });
  });
const both: Row[] = [
  [A, '制度库', MODEL],
  [B, '产品库', MODEL],
];
const head = ['datasets: ok 2', 'documents "制度库": ok 3', 'documents "产品库": ok 3'];
let listed = 0;

it.each([
  {
    label: 'every check passes',
    send: rc2(both),
    lines: [
      ...head,
      'retrieval "制度库": ok 1',
      `embedding: consistent "${MODEL}"`,
      'multi-retrieval: ok 2 "制度库" "产品库"',
      'probe: pass',
    ],
    calls: 7,
  },
  {
    label: 'the list is unavailable',
    send: rc2(both, { list: refused }),
    lines: ['datasets: unavailable', 'probe: fail'],
    calls: 1,
  },
  {
    label: 'the list times out',
    send: rc2(both, { list: silent }),
    lines: ['datasets: timeout', 'probe: fail'],
    calls: 1,
    deadlineMs: 20,
  },
  { label: 'no dataset exists', send: rc2([]), lines: ['datasets: ok 0', 'probe: fail'], calls: 1 },
  {
    label: 'one dataset exists',
    send: rc2([[A, '制度库', MODEL]]),
    lines: [
      'datasets: ok 1',
      'documents "制度库": ok 3',
      'retrieval "制度库": ok 1',
      `embedding: consistent "${MODEL}"`,
      'multi-retrieval: skipped, fewer than two datasets',
      'probe: fail',
    ],
    calls: 4,
  },
  {
    label: 'the first document read is unavailable',
    send: rc2(both, { documents: refused }),
    lines: ['datasets: ok 2', 'documents "制度库": unavailable', 'probe: fail'],
    calls: 2,
  },
  {
    label: 'the first document read times out',
    send: rc2(both, { documents: silent }),
    lines: ['datasets: ok 2', 'documents "制度库": timeout', 'probe: fail'],
    calls: 2,
    deadlineMs: 20,
  },
  {
    label: 'one document read is an invalid request',
    send: rc2(both, {
      documents: (request) =>
        request.url.includes(B) ? Response.json({ code: 404 }) : documents(request),
    }),
    lines: [
      ...head.slice(0, 2),
      'documents "产品库": invalid-request',
      'retrieval "制度库": ok 1',
      `embedding: consistent "${MODEL}"`,
      'multi-retrieval: ok 2 "制度库" "产品库"',
      'probe: fail',
    ],
    calls: 7,
  },
  {
    label: 'the single retrieval is an upstream error',
    send: rc2(both, {
      retrieval: async (request) =>
        (await request.clone().text()).includes(B)
          ? chunks(request)
          : Response.json({ code: 102, message: FILE }),
    }),
    lines: [
      ...head,
      'retrieval "制度库": upstream-error',
      `embedding: consistent "${MODEL}"`,
      'multi-retrieval: ok 2 "制度库" "产品库"',
      'probe: fail',
    ],
    calls: 7,
  },
  {
    label: 'both retrievals find nothing',
    send: rc2(both, { retrieval: (request) => chunks(request, true) }),
    lines: [
      ...head,
      'retrieval "制度库": no-results 0',
      `embedding: consistent "${MODEL}"`,
      'multi-retrieval: no-results 0',
      'probe: pass',
    ],
    calls: 7,
  },
  {
    label: 'a dataset disappears before the retrieval',
    send: rc2(both, {
      list: () => {
        listed += 1;
        return listing(listed === 1 ? both : both.slice(0, 1));
      },
    }),
    lines: [
      ...head,
      'retrieval "制度库": ok 1',
      `embedding: consistent "${MODEL}"`,
      'multi-retrieval: ok 1 "制度库" excluded 1',
      'probe: fail',
    ],
    calls: 7,
  },
  {
    label: 'a dataset has no embedding model',
    send: rc2([
      [A, '制度库', MODEL],
      [B, '产品库'],
    ]),
    lines: [
      ...head,
      'retrieval "制度库": ok 1',
      `embedding: inconsistent "制度库"="${MODEL}" "产品库"=null`,
      'multi-retrieval: skipped, embedding models differ',
      'probe: fail',
    ],
    calls: 5,
  },
  {
    label: 'the only dataset has no embedding model',
    send: rc2([[A, '制度库']]),
    lines: [
      'datasets: ok 1',
      'documents "制度库": ok 3',
      'retrieval "制度库": ok 1',
      'embedding: inconsistent "制度库"=null',
      'multi-retrieval: skipped, fewer than two datasets',
      'probe: fail',
    ],
    calls: 4,
  },
  {
    label: 'no dataset has an embedding model',
    send: rc2([
      [A, '制度库'],
      [B, '产品库'],
    ]),
    lines: [
      ...head,
      'retrieval "制度库": ok 1',
      'embedding: inconsistent "制度库"=null "产品库"=null',
      'multi-retrieval: skipped, embedding models differ',
      'probe: fail',
    ],
    calls: 5,
  },
  {
    label: 'a dataset name carries control characters',
    send: rc2([[A, 'a"\\\u0001\n\u202eb', MODEL]]),
    lines: [
      'datasets: ok 1',
      'documents "a\\"\\\\\\u0001\\n\u202eb": ok 3',
      'retrieval "a\\"\\\\\\u0001\\n\u202eb": ok 1',
      `embedding: consistent "${MODEL}"`,
      'multi-retrieval: skipped, fewer than two datasets',
      'probe: fail',
    ],
    calls: 4,
  },
])('reports each check when $label', async ({ send, lines, calls, deadlineMs = 1_000 }) => {
  listed = 0;
  let output = '';

  const passed = await probeRagflow(
    SETTINGS,
    (text) => {
      output += text;
    },
    deadlineMs,
    send,
  );

  expect([output.includes(CONTENT), output.includes(FILE), output.includes(KEY)]).toEqual([
    false,
    false,
    false,
  ]);
  expect(output).toBe(lines.map((line) => `${line}\n`).join(''));
  expect(passed).toBe(lines.at(-1) === 'probe: pass');
  expect(send).toHaveBeenCalledTimes(calls);
});
