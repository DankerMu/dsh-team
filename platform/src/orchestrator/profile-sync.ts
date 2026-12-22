import { PROFILE_INCOMPATIBLE, PROFILE_UNRECOGNIZED, recordAuditEvent } from '../audit/index.ts';
import { readProfilePackages, writeProfilePackage } from '../db/index.ts';
import type { ProfilePackageRecord } from '../db/index.ts';
import { ProfileIncompatibleError, readManagedComposition } from '../managed-config/index.ts';
import type { ManagedComposition } from '../managed-config/index.ts';
import type { DockerClient } from './client.ts';
import { runHomeHelper } from './home-helper.ts';
import { decideProfileSync } from './profile-sync-decision.ts';
import type { ProfileSyncDecision } from './profile-sync-decision.ts';
import {
  copyDigestScript,
  measureScript,
  parseCopyDigests,
  parseMeasurement,
  replaceScript,
} from './profile-sync-scripts.ts';
import type { Measurement, PackageMeasurement } from './profile-sync-scripts.ts';
import type { catalogInput } from './start-catalog.ts';
import { recordClearedDefault } from './start-default.ts';
import { recordProfileFailure, sameActiveEmail } from './start-failure.ts';
import type { StartUserContainerInput } from './start-identity.ts';

type SyncInput = Pick<StartUserContainerInput, 'database' | 'userId' | 'pluginCatalog' | 'signal'>;
type Helper = Omit<Parameters<typeof runHomeHelper>[0], 'role'>;
/** This start's helper inputs; `signal` (deadline or caller) bounds every `client` request. */
type StartHelper = Omit<Helper, 'userId'> & { readonly signal: AbortSignal };
type Composed = Awaited<ReturnType<typeof readManagedComposition>>;
type Compose = (execute: (script: string) => Promise<string>) => Promise<Composed>;
type Replace = Extract<ProfileSyncDecision, { action: 'replace' }>;

/** One catalog package (id: record and audit key; name: npm name), measured and decided. */
interface SyncRow {
  readonly id: string;
  readonly name: string;
  readonly record: ProfilePackageRecord | null;
  readonly measured: PackageMeasurement;
  decision: ProfileSyncDecision;
}

/** One composition helper run; `line` is the measurement when the measuring script led it. */
interface CompositionRun {
  line?: string;
  read?: Composed;
  incompatible: boolean;
  failure?: Error;
}

function invalid(): never {
  throw new Error('Invalid profile sync output');
}

/**
 * The digest the measuring script compares the seed with: the placed digest when a seed equal to
 * it is kept without a write, else empty, which no seed digest equals.
 */
function knownDigest(record: ProfilePackageRecord | null): string {
  const placed = record?.placedSha256 ?? null;
  if (placed === null) return '';
  const decision = decideProfileSync({ record, seed: { sha256: placed, version: '' }, copy: null });
  return decision.action === 'keep' && decision.record === null ? placed : '';
}

function decide(
  record: ProfilePackageRecord | null,
  measured: PackageMeasurement,
  sha256: string | null = null,
): ProfileSyncDecision {
  const seed = { sha256: measured.seed, version: measured.seedVersion };
  // A copy without a usable version cannot equal a seed version, which is never empty.
  const copy = measured.copy === 'present' ? { version: measured.version ?? '', sha256 } : null;
  return decideProfileSync({ record, seed, copy });
}

/** A pending package is exempt only from the package.json check, never from the path checks. */
function unrecognized({ recognized }: Measurement, rows: readonly SyncRow[]): boolean {
  return (
    !recognized ||
    rows.some(
      ({ measured, record }) =>
        measured.copy === 'unrecognized' ||
        (measured.copy === 'manifest' && (record?.pendingSeedSha256 ?? null) === null),
    )
  );
}

/**
 * Run the composition, led by the measuring script when `prefix` is given, in one helper. A
 * rejected profile is kept as `incompatible`; the measurement without composition output is a
 * success without `read`; every other failure, cleanup included, is kept as `failure`.
 */
async function compositionRun(
  helper: Helper,
  compose: Compose,
  prefix?: string,
): Promise<CompositionRun> {
  const run: CompositionRun = { incompatible: false };
  let composed = true;
  try {
    await runHomeHelper({ ...helper, role: 'managed-composition' }, async (execute) => {
      try {
        run.read = await compose(async (script) => {
          if (prefix === undefined) return execute(script);
          const stdout = await execute(prefix + script);
          const end = stdout.indexOf('\n');
          if (end === -1) invalid();
          run.line = stdout.slice(0, end);
          composed = end + 1 < stdout.length;
          return stdout.slice(end + 1);
        });
      } catch (error) {
        run.incompatible = error instanceof ProfileIncompatibleError;
        if (composed && !run.incompatible) throw error;
      }
      return true;
    });
  } catch (error) {
    // runHomeHelper rejects only with its own closed Error categories.
    run.failure = error instanceof Error ? error : new Error('Managed composition failed');
  }
  return run;
}

/** A run's composition; a rejected profile is recorded as `profile-incompatible` and rethrown. */
function composition(input: SyncInput, user: Record<string, unknown>, run: CompositionRun) {
  if (run.incompatible) {
    try {
      recordProfileFailure(input, user, PROFILE_INCOMPATIBLE);
    } catch {
      // The original start failure below stays the reported outcome either way.
    }
    throw run.failure ?? new ProfileIncompatibleError();
  }
  if (run.failure !== undefined) throw run.failure;
  if (run.read === undefined) throw new Error('Managed composition missing');
  return run.read;
}

function recordUnrecognized(input: SyncInput, user: Record<string, unknown>): void {
  try {
    recordProfileFailure(input, user, PROFILE_UNRECOGNIZED);
  } catch {
    // The start fails either way; the thrown error never carries the code.
  }
}

/** One transaction of record writes and their audits, only for the same active account. */
function commit(
  input: SyncInput,
  user: Record<string, unknown>,
  writes: readonly {
    id: string;
    record: ProfilePackageRecord;
    outcome: 'replaced' | 'skipped' | null;
  }[],
): void {
  const { database, userId } = input;
  database.transaction(() => {
    const email = sameActiveEmail(input, user);
    if (email === undefined) throw new Error('Profile sync account changed');
    for (const { id, record, outcome } of writes) {
      writeProfilePackage(database, userId, id, record);
      if (outcome !== null)
        recordAuditEvent(database, {
          type: 'instance.profile-synced',
          createdAt: Date.now(),
          targetEmail: email,
          target: userId,
          details: { package: id, outcome },
        });
    }
  })();
}

/**
 * What a failed replacement helper got to: started, then its wait answered, then its logs;
 * `deadline`: the start deadline (not the caller) had ended the start when a request rejected.
 */
interface ReplacementProgress {
  started: boolean;
  waited: boolean;
  logged: boolean;
  deadline: boolean;
}

function progressClient(
  client: DockerClient,
  progress: ReplacementProgress,
  expired: () => boolean,
): DockerClient {
  return {
    json: async (method, path, body, signal, maxBytes) => {
      let result: unknown;
      try {
        result = await client.json(method, path, body, signal, maxBytes);
      } catch (error) {
        // Read now: the helper's cleanup that follows can outlast the deadline.
        progress.deadline = expired();
        throw error;
      }
      if (method === 'POST' && /^\/containers\/[a-f0-9]{64}\/start$/.test(path))
        progress.started = true;
      if (method === 'POST' && /^\/containers\/[a-f0-9]{64}\/wait\?/.test(path))
        progress.waited = true;
      return result;
    },
    logs: (path, signal, body) => {
      // runHomeHelper reads the logs only after a zero exit.
      progress.logged = true;
      return client.logs(path, signal, body);
    },
  };
}

/**
 * Commit every pending record, replace in one helper, then commit the placed records with one
 * `replaced` audit each. A started helper whose exit was non-zero, or whose start deadline (not
 * the caller) ended it before exiting, rejects a retried package as `profile-unrecognized`.
 */
async function replace(
  input: SyncInput,
  user: Record<string, unknown>,
  helper: Helper,
  signal: AbortSignal,
  rows: readonly (SyncRow & { decision: Replace })[],
): Promise<void> {
  commit(
    input,
    user,
    rows.map(({ id, decision }) => ({ id, record: decision.pending, outcome: null })),
  );
  const progress: ReplacementProgress = {
    started: false,
    waited: false,
    logged: false,
    deadline: false,
  };
  const expired = () => signal.aborted && input.signal?.aborted !== true;
  const client = progressClient(helper.client, progress, expired);
  let stdout: string;
  try {
    stdout = await runHomeHelper({ ...helper, client, role: 'managed-composition' }, (run) =>
      run(replaceScript(rows.map(({ name }) => name))),
    );
  } catch (error) {
    const failed = progress.started && !progress.logged && (progress.waited || progress.deadline);
    if (failed && rows.some(({ decision }) => decision.retry)) recordUnrecognized(input, user);
    throw error;
  }
  if (stdout !== '') invalid();
  commit(
    input,
    user,
    rows.map(({ id, decision }) => ({ id, record: decision.placed, outcome: 'replaced' })),
  );
}

/**
 * Decide every package (copy digests first where needed), write kept and skipped records, and
 * replace. Unrecognized shapes are rejected before any write; a composition the first helper
 * already brought back must not need a copy digest or a replacement.
 */
async function syncProfile(
  input: SyncInput,
  user: Record<string, unknown>,
  helper: Helper,
  signal: AbortSignal,
  rows: readonly SyncRow[],
  composed: boolean,
): Promise<void> {
  const changing = ({ decision }: SyncRow) =>
    decision.action === 'need-copy' || decision.action === 'replace';
  if (composed && rows.some(changing)) invalid();
  const named = rows.filter(({ decision }) => decision.action === 'need-copy');
  if (named.length > 0) {
    const names = named.map(({ name }) => name);
    const digests = parseCopyDigests(
      await runHomeHelper({ ...helper, role: 'managed-composition' }, (run) =>
        run(copyDigestScript(names)),
      ),
      names,
    );
    if (digests.includes(null)) {
      recordUnrecognized(input, user);
      throw new Error('Profile sync rejected');
    }
    named.forEach((row, index) => {
      row.decision = decide(row.record, row.measured, digests[index] ?? invalid());
    });
  }
  const kept = rows.flatMap(({ id, decision }) => {
    if (decision.action !== 'keep' && decision.action !== 'skip') return [];
    if (decision.record === null) return [];
    return [
      {
        id,
        record: decision.record,
        outcome: decision.action === 'skip' ? ('skipped' as const) : null,
      },
    ];
  });
  if (kept.length > 0) commit(input, user, kept);
  const replaced = rows.flatMap((row) =>
    row.decision.action === 'replace' ? [{ ...row, decision: row.decision }] : [],
  );
  if (replaced.length > 0) await replace(input, user, helper, signal, replaced);
}

/**
 * The pre-start profile sync (design decisions 11 and 12) and the managed composition, before
 * any network or container. The first helper measures and, when everything is synced, composes
 * in the same run; otherwise copy digests, the replacement and a separate composition follow.
 * Profile rejections are persisted with their code and the failure rethrown; a personal default
 * the composition cleared is audited once the helper is gone.
 */
export async function syncedComposition(
  input: SyncInput,
  user: Record<string, unknown>,
  { signal, ...start }: StartHelper,
  { bundleIds, employeeBundleIds, overlay }: ReturnType<typeof catalogInput>,
  setStage: (stage: string) => void,
): Promise<ManagedComposition> {
  const helper = { ...start, userId: input.userId };
  const disabled = overlay.agentStates.filter(({ enabled }) => !enabled).map(({ id }) => id);
  const compose: Compose = (execute) =>
    readManagedComposition(execute, bundleIds, employeeBundleIds, disabled);
  const records = readProfilePackages(input.database, input.userId);
  const packages = input.pluginCatalog.entries.map(({ id, package: name }) => ({
    id,
    name,
    record: records.find((row) => row.package === id) ?? null,
  }));
  const known = packages.map(({ name, record }) => ({ name, known: knownDigest(record) }));
  const first = await compositionRun(helper, compose, measureScript(known));
  if (first.failure !== undefined && !first.incompatible) throw first.failure;
  const names = packages.map(({ name }) => name);
  const measurement = parseMeasurement(first.line ?? invalid(), names);
  setStage('profile sync');
  const rows = packages.map((entry, index) => {
    const measured = measurement.packages[index] ?? invalid();
    return { ...entry, measured, decision: decide(entry.record, measured) };
  });
  if (unrecognized(measurement, rows)) {
    recordUnrecognized(input, user);
    throw new Error('Profile sync rejected');
  }
  const composed = first.read !== undefined || first.incompatible;
  await syncProfile(input, user, helper, signal, rows, composed);
  setStage('managed composition');
  const read = composition(input, user, composed ? first : await compositionRun(helper, compose));
  recordClearedDefault(input, user, read.clearedDefault, setStage);
  return read.composition;
}
