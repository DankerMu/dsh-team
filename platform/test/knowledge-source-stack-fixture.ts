import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { expectVolumesRetired } from './office-hints-stack-fixture.ts';
import type { knowledgeReview, knowledgeSourceReview } from './office-knowledge-case.ts';
import { comparableRagflowStack } from './ragflow-stack-fixture.ts';
import type { ragflowStackSnapshot } from './ragflow-stack-fixture.ts';
import type { StackBrowserEvidence } from './stack-browser-fixture.ts';

// The real-model lane of `pnpm test:stack office-knowledge` (#799): two turns of the
// 制度与知识检索 Agent on deepseek-v4.1-flash, one scoped to the policies library, one to none.
const CASE = 'office-knowledge';
const SCREENSHOTS = ['source', 'none'].flatMap((turn) =>
  ['scope', 'answer'].map((step) => `${CASE}-${turn}-${step}.png`),
);

/** The lane's evidence for the stack test: the browser session and both verdict returns. */
export interface KnowledgeSourceEvidence {
  readonly browser: StackBrowserEvidence;
  source?: ReturnType<typeof knowledgeSourceReview>;
  none?: ReturnType<typeof knowledgeReview>;
}

type RagflowStack = Awaited<ReturnType<typeof ragflowStackSnapshot>>;

/** The stack test's evidence the tail reads, structurally. */
interface TailEvidence {
  readonly documentServerVolumes?: readonly string[];
  readonly ragflow?: { readonly before: RagflowStack; readonly after: RagflowStack };
  readonly knowledge?: KnowledgeSourceEvidence;
}

/**
 * The selected run's tail: the seed unchanged, the Document Server's volumes retired, all six
 * RAGFlow containers unchanged (never stopped here, so ragflow-cpu's start time and restart count
 * too), both verdicts present, a clean browser session with exactly its screenshots.
 */
export async function sourceTail(
  seed: { before: unknown; after: unknown },
  evidence: TailEvidence,
  retired: (volumes: readonly string[]) => Promise<void> = expectVolumesRetired,
): Promise<KnowledgeSourceEvidence> {
  const { documentServerVolumes: volumes, ragflow, knowledge } = evidence;
  assert(isDeepStrictEqual(seed.after, seed.before), `${CASE}-tail-seed`);
  assert(volumes !== undefined && volumes.length > 0, `${CASE}-tail-volumes`);
  await retired(volumes);
  const same = (view: (stack: RagflowStack) => unknown) =>
    ragflow !== undefined && isDeepStrictEqual(view(ragflow.after), view(ragflow.before));
  const cpu = (stack: RagflowStack) => stack.service('ragflow-cpu');
  assert(same(comparableRagflowStack) && same(cpu), `${CASE}-tail-ragflow`);
  assert(knowledge?.source !== undefined && knowledge.none !== undefined, `${CASE}-tail-verdicts`);
  const { consoleErrors, pageErrors, failedRequests, externalRequests } = knowledge.browser;
  const lists = [consoleErrors, pageErrors, failedRequests, externalRequests];
  const clean = lists.every(({ length }) => length === 0);
  assert(clean, `${CASE}-tail-browser`);
  assert(isDeepStrictEqual(knowledge.browser.screenshots, SCREENSHOTS), `${CASE}-tail-screenshots`);
  return knowledge;
}

/** The run's evidence line: verdict returns, screenshot names and counts; no answer or chunk text. */
export function sourceEvidenceLine({ browser, source, none }: KnowledgeSourceEvidence): string {
  const { screenshots, requests, websockets } = browser;
  const officeKnowledge = { source, none, screenshots, browserRequests: requests, websockets };
  return `${JSON.stringify({ stackEvidence: { officeKnowledge } })}\n`;
}
