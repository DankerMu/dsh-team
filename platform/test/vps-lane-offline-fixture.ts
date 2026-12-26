import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { useLanes } from './vps-lane-fixture.ts';
import type { Interrupt, Lane, LaneOptions } from './vps-lane-fixture.ts';

const FAKE = new URL('./vps-lane-offline-fake.mjs', import.meta.url).href;
export const OFFLINE_TEST = 'platform/test/install.offline.test.ts';
export const OFFLINE_TARGET = { kind: 'container', name: 'dsh-team-offline-1' };
export const OFFLINE_USAGE =
  'usage: pnpm lane:vps:offline <label> <old-sha|-> <new-sha> <branch> [--capacity]';
export const MODEL_ENV = '.config/dsh-team/env';
/** The offline step's argv after `pnpm` (tasks.md 29.1). */
export const OFFLINE_ARGS = [
  'exec',
  'node',
  'scripts/verify-browser-runtime.mjs',
  'offline',
  '--reporter=default',
  '--reporter=json',
  '--outputFile.json=../test-offline-report.json',
];

export interface OfflineLane extends Lane {
  /** The first commit on main; `sha` is the second, the branch head. */
  old: string;
  /** The model key canary, only in the fake remote HOME's env file. */
  key: string;
  /** git in the fixture repository; its stdout, trimmed. */
  git: (...args: string[]) => string;
  /** The package directory the lane and the packer use for `sha`. */
  packageDir: (sha: string) => string;
}

export interface OfflineSummary {
  kind?: string;
  state: string;
  head: string;
  old: string | null;
  failed: string[];
  remoteRoot: string;
  failure: { step: string; reason: string } | null;
  packages: Record<string, { sha: string; manifestSha256: string; reused: boolean } | null>;
  prepare?: { verified: boolean; reported: Record<string, string | null> };
  offline?: {
    exit: number | null;
    reason: string | null;
    counts: { file: string; passed: number; failed: number; skipped: number }[] | null;
  };
  steps: { step: string; exit: number | null; signal: string | null; reason?: string }[];
  fence: { after: { registeredTargets: number } } | null;
}

/**
 * Lane worlds for the offline run: two commits on main, each holding OFFLINE_TEST; an untracked
 * scripts/offline-pack.mjs that runs the fake packer; a sha256sum the fake remote's PATH finds
 * (macOS keeps it in /sbin); a model key canary in the fake remote HOME; a passing report.
 */
export function useOfflineLanes() {
  const create = useLanes();
  return async (options: LaneOptions = {}): Promise<OfflineLane> => {
    const files = { [OFFLINE_TEST]: 'export {};\n', ...options.files };
    const lane = await create({ ...options, files });
    const git = (...args: string[]) => {
      const identity = ['-c', 'user.name=lane', '-c', 'user.email=lane@example.invalid'];
      const result = spawnSync('git', [...identity, ...args], {
        cwd: lane.repo,
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', HOME: lane.repo },
      });
      if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
      return result.stdout.trim();
    };
    git('commit', '-q', '--allow-empty', '-m', 'next');
    const packer = `import { pack } from ${JSON.stringify(FAKE)};\nawait pack(${JSON.stringify(lane.state)}, process.argv);\n`;
    await writeFile(join(lane.repo, 'scripts/offline-pack.mjs'), packer);
    const sha256sum = '#!/bin/bash\nPATH=/usr/bin:/bin:/usr/sbin:/sbin exec sha256sum "$@"\n';
    await writeFile(join(lane.bin, 'sha256sum'), sha256sum, { mode: 0o755 });
    const key = `KEY${randomUUID().replaceAll('-', '')}`;
    await writeFile(join(lane.remote, MODEL_ENV), `# model\nDMXAPI_KEY=${key}\n`, { mode: 0o600 });
    await lane.scenario((scenario) => {
      scenario.offlineReport = [{ file: OFFLINE_TEST, statuses: ['passed', 'passed', 'skipped'] }];
      scenario.offlineTargets = [OFFLINE_TARGET];
    });
    const out = join(realpathSync(lane.repo), '.run', 'offline-pack');
    return {
      ...lane,
      sha: git('rev-parse', 'HEAD'),
      old: lane.sha,
      key,
      git,
      packageDir: (sha) => join(out, `dsh-team-${sha.slice(0, 12)}`),
    };
  };
}

export const offline = (
  lane: OfflineLane,
  label: string,
  old: string,
  interrupts: Interrupt[] = [],
  sha = lane.sha,
) => lane.lane('lane:vps:offline', [label, old, sha, 'main'], undefined, interrupts);

export const offlineSummary = (lane: Lane, label: string) =>
  JSON.parse(readFileSync(join(lane.runDir(label), 'summary.json'), 'utf8')) as OfflineSummary;
export const summaryText = (lane: Lane, label: string) =>
  readFileSync(join(lane.runDir(label), 'summary.txt'), 'utf8');
