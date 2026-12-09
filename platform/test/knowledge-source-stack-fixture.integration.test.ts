import { expect, it } from 'vitest';
import * as lane from './knowledge-source-stack-fixture.ts';
import type { KnowledgeSourceEvidence } from './knowledge-source-stack-fixture.ts';
import { parseRagflowStack } from './ragflow-stack-fixture.ts';
import type { StackBrowserEvidence } from './stack-browser-fixture.ts';

const SERVICES = ['ragflow-cpu', 'infinity', 'mysql', 'minio', 'nats', 'kvrocks'];
/** The six-container stack with `change` applied to `changed`; this run stops none of them. */
const ragflow = (change: Record<string, unknown> = {}, changed = 'ragflow-cpu') =>
  parseRagflowStack(
    SERVICES.map((service) => {
      const name = `/ragflow-rc2-${service}-1`;
      const container = { id: service, name, state: 'running', restartCount: 5, startedAt: 's' };
      const applied = service === changed ? change : {};
      return JSON.stringify({ ...container, project: 'ragflow-rc2', service, ...applied });
    }).join('\n'),
    'ragflow-rc2_mysql_data\n',
  );
const BROWSER: StackBrowserEvidence = {
  screenshots: ['source-scope', 'source-answer', 'none-scope', 'none-answer'].map(
    (name) => `office-knowledge-${name}.png`,
  ),
  consoleErrors: [],
  unloadViolations: [],
  pageErrors: [],
  failedRequests: [],
  externalRequests: [],
  requests: 40,
  websockets: 2,
};
const SOURCE = { skills: ['citation'], searches: 1, sources: ['a.txt'], cited: ['a.txt'] };
const NONE = { skills: ['citation'], searches: 0 };
const KNOWLEDGE: KnowledgeSourceEvidence = { browser: BROWSER, source: SOURCE, none: NONE };
const RAGFLOW = { before: ragflow(), after: ragflow() };
const SEED = { before: [{ name: 'a', files: [] }], after: [{ name: 'a', files: [] }] };
const EVIDENCE = { documentServerVolumes: ['volume'], ragflow: RAGFLOW, knowledge: KNOWLEDGE };
const retired = () => Promise.resolve();
const browser = (change: Partial<StackBrowserEvidence>) => ({
  knowledge: { ...KNOWLEDGE, browser: { ...BROWSER, ...change } },
});

it('accepts an unchanged tail and returns the lane evidence', async () => {
  await expect(lane.sourceTail(SEED, EVIDENCE, retired)).resolves.toBe(KNOWLEDGE);
});

// Each change replaces the seed pair's or the evidence's field of the same name.
it.each<[string, Record<string, unknown>, string]>([
  ['a changed seed', { after: [] }, 'seed'],
  ['no Document Server volume', { documentServerVolumes: [] }, 'volumes'],
  [
    'a restarted ragflow-cpu',
    { ragflow: { ...RAGFLOW, after: ragflow({ startedAt: 't' }) } },
    'ragflow',
  ],
  [
    'a restarted mysql',
    { ragflow: { ...RAGFLOW, after: ragflow({ startedAt: 't' }, 'mysql') } },
    'ragflow',
  ],
  ['a missing verdict', { knowledge: { browser: BROWSER, source: SOURCE } }, 'verdicts'],
  ['a console error', browser({ consoleErrors: ['boom'] }), 'browser'],
  ['a page error', browser({ pageErrors: ['boom'] }), 'browser'],
  ['a failed request', browser({ failedRequests: ['boom'] }), 'browser'],
  ['an external request', browser({ externalRequests: ['boom'] }), 'browser'],
  [
    'an extra screenshot',
    browser({ screenshots: [...BROWSER.screenshots, 'x.png'] }),
    'screenshots',
  ],
])('rejects a tail with %s', async (_label, change, code) => {
  const tail = lane.sourceTail({ ...SEED, ...change }, { ...EVIDENCE, ...change }, retired);
  await expect(tail).rejects.toThrow(new RegExp(`^office-knowledge-tail-${code}$`));
});

it('rejects a tail whose Document Server volumes are not retired', async () => {
  const remaining = new Error('Document Server anonymous volume retired');
  const checked: (readonly string[])[] = [];
  const check = (volumes: readonly string[]) => {
    checked.push(volumes);
    return Promise.reject(remaining);
  };

  await expect(lane.sourceTail(SEED, EVIDENCE, check)).rejects.toBe(remaining);
  expect(checked).toEqual([['volume']]);
});

it('prints one evidence line of names and counts only', () => {
  const line = lane.sourceEvidenceLine(KNOWLEDGE);

  expect(line.endsWith('}\n')).toBe(true);
  const screenshots = BROWSER.screenshots;
  const officeKnowledge = { source: SOURCE, none: NONE, screenshots, browserRequests: 40 };
  expect(JSON.parse(line)).toEqual({
    stackEvidence: { officeKnowledge: { ...officeKnowledge, websockets: 2 } },
  });
});
