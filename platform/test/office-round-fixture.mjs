import { clickAllowOnce, waitFor, waitTurnIdle } from '../../scripts/probe-dsh-api-ui.mjs';
import { officeSnapshot } from './office-agent-model-fixture.mjs';

/** Approves panels naming `marker` until the Session holds `ends` turn ends; returns the last snapshot. */
export async function settleTurns({ page, rpc }, sessionId, ends, marker, label) {
  let snapshot;
  await waitFor(
    async () => {
      await clickAllowOnce(page, marker);
      snapshot = await officeSnapshot(rpc, sessionId);
      return snapshot.records.filter(({ event }) => event.type === 'turn/end').length >= ends;
    },
    300000,
    label,
  );
  await waitTurnIdle(page, 30000, `${label}-idle`);
  return snapshot;
}
