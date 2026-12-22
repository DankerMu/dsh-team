import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  captureSettledScreenshot,
  clickSelector,
  SEND_BTN,
  typeComposer,
} from '../../scripts/probe-dsh-api-ui.mjs';
import { boundSession, startOfficeTask } from './office-agent-model-fixture.mjs';
import { READ_FILE_SET } from './office-artifacts.ts';
import { disabledFailureRecord } from './office-disabled-route-case.ts';
import { WORKSPACE_RESET } from './office-delegation-case.ts';
import { officeReadScript } from './office-docx-fixture.ts';
import { settleTurns } from './office-round-fixture.mjs';

/**
 * A disabled-route case on the default 综合办公 seat: the route's `prepare` script run first when it
 * has one, the catalog switched to the route's disabled set (restarting, on a new browser, only when
 * the set changes) and the preset list read, `/data/work` reset and seeded, one turn on the page
 * the switch returned, then the route's verdict over the history, both file-set reads, the child
 * count, overlay, preset list and artifact. A failure writes `disabledFailureRecord`.
 */
export async function runDisabledRouteScenario(io, build) {
  const { rpc, exec, evidence, catalog } = io;
  let page = io.page;
  const route = build(`office-notice-${randomUUID()}`);
  const ID = route.id;
  const run = async (script) => JSON.parse(await exec(script));
  const files = () => run(officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer'));
  try {
    if (route.prepare !== undefined) {
      const prepared = await run(route.prepare.script);
      assert(prepared.status === 'written', route.prepare.code);
    }
    const switched = await catalog(route.disabled);
    const overlay = switched.rows;
    page = switched.page;
    const { presets } = await rpc('agentPresets/list', {});
    for (const { script, code } of [WORKSPACE_RESET, ...route.seeds]) {
      const written = await run(script);
      assert(written.status === 'written', code);
    }
    const before = await files();
    const prior = await rpc('session/list', { _request: {} });
    assert(Array.isArray(prior.items), 'office-session-list');
    const priorIds = new Set(prior.items.map((row) => row.sessionId));
    await startOfficeTask(page, 'office-general', '综合办公', evidence);
    await typeComposer(page, route.prompt);
    await clickSelector(page, SEND_BTN);
    const { sessionId } = await boundSession(rpc, priorIds, 'office-general', `${ID}-binding`);
    const snapshot = await settleTurns({ page, rpc }, sessionId, 1, route.marker, `${ID}-end`);
    const after = await files();
    const listed = await rpc('session/list', { _request: {} });
    assert(Array.isArray(listed.items), 'office-session-list');
    const children = listed.items.filter((row) => row.parentSessionId === sessionId).length;
    const artifact = route.read === undefined ? undefined : await run(route.read);
    const round = {
      ...snapshot,
      prompt: route.prompt,
      before,
      after,
      children,
      overlay,
      artifact,
      presets,
    };
    const verdict = route.review(round);
    await captureSettledScreenshot(page, join(evidence, `${ID}-completed.png`));
    await writeFile(join(evidence, `${ID}.json`), JSON.stringify(verdict));
  } catch (error) {
    await writeFile(join(evidence, `${ID}.json`), JSON.stringify(disabledFailureRecord(error)));
    await captureSettledScreenshot(page, join(evidence, `${ID}-failure.png`));
    throw error;
  }
}
