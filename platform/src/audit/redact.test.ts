import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations, openDatabase } from '../db/index.ts';
import type { DatabaseHandle } from '../db/index.ts';
import { recordAuditEvent, redactAuditEmails, redactEmail } from './index.ts';

const SELECT_AUDIT = 'SELECT * FROM audit_events ORDER BY id';
const DELETED = 'zhang.san@example.com';

describe('redactEmail', () => {
  it.each([
    ['a multi-code-point local part', 'zhang.san@example.com', 'z***@example.com'],
    ['a single-code-point local part', 'a@x.cn', 'a***@x.cn'],
    ['an emoji first code point', '\u{1F600}smile@example.com', '\u{1F600}***@example.com'],
    ['an extension-B Han first code point', '\u{20000}abc@example.com', '\u{20000}***@example.com'],
    ['a single astral local part', '\u{1F600}@x.cn', '\u{1F600}***@x.cn'],
    ['an already redacted address', 'z***@example.com', 'z***@example.com'],
  ])('keeps the first code point and the domain of %s', (_label, email, redacted) => {
    expect(redactEmail(email)).toBe(redacted);
  });

  it.each(['no-at-sign', '@example.com'])('rejects %j, which has no local part', (email) => {
    expect(() => redactEmail(email)).toThrow('Invalid account email');
  });
});

describe('redactAuditEmails', () => {
  let db: DatabaseHandle;

  beforeEach(() => {
    db = openDatabase(':memory:');
    applyMigrations(db);
  });

  afterEach(() => {
    db.close();
  });

  function seed(): void {
    const rows = [
      { type: 'account.registered', targetEmail: DELETED, target: 'deleteduser1' },
      {
        type: 'login.succeeded',
        actorEmail: DELETED,
        targetEmail: DELETED,
        target: 'deleteduser1',
      },
      {
        type: 'account.disabled',
        actorEmail: 'admin@example.com',
        targetEmail: DELETED,
        target: 'deleteduser1',
      },
      {
        type: 'password.reset',
        actorEmail: DELETED,
        targetEmail: 'other@example.com',
        target: 'otheruser001',
      },
      { type: 'instance.stopped', targetEmail: DELETED, details: { reason: 'admin' } },
      { type: 'login.failed', actorEmail: 'Zhang.San@example.com' },
      { type: 'login.failed', actorEmail: 'zhang.san@example.com.cn' },
      { type: 'login.failed', targetEmail: 'zhang.san@example.co' },
      { type: 'login.failed', actorEmail: 'xzhang.san@example.com', targetEmail: ' ' + DELETED },
    ];
    rows.forEach((row, index) => {
      recordAuditEvent(db, {
        createdAt: 1_000 + index,
        sourceAddress: `192.0.2.${String(index)}`,
        ...row,
      });
    });
  }

  it('redacts only the matching actor and target columns of matching rows', () => {
    seed();

    const redacted = db.transaction(() => redactAuditEmails(db, DELETED))();

    expect(redacted).toBe('z***@example.com');
    const row = (
      id: number,
      type: string,
      actor: string | null,
      target: string | null,
      targetId: string | null,
      details = '{}',
    ) => ({
      id,
      created_at: 999 + id,
      event_type: type,
      details,
      actor_email: actor,
      target_email: target,
      target: targetId,
      source_address: `192.0.2.${String(id - 1)}`,
    });
    expect(db.prepare(SELECT_AUDIT).all()).toEqual([
      row(1, 'account.registered', null, 'z***@example.com', 'deleteduser1'),
      row(2, 'login.succeeded', 'z***@example.com', 'z***@example.com', 'deleteduser1'),
      row(3, 'account.disabled', 'admin@example.com', 'z***@example.com', 'deleteduser1'),
      row(4, 'password.reset', 'z***@example.com', 'other@example.com', 'otheruser001'),
      row(5, 'instance.stopped', null, 'z***@example.com', null, '{"reason":"admin"}'),
      row(6, 'login.failed', 'Zhang.San@example.com', null, null),
      row(7, 'login.failed', 'zhang.san@example.com.cn', null, null),
      row(8, 'login.failed', null, 'zhang.san@example.co', null),
      row(9, 'login.failed', 'xzhang.san@example.com', ' zhang.san@example.com', null),
    ]);
  });

  it('refuses to run outside a transaction and changes nothing', () => {
    seed();
    const before = db.prepare(SELECT_AUDIT).all();

    expect(() => redactAuditEmails(db, DELETED)).toThrow(
      'Audit redaction requires the account deletion transaction',
    );

    expect(db.prepare(SELECT_AUDIT).all()).toEqual(before);
  });
});
