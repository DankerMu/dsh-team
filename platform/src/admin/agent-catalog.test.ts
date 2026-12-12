import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import type { DatabaseHandle } from '../db/index.ts';
import type * as CatalogModule from '../plugin-catalog/index.ts';
import { SOURCE, withApp } from '../../test/auth-fixture.ts';
import { administrator, putConfig } from '../../test/admin-config-fixture.ts';

interface ShippedAgent {
  id: string;
  name: string;
  description: string;
  version: string;
  disableable: boolean;
}
const SHIPPED = (
  JSON.parse(
    readFileSync(new URL('../../../plugins/office-agents/agents.json', import.meta.url), 'utf8'),
  ) as { agents: ShippedAgent[] }
).agents;
const fault = vi.hoisted(() => ({ unreadable: false, swapDisableable: false }));
vi.mock('../plugin-catalog/index.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof CatalogModule>();
  return {
    ...actual,
    readAgentManifest: (path?: string) => {
      if (fault.unreadable) throw new Error('Agent manifest fault injected');
      const manifest = actual.readAgentManifest(path);
      if (!fault.swapDisableable) return manifest;
      // The rule follows the manifest field: office-writer locked, office-general disableable.
      return {
        agents: manifest.agents.map((agent) =>
          agent.id === 'office-general' || agent.id === 'office-writer'
            ? { ...agent, disableable: !agent.disableable }
            : agent,
        ),
      };
    },
  };
});
afterEach(() => {
  fault.unreadable = false;
  fault.swapDisableable = false;
});

const PATH = '/_platform/api/admin/agent-catalog';
const SENTINEL = 'AGENT_CATALOG_INPUT_SENTINEL';
const INVALID = {
  statusCode: 400,
  error: 'Bad Request',
  message:
    'Invalid agent catalog; provide exactly { entries: [{ id, enabled }] } covering every manifest agent once. ' +
    'enabled must be a boolean; agents that are not disableable must stay enabled',
};
const IDS = [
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
const projected = (disabled: readonly string[] = []) =>
  SHIPPED.map(({ id, name, description, version, disableable }) => ({
    id,
    name,
    description,
    version,
    disableable,
    enabled: !disabled.includes(id),
  }));
const submission = (disabled: readonly string[] = []) =>
  IDS.map((id) => ({ id, enabled: !disabled.includes(id) }));
const rows = (database: DatabaseHandle) =>
  database.prepare('SELECT agent_id, enabled FROM agent_settings ORDER BY rowid').all();
const auditRows = (database: DatabaseHandle) =>
  database.prepare('SELECT * FROM audit_events ORDER BY id').all();

it('reports every manifest agent in file order, enabled when nothing is stored', async () => {
  await withApp(async (app, database) => {
    const { cookie } = await administrator(app, database);

    const response = await app.inject({ url: PATH, headers: { cookie } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ entries: projected() });
    expect(projected().map(({ id }) => id)).toEqual(IDS);
  });
});

it('reads stored states, keeps non-disableable agents enabled and ignores ids outside the manifest', async () => {
  await withApp(async (app, database) => {
    const { cookie } = await administrator(app, database);
    database
      .prepare(
        "INSERT INTO agent_settings VALUES ('office-general', 0), ('office-slides', 0), ('retired-agent', 0), ('office-data', 1)",
      )
      .run();

    const response = await app.inject({ url: PATH, headers: { cookie } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ entries: projected(['office-slides']) });
  });
});

it('replaces the stored states with one actor/source audit and a running-instance snapshot', async () => {
  await withApp(async (app, database) => {
    const { user, cookie } = await administrator(app, database);
    database.prepare("INSERT INTO agent_settings VALUES ('retired-agent', 0)").run();

    const saved = await putConfig(
      app,
      PATH,
      cookie,
      { entries: submission(['office-data', 'office-slides']) },
      SOURCE,
    );
    const read = await app.inject({ url: PATH, headers: { cookie } });

    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({
      entries: projected(['office-data', 'office-slides']),
      runningInstances: 0,
    });
    expect(read.json()).toEqual({ entries: projected(['office-data', 'office-slides']) });
    expect(rows(database)).toEqual(
      IDS.map((id) => ({
        agent_id: id,
        enabled: id === 'office-data' || id === 'office-slides' ? 0 : 1,
      })),
    );
    expect(
      database
        .prepare(
          "SELECT actor_email, target_email, target, source_address, details FROM audit_events WHERE event_type = 'agent-catalog.updated'",
        )
        .all(),
    ).toEqual([
      {
        actor_email: user.email,
        target_email: null,
        target: null,
        source_address: SOURCE,
        details: '{}',
      },
    ]);
  });
});

it.each([
  ['disabling the non-disableable office-general', { entries: submission(['office-general']) }],
  ['an unknown id', { entries: submission().with(2, { id: SENTINEL, enabled: true }) }],
  ['a missing id', { entries: submission().slice(1) }],
  ['a duplicate id', { entries: submission().with(1, { id: 'office-general', enabled: true }) }],
  ['an extra unknown entry', { entries: [...submission(), { id: SENTINEL, enabled: true }] }],
  [
    'a string enabled',
    { entries: submission().with(3, { id: 'office-minutes', enabled: 'false' as never }) },
  ],
  [
    'a null enabled',
    { entries: submission().with(3, { id: 'office-minutes', enabled: null as never }) },
  ],
  ['a missing enabled', { entries: submission().with(3, { id: 'office-minutes' } as never) }],
  [
    'an extra entry key',
    {
      entries: submission().with(0, {
        id: 'office-general',
        enabled: true,
        [SENTINEL]: 1,
      } as never),
    },
  ],
  [
    'an entry echoing the response-only name',
    {
      entries: submission().with(1, {
        id: 'office-writer',
        enabled: true,
        name: SENTINEL,
      } as never),
    },
  ],
  ['an extra envelope key', { entries: submission(), [SENTINEL]: true }],
  ['a non-object entry', { entries: submission().with(0, SENTINEL as never) }],
  ['non-array entries', { entries: { id: SENTINEL } }],
  ['an empty object', {}],
  ['null', null],
  ['an array body', [SENTINEL]],
])(
  'rejects %s with the fixed message and leaves stored states and audits unchanged',
  async (_label, payload) => {
    await withApp(async (app, database, lines) => {
      const { cookie } = await administrator(app, database);
      database.prepare("INSERT INTO agent_settings VALUES ('office-writer', 0)").run();
      const before = { rows: rows(database), audits: auditRows(database) };

      const response = await putConfig(app, PATH, cookie, JSON.stringify(payload));

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual(INVALID);
      expect((response.body + lines.join('')).includes(SENTINEL)).toBe(false);
      expect({ rows: rows(database), audits: auditRows(database) }).toEqual(before);
    });
  },
);

it('derives the non-disableable rule from the manifest field rather than the agent id', async () => {
  fault.swapDisableable = true;
  await withApp(async (app, database) => {
    const { cookie } = await administrator(app, database);

    const locked = await putConfig(app, PATH, cookie, { entries: submission(['office-writer']) });
    const saved = await putConfig(app, PATH, cookie, { entries: submission(['office-general']) });

    expect(locked.statusCode).toBe(400);
    expect(locked.json()).toEqual(INVALID);
    expect(saved.statusCode).toBe(200);
    const { entries } = saved.json<{ entries: { id: string; enabled: boolean }[] }>();
    expect(entries.slice(0, 2).map(({ id, enabled }) => [id, enabled])).toEqual([
      ['office-general', false],
      ['office-writer', true],
    ]);
  });
});

it('fails application construction when the agent manifest cannot be read', async () => {
  fault.unreadable = true;

  await expect(withApp(() => Promise.resolve())).rejects.toThrow('Agent manifest fault injected');
});
