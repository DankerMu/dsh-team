import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { OfflineVolumeFailure } from './offline-volumes-fixture.ts';
import {
  assertBackup,
  assertDrillData,
  assertRelease,
  assertScript,
  assertUpgradePair,
  composeVersions,
  matchesVersion,
  drillStep,
  withDrillCleanup,
  waitForIdleDeployment,
  type Release,
} from './upgrade-drill-fixture.ts';
import type { PackageImage } from './offline-deployment-fixture.ts';

it('reports both failed steps and no raw credential, script output or path', async () => {
  const primary = () =>
    drillStep('backup', () => {
      assertScript({
        status: 1,
        stdout: 'private',
        stderr: 'backup: user@private\t状态未知\nbackup: 忙碌或状态未知，什么都没有停止；extra\n',
      });
    });
  const cleanup = () =>
    drillStep('cleanup', () => {
      throw new AggregateError(
        [new OfflineVolumeFailure('volume inventory changed'), new Error('private')],
        'private',
      );
    });

  const logged = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  try {
    await expect(withDrillCleanup(primary, cleanup)).rejects.toThrow(
      /^upgrade drill failed at backup: script failed \(exit 1\): busy or unknown; upgrade drill failed at cleanup: volume inventory changed$/,
    );
    const lines = logged.mock.calls.map(([line]) => String(line)).join('');
    expect(lines).toContain('script failed (exit 1): busy or unknown');
    expect(lines).toContain('volume inventory changed');
    expect(lines).not.toContain('private');
  } finally {
    logged.mockRestore();
  }
});

it.each(['none', 'action', 'cleanup'])(
  'runs cleanup once and exposes only the stage when %s fails',
  async (fault) => {
    const reached: string[] = [];
    const task = (name: string) => () =>
      drillStep(name, () => {
        reached.push(name);
        if (name === fault) throw new Error('secret');
      });

    const result = withDrillCleanup(task('action'), task('cleanup'));

    if (fault === 'none') await result;
    else await expect(result).rejects.toThrow(new Error(`upgrade drill failed at ${fault}`));
    expect(reached).toEqual(['action', 'cleanup']);
  },
);

describe('new package backup admission', () => {
  const idle = { status: 0, stdout: '', stderr: '' };
  const clock = () => {
    const state = { ms: 0 };
    return {
      now: () => state.ms,
      wait: (ms: number) => {
        state.ms += ms;
        return Promise.resolve();
      },
    };
  };
  it.each([0, 2])(
    'confirms an empty successful busy response after %i busy samples',
    async (count) => {
      const time = clock();
      const calls: string[][] = [];

      await waitForIdleDeployment((args) => {
        calls.push([...args]);
        return calls.length <= count ? { ...idle, status: 1, stdout: 'busy' } : idle;
      }, time);

      expect(time.now()).toBe(count * 5_000);
      expect(calls).toEqual(
        Array(count + 1).fill([
          'exec',
          'dsh-team-platform',
          'node',
          'platform/dist/cli.js',
          'busy',
        ]),
      );
    },
  );
  it.each([
    { status: 1 },
    { status: null },
    { status: 0, stdout: '\n' },
    { status: 0, stderr: 'unknown' },
    { error: new Error('private') },
  ])('does not accept unanswered or ambiguous busy probe %#', async (failure) => {
    const time = clock();

    const result = waitForIdleDeployment(() => ({ ...idle, ...failure }), time);

    await expect(result).rejects.toThrow('busy did not confirm idle');
    expect(time.now()).toBe(120_000);
  });
});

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

it.each([
  ['id\tprivate\t状态未知\n', 'unknown state'],
  ['id\tprivate\t编辑器打开\n', 'open editor'],
  ['id\tprivate\t回合运行中\n', 'active turn'],
  ['private', 'unconfirmed probe'],
])('classifies a failed busy probe without disclosing the row %#', async (stdout, reason) => {
  let ms = 0;
  const time = {
    now: () => ms,
    wait: (duration: number) => {
      ms += duration;
      return Promise.resolve();
    },
  };
  const result = waitForIdleDeployment(() => ({ status: 1, stdout, stderr: '' }), time);

  await expect(result).rejects.toThrow(new Error('busy did not confirm idle: ' + reason));
});

it('bounds a stalled probe by the remaining budget and rejects a late empty answer', async () => {
  let ms = 0;
  const durations: number[] = [];
  const time = {
    now: () => ms,
    wait: (duration: number) => {
      ms += duration;
      return Promise.resolve();
    },
  };
  const result = waitForIdleDeployment((_args, timeout) => {
    durations.push(timeout);
    ms += timeout + 1;
    return { status: ms > 120_000 ? 0 : 1, stdout: '', stderr: '' };
  }, time);

  await expect(result).rejects.toThrow('busy did not confirm idle');
  expect(durations).toEqual([30_000, 30_000, 30_000, 14_997]);
});
