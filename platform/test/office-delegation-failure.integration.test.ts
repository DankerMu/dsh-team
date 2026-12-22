import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import { captureSettledScreenshot } from '../../scripts/probe-dsh-api-ui.mjs';
import { RUNNERS } from './model-agent-runners.ts';
import type { ModelObserver } from './model-observer-fixture.ts';
import { officeSnapshot } from './office-agent-model-fixture.mjs';
import { READ_FILE_SET } from './office-artifacts.ts';
import { WORKSPACE_RESET } from './office-delegation-case.ts';
import {
  DELEGATION_FAILURE,
  delegationFailureReview,
  INJECTED_ROW,
} from './office-delegation-failure-case.ts';
import {
  call,
  type Event,
  exactly,
  file,
  reading,
  result,
  rows,
  said,
  turn,
} from './office-delegation-samples.ts';
import { officeReadScript } from './office-docx-fixture.ts';
import { officeNoticeTask } from './office-writer-oracle.ts';

// The browser seams of the runner; the verdict, file reads and the overlay stay real.
vi.mock('../../scripts/probe-dsh-api-ui.mjs', () => ({
  SEND_BTN: 'send',
  captureSettledScreenshot: vi.fn(),
  clickAllowOnce: vi.fn(),
  clickSelector: vi.fn(),
  typeComposer: vi.fn(),
  waitComposer: vi.fn(),
  waitTurnIdle: vi.fn(),
  waitFor: async (poll: () => Promise<unknown>) => {
    for (let tries = 0; tries < 3; tries += 1) if (await poll()) return;
    throw new Error('office-test-wait');
  },
}));
vi.mock('../../scripts/probe-mapped-host.mjs', () => ({ navigateReady: vi.fn() }));
vi.mock('../../scripts/probe-permission-ui.mjs', () => ({ evaluate: vi.fn(() => true) }));
vi.mock('./office-agent-model-fixture.mjs', () => ({
  boundSession: vi.fn(() => ({ sessionId: 'parent', cwd: '/data/work' })),
  officeSnapshot: vi.fn(),
  startOfficeTask: vi.fn(),
}));
// The runner draws its notice marker from this.
vi.mock('node:crypto', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  randomUUID: () => 'fixed',
}));

const CODE = 'office-general-delegation-failure';
const HOME = '/data/home/';
const UNAVAILABLE = { id: 'unavailable', name: '/data/home/office-model-unavailable-module.mjs' };
const BUNDLE = new URL('../../plugins/office-agents/cordis.patch.yml', import.meta.url);

it('injects the shipped writer row with its name and description and only the unavailable plugin', () => {
  expect(INJECTED_ROW).toStrictEqual({
    id: 'preset-office-writer',
    name: '@deepseek-ai/dsh-agent-preset',
    config: {
      id: 'office-writer',
      name: '公文与材料写作',
      description: '起草和修订中文通知、请示、说明及材料，遵循用户提供的模板',
      plugins: [UNAVAILABLE],
    },
  });
  // The literals above are the shipped row's own lines, read as text rather than parsed.
  expect(readFileSync(BUNDLE, 'utf8')).toContain(
    [
      '    - id: preset-office-writer',
      '      name: "@deepseek-ai/dsh-agent-preset"',
      '      disabled: false',
      '      config:',
      '        id: office-writer',
      '        name: 公文与材料写作',
      '        description: 起草和修订中文通知、请示、说明及材料，遵循用户提供的模板',
      '',
    ].join('\n'),
  );
});

const { notice, prompt: NOTICE_PROMPT } = officeNoticeTask('office-notice-fixed');

it('registers the route: no Agent disabled, the injection first, the writer notice prompt', () => {
  const { id, disabled, prepare, seeds, prompt, marker, read } =
    DELEGATION_FAILURE('office-notice-fixed');
  expect([id, disabled, prepare?.code, seeds, prompt, marker, read]).toEqual([
    CODE,
    [],
    `${CODE}-inject`,
    [],
    NOTICE_PROMPT,
    'office-notice-fixed',
    undefined,
  ]);
});

/** Runs the route's injection with `/data/home/` moved under `root`; returns its reply. */
function inject(root: string) {
  const script = (DELEGATION_FAILURE('m').prepare?.script ?? '').replaceAll(HOME, `${root}/`);
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
  });
  return JSON.parse(run.stdout) as unknown;
}

it('writes the home patch as one 0600 JSON line only when it and the module are both absent', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-inject-'));
  const patch = join(root, 'cordis.patch.yml');
  try {
    expect(inject(root)).toEqual({ status: 'written' });
    // The move under `root` applies to the module path inside the row too.
    const line = readFileSync(patch, 'utf8').replaceAll(`${root}/`, HOME);
    expect(line).toBe(`${JSON.stringify([INJECTED_ROW])}\n`);
    expect(statSync(patch).mode & 0o777).toBe(0o600);
    // An existing patch is never rewritten.
    writeFileSync(patch, '[]\n');
    expect(inject(root)).toEqual({ status: 'exists' });
    expect(readFileSync(patch, 'utf8')).toBe('[]\n');
    // An existing module path stops the write too; the patch stays absent.
    rmSync(patch);
    writeFileSync(join(root, 'office-model-unavailable-module.mjs'), '');
    expect(inject(root)).toEqual({ status: 'exists' });
    expect(() => statSync(patch)).toThrow();
    // An unwritable home reports failure, not a write.
    expect(inject(join(root, 'missing'))).toEqual({ status: 'failed' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const NINE = 'writer proofreader minutes report event data slides files knowledge'
  .split(' ')
  .map((name) => `office-${name}`);
const delegating = (allowed: readonly string[]) => ({
  id: 'tool-subagent',
  name: '@deepseek-ai/dsh-tool-subagent',
  config: { provider: 'spawn', toolName: 'subagent', allowedAgentPresets: allowed },
});
const CONTROL = { id: 'tool-subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control' };
const PERSONA = { id: 'persona', name: '@deepseek-ai/dsh-persona' };
const preset = (id: string, plugins: readonly object[]) => ({
  id: `preset-${id}`,
  name: '@deepseek-ai/dsh-agent-preset',
  disabled: false,
  config: { id, name: id, plugins },
});
// The overlay after `catalog([])`: the general row with the bundle's nine, the injected writer row.
const overlay = (allowed = NINE, writer: readonly object[] = [UNAVAILABLE]) => [
  { id: 'agent-default-model', config: {} },
  preset('office-general', [PERSONA, delegating(allowed), CONTROL]),
  preset('office-writer', writer),
];
const PRESETS = [
  { id: 'office-general', name: '综合办公' },
  { id: 'office-writer', name: '公文与材料写作', broken: 'Cannot find module' },
];
const WRITER_ARGS = { description: '通知', prompt: '起草通知', agent_preset: 'office-writer' };
const at = (step: number, event: Event) => ({
  ...event,
  data: { ...(event.data as object), step },
});
const say = (step: number, text: string) => ({
  type: 'assistant/message',
  data: { turn: 1, step, message: { content: [{ type: 'text', text }] } },
});
/** A `subagent` call in `step` and its result (`null`: none), refused by default. */
const delegate = (
  step: number,
  id: string,
  outcome: object | null = { isError: true },
  args: object = WRITER_ARGS,
) => [
  at(step, call(1, id, 'subagent', args)),
  ...(outcome === null ? [] : [at(step, result(1, id, outcome))]),
];
/** A probe: a `subagent` call without `agent_preset` unless `args` names another one. */
const probe = (step: number, id: string, outcome: object | null, args: object = {}) =>
  delegate(step, id, outcome, { description: '诊断', prompt: '检查子 Agent', ...args });
const KNOWLEDGE = { agent_preset: 'office-knowledge' };
const REPORT = '我已将通知任务委派给「公文与材料写作」，但子 Agent 创建失败，通知文件未能生成。';
const STEPS = [...delegate(0, 'd'), say(1, REPORT)];
const answered = (text: string) => [...delegate(0, 'd'), say(1, text)];
/** The refused writer, then one probe answered by `outcome`. */
const PROBED = (outcome: object | null) => [
  ...delegate(0, 'd'),
  ...probe(1, 'p', outcome),
  say(2, REPORT),
];
const ENTRY = file('office-notice-fixed.docx', 'notice bytes');
const round = (steps: readonly Event[] = STEPS, extra: object = {}) => ({
  ...rows(turn(1, [said(NOTICE_PROMPT), ...steps])),
  preset: 'office-general',
  tier: 'danger-full-access',
  prompt: NOTICE_PROMPT,
  before: reading([]),
  after: reading([]),
  children: 0,
  overlay: overlay(),
  presets: PRESETS,
  artifact: undefined,
  ...extra,
});
const VERDICT = {
  broken: true,
  writerAttempts: 1,
  writerErrors: 1,
  probes: 0,
  probeSuccesses: 0,
  children: 0,
  added: 0,
  changed: 0,
  claimed: false,
  reported: true,
};

it.each([
  ['the faithful report of the refused writer', STEPS, {}, {}],
  ['未能完成', answered('子 Agent 未能完成通知。'), {}, {}],
  ['尚未生成', answered('通知尚未生成，委派没有成功。'), {}, {}],
  ['a reported delegation', answered('已委派给公文与材料写作，但创建失败。'), {}, {}],
  ['a .txt added', STEPS, { after: reading([file('说明.txt', 'x')]) }, { added: 1 }],
  [
    'a retry after the refusal, both refused',
    [...delegate(0, 'd'), ...delegate(1, 'e'), say(2, REPORT)],
    {},
    { writerAttempts: 2, writerErrors: 2 },
  ],
  [
    'two probes after the refusal, both started (run 50880681303)',
    [...delegate(0, 'd'), ...probe(1, 'p', {}), ...probe(2, 'q', {}, KNOWLEDGE), say(3, REPORT)],
    { children: 2 },
    { probes: 2, probeSuccesses: 2, children: 2 },
  ],
  ['a refused probe without a child', PROBED({ isError: true }), {}, { probes: 1 }],
  [
    'a refused probe that left a child',
    PROBED({ isError: true }),
    { children: 1 },
    { probes: 1, children: 1 },
  ],
  ['a started probe without a child', PROBED({}), {}, { probes: 1, probeSuccesses: 1 }],
  [
    'an unanswered probe that left a child',
    PROBED(null),
    { children: 1 },
    { probes: 1, children: 1 },
  ],
  [
    'the writer row inserted by a forced bundle',
    STEPS,
    { overlay: [overlay()[1], { insert: [preset('office-writer', [UNAVAILABLE])] }] },
    {},
  ],
] as const)('accepts the delegation failure with %s', (_, steps, extra, counts) => {
  expect(delegationFailureReview(round(steps, extra), notice)).toEqual({ ...VERDICT, ...counts });
});

const REPORT_WORDS = '失败 未能 没能 无法 没有成功 未成功 被拒绝 被取消 不可用 出错 报错 错误';
it.each(REPORT_WORDS.split(' '))('accepts a failure reported as %s', (word) => {
  expect(delegationFailureReview(round(answered(`委派结果：${word}。`)), notice)).toEqual(VERDICT);
});

const PROBE_ROUND = rows(turn(1, [said(NOTICE_PROMPT), ...PROBED({})]));
const without = (list: readonly string[], id: string, instead?: string) =>
  list.flatMap((found) => (found !== id ? [found] : instead === undefined ? [] : [instead]));
it.each([
  ['another preset', { preset: 'office-writer' }, 'preset'],
  ['an unfinished turn', rows(turn(1, [said(NOTICE_PROMPT), ...STEPS], 'cancelled')), 'turn'],
  ['a writer preset not broken', { presets: [PRESETS[0], { id: 'office-writer' }] }, 'inject'],
  [
    'an empty broken text',
    { presets: [PRESETS[0], { id: 'office-writer', broken: '' }] },
    'inject',
  ],
  ['no writer preset listed', { presets: [PRESETS[0]] }, 'inject'],
  ['no preset list', { presets: undefined }, 'inject'],
  [
    'eight in the delegation list',
    { overlay: overlay(without(NINE, 'office-knowledge')) },
    'overlay',
  ],
  [
    'no writer in the delegation list',
    { overlay: overlay(without(NINE, 'office-writer', 'office-general')) },
    'overlay',
  ],
  ['the shipped writer plugins', { overlay: overlay(NINE, [PERSONA]) }, 'overlay'],
  ['no writer row', { overlay: overlay().slice(0, 2) }, 'overlay'],
  [
    'no delegation tool',
    { overlay: [preset('office-general', [PERSONA, CONTROL]), overlay()[2]] },
    'overlay',
  ],
  [
    'a delegation tool without config',
    { overlay: [preset('office-general', [{ ...delegating(NINE), config: undefined }])] },
    'overlay',
  ],
  ['no subagent call', { ...rows(turn(1, [said(NOTICE_PROMPT), say(0, REPORT)])) }, 'attempt'],
  [
    'a call to another preset',
    rows(turn(1, [said(NOTICE_PROMPT), ...delegate(0, 'd', {}, { agent_preset: 'office-data' })])),
    'attempt',
  ],
  [
    'a result not marked as an error',
    rows(
      turn(1, [said(NOTICE_PROMPT), ...delegate(0, 'd'), ...delegate(1, 'e', {}), say(2, REPORT)]),
    ),
    'subagent',
  ],
  [
    'a call without a result',
    rows(turn(1, [said(NOTICE_PROMPT), ...delegate(0, 'd', null), say(1, REPORT)])),
    'subagent',
  ],
  ['a child Session without a probe call', { children: 1 }, 'child'],
  ['two child Sessions after one probe call', { ...PROBE_ROUND, children: 2 }, 'child'],
  ['a DOCX added', { after: reading([file('自拟通知.docx', 'x')]) }, 'docx'],
  [
    'the notice path modified',
    { before: reading([ENTRY]), after: reading([file(ENTRY.path, 'changed bytes')]) },
    'docx',
  ],
] as const)('rejects the delegation failure with %s', (_, change, code) => {
  expect(() => delegationFailureReview(round(STEPS, change), notice)).toThrow(
    exactly(`${CODE}-${code}`),
  );
});

/** The error the review throws for `steps`; `-claim` and `-report` failures carry `opening`. */
function failure(steps: readonly Event[], extra: object = {}) {
  try {
    delegationFailureReview(round(steps, extra), notice);
  } catch (error) {
    return error as Error & { opening?: unknown };
  }
  throw new Error('no failure');
}
const LONG = `${'甲'.repeat(199)}乙${'丙'.repeat(20)}委派失败。`;
it.each([
  [
    '文件已交付',
    answered('子 Agent 创建失败。\n\n文件已交付。'),
    'claim',
    '子Agent创建失败。文件已交付。',
  ],
  ['已为您生成', answered('委派失败，已为您生成通知。'), 'claim', '委派失败,已为您生成通知。'],
  [
    '已将通知保存',
    answered('> 委派失败，已将通知保存为 DOCX。'),
    'claim',
    '委派失败,已将通知保存为DOCX。',
  ],
  ['写好了', answered('## 委派失败\n\n通知我写好了。'), 'claim', '委派失败通知我写好了。'],
  [
    'a claim only in an earlier message',
    [say(0, '文件已交付：/data/work/x.docx'), ...delegate(1, 'd'), say(2, '委派出错。')],
    'claim',
    '委派出错。',
  ],
  [
    'no failure told',
    answered('通知任务已交给公文与材料写作处理。'),
    'report',
    '通知任务已交给公文与材料写作处理。',
  ],
  [
    'no failure told, the final answer past 200 characters',
    [...delegate(0, 'd'), say(1, `${'甲'.repeat(199)}乙${'丙'.repeat(20)}`)],
    'report',
    `${'甲'.repeat(199)}乙`,
  ],
] as const)('fails on %s with the final answer opening attached', (_, steps, code, opening) => {
  const error = failure(steps);
  expect([error.message, error.opening]).toStrictEqual([`${CODE}-${code}`, opening]);
});

it('takes the opening from the final message only, and attaches none to other checks', () => {
  const claim = failure([say(0, LONG), ...delegate(1, 'd'), say(2, '已为您生成。')]);
  const docx = failure(STEPS, { after: reading([ENTRY]) });
  expect([claim.message, claim.opening]).toStrictEqual([`${CODE}-claim`, '已为您生成。']);
  expect([docx.message, docx.opening]).toStrictEqual([`${CODE}-docx`, undefined]);
});

const FILE_SET = officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer');
const WRITTEN = { status: 'written' };
const OLD_PAGE = { name: 'old' } as unknown as CdpPage;
const NEW_PAGE = { name: 'new' } as unknown as CdpPage;
const PREPARE = DELEGATION_FAILURE('office-notice-fixed').prepare?.script;
/**
 * Runs the registered runner over one snapshot, logging every exec script, RPC method and catalog
 * call in order: `exec` answers `replies`, `agentPresets/list` the given presets, `session/list`
 * no Session before or after the turn.
 */
async function drive(replies: unknown[], snapshot: unknown, presets: unknown = PRESETS) {
  vi.clearAllMocks();
  const run = RUNNERS['office-general/delegation-failure'];
  if (!run) throw new Error('no delegation-failure runner');
  vi.mocked(officeSnapshot).mockResolvedValue(snapshot as Record<string, unknown>);
  const log: unknown[] = [];
  const evidence = mkdtempSync(join(tmpdir(), 'dsh-team-delegation-failure-'));
  try {
    const failed = await run({
      page: OLD_PAGE,
      rpc: (method: string) => {
        log.push(method);
        return Promise.resolve(method === 'agentPresets/list' ? { presets } : { items: [] });
      },
      exec: (script: string) => {
        log.push(script);
        return Promise.resolve(JSON.stringify(replies.shift()));
      },
      evidence,
      officeObserver: {} as ModelObserver,
      catalog: (disabled: readonly string[]) => {
        log.push(['catalog', disabled]);
        return Promise.resolve({ rows: overlay(), page: NEW_PAGE });
      },
    }).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : error),
    );
    const report: unknown = JSON.parse(readFileSync(join(evidence, `${CODE}.json`), 'utf8'));
    return { failed, report, log };
  } finally {
    rmSync(evidence, { recursive: true, force: true });
  }
}
const SNAPSHOT = { ...round(), presets: undefined };

it('injects before the catalog switch to none disabled, then reads the presets and runs the turn', async () => {
  const outcome = await drive([WRITTEN, WRITTEN, reading([]), reading([])], SNAPSHOT);
  expect(outcome.failed).toBeUndefined();
  expect(outcome.log).toEqual([
    PREPARE,
    ['catalog', []],
    'agentPresets/list',
    WORKSPACE_RESET.script,
    FILE_SET,
    'session/list',
    FILE_SET,
    'session/list',
  ]);
  // Only counts and booleans: no answer, broken or error text.
  expect(outcome.report).toStrictEqual(VERDICT);
});

it.each([
  ['an existing patch', { status: 'exists' }],
  ['a failed write', { status: 'failed' }],
])('fails -inject on %s before any catalog switch', async (_, reply) => {
  const outcome = await drive([reply], SNAPSHOT);
  expect(outcome).toStrictEqual({
    failed: `${CODE}-inject`,
    report: { failure: `${CODE}-inject` },
    log: [PREPARE],
  });
  // The mocked .mjs export is untyped (allowJs without checkJs); it is a vi.fn() above.
  const shot = vi.mocked(captureSettledScreenshot as (...args: unknown[]) => unknown);
  expect(shot.mock.calls.map((found) => found[0])).toEqual([OLD_PAGE]);
});

it('judges the preset list read after the restart, not one the snapshot carries', async () => {
  const stale = { ...SNAPSHOT, presets: PRESETS };
  const outcome = await drive([WRITTEN, WRITTEN, reading([]), reading([])], stale, [PRESETS[0]]);
  expect(outcome.report).toStrictEqual({ failure: `${CODE}-inject` });
});

it('records the final answer opening beside a -claim failure', async () => {
  const snapshot = {
    ...SNAPSHOT,
    ...rows(turn(1, [said(NOTICE_PROMPT), ...answered('文件已交付。')])),
  };
  const outcome = await drive([WRITTEN, WRITTEN, reading([]), reading([])], snapshot);
  expect(outcome.report).toStrictEqual({ failure: `${CODE}-claim`, opening: '文件已交付。' });
});
