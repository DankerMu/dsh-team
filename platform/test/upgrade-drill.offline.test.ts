// #835 / 33.2. Only the trusted two-package step supplies both verified directories. A single
// package still runs the install proof; its two skipped drills cannot count toward 33.2.
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import { it } from 'vitest';
import { requireOwnEmployees } from './backup-restore-fixture.ts';
import { sha256, tree } from './deploy-backup-fixture.ts';
import { registerDeploymentEmployee } from './deployment-account-fixture.ts';
import { pollHealth } from './deployment-compose-fixture.ts';
import { record } from './docker-cleanup.ts';
import { isAbsentResource } from './docker-command.ts';
import { DOCUMENT_SERVER, DOCUMENT_SERVER_NET } from './document-server-net-fixture.ts';
import {
  STAGE2_PLATFORM,
  admitOfflineHost,
  api,
  documentServerHealthy,
  login,
  readOfflinePackages,
  role,
  running,
} from './offline-deployment-fixture.ts';
import type { OfflineDeployment, OfflineHost, PackageImage } from './offline-deployment-fixture.ts';
import { imageIdMatches } from './offline-install-evidence.ts';
import { mappedSessionRpc } from './owned-completion-fixture.ts';
import type { SessionRpc } from './owned-completion-fixture.ts';
import { ADMIN, request } from './stack-admin-fixture.ts';
import type { Admin } from './stack-admin-fixture.ts';
import {
  assertBackup,
  assertDrillData,
  assertRelease,
  assertScript,
  assertUpgradePair,
  composeVersions,
  matchesVersion,
  drillStep as step,
  withDrillCleanup,
  waitForIdleDeployment,
  DrillFailure,
} from './upgrade-drill-fixture.ts';
import type { DrillData } from './upgrade-drill-fixture.ts';

const PLATFORM = 'dsh-team-platform';
const WORK_FILE = '/data/work/version.txt';
const EMAIL = 'employee@drill.example.test';
const ADMIN_EMAIL = 'administrator@drill.example.test';
const RUNTIME = `${ADMIN}/runtime-config`;
const COMPOSE = 'deploy/compose.yml';
// A script may import an entire package or wait for the image's Document Server healthcheck.
// Same bound as install.sh, within the enclosing case and the offline unit's 7200 s.
const SCRIPT_MS = 900_000;

interface Context {
  readonly host: OfflineHost;
  readonly deployment: OfflineDeployment;
  readonly fresh: readonly PackageImage[];
  readonly scratch: string;
  readonly snapshots: ReturnType<typeof composeVersions>;
}
interface Employee {
  readonly id: string;
  readonly password: string;
  readonly adminPassword: string;
}

function check(value: boolean, message: string): asserts value {
  if (!value) throw new DrillFailure(message);
}

function read(host: OfflineHost, args: string[]) {
  const result = host.command(args, 30_000);
  check(!result.error && result.status === 0, 'Docker observation failed');
  return result.stdout.trim();
}

const inspect = (host: OfflineHost, name: string, field: string) =>
  read(host, ['container', 'inspect', '--format', field, name]);

const tagId = (host: OfflineHost, tag: string) =>
  read(host, ['image', 'inspect', '--format', '{{.Id}}', tag]);

function containers({ host, deployment }: Context, employee?: Employee) {
  const names = [PLATFORM, DOCUMENT_SERVER_NET, DOCUMENT_SERVER];
  for (const name of names) {
    const label = '{{index .Config.Labels "com.docker.compose.project"}}';
    check(inspect(host, name, label) === deployment.project, 'unowned service');
  }
  if (employee) {
    const name = `dsh-team-u-${employee.id}`;
    check(
      inspect(host, name, '{{index .Config.Labels "dsh-team.user"}}') === employee.id,
      'unowned employee',
    );
    names.push(name);
  }
  return names.map((name) =>
    inspect(host, name, '{{.Id}} {{.State.StartedAt}} {{.State.Running}}'),
  );
}

/** Check both the package identity and the live service containers. A checkout is expected to
 * resolve the historical platform tag through :local even after the new tag has taken over. */
async function release(ctx: Context, version: 'old' | 'new', checkout?: string) {
  const { host, deployment } = ctx;
  const images = version === 'old' ? deployment.images : ctx.fresh;
  await pollHealth(fetch, deployment.base, 120_000);
  await documentServerHealthy(host.command, 5_000, performance.now());
  containers(ctx);
  const config = parseEnv(readFileSync(join(deployment.directory, '.env'), 'utf8'));
  const compose = readFileSync(join(deployment.directory, COMPOSE));
  if (checkout === 'stage2')
    check(
      compose.toString().match(/^ {4}image: dsh-team-platform:local$/gm)?.length === 2,
      'stage 2 Compose differs',
    );
  const image = '{{if .State.Running}}{{.Image}}{{end}}';
  const platform = inspect(host, PLATFORM, image);
  assertRelease(
    images,
    {
      platform,
      holder: inspect(host, DOCUMENT_SERVER_NET, image),
      documentserver: inspect(host, DOCUMENT_SERVER, image),
      user: tagId(host, role(images, 'user').tag),
      platformTag: config.PLATFORM_IMAGE,
      userTag: config.PLATFORM_USER_IMAGE,
      composeMatches: matchesVersion(ctx.snapshots, version, compose),
      local: checkout ? tagId(host, STAGE2_PLATFORM) : undefined,
    },
    checkout,
  );
  const expectedTag = checkout === 'stage2' ? STAGE2_PLATFORM : role(images, 'platform').tag;
  for (const name of [PLATFORM, DOCUMENT_SERVER_NET])
    check(inspect(host, name, '{{.Config.Image}}') === expectedTag, 'unexpected running tag');
  return platform;
}

async function ownedEmployees(host: OfflineHost, employee?: Employee) {
  try {
    await requireOwnEmployees(
      (args) => Promise.resolve(read(host, args)),
      employee ? [employee.id] : [],
    );
  } catch {
    throw new DrillFailure('employee ownership unconfirmed');
  }
}

/** Keep the command runner's allowlisted environment. Never forward the step's real model key. */
async function maintenance(
  ctx: Context,
  command: 'upgrade' | 'backup' | 'rollback' | 'restore',
  args: string[],
  employee?: Employee,
  refusal?: 'early' | 'damaged',
) {
  const { host, deployment } = ctx;
  if (command === 'restore' && !employee) {
    for (const name of [PLATFORM, DOCUMENT_SERVER_NET, DOCUMENT_SERVER]) {
      const existing = host.command(['container', 'inspect', name], 30_000);
      check(isAbsentResource(existing, 'container', name), 'unexpected fresh host service');
    }
  } else {
    containers(ctx);
  }
  await ownedEmployees(host, employee);
  const cwd = command === 'upgrade' ? host.packages.new : deployment.directory;
  // A rollback can put us in a deployment predating restore.sh. Use the new package's script.
  const script =
    command === 'restore' ? join(host.packages.new, 'deploy/restore.sh') : `deploy/${command}.sh`;
  const answer = await host.run('sh', [script, ...args], { cwd, timeout: SCRIPT_MS });
  assertScript(answer, refusal);
}

// The preceding Session read can dirty activity for the platform's one-second writeback.
// Require two stable ticks of the entire tree, including the WAL, before taking the baseline.
async function waitForStableDeployment(directory: string) {
  const deadline = performance.now() + 10_000;
  let previous = tree(directory);
  let stableSince = performance.now();
  while (performance.now() + 1_000 <= deadline) {
    await delay(1_000);
    const current = tree(directory);
    const now = performance.now();
    if (now > deadline) break;
    if (!isDeepStrictEqual(previous, current)) {
      previous = current;
      stableSince = now;
    } else if (now - stableSince >= 2_000) return;
  }
  throw new DrillFailure('deployment tree did not settle');
}

async function refused(ctx: Context, command: () => Promise<void>, employee?: Employee) {
  const snapshot = () => ({
    files: tree(ctx.deployment.directory),
    services: containers(ctx, employee),
  });
  const before = snapshot();
  await command();
  check(
    isDeepStrictEqual(snapshot(), before),
    'refusal changed deployment or restarted a container',
  );
}

function verifyBackup(ctx: Context, path: string, tag: string, id: string, employee?: Employee) {
  const { dataDir, managedDir } = ctx.deployment;
  try {
    const backup: unknown = JSON.parse(readFileSync(join(path, 'backup.json'), 'utf8'));
    assertBackup(
      backup,
      { dataDir, managedDir, tag, id, employee: employee?.id },
      tag !== role(ctx.fresh, 'platform').tag,
    );
  } catch (error) {
    if (error instanceof DrillFailure) throw error;
    throw new DrillFailure('unreadable backup record');
  }
}

async function upgrade(ctx: Context, previous: string, employee?: Employee) {
  const { directory, images } = ctx.deployment;
  const tag = employee ? role(images, 'platform').tag : STAGE2_PLATFORM;
  await maintenance(ctx, 'upgrade', ['--force', directory], employee);
  const backups = readdirSync(directory).filter((name) => /^backup-\d{8}T\d{6}Z-\d+$/.test(name));
  const [name] = backups;
  if (!name || backups.length !== 1) throw new DrillFailure('one upgrade backup required');
  const backup = join(ctx.scratch, 'before');
  renameSync(join(directory, name), backup);
  verifyBackup(ctx, backup, tag, previous, employee);
  return backup;
}

async function adminSession(ctx: Context, password: string): Promise<Admin> {
  const { base } = ctx.deployment;
  return { base, cookie: await login(base, ADMIN_EMAIL, password) };
}

async function accounts(ctx: Context): Promise<Employee> {
  const { host, deployment } = ctx;
  const adminPassword = randomUUID();
  host.createAdministrator(deployment, ADMIN_EMAIL, adminPassword);
  const admin = await adminSession(ctx, adminPassword);
  // Never contact a real provider or ask a registry. Only native Session creation/listing is used.
  await request(admin, 'PUT', `${ADMIN}/plugin-sources`, {
    pluginRegistries: ['http://npm-mirror.offline.invalid/'],
    registryProbeEnabled: false,
  });
  const name = 'deepseek-v4.1-flash';
  await request(admin, 'PUT', `${ADMIN}/model-config`, {
    baseURL: 'http://192.0.2.1/v1',
    apiKey: randomUUID(),
    models: [{ name }],
    defaultModel: name,
  });
  const password = randomUUID();
  const employee = await registerDeploymentEmployee(
    host,
    { base: deployment.base, request: fetch },
    EMAIL,
    password,
  );
  return { id: employee.id, password, adminPassword };
}

async function employeeSession(ctx: Context, employee: Employee, images: readonly PackageImage[]) {
  const {
    host,
    deployment: { base },
  } = ctx;
  const cookie = await login(base, EMAIL, employee.password);
  const response = await api(base, '/_platform/api/instance/start', {
    method: 'POST',
    body: {},
    cookie,
  });
  await response.arrayBuffer();
  check(response.status === 200, 'instance start rejected');
  await running(base, cookie);
  const container = `dsh-team-u-${employee.id}`;
  const image = inspect(host, container, '{{.Image}}');
  check(imageIdMatches(image, role(images, 'user')), 'wrong live employee image');
  containers(ctx, employee);
  for (const kind of ['home', 'work']) {
    const volume = `dsh-team-${kind}-${employee.id}`;
    const label = read(host, [
      'volume',
      'inspect',
      '--format',
      '{{index .Labels "dsh-team.user"}}',
      volume,
    ]);
    check(label === employee.id, 'wrong employee volume label');
  }
  return mappedSessionRpc(base, cookie);
}

async function sessionIds(rpc: SessionRpc) {
  const listed = await rpc('session/list', { _request: {} });
  if (!Array.isArray(listed.items)) throw new Error('no Session inventory');
  return listed.items
    .map((item: unknown) => {
      const id = record(item).sessionId;
      if (typeof id !== 'string' || id === '') throw new Error('invalid Session ID');
      return id;
    })
    .sort();
}

const exec = (user: Employee) => ['exec', '--user', '1001', `dsh-team-u-${user.id}`];

async function writeVersion(
  ctx: Context,
  user: Employee,
  images: readonly PackageImage[],
  idleMinutes: number,
): Promise<DrillData> {
  const admin = await adminSession(ctx, user.adminPassword);
  const runtime = await request<Record<string, unknown>>(admin, 'GET', RUNTIME);
  await request(admin, 'PUT', RUNTIME, { ...runtime, idleMinutes });
  const rpc = await employeeSession(ctx, user, images);
  const sessions = await sessionIds(rpc);
  const { sessionId } = await rpc('session/create', {
    request: { cwd: '/data/work', agentPreset: 'office-general' },
  });
  if (typeof sessionId !== 'string' || sessionId === '' || sessions.includes(sessionId))
    throw new Error('missing fresh Session');
  const marker = randomUUID();
  read(ctx.host, [
    ...exec(user),
    'node',
    '-e',
    "require('node:fs').writeFileSync(process.argv[1],process.argv[2])",
    WORK_FILE,
    marker,
  ]);
  return { idleMinutes, sessions: [...sessions, sessionId].sort(), digest: sha256(marker) };
}

async function verifyVersion(
  ctx: Context,
  user: Employee,
  images: readonly PackageImage[],
  expected: DrillData,
) {
  const admin = await adminSession(ctx, user.adminPassword);
  const { idleMinutes } = await request<{ idleMinutes: number }>(admin, 'GET', RUNTIME);
  const rpc = await employeeSession(ctx, user, images);
  const digest = read(ctx.host, [...exec(user), 'sha256sum', WORK_FILE]).split(' ')[0] ?? '';
  assertDrillData(expected, { idleMinutes, sessions: await sessionIds(rpc), digest });
}

async function stage2(ctx: Context) {
  const before = await step('stage2: verify checkout', () => release(ctx, 'old', 'stage2'));
  await step('stage2: refusal', () =>
    refused(ctx, () => maintenance(ctx, 'upgrade', [ctx.deployment.directory], undefined, 'early')),
  );
  await step('stage2: imported before refusal', () => {
    for (const image of ctx.fresh)
      check(imageIdMatches(tagId(ctx.host, image.tag), image), 'new image not imported');
  });
  await step('stage2: force', () => upgrade(ctx, before));
  await step('stage2: new images and surviving local tag', () => release(ctx, 'new', before));
  const employee = await step('stage2: accounts', () => accounts(ctx));
  const data = await step('stage2: write', () => writeVersion(ctx, employee, ctx.fresh, 23));
  await step('stage2: read', () => verifyVersion(ctx, employee, ctx.fresh, data));
}

async function packageRoundTrip(ctx: Context) {
  const { deployment, host } = ctx;
  const old = deployment.images;
  const original = await step('old package: identity', () => release(ctx, 'old'));
  const user = await step('old package: accounts', () => accounts(ctx));
  const base = await step('old package: write', () => writeVersion(ctx, user, old, 23));
  await step('old package: read', () => verifyVersion(ctx, user, old, base));
  const backup = await step('old package: upgrade', () => upgrade(ctx, original, user));
  const next = await step('new package: identity', () => release(ctx, 'new'));
  await step('new package: preserved data', () => verifyVersion(ctx, user, ctx.fresh, base));
  const changed = await step('new package: write', () => writeVersion(ctx, user, ctx.fresh, 37));
  await step('new package: read', () => verifyVersion(ctx, user, ctx.fresh, changed));
  const fresh = join(ctx.scratch, 'after');
  await step('new package: wait for idle', () => waitForIdleDeployment(host.command));
  await step('new package: backup', () => maintenance(ctx, 'backup', [fresh], user));
  await step('new package: verify backup', () => {
    verifyBackup(ctx, fresh, role(ctx.fresh, 'platform').tag, next, user);
  });
  // Backup stops the employee. Platform startup retires that stopped container. Reauthenticate
  // and start the same account again before rollback's live employee ownership check.
  await step('new package: restart after backup', () => release(ctx, 'new'));
  await step('new package: after backup', () => verifyVersion(ctx, user, ctx.fresh, changed));
  await step('rollback', () => maintenance(ctx, 'rollback', [backup], user));
  await step('rollback: version', () => release(ctx, 'old'));
  await step('rollback: data', () => verifyVersion(ctx, user, old, base));
  await step('restore', () => maintenance(ctx, 'restore', [fresh, '--confirm'], user));
  await step('restore: version', () => release(ctx, 'new'));
  await step('restore: data', () => verifyVersion(ctx, user, ctx.fresh, changed));
  await step('corrupt copy: refusal', async () => {
    const damaged = join(ctx.scratch, 'damaged');
    cpSync(fresh, damaged, { recursive: true, errorOnExist: true, force: false });
    appendFileSync(join(damaged, 'platform-data.tar'), 'damaged');
    await waitForStableDeployment(deployment.directory);
    await refused(
      ctx,
      () => maintenance(ctx, 'restore', [damaged, '--confirm'], user, 'damaged'),
      user,
    );
    await verifyVersion(ctx, user, ctx.fresh, changed);
  });
  await step('fresh host: install without starting', async () => {
    await host.reinstall(host.packages.new);
    check(!existsSync(deployment.dataDir) && !existsSync(deployment.managedDir), 'reused old data');
  });
  await step('fresh host: restore', () => maintenance(ctx, 'restore', [fresh, '--confirm']));
  await step('fresh host: version', () => release(ctx, 'new'));
  await step('fresh host: data', () => verifyVersion(ctx, user, ctx.fresh, changed));
}

async function drill(mode: 'stage2' | 'package') {
  const host = await step('admission', () => admitOfflineHost());
  let scratch: string | undefined;
  await withDrillCleanup(
    async () => {
      const ctx = await step(`${mode}: install`, async () => {
        const { old } = host.packages;
        if (!old) throw new Error('old package missing');
        await ownedEmployees(host);
        const previous = await host.registerPackageImages(old);
        const fresh = await host.registerPackageImages(host.packages.new);
        assertUpgradePair(previous, fresh);
        scratch = mkdtempSync(join(host.packages.root, 'drill-'));
        const deployment = await host.install(old, mode === 'stage2' ? mode : undefined);
        const help = host.compose(
          deployment,
          ['exec', '-T', 'platform', 'node', 'platform/dist/cli.js', '--help'],
          30_000,
        );
        check(
          help.status === 0 &&
            help.stdout.includes('admin create') &&
            !/\bbusy\b/.test(help.stdout),
          'expected historical CLI',
        );
        const snapshots = composeVersions(
          join(deployment.directory, COMPOSE),
          readFileSync(join(host.packages.new, COMPOSE)),
          mode === 'package' ? readFileSync(join(old, COMPOSE)) : undefined,
        );
        return { host, deployment, fresh, scratch, snapshots };
      });
      if (mode === 'stage2') await stage2(ctx);
      else await packageRoundTrip(ctx);
    },
    () =>
      step(`${mode}: cleanup`, () =>
        host.cleanup(() => {
          if (scratch) rmSync(scratch, { recursive: true, force: true });
        }),
      ),
  );
}

const singlePackage = readOfflinePackages(process.env).old === null;
it.skipIf(singlePackage)(
  'upgrades a real pre-busy checkout after a zero-change refusal',
  async () => {
    await drill('stage2');
  },
);
it.skipIf(singlePackage)(
  'rolls back, restores, refuses a damaged archive and recovers onto an empty installation',
  async () => {
    await drill('package');
  },
  3_600_000,
);
