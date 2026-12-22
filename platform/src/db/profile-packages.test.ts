import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import {
  applyMigrations,
  deleteProfilePackages,
  openDatabase,
  readProfilePackages,
  writeProfilePackage,
  type ProfilePackageRecord,
} from './index.ts';

const ALICE = 'alicealiceal';
const BOB = 'bobbobbobbob';
const PLACED = 'a'.repeat(64);
const SKIPPED = 'b'.repeat(64);
const PENDING = 'c'.repeat(64);
const INVALID_MESSAGE = 'Invalid profile package record';
const SELECT_ROWS = 'SELECT * FROM profile_packages ORDER BY user_id, package';
const INSERT_ROW = 'INSERT INTO profile_packages VALUES (?, ?, ?, ?, ?)';

const placedOnly = (placedSha256: string): ProfilePackageRecord => ({
  placedSha256,
  skippedSeedSha256: null,
  pendingSeedSha256: null,
});

describe('profile packages', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = openDatabase(':memory:');
    applyMigrations(db);
    const insertUser = db.prepare(
      "INSERT INTO users VALUES (?, ?, 'unused', 'employee', 'active', 1)",
    );
    insertUser.run(ALICE, 'alice@example.test');
    insertUser.run(BOB, 'bob@example.test');
  });
  afterEach(() => {
    db.close();
  });

  it('reads an empty array for a user without records', () => {
    expect(readProfilePackages(db, ALICE)).toEqual([]);
  });

  it('reads written records back in ascending package order', () => {
    writeProfilePackage(db, ALICE, 'office-agents', placedOnly(PLACED));
    writeProfilePackage(db, ALICE, 'knowledge-base', {
      placedSha256: null,
      skippedSeedSha256: SKIPPED,
      pendingSeedSha256: PENDING,
    });

    const records = readProfilePackages(db, ALICE);

    expect(records).toEqual([
      {
        package: 'knowledge-base',
        placedSha256: null,
        skippedSeedSha256: SKIPPED,
        pendingSeedSha256: PENDING,
      },
      { package: 'office-agents', ...placedOnly(PLACED) },
    ]);
  });

  it('keys records by user and package, so two users keep their own office-agents row', () => {
    writeProfilePackage(db, ALICE, 'office-agents', placedOnly(PLACED));
    writeProfilePackage(db, BOB, 'office-agents', placedOnly(SKIPPED));

    const alice = readProfilePackages(db, ALICE);
    const bob = readProfilePackages(db, BOB);

    expect(alice).toEqual([{ package: 'office-agents', ...placedOnly(PLACED) }]);
    expect(bob).toEqual([{ package: 'office-agents', ...placedOnly(SKIPPED) }]);
    expect(() => db.prepare(INSERT_ROW).run(ALICE, 'office-agents', null, null, PENDING)).toThrow(
      /UNIQUE constraint failed: profile_packages\.user_id, profile_packages\.package/,
    );
  });

  it('overwrites the whole row, setting omitted digests back to null', () => {
    writeProfilePackage(db, ALICE, 'office-agents', {
      placedSha256: PLACED,
      skippedSeedSha256: SKIPPED,
      pendingSeedSha256: null,
    });

    writeProfilePackage(db, ALICE, 'office-agents', {
      placedSha256: null,
      skippedSeedSha256: null,
      pendingSeedSha256: PENDING,
    });

    expect(readProfilePackages(db, ALICE)).toEqual([
      {
        package: 'office-agents',
        placedSha256: null,
        skippedSeedSha256: null,
        pendingSeedSha256: PENDING,
      },
    ]);
  });

  it('deletes only the given user records and accepts a user without records', () => {
    writeProfilePackage(db, ALICE, 'office-agents', placedOnly(PLACED));
    writeProfilePackage(db, ALICE, 'knowledge-base', placedOnly(PLACED));
    writeProfilePackage(db, BOB, 'office-agents', placedOnly(SKIPPED));

    deleteProfilePackages(db, ALICE);
    deleteProfilePackages(db, ALICE);

    expect(readProfilePackages(db, ALICE)).toEqual([]);
    expect(readProfilePackages(db, BOB)).toEqual([
      { package: 'office-agents', ...placedOnly(SKIPPED) },
    ]);
  });

  it.each([
    ['an empty package id', '', placedOnly(PLACED)],
    ['a scoped npm package name', '@dsh-team/office-agents', placedOnly(PLACED)],
    ['an uppercase package id', 'Office-Agents', placedOnly(PLACED)],
    ['a numeric package id', 123, placedOnly(PLACED)],
    ['a null package id', null, placedOnly(PLACED)],
    ['an undefined package id', undefined, placedOnly(PLACED)],
    ['a 63-character digest', 'office-agents', placedOnly('a'.repeat(63))],
    ['a 65-character digest', 'office-agents', placedOnly('a'.repeat(65))],
    ['an uppercase hexadecimal digest', 'office-agents', placedOnly('A'.repeat(64))],
    [
      'a digest with a non-hexadecimal character',
      'office-agents',
      { placedSha256: null, skippedSeedSha256: `${'a'.repeat(63)}g`, pendingSeedSha256: null },
    ],
    [
      'a non-string digest',
      'office-agents',
      { placedSha256: null, skippedSeedSha256: null, pendingSeedSha256: 123 },
    ],
    [
      'three null digests',
      'office-agents',
      { placedSha256: null, skippedSeedSha256: null, pendingSeedSha256: null },
    ],
  ])(
    'rejects %s with a TypeError that does not echo it and writes no row',
    (_label, id, record) => {
      let thrown: unknown;

      try {
        writeProfilePackage(db, ALICE, id as string, record as unknown as ProfilePackageRecord);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(TypeError);
      expect((thrown as TypeError).message).toBe(INVALID_MESSAGE);
      for (const value of [
        id,
        record.placedSha256,
        record.skippedSeedSha256,
        record.pendingSeedSha256,
      ])
        if (typeof value === 'string' && value !== '')
          expect((thrown as TypeError).message).not.toContain(value);
      expect(db.prepare(SELECT_ROWS).all()).toEqual([]);
    },
  );

  it('lets the foreign key reject a write for a user that does not exist', () => {
    expect(() => {
      writeProfilePackage(db, 'nobodynobody', 'office-agents', placedOnly(PLACED));
    }).toThrow(/FOREIGN KEY constraint failed/);
    expect(db.prepare(SELECT_ROWS).all()).toEqual([]);
  });

  it.each([
    ['an empty package', [ALICE, '', PLACED, null, null], "package <> ''"],
    [
      'a malformed placed digest',
      [ALICE, 'office-agents', 'A'.repeat(64), null, null],
      'placed_sha256 IS NULL',
    ],
    [
      'a malformed skipped digest',
      [ALICE, 'office-agents', null, 'a'.repeat(63), null],
      'skipped_seed_sha256 IS NULL',
    ],
    [
      'a malformed pending digest',
      [ALICE, 'office-agents', null, null, 123],
      'pending_seed_sha256 IS NULL',
    ],
    ['three null digests', [ALICE, 'office-agents', null, null, null], 'placed_sha256 IS NOT NULL'],
  ])('rejects a direct insert with %s through its table CHECK', (_label, row, check) => {
    expect(() => db.prepare(INSERT_ROW).run(...row)).toThrow(`CHECK constraint failed: ${check}`);
    expect(db.prepare(SELECT_ROWS).all()).toEqual([]);
  });

  it('keeps a user row with records until deleteProfilePackages removes them', () => {
    writeProfilePackage(db, ALICE, 'office-agents', placedOnly(PLACED));
    const deleteUser = db.prepare('DELETE FROM users WHERE id = ?');

    expect(() => deleteUser.run(ALICE)).toThrow(/FOREIGN KEY constraint failed/);
    deleteProfilePackages(db, ALICE);
    deleteUser.run(ALICE);

    expect(db.prepare('SELECT id FROM users ORDER BY id').all()).toEqual([{ id: BOB }]);
  });

  it('joins the caller transaction, so a rollback leaves no row', () => {
    const rejected = db.transaction(() => {
      writeProfilePackage(db, ALICE, 'office-agents', placedOnly(PLACED));
      throw new Error('caller rolled back');
    });

    expect(rejected).toThrow('caller rolled back');
    expect(db.prepare(SELECT_ROWS).all()).toEqual([]);
  });
});
