import { deepStrictEqual } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { profileSeedScript } from './profile-seed-fixture.ts';
import { runOfficeConvert } from './office-convert-fixture.ts';
import { officeArtifactsScript } from './office-artifacts.ts';
import { officeLibrariesScript } from './office-libraries-fixture.ts';
import { runOfflinePlugin } from './offline-plugin-fixture.ts';
import { createWebNetwork, runWebStartup, webAddress } from './web-startup-fixture.ts';
import type { WebStartupBoundary } from './web-startup-fixture.ts';
import { createDockerCommands, isAbsentResource } from './docker-command.ts';
import type { AsyncDockerCommand, DockerCommand, DockerCommandResult } from './docker-command.ts';
import {
  cleanupTargets,
  drainDeploymentPlatform,
  output,
  OWNER_LABEL,
  registerCleanupTarget,
  registeredPlatform,
  removeOwned,
} from './docker-cleanup.ts';
import type { CleanupTarget, StackDrain } from './docker-cleanup.ts';
import type {
  DeploymentSetupEvidence,
  DeploymentSetupOperation,
} from './deployment-setup-evidence.ts';
import { prepareVerificationImage } from '../../scripts/verification-image.mjs';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

export const offlineDocxScript = `
import json
import os
from docx import Document
assert not any(name in os.environ for name in ("HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY")), "Docker client proxy leaked into employee runtime"

path = "/data/work/offline.docx"
document = Document()
document.add_paragraph("离线办公验证")
document.add_paragraph("中文段落：无需联网即可生成文档。")
table = document.add_table(rows=2, cols=2)
for row, values in zip(table.rows, (("项目", "状态"), ("文档生成", "成功"))):
    for cell, value in zip(row.cells, values):
        cell.text = value
document.save(path)
reopened = Document(path)
print(json.dumps({
    "effectiveUid": os.geteuid(),
    "path": path,
    "paragraphs": [paragraph.text for paragraph in reopened.paragraphs],
    "tables": [
        [[cell.text for cell in row.cells] for row in table.rows]
        for table in reopened.tables
    ],
}, ensure_ascii=False))
`;

/** Independent exact oracle shared by real Docker and invalid-readback regressions. */
export function assertDocxReadback(stdout: string): void {
  const readback: unknown = JSON.parse(stdout);
  deepStrictEqual(
    readback,
    {
      effectiveUid: 1001,
      path: '/data/work/offline.docx',
      paragraphs: ['离线办公验证', '中文段落：无需联网即可生成文档。'],
      tables: [
        [
          ['项目', '状态'],
          ['文档生成', '成功'],
        ],
      ],
    },
    'Offline DOCX readback must match exact non-root workspace and Chinese content',
  );
}

function nestedMessages(error: unknown): string[] {
  if (error instanceof AggregateError) {
    return error.errors.flatMap((inner) => nestedMessages(inner));
  }
  if (error instanceof Error) return [error.message];
  return [String(error)];
}

function assertOfflineContainerConfiguration(command: DockerCommand, container: string): void {
  const network = ['container', 'inspect', '--format', '{{.HostConfig.NetworkMode}}', container];
  const mode = output(command(network, 30_000), network).replace(/\r?\n$/, '');
  if (mode !== 'none') throw new Error(`Expected offline Docker network none, got ${mode}`);
  const user = ['container', 'inspect', '--format', '{{.Config.User}}', container];
  const configuredUser = output(command(user, 30_000), user).replace(/\r?\n$/, '');
  if (configuredUser !== 'dsh') {
    throw new Error(`Expected default Docker user dsh, got ${configuredUser}`);
  }
}

type Probe =
  | 'version'
  | 'offline-docx'
  | 'office-libraries'
  | 'office-artifacts'
  | 'profile-seed'
  | 'office-convert'
  | 'offline-plugin';

// The python3 offline probes; `version` runs DSH itself, `office-convert` and `offline-plugin`
// their own runners.
const PYTHON_PROBES: Partial<Record<string, string>> = {
  'offline-docx': offlineDocxScript,
  'office-libraries': officeLibrariesScript,
  'office-artifacts': officeArtifactsScript,
  'profile-seed': profileSeedScript,
};

export interface UserImageLifecycle {
  readonly command: DockerCommand;
  readonly commandAsync: AsyncDockerCommand;
  readonly imageId: string;
  readonly runId: string;
  readonly stateVolume: string;
  readonly workVolume: string;
  readonly overlayDirectory: string;
  readonly seccomp: string;
  readonly repositoryRoot: string;
  drainStackPlatform: () => Promise<void>;
  registerContainer: (name: string) => void;
  registerResource: (
    kind: 'container' | 'volume' | 'image' | 'network',
    name: string,
    ownership: Readonly<Record<string, string>>,
  ) => void;
  registerResourceAsync: (
    kind: 'container' | 'volume' | 'image' | 'network',
    name: string,
    ownership: Readonly<Record<string, string>>,
  ) => Promise<void>;
  removeNetwork: (name: string, id: string) => void;
}
export type UserImageScenario = (lifecycle: UserImageLifecycle) => Promise<string>;

function runContainer(
  command: DockerCommand,
  targets: CleanupTarget[],
  probe: Probe,
  container: string,
  imageId: string,
  runId: string,
  volume: string | undefined,
  phase: 'fresh' | 'reuse',
): string {
  if (probe === 'office-convert') {
    registerCleanupTarget(targets, runId, { kind: 'container', name: container });
    return runOfficeConvert(command, { container, imageId, runId, docxScript: offlineDocxScript });
  }
  if (probe === 'offline-plugin')
    return runOfflinePlugin(command, targets, { container, imageId, runId });
  const script = PYTHON_PROBES[probe];
  if (probe !== 'version' && script === undefined)
    throw new Error(`Unknown user-image probe: ${probe}`);
  const offline = script !== undefined;
  if (volume !== undefined) {
    const inspectVolume = [
      'volume',
      'inspect',
      '--format',
      `{{ index .Labels "${OWNER_LABEL}" }}`,
      volume,
    ];
    if (output(command(inspectVolume, 30_000), inspectVolume).replace(/\r?\n$/, '') !== runId) {
      throw new Error('Refusing use of state volume: invocation label does not match');
    }
  }
  const create = [
    'create',
    ...(offline ? ['--network', 'none'] : []),
    ...(volume === undefined ? [] : ['--mount', `type=volume,source=${volume},target=/data/home`]),
    '--name',
    container,
    '--label',
    `${OWNER_LABEL}=${runId}`,
    imageId,
    ...(script === undefined ? ['dsh', '--version'] : ['python3', '-c', script, phase]),
  ];
  registerCleanupTarget(targets, runId, { kind: 'container', name: container });
  output(command(create, 30_000), create);
  if (offline) assertOfflineContainerConfiguration(command, container);
  if (volume !== undefined) {
    const inspect = ['container', 'inspect', '--format', '{{json .Mounts}}', container];
    const mounts: unknown = JSON.parse(output(command(inspect, 30_000), inspect));
    if (
      !Array.isArray(mounts) ||
      !mounts.some(
        (mount: unknown) =>
          typeof mount === 'object' &&
          mount !== null &&
          'Type' in mount &&
          mount.Type === 'volume' &&
          'Name' in mount &&
          mount.Name === volume &&
          'Destination' in mount &&
          mount.Destination === '/data/home' &&
          'RW' in mount &&
          mount.RW === true,
      )
    ) {
      throw new Error('Profile probe requires the owned writable named volume at /data/home');
    }
  }
  // Not `--attach`: its CLI exit mirrors the container's, leaving a nonzero start unsettled.
  const start = ['start', container];
  output(command(start, 30_000), start);
  const wait = ['wait', container];
  const exit = output(command(wait, 30_000), wait).replace(/\r?\n$/, '');
  const logs = ['logs', container];
  const stdout = output(command(logs, 30_000), logs);
  if (exit !== '0') throw new Error(`${probe} container exited ${exit}:\n${stdout}`);
  return stdout;
}

function createOwnedVolumes(
  command: DockerCommand,
  targets: CleanupTarget[],
  runId: string,
  names: (string | undefined)[],
): void {
  for (const name of names) {
    if (name === undefined) continue;
    const args = ['volume', 'create', '--label', `${OWNER_LABEL}=${runId}`, name];
    registerCleanupTarget(targets, runId, { kind: 'volume', name });
    output(command(args, 30_000), args);
  }
}

function lifecycleVolumes(
  probe: Probe | 'web-startup' | 'managed-policy' | 'container-start',
  runId: string,
): { volume: string | undefined; workVolume: string | undefined } {
  if (probe === 'container-start') {
    const userId = runId.replaceAll('-', '').slice(0, 12);
    return { volume: `dsh-team-home-${userId}`, workVolume: `dsh-team-work-${userId}` };
  }
  const volume =
    probe === 'profile-seed' || probe === 'web-startup' || probe === 'managed-policy'
      ? `dsh-team-test-${runId}-state`
      : undefined;
  const workVolume =
    probe === 'web-startup' || probe === 'managed-policy'
      ? `dsh-team-test-${runId}-work`
      : undefined;
  return { volume, workVolume };
}

interface UserImageResult {
  runId: string;
  image: string;
  container: string;
  stdout: string;
  volume?: string;
  workVolume?: string;
  containers: string[];
}

export function runUserImage(
  probe: 'web-startup',
  assertOutput: (stdout: string) => void,
  injectedCommand?: DockerCommand,
  webBoundary?: Partial<WebStartupBoundary>,
): Promise<UserImageResult>;
export function runUserImage(
  probe: Probe,
  assertOutput: (stdout: string) => void,
  injectedCommand?: DockerCommand,
): UserImageResult;
export function runUserImage(
  probe: 'managed-policy' | 'container-start',
  assertOutput: (stdout: string) => void,
  injectedCommand: DockerCommand | undefined,
  scenario: UserImageScenario,
  setup?: DeploymentSetupEvidence,
  stackJournal?: string,
): Promise<UserImageResult>;
export function runUserImage(
  probe: Probe | 'web-startup' | 'managed-policy' | 'container-start',
  assertOutput: (stdout: string) => void,
  injectedCommand?: DockerCommand,
  extra?: Partial<WebStartupBoundary> | UserImageScenario,
  setup?: DeploymentSetupEvidence,
  stackJournal?: string,
): UserImageResult | Promise<UserImageResult> {
  if (probe === 'web-startup') {
    return Promise.resolve().then(() =>
      runImageLifecycle(probe, assertOutput, injectedCommand, extra as Partial<WebStartupBoundary>),
    );
  }
  if (probe === 'managed-policy' || probe === 'container-start') {
    return Promise.resolve().then(() => {
      const preparation = setup?.begin('user-image-preparation');
      setup?.cleanup('resources', 'unconfirmed');
      try {
        return runImageLifecycle(
          probe,
          assertOutput,
          injectedCommand,
          extra,
          setup,
          preparation,
          stackJournal,
        );
      } catch (error) {
        preparation?.fail();
        throw error;
      }
    });
  }
  return runImageLifecycle(probe, assertOutput, injectedCommand);
}

/** Exact-owned registration authority over `targets`, journaled before each creation. */
export function createResourceRegistration(
  targets: CleanupTarget[],
  runId: string,
  command: DockerCommand,
  commandAsync: AsyncDockerCommand,
): Pick<UserImageLifecycle, 'registerResource' | 'registerResourceAsync'> {
  const registrations = new Map<string, { target: CleanupTarget; settlement: Promise<void> }>();
  function prepareRegistration(
    kind: CleanupTarget['kind'],
    name: string,
    ownership: Readonly<Record<string, string>>,
  ) {
    if (!name.startsWith('dsh-team-') || Object.keys(ownership).length === 0)
      throw new Error('Acceptance target requires exact owned identity');
    const registered = targets.find((target) => target.kind === kind && target.name === name);
    const existing = registered ?? registrations.get(`${kind}:${name}`)?.target;
    if (existing !== undefined) {
      const expected = existing.ownership ?? { [OWNER_LABEL]: runId };
      if (
        Object.keys(expected).length !== Object.keys(ownership).length ||
        Object.entries(expected).some(([label, value]) => ownership[label] !== value)
      )
        throw new Error('Acceptance resource ownership does not match registered authority');
    }
    if (registered !== undefined) return undefined;
    // Authority must not change while the asynchronous absence inspection is pending.
    return { kind, name, ownership: Object.freeze({ ...ownership }) };
  }
  function registerAbsent(target: CleanupTarget, result: DockerCommandResult): void {
    if (!isAbsentResource(result, target.kind, target.name))
      throw new Error('Acceptance resource already exists; refusing cleanup authority');
    registerCleanupTarget(targets, runId, target);
  }
  return {
    registerResource: (kind, name, ownership): void => {
      const target = prepareRegistration(kind, name, ownership);
      if (target === undefined) return;
      if (registrations.has(`${kind}:${name}`))
        throw new Error('Acceptance resource registration in progress');
      registerAbsent(target, command([kind, 'inspect', name], 30_000));
    },
    registerResourceAsync: async (kind, name, ownership): Promise<void> => {
      const target = prepareRegistration(kind, name, ownership);
      if (target === undefined) return;
      const key = `${kind}:${name}`;
      const pending = registrations.get(key);
      if (pending !== undefined) return pending.settlement;
      // Reserve before invoking even an injected boundary, which may synchronously re-enter.
      const settlement = Promise.resolve().then(async () => {
        try {
          registerAbsent(target, await commandAsync([kind, 'inspect', name], 30_000));
        } finally {
          registrations.delete(key);
        }
      });
      registrations.set(key, { target, settlement });
      await settlement;
    },
  };
}

const PLUGIN_CONTEXTS = [
  'zh-locale',
  'permission-tiers',
  'office-agents',
  'platform-nav',
  'knowledge-base',
  'office-hints',
] as const;
type PluginContext = (typeof PLUGIN_CONTEXTS)[number];

/** The named contexts of the stage-1 commit's user image, which predates `knowledge-base`. */
export const STAGE1_PLUGIN_CONTEXTS = [
  'zh-locale',
  'permission-tiers',
  'office-agents',
  'platform-nav',
] as const satisfies readonly PluginContext[];

function requireDockerDaemon(command: DockerCommand): void {
  const prerequisite = ['version', '--format', '{{.Server.Version}}'];
  if (output(command(prerequisite, 10_000), prerequisite).trim() === '') {
    throw new Error('Docker daemon version prerequisite returned no version');
  }
}

/**
 * The one user-image build argv over a source tree (this checkout, or an extracted historical
 * commit); a caller may substitute one plugin's named context, or the primary context together
 * with the Dockerfile it contains.
 */
export function userImageBuildArgs(
  runId: string,
  image: string,
  replaced?: { plugin: PluginContext; directory: string },
  root = repositoryRoot,
  primary = join(root, 'images/dsh-user'),
  contexts: readonly PluginContext[] = PLUGIN_CONTEXTS,
): string[] {
  return [
    'build',
    '--label',
    `${OWNER_LABEL}=${runId}`,
    '--tag',
    image,
    '--file',
    join(primary, 'Dockerfile'),
    ...contexts.flatMap((plugin) => [
      '--build-context',
      `${plugin}=${replaced?.plugin === plugin ? replaced.directory : join(root, `plugins/${plugin}`)}`,
    ]),
    // Keep the primary context narrow: no repository-root files or secrets.
    primary,
  ];
}

interface RejectedBuild {
  readonly runId: string;
  readonly image: string;
  readonly status: number;
  readonly stderr: string;
}

/** One plugin's `engines.dsh` replaced, or an owned primary-context copy mutated in place. */
type RejectedBuildOptions =
  | { readonly plugin: PluginContext; readonly enginesDsh: string }
  | { readonly primary: (directory: string) => void; readonly expect: string };

/** Prepares the owned copy under `copy` and returns the build argv over it. */
function rejectedBuildArgs(
  options: RejectedBuildOptions,
  copy: string,
  runId: string,
  image: string,
): string[] {
  if ('primary' in options) {
    const primary = join(copy, 'dsh-user');
    cpSync(join(repositoryRoot, 'images/dsh-user'), primary, { recursive: true });
    options.primary(primary);
    return userImageBuildArgs(runId, image, undefined, repositoryRoot, primary);
  }
  const { plugin, enginesDsh } = options;
  const directory = join(copy, plugin);
  cpSync(join(repositoryRoot, `plugins/${plugin}`), directory, { recursive: true });
  const manifestPath = join(directory, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  const engines = {
    ...(manifest.engines as Record<string, unknown> | undefined),
    dsh: enginesDsh,
  };
  writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, engines }, null, 2)}\n`);
  return userImageBuildArgs(runId, image, { plugin, directory });
}

/**
 * Natively build the user image from an owned changed copy (one plugin's `engines.dsh`, or the
 * primary context) and require the build to fail with the expected diagnostic. Uploaded
 * verification images cannot represent the changed context.
 */
export function buildUserImageExpectingFailure(
  options: RejectedBuildOptions,
  injectedCommand?: DockerCommand,
): RejectedBuild {
  const [subject, expected, missing] =
    'primary' in options
      ? ['Inconsistent catalog', options.expect, `contain ${options.expect}`]
      : [`Incompatible ${options.plugin}`, options.plugin, `name ${options.plugin}`];
  const runId = randomUUID();
  const tag = 'primary' in options ? 'inconsistent-catalog' : `incompatible-${options.plugin}`;
  const image = `dsh-team-test-${runId}:${tag}`;
  const config = privateDockerDirectory();
  const copy = mkdtempSync(join(tmpdir(), 'dsh-team-test-plugin-'));
  // Unbounded mode retains the build's own stderr; the bounded mode redacts it.
  const { command } = createDockerCommands(repositoryRoot, config, false, injectedCommand);
  const failures: unknown[] = [];
  const targets: CleanupTarget[] = [];
  let rejected: RejectedBuild | undefined;
  try {
    requireDockerDaemon(command);
    const build = rejectedBuildArgs(options, copy, runId, image);
    // A rejected build normally leaves no tag; registration still owns any it produces.
    registerCleanupTarget(targets, runId, { kind: 'image', name: image });
    const result = command(build, 600_000, 1);
    if (result.error !== undefined || result.status !== 1) {
      throw new Error(`${subject} user-image build must exit 1, got ${String(result.status)}`);
    }
    if (!result.stderr.includes(expected))
      throw new Error(`Rejected user-image build stderr does not ${missing}`);
    rejected = { runId, image, status: result.status, stderr: result.stderr };
  } catch (error) {
    failures.push(error);
  }
  cleanupTargets(command, targets, runId, failures);
  for (const directory of [copy, config]) {
    try {
      rmSync(directory, { recursive: true });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length !== 0 || rejected === undefined) {
    const messages = failures.flatMap((error) => nestedMessages(error));
    throw new AggregateError(failures, messages.join('\n'));
  }
  return rejected;
}

function prepareUserImage(
  command: DockerCommand,
  targets: CleanupTarget[],
  runId: string,
  image: string,
  config: string,
): string {
  requireDockerDaemon(command);
  const build = userImageBuildArgs(runId, image);
  const artifact = prepareVerificationImage(
    'user',
    image,
    { [OWNER_LABEL]: runId },
    config,
    command,
  );
  const buildArgs = artifact?.args ?? build;
  // Admission precedes registration; partial builds remain owned by this case.
  registerCleanupTarget(targets, runId, { kind: 'image', name: image });
  output(command(buildArgs, 600_000), buildArgs);
  const inspect = ['image', 'inspect', '--format', '{{.Id}}', image];
  const imageId = output(command(inspect, 30_000), inspect).replace(/\r?\n$/, '');
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId))
    throw new Error('Built Docker image did not return an exact image identity');
  artifact?.verify(imageId);
  return imageId;
}

function privateDockerDirectory(stackJournal?: string) {
  const parent = stackJournal ? dirname(stackJournal) : tmpdir();
  return mkdtempSync(join(parent, 'dsh-team-test-docker-'));
}

function runImageLifecycle(
  probe: Probe | 'web-startup' | 'managed-policy' | 'container-start',
  assertOutput: (stdout: string) => void,
  injectedCommand?: DockerCommand,
  extra?: Partial<WebStartupBoundary> | UserImageScenario,
  setup?: DeploymentSetupEvidence,
  preparation?: DeploymentSetupOperation,
  stackJournal?: string,
): UserImageResult | Promise<UserImageResult> {
  const runId = randomUUID();
  const image = `dsh-team-test-${runId}:${probe}`;
  const container = `dsh-team-test-${runId}-${probe}`;
  const { volume, workVolume } = lifecycleVolumes(probe, runId);
  const containers = [container];
  const config = privateDockerDirectory(stackJournal);
  const hasScenario = probe === 'managed-policy' || probe === 'container-start';
  const { command, commandAsync } = createDockerCommands(
    repositoryRoot,
    config,
    probe === 'web-startup' || hasScenario,
    injectedCommand,
  );
  const failures: unknown[] = [];
  const targets: CleanupTarget[] = [];
  let stdout = '';
  let drain: StackDrain | undefined;
  function finish(): UserImageResult {
    const beforeCleanup = failures.length;
    const detached = cleanupTargets(command, targets, runId, failures, drain);
    if (
      targets.some(
        (target) => target.kind === 'network' && target.ownership?.[OWNER_LABEL] === runId,
      )
    ) {
      try {
        const inventory = [
          'network',
          'ls',
          '--filter',
          `label=${OWNER_LABEL}=${runId}`,
          '--quiet',
          '--no-trunc',
        ];
        if (output(command(inventory, 30_000), inventory).trim() !== '')
          throw new Error('Invocation network inventory remains after cleanup');
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      // The outer stack runner owns this private parent until journal replay succeeds.
      if (detached && (!stackJournal || failures.length === beforeCleanup))
        rmSync(config, { recursive: true });
    } catch (error) {
      failures.push(error);
    }
    setup?.cleanup('resources', failures.length === beforeCleanup ? 'confirmed' : 'unconfirmed');
    if (failures.length !== 0) {
      const messages = failures.flatMap((error) => nestedMessages(error));
      throw new AggregateError(failures, messages.join('\n'));
    }
    return {
      runId,
      image,
      container,
      stdout,
      containers,
      ...(volume === undefined ? {} : { volume }),
      ...(workVolume === undefined ? {} : { workVolume }),
    };
  }
  try {
    const imageId = prepareUserImage(command, targets, runId, image, config);
    if (probe !== 'container-start')
      createOwnedVolumes(command, targets, runId, [volume, workVolume]);
    if (probe === 'web-startup') {
      if (volume === undefined || workVolume === undefined)
        throw new Error('Web volume setup missing');
      const network = createWebNetwork(
        command,
        runId,
        'web',
        (name, ownership) => {
          registerCleanupTarget(targets, runId, { kind: 'network', name, ownership });
        },
        extra as Partial<WebStartupBoundary>,
      );
      const overlay = join(config, 'web.patch.yml');
      writeFileSync(
        overlay,
        `- id: webserver\n  config:\n    host: ${webAddress(network)}\n    port: 3080\n`,
        { mode: 0o444 },
      );
      registerCleanupTarget(targets, runId, { kind: 'container', name: container });
      return runWebStartup(
        command,
        {
          container,
          imageId,
          runId,
          stateVolume: volume,
          workVolume,
          overlay,
          seccomp: join(repositoryRoot, 'images/seccomp/dsh-user.json'),
          network,
        },
        extra as Partial<WebStartupBoundary>,
      )
        .then((summary) => {
          stdout = summary;
          assertOutput(summary);
        })
        .catch((error: unknown) => {
          failures.push(error);
        })
        .then(finish);
    }
    if (hasScenario) {
      if (volume === undefined || workVolume === undefined)
        throw new Error('Image scenario volume setup missing');
      if (typeof extra !== 'function') throw new Error('Image scenario missing');
      const overlayDirectory = join(config, 'managed');
      const lifecycle: UserImageLifecycle = {
        command,
        commandAsync,
        imageId,
        runId,
        stateVolume: volume,
        workVolume,
        overlayDirectory,
        seccomp: join(repositoryRoot, 'images/seccomp/dsh-user.json'),
        repositoryRoot,
        drainStackPlatform: async () => {
          drain = undefined;
          if (!targets.some((target) => registeredPlatform(target, runId)))
            throw new Error('Stack platform registration missing');
          drain = { platformId: await drainDeploymentPlatform(commandAsync, runId) };
        },
        registerContainer: (name: string): void => {
          if (!containers.includes(name)) containers.push(name);
          registerCleanupTarget(targets, runId, { kind: 'container', name });
        },
        ...createResourceRegistration(targets, runId, command, commandAsync),
        removeNetwork: (name, id): void => {
          const target = targets.find((entry) => entry.kind === 'network' && entry.name === name);
          if (target === undefined) throw new Error('Network cleanup target was not registered');
          target.networkId = id;
          removeOwned(command, 'network', name, runId, target.ownership, id);
        },
      };
      preparation?.complete();
      return extra(lifecycle)
        .then((summary) => {
          stdout = summary;
          assertOutput(summary);
        })
        .catch((error: unknown) => {
          failures.push(error);
        })
        .then(finish);
    }
    stdout = runContainer(command, targets, probe, container, imageId, runId, volume, 'fresh');
    assertOutput(stdout);
    if (volume !== undefined) {
      const reusedContainer = `${container}-reuse`;
      containers.push(reusedContainer);
      stdout = runContainer(
        command,
        targets,
        probe,
        reusedContainer,
        imageId,
        runId,
        volume,
        'reuse',
      );
      assertOutput(stdout);
    }
  } catch (error) {
    preparation?.fail();
    failures.push(error);
  }
  return finish();
}
