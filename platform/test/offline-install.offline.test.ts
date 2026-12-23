// #830 30.2: the offline install proof on giap-vps (pnpm lane:vps:offline). One install by
// docs/INSTALL.md's commands, then one `it` per evidence in order; a later one depends on earlier
// state and fails with 前置未完成 when that state is missing, never skipped. In order: the
// document, image identity, fonts, the first instance start with a real model turn under the
// egress audit, the model-unreachable phase with the page checks, and no pull. Nothing written
// to the step log carries a secret.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { isolatedBrowserRuntime } from '../../scripts/probe-browser-runtime.mjs';
import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import { evaluate, physicalClick } from '../../scripts/probe-permission-ui.mjs';
import { instanceAddressLayout } from '../src/orchestrator/index.ts';
import {
  openExplorer,
  openFromExplorer,
  withSidebarBrowser,
} from './better-sidebar-browser-fixture.mjs';
import { registerDeploymentEmployee } from './deployment-account-fixture.ts';
import { output } from './docker-cleanup.ts';
import { CANARY, captureDestinations, probeCapturePrivilege } from './egress-capture.ts';
import type { DestinationCapture, DestinationRecord } from './egress-capture.ts';
import {
  editorFrame,
  editorProbe,
  editorReady,
  hintsFrame,
  KB_DATASETS,
  KB_ENTRY,
  KB_ENTRY_TARGET,
  KB_PAGE,
  pageFacts,
  panelProbe,
  panelSettled,
} from './office-dom-selectors.ts';
import {
  ADMIN_COMMAND,
  admitOfflineHost,
  documentedArgv,
  INSTALL_COMMAND,
  START_COMMAND,
} from './offline-deployment-fixture.ts';
import type { OfflineDeployment, OfflineHost, PackageImage } from './offline-deployment-fixture.ts';
import {
  answeredAddresses,
  announcedAt,
  attachedSubnets,
  auditDestinations,
  containerStartArgs,
  eventTimeMs,
  extServerAddresses,
  extServersLine,
  fontDifferences,
  fontListingArgs,
  fontMountProblems,
  getentAddresses,
  imageEventArgs,
  imageIdMatches,
  ipamGateway,
  judgeImageEvents,
  networkAddresses,
  openEventStream,
  packageFonts,
  parseFontListing,
  placeholderQueries,
  placeholderReplies,
  replyPairs,
  telemetryFlag,
  turnOutcome,
  unreachableProblems,
  upstreamEntries,
} from './offline-install-evidence.ts';
import type { EventStream } from './offline-install-evidence.ts';
import { mappedSessionRpc, sessionEvents, startOwnedTurn } from './owned-completion-fixture.ts';
import type { SessionRpc } from './owned-completion-fixture.ts';
import { withRealModelKey, type ModelKeyReport } from './offline-model-key.ts';
import { assertDocxReadback, offlineDocxScript } from './user-image-fixture.ts';
import { processScript } from './web-startup-fixture.ts';

const MODEL = { baseURL: 'https://www.dmxapi.cn/v1', name: 'deepseek-v4.1-flash' };
const MODEL_HOST = new URL(MODEL.baseURL).hostname;
// Configured whenever the real key is not needed: without an explicit key the platform would keep
// the last one. The real key is configured only around the proof turn (offline-model-key.ts).
const PLACEHOLDER_KEY = 'offline-placeholder-key';
// The model-unreachable phase (TEST-NET-1, RFC 5737).
const UNREACHABLE = { baseURL: 'http://192.0.2.1/v1', entry: '192.0.2.1:80/tcp' };
// An unresolvable placeholder (RFC 2606): the instance must never ask any registry.
const PLUGIN_SOURCE = 'http://npm-mirror.offline.invalid/';
const PLACEHOLDER_HOST = new URL(PLUGIN_SOURCE).hostname;
const ADMIN_EMAIL = 'administrator@offline.example.test';
const EMPLOYEE_EMAIL = 'employee@offline.example.test';
// Per run and never logged: the platform port is reachable from the host's network.
const EMPLOYEE_PASSWORD = randomUUID();
const PLATFORM = 'dsh-team-platform';
const DOCUMENT_SERVER = 'dsh-team-documentserver';
const DOCUMENT_SERVER_NET = 'dsh-team-documentserver-net';
const PROOF_NAME = 'offline-proof.txt';
const PROOF_PATH = `/data/work/${PROOF_NAME}`;
// offlineDocxScript's file.
const DOCX_NAME = 'offline.docx';
// The size and sha256 of the file named by the first argument, or null; run as uid 1001.
const DIGEST = `const { createHash } = require('node:crypto'); const { readFileSync } = require('node:fs'); let facts = null; try { const data = readFileSync(process.argv[1]); facts = { size: data.length, sha256: createHash('sha256').update(data).digest('hex') }; } catch {} process.stdout.write(JSON.stringify(facts));`;
const PAGE_SELECTORS = {
  hints: hintsFrame(DOCX_NAME),
  editor: editorFrame(DOCX_NAME),
  knowledgeEntry: KB_ENTRY,
  knowledgePage: KB_PAGE,
  knowledgeList: KB_DATASETS,
};
const COMPOSE_CONTAINERS = [
  'dsh-team-documentserver',
  'dsh-team-documentserver-net',
  'dsh-team-platform',
];
const WEB_READY = 'dsh web: http';
// Hook defaults are 10 s: setup is admission, about 2 GB of docker load, compose up, the Document
// Server's up to 8 min to healthy and the administrator; cleanup drains and removes everything.
const SETUP_MS = 20 * 60_000;
const CLEANUP_MS = 10 * 60_000;
// The first window spans the instance start, its readings and the model turn (PROOF_TURN_MS).
const CAPTURE_SECONDS = 900;
// Bounds are about ten times lane o830f's measurements, with floors for a swapping host: start
// event and running within seconds, workbench 3.5 s, files 0.2 s, editor 3.7 s, panel 0.8 s, the
// unreachable turn 79.8 s. The unreachable capture holds RUNNING_MS, the docker reads (30 s each,
// about 5 of them), the page checks (the sidebar fixture's eight 30 s waits and the browser
// launch, about 270 s, plus EDITOR_MS and PANEL_MS) and the turn: about 1,300 s at worst, below
// its 1,800 s bound; the whole case adds the prerequisite, the DOCX, START_EVENT_MS and the
// stop, about 1,500 s, below the offline project's 1,800 s case bound.
const UNREACHABLE_CAPTURE_SECONDS = 1800;
const START_EVENT_MS = 60_000;
const RUNNING_MS = 120_000;
const PROOF_TURN_MS = 300_000;
const UNREACHABLE_TURN_MS = 600_000;
const EDITOR_MS = 120_000;
const PANEL_MS = 30_000;
// Bounded step-log evidence: the raw image events on a shared daemon.
const RAW_EVENTS = 200;

const log = (step: string, facts: Record<string, unknown>) => {
  process.stdout.write(`offline-install ${JSON.stringify({ step, ...facts })}\n`);
};
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface Employee {
  readonly id: string;
  readonly cookie: string;
  readonly email: string;
}
type TurnStart = Awaited<ReturnType<typeof startOwnedTurn>>;
interface Context {
  readonly host: OfflineHost;
  readonly deployment: OfflineDeployment;
  readonly employee: Employee;
}

interface State {
  host?: OfflineHost;
  images?: readonly PackageImage[];
  /** Tags present before the install with their recorded image ID. */
  presentBefore?: readonly string[];
  deployment?: OfflineDeployment;
  events?: EventStream;
  /** The administrator's session. */
  cookie?: string;
  employee?: Employee;
  /** The proof file's contents, once read back in the instance. */
  proof?: string;
}
const state: State = {};
const completed = new Set<string>();
const failures = new Map<string, string>();
let diagnosed = false;

/** Runs one named step; a failure is logged with the deployment's diagnostics, then rethrown. */
async function step<T>(name: string, run: () => Promise<T> | T): Promise<T> {
  try {
    const value = await run();
    completed.add(name);
    return value;
  } catch (error) {
    failures.set(name, message(error));
    log(name, { failed: message(error) });
    if (!diagnosed && state.host !== undefined) {
      diagnosed = true;
      log('diagnostics', { text: state.host.diagnostics([process.env.DMXAPI_KEY ?? '']) });
    }
    throw error;
  }
}

function prerequisite(...names: string[]): void {
  for (const name of names)
    if (!completed.has(name)) {
      const cause = failures.get(name);
      throw new Error(`前置未完成: ${name}${cause === undefined ? '' : ` (${cause})`}`);
    }
}

function installed() {
  const { host, deployment, images } = state;
  if (host === undefined || deployment === undefined || images === undefined)
    throw new Error('前置未完成: install');
  return { host, deployment, images };
}

const read = (host: OfflineHost, args: string[], timeout = 30_000) =>
  output(host.command(args, timeout), args).trim();
const role = (images: readonly PackageImage[], name: PackageImage['role']) => {
  const image = images.find((candidate) => candidate.role === name);
  if (image === undefined) throw new Error(`images.json lacks ${name}`);
  return image;
};

async function api(
  base: string,
  path: string,
  init: { cookie?: string; method?: string; body?: unknown },
) {
  return fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      origin: base,
      ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

/** A platform login's session cookie. */
async function login(base: string, email: string, password: string): Promise<string> {
  const response = await api(base, '/_platform/api/login', {
    method: 'POST',
    body: { email, password },
  });
  expect(response.status).toBe(200);
  await response.arrayBuffer();
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  if (cookie === undefined) throw new Error('platform session missing');
  return cookie;
}

/** PUT model-config with `apiKey`; the answer never echoes the key and reports one configured. */
async function configureModel(base: string, cookie: string, baseURL: string, apiKey: string) {
  const configured = await api(base, '/_platform/api/admin/model-config', {
    cookie,
    method: 'PUT',
    body: { baseURL, models: [{ name: MODEL.name }], defaultModel: MODEL.name, apiKey },
  });
  const text = await configured.text();
  expect(configured.status).toBe(200);
  expect(text.includes(apiKey)).toBe(false);
  expect(JSON.parse(text)).toMatchObject({ baseURL, apiKeyConfigured: true });
}

/** The administrator restarts the employee's instance; it starts over with the current settings. */
async function restartInstance(base: string, cookie: string, userId: string) {
  const path = `/_platform/api/admin/instances/${userId}/restart`;
  const restarted = await api(base, path, { cookie, method: 'POST', body: {} });
  expect(restarted.status).toBe(200);
  await restarted.arrayBuffer();
}

/**
 * No stop route exists: disabling the account retires its instance and removes the container
 * (lifecycle.stop, stop.ts), and a disabled account cannot start another.
 */
async function disableAccount(base: string, cookie: string, userId: string) {
  const path = `/_platform/api/admin/users/${userId}/status`;
  const body = { status: 'disabled' };
  expect((await api(base, path, { cookie, method: 'PUT', body })).status).toBe(204);
}

/**
 * The administrator by the documented PTY command, logged in, then the offline settings. The
 * model gets its real address and name with the placeholder key: the real key would otherwise be
 * configured, on a port published on every host interface, for the whole run.
 */
async function administer(host: OfflineHost, deployment: OfflineDeployment) {
  const password = randomUUID();
  host.createAdministrator(deployment, ADMIN_EMAIL, password);
  const { base } = deployment;
  const cookie = await login(base, ADMIN_EMAIL, password);
  const sources = { pluginRegistries: [PLUGIN_SOURCE], registryProbeEnabled: false };
  const saved = await api(base, '/_platform/api/admin/plugin-sources', {
    cookie,
    method: 'PUT',
    body: sources,
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject(sources);
  const tools = await api(base, '/_platform/api/admin/web-tools', { cookie });
  expect(tools.status).toBe(200);
  expect(await tools.json()).toMatchObject({ webToolsEnabled: false });
  await configureModel(base, cookie, MODEL.baseURL, PLACEHOLDER_KEY);
  return cookie;
}

// `free -m` with a minimal environment: this process holds DMXAPI_KEY.
const freeMemory = () =>
  spawnSync('free', ['-m'], {
    encoding: 'utf8',
    timeout: 30_000,
    env: { PATH: '/usr/bin:/bin' },
  }).stdout.trim();

const spawnDocker = (host: OfflineHost, args: string[]) =>
  spawn('docker', args, { env: host.environment, stdio: ['ignore', 'pipe', 'pipe'] });

beforeAll(async () => {
  try {
    const key = process.env.DMXAPI_KEY ?? '';
    await step('admission', async () => {
      if (key.trim() === '') throw new Error('DMXAPI_KEY is required before any resource exists');
      state.host = await admitOfflineHost();
      probeCapturePrivilege();
    });
    const host = state.host;
    if (host === undefined) return;
    await step('events', () => {
      const since = Date.now() / 1000;
      state.events = openEventStream(spawnDocker(host, imageEventArgs(since)));
      log('events', { since });
    });
    await step('install', async () => {
      const images = await host.registerPackageImages(host.packages.new);
      state.images = images;
      // The Document Server image stays on the host between runs (judgeImageEvents).
      const before = images.map((image) => {
        const inspect = ['image', 'inspect', '--format', '{{.Id}}', image.tag];
        const found = host.command(inspect, 30_000);
        return { image, id: found.status === 0 ? found.stdout.trim() : null };
      });
      state.presentBefore = before
        .filter(({ image, id }) => id !== null && imageIdMatches(id, image))
        .map(({ image }) => image.tag);
      log('present-before', { images: before.map(({ image, id }) => ({ tag: image.tag, id })) });
      state.deployment = await host.install(host.packages.new);
      const { project, directory, timings } = state.deployment;
      log('install', { project, directory, timings });
    });
    const { deployment } = installed();
    await step('administrator', async () => {
      state.cookie = await administer(host, deployment);
      log('administrator', {
        pluginRegistries: [PLUGIN_SOURCE],
        webToolsEnabled: false,
        model: MODEL,
      });
    });
  } catch {
    // step() recorded and logged the failure; each dependent `it` fails naming it.
  }
}, SETUP_MS);

afterAll(async () => {
  const problems: unknown[] = [];
  try {
    await state.events?.stop();
  } catch (error) {
    problems.push(error);
  }
  try {
    await state.host?.cleanup();
  } catch (error) {
    problems.push(error);
  }
  log('cleanup', { failures: problems.map(message) });
  if (problems.length > 0) throw new AggregateError(problems, problems.map(message).join('\n'));
}, CLEANUP_MS);

it('runs exactly the commands of the package install document, in its directories', async () => {
  prerequisite('install');
  await step('document', () => {
    const { host, deployment } = installed();
    const document = readFileSync(join(deployment.package, 'docs/INSTALL.md'), 'utf8').split('\n');
    for (const template of [INSTALL_COMMAND, START_COMMAND, ADMIN_COMMAND])
      expect(document, template).toContain(template);
    const install = documentedArgv(INSTALL_COMMAND, { '<部署目录>': deployment.directory });
    expect(host.executed.slice(0, 2)).toEqual([
      { template: INSTALL_COMMAND, argv: install, cwd: deployment.package },
      { template: START_COMMAND, argv: documentedArgv(START_COMMAND), cwd: deployment.directory },
    ]);
    prerequisite('administrator');
    expect(host.executed.slice(2)).toEqual([
      {
        template: ADMIN_COMMAND,
        argv: documentedArgv(ADMIN_COMMAND, { '<email>': ADMIN_EMAIL }),
        cwd: deployment.directory,
      },
    ]);
    log('document', { commands: host.executed.map(({ template, cwd }) => ({ template, cwd })) });
  });
});

it('runs the package images: three tags and the three compose containers', async () => {
  prerequisite('install');
  await step('images', () => {
    const { host, deployment, images } = installed();
    const tags: Record<string, string> = {};
    for (const image of images) {
      tags[image.tag] = read(host, ['image', 'inspect', '--format', '{{.Id}}', image.tag]);
      expect(imageIdMatches(tags[image.tag] ?? '', image), image.tag).toBe(true);
    }
    const ps = host.compose(deployment, ['ps', '--all', '--format', '{{.Name}}'], 30_000);
    const listed = output(ps, ['compose', 'ps']).trim().split('\n').sort();
    expect(listed).toEqual(COMPOSE_CONTAINERS);
    const containers: Record<string, string> = {};
    for (const name of COMPOSE_CONTAINERS) {
      containers[name] = read(host, ['container', 'inspect', '--format', '{{.Image}}', name]);
      const image = role(images, name === DOCUMENT_SERVER ? 'documentserver' : 'platform');
      expect(imageIdMatches(containers[name] ?? '', image), name).toBe(true);
    }
    log('images', { tags, containers });
  });
});

it('mounts exactly the package fonts read-only into the healthy Document Server', async () => {
  prerequisite('install');
  await step('fonts', () => {
    const { host, deployment } = installed();
    const health = ['inspect', '--format', '{{.State.Health.Status}}', DOCUMENT_SERVER];
    expect(read(host, health)).toBe('healthy');
    const mounts = read(host, [
      'container',
      'inspect',
      '--format',
      '{{json .Mounts}}',
      DOCUMENT_SERVER,
    ]);
    const source = realpathSync(join(deployment.directory, 'assets/fonts'));
    expect(fontMountProblems(mounts, source)).toEqual([]);
    const listing = host.command(fontListingArgs(DOCUMENT_SERVER), 60_000);
    const container = parseFontListing(output(listing, ['exec', DOCUMENT_SERVER, 'find']));
    const manifest = readFileSync(join(deployment.package, 'manifest.sha256'), 'utf8');
    expect(fontDifferences(container, packageFonts(manifest))).toEqual([]);
    log('fonts', { files: container.size, source });
  });
});

/** Polls the employee's instance until running; a terminal error fails at once. */
async function running(base: string, cookie: string): Promise<void> {
  const started = performance.now();
  for (;;) {
    const response = await api(base, '/_platform/api/instance', { cookie });
    const { status } = (await response.json()) as { status?: unknown }; // checked below
    if (status === 'running') return;
    if (status === 'error') throw new Error('employee instance ended in error');
    if (performance.now() - started > RUNNING_MS)
      throw new Error(
        `employee instance not running within ${String(RUNNING_MS)} ms (${String(status)})`,
      );
    await delay(1_000);
  }
}

/** Stops each capture still running after `primary`; a later stop error is attached to it. */
async function stopAll(
  captures: (DestinationCapture | undefined)[],
  primary: unknown,
): Promise<never> {
  const errors: unknown[] = [primary];
  for (const capture of captures)
    await capture?.stop().catch((error: unknown) => {
      if (!errors.includes(error)) errors.push(error);
    });
  if (errors.length === 1 && primary instanceof Error) throw primary;
  throw new AggregateError(errors, errors.map(message).join('; '));
}

interface Window<T> {
  readonly value: T;
  readonly instance: DestinationRecord;
  readonly platform: DestinationRecord | undefined;
  readonly captureReadyMs: number;
  readonly webReadyMs: number | null;
}

/**
 * One instance start through `start`, captured from its start event in a fresh namespace (and
 * the platform's from before it, when asked); `during` runs once the instance is running, then
 * the canaries go out and the captures stop. A capture lost to the start race fails as is.
 */
async function captured<T>(
  { host, deployment, employee }: Context,
  options: { start: () => Promise<void>; seconds: number; platform: boolean },
  during: (container: string) => Promise<T>,
): Promise<Window<T>> {
  const container = `dsh-team-u-${employee.id}`;
  const platform = options.platform
    ? await captureDestinations(host.command, PLATFORM, options.seconds, [])
    : undefined;
  let instance: DestinationCapture | undefined;
  const starts = openEventStream(
    spawnDocker(host, containerStartArgs(container, Date.now() / 1000)),
  );
  try {
    await options.start();
    const startedAt = eventTimeMs(await starts.first(START_EVENT_MS));
    instance = await captureDestinations(host.command, container, options.seconds, [WEB_READY]);
    const captureReadyMs = Date.now() - startedAt;
    await running(deployment.base, employee.cookie);
    const logs = host.command(['logs', '--timestamps', container], 30_000);
    const announced = announcedAt(`${logs.stdout}\n${logs.stderr}`, WEB_READY);
    const value = await during(container);
    const subnet = read(host, [
      ...['network', 'inspect', '--format', '{{(index .IPAM.Config 0).Subnet}}'],
      `dsh-team-net-${employee.id}`,
    ]);
    const gateway = instanceAddressLayout(subnet).gateway;
    read(host, ['exec', '--user', '1001', container, 'node', '-e', CANARY, gateway]);
    await instance.drain(gateway);
    if (platform !== undefined) {
      const network = ['network', 'inspect', '--format', '{{json .IPAM.Config}}'];
      const platformGateway = ipamGateway(read(host, [...network, deployment.network]));
      read(host, ['exec', PLATFORM, 'node', '-e', CANARY, platformGateway]);
      await platform.drain(platformGateway);
    }
    return {
      value,
      instance: await instance.stop(),
      platform: await platform?.stop(),
      captureReadyMs,
      webReadyMs: announced === undefined ? null : announced - startedAt,
    };
  } catch (error) {
    return await stopAll([instance, platform], error);
  } finally {
    await starts.stop();
  }
}

/** The platform's and the Document Server's addresses on the employee's network. */
const employeeHosts = (host: OfflineHost, employee: Employee) =>
  networkAddresses(
    read(host, [
      ...['network', 'inspect', '--format', '{{json .Containers}}'],
      `dsh-team-net-${employee.id}`,
    ]),
    [PLATFORM, DOCUMENT_SERVER_NET],
  );

/** The file's size and sha256 in the instance, read as the employee user, or null. */
function fileFacts(host: OfflineHost, container: string, path: string): unknown {
  return JSON.parse(read(host, ['exec', '--user', '1001', container, 'node', '-e', DIGEST, path]));
}
const expectedFacts = (contents: string) => ({
  size: Buffer.byteLength(contents),
  sha256: createHash('sha256').update(contents).digest('hex'),
});
/** The employee's instance runs and holds the proof file with exactly `contents`. */
function holds(host: OfflineHost, employee: Employee, contents: string): boolean {
  try {
    const facts = fileFacts(host, `dsh-team-u-${employee.id}`, PROOF_PATH);
    return isDeepStrictEqual(facts, expectedFacts(contents));
  } catch {
    return false;
  }
}

/** Polls the turn of `requestId` until it ends or `boundMs` passed since `sentAt`. */
async function awaitTurn(rpc: SessionRpc, turn: TurnStart, sentAt: number, boundMs: number) {
  for (;;) {
    const outcome = turnOutcome(await sessionEvents(rpc, turn.sessionId), turn.requestId);
    const sendToTerminalMs = Math.round(performance.now() - sentAt);
    if (outcome.terminalSeq !== null || sendToTerminalMs > boundMs)
      return { ...outcome, sendToTerminalMs };
    await delay(1_000);
  }
}

/** One real model turn writing the proof file; the file's bytes are read back in the instance. */
async function proofTurn({ host, deployment, employee }: Context, container: string) {
  const rpc = mappedSessionRpc(deployment.base, employee.cookie);
  const contents = `dsh-team offline proof ${randomUUID()}`;
  const prompt = `Use the write tool exactly once with file_path ${JSON.stringify(PROOF_PATH)} and content ${JSON.stringify(contents)} (no newline). Do not use bash, run_code, or other tools. After the tool result, reply briefly.`;
  const sentAt = performance.now();
  const turn = await startOwnedTurn(rpc, prompt);
  const projection = await rpc('session/projections', { request: { sessionId: turn.sessionId } });
  const tier = (projection.values as { permissions?: { currentValue?: unknown } } | undefined)
    ?.permissions?.currentValue; // DSH projection, logged only
  const outcome = await awaitTurn(rpc, turn, sentAt, PROOF_TURN_MS);
  const file = fileFacts(host, container, PROOF_PATH);
  const written = isDeepStrictEqual(file, expectedFacts(contents));
  if (written) state.proof = contents;
  return { tier, outcome, file, written };
}

it('audits the first instance start and a real model turn: destinations, DNS, image and telemetry', async () => {
  prerequisite('administrator');
  await step('egress', async () => {
    const { host, deployment, images } = installed();
    const { cookie: admin } = state;
    if (admin === undefined) throw new Error('前置未完成: administrator');
    const registered = await registerDeploymentEmployee(
      host,
      { base: deployment.base, request: fetch },
      EMPLOYEE_EMAIL,
      EMPLOYEE_PASSWORD,
    );
    const employee = { id: registered.id, cookie: registered.cookie, email: EMPLOYEE_EMAIL };
    state.employee = employee;
    const context = { host, deployment, employee };
    const container = `dsh-team-u-${employee.id}`;
    const keys = { real: process.env.DMXAPI_KEY ?? '', placeholder: PLACEHOLDER_KEY };
    const operations = {
      configure: (which: 'real' | 'placeholder') =>
        configureModel(deployment.base, admin, MODEL.baseURL, keys[which]),
      restart: async () => {
        await restartInstance(deployment.base, admin, employee.id);
        await running(deployment.base, employee.cookie);
      },
      stop: () => disableAccount(deployment.base, admin, employee.id),
      now: () => Math.round(performance.now()),
    };
    const report = (window: ModelKeyReport) => {
      log('real-key', { ...window }); // whole milliseconds and a flag, never a value
    };
    const { value: observed } = await withRealModelKey(operations, report, async (keyWindow) => {
      // The key enters the instance's environment at its start, so it is written right before.
      const start = async () => {
        await keyWindow.open();
        const started = await api(deployment.base, '/_platform/api/instance/start', {
          cookie: employee.cookie,
          method: 'POST',
          body: {},
        });
        expect(started.status).toBe(200);
        await started.arrayBuffer();
      };
      const captures = await captured(
        context,
        { start, seconds: CAPTURE_SECONDS, platform: true },
        async () => {
          const readings = {
            imageId: read(host, ['container', 'inspect', '--format', '{{.Image}}', container]),
            telemetryDisabled: telemetryFlag(
              read(host, [
                ...['exec', container, 'python3', '-c'],
                processScript(new URL(deployment.base).host),
              ]),
            ),
            extServers: extServersLine(read(host, ['exec', container, 'cat', '/etc/resolv.conf'])),
            memory: freeMemory(),
          };
          try {
            return { ...readings, turn: await proofTurn(context, container) };
          } finally {
            await keyWindow.close();
          }
        },
      );
      const lookup = ['exec', container, 'getent', 'ahostsv4', MODEL_HOST];
      return { captures, getent: host.command(lookup, 30_000) };
    });
    const { captures: window, getent } = observed;
    const { value, instance, platform } = window;
    const resolved = {
      dns: answeredAddresses(instance.dnsReplies, MODEL_HOST),
      getent: getent.status === 0 ? getentAddresses(getent.stdout) : [],
    };
    const upstreams = upstreamEntries(extServerAddresses(value.extServers));
    const model = [...new Set([...resolved.dns, ...resolved.getent])].map((a) => `${a}:443/tcp`);
    const hosts = employeeHosts(host, employee);
    const instanceAudit = auditDestinations(instance.destinations, {
      hosts,
      upstreams,
      model,
      requireModel: true,
    });
    const networks = ['container', 'inspect', '--format', '{{json .NetworkSettings.Networks}}'];
    const subnets = attachedSubnets(read(host, [...networks, PLATFORM]));
    const platformAudit = auditDestinations(platform?.destinations ?? [], {
      subnets,
      upstreams,
      model: [],
      requireModel: false,
    });
    // Decoded queries (none so far on this host) and every reply, NXDomain included.
    const queries = [...instance.dnsQueries, ...(platform?.dnsQueries ?? [])];
    const replies = [...instance.dnsReplies, ...(platform?.dnsReplies ?? [])];
    const placeholder = [
      ...placeholderQueries(queries, PLACEHOLDER_HOST),
      ...placeholderReplies(replies, PLACEHOLDER_HOST),
    ];
    log('egress', {
      instance,
      platform,
      extServers: value.extServers,
      upstreams,
      hosts,
      subnets,
      modelHost: MODEL_HOST,
      dnsPairs: {
        instance: replyPairs(instance.dnsReplies),
        platform: replyPairs(platform?.dnsReplies ?? []),
      },
      resolved,
      getentStatus: getent.status,
      instanceAudit,
      platformAudit,
      placeholder,
      captureReadyMs: window.captureReadyMs,
      webReadyMs: window.webReadyMs,
      documentServerHealthyMs: deployment.timings.documentServer,
      memory: value.memory,
      imageId: value.imageId,
      telemetryDisabled: value.telemetryDisabled,
      turn: value.turn,
    });
    expect({
      image: imageIdMatches(value.imageId, role(images, 'user')),
      telemetryDisabled: value.telemetryDisabled,
      turn: value.turn.outcome.kind,
      written: value.turn.written,
      instance: instanceAudit.failures,
      platform: platformAudit.failures,
      placeholder,
    }).toEqual({
      image: true,
      telemetryDisabled: true,
      turn: 'completed',
      written: true,
      instance: [],
      platform: [],
      placeholder: [],
    });
  });
});

/** Logs one timed sub-step of the page checks; a failure records what the page showed. */
async function pageStep<T>(
  page: CdpPage,
  name: string,
  timings: Record<string, number>,
  run: () => Promise<T>,
): Promise<T> {
  const started = performance.now();
  try {
    return await run();
  } catch (error) {
    const shown: unknown = await evaluate(page, pageFacts(PAGE_SELECTORS)).catch(() => null);
    log('office-page', { failed: name, error: message(error), shown, timings });
    throw error;
  } finally {
    timings[name] = Math.round(performance.now() - started);
  }
}

/** Polls `expression` by value until `done`; the last value names a timeout. */
async function poll<T>(page: CdpPage, expression: string, done: (value: T) => boolean, ms: number) {
  const started = performance.now();
  let last: T | undefined;
  for (;;) {
    last = (await evaluate(page, expression)) as T; // the expression's declared shape
    if (done(last)) return last;
    if (performance.now() - started > ms)
      throw new Error(`not reached within ${String(ms)} ms, last ${JSON.stringify(last)}`);
    await delay(500);
  }
}

/**
 * Through the isolated browser's mapped page: the workbench, the file area listing the proof
 * file, the DOCX open in the Office editor until ready, and the knowledge panel not configured.
 */
async function officeChecks(base: string, cookie: string) {
  const timings: Record<string, number> = {};
  const evidence = await mkdtemp(join(tmpdir(), 'dsh-team-offline-browser-'));
  const input = {
    origin: base,
    cookie,
    host: new URL(base).hostname,
    runtime: isolatedBrowserRuntime(),
    evidence,
  };
  const started = performance.now();
  try {
    return await withSidebarBrowser(input, async ({ page }) => {
      timings.workbench = Math.round(performance.now() - started);
      await pageStep(page, 'files', timings, () => openExplorer(page, evidence, PROOF_NAME));
      const editor = await pageStep(page, 'editor', timings, async () => {
        await openFromExplorer(page, evidence, 'open-docx', DOCX_NAME);
        return poll(page, editorProbe(DOCX_NAME), editorReady, EDITOR_MS);
      });
      const panel = await pageStep(page, 'knowledge', timings, async () => {
        await physicalClick(page, KB_ENTRY_TARGET);
        return poll(page, panelProbe, panelSettled, PANEL_MS);
      });
      return { editor, panel, timings };
    });
  } finally {
    await rm(evidence, { recursive: true, force: true });
  }
}

/** Settles `run` into its value or its failure message, so later checks still run. */
const settle = async <T>(run: () => Promise<T>) =>
  run().then(
    (value) => ({ value, error: null }),
    (error: unknown) => ({ value: null, error: message(error) }),
  );

it('keeps the files, the Office editor and the knowledge panel with the model unreachable', async () => {
  prerequisite('administrator');
  await step('unreachable', async () => {
    const { host, deployment } = installed();
    const { employee, proof, cookie: admin } = state;
    // The state this phase needs, not the egress verdict: the instance runs and holds the file.
    if (
      employee === undefined ||
      proof === undefined ||
      admin === undefined ||
      !holds(host, employee, proof)
    )
      throw new Error(
        `前置未完成: egress (${failures.get('egress') ?? 'no running instance holding the proof file'})`,
      );
    const container = `dsh-team-u-${employee.id}`;
    assertDocxReadback(read(host, ['exec', container, 'python3', '-c', offlineDocxScript]));
    // The explicit placeholder key: never the real key towards an unreachable address.
    await configureModel(deployment.base, admin, UNREACHABLE.baseURL, PLACEHOLDER_KEY);
    const restart = () => restartInstance(deployment.base, admin, employee.id);
    const window = await captured(
      { host, deployment, employee },
      { start: restart, seconds: UNREACHABLE_CAPTURE_SECONDS, platform: false },
      async () => {
        const loginStarted = performance.now();
        const cookie = await login(deployment.base, employee.email, EMPLOYEE_PASSWORD);
        const loginMs = Math.round(performance.now() - loginStarted);
        const page = await settle(() => officeChecks(deployment.base, cookie));
        const rpc = mappedSessionRpc(deployment.base, cookie);
        const sentAt = performance.now();
        const turn = await startOwnedTurn(rpc, 'Reply with one word: hello.');
        return { loginMs, page, turn: await awaitTurn(rpc, turn, sentAt, UNREACHABLE_TURN_MS) };
      },
    );
    const { value, instance } = window;
    const upstreams = upstreamEntries(
      extServerAddresses(
        extServersLine(read(host, ['exec', container, 'cat', '/etc/resolv.conf'])),
      ),
    );
    const audit = auditDestinations(instance.destinations, {
      hosts: employeeHosts(host, employee),
      upstreams,
      model: [UNREACHABLE.entry],
      // The turn's request must have left for the configured address (lanes o830b, o830f).
      requireModel: true,
    });
    log('unreachable', {
      instance,
      dnsPairs: replyPairs(instance.dnsReplies),
      upstreams,
      audit,
      captureReadyMs: window.captureReadyMs,
      webReadyMs: window.webReadyMs,
      loginMs: value.loginMs,
      page: value.page,
      turn: value.turn,
    });
    expect({
      page: value.page.error,
      editor: value.page.value === null ? null : editorReady(value.page.value.editor),
      knowledge: value.page.value?.panel.state ?? null,
      turn: unreachableProblems(value.turn),
      destinations: audit.failures,
    }).toEqual({
      page: null,
      editor: true,
      knowledge: 'not-configured',
      turn: [],
      destinations: [],
    });
  });
});

it('saw no pull of the three images during the run, and a load of each', async () => {
  prerequisite('events');
  await step('no-pull', async () => {
    const { events, images } = state;
    if (events === undefined || images === undefined) throw new Error('前置未完成: install');
    const lines = await events.stop();
    const verdict = judgeImageEvents(lines, images, state.presentBefore);
    log('image-events', {
      raw: lines.length,
      rawEvents: lines.slice(0, RAW_EVENTS),
      filtered: verdict.filtered,
      loads: verdict.loads,
      controls: verdict.controls,
      presentBefore: state.presentBefore,
      pulls: verdict.pulls.length,
      stderr: events.stderr(),
    });
    expect(verdict.failures).toEqual([]);
  });
});
