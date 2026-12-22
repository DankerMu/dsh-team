-- Sync records for the profile packages copied into each user's instance, one row per
-- user and package. `package` is the catalog id (images/dsh-user/catalog.json `id`, the
-- same value as the `package` detail of `instance.profile-synced`). `placed_sha256` is
-- the digest of the copy last placed (a record "exists" when it is non-null);
-- `skipped_seed_sha256` is the seed digest whose skip was already audited, so one seed is
-- recorded as skipped only once; `pending_seed_sha256` is the seed digest of a
-- replacement committed but not yet completed. A row records at least one digest.
-- No rows are seeded. No cascade, like every other per-user table: account deletion
-- removes these rows explicitly in its own transaction.
CREATE TABLE profile_packages (
  user_id TEXT NOT NULL REFERENCES users (id),
  package TEXT NOT NULL CHECK (package <> ''),
  placed_sha256 TEXT CHECK (
    placed_sha256 IS NULL
    OR (
      typeof(placed_sha256) = 'text'
      AND length(placed_sha256) = 64
      AND placed_sha256 NOT GLOB '*[^0-9a-f]*'
    )
  ),
  skipped_seed_sha256 TEXT CHECK (
    skipped_seed_sha256 IS NULL
    OR (
      typeof(skipped_seed_sha256) = 'text'
      AND length(skipped_seed_sha256) = 64
      AND skipped_seed_sha256 NOT GLOB '*[^0-9a-f]*'
    )
  ),
  pending_seed_sha256 TEXT CHECK (
    pending_seed_sha256 IS NULL
    OR (
      typeof(pending_seed_sha256) = 'text'
      AND length(pending_seed_sha256) = 64
      AND pending_seed_sha256 NOT GLOB '*[^0-9a-f]*'
    )
  ),
  PRIMARY KEY (user_id, package),
  CHECK (
    placed_sha256 IS NOT NULL
    OR skipped_seed_sha256 IS NOT NULL
    OR pending_seed_sha256 IS NOT NULL
  )
);
