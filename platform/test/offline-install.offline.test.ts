// #830 30.2 stage 1: the offline install proof on giap-vps (pnpm lane:vps:offline). One install by
// docs/INSTALL.md's commands, then one `it` per evidence in order; a later one depends on earlier
// state and fails with 前置未完成 when that state is missing, never skipped. Stage 1 asserts the
// document, image identity, fonts, the employee image and telemetry, and only records the
// unknowns stages 2 and 3 decide on. Nothing written to the step log carries a secret.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { instanceAddressLayout } from '../src/orchestrator/index.ts';
import { registerDeploymentEmployee } from './deployment-account-fixture.ts';
import { output } from './docker-cleanup.ts';
import { CANARY, captureDestinations, probeCapturePrivilege } from './egress-capture.ts';
import type { DestinationCapture } from './egress-capture.ts';
import {
  ADMIN_COMMAND,
  admitOfflineHost,
  documentedArgv,
  INSTALL_COMMAND,
  START_COMMAND,
} from './offline-deployment-fixture.ts';
import type { OfflineDeployment, OfflineHost, PackageImage } from './offline-deployment-fixture.ts';
import {
  announcedAt,
  containerStartArgs,
  eventTimeMs,
  extServersLine,
  fontDifferences,
  fontListingArgs,
  fontMountProblems,
  imageEventArgs,
  imageIdMatches,
  ipamGateway,
  judgeImageEvents,
  openEventStream,
  packageFonts,
  parseFontListing,
  telemetryFlag,
} from './offline-install-evidence.ts';
import type { EventStream } from './offline-install-evidence.ts';
import { processScript } from './web-startup-fixture.ts';

const MODEL = { baseURL: 'https://www.dmxapi.cn/v1', name: 'deepseek-v4.1-flash' };
// An unresolvable placeholder (RFC 2606): the instance must never ask any registry.
const PLUGIN_SOURCE = 'http://npm-mirror.offline.invalid/';
const ADMIN_EMAIL = 'administrator@offline.example.test';
const EMPLOYEE_EMAIL = 'employee@offline.example.test';
const DOCUMENT_SERVER = 'dsh-team-documentserver';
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
// The captures span the instance start and its readings; stage 2 adds the model turn.
const CAPTURE_SECONDS = 900;
const START_EVENT_MS = 180_000;
const RUNNING_MS = 180_000;
// Bounded step-log evidence: the raw image events on a shared daemon.
const RAW_EVENTS = 200;

const log = (step: string, facts: Record<string, unknown>) => {
  process.stdout.write(`offline-install ${JSON.stringify({ step, ...facts })}\n`);
};
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface State {
  host?: OfflineHost;
  images?: readonly PackageImage[];
  deployment?: OfflineDeployment;
  events?: EventStream;
  cookie?: string;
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

/** The administrator by the documented PTY command, logged in, then the offline settings. */
async function administer(host: OfflineHost, deployment: OfflineDeployment, key: string) {
  const password = randomUUID();
  host.createAdministrator(deployment, ADMIN_EMAIL, password);
  const { base } = deployment;
  const login = await api(base, '/_platform/api/login', {
    method: 'POST',
    body: { email: ADMIN_EMAIL, password },
  });
  expect(login.status).toBe(200);
  await login.arrayBuffer();
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  if (cookie === undefined) throw new Error('administrator session missing');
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
  // The real key enters the platform through this one request body only.
  const model = {
    baseURL: MODEL.baseURL,
    apiKey: key,
    models: [{ name: MODEL.name }],
    defaultModel: MODEL.name,
  };
  const configured = await api(base, '/_platform/api/admin/model-config', {
    cookie,
    method: 'PUT',
    body: model,
  });
  const text = await configured.text();
  expect(configured.status).toBe(200);
  expect(text.includes(key)).toBe(false);
  expect(JSON.parse(text)).toMatchObject({ baseURL: MODEL.baseURL, apiKeyConfigured: true });
  return cookie;
}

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
      state.images = await host.registerPackageImages(host.packages.new);
      state.deployment = await host.install(host.packages.new);
      const { project, directory, timings } = state.deployment;
      log('install', { project, directory, timings });
    });
    const { deployment } = installed();
    await step('administrator', async () => {
      state.cookie = await administer(host, deployment, key);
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
    await new Promise((resolve) => setTimeout(resolve, 1_000));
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

it('records the first instance start: destinations, DNS, timings and memory; asserts image and telemetry', async () => {
  prerequisite('administrator');
  await step('instance', async () => {
    const { host, deployment, images } = installed();
    const employee = await registerDeploymentEmployee(
      host,
      { base: deployment.base, request: fetch },
      EMPLOYEE_EMAIL,
    );
    const container = `dsh-team-u-${employee.id}`;
    const platformGateway = ipamGateway(
      read(host, ['network', 'inspect', '--format', '{{json .IPAM.Config}}', deployment.network]),
    );
    const platform = await captureDestinations(
      host.command,
      'dsh-team-platform',
      CAPTURE_SECONDS,
      [],
    );
    let instance: DestinationCapture | undefined;
    const starts = openEventStream(
      spawnDocker(host, containerStartArgs(container, Date.now() / 1000)),
    );
    try {
      const start = await api(deployment.base, '/_platform/api/instance/start', {
        cookie: employee.cookie,
        method: 'POST',
        body: {},
      });
      expect(start.status).toBe(200);
      await start.arrayBuffer();
      const startedAt = eventTimeMs(await starts.first(START_EVENT_MS));
      instance = await captureDestinations(host.command, container, CAPTURE_SECONDS, [WEB_READY]);
      const captureReadyMs = Date.now() - startedAt;
      await running(deployment.base, employee.cookie);
      const logs = host.command(['logs', '--timestamps', container], 30_000);
      const announced = announcedAt(`${logs.stdout}\n${logs.stderr}`, WEB_READY);
      const imageId = read(host, ['container', 'inspect', '--format', '{{.Image}}', container]);
      const processes = read(host, [
        'exec',
        container,
        'python3',
        '-c',
        processScript(new URL(deployment.base).host),
      ]);
      const telemetryDisabled = telemetryFlag(processes);
      const extServers = extServersLine(read(host, ['exec', container, 'cat', '/etc/resolv.conf']));
      const memory = spawnSync('free', ['-m'], { encoding: 'utf8', timeout: 30_000 }).stdout.trim();
      const subnet = read(host, [
        'network',
        'inspect',
        '--format',
        '{{(index .IPAM.Config 0).Subnet}}',
        `dsh-team-net-${employee.id}`,
      ]);
      const gateway = instanceAddressLayout(subnet).gateway;
      read(host, ['exec', '--user', '1001', container, 'node', '-e', CANARY, gateway]);
      await instance.drain(gateway);
      read(host, ['exec', 'dsh-team-platform', 'node', '-e', CANARY, platformGateway]);
      await platform.drain(platformGateway);
      const [instanceRecord, platformRecord] = [await instance.stop(), await platform.stop()];
      log('instance', {
        instance: instanceRecord,
        platform: platformRecord,
        extServers,
        captureReadyMs,
        webReadyMs: announced === undefined ? null : announced - startedAt,
        documentServerHealthyMs: deployment.timings.documentServer,
        memory,
        imageId,
        telemetryDisabled,
      });
      expect(imageIdMatches(imageId, role(images, 'user')), container).toBe(true);
      expect(telemetryDisabled).toBe(true);
    } catch (error) {
      await stopAll([instance, platform], error);
    } finally {
      await starts.stop();
    }
  });
});

it('saw no pull of the three images during the run, and a load of each', async () => {
  prerequisite('events');
  await step('no-pull', async () => {
    const { events, images } = state;
    if (events === undefined || images === undefined) throw new Error('前置未完成: install');
    const lines = await events.stop();
    const verdict = judgeImageEvents(lines, images);
    log('image-events', {
      raw: lines.length,
      rawEvents: lines.slice(0, RAW_EVENTS),
      filtered: verdict.filtered,
      loads: verdict.loads,
      pulls: verdict.pulls.length,
      stderr: events.stderr(),
    });
    expect(verdict.failures).toEqual([]);
  });
});
