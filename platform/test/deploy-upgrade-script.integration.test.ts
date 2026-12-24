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
const COMPOSE = { composeFile: 'deploy/compose.yml:/opt/override.yml', project: 'my-project' };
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
[ "$COMPOSE_FILE" = '${COMPOSE.composeFile}' ]
read_tag() {
  sed -n -E "s/^[[:blank:]]*(export[[:blank:]]+)?$1[[:blank:]]*=[[:blank:]]*//p" .env | tr -d "\\"'" | tail -n 1
}
p=\${PLATFORM_IMAGE-$(read_tag PLATFORM_IMAGE)}
if grep -q 'image: dsh-team-platform:local' deploy/compose.yml; then p=dsh-team-platform:local; fi
u=\${PLATFORM_USER_IMAGE-$(read_tag PLATFORM_USER_IMAGE)}
id() { awk -F '\\t' -v t="$1" '$1 == t {print $2; found=1} END {exit !found}' "$S/images"; }
pid=$(id "$p")
uid=$(id "$u")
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
echo "PLATFORM_USER_IMAGE=$u" > "$S/c.dsh-team-platform/env"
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

  for (const name of ['safe_target', 'running_image', 'check_release']) {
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
  const volumes = s.world.images[IDS.documentserver]?.volumes ?? [];
  s.world.images[ds] = s.world.images[TAGS.documentserver] = { id: ds, volumes };
  const document = s.world.containers['dsh-team-documentserver'];
  if (document) document.image = ds;
  return { s, dir, env, before, compose, original };
}
type Fixture = ReturnType<typeof setup>;

const upgrade = ({ s, dir }: Fixture, args = [s.deployment]) =>
  runScript(s, 'upgrade', args, { cwd: dir, ...COMPOSE, ...TAGS });
const rollback = ({ s }: Fixture, path: string) =>
  runScript(s, 'rollback', [path], { ...COMPOSE, ...TAGS });
const archive = ({ s }: Fixture) => {
  const names = readdirSync(s.deployment).filter((f) => f.startsWith('backup-'));
  expect(names).toHaveLength(1);
  return join(s.deployment, names[0] ?? '');
};
const starts = ({ s }: Fixture) => {
  const log = join(s.harness, 'state/start');
  return existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : [];
};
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
    expect(calls(result).slice(0, 3)).toEqual([
      'load --input images/platform.tar',
      'load --input images/user.tar',
      'load --input images/documentserver.tar',
    ]);
    expect(starts(f)).toEqual([oldStart(f), NEW_START]);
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
      expect(calls(result)).toEqual([
        'load --input images/platform.tar',
        'load --input images/user.tar',
      ]);
    if (kind === 'old' || kind === 'busy' || kind === 'cannot confirm') {
      expect(calls(result)[0]).toBe('load --input images/platform.tar');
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

it.concurrent.each(['restore', 'platform', 'user', 'documentserver-net', 'final rename'])(
  'rejects failed rollback at %s and keeps the backup intact',
  async (kind) => {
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
  },
);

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
