import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { DockerCommandResult } from './docker-command.ts';
import {
  ADMIN_COMMAND,
  admitOfflineHost,
  documentedArgv,
  INSTALL_COMMAND,
  readOfflinePackages,
  START_COMMAND,
} from './offline-deployment-fixture.ts';
import type { OfflineBoundary } from './offline-deployment-fixture.ts';
import {
  createServer,
  localVolume,
  projectServer,
  serverMounts,
} from './offline-volume-inspect-fixture.ts';

const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));
const SHA12 = 'abc123def456';
const SHA = `${SHA12}${'f'.repeat(28)}`;
const TAGS = {
  platform: `dsh-team-platform:${SHA12}`,
  user: `dsh-team-user:${SHA12}`,
  documentserver: 'onlyoffice/documentserver:9.4.0',
};
const digest = (fill: string) => `sha256:${fill.repeat(64)}`;
const ok = (stdout = ''): DockerCommandResult => ({ status: 0, stdout, stderr: '' });
const absent = (kind: string, name: string): DockerCommandResult => ({
  status: 1,
  stdout: '',
  stderr: `Error response from daemon: No such ${kind}: ${name}\n`,
});
const DF = (kib: number) =>
  `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/vda1 80000000 1 ${String(kib)} 50% /\n`;

interface Resource {
  kind: string;
  name: string;
  id: string;
  labels: Record<string, string>;
  running?: boolean;
  anonymous?: string[];
}

const roots: string[] = [];
const journalBefore = process.env.DSH_TEAM_CI_RESOURCE_JOURNAL;
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (journalBefore === undefined) delete process.env.DSH_TEAM_CI_RESOURCE_JOURNAL;
  else process.env.DSH_TEAM_CI_RESOURCE_JOURNAL = journalBefore;
});

/** A staging root with one package, a fake Docker daemon and a call-recording process boundary. */
function world(
  options: { uid?: number; composeVersion?: string; freeKib?: number; realScripts?: boolean } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-offline-fixture-'));
  roots.push(root);
  const pkg = join(root, 'packages', SHA12);
  mkdirSync(join(pkg, 'deploy'), { recursive: true });
  const rows = (['platform', 'user', 'documentserver'] as const).map(
    (role, index) =>
      `    {"role": "${role}", "archive": "images/${role}.tar", "tag": "${TAGS[role]}", ` +
      `"manifest": "${digest(String(index + 1))}", "config": "${digest(String(index + 4))}"}`,
  );
  writeFileSync(join(pkg, 'images.json'), `{\n  "images": [\n${rows.join(',\n')}\n  ]\n}\n`);
  writeFileSync(join(root, 'packages.json'), JSON.stringify({ new: pkg, old: null }));
  const journal = join(root, 'test-offline-resources.jsonl');
  process.env.DSH_TEAM_CI_RESOURCE_JOURNAL = journal;
  const calls: string[] = [];
  const resources = new Map<string, Resource>();
  const journalAt: Record<string, string[]> = {};
  const failing = new Set<string>();
  const lockState = { taken: 0, released: 0 };
  const add = (resource: Omit<Resource, 'id'>) =>
    resources.set(`${resource.kind}:${resource.name}`, {
      ...resource,
      id: String(resources.size + 1)
        .repeat(64)
        .slice(0, 64),
    });
  const find = (kind: string, reference: string) =>
    resources.get(`${kind}:${reference}`) ??
    [...resources.values()].find((entry) => entry.kind === kind && entry.id === reference);
  const readJournal = () =>
    existsSync(journal)
      ? readFileSync(journal, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const { target } = JSON.parse(line) as {
              target: { kind: string; name: string; ownership: Record<string, string> };
            };
            return `${target.kind} ${target.name} ${JSON.stringify(target.ownership)}`;
          })
      : [];
  const document = (entry: Resource) =>
    entry.kind === 'network'
      ? { Name: entry.name, Id: entry.id, Labels: entry.labels, Containers: {} }
      : {
          Name: `/${entry.name}`,
          Id: entry.id,
          Config: { Labels: entry.labels },
          State: entry.running
            ? { Running: true, Status: 'running' }
            : { Running: false, Status: 'exited', ExitCode: 0, OOMKilled: false },
        };
  let generation = 0;
  const inspect = (kind: string, args: readonly string[]): DockerCommandResult => {
    const reference = args.at(-1) ?? '';
    const entry = find(kind, reference);
    if (entry === undefined) return absent(kind, reference);
    const format = args[2] === '--format' ? (args[3] ?? '') : undefined;
    if (format?.startsWith('[{{json .Id}}')) return ok(JSON.stringify(projectServer(entry)));
    if (format === '{{json .}}')
      return ok(JSON.stringify(localVolume(entry.name, entry.labels, generation)));
    if (format === '{{json .Mounts}}')
      return ok(JSON.stringify((entry.anonymous ?? []).map((Name) => ({ Type: 'volume', Name }))));
    const label = /index \.(?:Config\.)?Labels "([^"]+)"/.exec(format ?? '')?.[1];
    if (label !== undefined) return ok(`${entry.labels[label] ?? '<no value>'}\n`);
    return ok(JSON.stringify([document(entry)]));
  };
  const remove = (kind: string, args: readonly string[]): DockerCommandResult => {
    if (failing.has(args.join(' '))) return { status: 1, stdout: '', stderr: 'daemon refused' };
    const entry = find(kind, args.at(-1) ?? '');
    if (entry === undefined) return absent(kind, args.at(-1) ?? '');
    resources.delete(`${kind}:${entry.name}`);
    for (const volume of entry.anonymous ?? []) resources.delete(`volume:${volume}`);
    return ok();
  };
  const settle = (verb: string): DockerCommandResult => {
    if (verb === 'ps') return ok();
    const platform = find('container', 'dsh-team-platform');
    if (platform) platform.running = false;
    return ok(verb === 'wait' ? '0\n' : '');
  };
  const tagLocal = () => {
    journalAt.tag = readJournal();
    add({ kind: 'image', name: 'dsh-team-platform:local', labels: { 'dsh-team.source-sha': SHA } });
    return ok();
  };
  const inventory = () =>
    ok(
      [...resources.values()]
        .filter((entry) => entry.kind === 'volume')
        .map((entry) => entry.name)
        .join('\n'),
    );
  const docker = (args: readonly string[]): DockerCommandResult => {
    calls.push(`docker ${args.join(' ')}`);
    const [first = '', second = ''] = args;
    if (first === 'compose' && second === 'version')
      return ok(`${options.composeVersion ?? '2.33.1'}\n`);
    if (first === 'info') return ok('/var/lib/docker\n');
    if (args.join(' ') === `image tag ${TAGS.platform} dsh-team-platform:local`) return tagLocal();
    if (args.join(' ') === 'volume ls -q') return inventory();

    if (first === 'inspect') return ok('healthy\n');
    if (first === 'logs') return ok(`${args.at(-1) ?? ''} log tail ${secrets.jwt} model-secret\n`);
    if (['kill', 'wait', 'ps'].includes(first)) return settle(first);
    if (second === 'inspect') return inspect(first, args);
    if (second === 'rm') return remove(first, args);
    return { status: 1, stdout: '', stderr: `unexpected docker ${args.join(' ')}` };
  };
  const secrets = { jwt: '' };
  const run: OfflineBoundary['run'] = (file, args, { cwd }) => {
    calls.push(`${file} ${args.join(' ')} @${cwd === pkg ? 'package' : basename(cwd)}`);
    if (file === 'tar')
      return ok(JSON.stringify({ config: { Labels: { 'dsh-team.source-sha': SHA } } }));
    if (file === 'df') return ok(DF(options.freeKib ?? 30_000_000));
    if (file === 'free') return ok('Mem: 7000 3000 4000\n');
    if (file === 'sh') {
      journalAt.install = readJournal();
      const dest = args[1] ?? '';
      mkdirSync(join(dest, 'deploy'));
      writeFileSync(
        join(dest, 'deploy/compose.yml'),
        readFileSync(join(REPOSITORY, 'deploy/compose.yml')),
      );
      const example = readFileSync(join(REPOSITORY, '.env.example'), 'utf8')
        .replace(/^PLATFORM_IMAGE=.*$/m, `PLATFORM_IMAGE=${TAGS.platform}`)
        .replace(/^PLATFORM_USER_IMAGE=.*$/m, `PLATFORM_USER_IMAGE=${TAGS.user}`);
      writeFileSync(join(dest, '.env'), example, { mode: 0o600 });
      for (const tag of [TAGS.platform, TAGS.user, TAGS.documentserver])
        add({ kind: 'image', name: tag, labels: { 'dsh-team.source-sha': SHA } });
      return ok('Loaded image: x\n');
    }
    if (file === 'docker' && args.at(-2) === 'up') {
      journalAt.up = readJournal();
      secrets.jwt =
        /^DOCUMENT_SERVER_JWT_SECRET=(.*)$/m.exec(readFileSync(join(cwd, '.env'), 'utf8'))?.[1] ??
        '';
      const labels = { 'com.docker.compose.project': basename(cwd) };
      add({ kind: 'network', name: `${basename(cwd)}_default`, labels });
      add({ kind: 'container', name: 'dsh-team-platform', labels, running: true });
      generation++;
      createServer(add, labels, !!journalAt.tag);
      add({ kind: 'container', name: 'dsh-team-documentserver-net', labels });
      return ok();
    }
    if (file === 'docker' && args.includes('ps')) return ok('dsh-team-platform running Up\n');
    return { status: 1, stdout: '', stderr: `unexpected ${file}` };
  };
  const terminals: unknown[][] = [];
  const boundary: Partial<OfflineBoundary> = {
    docker,
    run,
    ...(options.realScripts
      ? {}
      : {
          execute: (...args: Parameters<typeof run>) => Promise.resolve(run(...args)),
        }),
    environment: { DSH_TEAM_OFFLINE_PACKAGES: join(root, 'packages.json') },
    lock: () => {
      lockState.taken += 1;
      calls.push('lock');
      return Promise.resolve(() => {
        lockState.released += 1;
        calls.push('release');
        return Promise.resolve();
      });
    },
    uid: () => options.uid ?? 1000,
    socketGid: () => 988,
    port: () => Promise.resolve(18_080),
    health: () => Promise.resolve(),
    terminal: (...args) => {
      terminals.push(args);
    },
    pollMs: 1,
  };
  return {
    root,
    pkg,
    journal,
    calls,
    resources,
    journalAt,
    failing,
    lockState,
    boundary,
    add,
    terminals,
    readJournal,
  };
}

const mutating = (calls: readonly string[]) =>
  calls.filter(
    (call) => !/^docker (\w+ )?inspect|^docker (compose version|info)|^(tar|df) /.test(call),
  );

describe('admission', () => {
  it('distinguishes an explicit single package from an unavailable or repeated old one', () => {
    const { root, pkg, boundary } = world();
    const env = boundary.environment ?? {};
    const pair = (old: string) => {
      writeFileSync(join(root, 'packages.json'), JSON.stringify({ new: pkg, old }));
    };

    expect(readOfflinePackages(env).old).toBeNull();
    pair(join(root, 'missing'));
    expect(() => readOfflinePackages(env)).toThrow('old package is not a directory');
    pair(pkg);
    expect(() => readOfflinePackages(env)).toThrow('packages must be distinct');
    const old = join(root, 'old');
    mkdirSync(old);
    pair(old);
    expect(readOfflinePackages(env).old).toBe(old);
  });

  it.each([
    ['is not set', () => ({}), 'DSH_TEAM_OFFLINE_PACKAGES is not set'],
    [
      'names a relative path',
      () => ({ DSH_TEAM_OFFLINE_PACKAGES: 'packages.json' }),
      'DSH_TEAM_OFFLINE_PACKAGES must be an absolute path',
    ],
    [
      'names a missing file',
      (root: string) => ({ DSH_TEAM_OFFLINE_PACKAGES: join(root, 'absent.json') }),
      'DSH_TEAM_OFFLINE_PACKAGES names an unreadable file',
    ],
  ])(
    'refuses, naming the variable, when DSH_TEAM_OFFLINE_PACKAGES %s',
    async (_case, environment, message) => {
      const { root, boundary, calls, lockState } = world();

      await expect(
        admitOfflineHost({ ...boundary, environment: environment(root) }),
      ).rejects.toThrow(message);

      expect(calls).toEqual([]);
      expect(lockState.taken).toBe(0);
    },
  );

  it.each([
    ['is not JSON', 'not json', 'DSH_TEAM_OFFLINE_PACKAGES file is not JSON'],
    [
      'lacks the new package',
      '{"old": null}',
      'DSH_TEAM_OFFLINE_PACKAGES must name {"new": <directory>, "old": <directory or null>}',
    ],
    [
      'names a new package that is no directory',
      '{"new": "/nonexistent/dsh-team-x", "old": null}',
      'DSH_TEAM_OFFLINE_PACKAGES new package is not a directory',
    ],
  ])('refuses, naming the variable, when its file %s', async (_case, content, message) => {
    const { root, boundary, calls } = world();
    writeFileSync(join(root, 'packages.json'), content);

    await expect(admitOfflineHost(boundary)).rejects.toThrow(message);

    expect(calls).toEqual([]);
  });

  it.each<[string, Parameters<typeof world>[0], (w: ReturnType<typeof world>) => void, string]>([
    ['another uid', { uid: 1001 }, () => undefined, 'runs as uid 1000; this user is uid 1001'],
    [
      'an existing fixed container',
      {},
      (w) => w.add({ kind: 'container', name: 'dsh-team-documentserver', labels: {} }),
      'dsh-team-documentserver already exists or its absence is unproven',
    ],
    [
      'an old Compose',
      { composeVersion: '2.33.0' },
      () => undefined,
      'Docker Compose 2.33.0 is older than 2.33.1',
    ],
    [
      'a full data root',
      { freeKib: 10 * 1024 * 1024 },
      () => undefined,
      'Docker data root /var/lib/docker has 10.0 GiB free; the offline install needs 12 GiB',
    ],
  ])(
    'refuses %s before any write and releases the lock',
    async (_case, options, arrange, message) => {
      const w = world(options);
      arrange(w);

      await expect(admitOfflineHost(w.boundary)).rejects.toThrow(message);

      expect(mutating(w.calls).filter((call) => call !== 'lock' && call !== 'release')).toEqual([]);
      expect(w.lockState).toEqual(
        options?.uid === undefined ? { taken: 1, released: 1 } : { taken: 0, released: 0 },
      );
      expect(existsSync(w.journal)).toBe(false);
    },
  );
});

describe('an installation', () => {
  it('retires inherited anonymous volumes before reinstalling and captures the fresh generation', async () => {
    const w = world();
    const host = await admitOfflineHost(w.boundary);
    await host.registerPackageImages(w.pkg);
    const deployed = await host.install(w.pkg, 'stage2');
    const inherited = () => {
      const ds = w.resources.get('container:dsh-team-documentserver');
      if (!ds) throw new Error('missing server');
      ds.anonymous = [];
      ds.id = 'f'.repeat(64);
    };
    inherited();
    await host.reinstall(w.pkg);
    expect(serverMounts().every((m) => !w.resources.has('volume:' + m.Name))).toBe(true);
    await host.run('docker', ['up', '-d'], { cwd: deployed.directory, timeout: 1_000 });
    inherited();
    await host.cleanup();
    expect(w.calls.filter((line) => line.startsWith('docker volume rm '))).toHaveLength(6);
  });
  it('registers a local tag before creating it and boots stage 2 without an image variable', async () => {
    const w = world();
    const host = await admitOfflineHost(w.boundary);
    await host.registerPackageImages(w.pkg);

    const deployment = await host.install(w.pkg, 'stage2');

    expect(w.journalAt.tag).toContain(
      `image dsh-team-platform:local {"dsh-team.source-sha":"${SHA}"}`,
    );
    const compose = readFileSync(join(deployment.directory, 'deploy/compose.yml'), 'utf8');
    expect(compose.match(/image: dsh-team-platform:local/g)).toHaveLength(2);
    expect(compose).not.toContain('PLATFORM_IMAGE');
    const env = readFileSync(join(deployment.directory, '.env'), 'utf8');
    expect(env.includes('PLATFORM_IMAGE=')).toBe(false);
    expect(env.includes(`PLATFORM_USER_IMAGE=${TAGS.user}`)).toBe(true);
    expect(w.calls.findIndex((call) => call.startsWith('docker image tag '))).toBeLessThan(
      w.calls.findIndex((call) => call.endsWith(`up -d @${deployment.project}`)),
    );
    await host.cleanup();
    expect(w.resources.has('image:dsh-team-platform:local')).toBe(false);
  });

  it('neither claims nor removes an existing local tag', async () => {
    const w = world();
    const host = await admitOfflineHost(w.boundary);
    await host.registerPackageImages(w.pkg);
    w.add({ kind: 'image', name: 'dsh-team-platform:local', labels: {} });

    await expect(host.install(w.pkg, 'stage2')).rejects.toThrow('already exists');

    await host.cleanup();
    expect(w.resources.has('image:dsh-team-platform:local')).toBe(true);
    expect(w.calls.some((call) => call.startsWith('docker image tag '))).toBe(false);
    expect(w.calls.some((call) => call.startsWith('sh deploy/install.sh'))).toBe(false);
  });

  it('detects an anonymous volume lost by a prior recreation while still holding the lock', async () => {
    const w = world();
    const host = await admitOfflineHost(w.boundary);
    await host.registerPackageImages(w.pkg);
    await host.install(w.pkg, 'stage2');
    w.add({ kind: 'volume', name: 'orphan', labels: {} });

    await expect(host.cleanup()).rejects.toThrow('volume inventory changed');

    expect(w.calls.lastIndexOf('docker volume ls -q')).toBeLessThan(w.calls.indexOf('release'));
    expect(w.resources.has('volume:orphan')).toBe(true);
  });

  async function installed() {
    const w = world();
    const host = await admitOfflineHost(w.boundary);
    const images = await host.registerPackageImages(w.pkg);
    const deployment = await host.install(w.pkg);
    return { ...w, host, images, deployment };
  }

  it('retires the original deployment before installing into the empty original path', async () => {
    const { host, pkg, deployment, add, calls, resources, lockState } = await installed();
    const labels = { 'dsh-team.user': 'employee' };
    await host.registerResourceAsync('volume', 'dsh-team-work-employee', labels);
    add({ kind: 'volume', name: 'dsh-team-work-employee', labels });
    writeFileSync(join(deployment.dataDir, 'platform.db'), 'previous');
    calls.splice(0);

    await host.reinstall(pkg);

    const install = calls.indexOf(`sh deploy/install.sh ${deployment.directory} @package`);
    for (const removal of [
      'docker volume rm dsh-team-work-employee',
      `docker image rm ${TAGS.user}`,
      `docker image rm ${TAGS.platform}`,
    ]) {
      expect(calls.indexOf(removal)).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf(removal)).toBeLessThan(install);
    }
    expect(calls).not.toContain(`docker image rm ${TAGS.documentserver}`);
    expect(resources.has('volume:dsh-team-work-employee')).toBe(false);
    expect(resources.has('volume:ds-anon')).toBe(false);
    expect(resources.has('container:dsh-team-platform')).toBe(false);
    expect(existsSync(deployment.dataDir)).toBe(false);
    expect(existsSync(deployment.managedDir)).toBe(false);
    expect(existsSync(join(deployment.directory, '.env'))).toBe(true);
    expect(lockState.released).toBe(0);
    await host.cleanup();
    expect(lockState.released).toBe(1);
    expect(existsSync(deployment.directory)).toBe(false);
  });

  it('never reinstalls when retirement failed and still releases the lock on final cleanup', async () => {
    const { host, pkg, deployment, calls, failing, lockState } = await installed();
    const block = 'container rm --force --volumes dsh-team-platform';
    failing.add(block);
    calls.splice(0);

    await expect(host.reinstall(pkg)).rejects.toThrow('failed');

    expect(calls.some((line) => line.startsWith('sh deploy/install.sh'))).toBe(false);
    expect(existsSync(deployment.directory)).toBe(true);
    failing.delete(block);
    await host.cleanup();
    expect(lockState.released).toBe(1);
  });

  it('refuses to retire resources for an unregistered package', async () => {
    const { host, calls, deployment } = await installed();
    calls.splice(0);

    await expect(host.reinstall('/another')).rejects.toThrow('register the package');

    expect(calls).toEqual([]);
    expect(existsSync(deployment.directory)).toBe(true);
    await host.cleanup();
  });

  it('registers both package images and the compose resources before the commands that create them', async () => {
    const { journalAt, deployment } = await installed();

    const project = deployment.project;
    const compose = JSON.stringify({ 'com.docker.compose.project': project });
    const expected = [
      `image ${TAGS.platform} {"dsh-team.source-sha":"${SHA}"}`,
      `image ${TAGS.user} {"dsh-team.source-sha":"${SHA}"}`,
      `container dsh-team-platform ${compose}`,
      `container dsh-team-documentserver ${compose}`,
      `container dsh-team-documentserver-net ${compose}`,
      `network ${project}_default ${compose}`,
    ];
    expect(project).toMatch(/^dsh-team-offline-[0-9a-f]{8}$/);
    expect(journalAt.install).toEqual(expected);
    expect(journalAt.up).toEqual(expected);
  });

  it('writes the mandatory .env values, 0600, leaving every other line unchanged', async () => {
    const { deployment, root } = await installed();

    const written = readFileSync(join(deployment.directory, '.env'), 'utf8').split('\n');
    const source = readFileSync(join(REPOSITORY, '.env.example'), 'utf8')
      .replace(/^PLATFORM_IMAGE=.*$/m, `PLATFORM_IMAGE=${TAGS.platform}`)
      .replace(/^PLATFORM_USER_IMAGE=.*$/m, `PLATFORM_USER_IMAGE=${TAGS.user}`)
      .split('\n');
    const directory = join(root, 'deployments', deployment.project);
    const values: Record<string, string> = {
      PLATFORM_HOST: '0.0.0.0',
      PLATFORM_PORT: '18080',
      PLATFORM_PUBLIC_URL: 'http://127.0.0.1:18080',
      PLATFORM_DATA_DIR: join(directory, 'data'),
      PLATFORM_MANAGED_CONFIG_DIR: join(directory, 'managed'),
      DEPLOY_DOCKER_GID: '988',
      PLATFORM_SECCOMP_PROFILE: '/app/images/seccomp/dsh-user.json',
    };
    expect(statSync(join(directory, '.env')).mode & 0o777).toBe(0o600);
    expect(written).toHaveLength(source.length);
    for (const [index, line] of source.entries()) {
      const key = line.split('=', 1)[0] ?? '';
      if (key === 'DOCUMENT_SERVER_JWT_SECRET')
        expect(written[index]).toMatch(/^DOCUMENT_SERVER_JWT_SECRET=[0-9a-f]{64}$/);
      else expect(written[index]).toBe(key in values ? `${key}=${String(values[key])}` : line);
    }
    expect(deployment).toMatchObject({
      base: 'http://127.0.0.1:18080',
      directory,
      network: `${deployment.project}_default`,
    });
    expect(statSync(join(directory, 'data')).mode & 0o777).toBe(0o700);
  });

  it('runs the documented commands verbatim in the documented directories', async () => {
    const { host, deployment, pkg, terminals, calls } = await installed();

    host.createAdministrator(deployment, 'admin@offline.example.test', 'typed-twice');

    const compose = [
      'docker',
      'compose',
      '--project-directory',
      '.',
      '--env-file',
      '.env',
      '-f',
      'deploy/compose.yml',
    ];
    expect(host.executed).toEqual([
      {
        template: INSTALL_COMMAND,
        argv: ['sh', 'deploy/install.sh', deployment.directory],
        cwd: pkg,
      },
      { template: START_COMMAND, argv: [...compose, 'up', '-d'], cwd: deployment.directory },
      {
        template: ADMIN_COMMAND,
        argv: [
          ...compose,
          'exec',
          'platform',
          'node',
          'platform/dist/cli.js',
          'admin',
          'create',
          'admin@offline.example.test',
        ],
        cwd: deployment.directory,
      },
    ]);
    expect(calls).toContain(`sh deploy/install.sh ${deployment.directory} @package`);
    expect(calls).toContain(`docker ${compose.slice(1).join(' ')} up -d @${deployment.project}`);
    expect(terminals).toEqual([
      [
        { directory: deployment.directory, dataDir: deployment.dataDir },
        [...compose, 'exec', 'platform', 'node', 'platform/dist/cli.js'],
        'admin@offline.example.test',
        'typed-twice',
        {
          DOCKER_CONFIG: expect.any(String) as unknown,
          PLATFORM_DATA_DIR: deployment.dataDir,
          PLATFORM_PUBLIC_URL: deployment.base,
        },
      ],
    ]);
  });

  it('refuses to install a package whose images it never registered', async () => {
    const w = world();
    const host = await admitOfflineHost(w.boundary);

    await expect(host.install(w.pkg)).rejects.toThrow(
      'register the package images before installing it',
    );

    expect(mutating(w.calls)).toEqual(['lock']);
    await host.cleanup();
  });

  it('writes diagnostics without the JWT or the given secrets', async () => {
    const { host } = await installed();

    const text = host.diagnostics(['model-secret']);

    expect(text).toContain('compose ps');
    expect(text).toContain('dsh-team-platform log tail [redacted] [redacted]');
    expect(text).toContain('free -m');
    expect(text).toContain('df -Pk');
    expect(text).not.toContain('model-secret');
  });

  it('cleans up in order: drain, containers, networks, volumes, package images, anonymous volumes, directory, lock', async () => {
    const { host, deployment, calls, add, resources } = await installed();
    await host.registerResourceAsync('container', 'dsh-team-u-employee', {
      'dsh-team.user': 'employee',
    });
    await host.registerResourceAsync('network', 'dsh-team-net-employee', {
      'dsh-team.user': 'employee',
    });
    await host.registerResourceAsync('volume', 'dsh-team-home-employee', {
      'dsh-team.user': 'employee',
    });
    add({
      kind: 'container',
      name: 'dsh-team-u-employee',
      labels: { 'dsh-team.user': 'employee' },
    });
    add({
      kind: 'network',
      name: 'dsh-team-net-employee',
      labels: { 'dsh-team.user': 'employee' },
    });
    add({
      kind: 'volume',
      name: 'dsh-team-home-employee',
      labels: { 'dsh-team.user': 'employee' },
    });
    const platformId = resources.get('container:dsh-team-platform')?.id ?? '';
    const network = (name: string) => resources.get(`network:${name}`)?.id ?? '';
    const ids = {
      employee: network('dsh-team-net-employee'),
      project: network(deployment.network),
    };
    calls.splice(0);

    await host.cleanup();

    expect(mutating(calls)).toEqual([
      `docker kill --signal SIGTERM ${platformId}`,
      `docker wait ${platformId}`,
      'docker container rm --force --volumes dsh-team-u-employee',
      'docker container rm --force --volumes dsh-team-documentserver-net',
      'docker container rm --force --volumes dsh-team-documentserver',
      'docker container rm --force --volumes dsh-team-platform',
      `docker network rm ${ids.employee}`,
      `docker network rm ${ids.project}`,
      'docker volume rm dsh-team-home-employee',
      `docker image rm ${TAGS.user}`,
      `docker image rm ${TAGS.platform}`,
      'release',
    ]);
    expect(calls.indexOf('docker volume inspect ds-anon')).toBeGreaterThan(
      calls.indexOf(`docker image rm ${TAGS.platform}`),
    );
    expect(calls.indexOf('docker volume inspect ds-anon')).toBeLessThan(calls.indexOf('release'));
    expect(existsSync(deployment.directory)).toBe(false);
    expect([...resources.keys()]).toEqual([`image:${TAGS.documentserver}`]);
  });

  it('fails the caller when a cleanup step fails, after every other step still ran', async () => {
    const { host, deployment, failing, lockState } = await installed();
    failing.add(`image rm ${TAGS.platform}`);

    await expect(host.cleanup()).rejects.toThrow(`docker image rm ${TAGS.platform} failed`);

    expect(existsSync(deployment.directory)).toBe(false);
    expect(lockState).toEqual({ taken: 1, released: 1 });
  });
});

describe('the documented commands', () => {
  it('are each held verbatim by the delivered install document', () => {
    const document = readFileSync(join(REPOSITORY, 'docs/INSTALL.md'), 'utf8');

    for (const template of [INSTALL_COMMAND, START_COMMAND, ADMIN_COMMAND])
      expect(document.split('\n')).toContain(template);
  });

  it('substitute only their placeholders and refuse an unresolved one', () => {
    expect(documentedArgv(INSTALL_COMMAND, { '<部署目录>': '/srv/dsh-team' })).toEqual([
      'sh',
      'deploy/install.sh',
      '/srv/dsh-team',
    ]);
    expect(() => documentedArgv(ADMIN_COMMAND)).toThrow('unresolved placeholder <email>');
  });
});

describe('offline script lifetime', () => {
  it.each(['install', 'start', 'reinstall'])(
    'aborts %s on a settled command failure without exposing its output',
    async (stage) => {
      const w = world();
      const phases = ['install', 'start', 'reinstall'];
      const executed: string[] = [];
      const host = await admitOfflineHost({
        ...w.boundary,
        execute: (file, args, options) => {
          const current = phases[executed.length];
          executed.push(file);
          if (current === stage)
            return Promise.resolve({ status: 1, stdout: 'private', stderr: 'private' });
          return Promise.resolve(w.boundary.run?.(file, args, options) ?? ok());
        },
      });
      await host.registerPackageImages(w.pkg);

      const exercise = async () => {
        await host.install(w.pkg);
        await host.reinstall(w.pkg);
      };

      const command = stage === 'start' ? 'start' : 'install';
      await expect(exercise()).rejects.toThrow(new Error(`offline ${command} failed (exit 1)`));
      expect(executed).toEqual(['sh', 'docker', 'sh'].slice(0, phases.indexOf(stage) + 1));
      await host.cleanup();
      expect(w.lockState.released).toBe(1);
    },
  );

  it('waits for settlement before removing the deployment and releasing its lock', async () => {
    const w = world();
    const done = Promise.withResolvers<DockerCommandResult>();
    const host = await admitOfflineHost({
      ...w.boundary,
      execute: (file, args, options) =>
        file === 'maintenance'
          ? done.promise
          : Promise.resolve(w.boundary.run?.(file, args, options) ?? ok()),
    });
    await host.registerPackageImages(w.pkg);
    const deployment = await host.install(w.pkg);
    const run = host.run('maintenance', [], { cwd: w.root, timeout: 1_000 });

    const cleanup = host.cleanup(() => {
      w.calls.push('scratch');
    });
    await delay(50);
    const before = { exists: existsSync(deployment.directory), released: w.lockState.released };
    done.resolve(ok());
    await Promise.all([run, cleanup]);

    expect(before).toEqual({ exists: true, released: 0 });
    expect(w.lockState.released).toBe(1);
    expect(w.calls.slice(-2)).toEqual(['scratch', 'release']);
    expect(existsSync(deployment.directory)).toBe(false);
    await expect(host.run('after-release', [], { cwd: w.root, timeout: 500 })).rejects.toThrow(
      'offline commands closed',
    );
  });

  it('blocks further work and retains the lock, deployment and journal on unknown settlement', async () => {
    const w = world();
    const host = await admitOfflineHost({
      ...w.boundary,
      execute: (file, args, options) =>
        file === 'maintenance'
          ? Promise.reject(new Error('private'))
          : Promise.resolve(w.boundary.run?.(file, args, options) ?? ok()),
    });
    await host.registerPackageImages(w.pkg);
    const deployment = await host.install(w.pkg);
    const opts = { cwd: w.root, timeout: 1_000 };

    try {
      await expect(host.run('maintenance', [], opts)).rejects.toThrow('group unsettled');
      await expect(host.run('next', [], opts)).rejects.toThrow('group unsettled');
      await expect(host.reinstall(w.pkg)).rejects.toThrow('group unsettled');
      await expect(
        host.cleanup(() => {
          w.calls.push('scratch');
        }),
      ).rejects.toThrow('group unsettled');

      expect(existsSync(deployment.directory)).toBe(true);
      expect(existsSync(w.journal)).toBe(true);
      expect(w.calls).not.toContain('scratch');
      expect(w.lockState.released).toBe(0);
    } finally {
      // This boundary used a fake lock and no operating-system child.
      rmSync(host.environment.DOCKER_CONFIG ?? '', { recursive: true, force: true });
    }
  });

  it.each(['timeout', 'leftover'])(
    'reaps a nested writer on %s before releasing the lock',
    async (kind) => {
      const w = world({ realScripts: true });
      const host = await admitOfflineHost(w.boundary);
      const finish = kind === 'timeout' ? 'wait' : 'while [ ! -s ready ]; do sleep 0.01; done';
      const script = `sh -c 'sh -c "echo ready >ready; sleep 1; echo late >late" & wait' </dev/null >/dev/null 2>&1 & ${finish}`;
      const options = { cwd: w.root, timeout: kind === 'timeout' ? 400 : 4_000 };

      const answer = await host.run('/bin/sh', ['-c', script], options);
      await host.cleanup();
      await delay(1_100);

      expect(existsSync(join(w.root, 'ready'))).toBe(true);
      expect(existsSync(join(w.root, 'late'))).toBe(false);
      expect(answer.error?.message).toMatch(/timeout|descendant/);
      expect(w.lockState.released).toBe(1);
    },
    15_000,
  );

  it('keeps normal and refused statuses and excludes caller variables', async () => {
    const w = world({ realScripts: true });
    const host = await admitOfflineHost(w.boundary);
    const run = (body: string) =>
      host.run('/bin/sh', ['-c', body], { cwd: w.root, timeout: 5_000 });

    const ok = await run('test -n "$DOCKER_CONFIG" && test -z "${HOME-}" && printf done');
    const refused = await run('echo refused >&2; exit 1');
    await host.cleanup();

    expect(ok).toMatchObject({ status: 0, stdout: 'done', stderr: '' });
    expect(refused).toMatchObject({ status: 1, stderr: 'refused\n' });
    expect(w.lockState.released).toBe(1);
  }, 15_000);

  it('bounds output and never echoes overflow or spawn diagnostics', async () => {
    const w = world({ realScripts: true });
    const host = await admitOfflineHost(w.boundary);
    const options = { cwd: w.root, timeout: 5_000 };
    const args = ['-c', 'printf private >&2; head -c 17000000 /dev/zero'];

    const overflow = await host.run('/bin/sh', args, options);
    const spawn = await host.run('/missing-private-file', [], options);
    await host.cleanup();

    expect(overflow).toMatchObject({ status: null, stdout: '', stderr: '' });
    expect(overflow.error?.message).toMatch(/output limit/);
    expect(spawn.error?.message).toBe('offline process launch failed');
    expect(w.lockState.released).toBe(1);
  }, 15_000);
});
