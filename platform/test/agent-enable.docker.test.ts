import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { arch, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  applyMigrations,
  openDatabase,
  readAgentSettings,
  writeAgentSettings,
} from '../src/db/index.ts';
import { generateManagedConfig } from '../src/managed-config/index.ts';
import type { ManagedComposition } from '../src/managed-config/index.ts';
import { agentStates, readAgentManifest } from '../src/plugin-catalog/index.ts';
import { record } from './docker-cleanup.ts';
import {
  collectComposition,
  execScript,
  lifecycleWebNetwork,
  migrationOverlayInput,
  parseJsonRecord,
} from './managed-policy-fixture.ts';
import { runUserImage, type UserImageLifecycle } from './user-image-fixture.ts';
import { webAddress } from './web-startup-fixture.ts';

type Row = Readonly<Record<string, unknown>>;
type AgentStates = ReturnType<typeof agentStates>;

const HOME = '/data/home';
// The 11.1 probe's deterministic adapter and RPC driver (`agent-disable-probe-host.mjs`).
const HOST_PATH = `${HOME}/agent-disable-probe-host.mjs`;
// Read as text and run inside the user image, never imported here.
const HOST_SOURCE = './agent-disable-probe-host.mjs';
const OFFICE_BUNDLE = '@dsh-team/office-agents';
// The adapter's delegation marker: its first answer delegates to office-slides.
const DELEGATE = 'agent-enable-delegate';
const SETTLED = 'Owned 11.1 probe turn settled.';
const OFFICE = [
  'office-general',
  'office-writer',
  'office-proofreader',
  'office-minutes',
  'office-report',
  'office-event',
  'office-data',
  'office-slides',
  'office-files',
  'office-knowledge',
];
const READ_BACK = `import { readdirSync, readFileSync } from 'node:fs';
const names = readdirSync('${HOME}').filter((name) => /^agent-disable-probe-(step|boot)-.+\\.json$/.test(name)).sort();
const read = (name) => { try { return JSON.parse(readFileSync('${HOME}/' + name, 'utf8')); } catch (error) { return { unreadable: String(error) }; } };
process.stdout.write(JSON.stringify(Object.fromEntries(names.map((name) => [name, read(name)]))).replace(/[\\u0080-\\uffff]/g, (unit) => '\\\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')));`;
const CLOSE_BUNDLE = `import { readFileSync, writeFileSync } from 'node:fs';
const path = '${HOME}/profiles/web/package.json';
const manifest = JSON.parse(readFileSync(path, 'utf8'));
const before = manifest.dsh?.profile?.bundles;
if (!Array.isArray(before)) throw new Error('profile bundles unreadable');
const after = before.filter((name) => name !== '${OFFICE_BUNDLE}');
manifest.dsh.profile.bundles = after;
writeFileSync(path, JSON.stringify(manifest, null, 2) + '\\n');
process.stdout.write(JSON.stringify({ before, after }));`;

/** Saves `disabled` through the real store of a fresh file-backed database and projects it back. */
async function storedStates(disabled: readonly string[]): Promise<AgentStates> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-team-agent-enable-'));
  const database = openDatabase(join(dir, 'platform.db'));
  try {
    applyMigrations(database);
    const manifest = readAgentManifest();
    const ids = manifest.agents.map(({ id }) => id);
    writeAgentSettings(
      database,
      Object.fromEntries(ids.map((id) => [id, !disabled.includes(id)])),
      ids,
    );
    return agentStates(manifest, readAgentSettings(database));
  } finally {
    database.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** The generated overlay rows; only the model boundary is replaced by the probe adapter after it. */
function generatedRows(composition: ManagedComposition, address: string, states: AgentStates) {
  const generated = generateManagedConfig({
    ...migrationOverlayInput(composition),
    agentStates: states,
    admin: false,
    instanceAddress: address,
    defaultPermissionTier: 'yolo',
    modelSettings: {
      baseURL: 'http://127.0.0.1:9/v1',
      apiKeyEnv: 'DSH_TEAM_TEST_KEY',
      apiKeyConfigured: true,
      models: [{ name: 'fixture' }],
      defaultModel: 'fixture',
    },
  });
  if (generated.outcome !== 'configured') throw new Error('Missing owned agent overlay');
  const rows: unknown = JSON.parse(generated.content);
  if (!Array.isArray(rows)) throw new Error('Generated overlay is not a row list');
  return rows.map(record);
}

const MODEL_BOUNDARY: readonly Row[] = [
  { id: 'llm-pi-ai', disabled: true },
  { id: 'session-title-llm', disabled: true },
  { id: 'otel', disabled: true },
  { id: 'agent-default-model', config: { provider: 'agent-disable-probe', model: 'owned' } },
  { insert: [{ id: 'agent-disable-probe', name: HOST_PATH }] },
];

/**
 * One DSH boot on this run's home with the generated overlay and one `round` step; returns that
 * step's fields. The adapter's composition is read with the office bundle requested as the
 * employee's, as the orchestrator does while an agent is disabled and the bundle is `employee`.
 */
async function round(
  lifecycle: UserImageLifecycle,
  label: string,
  disabled: readonly string[],
  step: Row,
): Promise<{ rows: Row[]; composition: ManagedComposition; fields: Record<string, unknown> }> {
  const prefix = `dsh-team-test-${lifecycle.runId}-ae-${label}`;
  const host = readFileSync(new URL(HOST_SOURCE, import.meta.url), 'utf8');
  execScript(
    lifecycle,
    `${prefix}-install`,
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(HOST_PATH)}, ${JSON.stringify(host)});`,
  );
  const composition = await collectComposition(
    lifecycle,
    `${prefix}-compose`,
    [],
    ['office-agents'],
  );
  const network = lifecycleWebNetwork(lifecycle, `ae-${label}`);
  const rows = generatedRows(composition, webAddress(network), await storedStates(disabled));
  const base = `${HOME}/agent-disable-probe-base-${label}.json`;
  const content = JSON.stringify([...rows, ...MODEL_BOUNDARY]);
  execScript(
    lifecycle,
    `${prefix}-base`,
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(base)}, ${JSON.stringify(content)});`,
  );
  const plan = {
    label,
    address: webAddress(network),
    base,
    boots: [{ label, rows: [], steps: [{ kind: 'round', name: label, ...step }] }],
  };
  let failure: Error | undefined;
  try {
    execScript(lifecycle, prefix, `${host}\nawait runPlan(${JSON.stringify(plan)});`, network);
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
  }
  const files = parseJsonRecord(execScript(lifecycle, `${prefix}-read`, READ_BACK));
  const evidence = join(process.cwd(), '.run', 'issue806');
  mkdirSync(evidence, { recursive: true });
  const report = { runId: lifecycle.runId, label, disabled, composition, files };
  writeFileSync(
    join(evidence, `agent-enable-${label}-${lifecycle.runId}.json`),
    JSON.stringify(report, null, 2),
  );
  if (failure !== undefined) throw failure;
  const fields = record(record(files[`agent-disable-probe-step-${label}.json`]).fields);
  return { rows, composition, fields };
}

/** A step field's measured value; a failed or not-applicable field fails the case with its reason. */
function measured(field: unknown): unknown {
  const value = record(field);
  if (!Object.hasOwn(value, 'measured')) throw new Error(`Unmeasured ${JSON.stringify(value)}`);
  return value.measured;
}
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const pageRecords = (fields: Record<string, unknown>) =>
  list(record(measured(fields.page)).records).map(record);
const adapterTools = (fields: Record<string, unknown>) =>
  list(record(measured(fields.adapter)).tools);

function inUserImage(label: string, use: (lifecycle: UserImageLifecycle) => Promise<void>) {
  if (platform() !== 'linux' || arch() !== 'x64')
    throw new Error('Docker verification requires the trusted giap-vps Linux amd64 environment');
  return runUserImage(
    'managed-policy',
    () => undefined,
    undefined,
    async (lifecycle) => {
      await use(lifecycle);
      return label;
    },
  );
}

it('removes a disabled office-slides from the preset list and the delegation enum and refuses a delegation to it', async () => {
  await inUserImage('slides', async (lifecycle) => {
    const { fields } = await round(lifecycle, 'a', ['office-slides'], {
      agentPreset: 'office-general',
      text: `${DELEGATE} a`,
    });

    const presets = list(record(measured(fields.list)).presets).map((row) => record(row).id);
    expect(presets).not.toContain('office-slides');
    expect(presets).toEqual(expect.arrayContaining(OFFICE.filter((id) => id !== 'office-slides')));
    const adapter = record(measured(fields.adapter));
    const enumeration = record(record(record(adapter.subagent).properties).agent_preset).enum;
    expect(enumeration).toEqual(
      OFFICE.filter((id) => id !== 'office-general' && id !== 'office-slides'),
    );
    const records = pageRecords(fields);
    const calls = records.filter(
      (row) => row.type === 'tool/call' && record(row.data).name === 'subagent',
    );
    expect(calls).toHaveLength(1);
    const call = record(calls[0]?.data);
    expect(JSON.parse(String(call.arguments))).toMatchObject({ agent_preset: 'office-slides' });
    const result = records.find(
      (row) =>
        row.type === 'tool/result' && record(record(row.data).message).toolCallId === call.callId,
    );
    expect(record(record(result?.data).message).isError).toBe(true);
    expect(measured(fields.children)).toEqual([]);
    expect(measured(fields.ended)).toBe(true);
  });
});

it('drops the delegation tool when every specialist is disabled and still completes a turn', async () => {
  await inUserImage('all', async (lifecycle) => {
    const specialists = OFFICE.filter((id) => id !== 'office-general');
    const { fields } = await round(lifecycle, 'b', specialists, {
      agentPreset: 'office-general',
      text: 'agent-enable b',
    });

    expect(measured(fields.created)).toMatchObject({ ok: true });
    expect(adapterTools(fields).length).toBeGreaterThan(0);
    expect(adapterTools(fields)).not.toContain('subagent');
    expect(measured(fields.ended)).toBe(true);
    const records = pageRecords(fields);
    expect(records.some((row) => row.type === 'turn/end')).toBe(true);
    expect(JSON.stringify(records)).toContain(SETTLED);
  });
});

it('reads the canonical office patch for a bundle the employee closed and still starts a working Session', async () => {
  await inUserImage('closed', async (lifecycle) => {
    const closed = parseJsonRecord(
      execScript(lifecycle, `dsh-team-test-${lifecycle.runId}-ae-c-profile`, CLOSE_BUNDLE),
    );
    expect(list(closed.after)).not.toContain(OFFICE_BUNDLE);
    expect(list(closed.before)).toContain(OFFICE_BUNDLE);

    const { rows, composition, fields } = await round(lifecycle, 'c', ['office-data'], {
      text: 'agent-enable c',
    });

    expect(composition.bundles.map(({ id, present }) => ({ id, present }))).toEqual([
      { id: 'office-agents', present: false },
    ]);
    expect(composition.bundles[0]?.patch.length).toBeGreaterThan(0);
    expect(composition.presets.map(({ id }) => id)).not.toContain('preset-office-general');
    expect(rows).toContainEqual({ id: 'preset-office-data', disabled: true });
    const general = rows.filter((row) => row.id === 'preset-office-general');
    expect(general.map((row) => Object.keys(row).sort())).toEqual([['config', 'id']]);
    expect(measured(fields.created)).toMatchObject({ ok: true });
    expect(measured(fields.ended)).toBe(true);
    expect(JSON.stringify(pageRecords(fields))).toContain(SETTLED);
  });
});
