import { mkdtemp, mkdir, rename, symlink, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { runScript } from './backup-restore-fixture.ts';
import {
  cleanupTargets,
  drainDeploymentPlatform,
  readCleanupJournal,
  OWNER_LABEL,
  type CleanupTarget,
} from './docker-cleanup.ts';
import type { DockerCommand } from './docker-command.ts';
import { createResourceRegistration } from './user-image-fixture.ts';
import { createStackStorage } from './stack-storage-fixture.ts';

beforeEach(() => {
  vi.stubEnv('DSH_TEAM_CI_RESOURCE_JOURNAL', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
});
const runId = 'a7eb8235-7d1d-47ea-acb4-179159114a0a';
const image = 'sha256:' + '1'.repeat(64);
const holder = '2'.repeat(64);
const platform = '3'.repeat(64);
const volume = 'dsh-team-test-' + runId + '-storage';
const keeper = volume + '-holder';
const root = '/var/lib/docker/volumes/' + volume + '/_data';
const data = root + '/platform-data';
const managed = root + '/managed';
const binding = (path: string) => ({ Type: 'bind', Source: path, Destination: path, RW: true });
const owner = { [OWNER_LABEL]: runId };
const success = (stdout = '') => ({ status: 0, stdout, stderr: '' });

function engine() {
  const calls: string[][] = [];
  const targets: CleanupTarget[] = [];
  const members = new Map<string, string>();
  const command: DockerCommand = (args) => {
    calls.push([...args]);
    const [kind, verb] = args;
    const name = args.at(-1) ?? '';
    if (kind === 'container' && verb === 'ls')
      return success(members.get(keeper) === runId ? holder : '');
    if (name === holder && members.get(keeper) === runId && args.some((a) => a.includes('.Mounts')))
      return success(JSON.stringify([holder, '/' + keeper, [held]]));
    const named = name === holder ? keeper : name;
    const marker = members.get(named);
    if (verb === 'inspect') {
      if (marker === undefined)
        return {
          status: 1,
          stdout: '',
          stderr: `Error response from daemon: No such ${kind ?? ''}: ${name}`,
        };
      return success(marker + '\n');
    }
    if (verb === 'rm') {
      members.delete(named);
      return success(name);
    }
    throw Error('unexpected retirement operation');
  };
  const registration = createResourceRegistration(targets, runId, command, (args) =>
    Promise.resolve(command(args, 30000)),
  );
  const disk: Record<string, unknown> = {
    Name: volume,
    Mountpoint: root,
    Driver: 'local',
    Scope: 'local',
    Options: null,
    CreatedAt: '2026-12-20T02:03:04Z',
    Labels: owner,
  };
  const held = {
    Type: 'volume',
    Driver: 'local',
    Name: volume,
    Source: root,
    Destination: root,
    RW: true,
  };
  const controls = {
    disk,
    holder: [holder, '/' + keeper, image, runId, true, [held]] as unknown[],
    platform: [
      platform,
      '/dsh-team-platform',
      image,
      runId,
      true,
      [binding(data), binding(managed)],
    ] as unknown[],
    failedInit: false,
    failedMkdir: false,
    permissions: '1000:1000:700:directory\n1000:1000:700:directory\n',
  };
  const exec = (args: string[]) => {
    if (args.includes('stat')) return controls.permissions;
    if (args.includes('mkdir')) {
      if (args.includes('-p') ? controls.failedMkdir : controls.failedInit)
        throw Error('private failure');
      return '';
    }
    if (args.includes('chown')) return '';
    throw Error('unexpected helper operation');
  };
  const invoke = (args: string[]) => {
    calls.push(args);
    if (args[0] === 'volume' && args[1] === 'create') {
      expect(targets).toContainEqual({ kind: 'volume', name: volume, ownership: owner });
      members.set(volume, runId);
      return volume + '\n';
    }
    if (args[0] === 'volume' && args[1] === 'inspect') return JSON.stringify(controls.disk);
    if (args[0] === 'run') {
      expect(targets).toContainEqual({ kind: 'container', name: keeper, ownership: owner });
      members.set(keeper, runId);
      return holder + '\n';
    }
    if (args[0] === 'container' && args[1] === 'inspect')
      return JSON.stringify(args.at(-1) === holder ? controls.holder : controls.platform);
    if (args[0] === 'exec' && args.includes(holder)) return exec(args);
    if (args[0] === 'ps' || args[1] === 'ls') return '';
    throw Error('unexpected CLI call');
  };
  const run = (args: string[]) => Promise.resolve(invoke(args));
  const setup = () => createStackStorage(run, { runId, ...registration }, image);
  const retire = async () => {
    const failures: unknown[] = [];
    const platformId = await drainDeploymentPlatform(
      (args, timeout) => Promise.resolve(command(args, timeout)),
      runId,
    );
    cleanupTargets(command, targets, runId, failures, { platformId });
    return failures;
  };
  return { calls, targets, members, controls, setup, run, retire };
}

it('pins an invocation-owned native filesystem and prepares two private uid1000 bind sources', async () => {
  const f = engine();

  const storage = await f.setup();
  await storage.verify();

  expect([storage.dataDir, storage.managedDir]).toEqual([data, managed]);
  expect(f.calls.find((args) => args[0] === 'run')).toEqual(
    expect.arrayContaining([
      '--network',
      'none',
      '--name',
      keeper,
      '--read-only',
      '--pull=never',
      image,
      OWNER_LABEL + '=' + runId,
      'type=volume,src=' + volume + ',dst=' + root + ',volume-nocopy',
    ]),
  );
  expect(f.calls).toContainEqual([
    'exec',
    '--user',
    '0',
    holder,
    'mkdir',
    '-m',
    '700',
    data,
    managed,
  ]);
  expect(f.calls).toContainEqual([
    'exec',
    '--user',
    '0',
    holder,
    'chown',
    '1000:1000',
    data,
    managed,
  ]);
  expect(await f.retire()).toEqual([]);
  expect(f.members.size).toBe(0);
});

it.each([volume, keeper])('refuses a pre-existing %s without deleting it', async (name) => {
  const f = engine();
  f.members.set(name, 'unrelated');

  await expect(f.setup()).rejects.toThrow('already exists');
  expect(await f.retire()).toEqual([]);
  expect([...f.members.keys()]).toEqual([name]);
  expect(f.calls.some((args) => args[0] === 'run')).toBe(false);
});

it.each([
  ['Name', 'other'],
  ['Labels', {}],
  ['Labels', { [OWNER_LABEL]: 'other' }],
  ['Driver', 'foreign'],
  ['Scope', 'global'],
  ['CreatedAt', 'invalid'],
  ['Options', { type: 'none', device: '/private' }],
  ['Mountpoint', '/other'],
  ['Mountpoint', root + '/../alias'],
] as const)('refuses unsafe native volume %s before attaching', async (field, bad) => {
  const f = engine();
  f.controls.disk[field] = bad;
  await expect(f.setup()).rejects.toThrow('storage volume');
  expect(f.calls.some((args) => args[0] === 'run')).toBe(false);
});

it('retains the registered cleanup on initialization failure and refuses another owner during retirement', async () => {
  const f = engine();
  f.controls.failedInit = true;

  await expect(f.setup()).rejects.toThrow('initialization');
  f.members.set(volume, 'foreign');

  expect(await f.retire()).toHaveLength(1);
  expect([...f.members.keys()]).toEqual([volume]);
  expect(f.calls.some((args) => args[1] === 'rm' && args.at(-1) === volume)).toBe(false);
});

it('retains both registrations on an interrupted preparation', async () => {
  const privateDir = await mkdtemp(join(tmpdir(), 'dsh-team-test-registration-'));
  onTestFinished(() => rm(privateDir, { recursive: true, force: true }));
  const journal = join(privateDir, 'cleanup.journal');
  vi.stubEnv('DSH_TEAM_CI_RESOURCE_JOURNAL', journal);
  const f = engine();
  f.controls.failedInit = true;
  await expect(f.setup()).rejects.toThrow('initialization');

  expect(await f.retire()).toEqual([]);
  expect(readCleanupJournal(journal)).toEqual([
    { runId, target: { kind: 'volume', name: volume, ownership: owner } },
    { runId, target: { kind: 'container', name: keeper, ownership: owner } },
  ]);
  expect(f.calls.filter((args) => args[1] === 'rm').map((args) => args.at(-1))).toEqual([
    holder,
    volume,
  ]);
  expect(f.calls).toContainEqual(['container', 'inspect', keeper]);
  expect(f.calls).toContainEqual(['container', 'inspect', holder]);
  expect(f.members.size).toBe(0);
});

it.each([
  [0, platform],
  [1, '/foreign'],
  [2, 'sha256:' + 'd'.repeat(64)],
  [3, 'other'],
  [4, false],
  [5, []],
  [5, [{ ...binding(root), Type: 'volume', Name: volume, Driver: 'local', RW: false }]],
  [5, [{ ...binding(root), Type: 'volume', Name: 'foreign', Driver: 'local' }]],
] as const)('rejects an unconfirmed holder field %i before initializing', async (index, bad) => {
  const f = engine();
  f.controls.holder[index] = bad;
  await expect(f.setup()).rejects.toThrow('storage holder');
  expect(f.calls.some((args) => args[0] === 'exec')).toBe(false);
});

it.each([
  [0, 'bad'],
  [1, '/foreign'],
  [2, 'sha256:' + 'e'.repeat(64)],
  [3, 'other'],
  [4, false],
  [5, [binding(data)]],
  [5, [binding(data), { ...binding(managed), Type: 'volume' }]],
  [5, [binding(data), { ...binding(managed), Source: '/foreign' }]],
  [5, [binding(managed), { ...binding(data), RW: false }]],
  [5, [binding(managed), binding(data), binding(data)]],
] as const)('refuses a mismatched platform field %i', async (index, bad) => {
  const f = engine();
  const storage = await f.setup();
  f.controls.platform[index] = bad;
  await expect(storage.verify()).rejects.toThrow('storage platform');
});

it.each([
  '1000:1000:700:directory',
  '1000:1000:700:directory\n0:0:700:directory',
  '1000:1000:755:directory\n1000:1000:700:directory',
  '1000:1000:700:symbolic link\n1000:1000:700:directory',
])('rejects an incomplete or unsafe stat receipt %s', async (receipt) => {
  const f = engine();
  f.controls.permissions = receipt;
  await expect(f.setup()).rejects.toThrow('private');
});

async function deployment() {
  const f = engine();
  const storage = await f.setup();
  await storage.verify();
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-team-stack-storage-'));
  const cwd = join(scratch, 'deployment');
  const backup = join(scratch, 'backups', 'round-trip');
  await mkdir(join(cwd, 'deploy'), { recursive: true });
  await mkdir(backup, { recursive: true });
  const manifest = join(backup, 'backup.json');
  await writeFile(manifest, JSON.stringify({ dataDir: data, managedConfigDir: managed }));
  const server = createServer((_, res) => res.writeHead(200).end());
  onTestFinished(async () => {
    server.close();
    await rm(scratch, { recursive: true, force: true });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('listener failed');
  const origin = 'http://127.0.0.1:' + String(address.port);
  const target = {
    cwd,
    scratch,
    storage,
    origin,
    read: f.run,
    users: () => Promise.resolve([]),
    dockerConfig: scratch,
    compose: ['--file', 'deploy/compose.yml', '--project-name', 'project'],
  };
  const restore = async (commands: string, probe = origin) => {
    await writeFile(join(cwd, 'deploy/restore.sh'), 'set -e\n' + commands + '\n');
    return runScript({ ...target, origin: probe }, 'restore', [backup, '--confirm'], () =>
      Promise.reject(Error('unexpected start')),
    );
  };
  return { ...f, storage, manifest, backup, restore, scratch };
}

it('performs the delivered restore mkdir requests inside the verified holder and delegates relative deploy paths', async () => {
  const f = await deployment();
  const result = await f.restore(
    `mkdir -p ./deploy/nested\ntest -d ./deploy/nested\nmkdir -p .\nmkdir -p "${data}"\nmkdir -p "${managed}"`,
  );

  expect(result.status).toBe(0);
  expect(f.calls.filter((args) => args[0] === 'exec' && args.includes('-p'))).toEqual([
    ['exec', '--user', '1000:1000', holder, 'mkdir', '-p', data],
    ['exec', '--user', '1000:1000', holder, 'mkdir', '-p', managed],
  ]);
});

it.each(['dataDir', 'managedConfigDir'])(
  'rejects a restore pointing to an unexpected %s before executing the script',
  async (field) => {
    const f = await deployment();
    await writeFile(
      f.manifest,
      JSON.stringify({ dataDir: data, managedConfigDir: managed, [field]: f.scratch }),
    );
    await expect(f.restore('exit 0')).rejects.toThrow('restore paths');
  },
);

it.each(['disk', 'holder', 'platform', 'mode'])(
  'detects %s drift before a destructive restore',
  async (change) => {
    const f = await deployment();
    if (change === 'disk') f.controls.disk.CreatedAt = '2026-12-25T00:00:00Z';
    if (change === 'holder') f.controls.holder[4] = false;
    if (change === 'platform') f.controls.platform[0] = 'f'.repeat(64);
    if (change === 'mode') f.controls.permissions = '0:0:755:directory';
    await expect(f.restore('exit 0')).rejects.toThrow('storage');
  },
);

it('never acknowledges a failed mkdir and refuses further directory work', async () => {
  const f = await deployment();
  f.controls.failedMkdir = true;

  await expect(f.restore(`mkdir -p "${managed}"`)).rejects.toThrow('storage mkdir');
  expect(f.calls.filter((args) => args.includes('-p') && args.includes('mkdir'))).toHaveLength(1);
});

it('reports both the shell failure and lost platform after an engine mkdir fails', async () => {
  const f = await deployment();
  f.controls.failedMkdir = true;
  const command = `mkdir -p "${data}" || { echo 'restore: cannot create ${data}' >&2; exit 1; }`;
  await expect(f.restore(command, 'invalid-private-origin')).rejects.toThrow(
    new Error('restore (exit 1) directory/create, platform reconnect failed'),
  );
});

it.each(['foreign', 'traversal', 'argument'])(
  'does not send %s mkdir to the holder or an unrelated local destination',
  async (kind) => {
    const f = await deployment();
    const target =
      kind === 'foreign'
        ? join(f.scratch, 'unexpected')
        : kind === 'traversal'
          ? managed + '/../other'
          : data + '" "another';
    const result = await f.restore(`mkdir -p "${target}"`);

    expect(result.status).not.toBe(0);
    expect(f.calls.some((args) => args.includes('mkdir') && args.includes('-p'))).toBe(false);
  },
);

it.each(['directory', 'file'])('refuses an aliased %s before running a restore', async (kind) => {
  const f = await deployment();
  const source = kind === 'directory' ? f.backup : f.manifest;
  const destination = join(f.scratch, 'different');
  await rename(source, destination);
  await symlink(destination, source);
  await expect(f.restore('exit 0')).rejects.toThrow('restore source');
});

it('rejects a nested mount shadowing the verified platform path', async () => {
  const f = await deployment();
  f.controls.platform[5] = [binding(data), binding(managed), binding(data + '/other')];
  await expect(f.restore('exit 0')).rejects.toThrow('platform bind');
});
