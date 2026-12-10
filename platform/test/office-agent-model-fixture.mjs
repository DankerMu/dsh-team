import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  captureSettledScreenshot,
  clickSelector,
  NEW_BTN,
  waitComposer,
  waitFor,
} from '../../scripts/probe-dsh-api-ui.mjs';
import { evaluate, physicalClick } from '../../scripts/probe-permission-ui.mjs';
import { officeChildReady } from './office-writer-oracle.ts';

export const SEAT = 'button[aria-haspopup="menu"]:not([aria-label])';

export async function officeSnapshot(
  rpc,
  sessionId,
  address = { kind: 'session', sessionId },
  child,
) {
  const projection = await rpc('session/projections', { request: { sessionId } });
  if (child && !officeChildReady(projection.values.subagent, child.agentAvailable)) return false;
  // A child address names the mode its native descriptor declares.
  const target = child ? { ...address, mode: projection.values.subagent.mode } : address;
  const history = await rpc('session/page', {
    request: { address: target, throughSeq: projection.asOfSeq, maxMessages: 500 },
  });
  return {
    records: history.records,
    hasMore: history.hasMore,
    cursor: projection.asOfSeq,
    preset: projection.values.agentPreset,
    catalog: projection.values.subagentCatalog,
    identity: projection.values.subagent,
    tier: projection.values.permissions?.currentValue,
  };
}

/** Opens a new task on the default 综合办公 seat and, for any other preset, selects `name`. */
export async function startOfficeTask(page, id, name, evidence) {
  await clickSelector(page, NEW_BTN);
  await waitComposer(page, 30000);
  await waitFor(
    () =>
      evaluate(
        page,
        `document.querySelector(${JSON.stringify(SEAT)})?.textContent.trim()==='综合办公'`,
      ),
    30000,
    'office-default-seat',
  );
  if (id !== 'office-general') {
    await physicalClick(page, `document.querySelector(${JSON.stringify(SEAT)})`);
    const option = `[...document.querySelectorAll('[role="menu"] button[role="menuitem"]')].find(el=>!el.disabled&&(el.textContent||'').trim().startsWith(${JSON.stringify(name)}))`;
    await waitFor(() => evaluate(page, `Boolean(${option})`), 30000, `${id}-option`);
    await captureSettledScreenshot(page, join(evidence, `${id}-preset-menu.png`));
    await physicalClick(page, option);
    await waitFor(
      () =>
        evaluate(
          page,
          `document.querySelector(${JSON.stringify(SEAT)})?.textContent.trim()===${JSON.stringify(name)}`,
        ),
      30000,
      `${id}-seat`,
    );
  }
  await captureSettledScreenshot(page, join(evidence, `${id}-selected.png`));
}

/** rc.2 stages the hero choice before a Session exists; observe its committed binding after send. */
export function boundSession(rpc, priorIds, preset, label) {
  return waitFor(
    async () => {
      const listed = await rpc('session/list', { _request: {} });
      const added = listed.items.filter(
        (row) => !priorIds.has(row.sessionId) && row.origin !== 'subagent',
      );
      assert(added.length <= 1, 'office-session-ambiguous');
      return added[0]?.projections?.values?.agentPreset === preset ? added[0] : false;
    },
    30000,
    label,
  );
}
