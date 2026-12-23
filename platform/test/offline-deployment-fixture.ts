// An offline package installed the way docs/INSTALL.md tells an operator, on the trusted host the
// offline lane (`scripts/vps-lane-remote.mjs` offlineStep) prepares: the step's cwd is
// <root>/source, DSH_TEAM_OFFLINE_PACKAGES names <root>/packages.json and the resource journal
// lies beside it. Contract: openspec/changes/stage-3-agents-offline-capacity/tasks.md 30.2.
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dockerProxyEnvironment } from '../../scripts/docker-proxy-environment.mjs';
import { createAdministratorThroughTerminal } from './deployment-account-fixture.ts';
import { pollHealth } from './deployment-compose-fixture.ts';
import {
  acquireDeploymentLock,
  cleanupTargets,
  drainDeploymentPlatform,
  output,
} from './docker-cleanup.ts';
import type { CleanupTarget } from './docker-cleanup.ts';
import { createDockerCommands, DOCKER_CLI_PATH, isAbsentResource } from './docker-command.ts';
import type { DockerCommand, DockerCommandResult } from './docker-command.ts';
import { DOCUMENT_SERVER, DOCUMENT_SERVER_NET } from './document-server-net-fixture.ts';
import { unusedPort } from './gateway-http-fixture.ts';
import { createResourceRegistration } from './user-image-fixture.ts';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const PACKAGES = 'DSH_TEAM_OFFLINE_PACKAGES';
const COMPOSE = 'docker compose --project-directory . --env-file .env -f deploy/compose.yml';
/** docs/INSTALL.md's commands, verbatim; only the placeholders are ever replaced. */
export const INSTALL_COMMAND = 'sh deploy/install.sh <部署目录>';
export const START_COMMAND = `${COMPOSE} up -d`;
export const ADMIN_COMMAND = `${COMPOSE} exec platform node platform/dist/cli.js admin create <email>`;
const COMPOSE_PROJECT = 'com.docker.compose.project';
const SOURCE_LABEL = 'dsh-team.source-sha';
const FIXED = ['dsh-team-platform', DOCUMENT_SERVER, DOCUMENT_SERVER_NET] as const;
const MINIMUM_COMPOSE = [2, 33, 1] as const;
// One package's three images once loaded (user 601 M and platform 89 M archives, the Document
// Server's 1.2 G archive unpacked to several GiB of layers) plus the running containers' writable
// layers and logs, doubled for a shared host; the lane checks only its staging filesystem. A first
// estimate (2026-12-23 measurements of 81f5585d): adjust it after the first real run.
const MINIMUM_FREE_GIB = 12;
// The doc's start_period (300 s), then three 30 s probes, and room for a loaded host.
const DOCUMENT_SERVER_MS = 480_000;
const PLATFORM_HEALTH_MS = 120_000;
// docker load of the three archives (about 2 GB) on the 4-core host.
const INSTALL_MS = 900_000;
// compose up waits for the namespace holder's health before the Document Server starts.
const COMPOSE_UP_MS = 600_000;
const ENV_VALUE = /^[\w./:@-]+$/;

type Role = 'platform' | 'user' | 'documentserver';
export interface PackageImage {
  readonly role: Role;
  readonly archive: string;
  readonly tag: string;
  readonly manifest: string;
  readonly config: string;
}
interface ExecutedCommand {
  readonly template: string;
  readonly argv: readonly string[];
  readonly cwd: string;
}
export interface OfflineDeployment {
  readonly package: string;
  readonly directory: string;
  readonly project: string;
  readonly network: string;
  readonly base: string;
  readonly dataDir: string;
  readonly managedDir: string;
  readonly images: readonly PackageImage[];
  /** Milliseconds: install.sh, compose up, up's start to Document Server healthy, to platform health. */
  readonly timings: Readonly<Record<'install' | 'up' | 'documentServer' | 'platform', number>>;
}
type ProcessRun = (
  file: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly timeout: number },
) => DockerCommandResult;
export interface OfflineBoundary {
  readonly docker: DockerCommand | undefined;
  readonly run: ProcessRun;
  readonly environment: NodeJS.ProcessEnv;
  readonly lock: () => Promise<() => Promise<void>>;
  readonly uid: () => number | undefined;
  readonly socketGid: () => number;
  readonly port: () => Promise<number>;
  readonly health: (base: string) => Promise<void>;
  readonly terminal: typeof createAdministratorThroughTerminal;
  readonly pollMs: number;
}
export interface OfflineHost {
  readonly packages: { readonly root: string; readonly new: string; readonly old: string | null };
  readonly command: DockerCommand;
  /** The Docker CLI environment for the caller's own (streaming) docker processes. */
  readonly environment: Readonly<Record<string, string>>;
  readonly executed: readonly ExecutedCommand[];
  readonly registerPackageImages: (pkg: string) => Promise<readonly PackageImage[]>;
  readonly registerResourceAsync: (
    kind: CleanupTarget['kind'],
    name: string,
    ownership: Readonly<Record<string, string>>,
  ) => Promise<void>;
  readonly install: (pkg: string) => Promise<OfflineDeployment>;
  readonly compose: (
    deployment: OfflineDeployment,
    args: readonly string[],
    timeout: number,
  ) => DockerCommandResult;
  readonly createAdministrator: (
    deployment: OfflineDeployment,
    email: string,
    password: string,
  ) => void;
  /** compose ps, both log tails, free -m and df, with the JWT and `secrets` redacted. */
  readonly diagnostics: (secrets: readonly string[]) => string;
  readonly cleanup: () => Promise<void>;
}

/** A documented command's argv: split at spaces, each `<placeholder>` token replaced. */
export function documentedArgv(
  template: string,
  values: Readonly<Record<string, string>> = {},
): string[] {
  return template.split(' ').map((token) => {
    if (!/^<.+>$/.test(token)) return token;
    const value = values[token];
    if (value === undefined)
      throw new Error(`Documented command has an unresolved placeholder ${token}`);
    return value;
  });
}

function readOfflinePackages(environment: NodeJS.ProcessEnv): OfflineHost['packages'] {
  const path = environment[PACKAGES];
  const refuse = (reason: string) =>
    new Error(`${PACKAGES} ${reason}; the offline project runs only under pnpm lane:vps:offline`);
  if (path === undefined || path === '') throw refuse('is not set');
  if (!isAbsolute(path)) throw refuse('must be an absolute path');
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw refuse('names an unreadable file');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw refuse('file is not JSON');
  }
  const { new: fresh, old } = (parsed ?? {}) as Record<string, unknown>; // checked just below
  const directory = (value: unknown): value is string =>
    typeof value === 'string' && isAbsolute(value);
  if (!directory(fresh) || (old !== null && !directory(old)))
    throw refuse('must name {"new": <directory>, "old": <directory or null>}');
  if (!statSync(fresh, { throwIfNoEntry: false })?.isDirectory())
    throw refuse('new package is not a directory');
  return { root: dirname(path), new: fresh, old };
}

const IMAGE_LINE =
  /^ {4}\{"role": "(platform|user|documentserver)", "archive": "(images\/\w+\.tar)", "tag": "([^"]+)", "manifest": "(sha256:[0-9a-f]{64})", "config": "(sha256:[0-9a-f]{64})"\},?$/;

/** images.json in deploy/import.sh's fixed layout (import verified it byte for byte). */
function readPackageImages(pkg: string): PackageImage[] {
  const images = readFileSync(join(pkg, 'images.json'), 'utf8')
    .split('\n')
    .flatMap((line) => {
      const [, role, archive = '', tag = '', manifest = '', config = ''] =
        IMAGE_LINE.exec(line) ?? [];
      return role === undefined ? [] : [{ role: role as Role, archive, tag, manifest, config }]; // the pattern's three roles
    });
  if (images.map(({ role }) => role).join() !== 'platform,user,documentserver')
    throw new Error(`${join(pkg, 'images.json')} is not the package layout`);
  return images;
}

/** `df -Pk`'s Available KiB on its one data line. */
function availableKib(df: string): number {
  const fields = df.trim().split('\n')[1]?.trim().split(/\s+/) ?? [];
  const available = Number(fields[3]);
  if (fields.length < 6 || !Number.isSafeInteger(available))
    throw new Error('df -Pk output unreadable');
  return available;
}

function composeVersionOk(text: string): boolean {
  const parts = /^v?(\d+)\.(\d+)\.(\d+)/.exec(text.trim())?.slice(1).map(Number);
  if (parts === undefined)
    throw new Error(`Docker Compose version unreadable: ${text.trim().slice(0, 40)}`);
  for (const [index, minimum] of MINIMUM_COMPOSE.entries()) {
    const part = parts[index] ?? 0;
    if (part !== minimum) return part > minimum;
  }
  return true;
}

/** .env with exactly one `KEY=` line per value replaced; every other line byte-identical. */
function completeEnvironment(text: string, values: Readonly<Record<string, string>>): string {
  const lines = text.split('\n');
  for (const [key, value] of Object.entries(values)) {
    if (!ENV_VALUE.test(value)) throw new Error(`.env value for ${key} is not a plain word`);
    const at = lines.flatMap((line, index) => (line.startsWith(`${key}=`) ? [index] : []));
    if (at.length !== 1)
      throw new Error(`.env must hold one ${key}= line, found ${String(at.length)}`);
    lines[at[0] ?? 0] = `${key}=${value}`;
  }
  return lines.join('\n');
}

function liveRun(environment: Readonly<Record<string, string>>): ProcessRun {
  return (file, args, { cwd, timeout }) =>
    spawnSync(file, args, {
      cwd,
      env: environment,
      encoding: 'utf8',
      timeout,
      killSignal: 'SIGKILL',
      maxBuffer: 16 * 1024 * 1024,
    });
}

const LIVE: Omit<OfflineBoundary, 'run'> = {
  docker: undefined,
  environment: process.env,
  lock: () => acquireDeploymentLock(),
  uid: () => process.getuid?.(),
  socketGid: () => statSync('/var/run/docker.sock').gid,
  port: unusedPort,
  health: (base) => pollHealth(fetch, base, PLATFORM_HEALTH_MS),
  terminal: createAdministratorThroughTerminal,
  pollMs: 5_000,
};

/**
 * Admission before any write: the packages file, uid 1000 (the platform container's user; nothing
 * is chowned), the host-wide deployment lock (held until cleanup), the three fixed containers
 * absent, Compose >= 2.33.1 and 12 GiB free below the Docker data root.
 */
export async function admitOfflineHost(
  boundary: Partial<OfflineBoundary> = {},
): Promise<OfflineHost> {
  const packages = readOfflinePackages(boundary.environment ?? LIVE.environment);
  const uid = (boundary.uid ?? LIVE.uid)();
  if (uid !== 1000)
    throw new Error(`The platform container runs as uid 1000; this user is uid ${String(uid)}`);
  const config = mkdtempSync(join(tmpdir(), 'dsh-team-offline-docker-'));
  const environment = { PATH: DOCKER_CLI_PATH, DOCKER_CONFIG: config, ...dockerProxyEnvironment() };
  const docker = createDockerCommands(repositoryRoot, config, false, boundary.docker);
  const settings: OfflineBoundary = { ...LIVE, run: liveRun(environment), ...boundary };
  let release: (() => Promise<void>) | undefined;
  let dataRoot: string;
  try {
    release = await settings.lock();
    dataRoot = admitHost(docker.command, settings.run, packages.root);
  } catch (error) {
    await release?.();
    rmSync(config, { recursive: true, force: true });
    throw error;
  }
  return openHost({ packages, config, dataRoot, environment, docker, settings, release });
}

/** The fixed names, Compose and the data root's free space; returns that data root. */
function admitHost(command: DockerCommand, run: ProcessRun, root: string): string {
  for (const name of FIXED) {
    const existing = command(['container', 'inspect', name], 30_000);
    if (!isAbsentResource(existing, 'container', name))
      throw new Error(`${name} already exists or its absence is unproven; refusing the install`);
  }
  const version = ['compose', 'version', '--short'];
  const composeVersion = output(command(version, 30_000), version);
  if (!composeVersionOk(composeVersion))
    throw new Error(
      `Docker Compose ${composeVersion.trim()} is older than ${MINIMUM_COMPOSE.join('.')}`,
    );
  const info = ['info', '--format', '{{.DockerRootDir}}'];
  const dataRoot = output(command(info, 30_000), info).trim();
  const df = run('df', ['-Pk', dataRoot], { cwd: root, timeout: 30_000 });
  const free = availableKib(output(df, ['df', '-Pk', dataRoot])) / 1024 / 1024;
  if (free < MINIMUM_FREE_GIB)
    throw new Error(
      `Docker data root ${dataRoot} has ${free.toFixed(1)} GiB free; the offline install needs ${String(MINIMUM_FREE_GIB)} GiB`,
    );
  return dataRoot;
}

interface HostState {
  readonly packages: OfflineHost['packages'];
  readonly config: string;
  readonly dataRoot: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly docker: ReturnType<typeof createDockerCommands>;
  readonly settings: OfflineBoundary;
  readonly release: () => Promise<void>;
}
/** What cleanup must retire: the compose project once registered, its directory once made. */
interface Installed {
  project?: string;
  directory?: string;
  deployment?: OfflineDeployment;
}

function openHost(state: HostState): OfflineHost {
  const { docker, settings, packages } = state;
  const { command } = docker;
  const runId = randomUUID();
  const targets: CleanupTarget[] = [];
  const registration = createResourceRegistration(targets, runId, command, docker.commandAsync);
  const registered = new Map<string, PackageImage[]>();
  const executed: ExecutedCommand[] = [];
  const secrets = { jwt: '' };
  const installed: Installed = {};
  const documented = (template: string, values: Record<string, string>, cwd: string) => {
    const argv = documentedArgv(template, values);
    executed.push({ template, argv, cwd });
    return argv;
  };
  const compose = (target: OfflineDeployment, args: readonly string[], timeout: number) => {
    const [file = '', ...rest] = documentedArgv(COMPOSE);
    return settings.run(file, [...rest, ...args], { cwd: target.directory, timeout });
  };
  return {
    packages,
    command,
    environment: state.environment,
    executed,
    registerResourceAsync: registration.registerResourceAsync,
    registerPackageImages: async (pkg) => {
      const images = readPackageImages(pkg);
      for (const image of images.filter(({ role }) => role !== 'documentserver')) {
        const sha = sourceSha(settings.run, pkg, image);
        await registration.registerResourceAsync('image', image.tag, { [SOURCE_LABEL]: sha });
      }
      registered.set(pkg, images);
      return images;
    },
    install: async (pkg) => {
      const images = registered.get(pkg);
      if (images === undefined) throw new Error('register the package images before installing it');
      if (installed.project !== undefined)
        throw new Error('this fixture installs one deployment per host');
      const context = { command, settings, registration, packages, pkg, images, documented };
      installed.deployment = await installPackage({ ...context, secrets, installed });
      return installed.deployment;
    },
    compose,
    createAdministrator: (target, email, password) => {
      const argv = documented(ADMIN_COMMAND, { '<email>': email }, target.directory);
      const env = {
        DOCKER_CONFIG: state.config,
        PLATFORM_DATA_DIR: target.dataDir,
        PLATFORM_PUBLIC_URL: target.base,
      };
      const terminal = { directory: target.directory, dataDir: target.dataDir };
      settings.terminal(terminal, argv.slice(0, -3), email, password, env);
    },
    diagnostics: (extra) => {
      const read = { command, run: settings.run, compose, state, deployment: installed.deployment };
      return diagnose(read, [secrets.jwt, ...extra]);
    },
    cleanup: () => retire(state, installed, targets, runId),
  };
}

/** The label offline-pack put on the image, read from the archive's config blob before loading. */
function sourceSha(run: ProcessRun, pkg: string, image: PackageImage): string {
  const member = `blobs/sha256/${image.config.slice('sha256:'.length)}`;
  const args = ['-xOf', join(pkg, image.archive), member];
  const read = run('tar', args, { cwd: pkg, timeout: 300_000 });
  // An OCI image config; the one consumed label is checked below.
  const config = JSON.parse(output(read, ['tar', ...args])) as {
    config?: { Labels?: Record<string, unknown> };
  };
  const sha = config.config?.Labels?.[SOURCE_LABEL];
  const matches = typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha);
  if (!matches || !image.tag.endsWith(`:${sha.slice(0, 12)}`))
    throw new Error(`${image.archive} does not carry the ${SOURCE_LABEL} of ${image.tag}`);
  return sha;
}

interface InstallContext {
  readonly command: DockerCommand;
  readonly settings: OfflineBoundary;
  readonly registration: ReturnType<typeof createResourceRegistration>;
  readonly packages: OfflineHost['packages'];
  readonly pkg: string;
  readonly images: readonly PackageImage[];
  readonly documented: (template: string, values: Record<string, string>, cwd: string) => string[];
  readonly secrets: { jwt: string };
  readonly installed: Installed;
}

/** The documented sequence's mandatory .env values for this deployment; the JWT is fresh. */
function environmentValues(context: InstallContext, directory: string, port: number) {
  context.secrets.jwt = randomBytes(32).toString('hex');
  return {
    PLATFORM_HOST: '0.0.0.0',
    PLATFORM_PORT: String(port),
    PLATFORM_PUBLIC_URL: `http://127.0.0.1:${String(port)}`,
    PLATFORM_DATA_DIR: join(directory, 'data'),
    PLATFORM_MANAGED_CONFIG_DIR: join(directory, 'managed'),
    DEPLOY_DOCKER_GID: String(context.settings.socketGid()),
    PLATFORM_SECCOMP_PROFILE: '/app/images/seccomp/dsh-user.json',
    DOCUMENT_SERVER_JWT_SECRET: context.secrets.jwt,
  };
}

/**
 * Registers the compose resources, makes the deployment and both data directories (0700, this
 * uid), then the documented sequence: install.sh in the package, the mandatory .env values, compose
 * up in the deployment, the Document Server healthy within 8 minutes and the platform's /healthz.
 */
async function installPackage(context: InstallContext): Promise<OfflineDeployment> {
  const { settings, registration, packages, pkg, documented, installed } = context;
  const project = `dsh-team-offline-${randomBytes(4).toString('hex')}`;
  const directory = join(packages.root, 'deployments', project);
  const network = `${project}_default`;
  const ownership = { [COMPOSE_PROJECT]: project };
  installed.project = project;
  for (const name of FIXED) await registration.registerResourceAsync('container', name, ownership);
  await registration.registerResourceAsync('network', network, ownership);
  mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
  mkdirSync(directory, { mode: 0o700 });
  installed.directory = directory;
  const [dataDir, managedDir] = [join(directory, 'data'), join(directory, 'managed')];
  for (const path of [dataDir, managedDir]) mkdirSync(path, { mode: 0o700 });
  const required = (argv: string[], cwd: string, timeout: number) => {
    const [file = '', ...args] = argv;
    output(settings.run(file, args, { cwd, timeout }), argv);
  };
  let since = performance.now();
  const elapsed = () => Math.round(performance.now() - since);
  required(documented(INSTALL_COMMAND, { '<部署目录>': directory }, pkg), pkg, INSTALL_MS);
  const install = elapsed();
  const values = environmentValues(context, directory, await settings.port());
  const env = join(directory, '.env');
  writeFileSync(env, completeEnvironment(readFileSync(env, 'utf8'), values), { mode: 0o600 });
  chmodSync(env, 0o600);
  since = performance.now();
  required(documented(START_COMMAND, {}, directory), directory, COMPOSE_UP_MS);
  const up = elapsed();
  await documentServerHealthy(context.command, settings.pollMs, since);
  const documentServer = elapsed();
  const base = values.PLATFORM_PUBLIC_URL;
  await settings.health(base);
  const timings = { install, up, documentServer, platform: elapsed() };
  const images = context.images;
  return { package: pkg, directory, project, network, base, dataDir, managedDir, images, timings };
}

/** Polls the delivered healthcheck's state (docs/DEPLOY.md), never /healthcheck. */
async function documentServerHealthy(command: DockerCommand, pollMs: number, since: number) {
  const args = ['inspect', '--format', '{{.State.Health.Status}}', DOCUMENT_SERVER];
  for (;;) {
    const result = command(args, 30_000);
    const last =
      result.status === 0 ? result.stdout.trim() : `inspect exit ${String(result.status)}`;
    if (last === 'healthy') return;
    if (performance.now() - since >= DOCUMENT_SERVER_MS)
      throw new Error(
        `Document Server not healthy within ${String(DOCUMENT_SERVER_MS / 60_000)} min (last: ${last.slice(0, 40)})`,
      );
    await delay(pollMs);
  }
}

interface DiagnosticReads {
  readonly command: DockerCommand;
  readonly run: ProcessRun;
  readonly compose: OfflineHost['compose'];
  readonly state: HostState;
  readonly deployment: OfflineDeployment | undefined;
}

function diagnose(reads: DiagnosticReads, secrets: readonly string[]): string {
  const { command, run, compose, state, deployment } = reads;
  const section = (title: string, read: () => DockerCommandResult): string => {
    let text: string;
    try {
      const result = read();
      text = `${result.stdout}${result.stderr}`.trim() || `(exit ${String(result.status)})`;
    } catch (error) {
      text = String(error);
    }
    return `== ${title}\n${text}`;
  };
  const host = { cwd: state.packages.root, timeout: 30_000 };
  const ps = ['ps', '--all', '--format', '{{.Name}} {{.State}} {{.Status}}'];
  const sections = [
    ...(deployment === undefined
      ? []
      : [section('compose ps', () => compose(deployment, ps, 30_000))]),
    ...['dsh-team-platform', DOCUMENT_SERVER].map((name) =>
      section(`${name} logs --tail 50`, () => command(['logs', '--tail', '50', name], 30_000)),
    ),
    section('free -m', () => run('free', ['-m'], host)),
    section('df -Pk', () => run('df', ['-Pk', state.dataRoot, state.packages.root], host)),
  ];
  return secrets
    .filter((secret) => secret !== '')
    .reduce((text, secret) => text.replaceAll(secret, '[redacted]'), sections.join('\n'));
}

/** The Document Server container's image VOLUME mounts, which its `rm --volumes` must take. */
function anonymousVolumes(command: DockerCommand): string[] {
  const args = ['container', 'inspect', '--format', '{{json .Mounts}}', DOCUMENT_SERVER];
  const result = command(args, 30_000);
  if (isAbsentResource(result, 'container', DOCUMENT_SERVER)) return [];
  const mounts: unknown = JSON.parse(output(result, args));
  if (!Array.isArray(mounts)) throw new Error('Document Server mounts unreadable');
  return mounts.flatMap((mount: unknown) => {
    const { Type, Name } = (mount ?? {}) as Record<string, unknown>; // Docker JSON, checked here
    return Type === 'volume' && typeof Name === 'string' ? [Name] : [];
  });
}

/**
 * Drains the platform (SIGTERM, exit 0) by its compose project, removes every registered target
 * (containers with their anonymous volumes, networks, volumes, the two package images), confirms
 * the Document Server's anonymous volumes gone, removes the deployment directory and releases
 * the lock. Each step runs whatever failed before; any failure fails the caller.
 */
async function retire(
  state: HostState,
  installed: Installed,
  targets: readonly CleanupTarget[],
  runId: string,
): Promise<void> {
  const failures: unknown[] = [];
  const attempt = async (step: () => unknown) => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  };
  const { command, commandAsync } = state.docker;
  let volumes: string[] = [];
  const project = installed.project;
  if (project !== undefined) {
    await attempt(() => (volumes = anonymousVolumes(command)));
    const ownership = { [COMPOSE_PROJECT]: project };
    await attempt(() => drainDeploymentPlatform(commandAsync, runId, ownership));
  }
  cleanupTargets(command, targets, runId, failures);
  for (const volume of volumes) {
    const result = command(['volume', 'inspect', volume], 30_000);
    if (!isAbsentResource(result, 'volume', volume))
      failures.push(new Error(`Document Server anonymous volume ${volume} remains after cleanup`));
  }
  for (const path of [installed.directory, state.config])
    if (path !== undefined)
      await attempt(() => {
        rmSync(path, { recursive: true, force: true });
      });
  await attempt(state.release);
  if (failures.length > 0)
    throw new AggregateError(
      failures,
      failures.map((error) => (error instanceof Error ? error.message : String(error))).join('\n'),
    );
}
