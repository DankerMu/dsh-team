import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyPluginCallback, FastifyRequest } from 'fastify';
import { parseAddress } from '../auth/index.ts';
import type { DatabaseHandle } from '../db/index.ts';
import type { InstanceService } from '../orchestrator/index.ts';
import {
  answerDeletion,
  BODY,
  confirmation,
  deleteAccount,
  DeletionRejection,
  ERRORS,
  RESPONSES,
  TRANSPORT,
} from './account-delete.ts';

// The gateway's answer to an unknown `/_platform/` path: a non-local caller learns nothing more.
const NOT_FOUND = { statusCode: 404, error: 'Not Found', message: 'Not Found' } as const;
const TOKEN = /^Bearer ([0-9a-f]{64})$/;

/** The entry's token file in the platform data directory; the service, CLI and tests share it. */
export function adminTokenPath(dataDir: string): string {
  return join(dataDir, 'admin.token');
}

/**
 * Both ends of the connection are the same address (an IPv4-mapped IPv6 address compared as
 * IPv4): only a connection from this machine to itself has that. A missing or non-IP end, as on a
 * closed connection or an injected request, is never the same machine. No header is read.
 */
export function isSameMachine(remote: string | undefined, local: string | undefined): boolean {
  if (remote === undefined || local === undefined) return false;
  const peer = parseAddress(remote);
  return peer !== undefined && peer === parseAddress(local);
}

/** Exactly one physical `Authorization` header holding exactly `Bearer <token>`. */
function hasToken(request: FastifyRequest, token: string | null): boolean {
  let headers = 0;
  for (let index = 0; index < request.raw.rawHeaders.length; index += 2) {
    if (request.raw.rawHeaders[index]?.toLowerCase() === 'authorization') headers += 1;
  }
  const candidate = TOKEN.exec(request.headers.authorization ?? '')?.[1];
  if (headers !== 1 || candidate === undefined || token === null) return false;
  return timingSafeEqual(Buffer.from(candidate), Buffer.from(token));
}

function absent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/**
 * `POST /_platform/local/account-delete`: the deployment command's way into the running service's
 * single account deletion. Only a same-machine connection carrying the token written at readiness
 * reaches the body; one deletion runs through it at a time and it shares `pending` with the
 * administrator routes. Registered without a token path or service too: the contract lists it.
 */
export const localAccountDeleteRoutes: FastifyPluginCallback<{
  database: DatabaseHandle;
  pending: Set<string>;
  tokenPath?: string;
  service?: InstanceService;
}> = (app, { database, pending, tokenPath, service }, done) => {
  let token: string | null = null;
  let written = false;
  let running = false;
  if (tokenPath !== undefined) {
    // onReady, not onListen: its failure fails startup instead of only being logged.
    app.addHook('onReady', async () => {
      try {
        await unlink(tokenPath);
      } catch (error) {
        if (!absent(error)) throw error;
      }
      const value = randomBytes(32).toString('hex');
      await writeFile(tokenPath, value, { flag: 'wx', mode: 0o600 });
      written = true;
      // The creation mode is filtered by the umask; this is the mode the file keeps.
      await chmod(tokenPath, 0o600);
      token = value;
    });
    // In-flight responses are written by now; only a file this service wrote is removed.
    app.addHook('onClose', async () => {
      token = null;
      if (!written) return;
      try {
        await unlink(tokenPath);
      } catch (error) {
        if (!absent(error)) throw error;
      }
    });
  }
  app.setErrorHandler(
    TRANSPORT.errorHandler(() => {
      app.log.error('Local account deletion failure');
      return ERRORS[500];
    }),
  );
  app.post<{ Body: unknown }>(
    '/_platform/local/account-delete',
    {
      // Both checks precede body parsing, so a non-local caller never sees a 400, 413 or 415.
      onRequest: (request, reply, next) => {
        const { remoteAddress, localAddress } = request.socket;
        if (tokenPath === undefined || !isSameMachine(remoteAddress, localAddress)) {
          void reply.code(404).send(NOT_FOUND);
          return;
        }
        if (!hasToken(request, token)) {
          void reply.code(401).send(ERRORS[401]);
          return;
        }
        next();
      },
      // The handler owns body validation so that every malformed body answers the fixed 400.
      validatorCompiler: () => (value: unknown) => ({ value }),
      schema: {
        summary: 'Delete a disabled account for the deployment command on this machine',
        body: BODY,
        response: RESPONSES,
      },
    },
    async (request, reply) => {
      const email = confirmation(request.body);
      if (email === null) return reply.code(400).send(ERRORS[400]);
      if (service === undefined) return reply.code(503).send(ERRORS[503]);
      if (running) {
        const busy = new DeletionRejection('operation-in-progress');
        return reply.code(busy.status).send(busy.body);
      }
      running = true;
      try {
        return await answerDeletion(reply, app.log, 'Local account deletion failure', () => {
          const account = database
            .prepare<[string], { id: string }>('SELECT id FROM users WHERE email = ?')
            .get(email);
          if (account === undefined) throw new DeletionRejection(404);
          return deleteAccount({
            database,
            service,
            pending,
            userId: account.id,
            email,
            authorize: null,
            sourceAddress: null,
            now: Date.now,
          });
        });
      } finally {
        running = false;
      }
    },
  );
  done();
};
