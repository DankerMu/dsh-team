import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { expect } from 'vitest';
import { applyMigrations, openDatabase } from '../src/db/index.ts';
import type { DatabaseHandle } from '../src/db/index.ts';
import { createDockerClient, createOrchestrator } from '../src/orchestrator/index.ts';
import type {
  DockerTransport,
  OrchestratorDependencies,
  Orchestrator,
  StartUserContainerInput,
} from '../src/orchestrator/index.ts';
import { fixtureProfile, helperLogs, seedSyncedRecords } from './profile-sync-fixture.ts';
import type { FixtureProfile } from './profile-sync-fixture.ts';

export const START_USER = 'abcdefghijkl';
export const START_IMAGE = `sha256:${'a'.repeat(64)}`;
export const START_CONTAINER = 'b'.repeat(64);
export const START_HELPER = 'c'.repeat(64);
export const START_NETWORK = 'e'.repeat(64);
export const START_MODEL = {
  baseURL: 'http://model.invalid/v1',
  apiKeyEnv: 'DMXAPI_KEY',
  models: [{ name: 'office-model' }],
  defaultModel: 'office-model',
};
const COMPOSITION = JSON.stringify({
  skippedBundles: [],
  entries: [
    {
      id: 'assistant',
      name: '@deepseek-ai/dsh-agent-preset',
      config: {
        id: 'assistant',
        plugins: [{ name: '@deepseek-ai/dsh-tool-web' }, { name: '@deepseek-ai/dsh-tool-bash' }],
      },
    },
  ],
  localePatch: [{ id: 'locale', name: '@dsh-team/zh-locale' }],
  bundles: [],
  clearedDefault: null,
});

/** The single `name` secret in an employee container Env, as 64 lowercase hex. */
export function injectedEnvSecret(env: unknown, name: string): string {
  if (!Array.isArray(env)) throw new Error('Container Env unavailable');
  const prefix = `${name}=`;
  const secrets = env.filter(
    (entry: unknown): entry is string => typeof entry === 'string' && entry.startsWith(prefix),
  );
  expect(secrets).toHaveLength(1);
  const value = (secrets[0] ?? '').slice(prefix.length);
  expect(value).toMatch(/^[0-9a-f]{64}$/);
  return value;
}

/** The `name` secret the platform submitted in the latest employee create body. */
export function createdEnvSecret(requests: readonly StartupRequest[], name: string): string {
  const creates = requests.filter(
    (request) =>
      request.method === 'POST' && request.path.startsWith('/containers/create?name=dsh-team-u-'),
  );
  return injectedEnvSecret(creates.at(-1)?.body.Env, name);
}

export interface StartupRequest {
  method: string;
  path: string;
  body: Record<string, unknown>;
}
interface Reply {
  status: number;
  document?: unknown;
  bytes?: Buffer;
}
export interface Container {
  Id: string;
  Name: string;
  Image: unknown;
  Config: Record<string, unknown>;
  HostConfig?: Record<string, unknown>;
  Mounts?: unknown;
  State: { Running: boolean; Restarting?: boolean; Status?: string; StartedAt?: string };
  NetworkSettings: { Ports: unknown; Networks?: Record<string, unknown> };
}

export interface StartupNetwork {
  Id: string;
  Name: string;
  Driver: string;
  Internal: boolean;
  EnableIPv6: boolean;
  Labels: unknown;
  IPAM: unknown;
  Containers: Record<string, { Name: string; IPv4Address: string; EndpointID?: string }>;
}

export interface StartupDaemon {
  requests: StartupRequest[];
  containers: Map<string, Container>;
  networks: Map<string, StartupNetwork>;
  /** Test-seeded volumes by name; creation through the Engine never records one. */
  volumes: Map<string, unknown>;
  overrides: Map<string, Reply>;
  /** Test-owned actual address applied by start and connect attachments, never the declaration. */
  actualAddresses: Map<string, string>;
  reply: (request: StartupRequest) => Reply;
  transport: DockerTransport;
  attachOwnedNetwork: (user: string, id: string) => void;
  removeContainer: (id: string) => void;
  setContainerId: (value: string) => void;
  setComposition: (value?: string) => void;
  /** What the sync helpers measure; the composition helper prints setComposition's value. */
  profile: FixtureProfile;
  beforeRequest: (callback: (request: StartupRequest) => void) => void;
}

export interface StartupOwnerFixture {
  root: string;
  database: DatabaseHandle;
  daemon: StartupDaemon;
  client: OrchestratorDependencies['client'];
  owner: Orchestrator;
  input: StartUserContainerInput;
  beforeRequest: (
    callback:
      ((method: string, path: string, signal?: AbortSignal) => Promise<undefined>) | undefined,
  ) => void;
}

function networkObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Malformed fixture network request');
  // Docker request bodies are decoded JSON; narrow fields at this external boundary.
  return value as Record<string, unknown>;
}

function requestedAddress(endpoint: Record<string, unknown>): string | undefined {
  if (endpoint.IPAMConfig === undefined) return undefined;
  const address = networkObject(endpoint.IPAMConfig).IPv4Address;
  if (typeof address !== 'string') throw new Error('Malformed fixture address request');
  return address;
}

function fixtureAddress(
  row: StartupNetwork,
  id: string,
  requested: string | undefined,
): { address: string; prefix: string } {
  const config = networkObject(row.IPAM).Config;
  if (!Array.isArray(config)) throw new Error('Fixture network has no IPAM config');
  const subnet = networkObject(config[0]).Subnet;
  if (typeof subnet !== 'string') throw new Error('Fixture network has no subnet');
  const [base, prefix] = subnet.split('/');
  if (base === undefined || prefix === undefined) throw new Error('Fixture subnet missing prefix');
  if (requested !== undefined) return { address: requested, prefix };
  const existing = row.Containers[id]?.IPv4Address.split('/')[0];
  if (existing !== undefined) return { address: existing, prefix };
  const lastDot = base.lastIndexOf('.');
  const start = Number(base.slice(lastDot + 1));
  const addressPrefix = base.slice(0, lastDot + 1);
  const occupied = new Set(
    Object.values(row.Containers).map((endpoint) => endpoint.IPv4Address.split('/')[0]),
  );
  let host = start + 2;
  while (occupied.has(`${addressPrefix}${String(host)}`)) host += 1;
  if (host > 254 || (prefix === '28' && host >= start + 15))
    throw new Error('Fixture network address exhaustion');
  return { address: `${addressPrefix}${String(host)}`, prefix };
}

function startupNetworks(
  containers: ReadonlyMap<string, Container>,
  actualAddresses: ReadonlyMap<string, string>,
) {
  const networks = new Map<string, StartupNetwork>();
  let sequence = 1;
  networks.set('0'.repeat(64), {
    Id: '0'.repeat(64),
    Name: 'bridge',
    Driver: 'bridge',
    Internal: false,
    EnableIPv6: false,
    Labels: {},
    IPAM: { Driver: 'default', Config: [{ Subnet: '172.17.0.0/16' }] },
    Containers: {},
  });
  function create(body: Record<string, unknown>): Reply {
    if ([...networks.values()].some((row) => row.Name === body.Name))
      return { status: 409, document: { message: 'network already exists' } };
    const id = sequence === 1 ? START_NETWORK : sequence.toString(16).padStart(64, '0');
    sequence += 1;
    if (networks.has(id))
      return { status: 409, document: { message: 'network identity collision' } };
    const driver = body.Driver ?? 'bridge';
    if (typeof body.Name !== 'string' || typeof driver !== 'string')
      throw new Error('Malformed fixture network identity');
    networks.set(id, {
      Id: id,
      Name: body.Name,
      Driver: driver,
      Internal: body.Internal === true,
      EnableIPv6: body.EnableIPv6 === true,
      Labels: body.Labels ?? {},
      IPAM: body.IPAM ?? { Driver: 'default', Config: [] },
      Containers: {},
    });
    return { status: 201, document: { Id: id, Warning: '' } };
  }
  function disconnect(row: StartupNetwork, body: Record<string, unknown>): Reply {
    if (body.Force === true) throw new Error('Fixture refuses forced endpoint disconnection');
    const container = containers.get(String(body.Container));
    // Like moby, a `Running` container (also in restart backoff) takes the live path and needs its
    // endpoint; a released one is refused. The error is unclassified, so the API answers 500.
    if (container?.State.Running === true && !(container.Id in row.Containers))
      return {
        status: 500,
        document: { message: `container ${container.Id} is not connected to network ${row.Name}` },
      };
    Reflect.deleteProperty(row.Containers, String(body.Container));
    if (container?.NetworkSettings.Networks !== undefined)
      Reflect.deleteProperty(container.NetworkSettings.Networks, row.Name);
    return { status: 200 };
  }
  function connect(row: StartupNetwork, body: Record<string, unknown>): Reply {
    const target = String(body.Container);
    const container = [...containers.values()].find(
      (item) => item.Id === target || item.Name === `/${target}`,
    );
    if (container === undefined)
      return { status: 404, document: { message: 'container not found' } };
    if (row.Containers[container.Id] !== undefined)
      return { status: 403, document: { message: 'endpoint already exists' } };
    const attached = attach(
      container,
      {
        HostConfig: { NetworkMode: row.Id },
        NetworkingConfig: { EndpointsConfig: { [row.Id]: body.EndpointConfig ?? {} } },
      },
      actualAddresses.get(container.Id),
    );
    container.NetworkSettings.Networks = { ...container.NetworkSettings.Networks, ...attached };
    return { status: 200 };
  }
  function reply({ method, path, body }: StartupRequest): Reply | undefined {
    const url = new URL(`http://docker${path}`);
    if (method === 'GET' && url.pathname === '/networks')
      return { status: 200, document: [...networks.values()] };
    if (method === 'POST' && url.pathname === '/networks/create') return create(body);
    if (!url.pathname.startsWith('/networks/')) return undefined;
    const target = decodeURIComponent(url.pathname.split('/')[2] ?? '');
    const row = [...networks.values()].find((item) => item.Id === target || item.Name === target);
    if (row === undefined) return { status: 404, document: { message: 'network not found' } };
    if (method === 'GET') return { status: 200, document: row };
    if (method === 'DELETE') {
      if (Object.keys(row.Containers).length !== 0)
        return { status: 409, document: { message: 'network has active endpoints' } };
      networks.delete(row.Id);
      return { status: 204 };
    }
    if (method === 'POST' && url.pathname.endsWith('/connect')) return connect(row, body);
    if (method === 'POST' && url.pathname.endsWith('/disconnect')) return disconnect(row, body);
    throw new Error('Unexpected fixture network operation');
  }
  function endpointRequest(body: Record<string, unknown>) {
    const mode = networkObject(body.HostConfig).NetworkMode ?? 'bridge';
    if (mode === 'none') return undefined;
    const row = [...networks.values()].find((item) => item.Id === mode || item.Name === mode);
    if (row === undefined) throw new Error('Fixture container network does not exist');
    const requested =
      body.NetworkingConfig === undefined
        ? {}
        : networkObject(networkObject(body.NetworkingConfig).EndpointsConfig);
    const endpoint = networkObject(requested[row.Id] ?? requested[row.Name] ?? {});
    return { row, endpoint, declared: requestedAddress(endpoint) };
  }
  /** Like Docker, a requested address held by another endpoint is refused only when starting. */
  function addressInUse(container: Container): boolean {
    const request = endpointRequest(container.Config);
    if (request?.declared === undefined) return false;
    return Object.entries(request.row.Containers).some(
      ([id, endpoint]) =>
        id !== container.Id && endpoint.IPv4Address.split('/')[0] === request.declared,
    );
  }
  function attach(container: Container, body: Record<string, unknown>, actual?: string) {
    const attached: Record<string, unknown> = {};
    const request = endpointRequest(body);
    if (request === undefined) return attached;
    const { row, endpoint, declared } = request;
    const { address, prefix } = fixtureAddress(row, container.Id, actual ?? declared);
    row.Containers[container.Id] = {
      Name: container.Name.slice(1),
      IPv4Address: `${address}/${prefix}`,
      EndpointID: container.Id,
    };
    attached[row.Name] = {
      NetworkID: row.Id,
      EndpointID: container.Id,
      IPAddress: address,
      Aliases: endpoint.Aliases ?? null,
      ...(declared === undefined ? {} : { IPAMConfig: { IPv4Address: declared } }),
    };
    return attached;
  }
  return { networks, reply, attach, addressInUse };
}

function publishedPorts(body: Record<string, unknown>): Record<string, unknown> {
  const host = networkObject(body.HostConfig);
  const bindings = host.PortBindings === undefined ? {} : networkObject(host.PortBindings);
  const exposed = body.ExposedPorts === undefined ? {} : networkObject(body.ExposedPorts);
  const ports: Record<string, unknown> = {};
  for (const port of new Set([...Object.keys(exposed), ...Object.keys(bindings)])) {
    const requested = bindings[port];
    if (Array.isArray(requested) && requested.length !== 0) {
      ports[port] = requested.map((value: unknown) => {
        const binding = networkObject(value);
        return {
          HostIp: binding.HostIp === '' ? '0.0.0.0' : (binding.HostIp ?? '0.0.0.0'),
          HostPort: binding.HostPort === '' ? '49173' : (binding.HostPort ?? '49173'),
        };
      });
    } else {
      ports[port] =
        host.PublishAllPorts === true ? [{ HostIp: '0.0.0.0', HostPort: '49173' }] : null;
    }
  }
  return ports;
}

/** Creation is echoed, never recorded: only test-seeded volumes can be inspected or deleted. */
function volumeRequest(volumes: Map<string, unknown>, request: StartupRequest): Reply | undefined {
  const name = /^\/volumes\/([^/?]+)$/.exec(request.path)?.[1];
  if (name === undefined) return undefined;
  if (name === 'create') return { status: 201, document: request.body };
  const found = volumes.get(name);
  if (found === undefined) return { status: 404, document: { message: 'not found' } };
  if (request.method !== 'DELETE') return { status: 200, document: found };
  volumes.delete(name);
  return { status: 204 };
}

/** External Engine boundary only; composition/generation/writing/auditing remain real. */
export function startupDaemon(): StartupDaemon {
  const requests: StartupRequest[] = [];
  const containers = new Map<string, Container>();
  const overrides = new Map<string, Reply>();
  const actualAddresses = new Map<string, string>();
  const networkState = startupNetworks(containers, actualAddresses);
  const volumes = new Map<string, unknown>();
  let compositionOutput = COMPOSITION;
  const profile = fixtureProfile();
  let nextContainerId = START_CONTAINER;
  let before: ((request: StartupRequest) => void) | undefined;
  function removeContainer(id: string): void {
    containers.delete(id);
    for (const network of networkState.networks.values())
      Reflect.deleteProperty(network.Containers, id);
  }
  function discoveryReply(request: StartupRequest): Reply | undefined {
    const override = overrides.get(`${request.method} ${request.path}`);
    if (override !== undefined) return override;
    if (request.method !== 'GET' || !request.path.startsWith('/containers/json?')) return undefined;
    const raw = new URL(`http://docker${request.path}`).searchParams.get('filters');
    const filters = raw === null ? {} : networkObject(JSON.parse(raw));
    const labels = filters.label ?? [];
    if (!Array.isArray(labels)) throw new Error('Malformed fixture label filters');
    const selected = [...containers.values()].filter((container) => {
      const actual = networkObject(container.Config.Labels ?? {});
      return labels.every((label: unknown) => {
        if (typeof label !== 'string') throw new Error('Malformed fixture label filter');
        const equals = label.indexOf('=');
        return equals === -1
          ? label in actual
          : actual[label.slice(0, equals)] === label.slice(equals + 1);
      });
    });
    return {
      status: 200,
      document: selected.map((container) => ({
        Id: container.Id,
        Names: [container.Name],
        ImageID: container.Image,
        Labels: container.Config.Labels,
        State: container.State.Running ? 'running' : 'exited',
      })),
    };
  }
  function createContainer(path: string, body: Record<string, unknown>): Reply {
    const name = new URL(`http://docker${path}`).searchParams.get('name') ?? '';
    const helper = name.startsWith('dsh-team-compose-') || name.startsWith('dsh-team-restore-');
    const container: Container = {
      Id: helper ? START_HELPER : nextContainerId,
      Name: `/${name}`,
      Image: body.Image,
      Config: body,
      HostConfig: networkObject(body.HostConfig),
      State: { Running: false, Status: 'created', StartedAt: '0001-01-01T00:00:00Z' },
      NetworkSettings: { Ports: publishedPorts(body) },
    };
    if (name.startsWith('dsh-team-restore-')) {
      const mounts = networkObject(body.HostConfig).Mounts;
      if (!Array.isArray(mounts)) throw new Error('Fixture home mounts missing');
      container.Mounts = mounts.map((value: unknown) => {
        const mount = networkObject(value);
        return { Type: mount.Type, Name: mount.Source, Destination: mount.Target, RW: true };
      });
    }
    container.NetworkSettings.Networks = networkState.attach(container, body);
    containers.set(container.Id, container);
    return { status: 201, document: { Id: container.Id } };
  }
  function reply(request: StartupRequest): Reply {
    requests.push(request);
    before?.(request);
    const override = discoveryReply(request);
    if (override !== undefined) return override;
    const engineReply = networkState.reply(request) ?? volumeRequest(volumes, request);
    if (engineReply !== undefined) return engineReply;
    const { method, path, body } = request;
    if (path.startsWith('/images/')) return { status: 200, document: { Id: START_IMAGE } };
    if (path.startsWith('/containers/create?')) return createContainer(path, body);
    const target = new URL(`http://docker${path}`).pathname.split('/')[2];
    const container = [...containers.values()].find(
      (row) => row.Id === target || row.Name === `/${target ?? ''}`,
    );
    if (container === undefined) return { status: 404, document: { message: 'not found' } };
    if (method === 'DELETE') {
      removeContainer(container.Id);
      return { status: 204 };
    }
    if (path.endsWith('/json')) return { status: 200, document: container };
    if (path.startsWith(`/containers/${container.Id}/stop?`)) {
      container.State.Running = false;
      container.State.Status = 'exited';
      return { status: 204 };
    }
    if (path.endsWith('/start')) {
      if (networkState.addressInUse(container))
        return { status: 500, document: { message: 'Address already in use' } };
      container.State.Running = true;
      container.State.Status = 'running';
      container.State.StartedAt = '2026-10-01T00:00:00Z';
      container.NetworkSettings.Networks = networkState.attach(
        container,
        container.Config,
        actualAddresses.get(container.Id),
      );
      return { status: 204 };
    }
    if (path.includes('/wait?')) return { status: 200, document: { StatusCode: 0 } };
    if (path.includes('/logs?'))
      return { status: 200, bytes: helperLogs(container.Config, profile, compositionOutput) };
    throw new Error('Unexpected fixture Docker operation');
  }
  const transport: DockerTransport = (options, receive) => {
    const chunks: Buffer[] = [];
    return new Writable({
      write(chunk: Buffer, _encoding, done) {
        chunks.push(chunk);
        done();
      },
      final(done) {
        try {
          // All bodies here come from the real client's JSON serializer, not application input.
          const body =
            chunks.length === 0
              ? {}
              : (JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>);
          const response = reply({ method: options.method ?? '', path: options.path ?? '', body });
          const bytes =
            response.bytes ??
            (response.document === undefined
              ? Buffer.alloc(0)
              : Buffer.from(JSON.stringify(response.document)));
          const stream: Readable & { statusCode?: number } = Readable.from([bytes]);
          stream.statusCode = response.status;
          queueMicrotask(() => {
            receive(stream);
          });
          done();
        } catch (error) {
          done(error instanceof Error ? error : new Error('Fixture failure'));
        }
      },
    });
  };
  return {
    requests,
    containers,
    networks: networkState.networks,
    volumes,
    overrides,
    actualAddresses,
    reply,
    transport,
    removeContainer,
    profile,
    attachOwnedNetwork(userId: string, id: string) {
      const container = containers.get(id);
      if (container === undefined) throw new Error('Fixture seed container missing');
      const name = `dsh-team-net-${userId}`;
      const created = networkState.reply({
        method: 'POST',
        path: '/networks/create',
        body: {
          Name: name,
          Driver: 'bridge',
          Labels: { 'dsh-team.user': userId },
          IPAM: { Driver: 'default', Config: [{ Subnet: '172.30.0.0/28' }] },
        },
      });
      if (created?.status !== 201) throw new Error('Fixture user network creation failed');
      const network = networkObject(created.document).Id;
      container.HostConfig = { NetworkMode: network };
      container.NetworkSettings.Networks = networkState.attach(container, {
        HostConfig: { NetworkMode: network },
        NetworkingConfig: { EndpointsConfig: { [String(network)]: { Aliases: [`u-${userId}`] } } },
      });
    },
    setContainerId(value: string) {
      nextContainerId = value;
    },
    setComposition(value: string = COMPOSITION) {
      compositionOutput = value;
    },
    beforeRequest(callback: (request: StartupRequest) => void) {
      before = callback;
    },
  };
}

/** Seed only the external Engine, preserving the platform's primary bridge for lifecycle assertions. */
export function seedPlatform(daemon: StartupDaemon, name: string, id: string): StartupNetwork {
  daemon.setContainerId(id);
  const created = daemon.reply({
    method: 'POST',
    path: `/containers/create?name=${encodeURIComponent(name)}`,
    body: { Image: START_IMAGE, Labels: {}, HostConfig: { NetworkMode: 'bridge' } },
  });
  const started = daemon.reply({ method: 'POST', path: `/containers/${id}/start`, body: {} });
  daemon.setContainerId(START_CONTAINER);
  if (created.status !== 201 || started.status !== 204)
    throw new Error('Fixture platform creation/start failed');
  const primary = daemon.networks.get('0'.repeat(64));
  if (primary === undefined) throw new Error('Fixture primary bridge missing');
  return primary;
}

export async function startupEvidence(database: DatabaseHandle, input: StartUserContainerInput) {
  const overlay = join(input.config.managedConfigDir, `${input.userId}.patch.yml`);
  return {
    row: database.prepare('SELECT * FROM instances WHERE user_id = ?').get(input.userId),
    audit: database.prepare('SELECT * FROM audit_events ORDER BY id').all(),
    bytes: await readFile(overlay),
    inode: (await stat(overlay)).ino,
  };
}

export async function startupCapacityEvidence(
  database: DatabaseHandle,
  input: StartUserContainerInput,
  daemon: Pick<StartupDaemon, 'requests' | 'containers' | 'networks'>,
) {
  const changes: unknown = database.prepare('SELECT total_changes() AS count').get();
  return {
    current: await startupEvidence(database, input),
    rows: database.prepare('SELECT * FROM instances ORDER BY user_id').all(),
    changes,
    requests: structuredClone(daemon.requests),
    containers: structuredClone([...daemon.containers]),
    networks: structuredClone([...daemon.networks]),
  };
}

export function expectDockerReads(
  requests: readonly StartupRequest[],
  count: number,
  ...paths: string[]
): void {
  const reads = requests.slice(count);
  expect(reads.every(({ method }) => method === 'GET')).toBe(true);
  expect(
    reads
      .filter(({ path }) => !path.startsWith('/networks'))
      .map(({ method, path }) => ({ method, path })),
  ).toEqual(paths.map((path) => ({ method: 'GET', path })));
}

export interface StartupBarrier {
  readonly reached: Promise<undefined>;
  readonly release: () => void;
  readonly hold: () => Promise<undefined>;
}

export function startupBarrier(): StartupBarrier {
  const reached = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  return {
    reached: reached.promise,
    release() {
      release.resolve(undefined);
    },
    async hold(): Promise<undefined> {
      reached.resolve(undefined);
      await release.promise;
      return undefined;
    },
  };
}

function startupInput(
  root: string,
  seccompProfilePath: string,
  userImage: string,
  subnetPool: string,
): StartUserContainerInput {
  return {
    userId: START_USER,
    config: {
      userImage,
      seccompProfilePath,
      managedConfigDir: join(root, 'managed'),
      authority: 'team.example:8443',
      publicUrl: 'https://team.example:8443',
      subnetPool,
      port: 8080,
      documentServer: null,
    },
    modelSettings: START_MODEL,
    modelKey: 'fixture-private-key',
  };
}

/** The public-owner fixture's transport; a configured fonts directory adds the instance fonts bind. */
export const START_TRANSPORT: OrchestratorDependencies['config'] = {
  upstreamMode: 'published-loopback',
  platformContainerName: 'dsh-team-platform',
};
export const START_FONTS_TRANSPORT: OrchestratorDependencies['config'] = {
  ...START_TRANSPORT,
  instanceFontsDir: '/srv/dsh-team/instance-fonts',
};

/** Reusable public-owner fixture with actual SQLite; callers own closing/removing its resources. */
export async function startupOwnerFixture(config = START_TRANSPORT) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-owner-'));
  const database = openDatabase(':memory:');
  applyMigrations(database);
  for (const user of [START_USER, 'mnopqrstuvwx']) {
    database
      .prepare("INSERT INTO users VALUES (?, ?, 'unused', 'employee', 'active', 1)")
      .run(user, `${user}@example.test`);
  }
  seedSyncedRecords(database, START_USER);
  const seccompProfilePath = join(root, 'seccomp.json');
  await writeFile(seccompProfilePath, '{"defaultAction":"SCMP_ACT_ERRNO","syscalls":[]}');
  const daemon = startupDaemon();
  const raw = createDockerClient('/fixture/docker.sock', daemon.transport);
  let before:
    ((method: string, path: string, signal?: AbortSignal) => Promise<undefined>) | undefined;
  const client: OrchestratorDependencies['client'] = {
    ...raw,
    async json(method, path, body, signal, maxBytes) {
      await before?.(method, path, signal);
      return raw.json(method, path, body, signal, maxBytes);
    },
  };
  const owner = createOrchestrator({ client, database, config });
  const input = startupInput(root, seccompProfilePath, 'dsh-team-user:local', '172.30.0.0/16');
  return {
    root,
    database,
    daemon,
    client,
    owner,
    input,
    beforeRequest: (callback: typeof before) => {
      before = callback;
    },
    blockStartup: async () => {
      const gate = startupBarrier();
      before = async (method, path) => {
        if (method === 'POST' && path === `/containers/create?name=dsh-team-u-${START_USER}`)
          await gate.hold();
        return undefined;
      };
      const first = owner.startUserContainer(input);
      const head = Promise.allSettled([first]);
      await gate.reached;
      return { gate, first, head };
    },
  };
}

/** Real Unix HTTP fixture: hold accepted mutation or independently hold its captured response. */
export function startupUnixServer(
  reply: (request: StartupRequest) => Reply,
  hold: (method: string, path: string) => Promise<undefined> | undefined,
  holdResponse?: (request: StartupRequest) => Promise<undefined> | undefined,
) {
  return createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const method = request.method ?? '';
      const path = request.url ?? '';
      const send = () => {
        try {
          // Bodies come only from the real Docker client's JSON serializer.
          const body =
            chunks.length === 0
              ? {}
              : (JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>);
          const accepted = { method, path, body };
          const result = reply(accepted);
          const deliver = () => {
            if (response.destroyed) return;
            response
              .writeHead(result.status)
              .end(
                result.bytes ??
                  (result.document === undefined ? '' : JSON.stringify(result.document)),
              );
          };
          const responseWaiting = holdResponse?.(accepted);
          if (responseWaiting === undefined) deliver();
          else void responseWaiting.then(deliver);
        } catch {
          response.writeHead(500).end();
        }
      };
      const waiting = hold(method, path);
      if (waiting === undefined) send();
      else void waiting.then(send);
    });
  });
}

interface UnixStartupOptions {
  readonly rootPrefix: string;
  readonly users: Readonly<Record<string, string>>;
  readonly userImage: string;
  readonly subnetPool: string;
  readonly transport: OrchestratorDependencies['config'];
}

/** Shared real Unix/SQLite owner; mutation acceptance and captured response barriers stay independent. */
export async function startupUnixOwnerFixture(options: UnixStartupOptions) {
  const root = await mkdtemp(join(tmpdir(), options.rootPrefix));
  const database = openDatabase(join(root, 'platform.db'));
  applyMigrations(database);
  for (const [user, email] of Object.entries(options.users))
    database
      .prepare("INSERT INTO users VALUES (?, ?, 'unused', 'employee', 'active', 1)")
      .run(user, email);
  if (START_USER in options.users) seedSyncedRecords(database, START_USER);
  const daemon = startupDaemon();
  let accepted: ((request: StartupRequest, reply: Reply) => Reply) | undefined;
  let barrier: ((method: string, path: string) => Promise<undefined> | undefined) | undefined;
  let responseBarrier: ((request: StartupRequest) => Promise<undefined> | undefined) | undefined;
  const server = startupUnixServer(
    (request) => {
      const result = daemon.reply(request);
      return accepted === undefined ? result : accepted(request, result);
    },
    (method, path) => barrier?.(method, path),
    (request) => responseBarrier?.(request),
  );
  const socket = join(root, 'engine.sock');
  server.listen(socket);
  await once(server, 'listening');
  const seccompProfilePath = join(root, 'seccomp.json');
  await writeFile(seccompProfilePath, '{"defaultAction":"SCMP_ACT_ERRNO","syscalls":[]}');
  const owner = createOrchestrator({
    client: createDockerClient(socket),
    database,
    config: options.transport,
  });
  const input = startupInput(root, seccompProfilePath, options.userImage, options.subnetPool);
  return {
    root,
    database,
    daemon,
    owner,
    input,
    dropConnections: () => {
      server.closeAllConnections();
    },
    replyWith(callback: typeof accepted) {
      accepted = callback;
    },
    hold(callback: typeof barrier) {
      barrier = callback;
    },
    holdResponse(callback: typeof responseBarrier) {
      responseBarrier = callback;
    },
    async close() {
      server.closeAllConnections();
      if (server.listening)
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) reject(error);
            else resolve();
          });
        });
      database.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

/** A failed submitted startup must not claim success or destroy a resource it cannot safely retire. */
export async function expectUnconfirmedStartup(
  context: Pick<StartupOwnerFixture, 'owner' | 'input' | 'daemon'>,
): Promise<void> {
  await expect(context.owner.startUserContainer(context.input)).rejects.toThrow(
    'compensation failed or unconfirmed',
  );
  expect(context.daemon.containers.get(START_CONTAINER)?.State.Running).toBe(true);
}

export const CREATED_AND_STARTED = [
  {
    event_type: 'instance.created',
    target: START_USER,
    target_email: 'employee@example.test',
    details: '{}',
  },
  {
    event_type: 'instance.started',
    target: START_USER,
    target_email: 'employee@example.test',
    details: '{}',
  },
];
