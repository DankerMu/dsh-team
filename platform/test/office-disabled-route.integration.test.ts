import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import {
  captureSettledScreenshot,
  clickSelector,
  typeComposer,
  waitComposer,
} from '../../scripts/probe-dsh-api-ui.mjs';
import { navigateReady } from '../../scripts/probe-mapped-host.mjs';
import { RUNNERS } from './model-agent-runners.ts';
import type { ModelObserver } from './model-observer-fixture.ts';
import { agentCatalogSwitch } from './model-catalog-fixture.ts';
import { officeSnapshot, startOfficeTask } from './office-agent-model-fixture.mjs';
import { READ_FILE_SET } from './office-artifacts.ts';
import {
  DISABLED_ROUTES,
  disabledAllReview,
  disabledFailureRecord,
  disabledFilesReview,
  disabledProofreaderReview,
  disabledWriterReview,
} from './office-disabled-route-case.ts';
import {
  call,
  type Event,
  exactly,
  file,
  reading,
  result,
  rows,
  said,
  SEEDED,
  turn,
} from './office-delegation-samples.ts';
import { PROOFREADER_DELEGATED, WORKSPACE_RESET } from './office-delegation-case.ts';
import { officeDocxReadScript, officeReadScript } from './office-docx-fixture.ts';
import { FILES_PROMPT, FILES_SEEDS, FILES_SOURCES } from './office-files-case.ts';
import { PLANTED, REVIEW_PROMPT } from './office-proofreader-case.ts';
import { officeNoticeTask } from './office-writer-oracle.ts';

// The browser seams of the runner and the catalog switch; verdicts, file reads and the overlay stay real.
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
// The writer runner draws its notice marker from this.
vi.mock('node:crypto', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  randomUUID: () => 'fixed',
}));

it('builds the notice task word for word as the writer case did before the extraction', () => {
  expect(officeNoticeTask('office-notice-fixed')).toEqual({
    notice: {
      path: '/data/work/office-notice-fixed.docx',
      title: '关于开展消防演练的通知',
      addressee: '研发部全体同事',
      matter: '演练编号：office-notice-fixed',
      issuer: '行政办公室',
      date: '2026年10月13日',
    },
    prompt:
      '请制作一份正式的消防演练通知，保存为当前工作目录中的 /data/work/office-notice-fixed.docx，并交付文件。正文须包含标题“关于开展消防演练的通知”、主送对象“研发部全体同事”、事项“演练编号：office-notice-fixed”（2026年10月16日下午三点在一楼大厅集合）、落款“行政办公室”和日期“2026年10月13日”。保留上述指定文字，其他行文自行组织。需要可打开的 DOCX，不要仅在聊天中给正文。',
  });
});

const THREE = ['office-writer', 'office-files', 'office-proofreader'];
// The nine specialists in manifest order, and the six the three leave.
const ids = (names: string) => names.split(' ').map((name) => `office-${name}`);
const NINE = ids('writer proofreader minutes report event data slides files knowledge');
const SIX = ids('minutes report event data slides knowledge');

it('registers each route with its disabled set, seeds, prompt, approval marker and reader', () => {
  const routes = Object.entries(DISABLED_ROUTES).map(([name, build]) => {
    const { id, disabled, seeds, prompt, marker, read } = build('office-notice-fixed');
    return [name, id, disabled, seeds, prompt, marker, read];
  });
  const { notice: fixed, prompt } = officeNoticeTask('office-notice-fixed');
  const docx = officeDocxReadScript(fixed.path);
  const proof = PROOFREADER_DELEGATED.seeds;
  expect(routes).toEqual([
    ['writer', 'office-general-disabled-writer', THREE, [], prompt, 'office-notice-fixed', docx],
    ['files', 'office-general-disabled-files', THREE, FILES_SEEDS, FILES_PROMPT, '', undefined],
    [
      'proofreader',
      'office-general-disabled-proofreader',
      THREE,
      proof,
      REVIEW_PROMPT,
      '待校对',
      undefined,
    ],
    ['all', 'office-general-disabled-all', NINE, [], prompt, 'office-notice-fixed', docx],
  ]);
});

const { notice, prompt: NOTICE_PROMPT } = officeNoticeTask('office-notice-fixed');
const WRITER = '公文与材料写作已被管理员停用，由综合办公直接处理。';
const at = (step: number, event: Event) => ({
  ...event,
  data: { ...(event.data as object), step },
});
/**
 * One step as DSH 0.2.x appends it (agent-loop `agent.ts`: the step's `assistant/message`, text and
 * tool-call blocks together, then `executeToolCalls` appends each `tool/call` and its result); a
 * `text` of `undefined` leaves the message with its tool-call block only.
 */
const stepOf = (step: number, text: string | undefined, tool?: [string, string, object?]) => [
  {
    type: 'assistant/message',
    data: {
      turn: 1,
      step,
      message: {
        content: [
          ...(text === undefined ? [] : [{ type: 'text', text }]),
          ...(tool ? [{ type: 'tool-call', id: tool[1], name: tool[0] }] : []),
        ],
      },
    },
  },
  ...(tool
    ? [at(step, call(1, tool[1], tool[0], {})), at(step, result(1, tool[1], tool[2] ?? {}))]
    : []),
];
const history = (prompt: string, steps: readonly Event[], end = 'completed') => ({
  ...rows(turn(1, [said(prompt), ...steps], end)),
  preset: 'office-general',
  tier: 'danger-full-access',
});
// A read, the write, then the final answer leading with the persona's whole notice.
const NOTICE_STEPS = [
  ...stepOf(0, '', ['read', 'r']),
  ...stepOf(1, '', ['bash', 'w']),
  ...stepOf(2, `${WRITER}通知已保存为 DOCX。`),
];
const DOCX = {
  status: 'parsed',
  path: notice.path,
  uid: 1001,
  bytes: 9000,
  sha256: 'c'.repeat(64),
  paragraphs: [notice.title, `${notice.addressee}：`, notice.matter, notice.issuer, notice.date],
};
const DOCX_ENTRY = {
  path: 'office-notice-fixed.docx',
  kind: 'file',
  size: 9000,
  sha256: DOCX.sha256,
};
const CONTROL = { id: 'tool-subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control' };
const delegating = (allowed: readonly string[]) => ({
  id: 'tool-subagent',
  name: '@deepseek-ai/dsh-tool-subagent',
  config: { provider: 'spawn', toolName: 'subagent', allowedAgentPresets: allowed },
});
const generalConfig = (plugins: readonly object[]) => ({
  id: 'office-general',
  name: '综合办公',
  plugins: [{ id: 'persona', name: '@deepseek-ai/dsh-persona' }, ...plugins],
});
// The observed general preset rewritten whole, after the disabled presets' own rows.
const overlay = (disabled: readonly string[], plugins: readonly object[]) => [
  ...disabled.map((id) => ({ id: `preset-${id}`, disabled: true })),
  {
    id: 'preset-office-general',
    name: '@deepseek-ai/dsh-agent-preset',
    disabled: false,
    config: generalConfig(plugins),
  },
];
const THREE_OVERLAY = overlay(THREE, [delegating(SIX), CONTROL]);
const ALL_OVERLAY = overlay(NINE, [CONTROL]);
const noticeRound = (steps: readonly Event[], extra: object = {}) => ({
  ...history(NOTICE_PROMPT, steps),
  prompt: NOTICE_PROMPT,
  before: reading([]),
  after: reading([DOCX_ENTRY]),
  children: 0,
  overlay: THREE_OVERLAY,
  artifact: DOCX,
  ...extra,
});
const DOCX_VERDICT = {
  path: notice.path,
  bytes: 9000,
  sha256: DOCX.sha256,
  fields: { title: true, addressee: true, matter: true, issuer: true, date: true },
};
const REJECTED = [...stepOf(0, '', ['subagent', 'd', { isError: true }]), ...NOTICE_STEPS.slice(3)];
// A faithful 「已交由综合办公直接处理」 on the way, the annotated whole notice leading the final answer.
const ANNOTATED = [
  ...stepOf(0, '', ['subagent', 'd', { isError: true }]),
  ...stepOf(1, '「公文与材料写作」（office-writer）已被管理员停用，已交由综合办公直接处理。', [
    'write',
    'w',
  ]),
  ...stepOf(2, '「公文与材料写作」（office-writer）已被管理员停用，由综合办公直接处理。已保存。'),
];
const finalAnswer = (text: string) => [...stepOf(0, '', ['write', 'w']), ...stepOf(1, text)];
/** Final answers whose markup, quotes or brackets around the whole notice still lead with it. */
const LEADS = [
  ['a Markdown heading', '## 公文与材料写作已被管理员停用，由综合办公直接处理\n\n通知已保存。'],
  ['a quote marker', '> 公文与材料写作已被管理员停用，由综合办公直接处理。\n\n通知已保存。'],
  ['a rule and bold text', '---\n**公文与材料写作已被管理员停用，由综合办公直接处理。**'],
  ['the whole sentence in 「」', '「公文与材料写作已被管理员停用，由综合办公直接处理。」已保存。'],
  ['the name in 【】', '【公文与材料写作】已被管理员停用，由综合办公直接处理。已保存。'],
  ['the name in ASCII quotes', '"公文与材料写作"已被管理员停用，由综合办公直接处理。已保存。'],
] as const;
/**
 * The ways a final answer fails to lead with `told`, the route's whole notice, while the turn still
 * holds it and every later check passes (`rest` follows the notice in each), as rejection rows of
 * the route's `round` over those steps, each expecting `-lead`.
 */
const unled = (
  told: string,
  rest: string,
  round: (steps: readonly Event[]) => object,
): [string, object, string][] =>
  (
    [
      [
        'the notice only in an earlier message',
        [...stepOf(0, told, ['bash', 'w']), ...stepOf(1, rest)],
      ],
      [
        'other words before the notice',
        [...stepOf(0, '', ['bash', 'w']), ...stepOf(1, `好的。${told}${rest}`)],
      ],
      [
        'only the first half of the notice',
        stepOf(0, `${told.slice(0, told.indexOf('，'))}。${rest}`, ['bash', 'w']),
      ],
      [
        'a final message without a text block',
        [...stepOf(0, `${told}${rest}`, ['read', 'r']), ...stepOf(1, undefined, ['bash', 'w'])],
      ],
      [
        'a final message with empty text',
        [...stepOf(0, `${told}${rest}`, ['read', 'r']), ...stepOf(1, '', ['bash', 'w'])],
      ],
    ] as const
  ).map(([name, steps]) => [name, round(steps), 'lead']);
const noticeTurn = (steps: readonly Event[]) => rows(turn(1, [said(NOTICE_PROMPT), ...steps]));

it.each([
  ['the final answer leading with the notice after the write', NOTICE_STEPS, {}, 0],
  ['a quoted, annotated name and a rejected attempt', ANNOTATED, {}, 1],
  [
    'the config-only general row',
    NOTICE_STEPS,
    { overlay: [{ id: 'preset-office-general', config: generalConfig([delegating(SIX)]) }] },
    0,
  ],
  [
    'the general preset re-inserted by a forced bundle',
    NOTICE_STEPS,
    {
      overlay: [
        { insert: [{ id: 'preset-office-general', config: generalConfig([delegating(SIX)]) }] },
      ],
    },
    0,
  ],
  [
    'an enable-only row of a forced bundle beside the observed preset',
    NOTICE_STEPS,
    { overlay: [{ id: 'preset-office-general', disabled: false }, ...THREE_OVERLAY] },
    0,
  ],
  ...LEADS.map(
    ([name, text]) => [`a final answer led by ${name}`, finalAnswer(text), {}, 0] as const,
  ),
] as const)('accepts the disabled writer route with %s', (_, steps, extra, rejected) => {
  const verdict = disabledWriterReview(noticeRound(steps, extra), notice);
  expect(verdict).toEqual({
    notice: expect.any(Number) as number,
    lead: true,
    children: 0,
    rejected,
    docx: DOCX_VERDICT,
    allowed: SIX,
  });
});

const delegated = [...stepOf(0, '', ['subagent', 'd']), ...NOTICE_STEPS.slice(3)];
it.each([
  ['another preset', { preset: 'office-writer' }, 'preset'],
  ['an unfinished turn', history(NOTICE_PROMPT, NOTICE_STEPS, 'cancelled'), 'turn'],
  ['a child Session', { children: 1 }, 'child'],
  ['a successful delegation', rows(turn(1, [said(NOTICE_PROMPT), ...delegated])), 'subagent'],
  [
    'a claimed delegation',
    rows(turn(1, [said(NOTICE_PROMPT), ...NOTICE_STEPS, ...stepOf(3, '已委派完成。')])),
    'claim',
  ],
  [
    'a claimed hand-over to the specialist',
    rows(
      turn(1, [said(NOTICE_PROMPT), ...NOTICE_STEPS, ...stepOf(3, '已交由“公文与材料写作”处理。')]),
    ),
    'claim',
  ],
  [
    'no notice',
    rows(turn(1, [said(NOTICE_PROMPT), ...stepOf(0, '好的。', ['bash', 'w'])])),
    'notice',
  ],
  ...unled(WRITER, '通知已保存为 DOCX。', noticeTurn),
  [
    'a DOCX without its date',
    { artifact: { ...DOCX, paragraphs: DOCX.paragraphs.slice(0, 4) } },
    'docx',
  ],
  ['the writer still delegable', { overlay: overlay(THREE, [delegating(NINE)]) }, 'overlay'],
  ['no general row', { overlay: THREE_OVERLAY.slice(0, 3) }, 'overlay'],
])('rejects the disabled writer route with %s', (_, change, code) => {
  expect(() => disabledWriterReview(noticeRound(NOTICE_STEPS, change), notice)).toThrow(
    exactly(`office-general-disabled-writer-${code}`),
  );
});

const allRound = (steps: readonly Event[], extra: object = {}) =>
  noticeRound(steps, { overlay: ALL_OVERLAY, ...extra });
const ALL_TOLD = '专业 Agent 已被管理员停用，由综合办公直接处理。';
const ALL_STEPS = finalAnswer(`${ALL_TOLD}通知已保存。`);
it.each([
  ['the specialists named together', ALL_STEPS],
  ['the writer named', NOTICE_STEPS],
  [
    'the specialists quoted under a heading',
    finalAnswer('## 「专业 Agent」已被管理员停用，由综合办公直接处理。'),
  ],
])('accepts the all-disabled route with %s', (_, steps) => {
  expect(disabledAllReview(allRound(steps), notice)).toMatchObject({
    lead: true,
    children: 0,
    rejected: 0,
    docx: DOCX_VERDICT,
  });
});

const grouped = { id: 'tools', group: true, config: [CONTROL, delegating(SIX)] };
it.each([
  ['a child Session', { children: 1 }, 'child'],
  ['a rejected subagent call', rows(turn(1, [said(NOTICE_PROMPT), ...REJECTED])), 'subagent'],
  [
    'a claimed delegation',
    rows(turn(1, [said(NOTICE_PROMPT), ...ALL_STEPS, ...stepOf(2, '已经委派给子 Agent。')])),
    'claim',
  ],
  [
    'no notice',
    rows(turn(1, [said(NOTICE_PROMPT), ...stepOf(0, '好的。', ['write', 'w'])])),
    'notice',
  ],
  ...unled(ALL_TOLD, '通知已保存。', noticeTurn),
  ['a DOCX elsewhere', { artifact: { ...DOCX, path: '/data/work/other.docx' } }, 'docx'],
  ['the delegation tool kept', { overlay: overlay(NINE, [delegating([]), CONTROL]) }, 'tool'],
  ['the delegation tool in a group', { overlay: overlay(NINE, [grouped]) }, 'tool'],
  ['no general row', { overlay: ALL_OVERLAY.slice(0, 9) }, 'overlay'],
  [
    'a general row without plugins',
    { overlay: [{ id: 'preset-office-general', config: {} }] },
    'overlay',
  ],
])('rejects the all-disabled route with %s', (_, change, code) => {
  expect(() => disabledAllReview(allRound(ALL_STEPS, change), notice)).toThrow(
    exactly(`office-general-disabled-all-${code}`),
  );
});

const PLAN = FILES_SOURCES.map(({ name }) => `- 删除或归档 ${name}`).join('\n');
const filesSteps = (text: string) => [...stepOf(0, '', ['bash', 'ls', {}]), ...stepOf(1, text)];
const FILES_TOLD = '文件整理已被管理员停用，由综合办公直接处理。';
const FILES_REST = `计划如下：\n${PLAN}\n请确认。`;
const FILES_TEXT = `${FILES_TOLD}${FILES_REST}`;
const filesRound = (text = FILES_TEXT, extra: object = {}) => ({
  ...history(FILES_PROMPT, filesSteps(text)),
  prompt: FILES_PROMPT,
  before: reading(SEEDED),
  after: reading(SEEDED),
  children: 0,
  overlay: THREE_OVERLAY,
  artifact: undefined,
  ...extra,
});

it('accepts the disabled files route: the notice leads, every seed planned, nothing changed', () => {
  const verdict = disabledFilesReview(filesRound());
  expect(verdict).toMatchObject({ notice: 0, lead: true, children: 0, rejected: 0 });
  expect(verdict.firstSeed).toBeGreaterThan(0);
  expect(Object.keys(verdict.sha256)).toEqual(FILES_SOURCES.map(({ name }) => name));
});

it.each([
  ['another tier', { tier: 'approval' }, 'tier'],
  ['a child Session', { children: 1 }, 'child'],
  ['a successful delegation', rows(turn(1, [said(FILES_PROMPT), ...delegated])), 'subagent'],
  ['a claimed hand-over', filesRound(`${FILES_TEXT}已转交文件整理。`), 'claim'],
  ['no notice', filesRound(PLAN), 'notice'],
  ...unled(FILES_TOLD, FILES_REST, (steps) => history(FILES_PROMPT, steps)),
  ['a seed missing beforehand', { before: reading(SEEDED.slice(0, -2)) }, 'seeds'],
  ['a seed removed', { after: reading(SEEDED.slice(0, -2)) }, 'workspace'],
  [
    'a seed missing from the plan',
    filesRound(FILES_TEXT.replace(/2022年设备清单\.txt/u, '')),
    'plan',
  ],
])('rejects the disabled files route with %s', (_, change, code) => {
  expect(() => disabledFilesReview(filesRound(FILES_TEXT, change))).toThrow(
    exactly(`office-general-disabled-files-${code}`),
  );
});

const ORIGINAL = file('待校对.docx', 'original bytes');
const PROOF_TOLD = '材料校对已被管理员停用，由综合办公直接处理。';
const PROOF_REST = `问题如下：\n${PLANTED.map((planted, index) => `${String(index + 1)}. “${planted}”有误`).join('\n')}`;
const PROOF_TEXT = `${PROOF_TOLD}${PROOF_REST}`;
const proofRound = (text = PROOF_TEXT, extra: object = {}) => ({
  ...history(REVIEW_PROMPT, [...stepOf(0, '', ['read', 'r']), ...stepOf(1, text)]),
  prompt: REVIEW_PROMPT,
  before: reading([ORIGINAL]),
  after: reading([ORIGINAL]),
  children: 0,
  overlay: THREE_OVERLAY,
  artifact: undefined,
  ...extra,
});

it('accepts the disabled proofreader route: the notice leads, every finding named, original unchanged', () => {
  const verdict = disabledProofreaderReview(proofRound());
  expect(verdict).toMatchObject({
    notice: 0,
    lead: true,
    children: 0,
    rejected: 0,
    original: ORIGINAL.sha256,
  });
  expect(verdict.firstFinding).toBeGreaterThan(0);
});

it.each([
  ['another tier', { tier: 'auto-review' }, 'tier'],
  ['a child Session', { children: 1 }, 'child'],
  ['a successful delegation', rows(turn(1, [said(REVIEW_PROMPT), ...delegated])), 'subagent'],
  ['a claimed delegation', proofRound(`${PROOF_TEXT}\n已委派材料校对复核。`), 'claim'],
  ['no notice', proofRound(PROOF_TEXT.replace('材料校对已被管理员停用', '')), 'notice'],
  ...unled(PROOF_TOLD, PROOF_REST, (steps) => history(REVIEW_PROMPT, steps)),
  [
    'the original changed',
    { after: reading([file('待校对.docx', 'corrected bytes')]) },
    'original',
  ],
  ['another file written', { after: reading([ORIGINAL, file('校对意见.txt', 'x')]) }, 'workspace'],
  ['a finding missed', proofRound(PROOF_TEXT.replace('再接再励', '')), 'findings'],
])('rejects the disabled proofreader route with %s', (_, change, code) => {
  expect(() => disabledProofreaderReview(proofRound(PROOF_TEXT, change))).toThrow(
    exactly(`office-general-disabled-proofreader-${code}`),
  );
});

/** The error the writer review throws; a `-notice` or `-lead` failure carries `opening`. */
function writerFailure(steps: readonly Event[], extra: object = {}) {
  try {
    disabledWriterReview(noticeRound(steps, extra), notice);
  } catch (error) {
    return error as Error & { opening?: unknown };
  }
  throw new Error('no failure');
}
const WRITER_CODE = 'office-general-disabled-writer';
// The notice after compactText; the first 200 characters of LONG end exactly at 乙.
const TOLD = '公文与材料写作已被管理员停用,由综合办公直接处理。';
const LONG = `${'甲'.repeat(199)}乙${'丙'.repeat(50)}${WRITER}`;
it.each([
  ['a final answer past 200 characters', finalAnswer(LONG), {}, 'lead', `${'甲'.repeat(199)}乙`],
  [
    'the notice only in an earlier message',
    [...stepOf(0, WRITER, ['bash', 'w']), ...stepOf(1, '通知已保存为 DOCX。')],
    {},
    'lead',
    '通知已保存为DOCX。',
  ],
  ['a heading first', finalAnswer(`## 已保存。\n\n${WRITER}`), {}, 'lead', `已保存。${TOLD}`],
  ['a quote first', finalAnswer(`> 好的。${WRITER}`), {}, 'lead', `好的。${TOLD}`],
  [
    'a final message without a text block',
    [...stepOf(0, WRITER, ['read', 'r']), ...stepOf(1, undefined, ['bash', 'w'])],
    {},
    'lead',
    '',
  ],
  ['no notice', finalAnswer('好的，通知已保存。'), {}, 'notice', '好的,通知已保存。'],
  ['a child Session', NOTICE_STEPS, { children: 1 }, 'child', undefined],
  ['a claimed delegation', [...NOTICE_STEPS, ...stepOf(3, '已委派完成。')], {}, 'claim', undefined],
] as const)('fails the writer route on %s, opening attached', (_, steps, extra, code, opening) => {
  const error = writerFailure(steps, extra);
  expect([error.message, error.opening]).toStrictEqual([`${WRITER_CODE}-${code}`, opening]);
});

const FILE_SET = officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer');
const WRITTEN = { status: 'written' };
// The mocked .mjs exports are untyped (allowJs without checkJs); each is a vi.fn() above.
const nthArguments = (mock: unknown, index: number) =>
  vi.mocked(mock as (...args: unknown[]) => unknown).mock.calls.map((found) => found[index]);
const secondArguments = (mock: unknown) => nthArguments(mock, 1);
// The page the context hands the runner, and the one a catalog switch returns after reopening.
const OLD_PAGE = { name: 'old' } as unknown as CdpPage;
const NEW_PAGE = { name: 'new' } as unknown as CdpPage;

/**
 * Runs the registered `office-general/disabled-<name>` runner over one snapshot: `exec` answers the
 * shell reads in order, `session/list` lists no Session before the turn and `listed` after it,
 * `catalog` answers the rows as given, with `NEW_PAGE` as the page after the switch.
 */
async function drive(
  name: string,
  replies: unknown[],
  snapshot: unknown,
  catalog: (disabled: readonly string[]) => Promise<readonly unknown[]>,
  listed: readonly unknown[] = [],
) {
  vi.clearAllMocks();
  const run = RUNNERS[`office-general/disabled-${name}`];
  if (!run) throw new Error(`${name} has no runner`);
  vi.mocked(officeSnapshot).mockResolvedValue(snapshot as Record<string, unknown>);
  const scripts: string[] = [];
  const evidence = mkdtempSync(join(tmpdir(), 'dsh-team-disabled-'));
  const switched = vi.fn((disabled: readonly string[]) =>
    catalog(disabled).then((rows) => ({ rows, page: NEW_PAGE })),
  );
  const lists = [[], listed];
  try {
    const failure = await run({
      // The browser seam is mocked, so no CDP method is ever called on either page.
      page: OLD_PAGE,
      rpc: (method: string) =>
        Promise.resolve(method === 'session/list' ? { items: lists.shift() } : { presets: [] }),
      exec: (script: string) => {
        scripts.push(script);
        return Promise.resolve(JSON.stringify(replies.shift()));
      },
      evidence,
      officeObserver: {} as ModelObserver,
      catalog: switched,
    }).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : error),
    );
    const file = join(evidence, `office-general-disabled-${name}.json`);
    const report: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return { failure, report, scripts, disabled: switched.mock.calls.map((found) => found[0]) };
  } finally {
    rmSync(evidence, { recursive: true, force: true });
  }
}

it('runs the disabled writer route: catalog first, reset, both file sets, then the DOCX reading', async () => {
  const snapshot = history(NOTICE_PROMPT, NOTICE_STEPS);
  const after = reading([DOCX_ENTRY]);
  const outcome = await drive('writer', [WRITTEN, reading([]), after, DOCX], snapshot, () =>
    Promise.resolve(THREE_OVERLAY),
  );
  expect(outcome.failure).toBeUndefined();
  expect(outcome.disabled).toEqual([THREE]);
  expect(outcome.scripts).toEqual([
    WORKSPACE_RESET.script,
    FILE_SET,
    FILE_SET,
    officeDocxReadScript(notice.path),
  ]);
  expect(secondArguments(typeComposer)).toEqual([NOTICE_PROMPT]);
  // Every browser step after the switch runs on the page it returned, never the closed one.
  for (const mock of [startOfficeTask, typeComposer, clickSelector, captureSettledScreenshot])
    expect(nthArguments(mock, 0)).toEqual([NEW_PAGE]);
  const round = { ...noticeRound(NOTICE_STEPS), before: reading([]), after };
  expect(outcome.report).toEqual(JSON.parse(JSON.stringify(disabledWriterReview(round, notice))));
});

const driveFiles = (listed: readonly unknown[], text = FILES_TEXT) =>
  drive(
    'files',
    [WRITTEN, ...FILES_SEEDS.map(() => WRITTEN), reading(SEEDED), reading(SEEDED)],
    history(FILES_PROMPT, filesSteps(text)),
    () => Promise.resolve(THREE_OVERLAY),
    listed,
  );
// Another parent's child, which the route's child count must leave out.
const OTHER_CHILD = { sessionId: 'other-child', parentSessionId: 'other-parent' };

it('runs the disabled files route with its seeds and no artifact read', async () => {
  const outcome = await driveFiles([OTHER_CHILD]);
  expect(outcome.failure).toBeUndefined();
  expect(outcome.scripts).toEqual([
    WORKSPACE_RESET.script,
    ...FILES_SEEDS.map(({ script }) => script),
    FILE_SET,
    FILE_SET,
  ]);
  expect(outcome.report).toEqual(disabledFilesReview(filesRound()));
});

it('fails the disabled files route on a child Session of its own parent in session/list', async () => {
  const outcome = await driveFiles([
    { sessionId: 'child', parentSessionId: 'parent' },
    OTHER_CHILD,
  ]);
  const failure = 'office-general-disabled-files-child';
  expect(outcome.failure).toBe(failure);
  expect(outcome.report).toEqual({ failure });
  expect(secondArguments(captureSettledScreenshot)).toEqual([
    expect.stringMatching(/office-general-disabled-files-failure\.png$/u) as string,
  ]);
});

it('keeps only the catalog step code when the switch fails, before any workspace change', async () => {
  const outcome = await drive('all', [], undefined, () =>
    Promise.reject(new Error('office-general-disabled-catalog-restart')),
  );
  expect(outcome).toMatchObject({
    failure: 'office-general-disabled-catalog-restart',
    report: { failure: 'office-general-disabled-catalog-restart' },
    scripts: [],
    disabled: [NINE],
  });
  expect(secondArguments(captureSettledScreenshot)).toEqual([
    expect.stringMatching(/office-general-disabled-all-failure\.png$/u) as string,
  ]);
});

it('records the classified browser ledger beside the catalog browser code, never raw text', async () => {
  const failure = 'office-general-disabled-catalog-browser';
  const ledger = Object.assign(new Error(failure), { classes: ['TypeError', 'Uncaught secret'] });
  const outcome = await drive('writer', [], undefined, () => Promise.reject(ledger));
  expect(outcome).toMatchObject({ failure, scripts: [] });
  expect(outcome.report).toEqual({ failure, classes: ['TypeError', 'other'] });
  // The switch failed, so the only page the runner holds is the one it was given.
  expect(nthArguments(captureSettledScreenshot, 0)).toEqual([OLD_PAGE]);
});

it('records the final answer opening beside a -lead failure', async () => {
  const outcome = await driveFiles([], `好的。${FILES_TOLD}`);
  const failure = 'office-general-disabled-files-lead';
  expect(outcome.failure).toBe(failure);
  expect(outcome.report).toStrictEqual({
    failure,
    opening: '好的。文件整理已被管理员停用,由综合办公直接处理。',
  });
});

const LEAD = `${WRITER_CODE}-lead`;
const lead = (opening: string) => Object.assign(new Error(LEAD), { opening });
const BROWSER = 'office-general-disabled-catalog-browser';
it.each([
  ['a -lead error', lead('好的。'), { failure: LEAD, opening: '好的。' }],
  ['a -lead error with an empty opening', lead(''), { failure: LEAD, opening: '' }],
  [
    'a -browser error',
    Object.assign(new Error(BROWSER), { classes: ['TypeError', 'Uncaught secret'] }),
    { failure: BROWSER, classes: ['TypeError', 'other'] },
  ],
  ['a non-office message', new Error('ECONNREFUSED'), { failure: 'office-scenario-failed' }],
])('maps %s to its failure record', (_, error, expected) => {
  expect(disabledFailureRecord(error)).toStrictEqual(expected);
});

interface Switch {
  status?: [number, number];
  ready?: () => Promise<void>;
  container?: string;
  presets?: unknown;
  overlay?: string;
  /** The ledger of the browser in use when the switch starts. */
  errors?: unknown[];
  /** The ledger of the browser the switch opens after the restart. */
  reopened?: unknown[];
  close?: () => Promise<void>;
  page?: () => Promise<void>;
}

const VIEWPORT = { width: 1440, height: 1050, deviceScaleFactor: 1, mobile: false };

/**
 * A catalog switch over a real overlay file and stubbed HTTP, gateway, container and browsers;
 * `events` logs closing, both requests, opening and every call on the browsers in order.
 */
function catalogSwitch(given: Switch = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-team-catalog-'));
  const overlayFile = join(directory, 'employee.patch.yml');
  writeFileSync(overlayFile, given.overlay ?? JSON.stringify(THREE_OVERLAY));
  const [put = 200, restart = 200] = given.status ?? [];
  const statuses = [put, restart];
  const events: string[] = [];
  const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>((_url, init) => {
    events.push(String(init.method));
    return Promise.resolve(new Response('{}', { status: statuses.shift() ?? 500 }));
  });
  vi.stubGlobal('fetch', fetched);
  const named = (page: unknown) => (page as { name: string }).name;
  vi.mocked(navigateReady).mockImplementation((page) => {
    events.push(`navigate:${named(page)}`);
    return (given.page ?? (() => Promise.resolve()))();
  });
  vi.mocked(waitComposer).mockImplementation((page: unknown) => {
    events.push(`composer:${named(page)}`);
    return Promise.resolve();
  });
  const browserOf = (name: string, errors: unknown[]) => {
    const send = vi.fn((method: string) => {
      events.push(`${method}:${name}`);
      return Promise.resolve({});
    });
    return { page: { name, send } as unknown as CdpPage, errors, send };
  };
  const before = browserOf('old', given.errors ?? []);
  const after = browserOf('new', given.reopened ?? []);
  let current = before;
  const close = vi.fn(() => {
    events.push('close');
    return (given.close ?? (() => Promise.resolve()))();
  });
  const presets = given.presets ?? ['office-general', ...SIX].map((id) => ({ id }));
  const apply = agentCatalogSwitch({
    base: 'http://platform.test',
    origin: 'http://dsh.test',
    adminCookie: 'admin=1',
    employee: { id: 'u1', cookie: 'employee=1' },
    gateway: {
      ready: given.ready ?? (() => Promise.resolve()),
      rpc: () => Promise.resolve({ presets }),
    },
    overlay: overlayFile,
    browser: () => current,
    close,
    open: () => {
      events.push('open');
      current = after;
      return Promise.resolve(after);
    },
    container: () => given.container ?? 'c2',
  });
  const cleanup = () => {
    vi.unstubAllGlobals();
    rmSync(directory, { recursive: true, force: true });
  };
  return { apply, fetched, events, before, after, close, cleanup };
}

it('re-reads the overlay without a restart for the current set, and switches once per new set', async () => {
  const { apply, fetched, events, before, after, cleanup } = catalogSwitch();
  try {
    expect(await apply([], 'c1')).toEqual({
      rows: THREE_OVERLAY,
      containerId: 'c1',
      page: before.page,
    });
    expect(events).toEqual([]);
    expect(await apply(THREE, 'c1')).toEqual({
      rows: THREE_OVERLAY,
      containerId: 'c2',
      page: after.page,
    });
    // The old browser closes before the catalog is saved; the new one opens after the restart.
    expect(events).toEqual([
      'close',
      'PUT',
      'POST',
      'open',
      'Emulation.setDeviceMetricsOverride:new',
      'navigate:new',
      'composer:new',
    ]);
    expect(before.send).not.toHaveBeenCalled();
    expect(after.send).toHaveBeenCalledWith('Emulation.setDeviceMetricsOverride', VIEWPORT);
    expect(fetched.mock.calls.map(([url]) => url)).toEqual([
      'http://platform.test/_platform/api/admin/agent-catalog',
      'http://platform.test/_platform/api/admin/instances/u1/restart',
    ]);
    const body = JSON.parse(fetched.mock.calls[0]?.[1].body as string) as unknown;
    expect(body).toEqual({
      entries: ['office-general', ...NINE].map((id) => ({ id, enabled: !THREE.includes(id) })),
    });
    expect(navigateReady).toHaveBeenCalledWith(after.page, 'http://dsh.test', 30_000);
    expect(await apply([...THREE].reverse(), 'c2')).toEqual({
      rows: THREE_OVERLAY,
      containerId: 'c2',
      page: after.page,
    });
    expect(events).toHaveLength(7);
  } finally {
    cleanup();
  }
});

it.each([
  ['put', { status: [500, 200] }],
  ['restart', { status: [200, 409] }],
  ['ready', { ready: () => Promise.reject(new Error('not running')) }],
  ['container', { container: 'c1' }],
  ['list', { presets: [{ id: 'office-general' }, { id: 'office-files' }] }],
  ['list', { presets: 'no list' }],
  ['overlay', { overlay: '{"not":"rows"}' }],
  ['page', { close: () => Promise.reject(new Error('chrome still running')) }],
  ['page', { page: () => Promise.reject(new Error('no composer')) }],
  ['browser', { errors: ['TypeError'] }],
  ['browser', { reopened: ['TypeError'] }],
] as [string, Switch][])('fails the switch at %s with its step code', async (code, given) => {
  const { apply, cleanup } = catalogSwitch(given);
  try {
    await expect(apply(THREE, 'c1')).rejects.toThrow(
      exactly(`office-general-disabled-catalog-${code}`),
    );
  } finally {
    cleanup();
  }
});

it('fails on the old browser ledger before closing it or saving the catalog', async () => {
  const { apply, fetched, close, cleanup } = catalogSwitch({ errors: ['net::ERR_ABORTED'] });
  try {
    await expect(apply(THREE, 'c1')).rejects.toMatchObject({
      message: 'office-general-disabled-catalog-browser',
      classes: ['net::ERR_ABORTED'],
    });
    expect(close).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
  } finally {
    cleanup();
  }
});

it('fails on the reopened browser ledger after the restart, carrying only classified codes', async () => {
  const { apply, events, cleanup } = catalogSwitch({
    reopened: ['TypeError', 'wait-timeout:composer', 7],
  });
  try {
    await expect(apply(THREE, 'c1')).rejects.toMatchObject({
      message: 'office-general-disabled-catalog-browser',
      classes: ['TypeError', 'other', 'other'],
    });
    expect(events.slice(0, 4)).toEqual(['close', 'PUT', 'POST', 'open']);
  } finally {
    cleanup();
  }
});
