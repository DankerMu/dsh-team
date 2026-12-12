import type { FastifyInstance, FastifySchema } from 'fastify';
import { recordAuditEvent } from '../audit/index.ts';
import { getSessionUser, readSessionCookie } from '../auth/index.ts';
import type { SourceAddressResolver } from '../auth/index.ts';
import { readSettings, writeSettings, SettingsValidationError } from '../db/index.ts';
import type { DatabaseHandle, Settings } from '../db/index.ts';
import { isPlainObject } from '../plain-object.ts';
import { ADMIN_ERRORS as ERRORS } from './empty-body.ts';

export interface AdminConfigOptions {
  database: DatabaseHandle;
  resolveSourceAddress: SourceAddressResolver;
}
interface ConfigStore<Stored> {
  read(database: DatabaseHandle): Stored;
  /** Throws `SettingsValidationError` for a rejected patch; the boundary answers it as 400. */
  write(database: DatabaseHandle, patch: Record<string, unknown>): void;
}
const SETTINGS_STORE: ConfigStore<Settings> = { read: readSettings, write: writeSettings };
interface ConfigDescriptor<Stored> {
  name:
    | 'agent-catalog'
    | 'model'
    | 'runtime'
    | 'plugin-catalog'
    | 'plugin-sources'
    | 'web-tools'
    | 'ragflow'
    | 'retrieval'
    | 'document-server';
  path: string;
  auditType:
    | 'model-config.updated'
    | 'runtime-config.updated'
    | 'plugin-catalog.updated'
    | 'plugin-sources.updated'
    | 'web-tools.updated'
    | 'ragflow-config.updated'
    | 'retrieval-config.updated'
    | 'document-server-config.updated'
    | 'agent-catalog.updated';
  bodySchema: FastifySchema['body'];
  responseSchema: {
    readonly type: 'object';
    readonly additionalProperties: false;
    readonly required: readonly string[];
    readonly properties: Readonly<Record<string, unknown>>;
  };
  invalidMessage: string;
  validationGuidance?: string;
  patch(body: unknown): Record<string, unknown> | null;
  /** Storage behind the route; the settings table when omitted. */
  store?: ConfigStore<Stored>;
  project(stored: Stored): Record<string, unknown>;
  validate?(stored: Stored): void;
}
export const ERROR_SCHEMA = {
  type: 'object',
  required: ['statusCode', 'error', 'message'],
  properties: {
    statusCode: { type: 'integer' },
    error: { type: 'string' },
    message: { type: 'string' },
  },
} as const;

export class ClientConfigValidationError extends Error {}

/** Contract schema of a whole-list `{ entries: [{ id, <valueKey> }] }` body; `submittedEntries` enforces it. */
export function entriesBodySchema(description: string, valueKey: string, value: object) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['entries'],
    properties: {
      entries: {
        type: 'array',
        description,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', valueKey],
          properties: { id: { type: 'string' }, [valueKey]: value },
        },
      },
    },
  };
}

/**
 * The submitted `valueKey` per id, or null unless the body is exactly `{ entries: [{ id, <valueKey> }] }`
 * naming `size` distinct ids; values are left for the descriptor to check.
 */
export function submittedEntries(
  body: unknown,
  size: number,
  valueKey: string,
): Map<unknown, unknown> | null {
  if (!isPlainObject(body) || Object.keys(body).join() !== 'entries') return null;
  const { entries } = body;
  if (!Array.isArray(entries) || entries.length !== size) return null;
  const itemKeys = ['id', valueKey].sort().join();
  const values = new Map<unknown, unknown>();
  for (const item of entries as unknown[]) {
    if (!isPlainObject(item) || Object.keys(item).sort().join() !== itemKeys) return null;
    values.set(item.id, item[valueKey]);
  }
  return values.size === size ? values : null;
}

/** Internal transport/commit boundary for administrator configuration descriptors. */
export function registerConfigRoute(
  app: FastifyInstance,
  options: AdminConfigOptions,
  descriptor: ConfigDescriptor<Settings>,
): void;
export function registerConfigRoute<Stored>(
  app: FastifyInstance,
  options: AdminConfigOptions,
  descriptor: ConfigDescriptor<Stored> & { store: ConfigStore<Stored> },
): void;
export function registerConfigRoute<Stored>(
  app: FastifyInstance,
  { database, resolveSourceAddress }: AdminConfigOptions,
  descriptor: ConfigDescriptor<Stored>,
): void {
  // The overloads admit a descriptor without a store only when it stores Settings.
  const store = descriptor.store ?? (SETTINGS_STORE as unknown as ConfigStore<Stored>);
  const invalid = { statusCode: 400, error: 'Bad Request', message: descriptor.invalidMessage };
  const response = {
    200: descriptor.responseSchema,
    400: ERROR_SCHEMA,
    401: ERROR_SCHEMA,
    403: ERROR_SCHEMA,
    413: ERROR_SCHEMA,
    415: ERROR_SCHEMA,
    500: ERROR_SCHEMA,
  };
  const storageFailure = `Administrator ${descriptor.name} configuration storage failure`;
  app.setErrorHandler((error, _request, reply) => {
    const status = error instanceof Error && 'statusCode' in error ? error.statusCode : undefined;
    if (status === 400) return reply.code(400).send(invalid);
    if (status === 413 || status === 415) return reply.code(status).send(ERRORS[status]);
    app.log.error(storageFailure);
    return reply.code(500).send(ERRORS[500]);
  });
  app.get(
    descriptor.path,
    {
      schema: { summary: `Read administrator ${descriptor.name} configuration`, response },
    },
    (_request, reply) => {
      try {
        return descriptor.project(store.read(database));
      } catch {
        app.log.error(storageFailure);
        return reply.code(500).send(ERRORS[500]);
      }
    },
  );
  app.put<{ Body: unknown }>(
    descriptor.path,
    {
      schema: {
        summary: `Save administrator ${descriptor.name} configuration`,
        body: descriptor.bodySchema,
        response: {
          ...response,
          200: {
            ...descriptor.responseSchema,
            required: [...descriptor.responseSchema.required, 'runningInstances'],
            properties: {
              ...descriptor.responseSchema.properties,
              runningInstances: {
                type: 'integer',
                minimum: 0,
                description:
                  'Save-time running-instance snapshot, not a live configuration-drift count.',
              },
            },
          },
        },
      },
      // The descriptor checks the envelope; canonical settings validation owns raw value domains.
      validatorCompiler: () => (value: unknown) => ({ value }),
    },
    (request, reply) => {
      try {
        const patch = descriptor.patch(request.body);
        if (patch === null) return reply.code(400).send(invalid);
        const commit = database.transaction(() => {
          const now = Date.now();
          const token = readSessionCookie(request.headers.cookie);
          const actor = token === null ? null : getSessionUser(database, token, now, false);
          if (actor === null) return reply.code(401).send(ERRORS[401]);
          if (actor.role !== 'admin') return reply.code(403).send(ERRORS[403]);
          // Persisted corruption must escape the client-validation catch as a storage failure.
          store.read(database);
          try {
            store.write(database, patch);
          } catch (error) {
            if (!(error instanceof SettingsValidationError)) throw error;
            throw new ClientConfigValidationError(error.message);
          }
          if (descriptor.validate !== undefined) {
            const stored = store.read(database);
            try {
              descriptor.validate(stored);
            } catch (error) {
              // Descriptor validation errors are safe client guidance, not storage failures.
              if (!(error instanceof Error)) throw error;
              throw new ClientConfigValidationError(error.message);
            }
          }
          recordAuditEvent(database, {
            type: descriptor.auditType,
            createdAt: now,
            actorEmail: actor.email,
            sourceAddress: resolveSourceAddress(request),
          });
          // COUNT without GROUP BY always returns one row, including for an empty table.
          const running = database
            .prepare<[], { runningInstances: number }>(
              "SELECT COUNT(*) AS runningInstances FROM instances WHERE status = 'running'",
            )
            .get() as { runningInstances: number };
          return { ...descriptor.project(store.read(database)), ...running };
        });
        return commit();
      } catch (error) {
        // Catch only after the transaction has rolled back any settings writes.
        if (error instanceof ClientConfigValidationError) {
          const message =
            descriptor.validationGuidance === undefined
              ? error.message
              : `${error.message}. ${descriptor.validationGuidance}`;
          return reply.code(400).send({ ...invalid, message });
        }
        app.log.error(storageFailure);
        return reply.code(500).send(ERRORS[500]);
      }
    },
  );
}
