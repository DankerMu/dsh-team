import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { DatabaseHandle } from '../src/db/index.ts';
import {
  bridgeAddress,
  inspectAsync,
  instanceRpcScript,
  record,
  startupClient,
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

export function syncAudits(database: DatabaseHandle, userId: string) {
  return database
    .prepare(
      "SELECT actor_email, target, target_email, details FROM audit_events WHERE event_type='instance.profile-synced' AND target=? ORDER BY id",
    )
    .all(userId)
    .map((row) => {
      const { details, ...rest } = record(row);
      return { ...rest, details: JSON.parse(String(details)) as unknown };
    });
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
