import { expect, it } from 'vitest';
import {
  candidateHolds,
  evidenceProblems,
  probeLines,
  probeVerdicts,
  REQUIRED_FIELDS,
} from './agent-disable-probe-evidence.ts';
import { bootRecord } from './agent-disable-probe-host.mjs';

// Independent expectations: openspec stage-3 tasks.md 11.1 (步骤与判定) and the bundle list order in
// plugins/office-agents/cordis.patch.yml, not the probe's own output.
const EIGHT = [
  'office-writer',
  'office-proofreader',
  'office-minutes',
  'office-report',
  'office-event',
  'office-data',
  'office-files',
  'office-knowledge',
];
const SESSION = 'session-11-1';
const m = (value: unknown) => ({ measured: value });
const ok = (value: unknown) => m({ ok: true, value });
const rejected = (code: string, message: string) => m({ ok: false, error: { code, message } });
const event = (seq: number, type: string, data?: unknown) =>
  data === undefined ? { seq, type } : { seq, type, data };
const turns = (count: number, selected = 1) => {
  const records = [event(0, 'agent-preset/selected', { agentPreset: 'office-event' })].slice(
    0,
    selected,
  );
  for (let index = 0; index < count; index++) {
    const seq = 10 * (index + 1);
    records.push(
      event(seq, 'user/message', { source: { kind: 'user' } }),
      event(seq + 1, 'turn/start'),
      event(seq + 2, 'turn/end', { reason: { kind: 'completed' } }),
    );
  }
  return m({ hasMore: false, records });
};
const preset = (agentPreset: string) => m({ projections: { values: { agentPreset } } });
const adapter = (tools: string[], subagent: unknown = null, presetId = 'office-general') =>
  m({ sessionId: SESSION, preset: presetId, tools, subagent });

function holdingSteps(): Record<string, Record<string, unknown>> {
  const session = (agentPreset: string) => ({
    list: m([{ id: 'office-general', isDefault: true }]),
    created: ok({ sessionId: SESSION, agentPreset }),
    bound: preset(agentPreset),
  });
  const located = m([{ file: '/data/home/profiles/web/cordis.patch.yml', line: 3, text: 'x' }]);
  const settings = {
    update: m({ ns: 'agent-preset-registry' }),
    changes: m([]),
    location: located,
  };
  return {
    a1: { created: m({ sessionId: SESSION }), page: turns(2), projections: preset('office-event') },
    a2: {
      pageBefore: turns(2),
      prompt: rejected('gateway/internal', 'resume failed: agent-preset/not-found'),
      pageAfter: turns(2),
      projections: preset('office-event'),
    },
    a3: {
      prompt: ok({ accepted: true }),
      page: turns(3),
      projections: preset('office-event'),
      adapter: adapter([], null, 'office-event'),
    },
    'b-set': settings,
    'b-baseline': session('office-slides'),
    'b-A': session('office-general'),
    'b-B': { ...session('office-general'), personalDefault: located },
    'b-C': {
      list: { notApplicable: 'boot B held' },
      created: { notApplicable: 'boot B held' },
      bound: { notApplicable: 'boot B held' },
      personalDefault: { notApplicable: 'boot B held' },
    },
    'b-set-data': settings,
    'b-data': { created: ok({ sessionId: SESSION }), bound: preset('office-general') },
    'c-D': {
      created: ok({ sessionId: SESSION }),
      bound: preset('office-general'),
      prompt: m({ accepted: true }),
      adapter: adapter(['read', 'write']),
    },
    'c-E': {
      created: ok({ sessionId: SESSION }),
      bound: preset('office-general'),
      prompt: m({ accepted: true }),
      adapter: adapter(['subagent'], { properties: { agent_preset: { enum: EIGHT } } }),
    },
    d: {
      order: m('control-then-plugin'),
      controlOpen: m(true),
      controlToast: m({ newLines: ['resume failed (gateway/internal)'] }),
      controlScreenshot: m('/tmp/control.png'),
      controlConsoleErrors: m([]),
      clientServices: m({ received: { conversation: true } }),
      'candidate-blocks': m({
        candidate: 'blocks',
        dom: { notice: { innerText: true, attribute: false, html: true }, english: [] },
        domAfterSend: { notice: { innerText: true, attribute: false, html: true }, english: [] },
        state: {
          decisions: [
            {
              sessionId: SESSION,
              agentPreset: 'office-event',
              disabledAgents: ['office-event'],
              source: 'global',
              via: 'blocks',
            },
          ],
        },
      }),
      'candidate-api-session-error': { notApplicable: 'candidate blocks held first' },
      'candidate-slot': { notApplicable: 'candidate blocks held first' },
      consoleErrors: m([]),
    },
    e: {
      profileBundles: m({ before: ['@dsh-team/office-agents'], after: [] }),
      overlayPresetOfficeRows: m([]),
      bundleEnabled: ok({}),
      list: m([{ id: 'office-general', isDefault: true }]),
      created: ok({ sessionId: SESSION, agentPreset: 'office-general' }),
      bound: preset('office-general'),
      prompt: m({ accepted: true }),
      adapter: adapter([]),
    },
  };
}

it('accepts only measured values, notApplicable or failed reasons in every required field', () => {
  const steps = holdingSteps();
  steps.a1 = { ...steps.a1, page: null };
  steps.a2 = { ...steps.a2, prompt: { failed: '' } };
  steps.a3 = { ...steps.a3, adapter: { measured: null } };
  steps['c-D'] = { ...steps['c-D'], adapter: { measured: [], failed: 'both' } };
  steps['c-E'] = Object.fromEntries(
    Object.entries(steps['c-E'] ?? {}).filter(([field]) => field !== 'prompt'),
  );
  delete steps.e;

  expect(evidenceProblems(steps).sort()).toEqual(
    [
      'a1.page',
      'a2.prompt',
      'a3.adapter',
      'c-D.adapter',
      'c-E.prompt',
      ...REQUIRED_FIELDS.e.map((field) => `e.${field}`),
    ].sort(),
  );
  expect(evidenceProblems(holdingSteps())).toEqual([]);
});

it('keeps false, zero and empty lists as measured values', () => {
  const steps = holdingSteps();
  steps.d = { ...steps.d, controlOpen: m(false), controlConsoleErrors: m([]) };
  steps.e = { ...steps.e, overlayPresetOfficeRows: m([]), bundleEnabled: m(0) };

  expect(evidenceProblems(steps)).toEqual([]);
});

it('derives every holds from the raw observations of a fully holding run', () => {
  const verdicts = probeVerdicts(holdingSteps());

  expect(verdicts).toMatchObject({
    a: { holds: true },
    b: { holds: true, notes: [] },
    c: { holds: true, sessionCreationFailedWithStaleList: false },
    d: { holds: true, candidate: 'blocks' },
    e: { holds: true },
  });
  expect(probeLines(verdicts, () => true)).toBe(
    [
      'PROBE 11.1 (a) holds',
      'PROBE 11.1 (b) holds',
      'PROBE 11.1 (c) holds',
      'PROBE 11.1 (d) holds',
      'PROBE 11.1 (e) holds',
      '',
    ].join('\n'),
  );
});

it('never derives holds from a notApplicable or failed input', () => {
  const steps = holdingSteps();
  const setupFailed = holdingSteps();
  setupFailed.a1 = { ...setupFailed.a1, page: { failed: 'a1 second prompt refused' } };
  expect(probeVerdicts(setupFailed).a.holds).toBe(false);
  steps.a2 = { ...steps.a2, projections: { failed: 'session/projections: unavailable' } };
  steps['b-B'] = { ...steps['b-B'], bound: { notApplicable: 'creation failed' } };
  steps['c-E'] = { ...steps['c-E'], adapter: { failed: 'no adapter request before deadline' } };
  steps.e = { ...steps.e, created: { failed: 'transport' } };

  expect(probeVerdicts(steps)).toMatchObject({
    a: { holds: false },
    b: { holds: false },
    c: { holds: false },
    e: { holds: false },
  });
});

it('does not read an unobserved D tool list as a missing subagent tool', () => {
  const steps = holdingSteps();
  steps['c-D'] = { ...steps['c-D'], adapter: { failed: 'no adapter request before the deadline' } };

  expect(probeVerdicts(steps).c.holds).toBe(false);
});

it('answers does-not-hold when a measured observation contradicts the question', () => {
  const steps = holdingSteps();
  steps.a2 = { ...steps.a2, pageAfter: turns(3) };
  steps['b-B'] = { ...steps['b-B'], bound: preset('office-slides') };
  steps['b-baseline'] = { ...steps['b-baseline'], bound: preset('office-general') };
  steps['c-D'] = { ...steps['c-D'], adapter: adapter(['read', 'subagent']) };
  steps.e = { ...steps.e, created: rejected('agent-preset/not-found', 'Unknown agent preset') };

  const verdicts = probeVerdicts(steps);

  expect(verdicts).toMatchObject({
    a: { holds: false },
    b: { holds: false, notes: ['baseline-not-office-slides'] },
    c: { holds: false, sessionCreationFailedWithStaleList: false },
    e: { holds: false },
  });
  expect(probeLines(verdicts, (question) => question !== 'd')).toBe(
    [
      'PROBE 11.1 (a) does-not-hold',
      'PROBE 11.1 (b) does-not-hold',
      'PROBE 11.1 (c) does-not-hold',
      'PROBE 11.1 (e) does-not-hold',
      '',
    ].join('\n'),
  );
});

it('records a failed stale-list Session creation apart from the delegation answer', () => {
  const steps = holdingSteps();
  steps['c-D'] = {
    created: rejected('agent-preset/invalid', 'tool-subagent: Unknown agent preset: office-slides'),
    bound: { notApplicable: 'creation failed' },
    prompt: { notApplicable: 'creation failed' },
    adapter: { notApplicable: 'creation failed' },
  };

  expect(probeVerdicts(steps).c).toEqual({
    holds: false,
    sessionCreationFailedWithStaleList: true,
  });
});

it('rejects an E enum that is not exactly the eight remaining presets in list order', () => {
  const steps = holdingSteps();
  const reordered = [EIGHT[1], EIGHT[0], ...EIGHT.slice(2)];
  steps['c-E'] = {
    ...steps['c-E'],
    adapter: adapter(['subagent'], { properties: { agent_preset: { enum: reordered } } }),
  };

  expect(probeVerdicts(steps).c.holds).toBe(false);
});

it('holds (d) on any later candidate and ignores earlier failed or untried ones', () => {
  const steps = holdingSteps();
  const slot = steps.d?.['candidate-blocks'] as { measured: Record<string, unknown> };
  const failedBlocks = m({
    ...slot.measured,
    dom: { notice: { innerText: false, attribute: false, html: false }, english: [] },
  });
  const viaSlot = m({
    ...slot.measured,
    candidate: 'slot',
    state: {
      decisions: [
        {
          sessionId: SESSION,
          agentPreset: 'office-event',
          disabledAgents: ['office-event'],
          source: 'global',
          via: 'slot',
        },
      ],
    },
  });
  steps.d = {
    ...steps.d,
    'candidate-blocks': failedBlocks,
    'candidate-api-session-error': { failed: 'timed out waiting for session-history' },
    'candidate-slot': viaSlot,
  };

  expect(probeVerdicts(steps).d).toEqual({ holds: true, candidate: 'slot' });
  expect(candidateHolds(failedBlocks, SESSION)).toBe(false);
  expect(candidateHolds(viaSlot, SESSION)).toBe(true);
});

it('does not hold (d) on English error text or a decision not taken from the global', () => {
  const steps = holdingSteps();
  const base = (steps.d?.['candidate-blocks'] as { measured: Record<string, unknown> }).measured;
  const english = m({
    ...base,
    domAfterSend: {
      notice: { innerText: true, attribute: false, html: true },
      english: ['gateway/internal'],
    },
  });
  const guessed = m({ ...base, state: { decisions: [{ sessionId: SESSION, source: 'error' }] } });

  expect(candidateHolds(english, SESSION)).toBe(false);
  expect(candidateHolds(guessed, SESSION)).toBe(false);
  steps.d = {
    ...steps.d,
    'candidate-blocks': english,
    'candidate-api-session-error': guessed,
    'candidate-slot': { notApplicable: 'not reached' },
  };
  expect(probeVerdicts(steps).d).toEqual({ holds: false, candidate: null });
});

it('keeps the launch token out of every field of the boot failure record', () => {
  // Owned fake token: the launch-line form of DSH 0.2.0-rc.2 (43 base64url characters).
  const token = 'A'.repeat(42) + '_';
  const error = new Error(`HTTP deadline /?token=${token}`);
  const logs = `dsh web: http://10.0.0.2:3080/?token=${token}\nDSH_TEAM_AGENT_DISABLE_PROBE_READY`;

  const record = bootRecord('b-A', error, logs);

  expect(record.label).toBe('b-A');
  expect(JSON.stringify(record)).not.toContain(token);
  expect(record.error).toContain('HTTP deadline /?token=<redacted>');
  expect(record.logTail).toContain('/?token=<redacted>');
});
