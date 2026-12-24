import { randomBytes } from 'node:crypto';
import { cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import { parse } from 'yaml';
import { OWNER_LABEL } from './docker-cleanup.ts';
import { isAbsentResource } from './docker-command.ts';
import type { AsyncDockerCommand } from './docker-command.ts';

/** Docker CLI boundary of one owned invocation: rejects unless the command succeeded. */
export type DockerOutput = (args: string[], timeout?: number) => Promise<string>;

/**
 * The one platform image build over this checkout's repository-root context; an uploaded
 * verification artifact may supply its own argv.
 */
export async function buildPlatformImage(
  run: DockerOutput,
  runId: string,
  image: string,
  artifactArgs?: string[],
): Promise<void> {
  await run(
    artifactArgs ?? [
      'build',
      '--label',
      `${OWNER_LABEL}=${runId}`,
      '--tag',
      image,
      '--file',
      'platform/Dockerfile',
      '.',
    ],
    600_000,
  );
}

export async function platformImageId(run: DockerOutput, image: string): Promise<string> {
  const id = (await run(['image', 'inspect', '--format', '{{.Id}}', image])).trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(id)) throw new Error('Platform image identity missing');
  return id;
}

export interface ComposeConfiguration {
  readonly repositoryRoot: string;
  /** Private 0700 directory receiving the 0600 env and override files. */
  readonly directory: string;
  readonly dataDir: string;
  readonly managedDir: string;
  readonly port: number;
  readonly userImage: string;
  /**
   * `PLATFORM_IMAGE`, the delivered compose's only source of the platform and holder image. `null`
   * only for the rejection case: the env file then has no such line, not even the example's.
   */
  readonly platformImage: string | null;
  readonly dockerGid: number;
  readonly runId: string;
  readonly project: string;
  readonly network: string;
  /** Additional override files appended after the ownership override. */
  readonly overrides: readonly string[];
  /**
   * The VPS stand-in for the bundled Document Server: an already captured owned image answering on
   * 80 and 8000 in place of the real 8.7 GB image, with an empty private font directory. The local lane omits
   * it and runs the delivered image over the repository's `assets/fonts`.
   */
  readonly documentServer?: { readonly image: string; readonly fontsDir: string };
  /**
   * Only the rejection cases: `empty` keeps the example's empty line, `unset` drops the key.
   * Otherwise a fresh invocation-owned, nonsecret JWT is injected.
   */
  readonly documentServerJwt?: 'empty' | 'unset';
  /**
   * A real deployment directory (backup and restore, tasks.md 32.2 and 32.3): the env file is its
   * 0600 `.env`, `deploy/` is a byte copy of the repository's, and the argv's project directory,
   * env file and base compose file point into it. Without the local lane's stand-in it also holds
   * `assets/fonts` as a link to the repository's, and its `.env` a `DSH_TEAM_TEST_CANARY` value.
   * Absent, the argv and `compose.env` are unchanged.
   */
  readonly deploymentDirectory?: string;
}

const DOCUMENT_SERVER_FONTS = '/usr/share/fonts/truetype/custom';

function documentServerOverride(
  ownership: Readonly<Record<string, string>>,
  standIn: ComposeConfiguration['documentServer'],
): Record<string, unknown> {
  if (standIn === undefined) return { labels: ownership };
  return {
    image: standIn.image,
    // Compose clears the image's default command when the entrypoint is set. Plain responders on
    // the real image's nginx and docservice ports, as `node` behind the holder's firewall (#624),
    // then the real startup script's final step, which the inherited healthcheck waits for (#648).
    // No `$`: Compose interpolates override files too.
    entrypoint: [
      'sh',
      '-c',
      `node -e "for (const port of [80, 8000]) require('node:http').createServer((_, res) => res.end()).listen(port)" & exec xargs tail -F /dev/null </dev/null`,
    ],
    // Merged by target; every field is restated rather than inherited from the delivered entry.
    volumes: [
      {
        type: 'bind',
        source: standIn.fontsDir,
        target: DOCUMENT_SERVER_FONTS,
        read_only: true,
        bind: { create_host_path: false },
      },
    ],
    labels: ownership,
  };
}

/**
 * `.env.example` with the deployment's overrides as a 0600 env file, the ownership override, and
 * the delivered-compose argv over both (callers append the verb). The returned JWT lives only in
 * memory, the 0600 env file and the two containers' environments: never log or report it.
 */
export async function writeComposeConfiguration(
  configuration: ComposeConfiguration,
): Promise<{ base: string; compose: string[]; documentServerJwt: string | undefined }> {
  const { repositoryRoot, directory, port, runId, project, network } = configuration;
  const base = `http://127.0.0.1:${String(port)}`;
  const ownership = { [OWNER_LABEL]: runId };
  const environment: Record<string, string | undefined> = {
    ...parseEnv(await readFile(join(repositoryRoot, '.env.example'), 'utf8')),
    PLATFORM_HOST: '0.0.0.0',
    PLATFORM_PORT: String(port),
    PLATFORM_LOG_LEVEL: 'silent',
    PLATFORM_DATA_DIR: configuration.dataDir,
    PLATFORM_MANAGED_CONFIG_DIR: configuration.managedDir,
    PLATFORM_DOCKER_SOCKET: '/var/run/docker.sock',
    PLATFORM_USER_IMAGE: configuration.userImage,
    PLATFORM_IMAGE: configuration.platformImage ?? undefined,
    PLATFORM_SECCOMP_PROFILE: '/app/images/seccomp/dsh-user.json',
    PLATFORM_PUBLIC_URL: base,
    PLATFORM_UPSTREAM_MODE: 'network',
    PLATFORM_CONTAINER_NAME: 'dsh-team-platform',
    DEPLOY_DOCKER_GID: String(configuration.dockerGid),
  };
  const documentServerJwt =
    configuration.documentServerJwt === undefined ? randomBytes(32).toString('hex') : undefined;
  if (documentServerJwt !== undefined) environment.DOCUMENT_SERVER_JWT_SECRET = documentServerJwt;
  else if (configuration.documentServerJwt === 'unset')
    delete environment.DOCUMENT_SERVER_JWT_SECRET;
  if (configuration.platformImage === null) delete environment.PLATFORM_IMAGE;
  const deployment = configuration.deploymentDirectory;
  if (deployment !== undefined) {
    await writeDeploymentDirectory(configuration, deployment);
    // Read by nothing and printed by nothing: a backup or restore output holding it echoed .env.
    environment.DSH_TEAM_TEST_CANARY = randomBytes(16).toString('hex');
  }
  const projectDirectory = deployment ?? repositoryRoot;
  const environmentPath =
    deployment === undefined ? join(directory, 'compose.env') : join(deployment, '.env');
  const override = join(directory, 'compose.json');
  await writeFile(
    environmentPath,
    Object.entries(environment)
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join('\n') + '\n',
    { mode: 0o600 },
  );
  await writeFile(
    override,
    JSON.stringify({
      services: {
        platform: { labels: ownership },
        'documentserver-net': { labels: ownership },
        documentserver: documentServerOverride(ownership, configuration.documentServer),
      },
      networks: { default: { name: network, labels: ownership } },
    }),
    { mode: 0o600 },
  );
  const compose = [
    'compose',
    '--project-directory',
    projectDirectory,
    '--env-file',
    environmentPath,
    '--file',
    join(projectDirectory, 'deploy/compose.yml'),
    '--file',
    override,
    ...configuration.overrides.flatMap((file) => ['--file', file]),
    '--project-name',
    project,
  ];
  return { base, compose, documentServerJwt };
}

async function writeDeploymentDirectory(
  configuration: Pick<ComposeConfiguration, 'repositoryRoot' | 'documentServer'>,
  deployment: string,
): Promise<void> {
  await mkdir(deployment, { mode: 0o700 });
  // fs.cp keeps each file's mode, so deploy/*.sh stay executable.
  await cp(join(configuration.repositoryRoot, 'deploy'), join(deployment, 'deploy'), {
    recursive: true,
  });
  if (configuration.documentServer !== undefined) return;
  // A link, not a copy: the font mount assertions compare real paths with the repository's.
  await mkdir(join(deployment, 'assets'));
  await symlink(
    join(configuration.repositoryRoot, 'assets/fonts'),
    join(deployment, 'assets/fonts'),
  );
}

/**
 * The environment under which a plain `docker compose --project-directory . --env-file .env`
 * in the deployment directory (deploy/backup.sh, deploy/restore.sh) reads the same files and
 * project as the argv: every `--file`, in order, and `--project-name`.
 */
export function composeEnvironment(compose: readonly string[]): Record<string, string> {
  const files = compose.flatMap((arg, i) => (compose[i - 1] === '--file' ? [arg] : []));
  const project = compose[compose.indexOf('--project-name') + 1];
  if (files.length === 0 || !compose.includes('--project-name') || project === undefined)
    throw new Error('Compose argv names no file or project');
  return { COMPOSE_FILE: files.join(':'), COMPOSE_PROJECT_NAME: project };
}

/**
 * Compose never pulls, so the Document Server image the deployment runs (the stand-in, else the
 * delivered reference) must be local before any `up` reading the delivered file; checking first
 * names the image and leaves no network or container behind.
 */
export async function requireDocumentServerImage(
  command: AsyncDockerCommand,
  configuration: Pick<ComposeConfiguration, 'repositoryRoot' | 'documentServer'>,
): Promise<void> {
  let image = configuration.documentServer?.image;
  if (image === undefined) {
    // Compose YAML is untyped; the one consumed field is checked below.
    const delivered = parse(
      await readFile(join(configuration.repositoryRoot, 'deploy/compose.yml'), 'utf8'),
    ) as { services: Record<string, { image?: unknown }> };
    const reference = delivered.services.documentserver?.image;
    if (typeof reference !== 'string')
      throw new Error('Delivered Document Server image unreadable');
    image = reference;
  }
  const result = await command(['image', 'inspect', '--format', '{{.Id}}', image], 30_000);
  if (isAbsentResource(result, 'image', image))
    throw new Error(`Document Server image ${image} is not local; compose never pulls it`);
  if (result.error !== undefined || result.status !== 0)
    throw new Error('Document Server image presence unproven');
}

/**
 * The owned deterministic model provider (`deployment-model-wire.ts`) and its 0600 configuration,
 * bound read-only into the platform container by a 0600 override file whose path is returned. A
 * running platform cannot gain bind mounts, so callers add the path before `compose up`.
 */
export async function writeModelProviderOverride(
  repositoryRoot: string,
  directory: string,
  config: Readonly<Record<string, unknown>>,
): Promise<string> {
  const configPath = join(directory, 'model-provider.json');
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  const override = join(directory, 'model-provider-compose.json');
  await writeFile(
    override,
    JSON.stringify({
      services: {
        platform: {
          environment: { PLATFORM_LOG_LEVEL: 'info' },
          volumes: [
            {
              type: 'bind',
              source: join(repositoryRoot, 'platform/test/deployment-model-wire.ts'),
              target: '/verification/model.ts',
              read_only: true,
              bind: { create_host_path: false },
            },
            {
              type: 'bind',
              source: configPath,
              target: '/verification/model.json',
              read_only: true,
              bind: { create_host_path: false },
            },
          ],
        },
      },
    }),
    { mode: 0o600 },
  );
  return override;
}

/**
 * Only readiness polling; never recreate a failed deployment to obtain success. Vitest-free:
 * the deployment fixture is also loaded by plain Node (`deployment.docker.test.ts` contention).
 */
export async function pollHealth(
  request: (url: string, init?: RequestInit) => Promise<Response>,
  base: string,
  timeout: number,
): Promise<void> {
  const deadline = performance.now() + timeout;
  let last: string;
  for (;;) {
    try {
      const response = await request(`${base}/healthz`, { signal: AbortSignal.timeout(2_000) });
      const body: unknown = await response.json();
      if (response.status === 200 && isDeepStrictEqual(body, { status: 'ok' })) return;
      last = `HTTP ${String(response.status)}`;
    } catch {
      last = 'unreachable';
    }
    if (performance.now() >= deadline)
      throw new Error(`Platform health not ready within ${String(timeout)}ms (${last})`);
    await delay(50);
  }
}
