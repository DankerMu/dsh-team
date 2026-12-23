import type {
  FastifyBaseLogger,
  FastifyPluginCallback,
  FastifyReply,
  FastifyRequest,
} from 'fastify';
import { recordAuditEvent, redactAuditEmails, redactEmail } from '../audit/index.ts';
import {
  deleteUserSessions,
  getSessionUser,
  normalizeEmail,
  readSessionCookie,
} from '../auth/index.ts';
import type { SourceAddressResolver } from '../auth/index.ts';
import { deleteProfilePackages, hasBoundedEmailLength } from '../db/index.ts';
import type { DatabaseHandle } from '../db/index.ts';
import { UserResourcesRefusedError } from '../orchestrator/index.ts';
import type { InstanceService } from '../orchestrator/index.ts';
import { isPlainObject } from '../plain-object.ts';
import { ERROR_SCHEMA } from './config-route.ts';
import { ADMIN_ERRORS, emptyBodyPolicy } from './empty-body.ts';

/** The closed 409 reasons, each with its fixed message; the contract enum is these keys. */
export const CONFLICTS = {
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
type Conflict = keyof typeof CONFLICTS;
// Only the shared 400/413/415 transport mapping is used; the body itself is `{email}`.
export const TRANSPORT = emptyBodyPolicy('Invalid account deletion request');
export const ERRORS = {
  ...ADMIN_ERRORS,
  400: TRANSPORT.invalid,
  404: { statusCode: 404, error: 'Not Found', message: 'Account not found' },
  503: { statusCode: 503, error: 'Service Unavailable', message: 'Instance service unavailable' },
} as const;
const USER_ID = /^[a-z0-9]{12}$/;

export class DeletionRejection extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409;
  readonly reason: Conflict | null;
  readonly body: { statusCode: number; error: string; message: string; reason?: Conflict };
  constructor(cause: 400 | 401 | 403 | 404 | Conflict) {
    super('Account deletion rejected');
    if (typeof cause === 'number') {
      this.status = cause;
      this.reason = null;
      this.body = ERRORS[cause];
    } else {
      this.status = 409;
      this.reason = cause;
      this.body = { statusCode: 409, error: 'Conflict', message: CONFLICTS[cause], reason: cause };
    }
  }
}

interface Actor {
  readonly id: string;
  readonly email: string;
}
interface Target {
  email: string;
  role: 'admin' | 'employee';
  status: 'active' | 'disabled';
}
interface AccountDeletion {
  readonly database: DatabaseHandle;
  readonly service: InstanceService;
  /** Per-user single flight shared with account status and instance actions. */
  readonly pending: Set<string>;
  readonly userId: string;
  /** The normalized confirmation email; it must equal the account email. */
  readonly email: string;
  /** Returns the actor while it is still an active administrator, else throws; null: no actor. */
  readonly authorize: (() => Actor) | null;
  readonly sourceAddress: string | null;
  readonly now: () => number;
}

/** Every precondition, in the fixed order; read before removal and again inside the commit. */
function verify(input: AccountDeletion): { actor: Actor | null; target: Target } {
  const { database, userId } = input;
  const actor = input.authorize === null ? null : input.authorize();
  const target = database
    .prepare<[string], Target>('SELECT email,role,status FROM users WHERE id=?')
    .get(userId);
  if (target === undefined) throw new DeletionRejection(404);
  if (target.email !== input.email) throw new DeletionRejection(400);
  if (actor?.id === userId) throw new DeletionRejection('self');
  // The spec counts administrator-role accounts, active or not, unlike disabling, which
  // counts active administrators; another administrator-role account must remain.
  if (
    target.role === 'admin' &&
    database.prepare("SELECT 1 FROM users WHERE role='admin' AND id<>?").get(userId) === undefined
  )
    throw new DeletionRejection('last-administrator');
  if (target.status !== 'disabled') throw new DeletionRejection('not-disabled');
  // Deliberate one-line copy of isTerminalInstance (platform/src/orchestrator/identity.ts), which
  // the orchestrator does not export: a row must be stopped or error and own no container.
  if (
    database
      .prepare(
        "SELECT 1 FROM instances WHERE user_id=? AND NOT (status IN ('stopped','error') AND container_id IS NULL)",
      )
      .get(userId) !== undefined
  )
    throw new DeletionRejection('instance-active');
  // Any row is unsettled: the table has no status column.
  if (database.prepare('SELECT 1 FROM creation_attempts WHERE user_id=?').get(userId) !== undefined)
    throw new DeletionRejection('creation-attempt');
  // The audit write would refuse the redacted form, after the volumes were already gone.
  if (!hasBoundedEmailLength(redactEmail(target.email)))
    throw new DeletionRejection('email-unredactable');
  return { actor, target };
}

function commit(input: AccountDeletion): void {
  const { database, userId } = input;
  const { actor, target } = verify(input);
  deleteUserSessions(database, userId);
  database.prepare('DELETE FROM instances WHERE user_id=?').run(userId);
  deleteProfilePackages(database, userId);
  // creation_attempts gets no DELETE: verify found none, and a row would fail the foreign key.
  database.prepare('DELETE FROM users WHERE id=?').run(userId);
  const redacted = redactAuditEmails(database, target.email);
  recordAuditEvent(database, {
    type: 'account.deleted',
    createdAt: input.now(),
    ...(actor === null ? {} : { actorEmail: actor.email }),
    targetEmail: redacted,
    target: userId,
    ...(input.sourceAddress === null ? {} : { sourceAddress: input.sourceAddress }),
    details: {},
  });
}

/**
 * The single account deletion: every rejection happens before the first Docker deletion; the
 * employee's volumes, network and overlay go first, then one transaction rechecks everything and
 * deletes the account rows, redacts its audit emails and records `account.deleted`. A failure
 * after the removal leaves the account disabled and a retry completes. Resolves the deleted id.
 */
export async function deleteAccount(input: AccountDeletion): Promise<string> {
  const { database, pending, userId } = input;
  if (pending.has(userId)) throw new DeletionRejection('operation-in-progress');
  pending.add(userId);
  try {
    database.transaction(verify)(input);
    try {
      await input.service.removeUserResources(userId);
    } catch (error) {
      if (error instanceof UserResourcesRefusedError) throw new DeletionRejection(error.reason);
      throw error;
    }
    // Immediate: a read-then-write transaction must not meet a concurrent writer as SQLITE_BUSY.
    database.transaction(commit).immediate(input);
    return userId;
  } finally {
    pending.delete(userId);
  }
}

/**
 * Both entries' answer to one deletion: its `{ id }` receipt, a rejection's own status and body,
 * or, after logging the fixed `failure` text, the fixed 500.
 */
export async function answerDeletion(
  reply: FastifyReply,
  log: FastifyBaseLogger,
  failure: string,
  deletion: () => Promise<string>,
): Promise<{ id: string } | FastifyReply> {
  try {
    return { id: await deletion() };
  } catch (error) {
    if (error instanceof DeletionRejection) return await reply.code(error.status).send(error.body);
    log.error(failure);
    return await reply.code(500).send(ERRORS[500]);
  }
}

/** The normalized email of a body that is exactly `{ email: <string> }`; otherwise null. */
export function confirmation(body: unknown): string | null {
  if (!isPlainObject(body) || Object.keys(body).length !== 1 || !('email' in body)) return null;
  return typeof body.email === 'string' ? normalizeEmail(body.email) : null;
}

const FAILURE = {
  type: 'object',
  additionalProperties: false,
  required: ['statusCode', 'error', 'message', 'reason'],
  properties: {
    ...ERROR_SCHEMA.properties,
    reason: { type: 'string', enum: Object.keys(CONFLICTS) },
  },
} as const;
/** The `{ email }` body both deletion entries document; their handlers own the exact check. */
export const BODY = {
  type: 'object',
  required: ['email'],
  additionalProperties: false,
  properties: { email: { type: 'string' } },
} as const;
/** The responses both deletion entries declare; the administrator route adds its 403. */
export const RESPONSES = {
  200: {
    type: 'object',
    additionalProperties: false,
    required: ['id'],
    properties: { id: { type: 'string' } },
  },
  400: ERROR_SCHEMA,
  401: ERROR_SCHEMA,
  404: ERROR_SCHEMA,
  409: FAILURE,
  413: ERROR_SCHEMA,
  415: ERROR_SCHEMA,
  500: ERROR_SCHEMA,
  503: ERROR_SCHEMA,
} as const;

export const accountDeleteRoutes: FastifyPluginCallback<{
  database: DatabaseHandle;
  resolveSourceAddress: SourceAddressResolver;
  pending: Set<string>;
  service?: InstanceService;
}> = (app, { database, resolveSourceAddress, pending, service }, done) => {
  function authorize(request: FastifyRequest): Actor {
    const token = readSessionCookie(request.headers.cookie);
    const actor = token === null ? null : getSessionUser(database, token, Date.now(), false);
    if (actor === null) throw new DeletionRejection(401);
    if (actor.role !== 'admin') throw new DeletionRejection(403);
    return actor;
  }
  app.setErrorHandler(
    TRANSPORT.errorHandler(() => {
      app.log.error('Administrator account deletion failure');
      return ERRORS[500];
    }),
  );
  app.delete<{ Params: { userId: string }; Body: unknown }>(
    '/_platform/api/admin/users/:userId',
    {
      // The handler owns body validation so that every malformed body answers the fixed 400.
      validatorCompiler: () => (value: unknown) => ({ value }),
      schema: {
        summary: 'Delete a disabled account and its instance resources as an administrator',
        params: {
          type: 'object',
          required: ['userId'],
          additionalProperties: false,
          properties: { userId: { type: 'string', pattern: '^[a-z0-9]{12}$' } },
        },
        body: BODY,
        response: { ...RESPONSES, 403: ERROR_SCHEMA },
      },
    },
    async (request, reply) => {
      const { userId } = request.params;
      const email = confirmation(request.body);
      if (!USER_ID.test(userId) || email === null) return reply.code(400).send(ERRORS[400]);
      if (service === undefined) return reply.code(503).send(ERRORS[503]);
      return answerDeletion(reply, app.log, 'Administrator account deletion failure', () =>
        deleteAccount({
          database,
          service,
          pending,
          userId,
          email,
          authorize: () => authorize(request),
          sourceAddress: resolveSourceAddress(request),
          now: Date.now,
        }),
      );
    },
  );
  done();
};
