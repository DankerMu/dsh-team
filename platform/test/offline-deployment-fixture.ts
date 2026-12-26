// An offline package installed the way docs/INSTALL.md tells an operator, on the trusted host the
// offline lane (`scripts/vps-lane-remote.mjs` offlineStep) prepares: the step's cwd is
// <root>/source, DSH_TEAM_OFFLINE_PACKAGES names <root>/packages.json and the resource journal
// lies beside it. Contract: openspec/changes/stage-3-agents-offline-capacity/tasks.md 30.2.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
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
import {
  offlineCommand,
  serializedCommands,
  type OfflineCommand,
} from './offline-command-fixture.ts';
import { OfflineVolumes } from './offline-volumes-fixture.ts';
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
export const STAGE2_PLATFORM = 'dsh-team-platform:local';
const MINIMUM_COMPOSE = [2, 33, 1] as const;
// Kept after the first real run (lane o830a, 2026-12-23): the host had about 25 GiB free; the
// run's 6.1 G of staging sat outside the Docker data root, the 4.27 GB Document Server image on it.
// The floor leaves room for the loaded package images, the containers' writable layers and logs,
// and the other workloads of the shared host.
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
  readonly execute: OfflineCommand;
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
  readonly run: OfflineCommand;
  /** The Docker CLI environment for the caller's own (streaming) docker processes. */
  readonly environment: Readonly<Record<string, string>>;
  readonly executed: readonly ExecutedCommand[];
  readonly registerPackageImages: (
    pkg: string,
    reviewed?: string,
  ) => Promise<readonly PackageImage[]>;
  readonly registerResourceAsync: (
    kind: CleanupTarget['kind'],
    name: string,
    ownership: Readonly<Record<string, string>>,
  ) => Promise<void>;
  readonly install: (pkg: string, mode?: 'stage2' | 'capacity') => Promise<OfflineDeployment>;
  /** Retire the test deployment, keep its lock and install the package without starting it. */
  readonly reinstall: (pkg: string) => Promise<void>;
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
  readonly cleanup: (privateFiles?: () => void) => Promise<void>;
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

export function readOfflinePackages(environment: NodeJS.ProcessEnv): OfflineHost['packages'] {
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
  const available = (dir: string) => statSync(dir, { throwIfNoEntry: false })?.isDirectory();
  if (!available(fresh)) throw refuse('new package is not a directory');
  if (old !== null) {
    if (!available(old)) throw refuse('old package is not a directory');
    if (realpathSync(old) === realpathSync(fresh)) throw refuse('packages must be distinct');
  }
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

/** Read-only probes (df, free, tar metadata, Compose help and ps). */
function readOnlyRun(environment: Readonly<Record<string, string>>): ProcessRun {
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

const LIVE: Omit<OfflineBoundary, 'run' | 'execute'> = {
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
  const commands = serializedCommands(boundary.execute ?? offlineCommand(environment));
  const settings: OfflineBoundary = {
    ...LIVE,
    run: readOnlyRun(environment),
    ...boundary,
    execute: commands.run,
  };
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
  return openHost({
    packages,
    config,
    dataRoot,
    environment,
    docker,
    settings,
    release,
    settled: commands.settled,
  });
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
  readonly settled: (close?: boolean) => Promise<void>;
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
  volumes?: OfflineVolumes;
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
    run: async (...args) => {
      const answer = await settings.execute(...args);
      // A successful upgrade/restore may have replaced the holder and the server.
      // On failure the teardown captures any last generation before removing it.
      if (answer.status === 0 && !answer.error && !answer.signal) installed.volumes?.observe();
      return answer;
    },
    environment: state.environment,
    executed,
    registerResourceAsync: registration.registerResourceAsync,
    registerPackageImages: async (pkg, reviewed) => {
      const images = readPackageImages(pkg);
      for (const image of images.filter(({ role }) => role !== 'documentserver')) {
        const sha = sourceSha(settings.run, pkg, image, reviewed);
        await registration.registerResourceAsync('image', image.tag, { [SOURCE_LABEL]: sha });
      }
      registered.set(pkg, images);
      return images;
    },
    install: async (pkg, mode) => {
      await state.settled();
      const images = registered.get(pkg);
      if (images === undefined) throw new Error('register the package images before installing it');
      if (installed.project !== undefined)
        throw new Error('this fixture installs one deployment per host');
      if (mode === 'stage2') {
        const sha = sourceSha(settings.run, pkg, role(images, 'platform'));
        await registration.registerResourceAsync('image', STAGE2_PLATFORM, { [SOURCE_LABEL]: sha });
      }
      const context = { command, settings, registration, packages, pkg, images, documented };
      installed.deployment = await installPackage({ ...context, secrets, installed }, mode);
      return installed.deployment;
    },
    reinstall: async (pkg) => {
      await state.settled();
      if (!registered.has(pkg)) throw new Error('register the package images before installing it');
      const deployment = installed.deployment;
      if (!deployment) throw new Error('nothing installed to retire');
      // The backup carries absolute bind sources. Recreate the same path from scratch under
      // the same lock and ownership journal. Require install.sh to load both project images
      // again. The shared Document Server image is never a registered cleanup target.
      const failures = await retireDeployment(state, installed, targets, runId);
      if (failures.length !== 0) throw new AggregateError(failures, 'deployment retirement failed');
      installed.volumes?.prepareReinstall();
      const { directory } = deployment;
      rmSync(directory, { recursive: true });
      mkdirSync(directory, { mode: 0o700 });
      await installInto(settings, documented, pkg, directory);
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
    cleanup: (privateFiles) => retire(state, installed, targets, runId, privateFiles),
  };
}

/** The label offline-pack put on the image, read from the archive's config blob before loading. */
function sourceSha(run: ProcessRun, pkg: string, image: PackageImage, reviewed?: string): string {
  const member = `blobs/sha256/${image.config.slice('sha256:'.length)}`;
  const args = ['-xOf', join(pkg, image.archive), member];
  const read = run('tar', args, { cwd: pkg, timeout: 300_000 });
  // An OCI image config; the one consumed label is checked below.
  const config = JSON.parse(output(read, ['tar', ...args])) as {
    config?: { Labels?: Record<string, unknown> };
  };
  const sha = config.config?.Labels?.[SOURCE_LABEL];
  if (
    reviewed !== undefined &&
    (sha !== reviewed ||
      image.config !== 'sha256:' + createHash('sha256').update(read.stdout).digest('hex'))
  )
    throw new Error('capacity image source mismatch');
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
async function installPackage(
  context: InstallContext,
  mode?: 'stage2' | 'capacity',
): Promise<OfflineDeployment> {
  const { settings, registration, packages, pkg, documented, installed } = context;
  const project = `dsh-team-offline-${randomBytes(4).toString('hex')}`;
  const directory = join(packages.root, 'deployments', project);
  const network = `${project}_default`;
  const ownership = { [COMPOSE_PROJECT]: project };
  if (mode === 'stage2' || pkg === packages.old)
    installed.volumes = new OfflineVolumes(context.command, project);
  installed.project = project;
  for (const name of FIXED) await registration.registerResourceAsync('container', name, ownership);
  await registration.registerResourceAsync('network', network, ownership);
  mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
  mkdirSync(directory, { mode: 0o700 });
  installed.directory = directory;
  const [dataDir, managedDir] = [join(directory, 'data'), join(directory, 'managed')];
  for (const path of [dataDir, managedDir]) mkdirSync(path, { mode: 0o700 });
  let since = performance.now();
  const elapsed = () => Math.round(performance.now() - since);
  await installInto(settings, documented, pkg, directory);
  const install = elapsed();
  const values = environmentValues(context, directory, await settings.port());
  const env = join(directory, '.env');
  writeFileSync(env, completeEnvironment(readFileSync(env, 'utf8'), values), { mode: 0o600 });
  chmodSync(env, 0o600);
  if (mode === 'stage2') prepareCheckout(context, directory);
  if (mode === 'capacity') isolateCapacityPort(join(directory, 'deploy/compose.yml'));
  since = performance.now();
  await required(settings, documented(START_COMMAND, {}, directory), directory, COMPOSE_UP_MS);
  installed.volumes?.observe();
  const up = elapsed();
  await documentServerHealthy(context.command, settings.pollMs, since);
  const documentServer = elapsed();
  const base = values.PLATFORM_PUBLIC_URL;
  await settings.health(base);
  const timings = { install, up, documentServer, platform: elapsed() };
  const images = context.images;
  return { package: pkg, directory, project, network, base, dataDir, managedDir, images, timings };
}

function installInto(
  settings: OfflineBoundary,
  documented: InstallContext['documented'],
  pkg: string,
  directory: string,
) {
  const argv = documented(INSTALL_COMMAND, { '<部署目录>': directory }, pkg);
  return required(settings, argv, pkg, INSTALL_MS);
}

async function required(settings: OfflineBoundary, argv: string[], cwd: string, timeout: number) {
  const [file = '', ...args] = argv;
  const result = await settings.execute(file, args, { cwd, timeout });
  if (result.error || result.status !== 0 || result.signal)
    throw new Error(
      `offline ${file === 'sh' ? 'install' : 'start'} failed (exit ${String(result.status)})`,
    );
}

/** Only the private installed copy for the longer real-key capacity window. */
export function isolateCapacityPort(file: string) {
  const original = readFileSync(file, 'utf8');
  const publication = '"${PLATFORM_PORT:?}:${PLATFORM_PORT:?}"';
  if (original.split(publication).length !== 2)
    throw new Error('unexpected platform port publication');
  writeFileSync(file, original.replace(publication, '"127.0.0.1:' + publication.slice(1)));
}

/** Change only the two deployment inputs that distinguish a checkout. The executable in the
 * historical image supplies its own --help. Never substitute a CLI or change the package. */
function prepareCheckout(context: InstallContext, directory: string) {
  const platform = role(context.images, 'platform');
  const tag = ['image', 'tag', platform.tag, STAGE2_PLATFORM];
  output(context.command(tag, 30_000), tag);
  const file = join(directory, 'deploy/compose.yml');
  const template = 'image: ${PLATFORM_IMAGE:?}';
  const original = readFileSync(file, 'utf8');
  if (original.split(template).length !== 3)
    throw new Error('unexpected platform image references');
  writeFileSync(file, original.replaceAll(template, `image: ${STAGE2_PLATFORM}`));
  const env = join(directory, '.env');
  writeFileSync(env, readFileSync(env, 'utf8').replace(/^PLATFORM_IMAGE=.*\n?/m, ''));
}

/** Polls the delivered healthcheck's state (docs/DEPLOY.md), never /healthcheck. */
export async function documentServerHealthy(command: DockerCommand, pollMs: number, since: number) {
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

function collectFailures(failures: unknown[]) {
  return async (step: () => unknown) => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  };
}

/** Drain by project and remove exact-owned targets. Across Compose replacements the final
 * container cannot tell us about orphaned anonymous volumes, so the drill checks the complete
 * inventory too, before installing again or releasing the lock. Never remove by difference. */
async function retireDeployment(
  state: HostState,
  installed: Installed,
  targets: readonly CleanupTarget[],
  runId: string,
): Promise<unknown[]> {
  const failures: unknown[] = [];
  const attempt = collectFailures(failures);
  const { command, commandAsync } = state.docker;
  let volumes: string[] = [];
  const project = installed.project;
  if (project !== undefined) {
    if (!installed.volumes) await attempt(() => (volumes = anonymousVolumes(command)));
    const ownership = { [COMPOSE_PROJECT]: project };
    await attempt(() => drainDeploymentPlatform(commandAsync, runId, ownership));
  }
  if (installed.volumes) installed.volumes.cleanup(targets, runId, failures);
  else cleanupTargets(command, targets, runId, failures);
  for (const volume of volumes) {
    const result = command(['volume', 'inspect', volume], 30_000);
    if (!isAbsentResource(result, 'volume', volume))
      failures.push(new Error(`Document Server anonymous volume ${volume} remains after cleanup`));
  }
  return failures;
}

/** Retire the deployment, including package images, private directory and lock. */
async function retire(
  state: HostState,
  installed: Installed,
  targets: readonly CleanupTarget[],
  runId: string,
  privateFiles?: () => void,
): Promise<void> {
  await state.settled(true);
  const failures = await retireDeployment(state, installed, targets, runId);
  const attempt = collectFailures(failures);
  for (const path of [installed.directory, state.config])
    if (path !== undefined)
      await attempt(() => {
        rmSync(path, { recursive: true, force: true });
      });
  if (privateFiles) await attempt(privateFiles);
  await attempt(state.release);
  if (failures.length > 0)
    throw new AggregateError(
      failures,
      failures.map((error) => (error instanceof Error ? error.message : String(error))).join('\n'),
    );
}

export const role = (images: readonly PackageImage[], name: PackageImage['role']) => {
  const image = images.find((candidate) => candidate.role === name);
  if (image === undefined) throw new Error(`images.json lacks ${name}`);
  return image;
};

export async function api(
  base: string,
  path: string,
  init: { cookie?: string; method?: string; body?: unknown },
) {
  return fetch(`${base}${path}`, {
    // Credential-bearing requests stay at the operator's origin. The local lifecycle may take
    // the full readiness window, but an unavailable process must not stall retirement.
    redirect: 'error',
    signal: AbortSignal.timeout(120000),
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
export async function login(base: string, email: string, password: string): Promise<string> {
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

const RUNNING_MS = 120_000;
/** Polls the employee's instance until running; a terminal error fails at once. */
export async function running(base: string, cookie: string): Promise<void> {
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
