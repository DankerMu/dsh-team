// Docker Desktop rewrites owners and directory mtimes on host shares. Use the
// daemon's Linux filesystem for the two bind sources that actually round-trip.
// A holder keeps Docker's reference to the private volume until journal retirement.
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { OWNER_LABEL, record } from './docker-cleanup.ts';
import type { DockerOutput } from './deployment-compose-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';

const PLATFORM = 'dsh-team-platform';
const FULL = /^[a-f0-9]{64}$/;
// Do not inspect the environment of the platform or print arbitrary metadata.
const VIEW =
  '[{{json .Id}},{{json .Name}},{{json .Image}},{{json (index .Config.Labels "dsh-team.test-run")}},{{json .State.Running}},{{json .Mounts}}]';

function requireStorage(ok: boolean, reason: string): asserts ok {
  if (!ok) throw new Error('Stack storage ' + reason);
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Stack storage invalid metadata');
  }
}

async function volumeIdentity(run: DockerOutput, name: string, runId: string, root: string) {
  const disk = record(json(await run(['volume', 'inspect', '--format', '{{json .}}', name])));
  requireStorage(
    disk.Name === name &&
      disk.Scope === 'local' &&
      disk.Driver === 'local' &&
      disk.Mountpoint === root &&
      isDeepStrictEqual(disk.Labels, { [OWNER_LABEL]: runId }) &&
      (disk.Options === null || isDeepStrictEqual(disk.Options, {})) &&
      typeof disk.CreatedAt === 'string' &&
      Number.isFinite(Date.parse(disk.CreatedAt)),
    'volume identity mismatch',
  );
  return disk.CreatedAt;
}

async function inspect(run: DockerOutput, name: string, image: string, runId: string, id?: string) {
  const value = json(await run(['container', 'inspect', '--format', VIEW, id ?? name]));
  const reason = (name === PLATFORM ? 'platform' : 'holder') + ' identity mismatch';
  requireStorage(Array.isArray(value), reason);
  const fields: unknown[] = value;
  const [current, actualName, actualImage, owner, running, mounts] = fields;
  requireStorage(
    typeof current === 'string' &&
      FULL.test(current) &&
      (!id || current === id) &&
      actualName === '/' + name &&
      actualImage === image &&
      owner === runId &&
      running === true &&
      Array.isArray(mounts),
    reason,
  );
  return { current, mounts: mounts.map(record) };
}

function samePath(mount: Record<string, unknown>, path: string) {
  return mount.Source === path && mount.Destination === path && mount.RW === true;
}

async function restorePaths(backup: string, scratch: string) {
  try {
    const owned = join(await realpath(scratch), 'backups', 'round-trip');
    requireStorage(
      (await realpath(backup)) === owned && (await realpath(owned)) === owned,
      'restore source',
    );
    const file = await open(
      join(owned, 'backup.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const meta = await file.stat();
      requireStorage(meta.isFile() && meta.nlink === 1, 'restore source');
      return record(json(await file.readFile('utf8')));
    } finally {
      await file.close();
    }
  } catch {
    throw new Error('Stack storage invalid restore source');
  }
}

export type StackStorage = Awaited<ReturnType<typeof createStackStorage>>;

export async function createStackStorage(
  execute: DockerOutput,
  { runId, registerResourceAsync }: Pick<UserImageLifecycle, 'runId' | 'registerResourceAsync'>,
  image: string,
) {
  requireStorage(
    /^[a-f0-9-]{36}$/.test(runId) && /^sha256:[a-f0-9]{64}$/.test(image),
    'invalid invocation',
  );
  const name = 'dsh-team-test-' + runId + '-storage';
  const root = '/var/lib/docker/volumes/' + name + '/_data';
  const keeper = name + '-holder';
  const label = OWNER_LABEL + '=' + runId;
  const dataDir = join(root, 'platform-data');
  const managedDir = join(root, 'managed');
  const paths = [dataDir, managedDir];
  const run: DockerOutput = async (args) => {
    try {
      return await execute(args, 30_000);
    } catch {
      throw new Error('Stack storage Docker command failed');
    }
  };
  const owner = { [OWNER_LABEL]: runId };
  await registerResourceAsync('volume', name, owner);
  await registerResourceAsync('container', keeper, owner);
  requireStorage(
    (await run(['volume', 'create', '--driver', 'local', '--label', label, name])).trim() === name,
    'volume creation failed',
  );
  const created = await volumeIdentity(run, name, runId, root);
  // Eight hours bounds the holder beyond the stack case's 25,998s ceiling.
  // No copy-up or initialization until both Engine identities have been verified.
  const id = (
    await run([
      'run',
      '--detach',
      '--pull=never',
      '--name',
      keeper,
      '--label',
      label,
      '--read-only',
      '--network',
      'none',
      '--mount',
      'type=volume,src=' + name + ',dst=' + root + ',volume-nocopy',
      '--entrypoint',
      'sleep',
      image,
      '28800',
    ])
  ).trim();
  requireStorage(FULL.test(id), 'holder ID missing');
  const checkHolder = async () => {
    const { mounts } = await inspect(run, keeper, image, runId, id);
    const [mount] = mounts;
    requireStorage(
      mounts.length === 1 &&
        !!mount &&
        mount.Type === 'volume' &&
        mount.Driver === 'local' &&
        mount.Name === name &&
        samePath(mount, root),
      'holder mount mismatch',
    );
    requireStorage((await volumeIdentity(run, name, runId, root)) === created, 'volume replaced');
  };
  const execAs = (uid: string, ...args: string[]) => run(['exec', '--user', uid, id, ...args]);
  const checkDirectories = async () => {
    const info = await execAs('1000:1000', 'stat', '-c', '%u:%g:%a:%F', ...paths);
    requireStorage(
      info.trimEnd() === '1000:1000:700:directory\n1000:1000:700:directory',
      'directories not private',
    );
  };
  await checkHolder();
  try {
    await execAs('0', 'mkdir', '-m', '700', ...paths);
    await execAs('0', 'chown', '1000:1000', ...paths);
  } catch {
    throw new Error('Stack storage initialization failed');
  }
  await checkDirectories();

  let platformId: string | undefined;
  const verify = async (restore?: { backup: string; scratch: string }) => {
    await checkHolder();
    await checkDirectories();
    const { current, mounts } = await inspect(run, PLATFORM, image, runId, platformId);
    for (const path of paths) {
      const matching = mounts.filter(
        (m) =>
          m.Destination === path ||
          (typeof m.Destination === 'string' && m.Destination.startsWith(path + '/')),
      );
      const [mount] = matching;
      requireStorage(
        matching.length === 1 && !!mount && mount.Type === 'bind' && samePath(mount, path),
        'platform bind mismatch',
      );
    }
    platformId = current;
    if (restore) {
      const data = await restorePaths(restore.backup, restore.scratch);
      requireStorage(
        data.dataDir === dataDir && data.managedConfigDir === managedDir,
        'restore paths changed',
      );
    }
  };
  const ensure = async (kind: 'data' | 'managed') => {
    await checkHolder();
    await checkDirectories();
    try {
      await execAs('1000:1000', 'mkdir', '-p', kind === 'data' ? dataDir : managedDir);
    } catch {
      throw new Error('Stack storage mkdir failed');
    }
  };
  return Object.freeze({ dataDir, managedDir, verify, ensure });
}
