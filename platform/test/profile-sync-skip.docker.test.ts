import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { runNetworkAcceptance } from './container-start-docker-fixture.ts';
import {
  deleteRecord,
  expectAudits,
  PYTHON_TREE,
  records,
  runSyncScenario,
  withRecord,
} from './profile-sync-docker-fixture.ts';
import type { SyncScenario } from './profile-sync-docker-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';

// The digest "another image's copy" was placed with: lower-case hex (migration 10's CHECK), never
// a seed digest of this image; each scenario asserts that against the S it is compared with.
const OLD = '0123456789abcdef'.repeat(4);
const SIDEBAR = 'profiles/web/node_modules/dsh-better-sidebar';
const KNOWLEDGE = 'profiles/web/node_modules/@dsh-team/knowledge-base';
const NOTE = 'profile-sync-employee-note.txt';
const NOTE_BODY = 'an employee edit the profile sync must keep\n';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** A new regular file at the sidebar copy's root, as the employee would leave it. */
const NOTE_SCRIPT = String.raw`${PYTHON_TREE}
path = MODULES + '/dsh-better-sidebar/' + ${JSON.stringify(NOTE)}
with open(path, 'x', encoding='utf-8') as handle:
    handle.write(${JSON.stringify(NOTE_BODY)})
print(json.dumps({'uid': os.geteuid(), 'note': entry(path)}))
`;

/** The sidebar copy's `version` one patch higher; every other field and file stays. */
const VERSION_SCRIPT = String.raw`${PYTHON_TREE}
path = MODULES + '/dsh-better-sidebar/package.json'
with open(path, encoding='utf-8') as handle:
    original = json.load(handle)
before = original['version']
parts = before.split('.')
if len(parts) != 3 or not all(part.isdigit() for part in parts):
    raise SystemExit('Unexpected sidebar version shape')
changed = dict(original)
changed['version'] = '.'.join(parts[:2] + [str(int(parts[2]) + 1)])
with open(path, 'w', encoding='utf-8') as handle:
    json.dump(changed, handle, ensure_ascii=False, indent=2)
    handle.write('\n')
with open(path, encoding='utf-8') as handle:
    written = json.load(handle)
def others(value):
    return {key: item for key, item in value.items() if key != 'version'}
print(json.dumps({'uid': os.geteuid(), 'before': before, 'after': written['version'],
                  'seedVersion': version(SEED + '/dsh-better-sidebar'),
                  'othersKept': others(written) == others(original),
                  'keysKept': list(written) == list(original)}))
`;

/**
 * A file-system simulation of uninstalling the knowledge base (offline, `pnpm remove` has no
 * basis; DSH's plugin management is not used): its copy is deleted and it is dropped from the
 * profile's `dependencies` and `dsh.profile.bundles`, nothing else of the manifest changes.
 */
const UNINSTALL_SCRIPT = String.raw`${PYTHON_TREE}
NAME = '@dsh-team/knowledge-base'
path = WEB + '/package.json'
with open(path, encoding='utf-8') as handle:
    original = json.load(handle)
def listed(value):
    return {'dependency': NAME in value['dependencies'],
            'bundle': NAME in value['dsh']['profile']['bundles']}
changed = json.loads(json.dumps(original))
changed['dependencies'].pop(NAME, None)
changed['dsh']['profile']['bundles'] = [
    bundle for bundle in changed['dsh']['profile']['bundles'] if bundle != NAME]
shutil.rmtree(MODULES + '/' + NAME)
with open(path, 'w', encoding='utf-8') as handle:
    json.dump(changed, handle, ensure_ascii=False, indent=2)
    handle.write('\n')
with open(path, encoding='utf-8') as handle:
    written = json.load(handle)
print(json.dumps({'uid': os.geteuid(), 'before': listed(original), 'after': listed(written),
                  'othersKept': written == changed,
                  'removed': not os.path.lexists(MODULES + '/' + NAME)}))
`;

/** "The platform last placed another image's copy": the record's placed digest becomes OLD. */
function placeOld({ database, userId, seed }: SyncScenario, id: string): void {
  expect(OLD).toMatch(/^[0-9a-f]{64}$/);
  expect(OLD).not.toBe(seed(id));
  expect(
    database
      .prepare('UPDATE profile_packages SET placed_sha256=? WHERE user_id=? AND package=?')
      .run(OLD, userId, id).changes,
  ).toBe(1);
}

/**
 * Two starts after the premise: both ready with `kinds`, one `skipped` audit for `id` and the
 * same records `expected` after each; `afterFirst` checks the stopped volume in between.
 */
async function twoSkippingStarts(
  scenario: SyncScenario,
  id: string,
  kinds: readonly string[],
  expected: readonly Record<string, unknown>[],
  afterFirst: () => Promise<void>,
) {
  const skipped = [{ package: id, outcome: 'skipped' }];
  const first = await scenario.start();
  expect(first.kinds).toEqual(kinds);
  expectAudits(scenario, 'instance.profile-synced', skipped);
  expect(records(scenario.database, scenario.userId)).toEqual(expected);
  await scenario.stop();
  await afterFirst();
  const second = await scenario.start();
  expect(second.kinds).toEqual(kinds);
  expectAudits(scenario, 'instance.profile-synced', skipped);
  expect(records(scenario.database, scenario.userId)).toEqual(expected);
  await scenario.stop();
  return {
    helpers: { fresh: scenario.freshKinds, first: first.kinds, second: second.kinds },
    audits: skipped.length,
    recordsMatch: true,
  };
}

/** Scenario A: a record that differs from the seed and an edited copy; the edit is kept. */
function editedScenario(lifecycle: UserImageLifecycle): Promise<string> {
  return runSyncScenario(lifecycle, 'profile-sync-skip-edited', async (scenario) => {
    const id = 'dsh-better-sidebar';
    expect(await scenario.probe(NOTE_SCRIPT, 'write')).toEqual({
      uid: 1001,
      note: ['f', sha256(NOTE_BODY)],
    });
    placeOld(scenario, id);
    expect(await scenario.snapshot(`${SIDEBAR}/${NOTE}`)).toEqual({
      root: ['f', sha256(NOTE_BODY)],
      tree: null,
      entries: null,
    });
    const before = await scenario.snapshot(SIDEBAR);
    const expected = withRecord(scenario, id, {
      placed_sha256: OLD,
      skipped_seed_sha256: scenario.seed(id),
      pending_seed_sha256: null,
    });
    // The copy no longer equals the record (OLD), so its digest is computed and it is skipped.
    const readback = await twoSkippingStarts(
      scenario,
      id,
      ['measure', 'digest', 'composition'],
      expected,
      async () => {
        expect(await scenario.snapshot(SIDEBAR)).toEqual(before);
      },
    );
    return JSON.stringify({ ...readback, packageUnchanged: true });
  });
}

/** Scenario B: no record and a copy of another version; the copy is left as it is. */
function versionScenario(lifecycle: UserImageLifecycle): Promise<string> {
  return runSyncScenario(lifecycle, 'profile-sync-skip-version', async (scenario) => {
    const id = 'dsh-better-sidebar';
    const bumped = await scenario.probe(VERSION_SCRIPT, 'bump');
    expect(bumped).toMatchObject({ uid: 1001, othersKept: true, keysKept: true });
    expect(bumped.before).toBe(bumped.seedVersion);
    expect(typeof bumped.after).toBe('string');
    expect(bumped.after).not.toBe(bumped.before);
    deleteRecord(scenario, id);
    const before = await scenario.snapshot(SIDEBAR);
    const expected = withRecord(scenario, id, {
      placed_sha256: null,
      skipped_seed_sha256: scenario.seed(id),
      pending_seed_sha256: null,
    });
    // A version other than the seed's decides the skip without a copy digest.
    const readback = await twoSkippingStarts(
      scenario,
      id,
      ['measure', 'composition'],
      expected,
      async () => {
        expect(await scenario.snapshot(SIDEBAR)).toEqual(before);
      },
    );
    return JSON.stringify({ ...readback, packageUnchanged: true });
  });
}

/**
 * Scenario C: a record and an uninstalled copy; nothing is put back. The package is the knowledge
 * base, not the sidebar of the spec's example: the decision does not depend on the package, and
 * only the knowledge base can be absent and still start, as in the `employee` state (no setting
 * row) the managed overlay neither inserts nor configures it and no runtime code references it,
 * while the always-inserted office-hints client depends on the sidebar.
 */
function uninstalledScenario(lifecycle: UserImageLifecycle): Promise<string> {
  return runSyncScenario(lifecycle, 'profile-sync-skip-uninstalled', async (scenario) => {
    const id = 'knowledge-base';
    expect(await scenario.probe(UNINSTALL_SCRIPT, 'uninstall')).toEqual({
      uid: 1001,
      before: { dependency: true, bundle: true },
      after: { dependency: false, bundle: false },
      othersKept: true,
      removed: true,
    });
    placeOld(scenario, id);
    const absent = { root: null, tree: null, entries: null };
    expect(await scenario.snapshot(KNOWLEDGE)).toEqual(absent);
    const expected = withRecord(scenario, id, {
      placed_sha256: OLD,
      skipped_seed_sha256: scenario.seed(id),
      pending_seed_sha256: null,
    });
    // The profile package.json after the DSH run is DSH's; only the copy's absence is checked.
    const readback = await twoSkippingStarts(
      scenario,
      id,
      ['measure', 'composition'],
      expected,
      async () => {
        expect(await scenario.snapshot(KNOWLEDGE)).toEqual(absent);
      },
    );
    return JSON.stringify({ ...readback, packageAbsent: true });
  });
}

const skipReadback = (kinds: readonly string[], fact: string) => (summary: string) => {
  expect(JSON.parse(summary)).toEqual({
    helpers: { fresh: ['measure', 'digest', 'composition'], first: kinds, second: kinds },
    audits: 1,
    recordsMatch: true,
    [fact]: true,
  });
};

it('skips a preinstalled package the employee edited after another image placed it', async () => {
  await runNetworkAcceptance(
    editedScenario,
    'profile sync skip edited',
    skipReadback(['measure', 'digest', 'composition'], 'packageUnchanged'),
  );
});

it('skips an unrecorded preinstalled package of another version on an old volume', async () => {
  await runNetworkAcceptance(
    versionScenario,
    'profile sync skip version',
    skipReadback(['measure', 'composition'], 'packageUnchanged'),
  );
});

it('skips a recorded preinstalled package the employee uninstalled', async () => {
  await runNetworkAcceptance(
    uninstalledScenario,
    'profile sync skip uninstalled',
    skipReadback(['measure', 'composition'], 'packageAbsent'),
  );
});
