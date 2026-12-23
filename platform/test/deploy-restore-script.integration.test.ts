import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import {
  A,
  B,
  type BackupRecord,
  DS_PATHS,
  EMPLOYEE_VOLUMES,
  ENV,
  IDS,
  LABEL_FORMAT,
  MOUNTS_FORMAT,
  type Result,
  type Scene,
  TAGS,
  VOLUMES_FORMAT,
  anonymous,
  archiveBody,
  backupJson,
  cleanup,
  contentDigest,
  expected,
  runScript,
  scene,
  sha256,
  shown,
  tree,
  withDocumentServerVolumes,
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

/** The calls of a restore that completes, per tasks.md group 32, from the first check on. */
function successCalls(
  b: BackupRecord,
  present: string[],
  containers: string[],
  current = anonymous,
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
    const compose = result.calls.filter((call) => call.argv[0] === 'compose');
    expect(new Set(compose.map((call) => call.env))).toEqual(new Set([sha256(ENV)]));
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
    expect(lines(result)).toEqual(successCalls(b, [], [], fresh));
    expect(
      result.calls.filter((call) => call.argv[0] === 'compose').map((call) => call.env),
    ).toEqual(Array(4).fill(sha256(ENV)));
    expect(tree(s.data)).toEqual({});
    const env = statSync(join(s.deployment, '.env'));
    expect(env.mode & 0o777).toBe(0o600);
    expect(tree(join(s.deployment, 'deploy'))).toEqual({
      'compose.yml': `644 ${sha256('services: {}\n')}`,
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
    'compose.yml': `644 ${sha256('services: {}\n')}`,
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

it.concurrent.each([
  ['/', 'the root'],
  [`/srv/../etc`, 'a .. component'],
  ['srv/data', 'a relative path'],
  ['/srv/data/', 'a trailing slash'],
])('refuses a recorded data directory %s (%s)', async (dataDir) => {
  const s = scene();
  writeBackup(dir(s), { ...expected(s), dataDir });

  await refused(
    s,
    [dir(s), '--confirm'],
    1,
    'restore: backup.json: dataDir is not a canonical absolute path\n',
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

it.concurrent('refuses a backup directory inside a directory it would empty', async () => {
  const s = scene();
  const b = { ...expected(s), dataDir: join(s.backups) };
  writeBackup(dir(s), b);

  await refused(
    s,
    [dir(s), '--confirm'],
    1,
    `restore: the backup directory is inside ${s.backups}, ${s.managed} or deploy/\n`,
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
