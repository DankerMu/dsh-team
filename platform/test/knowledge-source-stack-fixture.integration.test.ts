import { afterEach, expect, it, vi } from 'vitest';
import type { DockerOutput } from './deployment-compose-fixture.ts';
import * as lane from './knowledge-source-stack-fixture.ts';
import type { KnowledgeSourceEvidence } from './knowledge-source-stack-fixture.ts';
import { parseRagflowStack } from './ragflow-stack-fixture.ts';
import { everythingPrinted } from './stack-browser-fixture.ts';
import type { StackBrowserEvidence } from './stack-browser-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';

const REQUIRED = /^DMXAPI_KEY is required for real-model verification$/;
// Lowercase: the long-run scrub alone would hide an uppercase fake, and the test would not bite.
const KEY = 'fake-model-key';
const SELECTED = { DSH_TEAM_STACK_CASE: 'office-knowledge' };

afterEach(() => {
  vi.unstubAllEnvs();
});

it.each([[{ DMXAPI_KEY: KEY }], [{}]])('selects no case when none is named (%j)', (env) => {
  expect(lane.stackCase(env)).toStrictEqual({});
});

it('selects the source lane for office-knowledge with a key', () => {
  expect(lane.stackCase({ ...SELECTED, DMXAPI_KEY: KEY })).toStrictEqual({ lane: lane.sourceLane });
});

it.each([[{}], [{ DMXAPI_KEY: '' }], [{ DMXAPI_KEY: ' \t\n' }]])(
  'refuses office-knowledge without a usable key (%j)',
  (env) => {
    expect(() => lane.stackCase({ ...SELECTED, ...env })).toThrow(REQUIRED);
  },
);

it.each(['', 'office', 'office-knowledge ', 'OFFICE-KNOWLEDGE'])('refuses the case %j', (value) => {
  expect(() => lane.stackCase({ DSH_TEAM_STACK_CASE: value, DMXAPI_KEY: KEY })).toThrow(
    /^Unknown stack case; only office-knowledge is accepted$/,
  );
});

/** The lane on dependencies that fail on any use with `text` in the message and the cause. */
function guardedLane(text: string) {
  const touched: string[] = [];
  const lines: string[] = [];
  const failure = () => new Error(`touched with ${text}`, { cause: new Error(text) });
  const touch = (name: string) => {
    touched.push(name);
    throw failure();
  };
  const lifecycle = new Proxy({}, { get: (_target, name) => touch(String(name)) });
  const run: DockerOutput = () => touch('run');
  const target = { base: 'http://127.0.0.1:9', directory: '/', dataDir: '/', compose: [] };
  const stack = { ragflowUrl: 'http://127.0.0.1:9', ragflowApiKey: 'r' };
  const context = { evidence: {}, ragflow: { stack, seedIds: [] } };
  const call = () =>
    lane.sourceLane(lifecycle as UserImageLifecycle, run, target, undefined, context, (line) =>
      lines.push(line),
    );
  return { touched, lines, call };
}

it.each([undefined, '', '  '])('fails with the key %j before touching anything', async (key) => {
  vi.stubEnv('DMXAPI_KEY', key);
  const guarded = guardedLane('unused');

  await expect(guarded.call()).rejects.toThrow(REQUIRED);
  expect({ touched: guarded.touched, lines: guarded.lines }).toEqual({ touched: [], lines: [] });
});

it('rethrows a failure as a new error without a cause and without the key', async () => {
  vi.stubEnv('DMXAPI_KEY', KEY);
  const guarded = guardedLane(KEY);

  const failure = await guarded.call().then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toBe('touched with <redacted> <- <redacted>');
  expect(Object.hasOwn(failure as Error, 'cause')).toBe(false);
  expect(everythingPrinted(failure)).not.toContain(KEY);
  expect({ touched: guarded.touched, lines: guarded.lines }).toEqual({
    touched: ['repositoryRoot'],
    lines: [],
  });
});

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
