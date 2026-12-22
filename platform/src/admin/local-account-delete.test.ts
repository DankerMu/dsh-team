import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSession } from '../auth/index.ts';
import type { DatabaseHandle } from '../db/index.ts';
import { UserResourcesRefusedError } from '../orchestrator/index.ts';
import type { InstanceService } from '../orchestrator/index.ts';
import { SOURCE, jsonRequestHeaders, withApp } from '../../test/auth-fixture.ts';
import { adminTokenPath, isSameMachine } from './local-account-delete.ts';

const PATH = '/_platform/local/account-delete';
const ADMIN = 'admin0000001';
const TARGET = 'target000001';
const OTHER = 'other0000001';
const TARGET_EMAIL = 'zhang.san@example.com';
const OTHER_EMAIL = 'li.si@example.com';
const NOT_FOUND = { statusCode: 404, error: 'Not Found', message: 'Not Found' };
const UNAUTHORIZED = { statusCode: 401, error: 'Unauthorized', message: 'Unauthorized' };
const INVALID = {
  statusCode: 400,
  error: 'Bad Request',
  message: 'Invalid account deletion request',
};
const conflict = (message: string, reason: string) => ({
  statusCode: 409,
  error: 'Conflict',
  message,
  reason,
});
const IN_PROGRESS = conflict('Account operation in progress', 'operation-in-progress');
const SNAPSHOTS = [
  'SELECT * FROM users ORDER BY rowid',
  'SELECT * FROM platform_sessions ORDER BY rowid',
  'SELECT * FROM instances ORDER BY rowid',
  'SELECT * FROM audit_events ORDER BY id',
] as const;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function root(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-team-local-delete-'));
  roots.push(directory);
  return directory;
}

function snapshot(database: DatabaseHandle): unknown[] {
  return SNAPSHOTS.map((sql) => database.prepare(sql).all());
}

/** Every call is unexpected except the resource removal, which `hold` can keep pending once. */
function stub() {
  const unexpected = (): never => {
    throw new Error('Unexpected instance service call');
  };
  let gate: PromiseWithResolvers<undefined> | undefined;
  const reached = Promise.withResolvers<undefined>();
  const removeUserResources = vi.fn<(userId: string) => Promise<void>>(async () => {
    reached.resolve(undefined);
    const held = gate;
    gate = undefined;
    await held?.promise;
  });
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
  };
  return {
    service,
    removeUserResources,
    hold() {
      gate = Promise.withResolvers<undefined>();
      const release = gate.resolve;
      return {
        reached: reached.promise,
        release: () => {
          release(undefined);
        },
      };
    },
  };
}

/** The only administrator, a disabled employee with a stopped instance, an active employee. */
function seed(database: DatabaseHandle): string {
  const user = database.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)');
  user.run(ADMIN, 'admin@example.com', 'unused', 'admin', 'active', 1);
  user.run(TARGET, TARGET_EMAIL, 'unused', 'employee', 'disabled', 2);
  user.run(OTHER, OTHER_EMAIL, 'unused', 'employee', 'active', 3);
  database.prepare("INSERT INTO instances(user_id,status) VALUES (?,'stopped')").run(TARGET);
  return `platform_session=${createSession(database, ADMIN, Date.now())}`;
}

interface Answer {
  status: number;
  body: unknown;
}

/** Raw HTTP so that a header can be repeated; an array value is sent as separate lines. */
function post(
  base: string,
  authorization: string | string[] | undefined,
  body = JSON.stringify({ email: TARGET_EMAIL }),
  contentType = 'application/json',
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const repeated = typeof authorization === 'string' ? [authorization] : (authorization ?? []);
    // An array of raw headers gets no default Host; Node's server requires one.
    const headers = [
      'host',
      new URL(base).host,
      'content-type',
      contentType,
      ...repeated.flatMap((value) => ['authorization', value]),
    ];
    const sent = httpRequest(`${base}${PATH}`, { method: 'POST', headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        try {
          const parsed: unknown = JSON.parse(text);
          resolve({ status: response.statusCode ?? 0, body: parsed });
        } catch {
          reject(new Error(`Non-JSON answer ${String(response.statusCode)}`));
        }
      });
    });
    sent.on('error', reject);
    sent.end(body);
  });
}

interface Entry {
  app: FastifyInstance;
  database: DatabaseHandle;
  lines: string[];
  cookie: string;
  base: string;
  tokenPath: string;
  bearer: string;
  token: string;
  service: ReturnType<typeof stub>;
}

/** A listening app with the entry's token file (unless `tokenFile` is false) and a service stub. */
async function withEntry(
  run: (entry: Entry) => Promise<void>,
  options: { withService?: boolean; tokenFile?: boolean } = {},
) {
  const service = stub();
  const tokenPath = adminTokenPath(await root());
  await withApp(
    async (app, database, lines) => {
      const cookie = seed(database);
      const base = await app.listen({ host: '127.0.0.1', port: 0 });
      const token = options.tokenFile === false ? '' : await readFile(tokenPath, 'utf8');
      const bearer = `Bearer ${token}`;
      await run({ app, database, lines, cookie, base, tokenPath, bearer, token, service });
    },
    false,
    [],
    undefined,
    {
      ...(options.withService === false ? {} : { instanceService: service.service }),
      ...(options.tokenFile === false ? {} : { adminTokenPath: tokenPath }),
    },
  );
}

describe('same-machine check', () => {
  it.each([
    ['127.0.0.1', '127.0.0.1', true],
    ['::1', '::1', true],
    ['172.18.0.2', '172.18.0.2', true],
    ['::ffff:127.0.0.1', '127.0.0.1', true],
    ['::ffff:172.18.0.2', '::ffff:172.18.0.2', true],
    ['172.18.0.1', '172.18.0.2', false],
    ['::ffff:127.0.0.1', '::1', false],
    ['127.0.0.1', '::1', false],
    [undefined, '127.0.0.1', false],
    ['127.0.0.1', undefined, false],
    [undefined, undefined, false],
    ['', '', false],
    ['localhost', 'localhost', false],
  ])('treats peer %j and local %j as same machine: %s', (remote, local, same) => {
    expect(isSameMachine(remote, local)).toBe(same);
  });
});

describe('entry admission', () => {
  it.each([
    ['a valid body and token', JSON.stringify({ email: TARGET_EMAIL }), 'application/json'],
    ['a malformed JSON body', '{"email":', 'application/json'],
    ['a non-JSON media type', 'email', 'text/plain'],
    ['an oversized body', `{"email":"${'a'.repeat(2 * 1024 * 1024)}"}`, 'application/json'],
  ])(
    'answers an injected request with %s exactly like an unknown platform path',
    async (_label, payload, type) => {
      await withEntry(async ({ app, database, bearer, service }) => {
        const before = snapshot(database);
        const unknown = await app.inject({ method: 'POST', url: '/_platform/local/unknown' });

        const response = await app.inject({
          method: 'POST',
          url: PATH,
          remoteAddress: '127.0.0.1',
          headers: { 'content-type': type, authorization: bearer },
          payload,
        });

        expect(unknown.statusCode).toBe(404);
        expect(unknown.json()).toEqual(NOT_FOUND);
        expect(response.statusCode).toBe(404);
        expect(response.body).toBe(unknown.body);
        expect(response.headers['content-type']).toBe(unknown.headers['content-type']);
        expect(snapshot(database)).toEqual(before);
        expect(service.removeUserResources).not.toHaveBeenCalled();
      });
    },
  );

  it('answers 404 to a local request with any token when no token path was given', async () => {
    await withEntry(
      async ({ base, database, tokenPath, service }) => {
        const before = snapshot(database);

        const answer = await post(base, `Bearer ${'a'.repeat(64)}`);

        expect(answer.status).toBe(404);
        expect(answer.body).toEqual(NOT_FOUND);
        expect(snapshot(database)).toEqual(before);
        expect(service.removeUserResources).not.toHaveBeenCalled();
        expect(await readdir(join(tokenPath, '..'))).toEqual([]);
      },
      { tokenFile: false },
    );
  });

  it('rejects a missing, repeated, malformed or different token with 401 before the body', async () => {
    await withEntry(async ({ base, database, bearer, token, service }) => {
      const before = snapshot(database);
      const flipped = `${token.slice(0, 63)}${token.endsWith('0') ? '1' : '0'}`;
      const tail = (token.slice(32) === '0'.repeat(32) ? '1' : '0').repeat(32);
      const attempts = [
        undefined,
        [bearer, bearer],
        `Bearer ${token.slice(0, 63)}`,
        `Bearer ${token}0`,
        `Bearer ${flipped}`,
        `Bearer ${token.slice(0, 32)}${tail}`,
        `bearer ${token}`,
        `Bearer ${token.toUpperCase()}`,
        `Bearer  ${token}`,
        token,
        '',
      ];

      const answers = [];
      for (const authorization of attempts) answers.push(await post(base, authorization));
      const typed = await post(base, `Bearer ${flipped}`, 'email', 'text/plain');

      for (const answer of [...answers, typed]) {
        expect(answer.status).toBe(401);
        expect(answer.body).toEqual(UNAUTHORIZED);
      }
      expect(snapshot(database)).toEqual(before);
      expect(service.removeUserResources).not.toHaveBeenCalled();
    });
  });
});

describe('local account deletion', () => {
  it.each([
    ['an extra key', '{"email":"zhang.san@example.com","extra":1}'],
    ['a non-string email', '{"email":1}'],
    ['an array', '[]'],
    ['an empty object', '{}'],
    ['a string', '"zhang.san@example.com"'],
    ['an invalid email', '{"email":"not an email"}'],
    ['malformed JSON', '{"email":'],
    ['an empty body', ''],
  ])('answers %s with the fixed 400 and no effect', async (_label, body) => {
    await withEntry(async ({ base, database, bearer, service }) => {
      const before = snapshot(database);

      const answer = await post(base, bearer, body);

      expect(answer).toMatchObject({ status: 400, body: INVALID });
      expect(snapshot(database)).toEqual(before);
      expect(service.removeUserResources).not.toHaveBeenCalled();
    });
  });

  it('answers a media type without a parser with the fixed 415 and a text body with 400', async () => {
    await withEntry(async ({ base, bearer }) => {
      const text = await post(base, bearer, JSON.stringify({ email: TARGET_EMAIL }), 'text/plain');
      const answer = await post(base, bearer, 'email=x', 'application/x-www-form-urlencoded');

      expect(text).toMatchObject({ status: 400, body: INVALID });

      expect(answer).toMatchObject({
        status: 415,
        body: {
          statusCode: 415,
          error: 'Unsupported Media Type',
          message: 'JSON request body required',
        },
      });
    });
  });

  it('answers the body 400 before the missing-service 503, and 503 without effect', async () => {
    await withEntry(
      async ({ base, database, bearer }) => {
        const before = snapshot(database);

        const invalid = await post(base, bearer, '{"email":"not an email"}');
        const unavailable = await post(base, bearer);

        expect(invalid).toMatchObject({ status: 400, body: INVALID });
        expect(unavailable).toMatchObject({
          status: 503,
          body: {
            statusCode: 503,
            error: 'Service Unavailable',
            message: 'Instance service unavailable',
          },
        });
        expect(snapshot(database)).toEqual(before);
      },
      { withService: false },
    );
  });

  it('answers an unknown email with the fixed 404 and no Docker request', async () => {
    await withEntry(async ({ base, database, bearer, service }) => {
      const before = snapshot(database);

      const answer = await post(base, bearer, JSON.stringify({ email: 'nobody@example.com' }));

      expect(answer).toMatchObject({
        status: 404,
        body: { statusCode: 404, error: 'Not Found', message: 'Account not found' },
      });
      expect(snapshot(database)).toEqual(before);
      expect(service.removeUserResources).not.toHaveBeenCalled();
    });
  });

  it('deletes through the shared implementation with no actor and no source address', async () => {
    await withEntry(async ({ base, database, bearer, service, lines, token }) => {
      const answer = await post(base, bearer, JSON.stringify({ email: ' Zhang.San@Example.com ' }));

      expect(answer).toMatchObject({ status: 200, body: { id: TARGET } });
      expect(service.removeUserResources.mock.calls).toEqual([[TARGET]]);
      expect(database.prepare('SELECT id FROM users ORDER BY rowid').all()).toEqual([
        { id: ADMIN },
        { id: OTHER },
      ]);
      expect(
        database
          .prepare(
            "SELECT actor_email,target_email,target,source_address,details FROM audit_events WHERE event_type='account.deleted'",
          )
          .all(),
      ).toEqual([
        {
          actor_email: null,
          target_email: 'z***@example.com',
          target: TARGET,
          source_address: null,
          details: '{}',
        },
      ]);
      const log = lines.join('\n');
      expect(log).toContain(PATH);
      expect(log).not.toContain(token);
      expect(log.toLowerCase()).not.toContain('zhang.san');
    });
  });

  it.each([
    ['an active account', OTHER_EMAIL, 'Account must be disabled before deletion', 'not-disabled'],
    [
      'the only administrator',
      'admin@example.com',
      'Cannot delete the last administrator account',
      'last-administrator',
    ],
  ])('maps the refusal of %s as is', async (_label, email, message, reason) => {
    await withEntry(async ({ base, database, bearer, service }) => {
      const before = snapshot(database);

      const answer = await post(base, bearer, JSON.stringify({ email }));

      expect(answer).toMatchObject({ status: 409, body: conflict(message, reason) });
      expect(snapshot(database)).toEqual(before);
      expect(service.removeUserResources).not.toHaveBeenCalled();
    });
  });

  it("maps the orchestrator's refusal as is", async () => {
    await withEntry(async ({ base, database, bearer, service }) => {
      service.removeUserResources.mockRejectedValueOnce(
        new UserResourcesRefusedError('owner-mismatch'),
      );
      const before = snapshot(database);

      const answer = await post(base, bearer);

      expect(answer).toMatchObject({
        status: 409,
        body: conflict('Employee resources have unexpected ownership', 'owner-mismatch'),
      });
      expect(snapshot(database)).toEqual(before);
    });
  });

  it('answers any other failure with the fixed 500 and logs no detail', async () => {
    await withEntry(async ({ base, database, bearer, service, lines }) => {
      service.removeUserResources.mockRejectedValueOnce(new Error('engine-detail-sentinel'));
      const before = snapshot(database);

      const answer = await post(base, bearer);

      expect(answer).toMatchObject({
        status: 500,
        body: { statusCode: 500, error: 'Internal Server Error', message: 'Internal Server Error' },
      });
      expect(snapshot(database)).toEqual(before);
      expect(lines.join('\n')).toContain('Local account deletion failure');
      expect(lines.join('\n')).not.toContain('engine-detail-sentinel');
    });
  });

  it('runs one deletion through the entry at a time and refuses a second at once', async () => {
    await withEntry(async ({ base, database, bearer, service }) => {
      database.prepare("UPDATE users SET status='disabled' WHERE id=?").run(OTHER);
      const held = service.hold();
      const first = post(base, bearer);
      await held.reached;

      const second = await post(base, bearer, JSON.stringify({ email: OTHER_EMAIL }));
      held.release();
      const completed = await first;
      const after = await post(base, bearer, JSON.stringify({ email: 'nobody@example.com' }));

      expect(second).toMatchObject({ status: 409, body: IN_PROGRESS });
      expect(completed).toMatchObject({ status: 200, body: { id: TARGET } });
      expect(after.status).toBe(404);
      expect(service.removeUserResources.mock.calls).toEqual([[TARGET]]);
      expect(database.prepare('SELECT id FROM users WHERE id=?').get(OTHER)).toEqual({ id: OTHER });
    });
  });

  it("shares the administrator routes' pending set: a held route deletion refuses the entry", async () => {
    await withEntry(async ({ app, base, bearer, cookie, service }) => {
      const held = service.hold();
      const route = app.inject({
        method: 'DELETE',
        url: `/_platform/api/admin/users/${TARGET}`,
        remoteAddress: SOURCE,
        headers: jsonRequestHeaders({ cookie }),
        payload: JSON.stringify({ email: TARGET_EMAIL }),
      });
      await held.reached;

      const entry = await post(base, bearer);
      held.release();
      const deleted = await route;

      expect(entry).toMatchObject({ status: 409, body: IN_PROGRESS });
      expect(deleted.statusCode).toBe(200);
      expect(service.removeUserResources.mock.calls).toEqual([[TARGET]]);
    });
  });

  it('publishes the route with its closed body and responses in the contract', async () => {
    await withEntry(async ({ app }) => {
      await app.ready();
      // @fastify/swagger's document from the running app; only the walked path is narrowed.
      const document = app.swagger() as unknown as {
        paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
      };
      const operation = document.paths[PATH]?.post;

      expect(Object.keys(operation?.responses ?? {})).toEqual([
        '200',
        '400',
        '401',
        '404',
        '409',
        '413',
        '415',
        '500',
        '503',
      ]);
    });
  });
});

describe('entry token file', () => {
  it('writes a fresh 0600 token at readiness over a leftover and removes it at close', async () => {
    const tokenPath = adminTokenPath(await root());
    await writeFile(tokenPath, 'leftover', { mode: 0o644 });
    const tokens: string[] = [];
    const start = () =>
      withApp(
        async (app) => {
          await app.ready();
          tokens.push(await readFile(tokenPath, 'utf8'));
          expect((await stat(tokenPath)).mode & 0o777).toBe(0o600);
        },
        false,
        [],
        undefined,
        { adminTokenPath: tokenPath },
      );

    await start();
    const afterFirst = await readdir(join(tokenPath, '..'));
    await start();

    expect(tokens).toHaveLength(2);
    for (const token of tokens) expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(tokens[0]).not.toBe(tokens[1]);
    expect(afterFirst).toEqual([]);
    expect(await readdir(join(tokenPath, '..'))).toEqual([]);
  });

  it.each([
    ['in a missing directory', (directory: string) => join(directory, 'absent', 'admin.token')],
    ['at a directory', (directory: string) => directory],
  ])('fails readiness when the token cannot be written %s', async (_label, place) => {
    const directory = join(await root(), 'data');
    await mkdir(directory);
    const tokenPath = place(directory);

    await withApp(
      async (app) => {
        await expect(app.ready()).rejects.toThrow();
      },
      false,
      [],
      undefined,
      { adminTokenPath: tokenPath },
    );

    expect((await stat(directory)).isDirectory()).toBe(true);
  });

  it('leaves a token file it never wrote when closed before readiness', async () => {
    const tokenPath = adminTokenPath(await root());
    await writeFile(tokenPath, 'another-service', { mode: 0o600 });

    await withApp(async () => Promise.resolve(), false, [], undefined, {
      adminTokenPath: tokenPath,
    });

    expect(await readFile(tokenPath, 'utf8')).toBe('another-service');
  });

  it('names admin.token in the data directory', () => {
    expect(adminTokenPath('/srv/data')).toBe('/srv/data/admin.token');
  });
});
