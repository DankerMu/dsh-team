import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { applyMigrations, openDatabase } from '../db/index.ts';
import type { DatabaseHandle } from '../db/index.ts';
import { createDockerClient, createOrchestrator, UserResourcesRefusedError } from './index.ts';
import type { DockerTransport } from './index.ts';

const USER = 'abcdefghijkl';
const OTHER = 'mnopqrstuvwx';
const HOME = `dsh-team-home-${USER}`;
const WORK = `dsh-team-work-${USER}`;
const NETWORK = 'e'.repeat(64);
const OTHER_NETWORK = 'f'.repeat(64);
const OTHER_CONTAINER = 'c'.repeat(64);
// Written independently of production: the label-key filter `{"label":["dsh-team.user"]}`.
const CONTAINER_LIST =
  '/containers/json?all=1&filters=%7B%22label%22%3A%5B%22dsh-team.user%22%5D%7D';

type Fault = { status: number; apply?: boolean } | { delay: number } | 'hang' | 'transport';
interface Network {
  Id: string;
  Name: string;
  Driver: string;
  Internal: boolean;
  EnableIPv6: boolean;
  Labels: Record<string, string>;
  IPAM: unknown;
  Containers: Record<string, { Name: string }>;
}
interface Reply {
  status: number;
  document?: unknown;
}

/** Docker Engine double: answers only the exact reads and deletions removal may send. */
function engine() {
  const volumes = new Map<string, { Name: string; Labels: Record<string, string> }>();
  const networks = new Map<string, Network>();
  const containers: { Id: string; Names: string[]; Labels: Record<string, string> }[] = [];
  const requests: { method: string; path: string }[] = [];
  const faults = new Map<string, Fault>();
  const hung = Promise.withResolvers<undefined>();
  const delayed = Promise.withResolvers<undefined>();
  const missing = (): Reply => ({ status: 404, document: { message: 'no such object' } });
  function volume(method: string, name: string): Reply | undefined {
    const found = volumes.get(name);
    if (method === 'GET') return found === undefined ? missing() : { status: 200, document: found };
    if (method !== 'DELETE') return undefined;
    if (!volumes.delete(name)) return missing();
    return { status: 204 };
  }
  function network(method: string, target: string): Reply | undefined {
    const found =
      networks.get(target) ?? [...networks.values()].find(({ Name }) => Name === target);
    if (method === 'GET') return found === undefined ? missing() : { status: 200, document: found };
    if (method !== 'DELETE' || (found !== undefined && found.Id !== target)) return undefined;
    if (!networks.delete(target)) return missing();
    return { status: 204 };
  }
  function answer(method: string, path: string): Reply {
    if (method === 'GET' && path === CONTAINER_LIST)
      return {
        status: 200,
        document: containers.filter(({ Labels }) => 'dsh-team.user' in Labels),
      };
    const volumeName = /^\/volumes\/([^/?]+)$/.exec(path)?.[1];
    const networkTarget = /^\/networks\/([^/?]+)$/.exec(path)?.[1];
    const reply =
      volumeName !== undefined
        ? volume(method, volumeName)
        : networkTarget !== undefined
          ? network(method, networkTarget)
          : undefined;
    return reply ?? { status: 500, document: { message: 'unexpected fixture request' } };
  }
  const transport: DockerTransport = (options, receive) =>
    new Writable({
      write(_chunk: Buffer, _encoding, done) {
        done();
      },
      final(done) {
        const method = options.method ?? '';
        const path = options.path ?? '';
        requests.push({ method, path });
        const fault = faults.get(`${method} ${path}`);
        if (fault === 'hang') {
          hung.resolve(undefined);
          done();
          return;
        }
        if (fault === 'transport') {
          done(new Error('fixture transport failure'));
          return;
        }
        const status = fault !== undefined && 'status' in fault ? fault : undefined;
        const natural =
          status === undefined || status.apply === true ? answer(method, path) : undefined;
        const reply = status === undefined ? natural : { status: status.status };
        const bytes =
          reply?.document === undefined ? [] : [Buffer.from(JSON.stringify(reply.document))];
        const send = () => {
          const response: Readable & { statusCode?: number } = Readable.from(bytes);
          response.statusCode = reply?.status ?? 500;
          receive(response);
        };
        if (fault !== undefined && 'delay' in fault) {
          // One-shot: the read-back of the same object answers immediately.
          faults.delete(`${method} ${path}`);
          delayed.resolve(undefined);
          setTimeout(send, fault.delay);
        } else queueMicrotask(send);
        done();
      },
    });
  return {
    volumes,
    networks,
    containers,
    requests,
    faults,
    hung: hung.promise,
    delayed: delayed.promise,
    transport,
  };
}

const contexts: { database: DatabaseHandle; directory: string }[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const { database, directory } of contexts.splice(0)) {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

function seed(context: ReturnType<typeof fixture>, user: string, network?: string): void {
  for (const kind of ['home', 'work'])
    context.daemon.volumes.set(`dsh-team-${kind}-${user}`, {
      Name: `dsh-team-${kind}-${user}`,
      Labels: { 'dsh-team.user': user },
    });
  if (network !== undefined)
    context.daemon.networks.set(network, {
      Id: network,
      Name: `dsh-team-net-${user}`,
      Driver: 'bridge',
      Internal: false,
      EnableIPv6: false,
      Labels: { 'dsh-team.user': user },
      IPAM: {
        Driver: 'default',
        Config: [{ Subnet: user === USER ? '172.30.0.0/28' : '172.30.0.16/28' }],
      },
      Containers: {},
    });
  writeFileSync(context.overlay(user), `managed overlay of ${user}\n`);
}

function fixture() {
  const daemon = engine();
  const database = openDatabase(':memory:');
  applyMigrations(database);
  for (const user of [USER, OTHER])
    database
      .prepare("INSERT INTO users VALUES (?, ?, 'unused', 'employee', 'disabled', 1)")
      .run(user, `${user}@example.test`);
  const directory = mkdtempSync(join(tmpdir(), 'dsh-team-removal-'));
  contexts.push({ database, directory });
  const owner = createOrchestrator({
    client: createDockerClient('/fixture/docker.sock', daemon.transport),
    database,
    config: { upstreamMode: 'published-loopback', platformContainerName: 'dsh-team-platform' },
  });
  return {
    daemon,
    database,
    remove: () => owner.removeUserResources({ userId: USER, managedConfigDir: directory }),
    overlay: (user: string) => join(directory, `${user}.patch.yml`),
    mutations: (from = 0) => daemon.requests.slice(from).filter(({ method }) => method !== 'GET'),
  };
}

/** Both users fully provisioned; the other user's instance runs on its own bridge. */
function provisioned() {
  const context = fixture();
  seed(context, USER, NETWORK);
  seed(context, OTHER, OTHER_NETWORK);
  context.daemon.containers.push({
    Id: OTHER_CONTAINER,
    Names: [`/dsh-team-u-${OTHER}`],
    Labels: { 'dsh-team.user': OTHER },
  });
  const otherNetwork = context.daemon.networks.get(OTHER_NETWORK);
  if (otherNetwork === undefined) throw new Error('Missing fixture network');
  otherNetwork.Containers[OTHER_CONTAINER] = { Name: `dsh-team-u-${OTHER}` };
  context.daemon.volumes.set(`${HOME}-copy`, {
    Name: `${HOME}-copy`,
    Labels: { 'dsh-team.user': USER },
  });
  return context;
}

function recordDocumentServer(database: DatabaseHandle): void {
  database
    .prepare(
      "INSERT INTO instances(user_id,status,document_server_mode,document_server_container_id) VALUES (?, 'stopped', 'bundled', ?)",
    )
    .run(USER, 'd'.repeat(64));
}

function snapshot(context: ReturnType<typeof fixture>) {
  return structuredClone({
    volumes: [...context.daemon.volumes],
    networks: [...context.daemon.networks],
    containers: context.daemon.containers,
    other: readFileSync(context.overlay(OTHER)),
  });
}

async function outcome(operation: Promise<void>): Promise<unknown> {
  return operation.then(
    () => 'resolved',
    (error: unknown) => error,
  );
}

function expectRefused(error: unknown, reason: string): void {
  expect(error).toBeInstanceOf(UserResourcesRefusedError);
  expect(error).toHaveProperty('reason', reason);
  expect(error).toHaveProperty('message', `User resource removal refused: ${reason}`);
}

function expectFailed(error: unknown): void {
  expect(error).toHaveProperty('message', 'User resource removal failed');
}

const DELETES = [
  { method: 'DELETE', path: `/volumes/${HOME}` },
  { method: 'DELETE', path: `/volumes/${WORK}` },
  { method: 'DELETE', path: `/networks/${NETWORK}` },
];

it('deletes exactly the user volumes, captured bridge and overlay while other users and a same-label decoy stay unchanged', async () => {
  const context = provisioned();
  const before = snapshot(context);

  await context.remove();

  expect(context.mutations()).toEqual(DELETES);
  expect(existsSync(context.overlay(USER))).toBe(false);
  expect(snapshot(context)).toEqual({
    ...before,
    volumes: before.volumes.filter(([name]) => name !== HOME && name !== WORK),
    networks: before.networks.filter(([id]) => id !== NETWORK),
  });
});

type Arrange = (context: ReturnType<typeof fixture>) => void;
const work =
  (Labels: Record<string, string>): Arrange =>
  ({ daemon }) => {
    daemon.volumes.set(WORK, { Name: WORK, Labels });
  };
const bridge =
  (change: Partial<Network>): Arrange =>
  ({ daemon }) => {
    Object.assign(daemon.networks.get(NETWORK) ?? {}, change);
  };

it.each<[string, string, Arrange]>([
  ['the work volume has no owner label', 'owner-mismatch', work({})],
  ['the work volume belongs to another user', 'owner-mismatch', work({ 'dsh-team.user': OTHER })],
  ['the bridge has no owner label', 'owner-mismatch', bridge({ Labels: {} })],
  [
    'the bridge belongs to another user',
    'owner-mismatch',
    bridge({ Labels: { 'dsh-team.user': OTHER } }),
  ],
  [
    'the bridge has a foreign endpoint',
    'network-endpoints',
    bridge({ Containers: { ['a'.repeat(64)]: { Name: 'dsh-team-platform' } } }),
  ],
  [
    'a Document Server is recorded while the bridge exists',
    'network-endpoints',
    ({ database }) => {
      recordDocumentServer(database);
    },
  ],
  [
    'a stopped container carries the user label',
    'container-present',
    ({ daemon }) => {
      daemon.containers.push({
        Id: '9'.repeat(64),
        Names: [`/dsh-team-restore-${USER}-stopped`],
        Labels: { 'dsh-team.user': USER },
      });
    },
  ],
  [
    'the user container is also a bridge endpoint',
    'container-present',
    (context) => {
      const container = '8'.repeat(64);
      const Name = `dsh-team-u-${USER}`;
      context.daemon.containers.push({
        Id: container,
        Names: [`/${Name}`],
        Labels: { 'dsh-team.user': USER },
      });
      bridge({ Containers: { [container]: { Name } } })(context);
    },
  ],
  [
    'an unsettled creation attempt exists',
    'creation-attempt',
    ({ database }) => {
      database
        .prepare(
          `INSERT INTO creation_attempts VALUES (?, 'attempt', 1, ?, 'image:test', ?, '172.30.0.0/28',
          '/managed/overlay', 'published-loopback', ?, NULL, 1)`,
        )
        .run(USER, `sha256:${'a'.repeat(64)}`, NETWORK, '0'.repeat(64));
    },
  ],
])('refuses before any deletion when %s', async (_case, reason, arrange) => {
  const context = provisioned();
  arrange(context);
  const before = snapshot(context);

  const error = await outcome(context.remove());

  expectRefused(error, reason);
  expect(context.mutations()).toEqual([]);
  expect(snapshot(context)).toEqual(before);
  expect(readFileSync(context.overlay(USER), 'utf8')).toBe(`managed overlay of ${USER}\n`);
});

it('succeeds without any deletion request when nothing of the user remains', async () => {
  const context = fixture();
  seed(context, OTHER, OTHER_NETWORK);

  await context.remove();

  expect(context.mutations()).toEqual([]);
  expect(context.daemon.volumes.size).toBe(2);
  expect(context.daemon.networks.size).toBe(1);
});

it('stops at a failed deletion and a retry deletes only what still exists', async () => {
  const context = provisioned();
  context.daemon.faults.set(`DELETE /volumes/${WORK}`, { status: 500 });

  expectFailed(await outcome(context.remove()));
  expect(context.daemon.volumes.has(HOME)).toBe(false);
  expect(context.daemon.volumes.has(WORK)).toBe(true);
  expect(context.daemon.networks.has(NETWORK)).toBe(true);
  expect(existsSync(context.overlay(USER))).toBe(true);
  context.daemon.faults.clear();
  const retried = context.daemon.requests.length;
  await context.remove();

  expect(context.mutations(retried)).toEqual([
    { method: 'DELETE', path: `/volumes/${WORK}` },
    { method: 'DELETE', path: `/networks/${NETWORK}` },
  ]);
  expect(context.daemon.volumes.has(WORK)).toBe(false);
  expect(context.daemon.networks.has(NETWORK)).toBe(false);
  expect(existsSync(context.overlay(USER))).toBe(false);
});

it.each<[string, Fault, string, number]>([
  [`DELETE /volumes/${WORK}`, { status: 404, apply: true }, 'resolved', 3],
  [`DELETE /networks/${NETWORK}`, { status: 404, apply: true }, 'resolved', 3],
  [`DELETE /volumes/${HOME}`, { status: 409 }, 'User resource removal failed', 1],
  [`DELETE /volumes/${WORK}`, { status: 204 }, 'User resource removal failed', 2],
  [`DELETE /networks/${NETWORK}`, { status: 204 }, 'User resource removal failed', 3],
])('%s answering %o is settled only by the read-back', async (request, fault, result, sent) => {
  const context = provisioned();
  context.daemon.faults.set(request, fault);

  const error = await outcome(context.remove());

  expect(error instanceof Error ? error.message : error).toBe(result);
  expect(context.mutations()).toEqual(DELETES.slice(0, sent));
  const remains = context.daemon.volumes.has(WORK) || context.daemon.networks.has(NETWORK);
  expect(remains).toBe(result !== 'resolved');
  expect(existsSync(context.overlay(USER))).toBe(result !== 'resolved');
});

it.each<[string, Fault]>([
  [`GET /volumes/${WORK}`, { status: 500 }],
  [`GET /networks/dsh-team-net-${USER}`, { status: 500 }],
  [`GET /networks/dsh-team-net-${USER}`, 'transport'],
])('a failed read %s is never absence and changes nothing', async (request, fault) => {
  const context = provisioned();
  context.daemon.faults.set(request, fault);
  const before = snapshot(context);

  const error = await outcome(context.remove());

  expectFailed(error);
  expect(context.mutations()).toEqual([]);
  expect(snapshot(context)).toEqual(before);
  expect(existsSync(context.overlay(USER))).toBe(true);
});

it('a recorded Document Server does not block removal once the bridge is gone', async () => {
  const context = fixture();
  seed(context, USER);
  recordDocumentServer(context.database);

  await context.remove();

  expect(context.mutations()).toEqual([
    { method: 'DELETE', path: `/volumes/${HOME}` },
    { method: 'DELETE', path: `/volumes/${WORK}` },
  ]);
  expect(existsSync(context.overlay(USER))).toBe(false);
});

it('fails with zero deletion when a check read outlives the ten second deadline', async () => {
  const context = provisioned();
  context.daemon.faults.set(`GET ${CONTAINER_LIST}`, 'hang');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let settled = false;

  const result = outcome(context.remove()).finally(() => {
    settled = true;
  });
  await context.daemon.hung;
  await vi.advanceTimersByTimeAsync(9_999);
  const early = settled;
  await vi.advanceTimersByTimeAsync(1);

  expect(early).toBe(false);
  expectFailed(await result);
  expect(context.mutations()).toEqual([]);
  expect(existsSync(context.overlay(USER))).toBe(true);
});

it('fails when a volume deletion outlives the deadline and deletes nothing after it', async () => {
  const context = provisioned();
  context.daemon.faults.set(`DELETE /volumes/${WORK}`, 'hang');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

  const result = outcome(context.remove());
  await context.daemon.hung;
  await vi.advanceTimersByTimeAsync(10_000);

  expectFailed(await result);
  expect(context.mutations()).toEqual(DELETES.slice(0, 2));
  expect(context.daemon.networks.has(NETWORK)).toBe(true);
  expect(existsSync(context.overlay(USER))).toBe(true);
});

it('bounds the bridge deletion by the deadline started before the checks', async () => {
  const context = provisioned();
  context.daemon.faults.set(`GET /volumes/${HOME}`, { delay: 5 });
  context.daemon.faults.set(`DELETE /networks/${NETWORK}`, 'hang');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let settled = false;

  const result = outcome(context.remove()).finally(() => {
    settled = true;
  });
  await context.daemon.delayed;
  await vi.advanceTimersByTimeAsync(5);
  await context.daemon.hung;
  await vi.advanceTimersByTimeAsync(9_994);
  const early = settled;
  await vi.advanceTimersByTimeAsync(1);

  expect(early).toBe(false);
  expectFailed(await result);
  expect(context.mutations()).toEqual(DELETES);
  expect(context.daemon.networks.has(NETWORK)).toBe(true);
  expect(existsSync(context.overlay(USER))).toBe(true);
});
