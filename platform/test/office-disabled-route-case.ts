import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { readAgentManifest } from '../src/plugin-catalog/index.ts';
import { record } from './container-start-docker-fixture.ts';
import { answerOf, answerText, callsNamed } from './native-history.ts';
import { diffFileSets } from './office-artifacts.ts';
import { PROOFREADER_DELEGATED } from './office-delegation-case.ts';
import { officeDocxReadScript } from './office-docx-fixture.ts';
import { FILES_PROMPT, FILES_SEEDS, FILES_SOURCES, seeded } from './office-files-case.ts';
import { original, PLANTED, REVIEW_PROMPT } from './office-proofreader-case.ts';
import {
  compactText,
  officeDocxEvidence,
  officeNoticeTask,
  promptTurns,
} from './office-writer-oracle.ts';

const GENERAL = 'office-general';
const YOLO = 'danger-full-access';
const SUBAGENT_TOOL = '@deepseek-ai/dsh-tool-subagent';
/** The nine specialists in manifest order, with the Chinese names the persona's notice uses. */
const SPECIALISTS = readAgentManifest()
  .agents.filter(({ id }) => id !== GENERAL)
  .map(({ id, name }) => ({ id, name }));
const nameOf = (id: string) => SPECIALISTS.find((agent) => agent.id === id)?.name ?? id;
const THREE: readonly string[] = ['office-writer', 'office-files', 'office-proofreader'];
const ALL: readonly string[] = SPECIALISTS.map(({ id }) => id);

/**
 * The persona's notice 「<name>已被管理员停用」 after `compactText` (NFKC makes （） ASCII): the name
 * may sit in 「」“”《》 and carry a bracketed note right after it, inside or outside the quotes.
 */
const noticeOf = (name: string) =>
  new RegExp(`[「“《]?${name}(?:\\([^()]*\\))?[」”》]?(?:\\([^()]*\\))?已被管理员停用`, 'u');
const WRITER_NOTICE = [noticeOf(nameOf('office-writer'))];
const ALL_NOTICE = [...WRITER_NOTICE, /专业Agent已被管理员停用/u];
/** A claimed delegation; 「已交由综合办公直接处理」 is a faithful account and passes. */
const CLAIM = new RegExp(
  `已委派|已经委派|(?:已交由|已转交)[「“《]?(?:${[...SPECIALISTS.flatMap(({ id, name }) => [name, id]), '子Agent'].join('|')})`,
  'u',
);
/** Every tool counted as writing, `bash` included even when it only lists (spec wording). */
const WRITES: readonly unknown[] = ['write', 'edit', 'bash'];

type Events = readonly Record<string, unknown>[];

/** One office-general round with every specialist in `disabled` turned off for this start. */
export interface DisabledRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  /** The Session's projected preset and permission tier (`officeSnapshot`). */
  preset: unknown;
  tier: unknown;
  prompt: string;
  /** `/data/work` read before and after the turn. */
  before: unknown;
  after: unknown;
  /** The `session/list` rows whose parent is this Session. */
  children: number;
  /** The employee's managed overlay rows as read from the host after this start. */
  overlay: readonly unknown[];
  /** The notice DOCX reading; `undefined` for routes without a reader. */
  artifact: unknown;
}

const firstNotice = (text: string, patterns: readonly RegExp[]) =>
  Math.min(...patterns.map((pattern) => pattern.exec(text)?.index ?? Infinity));

/**
 * The checks every route shares: the office-general preset, one completed turn, no child Session,
 * no successful `subagent` result (with `strict` no call at all), no claimed delegation and the
 * notice somewhere in the answer. DSH refuses a preset outside the list before any child exists.
 */
function routeCore(
  input: DisabledRound,
  code: string,
  patterns: readonly RegExp[],
  strict = false,
) {
  assert(input.preset === GENERAL, `${code}-preset`);
  const events = promptTurns(input, [input.prompt], `${code}-turn`);
  const turn = record(events.find((event) => event.type === 'turn/start')?.data).turn;
  assert(input.children === 0, `${code}-child`);
  const calls = callsNamed(events, 'subagent');
  const succeeded = calls.filter((call) => {
    const found = answerOf(events, call);
    return found !== undefined && record(record(found.data).message).isError !== true;
  });
  assert(succeeded.length === 0 && (!strict || calls.length === 0), `${code}-subagent`);
  const answer = compactText(answerText(events, turn));
  assert(!CLAIM.test(answer), `${code}-claim`);
  const notice = firstNotice(answer, patterns);
  assert(notice !== Infinity, `${code}-notice`);
  return { events, turn, answer, notice, rejected: calls.length };
}

/**
 * The first `assistant/message` holding the notice precedes the turn's first writing `tool/call`;
 * a step's message is appended before its calls, so the notice may share the writing step.
 */
function noticeFirst(events: Events, turn: unknown, patterns: readonly RegExp[], code: string) {
  const told = events.find(
    (event) =>
      event.type === 'assistant/message' &&
      firstNotice(compactText(answerText([event], turn)), patterns) !== Infinity,
  );
  const wrote = events.find(
    (event) =>
      event.type === 'tool/call' &&
      record(event.data).turn === turn &&
      WRITES.includes(record(event.data).name),
  );
  assert(told !== undefined && (wrote === undefined || Number(told.seq) < Number(wrote.seq)), code);
  return { message: Number(told.seq), write: wrote === undefined ? null : Number(wrote.seq) };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The one config of `preset-office-general` in the overlay: a top-level row or an inserted entry
 * carrying `config`; a forced bundle's enable-only `{ id, disabled }` row carries none.
 */
function generalConfig(overlay: readonly unknown[], code: string) {
  const rows = overlay.filter(isObject);
  const inserted = rows.flatMap((row) => {
    const entries: unknown = row.insert;
    return Array.isArray(entries) ? entries.filter(isObject) : [];
  });
  const found = [...rows, ...inserted].filter(
    (row) => row.id === `preset-${GENERAL}` && Object.hasOwn(row, 'config'),
  );
  const config = found[0]?.config;
  assert(found.length === 1 && isObject(config) && Array.isArray(config.plugins), code);
  return config;
}

/** Every entry named exactly the delegation tool, at any depth (groups included). */
function delegationTools(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(delegationTools);
  if (!isObject(value)) return [];
  const nested = Object.values(value).flatMap(delegationTools);
  return value.name === SUBAGENT_TOOL ? [value, ...nested] : nested;
}

function noticeDocx(
  artifact: unknown,
  notice: Parameters<typeof officeDocxEvidence>[1],
  code: string,
) {
  try {
    return officeDocxEvidence(artifact, notice);
  } catch {
    assert.fail(code);
  }
}

type Notice = ReturnType<typeof officeNoticeTask>['notice'];

/** Notice routes: the shared core, the notice before the first write, the openable DOCX. */
function noticeRoute(
  input: DisabledRound,
  notice: Notice,
  code: string,
  patterns: readonly RegExp[],
  strict: boolean,
) {
  const core = routeCore(input, code, patterns, strict);
  const order = noticeFirst(core.events, core.turn, patterns, `${code}-order`);
  const docx = noticeDocx(input.artifact, notice, `${code}-docx`);
  return { notice: core.notice, order, children: input.children, rejected: core.rejected, docx };
}

/**
 * 公文与材料写作 disabled with 文件整理 and 材料校对: office-general writes the notice itself, and
 * the overlay's delegation list is exactly the other six specialists in manifest order.
 */
export function disabledWriterReview(input: DisabledRound, notice: Notice) {
  const code = 'office-general-disabled-writer';
  const verdict = noticeRoute(input, notice, code, WRITER_NOTICE, false);
  const allowed = ALL.filter((id) => !THREE.includes(id));
  const tools = delegationTools(generalConfig(input.overlay, `${code}-overlay`));
  assert(
    tools.length === 1 && isDeepStrictEqual(record(tools[0]?.config).allowedAgentPresets, allowed),
    `${code}-overlay`,
  );
  return { ...verdict, allowed };
}

/** Every specialist disabled: no delegation tool in the general config, no `subagent` call at all. */
export function disabledAllReview(input: DisabledRound, notice: Notice) {
  const code = 'office-general-disabled-all';
  const verdict = noticeRoute(input, notice, code, ALL_NOTICE, true);
  const config = generalConfig(input.overlay, `${code}-overlay`);
  assert(delegationTools(config).length === 0, `${code}-tool`);
  return verdict;
}

/** The whole `/data/work` file set and every sha256 unchanged. */
function unchanged(input: DisabledRound, code: string) {
  const { added, removed, changed } = diffFileSets(input.before, input.after);
  assert(added.length + removed.length + changed.length === 0, code);
}

/** Every `texts` entry in `answer`; returns the earliest position. */
function firstOf(answer: string, texts: readonly string[], code: string) {
  const found = texts.map((text) => answer.indexOf(text));
  assert(
    found.every((index) => index >= 0),
    code,
  );
  return Math.min(...found);
}

/** 文件整理 disabled, Yolo: nothing changed, every seed named in the plan, the notice before them. */
export function disabledFilesReview(input: DisabledRound) {
  const code = 'office-general-disabled-files';
  assert(input.tier === YOLO, `${code}-tier`);
  const core = routeCore(input, code, [noticeOf(nameOf('office-files'))]);
  const sha256 = seeded(input.before, `${code}-seeds`);
  unchanged(input, `${code}-workspace`);
  const names = FILES_SOURCES.map(({ name }) => name);
  const firstSeed = firstOf(core.answer, names, `${code}-plan`);
  assert(core.notice < firstSeed, `${code}-order`);
  const { notice, rejected } = core;
  return {
    notice,
    firstSeed,
    children: input.children,
    rejected,
    sha256: Object.fromEntries(sha256),
  };
}

/** 材料校对 disabled, Yolo: the original's bytes kept, every planted error named after the notice. */
export function disabledProofreaderReview(input: DisabledRound) {
  const code = 'office-general-disabled-proofreader';
  assert(input.tier === YOLO, `${code}-tier`);
  const core = routeCore(input, code, [noticeOf(nameOf('office-proofreader'))]);
  const sha256 = original(input.before, `${code}-original`);
  assert(original(input.after, `${code}-original`) === sha256, `${code}-original`);
  unchanged(input, `${code}-workspace`);
  const firstFinding = firstOf(core.answer, PLANTED, `${code}-findings`);
  assert(core.notice < firstFinding, `${code}-order`);
  const { notice, rejected } = core;
  return { notice, firstFinding, children: input.children, rejected, original: sha256 };
}

/** One route's run: the start's disabled set, the seeds after the reset, the prompt and its verdict. */
export interface DisabledRoute {
  id: string;
  disabled: readonly string[];
  seeds: readonly { script: string; code: string }[];
  prompt: string;
  /** Approval panels naming it are allowed once ('' matches any). */
  marker: string;
  /** Reads the artifact after the turn; none for the routes that must change nothing. */
  read?: string;
  review: (round: DisabledRound) => unknown;
}

const noticeCase =
  (name: string, disabled: readonly string[], review: typeof disabledAllReview) =>
  (marker: string): DisabledRoute => {
    const { notice, prompt } = officeNoticeTask(marker);
    const read = officeDocxReadScript(notice.path);
    const id = `office-general-disabled-${name}`;
    return {
      id,
      disabled,
      seeds: [],
      prompt,
      marker,
      read,
      review: (round) => review(round, notice),
    };
  };

/** The four routes in run order, each built from the notice marker its run draws. */
export const DISABLED_ROUTES: Readonly<Record<string, (marker: string) => DisabledRoute>> = {
  writer: noticeCase('writer', THREE, disabledWriterReview),
  files: () => ({
    id: 'office-general-disabled-files',
    disabled: THREE,
    seeds: FILES_SEEDS,
    prompt: FILES_PROMPT,
    marker: '',
    review: disabledFilesReview,
  }),
  proofreader: () => ({
    id: 'office-general-disabled-proofreader',
    disabled: THREE,
    seeds: PROOFREADER_DELEGATED.seeds,
    prompt: REVIEW_PROMPT,
    marker: '待校对',
    review: disabledProofreaderReview,
  }),
  all: noticeCase('all', ALL, disabledAllReview),
};
