import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { expect } from 'vitest';
import { applyMigrations, openDatabase } from '../src/db/index.ts';
import type { DatabaseHandle } from '../src/db/index.ts';
import { createOrchestrator } from '../src/orchestrator/index.ts';
import type { Orchestrator } from '../src/orchestrator/index.ts';
import {
  bridgeAddress,
  inspectAsync,
  instanceRpcScript,
  record,
  registerStartupUsers,
  startDockerInstance,
  startupClient,
  volumeProbe,
} from './container-start-docker-fixture.ts';
import { helperKind } from './profile-sync-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';

export const AUTHORITY = 'profile-sync.example:8443';
// images/dsh-user/catalog.json ids in ascending order, written down independently of the catalog.
export const CATALOG_IDS = [
  'dsh-better-sidebar',
  'dsh-sidebar-onlyoffice',
  'knowledge-base',
  'office-agents',
  'office-hints',
  'permission-tiers',
  'platform-nav',
  'zh-locale',
];
export const OFFICE_PRESETS = [
  'office-data',
  'office-event',
  'office-files',
  'office-general',
  'office-knowledge',
  'office-minutes',
  'office-proofreader',
  'office-report',
  'office-slides',
  'office-writer',
];

/**
 * Independent of the production digest: every entry below a root as `relative path ->
 * [kind, payload]` (file bytes' sha256, a symlink's readlink bytes as hex), never following a
 * link; `office()` compares the employee copy with the image seed file by file and lists live
 * entries not owned and writable by uid1001.
 */
export const PYTHON_TREE = String.raw`
import base64, hashlib, io, json, os, shutil, stat, sys, tarfile
WEB = '/data/home/profiles/web'
MODULES = WEB + '/node_modules'
SEED = '/opt/dsh-team/profile-seed/web/node_modules'
PACKAGE = '@dsh-team/office-agents'

def entry(path):
    info = os.lstat(path)
    if stat.S_ISDIR(info.st_mode):
        return ['d', '']
    if stat.S_ISREG(info.st_mode):
        with open(path, 'rb') as handle:
            return ['f', hashlib.sha256(handle.read()).hexdigest()]
    if stat.S_ISLNK(info.st_mode):
        return ['l', os.fsencode(os.readlink(path)).hex()]
    return ['o', '']

def tree(root):
    entries = {}
    def visit(directory, prefix):
        for name in sorted(os.listdir(directory)):
            relative = prefix + name
            entries[relative] = entry(directory + '/' + name)
            if entries[relative][0] == 'd':
                visit(directory + '/' + name, relative + '/')
    visit(root, '')
    return entries

def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()

def foreign(root):
    found = []
    for relative in [''] + sorted(tree(root)):
        info = os.lstat(root + ('/' + relative if relative else ''))
        needed = 0o700 if stat.S_ISDIR(info.st_mode) else 0o600
        if info.st_uid != 1001 or (info.st_mode & needed) != needed:
            found.append(relative)
    return found[:5]

def version(root):
    with open(root + '/package.json', encoding='utf-8') as handle:
        return json.load(handle)['version']

def office():
    live = MODULES + '/' + PACKAGE
    return {'live': tree(live), 'liveRoot': entry(live), 'seed': tree(SEED + '/' + PACKAGE),
            'seedVersion': version(SEED + '/' + PACKAGE), 'foreign': foreign(live)}
`;

interface HelperEvent {
  readonly at: number;
  readonly kind: ReturnType<typeof helperKind> | 'network';
}

/**
 * The orchestrator's own Docker transport, recording every `dsh-team-compose-<user>-` create
 * request (by script kind) and the user network's create request with their times: a helper
 * cannot exist without its create passing here, however briefly it lives.
 */
export function observedClient(lifecycle: UserImageLifecycle, userId: string) {
  const transport = startupClient(lifecycle);
  const events: HelperEvent[] = [];
  const client: typeof transport.client = {
    ...transport.client,
    json(method, path, body, signal, maxBytes) {
      if (
        method === 'POST' &&
        path.startsWith(`/containers/create?name=dsh-team-compose-${userId}-`)
      )
        events.push({ at: performance.now(), kind: helperKind(record(body)) });
      else if (
        method === 'POST' &&
        path === '/networks/create' &&
        record(body).Name === `dsh-team-net-${userId}`
      )
        events.push({ at: performance.now(), kind: 'network' });
      return transport.client.json(method, path, body, signal, maxBytes);
    },
  };
  return { client, events };
}

/** One start's helper kinds in order, and first helper create to user network create in ms. */
export function startWindow(events: readonly HelperEvent[]) {
  const helpers = events.filter(({ kind }) => kind !== 'network');
  const network = events.find(({ kind }) => kind === 'network');
  const first = helpers[0];
  if (first === undefined || network === undefined) throw new Error('Start window incomplete');
  return { kinds: helpers.map(({ kind }) => kind), syncMs: Math.round(network.at - first.at) };
}

export function records(database: DatabaseHandle, userId: string) {
  return database
    .prepare(
      'SELECT package, placed_sha256, skipped_seed_sha256, pending_seed_sha256 FROM profile_packages WHERE user_id=? ORDER BY package',
    )
    .all(userId)
    .map(record);
}

/** The user's audit rows of one event type in order, details parsed. */
function auditRows(database: DatabaseHandle, userId: string, eventType: string) {
  return database
    .prepare(
      'SELECT actor_email, target, target_email, details FROM audit_events WHERE event_type=? AND target=? ORDER BY id',
    )
    .all(eventType, userId)
    .map((row) => {
      const { details, ...rest } = record(row);
      return { ...rest, details: JSON.parse(String(details)) as unknown };
    });
}

export function syncAudits(database: DatabaseHandle, userId: string) {
  return auditRows(database, userId, 'instance.profile-synced');
}

/** The released RPC inside the running instance as uid1001, at its own bridge address. */
export async function instanceRpc(
  lifecycle: UserImageLifecycle,
  database: DatabaseHandle,
  userId: string,
  containerId: string,
) {
  const row = record(
    database.prepare('SELECT dsh_cookie FROM instances WHERE user_id=?').get(userId),
  );
  if (typeof row.dsh_cookie !== 'string') throw new Error('Synced instance not authenticated');
  const target = {
    host: bridgeAddress(await inspectAsync(lifecycle, containerId), userId),
    authority: AUTHORITY,
    origin: `http://${AUTHORITY}`,
    cookie: row.dsh_cookie,
  };
  return async (method: string, args: unknown) => {
    const script = instanceRpcScript(target, method, args, randomUUID());
    const result = await lifecycle.commandAsync(
      ['exec', '--user', '1001', containerId, 'node', '--input-type=module', '-e', script],
      15_000,
    );
    if (result.status !== 0 || result.error !== undefined)
      throw new Error('Synced instance probe failed');
    return record(JSON.parse(result.stdout));
  };
}

export type Rpc = Awaited<ReturnType<typeof instanceRpc>>;

export async function officePresets(rpc: Rpc): Promise<unknown[]> {
  const listed = await rpc('agentPresets/list', {});
  if (!Array.isArray(listed.presets)) throw new Error('Missing native preset selector');
  return listed.presets
    .map(record)
    .filter(
      ({ id, broken }) =>
        typeof id === 'string' && id.startsWith('office-') && broken === undefined,
    )
    .map(({ id }) => id)
    .sort();
}

export const EMAIL_DOMAIN = 'profile-sync.example.test';

/**
 * One path relative to /data/home as `root` (its own entry, never followed) and, for a
 * directory, `tree`, the digest of its whole listing, and `entries`, the listing's size; never
 * the listing itself, which for a package with a nested node_modules outgrows the 1 MiB `docker
 * logs` read of a one-shot container. All three are null when nothing exists at the path.
 */
const SNAPSHOT_SCRIPT = String.raw`${PYTHON_TREE}
relative = sys.argv[1]
if relative.startswith('/') or '..' in relative.split('/'):
    raise SystemExit('Unexpected snapshot path')
path = '/data/home/' + relative
if os.path.lexists(path):
    root = entry(path)
    listing = tree(path) if root[0] == 'd' else None
    print(json.dumps({'root': root, 'tree': None if listing is None else digest(listing),
                      'entries': None if listing is None else len(listing)}))
else:
    print(json.dumps({'root': None, 'tree': None, 'entries': None}))
`;

type RecordColumns = Record<
  'placed_sha256' | 'skipped_seed_sha256' | 'pending_seed_sha256',
  string | null
>;

/**
 * One account's new volume after its first start on the current image, stopped: `placed` are
 * its eight records, `seed(id)` the seed digest S(id) they hold. `start` waits for readiness;
 * `probe` runs a Python script over the stopped volume pair (uid1001 unless `user`).
 */
export interface SyncScenario {
  readonly lifecycle: UserImageLifecycle;
  readonly userId: string;
  readonly email: string;
  readonly database: DatabaseHandle;
  readonly owner: Orchestrator;
  readonly events: readonly HelperEvent[];
  readonly placed: readonly Record<string, unknown>[];
  readonly freshKinds: readonly string[];
  readonly seed: (id: string) => string;
  readonly start: () => Promise<{ containerId: string; kinds: string[] }>;
  readonly stop: () => Promise<unknown>;
  readonly probe: (
    script: string,
    phase: string,
    user?: string,
  ) => Promise<Record<string, unknown>>;
  readonly snapshot: (path: string) => Promise<Record<string, unknown>>;
}

/** The new volume's records with package `id`'s three columns replaced. */
export function withRecord(
  { placed }: SyncScenario,
  id: string,
  columns: RecordColumns,
): Record<string, unknown>[] {
  return placed.map((row) => (row.package === id ? { package: id, ...columns } : row));
}

export function deleteRecord({ database, userId }: SyncScenario, id: string): void {
  expect(
    database.prepare('DELETE FROM profile_packages WHERE user_id=? AND package=?').run(userId, id)
      .changes,
  ).toBe(1);
}

/** Exactly these audits of `eventType` for the user: no actor, the user as target. */
export function expectAudits(
  { database, userId, email }: SyncScenario,
  eventType: 'instance.profile-synced' | 'instance.start-failed',
  details: readonly Record<string, string>[],
): void {
  expect(auditRows(database, userId, eventType)).toEqual(
    details.map((detail) => ({
      actor_email: null,
      target: userId,
      target_email: email,
      details: detail,
    })),
  );
}

/**
 * The common opening of every skip and failure scenario: a new account's first start on the
 * current image measures, digests every copy and composes, places eight records without an
 * audit, and is stopped; `body` then runs, and the owner is drained and the database closed.
 */
export async function runSyncScenario(
  lifecycle: UserImageLifecycle,
  name: string,
  body: (scenario: SyncScenario) => Promise<string>,
): Promise<string> {
  const userId = lifecycle.runId.replaceAll('-', '').slice(0, 12);
  const database = openDatabase(join(dirname(lifecycle.overlayDirectory), `${name}.db`));
  const { client, events } = observedClient(lifecycle, userId);
  const owner = createOrchestrator({
    client,
    database,
    config: { upstreamMode: 'published-loopback', platformContainerName: 'dsh-team-platform' },
  });
  const probe = async (script: string, phase: string, user?: string) =>
    record(JSON.parse(await volumeProbe(lifecycle, userId, script, phase, user)));
  const opened = {
    lifecycle,
    userId,
    email: `${userId}@${EMAIL_DOMAIN}`,
    database,
    owner,
    events,
    async start() {
      const from = events.length;
      const started = await startDockerInstance(owner, lifecycle, userId, AUTHORITY);
      return { containerId: started.containerId, kinds: startWindow(events.slice(from)).kinds };
    },
    stop: () => owner.stopUserContainer({ userId, reason: 'admin' }),
    probe,
    snapshot: (path: string) => probe(SNAPSHOT_SCRIPT, path),
  };
  try {
    applyMigrations(database);
    registerStartupUsers(lifecycle, database, [userId], EMAIL_DOMAIN);
    const fresh = await opened.start();
    expect(fresh.kinds).toEqual(['measure', 'digest', 'composition']);
    const placed = records(database, userId);
    expect(placed.map((row) => row.package)).toEqual(CATALOG_IDS);
    for (const row of placed)
      expect(row).toMatchObject({
        placed_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
        skipped_seed_sha256: null,
        pending_seed_sha256: null,
      });
    expect(syncAudits(database, userId)).toEqual([]);
    await opened.stop();
    const seed = (id: string) => {
      const digest = placed.find((row) => row.package === id)?.placed_sha256;
      if (typeof digest !== 'string') throw new Error('Missing seed digest');
      return digest;
    };
    return await body({ ...opened, placed, freshKinds: fresh.kinds, seed });
  } finally {
    await owner.drain();
    database.close();
  }
}
