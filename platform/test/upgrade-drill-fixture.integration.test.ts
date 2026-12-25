import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertBackup,
  assertDrillData,
  assertRelease,
  assertScript,
  assertUpgradePair,
  composeVersions,
  matchesVersion,
  type Release,
} from './upgrade-drill-fixture.ts';
import type { PackageImage } from './offline-deployment-fixture.ts';

const images: PackageImage[] = (['platform', 'user', 'documentserver'] as const).map(
  (role, index) => ({
    role,
    tag: role + ':pkg',
    archive: 'images/' + role + '.tar',
    manifest: 'sha256:' + String(index + 1).repeat(64),
    config: 'sha256:' + String(index + 4).repeat(64),
  }),
);
const platform = 'sha256:' + '1'.repeat(64);
const server = 'sha256:' + '3'.repeat(64);
const user = 'sha256:' + '5'.repeat(64);
const deployed = {
  platform,
  user,
  documentserver: server,
  holder: platform,
  platformTag: 'platform:pkg',
  userTag: 'user:pkg',
  composeMatches: true,
  local: undefined,
};
const local = { ...deployed, platformTag: undefined, local: platform };

it('distinguishes a restored checkout from an unchanged new Compose file even for identical packages', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-drill-compose-'));
  const path = join(root, 'compose.yml');
  const packaged = Buffer.from('services: {}\n');
  try {
    writeFileSync(path, packaged);
    expect(() => {
      composeVersions(path, packaged, Buffer.from('not the deployed version'));
    }).toThrow('wrong initial Compose');
    expect(readFileSync(path)).toEqual(packaged);
    const versions = composeVersions(path, packaged, packaged);
    const marked = readFileSync(path);

    expect(marked.toString()).toMatch(/^services: \{\}\n\n# [^\n]+\n$/);
    expect(packaged.toString()).toBe('services: {}\n');
    expect(matchesVersion(versions, 'old', marked)).toBe(true);
    expect(matchesVersion(versions, 'old', packaged)).toBe(false);
    expect(matchesVersion(versions, 'new', marked)).toBe(false);
    expect(matchesVersion(versions, 'new', packaged)).toBe(true);
    expect(() => {
      composeVersions(path, marked);
    }).toThrow('indistinguishable Compose');
    expect(readFileSync(path)).toEqual(marked);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('release identity', () => {
  it('requires distinct releases with the same pinned Document Server member', () => {
    const next = images.map((item) =>
      item.role === 'documentserver'
        ? item
        : {
            ...item,
            tag: item.role + ':newer',
            manifest: 'sha256:' + '7'.repeat(64),
            config: 'sha256:' + '8'.repeat(64),
          },
    );

    expect(() => {
      assertUpgradePair(images, next);
    }).not.toThrow();
    for (const field of ['tag', 'manifest', 'config'] as const) {
      for (const index of [0, 1]) {
        const mixed = next.map((item, position) =>
          position === index ? { ...item, [field]: images[index]?.[field] } : item,
        );
        expect(() => {
          assertUpgradePair(images, mixed);
        }).toThrow('indistinguishable');
      }
    }
    const different = next.map((item) =>
      item.role === 'documentserver' ? { ...item, config: user } : item,
    );
    expect(() => {
      assertUpgradePair(images, different);
    }).toThrow('different Document Server');
  });
  it('accepts the pulled manifest or config ID, a checkout and its surviving local tag', () => {
    expect(() => {
      assertRelease(images, deployed);
    }).not.toThrow();
    expect(() => {
      assertRelease(images, local, 'stage2');
    }).not.toThrow();
    expect(() => {
      assertRelease(images, { ...deployed, local: user }, user);
    }).not.toThrow();
  });

  it.each<[string, Partial<Release>]>([
    ['platform', { platform: 'stale' }],
    ['holder', { holder: server }],
    ['Document Server', { documentserver: 'stale' }],
    ['employee', { user: 'stale' }],
    ['platform setting', { platformTag: undefined }],
    ['user setting', { userTag: 'other' }],
    ['compose', { composeMatches: false }],
  ])('refuses a mismatched %s after an upgrade', (_, fault) => {
    expect(() => {
      assertRelease(images, { ...deployed, ...fault });
    }).toThrow();
  });

  it('requires the local tag after switching versions and no image variable before', () => {
    expect(() => {
      assertRelease(images, deployed, user);
    }).toThrow();
    expect(() => {
      assertRelease(images, { ...deployed, local: platform }, user);
    }).toThrow();
    expect(() => {
      assertRelease(images, { ...deployed, local: platform }, 'stage2');
    }).toThrow();
  });
});

const old = {
  dataDir: '/drill/data',
  managedDir: '/drill/managed',
  tag: 'dsh-team-platform:local',
  id: platform,
  employee: 'a1b2c3d4e5f6',
};
const backup = {
  dataDir: '/drill/data',
  managedConfigDir: '/drill/managed',
  images: [{ role: 'platform', tag: old.tag, id: platform }],
  documentServerVolumes: [
    { mount: '/var/lib/onlyoffice' },
    { mount: '/var/log/onlyoffice' },
    { mount: '/var/www/onlyoffice/Data' },
  ],
  interrupted: [{ reason: '忙碌状态未知（平台早于忙碌检查）' }],
  volumes: ['home', 'work'].map((kind) => ({
    name: 'dsh-team-' + kind + '-a1b2c3d4e5f6',
    user: 'a1b2c3d4e5f6',
  })),
};
it('distinguishes the interruption from an idle backup and an empty deployment', () => {
  expect(() => {
    assertBackup(backup, old, true);
  }).not.toThrow();
  expect(() => {
    assertBackup({ ...backup, interrupted: [] }, old, false);
  }).not.toThrow();
  expect(() => {
    assertBackup({ ...backup, volumes: [] }, { ...old, employee: undefined }, true);
  }).not.toThrow();
});

it.each([
  { dataDir: '/other' },
  { managedConfigDir: '/other' },
  { images: [{ role: 'platform', tag: old.tag, id: user }] },
  { images: [{ role: 'platform', tag: 'other', id: platform }] },
  { interrupted: [] },
  { interrupted: [{ reason: '忙碌状态无法确认' }] },
  { documentServerVolumes: [] },
  { documentServerVolumes: [...backup.documentServerVolumes.slice(1), { mount: '/other' }] },
  { volumes: [] },
  { volumes: [...backup.volumes, { user: 'foreign', name: 'other' }] },
  { volumes: [...backup.volumes].reverse().map((v) => ({ ...v, user: 'foreign' })) },
])('rejects an incorrect or out-of-scope backup before any restore, case %#', (change) => {
  expect(() => {
    assertBackup({ ...backup, ...change }, old, true);
  }).toThrow();
});

it('rejects different employee data, Sessions or a database from the wrong version', () => {
  const expected = { sessions: ['first'], digest: 'digest', idleMinutes: 20 };
  expect(() => {
    assertDrillData(expected, expected);
  }).not.toThrow();
  for (const fault of [
    { sessions: [] },
    { sessions: ['first', 'other'] },
    { digest: 'changed' },
    { idleMinutes: 31 },
  ])
    expect(() => {
      assertDrillData(expected, { ...expected, ...fault });
    }).toThrow();
});

it('requires the exact refusal and never includes raw diagnostics in a failure', () => {
  const ok = { status: 0, stdout: '', stderr: '' };
  const refused = { status: 1, stdout: '', stderr: 'backup: 忙碌状态未知（平台早于忙碌检查）\n' };
  const damaged = { ...refused, stderr: 'restore: digest mismatch: platform-data.tar\n' };
  expect(() => {
    assertScript(ok);
  }).not.toThrow();
  expect(() => {
    assertScript(refused, 'early');
  }).not.toThrow();
  expect(() => {
    assertScript(damaged, 'damaged');
  }).not.toThrow();
  expect(() => {
    assertScript(ok, 'early');
  }).toThrow();
  expect(() => {
    assertScript(damaged, 'early');
  }).toThrow();
  expect(() => {
    assertScript(refused, 'damaged');
  }).toThrow();
  expect(() => {
    assertScript({ ...refused, error: new Error('private') }, 'early');
  }).toThrow();
  expect(() => {
    assertScript({ ...refused, status: null }, 'early');
  }).toThrow();
  expect(() => {
    assertScript({ ...damaged, stderr: 'private' });
  }).toThrow(/^script failed \(exit 1\)$/);
  expect(() => {
    assertScript({
      ...damaged,
      stderr: 'restore: content digest mismatch after unpacking private',
    });
  }).toThrow(/^script failed \(exit 1\): digest mismatch$/);
});
