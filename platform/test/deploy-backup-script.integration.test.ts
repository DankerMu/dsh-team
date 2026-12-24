import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import {
  A,
  B,
  BRIDGE,
  CANARY,
  DS_PATHS,
  EMPLOYEE_VOLUMES,
  ENV_FORMAT,
  HELP,
  IDS,
  LABEL_FORMAT,
  MOUNTS_FORMAT,
  PLATFORM_ID,
  PLATFORM_READS,
  type Result,
  SCRIPTS,
  type Scene,
  type World,
  TAGS,
  archives,
  backupJson,
  cleanup,
  employeeBridge,
  expected,
  runScript,
  scene,
  scriptText,
  sha256,
  shown,
  tree,
  withDocumentServerVolumes,
  withUnenterable,
  writes,
} from './deploy-backup-fixture.ts';

// A run starts one node stand-in per docker call (about 30 in a success); alone a case takes about
// 2 s, and the full parallel pnpm check slows it several times over.
const CASE_MS = 30_000;
vi.setConfig({ testTimeout: CASE_MS });
// The unhealthy case starts 120 probe stand-ins (sleep is a stand-in that returns at once).
const PROBES_MS = 4 * CASE_MS;
// Cases run concurrently, each in its own directories, removed once the file is done.
afterAll(cleanup);

const USAGE = 'usage: deploy/backup.sh [--force] <backup-dir>\n';
const C = 'compose --project-directory . --env-file .env';
const FINAL = 'backup: 忙碌或状态未知，什么都没有停止；确认没有员工在工作后加 --force 重跑\n';
const UNCONFIRMED = '忙碌状态无法确认';
const EARLY = '忙碌状态未知（平台早于忙碌检查）';
const BUSY = `${A}\ta@example.com\t回合运行中\n${B}\tb@example.com\t编辑器打开\n${B}\tb@example.com\t状态未知\n`;

const snapshot = (s: Scene) => tree(s.root);
const target = (s: Scene) => join(s.backups, 'b1');
const backup = (s: Scene, args: string[] = [target(s)], options = {}) =>
  runScript(s, 'backup', args, options);
const lines = (result: Result) => result.calls.map((call) => shown('backup', call));
const bind = (path: string) => `type=bind,"src=${path}",dst=/dsh-team-volume,readonly`;
const vol = (name: string) => `type=volume,src=${name},dst=/dsh-team-volume,readonly`;

/** The calls of a backup that completes, per tasks.md group 32, from the first inspection on. */
function successCalls(s: Scene, mounts: string[] = []) {
  let n = 0;
  const run = (mode: string, mount: string, skip: string) =>
    `run --rm -i --name dsh-team-backup-<pid>-${String(++n)} --network none --user 0 ` +
    `--mount ${mount} --entrypoint bash ${IDS.platform} -c <helper> helper ${mode} ${skip}`;
  const archive = (mount: string, skip = '') => [
    run('archive', mount, skip),
    run('digest', mount, skip),
  ];
  const inspect = (format: string, name = 'dsh-team-platform') =>
    `container inspect --format ${format} ${name}`;
  return [
    inspect('{{.Image}}'),
    inspect('{{.Config.Image}}'),
    ...['PLATFORM_DATA_DIR', 'PLATFORM_MANAGED_CONFIG_DIR', 'PLATFORM_USER_IMAGE'].map((key) =>
      inspect(ENV_FORMAT(key)),
    ),
    `image inspect --format {{.Id}} ${TAGS.user}`,
    inspect('{{.Image}}', 'dsh-team-documentserver'),
    inspect('{{.Config.Image}}', 'dsh-team-documentserver'),
    inspect(MOUNTS_FORMAT, 'dsh-team-documentserver'),
    `${C} exec -T platform node platform/dist/cli.js --help`,
    `${C} exec -T platform node platform/dist/cli.js busy`,
    `${C} stop --timeout 30 platform`,
    inspect('{{.State.Running}}'),
    ...PLATFORM_READS,
    'ps --filter label=dsh-team.user --format {{.Names}}',
    'volume ls --format {{.Name}}',
    ...EMPLOYEE_VOLUMES.map((name) => `volume inspect --format ${LABEL_FORMAT} ${name}`),
    `stop --time 30 dsh-team-u-${B} dsh-team-u-${A}`,
    `${C} stop --timeout 30 documentserver`,
    inspect('{{.State.Running}}', 'dsh-team-documentserver'),
    ...archive(bind(s.data), 'admin.token'),
    ...archive(bind(s.managed)),
    ...EMPLOYEE_VOLUMES.flatMap((name) => archive(vol(name))),
    ...mounts.flatMap((mount) => archive(vol(sha256(`anonymous ${mount}`)))),
    `${C} up -d`,
    `${C} exec -T platform node -e <probe>`,
  ];
}

/** Every file of a completed backup with its mode and digest, as tree() lists it. */
function backupTree(
  s: Scene,
  mounts: string[] = [],
  interrupted: Parameters<typeof backupJson>[0]['interrupted'] = [],
) {
  const record = { ...expected(s, mounts), interrupted };
  const file = (body: string) => `600 ${sha256(body)}`;
  const files: Record<string, string> = {
    env: file(readFileSync(join(s.deployment, '.env'), 'utf8')),
    deploy: 'dir 700',
    'deploy/backup.sh': `755 ${sha256('deploy/backup.sh bytes\n')}`,
    'deploy/compose.yml': `644 ${sha256('deploy/compose.yml bytes\n')}`,
    'backup.json': file(backupJson(record)),
  };
  for (const [name, body] of Object.entries(archives(record))) files[name] = file(body);
  return files;
}
/** manifest.sha256 as the fixture specifies it: every other file, byte order, sha256 of each. */
function manifest(dir: string) {
  const paths = Object.entries(tree(dir))
    .filter(([path, entry]) => !entry.startsWith('dir') && path !== 'manifest.sha256')
    .map(([path]) => path)
    .sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)));
  return paths.map((path) => `${sha256(readFileSync(join(dir, path)))}  ${path}\n`).join('');
}

it.concurrent(
  'backs up an idle deployment: stops, archives through helpers, restarts, writes the layout',
  async () => {
    const s = scene();

    const result = await backup(s);

    const dir = target(s);
    expect(result).toMatchObject({ status: 0, stderr: '', stdout: `backup: wrote ${dir}\n` });
    expect(lines(result)).toEqual(successCalls(s));
    const composeFiles = result.calls
      .filter((call) => call.argv[0] === 'compose')
      .map((c) => c.composeFile);
    expect(new Set(composeFiles)).toEqual(new Set(['deploy/compose.yml']));
    const { 'manifest.sha256': list, ...files } = tree(dir);
    expect(files).toEqual(backupTree(s));
    expect(list).toBe(`600 ${sha256(manifest(dir))}`);
    expect(readFileSync(join(dir, 'manifest.sha256'), 'utf8')).toBe(manifest(dir));
    expect(readFileSync(join(dir, 'backup.json'), 'utf8')).toBe(backupJson(expected(s)));
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(existsSync(`${dir}.work`)).toBe(false);
    expect(`${result.stdout}${result.stderr}`).not.toContain(CANARY);
  },
);

it.concurrent('archives the Document Server volumes by mount path in byte order', async () => {
  const s = scene();
  withDocumentServerVolumes(s.world);

  const result = await backup(s);

  expect(result.status).toBe(0);
  expect(lines(result)).toEqual(successCalls(s, DS_PATHS));
  const files = tree(target(s));
  delete files['manifest.sha256'];
  expect(files).toEqual(backupTree(s, DS_PATHS));
  expect(readFileSync(join(target(s), 'backup.json'), 'utf8')).toBe(
    backupJson(expected(s, DS_PATHS)),
  );
});

it.concurrent(
  'never calls down and leaves the data directory without admin.token in the archive',
  async () => {
    const s = scene();

    const result = await backup(s);

    expect(lines(result).filter((line) => / down( |$)/.test(line))).toEqual([]);
    const data = lines(result).filter((line) => line.includes(`src=${s.data}"`));
    expect(data.map((line) => line.split(' ').slice(-2).join(' '))).toEqual([
      'archive admin.token',
      'digest admin.token',
    ]);
  },
);

it.concurrent('passes an operator COMPOSE_FILE through unchanged', async () => {
  const s = scene();
  const composeFile = 'deploy/compose.yml:/srv/override.json';

  const result = await backup(s, [target(s)], { composeFile });

  const compose = result.calls.filter((call) => call.argv[0] === 'compose');
  expect(compose.map((call) => call.composeFile)).toEqual(compose.map(() => composeFile));
});

it.concurrent('uses the same helper text as restore.sh', () => {
  expect(scriptText('backup', 'HELPER')).toBe(scriptText('restore', 'HELPER'));
  expect(scriptText('backup', 'PROBE')).toBe(scriptText('restore', 'PROBE'));
  const detach = (script: keyof typeof SCRIPTS) =>
    /^platform_id=''[\s\S]*?^\)$/m.exec(readFileSync(SCRIPTS[script], 'utf8'))?.[0];
  expect(detach('backup')).toBeDefined();
  expect(detach('backup')).toBe(detach('restore'));
});

/** A refusal: the given exit and stderr, no write call, every snapshotted file unchanged. */
async function refused(s: Scene, args: string[], status: number, stderr: string, cwd?: string) {
  const before = snapshot(s);

  const result = await backup(s, args, cwd ? { cwd } : {});

  expect({ status: result.status, stderr: result.stderr, stdout: result.stdout }).toEqual({
    status,
    stderr,
    stdout: '',
  });
  expect(writes(result.calls).map((call) => shown('backup', call))).toEqual([]);
  expect(snapshot(s)).toEqual(before);
  return result;
}

it.concurrent.each([
  ['no argument', () => []],
  ['two directories', (dir: string) => [dir, dir]],
  ['only --force', () => ['--force']],
  ['--force twice', (dir: string) => ['--force', '--force', dir]],
  ['an unknown option', (dir: string) => ['--quick', dir]],
  ['a directory named like an option', () => ['-b1']],
])('prints the usage and exits 2 on %s', async (_case, args) => {
  const s = scene();

  const result = await refused(s, args(target(s)), 2, USAGE);

  expect(result.calls).toEqual([]);
});

it.concurrent('refuses outside a deployment directory', async () => {
  const s = scene();

  const result = await refused(
    s,
    [target(s)],
    1,
    'backup: run deploy/backup.sh in the deployment directory\n',
    s.root,
  );

  expect(result.calls).toEqual([]);
});

it.concurrent.each([
  ['the backup directory', ''],
  ['its .work directory', '.work'],
])('refuses when %s exists and leaves it in place', async (_case, suffix) => {
  const s = scene();
  mkdirSync(`${target(s)}${suffix}`);

  const result = await refused(s, [target(s)], 1, `backup: ${target(s)}${suffix} exists\n`);

  expect(result.calls).toEqual([]);
  expect(existsSync(`${target(s)}${suffix}`)).toBe(true);
});

it.concurrent.each([
  ['the data directory', (s: Scene) => s.data],
  ['the managed configuration directory', (s: Scene) => s.managed],
  ['deploy/', (s: Scene) => join(s.deployment, 'deploy')],
])('refuses a backup directory inside %s', async (_case, inside) => {
  const s = scene();

  await refused(
    s,
    [join(inside(s), 'b1')],
    1,
    `backup: the backup directory is inside ${s.data}, ${s.managed} or deploy/\n`,
  );
});

// A1: /srv -> /data style links. The directory is recorded through a link to its parent while the
// backup directory resolves physically into it.
it.concurrent.each([
  ['the data directory', 1],
  ['the managed configuration directory', 2],
])('refuses a backup directory inside %s recorded through a link', async (_case, index) => {
  const s = scene();
  const link = join(s.root, 'srv link');
  symlinkSync(join(s.root, 'srv data'), link);
  const env = s.world.containers['dsh-team-platform']?.env ?? [];
  const [data, managed] = [join(link, 'platform'), join(link, 'managed,config')];
  env[index] = index === 1 ? `PLATFORM_DATA_DIR=${data}` : `PLATFORM_MANAGED_CONFIG_DIR=${managed}`;
  const recorded = index === 1 ? [data, s.managed] : [s.data, managed];

  await refused(
    s,
    [join(index === 1 ? s.data : s.managed, 'b1')],
    1,
    `backup: the backup directory is inside ${recorded[0] ?? ''}, ${recorded[1] ?? ''} or deploy/\n`,
  );
});

// R2: an operator other than uid 1000 cannot enter the platform's 0700 directories; the guard
// resolves them through their parents and the backup goes ahead (helpers read them as root).
it.concurrent('backs up when the data and managed directories cannot be entered', async () => {
  const s = scene();

  const result = await withUnenterable([s.data, s.managed], () => backup(s));

  expect(result).toMatchObject({ status: 0, stderr: '', stdout: `backup: wrote ${target(s)}\n` });
  expect(lines(result)).toEqual(successCalls(s));
});

// R2: a recorded directory that is itself a link is resolved through the link.
it.concurrent(
  'refuses a backup directory inside a data directory that is a link to its parent',
  async () => {
    const s = scene();
    const link = join(s.root, 'data link');
    symlinkSync(s.backups, link);
    const env = s.world.containers['dsh-team-platform']?.env ?? [];
    env[1] = `PLATFORM_DATA_DIR=${link}`;

    await refused(
      s,
      [target(s)],
      1,
      `backup: the backup directory is inside ${link}, ${s.managed} or deploy/\n`,
    );
  },
);

it.concurrent('refuses when the platform container does not exist', async () => {
  const s = scene();
  delete s.world.containers['dsh-team-platform'];

  await refused(s, [target(s)], 1, 'backup: no container dsh-team-platform\n');
});

it.concurrent('refuses a recorded path holding a quote', async () => {
  const s = scene();
  const env = s.world.containers['dsh-team-platform']?.env ?? [];
  env[1] = `PLATFORM_DATA_DIR=${s.root}/da"ta`;

  await refused(s, [target(s)], 1, 'backup: PLATFORM_DATA_DIR is not a canonical absolute path\n');
});

const INVALID_DEPLOY = 'backup: deploy/ contains an unsupported entry or file name\n';
it.concurrent('refuses a linked deploy root even with --force', async () => {
  const s = scene();
  const deploy = join(s.deployment, 'deploy');
  renameSync(deploy, join(s.root, 'outside'));
  symlinkSync(join(s.root, 'outside'), deploy);

  await refused(s, ['--force', target(s)], 1, INVALID_DEPLOY);
});

it.concurrent('refuses a link under deploy before stopping any service', async () => {
  const s = scene();
  symlinkSync('compose.yml', join(s.deployment, 'deploy/linked'));

  await refused(s, [target(s)], 1, INVALID_DEPLOY);
});

it.concurrent(
  'round-trips a deploy file with two spaces before dots in its name',
  async () => {
    const s = scene();
    const file = join(s.deployment, 'deploy', 'settings  ..');
    writeFileSync(file, 'original', { mode: 0o755 });
    const before = tree(s.deployment);

    expect((await backup(s)).status).toBe(0);
    writeFileSync(file, 'changed');
    const result = await runScript(s, 'restore', [target(s), '--confirm']);

    expect(result).toMatchObject({ status: 0, stderr: '' });
    expect(tree(s.deployment)).toEqual(before);
  },
  2 * CASE_MS,
);

it.concurrent.each(['a\\b', 'tab\tname', 'line\nbreak'])(
  'refuses a deploy entry that cannot round-trip through the manifest: %j',
  async (name) => {
    const s = scene();
    mkdirSync(join(s.deployment, 'deploy', name));
    writeFileSync(join(s.deployment, 'deploy', name, 'settings'), 'settings');

    await refused(s, [target(s)], 1, INVALID_DEPLOY);
  },
);

const reasonOnly = (reason: string) => `backup: ${reason}\n${FINAL}`;
it.concurrent('refuses when the help call itself fails', async () => {
  const s = scene();
  s.world.help = { status: 1, stdout: '' };

  await refused(s, [target(s)], 1, reasonOnly(UNCONFIRMED));
});

it.concurrent('refuses a platform whose help has no busy', async () => {
  const s = scene();
  s.world.help = { status: 0, stdout: 'Usage: admin create <email> | probe ragflow | busybox\n' };

  await refused(s, [target(s)], 1, reasonOnly(EARLY));
});

it.concurrent('refuses a busy deployment and lists every affected employee', async () => {
  const s = scene();
  s.world.busy = { status: 1, stdout: BUSY };

  await refused(
    s,
    [target(s)],
    1,
    'backup: a@example.com\t回合运行中\nbackup: b@example.com\t编辑器打开\n' +
      `backup: b@example.com\t状态未知\n${FINAL}`,
  );
});

const UNCONFIRMED_FORMS: [string, { status: number; stdout: string }][] = [
  ['exit 0 with output', { status: 0, stdout: BUSY }],
  ['exit 0 with just a newline', { status: 0, stdout: '\n' }],
  ['exit 0 with a NUL byte', { status: 0, stdout: '\x00' }],
  ['a trailing blank line', { status: 1, stdout: `${BUSY}\n` }],
  ['a truncated final line', { status: 1, stdout: BUSY.trimEnd() }],
  ['exit 1 without output', { status: 1, stdout: '' }],
  ['exit 137', { status: 137, stdout: '' }],
  ['exit 2 with busy lines', { status: 2, stdout: BUSY }],
  ['two fields', { status: 1, stdout: `${A}\t回合运行中\n` }],
  ['four fields', { status: 1, stdout: `${A}\ta@example.com\t回合运行中\textra\n` }],
  ['an unknown reason', { status: 1, stdout: `${A}\ta@example.com\t忙碌\n` }],
  ['one bad line among good ones', { status: 1, stdout: `${BUSY}garbage\n` }],
];
it.concurrent.each(UNCONFIRMED_FORMS)(
  'refuses busy output it cannot confirm: %s',
  async (_case, busy) => {
    const s = scene();
    s.world.busy = busy;

    await refused(s, [target(s)], 1, reasonOnly(UNCONFIRMED));
  },
);

/** A forced backup: completes, prints the interruptions, records them in backup.json. */
async function forced(s: Scene, stdout: string, interrupted: { user?: string; reason: string }[]) {
  const result = await backup(s, ['--force', target(s)]);

  expect(result).toMatchObject({
    status: 0,
    stderr: '',
    stdout: `${stdout}backup: wrote ${target(s)}\n`,
  });
  expect(readFileSync(join(target(s), 'backup.json'), 'utf8')).toBe(
    backupJson({ ...expected(s), interrupted }),
  );
}

it.concurrent('with --force backs up a busy deployment and records each interruption', async () => {
  const s = scene();
  s.world.busy = { status: 1, stdout: BUSY };

  await forced(
    s,
    `backup: interrupted: ${A}\t回合运行中\nbackup: interrupted: ${B}\t编辑器打开\n` +
      `backup: interrupted: ${B}\t状态未知\n`,
    [
      { user: A, reason: '回合运行中' },
      { user: B, reason: '编辑器打开' },
      { user: B, reason: '状态未知' },
    ],
  );
});

it.concurrent.each<[string, Partial<World>, string]>([
  ['a failing help call', { help: { status: 1, stdout: '' } }, UNCONFIRMED],
  [
    'a platform without busy',
    { help: { status: 0, stdout: 'Usage: admin create <email>\n' } },
    EARLY,
  ],
  ...UNCONFIRMED_FORMS.map(([name, busy]): [string, Partial<World>, string] => [
    name,
    { busy },
    UNCONFIRMED,
  ]),
])('with --force records %s as a reason without a user', async (_case, change, reason) => {
  const s = scene();
  Object.assign(s.world, { help: { status: 0, stdout: HELP } }, change);

  await forced(s, `backup: interrupted: ${reason}\n`, [{ reason }]);
});

/** A failed backup: non-zero, no backup directory and no .work, the stopped services restarted. */
async function failed(s: Scene, stderr: string, options = {}) {
  const result = await backup(s, [target(s)], options);

  expect(result).toMatchObject({ status: 1, stdout: '' });
  expect(result.stderr).toBe(stderr);
  expect(existsSync(target(s))).toBe(false);
  expect(existsSync(`${target(s)}.work`)).toBe(false);
  expect(lines(result).at(-1)).toBe(`${C} up -d`);
  return result;
}

const detachA = `network disconnect ${employeeBridge(A).id} ${PLATFORM_ID}`;
const detachB = `network disconnect ${employeeBridge(B).id} ${PLATFORM_ID}`;
it.concurrent(
  'detaches only the stopped platform from its employee bridges before archiving',
  async () => {
    const s = scene();
    const a = { ...employeeBridge(A), attachedId: '' };
    const b = employeeBridge(B);
    s.world.platformBridges = [a, b, { ...b, name: 'operator-network' }];

    const result = await backup(s);

    expect(result.status).toBe(0);
    const expectedCalls = successCalls(s);
    const index = expectedCalls.indexOf(`${C} stop --timeout 30 documentserver`);
    expectedCalls.splice(
      index,
      0,
      `network inspect --format ${BRIDGE} ${a.name}`,
      `network inspect --format ${BRIDGE} ${b.name}`,
      `container inspect --format {{.Name}} {{.State.Running}} ${PLATFORM_ID}`,
      detachA,
      `container inspect --format {{.Name}} {{.State.Running}} ${PLATFORM_ID}`,
      detachB,
    );
    expect(lines(result)).toEqual(expectedCalls);
  },
);

it.concurrent.each([
  ['the recorded network ID changed', { attachedId: sha256('replaced') }],
  ['a missing label', { user: '' }],
  ['a mismatched label', { user: A }],
  ['an invalid user name', { name: 'dsh-team-net-X', user: 'X' }],
  ['a foreign driver', { driver: 'overlay' }],
  ['a foreign subnet', { subnet: '172.30.0.0/24' }],
  ['a Compose network', { compose: true }],
  ['a live employee', { peer: `dsh-team-u-${B}` }],
] as const)('refuses every detach and recovers on %s', async (_case, change) => {
  const s = scene();
  const b = { ...employeeBridge(B), ...change };
  s.world.platformBridges = [employeeBridge(A), b];

  const result = await failed(s, `backup: invalid employee network: ${b.name}\n`);

  expect(lines(result).filter((line) => line.startsWith('network disconnect'))).toEqual([]);
});

it.concurrent('preserves the primary network even if it has an employee-like name', async () => {
  const s = scene();
  s.world.primary = employeeBridge(A).name;
  s.world.platformBridges = [employeeBridge(B)];

  const result = await backup(s);

  expect(result.status).toBe(0);
  expect(lines(result).filter((line) => line.startsWith('network disconnect'))).toEqual([detachB]);
});

it.concurrent(
  'aborts when the stopped platform does not belong to the Compose project',
  async () => {
    const s = scene();
    s.world.composePlatform = sha256('another project');
    s.world.platformBridges = [employeeBridge(A)];

    const result = await failed(s, 'backup: cannot verify the stopped platform\n');

    expect(writes(result.calls).map((call) => shown('backup', call))).toEqual([
      `${C} stop --timeout 30 platform`,
      `${C} up -d`,
    ]);
  },
);

it.concurrent('never disconnects a platform that restarted during inspection', async () => {
  const s = scene();
  s.world.platformRestarted = true;
  s.world.platformBridges = [employeeBridge(A)];

  const result = await failed(s, 'backup: cannot verify the stopped platform\n');

  expect(lines(result).filter((line) => line.startsWith('network disconnect'))).toEqual([]);
});

it.concurrent.each([
  ['network inspect', `cannot inspect dsh-team-net-${A}`],
  [`{{.State.Running}} ${PLATFORM_ID}`, 'cannot verify the stopped platform'],
  [detachA, `cannot disconnect dsh-team-net-${A}`],
])('fails and restarts without a backup on a failed %s', async (call, reason) => {
  const s = scene();
  s.world.platformBridges = [employeeBridge(A)];
  s.world.fail = [call];

  const result = await failed(s, `backup: ${reason}\n`);

  expect(lines(result).filter((line) => line.startsWith('run '))).toEqual([]);
});

it.concurrent(
  'on a partial instance stop disconnects only the stopped employee before recovery',
  async () => {
    const s = scene();
    s.world.platformBridges = [
      employeeBridge(A),
      { ...employeeBridge(B), peer: `dsh-team-u-${B}` },
    ];
    s.world.fail = ['stop --time 30'];

    const result = await failed(s, 'backup: cannot stop the employee containers\n');

    expect(lines(result).filter((line) => line.startsWith('network disconnect'))).toEqual([
      detachA,
    ]);
  },
);

it.concurrent('discards an unsafe deploy copy and restarts instead of publishing it', async () => {
  const s = scene();
  // Emulate a directory entry changing after the initial check, at the copy boundary.
  writeFileSync(
    join(s.harness, 'bin', 'cp'),
    `#!/bin/sh
set -e
/bin/cp "$@"
for dest do :; done
case "$dest" in */deploy) ln -s compose.yml "$dest/linked" ;; esac
`,
    { mode: 0o755 },
  );

  await failed(s, INVALID_DEPLOY);
});

const WORK_A = `dsh-team-work-${A}`;
it.concurrent.each<[string, string, string | null]>([
  ['a wrong label', WORK_A, B],
  ['no label', WORK_A, null],
  ['a short name', 'dsh-team-home-abc', 'abc'],
  ['an upper-case name', 'dsh-team-home-A1B2C3D4E5F6', 'A1B2C3D4E5F6'],
])('fails on an employee volume with %s and restarts the platform', async (_case, name, label) => {
  const s = scene();
  s.world.volumes[name] = label;

  const result = await failed(s, `backup: invalid employee volume: ${name}\n`);

  expect(writes(result.calls).map((call) => shown('backup', call))).toEqual([
    `${C} stop --timeout 30 platform`,
    `${C} up -d`,
  ]);
});

it.concurrent.each([
  ['the platform', `${C} stop --timeout 30 platform`, 'cannot stop the platform', 1],
  ['an instance', `stop --time 30 dsh-team-u-${B}`, 'cannot stop the employee containers', 2],
  ['the Document Server', 'stop --timeout 30 documentserver', 'cannot stop the Document Server', 3],
])(
  'fails when stopping %s fails, writes no archive and restarts',
  async (_case, call, reason, stops) => {
    const s = scene();
    s.world.fail = [call.replace(`${C} `, '')];

    const result = await failed(s, `backup: ${reason}\n`);

    const written = writes(result.calls).map((c) => shown('backup', c));
    expect(written.filter((line) => line.startsWith('run '))).toEqual([]);
    expect(written.filter((line) => / stop |^stop /.test(line))).toHaveLength(stops);
  },
);

// A2: `compose stop` stops only this directory's compose project; a container it does not own keeps
// running, and archiving a live database or volume must not happen.
it.concurrent.each([
  ['dsh-team-platform', [`${C} stop --timeout 30 platform`]],
  [
    'dsh-team-documentserver',
    [
      `${C} stop --timeout 30 platform`,
      `stop --time 30 dsh-team-u-${B} dsh-team-u-${A}`,
      `${C} stop --timeout 30 documentserver`,
    ],
  ],
])(
  'fails when %s keeps running after its stop, archives nothing and restarts',
  async (name, stops) => {
    const s = scene();
    s.world.unstoppable = [name];

    const result = await failed(
      s,
      `backup: ${name} is still running after the stop: the compose project of this directory does not own it\n`,
    );

    expect(writes(result.calls).map((call) => shown('backup', call))).toEqual([
      ...stops,
      `${C} up -d`,
    ]);
  },
);

it.concurrent('fails when a helper fails', async () => {
  const s = scene();
  s.world.fail = [
    `src=${EMPLOYEE_VOLUMES[2] ?? ''},dst=/dsh-team-volume,readonly --entrypoint bash`,
  ];

  await failed(s, `backup: cannot archive volume-${EMPLOYEE_VOLUMES[2] ?? ''}.tar\n`);
});

it.concurrent('fails when the archive stream digest differs from the written file', async () => {
  const s = scene();
  s.world.badStream = s.managed;

  await failed(s, 'backup: the archive stream and managed-config.tar differ\n');
});

it.concurrent('on TERM removes .work and restarts the stopped services', async () => {
  const s = scene();
  s.world.hold = `src=${EMPLOYEE_VOLUMES[0] ?? ''},dst=/dsh-team-volume,readonly --entrypoint bash`;

  const result = await failed(s, '', { interrupt: true });

  expect(lines(result).filter((line) => line.startsWith('run '))).toHaveLength(5);
});

it.concurrent('keeps a completed backup when the restart fails and says so', async () => {
  const s = scene();
  s.world.fail = ['up -d'];

  const result = await backup(s);

  expect(result).toMatchObject({
    status: 1,
    stdout: '',
    stderr: `backup: 备份已完成，服务没有恢复运行：${target(s)}\n`,
  });
  expect(readFileSync(join(target(s), 'backup.json'), 'utf8')).toBe(backupJson(expected(s)));
  expect(lines(result).filter((line) => line.endsWith(' up -d'))).toHaveLength(1);
});

it.concurrent(
  'keeps a completed backup when the platform never becomes healthy',
  async () => {
    const s = scene();
    s.world.health = 1;

    const result = await backup(s);

    expect(result.stderr).toBe(`backup: 备份已完成，服务没有恢复运行：${target(s)}\n`);
    expect(existsSync(join(target(s), 'manifest.sha256'))).toBe(true);
    expect(lines(result).filter((line) => line.endsWith('-e <probe>'))).toHaveLength(120);
  },
  PROBES_MS,
);
