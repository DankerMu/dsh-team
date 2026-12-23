// Shared record of the parent-side VPS lane: argument grammar, the run directory's summary.json,
// the pass criteria both `lane:vps` and `lane:vps:post` evaluate, the Runtime evidence text, the
// remote disk precheck, the scp retry decision and a step's failure reason.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fenceFailures, unitBound } from './vps-lane-remote.mjs';

export const LABEL = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const SHA = /^[a-f0-9]{40}$/;
export const HOST = 'giap-vps';
const DIGEST = /^[a-f0-9]{64}$/;
const GIB = 1024 ** 3;
// After this run's staging the host keeps max(FREE_FLOOR, FREE_SHARE of its capacity) free.
const FREE_FLOOR = 10 * GIB;
const FREE_SHARE = 0.15;
const LISTED = 10;
const gib = (bytes) => `${(bytes / GIB).toFixed(1)} GiB`;
export const SCP_ATTEMPTS = 3;

/** The last line of a command's output, at most 300 characters; '' when there is none. */
export const tail = (text) =>
  String(text ?? '')
    .trim()
    .split('\n')
    .at(-1)
    ?.slice(-300) ?? '';

/** A refusal or stop the lane reports as one line; it never carries secret values. */
export class LaneRefusal extends Error {
  /** @param {string} message @param {number} [code] */
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

/** Runs a local command; a non-zero exit becomes a refusal, `what` or `<file> <verb> failed`. */
export function capture(file, args, { what, ...options } = {}) {
  const result = spawnSync(file, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (result.error || result.status !== 0) {
    const detail = String(result.stderr ?? '')
      .trim()
      .slice(-400);
    throw new LaneRefusal(`${what ?? `${file} ${args[0]} failed`}${detail ? `: ${detail}` : ''}`);
  }
  return result.stdout;
}

export function repositoryRoot() {
  return capture('git', ['rev-parse', '--show-toplevel'], {
    what: 'git repository root unavailable',
  }).trim();
}

export const runDirectory = (root, label) => join(root, '.run', 'vps-lane', label);

export function readSummary(directory) {
  return JSON.parse(readFileSync(join(directory, 'summary.json'), 'utf8'));
}

export function writeSummary(directory, summary) {
  const file = join(directory, 'summary.json');
  writeFileSync(`${file}.tmp`, `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** Describes what an existing run directory holds; any existing directory refuses the label. */
export function labelState(directory) {
  if (!existsSync(join(directory, 'summary.json'))) return 'unrecorded';
  try {
    const { state, pid } = readSummary(directory);
    if (state !== 'running') return String(state);
    process.kill(pid, 0);
    return 'live';
  } catch {
    return 'stale or unreadable';
  }
}

/**
 * Names of the failed pass criteria, recomputed from raw facts. A missing fact fails its
 * criterion, so a partial, stale or hand-edited summary can never read as a pass.
 */
export function laneFailures(summary) {
  const fence = summary?.fence ?? {};
  return [
    ...(summary?.state === 'completed' ? [] : ['lane-state']),
    ...custodyFailures(summary),
    ...(summary?.deploy?.exit === 0 ? [] : ['deploy-exit']),
    ...fenceFailures(fence.before, fence.after).map((field) => `fence-${field}`),
  ];
}

function custodyFailures(summary) {
  const custody = summary?.custody ?? {};
  const failures = [];
  if (custody.state !== 'passed') failures.push('custody-state');
  if (!SHA.test(summary?.head ?? '') || custody.head !== summary.head)
    failures.push('custody-head');
  if (custody.cleanup !== 'confirmed') failures.push('custody-cleanup');
  if (
    !DIGEST.test(custody.stdoutSha256 ?? '') ||
    custody.stdoutSha256 !== custody.statusStdoutSha256
  )
    failures.push('custody-stdout');
  return failures;
}

/**
 * The refusal, or null, for `df -Pk ~/.local/share/dsh-team` output followed by the staging
 * directory names. Staging needs twice the upload (the archives and their extracted layouts);
 * output without a df row is a refusal too, never ample.
 */
export function diskRefusal(output, uploadBytes) {
  const [, row = '', ...staging] = output.split('\n');
  const columns = /^\S+\s+(\d+)\s+\d+\s+(\d+)\s+\d+%\s/.exec(row);
  if (!columns) return 'remote disk check failed: unparseable df output';
  const [size, free] = [Number(columns[1]) * 1024, Number(columns[2]) * 1024];
  const need = 2 * uploadBytes;
  const keep = Math.max(FREE_FLOOR, FREE_SHARE * size);
  if (free - need >= keep) return null;
  const names = staging.filter(Boolean);
  const more = names.length > LISTED ? `, … (${String(names.length - LISTED)} more)` : '';
  const listed = names.length ? `${names.slice(0, LISTED).join(', ')}${more}` : 'none';
  return `remote disk too low: ~/.local/share/dsh-team has ${gib(free)} free of ${gib(size)}; this run needs ${gib(need)} of staging and must leave ${gib(keep)} (${keep === FREE_FLOOR ? '10 GiB floor' : '15%'}) free; staging directories (never removed by the lane): ${listed}`;
}

/**
 * Before an scp attempt, after `made` failed ones: its timeout, what is left of the one transfer
 * deadline, or the stop once SCP_ATTEMPTS were made or the deadline passed.
 */
export function scpAttempt({ made, deadline, now }) {
  if (made < SCP_ATTEMPTS && now < deadline) return { timeout: deadline - now };
  return { stop: `${String(made)} attempt${made === 1 ? '' : 's'}` };
}

/** Why a steps.jsonl row is no pass; only SIGTERM is the unit bound's stop (RuntimeMaxSec). */
export function stepReason(step, row) {
  if (!row) return 'no exit record';
  if (row.signal === 'SIGTERM') return `signal SIGTERM (unit bound ${String(unitBound([step]))} s)`;
  return row.signal ? `signal ${row.signal}` : `exit ${String(row.exit)}`;
}

/** The final vitest counts in a log, ANSI colours removed; null when absent. */
export function vitestCounts(text) {
  // eslint-disable-next-line no-control-regex -- the ESC byte of ANSI colour sequences
  const plain = text.replace(/\u001b\[[0-9;]*m/g, '');
  const last = (pattern) => [...plain.matchAll(pattern)].at(-1)?.[1];
  const files = last(/Test Files\s+(\d+) passed/g);
  const tests = last(/^\s*Tests\s+(\d+) passed/gm);
  const duration = last(/Duration\s+([0-9.]+)s/g);
  if (!files || !tests || !duration) return null;
  return { files: Number(files), tests: Number(tests), duration };
}

const counts = (tests) =>
  tests
    ? `${tests.files} files and ${tests.tests} tests passed in ${tests.duration} s`
    : 'test counts unavailable';

/** Deterministic `## Runtime evidence` section of a passed summary: no clock, no host paths. */
export function runtimeEvidence(summary, note, eol) {
  const { custody, deploy, fence } = summary;
  const foreign = Object.keys(fence.before.foreignContainers).length;
  return [
    '## Runtime evidence',
    '',
    `- **Exact head:** \`${summary.head}\`.${note ? ` ${note}` : ''}`,
    `- **Trusted VPS** (${HOST}, linux/amd64, \`pnpm lane:vps\` label \`${summary.label}\`):`,
    `  - \`pnpm test:docker\`: custody invocation \`${custody.invocation}\`, state \`passed\`, cleanup \`confirmed\`. ${counts(custody.tests)}. Stdout sha256 \`${custody.stdoutSha256}\`.`,
    `  - \`pnpm test:deploy\`: exit 0. ${counts(deploy.tests)}.`,
    `  - **Host fence:** all ${fence.after.registeredTargets} registered targets absent, no owned leftovers, daemon PID and \`docker0\` unchanged, ${foreign} foreign containers unchanged.`,
    '',
    '',
  ].join(eol);
}

/** The summary.txt lines both kinds of run share: its identity, state and step exits. */
export const runLines = (summary) => [
  `label ${summary.label} head ${summary.head} branch ${summary.branch}`,
  `state ${summary.state}${summary.failure ? ` (failed at ${summary.failure.step}: ${summary.failure.reason})` : ''}`,
  `steps ${(summary.steps ?? []).map((row) => `${row.step}=${row.signal ?? String(row.exit)}`).join(' ') || 'none'}`,
];

/** The summary.txt fence line, then the criteria and the verdict both kinds of run end with. */
export const verdictLines = (fence, failed) => [
  fence
    ? `fence registered targets ${String(fence.after?.registeredTargets)}, failed fields: ${fenceFailures(fence.before, fence.after).join(', ') || 'none'}`
    : 'fence not observed',
  `criteria failed: ${failed.join(', ') || 'none'}`,
  `verdict ${failed.length === 0 ? 'PASS' : 'NOT A PASS'}`,
  '',
];

/** Human-readable companion of summary.json. */
export function summaryText(summary) {
  const { custody, deploy, fence } = summary;
  const failed = summary.failed ?? laneFailures(summary);
  return [
    ...runLines(summary),
    custody
      ? `custody ${custody.invocation} state ${custody.state} head ${String(custody.head)} cleanup ${String(custody.cleanup)} stdout sha256 ${String(custody.stdoutSha256)} (status ${String(custody.statusStdoutSha256)}); ${counts(custody.tests)}`
      : 'custody not started',
    deploy
      ? `test:deploy exit ${String(deploy.exit)}; ${counts(deploy.tests)}`
      : 'test:deploy not run',
    ...verdictLines(fence, failed),
  ].join('\n');
}
