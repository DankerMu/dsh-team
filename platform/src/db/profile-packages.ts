import type Database from 'better-sqlite3';

/**
 * One user's sync record for one profile package (migration 10). Each digest is 64
 * lowercase hexadecimal characters or null, and at least one is non-null. The sync decision
 * computes the whole next record; this module only stores and reads it.
 */
export interface ProfilePackageRecord {
  placedSha256: string | null;
  skippedSeedSha256: string | null;
  pendingSeedSha256: string | null;
}

interface ProfilePackageRow {
  package: string;
  placed_sha256: string | null;
  skipped_seed_sha256: string | null;
  pending_seed_sha256: string | null;
}

// Same pattern as plugin-catalog's KEBAB_ID (catalog.ts); not imported because
// plugin-catalog imports db, and db importing it back would be a cycle.
const PACKAGE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SHA256 = /^[0-9a-f]{64}$/;

const isDigest = (value: unknown) =>
  value === null || (typeof value === 'string' && SHA256.test(value));

/** Every record of `userId` with its catalog package id, in ascending package order. */
export function readProfilePackages(
  db: Database.Database,
  userId: string,
): (ProfilePackageRecord & { package: string })[] {
  return db
    .prepare<[string], ProfilePackageRow>(
      `SELECT package, placed_sha256, skipped_seed_sha256, pending_seed_sha256
       FROM profile_packages WHERE user_id = ? ORDER BY package`,
    )
    .all(userId)
    .map((row) => ({
      package: row.package,
      placedSha256: row.placed_sha256,
      skippedSeedSha256: row.skipped_seed_sha256,
      pendingSeedSha256: row.pending_seed_sha256,
    }));
}

/**
 * Store `record` as the whole row for `userId` and `packageId`, replacing every column of
 * an existing row. One statement with no transaction of its own, so a caller can commit it
 * together with its audit event. Invalid input throws a TypeError that does not echo it;
 * an unknown user is rejected by the foreign key.
 */
export function writeProfilePackage(
  db: Database.Database,
  userId: string,
  packageId: string,
  record: ProfilePackageRecord,
): void {
  const digests = [record.placedSha256, record.skippedSeedSha256, record.pendingSeedSha256];
  if (
    typeof packageId !== 'string' ||
    !PACKAGE_ID.test(packageId) ||
    !digests.every(isDigest) ||
    digests.every((digest) => digest === null)
  )
    throw new TypeError('Invalid profile package record');
  db.prepare(
    `INSERT INTO profile_packages
       (user_id, package, placed_sha256, skipped_seed_sha256, pending_seed_sha256)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, package) DO UPDATE SET
       placed_sha256 = excluded.placed_sha256,
       skipped_seed_sha256 = excluded.skipped_seed_sha256,
       pending_seed_sha256 = excluded.pending_seed_sha256`,
  ).run(userId, packageId, ...digests);
}

/** Delete every record of `userId` in one statement; a user without records is not an error. */
export function deleteProfilePackages(db: Database.Database, userId: string): void {
  db.prepare('DELETE FROM profile_packages WHERE user_id = ?').run(userId);
}
