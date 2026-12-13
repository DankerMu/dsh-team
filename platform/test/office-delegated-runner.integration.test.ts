import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import { typeComposer } from '../../scripts/probe-dsh-api-ui.mjs';
import { RUNNERS } from './model-agent-runners.ts';
import type { ModelObserver } from './model-observer-fixture.ts';
import { officeSnapshot, startOfficeTask } from './office-agent-model-fixture.mjs';
import { READ_FILE_SET } from './office-artifacts.ts';
import { GENERAL_TURN, generalReview, WORKSPACE_RESET } from './office-delegation-case.ts';
import {
  answer,
  ARGS,
  call,
  CHILD_PROMPT,
  childOf,
  CONFIRMED_ROUND,
  FILES_CHILD_PROMPT,
  filesChild,
  filesParent,
  generalHistory,
  generalRound,
  LIST,
  MINUTES,
  MINUTES_READ,
  MINUTES_ROUND,
  ORGANIZED,
  parentEvents,
  parentOf,
  reading,
  RECEIPT,
  RECORD,
  RELAY,
  RELAYED,
  result,
  ROW,
  said,
  SEEDED,
  turn,
} from './office-delegation-samples.ts';
import { officeDocxReadScript, officeReadScript } from './office-docx-fixture.ts';
import {
  FILES_CONFIRM,
  FILES_PROMPT,
  FILES_SEEDS,
  filesConfirmed,
  filesPlan,
} from './office-files-case.ts';
import { MINUTES_PROMPT, MINUTES_TURN, minutesReview } from './office-minutes-case.ts';

// The browser and native-history seams of the model fixtures; file reads and verdicts stay real.
vi.mock('../../scripts/probe-dsh-api-ui.mjs', () => ({
  SEND_BTN: 'send',
  captureSettledScreenshot: vi.fn(),
  clickAllowOnce: vi.fn(),
  clickSelector: vi.fn(),
  typeComposer: vi.fn(),
  waitTurnIdle: vi.fn(),
  waitFor: async (poll: () => Promise<unknown>) => {
    for (let tries = 0; tries < 3; tries += 1) if (await poll()) return;
    throw new Error('office-test-wait');
  },
}));
vi.mock('./office-agent-model-fixture.mjs', () => ({
  boundSession: vi.fn(() => ({ sessionId: 'parent', cwd: '/data/work' })),
  officeSnapshot: vi.fn(),
  startOfficeTask: vi.fn(),
}));

const FILE_SET = officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer');
const WRITTEN = { status: 'written' };
// The mocked .mjs exports are untyped (allowJs without checkJs); each is a vi.fn() above.
const secondArguments = (mock: unknown) =>
  vi.mocked(mock as (...args: unknown[]) => unknown).mock.calls.map((found) => found[1]);

interface Snapshots {
  parent: unknown[];
  child: unknown[];
  children?: object[];
}

/**
 * Runs the registered `name` runner: `exec` answers the shell reads in order; each parent or child
 * snapshot read takes the next of its list, the last one repeating; `session/list` lists `children`.
 */
async function drive(name: string, replies: unknown[], snapshots: Snapshots) {
  vi.clearAllMocks();
  const run = RUNNERS[name];
  if (!run) throw new Error(`${name} has no runner`);
  const reads = { parent: 0, child: 0 };
  vi.mocked(officeSnapshot).mockImplementation((_rpc, id) => {
    const key = id === 'parent' ? 'parent' : 'child';
    const list = snapshots[key];
    const at = Math.min(reads[key], list.length - 1);
    reads[key] += 1;
    return Promise.resolve(list[at] as Record<string, unknown>);
  });
  const scripts: string[] = [];
  const evidence = mkdtempSync(join(tmpdir(), 'dsh-team-delegation-'));
  try {
    const failure = await run({
      // The browser seam is mocked, so no CDP method is ever called on this page.
      page: {} as CdpPage,
      rpc: () => Promise.resolve({ items: snapshots.children ?? [ROW] }),
      exec: (script: string) => {
        scripts.push(script);
        return Promise.resolve(JSON.stringify(replies.shift()));
      },
      evidence,
      // The delegated runner never reads the office observer or the catalog.
      officeObserver: {} as ModelObserver,
      catalog: () => Promise.reject(new Error('office-test-catalog')),
    }).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : error),
    );
    // A delegated case writes <id>-delegated.json; a manual one writes <id>.json.
    const id = name.endsWith('/delegated') ? name.replace('/', '-') : name.replace(/\/.*/u, '');
    const report: unknown = JSON.parse(readFileSync(join(evidence, `${id}.json`), 'utf8'));
    return { failure, report, scripts };
  } finally {
    rmSync(evidence, { recursive: true, force: true });
  }
}

const MINUTES_READS = [reading([RECORD]), reading([RECORD, MINUTES]), MINUTES_READ];
const MINUTES_SCRIPTS = [WORKSPACE_RESET.script, MINUTES_TURN.seeds[0]?.script, FILE_SET, FILE_SET];
const MINUTES_REPORT = {
  delegation: { childId: 'child', prompt: CHILD_PROMPT },
  review: minutesReview({ ...childOf(), ...MINUTES_ROUND, prompt: CHILD_PROMPT }),
};
// The parent's first turn while it still runs: the prompt, no call yet, no end.
const RUNNING = parentOf([
  { type: 'session/create', data: {} },
  { type: 'turn/start', data: { turn: 1 } },
  said(MINUTES_PROMPT),
]);

it.each([
  ['settled at the first read', [parentOf()]],
  ['still running its first turn, then delegated and settled', [RUNNING, parentOf()]],
])(
  'drives a delegated minutes task %s: reset, seed, two file sets, one artifact read, both verdicts',
  async (_name, parent) => {
    const replies = [WRITTEN, WRITTEN, ...MINUTES_READS];

    const { failure, report, scripts } = await drive('office-minutes/delegated', replies, {
      parent,
      child: [childOf()],
    });

    expect(failure).toBeUndefined();
    expect(scripts).toEqual([...MINUTES_SCRIPTS, officeDocxReadScript(RECEIPT.path)]);
    expect(secondArguments(typeComposer)).toEqual([MINUTES_PROMPT]);
    expect(vi.mocked(startOfficeTask).mock.calls.map(([, id, title]) => [id, title])).toEqual([
      ['office-general', '综合办公'],
    ]);
    expect(replies).toEqual([]);
    expect(report).toEqual(MINUTES_REPORT);
  },
);

const FILES_REPLIES = () => [WRITTEN, ...FILES_SEEDS.map(() => WRITTEN), reading(SEEDED)];
const [PLANNED, CONFIRMED] = [filesParent(), filesParent(RELAY)];
// Its second turn ended, but not as the completed turn the relay starts.
const STOPPED = filesChild(true, { end: 'cancelled' });
it.each([
  [
    'each round settled at its first read',
    [PLANNED, CONFIRMED],
    [filesChild(false), filesChild(true)],
  ],
  [
    'the second settlement only at a later read',
    [PLANNED, filesParent(RELAY, { settles: false }), CONFIRMED],
    [filesChild(false), STOPPED, filesChild(true)],
  ],
  [
    "the child's second turn only at a later read",
    [PLANNED, CONFIRMED, CONFIRMED],
    [filesChild(false), filesChild(false), filesChild(true)],
  ],
])(
  'drives the files delegation in two rounds, %s, relaying the confirmation to the same child',
  async (_name, parent, child) => {
    const replies = [...FILES_REPLIES(), reading(SEEDED), reading(ORGANIZED)];

    const { failure, report, scripts } = await drive('office-files/delegated', replies, {
      parent,
      child,
    });

    expect(failure).toBeUndefined();
    expect(scripts).toEqual([
      WORKSPACE_RESET.script,
      ...FILES_SEEDS.map(({ script }) => script),
      FILE_SET,
      FILE_SET,
      FILE_SET,
    ]);
    expect(secondArguments(typeComposer)).toEqual([FILES_PROMPT, FILES_CONFIRM]);
    const plan = { ...filesChild(false), before: reading(SEEDED), after: reading(SEEDED) };
    expect(report).toEqual({
      delegation: { childId: 'child', prompt: FILES_CHILD_PROMPT },
      review: filesPlan(plan, { tier: 'danger-full-access', prompts: [FILES_CHILD_PROMPT] }),
      confirmed: filesConfirmed(CONFIRMED_ROUND, {
        ...RELAYED,
        sources: ['user', 'agent-message'],
      }),
    });
  },
);

const UNDELEGATED = parentOf([
  { type: 'session/create', data: {} },
  ...turn(1, [said(MINUTES_PROMPT), answer(1, '已整理。')]),
]);
const REFUSED = parentOf(
  parentEvents({ outcome: { isError: true }, notice: [] }).filter(
    (event) =>
      event.type !== 'subagent/catalog' && Number((event.data as { turn?: number }).turn) !== 2,
  ),
);
const UNRELAYED = filesParent([answer(3, '好的。')], { settles: false });
const REJECTED_RELAY = filesParent([RELAY[0] ?? {}, result(3, 'relay', { isError: true })], {
  settles: false,
});
// DSH keeps call IDs not unique: a rejected call reusing the ID of an earlier successful one,
// answered in an earlier step of the same turn or in an earlier turn, is still rejected.
const REUSED_SUBAGENT = parentOf([
  { type: 'session/create', data: {} },
  ...turn(1, [
    said(MINUTES_PROMPT),
    call(1, 'c0', 'skill', { name: 'minutes-template' }),
    result(1, 'c0'),
    call(1, 'c0', 'subagent', ARGS),
    result(1, 'c0', { isError: true }),
  ]),
]);
const REUSED_RELAY = filesParent(
  [
    call(3, 'delegate', 'send_message', { agent_id: 'child', message: FILES_CONFIRM }),
    result(3, 'delegate', { isError: true }),
  ],
  { settles: false },
);
// A fresh list per row: `drive` consumes its replies.
const afterPlan = () => [...FILES_REPLIES(), reading(SEEDED)];
const PLANNING = [filesChild(false)];
it.each<[string, string, unknown[], Snapshots, string]>([
  [
    'a failed workspace reset',
    'office-minutes/delegated',
    [{ status: 'failed' }],
    { parent: [], child: [] },
    'office-workspace-reset',
  ],
  [
    'a parent turn that ends with no subagent call',
    'office-minutes/delegated',
    [WRITTEN, WRITTEN, reading([RECORD])],
    { parent: [UNDELEGATED], child: [false], children: [] },
    'office-delegation-call',
  ],
  [
    'a parent turn that ends with only a rejected subagent call',
    'office-minutes/delegated',
    [WRITTEN, WRITTEN, reading([RECORD])],
    { parent: [REFUSED], child: [false], children: [] },
    'office-delegation-call',
  ],
  [
    'a rejected subagent call reusing the ID of an earlier successful call',
    'office-minutes/delegated',
    [WRITTEN, WRITTEN, reading([RECORD])],
    { parent: [REUSED_SUBAGENT], child: [false], children: [] },
    'office-delegation-call',
  ],
  [
    'a confirmation turn that ends with no send_message',
    'office-files/delegated',
    afterPlan(),
    { parent: [PLANNED, UNRELAYED], child: PLANNING },
    'office-files-relay',
  ],
  [
    'a confirmation turn that ends with only a rejected send_message',
    'office-files/delegated',
    afterPlan(),
    { parent: [PLANNED, REJECTED_RELAY], child: PLANNING },
    'office-files-relay',
  ],
  [
    'a rejected send_message reusing the delegation call ID',
    'office-files/delegated',
    afterPlan(),
    { parent: [PLANNED, REUSED_RELAY], child: PLANNING },
    'office-files-relay',
  ],
  [
    'a cancelled confirmation turn',
    'office-files/delegated',
    afterPlan(),
    {
      parent: [PLANNED, filesParent(RELAY, { end: 'cancelled' })],
      child: [filesChild(false), filesChild(true)],
    },
    'office-parent-completion',
  ],
  [
    'two children of the parent',
    'office-minutes/delegated',
    [WRITTEN, WRITTEN, reading([RECORD])],
    { parent: [parentOf()], child: [childOf()], children: [ROW, { ...ROW, sessionId: 'sibling' }] },
    'office-child-ambiguous',
  ],
  [
    'two subagent calls',
    'office-minutes/delegated',
    [WRITTEN, WRITTEN, ...MINUTES_READS],
    {
      parent: [
        parentOf(parentEvents({ woken: [call(2, 'again', 'subagent', ARGS), result(2, 'again')] })),
      ],
      child: [childOf()],
    },
    'office-delegation-call',
  ],
])(
  'fails at once on %s, reporting exactly its code',
  async (_name, name, replies, snapshots, code) => {
    const { failure, report } = await drive(name, replies, snapshots);

    expect(failure).toBe(code);
    expect(report).toEqual({ failure: code });
    expect(replies).toEqual([]);
  },
);

it('drives office-general on its default seat: reset first, three seeds, its own verdict', async () => {
  const round = generalRound(`${LIST}\n`);
  const replies = [WRITTEN, WRITTEN, WRITTEN, WRITTEN, round.before, round.after, round.after];

  const { failure, report, scripts } = await drive('office-general/manual', replies, {
    parent: [generalHistory()],
    child: [],
  });

  expect(failure).toBeUndefined();
  expect(scripts).toEqual([
    ...GENERAL_TURN.seeds.map(({ script }) => script),
    FILE_SET,
    FILE_SET,
    FILE_SET,
  ]);
  expect(scripts[0]).toBe(WORKSPACE_RESET.script);
  expect(vi.mocked(startOfficeTask).mock.calls.map(([, id, title]) => [id, title])).toEqual([
    ['office-general', '综合办公'],
  ]);
  expect(report).toEqual(generalReview(round));
});
