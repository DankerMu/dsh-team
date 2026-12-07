import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  captureSettledScreenshot,
  clickAllowOnce,
  clickSelector,
  SEND_BTN,
  typeComposer,
  waitFor,
  waitTurnIdle,
} from '../../scripts/probe-dsh-api-ui.mjs';
import { constructionReceipts } from './native-history.ts';
import { boundSession, officeSnapshot, startOfficeTask } from './office-agent-model-fixture.mjs';
import { diffFileSets, READ_FILE_SET } from './office-artifacts.ts';
import { officeDocxReadScript, officeReadScript } from './office-docx-fixture.ts';
import { MINUTES_PROMPT, minutesRecordWriteScript, minutesReview } from './office-minutes-case.ts';

const ID = 'office-minutes';

/** Manual 会议纪要 case: one turn turns the seeded `会议记录.txt` into minutes built by build_docx. */
export async function runOfficeMinutesScenario({ page, rpc, exec, evidence }) {
  let snapshot;
  const run = async (script) => JSON.parse(await exec(script));
  const files = () => run(officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer'));
  try {
    const written = await run(minutesRecordWriteScript('/data/work/会议记录.txt'));
    assert.equal(written.status, 'written', 'office-minutes-record');
    const before = await files();
    const prior = await rpc('session/list', { _request: {} });
    assert(Array.isArray(prior.items), 'office-session-list');
    const priorIds = new Set(prior.items.map((row) => row.sessionId));
    await startOfficeTask(page, ID, '会议纪要', evidence);
    await typeComposer(page, MINUTES_PROMPT);
    await clickSelector(page, SEND_BTN);
    const { sessionId } = await boundSession(rpc, priorIds, ID, `${ID}-binding`);
    // 会议 marks both the record and the Skill's 会议纪要.docx; Yolo, the default tier, asks none.
    await waitFor(
      async () => {
        await clickAllowOnce(page, '会议');
        snapshot = await officeSnapshot(rpc, sessionId);
        return snapshot.records.some(({ event }) => event.type === 'turn/end');
      },
      300000,
      `${ID}-end`,
    );
    await waitTurnIdle(page, 30000, `${ID}-idle`);
    const after = await files();
    const { added } = diffFileSets(before, after);
    // minutesReview rejects any other count as -workspace before it reads `minutes`.
    const minutes =
      added.length === 1 ? await run(officeDocxReadScript(`/data/work/${added[0]}`)) : undefined;
    const verdict = minutesReview({ ...snapshot, prompt: MINUTES_PROMPT, before, after, minutes });
    await captureSettledScreenshot(page, join(evidence, `${ID}-completed.png`));
    await writeFile(join(evidence, `${ID}.json`), JSON.stringify(verdict));
  } catch (error) {
    const report = {
      failure: /^office-[a-z-]+$/.test(error.message) ? error.message : 'office-scenario-failed',
    };
    // Closed classes of each build_docx result, never its text: tells an execution failure apart.
    if (snapshot)
      report.construction = constructionReceipts(snapshot.records.map(({ event }) => event)).map(
        ({ ok, nativeFailed }) => ({ ok, nativeFailed }),
      );
    await writeFile(join(evidence, `${ID}.json`), JSON.stringify(report));
    await captureSettledScreenshot(page, join(evidence, `${ID}-failure.png`));
    throw error;
  }
}
