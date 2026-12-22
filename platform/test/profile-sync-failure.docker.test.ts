import { expect, it } from 'vitest';
import {
  record,
  runNetworkAcceptance,
  startDockerInstance,
} from './container-start-docker-fixture.ts';
import { isAbsentResource } from './docker-command.ts';
import {
  AUTHORITY,
  deleteRecord,
  expectAudits,
  instanceRpc,
  OFFICE_PRESETS,
  officePresets,
  PYTHON_TREE,
  records,
  runSyncScenario,
  withRecord,
} from './profile-sync-docker-fixture.ts';
import type { SyncScenario } from './profile-sync-docker-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';

const SYNC_FAILURE = 'Container startup failed during profile sync';
// Written down independently of start-failure.ts: the code line, then the fixed text.
const UNRECOGNIZED_ERROR =
  'profile-unrecognized\nProfile sync rejected: unrecognized preinstalled package shape';
const OFFICE = 'profiles/web/node_modules/@dsh-team/office-agents';
// In the home volume outside profiles/, reached from the office path's own directory.
const DECOY = 'profile-sync-decoy';
const LINK = '../../../../profile-sync-decoy';
const HELD = 'profile-sync-root-owned';
const HELD_FILE = 'held.txt';

/**
 * The office copy moves whole to the decoy, a complete seed-equal package, and a relative
 * symlink to it takes the copy's place.
 */
const DECOY_SCRIPT = String.raw`${PYTHON_TREE}
live = MODULES + '/' + PACKAGE
decoy = '/data/home/' + ${JSON.stringify(DECOY)}
os.rename(live, decoy)
os.symlink(${JSON.stringify(LINK)}, live)
print(json.dumps({'uid': os.geteuid(), 'link': os.readlink(live),
                  'resolves': os.path.realpath(live) == os.path.realpath(decoy), 'decoyRoot': entry(decoy),
                  'decoyEqualsSeed': tree(decoy) == tree(SEED + '/' + PACKAGE)}))
`;

/**
 * Run as root: `hold` leaves a root-owned 0755 directory with a 0644 file in the office copy;
 * `release` gives it back to uid1001 recursively, leaving its removal to the replacement.
 */
const HELD_SCRIPT = String.raw`${PYTHON_TREE}
held = MODULES + '/' + PACKAGE + '/' + ${JSON.stringify(HELD)}
inner = held + '/' + ${JSON.stringify(HELD_FILE)}
if sys.argv[1] == 'hold':
    os.mkdir(held)
    os.chmod(held, 0o755)
    with open(inner, 'x', encoding='utf-8') as handle:
        handle.write('kept until the replacement removes it')
    os.chmod(inner, 0o644)
elif sys.argv[1] == 'release':
    for directory, _, files in os.walk(held):
        os.lchown(directory, 1001, 1001)
        for name in files:
            os.lchown(directory + '/' + name, 1001, 1001)
else:
    raise SystemExit('Unexpected phase')
def owner(path):
    info = os.lstat(path)
    return [info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)]
print(json.dumps({'uid': os.geteuid(), 'directory': owner(held), 'file': owner(inner)}))
`;

const OFFICE_SCRIPT = String.raw`${PYTHON_TREE}
print(json.dumps(office(), sort_keys=True))
`;

function instanceRow({ database, userId }: SyncScenario): Record<string, unknown> {
  return record(database.prepare('SELECT * FROM instances WHERE user_id=?').get(userId));
}

/**
 * A start the orchestrator rejects during the profile sync: its helper kinds in order. A
 * failed start creates no network, so there is no start window to read.
 */
async function rejectedStart(scenario: SyncScenario): Promise<string[]> {
  const from = scenario.events.length;
  const outcome = await startDockerInstance(
    scenario.owner,
    scenario.lifecycle,
    scenario.userId,
    AUTHORITY,
  ).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(outcome).toBeInstanceOf(Error);
  expect(outcome).toHaveProperty('message', SYNC_FAILURE);
  const slice = scenario.events.slice(from);
  expect(slice.filter(({ kind }) => kind === 'network')).toEqual([]);
  return slice.map(({ kind }) => kind);
}

/** No user container, no user network and no managed-composition helper left behind. */
async function expectNoInstanceResources({ lifecycle, userId }: SyncScenario): Promise<void> {
  for (const [kind, name] of [
    ['container', `dsh-team-u-${userId}`],
    ['network', `dsh-team-net-${userId}`],
  ] as const)
    expect(
      isAbsentResource(await lifecycle.commandAsync([kind, 'inspect', name], 15_000), kind, name),
    ).toBe(true);
  const listed = await lifecycle.commandAsync(
    [
      'ps',
      '-a',
      '--filter',
      `label=dsh-team.user=${userId}`,
      '--filter',
      'label=dsh-team.role=managed-composition',
      '--format',
      '{{.ID}}',
      '--no-trunc',
    ],
    30_000,
  );
  expect(listed.status).toBe(0);
  expect(listed.error).toBeUndefined();
  expect(listed.stdout.trim()).toBe('');
}

/**
 * Scenario D: a symlinked package directory is an unrecognized profile. Had any step followed
 * the link, the seed-equal decoy would make the package present and synced and the start would
 * not be rejected. That the decoy is not even read cannot be observed on a real volume; the
 * unit cases of profile-sync-scripts.test.ts carry that.
 */
function symlinkScenario(lifecycle: UserImageLifecycle): Promise<string> {
  return runSyncScenario(lifecycle, 'profile-sync-failure-symlink', async (scenario) => {
    expect(await scenario.probe(DECOY_SCRIPT, 'link')).toEqual({
      uid: 1001,
      link: LINK,
      resolves: true,
      decoyRoot: ['d', ''],
      decoyEqualsSeed: true,
    });
    const link = await scenario.snapshot(OFFICE);
    expect(link).toEqual({
      root: ['l', Buffer.from(LINK).toString('hex')],
      tree: null,
      entries: null,
    });
    const decoy = await scenario.snapshot(DECOY);
    expect(decoy.root).toEqual(['d', '']);

    const kinds = await rejectedStart(scenario);
    expect(kinds).toEqual(['measure']);
    expect(instanceRow(scenario)).toMatchObject({
      status: 'error',
      container_id: null,
      last_error: UNRECOGNIZED_ERROR,
    });
    expectAudits(scenario, 'instance.start-failed', [{ code: 'profile-unrecognized' }]);
    expectAudits(scenario, 'instance.profile-synced', []);
    expect(records(scenario.database, scenario.userId)).toEqual(scenario.placed);
    await expectNoInstanceResources(scenario);
    expect(await scenario.snapshot(OFFICE)).toEqual(link);
    expect(await scenario.snapshot(DECOY)).toEqual(decoy);
    return JSON.stringify({
      helpers: { fresh: scenario.freshKinds, rejected: kinds },
      startFailedAudits: 1,
      syncAudits: 0,
      instanceError: true,
      recordsUnchanged: true,
      noInstanceResources: true,
      linkAndDecoyUnchanged: true,
    });
  });
}

/** The second start's retried replacement: one audit, the seed copy, ten office presets. */
async function retriedStart(scenario: SyncScenario) {
  const retried = await scenario.start();
  expect(retried.kinds).toEqual(['measure', 'replace', 'composition']);
  expectAudits(scenario, 'instance.profile-synced', [
    { package: 'office-agents', outcome: 'replaced' },
  ]);
  expect(records(scenario.database, scenario.userId)).toEqual(scenario.placed);
  const rpc = await instanceRpc(
    scenario.lifecycle,
    scenario.database,
    scenario.userId,
    retried.containerId,
  );
  expect(await officePresets(rpc)).toEqual(OFFICE_PRESETS);
  await scenario.stop();
  const office = await scenario.probe(OFFICE_SCRIPT, 'read');
  expect(office.live).toEqual(office.seed);
  expect(office.liveRoot).toEqual(['d', '']);
  expect(record(office.live)[HELD]).toBeUndefined();
  expect(office.foreign).toEqual([]);
  return retried.kinds;
}

/**
 * Scenario E: no record, the seed's version, other content, so the office copy is replaced; a
 * root-owned directory in it stops the uid1001 replacement before it deletes anything (its
 * chmod gets EPERM). The pending record makes the next start replace again, without a digest.
 */
function interruptedScenario(lifecycle: UserImageLifecycle): Promise<string> {
  return runSyncScenario(lifecycle, 'profile-sync-failure-interrupted', async (scenario) => {
    const id = 'office-agents';
    expect(await scenario.probe(HELD_SCRIPT, 'hold', '0')).toEqual({
      uid: 0,
      directory: [0, 0, 0o755],
      file: [0, 0, 0o644],
    });
    deleteRecord(scenario, id);
    expect(await scenario.snapshot(`${OFFICE}/${HELD}`)).toMatchObject({
      root: ['d', ''],
      entries: 1,
    });
    const before = await scenario.snapshot(OFFICE);
    const row = instanceRow(scenario);

    const failed = await rejectedStart(scenario);
    expect(failed).toEqual(['measure', 'digest', 'replace']);
    expect(records(scenario.database, scenario.userId)).toEqual(
      withRecord(scenario, id, {
        placed_sha256: null,
        skipped_seed_sha256: null,
        pending_seed_sha256: scenario.seed(id),
      }),
    );
    expectAudits(scenario, 'instance.profile-synced', []);
    // An ordinary start failure: no failure code, no audit, the instance row as it was.
    expectAudits(scenario, 'instance.start-failed', []);
    expect(instanceRow(scenario)).toEqual(row);
    await expectNoInstanceResources(scenario);
    expect(await scenario.snapshot(OFFICE)).toEqual(before);

    expect(await scenario.probe(HELD_SCRIPT, 'release', '0')).toEqual({
      uid: 0,
      directory: [1001, 1001, 0o755],
      file: [1001, 1001, 0o644],
    });
    const retried = await retriedStart(scenario);

    const synced = await scenario.start();
    expect(synced.kinds).toEqual(['measure']);
    expectAudits(scenario, 'instance.profile-synced', [{ package: id, outcome: 'replaced' }]);
    expect(records(scenario.database, scenario.userId)).toEqual(scenario.placed);
    await scenario.stop();
    return JSON.stringify({
      helpers: { fresh: scenario.freshKinds, failed, retried, synced: synced.kinds },
      syncAudits: 1,
      officePresets: OFFICE_PRESETS.length,
      pendingKept: true,
      noInstanceResources: true,
      packageEqualsSeed: true,
    });
  });
}

it('rejects a symlinked preinstalled package directory as an unrecognized profile', async () => {
  await runNetworkAcceptance(symlinkScenario, 'profile sync symlink', (summary) => {
    expect(JSON.parse(summary)).toEqual({
      helpers: { fresh: ['measure', 'digest', 'composition'], rejected: ['measure'] },
      startFailedAudits: 1,
      syncAudits: 0,
      instanceError: true,
      recordsUnchanged: true,
      noInstanceResources: true,
      linkAndDecoyUnchanged: true,
    });
  });
});

it('keeps the pending record of an interrupted replacement and replaces again next start', async () => {
  await runNetworkAcceptance(interruptedScenario, 'profile sync interrupted', (summary) => {
    expect(JSON.parse(summary)).toEqual({
      helpers: {
        fresh: ['measure', 'digest', 'composition'],
        failed: ['measure', 'digest', 'replace'],
        retried: ['measure', 'replace', 'composition'],
        synced: ['measure'],
      },
      syncAudits: 1,
      officePresets: 10,
      pendingKept: true,
      noInstanceResources: true,
      packageEqualsSeed: true,
    });
  });
});
