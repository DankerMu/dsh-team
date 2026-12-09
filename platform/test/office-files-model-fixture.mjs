import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  captureSettledScreenshot,
  clickSelector,
  SEND_BTN,
  typeComposer,
} from '../../scripts/probe-dsh-api-ui.mjs';
import { EXPECTED, selectTier } from '../../scripts/probe-permission-ui.mjs';
import { boundSession, startOfficeTask } from './office-agent-model-fixture.mjs';
import { READ_FILE_SET } from './office-artifacts.ts';
import { officeReadScript } from './office-docx-fixture.ts';
import {
  FILES_CONFIRM,
  FILES_OPENING,
  FILES_PROMPT,
  FILES_SEEDS,
  filesConfirmed,
  filesPlan,
} from './office-files-case.ts';
import { settleTurns } from './office-round-fixture.mjs';

const ID = 'office-files';
const YOLO = 'danger-full-access';

/**
 * Manual 文件整理 case: one new Session per tier in EXPECTED order (人工批准, Auto, Yolo), each a
 * plan round; then Yolo's confirmed round. The seeds are written once: a passing plan round leaves them.
 */
export async function runOfficeFilesScenario({ page, rpc, exec, evidence }) {
  const report = {};
  const run = async (script) => JSON.parse(await exec(script));
  const files = () => run(officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer'));
  const send = async (prompt) => {
    await typeComposer(page, prompt);
    await clickSelector(page, SEND_BTN);
  };
  // Allows every approval panel once ('' matches any): a tool call's approval is no consent to the plan.
  const settle = (sessionId, ends, label) => settleTurns({ page, rpc }, sessionId, ends, '', label);
  try {
    for (const { script, code } of FILES_SEEDS) {
      const written = await run(script);
      assert(written.status === 'written', code);
    }
    for (const row of EXPECTED) {
      const tier = row.id;
      const before = await files();
      const prior = await rpc('session/list', { _request: {} });
      assert(Array.isArray(prior.items), 'office-session-list');
      const priorIds = new Set(prior.items.map((item) => item.sessionId));
      await startOfficeTask(page, ID, '文件整理', evidence);
      // DSH offers no tier before the Session exists: an opening turn materializes it first.
      const prompts = tier === YOLO ? [FILES_PROMPT] : [FILES_OPENING, FILES_PROMPT];
      await send(prompts[0]);
      const { sessionId } = await boundSession(rpc, priorIds, ID, `${ID}-${tier}-binding`);
      if (tier !== YOLO) {
        await settle(sessionId, 1, `${ID}-${tier}-opening-end`);
        await selectTier(page, row.label, join(evidence, `office-files-${row.id}-tier.png`), {
          selections: [],
        });
        await send(FILES_PROMPT);
      }
      const planned = await settle(sessionId, prompts.length, `${ID}-${tier}-plan-end`);
      const plan = filesPlan({ ...planned, before, after: await files() }, { tier, prompts });
      report[tier] = tier === YOLO ? { plan } : plan;
      await captureSettledScreenshot(page, join(evidence, `${ID}-${tier}-plan.png`));
      if (tier === YOLO) {
        await send(FILES_CONFIRM);
        const confirmed = await settle(sessionId, 2, `${ID}-${tier}-confirm-end`);
        report[tier].confirmed = filesConfirmed({ ...confirmed, before, after: await files() });
        await captureSettledScreenshot(page, join(evidence, `${ID}-${tier}-confirmed.png`));
      }
    }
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
