import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, it, vi } from 'vitest';
import {
  A,
  CANARY,
  cleanup,
  IDS,
  type Result,
  runScript,
  scene,
  scriptText,
  sha256,
  tree,
  withDocumentServerVolumes,
  writes,
} from './deploy-backup-fixture.ts';
import { digest, type Extra, FONT, pack, roots, TAGS } from './deploy-package-fixture.ts';

// Includes import, a full backup, and (for the round trips) a full restore, all via /bin/dash.
const CASE_MS = 60_000;
vi.setConfig({ testTimeout: CASE_MS });
afterAll(() => {
  cleanup();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const OLD = { platform: 'dsh-team-platform:abcdef123456', user: 'dsh-team-user:abcdef123456' };
const LOCAL = { platform: 'dsh-team-platform:local', user: 'dsh-team-user:local' };
const COMPOSE = {
  composeFile: 'deploy/compose.yml:/opt/override.yml',
  project: 'my-project',
  dataDir: '/foreign/database',
  managedDir: '/foreign/managed',
};
const UNKNOWN = '忙碌状态未知（平台早于忙碌检查）';
const SENTINEL = `# retain\nDOCUMENT_SERVER_JWT_SECRET=${CANARY}\nNOTE='$(touch evaluated)'\n`;
const fault = (name: string) => `[ -e "$S/../${name}" ]`;

// System boundary only. Apply the effective Compose inputs (a hard-coded stage 2 image or
// interpolation with shell precedence) to the container state served by the Docker stand-in.
// Only the two public tags and their IDs go to the log, never the other configuration.
const STARTED = `#!/bin/sh
set -eu
S=$DOCKER_STAND_IN
if [ -e "$S/../noisy" ]; then echo 'compose: ${CANARY}' >&2; fi
[ "$COMPOSE_PROJECT_NAME" = '${COMPOSE.project}' ]
server='${TAGS.documentserver}'
case $COMPOSE_FILE in
  '${COMPOSE.composeFile}') ;;
  '${COMPOSE.composeFile}':*)
    override=\${COMPOSE_FILE##*:}
    server=$(sed -n -e 's/^    image: //p' "$override") ;;
  *) exit 1 ;;
esac
read_tag() {
  sed -n -E "s/^[[:blank:]]*(export[[:blank:]]+)?$1[[:blank:]]*=[[:blank:]]*//p" .env | tr -d "\\"'" | tail -n 1
}
p=\${PLATFORM_IMAGE-$(read_tag PLATFORM_IMAGE)}
if grep -q 'image: dsh-team-platform:local' deploy/compose.yml; then p=dsh-team-platform:local; fi
u=\${PLATFORM_USER_IMAGE-$(read_tag PLATFORM_USER_IMAGE)}
id() { awk -F '\\t' -v t="$1" '$1 == t {print $2; found=1} END {exit !found}' "$S/images"; }
pid=$(id "$p")
uid=$(id "$u")
sid=$(id "$server")
echo "$sid" >> "$S/server-start"
echo "$sid" > "$S/c.dsh-team-documentserver/image"
echo "$server" > "$S/c.dsh-team-documentserver/config"
printf '%s %s %s %s\\n' "$p" "$u" "$pid" "$uid" >> "$S/start"
if [ "$p" = '${TAGS.platform}' ] || [ "$*" = 'up -d --wait' ]; then
  : > "$S/applied"
  if ${fault('start')}; then exit 1; fi
  if ${fault('health')}; then echo 1 > "$S/health"; fi
  if ${fault('user')}; then u=wrong; fi
fi
for service in platform documentserver-net; do
  value=$pid
  if [ ! -f "$S/applied" ] && [ -f "$S/../backup-image" ]; then value=wrong; fi
  if [ -f "$S/applied" ] && [ -f "$S/../$service" ]; then value=wrong; fi
  echo "$value" > "$S/c.dsh-team-$service/image"
done
data=\${PLATFORM_DATA_DIR-$(cat "$S/../data")}
managed=\${PLATFORM_MANAGED_CONFIG_DIR-$(cat "$S/../managed")}
printf '%s\\n%s\\n' "$data" "$managed" >> "$S/paths"
if [ -e "$S/applied" ] && ${fault('wrong-path')}; then data=/wrong; fi
printf 'PLATFORM_USER_IMAGE=%s\\nPLATFORM_DATA_DIR=%s\\nPLATFORM_MANAGED_CONFIG_DIR=%s\\n' "$u" "$data" "$managed" > "$S/c.dsh-team-platform/env"
if [ -e "$S/applied" ] && ${fault('wrong-mount')}; then managed=/wrong; fi
printf '%s\\n%s\\n' "$data" "$managed" > "$S/c.dsh-team-platform/binds"
`;

const source = (file: string) =>
  readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), 'utf8');

// The two entrypoints may replace each other while running. Like backup/restore, they
// stand alone, with drift checks on the shared checks and the bounded health probe.
it('keeps the standalone scripts on the same safety and health checks', () => {
  const upgradeSource = source('deploy/upgrade.sh');
  const rollbackSource = source('deploy/rollback.sh');
  const block = (text: string, name: string) =>
    new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}$`, 'm').exec(text)?.[0];

  for (const name of [
    'safe_target',
    'running_image',
    'check_release',
    'check_storage',
    'check_directory',
    'image_ref',
    'image_matches',
    'release_pin',
    'rollback_reference',
  ]) {
    expect(block(upgradeSource, name)).toBeDefined();
    expect(block(rollbackSource, name)).toBe(block(upgradeSource, name));
  }
  expect(block(upgradeSource, 'safe_target')).toBe(
    block(source('deploy/restore.sh'), 'safe_target'),
  );
  expect(block(upgradeSource, 'healthy')).toBe(block(source('deploy/backup.sh'), 'healthy'));
  expect(upgradeSource).toContain(`PROBE='${scriptText('backup', 'PROBE')}'`);
});

const scripts = ['import', 'install', 'backup', 'restore', 'upgrade', 'rollback'];
const FILES = ['deploy/compose.yml', ...scripts.map((name) => `deploy/${name}.sh`)];
const config = (tag: string) => `services:\n  platform:\n    image: ${tag}\n`;

function setup(stage2 = false, extra: Extra = {}) {
  const s = scene();
  const before = stage2 ? LOCAL : OLD;
  const original =
    SENTINEL +
    (stage2 ? '' : `PLATFORM_IMAGE=${before.platform}\n`) +
    `PLATFORM_USER_IMAGE=${before.user}`;
  const env = join(s.deployment, '.env');
  const compose = join(s.deployment, 'deploy/compose.yml');
  writeFileSync(env, original);
  writeFileSync(compose, config(stage2 ? LOCAL.platform : '${PLATFORM_IMAGE:?}'));
  if (stage2) {
    rmSync(join(s.deployment, 'deploy/backup.sh'));
    s.world.help.stdout = 'Usage: admin create <email>\n';
  } else {
    for (const name of ['restore', 'rollback'])
      writeFileSync(join(s.deployment, `deploy/${name}.sh`), '#!/bin/sh\nexit 77\n', {
        mode: 0o755,
      });
  }
  writeFileSync(join(s.deployment, 'operator-file'), 'keep');
  writeFileSync(join(s.harness, 'started'), STARTED, { mode: 0o755 });
  writeFileSync(join(s.harness, 'data'), s.data);
  writeFileSync(join(s.harness, 'managed'), s.managed);
  const { dir } = pack({
    ...Object.fromEntries(FILES.map((file) => [file, { body: source(file), mode: 0o644 }])),
    'docs/INSTALL.md': { body: 'install', mode: 0o600 },
    '.env.example': { body: 'settings', mode: 0o600 },
    ...extra,
  });
  const c = s.world.containers['dsh-team-platform'];
  if (!c) throw new Error('platform fixture missing');
  c.configImage = before.platform;
  c.env =
    c.env?.map((line) =>
      line.startsWith('PLATFORM_USER_IMAGE=') ? `PLATFORM_USER_IMAGE=${before.user}` : line,
    ) ?? [];
  withDocumentServerVolumes(s.world);
  for (const role of ['platform', 'user'] as const) {
    s.world.images[before[role]] = { id: IDS[role], volumes: [] };
    s.world.images[TAGS[role]] = { id: digest(role, 'config'), volumes: [] };
  }
  const ds = digest('documentserver', 'config');
  writeFileSync(join(s.harness, 'loaded'), ds);
  const volumes = s.world.images[IDS.documentserver]?.volumes ?? [];
  s.world.images[ds] = s.world.images[TAGS.documentserver] = { id: ds, volumes };
  const document = s.world.containers['dsh-team-documentserver'];
  if (document) document.image = ds;
  s.world.containers['dsh-team-documentserver-net'] = { running: true, image: IDS.platform };
  return { s, dir, env, before, compose, original };
}
type Fixture = ReturnType<typeof setup>;

function logRows({ s }: Fixture, name: string) {
  const log = join(s.harness, 'state', name);
  return existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n').filter(Boolean) : [];
}
// Carry docker load/tag changes across invocations, just as the deployment host does.
async function runRelease(f: Fixture, command: 'upgrade' | 'rollback', args: string[]) {
  const { s, dir } = f;
  const result = await runScript(s, command, args, {
    cwd: command === 'upgrade' ? dir : s.deployment,
    ...COMPOSE,
    ...TAGS,
  });
  const images = s.world.images;
  s.world.images = Object.fromEntries(
    logRows(f, 'images').map((line) => {
      const [tag = '', id = ''] = line.split('\t');
      return [tag, { id, volumes: images[id]?.volumes ?? [] }];
    }),
  );
  return result;
}
const upgrade = (f: Fixture, args = [f.s.deployment]) => runRelease(f, 'upgrade', args);
const rollback = (f: Fixture, path: string) => runRelease(f, 'rollback', [path]);
const archive = ({ s }: Fixture) => {
  const names = readdirSync(s.deployment).filter((f) => f.startsWith('backup-'));
  expect(names).toHaveLength(1);
  return join(s.deployment, names[0] ?? '');
};
const starts = (f: Fixture) => logRows(f, 'start');
const oldStart = ({ before }: Fixture) =>
  `${before.platform} ${before.user} ${IDS.platform} ${IDS.user}`;
const NEW_START = `${TAGS.platform} ${TAGS.user} ${digest('platform', 'config')} ${digest('user', 'config')}`;
const pure = ({ stdout, stderr }: Result) => {
  expect(stdout.includes(CANARY) || stderr.includes(CANARY)).toBe(false);
};
function injectFailure({ s }: Fixture, name: string) {
  writeFileSync(join(s.harness, name), '');
}
const calls = ({ calls: seen }: Result) => seen.map((call) => call.argv.join(' '));

it.concurrent.each([false, true])(
  'upgrades and rolls back with old checkout = %s',
  async (stage2) => {
    const f = setup(stage2, { 'scripts/capacity.mjs': { body: 'capacity', mode: 0o755 } });
    const { s, dir, env, before, compose, original } = f;
    const dest = s.deployment;
    const oldFiles = tree(dest);
    const oldPackage = tree(dir);
    const args = stage2 ? ['--force', dest] : [dest];
    // A local operator file must survive. The script may only replace a file by rename.
    const inode = statSync(compose).ino;
    chmodSync(env, 0o644);

    const result = await upgrade(f, args);

    expect(result.status, result.stderr).toBe(0);
    pure(result);
    const path = archive(f);
    expect(result.stdout).toContain(path);
    expect(statSync(path).mode & 0o777).toBe(0o700);
    expect(statSync(compose).ino).not.toBe(inode);
    expect(statSync(env).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(path, 'env'), 'utf8') === original).toBe(true);
    const report = JSON.parse(readFileSync(join(path, 'backup.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(report.images).toContainEqual({
      role: 'platform',
      tag: before.platform,
      id: IDS.platform,
    });
    expect(report.interrupted).toEqual(stage2 ? [{ reason: UNKNOWN }] : []);
    if (stage2) expect(result.stdout).toContain(UNKNOWN);
    expect(
      writes(result.calls)
        .slice(0, 3)
        .map((c) => c.argv.join(' ')),
    ).toEqual([
      'load --input images/platform.tar',
      'load --input images/user.tar',
      'load --input images/documentserver.tar',
    ]);
    expect(starts(f)).toEqual([oldStart(f), NEW_START]);
    expect(logRows(f, 'paths')).toEqual([s.data, s.managed, s.data, s.managed]);
    expect(tree(dir)).toEqual(oldPackage);
    for (const file of [
      ...FILES,
      FONT,
      'scripts/capacity.mjs',
      'docs/INSTALL.md',
      '.env.example',
    ]) {
      expect(readFileSync(join(dest, file))).toEqual(readFileSync(join(dir, file)));
      expect(statSync(join(dest, file)).mode & 0o777).toBe(file.endsWith('.sh') ? 0o755 : 0o644);
    }
    for (const name of ['images', 'images.json', 'manifest.sha256', 'evaluated'])
      expect(existsSync(join(dest, name))).toBe(false);
    const updated = readFileSync(env, 'utf8');
    expect(updated.startsWith(SENTINEL)).toBe(true);
    expect(
      updated
        .split('\n')
        .filter((line) => /^PLATFORM_(USER_)?IMAGE=/.test(line))
        .sort(),
    ).toEqual([`PLATFORM_IMAGE=${TAGS.platform}`, `PLATFORM_USER_IMAGE=${TAGS.user}`]);
    const saved = tree(path);
    const rolled = await rollback(f, path);

    expect(rolled.status, rolled.stderr).toBe(0);
    pure(rolled);
    expect(starts(f)).toEqual([oldStart(f)]);
    expect(logRows(f, 'paths')).toEqual([s.data, s.managed]);
    expect(tree(path)).toEqual(saved);
    expect(readFileSync(env, 'utf8') === original).toBe(true);
    expect(statSync(env).mode & 0o777).toBe(0o600);
    expect(tree(dest)).toMatchObject(oldFiles);
    expect(rolled.calls.filter((call) => call.stdin).map((call) => call.stdin)).toContain(
      sha256(`archive of ${s.data}\n`),
    );
    for (const call of rolled.calls.filter((c) => c.argv[0] === 'compose')) {
      expect(call.composeFile).toBe(COMPOSE.composeFile);
      expect(call.env).toBe(sha256(original));
    }
  },
);

it.concurrent.each([[], ['--force'], ['--bad'], ['one', 'two']].map((args) => ({ args })))(
  'rejects malformed upgrade arguments %#',
  async ({ args }) => {
    const f = setup();
    const before = tree(f.s.root);

    const result = await upgrade(f, args);

    expect(result.status).toBe(2);
    expect(result.calls).toEqual([]);
    expect(tree(f.s.root)).toEqual(before);
  },
);

it.concurrent.each([
  'missing env',
  'missing compose',
  'parent link',
  'target link',
  'same directory',
  'nested deployment',
  'package under deploy',
  'linked env',
  'non-file',
])('refuses %s before Docker', async (name) => {
  const f = setup();
  const { s, env, compose } = f;
  const dest = s.deployment;
  let arg = dest;
  const outside = join(s.root, 'outside');
  mkdirSync(outside);
  if (name === 'missing env') rmSync(env);
  if (name === 'missing compose') rmSync(compose);
  if (name === 'parent link') symlinkSync(outside, join(dest, 'docs'));
  if (name === 'target link') symlinkSync(join(outside, 'target'), join(dest, '.env.example'));
  if (name === 'non-file') mkdirSync(join(dest, '.env.example'));
  if (name === 'linked env') {
    rmSync(env);
    writeFileSync(join(outside, 'file'), 'value');
    symlinkSync(join(outside, 'file'), env);
  }
  if (name === 'same directory') arg = f.dir;
  if (name === 'nested deployment') {
    arg = join(f.dir, 'nested');
    mkdirSync(join(arg, 'deploy'), { recursive: true });
    writeFileSync(join(arg, '.env'), 'nothing');
    writeFileSync(join(arg, 'deploy/compose.yml'), 'services: {}');
  }
  if (name === 'package under deploy') {
    const path = join(dest, 'deploy', 'pkg');
    renameSync(f.dir, path);
    f.dir = path;
  }
  const before = tree(s.root);

  const result = await upgrade(f, [arg]);

  expect(result.status).toBe(1);
  expect(result.calls).toEqual([]);
  expect(tree(s.root)).toEqual(before);
});

it.concurrent.each(['old', 'busy', 'cannot confirm', 'corrupt', 'load', 'unexpected file'])(
  'stops before deployment changes on %s',
  async (kind) => {
    const f = setup(
      kind === 'old',
      kind === 'unexpected file' ? { unrecognized: { body: 'unexpected', mode: 0o644 } } : {},
    );
    const { s, dir } = f;
    if (kind === 'busy') s.world.busy = { status: 1, stdout: `${A}\ta@example.com\t回合运行中\n` };
    if (kind === 'cannot confirm') s.world.busy = { status: 137, stdout: '' };
    if (kind === 'corrupt') writeFileSync(join(dir, FONT), 'bad');
    if (kind === 'load') s.world.fail = ['load --input images/user.tar'];
    const before = tree(s.root);

    const result = await upgrade(f);

    expect(result.status).toBe(1);
    pure(result);
    expect(tree(s.root)).toEqual(before);
    expect(writes(result.calls).every((call) => call.argv[0] === 'load')).toBe(true);
    expect(result.stderr).toContain('backup not created');
    if (kind === 'corrupt') expect(result.calls).toEqual([]);
    if (kind === 'load')
      expect(writes(result.calls).map((c) => c.argv.join(' '))).toEqual([
        'load --input images/platform.tar',
        'load --input images/user.tar',
      ]);
    if (kind === 'old' || kind === 'busy' || kind === 'cannot confirm') {
      expect(writes(result.calls)[0]?.argv).toEqual(['load', '--input', 'images/platform.tar']);
      expect(result.stderr).toContain(
        kind === 'old'
          ? UNKNOWN
          : kind === 'busy'
            ? 'a@example.com\t回合运行中'
            : '忙碌状态无法确认',
      );
    }
  },
);

it.concurrent('does not publish a new version when backup fails mid-archive', async () => {
  const f = setup();
  const { s } = f;
  const before = tree(s.root);
  s.world.badStream = s.data;

  const result = await upgrade(f);

  expect(result.status).toBe(1);
  expect(starts(f)).toEqual([oldStart(f)]);
  expect(tree(s.root)).toEqual(before);
  expect(result.stderr).toContain('backup not created');
});

it.concurrent('verifies the images at the backup restart before replacing any file', async () => {
  const f = setup();
  const before = tree(f.s.deployment);
  injectFailure(f, 'backup-image');

  const result = await upgrade(f);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(archive(f));
  expect(starts(f)).toEqual([oldStart(f)]);
  expect(tree(f.s.deployment)).toMatchObject(before);
});

it.concurrent('rejects a staged copy that no longer matches the imported manifest', async () => {
  const f = setup();
  const before = readFileSync(f.compose);
  writeFileSync(
    join(f.s.harness, 'bin/cp'),
    '#!/bin/sh\nset -e\n/bin/cp "$@"\ncase "$1" in */deploy/compose.yml) echo broken >> "$2";; esac\n',
    { mode: 0o755 },
  );

  const result = await upgrade(f);

  expect(result.status).toBe(1);
  expect(readFileSync(f.compose)).toEqual(before);
  expect(result.stderr).toContain(archive(f));
  expect(starts(f)).toEqual([oldStart(f)]);
});

it.concurrent(
  'ignores old exported tags and updates quoted and whitespace assignments without evaluating the configuration',
  async () => {
    const f = setup();
    writeFileSync(
      f.env,
      SENTINEL +
        `export PLATFORM_IMAGE = "${OLD.platform}"\n PLATFORM_USER_IMAGE = '${OLD.user}'\n`,
    );

    const result = await runScript(f.s, 'upgrade', [f.s.deployment], {
      cwd: f.dir,
      ...COMPOSE,
      ...OLD,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(starts(f)).toEqual([oldStart(f), NEW_START]);
    expect(
      readFileSync(f.env, 'utf8') ===
        SENTINEL + `PLATFORM_IMAGE=${TAGS.platform}\nPLATFORM_USER_IMAGE=${TAGS.user}\n`,
    ).toBe(true);
    expect(existsSync(join(f.s.deployment, 'evaluated'))).toBe(false);
    pure(result);
  },
);

function failWrite(f: Fixture, command: 'cp' | 'mv', final = false) {
  // For the second publication in a rollback, the first compose up and restore have run.
  // Otherwise inject only on the upgrade's deployment target, never in backup's .work.
  const filter = final ? '*/.env' : command === 'cp' ? '*/.env.example' : '*/deploy/compose.yml';
  writeFileSync(
    join(f.s.harness, 'bin', command),
    `#!/bin/sh
set -eu
for last do :; done
case "${command === 'cp' ? '$1' : '$last'}" in
  ${filter})
    if [ -f "$DOCKER_STAND_IN/${final ? 'applied' : 'start'}" ]; then exit 1; fi ;;
esac
exec /bin/${command} "$@"
`,
    { mode: 0o755 },
  );
}

it.concurrent.each([
  'cp',
  'mv',
  'start',
  'platform',
  'documentserver-net',
  'wrong-mount',
  'wrong-path',
  'user',
  'health',
] as const)('retains and reports the completed backup on upgrade failure at %s', async (kind) => {
  const f = setup();
  if (kind === 'cp' || kind === 'mv') failWrite(f, kind);
  else injectFailure(f, kind);

  const result = await upgrade(f);

  expect(result.status).toBe(1);
  const path = archive(f);
  expect(result.stderr).toContain(path);
  expect(readFileSync(join(path, 'env'), 'utf8') === f.original).toBe(true);
  expect(
    Object.keys(tree(f.s.deployment)).filter(
      (path) => path.includes('.upgrade.') || path.endsWith('.work'),
    ),
  ).toEqual([]);
  expect(starts(f)).toEqual(
    kind === 'cp' || kind === 'mv' ? [oldStart(f)] : [oldStart(f), NEW_START],
  );
  if (kind === 'health')
    expect(calls(result).filter((line) => line.includes('exec -T platform node -e'))).toHaveLength(
      121,
    );
  pure(result);
});

it.concurrent(
  'reports an already complete backup if restarting the old release fails',
  async () => {
    const f = setup();
    const before = tree(f.s.deployment);
    f.s.world.fail = ['up -d'];

    const result = await upgrade(f);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('备份已完成，服务没有恢复运行');
    expect(result.stderr).toContain(`backup retained: ${archive(f)}`);
    expect(tree(f.s.deployment)).toMatchObject(before);
    expect(starts(f)).toEqual([]);
  },
);

async function upgraded() {
  const f = setup();
  const result = await upgrade(f);
  expect(result.status, result.stderr).toBe(0);
  return { f, path: archive(f) };
}

it.concurrent('requires one backup directory for rollback', async () => {
  const { f, path } = await upgraded();

  for (const args of [[], [path, '--force'], ['--confirm']]) {
    const result = await runScript(f.s, 'rollback', args);
    expect(result.status).toBe(2);
    expect(result.calls).toEqual([]);
  }
});

it.concurrent.each([
  'missing old image',
  'tag removed',
  'tag replaced',
  'corrupt archive',
  'linked destination',
  'invalid metadata',
])('rejects %s with zero writes on rollback', async (kind) => {
  const { f, path } = await upgraded();
  const { s, before } = f;
  if (kind === 'missing old image') Reflect.deleteProperty(s.world.images, IDS.platform);
  if (kind === 'tag removed') Reflect.deleteProperty(s.world.images, before.user);
  if (kind === 'tag replaced')
    s.world.images[before.platform] = { id: digest('platform', 'config'), volumes: [] };
  if (kind === 'corrupt archive') writeFileSync(join(path, 'platform-data.tar'), 'changed');
  if (kind === 'linked destination') {
    rmSync(f.env);
    symlinkSync(join(path, 'env'), f.env);
  }
  if (kind === 'invalid metadata') writeFileSync(join(path, 'backup.json'), '{}');
  const start = tree(s.root);

  const result = await rollback(f, path);

  expect(result.status).toBe(1);
  expect(writes(result.calls)).toEqual([]);
  expect(tree(s.root)).toEqual(start);
  pure(result);
});

it.concurrent.each([
  'restore',
  'platform',
  'user',
  'documentserver-net',
  'final rename',
  'wrong-mount',
  'wrong-path',
])('rejects failed rollback at %s and keeps the backup intact', async (kind) => {
  const { f, path } = await upgraded();
  if (kind === 'restore') f.s.world.digests[f.s.data] = 'bad';
  else if (kind === 'final rename') failWrite(f, 'mv', true);
  else injectFailure(f, kind);
  const start = tree(path);

  const result = await rollback(f, path);

  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain(path);
  expect(tree(path)).toEqual(start);
  expect(starts(f)).toEqual(kind === 'restore' ? [] : [oldStart(f)]);
  expect(Object.keys(tree(f.s.deployment)).filter((path) => path.includes('.rollback.'))).toEqual(
    [],
  );
  pure(result);
});

it.concurrent('does not relay private Compose diagnostics from backup or restore', async () => {
  const f = setup();
  injectFailure(f, 'noisy');

  const result = await upgrade(f);
  const rolled = await rollback(f, archive(f));

  expect(result.status).toBe(0);
  expect(rolled.status).toBe(0);
  pure(result);
  pure(rolled);
});

it.concurrent(
  'preserves interpolation order and apparent image lines inside quoted values',
  async () => {
    const f = setup();
    const literal = "MESSAGE='one\nPLATFORM_USER_IMAGE=literal\nthree'\n";
    const config = (p: string, u: string) =>
      literal +
      `PLATFORM_IMAGE=${p}\nCOMMENT=\${PLATFORM_IMAGE}\nPLATFORM_USER_IMAGE=${u}\nAFTER=last`;
    writeFileSync(f.env, config(OLD.platform, OLD.user));

    const result = await upgrade(f);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(f.env, 'utf8').trimEnd()).toEqual(config(TAGS.platform, TAGS.user));
  },
);

it.concurrent(
  'refuses an ambiguous physical destination instead of stripping its trailing newline',
  async () => {
    const f = setup();
    const alias = join(f.s.root, 'pointer');
    mkdirSync(`${f.s.deployment}\n`);
    symlinkSync(`${f.s.deployment}\n`, alias);
    const before = tree(f.s.root);

    const result = await upgrade(f, [alias]);

    expect(result.status).toBe(1);
    expect(result.calls).toEqual([]);
    expect(tree(f.s.root)).toEqual(before);
  },
);

function recordPublication(f: Fixture) {
  writeFileSync(
    join(f.s.harness, 'bin/mv'),
    `#!/bin/sh
set -eu
S=$DOCKER_STAND_IN
for arg do
  case $arg in *.rollback.*) publishing=yes ;; esac
  last=$arg
done
if [ "\${publishing-no}" = yes ]; then
  if [ -f "$S/restored" ]; then stage=after; else stage=before; fi
  target=\${last#./}
  target=\${target#./}
  echo "$stage $target" >> "$S/publication"
  if [ "$target" = deploy/compose.yml ] && [ -f "$S/../fail-compose" ]; then exit 1; fi
fi
exec /bin/mv "$@"
`,
    { mode: 0o755 },
  );
}

it.concurrent.each(['ordinary', 'stage 2', 'restore fails', 'compose rename fails'])(
  'publishes exactly the backed-up deployment files after successful recovery, %s',
  async (kind) => {
    const f = setup(kind === 'stage 2');
    const run = await upgrade(f, ['--force', f.s.deployment]);
    expect(run.status, run.stderr).toBe(0);
    const path = archive(f);
    const saved = tree(path);
    const files = Object.keys(saved)
      .filter((file) => file.startsWith('deploy/'))
      .map((file) => 'after ' + file);
    recordPublication(f);
    if (kind === 'restore fails') f.s.world.digests[f.s.managed] = 'bad';
    if (kind === 'compose rename fails') injectFailure(f, 'fail-compose');

    const result = await rollback(f, path);

    expect(result.status).toBe(kind.endsWith('fails') ? 1 : 0);
    expect(logRows(f, 'publication')).toEqual(
      kind === 'restore fails'
        ? []
        : kind === 'compose rename fails'
          ? files.slice(0, files.indexOf('after deploy/compose.yml') + 1)
          : [...files, 'after .env'],
    );
    expect(tree(path)).toEqual(saved);
    expect(Object.keys(tree(f.s.deployment)).filter((p) => p.includes('.rollback.'))).toEqual([]);
  },
);

const SERVER_INDEX = IDS.documentserver;
const SERVER_MANIFEST = digest('documentserver', 'manifest');
const mutableServer = (f: Fixture) => {
  const { containers, images } = f.s.world;
  const c = containers['dsh-team-documentserver'];
  if (!c) throw new Error('missing Document Server fixture');
  c.image = SERVER_INDEX;
  images[TAGS.documentserver] = { id: SERVER_INDEX, volumes: [] };
  images[SERVER_MANIFEST] = { id: SERVER_MANIFEST, volumes: [] };
  writeFileSync(join(f.s.harness, 'loaded'), SERVER_MANIFEST);
};
const serverTag = (f: Fixture) => f.s.world.images[TAGS.documentserver]?.id;
const pins = (f: Fixture) =>
  Object.entries(f.s.world.images).filter(([ref]) => ref.startsWith('dsh-team-rollback:'));

it.concurrent(
  'upgrades an index-based stage 2 deployment and returns the shared tag on rollback',
  async () => {
    const f = setup(true);
    mutableServer(f);

    const result = await upgrade(f, ['--force', f.s.deployment]);

    expect(result.status, result.stderr).toBe(0);
    const path = archive(f);
    const saved = tree(path);
    const record = readFileSync(join(path, 'backup.json'), 'utf8');
    expect(record).toContain(
      `"role": "documentserver", "tag": "${TAGS.documentserver}", "id": "${SERVER_INDEX}"`,
    );
    expect(record).toContain(UNKNOWN);
    expect(logRows(f, 'server-start')).toEqual([SERVER_INDEX, SERVER_MANIFEST]);
    expect(serverTag(f)).toBe(SERVER_MANIFEST);
    expect(pins(f).map(([, image]) => image.id)).toEqual([SERVER_INDEX]);

    const rolled = await rollback(f, path);

    expect(rolled.status, rolled.stderr).toBe(0);
    expect(logRows(f, 'server-start')).toEqual([SERVER_INDEX, SERVER_INDEX]);
    expect(serverTag(f)).toBe(SERVER_INDEX);
    expect(pins(f)).toEqual([]);
    expect(tree(path)).toEqual(saved);
    expect(readdirSync(join(f.s.harness, 'tmp'))).toEqual([]);
  },
);

it.concurrent.each([
  'busy',
  'legacy refusal',
  'partial import',
  'partial activation',
  'failed tag inspection',
  'backup error',
  'publication error',
  'damaged package',
  'drift before import',
])('protects the prior shared tag on %s', async (cause) => {
  const f = setup(cause === 'legacy refusal');
  mutableServer(f);
  if (cause === 'busy') f.s.world.busy = { stdout: `${A}\ta@example.com\t回合运行中\n`, status: 1 };
  if (cause === 'partial import') injectFailure(f, 'partial-load');
  if (cause === 'partial activation') injectFailure(f, 'partial-switch');
  if (cause === 'failed tag inspection') injectFailure(f, 'failed-inspect');
  if (cause === 'backup error') f.s.world.badStream = f.s.data;
  if (cause === 'publication error') failWrite(f, 'cp');
  if (cause === 'damaged package') writeFileSync(join(f.dir, FONT), 'bad');
  if (cause === 'drift before import')
    f.s.world.images[TAGS.documentserver] = { id: 'sha256:' + sha256('third party'), volumes: [] };
  const expected = serverTag(f);
  const before = tree(f.s.root);

  const result = await upgrade(f);

  expect(result.status).toBe(1);
  expect(serverTag(f)).toBe(expected);
  expect(pins(f)).toEqual([]);
  if (['damaged package', 'drift before import', 'failed tag inspection'].includes(cause))
    expect(writes(result.calls)).toEqual([]);
  if (['backup error', 'publication error', 'partial activation'].includes(cause)) {
    expect(logRows(f, 'server-start')).toEqual([SERVER_INDEX]);
    expect(logRows(f, 'paths')).toEqual([f.s.data, f.s.managed]);
  }
  if (cause === 'partial activation') expect(result.stderr).toContain(archive(f));
  else if (cause !== 'publication error') expect(tree(f.s.root)).toEqual(before);
});

it.concurrent.each([
  'third party tag',
  'lost old image',
  'damaged backup',
  'unlisted employee volume',
  'missing pin',
])('rejects shared rollback before any Docker write for %s', async (cause) => {
  const f = setup();
  mutableServer(f);
  const first = await upgrade(f);
  expect(first.status, first.stderr).toBe(0);
  const path = archive(f);
  const { images, volumes } = f.s.world;
  if (cause === 'third party tag')
    images[TAGS.documentserver] = { id: 'sha256:' + sha256('third party'), volumes: [] };
  if (cause === 'lost old image') Reflect.deleteProperty(images, SERVER_INDEX);
  if (cause === 'damaged backup') writeFileSync(join(path, 'platform-data.tar'), 'changed');
  if (cause === 'unlisted employee volume') volumes['dsh-team-home-c0c0c0c0c0c0'] = 'c0c0c0c0c0c0';
  if (cause === 'missing pin') for (const [pin] of pins(f)) Reflect.deleteProperty(images, pin);
  const before = tree(f.s.root);
  const tags = Object.keys(images);

  const result = await rollback(f, path);

  expect(result.status).toBe(1);
  expect(writes(result.calls)).toEqual([]);
  expect(tree(f.s.root)).toEqual(before);
  expect(Object.keys(f.s.world.images)).toEqual(tags);
  expect(readdirSync(join(f.s.harness, 'tmp'))).toEqual([]);
});
