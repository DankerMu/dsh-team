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
import { officeReadScript } from './office-docx-fixture.ts';

/** Manual one-turn case: the seeded files, then `turn.prompt` to `turn.name`, reviewed with the new file read by `turn.read`. */
export async function runOfficeTurnScenario({ page, rpc, exec, evidence }, turn) {
  const ID = turn.id;
  let snapshot;
  const run = async (script) => JSON.parse(await exec(script));
  const files = () => run(officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer'));
  try {
    for (const { script, code } of turn.seeds) {
      const written = await run(script);
      // Not assert.equal: Node 24 appends its diff to the message, which then is no failure code.
      assert(written.status === 'written', code);
    }
    const before = await files();
    const prior = await rpc('session/list', { _request: {} });
    assert(Array.isArray(prior.items), 'office-session-list');
    const priorIds = new Set(prior.items.map((row) => row.sessionId));
    await startOfficeTask(page, ID, turn.name, evidence);
    await typeComposer(page, turn.prompt);
    await clickSelector(page, SEND_BTN);
    const { sessionId } = await boundSession(rpc, priorIds, ID, `${ID}-binding`);
    // The marker names both the seeded files and the Skill's DOCX; Yolo, the default tier, asks none.
    await waitFor(
      async () => {
        await clickAllowOnce(page, turn.marker);
        snapshot = await officeSnapshot(rpc, sessionId);
        return snapshot.records.some(({ event }) => event.type === 'turn/end');
      },
      300000,
      `${ID}-end`,
    );
    await waitTurnIdle(page, 30000, `${ID}-idle`);
    const after = await files();
    const { added } = diffFileSets(before, after);
    // Each review rejects any other count as -workspace before it reads `artifact`.
    const artifact =
      added.length === 1 ? await run(turn.read(`/data/work/${added[0]}`)) : undefined;
    const verdict = turn.review({ ...snapshot, prompt: turn.prompt, before, after, artifact });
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
