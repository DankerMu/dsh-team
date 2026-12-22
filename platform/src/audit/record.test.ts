import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations, openDatabase } from '../db/index.ts';
import type { DatabaseHandle } from '../db/index.ts';
import { recordAuditEvent } from './index.ts';

const SELECT_AUDIT =
  'SELECT created_at, event_type, details, actor_email, target_email, target, source_address FROM audit_events ORDER BY id';
const COUNT_AUDIT = 'SELECT COUNT(*) AS n FROM audit_events';

const CLOSED_EVENT_TYPES = [
  'account.registered',
  'login.succeeded',
  'login.failed',
  'logout.succeeded',
  'password.changed',
  'account.disabled',
  'account.enabled',
  'account.deleted',
  'password.reset',
  'admin.created',
  'admin.promoted',
  'model-config.updated',
  'runtime-config.updated',
  'plugin-catalog.updated',
  'plugin-sources.updated',
  'web-tools.updated',
  'ragflow-config.updated',
  'retrieval-config.updated',
  'document-server-config.updated',
  'agent-catalog.updated',
  'instance.restarted',
  'instance.config-reset',
  'instance.created',
  'instance.started',
  'instance.ready',
  'instance.stopped',
  'instance.start-failed',
  'instance.profile-synced',
  'instance.agent-default-cleared',
] as const;
// Events whose closed detail field is required, with one valid value each.
const REQUIRED_DETAILS: Partial<Record<string, Record<string, string>>> = {
  'instance.stopped': { reason: 'idle' },
  'instance.profile-synced': { package: 'office-agents', outcome: 'replaced' },
  'instance.agent-default-cleared': { agent: 'office-slides' },
};

const UNKNOWN_EVENT_TYPES = ['session.message', 'toString', 'constructor', '__proto__'] as const;
const STOP_REASONS = ['idle', 'admin', 'disabled', 'error'] as const;

const METADATA = {
  actorEmail: 'actor@example.com',
  targetEmail: 'target@example.com',
  target: 'user',
  sourceAddress: '192.0.2.20',
} as const;

const SECRETS = {
  password: 'attempted-password-SENTINEL',
  token: 'platform-session-token-SENTINEL',
  cookie: 'dsh-cookie-SENTINEL',
  apiKey: 'model-apiKey-SENTINEL',
  content: 'conversation-content-SENTINEL',
  note: 'unapproved-note',
};

const INVALID_REASON_SENTINEL = 'idle-admin-SENTINEL';
const WRITE_ABORT = 'audit-write-aborted';

interface AuditInput {
  type: string;
  createdAt: number;
  actorEmail?: string;
  targetEmail?: string;
  target?: string;
  sourceAddress?: string;
  details?: Record<string, unknown>;
}

// Object.create is typed as returning any; this object has no own "reason".
const INHERITED_REASON_DETAILS = Object.create({ reason: 'idle' }) as Record<string, unknown>;
// Object.create is typed as returning any; this object has no own "code".
const INHERITED_CODE_DETAILS = Object.create({ code: 'other' }) as Record<string, unknown>;
const INVALID_CODE_SENTINEL = 'profile-incompatible-SENTINEL';
// Object.create is typed as returning any; this object has no own "agent".
const INHERITED_AGENT_DETAILS = Object.create({ agent: 'office-slides' }) as Record<
  string,
  unknown
>;
const INVALID_AGENT_SENTINEL = 'office-retired-SENTINEL';
// Object.create is typed as returning any; this object has no own "package".
const INHERITED_PACKAGE_DETAILS = Object.assign(Object.create({ package: 'office-agents' }), {
  outcome: 'replaced',
}) as Record<string, unknown>;
const INVALID_OUTCOME_SENTINEL = 'replaced-SENTINEL';

const THROWING_TOJSON_EXTRA = {
  content: {
    toJSON() {
      throw new Error(SECRETS.content);
    },
  },
};

function expectedRow(
  type: string,
  createdAt: number,
  details: string,
  meta: Partial<Pick<AuditInput, 'actorEmail' | 'targetEmail' | 'target' | 'sourceAddress'>> | null,
) {
  return {
    created_at: createdAt,
    event_type: type,
    details,
    actor_email: meta?.actorEmail ?? null,
    target_email: meta?.targetEmail ?? null,
    target: meta?.target ?? null,
    source_address: meta?.sourceAddress ?? null,
  };
}

function rejectedMessage(db: DatabaseHandle, event: AuditInput, echoed: readonly string[]): string {
  let caught: unknown;
  try {
    recordAuditEvent(db, event);
  } catch (error) {
    caught = error;
  }
  if (!(caught instanceof Error)) {
    throw caught;
  }
  for (const fragment of echoed) {
    expect(caught.message).not.toContain(fragment);
  }
  expect(db.prepare(COUNT_AUDIT).get()).toEqual({ n: 0 });
  return caught.message;
}

describe('recordAuditEvent', () => {
  let db: DatabaseHandle;

  beforeEach(() => {
    db = openDatabase(':memory:');
    applyMigrations(db);
  });

  afterEach(() => {
    db.close();
  });

  it.each(['actorEmail', 'targetEmail'] as const)(
    'rejects over-limit %s and rolls back the enclosing transaction without echoing it',
    (field) => {
      const email = `a\0${'x'.repeat(251)}@b`;
      const write = db.transaction(() => {
        recordAuditEvent(db, { type: 'login.failed', createdAt: 1, actorEmail: 'kept@b' });
        recordAuditEvent(db, { type: 'login.failed', createdAt: 2, [field]: email });
      });

      expect(write).toThrow('Audit email exceeds 254 Unicode code points');
      expect(db.prepare(SELECT_AUDIT).all()).toEqual([]);
    },
  );

  it('preserves boundary astral emails and empty metadata without normalization', () => {
    const email = `${'\u{10000}'.repeat(252)}@B`;
    recordAuditEvent(db, {
      type: 'login.failed',
      createdAt: 1,
      actorEmail: email,
      targetEmail: '',
    });
    recordAuditEvent(db, {
      type: 'login.failed',
      createdAt: 2,
      actorEmail: '',
      targetEmail: email,
    });

    expect(db.prepare(SELECT_AUDIT).all()).toEqual([
      expectedRow('login.failed', 1, '{}', { actorEmail: email, targetEmail: '' }),
      expectedRow('login.failed', 2, '{}', { actorEmail: '', targetEmail: email }),
    ]);
  });

  it('persists login.succeeded with caller metadata and empty details', () => {
    recordAuditEvent(db, {
      type: 'login.succeeded',
      createdAt: 1_700_000_000_200,
      ...METADATA,
    });
    expect(db.prepare(SELECT_AUDIT).all()).toEqual([
      {
        created_at: 1_700_000_000_200,
        event_type: 'login.succeeded',
        details: '{}',
        actor_email: 'actor@example.com',
        target_email: 'target@example.com',
        target: 'user',
        source_address: '192.0.2.20',
      },
    ]);
  });

  it.each(CLOSED_EVENT_TYPES)(
    'persists %s metadata, NULL omissions, and projected details',
    (type) => {
      const required = REQUIRED_DETAILS[type];
      const projected = JSON.stringify(required ?? {});
      const details = { ...required, ...SECRETS };
      recordAuditEvent(db, { type, createdAt: 1_700_000_001_000, ...METADATA, details });
      recordAuditEvent(db, {
        type,
        createdAt: 1_700_000_002_000,
        ...(required === undefined ? {} : { details: required }),
      });
      expect(db.prepare(SELECT_AUDIT).all()).toEqual([
        expectedRow(type, 1_700_000_001_000, projected, METADATA),
        expectedRow(type, 1_700_000_002_000, projected, null),
      ]);
    },
  );

  it.each(UNKNOWN_EVENT_TYPES)(
    'rejects unknown event %j without inserting a row or echoing the identifier',
    (type) => {
      rejectedMessage(db, { type, createdAt: 1_700_000_003_000, ...METADATA }, [type]);
    },
  );

  it.each(STOP_REASONS)(
    'persists instance.stopped with reason %s and discards extra detail fields',
    (reason) => {
      recordAuditEvent(db, {
        type: 'instance.stopped',
        createdAt: 1_700_000_005_000,
        ...METADATA,
        details: { reason, ...SECRETS },
      });
      expect(db.prepare(SELECT_AUDIT).all()).toEqual([
        expectedRow('instance.stopped', 1_700_000_005_000, `{"reason":"${reason}"}`, METADATA),
      ]);
    },
  );

  it('discards cyclic extra fields without traversing them for empty-detail events', () => {
    const cyclic: Record<string, unknown> = { password: SECRETS.password };
    cyclic.self = cyclic;
    recordAuditEvent(db, {
      type: 'login.failed',
      createdAt: 1_700_000_006_000,
      actorEmail: 'unknown@example.com',
      details: cyclic,
    });
    expect(db.prepare(SELECT_AUDIT).all()).toEqual([
      expectedRow('login.failed', 1_700_000_006_000, '{}', { actorEmail: 'unknown@example.com' }),
    ]);
  });

  it('stores only {} for account.deleted, whatever nested details the caller passes', () => {
    recordAuditEvent(db, {
      type: 'account.deleted',
      createdAt: 1_700_000_006_500,
      ...METADATA,
      details: { password: SECRETS.password, nested: { token: SECRETS.token, deeper: { a: 1 } } },
    });
    expect(db.prepare(SELECT_AUDIT).all()).toEqual([
      expectedRow('account.deleted', 1_700_000_006_500, '{}', METADATA),
    ]);
  });

  it.each([
    ['BigInt extra', { token: 10n }],
    ['throwing toJSON extra', THROWING_TOJSON_EXTRA],
  ])('discards unserializable %s without traversing them for instance.stopped', (_label, extra) => {
    recordAuditEvent(db, {
      type: 'instance.stopped',
      createdAt: 1_700_000_007_000,
      ...METADATA,
      details: { reason: 'admin', ...extra },
    });
    expect(db.prepare(SELECT_AUDIT).all()).toEqual([
      expectedRow('instance.stopped', 1_700_000_007_000, '{"reason":"admin"}', METADATA),
    ]);
  });

  it.each([
    ['omitted details', undefined],
    ['empty object', {}],
    ['inherited reason', INHERITED_REASON_DETAILS],
    ['invalid string', { reason: INVALID_REASON_SENTINEL }],
    ['null reason', { reason: null }],
    ['number reason', { reason: 1 }],
    ['object reason', { reason: { idle: true } }],
    ['array reason', { reason: ['idle'] }],
    ['toJSON reason', { reason: { toJSON: () => 'idle' } }],
  ])('rejects instance.stopped with %s without a row or echoing input', (_label, details) => {
    const event: AuditInput = {
      type: 'instance.stopped',
      createdAt: 1_700_000_008_000,
      ...METADATA,
      ...(details === undefined ? {} : { details }),
    };
    expect(rejectedMessage(db, event, [INVALID_REASON_SENTINEL, 'idle'])).toContain('reason');
  });

  it('keeps only the closed failure code of instance.start-failed and stores {} without one', () => {
    recordAuditEvent(db, {
      type: 'instance.start-failed',
      createdAt: 1_700_000_011_000,
      ...METADATA,
      details: { code: 'profile-incompatible', reason: 'idle', ...SECRETS },
    });
    recordAuditEvent(db, {
      type: 'instance.start-failed',
      createdAt: 1_700_000_011_500,
      details: { code: 'profile-unrecognized', reason: 'idle', ...SECRETS },
    });
    recordAuditEvent(db, { type: 'instance.start-failed', createdAt: 1_700_000_012_000 });
    recordAuditEvent(db, {
      type: 'instance.start-failed',
      createdAt: 1_700_000_013_000,
      details: INHERITED_CODE_DETAILS,
    });
    expect(db.prepare(SELECT_AUDIT).all()).toEqual([
      expectedRow(
        'instance.start-failed',
        1_700_000_011_000,
        '{"code":"profile-incompatible"}',
        METADATA,
      ),
      expectedRow(
        'instance.start-failed',
        1_700_000_011_500,
        '{"code":"profile-unrecognized"}',
        null,
      ),
      expectedRow('instance.start-failed', 1_700_000_012_000, '{}', null),
      expectedRow('instance.start-failed', 1_700_000_013_000, '{}', null),
    ]);
  });

  it.each([
    ['invalid string', { code: INVALID_CODE_SENTINEL }],
    ['null code', { code: null }],
    ['number code', { code: 1 }],
    ['object code', { code: { 'profile-incompatible': true } }],
    ['array code', { code: ['profile-incompatible'] }],
    ['toJSON code', { code: { toJSON: () => 'profile-incompatible' } }],
  ])('rejects instance.start-failed with %s without a row or echoing input', (_label, details) => {
    const event: AuditInput = {
      type: 'instance.start-failed',
      createdAt: 1_700_000_014_000,
      ...METADATA,
      details,
    };
    expect(rejectedMessage(db, event, [INVALID_CODE_SENTINEL, 'profile-incompatible'])).toContain(
      'code',
    );
  });

  it('keeps the instance.stopped reason mandatory when a failure code is supplied', () => {
    const event: AuditInput = {
      type: 'instance.stopped',
      createdAt: 1_700_000_015_000,
      ...METADATA,
      details: { code: 'profile-incompatible' },
    };
    expect(rejectedMessage(db, event, ['profile-incompatible'])).toContain('reason');
  });

  it('keeps only the agent of instance.agent-default-cleared and drops every extra field', () => {
    recordAuditEvent(db, {
      type: 'instance.agent-default-cleared',
      createdAt: 1_700_000_016_000,
      ...METADATA,
      details: { agent: 'office-data', reason: 'idle', code: 'profile-incompatible', ...SECRETS },
    });
    expect(db.prepare(SELECT_AUDIT).all()).toEqual([
      expectedRow(
        'instance.agent-default-cleared',
        1_700_000_016_000,
        '{"agent":"office-data"}',
        METADATA,
      ),
    ]);
  });

  it.each([
    ['omitted details', undefined],
    ['empty object', {}],
    ['inherited agent', INHERITED_AGENT_DETAILS],
    ['agent outside the manifest', { agent: INVALID_AGENT_SENTINEL }],
    ['non-disableable office-general', { agent: 'office-general' }],
    ['null agent', { agent: null }],
    ['number agent', { agent: 7 }],
    ['array agent', { agent: ['office-slides'] }],
    ['toJSON agent', { agent: { toJSON: () => 'office-slides' } }],
  ])(
    'rejects instance.agent-default-cleared with %s without a row or echoing input',
    (_label, details) => {
      const event: AuditInput = {
        type: 'instance.agent-default-cleared',
        createdAt: 1_700_000_017_000,
        ...METADATA,
        ...(details === undefined ? {} : { details }),
      };
      expect(
        rejectedMessage(db, event, [INVALID_AGENT_SENTINEL, 'office-general', 'office-slides']),
      ).toBe('Invalid audit details field "agent"');
    },
  );

  // dsh-better-sidebar's catalog id equals its npm name; office-agents' does not.
  it.each([
    ['office-agents', 'replaced'],
    ['dsh-better-sidebar', 'skipped'],
  ])('keeps only package %s and outcome %s of instance.profile-synced', (pkg, outcome) => {
    recordAuditEvent(db, {
      type: 'instance.profile-synced',
      createdAt: 1_700_000_018_000,
      ...METADATA,
      details: { outcome, code: 'profile-incompatible', package: pkg, ...SECRETS },
    });
    expect(db.prepare(SELECT_AUDIT).all()).toEqual([
      expectedRow(
        'instance.profile-synced',
        1_700_000_018_000,
        JSON.stringify({ package: pkg, outcome }),
        METADATA,
      ),
    ]);
  });

  it.each([
    ['omitted details', undefined, 'package'],
    ['empty object', {}, 'package'],
    ['missing package', { outcome: 'replaced' }, 'package'],
    ['missing outcome', { package: 'office-agents' }, 'outcome'],
    ['inherited package', INHERITED_PACKAGE_DETAILS, 'package'],
    ['package outside the catalog', { package: 'retired-plugin', outcome: 'replaced' }, 'package'],
    ['npm package name', { package: '@dsh-team/office-agents', outcome: 'replaced' }, 'package'],
    ['null package', { package: null, outcome: 'replaced' }, 'package'],
    ['number package', { package: 7, outcome: 'replaced' }, 'package'],
    ['array package', { package: ['office-agents'], outcome: 'replaced' }, 'package'],
    [
      'toJSON package',
      { package: { toJSON: () => 'office-agents' }, outcome: 'replaced' },
      'package',
    ],
    ['invalid outcome', { package: 'office-agents', outcome: INVALID_OUTCOME_SENTINEL }, 'outcome'],
    ['null outcome', { package: 'office-agents', outcome: null }, 'outcome'],
    ['array outcome', { package: 'office-agents', outcome: ['replaced'] }, 'outcome'],
  ])(
    'rejects instance.profile-synced with %s without a row or echoing input',
    (_label, details, field) => {
      const event: AuditInput = {
        type: 'instance.profile-synced',
        createdAt: 1_700_000_019_000,
        ...METADATA,
        ...(details === undefined ? {} : { details }),
      };
      expect(
        rejectedMessage(db, event, [INVALID_OUTCOME_SENTINEL, 'retired-plugin', 'office-agents']),
      ).toBe(`Invalid audit details field "${field}"`);
    },
  );

  it('propagates a database write failure and inserts no row', () => {
    db.exec(
      `CREATE TEMP TRIGGER abort_audit BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT, '${WRITE_ABORT}'); END`,
    );
    expect(
      rejectedMessage(
        db,
        { type: 'login.succeeded', createdAt: 1_700_000_009_000, ...METADATA },
        [],
      ),
    ).toContain(WRITE_ABORT);
  });

  it('leaves caller transaction ownership unchanged so rollback discards the row', () => {
    db.exec('BEGIN');
    recordAuditEvent(db, {
      type: 'login.succeeded',
      createdAt: 1_700_000_010_000,
      ...METADATA,
    });
    expect(db.prepare(SELECT_AUDIT).all()).toEqual([
      expectedRow('login.succeeded', 1_700_000_010_000, '{}', METADATA),
    ]);
    expect(db.inTransaction).toBe(true);
    db.exec('ROLLBACK');
    expect(db.prepare(COUNT_AUDIT).get()).toEqual({ n: 0 });
    expect(db.inTransaction).toBe(false);
  });
});
