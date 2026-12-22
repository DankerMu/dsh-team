import { request as httpRequest } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { createSession } from '../src/auth/index.ts';
import type { DatabaseHandle } from '../src/db/index.ts';
import { jsonRequestHeaders } from './auth-fixture.ts';
import { registerAccount } from './auth-tcp-fixture.ts';

export const MODEL_CONFIG = {
  baseURL: 'http://models.invalid/v1',
  models: [{ name: 'alpha', contextWindow: 500000 }, { name: 'beta' }],
  defaultModel: 'beta',
};

/** Migrations 5–7 seed these rows; they are every unmodified database's settings baseline. */
export const SEEDED_SETTINGS = [
  { key: 'documentServerJwtSecret', value: '""' },
  { key: 'documentServerUrl', value: '""' },
  { key: 'pluginCatalog', value: '{}' },
  {
    key: 'pluginRegistries',
    value: '["https://registry.npmjs.org/","https://registry.npmmirror.com/"]',
  },
  { key: 'ragflowApiKey', value: '""' },
  { key: 'ragflowBaseUrl', value: '""' },
  { key: 'registryProbeEnabled', value: 'true' },
  { key: 'retrievalKeywordsWeight', value: '0.7' },
  { key: 'retrievalRerankId', value: '""' },
  { key: 'retrievalSimilarityThreshold', value: '0.2' },
  { key: 'retrievalTopK', value: '8' },
  { key: 'webToolsEnabled', value: 'false' },
];

/** The seeded rows in key order with the given keys' stored JSON text replaced. */
export function seededWith(overrides: Readonly<Record<string, string>>) {
  return SEEDED_SETTINGS.map((row) => {
    const value = Object.hasOwn(overrides, row.key) ? overrides[row.key] : undefined;
    return value === undefined ? row : { key: row.key, value };
  });
}

export function settingsRows(database: DatabaseHandle): unknown[] {
  return database.prepare('SELECT * FROM settings ORDER BY key').all();
}

/** A string payload is sent verbatim; any other value is sent as its JSON text. */
export function putConfig(
  app: FastifyInstance,
  path: string,
  cookie: string,
  payload: unknown,
  remoteAddress?: string,
) {
  return app.inject({
    method: 'PUT',
    url: path,
    headers: jsonRequestHeaders({ cookie }),
    payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
    ...(remoteAddress === undefined ? {} : { remoteAddress }),
  });
}

export async function administrator(app: FastifyInstance, database: DatabaseHandle) {
  const user = await registerAccount(app, 'admin@example.com');
  database.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(user.id);
  const cookie = `platform_session=${createSession(database, user.id, Date.now())}`;
  return { user, cookie };
}

/** Install before listen; mutate authority only after entry admission while body bytes remain held. */
export function delayedConfigBody(
  app: FastifyInstance,
  path: string,
  method: 'PUT' | 'POST' | 'DELETE' = 'PUT',
) {
  const admitted = Promise.withResolvers<undefined>();
  app.addHook('preParsing', (request, _reply, payload, done) => {
    if (request.url === path && request.method === method) admitted.resolve(undefined);
    done(null, payload);
  });
  return async (base: string, cookie: string, body: string, invalidate: () => void) => {
    const completed = Promise.withResolvers<{ status: number; body: string }>();
    const request = httpRequest(
      `${base}${path}`,
      {
        method,
        headers: {
          ...jsonRequestHeaders({ cookie }),
          'content-length': String(Buffer.byteLength(body)),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', completed.reject);
        response.on('end', () => {
          completed.resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    request.on('error', completed.reject);
    try {
      request.write(body.slice(0, 1));
      await Promise.race([
        admitted.promise,
        completed.promise.then(() => {
          throw new Error('request completed before body admission');
        }),
      ]);
      invalidate();
      request.end(body.slice(1));
      return await completed.promise;
    } finally {
      request.destroy();
    }
  };
}

/** Change current authority at a held public request boundary, never its cached entry identity. */
export function loseAdministratorAuthority(
  database: DatabaseHandle,
  userId: string,
  change: 'revoke' | 'demote' | 'disable',
): void {
  if (change === 'revoke')
    database.prepare('DELETE FROM platform_sessions WHERE user_id=?').run(userId);
  else if (change === 'demote')
    database.prepare("UPDATE users SET role='employee' WHERE id=?").run(userId);
  else database.prepare("UPDATE users SET status='disabled' WHERE id=?").run(userId);
}
