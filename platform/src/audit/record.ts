import type { DatabaseHandle } from '../db/index.ts';
import { hasBoundedEmailLength } from '../db/index.ts';
import { readAgentManifest, readPluginCatalog } from '../plugin-catalog/index.ts';

interface AuditEvent {
  readonly type: string;
  readonly createdAt: number;
  readonly actorEmail?: string;
  readonly targetEmail?: string;
  readonly target?: string;
  readonly sourceAddress?: string;
  readonly details?: Record<string, unknown>;
}

const INSERT_AUDIT =
  'INSERT INTO audit_events (created_at, event_type, details, actor_email, target_email, target, source_address) VALUES (?, ?, ?, ?, ?, ?, ?)';

const UNKNOWN_EVENT_TYPE = 'Unknown audit event type';
const INVALID_STOP_REASON = 'Invalid audit details field "reason"';
const INVALID_FAILURE_CODE = 'Invalid audit details field "code"';
const INVALID_AGENT = 'Invalid audit details field "agent"';
const INVALID_PACKAGE = 'Invalid audit details field "package"';
const INVALID_SYNC_OUTCOME = 'Invalid audit details field "outcome"';

const STOP_REASONS: Record<string, true> = {
  idle: true,
  admin: true,
  disabled: true,
  error: true,
};

export type InstanceStopReason = 'idle' | 'admin' | 'disabled' | 'error';

const SYNC_OUTCOMES: Record<string, true> = { replaced: true, skipped: true };

export type ProfileSyncOutcome = 'replaced' | 'skipped';

// The closed `instance.start-failed` failure codes; each is also the first line of its last error.
export const PROFILE_INCOMPATIBLE = 'profile-incompatible';
export const PROFILE_UNRECOGNIZED = 'profile-unrecognized';

export function validateStopReason(value: unknown): asserts value is InstanceStopReason {
  if (typeof value !== 'string' || !Object.hasOwn(STOP_REASONS, value))
    throw new Error(INVALID_STOP_REASON);
}

export function validateFailureCode(
  value: unknown,
): asserts value is typeof PROFILE_INCOMPATIBLE | typeof PROFILE_UNRECOGNIZED {
  if (value !== PROFILE_INCOMPATIBLE && value !== PROFILE_UNRECOGNIZED)
    throw new Error(INVALID_FAILURE_CODE);
}

export function validateSyncOutcome(value: unknown): asserts value is ProfileSyncOutcome {
  if (typeof value !== 'string' || !Object.hasOwn(SYNC_OUTCOMES, value))
    throw new Error(INVALID_SYNC_OUTCOME);
}

interface DetailField {
  readonly name: string;
  readonly required: boolean;
  readonly validate: (value: unknown) => string;
  readonly missing: string;
}

const STOP_REASON: DetailField = {
  name: 'reason',
  required: true,
  validate: (value) => {
    validateStopReason(value);
    return value;
  },
  missing: INVALID_STOP_REASON,
};
const FAILURE_CODE: DetailField = {
  name: 'code',
  required: false,
  validate: (value) => {
    validateFailureCode(value);
    return value;
  },
  missing: INVALID_FAILURE_CODE,
};

/** A specialist the administrator can disable; written only when its personal default is cleared. */
const AGENT: DetailField = {
  name: 'agent',
  required: true,
  validate: (value) => {
    if (
      typeof value !== 'string' ||
      !readAgentManifest().agents.some(({ id, disableable }) => disableable && id === value)
    )
      throw new Error(INVALID_AGENT);
    return value;
  },
  missing: INVALID_AGENT,
};

/** A preinstalled package synced before start, by its id in the current plugin catalog. */
const PACKAGE: DetailField = {
  name: 'package',
  required: true,
  validate: (value) => {
    if (typeof value !== 'string' || !readPluginCatalog().entries.some(({ id }) => id === value))
      throw new Error(INVALID_PACKAGE);
    return value;
  },
  missing: INVALID_PACKAGE,
};
const SYNC_OUTCOME: DetailField = {
  name: 'outcome',
  required: true,
  validate: (value) => {
    validateSyncOutcome(value);
    return value;
  },
  missing: INVALID_SYNC_OUTCOME,
};

const EVENT_DETAIL_FIELDS: Record<string, readonly DetailField[]> = {
  'account.registered': [],
  'login.succeeded': [],
  'login.failed': [],
  'logout.succeeded': [],
  'password.changed': [],
  'account.disabled': [],
  'account.enabled': [],
  'account.deleted': [],
  'password.reset': [],
  'admin.created': [],
  'admin.promoted': [],
  'model-config.updated': [],
  'runtime-config.updated': [],
  'plugin-catalog.updated': [],
  'plugin-sources.updated': [],
  'web-tools.updated': [],
  'ragflow-config.updated': [],
  'retrieval-config.updated': [],
  'document-server-config.updated': [],
  'agent-catalog.updated': [],
  'instance.restarted': [],
  'instance.config-reset': [],
  'instance.created': [],
  'instance.started': [],
  'instance.ready': [],
  'instance.stopped': [STOP_REASON],
  'instance.start-failed': [FAILURE_CODE],
  'instance.profile-synced': [PACKAGE, SYNC_OUTCOME],
  'instance.agent-default-cleared': [AGENT],
};

function projectDetails(type: string, details: Record<string, unknown> | undefined): string {
  const fields = Object.hasOwn(EVENT_DETAIL_FIELDS, type) ? EVENT_DETAIL_FIELDS[type] : undefined;
  if (fields === undefined) {
    throw new Error(UNKNOWN_EVENT_TYPE);
  }

  // Only validated closed strings are copied, so extra or unserializable fields are never read.
  const projected: Record<string, string> = {};
  for (const field of fields) {
    if (details === undefined || !Object.hasOwn(details, field.name)) {
      if (field.required) throw new Error(field.missing);
      continue;
    }
    projected[field.name] = field.validate(details[field.name]);
  }
  return JSON.stringify(projected);
}

export function recordAuditEvent(db: DatabaseHandle, event: AuditEvent): void {
  if (
    (event.actorEmail !== undefined && !hasBoundedEmailLength(event.actorEmail)) ||
    (event.targetEmail !== undefined && !hasBoundedEmailLength(event.targetEmail))
  ) {
    throw new Error('Audit email exceeds 254 Unicode code points');
  }
  const details = projectDetails(event.type, event.details);
  db.prepare(INSERT_AUDIT).run(
    event.createdAt,
    event.type,
    details,
    event.actorEmail ?? null,
    event.targetEmail ?? null,
    event.target ?? null,
    event.sourceAddress ?? null,
  );
}
