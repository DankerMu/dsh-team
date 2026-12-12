import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import {
  applyMigrations,
  openDatabase,
  readAgentSettings,
  SettingsValidationError,
  writeAgentSettings,
} from './index.ts';

const KNOWN = ['office-general', 'office-writer', 'office-slides'] as const;
const SELECT_ROWS = 'SELECT agent_id, enabled FROM agent_settings ORDER BY rowid';

describe('agent settings', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = openDatabase(':memory:');
    applyMigrations(db);
  });
  afterEach(() => {
    db.close();
  });

  it('reads an empty map from a freshly migrated database', () => {
    expect(readAgentSettings(db)).toEqual({});
  });

  it('replaces the whole table in known-id order and reads every stored state back', () => {
    db.prepare("INSERT INTO agent_settings VALUES ('retired-agent', 0)").run();

    writeAgentSettings(
      db,
      { 'office-slides': false, 'office-general': true, 'office-writer': false },
      KNOWN,
    );

    expect(db.prepare(SELECT_ROWS).all()).toEqual([
      { agent_id: 'office-general', enabled: 1 },
      { agent_id: 'office-writer', enabled: 0 },
      { agent_id: 'office-slides', enabled: 0 },
    ]);
    expect(readAgentSettings(db)).toEqual({
      'office-general': true,
      'office-writer': false,
      'office-slides': false,
    });
  });

  it('reads stored ids that are no longer known so callers can filter them', () => {
    db.prepare("INSERT INTO agent_settings VALUES ('retired-agent', 0), ('__proto__', 1)").run();

    const stored = readAgentSettings(db);

    expect(Object.entries(stored)).toEqual([
      ['retired-agent', false],
      ['__proto__', true],
    ]);
  });

  it.each([
    [
      'an unknown id',
      { 'office-general': true, 'office-writer': true, 'office-slides': true, x: true },
    ],
    ['a missing id', { 'office-general': true, 'office-writer': true }],
    ['a replaced id', { 'office-general': true, 'office-writer': true, 'office-data': true }],
    ['a non-boolean value', { 'office-general': true, 'office-writer': 1, 'office-slides': true }],
    ['a null value', { 'office-general': true, 'office-writer': null, 'office-slides': true }],
    ['a non-object map', ['office-general', 'office-writer', 'office-slides']],
  ])('rejects %s without changing the stored rows', (_label, states) => {
    writeAgentSettings(
      db,
      { 'office-general': true, 'office-writer': false, 'office-slides': true },
      KNOWN,
    );
    const before = db.prepare(SELECT_ROWS).all();

    expect(() => {
      writeAgentSettings(db, states, KNOWN);
    }).toThrow(SettingsValidationError);
    expect(db.prepare(SELECT_ROWS).all()).toEqual(before);
  });

  it('rolls back the delete when an insert fails part-way', () => {
    writeAgentSettings(
      db,
      { 'office-general': true, 'office-writer': false, 'office-slides': true },
      KNOWN,
    );
    db.exec(
      "CREATE TRIGGER reject_slides BEFORE INSERT ON agent_settings WHEN NEW.agent_id = 'office-slides' BEGIN SELECT RAISE(ABORT, 'rejected'); END;",
    );
    const before = db.prepare(SELECT_ROWS).all();

    expect(() => {
      writeAgentSettings(
        db,
        { 'office-general': true, 'office-writer': true, 'office-slides': false },
        KNOWN,
      );
    }).toThrow('rejected');
    expect(db.prepare(SELECT_ROWS).all()).toEqual(before);
  });

  it('stores only 0 or 1 in the enabled column', () => {
    expect(() =>
      db.prepare("INSERT INTO agent_settings VALUES ('office-general', 2)").run(),
    ).toThrow(/CHECK constraint failed/);
  });
});
