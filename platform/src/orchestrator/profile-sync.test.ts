import { rm } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { writeProfilePackage } from '../db/index.ts';
import type { ProfilePackageRecord } from '../db/index.ts';
import { readPluginCatalog } from '../plugin-catalog/index.ts';
import {
  START_HELPER,
  START_USER,
  startupOwnerFixture,
} from '../../test/container-start-fixture.ts';
import type { StartupOwnerFixture, StartupRequest } from '../../test/container-start-fixture.ts';
import {
  helperScript,
  SEED_VERSION,
  stdoutFrame,
  SYNCED_DIGEST,
} from '../../test/profile-sync-fixture.ts';

// The pre-start profile sync of `startUserContainer` against the fake Engine and real SQLite.
const contexts: StartupOwnerFixture[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const context of contexts.splice(0)) {
    await context.owner.drain();
    context.database.close();
    await rm(context.root, { recursive: true, force: true });
  }
});

const OLD = '0'.repeat(64);
const NEW = '1'.repeat(64);
const OTHER = '2'.repeat(64);
const OFFICE = '@dsh-team/office-agents';
const SIDEBAR = 'dsh-better-sidebar';
const EMAIL = `${START_USER}@example.test`;
const UNRECOGNIZED =
  'profile-unrecognized\nProfile sync rejected: unrecognized preinstalled package shape';
const CATALOG = readPluginCatalog().entries;
const HELPER_CREATE = '/containers/create?name=dsh-team-compose-';
const WAIT = `/containers/${START_HELPER}/wait?condition=not-running`;
const LOGS = `/containers/${START_HELPER}/logs?stdout=1&stderr=1`;

const placed = (sha: string): ProfilePackageRecord => ({
  placedSha256: sha,
  skippedSeedSha256: null,
  pendingSeedSha256: null,
});
const pendingOver = (sha: string): ProfilePackageRecord => ({
  placedSha256: sha,
  skippedSeedSha256: null,
  pendingSeedSha256: NEW,
});

interface Row {
  package: string;
  placed: string | null;
  skipped: string | null;
  pending: string | null;
}
/** Every catalog package synced at the default seed, except `changes` (null: no row). */
function rows(changes: Record<string, Partial<Row> | null> = {}): Row[] {
  return CATALOG.map(({ id }) => id)
    .sort()
    .flatMap((id) => {
      const change = changes[id];
      if (change === null) return [];
      return [{ package: id, placed: SYNCED_DIGEST, skipped: null, pending: null, ...change }];
    });
}

const audit = (type: string, details = '{}') => ({
  event_type: type,
  target: START_USER,
  target_email: EMAIL,
  actor_email: null,
  details,
});
const synced = (id: string, outcome: string) =>
  audit('instance.profile-synced', JSON.stringify({ package: id, outcome }));
const STARTED = [audit('instance.created'), audit('instance.started')];
const CODED = audit('instance.start-failed', '{"code":"profile-unrecognized"}');

function kind(body: Record<string, unknown>): string {
  const script = helperScript(body);
  for (const [marker, name] of [
    ['MEASURED_PACKAGES', 'measure'],
    ['DIGESTED_PACKAGES', 'digest'],
    ['REPLACED_PACKAGES', 'replace'],
  ] as const)
    if (script.includes(`const ${marker} = `)) return name;
  return 'composition';
}

/** The JSON input line of the latest `wanted` helper script. */
function scriptInput(requests: readonly StartupRequest[], marker: string): unknown {
  const script = requests
    .filter(({ method, path }) => method === 'POST' && path.startsWith(HELPER_CREATE))
    .map(({ body }) => helperScript(body))
    .findLast((text) => text.includes(`const ${marker} = `));
  const line = script?.split('\n').find((text) => text.trim().startsWith(`const ${marker} = `));
  return line === undefined ? undefined : JSON.parse(line.trim().slice(marker.length + 9, -1));
}

async function fixture() {
  const context = await startupOwnerFixture();
  contexts.push(context);
  const { database, daemon, owner, input } = context;
  let from = 0;
  const start = (signal?: AbortSignal) => {
    from = daemon.requests.length;
    return owner.startUserContainer(signal === undefined ? input : { ...input, signal });
  };
  return {
    ...context,
    record: (id: string, record: ProfilePackageRecord) => {
      writeProfilePackage(database, START_USER, id, record);
    },
    forget: (id?: string) =>
      database
        .prepare('DELETE FROM profile_packages WHERE package = coalesce(?, package)')
        .run(id ?? null),
    records: () =>
      database
        .prepare(
          `SELECT package, placed_sha256 AS placed, skipped_seed_sha256 AS skipped,
          pending_seed_sha256 AS pending FROM profile_packages WHERE user_id = ? ORDER BY package`,
        )
        .all(START_USER),
    audits: () =>
      database
        .prepare<[], Record<string, unknown>>(
          'SELECT event_type, target, target_email, actor_email, details FROM audit_events ORDER BY id',
        )
        .all(),
    instance: () =>
      database.prepare('SELECT status, container_id, last_error FROM instances').all(),
    package: (name: string, value: Parameters<typeof daemon.profile.packages.set>[1]) =>
      daemon.profile.packages.set(name, value),
    start,
    /** This start's helper runs by script kind, in order. */
    helpers: () =>
      daemon.requests
        .slice(from)
        .filter(({ method, path }) => method === 'POST' && path.startsWith(HELPER_CREATE))
        .map(({ body }) => kind(body)),
    /** The start fails at `stage` before any network or employee container, without a code. */
    rejected: async (stage: string, signal?: AbortSignal) => {
      const error: unknown = await start(signal).catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(Error);
      const { message, cause } = error as Error;
      const prefix = `Container startup failed during ${stage}`;
      expect(message === prefix || message.startsWith(`${prefix};`), message).toBe(true);
      expect(JSON.stringify({ message, cause })).not.toMatch(/profile-(unrecognized|incompatible)/);
      expect(
        daemon.requests
          .slice(from)
          .filter(({ path }) => /networks\/create|name=dsh-team-u-|\/connect/.test(path)),
      ).toEqual([]);
      return message;
    },
    /** Run `action` for every Engine request while the current helper is of `wanted` kind. */
    during: (wanted: string, action: (request: StartupRequest) => void) => {
      let current = '';
      daemon.beforeRequest((request) => {
        if (request.method === 'POST' && request.path.startsWith(HELPER_CREATE))
          current = kind(request.body);
        if (current === wanted) action(request);
      });
    },
    stop: () => owner.stopUserContainer({ userId: START_USER, reason: 'admin' }),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Office-agents was placed at OLD, the seed is NEW and the copy still equals OLD. */
function upgraded(f: Fixture) {
  f.record('office-agents', placed(OLD));
  f.package(OFFICE, { seed: NEW, copy: { version: SEED_VERSION, sha256: OLD } });
}

/** Office-agents has a pending replacement to NEW. */
function interrupted(f: Fixture) {
  f.record('office-agents', pendingOver(OLD));
  f.package(OFFICE, { seed: NEW });
}

const failReplacement = (
  f: Fixture,
  override: string,
  reply: { status: number; document?: unknown },
) => {
  f.during('replace', ({ method, path }) => {
    if (method === 'POST' && path.startsWith(HELPER_CREATE))
      f.daemon.overrides.set(override, reply);
  });
};

it('keeps a synced start at one helper that measures and composes, passing the placed digests', async () => {
  const f = await fixture();

  expect(await f.start()).toMatchObject({ outcome: 'starting' });

  expect(f.helpers()).toEqual(['measure']);
  expect(scriptInput(f.daemon.requests, 'MEASURED_PACKAGES')).toEqual(
    CATALOG.map(({ package: name }) => ({ name, known: SYNCED_DIGEST })),
  );
  expect(f.records()).toEqual(rows());
  expect(f.audits()).toEqual(STARTED);
});

it('ignores and keeps a record of a package that is no longer in the catalog', async () => {
  const f = await fixture();
  f.record('retired-plugin', placed(OLD));

  expect(await f.start()).toMatchObject({ outcome: 'starting' });

  expect(f.helpers()).toEqual(['measure']);
  expect(scriptInput(f.daemon.requests, 'MEASURED_PACKAGES')).toHaveLength(CATALOG.length);
  expect(f.records()).toEqual(
    [...rows(), { package: 'retired-plugin', placed: OLD, skipped: null, pending: null }].sort(
      (left, right) => left.package.localeCompare(right.package),
    ),
  );
  expect(f.audits()).toEqual(STARTED);
});

it('replaces a package left as placed after the seed changed, auditing one replacement', async () => {
  const f = await fixture();
  upgraded(f);

  expect(await f.start()).toMatchObject({ outcome: 'starting' });

  expect(f.helpers()).toEqual(['measure', 'digest', 'replace', 'composition']);
  expect(scriptInput(f.daemon.requests, 'MEASURED_PACKAGES')).toContainEqual({
    name: OFFICE,
    known: OLD,
  });
  expect(scriptInput(f.daemon.requests, 'DIGESTED_PACKAGES')).toEqual([OFFICE]);
  expect(scriptInput(f.daemon.requests, 'REPLACED_PACKAGES')).toEqual([OFFICE]);
  expect(f.records()).toEqual(rows({ 'office-agents': { placed: NEW } }));
  expect(f.audits()).toEqual([synced('office-agents', 'replaced'), ...STARTED]);
});

it('commits the pending record before the replacement helper exists', async () => {
  const f = await fixture();
  upgraded(f);
  let seen: unknown;
  f.during('replace', ({ method, path }) => {
    if (method === 'POST' && path.startsWith(HELPER_CREATE)) seen = f.records();
  });

  await f.start();

  expect(seen).toEqual(rows({ 'office-agents': { placed: OLD, pending: NEW } }));
});

it('skips a package the employee changed once, and audits nothing for it on the next start', async () => {
  const f = await fixture();
  f.record('office-agents', placed(OLD));
  f.package(OFFICE, { seed: NEW, copy: { version: SEED_VERSION, sha256: OTHER } });

  await f.start();
  const first = f.helpers();
  await f.stop();
  await f.start();

  expect(first).toEqual(['measure', 'digest', 'composition']);
  expect(f.helpers()).toEqual(['measure', 'digest', 'composition']);
  expect(f.records()).toEqual(rows({ 'office-agents': { placed: OLD, skipped: NEW } }));
  expect(f.audits().filter((row) => row.event_type === 'instance.profile-synced')).toEqual([
    synced('office-agents', 'skipped'),
  ]);
});

it('skips a package without a record whose version differs, once and without a placed record', async () => {
  const f = await fixture();
  f.forget('dsh-better-sidebar');
  f.package(SIDEBAR, { copy: { version: '0.9.0', sha256: OTHER } });

  await f.start();
  const first = f.helpers();
  await f.stop();
  await f.start();

  expect(first).toEqual(['measure', 'composition']);
  expect(f.helpers()).toEqual(['measure', 'composition']);
  expect(f.records()).toEqual(
    rows({ 'dsh-better-sidebar': { placed: null, skipped: SYNCED_DIGEST } }),
  );
  expect(f.audits().filter((row) => row.event_type === 'instance.profile-synced')).toEqual([
    synced('dsh-better-sidebar', 'skipped'),
  ]);
});

it('skips a recorded package the employee uninstalled', async () => {
  const f = await fixture();
  f.record('dsh-better-sidebar', placed(OLD));
  f.package(SIDEBAR, { seed: NEW, copy: 'absent' });

  await f.start();

  expect(f.helpers()).toEqual(['measure', 'composition']);
  expect(f.records()).toEqual(rows({ 'dsh-better-sidebar': { placed: OLD, skipped: NEW } }));
  expect(f.audits()).toEqual([synced('dsh-better-sidebar', 'skipped'), ...STARTED]);
});

it('audits one skip and one replacement of the same start in catalog order', async () => {
  const f = await fixture();
  upgraded(f);
  f.record('dsh-better-sidebar', placed(OLD));
  f.package(SIDEBAR, { seed: NEW, copy: { version: SEED_VERSION, sha256: OTHER } });

  await f.start();

  expect(scriptInput(f.daemon.requests, 'DIGESTED_PACKAGES')).toEqual([SIDEBAR, OFFICE]);
  expect(f.records()).toEqual(
    rows({
      'dsh-better-sidebar': { placed: OLD, skipped: NEW },
      'office-agents': { placed: NEW },
    }),
  );
  expect(f.audits()).toEqual([
    synced('dsh-better-sidebar', 'skipped'),
    synced('office-agents', 'replaced'),
    ...STARTED,
  ]);
});

it('records every package of a new volume as placed in three helpers without audit', async () => {
  const f = await fixture();
  f.forget();

  await f.start();

  expect(f.helpers()).toEqual(['measure', 'digest', 'composition']);
  expect(scriptInput(f.daemon.requests, 'MEASURED_PACKAGES')).toEqual(
    CATALOG.map(({ package: name }) => ({ name, known: '' })),
  );
  expect(scriptInput(f.daemon.requests, 'DIGESTED_PACKAGES')).toEqual(
    CATALOG.map(({ package: name }) => name),
  );
  expect(f.records()).toEqual(rows());
  expect(f.audits()).toEqual(STARTED);
});

it('keeps pending after a failed replacement and replaces again on the next start', async () => {
  const f = await fixture();
  upgraded(f);
  failReplacement(f, `POST ${WAIT}`, { status: 200, document: { StatusCode: 1 } });

  await f.rejected('profile sync');
  const failed = { records: f.records(), audits: f.audits(), instance: f.instance() };
  f.daemon.overrides.clear();
  f.daemon.beforeRequest(() => undefined);
  await f.start();

  expect(failed).toEqual({
    records: rows({ 'office-agents': { placed: OLD, pending: NEW } }),
    audits: [],
    instance: [],
  });
  expect(f.helpers()).toEqual(['measure', 'replace', 'composition']);
  expect(f.records()).toEqual(rows({ 'office-agents': { placed: NEW } }));
  expect(f.audits()).toEqual([synced('office-agents', 'replaced'), ...STARTED]);
});

it('rejects as profile-unrecognized when a pending replacement fails again', async () => {
  const f = await fixture();
  interrupted(f);
  failReplacement(f, `POST ${WAIT}`, { status: 200, document: { StatusCode: 1 } });

  await f.rejected('profile sync');

  expect(f.helpers()).toEqual(['measure', 'replace']);
  expect(f.instance()).toEqual([{ status: 'error', container_id: null, last_error: UNRECOGNIZED }]);
  expect(f.audits()).toEqual([CODED]);
  expect(f.records()).toEqual(rows({ 'office-agents': { placed: OLD, pending: NEW } }));
});

it('codes a pending replacement whose start deadline expires after the helper started', async () => {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((duration) =>
    duration === 60_000 ? deadline.signal : timeout(duration),
  );
  const f = await fixture();
  interrupted(f);
  let replacing = false;
  f.during('replace', () => (replacing = true));
  f.beforeRequest((method, path, signal) => {
    if (replacing && method === 'POST' && path === WAIT) {
      deadline.abort();
      signal?.throwIfAborted();
    }
    return Promise.resolve(undefined);
  });

  await f.rejected('profile sync');

  expect(f.instance()).toEqual([{ status: 'error', container_id: null, last_error: UNRECOGNIZED }]);
  expect(f.audits()).toEqual([CODED]);
});

it('does not code a pending replacement whose deadline expires only during cleanup', async () => {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((duration) =>
    duration === 60_000 ? deadline.signal : timeout(duration),
  );
  const f = await fixture();
  interrupted(f);
  let replacing = false;
  f.during('replace', () => (replacing = true));
  f.beforeRequest((method, path) => {
    // The wait fails on the transport; the deadline ends only later, while cleanup runs.
    if (replacing && method === 'POST' && path === WAIT)
      return Promise.reject(new Error('socket hang up'));
    if (replacing && method === 'DELETE') deadline.abort();
    return Promise.resolve(undefined);
  });

  await f.rejected('profile sync');

  expect(deadline.signal.aborted).toBe(true);
  expect(f.instance()).toEqual([]);
  expect(f.audits()).toEqual([]);
  expect(f.records()).toEqual(rows({ 'office-agents': { placed: OLD, pending: NEW } }));
});

it.each([
  'refused start',
  'a deadline before start',
  'caller cancellation',
  'unconfirmed cleanup',
] as const)('does not code a pending replacement after %s', async (failure) => {
  // The caller's signal, or the start deadline when it expires before the helper started.
  const controller = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  if (failure === 'a deadline before start')
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((duration) =>
      duration === 60_000 ? controller.signal : timeout(duration),
    );
  const f = await fixture();
  interrupted(f);
  if (failure === 'refused start')
    failReplacement(f, `POST /containers/${START_HELPER}/start`, { status: 500 });
  if (failure === 'unconfirmed cleanup')
    failReplacement(f, `DELETE /containers/${START_HELPER}?force=true`, { status: 500 });
  let replacing = false;
  const aborted =
    failure === 'caller cancellation'
      ? `POST ${WAIT}`
      : failure === 'a deadline before start'
        ? `GET /containers/${START_HELPER}/json`
        : undefined;
  if (aborted !== undefined) f.during('replace', () => (replacing = true));
  f.beforeRequest((method, path, signal) => {
    if (replacing && `${method} ${path}` === aborted) {
      controller.abort();
      signal?.throwIfAborted();
    }
    return Promise.resolve(undefined);
  });

  const caller = failure === 'a deadline before start' ? undefined : controller.signal;
  const message = await f.rejected('profile sync', caller);

  expect(message.endsWith('managed composition cleanup failed')).toBe(
    failure === 'unconfirmed cleanup',
  );
  expect(f.instance()).toEqual([]);
  expect(f.audits()).toEqual([]);
  expect(f.records()).toEqual(rows({ 'office-agents': { placed: OLD, pending: NEW } }));
});

it.each([
  ['the profile', (f: Fixture) => (f.daemon.profile.recognized = false)],
  ['a measured package', (f: Fixture) => f.package(SIDEBAR, { copy: 'unrecognized' })],
  ['a manifest without pending', (f: Fixture) => f.package(SIDEBAR, { copy: 'manifest' })],
  [
    'a copy digest',
    (f: Fixture) => {
      f.record('dsh-better-sidebar', placed(OLD));
      f.package(SIDEBAR, { seed: NEW, copy: { version: SEED_VERSION, sha256: null } });
    },
  ],
  [
    'a pending package that is not a real directory',
    (f: Fixture) => {
      interrupted(f);
      f.package(OFFICE, { seed: NEW, copy: 'unrecognized' });
    },
  ],
])('rejects %s as unrecognized before any replacement', async (_label, arrange) => {
  const f = await fixture();
  upgraded(f);
  arrange(f);
  const records = f.records();

  await f.rejected('profile sync');

  expect(f.helpers()).not.toContain('replace');
  expect(f.instance()).toEqual([{ status: 'error', container_id: null, last_error: UNRECOGNIZED }]);
  expect(f.audits()).toEqual([CODED]);
  expect(f.records()).toEqual(records);
});

it('replaces a pending package whose package.json is unrecognized', async () => {
  const f = await fixture();
  interrupted(f);
  f.package(OFFICE, { seed: NEW, copy: 'manifest' });

  await f.start();

  expect(f.helpers()).toEqual(['measure', 'replace', 'composition']);
  expect(f.records()).toEqual(rows({ 'office-agents': { placed: NEW } }));
  expect(f.audits()).toEqual([synced('office-agents', 'replaced'), ...STARTED]);
});

it.each([
  [
    'the skip write',
    'measure',
    LOGS,
    (f: Fixture) => f.package(SIDEBAR, { seed: NEW, copy: 'absent' }),
    {},
  ],
  ['the pending commit', 'digest', LOGS, upgraded, {}],
  [
    'the placed write',
    'replace',
    LOGS,
    upgraded,
    { 'office-agents': { placed: OLD, pending: NEW } },
  ],
  [
    'the failure code',
    'replace',
    WAIT,
    interrupted,
    { 'office-agents': { placed: OLD, pending: NEW } },
  ],
] as const)(
  'writes nothing when the account changes before %s',
  async (_label, helper, path, arrange, expected) => {
    const f = await fixture();
    f.record('dsh-better-sidebar', placed(OLD));
    arrange(f);
    const before = f.records();
    f.during(helper, (request) => {
      if (request.path === path)
        f.database
          .prepare("UPDATE users SET email = 'renamed@example.test' WHERE id = ?")
          .run(START_USER);
      if (path === WAIT && request.method === 'POST' && request.path.startsWith(HELPER_CREATE))
        f.daemon.overrides.set(`POST ${WAIT}`, { status: 200, document: { StatusCode: 1 } });
    });

    await f.rejected('profile sync');

    expect(f.records()).toEqual(
      Object.keys(expected).length === 0
        ? before
        : rows({ 'dsh-better-sidebar': { placed: OLD }, ...expected }),
    );
    expect(f.audits()).toEqual([]);
    expect(f.instance()).toEqual([]);
  },
);

const measurementLine = (seeds: Record<string, string> = {}) =>
  JSON.stringify({
    recognized: true,
    packages: CATALOG.map(({ package: name }) => ({
      name,
      seed: seeds[name] ?? SYNCED_DIGEST,
      seedVersion: SEED_VERSION,
      copy: 'present',
      version: SEED_VERSION,
    })),
  });

it.each([
  ['no line break', 'garbage'],
  ['a non-measurement line', '{}\n'],
  ['packages out of order', `${measurementLine().replace(OFFICE, 'x').replace(SIDEBAR, OFFICE)}\n`],
])('fails the measurement with %s at managed composition, writing nothing', async (_l, text) => {
  const f = await fixture();
  f.daemon.overrides.set(`GET ${LOGS}`, { status: 200, bytes: stdoutFrame(text) });

  await f.rejected('managed composition');

  expect(f.records()).toEqual(rows());
  expect(f.audits()).toEqual([]);
  expect(f.instance()).toEqual([]);
});

it.each([
  ['copy digests', 'digest', '{}\n', rows({ 'office-agents': { placed: OLD } })],
  ['replacement output', 'replace', 'x', rows({ 'office-agents': { placed: OLD, pending: NEW } })],
])('fails invalid %s at profile sync without a code', async (_label, helper, text, expected) => {
  const f = await fixture();
  upgraded(f);
  f.during(helper, ({ method, path }) => {
    if (method === 'POST' && path.startsWith(HELPER_CREATE))
      f.daemon.overrides.set(`GET ${LOGS}`, { status: 200, bytes: stdoutFrame(text) });
  });

  await f.rejected('profile sync');

  expect(f.records()).toEqual(expected);
  expect(f.audits()).toEqual([]);
});

it('refuses a composition brought back with a measurement that still needs a replacement', async () => {
  const f = await fixture();
  const composition = JSON.stringify({
    skippedBundles: [],
    entries: [{ id: 'a', name: '@deepseek-ai/dsh-agent-preset', config: { id: 'a', plugins: [] } }],
    localePatch: [{ id: 'locale' }],
    bundles: [],
    clearedDefault: null,
  });
  const composed = `${measurementLine({ [OFFICE]: NEW })}\n${composition}`;
  f.daemon.overrides.set(`GET ${LOGS}`, { status: 200, bytes: stdoutFrame(composed) });

  await f.rejected('profile sync');

  expect(f.helpers()).toEqual(['measure']);
  expect(f.records()).toEqual(rows());
  expect(f.audits()).toEqual([]);
});

it('records profile-incompatible from the separate composition after the sync wrote records', async () => {
  const f = await fixture();
  f.forget();
  f.daemon.setComposition('{"profileIncompatible":true}');

  await f.rejected('managed composition');

  expect(f.helpers()).toEqual(['measure', 'digest', 'composition']);
  expect(f.records()).toEqual(rows());
  expect(f.instance()).toEqual([
    {
      status: 'error',
      container_id: null,
      last_error: 'profile-incompatible\nManaged composition rejected: incompatible DSH profile',
    },
  ]);
  expect(f.audits()).toEqual([audit('instance.start-failed', '{"code":"profile-incompatible"}')]);
});
