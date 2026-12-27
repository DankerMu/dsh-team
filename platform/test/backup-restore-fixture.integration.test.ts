import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import {
  platformAccounts,
  reconnectPlatform,
  requireOwnEmployees,
  runScript,
} from './backup-restore-fixture.ts';
import type { ScriptTarget } from './backup-restore-fixture.ts';

// The host guard and the gate of backup-restore-fixture.ts with a fake Docker runner and a fake
// deploy/backup.sh: no Docker daemon is involved (the wrapper never reaches the real CLI here).

const A = 'a1b2c3d4e5f6';
const B = 'b6f5e4d3c2a1';
const CONTAINERS =
  'ps --all --filter label=dsh-team.user --format {{.Names}}\t{{.Label "dsh-team.user"}}';
const VOLUMES = 'volume ls --format {{.Name}}';
const NETWORKS = 'network ls --format {{.Name}}';
const directories: string[] = [];
const servers: ReturnType<typeof createServer>[] = [];
afterAll(async () => {
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
  for (const server of servers) server.close();
});

const COOKIE = 'platform_session=administrator';
/** The platform's administrator user list over real HTTP, paged as the route pages it; only the
 * administrator's cookie gets an answer. Records each requested query. */
async function platform(accounts: { id: string; status: 'active' | 'disabled' }[]) {
  const queries: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://platform');
    queries.push(url.search);
    if (url.pathname !== '/_platform/api/admin/users' || request.headers.cookie !== COOKIE) {
      response.writeHead(401).end();
      return;
    }
    const page = Number(url.searchParams.get('page') ?? '1');
    const pageSize = Number(url.searchParams.get('pageSize') ?? '50');
    const items = accounts.slice((page - 1) * pageSize, page * pageSize).map(({ id, status }) => ({
      id,
      email: `${id}@x.test`,
      role: 'employee',
      status,
      createdAt: 1,
    }));
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ items, page, pageSize, total: accounts.length }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { administrator: { base: `http://127.0.0.1:${String(port)}`, cookie: COOKIE }, queries };
}

const K = 'c3c3c3c3c3c3';
it('lists every account of the platform across pages, disabled ones included', async () => {
  const many = Array.from({ length: 230 }, (_, i) => ({
    id: i.toString(16).padStart(12, '0'),
    status: i % 7 === 0 ? ('disabled' as const) : ('active' as const),
  }));
  const { administrator, queries } = await platform(many);

  expect(await platformAccounts(administrator)).toEqual(many.map(({ id }) => id));
  expect(queries).toEqual([1, 2, 3].map((page) => `?page=${String(page)}&pageSize=100`));
}, 30_000);

// R1: the stack lane registers a third employee (knowledge@…), starts and disables it; its stopped
// container and both volumes stay. The guard allows it as this run's, never a foreign one.
it('lets a disabled third employee of this run through and still refuses a foreign volume', async () => {
  const { administrator } = await platform([
    { id: A, status: 'active' },
    { id: K, status: 'disabled' },
    { id: B, status: 'active' },
  ]);
  const containers = [...OWN.containers, `dsh-team-u-${K}\t${K}`];
  const volumes = [...OWN.volumes, `dsh-team-home-${K}`, `dsh-team-work-${K}`];

  await requireOwnEmployees(host(containers, volumes).read, await platformAccounts(administrator));
  await expect(
    requireOwnEmployees(
      host(containers, [...volumes, 'dsh-team-home-c0c0c0c0c0c0']).read,
      await platformAccounts(administrator),
    ),
  ).rejects.toThrow('volume dsh-team-home-c0c0c0c0c0c0 does not belong to this run');
}, 30_000);

/** A read-only runner answering the resource listings; records every call. */
function host(containers: string[], volumes: string[], networks = ['bridge', `dsh-team-net-${A}`]) {
  const calls: string[] = [];
  const read = (args: string[]) => {
    const call = args.join(' ');
    calls.push(call);
    if (call === CONTAINERS) return Promise.resolve(containers.map((line) => `${line}\n`).join(''));
    if (call === VOLUMES) return Promise.resolve(volumes.map((line) => `${line}\n`).join(''));
    if (call === NETWORKS) return Promise.resolve(networks.map((line) => `${line}\n`).join(''));
    return Promise.reject(new Error(`unexpected docker ${call}`));
  };
  return { calls, read };
}

const OWN = {
  containers: [`dsh-team-u-${A}\t${A}`, `dsh-team-u-${B}\t${B}`],
  volumes: [`dsh-team-home-${A}`, `dsh-team-work-${A}`, `dsh-team-work-${B}`, 'unrelated'],
};

it('accepts a host whose employee containers and volumes are all this run’s, by listings only', async () => {
  const { calls, read } = host(OWN.containers, OWN.volumes);

  await requireOwnEmployees(read, [A, B]);

  expect(calls).toEqual([CONTAINERS, VOLUMES, NETWORKS]);
}, 30_000);

it.each([
  [
    'a foreign employee container',
    [...OWN.containers, 'dsh-team-u-c0c0c0c0c0c0\tc0c0c0c0c0c0'],
    OWN.volumes,
    'container dsh-team-u-c0c0c0c0c0c0 belongs to employee "c0c0c0c0c0c0", not to this run',
  ],
  [
    'a labelled container with an empty label',
    [...OWN.containers, 'dsh-team-restore-1\t'],
    OWN.volumes,
    'container dsh-team-restore-1 belongs to employee "", not to this run',
  ],
  [
    'a foreign home volume',
    OWN.containers,
    [...OWN.volumes, 'dsh-team-home-c0c0c0c0c0c0'],
    'volume dsh-team-home-c0c0c0c0c0c0 does not belong to this run',
  ],
  [
    'a foreign work volume',
    OWN.containers,
    ['dsh-team-work-x', ...OWN.volumes],
    'volume dsh-team-work-x does not belong to this run',
  ],
])(
  'refuses %s, naming it',
  async (_case, containers, volumes, reason) => {
    const { read } = host(containers, volumes);

    await expect(requireOwnEmployees(read, [A, B])).rejects.toThrow(
      `Refusing to run a backup script: ${reason}`,
    );
  },
  30_000,
);

/** A deployment directory whose deploy/backup.sh writes its PID, then makes a starting call. */
async function fakeDeployment(
  then = 'docker compose up -d\nexec sleep 300\n',
): Promise<{ target: ScriptTarget; pid: string; ran: string }> {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-team-backup-gate-'));
  directories.push(scratch);
  const cwd = join(scratch, 'deployment');
  await mkdir(join(cwd, 'deploy'), { recursive: true });
  const [pid, ran] = [join(scratch, 'pid'), join(scratch, 'ran')];
  await writeFile(
    join(cwd, 'deploy/backup.sh'),
    `printf %s "$$" > '${pid}'\n: > '${ran}'\n${then}`,
  );
  const { read } = host(OWN.containers, OWN.volumes);
  const target = {
    cwd,
    compose: ['--file', join(cwd, 'deploy/compose.yml'), '--project-name', 'p'],
    dockerConfig: scratch,
    scratch,
    // Never reached by these cases' failures; the success case names a live origin.
    origin: 'http://127.0.0.1:9',
    users: () => Promise.resolve([A, B]),
    read,
  };
  return { target, pid, ran };
}

it('runs no script when the host holds a foreign employee resource', async () => {
  const { target, ran } = await fakeDeployment();
  const foreign = host(OWN.containers, [...OWN.volumes, 'dsh-team-work-c0c0c0c0c0c0']);

  await expect(
    runScript({ ...target, read: foreign.read }, 'backup', ['b1'], () => Promise.resolve()),
  ).rejects.toThrow('volume dsh-team-work-c0c0c0c0c0c0 does not belong to this run');

  expect(existsSync(ran)).toBe(false);
}, 30_000);

it('runs no script when only a foreign employee network remains', async () => {
  const { target, ran } = await fakeDeployment('exit 1\n');
  const { origin } = await flaky(0, 200);
  const foreign = host(OWN.containers, OWN.volumes, [`dsh-team-net-${K}`]);

  await expect(
    runScript({ ...target, origin, read: foreign.read }, 'backup', ['b1'], () => Promise.resolve()),
  ).rejects.toThrow(`network dsh-team-net-${K} does not belong to this run`);

  expect(existsSync(ran)).toBe(false);
}, 30_000);

it('runs the script with the accounts the platform lists, a disabled third one included', async () => {
  const { target, ran } = await fakeDeployment('exit 0\n');
  const { administrator } = await platform([
    { id: A, status: 'active' },
    { id: K, status: 'disabled' },
    { id: B, status: 'active' },
  ]);
  const { read } = host(
    [...OWN.containers, `dsh-team-u-${K}\t${K}`],
    [...OWN.volumes, `dsh-team-home-${K}`, `dsh-team-work-${K}`],
  );
  const users = () => platformAccounts(administrator);

  const origin = administrator.base;
  const result = await runScript({ ...target, origin, read, users }, 'backup', ['b1'], () =>
    Promise.resolve(),
  );

  expect(result.status).toBe(0);
  expect(existsSync(ran)).toBe(true);
}, 30_000);

it('ends the script at once when the gate handler fails', async () => {
  const { target, pid } = await fakeDeployment();
  const started = performance.now();

  await expect(
    runScript(target, 'backup', ['b1'], () => Promise.reject(new Error('gate refused'))),
  ).rejects.toThrow('gate refused');
  const scriptPid = Number(await readFile(pid, 'utf8'));

  // Without the kill the script would still run: its starting call waits 120s at the gate.
  expect(performance.now() - started).toBeLessThan(20_000);
  const alive = (() => {
    try {
      process.kill(scriptPid, 0);
      return true;
    } catch {
      return false;
    }
  })();
  expect(alive).toBe(false);
}, 30_000);

/** Simulate a dead connection or a forwarder that stalls before the platform comes back. */
async function flaky(resets: number | 'stall once', status: number) {
  const seen = { requests: 0 };
  const server = createServer((request, response) => {
    seen.requests += 1;
    if (resets === 'stall once' && seen.requests === 1) return;
    if (typeof resets === 'number' && seen.requests <= resets) {
      request.socket.destroy();
      return;
    }
    if (status === 302 && request.url === '/healthz') {
      response.writeHead(302, { location: '/another-path' }).end();
      return;
    }
    if (request.url !== '/healthz') {
      response.writeHead(200).end();
      return;
    }
    response.writeHead(status, { 'content-type': 'application/json' }).end('{}');
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${String(port)}`, seen };
}
/** A clock the probe's waits advance, so the bound is reached without sleeping. */
function clock() {
  const state = { at: 0, waits: 0 };
  return {
    state,
    now: () => state.at,
    wait: (ms: number) => {
      state.at += ms;
      state.waits += 1;
      return Promise.resolve();
    },
  };
}

it('reconnects after reset requests and returns on the first HTTP answer', async () => {
  const { origin, seen } = await flaky(2, 200);
  const { state, now, wait } = clock();

  await reconnectPlatform(origin, 'backup (exit 0)', { now, wait });

  expect({ requests: seen.requests, waits: state.waits }).toEqual({ requests: 3, waits: 2 });
}, 30_000);

it('returns on an HTTP 500 without retrying', async () => {
  const { origin, seen } = await flaky(0, 500);

  await reconnectPlatform(origin, 'restore (exit 1)', clock());

  expect(seen.requests).toBe(1);
}, 30_000);

it('ends the probe at a redirect without following it', async () => {
  const { origin, seen } = await flaky(0, 302);

  await reconnectPlatform(origin, 'backup (exit 0)', clock());

  expect(seen.requests).toBe(1);
}, 30_000);

it('does not treat an invalid origin as a connection failure', async () => {
  const time = clock();

  await expect(reconnectPlatform('invalid', 'backup (exit 0)', time)).rejects.toThrow(TypeError);

  expect(time.state.waits).toBe(0);
}, 30_000);

it('retries a timed-out probe without losing the failed script result on HTTP 500', async () => {
  const { target } = await fakeDeployment('echo stopped >&2\nexit 7\n');
  const { origin, seen } = await flaky('stall once', 500);

  const result = await runScript({ ...target, origin }, 'backup', ['b1'], () => Promise.resolve());

  expect(result).toEqual({ status: 7, stderr: 'stopped\n', stdout: '' });
  expect(seen.requests).toBe(2);
}, 30_000);

it('throws, naming the script, once a platform that never answers outlasts the bound', async () => {
  const { origin, seen } = await flaky(Number.POSITIVE_INFINITY, 200);
  const { state, now, wait } = clock();

  await expect(
    reconnectPlatform(origin, 'restore (exit 0)', { boundMs: 30_000, intervalMs: 500, now, wait }),
  ).rejects.toThrow('platform unreachable after restore (exit 0)');

  // 60 waits of 500ms reach the 30s bound; the request after the last wait is the 61st.
  expect({ requests: seen.requests, waits: state.waits, at: state.at }).toEqual({
    requests: 61,
    waits: 60,
    at: 30_000,
  });
}, 30_000);

it.each([
  [
    'restore',
    'content digest mismatch after unpacking platform-data.tar',
    'directory/content-mismatch/platform-data',
  ],
  ['restore', 'cannot unpack managed-config.tar', 'directory/unpack/managed-config'],
  ['restore', 'cannot digest documentserver-1.tar', 'document-server/digest'],
  [
    'restore',
    'content digest mismatch after unpacking volume-dsh-team-work-a1b2c3d4e5f6.tar',
    'employee/content-mismatch',
  ],
  ['restore', 'cannot start the services', 'startup/compose'],
  ['restore', 'cannot create /private/marker', 'directory/create'],
  ['restore', 'unknown /private/marker', 'directory/unknown'],
  ['backup', 'cannot stop the employee containers', 'shutdown/employee'],
  ['backup', 'cannot archive platform-data.tar', 'directory/archive/platform-data'],
  ['backup', 'opaque private marker', 'unknown'],
] as const)(
  'reports the %s failure and reconnect failure without relaying %s',
  async (script, reason, diagnostic) => {
    const { target } = await fakeDeployment();
    const footer =
      script === 'restore'
        ? 'restore: stopped at restoring /private/marker; the restore is unfinished, fix the cause and run the same command again'
        : '';
    await writeFile(
      join(target.cwd, 'deploy', script + '.sh'),
      `echo 'private marker' >&2\necho '${script}: ${reason}' >&2\necho '${footer}' >&2\nexit 7\n`,
    );
    const outcome = runScript(
      { ...target, origin: 'invalid-private-origin' },
      script,
      ['sample'],
      () => Promise.resolve(),
    );

    await expect(outcome).rejects.toThrow(
      new Error(`${script} (exit 7) ${diagnostic}, platform reconnect failed`),
    );
  },
  30_000,
);

it.each(['backup', 'restore'] as const)(
  'still fails after %s succeeds if the platform never reconnects',
  async (script) => {
    const { target } = await fakeDeployment();
    await writeFile(join(target.cwd, 'deploy', script + '.sh'), 'echo private >&2\nexit 0\n');
    await expect(
      runScript({ ...target, origin: 'invalid-private-origin' }, script, ['sample'], () =>
        Promise.resolve(),
      ),
    ).rejects.toThrow(new Error(script + ' (exit 0), platform reconnect failed'));
  },
  30000,
);

it('settles the observer even when the failed script also loses the platform connection', async () => {
  const { target } = await fakeDeployment('echo "backup: cannot stop the platform" >&2\nexit 2\n');
  let observed = 0;
  const settleRestart = () => {
    observed++;
    return Promise.reject(new Error('private detail'));
  };
  const outcome = runScript(
    { ...target, origin: 'invalid-private-origin', settleRestart },
    'backup',
    ['sample'],
    () => Promise.resolve(),
  );
  await expect(outcome).rejects.toThrow(
    new Error(
      'backup (exit 2) shutdown/compose, platform reconnect failed, deployment observer failed',
    ),
  );
  expect(observed).toBe(1);
}, 30000);

it('preserves the exact expected busy refusal with a successful reconnect and observer', async () => {
  const refusal = 'backup: 忙碌或状态未知，什么都没有停止；确认没有员工在工作后加 --force 重跑';
  const { target } = await fakeDeployment(`echo '${refusal}' >&2\nexit 1\n`);
  const { origin, seen } = await flaky(0, 200);
  let observed = -1;
  const settleRestart = () => {
    observed = seen.requests;
    return Promise.resolve();
  };
  const result = await runScript({ ...target, origin, settleRestart }, 'backup', ['sample'], () =>
    Promise.resolve(),
  );
  expect(observed).toBe(1);
  expect(result).toEqual({ status: 1, stdout: '', stderr: refusal + '\n' });
}, 30000);
