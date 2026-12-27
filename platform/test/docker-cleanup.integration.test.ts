import type * as ChildProcessModule from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import type * as Os from 'node:os';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runUserImage } from './user-image-fixture.ts';
import { afterEach, expect, it, vi, onTestFinished } from 'vitest';
import {
  acquireDeploymentLock,
  cleanupTargets,
  OWNER_LABEL,
  output,
  registerCleanupTarget,
  readCleanupJournal,
  removeOwned,
  retireCleanupJournal,
} from './docker-cleanup.ts';
import type { CleanupJournalEntry, CleanupTarget, JournalRetirement } from './docker-cleanup.ts';
import type { DockerCommand, DockerCommandResult } from './docker-command.ts';

// The lock branch is chosen through the same node:os seam the deployment lifecycle mocks.
const host = vi.hoisted(() => ({
  platform: undefined as string | undefined,
  spawned: [] as { file: string; args: readonly string[]; options: SpawnOptions; child: unknown }[],
}));
vi.mock('node:os', async (importOriginal) => {
  const original = await importOriginal<typeof Os>();
  return { ...original, platform: () => host.platform ?? original.platform() };
});
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcessModule>();
  return {
    ...original,
    // Records the exact launch and still runs the real program.
    spawn(file: string, args: readonly string[], options: SpawnOptions) {
      const child = original.spawn(file, args, options);
      host.spawned.push({ file, args, options, child });
      return child;
    },
  };
});

const runId = 'cleanup-run';
const untagged = 'dsh-team-probe-user-cleanup-run-image';
const labelFormat = `{{ index .Config.Labels "${OWNER_LABEL}" }}`;
afterEach(() => {
  vi.unstubAllEnvs();
  host.platform = undefined;
  host.spawned.length = 0;
});

/** Docker 29.1.3 image store: an untagged reference resolves to, and is reported as, `:latest`. */
function daemon(present: Record<string, string>, absence?: (reference: string) => string) {
  const images = new Map(Object.entries(present));
  const calls: string[][] = [];
  const command: DockerCommand = (args): DockerCommandResult => {
    calls.push([...args]);
    if (args[0] === 'build') return { status: 1, stdout: '', stderr: 'build failed\n' };
    const target = String(args.at(-1));
    const reference = target.includes(':') ? target : `${target}:latest`;
    const label = images.get(reference);
    if (args[1] === 'rm') {
      if (label === undefined) throw new Error(`unexpected removal of ${target}`);
      images.delete(reference);
      return { status: 0, stdout: `Untagged: ${reference}\n`, stderr: '' };
    }
    if (label !== undefined)
      return { status: 0, stdout: args.includes('--format') ? `${label}\n` : '[{}]\n', stderr: '' };
    return absence === undefined
      ? {
          status: 1,
          stdout: '',
          stderr: `Error response from daemon: No such image: ${reference}\n`,
        }
      : { status: 1, stdout: '', stderr: absence(reference) };
  };
  return { command, calls, images };
}

it('retires a never-created untagged image through its canonical latest reference', () => {
  const { command, calls } = daemon({});

  removeOwned(command, 'image', untagged, runId);

  expect(calls).toEqual([['image', 'inspect', '--format', labelFormat, `${untagged}:latest`]]);
});

it('uses one canonical reference to inspect, remove and recheck an owned untagged image', () => {
  const { command, calls, images } = daemon({ [`${untagged}:latest`]: runId });

  removeOwned(command, 'image', untagged, runId, { [OWNER_LABEL]: runId });

  expect(calls).toEqual([
    ['image', 'inspect', '--format', labelFormat, `${untagged}:latest`],
    ['image', 'rm', `${untagged}:latest`],
    ['image', 'inspect', `${untagged}:latest`],
  ]);
  expect(images.size).toBe(0);
});

it.each([
  ['tagged name', 'dsh-team-test-cleanup-run:probe'],
  ['immutable ID', `sha256:${'c'.repeat(64)}`],
])('keeps a %s unchanged throughout owned retirement', (_case, name) => {
  const { command, calls, images } = daemon({ [name]: runId });

  removeOwned(command, 'image', name, runId, { [OWNER_LABEL]: runId });

  expect(calls).toEqual([
    ['image', 'inspect', '--format', labelFormat, name],
    ['image', 'rm', name],
    ['image', 'inspect', name],
  ]);
  expect(images.size).toBe(0);
});

it.each([
  [
    'a foreign reference',
    () => `Error response from daemon: No such image: ${untagged}-x:latest\n`,
  ],
  ['the caller name', () => `Error response from daemon: No such image: ${untagged}\n`],
])('refuses %s as untagged image absence evidence', (_case, absence) => {
  const { command, calls } = daemon({}, absence);

  expect(() => {
    removeOwned(command, 'image', untagged, runId);
  }).toThrow(/^docker image inspect .* failed \(1\)/);
  expect(calls).toHaveLength(1);
});

it('refuses the canonical diagnostic with a non-1 exit status', () => {
  const failing: DockerCommand = () => ({
    status: 125,
    stdout: '',
    stderr: `Error response from daemon: No such image: ${untagged}:latest\n`,
  });

  expect(() => {
    removeOwned(failing, 'image', untagged, runId);
  }).toThrow(/failed \(125\)/);
});

it('refuses an untagged image whose invocation label does not match', () => {
  const { command, calls, images } = daemon({ [`${untagged}:latest`]: 'other-run' });

  expect(() => {
    removeOwned(command, 'image', untagged, runId);
  }).toThrow(`Refusing cleanup of image ${untagged}: invocation label does not match`);
  expect(calls).toHaveLength(1);
  expect(images.size).toBe(1);
});

it('fails when a foreign diagnostic follows untagged image removal', () => {
  const { command } = daemon({ [`${untagged}:latest`]: runId }, () => 'Error: foreign\n');

  expect(() => {
    removeOwned(command, 'image', untagged, runId, { [OWNER_LABEL]: runId });
  }).toThrow('Owned image remains after cleanup');
});

it('keeps an artifact build failure free of false untagged image cleanup failures', () => {
  // Replays scripts/verification-image.mjs: register, failed build, then cleanup.
  vi.stubEnv('DSH_TEAM_CI_RESOURCE_JOURNAL', '');
  const { command } = daemon({});
  const targets: CleanupTarget[] = [];
  const failures: unknown[] = [];
  let buildFailure: unknown;
  try {
    registerCleanupTarget(targets, runId, { kind: 'image', name: untagged });
    const build = ['build', '--tag', untagged, '/context'];
    output(command(build, 1000), build);
  } catch (error) {
    buildFailure = error;
    cleanupTargets(command, targets, runId, failures);
  }

  expect(buildFailure).toBeInstanceOf(Error);
  expect(failures).toEqual([]);
});

const runA = '11111111-1111-4111-8111-111111111111';
const runB = '22222222-2222-4222-8222-222222222222';
const platformId = 'a'.repeat(64);

interface EngineResource {
  readonly kind: CleanupTarget['kind'];
  readonly name: string;
  readonly id: string;
  readonly labels: Record<string, string>;
  mounts?: unknown[];
  removal?: 'fail' | 'remain' | 'renamed';
  status?: 'created' | 'running' | 'exited';
}

/** Docker 29.1.3 CLI shapes for exact inspect/kill/wait/rm; every call is recorded. */
function engine(resources: EngineResource[], exit = { code: 0, oom: false }) {
  const calls: string[][] = [];
  const absent = (kind: string, reference: string): DockerCommandResult => ({
    status: 1,
    stdout: '',
    stderr:
      kind === 'network'
        ? `Error response from daemon: network ${reference} not found\n`
        : `Error response from daemon: No such ${kind}: ${reference}\n`,
  });
  const ok = (stdout: string): DockerCommandResult => ({ status: 0, stdout, stderr: '' });
  const document = (resource: EngineResource) =>
    resource.kind === 'network'
      ? { Id: resource.id, Name: resource.name, Labels: resource.labels, Containers: {} }
      : {
          Id: resource.id,
          Name: `/${resource.name}`,
          Config: { Labels: resource.labels },
          State: {
            Status: resource.status,
            Running: resource.status === 'running',
            ExitCode: resource.status === 'exited' ? exit.code : 0,
            OOMKilled: resource.status === 'exited' && exit.oom,
          },
        };
  const inspect = (resource: EngineResource, args: readonly string[]) => {
    const format = args.indexOf('--format');
    if (format === -1) return ok(`${JSON.stringify([document(resource)])}\n`);
    if (args[format + 1]?.includes('.Mounts'))
      return ok(JSON.stringify([resource.id, '/' + resource.name, resource.mounts ?? []]));
    const label = /"([^"]+)"/.exec(String(args[format + 1]))?.[1] ?? '';
    return ok(`${resource.labels[label] ?? '<no value>'}\n`);
  };
  const remove = (resource: EngineResource, reference: string) => {
    if (resource.removal === 'fail') return { status: 1, stdout: '', stderr: 'rm denied' };
    if (resource.removal === 'remain') return ok(reference);
    resources.splice(resources.indexOf(resource), 1);
    if (resource.removal === 'renamed') resources.push({ ...resource, name: 'renamed' });

    return ok(`${reference}\n`);
  };
  const command: DockerCommand = (args) => {
    calls.push([...args]);
    if (args[0] === 'container' && args[1] === 'ls')
      return ok(
        resources
          .filter((r) => r.kind === 'container')
          .map((r) => r.id)
          .join('\n'),
      );
    const scoped = ['container', 'network', 'volume', 'image'].includes(args[0] ?? '');
    const kind = scoped ? String(args[0]) : 'container';
    const verb = scoped ? args[1] : args[0];
    const reference = String(args.at(-1));
    const resource = resources.find(
      (candidate) =>
        candidate.kind === kind && (candidate.name === reference || candidate.id === reference),
    );
    if (resource === undefined) return absent(kind, reference);
    if (verb === 'inspect') return inspect(resource, args);
    if (verb === 'kill') {
      resource.status = 'exited';
      return ok(`${resource.id}\n`);
    }
    if (verb === 'wait') return ok(`${String(exit.code)}\n`);
    if (verb === 'rm') return remove(resource, reference);
    throw new Error(`Unexpected fixture Docker operation ${args.join(' ')}`);
  };
  const retirement = (overrides: Partial<JournalRetirement> = {}): JournalRetirement => ({
    command,
    commandAsync: (args, timeout) => Promise.resolve(command(args, timeout)),
    acquireLock: () => {
      calls.push(['lock']);
      return Promise.resolve(() => {
        calls.push(['release']);
        return Promise.resolve();
      });
    },
    requireSettled: () => {
      calls.push(['settled']);
    },
    ...overrides,
  });
  const mutations = () => calls.filter((call) => call.includes('kill') || call.includes('rm'));
  return { calls, resources, retirement, mutations };
}

function deploymentRun(run: string, user: string): CleanupJournalEntry[] {
  return [
    {
      runId: run,
      target: { kind: 'container', name: 'dsh-team-platform', ownership: { [OWNER_LABEL]: run } },
    },
    {
      runId: run,
      target: {
        kind: 'container',
        name: `dsh-team-u-${user}`,
        ownership: { 'dsh-team.user': user },
      },
    },
  ];
}

function deploymentResources(
  owner: string,
  user: string,
  status: 'created' | 'running',
): EngineResource[] {
  return [
    {
      kind: 'container',
      name: 'dsh-team-platform',
      id: platformId,
      labels: { [OWNER_LABEL]: owner },
      status,
    },
    {
      kind: 'container',
      name: `dsh-team-u-${user}`,
      id: 'b'.repeat(64),
      labels: { 'dsh-team.user': user },
      status: 'running',
    },
  ];
}

it('removes a created deployment platform under the lock without signalling it', async () => {
  const fixture = engine(deploymentResources(runA, 'employee', 'created'));
  const failures: unknown[] = [];

  await retireCleanupJournal(deploymentRun(runA, 'employee'), fixture.retirement(), failures);

  expect(failures).toEqual([]);
  expect(fixture.calls.some((call) => call.includes('kill') || call.includes('wait'))).toBe(false);
  expect(fixture.resources).toEqual([]);
  expect(fixture.calls[0]).toEqual(['lock']);
  expect(fixture.calls.at(-1)).toEqual(['release']);
});

it('drains a running deployment platform by exact SIGTERM before any registered removal', async () => {
  const fixture = engine(deploymentResources(runA, 'employee', 'running'));
  const failures: unknown[] = [];

  await retireCleanupJournal(deploymentRun(runA, 'employee'), fixture.retirement(), failures);

  expect(failures).toEqual([]);
  expect(fixture.mutations()[0]).toEqual(['kill', '--signal', 'SIGTERM', platformId]);
  const kill = fixture.calls.findIndex((call) => call[0] === 'kill');
  const settled = fixture.calls.findIndex((call) => call[0] === 'settled');
  expect(fixture.calls[kill + 1]).toEqual(['wait', platformId]);
  expect(settled).toBeGreaterThan(kill);
  expect(fixture.calls.findIndex((call) => call.includes('rm'))).toBeGreaterThan(settled);
  expect(fixture.resources).toEqual([]);
  expect(fixture.calls.at(-1)).toEqual(['release']);
});

it.each([
  ['a nonzero exit', { code: 3, oom: false }, 'Deployment owner did not exit gracefully'],
  ['an out-of-memory exit', { code: 0, oom: true }, 'Deployment owner drainage unconfirmed'],
])('removes nothing of a run whose platform drains with %s', async (_case, exit, message) => {
  const fixture = engine(deploymentResources(runA, 'employee', 'running'), exit);
  const failures: unknown[] = [];

  await retireCleanupJournal(deploymentRun(runA, 'employee'), fixture.retirement(), failures);

  expect(failures).toEqual([new Error(message)]);
  expect(fixture.mutations()).toEqual([['kill', '--signal', 'SIGTERM', platformId]]);
  expect(fixture.calls.some((call) => call[0] === 'settled')).toBe(false);
  expect(fixture.resources).toHaveLength(2);
  expect(fixture.calls.at(-1)).toEqual(['release']);
});

it('refuses to drain or remove a fixed platform labelled for another run', async () => {
  const fixture = engine(deploymentResources('foreign-owner', 'employee', 'running'));
  const failures: unknown[] = [];

  await retireCleanupJournal(deploymentRun(runA, 'employee'), fixture.retirement(), failures);

  expect(failures).toEqual([new Error('Refusing shutdown of an unowned deployment')]);
  expect(fixture.mutations()).toEqual([]);
  expect(fixture.resources).toHaveLength(2);
});

it('treats an absent registered platform as drained and retires the rest of its run', async () => {
  const fixture = engine(deploymentResources(runA, 'employee', 'running').slice(1));
  const failures: unknown[] = [];

  await retireCleanupJournal(deploymentRun(runA, 'employee'), fixture.retirement(), failures);

  expect(failures).toEqual([]);
  expect(fixture.calls.some((call) => call[0] === 'kill')).toBe(false);
  expect(fixture.resources).toEqual([]);
});

it('keeps every resource of a drained run while submission settlement remains pending', async () => {
  const fixture = engine(deploymentResources(runA, 'employee', 'running'));
  const failures: unknown[] = [];
  const pending = new Error('Verification submission settlement unconfirmed');

  await retireCleanupJournal(
    deploymentRun(runA, 'employee'),
    fixture.retirement({
      requireSettled: () => {
        throw pending;
      },
    }),
    failures,
  );

  expect(failures).toEqual([pending]);
  expect(fixture.mutations()).toEqual([['kill', '--signal', 'SIGTERM', platformId]]);
  expect(fixture.resources.map((resource) => resource.name)).toEqual([
    'dsh-team-platform',
    'dsh-team-u-employee',
  ]);
  expect(fixture.calls.at(-1)).toEqual(['release']);
});

it('retires a non-platform run by exact forced removal without signalling or locking', async () => {
  const fixture = engine([
    {
      kind: 'container',
      name: 'dsh-team-test-sleeper',
      id: 'c'.repeat(64),
      labels: { [OWNER_LABEL]: runA },
      status: 'running',
    },
  ]);
  const failures: unknown[] = [];

  await retireCleanupJournal(
    [
      {
        runId: runA,
        target: {
          kind: 'container',
          name: 'dsh-team-test-sleeper',
          ownership: { [OWNER_LABEL]: runA },
        },
      },
    ],
    fixture.retirement(),
    failures,
  );

  expect(failures).toEqual([]);
  expect(fixture.mutations()).toEqual([
    ['container', 'rm', '--force', '--volumes', 'dsh-team-test-sleeper'],
  ]);
  expect(fixture.calls.some((call) => call[0] === 'lock')).toBe(false);
  expect(fixture.resources).toEqual([]);
});

it('mutates nothing of a deployment run whose host lock is unavailable', async () => {
  const fixture = engine([
    ...deploymentResources(runB, 'employee', 'running'),
    {
      kind: 'volume',
      name: 'dsh-team-test-earlier',
      id: 'dsh-team-test-earlier',
      labels: { [OWNER_LABEL]: runA },
    },
  ]);
  const failures: unknown[] = [];
  const unavailable = new Error('Deployment verification lock unavailable');

  await retireCleanupJournal(
    [
      {
        runId: runA,
        target: {
          kind: 'volume',
          name: 'dsh-team-test-earlier',
          ownership: { [OWNER_LABEL]: runA },
        },
      },
      ...deploymentRun(runB, 'employee'),
    ],
    fixture.retirement({ acquireLock: () => Promise.reject(unavailable) }),
    failures,
  );

  expect(failures).toEqual([unavailable]);
  expect(fixture.mutations()).toEqual([['volume', 'rm', 'dsh-team-test-earlier']]);
  expect(fixture.calls.some((call) => call[0] === 'settled')).toBe(false);
  expect(fixture.resources.map((resource) => resource.name)).toEqual([
    'dsh-team-platform',
    'dsh-team-u-employee',
  ]);
});

it('retires the latest registration first so an earlier foreign sentinel then sees absence', async () => {
  const fixture = engine(deploymentResources(runB, 'later', 'running'));
  const failures: unknown[] = [];

  await retireCleanupJournal(
    [
      {
        runId: runA,
        target: {
          kind: 'container',
          name: 'dsh-team-platform',
          ownership: { [OWNER_LABEL]: `foreign-${runA.slice(0, 8)}` },
        },
      },
      ...deploymentRun(runB, 'later'),
    ],
    fixture.retirement(),
    failures,
  );

  expect(failures).toEqual([]);
  expect(fixture.resources).toEqual([]);
  const release = fixture.calls.findIndex((call) => call[0] === 'release');
  expect(fixture.calls.findIndex((call) => call[0] === 'kill')).toBeLessThan(release);
  expect(fixture.calls.slice(release + 1)).toEqual([
    [
      'container',
      'inspect',
      '--format',
      `{{ index .Config.Labels "${OWNER_LABEL}" }}`,
      'dsh-team-platform',
    ],
  ]);
});

async function ownedLockPath(run: (path: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-team-lock-'));
  try {
    await run(join(directory, 'deployment.lock'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

it('holds the darwin deployment lock through the exact isolated python3 fcntl holder', async () => {
  host.platform = 'darwin';
  await ownedLockPath(async (path) => {
    const release = await acquireDeploymentLock(path);
    try {
      expect(host.spawned).toHaveLength(1);
      expect(host.spawned[0]).toMatchObject({
        file: '/usr/bin/python3',
        args: ['-I', '-c', expect.stringContaining('fcntl.LOCK_EX | fcntl.LOCK_NB'), path],
        options: { env: { PATH: '/usr/bin:/bin' } },
      });
      expect(Object.keys(host.spawned[0]?.options.env ?? {})).toEqual(['PATH']);
      // A second acquirer is refused while the first holder keeps the kernel lock.
      await expect(acquireDeploymentLock(path)).rejects.toThrow(
        /^Deployment verification lock unavailable$/,
      );
    } finally {
      await release();
    }
    // stdin EOF released it: a later acquirer is admitted, and the file is never unlinked.
    expect(existsSync(path)).toBe(true);
    const again = await acquireDeploymentLock(path);
    await again();
    expect(existsSync(path)).toBe(true);
  });
});

/** The custody preload patches child_process on import: read its mark in a throwaway process. */
function preloadLockHolderMark(): unknown {
  const preload = new URL('./trusted-docker-fake-preload.mjs', import.meta.url).href;
  const read =
    'const { LOCK_HOLDER_MARK } = await import(process.argv[1]);' +
    'process.stdout.write(JSON.stringify(LOCK_HOLDER_MARK ?? null));';
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', read, preload], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout);
}

it('marks the darwin holder script with the mark the custody preload intercepts', async () => {
  const mark = preloadLockHolderMark();
  expect(mark).toEqual(expect.stringMatching(/\S/));
  host.platform = 'darwin';
  await ownedLockPath(async (path) => {
    const release = await acquireDeploymentLock(path);
    await release();
    expect(host.spawned[0]?.file).toBe('/usr/bin/python3');
    expect(host.spawned[0]?.args[2]?.split('\n')[0]).toBe(`# ${String(mark)}`);
  });
});

it('releases the darwin deployment lock when its holder is killed', async () => {
  host.platform = 'darwin';
  await ownedLockPath(async (path) => {
    const release = await acquireDeploymentLock(path);
    const holder = host.spawned[0]?.child as ChildProcess;
    const closed = once(holder, 'close');
    holder.kill('SIGKILL');
    await closed;
    await release();
    const again = await acquireDeploymentLock(path);
    await again();
    expect(existsSync(path)).toBe(true);
  });
});

it('refuses a deployment lock on an unsupported platform before any launch', async () => {
  host.platform = 'win32';
  await ownedLockPath(async (path) => {
    await expect(acquireDeploymentLock(path)).rejects.toThrow(
      /^Deployment verification lock unavailable$/,
    );
    expect(host.spawned).toEqual([]);
    expect(existsSync(path)).toBe(false);
  });
});

function storageRun(owner: string, fault: string) {
  const volume = 'dsh-team-test-' + owner + '-storage';
  const holder = volume + '-holder';
  const root = '/var/lib/docker/volumes/' + volume + '/_data';
  const labels = { [OWNER_LABEL]: owner };
  const rows = deploymentRun(owner, 'employee');
  const resources = deploymentResources(owner, 'employee', 'running');
  for (const [kind, name, id] of [
    ['volume', volume, 'v'],
    ['container', holder, 'c'],
  ] as const) {
    rows.push({ runId: owner, target: { kind, name, ownership: labels } });
    resources.push({ kind, name, id: id.repeat(64), labels });
  }
  const [platform, employee, , keeper] = resources;
  if (!platform || !employee || !keeper) throw Error('missing storage consumers');
  platform.mounts = [{ Type: 'bind', Source: root + '/platform-data' }];
  employee.mounts = [{ Type: 'bind', Source: root + '/managed/employee.patch.yml' }];
  keeper.mounts = [
    { Type: 'volume', Name: volume, Source: root, Driver: 'local', Destination: root, RW: true },
  ];
  if (fault === 'platform rm') platform.removal = 'fail';
  if (fault === 'platform retained') platform.removal = 'remain';
  if (fault === 'platform renamed') platform.removal = 'renamed';
  if (fault === 'employee retained') employee.removal = 'remain';
  if (fault === 'holder retained') keeper.removal = 'remain';
  if (fault === 'holder changed') keeper.mounts = [];
  if (fault === 'helper')
    resources.push({
      kind: 'container',
      name: 'dsh-team-backup-389-1',
      id: 'd'.repeat(64),
      labels: {},
      mounts: platform.mounts,
    });
  if (fault === 'pre-start') resources.splice(0, 2);
  return { volume, holder, resources, rows };
}

it.each([
  'drain',
  'platform rm',
  'platform retained',
  'platform renamed',
  'employee retained',
  'holder retained',
  'helper',
  'inventory',
  'missing platform record',
  'wrong invocation',
  'holder changed',
  'holder omitted',
  'restarted',
  'invalid mounts',
])('replaying a stack journal retains the backing volume on %s', async (fault) => {
  const f = storageRun(runA, fault);
  if (fault === 'missing platform record') f.rows.shift();

  if (fault === 'wrong invocation')
    f.rows = f.rows.map((row) => (row.target.kind === 'volume' ? { ...row, runId: runB } : row));
  if (fault === 'invalid mounts')
    f.resources.push({
      kind: 'container',
      name: 'unknown',
      id: 'f'.repeat(64),
      labels: {},
      mounts: [
        {
          Type: 'bind',
          Source: '/var/lib/docker/volumes/../volumes/' + f.volume + '/_data/managed',
        },
      ],
    });
  const fixture = engine(f.resources, { code: fault === 'drain' ? 1 : 0, oom: false });
  const failures: unknown[] = [];
  const retirement = fixture.retirement();
  const command: DockerCommand = (args, timeout) =>
    fault === 'holder omitted' && args[1] === 'ls'
      ? { status: 0, stderr: '', stdout: '' }
      : fault === 'inventory' && args[1] === 'ls'
        ? { status: 1, stderr: 'unconfirmed', stdout: '' }
        : retirement.command(args, timeout);
  const requireSettled = () => {
    const platform = f.resources.find((r) => r.id === platformId);
    if (fault === 'restarted' && platform) platform.status = 'running';
  };
  await retireCleanupJournal(f.rows, { ...retirement, command, requireSettled }, failures);
  expect(failures.length).toBeGreaterThan(0);
  expect(f.resources.map((r) => r.name)).toEqual(expect.arrayContaining([f.holder, f.volume]));
  expect(fixture.calls.some((a) => a.includes('rm') && a[0] === 'volume')).toBe(false);
  if (fault !== 'holder retained')
    expect(
      fixture.calls.some(
        (a) => a.includes('rm') && [f.holder, 'c'.repeat(64)].includes(a.at(-1) ?? ''),
      ),
    ).toBe(false);
});

it.each(['running', 'pre-start'])(
  'replays a %s stack under lock and proves consumer absence before releasing the holder',
  async (state) => {
    const f = storageRun(runA, state);
    const fixture = engine(f.resources);
    const failures: unknown[] = [];
    await retireCleanupJournal(f.rows, fixture.retirement(), failures);
    expect(failures).toEqual([]);
    const removed = fixture
      .mutations()
      .filter((a) => a.includes('rm'))
      .map((a) => a.at(-1));
    expect(removed.slice(-2)).toEqual(['c'.repeat(64), f.volume]);
    expect(fixture.calls[0]).toEqual(['lock']);
    expect(fixture.calls.at(-1)).toEqual(['release']);
    expect(f.resources).toEqual([]);
    if (state === 'running') {
      const after = fixture.calls.findIndex((a) => a.includes('rm') && a.at(-1) === 'c'.repeat(64));
      const before = fixture.calls.findIndex((a) => a.includes('rm') && a.at(-1) === platformId);
      expect(before).toBeGreaterThan(0);
      expect(fixture.calls[before]).toEqual(['container', 'rm', '--volumes', platformId]);
      expect(fixture.calls.slice(before + 1, after)).toContainEqual([
        'container',
        'inspect',
        platformId,
      ]);
      expect(fixture.calls.slice(before + 1, after)).toContainEqual([
        'container',
        'inspect',
        'dsh-team-platform',
      ]);
    }
  },
);

it.each([
  'unregistered',
  'drain',
  'platform retained',
  'employee retained',
  'helper',
  'pre-start',
  'running',
])('guards actual user-image finish after stack %s', async (fault) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-team-stack-'));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  vi.stubEnv('DSH_TEAM_CI_RESOURCE_JOURNAL', join(home, 'cleanup.journal'));
  const fixture = engine([], { code: fault === 'drain' ? 1 : 0, oom: false });
  const engineCommand = fixture.retirement().command;
  const command: DockerCommand = (args, timeout) => {
    if (args[0] === 'version' || args[0] === 'build')
      return { status: 0, stdout: '29.1.3', stderr: '' };
    if (args[0] === 'image' && args.includes('{{.Id}}'))
      return { status: 0, stdout: 'sha256:' + 'a'.repeat(64), stderr: '' };
    return engineCommand(args, timeout);
  };
  let scratch = '';
  const worker = runUserImage(
    'container-start',
    () => undefined,
    command,
    async (lifecycle) => {
      scratch = dirname(lifecycle.overlayDirectory);
      const f = storageRun(lifecycle.runId, fault);
      if (fault === 'unregistered') f.rows.shift();
      for (const { target } of f.rows)
        await lifecycle.registerResourceAsync(target.kind, target.name, target.ownership ?? {});
      fixture.resources.push(...f.resources);
      await lifecycle.drainStackPlatform();
      if (fault === 'pre-start') throw Error('original setup failure');
      return 'done';
    },
    undefined,
    process.env.DSH_TEAM_CI_RESOURCE_JOURNAL,
  );
  if (fault === 'running') await expect(worker).resolves.toMatchObject({ stdout: 'done' });
  else await expect(worker).rejects.toThrow(fault === 'pre-start' ? 'original setup failure' : /./);
  const retained = fault !== 'running' && fault !== 'pre-start';
  expect(fixture.resources.some((r) => r.name.endsWith('-storage'))).toBe(retained);
  expect(fixture.resources.some((r) => r.name.endsWith('-holder'))).toBe(retained);
  expect(existsSync(scratch)).toBe(retained);
  expect(dirname(scratch)).toBe(home);
  if (retained) expect(fixture.mutations().some((a) => a[0] === 'volume')).toBe(false);
  else expect(fixture.resources).toEqual([]);
  const replay: unknown[] = [];
  await retireCleanupJournal(
    readCleanupJournal(join(home, 'cleanup.journal')),
    fixture.retirement(),
    replay,
  );
  expect(replay.length > 0).toBe(retained);
  if (fault === 'unregistered') expect(fixture.mutations()).toEqual([]);
  expect(fixture.resources.some((r) => r.name.endsWith('-holder'))).toBe(retained);
  expect(fixture.resources.some((r) => r.name.endsWith('-storage'))).toBe(retained);
});
