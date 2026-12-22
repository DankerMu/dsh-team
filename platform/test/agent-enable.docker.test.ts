import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { arch, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import {
  applyMigrations,
  openDatabase,
  readAgentSettings,
  writeAgentSettings,
} from '../src/db/index.ts';
import { generateManagedConfig } from '../src/managed-config/index.ts';
import type { ManagedComposition } from '../src/managed-config/index.ts';
import { agentStates, readAgentManifest } from '../src/plugin-catalog/index.ts';
import { record } from './docker-cleanup.ts';
import { answerText } from './native-history.ts';
import {
  collectComposition,
  execScript,
  lifecycleWebNetwork,
  migrationOverlayInput,
  parseJsonRecord,
} from './managed-policy-fixture.ts';
import { runUserImage, type UserImageLifecycle } from './user-image-fixture.ts';
import { webAddress } from './web-startup-fixture.ts';
import {
  capture,
  consoleErrors,
  domFacts,
  evaluate,
  MS,
  openSession,
  sendAttempt,
  until,
  withBrowser,
  withWeb,
} from './session-browser-fixture.ts';
import type { MappedPageHandle } from '../../scripts/probe-mapped-host.mjs';
import { isolatedBrowserRuntime } from '../../scripts/probe-browser-runtime.mjs';

type Row = Readonly<Record<string, unknown>>;
type AgentStates = ReturnType<typeof agentStates>;

const HOME = '/data/home';
// The 11.1 probe's deterministic adapter and RPC driver (`agent-disable-probe-host.mjs`).
const HOST_PATH = `${HOME}/agent-disable-probe-host.mjs`;
// Read as text and run inside the user image, never imported here.
const HOST_SOURCE = './agent-disable-probe-host.mjs';
const OFFICE_BUNDLE = '@dsh-team/office-agents';
// The adapter's delegation marker: its first answer delegates to office-slides.
const DELEGATE = 'agent-enable-delegate';
const SETTLED = 'Owned 11.1 probe turn settled.';
const OFFICE = [
  'office-general',
  'office-writer',
  'office-proofreader',
  'office-minutes',
  'office-report',
  'office-event',
  'office-data',
  'office-slides',
  'office-files',
  'office-knowledge',
];
// The step and boot evidence files, and the adapter log's lines (every model request on this home).
const ADAPTER_LOG = 'agent-disable-probe-adapter.jsonl';
const READ_BACK = `import { readdirSync, readFileSync } from 'node:fs';
const names = readdirSync('${HOME}').filter((name) => /^agent-disable-probe-(step|boot)-.+\\.json$/.test(name)).sort();
const parse = (text) => { try { return JSON.parse(text); } catch (error) { return { unreadable: String(error) }; } };
const read = (name) => { try { return parse(readFileSync('${HOME}/' + name, 'utf8')); } catch (error) { return { unreadable: String(error) }; } };
const adapter = () => { try { return readFileSync('${HOME}/${ADAPTER_LOG}', 'utf8').split('\\n').filter(Boolean).map(parse); } catch (error) { return error.code === 'ENOENT' ? [] : [{ unreadable: String(error) }]; } };
const files = { ...Object.fromEntries(names.map((name) => [name, read(name)])), '${ADAPTER_LOG}': adapter() };
process.stdout.write(JSON.stringify(files).replace(/[\\u0080-\\uffff]/g, (unit) => '\\\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')));`;
const CLOSE_BUNDLE = `import { readFileSync, writeFileSync } from 'node:fs';
const path = '${HOME}/profiles/web/package.json';
const manifest = JSON.parse(readFileSync(path, 'utf8'));
const before = manifest.dsh?.profile?.bundles;
if (!Array.isArray(before)) throw new Error('profile bundles unreadable');
const after = before.filter((name) => name !== '${OFFICE_BUNDLE}');
manifest.dsh.profile.bundles = after;
writeFileSync(path, JSON.stringify(manifest, null, 2) + '\\n');
process.stdout.write(JSON.stringify({ before, after }));`;

/** Saves `disabled` through the real store of a fresh file-backed database and projects it back. */
async function storedStates(disabled: readonly string[]): Promise<AgentStates> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-team-agent-enable-'));
  const database = openDatabase(join(dir, 'platform.db'));
  try {
    applyMigrations(database);
    const manifest = readAgentManifest();
    const ids = manifest.agents.map(({ id }) => id);
    writeAgentSettings(
      database,
      Object.fromEntries(ids.map((id) => [id, !disabled.includes(id)])),
      ids,
    );
    return agentStates(manifest, readAgentSettings(database));
  } finally {
    database.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** The generated overlay rows; only the model boundary is replaced by the probe adapter after it. */
function generatedRows(composition: ManagedComposition, address: string, states: AgentStates) {
  const generated = generateManagedConfig({
    ...migrationOverlayInput(composition),
    agentStates: states,
    admin: false,
    instanceAddress: address,
    defaultPermissionTier: 'yolo',
    modelSettings: {
      baseURL: 'http://127.0.0.1:9/v1',
      apiKeyEnv: 'DSH_TEAM_TEST_KEY',
      apiKeyConfigured: true,
      models: [{ name: 'fixture' }],
      defaultModel: 'fixture',
    },
  });
  if (generated.outcome !== 'configured') throw new Error('Missing owned agent overlay');
  const rows: unknown = JSON.parse(generated.content);
  if (!Array.isArray(rows)) throw new Error('Generated overlay is not a row list');
  return rows.map(record);
}

const MODEL_BOUNDARY: readonly Row[] = [
  { id: 'llm-pi-ai', disabled: true },
  { id: 'session-title-llm', disabled: true },
  { id: 'otel', disabled: true },
  { id: 'agent-default-model', config: { provider: 'agent-disable-probe', model: 'owned' } },
  { insert: [{ id: 'agent-disable-probe', name: HOST_PATH }] },
];

/**
 * One DSH boot on this run's home with the overlay generated from `disabled` and one step (`round`
 * unless `step.kind` names another); returns that step's fields and every read-back file. As the
 * orchestrator does (`start-catalog.ts`), the composition reads the office bundle as the employee's
 * only while an agent is disabled.
 */
async function round(
  lifecycle: UserImageLifecycle,
  label: string,
  disabled: readonly string[],
  step: Row,
  issue = 'issue806',
): Promise<{
  rows: Row[];
  composition: ManagedComposition;
  fields: Record<string, unknown>;
  files: Record<string, unknown>;
}> {
  const prefix = `dsh-team-test-${lifecycle.runId}-ae-${label}`;
  const host = readFileSync(new URL(HOST_SOURCE, import.meta.url), 'utf8');
  execScript(
    lifecycle,
    `${prefix}-install`,
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(HOST_PATH)}, ${JSON.stringify(host)});`,
  );
  const composition = await collectComposition(
    lifecycle,
    `${prefix}-compose`,
    [],
    disabled.length > 0 ? ['office-agents'] : [],
  );
  const network = lifecycleWebNetwork(lifecycle, `ae-${label}`);
  const rows = generatedRows(composition, webAddress(network), await storedStates(disabled));
  const base = `${HOME}/agent-disable-probe-base-${label}.json`;
  const content = JSON.stringify([...rows, ...MODEL_BOUNDARY]);
  execScript(
    lifecycle,
    `${prefix}-base`,
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(base)}, ${JSON.stringify(content)});`,
  );
  const plan = {
    label,
    address: webAddress(network),
    base,
    boots: [{ label, rows: [], steps: [{ kind: 'round', name: label, ...step }] }],
  };
  let failure: Error | undefined;
  try {
    execScript(lifecycle, prefix, `${host}\nawait runPlan(${JSON.stringify(plan)});`, network);
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
  }
  const files = parseJsonRecord(execScript(lifecycle, `${prefix}-read`, READ_BACK));
  const evidence = join(process.cwd(), '.run', issue);
  mkdirSync(evidence, { recursive: true });
  const report = { runId: lifecycle.runId, label, disabled, composition, files };
  writeFileSync(
    join(evidence, `agent-enable-${label}-${lifecycle.runId}.json`),
    JSON.stringify(report, null, 2),
  );
  if (failure !== undefined) throw failure;
  const fields = record(record(files[`agent-disable-probe-step-${label}.json`]).fields);
  return { rows, composition, fields, files };
}

/** A step field's measured value; a failed or not-applicable field fails the case with its reason. */
function measured(field: unknown): unknown {
  const value = record(field);
  if (!Object.hasOwn(value, 'measured')) throw new Error(`Unmeasured ${JSON.stringify(value)}`);
  return value.measured;
}
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const recordsOf = (page: unknown) => list(record(measured(page)).records).map(record);
const pageRecords = (fields: Record<string, unknown>) => recordsOf(fields.page);
const adapterTools = (fields: Record<string, unknown>) =>
  list(record(measured(fields.adapter)).tools);

// 17.1 (#809) readings of a1-a3's pages, projections, the adapter log and the generated overlay.
const typed = (records: readonly Row[], type: string) => records.filter((row) => row.type === type);
const kept = (records: readonly Row[]) =>
  records.filter((row) => row.type === 'user/message' || row.type === 'turn/end');
const kindOf = (value: unknown) =>
  typeof value === 'object' && value !== null && 'kind' in value ? value.kind : undefined;
const userTurns = (records: readonly Row[]) =>
  typed(records, 'user/message').filter((row) => kindOf(record(row.data).source) === 'user');
const answers = (records: readonly Row[]) =>
  typed(records, 'turn/end').map((end) => answerText(records, record(end.data).turn));
const presetOf = (field: unknown) =>
  record(record(record(measured(field)).projections).values).agentPreset;
const requests = (files: Record<string, unknown>, sessionId: unknown) =>
  list(files[ADAPTER_LOG])
    .map(record)
    .filter((row) => row.sessionId === sessionId);
const disabledPresets = (rows: readonly Row[]) =>
  rows.filter((row) => typeof row.id === 'string' && row.id.startsWith('preset-') && row.disabled);
const disabledAgents = (rows: readonly Row[]) =>
  rows
    .flatMap((row) => list(row.insert).map(record))
    .filter((entry) => entry.id === 'platform-nav')
    .map((entry) => record(entry.config).disabledAgents);

// 18.1 (#813): the employee-visible notice, and every English error text the page must not show.
const NOTICE = '该 Agent 已被管理员停用';
const ENGLISH = [
  'Unknown agent preset',
  'gateway/internal',
  'agent-preset/not-found',
  'resume failed',
];
/** `domFacts`' notice as rendered text or an attribute (a placeholder); its `html` does not count. */
const noticeVisible = (facts: unknown) => {
  const notice = record(record(facts).notice);
  return notice.innerText === true || notice.attribute === true;
};

/**
 * The 18.1 browser steps on a1's Session, each result recorded in `report` (and persisted) before
 * the next; nothing is asserted here.
 */
async function noticeSteps(
  browser: MappedPageHandle,
  sessionId: string,
  screenshot: string,
  step: (name: string, value: unknown) => void,
): Promise<void> {
  const { page } = browser;
  step('opened', await openSession(page, sessionId));
  const root = JSON.stringify(`[data-conversation-session="${sessionId}"]`);
  const history = async () =>
    record(
      await evaluate(
        page,
        `(() => { const root = document.querySelector(${root}); const turns = root ? [...root.querySelectorAll('[data-chat-turn]')] : []; return { settled: (root?.innerText ?? '').split(${JSON.stringify(SETTLED)}).length - 1, chatTurns: turns.length, chatTurnValues: [...new Set(turns.map((el) => el.getAttribute('data-chat-turn')))] }; })()`,
      ),
    );
  // openSession returns at the first rendered turn; a1's two answers may render after it.
  await until(async () => Number((await history()).settled) >= 2, MS);
  step('history', await history());
  const facts = async () => record(await domFacts(page, NOTICE, ENGLISH));
  await until(async () => noticeVisible(await facts()), 10_000);
  step('notice', await facts());
  step('screenshot', await capture(page, screenshot));
  step('send', await sendAttempt(page));
  const english = new Set<string>();
  let samples = 0;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    for (const hit of list((await facts()).english)) english.add(String(hit));
    samples += 1;
    await delay(250);
  }
  step('afterSend', { samples, english: [...english] });
  step('consoleErrors', consoleErrors(browser));
}

/**
 * 18.1 (#813): a separate Web start `a2w` with a2's composition and stored states on its own
 * address, the real generated overlay and the 17.1 model boundary, no test-owned client. The
 * evidence file holds every step's result before any assertion runs.
 */
async function disabledNotice(
  lifecycle: UserImageLifecycle,
  composition: ManagedComposition,
  sessionId: string,
): Promise<void> {
  const network = lifecycleWebNetwork(lifecycle, 'ae-a2w');
  const states = await storedStates(['office-event']);
  const generated = generatedRows(composition, webAddress(network), states);
  expect(disabledAgents(generated)).toEqual([['office-event']]);
  expect(disabledPresets(generated)).toEqual([{ id: 'preset-office-event', disabled: true }]);
  const evidence = join(process.cwd(), '.run', 'issue809');
  mkdirSync(evidence, { recursive: true });
  const report: Record<string, unknown> = { runId: lifecycle.runId, label: 'a2w', sessionId };
  const file = join(evidence, `agent-enable-a2w-${lifecycle.runId}.json`);
  const persist = () => {
    writeFileSync(file, JSON.stringify(report, null, 2));
  };
  const step = (name: string, value: unknown) => {
    report[name] = value;
    persist();
  };
  const screenshot = join(evidence, `agent-enable-disabled-notice-${lifecycle.runId}.png`);
  const container = `dsh-team-test-${lifecycle.runId}-ae-a2w`;
  const rows = [...generated, ...MODEL_BOUNDARY];
  try {
    await withWeb(lifecycle, container, network, rows, 'aeenablea2w0', (origin, cookie) =>
      withBrowser(isolatedBrowserRuntime(lifecycle.runId), origin, cookie, (browser) =>
        noticeSteps(browser, sessionId, screenshot, step),
      ),
    );
  } catch (error) {
    report.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    throw error;
  } finally {
    persist();
  }

  expect(report.opened).toBe(true);
  expect(Number(record(report.history).settled)).toBeGreaterThanOrEqual(2);
  expect(noticeVisible(report.notice)).toBe(true);
  expect(record(report.notice).english).toEqual([]);
  expect(record(report.send).clicked).toBe(false);
  expect(record(report.afterSend).english).toEqual([]);
  expect(report.consoleErrors).toEqual([]);
}

// 17.2 (#810) expected general config, built from the canonical patch rather than the generator.
const WEB_TOOL = '@deepseek-ai/dsh-tool-web';
const SUBAGENT_TOOL = '@deepseek-ai/dsh-tool-subagent';
const canonicalGeneral = (composition: ManagedComposition) =>
  record(
    list(composition.bundles[0]?.patch)
      .flatMap((row) => list(record(row).insert))
      .map(record)
      .find((entry) => entry.id === 'preset-office-general')?.config,
  );
/** Plugins without web tools, groups included (the generator input's `webToolsEnabled` is false). */
const withoutWeb = (plugins: unknown): Row[] =>
  list(plugins)
    .map(record)
    .filter((plugin) => plugin.name !== WEB_TOOL)
    .map((plugin) =>
      plugin.group === true ? { ...plugin, config: withoutWeb(plugin.config) } : plugin,
    );
const delegation = (config: Row) =>
  record(
    list(config.plugins)
      .map(record)
      .find((plugin) => plugin.name === SUBAGENT_TOOL)?.config,
  );
/** `config` with web tools removed and the delegation tool offering exactly `allowed`, no default. */
function delegatingTo(config: Row, allowed: readonly string[]): Row {
  const delegate = (tool: unknown) => ({
    ...Object.fromEntries(Object.entries(record(tool)).filter(([key]) => key !== 'agentPreset')),
    allowedAgentPresets: allowed,
  });
  const plugins = withoutWeb(config.plugins).map((plugin) =>
    plugin.name === SUBAGENT_TOOL ? { ...plugin, config: delegate(plugin.config) } : plugin,
  );
  return { ...config, plugins };
}

function inUserImage(label: string, use: (lifecycle: UserImageLifecycle) => Promise<void>) {
  if (platform() !== 'linux' || arch() !== 'x64')
    throw new Error('Docker verification requires the trusted giap-vps Linux amd64 environment');
  return runUserImage(
    'managed-policy',
    () => undefined,
    undefined,
    async (lifecycle) => {
      await use(lifecycle);
      return label;
    },
  );
}

it('removes a disabled office-slides from the preset list and the delegation enum and refuses a delegation to it', async () => {
  await inUserImage('slides', async (lifecycle) => {
    const { fields } = await round(lifecycle, 'a', ['office-slides'], {
      agentPreset: 'office-general',
      text: `${DELEGATE} a`,
    });

    const presets = list(record(measured(fields.list)).presets).map((row) => record(row).id);
    expect(presets).not.toContain('office-slides');
    expect(presets).toEqual(expect.arrayContaining(OFFICE.filter((id) => id !== 'office-slides')));
    const adapter = record(measured(fields.adapter));
    const enumeration = record(record(record(adapter.subagent).properties).agent_preset).enum;
    expect(enumeration).toEqual(
      OFFICE.filter((id) => id !== 'office-general' && id !== 'office-slides'),
    );
    const records = pageRecords(fields);
    const calls = records.filter(
      (row) => row.type === 'tool/call' && record(row.data).name === 'subagent',
    );
    expect(calls).toHaveLength(1);
    const call = record(calls[0]?.data);
    expect(JSON.parse(String(call.arguments))).toMatchObject({ agent_preset: 'office-slides' });
    const result = records.find(
      (row) =>
        row.type === 'tool/result' && record(record(row.data).message).toolCallId === call.callId,
    );
    expect(record(record(result?.data).message).isError).toBe(true);
    expect(measured(fields.children)).toEqual([]);
    expect(measured(fields.ended)).toBe(true);
  });
});

it('drops the delegation tool when every specialist is disabled and still completes a turn', async () => {
  await inUserImage('all', async (lifecycle) => {
    const specialists = OFFICE.filter((id) => id !== 'office-general');
    const { fields } = await round(lifecycle, 'b', specialists, {
      agentPreset: 'office-general',
      text: 'agent-enable b',
    });

    expect(measured(fields.created)).toMatchObject({ ok: true });
    expect(adapterTools(fields).length).toBeGreaterThan(0);
    expect(adapterTools(fields)).not.toContain('subagent');
    expect(measured(fields.ended)).toBe(true);
    const records = pageRecords(fields);
    expect(records.some((row) => row.type === 'turn/end')).toBe(true);
    expect(JSON.stringify(records)).toContain(SETTLED);
  });
});

it('reads the canonical office patch for a bundle the employee closed and still starts a working Session', async () => {
  await inUserImage('closed', async (lifecycle) => {
    const closed = parseJsonRecord(
      execScript(lifecycle, `dsh-team-test-${lifecycle.runId}-ae-c-profile`, CLOSE_BUNDLE),
    );
    expect(list(closed.after)).not.toContain(OFFICE_BUNDLE);
    expect(list(closed.before)).toContain(OFFICE_BUNDLE);

    const { rows, composition, fields } = await round(lifecycle, 'c', ['office-data'], {
      text: 'agent-enable c',
    });

    expect(composition.bundles.map(({ id, present }) => ({ id, present }))).toEqual([
      { id: 'office-agents', present: false },
    ]);
    expect(composition.bundles[0]?.patch.length).toBeGreaterThan(0);
    expect(composition.presets.map(({ id }) => id)).not.toContain('preset-office-general');
    expect(rows).toContainEqual({ id: 'preset-office-data', disabled: true });
    const general = rows.filter((row) => row.id === 'preset-office-general');
    expect(general.map((row) => Object.keys(row).sort())).toEqual([['config', 'id']]);
    expect(measured(fields.created)).toMatchObject({ ok: true });
    expect(measured(fields.ended)).toBe(true);
    expect(JSON.stringify(pageRecords(fields))).toContain(SETTLED);
  });
});

// The RPC send path is `session/prompt`, refused natively by DSH; between a2 and a3 a separate Web
// start `a2w` checks the Web page (18.1): the composer is blocked with the Chinese notice.
it('keeps a disabled office-event Session readable, refuses its RPC prompt and resumes it once re-enabled', async () => {
  await inUserImage('disabled-session', async (lifecycle) => {
    // Three containers on one home, each overlay generated from that boot's stored states.
    const first = await round(lifecycle, 'a1', [], { kind: 'a1', full: true }, 'issue809');
    const sessionId = record(measured(first.fields.created)).sessionId;
    expect(sessionId).toEqual(expect.any(String));
    expect(disabledPresets(first.rows)).toEqual([]);
    expect(disabledAgents(first.rows)).toEqual([[]]);
    const opened = recordsOf(first.fields.page);
    expect(userTurns(opened)).toHaveLength(2);
    expect(answers(opened)).toEqual([SETTLED, SETTLED]);
    expect(presetOf(first.fields.projections)).toBe('office-event');
    const selected = typed(opened, 'agent-preset/selected').length;
    const served = requests(first.files, sessionId);
    expect(served.map((row) => row.preset)).toEqual(['office-event', 'office-event']);

    const second = await round(
      lifecycle,
      'a2',
      ['office-event'],
      { kind: 'a2', full: true },
      'issue809',
    );
    expect(disabledPresets(second.rows)).toEqual([{ id: 'preset-office-event', disabled: true }]);
    expect(disabledAgents(second.rows)).toEqual([['office-event']]);
    const before = recordsOf(second.fields.pageBefore);
    expect(kept(before)).toEqual(kept(opened));
    expect(answers(before)).toEqual([SETTLED, SETTLED]);
    const refusal = record(measured(second.fields.prompt));
    expect(refusal.ok).toBe(false);
    const message: unknown = expect.stringContaining('Unknown agent preset: office-event');
    expect(record(refusal.error)).toMatchObject({ code: 'gateway/internal', message });
    expect(measured(second.fields.pageAfter)).toEqual(measured(second.fields.pageBefore));
    expect(typed(before, 'agent-preset/selected')).toHaveLength(selected);
    expect(presetOf(second.fields.projections)).toBe('office-event');
    expect(requests(second.files, sessionId)).toEqual(served);

    if (typeof sessionId !== 'string') throw new Error('a1 created no Session');
    await disabledNotice(lifecycle, second.composition, sessionId);

    const third = await round(lifecycle, 'a3', [], { kind: 'a3', full: true }, 'issue809');
    expect(disabledPresets(third.rows)).toEqual([]);
    expect(disabledAgents(third.rows)).toEqual([[]]);
    expect(measured(third.fields.prompt)).toMatchObject({ ok: true });
    const resumed = recordsOf(third.fields.page);
    expect(kept(resumed).slice(0, kept(opened).length)).toEqual(kept(opened));
    expect(userTurns(resumed)).toHaveLength(3);
    expect(answers(resumed)).toEqual([SETTLED, SETTLED, SETTLED]);
    expect(typed(resumed, 'agent-preset/selected')).toHaveLength(selected);
    expect(presetOf(third.fields.projections)).toBe('office-event');
    expect(measured(third.fields.adapter)).toMatchObject({ sessionId, preset: 'office-event' });
    expect(requests(third.files, sessionId).map((row) => row.preset)).toEqual([
      'office-event',
      'office-event',
      'office-event',
    ]);
  });
});

// 17.2 (#810): the employee closed the office bundle before this boot and re-ticks it at runtime
// (RPC `pluginManager/setBundleEnabled`); `agentPresets/list` stands in for the preset picker.
it('hides a disabled office-slides from a re-ticked office bundle and delegates only to the rest', async () => {
  await inUserImage('reticked', async (lifecycle) => {
    const closed = parseJsonRecord(
      execScript(lifecycle, `dsh-team-test-${lifecycle.runId}-ae-r-profile`, CLOSE_BUNDLE),
    );
    expect(list(closed.after)).not.toContain(OFFICE_BUNDLE);
    expect(list(closed.before)).toContain(OFFICE_BUNDLE);

    const step = {
      kind: 'session',
      bundle: OFFICE_BUNDLE,
      list: true,
      agentPreset: 'office-general',
      turn: true,
      full: true,
    };
    const { rows, composition, fields } = await round(
      lifecycle,
      'r',
      ['office-slides'],
      step,
      'issue810',
    );

    const specialists = OFFICE.filter((id) => id !== 'office-general');
    const allowed = specialists.filter((id) => id !== 'office-slides');
    expect(composition.bundles.map(({ id, present }) => ({ id, present }))).toEqual([
      { id: 'office-agents', present: false },
    ]);
    expect(composition.bundles[0]?.patch.length).toBeGreaterThan(0);
    expect(composition.presets.filter(({ id }) => id.startsWith('preset-office-'))).toEqual([]);
    expect(rows).toContainEqual({ id: 'preset-office-slides', disabled: true });
    const general = rows.filter((row) => row.id === 'preset-office-general');
    expect(general.map((row) => Object.keys(row).sort())).toEqual([['config', 'id']]);
    const config = record(general[0]?.config);
    const canonical = canonicalGeneral(composition);
    expect(delegation(canonical).allowedAgentPresets).toEqual(specialists);
    expect(delegation(config).allowedAgentPresets).toEqual(allowed);
    expect(delegation(config)).not.toHaveProperty('agentPreset');
    expect(config).toEqual(delegatingTo(canonical, allowed));

    expect(measured(fields.bundleEnabled)).toMatchObject({ ok: true });
    const presets = list(record(measured(fields.list)).presets).map((row) => record(row).id);
    expect(presets).not.toContain('office-slides');
    expect(presets).toEqual(expect.arrayContaining(['office-general', ...allowed]));
    const created = record(measured(fields.created));
    expect(created.ok).toBe(true);
    const sessionId = record(created.value).sessionId;
    expect(presetOf(fields.bound)).toBe('office-general');
    expect(measured(fields.ended)).toBe(true);
    expect(answers(recordsOf(fields.page))).toEqual([SETTLED]);
    const adapter = record(measured(fields.adapter));
    expect(adapter).toMatchObject({ sessionId, preset: 'office-general' });
    const enumeration = record(record(record(adapter.subagent).properties).agent_preset).enum;
    expect(enumeration).toEqual(allowed);
  });
});
