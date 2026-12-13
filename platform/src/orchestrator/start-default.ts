import { recordAuditEvent } from '../audit/index.ts';
import { sameActiveEmail } from './start-failure.ts';
import type { StartUserContainerInput } from './start-identity.ts';

/**
 * Audit the managed composition helper's clearing of a personal default that named a disabled
 * agent, before any network exists, in one transaction with a same-active-account recheck. A
 * changed account or a failed write throws under its own closed stage: the profile is already
 * cleared, so the start fails rather than continue unaudited.
 */
export function recordClearedDefault(
  input: Pick<StartUserContainerInput, 'database' | 'userId'>,
  user: Record<string, unknown>,
  clearedDefault: string | null,
  setStage: (stage: string) => void,
): void {
  if (clearedDefault === null) return;
  setStage('personal default audit');
  const { database, userId } = input;
  database.transaction(() => {
    const email = sameActiveEmail(input, user);
    if (email === undefined) throw new Error('Personal default audit account changed');
    recordAuditEvent(database, {
      type: 'instance.agent-default-cleared',
      createdAt: Date.now(),
      targetEmail: email,
      target: userId,
      details: { agent: clearedDefault },
    });
  })();
}
