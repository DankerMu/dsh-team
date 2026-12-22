import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { expect, it, vi } from 'vitest';
import { recordAuditEvent } from '../audit/index.ts';
import { createSession } from '../auth/index.ts';
import { writeProfilePackage } from '../db/index.ts';
import type { DatabaseHandle } from '../db/index.ts';
import { UserResourcesRefusedError } from '../orchestrator/index.ts';
import type { InstanceService } from '../orchestrator/index.ts';
import { SOURCE, jsonRequestHeaders, withApp } from '../../test/auth-fixture.ts';
import { deleteAccount } from './account-delete.ts';

const ADMIN = 'admin0000001';
const TARGET = 'target000001';
const OTHER = 'other0000001';
const ADMIN_EMAIL = 'admin@example.com';
const TARGET_EMAIL = 'zhang.san@example.com';
const OTHER_EMAIL = 'li.si@example.com';
const REDACTED = 'z***@example.com';
const DIGEST = 'a'.repeat(64);
const SNAPSHOTS = [
  'SELECT * FROM users ORDER BY rowid',
  'SELECT * FROM platform_sessions ORDER BY rowid',
  'SELECT * FROM instances ORDER BY rowid',
  'SELECT * FROM creation_attempts ORDER BY rowid',
  'SELECT * FROM profile_packages ORDER BY rowid',
  'SELECT * FROM audit_events ORDER BY id',
] as const;
// The closed 409 reason set and its fixed messages, written from the task fixture.
const MESSAGES = {
  self: 'Cannot delete your own account',
  'last-administrator': 'Cannot delete the last administrator account',
  'not-disabled': 'Account must be disabled before deletion',
  'instance-active': 'Instance must be stopped before deletion',
  'creation-attempt': 'Instance creation is unsettled',
  'email-unredactable': 'Account email cannot be redacted',
  'lifecycle-unsettled': 'Instance lifecycle operation in progress',
  'owner-mismatch': 'Employee resources have unexpected ownership',
  'container-present': 'Employee container still exists',
  'network-endpoints': 'Employee network still has endpoints',
  'operation-in-progress': 'Account operation in progress',
} as const;
const OWN_CONFLICTS = [
  'self',
  'not-disabled',
  'instance-active',
  'creation-attempt',
  'email-unredactable',
] as const;
const PASSED_THROUGH = [
  'lifecycle-unsettled',
  'creation-attempt',
  'owner-mismatch',
  'container-present',
  'network-endpoints',
] as const;
const FIXED_400 = {
  statusCode: 400,
  error: 'Bad Request',
  message: 'Invalid account deletion request',
};
const FIXED_500 = {
  statusCode: 500,
  error: 'Internal Server Error',
  message: 'Internal Server Error',
};

function snapshot(database: DatabaseHandle): unknown[] {
  return SNAPSHOTS.map((sql) => database.prepare(sql).all());
}

function stub(overrides: Partial<InstanceService> = {}) {
  const unexpected = (): never => {
    throw new Error('Unexpected instance service call');
  };
  const removeUserResources = vi.fn<(userId: string) => Promise<void>>(() => Promise.resolve());
  const service: InstanceService = {
    reconcile: unexpected,
    start: unexpected,
    stop: unexpected,
    resetConfig: unexpected,
    status: unexpected,
    hasStartupWork: () => false,
    resolveUpstream: unexpected,
    recordActivity: () => undefined,
    flushActivity: () => Promise.resolve(),
    checkIdle: () => Promise.resolve(),
    close: () => Promise.resolve(),
    removeUserResources,
    ...overrides,
  };
  return { service, removeUserResources };
}

/** An administrator, a disabled employee with sessions, records and history, and a bystander. */
function seed(database: DatabaseHandle): string {
  const user = database.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)');
  user.run(ADMIN, ADMIN_EMAIL, 'unused', 'admin', 'active', 1);
  user.run(TARGET, TARGET_EMAIL, 'unused', 'employee', 'disabled', 2);
  user.run(OTHER, OTHER_EMAIL, 'unused', 'employee', 'active', 3);
  createSession(database, TARGET, Date.now());
  createSession(database, OTHER, Date.now());
  database.prepare("INSERT INTO instances(user_id,status) VALUES (?,'stopped')").run(TARGET);
  database
    .prepare("INSERT INTO instances(user_id,status,container_id) VALUES (?,'running',?)")
    .run(OTHER, 'c'.repeat(64));
  const placed = { placedSha256: DIGEST, skippedSeedSha256: null, pendingSeedSha256: null };
  writeProfilePackage(database, TARGET, 'office-agents', placed);
  writeProfilePackage(database, TARGET, 'office-hints', { ...placed, pendingSeedSha256: DIGEST });
  writeProfilePackage(database, OTHER, 'office-agents', placed);
  for (const event of [
    { type: 'account.registered', targetEmail: TARGET_EMAIL, target: TARGET },
    {
      type: 'login.succeeded',
      actorEmail: TARGET_EMAIL,
      targetEmail: TARGET_EMAIL,
      target: TARGET,
    },
    {
      type: 'account.disabled',
      actorEmail: ADMIN_EMAIL,
      targetEmail: TARGET_EMAIL,
      target: TARGET,
    },
    { type: 'account.registered', targetEmail: OTHER_EMAIL, target: OTHER },
  ])
    recordAuditEvent(database, { createdAt: 10, sourceAddress: SOURCE, ...event });
  return `platform_session=${createSession(database, ADMIN, Date.now())}`;
}

interface Deletion {
  app: FastifyInstance;
  database: DatabaseHandle;
  lines: string[];
  cookie: string;
  del: (
    userId?: string,
    payload?: string,
    headers?: Record<string, string>,
  ) => Promise<LightMyRequestResponse>;
}

async function withDeletion(
  service: InstanceService | undefined,
  run: (f: Deletion) => Promise<void>,
) {
  await withApp(
    async (app, database, lines) => {
      const cookie = seed(database);
      const del: Deletion['del'] = (
        userId = TARGET,
        payload = JSON.stringify({ email: TARGET_EMAIL }),
        headers = {},
      ) =>
        app.inject({
          method: 'DELETE',
          url: `/_platform/api/admin/users/${userId}`,
          remoteAddress: SOURCE,
          headers: { ...jsonRequestHeaders({ cookie }), ...headers },
          payload,
        });
      await run({ app, database, lines, cookie, del });
    },
    false,
    [],
    undefined,
    service === undefined ? {} : { instanceService: service },
  );
}

function direct(
  database: DatabaseHandle,
  service: InstanceService,
  authorize: (() => { id: string; email: string }) | null = null,
) {
  return deleteAccount({
    database,
    service,
    pending: new Set(),
    userId: TARGET,
    email: TARGET_EMAIL,
    authorize,
    sourceAddress: null,
    now: () => 5_000,
  });
}

it("publishes exactly the closed reasons in the route's 409 schema, all covered below", async () => {
  await withDeletion(undefined, async ({ app }) => {
    await app.ready();
    // @fastify/swagger's document from the running app; only the walked schema path is narrowed.
    const document = app.swagger() as unknown as {
      paths: Record<
        string,
        Record<
          string,
          {
            responses: Record<
              string,
              { content: Record<string, { schema: { properties: { reason: { enum: unknown } } } }> }
            >;
          }
        >
      >;
    };
    const reasons =
      document.paths['/_platform/api/admin/users/{userId}']?.delete?.responses['409']?.content[
        'application/json'
      ]?.schema.properties.reason.enum;
    const covered = new Set<string>([
      ...OWN_CONFLICTS,
      ...PASSED_THROUGH,
      'last-administrator',
      'operation-in-progress',
    ]);

    expect(reasons).toEqual(Object.keys(MESSAGES));
    expect([...covered].sort()).toEqual(Object.keys(MESSAGES).sort());
  });
});

it.each([
  ['null body', TARGET, 'null', 400],
  ['array body', TARGET, '[]', 400],
  ['empty object', TARGET, '{}', 400],
  ['numeric email', TARGET, '{"email":1}', 400],
  ['null email', TARGET, '{"email":null}', 400],
  ['extra field', TARGET, JSON.stringify({ email: TARGET_EMAIL, force: true }), 400],
  ['unnormalizable email', TARGET, '{"email":"not-an-email"}', 400],
  ['two at signs', TARGET, '{"email":"zhang@san@example.com"}', 400],
  ['malformed JSON', TARGET, '{"email":', 400],
  ['non-canonical user id', 'BAD-user', JSON.stringify({ email: TARGET_EMAIL }), 400],
  ['another account email', TARGET, JSON.stringify({ email: OTHER_EMAIL }), 400],
  ['oversized body', TARGET, JSON.stringify({ email: TARGET_EMAIL, p: 'x'.repeat(1048576) }), 413],
])('rejects a %s with a fixed body and no effect', async (_label, userId, payload, status) => {
  const { service, removeUserResources } = stub();
  await withDeletion(service, async ({ database, del }) => {
    const before = snapshot(database);

    const response = await del(userId, payload);

    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual(
      status === 400
        ? FIXED_400
        : { statusCode: 413, error: 'Payload Too Large', message: 'Request body too large' },
    );
    expect(snapshot(database)).toEqual(before);
    expect(removeUserResources).not.toHaveBeenCalled();
  });
});

it('rejects a non-JSON body as 415 without effect', async () => {
  const { service, removeUserResources } = stub();
  await withDeletion(service, async ({ database, del }) => {
    const before = snapshot(database);

    const response = await del(TARGET, '<email/>', { 'content-type': 'application/xml' });

    expect(response.statusCode).toBe(415);
    expect(snapshot(database)).toEqual(before);
    expect(removeUserResources).not.toHaveBeenCalled();
  });
});

it('accepts the confirmation email in any case and surrounding whitespace', async () => {
  const { service } = stub();
  await withDeletion(service, async ({ del }) => {
    const response = await del(TARGET, JSON.stringify({ email: '  Zhang.San@Example.COM ' }));

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ id: TARGET });
  });
});

it('answers the body 400 before the missing-service 503, and 503 without effect', async () => {
  await withDeletion(undefined, async ({ database, del }) => {
    const before = snapshot(database);

    const invalid = await del(TARGET, '{}');
    const unavailable = await del();

    expect(invalid.statusCode).toBe(400);
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json()).toEqual({
      statusCode: 503,
      error: 'Service Unavailable',
      message: 'Instance service unavailable',
    });
    expect(snapshot(database)).toEqual(before);
  });
});

it('answers 401 without a session, 403 for an employee and 404 for an unknown account', async () => {
  const { service, removeUserResources } = stub();
  await withDeletion(service, async ({ database, del }) => {
    const employee = `platform_session=${createSession(database, OTHER, Date.now())}`;
    const before = snapshot(database);

    const anonymous = await del(TARGET, undefined, { cookie: '' });
    const forbidden = await del(TARGET, undefined, { cookie: employee });
    const missing = await del('zzzzzzzzzzzz');

    expect(anonymous.statusCode).toBe(401);
    expect(forbidden.statusCode).toBe(403);
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({
      statusCode: 404,
      error: 'Not Found',
      message: 'Account not found',
    });
    expect(snapshot(database)).toEqual(before);
    expect(removeUserResources).not.toHaveBeenCalled();
  });
});

type Setup = (database: DatabaseHandle) => void;
const instance =
  (status: string, container: string | null): Setup =>
  (database) =>
    database
      .prepare('UPDATE instances SET status=?,container_id=? WHERE user_id=?')
      .run(status, container, TARGET);
it.each<[string, (typeof OWN_CONFLICTS)[number], string, string, Setup]>([
  ['oneself', 'self', ADMIN, ADMIN_EMAIL, () => undefined],
  ['an active account', 'not-disabled', OTHER, OTHER_EMAIL, () => undefined],
  ['a running instance', 'instance-active', TARGET, TARGET_EMAIL, instance('running', 'c1')],
  ['a starting instance', 'instance-active', TARGET, TARGET_EMAIL, instance('starting', null)],
  ['an error with a container', 'instance-active', TARGET, TARGET_EMAIL, instance('error', 'c1')],
  ['a stopped container', 'instance-active', TARGET, TARGET_EMAIL, instance('stopped', 'c1')],
  [
    'an unsettled creation attempt',
    'creation-attempt',
    TARGET,
    TARGET_EMAIL,
    (database) =>
      database
        .prepare(
          `INSERT INTO creation_attempts VALUES (?,'attempt-1',2,?,'image:test',?,
            '172.30.0.0/28','/managed/attempt.yml','network',?,NULL,5)`,
        )
        .run(TARGET, `sha256:${DIGEST}`, 'b'.repeat(64), 'c'.repeat(64)),
  ],
  [
    'an email whose redaction exceeds 254 code points',
    'email-unredactable',
    TARGET,
    `ab@${'d'.repeat(251)}`,
    (database) =>
      database.prepare('UPDATE users SET email=? WHERE id=?').run(`ab@${'d'.repeat(251)}`, TARGET),
  ],
])(
  'rejects %s as 409 before any resource removal and without effect',
  async (_label, reason, userId, email, setup) => {
    const { service, removeUserResources } = stub();
    await withDeletion(service, async ({ database, del }) => {
      setup(database);
      const before = snapshot(database);

      const response = await del(userId, JSON.stringify({ email }));

      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        statusCode: 409,
        error: 'Conflict',
        message: MESSAGES[reason],
        reason,
      });
      expect(snapshot(database)).toEqual(before);
      expect(removeUserResources).not.toHaveBeenCalled();
    });
  },
);

it.each(PASSED_THROUGH)(
  'passes the resource refusal %s through as 409 without database effect',
  async (reason) => {
    const { service, removeUserResources } = stub();
    removeUserResources.mockRejectedValueOnce(new UserResourcesRefusedError(reason));
    await withDeletion(service, async ({ database, del }) => {
      const before = snapshot(database);

      const response = await del();

      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        statusCode: 409,
        error: 'Conflict',
        message: MESSAGES[reason],
        reason,
      });
      expect(removeUserResources.mock.calls).toEqual([[TARGET]]);
      expect(snapshot(database)).toEqual(before);
    });
  },
);

it('counts administrator-role accounts, active or not, for the last-administrator rule', async () => {
  const { service, removeUserResources } = stub();
  await withDeletion(service, async ({ database }) => {
    database.prepare("UPDATE users SET role='admin' WHERE id=?").run(TARGET);
    database.prepare("UPDATE users SET status='disabled' WHERE id=?").run(ADMIN);

    expect(await direct(database, service)).toBe(TARGET);

    expect(database.prepare('SELECT id FROM users ORDER BY id').all()).toEqual([
      { id: ADMIN },
      { id: OTHER },
    ]);
    expect(
      database
        .prepare(
          "SELECT created_at,actor_email,target_email,target,source_address,details FROM audit_events WHERE event_type='account.deleted'",
        )
        .all(),
    ).toEqual([
      {
        created_at: 5_000,
        actor_email: null,
        target_email: REDACTED,
        target: TARGET,
        source_address: null,
        details: '{}',
      },
    ]);
    expect(removeUserResources.mock.calls).toEqual([[TARGET]]);
  });
});

it('rejects deleting the only administrator-role account without effect', async () => {
  const { service, removeUserResources } = stub();
  await withDeletion(service, async ({ database }) => {
    database.prepare("UPDATE users SET role='admin' WHERE id=?").run(TARGET);
    database.prepare("UPDATE users SET role='employee' WHERE id=?").run(ADMIN);
    const before = snapshot(database);

    await expect(direct(database, service)).rejects.toMatchObject({
      status: 409,
      reason: 'last-administrator',
    });

    expect(snapshot(database)).toEqual(before);
    expect(removeUserResources).not.toHaveBeenCalled();
  });
});

it('rechecks the actor before removing resources', async () => {
  const { service, removeUserResources } = stub();
  await withDeletion(service, async ({ database }) => {
    const before = snapshot(database);
    const lost = new Error('Actor lost authority');

    await expect(
      direct(database, service, () => {
        throw lost;
      }),
    ).rejects.toBe(lost);

    expect(snapshot(database)).toEqual(before);
    expect(removeUserResources).not.toHaveBeenCalled();
  });
});

it('fails a resource removal error as a fixed 500 without effect and completes on retry', async () => {
  const { service, removeUserResources } = stub();
  removeUserResources.mockRejectedValueOnce(new Error('private-docker-detail'));
  await withDeletion(service, async ({ database, lines, del }) => {
    const before = snapshot(database);

    const failed = await del();

    expect(failed.statusCode).toBe(500);
    expect(failed.json()).toEqual(FIXED_500);
    expect(snapshot(database)).toEqual(before);
    expect(lines.join('')).not.toContain('private-docker-detail');
    expect((await del()).statusCode).toBe(200);
    expect(removeUserResources.mock.calls).toEqual([[TARGET], [TARGET]]);
  });
});

it.each([
  [
    'the account.deleted audit',
    "CREATE TRIGGER fail BEFORE INSERT ON audit_events WHEN NEW.event_type='account.deleted' BEGIN SELECT RAISE(ABORT,'private-trigger'); END",
  ],
  [
    'the account row deletion',
    "CREATE TRIGGER fail BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT,'private-trigger'); END",
  ],
  [
    'the audit redaction',
    "CREATE TRIGGER fail BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT,'private-trigger'); END",
  ],
])('rolls everything back when %s fails and completes on retry', async (_label, trigger) => {
  const { service, removeUserResources } = stub();
  await withDeletion(service, async ({ database, lines, del }) => {
    database.exec(trigger);
    const before = snapshot(database);

    const failed = await del();

    expect(failed.statusCode).toBe(500);
    expect(failed.json()).toEqual(FIXED_500);
    expect(snapshot(database)).toEqual(before);
    expect(lines.join('')).not.toContain('private-trigger');
    database.exec('DROP TRIGGER fail');
    expect((await del()).statusCode).toBe(200);
    expect(removeUserResources.mock.calls).toEqual([[TARGET], [TARGET]]);
    expect(
      database
        .prepare("SELECT COUNT(*) AS n FROM audit_events WHERE event_type='account.deleted'")
        .get(),
    ).toEqual({ n: 1 });
  });
});

it('commits nothing when the account is re-enabled while resources are removed', async () => {
  let enable: (() => void) | undefined;
  const { service, removeUserResources } = stub();
  removeUserResources.mockImplementationOnce(() => {
    enable?.();
    return Promise.resolve();
  });
  await withDeletion(service, async ({ database, del }) => {
    enable = () => database.prepare("UPDATE users SET status='active' WHERE id=?").run(TARGET);
    const [, ...rest] = snapshot(database);

    const response = await del();

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ reason: 'not-disabled' });
    expect(snapshot(database)).toEqual([
      [
        {
          id: ADMIN,
          email: ADMIN_EMAIL,
          password_hash: 'unused',
          role: 'admin',
          status: 'active',
          created_at: 1,
        },
        {
          id: TARGET,
          email: TARGET_EMAIL,
          password_hash: 'unused',
          role: 'employee',
          status: 'active',
          created_at: 2,
        },
        {
          id: OTHER,
          email: OTHER_EMAIL,
          password_hash: 'unused',
          role: 'employee',
          status: 'active',
          created_at: 3,
        },
      ],
      ...rest,
    ]);
  });
});

it('deletes every row of the account, redacts its history and records one account.deleted', async () => {
  const { service, removeUserResources } = stub();
  await withDeletion(service, async ({ database, del }) => {
    const sessions = database
      .prepare('SELECT * FROM platform_sessions WHERE user_id<>? ORDER BY rowid')
      .all(TARGET);
    const otherInstances = database.prepare('SELECT * FROM instances WHERE user_id=?').all(OTHER);
    const otherPackages = database
      .prepare('SELECT * FROM profile_packages WHERE user_id=?')
      .all(OTHER);

    const response = await del();
    const anyTime: unknown = expect.any(Number);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ id: TARGET });
    expect(removeUserResources.mock.calls).toEqual([[TARGET]]);
    expect(database.prepare('SELECT id FROM users ORDER BY rowid').all()).toEqual([
      { id: ADMIN },
      { id: OTHER },
    ]);
    expect(database.prepare('SELECT * FROM platform_sessions ORDER BY rowid').all()).toEqual(
      sessions,
    );
    expect(database.prepare('SELECT * FROM instances').all()).toEqual(otherInstances);
    expect(database.prepare('SELECT * FROM profile_packages').all()).toEqual(otherPackages);
    const row = (actor: string | null, target: string | null, id: string, type: string) => ({
      created_at: 10,
      event_type: type,
      details: '{}',
      actor_email: actor,
      target_email: target,
      target: id,
      source_address: SOURCE,
    });
    expect(
      database
        .prepare(
          'SELECT created_at,event_type,details,actor_email,target_email,target,source_address FROM audit_events ORDER BY id',
        )
        .all(),
    ).toEqual([
      row(null, REDACTED, TARGET, 'account.registered'),
      row(REDACTED, REDACTED, TARGET, 'login.succeeded'),
      row(ADMIN_EMAIL, REDACTED, TARGET, 'account.disabled'),
      row(null, OTHER_EMAIL, OTHER, 'account.registered'),
      { ...row(ADMIN_EMAIL, REDACTED, TARGET, 'account.deleted'), created_at: anyTime },
    ]);
  });
});

it.each([
  [
    'an error instance without a container',
    (database: DatabaseHandle) =>
      database
        .prepare("UPDATE instances SET status='error',last_error=? WHERE user_id=?")
        .run('profile-unrecognized\nprofile not recognized', TARGET),
  ],
  [
    'no instance row',
    (database: DatabaseHandle) =>
      database.prepare('DELETE FROM instances WHERE user_id=?').run(TARGET),
  ],
])('deletes an account with %s', async (_label, setup) => {
  const { service } = stub();
  await withDeletion(service, async ({ database, del }) => {
    setup(database);

    const response = await del();

    expect(response.statusCode).toBe(200);
    expect(database.prepare('SELECT * FROM users WHERE id=?').all(TARGET)).toEqual([]);
    expect(database.prepare('SELECT * FROM instances WHERE user_id=?').all(TARGET)).toEqual([]);
  });
});

it('holds the account against a second deletion and enabling while resources are removed', async () => {
  const removal = Promise.withResolvers<undefined>();
  const reached = Promise.withResolvers<undefined>();
  const { service, removeUserResources } = stub();
  removeUserResources.mockImplementationOnce(async () => {
    reached.resolve(undefined);
    await removal.promise;
  });
  await withDeletion(service, async ({ app, cookie, database, del }) => {
    const first = del();
    await reached.promise;

    const second = await del();
    const enabling = await app.inject({
      method: 'PUT',
      url: `/_platform/api/admin/users/${TARGET}/status`,
      headers: jsonRequestHeaders({ cookie }),
      payload: '{"status":"active"}',
    });
    removal.resolve(undefined);

    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({
      statusCode: 409,
      error: 'Conflict',
      message: MESSAGES['operation-in-progress'],
      reason: 'operation-in-progress',
    });
    expect(enabling.statusCode).toBe(409);
    expect(enabling.json()).toMatchObject({ message: 'Account status operation in progress' });
    expect((await first).statusCode).toBe(200);
    expect(removeUserResources).toHaveBeenCalledTimes(1);
    expect(database.prepare('SELECT * FROM users WHERE id=?').all(TARGET)).toEqual([]);
    expect((await del()).statusCode).toBe(404);
  });
});

it('refuses deletion while a restart holds the same account', async () => {
  const stopping = Promise.withResolvers<undefined>();
  const reached = Promise.withResolvers<undefined>();
  const { service, removeUserResources } = stub({
    stop: async () => {
      reached.resolve(undefined);
      await stopping.promise;
    },
    start: () => Promise.resolve({ status: 'running', reason: null }),
  });
  await withDeletion(service, async ({ app, cookie, database, del }) => {
    const restart = app.inject({
      method: 'POST',
      url: `/_platform/api/admin/instances/${OTHER}/restart`,
      headers: jsonRequestHeaders({ cookie }),
      payload: '{}',
    });
    await reached.promise;
    const before = snapshot(database);

    const response = await del(OTHER, JSON.stringify({ email: OTHER_EMAIL }));
    stopping.resolve(undefined);

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ reason: 'operation-in-progress' });
    expect(snapshot(database)).toEqual(before);
    expect(removeUserResources).not.toHaveBeenCalled();
    expect((await restart).statusCode).toBe(200);
  });
});
