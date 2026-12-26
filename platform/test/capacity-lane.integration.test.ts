import { expect, it } from 'vitest';
import { existsSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  offlineArguments,
  offlineFailures,
  preparedPackages,
} from '../../scripts/vps-lane-offline.mjs';
import { capacitySelected, writeCounts } from '../../scripts/vps-lane-remote.mjs';
import { CASE_MS, tools } from './vps-lane-fixture.ts';
import {
  OFFLINE_TEST,
  offlineSummary,
  summaryText,
  useOfflineLanes,
} from './vps-lane-offline-fixture.ts';

const args = ['sample', '-', '1'.repeat(40), 'main'];
it('recognizes only a trailing explicit capacity selection', () => {
  expect(offlineArguments([...args, '--capacity'])).toEqual({
    label: 'sample',
    old: null,
    sha: args[2],
    branch: 'main',
    capacity: true,
  });
  expect(offlineArguments(args)).not.toHaveProperty('capacity');
});

const fixture = useOfflineLanes();
const file = 'platform/test/capacity.offline.test.ts';
const selected = { file, passed: 1, failed: 0, skipped: 0 };

it.each([
  ['extra', ['main', '--extra'], 2],
  ['twice', ['main', '--capacity', '--capacity'], 2],
  ['misplaced', ['--capacity', 'main'], 2],
  ['missing-test', ['main', '--capacity'], 1],
] as const)(
  'rejects %s before packing, claiming or contacting the host',
  async (label, tail, status) => {
    const lane = await fixture();
    writeFileSync(join(lane.repo, file), 'export {};');
    const result = await lane.lane('lane:vps:offline', [label, '-', lane.sha, ...tail]);

    expect(result.status).toBe(status);
    expect(result.stderr).toContain(status === 1 ? file : '[--capacity]');
    expect(lane.calls()).toEqual([]);
    expect(existsSync(lane.runDir(label))).toBe(false);
  },
  CASE_MS,
);

it.each([true, false])(
  'binds the selection %s to the reviewed upload and summary',
  async (enabled) => {
    const lane = await fixture({ files: { [file]: 'export {};' } });
    await lane.scenario((s) => {
      s.offlineReport = [
        { file: OFFLINE_TEST, statuses: ['passed'] },
        { file, statuses: [enabled ? 'passed' : 'skipped'] },
      ];
    });
    const result = await lane.lane('lane:vps:offline', [
      'sample',
      '-',
      lane.sha,
      'main',
      ...(enabled ? ['--capacity'] : []),
    ]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const summary = offlineSummary(lane, 'sample');
    const root = summary.remoteRoot;
    expect(capacitySelected(root, lane.sha)).toBe(enabled);
    expect(() => capacitySelected(root, '5'.repeat(40))).toThrow();
    expect(tools(lane, 'offline-pack')).toHaveLength(1);
    if (enabled) {
      expect(summary).toMatchObject({ capacity: true, prepare: { capacity: true } });
      expect(summaryText(lane, 'sample')).toContain('capacity selected');
      const counts = join(root, 'test-offline-counts.json');
      writeFileSync(
        join(root, 'test-offline-report.json'),
        JSON.stringify({
          testResults: [
            {
              name: join(root, 'source', file),
              assertionResults: [{ status: 'passed' }, { status: 'unrecognized' }],
            },
          ],
        }),
      );
      rmSync(counts);
      writeCounts(root);
      expect(existsSync(counts)).toBe(false);
      expect(offlineFailures(summary)).toEqual([]);
      for (const rows of [
        [],
        [selected, selected],
        [{ ...selected, passed: 0 }],
        [{ ...selected, failed: 1 }],
        [{ ...selected, skipped: 1 }],
        [{ ...selected, passed: 2 }],
        [{ ...selected, file: 'other/' + file }],
      ]) {
        expect(
          offlineFailures({
            ...summary,
            offline: { ...summary.offline, counts: [{ ...selected, file: OFFLINE_TEST }, ...rows] },
          }),
        ).toContain('offline-capacity');
      }
      expect(
        offlineFailures({ ...summary, prepare: { ...summary.prepare, capacity: undefined } }),
      ).toContain('offline-capacity');
    } else {
      expect(
        offlineFailures({ ...summary, offline: { ...summary.offline, counts: [selected] } }),
      ).toContain('offline-capacity');
      expect(summary).not.toHaveProperty('capacity');
      expect(summary.prepare).not.toHaveProperty('capacity');
    }
    const meta = join(root, 'lane.json');
    const parsed = JSON.parse(readFileSync(meta, 'utf8')) as Record<string, unknown>; // test data
    writeFileSync(meta, JSON.stringify({ ...parsed, capacity: !enabled }));
    expect(() => capacitySelected(root, lane.sha)).toThrow();
  },
  CASE_MS,
);

it.each([
  [true, undefined],
  [true, 'true'],
  [true, false],
  [undefined, true],
] as const)('rejects local selection %s when prepare reports %s', (local, remote) => {
  const digest = 'a'.repeat(64);
  const packages = { new: { manifestSha256: digest, sha12: '1'.repeat(12) }, old: null };
  const result = preparedPackages(
    JSON.stringify({ packages: { new: digest, old: null }, capacity: remote }),
    packages,
    local,
  );
  expect(result.record.verified).toBe(false);
  expect(result.reason).toContain('capacity');
});
