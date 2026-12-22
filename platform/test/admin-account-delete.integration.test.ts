import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { writeProfilePackage } from '../src/db/index.ts';
import type { DatabaseHandle } from '../src/db/index.ts';
import { accountStatusFixture } from './account-status-fixture.ts';
import { delayedConfigBody, loseAdministratorAuthority } from './admin-config-fixture.ts';
import { jsonRequestHeaders, readPublicIdentity } from './auth-fixture.ts';
import { expectUnauthorizedResponse, PASSWORD, withListeningApp } from './auth-tcp-fixture.ts';
import type { StartupDaemon } from './container-start-fixture.ts';
import { START_USER } from './container-start-fixture.ts';

const BYSTANDER = 'mnopqrstuvwx';
const EMAIL = 'zhang.san@example.com';
const REDACTED = 'z***@example.com';
const ADMIN_EMAIL = 'admin@example.com';
// Written from the task fixture, independently of the route's own reason table.
const REASONS = [
  'self',
  'last-administrator',
  'not-disabled',
  'instance-active',
  'creation-attempt',
  'email-unredactable',
  'lifecycle-unsettled',
  'owner-mismatch',
  'container-present',
  'network-endpoints',
  'operation-in-progress',
];

/** Two labelled volumes and an endpoint-free owned bridge, as a stopped instance leaves them. */
function seedResources(daemon: StartupDaemon, userId: string, subnet: string): void {
  for (const kind of ['home', 'work']) {
    const name = `dsh-team-${kind}-${userId}`;
    daemon.volumes.set(name, { Name: name, Labels: { 'dsh-team.user': userId } });
  }
  daemon.reply({
    method: 'POST',
    path: '/networks/create',
    body: {
      Name: `dsh-team-net-${userId}`,
      Driver: 'bridge',
      Labels: { 'dsh-team.user': userId },
      IPAM: { Driver: 'default', Config: [{ Subnet: subnet }] },
    },
  });
}

function dockerResources(daemon: StartupDaemon, userId: string) {
  return {
    volumes: [...daemon.volumes.keys()].filter((name) => name.endsWith(userId)),
    networks: [...daemon.networks.values()].filter(({ Name }) => Name.endsWith(userId)),
  };
}

function rows(database: DatabaseHandle): unknown[] {
  return [
    'SELECT * FROM users ORDER BY rowid',
    'SELECT * FROM platform_sessions ORDER BY rowid',
    'SELECT * FROM instances ORDER BY rowid',
    'SELECT * FROM profile_packages ORDER BY rowid',
    'SELECT * FROM audit_events ORDER BY id',
  ].map((sql) => database.prepare(sql).all());
}

async function send(base: string, userId: string, body: unknown, cookie?: string) {
  const response = await fetch(`${base}/_platform/api/admin/users/${userId}`, {
    method: 'DELETE',
    headers: jsonRequestHeaders(cookie === undefined ? {} : { cookie }),
    body: JSON.stringify(body),
  });
  const json: unknown = await response.json();
  return { status: response.status, body: json };
}

it('rejects an unauthenticated deletion with the fixed Unauthorized response', async () => {
  await withListeningApp(async (base) => {
    const response = await fetch(`${base}/_platform/api/admin/users/abcdefghijkl`, {
      method: 'DELETE',
      headers: jsonRequestHeaders(),
      body: JSON.stringify({ email: EMAIL }),
    });

    await expectUnauthorizedResponse(response);
  });
});

it('answers 403, 400, 404 and 409 over TCP without touching the database or Docker', async () => {
  const f = await accountStatusFixture();
  try {
    const base = await f.app.listen({ host: '127.0.0.1', port: 0 });
    const employee = f.cookie(BYSTANDER);
    const before = rows(f.database);
    const target = `${START_USER}@example.test`;

    const forbidden = await send(base, START_USER, { email: target }, employee);
    const invalid = await send(base, START_USER, { email: target, extra: 1 }, f.admin.cookie);
    const mismatch = await send(base, START_USER, { email: EMAIL }, f.admin.cookie);
    const missing = await send(base, 'zzzzzzzzzzzz', { email: target }, f.admin.cookie);
    const active = await send(base, START_USER, { email: target }, f.admin.cookie);
    const self = await send(base, f.admin.user.id, { email: ADMIN_EMAIL }, f.admin.cookie);
    const originless = await fetch(`${base}/_platform/api/admin/users/${START_USER}`, {
      method: 'DELETE',
      headers: jsonRequestHeaders({ cookie: f.admin.cookie, origin: undefined }),
      body: JSON.stringify({ email: target }),
    });

    expect(forbidden).toEqual({
      status: 403,
      body: { statusCode: 403, error: 'Forbidden', message: 'Forbidden' },
    });
    for (const rejected of [invalid, mismatch])
      expect(rejected).toEqual({
        status: 400,
        body: {
          statusCode: 400,
          error: 'Bad Request',
          message: 'Invalid account deletion request',
        },
      });
    expect(missing).toEqual({
      status: 404,
      body: { statusCode: 404, error: 'Not Found', message: 'Account not found' },
    });
    expect(active).toEqual({
      status: 409,
      body: {
        statusCode: 409,
        error: 'Conflict',
        message: 'Account must be disabled before deletion',
        reason: 'not-disabled',
      },
    });
    expect(self).toEqual({
      status: 409,
      body: {
        statusCode: 409,
        error: 'Conflict',
        message: 'Cannot delete your own account',
        reason: 'self',
      },
    });
    expect(originless.status).toBe(403);
    expect(await originless.json()).toEqual({
      statusCode: 403,
      error: 'Forbidden',
      message: 'Invalid request origin',
    });
    expect(rows(f.database)).toEqual(before);
    expect(f.daemon.requests).toEqual([]);
  } finally {
    await f.close();
  }
});

it.each(['revoke', 'demote'] as const)(
  'rechecks the administrator after a held body %s before any Docker request',
  async (change) => {
    let held: ReturnType<typeof delayedConfigBody> | undefined;
    const path = `/_platform/api/admin/users/${START_USER}`;
    const f = await accountStatusFixture((app) => {
      held = delayedConfigBody(app, path, 'DELETE');
    });
    try {
      f.database.prepare("UPDATE users SET status='disabled' WHERE id=?").run(START_USER);
      const base = await f.app.listen({ host: '127.0.0.1', port: 0 });
      if (held === undefined) throw new Error('Missing held body fixture');
      const before = rows(f.database);

      const response = await held(
        base,
        f.admin.cookie,
        JSON.stringify({ email: `${START_USER}@example.test` }),
        () => {
          loseAdministratorAuthority(f.database, f.admin.user.id, change);
        },
      );

      expect(response.status).toBe(change === 'revoke' ? 401 : 403);
      expect(rows(f.database).slice(2)).toEqual(before.slice(2));
      expect(f.database.prepare('SELECT status FROM users WHERE id=?').get(START_USER)).toEqual({
        status: 'disabled',
      });
      expect(f.daemon.requests).toEqual([]);
    } finally {
      await f.close();
    }
  },
);

it('deletes a disabled employee, frees the email and keeps its history redacted', async () => {
  const f = await accountStatusFixture();
  try {
    const base = await f.app.listen({ host: '127.0.0.1', port: 0 });
    const post = (path: string, body: unknown, cookie?: string) =>
      fetch(`${base}${path}`, {
        method: path.endsWith('/status') ? 'PUT' : 'POST',
        headers: jsonRequestHeaders(cookie === undefined ? {} : { cookie }),
        body: JSON.stringify(body),
      });
    const registered = await post('/_platform/api/register', { email: EMAIL, password: PASSWORD });
    expect(registered.status).toBe(201);
    const { id } = readPublicIdentity(await registered.json());
    expect((await post('/_platform/api/login', { email: EMAIL, password: PASSWORD })).status).toBe(
      200,
    );
    const disabled = await post(
      `/_platform/api/admin/users/${id}/status`,
      { status: 'disabled' },
      f.admin.cookie,
    );
    expect(disabled.status).toBe(204);
    f.database.prepare("INSERT INTO instances(user_id,status) VALUES (?,'stopped')").run(id);
    writeProfilePackage(f.database, id, 'office-agents', {
      placedSha256: 'a'.repeat(64),
      skippedSeedSha256: null,
      pendingSeedSha256: 'b'.repeat(64),
    });
    seedResources(f.daemon, id, '172.30.0.0/28');
    seedResources(f.daemon, BYSTANDER, '172.30.0.16/28');
    f.database
      .prepare("INSERT INTO instances(user_id,status,last_error) VALUES (?,'error',?)")
      .run(BYSTANDER, 'bystander-error');
    writeProfilePackage(f.database, BYSTANDER, 'office-hints', {
      placedSha256: 'c'.repeat(64),
      skippedSeedSha256: null,
      pendingSeedSha256: null,
    });
    const bystander = structuredClone(dockerResources(f.daemon, BYSTANDER));
    const others = () =>
      [
        'SELECT * FROM platform_sessions WHERE user_id<>? ORDER BY rowid',
        'SELECT * FROM instances WHERE user_id<>? ORDER BY rowid',
        'SELECT * FROM profile_packages WHERE user_id<>? ORDER BY rowid',
      ].map((sql) => f.database.prepare(sql).all(id));
    const kept = others();
    const accounts = f.database.prepare('SELECT * FROM users WHERE id<>? ORDER BY rowid').all(id);

    const deleted = await send(base, id, { email: ' Zhang.San@example.com ' }, f.admin.cookie);

    expect(deleted).toEqual({ status: 200, body: { id } });
    expect(dockerResources(f.daemon, id)).toEqual({ volumes: [], networks: [] });
    expect(dockerResources(f.daemon, BYSTANDER)).toEqual(bystander);
    expect(bystander.volumes).toHaveLength(2);
    expect(others()).toEqual(kept);
    const owned = (rows: unknown[]) =>
      rows.filter((row) => (row as { user_id?: unknown }).user_id === BYSTANDER);
    expect(kept.map(owned).map((rows) => rows.length)).toEqual([0, 1, 1]);
    expect(
      [
        'SELECT * FROM platform_sessions WHERE user_id=?',
        'SELECT * FROM instances WHERE user_id=?',
        'SELECT * FROM profile_packages WHERE user_id=?',
        'SELECT * FROM creation_attempts WHERE user_id=?',
      ].map((sql) => f.database.prepare(sql).all(id)),
    ).toEqual([[], [], [], []]);
    expect(f.database.prepare('SELECT * FROM users ORDER BY rowid').all()).toEqual(accounts);
    const list = await fetch(`${base}/_platform/api/admin/users?pageSize=100`, {
      headers: { cookie: f.admin.cookie },
    });
    const listed = (await list.json()) as { items: { id: string; email: string }[] };
    expect(listed.items.map((item) => item.email)).not.toContain(EMAIL);

    const again = await post('/_platform/api/register', { email: EMAIL, password: PASSWORD });
    expect(again.status).toBe(201);
    const renewed = readPublicIdentity(await again.json());
    expect(renewed.id).not.toBe(id);

    const audit = async (query: string) => {
      const response = await fetch(`${base}/_platform/api/admin/audit-events?${query}`, {
        headers: { cookie: f.admin.cookie },
      });
      expect(response.status).toBe(200);
      // The route's response schema fixes this shape; only the inspected fields are narrowed.
      return ((await response.json()) as { items: Record<string, unknown>[] }).items;
    };
    const byEmail = await audit(`email=${encodeURIComponent(EMAIL)}&pageSize=100`);
    expect(byEmail.map((item) => [item.type, item.target])).toEqual([
      ['account.registered', renewed.id],
    ]);
    const history = (await audit('pageSize=100'))
      .filter((item) => item.target === id)
      .map(({ type, actorEmail, targetEmail, details }) => ({
        type,
        actorEmail,
        targetEmail,
        details,
      }))
      .reverse();
    expect(history).toEqual([
      { type: 'account.registered', actorEmail: REDACTED, targetEmail: REDACTED, details: {} },
      { type: 'login.succeeded', actorEmail: REDACTED, targetEmail: REDACTED, details: {} },
      { type: 'account.disabled', actorEmail: ADMIN_EMAIL, targetEmail: REDACTED, details: {} },
      { type: 'account.deleted', actorEmail: ADMIN_EMAIL, targetEmail: REDACTED, details: {} },
    ]);
  } finally {
    await f.close();
  }
});

it('publishes the 200 receipt and the closed 409 reason set in the generated contract', () => {
  // Repository-generated OpenAPI; only the walked response schema path is narrowed.
  const contract = JSON.parse(
    readFileSync(new URL('../../schemas/openapi.json', import.meta.url), 'utf8'),
  ) as {
    paths: Record<
      string,
      Record<
        string,
        { responses: Record<string, { content: Record<string, { schema: unknown }> }> }
      >
    >;
  };
  const responses = contract.paths['/_platform/api/admin/users/{userId}']?.delete?.responses;
  const schema = (status: string) => responses?.[status]?.content['application/json']?.schema;

  expect(schema('200')).toEqual({
    type: 'object',
    additionalProperties: false,
    required: ['id'],
    properties: { id: { type: 'string' } },
  });
  expect(schema('409')).toEqual({
    type: 'object',
    additionalProperties: false,
    required: ['statusCode', 'error', 'message', 'reason'],
    properties: {
      statusCode: { type: 'integer' },
      error: { type: 'string' },
      message: { type: 'string' },
      reason: { type: 'string', enum: REASONS },
    },
  });
});
