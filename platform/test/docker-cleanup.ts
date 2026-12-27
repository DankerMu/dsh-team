import { deepStrictEqual } from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { platform } from 'node:os';
import { posix } from 'node:path';
import { canonicalImageReference, isAbsentResource } from './docker-command.ts';
import type { AsyncDockerCommand, DockerCommand, DockerCommandResult } from './docker-command.ts';

export const OWNER_LABEL = 'dsh-team.test-run';
// The fixed deployment name is host-wide even when each invocation has a private TMPDIR.
const DEPLOYMENT_PLATFORM = 'dsh-team-platform';
const DEPLOYMENT_LOCK = '/tmp/dsh-team-deployment.lock';
// macOS has no flock(1): the same kernel flock(2) semantics through Python's fcntl. A busy lock
// exits nonzero silently; stdin EOF or holder death releases it; the file is never unlinked.
// Its first line is the custody preload's interception mark (`LOCK_HOLDER_MARK`).
const DARWIN_LOCK_HOLDER = `# dsh-team deployment lock holder
import fcntl, os, sys
try:
    fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT, 0o600)
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError:
    sys.exit(1)
sys.stdout.write('locked\\n')
sys.stdout.flush()
sys.stdin.buffer.read()
`;
export interface CleanupTarget {
  readonly kind: 'container' | 'image' | 'volume' | 'network';
  readonly name: string;
  readonly ownership?: Readonly<Record<string, string>>;
  networkId?: string;
}
export function output(result: DockerCommandResult, args: readonly string[]): string {
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `docker ${args.join(' ')} failed (${String(result.status)}): ` +
        `${result.error?.message ?? ''}\n${result.stdout}\n${result.stderr}`,
    );
  }
  return result.stdout;
}
function networkDocument(
  result: DockerCommandResult,
  args: readonly string[],
): Record<string, unknown> {
  const rows: unknown = JSON.parse(output(result, args));
  if (!Array.isArray(rows) || rows.length !== 1)
    throw new Error('Owned network inspection unavailable');
  const value: unknown = rows[0];
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Owned network inspection malformed');
  // Docker JSON is untyped; destructive callers validate the consumed identity fields.
  return value as Record<string, unknown>;
}

function removeOwnedNetwork(
  command: DockerCommand,
  name: string,
  ownership: Readonly<Record<string, string>>,
  expectedId?: string,
): void {
  const args = ['network', 'inspect', name];
  const result = command(args, 30_000);
  if (isAbsentResource(result, 'network', name)) {
    if (
      expectedId !== undefined &&
      !isAbsentResource(command(['network', 'inspect', expectedId], 30_000), 'network', expectedId)
    )
      throw new Error('Owned network ID remains after its name disappeared');
    return;
  }
  const network = networkDocument(result, args);
  const id = network.Id;
  const identityError = 'Refusing network cleanup: immutable identity does not match';
  deepStrictEqual(network.Name, name, identityError);
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error(identityError);
  deepStrictEqual(id, expectedId ?? id, identityError);
  const labels = network.Labels;
  if (typeof labels !== 'object' || labels === null || Array.isArray(labels))
    throw new Error('Refusing network cleanup: invocation label does not match');
  for (const [label, expected] of Object.entries(ownership)) {
    deepStrictEqual(
      Reflect.get(labels, label),
      expected,
      'Refusing network cleanup: invocation label does not match',
    );
  }
  deepStrictEqual(
    network.Containers,
    {},
    'Refusing network cleanup: network is not verified empty',
  );
  const exact = ['network', 'inspect', id];
  deepStrictEqual(networkDocument(command(exact, 30_000), exact), network);
  const remove = ['network', 'rm', id];
  output(command(remove, 30_000), remove);
  for (const target of [name, id]) {
    if (!isAbsentResource(command(['network', 'inspect', target], 30_000), 'network', target))
      throw new Error('Owned network remains after cleanup');
  }
}

export function removeOwned(
  command: DockerCommand,
  kind: 'container' | 'image' | 'volume' | 'network',
  name: string,
  runId: string,
  ownership?: Readonly<Record<string, string>>,
  networkId?: string,
): void {
  if (kind === 'network') {
    removeOwnedNetwork(command, name, ownership ?? { [OWNER_LABEL]: runId }, networkId);
    return;
  }
  const labels = kind === 'volume' ? '.Labels' : '.Config.Labels';
  const expected = ownership ?? { [OWNER_LABEL]: runId };
  // One retirement names one object; diagnostics keep the caller's name.
  const reference = kind === 'image' ? canonicalImageReference(name) : name;
  for (const [label, value] of Object.entries(expected)) {
    const args = [kind, 'inspect', '--format', `{{ index ${labels} "${label}" }}`, reference];
    const result = command(args, 30_000);
    if (isAbsentResource(result, kind, reference)) return;
    if (output(result, args).replace(/\r?\n$/, '') !== value) {
      throw new Error(`Refusing cleanup of ${kind} ${name}: invocation label does not match`);
    }
  }
  // A container's anonymous volumes (image VOLUME declarations) go with it; named volumes stay
  // separate ledger targets.
  const remove = [kind, 'rm', ...(kind === 'container' ? ['--force', '--volumes'] : []), reference];
  output(command(remove, 30_000), remove);
  if (ownership !== undefined) {
    const absent = command([kind, 'inspect', reference], 30_000);
    if (!isAbsentResource(absent, kind, reference)) {
      throw new Error(`Owned ${kind} remains after cleanup`);
    }
  }
}
export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Invalid acceptance inspect');
  // Docker JSON crosses an external boundary; callers assert each consumed field.
  return value as Record<string, unknown>;
}

export function containerDocument(result: DockerCommandResult): Record<string, unknown> {
  if (result.status !== 0 || result.error !== undefined)
    throw new Error('Independent container inspect failed');
  const rows: unknown = JSON.parse(result.stdout);
  if (!Array.isArray(rows) || rows.length !== 1)
    throw new Error('Independent inspect missing container');
  return record(rows[0]);
}

/**
 * Read-only: this run's exact fixed platform, or undefined on exact daemon absence. `ownership`
 * replaces the test-run label, e.g. the compose project of a deployment without an override file.
 */
export async function ownedDeploymentPlatform(
  commandAsync: AsyncDockerCommand,
  runId: string,
  ownership: Readonly<Record<string, string>> = { [OWNER_LABEL]: runId },
): Promise<{ id: string; state: Record<string, unknown> } | undefined> {
  const args = ['container', 'inspect', DEPLOYMENT_PLATFORM];
  const inspected = await commandAsync(args, 30_000);
  // Compose may reject before creating its service; no owner exists to drain in that case.
  if (isAbsentResource(inspected, 'container', DEPLOYMENT_PLATFORM)) return undefined;
  output(inspected, args);
  const platform = containerDocument(await commandAsync(args, 15_000));
  const labels = record(record(platform.Config).Labels);
  if (
    platform.Name !== `/${DEPLOYMENT_PLATFORM}` ||
    Object.entries(ownership).some(([label, value]) => labels[label] !== value) ||
    typeof platform.Id !== 'string'
  )
    throw new Error('Refusing shutdown of an unowned deployment');
  return { id: platform.Id, state: record(platform.State) };
}

/** Graceful exact-ID drain of this run's platform; returns its ID, or undefined when absent. */
export async function drainDeploymentPlatform(
  commandAsync: AsyncDockerCommand,
  runId: string,
  ownership?: Readonly<Record<string, string>>,
): Promise<string | undefined> {
  const platform = await ownedDeploymentPlatform(commandAsync, runId, ownership);
  if (platform === undefined) return undefined;
  if (platform.state.Status === 'created') return platform.id;
  if (platform.state.Running === true) {
    const signal = ['kill', '--signal', 'SIGTERM', platform.id];
    output(await commandAsync(signal, 30_000), signal);
    // No Docker stop fallback: forced termination is not proof that helper retirement drained.
    const wait = ['wait', platform.id];
    if (output(await commandAsync(wait, 30_000), wait).trim() !== '0')
      throw new Error('Deployment owner did not exit gracefully');
  }
  const settled = record(
    containerDocument(await commandAsync(['container', 'inspect', platform.id], 15_000)).State,
  );
  if (settled.Running !== false || settled.ExitCode !== 0 || settled.OOMKilled !== false)
    throw new Error('Deployment owner drainage unconfirmed');
  return platform.id;
}

function spawnLockHolder(path: string) {
  const host = platform();
  if (host === 'darwin')
    return spawn('/usr/bin/python3', ['-I', '-c', DARWIN_LOCK_HOLDER, path], {
      env: { PATH: '/usr/bin:/bin' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  if (host !== 'linux') throw new Error('Deployment verification lock unavailable');
  return spawn(
    'flock',
    [
      '--nonblock',
      path,
      process.execPath,
      '-e',
      "process.stdout.write('locked\\n');process.stdin.resume();",
    ],
    {
      env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
}

/**
 * Non-blocking host-wide deployment lock. The lock file is never unlinked; stdin EOF releases
 * the holder even if its parent dies, so there is no stale-file takeover.
 */
export async function acquireDeploymentLock(path = DEPLOYMENT_LOCK): Promise<() => Promise<void>> {
  const lock = spawnLockHolder(path);
  const closed = once(lock, 'close');
  const release = async () => {
    lock.stdin.end();
    await closed;
  };
  try {
    const ready: unknown = await Promise.race([
      once(lock.stdout, 'data'),
      closed.then(() => {
        throw new Error('Deployment verification lock unavailable');
      }),
    ]);
    if (!Array.isArray(ready) || !Buffer.isBuffer(ready[0]) || ready[0].toString() !== 'locked\n')
      throw new Error('Deployment lock admission failed');
  } catch (error) {
    await release();
    throw error;
  }
  return release;
}

export function stackStorageNames(runId: string) {
  const volume = 'dsh-team-test-' + runId + '-storage';
  return {
    volume,
    holder: volume + '-holder',
    root: '/var/lib/docker/volumes/' + volume + '/_data',
  };
}

type StackStore = ReturnType<typeof stackStorageNames>;

export function stackHolderMount(mounts: readonly unknown[], { volume, root }: StackStore) {
  if (mounts.length !== 1) return false;
  const mount = record(mounts[0]);
  return (
    mount.Type === 'volume' &&
    mount.Driver === 'local' &&
    mount.Name === volume &&
    mount.Source === root &&
    mount.Destination === root &&
    mount.RW === true
  );
}

function storageTarget(t: CleanupTarget, store: StackStore) {
  return (
    (t.kind === 'volume' && t.name === store.volume) ||
    (t.kind === 'container' && t.name === store.holder)
  );
}

export interface StackDrain {
  readonly platformId: string | undefined;
}

function requireContainerGone(command: DockerCommand, name: string) {
  const result = command(['container', 'inspect', name], 30_000);
  if (!isAbsentResource(result, 'container', name))
    throw new Error('Stack container absence unconfirmed');
}

// A bind is not a Docker volume reference. Check unregistered consumers too, including
// a backup helper left by an interrupted script. Inspect only names, IDs and mounts.
function requireNoConsumers(command: DockerCommand, storage: StackStore) {
  const list = ['container', 'ls', '--all', '--quiet', '--no-trunc'];
  const ids = output(command(list, 30_000), list).trim().split(/\s+/).filter(Boolean);
  let holderId: string | undefined;
  for (const id of ids) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid stack container inventory');
    const args = [
      'container',
      'inspect',
      '--format',
      '[{{json .Id}},{{json .Name}},{{json .Mounts}}]',
      id,
    ];
    const value: unknown = consumerDocument(command(args, 30_000));
    if (
      !Array.isArray(value) ||
      value[0] !== id ||
      typeof value[1] !== 'string' ||
      !Array.isArray(value[2])
    )
      throw new Error('Stack consumer inspection unconfirmed');
    if (value[1] === '/' + storage.holder) {
      if (holderId !== undefined || !stackHolderMount(value[2], storage))
        throw new Error('Stack holder mount unconfirmed');
      holderId = id;
      continue;
    }
    for (const mount of value[2].map(record)) requireUnrelatedMount(mount, storage);
  }
  return holderId;
}

function consumerDocument(result: DockerCommandResult): unknown {
  try {
    if (result.status === 0 && !result.error) return JSON.parse(result.stdout);
  } catch {
    // Do not relay unrelated mount paths from a malformed response.
  }
  throw new Error('Stack consumer inspection unavailable');
}

function requireUnrelatedMount(mount: Record<string, unknown>, { volume, root }: StackStore) {
  if (mount.Type === 'tmpfs') return;
  const source = mount.Source;
  if (
    typeof source !== 'string' ||
    !source.startsWith('/') ||
    posix.normalize(source) !== source ||
    mount.Name === volume ||
    source === root ||
    source.startsWith(root + '/') ||
    root.startsWith(source.replace(/\/$/, '') + '/')
  )
    throw new Error('Stack storage consumer remains or cannot be excluded');
}

function removeDrainedStackPlatform(command: DockerCommand, id: string, runId: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid drained platform identity');
  const result = command(['container', 'inspect', id], 30_000);
  if (isAbsentResource(result, 'container', id)) return;
  const container = containerDocument(result);
  const state = record(container.State);
  const stopped = state.Status === 'exited' && state.ExitCode === 0 && state.OOMKilled === false;
  if (
    container.Id !== id ||
    container.Name !== '/' + DEPLOYMENT_PLATFORM ||
    record(record(container.Config).Labels)[OWNER_LABEL] !== runId ||
    state.Running !== false ||
    !(stopped || state.Status === 'created')
  )
    throw new Error('Stack platform changed after drain');
  // A restart between inspection and removal must fail the removal at the daemon.
  const remove = ['container', 'rm', '--volumes', id];
  output(command(remove, 30_000), remove);
  requireContainerGone(command, id);
}

function retireStackContainers(
  command: DockerCommand,
  targets: readonly CleanupTarget[],
  runId: string,
  storage: StackStore,
  drain: StackDrain,
) {
  const ownership = { [OWNER_LABEL]: runId };
  if (drain.platformId !== undefined) removeDrainedStackPlatform(command, drain.platformId, runId);
  requireContainerGone(command, DEPLOYMENT_PLATFORM);
  for (const target of targets.filter((t) => t.kind === 'container').reverse()) {
    if (target.name === DEPLOYMENT_PLATFORM || target.name === storage.holder) continue;
    removeOwned(command, 'container', target.name, runId, target.ownership ?? ownership);
  }
  const holder = targets.find((t) => t.kind === 'container' && t.name === storage.holder);
  const holderId = requireNoConsumers(command, storage);
  if (holderId !== undefined) {
    if (!holder) throw new Error('Stack holder registration missing');
    deepStrictEqual(holder.ownership, ownership, 'Invalid stack holder ownership');
    removeOwned(command, 'container', holderId, runId, ownership);
  }
  if (holder) requireContainerGone(command, storage.holder);
}

export function cleanupTargets(
  command: DockerCommand,
  targets: readonly CleanupTarget[],
  runId: string,
  failures: unknown[],
  drain?: StackDrain,
): boolean {
  const before = failures.length;
  const storage = stackStorageNames(runId);
  const protectedStorage = targets.some((t) => storageTarget(t, storage));
  if (protectedStorage) {
    try {
      if (!drain) throw new Error('Stack cleanup requires confirmed platform drainage');
      retireStackContainers(command, targets, runId, storage, drain);
    } catch (error) {
      failures.push(error);
      return false;
    }
  }
  // Containers before networks, then their persistent volumes and images; each remains exact-owned.
  for (const kind of ['container', 'network', 'volume', 'image'] as const) {
    if (protectedStorage && kind === 'container') continue;
    for (const target of targets.filter((candidate) => candidate.kind === kind).reverse()) {
      try {
        removeOwned(command, kind, target.name, runId, target.ownership, target.networkId);
      } catch (error) {
        failures.push(error);
      }
    }
  }
  return !protectedStorage || failures.length === before;
}

/** Publish before creation so an independent finalizer survives the test process. */
export function registerCleanupTarget(
  targets: CleanupTarget[],
  runId: string,
  target: CleanupTarget,
): void {
  const journal = process.env.DSH_TEAM_CI_RESOURCE_JOURNAL;
  if (journal) {
    appendFileSync(
      journal,
      `${JSON.stringify({ runId, target: { ...target, ownership: target.ownership ?? { [OWNER_LABEL]: runId } } })}\n`,
      { encoding: 'utf8', mode: 0o600, flush: true },
    );
  }
  targets.push(target);
}

function cleanupOwnership(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Missing cleanup ownership');
  const labels: Record<string, string> = {};
  for (const [key, label] of Object.entries(value)) {
    if (
      !/^dsh-team\.[a-z-]+$/.test(key) ||
      typeof label !== 'string' ||
      !/^[a-zA-Z0-9-]{1,80}$/.test(label)
    )
      throw new Error('Invalid cleanup ownership');
    labels[key] = label;
  }
  if (Object.keys(labels).length === 0) throw new Error('Empty cleanup ownership');
  return labels;
}

function cleanupTarget(value: unknown): CleanupTarget {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Invalid cleanup target');
  if (!('kind' in value) || !('name' in value) || !('ownership' in value))
    throw new Error('Incomplete cleanup target');
  const { kind, name, ownership } = value;
  if (kind !== 'container' && kind !== 'network' && kind !== 'volume' && kind !== 'image')
    throw new Error('Invalid cleanup resource kind');
  if (typeof name !== 'string' || !/^dsh-team-[a-zA-Z0-9_.:-]+$/.test(name))
    throw new Error('Invalid cleanup resource name');
  return { kind, name, ownership: cleanupOwnership(ownership) };
}

export interface CleanupJournalEntry {
  readonly runId: string;
  readonly target: CleanupTarget;
}

/** A journal grants only exact registered label/name authority, never prefix-wide deletion. */
export function readCleanupJournal(path: string): CleanupJournalEntry[] {
  if (statSync(path).size > 1_048_576) throw new Error('Cleanup journal exceeds bound');
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const entry: unknown = JSON.parse(line);
      if (
        typeof entry !== 'object' ||
        entry === null ||
        !('runId' in entry) ||
        !('target' in entry)
      )
        throw new Error('Invalid cleanup journal entry');
      if (typeof entry.runId !== 'string' || !/^[a-f0-9-]{36}$/.test(entry.runId))
        throw new Error('Invalid cleanup invocation');
      return { runId: entry.runId, target: cleanupTarget(entry.target) };
    });
}

export function registeredPlatform(target: CleanupTarget, runId: string) {
  return (
    target.kind === 'container' &&
    target.name === DEPLOYMENT_PLATFORM &&
    JSON.stringify(target.ownership) === JSON.stringify({ [OWNER_LABEL]: runId })
  );
}

/** Runs whose own registration includes the fixed deployment platform. */
export function deploymentPlatformRuns(entries: readonly CleanupJournalEntry[]): string[] {
  const runs = entries.flatMap(({ runId, target }) =>
    registeredPlatform(target, runId) ? [runId] : [],
  );
  return [...new Set(runs)];
}

export interface JournalRetirement {
  readonly command: DockerCommand;
  readonly commandAsync: AsyncDockerCommand;
  readonly acquireLock: () => Promise<() => Promise<void>>;
  /** Throws unless every submission reservation, including the drained platform's, settled. */
  readonly requireSettled: () => void;
}

async function retireDeploymentRun(
  runId: string,
  targets: readonly CleanupTarget[],
  retirement: JournalRetirement,
  failures: unknown[],
): Promise<void> {
  let release: () => Promise<void>;
  try {
    release = await retirement.acquireLock();
  } catch (error) {
    failures.push(error);
    return;
  }
  try {
    const platformId = await drainDeploymentPlatform(retirement.commandAsync, runId);
    retirement.requireSettled();
    cleanupTargets(retirement.command, targets, runId, failures, { platformId });
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      await release();
    } catch (error) {
      failures.push(error);
    }
  }
}

/**
 * Retire exact journal registrations, latest run first: a later owner of a fixed name retires
 * it before an earlier foreign sentinel entry observes its absence. A deployment run is drained
 * and settled under the host lock before any removal; otherwise nothing of that run is touched.
 */
export async function retireCleanupJournal(
  entries: readonly CleanupJournalEntry[],
  retirement: JournalRetirement,
  failures: unknown[],
): Promise<void> {
  const runs = new Map<string, CleanupTarget[]>();
  for (const { runId, target } of entries) {
    if (/^dsh-team-test-[a-f0-9-]{36}-storage(?:-holder)?$/.test(target.name)) {
      if (
        !storageTarget(target, stackStorageNames(runId)) ||
        target.ownership?.[OWNER_LABEL] !== runId
      ) {
        failures.push(new Error('Inconsistent stack storage journal entry'));
        return;
      }
    }
    runs.set(runId, [...(runs.get(runId) ?? []), target]);
  }
  const deployments = new Set(deploymentPlatformRuns(entries));
  for (const [runId, targets] of [...runs].reverse()) {
    if (deployments.has(runId)) await retireDeploymentRun(runId, targets, retirement, failures);
    else cleanupTargets(retirement.command, targets, runId, failures);
  }
}
