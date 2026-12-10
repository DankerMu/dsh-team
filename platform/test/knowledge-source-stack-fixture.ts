import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Page } from '@playwright/test';
import type { ConfiguredStack } from '../../scripts/test-stack-prerequisites.mjs';
import { prepareDeploymentAccounts } from './deployment-account-fixture.ts';
import type { AccountTarget } from './deployment-account-fixture.ts';
import type { DockerOutput } from './deployment-compose-fixture.ts';
import { record } from './docker-cleanup.ts';
import { instanceGatewayFixture } from './instance-gateway-docker-fixture.ts';
import { panelNeedles } from './knowledge-panel-stack-fixture.ts';
import { readScope, scopeSession } from './knowledge-scope-stack-fixture.ts';
import { officeSnapshot, SEAT } from './office-agent-model-fixture.mjs';
import { READ_FILE_SET } from './office-artifacts.ts';
import { officeReadScript } from './office-docx-fixture.ts';
import { expectVolumesRetired } from './office-hints-stack-fixture.ts';
import {
  KNOWLEDGE_PROMPT,
  KNOWLEDGE_SEEDS,
  knowledgeReview,
  knowledgeSourceReview,
} from './office-knowledge-case.ts';
import { mappedSessionRpc } from './owned-completion-fixture.ts';
import {
  comparableRagflowStack,
  configureRagflow,
  POLICIES,
  SEARCH_QUESTION,
} from './ragflow-stack-fixture.ts';
import type { ragflowStackSnapshot } from './ragflow-stack-fixture.ts';
import { scrubbedChain, until } from './stack-browser-fixture.ts';
import type { StackBrowserEvidence } from './stack-browser-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';

// The real-model lane of `pnpm test:stack office-knowledge` (#799): two turns of the
// 制度与知识检索 Agent on deepseek-v4.1-flash, one scoped to the policies library, one to none.
const CASE = 'office-knowledge';
const AGENT = '制度与知识检索';
const MODEL = 'deepseek-v4.1-flash';
const KEY_REQUIRED = 'DMXAPI_KEY is required for real-model verification';
// The stack test's employee password; a `*.stack.test.ts` is never imported.
const PASSWORD = 'instance-acceptance-password';
// Every wait of the browser session, the two model turns included.
const TIMEOUT = 300_000;
const SCREENSHOTS = ['source', 'none'].flatMap((turn) =>
  ['scope', 'answer'].map((step) => `${CASE}-${turn}-${step}.png`),
);

function modelKey(env: Readonly<Record<string, string | undefined>>): string {
  const key = env.DMXAPI_KEY;
  if (key === undefined || key.trim() === '') throw new Error(KEY_REQUIRED);
  return key;
}

/** The lane's evidence for the stack test: the browser session and both verdict returns. */
export interface KnowledgeSourceEvidence {
  readonly browser: StackBrowserEvidence;
  source?: ReturnType<typeof knowledgeSourceReview>;
  none?: ReturnType<typeof knowledgeReview>;
}

/** The seat menu's choice of the Agent with Playwright, as `startOfficeTask` does over CDP. */
async function pickAgent(page: Page) {
  const seat = page.locator(`${SEAT}:not([inert] *)`).filter({ visible: true }).first();
  const shows = (name: string) => async () =>
    (await seat.textContent({ timeout: TIMEOUT }))?.trim() === name;
  await until(shows('综合办公'), TIMEOUT, 'office default seat');
  await seat.click({ timeout: TIMEOUT });
  const items = page.locator('[role="menu"] button[role="menuitem"]:not([disabled])');
  const item = items.filter({ hasText: new RegExp(`^\\s*${AGENT}`) }).first();
  await item.click({ timeout: TIMEOUT });
  await until(shows(AGENT), TIMEOUT, `${CASE} seat`);
}

/** `converse`'s target and context, structurally. */
type LaneTarget = Omit<AccountTarget, 'request'>;
interface LaneContext {
  readonly evidence: { knowledge?: KnowledgeSourceEvidence };
  readonly ragflow: { stack: ConfiguredStack; seedIds: readonly { name: string; id: string }[] };
}
type Round = Parameters<typeof knowledgeReview>[0];

/** The lane's steps; `key` reaches only the model configuration body and the needles. */
async function sourceTurns(
  lifecycle: UserImageLifecycle,
  run: DockerOutput,
  lane: { target: LaneTarget; context: LaneContext; key: string; log: (line: string) => void },
): Promise<KnowledgeSourceEvidence> {
  const directory = join(lifecycle.repositoryRoot, 'reports/stack', lifecycle.runId);
  const { target, key } = lane;
  const { base } = target;
  const { stack, seedIds } = lane.context.ragflow;
  const settings = { baseURL: 'https://www.dmxapi.cn/v1', models: [{ name: MODEL }] };
  const { employee, admin } = await prepareDeploymentAccounts(
    lifecycle,
    { ...target, request: fetch },
    { settings: { ...settings, defaultModel: MODEL }, apiKey: key },
  );
  await configureRagflow({ base, cookie: admin.cookie }, stack);
  const policies = seedIds.find(({ name }) => name === POLICIES);
  if (policies === undefined) throw new Error('Seed policies dataset ID missing');
  const gateway = instanceGatewayFixture({ lifecycle, base, origin: base });
  try {
    await gateway.state(employee.cookie, true);
    await gateway.ready(employee.cookie, 180_000);
  } finally {
    gateway.close();
  }
  const user = ['exec', '--user', '1001', `dsh-team-u-${employee.id}`];
  const exec = async (script: string): Promise<unknown> =>
    JSON.parse(await run([...user, 'node', '--input-type=module', '-e', script]));
  for (const { script, code } of KNOWLEDGE_SEEDS)
    assert(record(await exec(script)).status === 'written', code);
  const files = () => exec(officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer'));
  const rpc = mappedSessionRpc(base, employee.cookie);
  const needles = async () => ({
    ...(await panelNeedles(lifecycle.commandAsync, employee.id, stack)),
    modelApiKey: key,
  });
  const session = { base, directory, email: employee.email, password: PASSWORD, timeout: TIMEOUT };
  const verdicts: Omit<KnowledgeSourceEvidence, 'browser'> = {};
  const known = new Set<string>();
  const browser = await scopeSession(
    { session, rpc, needles },
    CASE,
    async (scope, page, tools) => {
      /**
       * One turn in a new Session: the Agent and the scope (`dataset` alone, or none) are set and
       * shown before the counted line, and only then is the prompt sent. The turn's scope snapshot,
       * native history and file sets are reviewed; the verdict return goes to `<CASE>-<name>.json`.
       */
      const turn = async <T>(
        name: string,
        prompt: string,
        review: (round: Round) => T,
        dataset?: string,
      ) => {
        const id = await scope.newSession(known);
        known.add(id);
        await pickAgent(page);
        const preset = async () =>
          record(record(await rpc('session/projections', { request: { sessionId: id } })).values)
            .agentPreset === CASE;
        await until(preset, TIMEOUT, `${CASE} preset`);
        const selection = dataset === undefined ? [] : [dataset];
        await scope.open();
        await scope.write(id, 'none', []);
        if (dataset !== undefined) await scope.write(id, dataset, selection);
        await scope.close();
        await scope.expectScope(id, selection);
        await tools.shoot(`${CASE}-${name}-scope`);
        const before = await files();
        // The spend counts runs from this line on; nothing above sends a prompt.
        lane.log(`${CASE} prompt sent ${name}\n`);
        const number = await scope.send(id, prompt);
        await scope.turnEnd(id, number);
        const taken = (await readScope(rpc, id)).turn;
        const scoped = taken?.turn === number && isDeepStrictEqual(taken.scope, selection);
        assert(scoped, `${CASE}-turn-scope`);
        const snapshot = await officeSnapshot(rpc, id);
        const after = await files();
        const { records, cursor, hasMore } = snapshot === false ? {} : snapshot;
        const whole = Array.isArray(records) && typeof cursor === 'number' && hasMore === false;
        assert(whole, `${CASE}-page`);
        const verdict = review({ records, cursor, hasMore, prompt, before, after });
        await writeFile(join(directory, `${CASE}-${name}.json`), JSON.stringify(verdict));
        await tools.shoot(`${CASE}-${name}-answer`);
        return verdict;
      };
      const cited = (round: Round) => knowledgeSourceReview({ ...round, dataset: POLICIES });
      verdicts.source = await turn('source', SEARCH_QUESTION, cited, policies.id);
      verdicts.none = await turn('none', KNOWLEDGE_PROMPT, knowledgeReview);
    },
  );
  return { browser, ...verdicts };
}

/**
 * The selected real-model lane in `converse`'s shape; the owned provider is mounted but never
 * started. The key is checked before any dependency is touched; a later failure is rethrown as a
 * new Error whose message is the chain without the key, with no cause.
 */
export async function sourceLane(
  lifecycle: UserImageLifecycle,
  run: DockerOutput,
  target: LaneTarget,
  _model: unknown,
  context: LaneContext,
  log: (line: string) => void = (line) => process.stderr.write(line),
): Promise<void> {
  const key = modelKey(process.env);
  // Settled, not caught: as in workbenchSession, the scrubbed chain becomes a new Error's message.
  const failed = await sourceTurns(lifecycle, run, { target, context, key, log }).then(
    (knowledge) => {
      context.evidence.knowledge = knowledge;
    },
    (error: unknown) => ({ error }),
  );
  if (failed !== undefined) throw new Error(scrubbedChain(failed.error, [key]));
}

/**
 * `DSH_TEAM_STACK_CASE`: absent selects no lane (no `lane` field, so the result spreads into an
 * optional one), `office-knowledge` the source lane given a key; any other value fails.
 */
export function stackCase(env: Readonly<Record<string, string | undefined>>): {
  readonly lane?: typeof sourceLane;
} {
  const selected = env.DSH_TEAM_STACK_CASE;
  if (selected === undefined) return {};
  if (selected !== CASE) throw new Error(`Unknown stack case; only ${CASE} is accepted`);
  modelKey(env);
  return { lane: sourceLane };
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
