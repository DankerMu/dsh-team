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
import { boundSession, officeSnapshot, startOfficeTask } from './office-agent-model-fixture.mjs';
import { diffFileSets, READ_FILE_SET } from './office-artifacts.ts';
import { officeDocxReadScript, officeReadScript } from './office-docx-fixture.ts';
import {
  COPY_PROMPT,
  proofDocxWriteScript,
  proofreadCopy,
  proofreadReview,
  REVIEW_PROMPT,
} from './office-proofreader-case.ts';

const ID = 'office-proofreader';

/** Manual 材料校对 case: a review round, then an annotated-copy round, on the same Session. */
export async function runOfficeProofreaderScenario({ page, rpc, exec, evidence }) {
  const report = {};
  const run = async (script) => JSON.parse(await exec(script));
  const files = () => run(officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer'));
  const send = async (prompt) => {
    await typeComposer(page, prompt);
    await clickSelector(page, SEND_BTN);
  };
  // Approves reads of the original until the Session holds `ends` turn ends, then reads the files.
  const settle = async (sessionId, ends, label) => {
    let snapshot;
    await waitFor(
      async () => {
        await clickAllowOnce(page, '待校对');
        snapshot = await officeSnapshot(rpc, sessionId);
        return snapshot.records.filter(({ event }) => event.type === 'turn/end').length >= ends;
      },
      300000,
      label,
    );
    await waitTurnIdle(page, 30000, `${label}-idle`);
    return { ...snapshot, prompt: REVIEW_PROMPT, after: await files() };
  };
  try {
    const written = await run(proofDocxWriteScript('/data/work/待校对.docx'));
    assert.equal(written.status, 'written', 'office-proofreader-document');
    const before = await files();
    const prior = await rpc('session/list', { _request: {} });
    assert(Array.isArray(prior.items), 'office-session-list');
    const priorIds = new Set(prior.items.map((row) => row.sessionId));
    await startOfficeTask(page, ID, '材料校对', evidence);
    await send(REVIEW_PROMPT);
    const { sessionId } = await boundSession(rpc, priorIds, ID, `${ID}-binding`);
    const review = await settle(sessionId, 1, `${ID}-review-end`);
    report.review = proofreadReview({ ...review, before });
    await captureSettledScreenshot(page, join(evidence, `${ID}-review.png`));
    await send(COPY_PROMPT);
    const copied = await settle(sessionId, 2, `${ID}-copy-end`);
    const { added } = diffFileSets(before, copied.after);
    // proofreadCopy rejects any other count as -workspace before it reads `copy`.
    const copy =
      added.length === 1 ? await run(officeDocxReadScript(`/data/work/${added[0]}`)) : undefined;
    report.copy = proofreadCopy({ ...copied, before, copyPrompt: COPY_PROMPT, copy });
    await captureSettledScreenshot(page, join(evidence, `${ID}-copy.png`));
    await writeFile(join(evidence, `${ID}.json`), JSON.stringify(report));
  } catch (error) {
    report.failure = /^office-[a-z-]+$/.test(error.message)
      ? error.message
      : 'office-scenario-failed';
    await writeFile(join(evidence, `${ID}.json`), JSON.stringify(report));
    await captureSettledScreenshot(page, join(evidence, `${ID}-failure.png`));
    throw error;
  }
}
