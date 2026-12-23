import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  composeEnvironment,
  requireDocumentServerImage,
  writeComposeConfiguration,
} from './deployment-compose-fixture.ts';
import type { ComposeConfiguration } from './deployment-compose-fixture.ts';
import { OWNER_LABEL } from './docker-cleanup.ts';
import type { DockerCommandResult } from './docker-command.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const KEY = 'DOCUMENT_SERVER_JWT_SECRET';
const RUN = 'run-under-test';
// Plain responders, as the platform image's `node` user, behind the holder's firewall.
const STAND_IN =
  "for (const port of [80, 8000]) require('node:http').createServer((_, res) => res.end()).listen(port)";
// The startup script's final step, long-lived on an empty stdin (#648).
const FINAL_STEP = 'exec xargs tail -F /dev/null </dev/null';
// argv[0] exactly `xargs`, then `tail` and `-F`, from each /proc cmdline (#648).
const PROBE = String.raw`grep -qsaP '^xargs\x00tail\x00-F\x00' /proc/*/cmdline`;
const directories: string[] = [];

afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

/** A private directory holding the shipped example, never a hand-written copy. */
async function configure(extra: Partial<ComposeConfiguration> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-team-compose-fixture-'));
  directories.push(directory);
  await copyFile(join(root, '.env.example'), join(directory, '.env.example'));
  const written = await writeComposeConfiguration({
    repositoryRoot: directory,
    directory,
    dataDir: join(directory, 'data'),
    managedDir: join(directory, 'managed'),
    port: 18_080,
    userImage: 'sha256:user',
    platformImage: 'sha256:platform',
    dockerGid: 999,
    runId: RUN,
    project: 'dsh-team-test-project',
    network: 'dsh-team-test-project_default',
    overrides: [],
    ...extra,
  });
  const environmentPath = join(directory, 'compose.env');
  const text = await readFile(environmentPath, 'utf8');
  const override = JSON.parse(await readFile(join(directory, 'compose.json'), 'utf8')) as {
    services: Record<string, Record<string, unknown>>;
  };
  return {
    directory,
    written,
    text,
    environment: parseEnv(text),
    mode: (await stat(environmentPath)).mode & 0o777,
    override,
  };
}

// Booleans only: a failing matcher would print the whole argument, never the JWT itself.
it('injects a fresh 64-hex JWT into the private env file and hands it only to the caller', async () => {
  const first = await configure();
  const second = await configure();

  expect(first.mode).toBe(0o600);
  const jwt = first.written.documentServerJwt ?? '';
  expect(/^[0-9a-f]{64}$/.test(jwt)).toBe(true);
  expect(first.environment[KEY] === jwt).toBe(true);
  expect(first.text.split('\n').filter((line) => line.startsWith(`${KEY}=`)).length).toBe(1);
  expect(second.written.documentServerJwt !== jwt).toBe(true);
  expect(second.environment[KEY] === second.written.documentServerJwt).toBe(true);
  expect(CANARY in first.environment).toBe(false);
});

it.each([
  ['empty', true],
  ['unset', false],
] as const)(
  'keeps the %s rejection input without generating a JWT',
  async (documentServerJwt, present) => {
    const { written, environment, text, mode } = await configure({ documentServerJwt });

    expect(mode).toBe(0o600);
    expect(written.documentServerJwt === undefined).toBe(true);
    expect(Object.hasOwn(environment, KEY)).toBe(present);
    const lines = text.split('\n').filter((line) => line.startsWith(`${KEY}=`));
    expect(lines.length === (present ? 1 : 0) && lines.every((line) => line === `${KEY}=""`)).toBe(
      true,
    );
  },
);

it('writes the captured platform image only as PLATFORM_IMAGE, never as an override image', async () => {
  const { text, override } = await configure();

  expect(text.split('\n').filter((line) => line.startsWith('PLATFORM_IMAGE='))).toEqual([
    'PLATFORM_IMAGE="sha256:platform"',
  ]);
  expect(override.services).toEqual({
    platform: { labels: { [OWNER_LABEL]: RUN } },
    'documentserver-net': { labels: { [OWNER_LABEL]: RUN } },
    documentserver: { labels: { [OWNER_LABEL]: RUN } },
  });
});

it('drops the example PLATFORM_IMAGE for the rejection case', async () => {
  const { environment, text } = await configure({ platformImage: null });

  expect(Object.hasOwn(environment, 'PLATFORM_IMAGE')).toBe(false);
  expect(text.split('\n').some((line) => line.startsWith('PLATFORM_IMAGE'))).toBe(false);
});

it('delivers all three services never pulled, the platform and holder images from PLATFORM_IMAGE', async () => {
  const delivered = parse(await readFile(join(root, 'deploy/compose.yml'), 'utf8')) as {
    services: Record<string, Record<string, unknown>>;
  };

  expect(
    Object.fromEntries(
      Object.entries(delivered.services).map(([name, service]) => [
        name,
        [service.image, service.pull_policy],
      ]),
    ),
  ).toEqual({
    platform: ['${PLATFORM_IMAGE:?}', 'never'],
    'documentserver-net': ['${PLATFORM_IMAGE:?}', 'never'],
    // The baseline's pinned release (docs/REQUIREMENTS_BASELINE.md §4).
    documentserver: ['onlyoffice/documentserver:9.4.0', 'never'],
  });
});

/** A recording Docker boundary answering every call with one result. */
function recorder(result: DockerCommandResult) {
  const calls: string[][] = [];
  const command = (args: readonly string[]) => {
    calls.push([...args]);
    return Promise.resolve(result);
  };
  return { calls, command };
}

const PRESENT = { status: 0, stdout: 'sha256:present\n', stderr: '' };

it('proves the delivered Document Server image local with one inspect and no compose call', async () => {
  const { calls, command } = recorder(PRESENT);

  await requireDocumentServerImage(command, { repositoryRoot: root });

  expect(calls).toEqual([
    ['image', 'inspect', '--format', '{{.Id}}', 'onlyoffice/documentserver:9.4.0'],
  ]);
});

it('proves the stand-in image instead of the delivered one', async () => {
  const { calls, command } = recorder(PRESENT);

  await requireDocumentServerImage(command, {
    repositoryRoot: root,
    documentServer: { image: 'sha256:stand-in', fontsDir: '/private/owned/fonts' },
  });

  expect(calls).toEqual([['image', 'inspect', '--format', '{{.Id}}', 'sha256:stand-in']]);
});

it.each([
  [
    'absent',
    {
      status: 1,
      stdout: '',
      stderr: 'Error response from daemon: No such image: sha256:stand-in\n',
    },
    'Document Server image sha256:stand-in is not local; compose never pulls it',
  ],
  [
    'another image absent',
    { status: 1, stdout: '', stderr: 'Error response from daemon: No such image: sha256:other\n' },
    'Document Server image presence unproven',
  ],
  [
    'interrupted',
    { status: null, stdout: '', stderr: '', error: new Error('Docker process failed: ETIMEDOUT') },
    'Document Server image presence unproven',
  ],
] as const)('rejects a stand-in image whose inspect is %s', async (_case, result, message) => {
  const { calls, command } = recorder(result);

  await expect(
    requireDocumentServerImage(command, {
      repositoryRoot: root,
      documentServer: { image: 'sha256:stand-in', fontsDir: '/private/owned/fonts' },
    }),
  ).rejects.toThrow(new Error(message));

  expect(calls).toEqual([['image', 'inspect', '--format', '{{.Id}}', 'sha256:stand-in']]);
});

it('replaces the Document Server with the captured image answering on 80 and 8000 and private fonts', async () => {
  const fontsDir = '/private/owned/document-server-fonts';
  const { override } = await configure({
    documentServer: { image: 'sha256:platform', fontsDir },
  });

  expect(override.services.documentserver).toEqual({
    image: 'sha256:platform',
    entrypoint: ['sh', '-c', `node -e "${STAND_IN}" & ${FINAL_STEP}`],
    volumes: [
      {
        type: 'bind',
        source: fontsDir,
        target: '/usr/share/fonts/truetype/custom',
        read_only: true,
        bind: { create_host_path: false },
      },
    ],
    labels: { [OWNER_LABEL]: RUN },
  });
  // The delivered healthcheck is inherited, never overridden or disabled.
  expect(Object.hasOwn(override.services.documentserver ?? {}, 'healthcheck')).toBe(false);
});

it('reports the Document Server healthy only once a process runs the startup script final step', async () => {
  const delivered = parse(await readFile(join(root, 'deploy/compose.yml'), 'utf8')) as {
    services: Record<string, { healthcheck?: { test?: string[] } }>;
  };
  const healthcheck = delivered.services.documentserver?.healthcheck;

  expect(healthcheck).toEqual({
    test: ['CMD', 'sh', '-c', PROBE],
    interval: '30s',
    timeout: '10s',
    start_period: '300s',
    start_interval: '5s',
    retries: 3,
  });
  // The stack oracle `pgrep -f 'xargs tail -F'` must never see the probe as the final step.
  expect(healthcheck?.test?.some((part) => part.includes('xargs tail -F'))).toBe(false);
});

// The VPS stand-in rewrites this mount by target, so only the delivered file itself proves it.
it('delivers the operator fonts and the Command Service rule as read-only, never-created binds', async () => {
  const delivered = parse(await readFile(join(root, 'deploy/compose.yml'), 'utf8')) as {
    services: Record<string, { volumes?: unknown }>;
  };

  expect(delivered.services.documentserver?.volumes).toEqual(
    [
      ['./assets/fonts', '/usr/share/fonts/truetype/custom'],
      ['./deploy/document-server-command.conf', '/etc/nginx/includes/ds-acl-command.conf'],
    ].map(([source, target]) => ({
      type: 'bind',
      source,
      target,
      read_only: true,
      bind: { create_host_path: false },
    })),
  );
});

// #624: the Document Server joins the holder's namespace, and the platform attaches the holder.
it('runs the Document Server in the firewall holder namespace the platform attaches', async () => {
  const delivered = parse(await readFile(join(root, 'deploy/compose.yml'), 'utf8')) as {
    services: Record<string, Record<string, unknown>>;
  };
  const { platform, documentserver } = delivered.services;

  expect(delivered.services['documentserver-net']).toMatchObject({
    image: '${PLATFORM_IMAGE:?}',
    container_name: 'dsh-team-documentserver-net',
    user: 'root',
    cap_add: ['NET_ADMIN'],
    entrypoint: ['/app/deploy/document-server-net.sh'],
    healthcheck: { test: ['CMD', 'test', '-f', '/run/dsh-team/firewall-ready'] },
  });
  expect(documentserver).toMatchObject({
    network_mode: 'service:documentserver-net',
    depends_on: { 'documentserver-net': { condition: 'service_healthy', restart: true } },
  });
  expect(platform?.environment).toMatchObject({
    DOCUMENT_SERVER_CONTAINER_NAME: 'dsh-team-documentserver-net',
  });
});

// No inventory gate reads compose interpolation; only the delivered file proves the passthrough.
it('passes the instance fonts directory to the platform at the identical read-only path', async () => {
  const delivered = parse(await readFile(join(root, 'deploy/compose.yml'), 'utf8')) as {
    services: Record<string, { environment?: Record<string, unknown>; volumes?: unknown[] }>;
  };
  const platform = delivered.services.platform;

  expect(platform?.environment?.PLATFORM_INSTANCE_FONTS_DIR).toBe(
    '${PLATFORM_INSTANCE_FONTS_DIR:-}',
  );
  expect(platform?.volumes).toContainEqual({
    type: 'bind',
    source: '${PLATFORM_INSTANCE_FONTS_DIR:-./deploy}',
    target: '${PLATFORM_INSTANCE_FONTS_DIR:-/opt/dsh-team/instance-fonts-unset}',
    read_only: true,
    bind: { create_host_path: false },
  });
});

/** A repository root with the shipped example and a two-file deploy/ (one executable). */
async function deploymentRoot() {
  const repository = await mkdtemp(join(tmpdir(), 'dsh-team-compose-deployment-'));
  directories.push(repository);
  await copyFile(join(root, '.env.example'), join(repository, '.env.example'));
  await mkdir(join(repository, 'deploy'));
  await copyFile(join(root, 'deploy/compose.yml'), join(repository, 'deploy/compose.yml'));
  await writeFile(join(repository, 'deploy/backup.sh'), 'backup stand-in\n');
  await chmod(join(repository, 'deploy/backup.sh'), 0o755);
  const base = {
    repositoryRoot: repository,
    directory: repository,
    dataDir: join(repository, 'data'),
    managedDir: join(repository, 'managed'),
    port: 18_080,
    userImage: 'sha256:user',
    platformImage: 'sha256:platform',
    dockerGid: 999,
    runId: RUN,
    project: 'dsh-team-test-project',
    network: 'dsh-team-test-project_default',
    overrides: [join(repository, 'observer.json')],
    deploymentDirectory: join(repository, 'deployment'),
  };
  return { repository, deployment: base.deploymentDirectory, base };
}
const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

const CANARY = 'DSH_TEAM_TEST_CANARY';
it('points the argv into a deployment directory holding a 0600 .env and a byte copy of deploy/', async () => {
  const { repository, deployment, base } = await deploymentRoot();
  const fontsDir = join(repository, 'fonts');

  const { compose } = await writeComposeConfiguration({
    ...base,
    documentServer: { image: 'sha256:platform', fontsDir },
  });

  const override = join(repository, 'compose.json');
  expect(compose).toEqual([
    'compose',
    '--project-directory',
    deployment,
    '--env-file',
    join(deployment, '.env'),
    '--file',
    join(deployment, 'deploy/compose.yml'),
    '--file',
    override,
    '--file',
    join(repository, 'observer.json'),
    '--project-name',
    'dsh-team-test-project',
  ]);
  expect((await stat(join(deployment, '.env'))).mode & 0o777).toBe(0o600);
  const written = parseEnv(await readFile(join(deployment, '.env'), 'utf8'));
  expect(written.PLATFORM_IMAGE).toBe('sha256:platform');
  // A value nothing consumes or prints, so a script that echoes .env shows up in its output.
  expect(/^[0-9a-f]{32}$/.test(written[CANARY] ?? '')).toBe(true);
  expect(await exists(join(repository, 'compose.env'))).toBe(false);
  for (const [file, mode] of [
    ['compose.yml', 0o644],
    ['backup.sh', 0o755],
  ] as const) {
    const [copied, source] = [join(deployment, 'deploy', file), join(repository, 'deploy', file)];
    expect(await readFile(copied)).toEqual(await readFile(source));
    expect((await stat(copied)).mode & 0o777).toBe(mode);
  }
  expect(await exists(join(deployment, 'assets'))).toBe(false);
  expect(composeEnvironment(compose)).toEqual({
    COMPOSE_FILE: `${join(deployment, 'deploy/compose.yml')}:${override}:${join(repository, 'observer.json')}`,
    COMPOSE_PROJECT_NAME: 'dsh-team-test-project',
  });
});

it('links the repository fonts into a deployment directory for the real Document Server', async () => {
  const { repository, deployment, base } = await deploymentRoot();

  await writeComposeConfiguration(base);

  expect((await lstat(join(deployment, 'assets/fonts'))).isSymbolicLink()).toBe(true);
  expect(await readlink(join(deployment, 'assets/fonts'))).toBe(join(repository, 'assets/fonts'));
});

it('refuses to derive the compose environment from an argv without a file or a project', () => {
  expect(() => composeEnvironment(['compose', '--project-name', 'p'])).toThrow(
    'Compose argv names no file or project',
  );
  expect(() => composeEnvironment(['compose', '--file', 'a.yml'])).toThrow(
    'Compose argv names no file or project',
  );
});
