import { rm } from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import {
  START_CONTAINER,
  START_HELPER,
  START_USER,
  startupOwnerFixture,
} from '../../test/container-start-fixture.ts';
import type { StartupRequest } from '../../test/container-start-fixture.ts';
import { writeAgentSettings } from '../db/index.ts';
import type { DatabaseHandle } from '../db/index.ts';
import { readAgentManifest } from '../plugin-catalog/index.ts';

// The personal default clearing reported by the managed composition stage of `startUserContainer`.
const EMAIL = `${START_USER}@example.test`;
const PRESET = '@deepseek-ai/dsh-agent-preset';
const ASSISTANT = {
  id: 'assistant',
  name: PRESET,
  config: { id: 'assistant', plugins: [{ name: '@deepseek-ai/dsh-tool-bash' }] },
};
const GENERAL = {
  id: 'preset-office-general',
  name: PRESET,
  config: { id: 'office-general', plugins: [{ name: '@deepseek-ai/dsh-tool-fs' }] },
};
const FAILED = /^Container startup failed during personal default audit$/;

/** Helper output with the office bundle's canonical patch, read while an agent is disabled. */
function composition(clearedDefault: string | null): string {
  return JSON.stringify({
    skippedBundles: [],
    entries: [ASSISTANT],
    localePatch: [{ id: 'locale', name: '@dsh-team/zh-locale' }],
    bundles: [
      {
        id: 'office-agents',
        patch: [
          { id: 'agent-preset-registry', config: { default: 'office-general' } },
          { insert: [GENERAL] },
        ],
      },
    ],
    clearedDefault,
  });
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture(disabled: readonly string[], output?: string) {
  const context = await startupOwnerFixture();
  cleanups.push(async () => {
    context.database.close();
    await rm(context.root, { recursive: true, force: true });
  });
  saveAgents(context.database, disabled);
  if (output !== undefined) context.daemon.setComposition(output);
  const { database, daemon } = context;
  const audits = () =>
    database
      .prepare(
        "SELECT event_type, target, target_email, details FROM audit_events WHERE event_type = 'instance.agent-default-cleared'",
      )
      .all();
  // Cleared-default audits already written when the first network create is submitted.
  const atNetwork: unknown[][] = [];
  daemon.beforeRequest((request) => {
    if (request.path.startsWith('/networks/create')) atNetwork.push(audits());
  });
  return { ...context, audits, atNetwork };
}

function saveAgents(database: DatabaseHandle, disabled: readonly string[]) {
  const ids = readAgentManifest().agents.map(({ id }) => id);
  writeAgentSettings(
    database,
    Object.fromEntries(ids.map((id) => [id, !disabled.includes(id)])),
    ids,
  );
}

/** The disabled agent list each managed composition helper of these requests was given. */
function disabledLists(requests: readonly StartupRequest[]): unknown[] {
  return requests
    .filter((request) => request.path.startsWith('/containers/create?name=dsh-team-compose-'))
    .map((request) => {
      const command: unknown[] = Array.isArray(request.body.Cmd) ? request.body.Cmd : [];
      const line = /^const DISABLED_AGENTS = (.*);$/m.exec(String(command[3]));
      const ids: unknown = line === null ? null : JSON.parse(line[1] ?? 'null');
      return ids;
    });
}

const beyondHelper = (requests: readonly StartupRequest[]) =>
  requests
    .map(({ method, path }) => `${method} ${path}`)
    .filter((request) => /networks\/create|name=dsh-team-u-|\/connect/.test(request));

it('records one cleared-default audit for the employee before the network is created', async () => {
  const { audits, atNetwork, input, owner } = await fixture(
    ['office-slides'],
    composition('office-slides'),
  );

  expect(await owner.startUserContainer(input)).toMatchObject({
    outcome: 'starting',
    containerId: START_CONTAINER,
  });

  const expected = [
    {
      event_type: 'instance.agent-default-cleared',
      target: START_USER,
      target_email: EMAIL,
      details: '{"agent":"office-slides"}',
    },
  ];
  expect(audits()).toEqual(expected);
  expect(atNetwork).toEqual([expected]);
});

it('records no cleared-default audit when the helper cleared nothing', async () => {
  const { audits, atNetwork, input, owner } = await fixture(['office-slides'], composition(null));

  expect(await owner.startUserContainer(input)).toMatchObject({ outcome: 'starting' });

  expect(audits()).toEqual([]);
  expect(atNetwork).toEqual([[]]);
});

it('gives the helper exactly the specialists disabled for this start, in manifest order', async () => {
  const { daemon, input, owner } = await fixture(
    ['office-slides', 'office-data'],
    composition(null),
  );

  await owner.startUserContainer(input);

  expect(disabledLists(daemon.requests)).toEqual([['office-data', 'office-slides']]);
});

it('gives the helper an empty disabled list when every agent is enabled', async () => {
  const { audits, daemon, input, owner } = await fixture([]);

  expect(await owner.startUserContainer(input)).toMatchObject({ outcome: 'starting' });

  expect(disabledLists(daemon.requests)).toEqual([[]]);
  expect(audits()).toEqual([]);
});

it.each([
  ['changed email', `UPDATE users SET email = 'renamed@example.test' WHERE id = '${START_USER}'`],
  ['disabled', `UPDATE users SET status = 'disabled' WHERE id = '${START_USER}'`],
  [
    'audit write failure',
    "CREATE TEMP TRIGGER abort_cleared BEFORE INSERT ON audit_events WHEN NEW.event_type = 'instance.agent-default-cleared' BEGIN SELECT RAISE(ABORT, 'cleared-audit-aborted'); END",
  ],
])(
  'fails the start before any network with no cleared-default audit on %s',
  async (_label, change) => {
    const { daemon, database, input, owner } = await fixture(
      ['office-slides'],
      composition('office-slides'),
    );
    daemon.beforeRequest((request) => {
      if (request.path.startsWith(`/containers/${START_HELPER}/logs?`)) database.exec(change);
    });

    const error: unknown = await owner
      .startUserContainer(input)
      .catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(FAILED);
    expect(JSON.stringify(error)).not.toContain('office-slides');
    // Nothing else is written either: no other audit and no instance row.
    expect(database.prepare('SELECT event_type FROM audit_events').all()).toEqual([]);
    expect(database.prepare('SELECT * FROM instances').all()).toEqual([]);
    expect(beyondHelper(daemon.requests)).toEqual([]);
    expect(daemon.containers.has(START_CONTAINER)).toBe(false);
  },
);
