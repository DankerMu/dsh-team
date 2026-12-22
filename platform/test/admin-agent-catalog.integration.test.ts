import { expect, it } from 'vitest';
import { createSession } from '../src/auth/index.ts';
import type { DatabaseHandle } from '../src/db/index.ts';
import { jsonRequestHeaders, withApp } from './auth-fixture.ts';
import { registerAccount, successfulLogin, withListeningApp } from './auth-tcp-fixture.ts';
import {
  administrator,
  delayedConfigBody,
  loseAdministratorAuthority,
} from './admin-config-fixture.ts';

const PATH = '/_platform/api/admin/agent-catalog';
const SENTINEL = 'AGENT_CATALOG_TCP_SENTINEL';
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
const submission = (disabled: readonly string[] = []) =>
  IDS.map((id) => ({ id, enabled: !disabled.includes(id) }));
const enabledStates = (body: unknown) =>
  (body as { entries: { id: string; enabled: boolean }[] }).entries.map(({ id, enabled }) => [
    id,
    enabled,
  ]);
const expectedStates = (disabled: readonly string[] = []) =>
  IDS.map((id) => [id, !disabled.includes(id)]);
const snapshot = (database: DatabaseHandle) => ({
  stored: database.prepare('SELECT * FROM agent_settings ORDER BY rowid').all(),
  audits: database.prepare('SELECT * FROM audit_events ORDER BY id').all(),
});
const REJECTED: readonly (readonly [string, unknown])[] = [
  ['office-general disabled', { entries: submission(['office-general']) }],
  ['an unknown id', { entries: submission().with(4, { id: SENTINEL, enabled: true }) }],
  ['a missing id', { entries: submission().slice(0, -1) }],
  ['a duplicate id', { entries: submission().with(2, { id: 'office-writer', enabled: true }) }],
  [
    'a non-boolean enabled',
    { entries: submission().with(5, { id: 'office-event', enabled: 0 } as never) },
  ],
  [
    'an unknown entry field',
    {
      entries: submission().with(6, {
        id: 'office-data',
        enabled: true,
        [SENTINEL]: true,
      } as never),
    },
  ],
  ['an unknown top-level field', { entries: submission(), [SENTINEL]: true }],
];

it('rejects anonymous and employee callers on both methods before touching stored states', async () => {
  await withListeningApp(async (base, app, database) => {
    const user = await registerAccount(app, 'agents-employee@example.com');
    const cookie = `platform_session=${createSession(database, user.id, Date.now())}`;
    const before = snapshot(database);
    const body = JSON.stringify({ entries: submission(['office-slides']) });

    for (const [headers, status] of [
      [jsonRequestHeaders(), 401],
      [jsonRequestHeaders({ cookie }), 403],
    ] as const) {
      const read = await fetch(`${base}${PATH}`, { headers });
      const saved = await fetch(`${base}${PATH}`, { method: 'PUT', headers, body });
      expect([read.status, saved.status]).toEqual([status, status]);
      expect([await read.json(), await saved.json()]).toEqual([
        expect.objectContaining({ statusCode: status }),
        expect.objectContaining({ statusCode: status }),
      ]);
    }
    expect(snapshot(database)).toEqual(before);
  });
});

it('rejects every invalid save over TCP, then saves, reads back and audits two disabled specialists on the version-10 ledger', async () => {
  await withListeningApp(async (base, app, database, lines) => {
    const user = await registerAccount(app, 'agents-admin@example.com');
    database.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(user.id);
    const login = await successfulLogin(base, user.email);
    const headers = jsonRequestHeaders({ cookie: login.header });
    const read = async () => {
      const response = await fetch(`${base}${PATH}`, { headers: { cookie: login.header } });
      expect(response.status).toBe(200);
      return await response.json();
    };
    const put = (body: unknown) =>
      fetch(`${base}${PATH}`, { method: 'PUT', headers, body: JSON.stringify(body) });
    const auditsOf = () =>
      database
        .prepare(
          'SELECT actor_email, target_email, target, details FROM audit_events WHERE event_type = ? ORDER BY id',
        )
        .all('agent-catalog.updated');
    expect(
      database.prepare('SELECT version FROM schema_migrations ORDER BY version').all(),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((version) => ({ version })));

    const initial = await read();
    expect(enabledStates(initial)).toEqual(expectedStates());

    const before = snapshot(database);
    for (const [label, body] of REJECTED) {
      const rejected = await put(body);
      const error = await rejected.text();

      expect([label, rejected.status]).toEqual([label, 400]);
      expect(JSON.parse(error)).toEqual(INVALID);
      expect(await read()).toEqual(initial);
      expect(snapshot(database)).toEqual(before);
    }
    expect(lines.join('').includes(SENTINEL)).toBe(false);

    const saved = await put({ entries: submission(['office-data', 'office-slides']) });
    const savedBody: unknown = await saved.json();

    expect(saved.status).toBe(200);
    expect(savedBody).toMatchObject({ runningInstances: 0 });
    expect(enabledStates(savedBody)).toEqual(expectedStates(['office-data', 'office-slides']));
    expect(await read()).toEqual({ entries: (savedBody as { entries: unknown[] }).entries });
    expect(auditsOf()).toEqual([
      { actor_email: user.email, target_email: null, target: null, details: '{}' },
    ]);

    const restored = await put({ entries: submission() });

    expect(restored.status).toBe(200);
    expect(enabledStates(await restored.json())).toEqual(expectedStates());
    expect(enabledStates(await read())).toEqual(expectedStates());
    expect(auditsOf()).toHaveLength(2);
  });
});

it.each([
  ['revoke', 401],
  ['demote', 403],
] as const)(
  'refuses a delayed save after the admitted administrator loses authority (%s)',
  async (change, status) => {
    await withApp(async (app, database) => {
      const send = delayedConfigBody(app, PATH);
      const { user, cookie } = await administrator(app, database);
      const base = await app.listen({ host: '127.0.0.1', port: 0 });
      const before = snapshot(database);

      const response = await send(
        base,
        cookie,
        JSON.stringify({ entries: submission(['office-slides']) }),
        () => {
          loseAdministratorAuthority(database, user.id, change);
        },
      );

      expect(response.status).toBe(status);
      expect(snapshot(database)).toEqual(before);
    });
  },
);
