/**
 * Evidence schema and holds rules of the 11.1 disabled-agent probe (tasks.md 步骤与判定).
 *
 * Every observation field is exactly one of `{measured: <non-null JSON>}`, `{notApplicable: '<why>'}`
 * or `{failed: '<raw error>'}`; anything else (absent, bare `null`, two keys, empty reason) is an
 * observation that was not made. An RPC whose return is itself the question (a prompt or Session
 * creation that may be refused, `setBundleEnabled`) is measured as its raw wire envelope
 * `{ok, value | error}`; an RPC read only for its data (`session/page`, `session/projections`,
 * `agentPresets/list`, `settings/update`) is `failed` when refused. Holds is computed here only,
 * from measured inputs; any notApplicable or failed input makes it false, except (d)'s candidates.
 */

type Steps = Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>;
type Question = 'a' | 'b' | 'c' | 'd' | 'e';

const SESSION_FIELDS = ['created', 'bound'] as const;
const SETTINGS_FIELDS = ['update', 'changes', 'location'] as const;
const TURN_FIELDS = [...SESSION_FIELDS, 'prompt', 'adapter'] as const;
const PERSONAL_FIELDS = ['list', ...SESSION_FIELDS, 'personalDefault'] as const;

export const REQUIRED_FIELDS = {
  a1: ['created', 'page', 'projections'],
  a2: ['pageBefore', 'prompt', 'pageAfter', 'projections'],
  a3: ['prompt', 'page', 'projections', 'adapter'],
  'b-set': SETTINGS_FIELDS,
  'b-baseline': ['list', ...SESSION_FIELDS],
  'b-A': ['list', ...SESSION_FIELDS],
  'b-B': PERSONAL_FIELDS,
  'b-C': PERSONAL_FIELDS,
  'b-set-data': SETTINGS_FIELDS,
  'b-data': SESSION_FIELDS,
  'c-D': TURN_FIELDS,
  'c-E': TURN_FIELDS,
  d: [
    'order',
    'controlOpen',
    'controlToast',
    'controlScreenshot',
    'controlConsoleErrors',
    'clientServices',
    'candidate-blocks',
    'candidate-api-session-error',
    'candidate-slot',
    'consoleErrors',
  ],
  e: ['profileBundles', 'overlayPresetOfficeRows', 'bundleEnabled', 'list', ...TURN_FIELDS],
} as const satisfies Record<string, readonly string[]>;

const QUESTION_STEPS: Readonly<Record<Question, readonly (keyof typeof REQUIRED_FIELDS)[]>> = {
  a: ['a1', 'a2', 'a3'],
  b: ['b-set', 'b-baseline', 'b-A', 'b-B', 'b-C', 'b-set-data', 'b-data'],
  c: ['c-D', 'c-E'],
  d: ['d'],
  e: ['e'],
};

// plugins/office-agents/cordis.patch.yml allowedAgentPresets, in list order, without office-slides.
const REMAINING = [
  'office-writer',
  'office-proofreader',
  'office-minutes',
  'office-report',
  'office-event',
  'office-data',
  'office-files',
  'office-knowledge',
];
const DISABLED_EVENT = 'office-event';

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads one nested member of untyped evidence JSON; any non-container on the way yields undefined. */
function at(value: unknown, ...path: readonly (string | number)[]): unknown {
  let node = value;
  for (const key of path) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = Reflect.get(node, key);
  }
  return node;
}

function validField(value: unknown): boolean {
  if (!isRecord(value) || Object.keys(value).length !== 1) return false;
  if ('measured' in value) return value.measured !== null && value.measured !== undefined;
  const reason = value.notApplicable ?? value.failed;
  return typeof reason === 'string' && reason.trim() !== '';
}

/** Missing, bare-null or malformed fields as `<step>.<field>`; empty means every observation was made. */
export function evidenceProblems(steps: Steps, only?: readonly string[]): string[] {
  return Object.entries(REQUIRED_FIELDS)
    .filter(([step]) => only === undefined || only.includes(step))
    .flatMap(([step, fields]) =>
      fields
        .filter((field) => !validField(steps[step]?.[field]))
        .map((field) => `${step}.${field}`),
    );
}

const MISSING = Symbol('not measured');
type Measured = unknown;

function measured(steps: Steps, step: string, field: string): Measured {
  const value = steps[step]?.[field];
  return validField(value) && isRecord(value) && 'measured' in value ? value.measured : MISSING;
}

/** Holds only when every input was measured and the predicate accepts their raw values. */
function holdsFrom(
  inputs: readonly Measured[],
  predicate: (values: readonly unknown[]) => boolean,
) {
  return !inputs.includes(MISSING) && predicate(inputs);
}

const records = (page: unknown): unknown[] => {
  const rows = at(page, 'records');
  return Array.isArray(rows) ? rows : [];
};
const count = (page: unknown, type: string) =>
  records(page).filter((row) => at(row, 'type') === type).length;
const userMessages = (page: unknown) =>
  records(page).filter(
    (row) => at(row, 'type') === 'user/message' && at(row, 'data', 'source', 'kind') === 'user',
  ).length;
// Projection fields wrap the raw `session/projections` value, which is null for an absent Session.
const presetOf = (projections: unknown) => at(projections, 'projections', 'values', 'agentPreset');
const accepted = (envelope: unknown) => at(envelope, 'ok') === true;

function questionA(steps: Steps): boolean {
  const inputs = [
    measured(steps, 'a1', 'page'),
    measured(steps, 'a2', 'pageBefore'),
    measured(steps, 'a2', 'prompt'),
    measured(steps, 'a2', 'pageAfter'),
    measured(steps, 'a2', 'projections'),
    measured(steps, 'a3', 'prompt'),
    measured(steps, 'a3', 'page'),
    measured(steps, 'a3', 'projections'),
    measured(steps, 'a3', 'adapter'),
  ];
  return holdsFrom(
    inputs,
    ([first, before, prompt, after, projections, resumed, page, latest, adapter]) => {
      const twoTurns = (history: unknown) =>
        userMessages(history) === 2 && count(history, 'turn/end') === 2;
      const readable = twoTurns(first) && twoTurns(before);
      const unchanged =
        userMessages(after) === userMessages(before) &&
        count(after, 'turn/start') === count(before, 'turn/start') &&
        count(after, 'agent-preset/selected') === count(before, 'agent-preset/selected');
      const continued =
        accepted(resumed) &&
        userMessages(page) === 3 &&
        count(page, 'turn/end') === 3 &&
        presetOf(latest) === DISABLED_EVENT &&
        at(adapter, 'preset') === DISABLED_EVENT;
      return (
        readable &&
        at(prompt, 'ok') === false &&
        unchanged &&
        presetOf(projections) === DISABLED_EVENT &&
        continued
      );
    },
  );
}

function questionB(steps: Steps): { holds: boolean; notes: string[] } {
  const baseline = measured(steps, 'b-baseline', 'bound');
  const notes =
    baseline !== MISSING && presetOf(baseline) !== 'office-slides'
      ? ['baseline-not-office-slides']
      : [];
  const holds = holdsFrom(
    [measured(steps, 'b-B', 'bound')],
    ([bound]) => presetOf(bound) === 'office-general',
  );
  return { holds, notes };
}

const subagentEnum = (adapter: unknown) =>
  at(adapter, 'subagent', 'properties', 'agent_preset', 'enum');
const toolNames = (adapter: unknown): unknown[] => {
  const tools = at(adapter, 'tools');
  return Array.isArray(tools) ? tools : [];
};

function questionC(steps: Steps): { holds: boolean; sessionCreationFailedWithStaleList: boolean } {
  const created = measured(steps, 'c-D', 'created');
  const holds = holdsFrom(
    [created, measured(steps, 'c-D', 'adapter'), measured(steps, 'c-E', 'adapter')],
    ([session, stale, filtered]) => {
      const choices = subagentEnum(filtered);
      return (
        accepted(session) &&
        Array.isArray(toolNames(stale)) &&
        !toolNames(stale).includes('subagent') &&
        Array.isArray(choices) &&
        choices.length === REMAINING.length &&
        REMAINING.every((id, index) => choices[index] === id)
      );
    },
  );
  return {
    holds,
    sessionCreationFailedWithStaleList: created !== MISSING && at(created, 'ok') === false,
  };
}

const CANDIDATES = ['blocks', 'api-session-error', 'slot'] as const;

/** The Session a1 created with office-event; (a)'s later boots and (d) reopen it. */
export function a1SessionId(steps: Steps): string | undefined {
  const sessionId = at(measured(steps, 'a1', 'created'), 'sessionId');
  return typeof sessionId === 'string' ? sessionId : undefined;
}

/** One (d) candidate shows the Chinese notice, no English error, decided from the global's id. */
export function candidateHolds(field: unknown, sessionId: string): boolean {
  const value =
    validField(field) && isRecord(field) && 'measured' in field ? field.measured : MISSING;
  if (value === MISSING) return false;
  const candidate = at(value, 'candidate');
  const visible = (dom: string) =>
    at(value, dom, 'notice', 'innerText') === true ||
    at(value, dom, 'notice', 'attribute') === true;
  const clean = (dom: string) => {
    const english = at(value, dom, 'english');
    return Array.isArray(english) && english.length === 0;
  };
  const decisions = at(value, 'state', 'decisions');
  const fromGlobal =
    Array.isArray(decisions) &&
    decisions.some((decision) => {
      const disabled = at(decision, 'disabledAgents');
      return (
        at(decision, 'sessionId') === sessionId &&
        at(decision, 'via') === candidate &&
        at(decision, 'source') === 'global' &&
        at(decision, 'agentPreset') === DISABLED_EVENT &&
        Array.isArray(disabled) &&
        disabled.includes(DISABLED_EVENT)
      );
    });
  return visible('dom') && clean('dom') && clean('domAfterSend') && fromGlobal;
}

function questionD(steps: Steps): { holds: boolean; candidate: string | null } {
  const sessionId = a1SessionId(steps);
  if (sessionId === undefined) return { holds: false, candidate: null };
  const held = CANDIDATES.find((name) => candidateHolds(steps.d?.[`candidate-${name}`], sessionId));
  return { holds: held !== undefined, candidate: held ?? null };
}

export interface ProbeVerdicts {
  readonly a: { readonly holds: boolean };
  readonly b: { readonly holds: boolean; readonly notes: readonly string[] };
  readonly c: { readonly holds: boolean; readonly sessionCreationFailedWithStaleList: boolean };
  readonly d: { readonly holds: boolean; readonly candidate: string | null };
  readonly e: { readonly holds: boolean };
}

export function probeVerdicts(steps: Steps): ProbeVerdicts {
  return {
    a: { holds: questionA(steps) },
    b: questionB(steps),
    c: questionC(steps),
    d: questionD(steps),
    e: {
      holds: holdsFrom([measured(steps, 'e', 'created')], ([created]) => accepted(created)),
    },
  };
}

/** Whether every field a question's verdict rests on is a valid observation. */
export function questionComplete(steps: Steps, question: Question): boolean {
  return evidenceProblems(steps, QUESTION_STEPS[question]).length === 0;
}

/** One `PROBE 11.1 (<x>) holds|does-not-hold` line per question whose evidence is complete. */
export function probeLines(verdicts: ProbeVerdicts, complete: (question: Question) => boolean) {
  return (['a', 'b', 'c', 'd', 'e'] as const)
    .filter(complete)
    .map((question) => {
      const verdict = verdicts[question].holds ? 'holds' : 'does-not-hold';
      return `PROBE 11.1 (${question}) ${verdict}\n`;
    })
    .join('');
}
