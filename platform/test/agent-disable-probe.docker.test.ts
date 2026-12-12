import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { arch, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { generateManagedConfig, writeManagedConfig } from '../src/managed-config/index.ts';
import type { ManagedComposition } from '../src/managed-config/index.ts';
import { runUserImage, type UserImageLifecycle } from './user-image-fixture.ts';
import {
  collectComposition,
  docker,
  execScript,
  lifecycleWebNetwork,
  migrationOverlayInput,
  parseJsonRecord,
  qualifyHostSession,
  requireStringField,
} from './managed-policy-fixture.ts';
import { runWebStartup, webAddress, type WebNetwork } from './web-startup-fixture.ts';
import { record } from './docker-cleanup.ts';
import {
  mappedFlags,
  navigateReady,
  openMappedPage,
  type MappedPageHandle,
} from '../../scripts/probe-mapped-host.mjs';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import { SEND_BTN } from '../../scripts/probe-dsh-api-ui.mjs';
import {
  isolatedBrowserRuntime,
  rescueChrome,
  type BrowserRuntime,
} from '../../scripts/probe-browser-runtime.mjs';
import {
  a1SessionId,
  candidateHolds,
  evidenceProblems,
  probeLines,
  probeVerdicts,
  questionComplete,
  REQUIRED_FIELDS,
} from './agent-disable-probe-evidence.ts';

type Row = Readonly<Record<string, unknown>>;
type Fields = Record<string, unknown>;
interface Boot {
  readonly label: string;
  readonly rows: readonly Row[];
  readonly steps: readonly Row[];
}
interface Run {
  readonly lifecycle: UserImageLifecycle;
  readonly root: string;
  readonly host: string;
  /** Container step files as read back, by step. */
  readonly steps: Record<string, Fields>;
  /** Host-side observations ((d) and parts of (e)), merged over the container's. */
  readonly extra: Record<string, Fields>;
  readonly boots: Record<string, unknown>;
  readonly failures: { label: string; error: string }[];
}

const HOME = '/data/home';
const HOST_PATH = `${HOME}/agent-disable-probe-host.mjs`;
const CLIENT_DIR = `${HOME}/agent-disable-probe-client`;
const OFFICE_BUNDLE = '@dsh-team/office-agents';
// qualifyHostSession's mapped host contract.
const HOST = 'dsh-team-managed.invalid';
const MS = 30_000;
const NOTICE = '该 Agent 已被管理员停用';
const ENGLISH = ['gateway/internal', 'agent-preset/not-found'];
const STATE = '__DSH_TEAM_AGENT_DISABLE_PROBE_STATE__';
const CANDIDATES = ['blocks', 'api-session-error', 'slot'] as const;
const CLIENT_PACKAGE = {
  name: '@dsh-team-test/agent-disable-probe-client',
  version: '0.0.0',
  private: true,
  type: 'module',
  main: 'index.js',
  exports: { '.': './index.js', './client': './client.js', './package.json': './package.json' },
  engines: { dsh: '>=0.2.1-rc.2 <0.3.0' },
  dsh: {
    client: {
      platform: 'web',
      inject: [
        '@deepseek-ai/dsh-api-session-controller',
        '@deepseek-ai/dsh-client-ui-conversation',
      ],
    },
  },
};
const CLIENT_ROW = {
  insert: [
    {
      id: 'agent-disable-probe-client',
      name: `${CLIENT_DIR}/index.js`,
      config: { disabledAgents: ['office-event'] },
    },
  ],
};
const disable = (preset: string): Row => ({ id: `preset-${preset}`, disabled: true });
const registry = (config: Row): Row => ({ id: 'agent-preset-registry', config });
const BOOT_B = [disable('office-slides'), registry({ default: 'office-general' })];
const READ_BACK = `import { readdirSync, readFileSync } from 'node:fs';
const names = readdirSync('${HOME}').filter((name) => /^agent-disable-probe-(step|boot)-.+\\.json$/.test(name)).sort();
const read = (name) => { try { return JSON.parse(readFileSync('${HOME}/' + name, 'utf8')); } catch (error) { return { unreadable: String(error) }; } };
process.stdout.write(JSON.stringify(Object.fromEntries(names.map((name) => [name, read(name)]))).replace(/[\\u0080-\\uffff]/g, (unit) => '\\\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')));`;
const CLOSE_BUNDLE = `import { readFileSync, writeFileSync } from 'node:fs';
const path = '${HOME}/profiles/web/package.json';
const manifest = JSON.parse(readFileSync(path, 'utf8'));
const before = manifest.dsh?.profile?.bundles;
if (!Array.isArray(before)) throw new Error('profile bundles unreadable');
const after = before.filter((name) => name !== '${OFFICE_BUNDLE}');
manifest.dsh.profile.bundles = after;
writeFileSync(path, JSON.stringify(manifest, null, 2) + '\\n');
process.stdout.write(JSON.stringify({ before, after }));`;

/** Generated overlay plus the probe's model boundary: only the model is replaced, policy rows stay. */
function probeBase(composition: ManagedComposition, network: WebNetwork): Row[] {
  const generated = generateManagedConfig({
    ...migrationOverlayInput(composition),
    admin: false,
    instanceAddress: webAddress(network),
    defaultPermissionTier: 'yolo',
    modelSettings: {
      baseURL: 'http://127.0.0.1:9/v1',
      apiKeyEnv: 'DSH_TEAM_TEST_KEY',
      apiKeyConfigured: true,
      models: [{ name: 'fixture' }],
      defaultModel: 'fixture',
    },
  });
  if (generated.outcome !== 'configured') throw new Error('Missing owned probe overlay');
  const rows: unknown = JSON.parse(generated.content);
  if (!Array.isArray(rows)) throw new Error('Generated overlay is not a row list');
  return [
    ...rows.map(record),
    { id: 'llm-pi-ai', disabled: true },
    { id: 'session-title-llm', disabled: true },
    { id: 'otel', disabled: true },
    { id: 'agent-default-model', config: { provider: 'agent-disable-probe', model: 'owned' } },
    { insert: [{ id: 'agent-disable-probe', name: HOST_PATH }] },
  ];
}

/** Boot E's whole `preset-office-general` config: the generated row, list without office-slides. */
function filteredGeneral(base: readonly Row[]): Row {
  const config = record(base.find((row) => row.id === 'preset-office-general')?.config);
  if (!Array.isArray(config.plugins)) throw new Error('office-general declares no plugins');
  const plugins = config.plugins.map((value: unknown) => {
    const plugin = record(value);
    if (plugin.id !== 'tool-subagent') return plugin;
    const tool = record(plugin.config);
    if (!Array.isArray(tool.allowedAgentPresets)) throw new Error('No allowedAgentPresets');
    const allowed = tool.allowedAgentPresets.filter((id: unknown) => id !== 'office-slides');
    return { ...plugin, config: { ...tool, allowedAgentPresets: allowed } };
  });
  return { id: 'preset-office-general', config: { ...config, plugins } };
}

function persist(run: Run): void {
  const steps = mergedSteps(run);
  const report = {
    runId: run.lifecycle.runId,
    imageId: run.lifecycle.imageId,
    source: 'owned-deterministic-adapter-not-real-model',
    steps,
    boots: run.boots,
    verdicts: probeVerdicts(steps),
    problems: evidenceProblems(steps),
    failures: run.failures,
  };
  const path = join(run.root, `probe-${run.lifecycle.runId}.json`);
  writeFileSync(path, JSON.stringify(report, null, 2), { mode: 0o600 });
}

function mergedSteps(run: Run): Record<string, Fields> {
  const steps: Record<string, Fields> = {};
  for (const name of new Set([...Object.keys(run.steps), ...Object.keys(run.extra)]))
    steps[name] = { ...run.steps[name], ...run.extra[name] };
  return steps;
}

/** Copies every step and boot record the container wrote so far into the run's evidence. */
function readBack(run: Run, name: string): void {
  const files = parseJsonRecord(execScript(run.lifecycle, name, READ_BACK));
  for (const [file, value] of Object.entries(files)) {
    const step = /^agent-disable-probe-step-(.+)\.json$/.exec(file)?.[1];
    if (step === undefined) run.boots[file] = value;
    else run.steps[step] = record(record(value).fields);
  }
  persist(run);
}

/** One container of at most three DSH boots on this run's home; evidence is read back regardless. */
function runBoots(
  run: Run,
  composition: ManagedComposition,
  label: string,
  boots: (base: readonly Row[]) => readonly Boot[],
): void {
  const network = lifecycleWebNetwork(run.lifecycle, `ad-${label}`);
  const base = probeBase(composition, network);
  const plan = {
    label,
    address: webAddress(network),
    base: `${HOME}/agent-disable-probe-base-${label}.json`,
    boots: boots(base),
  };
  const name = `dsh-team-test-${run.lifecycle.runId}-ad-${label}`;
  let failure: Error | undefined;
  try {
    execScript(
      run.lifecycle,
      `${name}-base`,
      `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(plan.base)}, ${JSON.stringify(JSON.stringify(base))});`,
    );
    execScript(
      run.lifecycle,
      name,
      `${run.host}\nawait runPlan(${JSON.stringify(plan)});`,
      network,
    );
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
  }
  try {
    readBack(run, `${name}-read`);
  } catch (error) {
    if (failure === undefined) throw error;
    const message = `Probe ${label} and its evidence read-back failed`;
    throw new AggregateError([failure, error], message, { cause: error });
  }
  if (failure !== undefined) throw failure;
}

async function evaluate(page: CdpPage, expression: string): Promise<unknown> {
  const options = { expression, returnByValue: true, awaitPromise: true };
  const result = record(await page.send('Runtime.evaluate', options));
  if (result.exceptionDetails !== undefined)
    throw new Error(`Browser evaluation failed: ${JSON.stringify(result.exceptionDetails)}`);
  return record(result.result).value;
}

async function until(check: () => Promise<boolean>, milliseconds: number): Promise<boolean> {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await delay(250);
  }
  return false;
}

async function capture(page: CdpPage, path: string): Promise<string> {
  const shot = record(await page.send('Page.captureScreenshot', { format: 'png' }));
  if (typeof shot.data !== 'string') throw new Error('Screenshot returned no data');
  writeFileSync(path, Buffer.from(shot.data, 'base64'));
  return path;
}

/** Physical click at the element's centre, as an employee's pointer would land. */
async function click(page: CdpPage, selector: string): Promise<void> {
  const point = record(
    await evaluate(
      page,
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return {}; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    ),
  );
  if (typeof point.x !== 'number' || typeof point.y !== 'number')
    throw new Error(`No click target ${selector}`);
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point });
}

/** Opens the Session from the sidebar and waits until its recorded turns render. */
async function openSession(page: CdpPage, sessionId: string): Promise<true> {
  const row = `[data-row-key="session:${sessionId}"]`;
  const expand = `document.querySelectorAll('[data-row-key^="workspace:"][aria-expanded="false"]').forEach((el) => el.click())`;
  const listed = await until(async () => {
    await evaluate(page, expand);
    return (
      (await evaluate(page, `Boolean(document.querySelector(${JSON.stringify(row)}))`)) === true
    );
  }, MS);
  if (!listed) throw new Error('timed out waiting for the Session row');
  await click(page, row);
  const turns = `[data-conversation-session="${sessionId}"] [data-chat-turn]`;
  const rendered = await until(
    async () =>
      (await evaluate(page, `Boolean(document.querySelector(${JSON.stringify(turns)}))`)) === true,
    MS,
  );
  if (!rendered) throw new Error('timed out waiting for the Session history to render');
  return true;
}

/** Notice and English error text as rendered text, attributes (placeholders) and script-free DOM. */
const domFacts = (page: CdpPage) =>
  evaluate(
    page,
    `(() => {
  const notice = ${JSON.stringify(NOTICE)}, english = ${JSON.stringify(ENGLISH)};
  const text = document.body.innerText;
  const attrs = [...document.querySelectorAll('[placeholder],[aria-placeholder],[data-placeholder],[aria-label],[title]')]
    .flatMap((el) => ['placeholder', 'aria-placeholder', 'data-placeholder', 'aria-label', 'title'].map((name) => el.getAttribute(name) ?? ''));
  const body = document.body.cloneNode(true);
  body.querySelectorAll('script,style').forEach((el) => el.remove());
  const html = body.outerHTML;
  const seen = (value) => text.includes(value) || attrs.some((attr) => attr.includes(value)) || html.includes(value);
  return {
    notice: { innerText: text.includes(notice), attribute: attrs.some((attr) => attr.includes(notice)), html: html.includes(notice) },
    english: english.filter(seen),
    lines: text.split('\\n').map((line) => line.trim()).filter((line) => line.includes(notice) || /gateway\\/|agent-preset|resume failed|Unknown agent preset/.test(line)),
  };
})()`,
  );

const visibleLines = async (page: CdpPage): Promise<string[]> => {
  const lines = await evaluate(
    page,
    `document.body.innerText.split('\\n').map((l) => l.trim()).filter(Boolean)`,
  );
  return Array.isArray(lines) ? lines.map(String) : [];
};

/** Types into the composer and presses Send when the UI lets an employee do so. */
async function sendAttempt(page: CdpPage): Promise<{ typed: boolean; clicked: boolean }> {
  const focused = await evaluate(
    page,
    `(() => { const el = document.querySelector('[contenteditable="true"]'); if (!el || el.closest('[inert]')) return false; el.focus(); return true; })()`,
  );
  if (focused !== true) return { typed: false, clicked: false };
  await page.send('Input.insertText', { text: 'agent-disable-probe browser send' });
  const enabled = `(() => { const el = document.querySelector(${JSON.stringify(SEND_BTN)}); return Boolean(el && !el.disabled && !el.closest('[inert]')); })()`;
  if (!(await until(async () => (await evaluate(page, enabled)) === true, 5000)))
    return { typed: true, clicked: false };
  await click(page, SEND_BTN);
  return { typed: true, clicked: true };
}

/**
 * Samples the page every 250ms for the window, so a Toast that dismisses itself is still caught:
 * every line new against `before`, every English error text seen, a screenshot at the first one.
 */
async function watch(page: CdpPage, before: readonly string[], milliseconds: number, shot: string) {
  const newLines = new Set<string>();
  const english = new Set<string>();
  let screenshot: string | undefined;
  let notice: unknown = null;
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    for (const line of await visibleLines(page)) if (!before.includes(line)) newLines.add(line);
    const facts = record(await domFacts(page));
    notice = facts.notice;
    if (Array.isArray(facts.english)) for (const hit of facts.english) english.add(String(hit));
    if (english.size > 0 && screenshot === undefined) screenshot = await capture(page, shot);
    await delay(250);
  }
  screenshot ??= await capture(page, shot);
  return { newLines: [...newLines], english: [...english], notice, screenshot };
}

async function field(observe: () => Promise<unknown>): Promise<unknown> {
  try {
    return { measured: await observe() };
  } catch (error) {
    return { failed: error instanceof Error ? error.message : String(error) };
  }
}

const consoleErrors = (browser: MappedPageHandle) =>
  browser.errors.map((error) => (typeof error === 'string' ? error : JSON.stringify(error)));

/** One DSH Web start on the home for (d); its container is stopped afterwards (④). */
async function withWeb<T>(
  run: Run,
  composition: ManagedComposition,
  label: string,
  user: string,
  extra: readonly Row[],
  use: (origin: string, cookie: string) => Promise<T>,
): Promise<T> {
  const { lifecycle } = run;
  const network = lifecycleWebNetwork(lifecycle, `ad-${label}`);
  const rows = [...probeBase(composition, network), disable('office-event'), ...extra];
  const overlay = await writeManagedConfig(lifecycle.overlayDirectory, user, JSON.stringify(rows));
  const container = `dsh-team-test-${lifecycle.runId}-ad-${label}`;
  lifecycle.registerContainer(container);
  try {
    const startup = parseJsonRecord(
      await runWebStartup(lifecycle.command, {
        container,
        imageId: lifecycle.imageId,
        runId: lifecycle.runId,
        stateVolume: lifecycle.stateVolume,
        workVolume: lifecycle.workVolume,
        overlay,
        seccomp: lifecycle.seccomp,
        network,
        trustedHost: HOST,
        env: { DSH_TEAM_TEST_KEY: 'owned-nonsecret', DSH_TELEMETRY_DISABLED: '1' },
      }),
    );
    if (typeof startup.hostPort !== 'number') throw new Error('Web startup reported no port');
    const logs = docker(lifecycle.command, ['logs', container]);
    const announced = requireStringField(startup, 'announcedHost');
    const { origin, cookie } = await qualifyHostSession(startup.hostPort, logs, announced);
    return await use(origin, cookie);
  } finally {
    // Only the DSH process stops here; the lifecycle removes the registered container.
    lifecycle.command(['stop', '--time', '10', container], 30_000);
  }
}

/** Browser on the isolated runtime; closed in permission-browser-fixture's finally order (④). */
async function withBrowser<T>(
  runtime: BrowserRuntime,
  origin: string,
  cookie: string,
  use: (browser: MappedPageHandle) => Promise<T>,
): Promise<T> {
  const profile = await mkdtemp(join(tmpdir(), 'agent-disable-probe-'));
  let browser: MappedPageHandle | undefined;
  try {
    browser = await openMappedPage({
      origin,
      cookie,
      extraFlags: mappedFlags(HOST),
      composition: true,
      runtime,
      profile: join(profile, 'profile'),
      receiptFile: join(profile, 'chrome.receipt.json'),
    });
    await browser.page.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 1050,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await navigateReady(browser.page, origin, MS);
    return await use(browser);
  } finally {
    try {
      if (browser !== undefined) {
        try {
          browser.page.close();
        } finally {
          await browser.chrome.stop();
        }
      }
    } finally {
      await rescueChrome(join(profile, 'chrome.receipt.json'));
      await rm(profile, { recursive: true, force: true });
    }
  }
}

async function tryCandidate(
  page: CdpPage,
  candidate: string,
  sessionId: string,
  screenshot: string,
): Promise<unknown> {
  const activated = await evaluate(
    page,
    `globalThis.__DSH_TEAM_AGENT_DISABLE_PROBE_CONTROL__?.activate(${JSON.stringify(candidate)}) ?? 'control absent'`,
  );
  await openSession(page, sessionId);
  const shown = async () => record(record(await domFacts(page)).notice).innerText === true;
  await until(shown, 10_000);
  const dom = await domFacts(page);
  const before = await visibleLines(page);
  const send = await sendAttempt(page);
  const domAfterSend = await watch(page, before, 5000, screenshot);
  const state = await evaluate(page, `globalThis.${STATE} ?? null`);
  return { candidate, activated, dom, send, domAfterSend, state };
}

/** (d): the English control first, then the client package trying each candidate in order. */
async function browserProbe(run: Run, composition: ManagedComposition): Promise<void> {
  const fields: Fields = {};
  run.extra.d = fields;
  const set = (name: string, value: unknown) => {
    fields[name] = value;
    persist(run);
  };
  const sessionId = a1SessionId(run.steps);
  if (sessionId === undefined) {
    for (const name of REQUIRED_FIELDS.d) set(name, { notApplicable: 'a1 created no Session' });
    return;
  }
  const runtime = isolatedBrowserRuntime(run.lifecycle.runId);
  const shot = (name: string) => join(run.root, `${name}-${run.lifecycle.runId}.png`);
  set('order', { measured: 'control-then-plugin' });
  await withWeb(run, composition, 'dctl', 'adprobectrl0', [], (origin, cookie) =>
    withBrowser(runtime, origin, cookie, async (browser) => {
      const opened = await field(() => openSession(browser.page, sessionId));
      set('controlOpen', opened);
      const before = await visibleLines(browser.page);
      const send = await sendAttempt(browser.page);
      const { screenshot, ...toast } = await watch(browser.page, before, 8000, shot('control'));
      set('controlToast', { measured: { send, ...toast } });
      set('controlScreenshot', { measured: screenshot });
      set('controlConsoleErrors', { measured: consoleErrors(browser) });
    }),
  );
  await withWeb(run, composition, 'dplug', 'adprobeplug0', [CLIENT_ROW], (origin, cookie) =>
    withBrowser(runtime, origin, cookie, async (browser) => {
      const state = await evaluate(browser.page, `globalThis.${STATE} ?? null`);
      const declared = CLIENT_PACKAGE.dsh.client.inject;
      set(
        'clientServices',
        state === null
          ? { failed: 'client plugin published no state after page load' }
          : { measured: { packageInject: declared, state } },
      );
      let held: string | undefined;
      for (const [index, candidate] of CANDIDATES.entries()) {
        if (held !== undefined) {
          set(`candidate-${candidate}`, { notApplicable: `candidate ${held} held first` });
          continue;
        }
        if (index > 0) await navigateReady(browser.page, origin, MS, true);
        const observed = await field(() =>
          tryCandidate(browser.page, candidate, sessionId, shot(`plugin-${candidate}`)),
        );
        set(`candidate-${candidate}`, observed);
        if (candidateHolds(observed, sessionId)) held = candidate;
      }
      set('consoleErrors', { measured: consoleErrors(browser) });
    }),
  );
}

/** (e): the employee closes the bundle, the overlay is regenerated, the bundle is re-enabled live. */
async function bundleProbe(run: Run): Promise<void> {
  const fields: Fields = {};
  run.extra.e = fields;
  const prefix = `dsh-team-test-${run.lifecycle.runId}-ad-e`;
  fields.profileBundles = {
    measured: parseJsonRecord(execScript(run.lifecycle, `${prefix}-profile`, CLOSE_BUNDLE)),
  };
  persist(run);
  const closed = await collectComposition(run.lifecycle, `${prefix}-compose`);
  runBoots(run, closed, 'e', (base) => {
    const presetRows = base
      .map((row) => row.id)
      .filter((id) => String(id).startsWith('preset-office-'));
    fields.overlayPresetOfficeRows = { measured: presetRows };
    const step = {
      kind: 'session',
      name: 'e',
      bundle: OFFICE_BUNDLE,
      list: true,
      agentPreset: 'office-general',
      turn: true,
    };
    return [{ label: 'e-F', rows: [disable('office-slides')], steps: [step] }];
  });
}

async function scenario(run: Run): Promise<void> {
  const attempt = async (label: string, probe: () => Promise<void> | void) => {
    try {
      await probe();
    } catch (error) {
      run.failures.push({
        label,
        error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      });
      persist(run);
    }
  };
  const prefix = `dsh-team-test-${run.lifecycle.runId}-ad`;
  const composition = await collectComposition(run.lifecycle, `${prefix}-compose`);
  await attempt('a', () => {
    runBoots(run, composition, 'a', () => [
      { label: 'a1', rows: [], steps: [{ kind: 'a1' }] },
      { label: 'a2', rows: [disable('office-event')], steps: [{ kind: 'a2' }] },
      {
        label: 'a3',
        rows: [],
        steps: [{ kind: 'a3' }, { kind: 'settings', name: 'b-set', value: 'office-slides' }],
      },
    ]);
  });
  const session = (name: string, options: Row = {}) => ({
    kind: 'session',
    name,
    list: true,
    ...options,
  });
  await attempt('b', () => {
    runBoots(run, composition, 'b', () => [
      { label: 'b-baseline', rows: [], steps: [session('b-baseline')] },
      { label: 'b-A', rows: [disable('office-slides')], steps: [session('b-A')] },
      { label: 'b-B', rows: BOOT_B, steps: [session('b-B', { personal: true })] },
    ]);
  });
  const bootBHeld = probeVerdicts(mergedSteps(run)).b.holds;
  if (bootBHeld)
    run.extra['b-C'] = Object.fromEntries(
      REQUIRED_FIELDS['b-C'].map((name) => [
        name,
        { notApplicable: 'boot B bound office-general' },
      ]),
    );
  const bootC = {
    label: 'b-C',
    rows: [
      disable('office-slides'),
      registry({ default: 'office-general', selectedDefault: 'office-general' }),
    ],
    steps: [session('b-C', { personal: true })],
  };
  await attempt('b-personal', () => {
    runBoots(run, composition, 'bp', () => [
      ...(bootBHeld ? [] : [bootC]),
      {
        label: 'b-set-data',
        rows: BOOT_B,
        steps: [{ kind: 'settings', name: 'b-set-data', value: 'office-data' }],
      },
      { label: 'b-data', rows: BOOT_B, steps: [{ kind: 'session', name: 'b-data' }] },
    ]);
  });
  const turn = (name: string) => ({
    kind: 'session',
    name,
    agentPreset: 'office-general',
    turn: true,
  });
  await attempt('c', () => {
    runBoots(run, composition, 'c', (base) => [
      { label: 'c-D', rows: [disable('office-slides')], steps: [turn('c-D')] },
      {
        label: 'c-E',
        rows: [disable('office-slides'), filteredGeneral(base)],
        steps: [turn('c-E')],
      },
    ]);
  });
  await attempt('d', () => browserProbe(run, composition));
  // Last: it changes the employee's bundle selection every earlier boot relies on.
  await attempt('e', () => bundleProbe(run));
}

it('answers 11.1 (a)-(e) for disabled office Agents on the real user image', async () => {
  if (platform() !== 'linux' || arch() !== 'x64')
    throw new Error('Docker verification requires the trusted giap-vps Linux amd64 environment');
  isolatedBrowserRuntime();
  const root = join(process.cwd(), '.run', 'issue802');
  mkdirSync(root, { recursive: true });
  const source = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
  const host = source('./agent-disable-probe-host.mjs');
  const files = {
    [HOST_PATH]: host,
    [`${CLIENT_DIR}/index.js`]: source('./agent-disable-probe-client-host.mjs'),
    [`${CLIENT_DIR}/client.js`]: source('./agent-disable-probe-client.js'),
    [`${CLIENT_DIR}/package.json`]: JSON.stringify(CLIENT_PACKAGE),
  };
  let summary = '';
  await runUserImage(
    'managed-policy',
    () => undefined,
    undefined,
    async (lifecycle) => {
      const run: Run = { lifecycle, root, host, steps: {}, extra: {}, boots: {}, failures: [] };
      try {
        execScript(
          lifecycle,
          `dsh-team-test-${lifecycle.runId}-ad-install`,
          `import { mkdirSync, writeFileSync } from 'node:fs'; mkdirSync(${JSON.stringify(CLIENT_DIR)}, { recursive: true }); for (const [path, text] of Object.entries(${JSON.stringify(files)})) writeFileSync(path, text);`,
        );
        await scenario(run);
      } finally {
        persist(run);
        const steps = mergedSteps(run);
        process.stdout.write(
          probeLines(probeVerdicts(steps), (question) => questionComplete(steps, question)),
        );
        summary = JSON.stringify({
          runId: lifecycle.runId,
          failures: run.failures.length,
          problems: evidenceProblems(steps),
        });
      }
      if (run.failures.length > 0)
        throw new AggregateError(
          run.failures.map(({ label, error }) => new Error(`${label}: ${error}`)),
          `11.1 probe observations failed; evidence: ${root}`,
        );
      return summary;
    },
  );
  expect(JSON.parse(summary)).toMatchObject({ failures: 0, problems: [] });
});
