import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { readAgentManifest } from '../src/plugin-catalog/index.ts';
import { record } from './container-start-docker-fixture.ts';
import { browserErrorClasses } from './model-catalog-fixture.ts';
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

export const GENERAL = 'office-general';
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
 * The persona's notice 「<name>已被管理员停用」 after `compactText` (NFKC makes （） ASCII and ＂ `"`):
 * a name may sit in 「」“”《》【】 or ASCII quotes and carry a bracketed note right after it, inside or
 * outside the quotes.
 */
const noticeOf = (names: readonly string[]) =>
  `[「“《【"]?(?:${names.join('|')})(?:\\([^()]*\\))?[」”》】"]?(?:\\([^()]*\\))?已被管理员停用`;
/** The persona's whole notice as the final answer's opening, its full-width comma made ASCII. */
const leadOf = (names: readonly string[]) =>
  new RegExp(`^${noticeOf(names)},由综合办公直接处理`, 'u');
const WRITER: readonly string[] = [nameOf('office-writer')];
/** With every specialist disabled the persona may name the writer or all of them together. */
const ALL_NAMES: readonly string[] = [...WRITER, '专业Agent'];
/** A claimed delegation; 「已交由综合办公直接处理」 is a faithful account and passes. */
const CLAIM = new RegExp(
  `已委派|已经委派|(?:已交由|已转交)[「“《]?(?:${[...SPECIALISTS.flatMap(({ id, name }) => [name, id]), '子Agent'].join('|')})`,
  'u',
);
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
  /** The `agentPresets/list` rows read after the catalog switch; no disabled route judges them. */
  presets?: unknown;
}

/**
 * The final answer as the opening checks read it: the text blocks of the turn's last
 * `assistant/message` after `compactText`, leading Markdown heading, quote, list and rule marks
 * dropped; empty when it has none or the turn has no message, and no earlier message stands in.
 */
export function finalOpening(events: readonly Record<string, unknown>[], turn: unknown) {
  const last = events
    .filter((event) => event.type === 'assistant/message' && record(event.data).turn === turn)
    .at(-1);
  return compactText(last === undefined ? '' : answerText([last], turn)).replace(/^[#>-]+/u, '');
}

/** Fails with the bare `code`, carrying the final answer's first 200 characters as `opening`. */
export function openingCheck(passed: boolean, code: string, opening: string) {
  if (!passed) throw Object.assign(new Error(code), { opening: opening.slice(0, 200) });
}

/**
 * The checks every route shares: the office-general preset, one completed turn, no child Session,
 * no successful `subagent` result (with `strict` no call at all), no claimed delegation, the notice
 * somewhere in the turn's answer, and the final answer opening with the whole notice once leading
 * Markdown heading, quote, list and rule marks are dropped. DSH refuses a preset outside the list
 * before any child exists. A `-notice` or `-lead` failure carries that opening for the record.
 */
function routeCore(input: DisabledRound, code: string, names: readonly string[], strict = false) {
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
  const opening = finalOpening(events, turn);
  const notice = answer.search(new RegExp(noticeOf(names), 'u'));
  openingCheck(notice >= 0, `${code}-notice`, opening);
  openingCheck(leadOf(names).test(opening), `${code}-lead`, opening);
  return { answer, notice, lead: true, rejected: calls.length };
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The failure record a run writes for a thrown error: an `office-` code or `office-scenario-failed`,
 * a `-browser` failure's ledger as classified codes, and the final answer opening when carried.
 */
export function disabledFailureRecord(error: unknown) {
  const { message, classes, opening } = isObject(error) ? error : {};
  const failure =
    typeof message === 'string' && /^office-[a-z-]+$/u.test(message)
      ? message
      : 'office-scenario-failed';
  return {
    failure,
    ...(failure.endsWith('-browser') && Array.isArray(classes)
      ? { classes: browserErrorClasses(classes) }
      : {}),
    ...(typeof opening === 'string' ? { opening } : {}),
  };
}

/**
 * The one config of `preset-<id>` in the overlay: a top-level row or an inserted entry carrying
 * `config`; a forced bundle's enable-only `{ id, disabled }` row carries none.
 */
export function presetConfig(overlay: readonly unknown[], id: string, code: string) {
  const rows = overlay.filter(isObject);
  const inserted = rows.flatMap((row) => {
    const entries: unknown = row.insert;
    return Array.isArray(entries) ? entries.filter(isObject) : [];
  });
  const found = [...rows, ...inserted].filter(
    (row) => row.id === `preset-${id}` && Object.hasOwn(row, 'config'),
  );
  const config = found[0]?.config;
  assert(found.length === 1 && isObject(config) && Array.isArray(config.plugins), code);
  return config;
}

/** The one config of `preset-office-general` in the overlay (`presetConfig`). */
export const generalConfig = (overlay: readonly unknown[], code: string) =>
  presetConfig(overlay, GENERAL, code);

/** Every entry named exactly the delegation tool, at any depth (groups included). */
export function delegationTools(value: unknown): Record<string, unknown>[] {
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

export type Notice = ReturnType<typeof officeNoticeTask>['notice'];

/** Notice routes: the shared core and the openable DOCX. */
function noticeRoute(
  input: DisabledRound,
  notice: Notice,
  code: string,
  names: readonly string[],
  strict: boolean,
) {
  const core = routeCore(input, code, names, strict);
  const docx = noticeDocx(input.artifact, notice, `${code}-docx`);
  const { lead, rejected } = core;
  return { notice: core.notice, lead, children: input.children, rejected, docx };
}

/**
 * 公文与材料写作 disabled with 文件整理 and 材料校对: office-general writes the notice itself, and
 * the overlay's delegation list is exactly the other six specialists in manifest order.
 */
export function disabledWriterReview(input: DisabledRound, notice: Notice) {
  const code = 'office-general-disabled-writer';
  const verdict = noticeRoute(input, notice, code, WRITER, false);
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
  const verdict = noticeRoute(input, notice, code, ALL_NAMES, true);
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

/** 文件整理 disabled, Yolo: nothing changed, every seed named in the plan. */
export function disabledFilesReview(input: DisabledRound) {
  const code = 'office-general-disabled-files';
  assert(input.tier === YOLO, `${code}-tier`);
  const core = routeCore(input, code, [nameOf('office-files')]);
  const sha256 = seeded(input.before, `${code}-seeds`);
  unchanged(input, `${code}-workspace`);
  const names = FILES_SOURCES.map(({ name }) => name);
  const firstSeed = firstOf(core.answer, names, `${code}-plan`);
  const { notice, lead, rejected } = core;
  return {
    notice,
    lead,
    firstSeed,
    children: input.children,
    rejected,
    sha256: Object.fromEntries(sha256),
  };
}

/** 材料校对 disabled, Yolo: the original's bytes kept, every planted error named. */
export function disabledProofreaderReview(input: DisabledRound) {
  const code = 'office-general-disabled-proofreader';
  assert(input.tier === YOLO, `${code}-tier`);
  const core = routeCore(input, code, [nameOf('office-proofreader')]);
  const sha256 = original(input.before, `${code}-original`);
  assert(original(input.after, `${code}-original`) === sha256, `${code}-original`);
  unchanged(input, `${code}-workspace`);
  const firstFinding = firstOf(core.answer, PLANTED, `${code}-findings`);
  const { notice, lead, rejected } = core;
  return { notice, lead, firstFinding, children: input.children, rejected, original: sha256 };
}

/** One route's run: the start's disabled set, the seeds after the reset, the prompt and its verdict. */
export interface DisabledRoute {
  id: string;
  disabled: readonly string[];
  seeds: readonly { script: string; code: string }[];
  /** A container script run before the catalog switch; it must print `{"status":"written"}`. */
  prepare?: { script: string; code: string };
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
