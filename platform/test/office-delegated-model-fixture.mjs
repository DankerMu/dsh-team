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
import { delegationReview, filesRelay, WORKSPACE_RESET } from './office-delegation-case.ts';
import { officeReadScript } from './office-docx-fixture.ts';

const eventsOf = (snapshot) => snapshot.records.map(({ event }) => event);
const sourceOf = (event) => event.data?.source ?? {};
const endedAfter = (events, at) =>
  events.some((event) => event.type === 'turn/end' && event.seq > at.seq);

// The call that hands prompt n on to the child: the delegation, then the relayed confirmation.
const HANDOFF = [
  ['subagent', 'office-delegation-call'],
  ['send_message', 'office-files-relay'],
];

/** A `tool/result` that is no error answers `call` in its own turn, after it. */
const accepted = (events, call) =>
  events.some(
    (event) =>
      event.type === 'tool/result' &&
      event.data.turn === call.data.turn &&
      event.data.message?.toolCallId === call.data.callId &&
      event.seq > call.seq &&
      event.data.message?.isError !== true,
  );

/**
 * Fails at once when the parent ended the turn of its `n`-th prompt without a handing-on call DSH
 * accepted: a rejected call (a preset outside the list, a wrong Agent ID) creates or reaches no child.
 */
function handedOn(events, n) {
  const [tool, code] = HANDOFF[n - 1];
  const prompt = events.filter(
    (event) => event.type === 'user/message' && sourceOf(event).kind === 'user',
  )[n - 1];
  if (prompt === undefined || !endedAfter(events, prompt)) return;
  const calls = events.filter(
    (event) => event.type === 'tool/call' && event.data.name === tool && event.seq > prompt.seq,
  );
  assert(
    calls.some((call) => accepted(events, call)),
    code,
  );
}

/** The child ended `n` turns, and the parent ended a turn after the child's `n`-th settlement. */
function settledTimes(events, child, n) {
  const ends = eventsOf(child).filter((event) => event.type === 'turn/end').length;
  const notice = events.filter(
    (event) =>
      event.type === 'user/message' &&
      sourceOf(event).kind === 'subagent-settled' &&
      sourceOf(event).senderSessionId === child.row.sessionId,
  )[n - 1];
  return ends >= n && notice !== undefined && endedAfter(events, notice);
}

/** Approves panels naming `marker` until the parent's one child has settled `n` times; both snapshots. */
async function settleDelegation({ page, rpc }, parent, marker, n, label) {
  let state;
  await waitFor(
    async () => {
      await clickAllowOnce(page, marker);
      const history = await officeSnapshot(rpc, parent.sessionId);
      handedOn(eventsOf(history), n);
      const listed = await rpc('session/list', { _request: {} });
      const rows = listed.items.filter((row) => row.parentSessionId === parent.sessionId);
      assert(rows.length <= 1, 'office-child-ambiguous');
      const [row] = rows;
      if (row === undefined) return false;
      const address = {
        kind: 'subagent',
        parentSessionId: parent.sessionId,
        childSessionId: row.sessionId,
      };
      const child = await officeSnapshot(rpc, row.sessionId, address, row);
      if (!child) return false;
      state = {
        parent: { ...history, sessionId: parent.sessionId, cwd: parent.cwd },
        child: { ...child, row },
      };
      return settledTimes(eventsOf(history), state.child, n);
    },
    300000,
    label,
  );
  await waitTurnIdle(page, 30000, `${label}-idle`);
  return state;
}

/**
 * A specialist's case delegated by office-general: `/data/work` reset, the case's seeds, its manual
 * prompt on the default seat; the parent verdict, then the case's own verdict on the child given
 * the call's prompt. With `confirm`, the second prompt goes to the parent, which must relay it.
 */
export async function runOfficeDelegatedScenario(io, delegated) {
  const { page, rpc, exec, evidence } = io;
  const ID = `${delegated.id}-delegated`;
  const run = async (script) => JSON.parse(await exec(script));
  const files = () => run(officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer'));
  const send = async (prompt) => {
    await typeComposer(page, prompt);
    await clickSelector(page, SEND_BTN);
  };
  try {
    for (const { script, code } of [WORKSPACE_RESET, ...delegated.seeds]) {
      const written = await run(script);
      assert(written.status === 'written', code);
    }
    const before = await files();
    const prior = await rpc('session/list', { _request: {} });
    assert(Array.isArray(prior.items), 'office-session-list');
    const priorIds = new Set(prior.items.map((row) => row.sessionId));
    await startOfficeTask(page, 'office-general', '综合办公', evidence);
    await send(delegated.prompt);
    const parent = await boundSession(rpc, priorIds, 'office-general', `${ID}-binding`);
    const planned = await settleDelegation(io, parent, delegated.marker, 1, `${ID}-end`);
    const after = await files();
    const { added } = diffFileSets(before, after);
    // Each review rejects any other count as its workspace code before it reads `artifact`.
    const artifact =
      added.length === 1 && delegated.read
        ? await run(delegated.read(`/data/work/${added[0]}`))
        : undefined;
    const prompts = [delegated.prompt];
    const delegation = delegationReview(planned.parent, planned.child, delegated.id, prompts);
    const round = { ...planned.child, prompt: delegation.prompt, before, after, artifact };
    const verdict = { delegation, review: delegated.review(round) };
    if (delegated.confirm) {
      await send(delegated.confirm.prompt);
      const done = await settleDelegation(io, parent, delegated.marker, 2, `${ID}-confirm-end`);
      delegationReview(done.parent, done.child, delegated.id, [
        ...prompts,
        delegated.confirm.prompt,
      ]);
      const message = filesRelay(done.parent, done.child.row.sessionId);
      const confirmed = { ...done.child, prompt: delegation.prompt, before, after: await files() };
      verdict.confirmed = delegated.confirm.review({ ...confirmed, artifact: undefined }, message);
    }
    await captureSettledScreenshot(page, join(evidence, `${ID}-completed.png`));
    await writeFile(join(evidence, `${ID}.json`), JSON.stringify(verdict));
  } catch (error) {
    const failure = /^office-[a-z-]+$/.test(error.message)
      ? error.message
      : 'office-scenario-failed';
    await writeFile(join(evidence, `${ID}.json`), JSON.stringify({ failure }));
    await captureSettledScreenshot(page, join(evidence, `${ID}-failure.png`));
    throw error;
  }
}
