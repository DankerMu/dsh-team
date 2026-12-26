// The actual vitest registration boundary. No deployment or fee-bearing work can
// precede the hashed upload check or happen while the capacity case is skipped.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CAPACITY, INTERFACE, capacitySource } from '../../scripts/offline-capacity-source.mjs';
import { capacitySelected, sha256File } from '../../scripts/vps-lane-remote.mjs';
import { administer } from './offline-admin-fixture.ts';
import {
  admitOfflineHost,
  readOfflinePackages,
  type OfflineBoundary,
} from './offline-deployment-fixture.ts';
import { runPty } from './cli-process-fixture.ts';
import { capacityCleanup, inspectPlatform, runCapacityCases } from './capacity-run.ts';
import { CAPACITY_FILE, requireProof, verifiedReceipt } from './capacity-receipt.ts';
import { record } from './docker-cleanup.ts';

export function reviewedScript(source: string, head: string): Buffer {
  requireProof(/^[0-9a-f]{40}$/.test(head), 'invalid-head');
  const blob = (path: string) => {
    const result = spawnSync('git', ['cat-file', 'blob', head + ':' + path], {
      env: { PATH: '/usr/bin:/bin' },
      cwd: source,
      timeout: 30000,
      maxBuffer: 1024 * 1024,
    });
    requireProof(result.status === 0 && !result.error && result.stdout.length, 'missing-source');
    return result.stdout;
  };
  return capacitySource(blob(CAPACITY), blob(INTERFACE));
}
export function checkCapacityScript(directory: string, expected: Buffer) {
  const file = join(directory, CAPACITY);
  requireProof(
    lstatSync(file).isFile() &&
      realpathSync(file) === join(realpathSync(directory), CAPACITY) &&
      readFileSync(file).equals(expected),
    'script-mismatch',
  );
}

type Register = (
  skip: boolean,
) => (title: string, body: () => Promise<void>, timeout: number) => void | Promise<void>;

// Three model levels, one crash and one policy check in one fresh deployment.
// Budget 29 min for the three PTYs, 10 min startup, 3 min optional rescue,
// with the remaining 18 min for import, independent checks and retirement.
export function registerCapacityCase(
  register: Register,
  environment: NodeJS.ProcessEnv,
  boundary: Partial<OfflineBoundary> = {},
) {
  const packages = readOfflinePackages(environment);
  const head = environment.DSH_TEAM_REVIEWED_HEAD ?? '';
  const selected = capacitySelected(packages.root, head);
  return register(!selected)(
    'measures one through three employees, crash recovery and shared admission with the packaged CLI',
    async () => {
      const key = environment.DMXAPI_KEY ?? '';
      const { root } = packages;
      requireProof(
        key.trim() !== '' &&
          capacitySelected(root, head) &&
          realpathSync(packages.new) === join(realpathSync(root), 'packages', head.slice(0, 12)),
        'capacity-prerequisites',
      );
      const host = await admitOfflineHost({ ...boundary, environment });
      const state = { settled: true, employeesSettled: true };
      const samples: unknown[] = [];
      const binding = { head, label: '', manifestSha256: '' };
      await capacityCleanup(
        state,
        async () => {
          requireProof(
            host.packages.new === packages.new && host.packages.root === root,
            'package-changed',
          );
          const { label } = record(JSON.parse(readFileSync(join(root, 'lane.json'), 'utf8')));
          requireProof(
            typeof label === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(label),
            'invalid-label',
          );
          binding.label = label;
          binding.manifestSha256 = await sha256File(join(packages.new, 'manifest.sha256'));
          const expected = reviewedScript(join(root, 'source'), head);
          checkCapacityScript(packages.new, expected);
          await host.registerPackageImages(packages.new, head);
          const deployment = await host.install(packages.new, 'capacity');
          checkCapacityScript(deployment.directory, expected);
          const initial = inspectPlatform(host.command, deployment);
          const email = 'admin-' + randomUUID() + '@example.invalid';
          const password = randomUUID();
          const cookie = await administer(host, deployment, email, password);
          await runCapacityCases({
            host,
            deployment,
            platformId: initial.id,
            state,
            credentials: { email, password, key, cookie },
            terminal: runPty,
            socketGroup: statSync('/var/run/docker.sock').gid,
            report: (sample) => {
              samples.push(sample);
              process.stdout.write('offline-capacity ' + JSON.stringify(sample) + '\n');
            },
          });
        },
        () => host.cleanup(),
      );
      const receipt = verifiedReceipt({ ...binding, samples }, binding);
      writeFileSync(join(root, CAPACITY_FILE), JSON.stringify(receipt), {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      });
    },
    3_600_000,
  );
}
