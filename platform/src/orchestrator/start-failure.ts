import { PROFILE_INCOMPATIBLE, PROFILE_UNRECOGNIZED, recordAuditEvent } from '../audit/index.ts';
import type { StartUserContainerInput } from './start-identity.ts';

type ProfileFailureCode = typeof PROFILE_INCOMPATIBLE | typeof PROFILE_UNRECOGNIZED;

// The whole last error of each pre-create profile rejection: the closed code line, then fixed text.
export const PROFILE_INCOMPATIBLE_ERROR = `${PROFILE_INCOMPATIBLE}\nManaged composition rejected: incompatible DSH profile`;
export const PROFILE_UNRECOGNIZED_ERROR = `${PROFILE_UNRECOGNIZED}\nProfile sync rejected: unrecognized preinstalled package shape`;
const LAST_ERRORS: Record<ProfileFailureCode, string> = {
  [PROFILE_INCOMPATIBLE]: PROFILE_INCOMPATIBLE_ERROR,
  [PROFILE_UNRECOGNIZED]: PROFILE_UNRECOGNIZED_ERROR,
};

/** The code is the first line of the last error; no other writer's first line equals one. */
export function lastErrorCode(lastError: string | null): ProfileFailureCode | null {
  const line = lastError?.split('\n', 1)[0];
  return line === PROFILE_INCOMPATIBLE || line === PROFILE_UNRECOGNIZED ? line : null;
}

const RECORD_FAILURE = `INSERT INTO instances(user_id,status,last_error) VALUES (?, 'error', ?)
  ON CONFLICT(user_id) DO UPDATE SET status='error', last_error=excluded.last_error,
  dsh_cookie=NULL, instance_token_hash=NULL
  WHERE instances.container_id IS NULL AND instances.status IN ('stopped','error')`;

/** The account's email while it is still the same active account the start read, else undefined. */
export function sameActiveEmail(
  input: Pick<StartUserContainerInput, 'database' | 'userId'>,
  user: Record<string, unknown>,
): string | undefined {
  const current = input.database
    .prepare('SELECT id, email, status FROM users WHERE id = ?')
    .get(input.userId) as Record<string, unknown> | undefined;
  return current?.status === 'active' &&
    current.id === user.id &&
    typeof current.email === 'string' &&
    current.email === user.email
    ? current.email
    : undefined;
}

/**
 * Persist a profile rejection (`code`) before any network or container exists.
 * Only the same active account's container-less stopped/error row (or no row) is written;
 * returns whether the row and its coded `instance.start-failed` audit were written.
 */
export function recordProfileFailure(
  input: Pick<StartUserContainerInput, 'database' | 'userId'>,
  user: Record<string, unknown>,
  code: ProfileFailureCode,
): boolean {
  const { database, userId } = input;
  return database.transaction(() => {
    const email = sameActiveEmail(input, user);
    if (email === undefined) return false;
    if (database.prepare(RECORD_FAILURE).run(userId, LAST_ERRORS[code]).changes !== 1) return false;
    recordAuditEvent(database, {
      type: 'instance.start-failed',
      createdAt: Date.now(),
      targetEmail: email,
      target: userId,
      details: { code },
    });
    return true;
  })();
}
