import type { ProfilePackageRecord } from '../db/index.ts';

/**
 * What the start knows about one preinstalled package: the user's sync record (null when
 * there is no row), the seed copy's digest and `package.json` version, and the employee
 * copy (null when absent; `sha256` null while not yet computed). Versions compare as exact
 * strings. Digests and versions are validated by the caller; an unrecognized package shape
 * is rejected by the caller before this decision.
 */
export interface ProfileSyncInput {
  record: ProfilePackageRecord | null;
  seed: { sha256: string; version: string };
  copy: { version: string; sha256: string | null } | null;
}

/**
 * What the caller does with one package. Every record here is a whole row for
 * `writeProfilePackage`; null means write nothing.
 * - `need-copy`: compute the employee copy's digest and decide again with it.
 * - `keep`: leave the package directory alone and audit nothing; write `record` if non-null.
 * - `skip`: leave the package directory alone; if `record` is non-null, write it together
 *   with one `skipped` audit event in one transaction, else this seed's skip is already audited.
 * - `replace`: commit `pending` before replacing the directory, then write `placed` together
 *   with one `replaced` audit event in one transaction. With `retry` true the input already
 *   had a pending record, so a failed replacement rejects the start as `profile-unrecognized`;
 *   with `retry` false it is an ordinary start failure and `pending` is retried next start.
 */
export type ProfileSyncDecision =
  | { action: 'need-copy' }
  | { action: 'keep'; record: ProfilePackageRecord | null }
  | { action: 'skip'; record: ProfilePackageRecord | null }
  | {
      action: 'replace';
      pending: ProfilePackageRecord;
      placed: ProfilePackageRecord;
      retry: boolean;
    };

const placedRecord = (seed: string): ProfilePackageRecord => ({
  placedSha256: seed,
  skippedSeedSha256: null,
  pendingSeedSha256: null,
});

function replace(
  placed: string | null,
  skipped: string | null,
  seed: string,
  retry: boolean,
): ProfileSyncDecision {
  const pending = { placedSha256: placed, skippedSeedSha256: skipped, pendingSeedSha256: seed };
  return { action: 'replace', pending, placed: placedRecord(seed), retry };
}

function skip(placed: string | null, skipped: string | null, seed: string): ProfileSyncDecision {
  if (skipped === seed) return { action: 'skip', record: null };
  return {
    action: 'skip',
    record: { placedSha256: placed, skippedSeedSha256: seed, pendingSeedSha256: null },
  };
}

/**
 * The pre-start sync decision for one preinstalled package (design decision 12), in order:
 * a pending record is replaced again; a record equal to the seed is kept; a record that
 * differs from the seed is replaced only when the copy still equals the record; without a
 * record a copy of the seed's version is taken as original. Pure: same input, same output.
 */
export function decideProfileSync({ record, seed, copy }: ProfileSyncInput): ProfileSyncDecision {
  const placed = record?.placedSha256 ?? null;
  const skipped = record?.skippedSeedSha256 ?? null;
  const pending = record?.pendingSeedSha256 ?? null;
  if (pending !== null) return replace(placed, skipped, seed.sha256, true);
  if (placed !== null) {
    if (placed === seed.sha256) return { action: 'keep', record: null };
    if (copy === null) return skip(placed, skipped, seed.sha256);
    if (copy.sha256 === null) return { action: 'need-copy' };
    if (copy.sha256 === placed) return replace(placed, skipped, seed.sha256, false);
    return skip(placed, skipped, seed.sha256);
  }
  return decideWithoutRecord(skipped, seed, copy);
}

/** No placed copy on record: a copy of the seed's version is taken as the original. */
function decideWithoutRecord(
  skipped: string | null,
  seed: ProfileSyncInput['seed'],
  copy: ProfileSyncInput['copy'],
): ProfileSyncDecision {
  if (copy === null) return skip(null, skipped, seed.sha256);
  if (copy.version !== seed.version) return skip(null, skipped, seed.sha256);
  if (copy.sha256 === null) return { action: 'need-copy' };
  if (copy.sha256 === seed.sha256) return { action: 'keep', record: placedRecord(seed.sha256) };
  return replace(null, skipped, seed.sha256, false);
}
