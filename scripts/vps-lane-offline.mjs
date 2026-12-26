// The offline run of the parent-side VPS lane, `pnpm lane:vps:offline <label> <old-sha|-> <new-sha>
// <branch> [--capacity]`, orchestrated by scripts/vps-lane.mjs: its argument grammar and refusals, packing or
// reusing each commit's offline package, the package tars, the check of what remote prepare
// reports, the pass criteria and summary.txt. Contract: openspec/changes/
// stage-3-agents-offline-capacity/tasks.md task 29.1. The interrupt signal comes in as an argument.
import { spawn, spawnSync } from 'node:child_process';
import { verifiedReceipt, CAPACITY_FILE } from '../platform/test/capacity-receipt.ts';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  capture,
  LABEL,
  LaneRefusal,
  runLines,
  SHA,
  tail,
  verdictLines,
} from './vps-lane-record.mjs';
import { fenceFailures, sha256File } from './vps-lane-remote.mjs';

const USAGE = 'usage: pnpm lane:vps:offline <label> <old-sha|-> <new-sha> <branch> [--capacity]';
const CAPACITY_TEST = 'platform/test/capacity.offline.test.ts';
const DIGEST = /^[a-f0-9]{64}$/;
// Old first: packing, upload and the prepare report follow this order.
const ROLES = ['old', 'new'];
// A manifest.sha256 line is the digest, two spaces and the path (deploy/import.sh).
const PATH_AT = 66;
const COUNT = (value) => Number.isInteger(value) && value >= 0;

/** Four positional arguments and at most one trailing opt-in; any grammar error is the usage refusal, exit 2. */
export function offlineArguments(args) {
  const [label, old, sha, branch] = args;
  if (
    (args.length !== 4 && !(args.length === 5 && args[4] === '--capacity')) ||
    !LABEL.test(label) ||
    !(old === '-' || SHA.test(old)) ||
    !SHA.test(sha) ||
    !branch ||
    branch.startsWith('-')
  )
    throw new LaneRefusal(USAGE, 2);
  return {
    label,
    sha,
    branch,
    old: old === '-' ? null : old,
    ...(args.length === 5 ? { capacity: true } : {}),
  };
}

/** The offline refusals after the branch check, before the label claim; git only, read-only. */
export function admitOffline(root, { sha, old, capacity = undefined }) {
  if (old !== null) {
    if (old.slice(0, 12) === sha.slice(0, 12))
      throw new LaneRefusal(`old and new packages would share dsh-team-${sha.slice(0, 12)}`);
    const at = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${old}^{commit}`], {
      cwd: root,
      encoding: 'utf8',
    });
    if (at.stdout?.trim() !== old)
      throw new LaneRefusal(`${old} is not a commit in this repository`);
  }
  const listed = capture(
    'git',
    ['ls-tree', '-r', '-z', '--name-only', sha, '--', 'platform/test'],
    {
      cwd: root,
    },
  );
  if (!listed.split('\0').some((path) => path.endsWith('.offline.test.ts')))
    throw new LaneRefusal(`new commit ${sha} has no platform/test/**/*.offline.test.ts`);
  if (capacity && !listed.split('\0').includes(CAPACITY_TEST))
    throw new LaneRefusal(`new commit ${sha} has no ${CAPACITY_TEST}`);
}

/** `node scripts/offline-pack.mjs <sha>` in `root`; never killed: a signal waits for its exit. */
function pack(root, sha) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/offline-pack.mjs', sha], {
      cwd: root,
      stdio: ['ignore', 'inherit', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk.toString()));
    child.once('error', (error) =>
      reject(new LaneRefusal(`offline-pack ${sha} failed: ${error.message}`)),
    );
    child.once('close', (code, ended) => {
      if (code === 0) return resolve();
      const reason = tail(stderr) || (ended ? `signal ${ended}` : `exit ${String(code)}`);
      return reject(new LaneRefusal(`offline-pack ${sha} failed: ${reason}`));
    });
  });
}

/**
 * Each commit's package, old first: an existing directory is reused only after its own
 * `deploy/import.sh --verify-only` accepts it, otherwise packed. The lane never removes one.
 */
export async function preparePackages(root, { sha, old }, signal) {
  const packages = { new: null, old: null };
  const commits = { new: sha, old };
  for (const role of ROLES) {
    const commit = commits[role];
    if (commit === null) continue;
    signal.throwIfAborted();
    const sha12 = commit.slice(0, 12);
    const directory = join(root, '.run', 'offline-pack', `dsh-team-${sha12}`);
    const reused = existsSync(directory);
    if (!reused) await pack(root, commit);
    else if (
      spawnSync('sh', ['deploy/import.sh', '--verify-only', '.'], {
        cwd: directory,
        stdio: ['ignore', 'ignore', 'inherit'],
      }).status !== 0
    )
      throw new LaneRefusal(
        `package ${directory} failed its own deploy/import.sh --verify-only; the lane never removes it`,
      );
    const manifestSha256 = await sha256File(join(directory, 'manifest.sha256'));
    packages[role] = { sha: commit, sha12, directory, manifestSha256, reused };
  }
  signal.throwIfAborted();
  return packages;
}

/**
 * For an interrupted run, what an unfinished packer left: each commit whose `.work` directory
 * exists, with the package tags it may have built. The lane removes none of it.
 */
export function packLeftovers(root, { sha, old }) {
  return [old, sha]
    .filter((commit) => commit !== null)
    .map((commit) => {
      const sha12 = commit.slice(0, 12);
      const work = join(root, '.run', 'offline-pack', `dsh-team-${sha12}.work`);
      if (!existsSync(work)) return '';
      return `; offline-pack ${commit} did not finish: the lane removes neither ${work} nor a dsh-team-platform:${sha12} or dsh-team-user:${sha12} tag it may have left`;
    })
    .join('');
}

/** lane.json's `packages`: each package's sha12, null for no old one. */
export const packageNames = (packages) => ({
  new: packages.new.sha12,
  old: packages.old?.sha12 ?? null,
});

/** summary.json's `packages`: what each package is and where it came from, no local path. */
export const packageRecords = (packages) =>
  Object.fromEntries(
    ['new', 'old'].map((role) => {
      const found = packages[role];
      if (!found) return [role, null];
      const { sha, sha12, manifestSha256, reused } = found;
      return [role, { sha, sha12, manifestSha256, reused }];
    }),
  );

/**
 * One uncompressed `package-<sha12>.tar` per package in `build`, old first: exactly the paths
 * manifest.sha256 lists plus manifest.sha256, without extended attributes, ACLs or AppleDouble
 * entries. Returns their names in upload order.
 */
export function packageTars(build, packages) {
  return ROLES.flatMap((role) => {
    const found = packages[role];
    if (!found) return [];
    const manifest = readFileSync(join(found.directory, 'manifest.sha256'), 'utf8');
    const paths = manifest
      .split('\n')
      .filter(Boolean)
      .map((line) => line.slice(PATH_AT));
    const name = `package-${found.sha12}.tar`;
    const members = [...paths, 'manifest.sha256'];
    capture(
      'tar',
      ['-cf', join(build, name), '--no-xattrs', '--no-acls', '-C', found.directory, ...members],
      {
        env: { ...process.env, COPYFILE_DISABLE: '1' },
      },
    );
    return [name];
  });
}

/**
 * The prepare record from the remote prepare's stdout JSON: each package's reported
 * manifest.sha256 digest, verified only when every one equals the lane's own; with the reason.
 * @param {string} stdout
 * @param {object} packages
 * @param {boolean} [capacity]
 */
export function preparedPackages(stdout, packages, capacity = undefined) {
  let selection;
  let reported = {};
  try {
    const receipt = JSON.parse(String(stdout).trim().split('\n').at(-1) ?? '');
    selection = receipt.capacity;
    reported = receipt.packages ?? {};
  } catch {
    // No parseable report: every package is unverified.
  }
  const record = {
    verified: true,
    reported: {},
    ...(selection === true ? { capacity: true } : {}),
  };
  const reasons = [];
  if (selection !== capacity) reasons.push('capacity selection mismatch');
  for (const role of ['new', 'old']) {
    const found = packages[role];
    const value = typeof reported[role] === 'string' ? reported[role] : null;
    record.reported[role] = found ? value : null;
    if (found && value !== found.manifestSha256)
      reasons.push(
        `package ${found.sha12} manifest.sha256 sha256 ${String(value)} is not ${found.manifestSha256}`,
      );
  }
  record.verified = reasons.length === 0;
  return { record, reason: reasons.join('; ') };
}

/** The fetched test-offline-counts.json rows, or null unless every row has the counted shape. */
export function offlineCounts(text) {
  try {
    const rows = JSON.parse(text);
    const valid = (row) =>
      typeof row?.file === 'string' && COUNT(row.passed) && COUNT(row.failed) && COUNT(row.skipped);
    return Array.isArray(rows) && rows.every(valid) ? rows : null;
  } catch {
    return null;
  }
}

/** Whether each package's digest the remote reported equals the one the lane computed. */
function preparedFailures(summary) {
  const { packages, prepare } = summary ?? {};
  const matches = (role) => {
    const found = packages?.[role];
    if (found === null && role === 'old') return true;
    return (
      DIGEST.test(found?.manifestSha256 ?? '') && prepare?.reported?.[role] === found.manifestSha256
    );
  };
  return prepare?.verified === true && matches('new') && matches('old') ? [] : ['prepare'];
}

function completedRun(summary) {
  return summary?.kind === 'offline' && summary.state === 'completed';
}

function receiptFor(summary, value) {
  try {
    return verifiedReceipt(value, {
      head: summary.head,
      label: summary.label,
      manifestSha256: summary.packages.new.manifestSha256,
    });
  } catch {
    // Never persist malformed or unprojected data from the host.
    return null;
  }
}

export async function fetchCapacityReceipt(summary, read) {
  if (summary.capacity !== true) return undefined;
  const text = await read(CAPACITY_FILE);
  if (!text || text.length > 65536) return null;
  try {
    const value = JSON.parse(text);
    return JSON.stringify(value) === text ? receiptFor(summary, value) : null;
  } catch {
    return null;
  }
}

// One test owns the whole paid sequence. Other files cannot supply its missing evidence.
function capacityVerified(summary, counts) {
  const rows = (counts ?? []).filter((row) => row.file === CAPACITY_TEST);
  const selected = summary?.capacity;
  if (selected !== summary?.prepare?.capacity) return false;
  if (selected !== true && selected !== undefined) return false;
  if (selected === true && !receiptFor(summary, summary.offline?.receipt)) return false;
  return capacityCounts(rows, selected);
}
function capacityCounts(rows, selected) {
  if (rows.length === 0) return selected === undefined;
  return (
    rows.length === 1 &&
    rows[0].failed === 0 &&
    rows[0].passed === (selected ? 1 : 0) &&
    rows[0].skipped === (selected ? 0 : 1)
  );
}

/**
 * Names of the failed offline pass criteria, recomputed from raw facts; a missing fact fails its
 * criterion. Skipped tests never count as passed.
 */
export function offlineFailures(summary) {
  const offline = summary?.offline ?? {};
  const counts = offlineCounts(JSON.stringify(offline.counts ?? null));
  const sum = (key) => (counts ?? []).reduce((total, row) => total + row[key], 0);
  const fence = summary?.fence ?? {};
  const completed = completedRun(summary);
  return [
    ...(completed ? [] : ['lane-state']),
    ...preparedFailures(summary),
    ...(capacityVerified(summary, counts) ? [] : ['offline-capacity']),
    ...(offline.exit === 0 ? [] : ['offline-exit']),
    ...(counts ? [] : ['offline-counts']),
    ...(counts && sum('failed') > 0 ? ['offline-failed'] : []),
    ...(counts && sum('passed') < 1 ? ['offline-passed'] : []),
    ...fenceFailures(fence.before, fence.after).map((field) => `fence-${field}`),
  ];
}

const packageLine = (summary, role) => {
  const found = summary.packages?.[role];
  if (!found) return `package ${role} none`;
  const reported = summary.prepare?.reported?.[role] ?? 'unreported';
  return `package ${role} ${found.sha} manifest.sha256 sha256 ${found.manifestSha256} (${found.reused ? 'reused' : 'packed'}); remote ${reported}`;
};

/** The offline run's summary.txt: the shared lines, its packages, prepare and offline step. */
export function offlineSummaryText(summary) {
  const { offline, prepare } = summary;
  const failed = summary.failed ?? offlineFailures(summary);
  const counts = offline?.counts
    ?.map((row) => `${row.file} ${row.passed} passed, ${row.failed} failed, ${row.skipped} skipped`)
    .join('; ');
  return [
    ...runLines(summary),
    `offline run: old ${summary.old ?? '-'} new ${summary.head}`,
    ...(summary.capacity
      ? [
          'capacity selected',
          offline?.receipt
            ? 'capacity proof: levels, crash, shared verified'
            : 'capacity proof: missing or invalid',
        ]
      : []),
    packageLine(summary, 'new'),
    packageLine(summary, 'old'),
    prepare ? `prepare ${prepare.verified ? 'verified' : 'not verified'}` : 'prepare not recorded',
    offline
      ? `test:offline exit ${String(offline.exit)}${offline.reason ? ` (${offline.reason})` : ''}; ${counts ?? 'test counts unavailable'}`
      : 'test:offline not run',
    ...verdictLines(summary.fence, failed),
  ].join('\n');
}
