// #845. Explicit paid opt-in on the trusted offline lane only.
import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'vitest';
import { capacitySelected } from '../../scripts/vps-lane-remote.mjs';
import { administer } from './offline-admin-fixture.ts';
import { admitOfflineHost, readOfflinePackages } from './offline-deployment-fixture.ts';
import { runPty } from './cli-process-fixture.ts';
import { capacityCleanup, inspectPlatform, runCapacityCases } from './capacity-run.ts';
import { requireProof } from './capacity-evidence.ts';

const packages = readOfflinePackages(process.env);
const head = process.env.DSH_TEAM_REVIEWED_HEAD ?? '';
const selected = capacitySelected(packages.root, head);

// Three model levels, one crash and one policy check in one fresh deployment.
// Budget 29 min for the three PTYs, 10 min startup, 3 min optional rescue,
// with the remaining 18 min for import, independent checks and retirement.
it.skipIf(!selected)(
  'measures one through three employees, crash recovery and shared admission with the packaged CLI',
  async () => {
    const key = process.env.DMXAPI_KEY ?? '';
    requireProof(
      key.trim() !== '' &&
        realpathSync(packages.new) ===
          join(realpathSync(packages.root), 'packages', head.slice(0, 12)),
      'capacity-prerequisites',
    );
    const host = await admitOfflineHost();
    const state = { settled: true };
    await capacityCleanup(
      state,
      async () => {
        await host.registerPackageImages(host.packages.new);
        const deployment = await host.install(host.packages.new, 'capacity');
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
          report: (sample) =>
            process.stdout.write('offline-capacity ' + JSON.stringify(sample) + '\n'),
        });
      },
      () => host.cleanup(),
    );
  },
  3_600_000,
);
