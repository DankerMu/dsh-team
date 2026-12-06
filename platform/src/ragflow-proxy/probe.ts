import {
  RAGFLOW_TIMEOUT_MS,
  listRagflowDatasetModels,
  listRagflowDocuments,
  retrieveRagflow,
} from './client.ts';
import type { RagflowDatasetModel, RagflowSettings, Send } from './client.ts';

/** A fixed question: the probe takes no arguments (user decision 2026-12-06). */
const QUESTION = '制度';

type Retrieval = Awaited<ReturnType<typeof retrieveRagflow>>;

/** A name or model quoted with its quotes, backslashes and C0 controls escaped. */
const quote = (text: string | null): string => JSON.stringify(text);

/**
 * One retrieval line: the chunk count for ok or no-results, the names of the chunks' datasets
 * when `sources` (deduplicated, first appearance first) and the excluded count when non-empty.
 * Only `datasetName` of each chunk is read. Passes only for ok or no-results without exclusions.
 */
function retrievalLine(label: string, outcome: Retrieval, sources: boolean) {
  if (outcome.result !== 'ok' && outcome.result !== 'no-results')
    return { text: `${label}: ${outcome.result}`, ok: false };
  const names = outcome.result === 'ok' ? outcome.chunks.map(({ datasetName }) => datasetName) : [];
  const listed = sources ? [...new Set(names)].map((name) => ` ${quote(name)}`).join('') : '';
  const excluded =
    outcome.excluded.length === 0 ? '' : ` excluded ${String(outcome.excluded.length)}`;
  return {
    text: `${label}: ${outcome.result} ${String(names.length)}${listed}${excluded}`,
    ok: outcome.excluded.length === 0,
  };
}

/** Whether every dataset has the same embedding model, a null model never matching. */
function embeddingLine(datasets: readonly RagflowDatasetModel[]) {
  const first = datasets[0]?.embeddingModel ?? null;
  if (first !== null && datasets.every(({ embeddingModel }) => embeddingModel === first))
    return { text: `embedding: consistent ${quote(first)}`, ok: true };
  const models = datasets.map(
    ({ name, embeddingModel }) => ` ${quote(name)}=${quote(embeddingModel)}`,
  );
  return { text: `embedding: inconsistent${models.join('')}`, ok: false };
}

/**
 * Probes the saved RAGFlow read-only with one request at a time, in a fixed order: the dataset
 * list, one document page per dataset, a retrieval from the first dataset, the embedding models,
 * then a retrieval from every dataset when there are two or more with one model. Writes one line
 * per check and a final `probe: pass` or `probe: fail`; only dataset names, model names, counts
 * and result codes appear, never the key, the address, file names or chunk text. Returns whether
 * every check passed. A failed list, an empty list, or a document read that cannot reach RAGFlow
 * at all ends the probe early.
 */
export async function probeRagflow(
  settings: RagflowSettings,
  write: (text: string) => void,
  deadlineMs: number = RAGFLOW_TIMEOUT_MS,
  send: Send = fetch,
): Promise<boolean> {
  // Nothing cancels the probe; each request ends at its own deadline.
  const signal = new AbortController().signal;
  let passed = true;
  const report = (text: string, ok: boolean): void => {
    write(`${text}\n`);
    passed &&= ok;
  };
  const finish = (): boolean => {
    write(passed ? 'probe: pass\n' : 'probe: fail\n');
    return passed;
  };

  const listed = await listRagflowDatasetModels(settings, signal, deadlineMs, send);
  const first = listed.result === 'ok' ? listed.datasets[0] : undefined;
  if (listed.result !== 'ok' || first === undefined) {
    report(listed.result === 'ok' ? 'datasets: ok 0' : `datasets: ${listed.result}`, false);
    return finish();
  }
  const { datasets } = listed;
  report(`datasets: ok ${String(datasets.length)}`, true);
  for (const { id, name } of datasets) {
    const page = { page: 1, pageSize: 1 };
    const read = await listRagflowDocuments(settings, id, page, signal, deadlineMs, send);
    const total = read.result === 'ok' ? ` ${String(read.total)}` : '';
    report(`documents ${quote(name)}: ${read.result}${total}`, read.result === 'ok');
    // A transport failure is not this dataset's problem; the next request would fail alike.
    if (read.result === 'timeout' || read.result === 'unavailable') return finish();
  }
  const single = await retrieveRagflow(
    settings,
    { question: QUESTION, datasetIds: [first.id] },
    signal,
    deadlineMs,
    send,
  );
  const line = retrievalLine(`retrieval ${quote(first.name)}`, single, false);
  report(line.text, line.ok);
  const embedding = embeddingLine(datasets);
  report(embedding.text, embedding.ok);
  if (datasets.length < 2) report('multi-retrieval: skipped, fewer than two datasets', false);
  // rc2 refuses differing models with code 102; asking would only spend embedding quota.
  else if (!embedding.ok) report('multi-retrieval: skipped, embedding models differ', false);
  else {
    const datasetIds = datasets.map(({ id }) => id);
    const all = await retrieveRagflow(
      settings,
      { question: QUESTION, datasetIds },
      signal,
      deadlineMs,
      send,
    );
    const multi = retrievalLine('multi-retrieval', all, true);
    report(multi.text, multi.ok);
  }
  return finish();
}
