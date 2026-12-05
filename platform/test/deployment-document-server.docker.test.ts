import { createHash } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { inspectAsync, record } from './container-start-docker-fixture.ts';
import { waitForDeployment } from './deployment-account-fixture.ts';
import { writeComposeConfiguration } from './deployment-compose-fixture.ts';
import type { ComposeConfiguration } from './deployment-compose-fixture.ts';
import { withDeployment } from './deployment-fixture.ts';
import { output, OWNER_LABEL } from './docker-cleanup.ts';
import { isAbsentResource } from './docker-command.ts';
import {
  deliveredHealthcheck,
  DOCUMENT_SERVER,
  DOCUMENT_SERVER_NET,
  healthyWithinStartPeriod,
  holderProbeExit,
} from './document-server-net-fixture.ts';
import { unusedPort } from './gateway-http-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';

const PLATFORM = 'dsh-team-platform';
const JWT = 'DOCUMENT_SERVER_JWT_SECRET';
const FONTS = '/usr/share/fonts/truetype/custom';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** `Config.Env` never reaches a matcher: only booleans, the literal name and SHA-256 digests do. */
function environmentFacts(container: Record<string, unknown>) {
  const env: unknown = record(container.Config).Env;
  if (!Array.isArray(env) || !env.every((entry) => typeof entry === 'string'))
    throw new Error('Container environment unavailable');
  const values = new Map<string, string>();
  for (const entry of env) {
    const separator = entry.indexOf('=');
    if (separator > 0) values.set(entry.slice(0, separator), entry.slice(separator + 1));
  }
  const digest = (name: string) => {
    const value = values.get(name);
    return value === undefined ? null : sha256(value);
  };
  return {
    jwtEnabled: values.get('JWT_ENABLED') === 'true',
    allowPrivate: values.get('ALLOW_PRIVATE_IP_ADDRESS') === 'true',
    containerName: values.get('DOCUMENT_SERVER_CONTAINER_NAME') ?? null,
    jwtSha256: digest('JWT_SECRET'),
    platformJwtSha256: digest(JWT),
  };
}

it('starts the bundled Document Server stand-in unpublished, with the fixture JWT reaching it and the platform', async () => {
  await withDeployment(async (lifecycle, start) => {
    const deployment = await start();
    // The platform reads both values as configured and starts as usual.
    await waitForDeployment(deployment);
    const expected = sha256(deployment.documentServerJwt);

    const server = await inspectAsync(lifecycle, DOCUMENT_SERVER);
    expect(server.Name).toBe(`/${DOCUMENT_SERVER}`);
    expect(record(server.State).Running).toBe(true);
    expect(record(record(server.Config).Labels)[OWNER_LABEL]).toBe(lifecycle.runId);
    expect(record(record(server.HostConfig).PortBindings ?? {})).toEqual({});
    // Image EXPOSE entries with null bindings are not published host ports.
    for (const binding of Object.values(record(record(server.NetworkSettings).Ports ?? {})))
      expect(binding, 'Document Server effective publication').toBeNull();
    // The stand-in override's own mount (it replaces the delivered entry by target); the delivered
    // bind is proven by the Docker-free compose test and the local stack lane.
    const mounts: unknown = server.Mounts;
    if (!Array.isArray(mounts)) throw new Error('Document Server mounts unavailable');
    expect(
      (mounts as unknown[])
        .map((mount) => record(mount))
        .filter((mount) => mount.Destination === FONTS)
        .map(({ Destination, RW }) => ({ Destination, RW })),
      'Stand-in override font mount',
    ).toEqual([{ Destination: FONTS, RW: false }]);
    expect(environmentFacts(server)).toMatchObject({
      jwtEnabled: true,
      allowPrivate: true,
      jwtSha256: expected,
    });
    // #648: the stand-in runs the startup script's final step and so becomes healthy through the
    // delivered definition, inherited rather than overridden.
    const healthcheck = await deliveredHealthcheck(lifecycle.repositoryRoot, 'documentserver');
    expect(record(record(server.Config).Healthcheck).Test).toEqual(healthcheck.test);
    await healthyWithinStartPeriod(
      lifecycle.commandAsync,
      DOCUMENT_SERVER,
      healthcheck.startPeriodMs,
    );
    // Negative control: the same command in the running holder, the same image without the final
    // step: grep's own "no match" (1, or 2 when a process vanished mid-scan).
    const holder = await inspectAsync(lifecycle, DOCUMENT_SERVER_NET);
    expect(record(holder.State).Running).toBe(true);
    // PLATFORM_IMAGE alone supplies the holder's image, the same one the observed platform runs.
    expect(holder.Image).toBe(deployment.observation.imageId);
    const control = await holderProbeExit(lifecycle.commandAsync, healthcheck.test);
    expect([1, 2], `holder probe exit ${String(control)}`).toContain(control);

    // The platform attaches the namespace holder, which the Document Server joins (#624).
    const platform = await inspectAsync(lifecycle, PLATFORM);
    expect(environmentFacts(platform)).toMatchObject({
      containerName: DOCUMENT_SERVER_NET,
      platformJwtSha256: expected,
    });
  });
});

/** Independent zero-container proof: each fixed name (and the network, if given) absent, no labels. */
async function expectNoContainers(
  lifecycle: UserImageLifecycle,
  project: string,
  network?: string,
) {
  const containers = [PLATFORM, DOCUMENT_SERVER, DOCUMENT_SERVER_NET].map(
    (name) => ['container', name] as const,
  );
  for (const [kind, name] of network === undefined
    ? containers
    : [...containers, ['network', network] as const])
    expect(
      isAbsentResource(await lifecycle.commandAsync([kind, 'inspect', name], 30_000), kind, name),
      `${kind} ${name} absent`,
    ).toBe(true);
  for (const label of [
    `${OWNER_LABEL}=${lifecycle.runId}`,
    `com.docker.compose.project=${project}`,
  ]) {
    const args = [
      'container',
      'ls',
      '--all',
      '--quiet',
      '--no-trunc',
      '--filter',
      `label=${label}`,
    ];
    expect(output(await lifecycle.commandAsync(args, 30_000), args).trim()).toBe('');
  }
}

/** The same fixed-name admission the deployment fixture performs, in the same order. */
async function admitFixedNames(lifecycle: UserImageLifecycle) {
  for (const name of [PLATFORM, DOCUMENT_SERVER, DOCUMENT_SERVER_NET]) {
    const existing = await lifecycle.commandAsync(['container', 'inspect', name], 30_000);
    if (!isAbsentResource(existing, 'container', name))
      throw new Error(`${name} already exists or absence is unproven; refusing rejection case`);
  }
}

it('fails compose before creating any container without the JWT or PLATFORM_IMAGE, and never pulls a missing image', async () => {
  await withDeployment(async (lifecycle) => {
    const { runId } = lifecycle;
    const ownership = { [OWNER_LABEL]: runId };
    const project = `dsh-team-test-${runId}`;
    const network = `${project}_default`;
    await admitFixedNames(lifecycle);
    for (const [kind, name] of [
      ['container', PLATFORM],
      ['container', DOCUMENT_SERVER],
      ['container', DOCUMENT_SERVER_NET],
      ['network', network],
    ] as const)
      await lifecycle.registerResourceAsync(kind, name, ownership);
    const root = dirname(lifecycle.overlayDirectory);
    const dockerGid = (await stat('/var/run/docker.sock')).gid;

    const configure = async (directory: string, rejection: Partial<ComposeConfiguration>) => {
      await mkdir(directory, { mode: 0o700 });
      return writeComposeConfiguration({
        repositoryRoot: lifecycle.repositoryRoot,
        directory,
        dataDir: join(directory, 'platform-data'),
        managedDir: join(directory, 'managed'),
        port: await unusedPort(),
        userImage: lifecycle.imageId,
        // Never built: an interpolation that unexpectedly passed still fails on the image.
        platformImage: `dsh-team-test-${runId}:absent-platform`,
        dockerGid,
        runId,
        project,
        network,
        overrides: [],
        ...rejection,
      });
    };

    // Each row: the rejected variable, and whether the env file has a JWT and a PLATFORM_IMAGE line.
    for (const [label, variable, rejection, lines] of [
      ['jwt-unset', JWT, { documentServerJwt: 'unset' }, [false, true]],
      ['jwt-empty', JWT, { documentServerJwt: 'empty' }, [true, true]],
      ['platform-image-unset', 'PLATFORM_IMAGE', { platformImage: null }, [true, false]],
    ] as const) {
      const directory = join(root, label);
      const { compose } = await configure(directory, rejection);
      const text = await readFile(join(directory, 'compose.env'), 'utf8');
      expect(
        [JWT, 'PLATFORM_IMAGE'].map((name) =>
          text.split('\n').some((line) => line.startsWith(`${name}=`)),
        ),
      ).toEqual(lines);

      // Exit 1 is declared because the absence checks below independently prove it; only then
      // does the bounded boundary project compose's message down to the variable name.
      const result = lifecycle.command(
        [...compose, 'up', '-d', '--no-build', '--pull', 'never'],
        30_000,
        1,
      );
      expect(result).toEqual({
        status: 1,
        stdout: '',
        stderr: `required variable ${variable} is missing a value`,
      });
      await expectNoContainers(lifecycle, project, network);
    }

    // Last, since compose creates the project network first (registered, removed by cleanup). Every
    // image sits under a refused loopback registry: a pull would fail as `unknown`, never as the
    // daemon's `No such image` on create, and no public registry is ever contacted.
    const registry = `127.0.0.1:9/dsh-team-test-${runId}`;
    const directory = join(root, 'image-absent');
    const fontsDir = join(directory, 'document-server-fonts');
    const { compose } = await configure(directory, {
      platformImage: `${registry}:absent-platform`,
      documentServer: { image: `${registry}:absent-documentserver`, fontsDir },
    });
    // Container creation would otherwise also fail on a missing bind source.
    for (const path of [fontsDir, join(directory, 'platform-data'), join(directory, 'managed')])
      await mkdir(path, { mode: 0o700 });
    // No `--pull`: only the delivered pull_policy decides. Exit 1 is declared, as for the rows
    // above, so custody settles this daemon-reaching submission; the absence checks prove it.
    const absent = lifecycle.command([...compose, 'up', '-d', '--no-build'], 30_000, 1);
    expect(absent).toEqual({
      status: 1,
      stdout: '',
      stderr: 'Web Docker operation failed\ncompose-failure: image-missing',
    });
    await expectNoContainers(lifecycle, project);
  });
});
