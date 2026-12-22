import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { expect, it } from 'vitest';
import { applyMigrations, openDatabase } from '../src/db/index.ts';
import type { DatabaseHandle } from '../src/db/index.ts';
import { createOrchestrator } from '../src/orchestrator/index.ts';
import {
  bridgeAddress,
  inspectAsync,
  instanceRpcScript,
  record,
  registerStartupUsers,
  runNetworkAcceptance,
  startDockerInstance,
  startupClient,
  volumeProbe,
} from './container-start-docker-fixture.ts';
import { helperKind } from './profile-sync-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';

// `git archive 985c0476 plugins/office-agents` (platform/test/README.md): the stage-2 office
// bundle source, version 0.3.0 like the current seed but with different content.
const ARCHIVE = new URL('fixtures/office-agents-stage2.tar', import.meta.url);
const ARCHIVE_SHA256 = '7ae9333f868f348380b04af44e0639fa0671c9bf22b2e982512dd650d142592d';
const ARCHIVE_FILES = [
  'README.md',
  'cordis.patch.yml',
  'docx-construction.js',
  'docx-construction.test.js',
  'docx-construction.types.d.ts',
  'package.json',
  'skills/official-writing/SKILL.md',
  'tsconfig.json',
];
// images/dsh-user/catalog.json ids in ascending order, written down independently of the catalog.
const CATALOG_IDS = [
  'dsh-better-sidebar',
  'dsh-sidebar-onlyoffice',
  'knowledge-base',
  'office-agents',
  'office-hints',
  'permission-tiers',
  'platform-nav',
  'zh-locale',
];
const OFFICE_PRESETS = [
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
const AUTHORITY = 'profile-sync.example:8443';
const EMAIL_DOMAIN = 'profile-sync.example.test';
const SESSION_TITLE = 'Session kept across the preinstalled package sync';
const MARKER = '/data/work/profile-sync-marker.txt';
const MARKER_BODY = 'workspace file kept across the preinstalled package sync\n';
// Not a catalog package: the stand-in for a bundle the employee installed into the profile.
const STAND_IN = 'dsh-team-employee-bundle';
const STAND_IN_FILES = {
  'package.json': '{"name":"dsh-team-employee-bundle","version":"1.0.0"}\n',
  'index.js': 'export default {};\n',
};

const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

/**
 * Independent of the production digest: every entry below a root as `relative path ->
 * [kind, payload]` (file bytes' sha256, a symlink's readlink bytes as hex), never following a
 * link; `office()` compares the employee copy with the image seed file by file and lists live
 * entries not owned and writable by uid1001.
 */
const PYTHON_TREE = String.raw`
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

/**
 * The evidence objects outside the office package, offline over the stopped volume pair:
 * `write` first leaves the workspace marker and the stand-in bundle. Every node_modules entry
 * (scoped ones by `@scope/name`) but the office package is one digest of its whole tree.
 */
const EVIDENCE_SCRIPT = `${PYTHON_TREE}
STAND_IN = MODULES + '/' + ${JSON.stringify(STAND_IN)}
if sys.argv[1] == 'write':
    with open(${JSON.stringify(MARKER)}, 'x', encoding='utf-8') as handle:
        handle.write(${JSON.stringify(MARKER_BODY)})
    os.mkdir(STAND_IN)
    for name, text in ${JSON.stringify(STAND_IN_FILES)}.items():
        with open(STAND_IN + '/' + name, 'x', encoding='utf-8') as handle:
            handle.write(text)

def modules():
    found = {}
    for name in sorted(os.listdir(MODULES)):
        scoped = name.startswith('@') and entry(MODULES + '/' + name)[0] == 'd'
        keys = [name + '/' + child for child in sorted(os.listdir(MODULES + '/' + name))] if scoped else [name]
        for key in keys:
            if key == PACKAGE:
                continue
            kind = entry(MODULES + '/' + key)
            found[key] = digest({'entry': kind, 'tree': tree(MODULES + '/' + key) if kind[0] == 'd' else {}})
    return found

def file_digest(path):
    with open(path, 'rb') as handle:
        return hashlib.sha256(handle.read()).hexdigest()

sessions = tree('/data/home/sessions') if os.path.isdir('/data/home/sessions') else None
with open(${JSON.stringify(MARKER)}, encoding='utf-8') as handle:
    marker = handle.read()
print(json.dumps({'uid': os.geteuid(), 'marker': marker, 'sessions': sessions, 'modules': modules(),
                  'standIn': tree(STAND_IN), 'packageJson': file_digest(WEB + '/package.json'),
                  'cordisYml': file_digest(WEB + '/cordis.yml'), 'office': office()}, sort_keys=True))
`;

/** The archive's package directory replaces the employee's office copy, as uid1001 would. */
function archiveScript(archive: Buffer): string {
  return `${PYTHON_TREE}
PREFIX = 'plugins/office-agents/'
live = MODULES + '/' + PACKAGE
shutil.rmtree(live)
os.mkdir(live, 0o755)
files = []
with tarfile.open(fileobj=io.BytesIO(base64.b64decode(${JSON.stringify(archive.toString('base64'))}))) as archive:
    for member in archive.getmembers():
        if member.name in ('plugins', 'plugins/office-agents'):
            continue
        relative = member.name[len(PREFIX):]
        if not member.name.startswith(PREFIX) or '..' in relative.split('/'):
            raise SystemExit('Unexpected archive member')
        if member.isdir():
            os.mkdir(live + '/' + relative, 0o755)
        elif member.isreg():
            with open(live + '/' + relative, 'xb') as handle:
                handle.write(archive.extractfile(member).read())
            os.chmod(live + '/' + relative, 0o644)
            files.append(relative)
        else:
            raise SystemExit('Unexpected archive member type')
print(json.dumps({'files': sorted(files), 'version': version(live), 'foreign': foreign(live),
                  'differsFromSeed': tree(live) != tree(SEED + '/' + PACKAGE)}))
`;
}

interface HelperEvent {
  readonly at: number;
  readonly kind: ReturnType<typeof helperKind> | 'network';
}

/**
 * The orchestrator's own Docker transport, recording every `dsh-team-compose-<user>-` create
 * request (by script kind) and the user network's create request with their times: a helper
 * cannot exist without its create passing here, however briefly it lives.
 */
function observedClient(lifecycle: UserImageLifecycle, userId: string) {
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
function startWindow(events: readonly HelperEvent[]) {
  const helpers = events.filter(({ kind }) => kind !== 'network');
  const network = events.find(({ kind }) => kind === 'network');
  const first = helpers[0];
  if (first === undefined || network === undefined) throw new Error('Start window incomplete');
  return { kinds: helpers.map(({ kind }) => kind), syncMs: Math.round(network.at - first.at) };
}

function records(database: DatabaseHandle, userId: string) {
  return database
    .prepare(
      'SELECT package, placed_sha256, skipped_seed_sha256, pending_seed_sha256 FROM profile_packages WHERE user_id=? ORDER BY package',
    )
    .all(userId)
    .map(record);
}

function syncAudits(database: DatabaseHandle, userId: string) {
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
async function instanceRpc(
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

type Rpc = Awaited<ReturnType<typeof instanceRpc>>;

async function officePresets(rpc: Rpc): Promise<unknown[]> {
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

async function sessionKept(rpc: Rpc, sessionId: string): Promise<boolean> {
  const listed = await rpc('session/list', { _request: {} });
  const projected = await rpc('session/projections', { request: { sessionId } });
  return (
    Array.isArray(listed.items) &&
    listed.items.some((item: unknown) => record(item).sessionId === sessionId) &&
    record(projected.values).title === SESSION_TITLE
  );
}

/** The evidence readback without the office package, which the sync is allowed to replace. */
function retained(snapshot: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(snapshot).filter(([key]) => key !== 'office'));
}

/** Premises before the upgrade: the stopped volume's evidence and a seed-equal office copy. */
function expectEvidence(before: Record<string, unknown>): void {
  expect(before.uid).toBe(1001);
  expect(before.marker).toBe(MARKER_BODY);
  expect(before.standIn).toEqual(
    Object.fromEntries(
      Object.entries(STAND_IN_FILES).map(([name, text]) => [name, ['f', sha256(text)]]),
    ),
  );
  expect(record(before.modules)[STAND_IN]).toEqual(expect.any(String));
  // The Session must be on disk, else the byte comparison after the upgrade proves nothing.
  expect(Object.keys(record(before.sessions)).length).toBeGreaterThan(0);
  const office = record(before.office);
  expect(office.seedVersion).toBe('0.3.0');
  expect(record(office.seed)['package.json']).toEqual(['f', expect.any(String)]);
  expect(office.live).toEqual(office.seed);
}

/** The upgraded copy equals the unchanged seed file by file and is the employee's to edit. */
function expectSeedCopy(after: Record<string, unknown>, before: Record<string, unknown>): void {
  const office = record(after.office);
  expect(office.seed).toEqual(record(before.office).seed);
  expect(office.live).toEqual(office.seed);
  expect(office.liveRoot).toEqual(['d', '']);
  expect(office.foreign).toEqual([]);
  expect(retained(after)).toEqual(retained(before));
}

async function upgradeScenario(lifecycle: UserImageLifecycle): Promise<string> {
  const archive = readFileSync(ARCHIVE);
  const userId = lifecycle.runId.replaceAll('-', '').slice(0, 12);
  const email = `${userId}@${EMAIL_DOMAIN}`;
  const database = openDatabase(join(dirname(lifecycle.overlayDirectory), 'profile-sync.db'));
  const { client, events } = observedClient(lifecycle, userId);
  const owner = createOrchestrator({
    client,
    database,
    config: { upstreamMode: 'published-loopback', platformContainerName: 'dsh-team-platform' },
  });
  const start = async () => {
    const from = events.length;
    const started = await startDockerInstance(owner, lifecycle, userId, AUTHORITY);
    return { started, ...startWindow(events.slice(from)) };
  };
  const stop = () => owner.stopUserContainer({ userId, reason: 'admin' });
  try {
    applyMigrations(database);
    registerStartupUsers(lifecycle, database, [userId], EMAIL_DOMAIN);

    // A new account's first start on the current image: copy digests, eight placed records.
    const fresh = await start();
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
    const first = await instanceRpc(lifecycle, database, userId, fresh.started.containerId);
    const created = await first('session/create', { request: { cwd: '/data/work' } });
    if (typeof created.sessionId !== 'string') throw new Error('Missing new Session');
    const sessionId = created.sessionId;
    await first('session/rename', { request: { sessionId, title: SESSION_TITLE } });
    await stop();
    const before = record(
      JSON.parse(await volumeProbe(lifecycle, userId, EVIDENCE_SCRIPT, 'write')),
    );
    expectEvidence(before);

    // An old volume: the stage-2 office source over the copy, and no sync records.
    expect(
      JSON.parse(await volumeProbe(lifecycle, userId, archiveScript(archive), 'replace')),
    ).toEqual({ files: ARCHIVE_FILES, version: '0.3.0', foreign: [], differsFromSeed: true });
    expect(
      database.prepare('DELETE FROM profile_packages WHERE user_id=?').run(userId).changes,
    ).toBe(CATALOG_IDS.length);

    const upgrade = await start();
    expect(upgrade.kinds).toEqual(['measure', 'digest', 'replace', 'composition']);
    // Exactly one replacement also shows the DSH run left the other seven copies unchanged.
    const replaced = [
      {
        actor_email: null,
        target: userId,
        target_email: email,
        details: { package: 'office-agents', outcome: 'replaced' },
      },
    ];
    expect(syncAudits(database, userId)).toEqual(replaced);
    expect(records(database, userId)).toEqual(placed);
    const second = await instanceRpc(lifecycle, database, userId, upgrade.started.containerId);
    expect(await officePresets(second)).toEqual(OFFICE_PRESETS);
    expect(await sessionKept(second, sessionId)).toBe(true);
    await stop();
    const after = record(JSON.parse(await volumeProbe(lifecycle, userId, EVIDENCE_SCRIPT, 'read')));
    expectSeedCopy(after, before);

    // Already synced: the measuring helper also composes, nothing is written.
    const synced = await start();
    expect(synced.kinds).toEqual(['measure']);
    expect(syncAudits(database, userId)).toEqual(replaced);
    expect(records(database, userId)).toEqual(placed);
    await stop();
    return JSON.stringify({
      archiveSha256: ARCHIVE_SHA256,
      helpers: { fresh: fresh.kinds, upgrade: upgrade.kinds, synced: synced.kinds },
      syncMs: { fresh: fresh.syncMs, upgrade: upgrade.syncMs, synced: synced.syncMs },
      placed: placed.length,
      replaced: ['office-agents'],
      officePresets: OFFICE_PRESETS.length,
      packageEqualsSeed: true,
      evidenceUnchanged: true,
      sessionKept: true,
    });
  } finally {
    await owner.drain();
    database.close();
  }
}

it('replaces a same-version stage-2 office copy with the seed and keeps every other profile object', async () => {
  // The fixture is pinned: a regenerated or altered archive fails before any Docker work.
  expect(sha256(readFileSync(ARCHIVE))).toBe(ARCHIVE_SHA256);
  await runNetworkAcceptance(upgradeScenario, 'profile sync upgrade', (summary) => {
    const parsed = JSON.parse(summary) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      archiveSha256: ARCHIVE_SHA256,
      helpers: {
        fresh: ['measure', 'digest', 'composition'],
        upgrade: ['measure', 'digest', 'replace', 'composition'],
        synced: ['measure'],
      },
      placed: 8,
      replaced: ['office-agents'],
      officePresets: 10,
      packageEqualsSeed: true,
      evidenceUnchanged: true,
      sessionKept: true,
    });
    // Recorded evidence only: the whole start is already bound by the 60 s start deadline.
    for (const value of Object.values(record(parsed.syncMs)))
      expect(Number.isSafeInteger(value) && Number(value) >= 0).toBe(true);
  });
});
