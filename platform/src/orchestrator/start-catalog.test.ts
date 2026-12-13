import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { START_USER, startupOwnerFixture } from '../../test/container-start-fixture.ts';
import type { StartupRequest } from '../../test/container-start-fixture.ts';
import { writeAgentSettings, writeSettings } from '../db/index.ts';
import type { DatabaseHandle } from '../db/index.ts';
import { isPlainObject } from '../plain-object.ts';
import { readAgentManifest } from '../plugin-catalog/index.ts';

const PRESET = '@deepseek-ai/dsh-agent-preset';
const SUBAGENT = '@deepseek-ai/dsh-tool-subagent';
const SPECIALISTS = [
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
const ASSISTANT = {
  id: 'assistant',
  name: PRESET,
  config: { id: 'assistant', plugins: [{ name: '@deepseek-ai/dsh-tool-bash' }] },
};
// The office bundle's canonical general preset: delegation to every specialist plus a web tool.
const CANONICAL_GENERAL = {
  id: 'preset-office-general',
  name: PRESET,
  config: {
    id: 'office-general',
    plugins: [
      { id: 'tool-web', name: '@deepseek-ai/dsh-tool-web' },
      { id: 'tool-subagent', name: SUBAGENT, config: { allowedAgentPresets: SPECIALISTS } },
    ],
  },
};
const CANONICAL_SLIDES = {
  id: 'preset-office-slides',
  name: PRESET,
  config: { id: 'office-slides', plugins: [{ name: '@deepseek-ai/dsh-tool-fs' }] },
};
// The composition output when the office bundle's canonical patch is requested and not composed.
const WITH_OFFICE_BUNDLE = JSON.stringify({
  skippedBundles: [],
  entries: [ASSISTANT],
  localePatch: [{ id: 'locale', name: '@dsh-team/zh-locale' }],
  bundles: [
    {
      id: 'office-agents',
      patch: [
        { id: 'agent-preset-registry', config: { default: 'office-general' } },
        { insert: [CANONICAL_GENERAL, CANONICAL_SLIDES] },
      ],
    },
  ],
  clearedDefault: null,
});
const SLIDES_DISABLED = { id: 'preset-office-slides', disabled: true };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture() {
  const context = await startupOwnerFixture();
  cleanups.push(async () => {
    context.database.close();
    await rm(context.root, { recursive: true, force: true });
  });
  const overlay = join(context.input.config.managedConfigDir, `${START_USER}.patch.yml`);
  return { ...context, overlay };
}

/** Saves every manifest agent (plus `extra` ids) through the store, `disabled` ones as false. */
function saveAgents(database: DatabaseHandle, disabled: readonly string[], extra: string[] = []) {
  const ids = [...readAgentManifest().agents.map(({ id }) => id), ...extra];
  const states = Object.fromEntries(ids.map((id) => [id, !disabled.includes(id)]));
  writeAgentSettings(database, states, ids);
}

function parseRows(text: string): unknown[] {
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error('Managed overlay is not a row list');
  return rows;
}

const overlayRows = async (path: string) => parseRows(await readFile(path, 'utf8'));

function disabledAgents(rows: readonly unknown[]): unknown {
  const inserted = rows.flatMap((row) => {
    if (!isPlainObject(row) || !Array.isArray(row.insert)) return [];
    const entries: readonly unknown[] = row.insert;
    return entries;
  });
  const nav = inserted.find((entry) => isPlainObject(entry) && entry.id === 'platform-nav');
  return isPlainObject(nav) && isPlainObject(nav.config) ? nav.config.disabledAgents : undefined;
}

/** The bundle id list each managed composition helper of these requests was asked to read. */
function requestedBundles(requests: readonly StartupRequest[]): unknown[] {
  return requests
    .filter((request) => request.path.startsWith('/containers/create?name=dsh-team-compose-'))
    .map((request) => {
      const command: unknown[] = Array.isArray(request.body.Cmd) ? request.body.Cmd : [];
      const line = /^const BUNDLE_IDS = (.*);$/m.exec(String(command[3]));
      const ids: unknown = line === null ? null : JSON.parse(line[1] ?? 'null');
      return ids;
    });
}

it('reads the saved agent states at each start, so a save reaches only the next start', async () => {
  const { daemon, database, input, owner, overlay } = await fixture();
  await owner.startUserContainer(input);
  const first = await readFile(overlay);

  saveAgents(database, ['office-slides']);
  const unchanged = await readFile(overlay);
  await owner.stopUserContainer({ userId: START_USER, reason: 'admin' });
  daemon.setComposition(WITH_OFFICE_BUNDLE);
  await owner.startUserContainer(input);

  expect(unchanged).toEqual(first);
  const before = parseRows(first.toString('utf8'));
  expect(before).not.toContainEqual(SLIDES_DISABLED);
  expect(disabledAgents(before)).toEqual([]);
  const after = await overlayRows(overlay);
  expect(after).toContainEqual(SLIDES_DISABLED);
  expect(disabledAgents(after)).toEqual(['office-slides']);
  expect(requestedBundles(daemon.requests)).toEqual([[], ['office-agents']]);
});

it('ignores a stored agent id outside the manifest and starts as if every agent were enabled', async () => {
  const { daemon, database, input, owner, overlay } = await fixture();
  saveAgents(database, ['office-retired'], ['office-retired']);

  await owner.startUserContainer(input);

  const rows = await overlayRows(overlay);
  expect(JSON.stringify(rows)).not.toContain('office-retired');
  expect(disabledAgents(rows)).toEqual([]);
  expect(requestedBundles(daemon.requests)).toEqual([[]]);
});

it('writes the config-only office-general row from the canonical patch of the employee office bundle', async () => {
  const { daemon, database, input, owner, overlay } = await fixture();
  saveAgents(database, ['office-slides']);
  daemon.setComposition(WITH_OFFICE_BUNDLE);

  await owner.startUserContainer(input);

  expect(requestedBundles(daemon.requests)).toEqual([['office-agents']]);
  const rows = await overlayRows(overlay);
  const general = rows.filter((row) => isPlainObject(row) && row.id === 'preset-office-general');
  expect(general).toEqual([
    {
      id: 'preset-office-general',
      config: {
        id: 'office-general',
        plugins: [
          {
            id: 'tool-subagent',
            name: SUBAGENT,
            config: {
              allowedAgentPresets: [
                'office-writer',
                'office-proofreader',
                'office-minutes',
                'office-report',
                'office-event',
                'office-data',
                'office-files',
                'office-knowledge',
              ],
            },
          },
        ],
      },
    },
  ]);
  expect(rows).toContainEqual(SLIDES_DISABLED);
  expect(rows).not.toContainEqual(CANONICAL_SLIDES);
});

it('starts with an employee office bundle whose presets are only partly composed', async () => {
  const { daemon, database, input, owner, overlay } = await fixture();
  saveAgents(database, ['office-data']);
  const partial: unknown = JSON.parse(WITH_OFFICE_BUNDLE);
  if (!isPlainObject(partial)) throw new Error('Fixture composition is not an object');
  daemon.setComposition(JSON.stringify({ ...partial, entries: [ASSISTANT, CANONICAL_SLIDES] }));

  await owner.startUserContainer(input);

  expect(requestedBundles(daemon.requests)).toEqual([['office-agents']]);
  const rows = await overlayRows(overlay);
  expect(rows).toContainEqual({ id: 'preset-office-data', disabled: true });
  const general = rows.filter((row) => isPlainObject(row) && row.id === 'preset-office-general');
  expect(general.map((row) => (isPlainObject(row) ? Object.keys(row).sort() : []))).toEqual([
    ['config', 'id'],
  ]);
});

it.each([
  ['every agent enabled and the office bundle the employee’s', 'employee', [], []],
  [
    'a disabled agent and the office bundle forced on',
    'forced-on',
    ['office-slides'],
    ['office-agents'],
  ],
  [
    'a disabled agent and the office bundle forced off',
    'forced-off',
    ['office-slides'],
    ['office-agents'],
  ],
] as const)(
  'asks the composition for the office bundle once with %s',
  async (_label, state, disabled, expected) => {
    const { daemon, database, input, owner } = await fixture();
    if (state !== 'employee')
      writeSettings(database, { pluginCatalog: { 'office-agents': state } });
    saveAgents(database, disabled);
    if (expected.length > 0) daemon.setComposition(WITH_OFFICE_BUNDLE);

    await owner.startUserContainer(input);

    expect(requestedBundles(daemon.requests)).toEqual([expected]);
  },
);
