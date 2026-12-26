// Shared by the trusted test and the parent runner. Only normalized public facts are persisted.
import { isDeepStrictEqual } from 'node:util';
import { record } from './docker-cleanup.ts';
export type CapacityCase = 'levels' | 'crash' | 'shared';
export class CapacityFailure extends Error {}
export function requireProof(condition: unknown, code: string): asserts condition {
  if (!condition) throw new CapacityFailure(code);
}

export const capacityCount = (mode: CapacityCase) => (mode === 'levels' ? 6 : 3);
function finite(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  requireProof(typeof value === 'number' && value >= minimum && value <= maximum, 'invalid-metric');
  return value;
}
function integer(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  requireProof(Number.isSafeInteger(value), 'invalid-integer');
  return finite(value, minimum, maximum);
}
function resources(value: unknown) {
  const r = record(value);
  const memoryBytes = integer(r.memoryBytes, 1);
  const diskBytes = integer(r.diskBytes, 1);
  return {
    cpuPercent: finite(r.cpuPercent, 0, 100),
    memoryBytes,
    memoryUsedBytes: integer(r.memoryUsedBytes, 0, memoryBytes),
    diskBytes,
    diskUsedBytes: integer(r.diskUsedBytes, 0, diskBytes),
  };
}

function measured(value: unknown, target: number, runtime: Record<string, unknown>) {
  const row = record(value);
  requireProof(
    row.error === undefined &&
      row.full === 0 &&
      [row.target, row.running, row.peakTasks, row.completedTasks, row.onlineDocuments].every(
        (n) => n === target,
      ),
    'incomplete-level',
  );
  const { maxRunningInstances, cpuCores, memoryMiB } = runtime;
  const limits = {
    maxRunningInstances: integer(maxRunningInstances, 3),
    cpuCores: finite(cpuCores, Number.MIN_VALUE),
    memoryMiB: integer(memoryMiB, 1),
  };
  requireProof(isDeepStrictEqual(row.limits, limits), 'level-limits');
  const timing = record(row.readyMs);
  const min = integer(timing.min);
  const max = integer(timing.max, min);
  const median = finite(timing.median, min, max);
  return {
    target,
    running: target,
    peakTasks: target,
    completedTasks: target,
    onlineDocuments: target,
    full: 0,
    limits,
    readyMs: { min, median, max },
    resources: resources(row.resources),
  };
}
function recovery(value: unknown) {
  const {
    dockerBefore,
    dockerAfter,
    platformAfter,
    peers,
    restart,
    ready,
    fileRestored,
    sessionRestored,
  } = record(value);
  requireProof(
    dockerBefore === 'running' &&
      dockerAfter === 'exited' &&
      (platformAfter === 'running' || platformAfter === 'error' || platformAfter === 'stopped') &&
      isDeepStrictEqual(peers, [true, true]) &&
      (restart === 'starting' || restart === 'running') &&
      ready === true &&
      fileRestored === true &&
      sessionRestored === true,
    'incomplete-crash',
  );
  return {
    dockerBefore,
    dockerAfter,
    platformAfter,
    peers,
    restart,
    ready,
    fileRestored,
    sessionRestored,
  };
}
function shared(value: unknown, original: unknown) {
  const data = record(value);
  const { rounds, failedIndex } = record(data.keepalive);
  const expected = {
    mode: 'shared',
    originalLimit: integer(original, 3),
    limit: 2,
    appliedLimit: 2,
    attempt: 3,
    status: 'full',
    httpStatus: null,
    outcome: 'full',
    message: '当前使用人数已满，请稍后再试',
    messageSource: 'wait-bundle',
    incumbents: [true, true],
    keepalive: { rounds: integer(rounds), failedIndex: null },
  };
  requireProof(failedIndex === null && isDeepStrictEqual(data, expected), 'incomplete-admission');
  return expected;
}

export function capacityResult(
  mode: CapacityCase,
  report: Record<string, unknown>,
  runtime: Record<string, unknown>,
) {
  const { complete, reason, levels, firstFull, recommendedLimit } = report;
  requireProof(complete === true && reason === undefined, 'incomplete-result');
  const cleanup = { removed: capacityCount(mode), pending: [], limitRestored: true };
  requireProof(isDeepStrictEqual(report.cleanup, cleanup), 'incomplete-cleanup');
  const targets = mode === 'levels' ? [1, 2, 3] : mode === 'crash' ? [3] : [];
  requireProof(
    Array.isArray(levels) &&
      levels.length === targets.length &&
      firstFull === (mode === 'shared' ? 3 : null) &&
      recommendedLimit === (mode === 'shared' ? null : 3),
    'level-summary',
  );
  return {
    complete,
    levels: targets.map((n, i) => measured(levels[i], n, runtime)),
    firstFull,
    recommendedLimit,
    cleanup,
    ...(mode === 'crash' ? { crash: recovery(report.crash) } : {}),
    ...(mode === 'shared'
      ? { admission: shared(report.admission, runtime.maxRunningInstances) }
      : {}),
  };
}

export const CAPACITY_MODES = ['levels', 'crash', 'shared'] as const;
export const CAPACITY_FILE = 'test-offline-capacity.json';

interface Binding {
  head: string;
  label: string;
  manifestSha256: string;
}

function sample(value: unknown, mode: CapacityCase) {
  const data = record(value);
  const n = capacityCount(mode);
  const realKeyMs = mode === 'shared' ? null : integer(data.realKeyMs, 1);
  const result = capacityResult(mode, record(data.result), {
    maxRunningInstances: 60,
    cpuCores: 2,
    memoryMiB: 4096,
  });
  return {
    mode,
    realKeyMs,
    driver: 'platform-image',
    result,
    verified: {
      accountsAbsent: n,
      containersAbsent: n,
      volumesAbsent: 2 * n,
      networksAbsent: n,
      limitRestored: true,
    },
  };
}

/** Reject incomplete, stale, duplicate and extra (possibly private) data, including nested fields. */
export function verifiedReceipt(value: unknown, binding: Binding) {
  const { head, label, manifestSha256 } = binding;
  requireProof(
    /^[0-9a-f]{40}$/.test(head) &&
      /^[a-z0-9][a-z0-9-]{0,39}$/.test(label) &&
      /^[0-9a-f]{64}$/.test(manifestSha256),
    'invalid-receipt-context',
  );
  const { samples } = record(value);
  requireProof(
    Array.isArray(samples) && samples.length === CAPACITY_MODES.length,
    'missing-samples',
  );
  const receipt = {
    head,
    label,
    manifestSha256,
    samples: CAPACITY_MODES.map((mode, index) => sample(samples[index], mode)),
  };
  requireProof(isDeepStrictEqual(receipt, value), 'invalid-receipt');
  return receipt;
}
