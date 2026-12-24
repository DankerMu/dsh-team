import { existsSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import {
  A,
  B,
  BACKUP_COMPOSE,
  BACKUP_ENV,
  BRIDGE,
  type BackupRecord,
  DS_PATHS,
  EMPLOYEE_VOLUMES,
  IDS,
  LABEL_FORMAT,
  MOUNTS_FORMAT,
  PLATFORM_ID,
  PLATFORM_READS,
  type Result,
  type Scene,
  TAGS,
  VOLUMES_FORMAT,
  anonymous,
  archiveBody,
  backupJson,
  cleanup,
  contentDigest,
  employeeBridge,
  expected,
  runScript,
  scene,
  sha256,
  shown,
  tree,
  withDocumentServerVolumes,
  withUnenterable,
  writeBackup,
  writes,
} from './deploy-backup-fixture.ts';

// A run starts one node stand-in per docker call (about 40 in a success); alone a case takes a few
// seconds, and the full parallel pnpm check slows it several times over.
const CASE_MS = 60_000;
vi.setConfig({ testTimeout: CASE_MS });
// Cases run concurrently, each in its own directories, removed once the file is done.
afterAll(cleanup);

const USAGE = 'usage: deploy/restore.sh <backup-dir> --confirm\n';
const C = 'compose --project-directory . --env-file .env';
const restore = (s: Scene, args: string[], cwd?: string) =>
  runScript(s, 'restore', args, cwd ? { cwd } : {});
const lines = (result: Result) => result.calls.map((call) => shown('restore', call));
const dir = (s: Scene) => join(s.backups, 'b1');
const fresh = (path: string) => sha256(`fresh ${path}`);
const without = <T>(record: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

/** A scene with the Document Server's volumes and a sound backup of it in backups/b1. */
function prepared(change: (b: BackupRecord, s: Scene) => void = () => undefined) {
  const s = scene();
  withDocumentServerVolumes(s.world);
  const b = expected(s, DS_PATHS);
  change(b, s);
  writeBackup(dir(s), b);
  return { s, b };
}

/** The containers `compose stop` must have stopped, checked in this order. */
const STOPPED = ['dsh-team-platform', 'dsh-team-documentserver', 'dsh-team-documentserver-net'];
/** The calls of a restore that completes, per tasks.md group 32, from the first check on. */
function successCalls(
  b: BackupRecord,
  present: string[],
  containers: string[],
  current = anonymous,
  absent: string[] = [],
) {
  let n = 0;
  const run = (mode: string, mount: string, skip = '') =>
    `run --rm -i --name dsh-team-backup-<pid>-${String(++n)} --network none --user 0 ` +
    `--mount ${mount} --entrypoint bash ${IDS.platform} -c <helper> helper ${mode} ${skip}`;
  const into = (mount: string, skip = '') => [
    run('restore', mount),
    run('digest', `${mount},readonly`, skip),
  ];
  const vol = (name: string) => `type=volume,src=${name},dst=/dsh-team-volume`;
  const bind = (path: string) => `type=bind,"src=${path}",dst=/dsh-team-volume`;
  const names = b.volumes.map(({ name }) => name);
  return [
    ...[IDS.platform, IDS.user, IDS.documentserver].map(
      (id) => `image inspect --format {{.Id}} ${id}`,
    ),
    'volume ls --format {{.Name}}',
    ...names
      .filter((name) => present.includes(name))
      .map((name) => `volume inspect --format ${LABEL_FORMAT} ${name}`),
    `image inspect --format ${VOLUMES_FORMAT} ${IDS.documentserver}`,
    `${C} stop --timeout 30`,
    ...STOPPED.flatMap((name) => [
      `container inspect --format {{.State.Running}} ${name}`,
      ...(absent.includes(name) ? ['ps -a --format {{.Names}}'] : []),
      ...(name === 'dsh-team-platform' && !absent.includes(name) ? PLATFORM_READS : []),
    ]),
    'ps -a --filter label=dsh-team.user --format {{.Names}}',
    ...(containers.length
      ? [`stop --time 30 ${containers.join(' ')}`, `rm ${containers.join(' ')}`]
      : []),
    ...b.volumes.flatMap(({ name, user }) => [
      ...(present.includes(name) ? [] : [`volume create --label dsh-team.user=${user} ${name}`]),
      ...into(vol(name)),
    ]),
    ...into(bind(b.dataDir), 'admin.token'),
    ...into(bind(b.managedConfigDir)),
    `${C} up --no-start`,
    `container inspect --format ${MOUNTS_FORMAT} dsh-team-documentserver`,
    ...b.documentServerVolumes.flatMap(({ mount }) => into(vol(current(mount)))),
    `${C} up -d --wait`,
    `${C} exec -T platform node -e <probe>`,
  ];
}
const INSTANCES = [`dsh-team-u-${B}`, `dsh-team-u-${A}`, 'dsh-team-u-c0c0c0c0c0c0'];

it.concurrent(
  'disconnects an existing platform before restoring volumes, even without employee containers',
  async () => {
    const { s, b } = prepared();
    for (const name of INSTANCES) s.world.containers = without(s.world.containers, name);
    const a = employeeBridge(A);
    s.world.platformBridges = [{ ...a, attachedId: '' }];

    const result = await restore(s, [dir(s), '--confirm']);

    expect(result.status).toBe(0);
    const expectedCalls = successCalls(b, EMPLOYEE_VOLUMES, []);
    const index = expectedCalls.findIndex((line) => line.startsWith('run '));
    expectedCalls.splice(
      index,
      0,
      `network inspect --format ${BRIDGE} ${a.name}`,
      `container inspect --format {{.Name}} {{.State.Running}} ${PLATFORM_ID}`,
      `network disconnect ${a.id} ${PLATFORM_ID}`,
    );
    expect(lines(result)).toEqual(expectedCalls);
  },
);

it.concurrent('stops before emptying any volume on a failed platform disconnect', async () => {
  const { s } = prepared();
  s.world.platformBridges = [employeeBridge(A)];
  s.world.fail = ['network disconnect'];

  const result = await restore(s, [dir(s), '--confirm']);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`restore: cannot disconnect dsh-team-net-${A}\n`);
  expect(result.stderr).toContain('restore: stopped at disconnecting employee networks;');
  expect(lines(result).filter((line) => /^(run |volume create )| up /.test(line))).toEqual([]);
});

it.concurrent(
  'never removes employees when the stopped platform belongs to another project',
  async () => {
    const { s } = prepared();
    s.world.composePlatform = '';

    const result = await restore(s, [dir(s), '--confirm']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('restore: cannot verify the stopped platform\n');
    expect(writes(result.calls).map((call) => shown('restore', call))).toEqual([
      `${C} stop --timeout 30`,
    ]);
  },
);

it.concurrent(
  'restores into an existing deployment: .env and deploy/ first, then every recorded volume',
  async () => {
    const { s, b } = prepared();
    const data = tree(s.data);

    const result = await restore(s, [dir(s), '--confirm']);

    expect(result).toMatchObject({
      status: 0,
      stderr: '',
      stdout: `restore: restored ${dir(s)}\n`,
    });
    expect(lines(result)).toEqual(successCalls(b, EMPLOYEE_VOLUMES, INSTANCES));
    // Every compose call sees the backup's .env and deploy/compose.yml, not the deployment's.
    const compose = result.calls.filter((call) => call.argv[0] === 'compose');
    expect(new Set(compose.map(({ env = '', composeYml = '' }) => `${env} ${composeYml}`))).toEqual(
      new Set([`${sha256(BACKUP_ENV)} ${sha256(BACKUP_COMPOSE)}`]),
    );
    const fed = result.calls
      .filter((call) => call.argv.at(-2) === 'restore')
      .map((call) => call.stdin);
    expect(fed).toEqual(
      [
        ...b.volumes.map(({ name }) => name),
        b.dataDir,
        b.managedConfigDir,
        ...DS_PATHS.map(anonymous),
      ].map((source) => sha256(archiveBody(source))),
    );
    expect(tree(s.data)).toEqual(data);
  },
);

it.concurrent(
  'restores on a new host made by install.sh: creates labelled volumes and maps mounts to the new volumes',
  async () => {
    const { s, b } = prepared((record) => {
      record.documentServerVolumes = DS_PATHS.map((mount) => ({
        mount,
        digest: contentDigest(fresh(mount)),
      }));
    });
    rmSync(s.data, { recursive: true });
    // install.sh's .env: the two values the operator completes later are still empty.
    writeFileSync(join(s.deployment, '.env'), 'DEPLOY_DOCKER_GID=\nDOCUMENT_SERVER_JWT_SECRET=\n');
    rmSync(join(s.deployment, 'deploy/backup.sh'));
    s.world.volumes = { unrelated: null };
    s.world.containers = {
      'dsh-team-documentserver': {
        mounts: [1, 2, 0].map((i) => [fresh(DS_PATHS[i] ?? ''), DS_PATHS[i] ?? '']),
      },
    };

    const result = await restore(s, [dir(s), '--confirm']);

    expect(result).toMatchObject({ status: 0, stderr: '' });
    expect(lines(result)).toEqual(
      successCalls(b, [], [], fresh, ['dsh-team-platform', 'dsh-team-documentserver-net']),
    );
    expect(
      result.calls
        .filter((call) => call.argv[0] === 'compose')
        .map(({ env = '', composeYml = '' }) => `${env} ${composeYml}`),
    ).toEqual(Array(4).fill(`${sha256(BACKUP_ENV)} ${sha256(BACKUP_COMPOSE)}`));
    expect(tree(s.data)).toEqual({});
    const env = statSync(join(s.deployment, '.env'));
    expect(env.mode & 0o777).toBe(0o600);
    expect(tree(join(s.deployment, 'deploy'))).toEqual({
      'compose.yml': `644 ${sha256(BACKUP_COMPOSE)}`,
      'restore.sh': `755 ${sha256('restore stand-in\n')}`,
    });
  },
);

it.concurrent('keeps deploy/ files the backup does not hold and gives .env mode 0600', async () => {
  const { s } = prepared();
  writeFileSync(join(s.deployment, '.env'), 'OLD=1\n', { mode: 0o644 });

  await restore(s, [dir(s), '--confirm']);

  expect(statSync(join(s.deployment, '.env')).mode & 0o777).toBe(0o600);
  expect(tree(join(s.deployment, 'deploy'))).toEqual({
    'backup.sh': `755 ${sha256('deploy/backup.sh bytes\n')}`,
    'compose.yml': `644 ${sha256(BACKUP_COMPOSE)}`,
    'restore.sh': `755 ${sha256('restore stand-in\n')}`,
  });
});

it.concurrent('fails, naming the step, when a content digest differs after unpacking', async () => {
  const { s } = prepared();
  s.world.digests[EMPLOYEE_VOLUMES[1] ?? ''] = sha256('other');

  const result = await restore(s, [dir(s), '--confirm']);

  expect(result).toMatchObject({ status: 1, stdout: '' });
  expect(result.stderr).toBe(
    `restore: content digest mismatch after unpacking volume-${EMPLOYEE_VOLUMES[1] ?? ''}.tar\n` +
      `restore: stopped at restoring ${EMPLOYEE_VOLUMES[1] ?? ''}; the restore is unfinished, fix the cause and run the same command again\n`,
  );
  expect(lines(result).filter((line) => line.includes(' up '))).toEqual([]);
});

it.concurrent(
  'fails, naming the step, when the Document Server has no volume at a recorded mount',
  async () => {
    const { s } = prepared();
    const ds = s.world.containers['dsh-team-documentserver'];
    if (ds) ds.mounts = ds.mounts?.filter(([, path]) => path !== DS_PATHS[1]) ?? [];

    const result = await restore(s, [dir(s), '--confirm']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `restore: dsh-team-documentserver has no volume at ${DS_PATHS[1] ?? ''}\n`,
    );
    expect(result.stderr).toContain(
      `stopped at restoring the Document Server volume ${DS_PATHS[1] ?? ''};`,
    );
  },
);

// A2: `compose stop` stops only this directory's compose project; a container it does not own keeps
// running, and emptying the data directory under it must not happen.
it.concurrent.each(STOPPED)(
  'stops before any removal or unpacking when %s keeps running after the stop',
  async (name) => {
    const { s } = prepared();
    s.world.unstoppable = [name];
    const data = tree(s.data);

    const result = await restore(s, [dir(s), '--confirm']);

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 1,
      stdout: '',
      stderr:
        `restore: ${name} is still running after the stop: the compose project of this directory does not own it\n` +
        'restore: stopped at stopping the services; the restore is unfinished, fix the cause and run the same command again\n',
    });
    expect(writes(result.calls).map((call) => shown('restore', call))).toEqual([
      `${C} stop --timeout 30`,
    ]);
    expect(tree(s.data)).toEqual(data);
    // The write-back came first: the operator's rerun uses the backup's .env and deploy/.
    expect(result.calls.find((call) => call.argv[0] === 'compose')?.env).toBe(sha256(BACKUP_ENV));
  },
);

/** A refusal: exit status, these reasons, no write call and every snapshotted file unchanged. */
async function refused(s: Scene, args: string[], status: number, stderr: string, cwd?: string) {
  const before = tree(s.root);

  const result = await restore(s, args, cwd);

  expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
    status,
    stdout: '',
    stderr,
  });
  expect(writes(result.calls).map((call) => shown('restore', call))).toEqual([]);
  expect(tree(s.root)).toEqual(before);
  return result;
}

it.concurrent.each([
  ['no --confirm', (d: string) => [d]],
  ['--confirm first', (d: string) => ['--confirm', d]],
  ['another word', (d: string) => [d, '--yes']],
  ['a third argument', (d: string) => [d, '--confirm', '--confirm']],
  ['a directory named like an option', () => ['-b1', '--confirm']],
])('prints the usage and exits 2 on %s', async (_case, args) => {
  const { s } = prepared();

  const result = await refused(s, args(dir(s)), 2, USAGE);

  expect(result.calls).toEqual([]);
});

it.concurrent('refuses outside a deployment directory', async () => {
  const { s } = prepared();

  const result = await refused(
    s,
    [dir(s), '--confirm'],
    1,
    'restore: run deploy/restore.sh in the deployment directory\n',
    s.root,
  );

  expect(result.calls).toEqual([]);
});

it.concurrent.each(['home', 'work'])(
  'refuses an extra %s volume whose dot would match the last character of a recorded name',
  async (kind) => {
    const { s } = prepared();
    const extra = `dsh-team-${kind}-a1b2c3d4e5f.`;
    s.world.volumes[extra] = null;

    await refused(s, [dir(s), '--confirm'], 1, `restore: unlisted volume: ${extra}\n`);
  },
);

it.concurrent('refuses a linked deploy directory before writing through it', async () => {
  const { s } = prepared();
  const deploy = join(s.deployment, 'deploy');
  renameSync(deploy, join(s.root, 'outside'));
  symlinkSync(join(s.root, 'outside'), deploy);

  await refused(
    s,
    [dir(s), '--confirm'],
    1,
    'restore: unsafe deployment target: deploy/compose.yml\n' +
      'restore: unsafe deployment target: deploy/restore.sh\n',
  );
});

it.concurrent('rejects a linked target before replacing even the first deploy file', async () => {
  const { s } = prepared();
  symlinkSync('compose.yml', join(s.deployment, 'deploy/restore.sh'));

  await refused(
    s,
    [dir(s), '--confirm'],
    1,
    'restore: unsafe deployment target: deploy/restore.sh\n',
  );
});

const VOLUME = EMPLOYEE_VOLUMES[0] ?? '';
it.concurrent.each<[string, (s: Scene) => void, string]>([
  [
    'an unlisted file',
    (s) => {
      writeFileSync(join(dir(s), 'extra'), 'x');
    },
    'unlisted extra',
  ],
  [
    'a missing file',
    (s) => {
      rmSync(join(dir(s), 'env'));
    },
    'missing env',
  ],
  [
    'an altered archive',
    (s) => {
      writeFileSync(join(dir(s), `volume-${VOLUME}.tar`), 'changed');
    },
    `digest mismatch: volume-${VOLUME}.tar`,
  ],
  [
    'an employee volume after the backup',
    (s) => (s.world.volumes['dsh-team-home-c0c0c0c0c0c0'] = 'c0c0c0c0c0c0'),
    'unlisted volume: dsh-team-home-c0c0c0c0c0c0',
  ],
  [
    'an existing volume with another label',
    (s) => (s.world.volumes[VOLUME] = B),
    `label mismatch: ${VOLUME}`,
  ],
  [
    'a missing user image',
    (s) => (s.world.images = without(s.world.images, IDS.user)),
    `missing image: ${TAGS.user} ${IDS.user}`,
  ],
  [
    'an undeclared Document Server mount',
    (s) =>
      (s.world.images[IDS.documentserver] = { id: IDS.documentserver, volumes: DS_PATHS.slice(1) }),
    `Document Server mount not declared by ${TAGS.documentserver}: ${DS_PATHS[0] ?? ''}`,
  ],
])('refuses %s with no write', async (_case, arrange, reason) => {
  const { s } = prepared();
  arrange(s);

  await refused(s, [dir(s), '--confirm'], 1, `restore: ${reason}\n`);
});

it.concurrent('refuses a backup.json that does not match the layout', async () => {
  const s = scene();
  const b = expected(s);
  writeBackup(dir(s), b, backupJson(b).replace('  "time"', '  "extra": 1,\n  "time"'));

  await refused(s, [dir(s), '--confirm'], 1, 'restore: backup.json does not match the layout\n');
});

const NOT_CANONICAL = [
  ['/', 'the root'],
  ['/srv/../etc', 'a .. component'],
  ['srv/data', 'a relative path'],
  ['/srv/data/', 'a trailing slash'],
  ['/srv//data', 'a double slash'],
];
it.concurrent.each(
  (['dataDir', 'managedConfigDir'] as const).flatMap((key) =>
    NOT_CANONICAL.map(([path = '', what = '']) => [key, path, what] as const),
  ),
)('refuses a recorded %s %s (%s)', async (key, path) => {
  const s = scene();
  writeBackup(dir(s), { ...expected(s), [key]: path });

  await refused(
    s,
    [dir(s), '--confirm'],
    1,
    `restore: backup.json: ${key} is not a canonical absolute path\n`,
  );
});

it.concurrent('refuses a recorded Document Server mount with a .. component', async () => {
  const mount = '/var/lib/../onlyoffice';
  const { s } = prepared((b) => {
    b.documentServerVolumes = [{ mount, digest: contentDigest(mount) }];
  });

  await refused(
    s,
    [dir(s), '--confirm'],
    1,
    `restore: backup.json: invalid Document Server mount ${mount}\n` +
      `restore: Document Server mount not declared by ${TAGS.documentserver}: ${mount}\n`,
  );
});

it.concurrent.each([
  ['a name of the wrong shape', { name: 'dsh-team-home-abc', user: 'abc' }],
  ['a label that is not the name suffix', { name: `dsh-team-home-${A}`, user: B }],
])('refuses a recorded employee volume with %s', async (_case, volume) => {
  const s = scene();
  s.world.volumes = {};
  writeBackup(dir(s), {
    ...expected(s),
    volumes: [{ ...volume, digest: contentDigest(volume.name) }],
  });

  await refused(
    s,
    [dir(s), '--confirm'],
    1,
    `restore: backup.json: invalid employee volume ${volume.name}\n`,
  );
});

it.concurrent.each([
  ['the data directory', 'dataDir'],
  ['the managed configuration directory', 'managedConfigDir'],
] as const)('refuses a backup directory inside %s', async (_case, key) => {
  const s = scene();
  const b = { ...expected(s), [key]: s.backups };
  writeBackup(dir(s), b);

  await refused(
    s,
    [dir(s), '--confirm'],
    1,
    `restore: the backup directory is inside ${b.dataDir}, ${b.managedConfigDir} or deploy/\n`,
  );
});

// R2: an operator other than uid 1000 cannot enter the platform's 0700 directories; the guard
// resolves them through their parents and the restore goes ahead (helpers write them as root).
it.concurrent('restores when the data and managed directories cannot be entered', async () => {
  const { s, b } = prepared();

  const result = await withUnenterable([s.data, s.managed], () =>
    restore(s, [dir(s), '--confirm']),
  );

  expect(result).toMatchObject({ status: 0, stderr: '', stdout: `restore: restored ${dir(s)}\n` });
  expect(lines(result)).toEqual(successCalls(b, EMPLOYEE_VOLUMES, INSTANCES));
});

// R2: a recorded directory that is itself a link is resolved through the link.
it.concurrent(
  'refuses a backup directory inside a managed directory that is a link to its parent',
  async () => {
    const s = scene();
    const link = join(s.root, 'managed link');
    symlinkSync(s.backups, link);
    const b = { ...expected(s), managedConfigDir: link };
    writeBackup(dir(s), b);

    await refused(
      s,
      [dir(s), '--confirm'],
      1,
      `restore: the backup directory is inside ${s.data}, ${link} or deploy/\n`,
    );
  },
);

// A1: /srv -> /data style links. The directory is recorded through a link to its parent while the
// backup is named by its physical path: emptying the directory would delete the backup in use.
it.concurrent.each([
  ['the data directory', 'dataDir'],
  ['the managed configuration directory', 'managedConfigDir'],
] as const)('refuses a backup directory inside %s recorded through a link', async (_case, key) => {
  const s = scene();
  const link = join(s.root, 'srv link');
  symlinkSync(join(s.root, 'srv data'), link);
  const physical = key === 'dataDir' ? s.data : s.managed;
  const b = { ...expected(s), [key]: join(link, physical.slice(physical.lastIndexOf('/') + 1)) };
  const inside = join(physical, 'bk');
  writeBackup(inside, b);

  await refused(
    s,
    [inside, '--confirm'],
    1,
    `restore: the backup directory is inside ${b.dataDir}, ${b.managedConfigDir} or deploy/\n`,
  );
});

it.concurrent('lists every reason when several checks fail', async () => {
  const { s } = prepared();
  writeFileSync(join(dir(s), 'managed-config.tar'), 'changed');
  s.world.images = without(s.world.images, IDS.platform);
  s.world.volumes['dsh-team-work-c0c0c0c0c0c0'] = 'c0c0c0c0c0c0';

  await refused(
    s,
    [dir(s), '--confirm'],
    1,
    'restore: digest mismatch: managed-config.tar\n' +
      `restore: missing image: ${TAGS.platform} ${IDS.platform}\n` +
      'restore: unlisted volume: dsh-team-work-c0c0c0c0c0c0\n',
  );
});

it.concurrent('refuses a backup directory that does not exist', async () => {
  const s = scene();

  await refused(
    s,
    [join(s.backups, 'missing'), '--confirm'],
    1,
    `restore: cannot enter ${join(s.backups, 'missing')}\n`,
  );
  expect(existsSync(join(s.backups, 'missing'))).toBe(false);
});
