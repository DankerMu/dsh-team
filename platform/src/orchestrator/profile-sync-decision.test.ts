import { describe, expect, it } from 'vitest';
import type { ProfilePackageRecord } from '../db/index.ts';
import { decideProfileSync } from './profile-sync-decision.ts';
import type { ProfileSyncDecision, ProfileSyncInput } from './profile-sync-decision.ts';

// The pre-start sync decision for one preinstalled package (design decision 12).
const A = 'a'.repeat(64); // the copy placed by an earlier sync
const B = 'b'.repeat(64); // the current seed
const C = 'c'.repeat(64); // a copy the employee changed
const D = 'd'.repeat(64); // another seed

const SEED = { sha256: B, version: '0.3.0' };
const OLD = '0.2.0';

const row = (
  placed: string | null,
  skipped: string | null = null,
  pending: string | null = null,
) => ({ placedSha256: placed, skippedSeedSha256: skipped, pendingSeedSha256: pending });
const copyOf = (sha256: string | null, version = SEED.version) => ({ version, sha256 });

function writtenRecords(decision: ProfileSyncDecision): ProfilePackageRecord[] {
  if (decision.action === 'need-copy') return [];
  if (decision.action === 'replace') return [decision.pending, decision.placed];
  return decision.record === null ? [] : [decision.record];
}

/**
 * Decide on frozen inputs, and check that the inputs stay unchanged and every record the
 * decision asks to write has a non-null column, as `writeProfilePackage` requires.
 */
function decide(
  record: ProfilePackageRecord | null,
  copy: ProfileSyncInput['copy'],
  seed = SEED,
): ProfileSyncDecision {
  const input = { record, seed, copy };
  const before = structuredClone(input);
  for (const part of [record, seed, copy]) if (part !== null) Object.freeze(part);

  const decision = decideProfileSync(Object.freeze(input));

  expect(input).toEqual(before);
  for (const written of writtenRecords(decision)) {
    expect(Object.values(written).some((value) => value !== null)).toBe(true);
  }
  return decision;
}

function narrow<T extends ProfileSyncDecision['action']>(decision: ProfileSyncDecision, action: T) {
  if (decision.action !== action) throw new Error(`expected ${action}, got ${decision.action}`);
  return decision as Extract<ProfileSyncDecision, { action: T }>; // checked on the line above
}

const NEED_COPY = { action: 'need-copy' };
const KEEP = { action: 'keep', record: null };
const PLACED = { placedSha256: B, skippedSeedSha256: null, pendingSeedSha256: null };
const replaced = (retry: boolean, pending: ProfilePackageRecord) => ({
  action: 'replace',
  pending,
  placed: PLACED,
  retry,
});
const skipped = (record: ProfilePackageRecord | null) => ({ action: 'skip', record });

const ROWS = [
  ['pending record', row(A, null, B), copyOf(C), replaced(true, row(A, null, B))],
  ['record, seed equals record', row(B), copyOf(C), KEEP],
  [
    'record, seed differs, copy equals record',
    row(A),
    copyOf(A, OLD),
    replaced(false, row(A, null, B)),
  ],
  ['record, seed differs, copy differs from record', row(A), copyOf(C), skipped(row(A, B))],
  ['record, seed differs, copy equals new seed only', row(A), copyOf(B), skipped(row(A, B))],
  ['record, seed differs, copy absent', row(A), null, skipped(row(A, B))],
  ['no record, same version, same digest', null, copyOf(B), { action: 'keep', record: PLACED }],
  ['no record, same version, other digest', null, copyOf(C), replaced(false, row(null, null, B))],
  ['no record, other version', null, copyOf(C, OLD), skipped(row(null, B))],
  ['no record, copy absent', null, null, skipped(row(null, B))],
] as const;

describe('decideProfileSync', () => {
  it.each(ROWS)('table row: %s', (_title, record, copy, expected) => {
    expect(decide(record, copy)).toEqual(expected);
  });

  it.each([
    ['placed equals the seed', row(B, null, D), replaced(true, row(B, null, B))],
    ['only a pending column', row(null, null, D), replaced(true, row(null, null, B))],
    ['a skip marker too', row(A, C, B), replaced(true, row(A, C, B))],
  ] as const)('replaces a pending record with %s whatever the copy', (_title, record, expected) => {
    for (const copy of [null, copyOf(null), copyOf(A), copyOf(C, OLD)]) {
      expect(decide(record, copy)).toEqual(expected);
    }
  });

  it('keeps a record equal to the seed whatever the copy', () => {
    for (const copy of [null, copyOf(null), copyOf(A), copyOf(C, OLD)]) {
      expect(decide(row(B, D), copy)).toEqual(KEEP);
    }
  });

  it('sets retry only when the input already has a pending record', () => {
    expect(narrow(decide(row(A, null, D), null), 'replace').retry).toBe(true);
    expect(narrow(decide(row(A), copyOf(A)), 'replace').retry).toBe(false);
    expect(narrow(decide(null, copyOf(C)), 'replace').retry).toBe(false);
  });

  it('asks for the copy digest only where the decision depends on it', () => {
    expect(decide(row(B), copyOf(null))).toEqual(KEEP);
    expect(decide(row(A), copyOf(null))).toEqual(NEED_COPY);
    expect(decide(null, copyOf(null))).toEqual(NEED_COPY);
    expect(decide(null, copyOf(null, OLD))).toEqual(skipped(row(null, B)));
  });

  it.each([
    ['with a record, copy differs', row(A), copyOf(C), A],
    ['with a record, copy absent', row(A), null, A],
    ['without a record, copy absent', null, null, null],
    ['without a record, copy of another version', null, copyOf(C, OLD), null],
  ] as const)(
    'writes and audits a skip once per seed digest %s',
    (_title, record, copy, placed) => {
      const first = narrow(decide(record, copy), 'skip').record;
      const again = decide(first, copy);
      const newSeed = decide(first, copy, { ...SEED, sha256: D });

      expect(first).toEqual(row(placed, B));
      expect(again).toEqual(skipped(null));
      expect(newSeed).toEqual(skipped(row(placed, D)));
    },
  );

  it('compares versions as exact strings, so a newer patch copy is skipped', () => {
    expect(decide(null, copyOf(C, '0.3.1'))).toEqual({
      action: 'skip',
      record: { placedSha256: null, skippedSeedSha256: B, pendingSeedSha256: null },
    });
  });

  it('still decides on a row whose skip marker equals the seed', () => {
    expect(decide(row(A, B), copyOf(null))).toEqual(NEED_COPY);
    expect(decide(row(A, B), copyOf(A))).toEqual(replaced(false, row(A, B, B)));
    expect(decide(row(null, B), copyOf(null))).toEqual(NEED_COPY);
  });

  it.each([B, D])('treats a row with only skip marker %s as no record', (marker) => {
    expect(decide(row(null, marker), copyOf(B))).toEqual({ action: 'keep', record: PLACED });
    expect(decide(row(null, marker), copyOf(C))).toEqual(replaced(false, row(null, marker, B)));
  });

  it('completes an interrupted replacement on the next start, then keeps it', () => {
    const interrupted = narrow(decide(row(A), copyOf(A)), 'replace');
    const retried = narrow(decide(interrupted.pending, copyOf(C)), 'replace');
    const after = decide(retried.placed, copyOf(null));

    expect(retried).toEqual(replaced(true, row(A, null, B)));
    expect(after).toEqual(KEEP);
  });

  it('writes only records with a non-null column and leaves frozen inputs unchanged', () => {
    const inputs = [
      ...ROWS.map(([, record, copy]) => [record, copy] as const),
      [row(A, B), copyOf(C)],
      [row(A), copyOf(null)],
      [null, copyOf(null)],
    ] as const;

    for (const [record, copy] of inputs) {
      expect(() => decide(record, copy)).not.toThrow();
    }
  });
});
