import type { DatabaseHandle } from '../db/index.ts';

const REDACT_ACTOR = 'UPDATE audit_events SET actor_email = ? WHERE actor_email = ?';
const REDACT_TARGET = 'UPDATE audit_events SET target_email = ? WHERE target_email = ?';

/**
 * The first code point of the local part, `***`, then `@` and the domain, split at the last `@`.
 * A redacted form redacts to itself.
 */
export function redactEmail(email: string): string {
  const at = email.lastIndexOf('@');
  const first = email.codePointAt(0);
  if (at < 1 || first === undefined) throw new Error('Invalid account email');
  return `${String.fromCodePoint(first)}***${email.slice(at)}`;
}

/**
 * The only modification of recorded audit events (audit-log「审计不可经接口修改」): replaces
 * `actor_email` and `target_email` values exactly equal to `email` with its redacted form and
 * returns that form. No other column, row or account changes and no row is deleted. It opens no
 * transaction of its own and must be called only inside the account deletion transaction.
 */
export function redactAuditEmails(database: DatabaseHandle, email: string): string {
  if (!database.inTransaction)
    throw new Error('Audit redaction requires the account deletion transaction');
  const redacted = redactEmail(email);
  database.prepare(REDACT_ACTOR).run(redacted, email);
  database.prepare(REDACT_TARGET).run(redacted, email);
  return redacted;
}
