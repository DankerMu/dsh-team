import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import {
  MODEL_AGENT_CASES,
  MODEL_SELECTION_MESSAGES,
  modelAgentSelection,
  selectModelAgents,
} from '../../scripts/model-agents.mjs';
import { RUNNERS } from './model-agent-runners.ts';

const model = fileURLToPath(new URL('../../scripts/verify-browser-runtime.mjs', import.meta.url));
const operator = fileURLToPath(new URL('../../scripts/ci-vps-run.mjs', import.meta.url));
const manifest = fileURLToPath(new URL('../../plugins/office-agents/agents.json', import.meta.url));

function withoutProvisioning(entry: string, args: string[], env: Record<string, string> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-team-model-entry-'));
  try {
    const result = spawnSync(process.execPath, [entry, ...args], {
      cwd: directory,
      // No executable search path: rejection must precede Docker/browser/SSH/GitHub commands.
      env: { HOME: directory, TMPDIR: directory, PATH: '', ...env },
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(readdirSync(directory)).toEqual([]);
    return result.stderr;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it.each([undefined, ''])('rejects a missing model credential before provisioning (%s)', (key) => {
  const diagnostic = withoutProvisioning(
    model,
    ['model'],
    key === undefined ? {} : { DMXAPI_KEY: key },
  );
  expect(diagnostic).toContain('DMXAPI_KEY');
});

const MISSING_KEY = 'DMXAPI_KEY is required for real-model verification';
const KEY = { DMXAPI_KEY: 'fake-dmxapi-key-for-tests' };

it.each([
  ['a selected Agent without a credential', ['office-writer'], {}, MISSING_KEY],
  ['an unknown Agent id', ['office-unknown'], KEY, MODEL_SELECTION_MESSAGES.unknownAgent],
  [
    'a repeated Agent id',
    ['office-writer', 'office-writer'],
    KEY,
    MODEL_SELECTION_MESSAGES.duplicateAgent,
  ],
  [
    'an Agent without a registered case',
    ['office-general'],
    KEY,
    MODEL_SELECTION_MESSAGES.noAgentCase,
  ],
  ['an unknown Agent id without a credential', ['office-unknown'], {}, MISSING_KEY],
])('rejects %s before provisioning', (_, ids, env, message) => {
  expect(withoutProvisioning(model, ['model', ...ids], env)).toBe(`${message}\n`);
});

it('selects every case without ids and returns a valid selection unchanged', () => {
  expect(selectModelAgents([])).toEqual([]);
  const ids = ['office-writer'];
  expect(selectModelAgents(ids)).toBe(ids);
  expect(modelAgentSelection({})).toBeNull();
  expect(modelAgentSelection({ DSH_TEAM_MODEL_AGENTS: 'office-writer' })).toEqual(ids);
});

it.each([[''], ['office-unknown'], ['plugins/office-agents']])(
  'rejects the Agent id %j outside the manifest',
  (id) => {
    expect(() => selectModelAgents([id])).toThrow(MODEL_SELECTION_MESSAGES.unknownAgent);
  },
);

it('rejects an empty inherited selection as an unknown Agent id', () => {
  expect(() => modelAgentSelection({ DSH_TEAM_MODEL_AGENTS: '' })).toThrow(
    MODEL_SELECTION_MESSAGES.unknownAgent,
  );
});

it.each([
  [
    'a manifest Agent without a registered case',
    '{"agents":[{"id":"office-absent"}]}',
    'noAgentCase',
  ],
  ['a manifest that is not JSON', '{"agents":', 'manifestUnreadable'],
  ['a manifest Agent without a string id', '{"agents":[{"id":1}]}', 'manifestUnreadable'],
] as const)('rejects %s', (_, text, message) => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-team-model-agents-'));
  try {
    writeFileSync(join(directory, 'agents.json'), text);
    expect(() => selectModelAgents(['office-absent'], join(directory, 'agents.json'))).toThrow(
      MODEL_SELECTION_MESSAGES[message],
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('registers runners for exactly the registered cases of manifest Agents', () => {
  const cases = Object.entries(MODEL_AGENT_CASES).flatMap(([id, entries]) =>
    entries.map((entry) => `${id}/${entry.case}`),
  );
  expect(new Set(cases)).toEqual(new Set(Object.keys(RUNNERS)));
  const { agents } = JSON.parse(readFileSync(manifest, 'utf8')) as { agents: { id: string }[] };
  const ids = agents.map((agent) => agent.id);
  for (const id of Object.keys(MODEL_AGENT_CASES)) expect(ids).toContain(id);
});

it.each([
  ['main', 'refs/heads/codex/model'],
  ['a'.repeat(40), 'refs/pull/1/merge'],
  ['a'.repeat(40), 'refs/heads/main;touch-owned'],
  ['a'.repeat(40), 'refs/heads/codex/model', '--rerun=../foreign'],
  ['a'.repeat(40), 'refs/heads/main', '--rerun=1', 'unexpected'],
])('rejects unsafe operator revision/ref arguments before creating authority (%j)', (...args) => {
  withoutProvisioning(operator, args);
});

it('accepts an explicit rerun identity without bypassing reviewed-source availability', () => {
  const diagnostic = withoutProvisioning(operator, [
    'a'.repeat(40),
    'refs/heads/codex/model',
    '--rerun=1',
  ]);
  expect(diagnostic).toContain('Reviewed operator source unavailable');
  expect(diagnostic).not.toContain('Usage:');
});
