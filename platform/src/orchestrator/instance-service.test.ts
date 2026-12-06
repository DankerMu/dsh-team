import { expect, it, vi } from 'vitest';
import { START_CONTAINER, START_USER, startupBarrier } from '../../test/container-start-fixture.ts';
import {
  instanceServiceFixture as fixture,
  configureInstanceModel as configure,
} from '../../test/instance-fixture.ts';
import { writeSettings } from '../db/index.ts';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UserResourcesRefusedError } from './index.ts';

it('observes current model completeness and canonical capacity without Docker or durable invented states', async () => {
  const f = await fixture();
  try {
    expect(f.service.status(START_USER)).toEqual({
      status: 'unconfigured',
      reason: 'unconfigured',
    });
    expect(await f.service.start(START_USER)).toEqual({
      status: 'unconfigured',
      reason: 'unconfigured',
    });
    configure(f.database);
    expect(f.service.status(START_USER)).toEqual({ status: 'stopped', reason: 'stopped' });
    writeSettings(f.database, { maxRunningInstances: 1 });
    f.database
      .prepare("INSERT INTO instances(user_id,status) VALUES ('mnopqrstuvwx','starting')")
      .run();
    expect(f.service.status(START_USER)).toEqual({ status: 'full', reason: 'full' });
    expect(await f.service.start(START_USER)).toEqual({ status: 'full', reason: 'full' });
    expect(f.daemon.requests).toEqual([]);
    expect(f.database.prepare('SELECT user_id,status FROM instances').all()).toEqual([
      { user_id: 'mnopqrstuvwx', status: 'starting' },
    ]);
  } finally {
    await f.close();
  }
});

it('pairs the endpoint and credential from the current running row even after model configuration becomes incomplete', async () => {
  const f = await fixture();
  try {
    f.database
      .prepare(
        "INSERT INTO instances(user_id,status,upstream_host,upstream_port,dsh_cookie,last_error,instance_token_hash) VALUES (?, 'running','127.0.0.1',49173,'backend-cookie','private-diagnostic',?)",
      )
      .run(START_USER, 'f'.repeat(64));
    expect(f.service.status(START_USER)).toEqual({ status: 'running', reason: null });
    expect(f.service.resolveUpstream(START_USER)).toEqual({
      outcome: 'running',
      host: '127.0.0.1',
      port: 49173,
      cookie: 'backend-cookie',
    });
    expect(await f.service.start(START_USER)).toEqual({
      status: 'unconfigured',
      reason: 'unconfigured',
    });
    f.database
      .prepare("UPDATE instances SET upstream_port=49174,dsh_cookie='replacement-cookie'")
      .run();
    expect(f.service.resolveUpstream(START_USER)).toEqual({
      outcome: 'running',
      host: '127.0.0.1',
      port: 49174,
      cookie: 'replacement-cookie',
    });
    f.database.prepare('UPDATE instances SET dsh_cookie=NULL').run();
    expect(f.service.status(START_USER)).toEqual({ status: 'error', reason: 'error' });
    expect(f.service.resolveUpstream(START_USER)).toEqual({ outcome: 'error' });
    expect(f.daemon.requests).toEqual([]);
  } finally {
    await f.close();
  }
});

it('reuses a held startup flight and settles actual work before closing admission', async () => {
  const f = await fixture();
  const gate = startupBarrier();
  try {
    configure(f.database);
    f.beforeRequest(async (method, path) => {
      if (method === 'GET' && path.startsWith('/images/')) await gate.hold();
      return undefined;
    });
    f.daemon.overrides.set('GET /images/dsh-team-user%3Alocal/json', { status: 500 });
    const first = f.service.start(START_USER);
    const observed = expect(first).rejects.toThrow('Instance operation failed');
    await gate.reached;
    const repeated = expect(f.service.start(START_USER)).rejects.toThrow(
      'Instance operation failed',
    );
    expect(f.service.status(START_USER)).toEqual({ status: 'starting', reason: 'starting' });
    expect(f.service.resolveUpstream(START_USER)).toEqual({ outcome: 'starting' });
    let closed = false;
    const closing = f.service.close().then(() => {
      closed = true;
    });
    await expect(f.service.start('mnopqrstuvwx')).rejects.toThrow('Instance service unavailable');
    await expect(f.service.reconcile()).rejects.toThrow('Instance service unavailable');
    expect(closed).toBe(false);
    expect(f.database.open).toBe(true);
    gate.release();
    await observed;
    await repeated;
    await closing;
    expect(() => f.service.status(START_USER)).toThrow('Instance operation failed');
    expect(() => f.service.resolveUpstream(START_USER)).toThrow('Instance operation failed');
    expect(f.database.open).toBe(true);
  } finally {
    gate.release();
    await f.close();
  }
});

it('retains durable starting and error states and settles failed reconciliation without fake success', async () => {
  const f = await fixture();
  try {
    f.database.prepare("INSERT INTO instances(user_id,status) VALUES (?, 'error')").run(START_USER);
    expect(f.service.status(START_USER)).toEqual({ status: 'error', reason: 'error' });
    f.database.prepare("UPDATE instances SET status='starting'").run();
    expect(f.service.status(START_USER)).toEqual({ status: 'starting', reason: 'starting' });
    f.beforeRequest((_method, path) => {
      if (path.startsWith('/containers/json')) throw new Error('private-discovery-diagnostic');
      return Promise.resolve(undefined);
    });
    await expect(f.service.reconcile()).rejects.toThrow('Instance reconciliation failed');
    await f.service.close();
    expect(f.database.open).toBe(true);
  } finally {
    await f.close();
  }
});

it('reuses a verified running identity and admits starting without awaiting readiness failure cleanup', async () => {
  const f = await fixture();
  try {
    await f.service.reconcile();
    configure(f.database);
    expect(await f.service.start(START_USER)).toEqual({ status: 'starting', reason: 'starting' });
    await f.service.close();
    expect(f.service.status(START_USER)).toEqual({ status: 'error', reason: 'error' });
    expect(f.service.resolveUpstream(START_USER)).toEqual({ outcome: 'error' });
    expect(f.database.prepare('SELECT status,dsh_cookie FROM instances').get()).toEqual({
      status: 'error',
      dsh_cookie: null,
    });
  } finally {
    await f.close();
  }
});

it('validates running reuse through the owner without duplicate readiness or startup writes', async () => {
  const f = await fixture();
  try {
    configure(f.database);
    await f.owner.startUserContainer(f.input);
    f.database.prepare("UPDATE instances SET status='running',dsh_cookie='trusted-cookie'").run();
    const before = f.database.prepare('SELECT * FROM instances').get();
    const audit = f.database.prepare('SELECT * FROM audit_events').all();
    expect(await f.service.start(START_USER)).toEqual({ status: 'running', reason: null });
    expect(f.database.prepare('SELECT * FROM instances').get()).toEqual(before);
    expect(f.database.prepare('SELECT * FROM audit_events').all()).toEqual(audit);
    expect(f.daemon.requests.some(({ path }) => path.includes('follow=true'))).toBe(false);
    f.database.prepare('UPDATE instances SET dsh_cookie=NULL').run();
    expect(await f.service.start(START_USER)).toEqual({ status: 'error', reason: 'error' });
  } finally {
    await f.close();
  }
});

it('does not silently report starting when readiness error persistence failed and forgets the failure for a replacement identity', async () => {
  const f = await fixture();
  try {
    configure(f.database);
    f.database.exec(
      "CREATE TRIGGER reject_error BEFORE UPDATE ON instances WHEN NEW.status='error' BEGIN SELECT RAISE(ABORT,'private-persistence-diagnostic'); END",
    );
    expect(await f.service.start(START_USER)).toEqual({ status: 'starting', reason: 'starting' });
    await f.service.close();
    expect(f.database.prepare('SELECT status FROM instances').get()).toEqual({
      status: 'starting',
    });
    expect(() => f.service.status(START_USER)).toThrow('Instance operation failed');
    expect(() => f.service.resolveUpstream(START_USER)).toThrow('Instance operation failed');
    f.database.exec('DROP TRIGGER reject_error');
    f.database
      .prepare(
        "UPDATE instances SET container_id=?,status='running',dsh_cookie='new-identity-cookie'",
      )
      .run('d'.repeat(64));
    expect(f.service.status(START_USER)).toEqual({ status: 'running', reason: null });
    expect(f.service.resolveUpstream(START_USER)).toEqual({
      outcome: 'running',
      host: '127.0.0.1',
      port: 49173,
      cookie: 'new-identity-cookie',
    });
  } finally {
    await f.close();
  }
});

it('clears a no-row failure observation when an explicit new admission is attempted', async () => {
  const f = await fixture();
  try {
    configure(f.database);
    f.daemon.overrides.set('GET /images/dsh-team-user%3Alocal/json', { status: 500 });
    await expect(f.service.start(START_USER)).rejects.toThrow('Instance operation failed');
    expect(() => f.service.status(START_USER)).toThrow('Instance operation failed');
    writeSettings(f.database, { modelApiKey: '' });
    expect(await f.service.start(START_USER)).toEqual({
      status: 'unconfigured',
      reason: 'unconfigured',
    });
    expect(f.service.status(START_USER)).toEqual({
      status: 'unconfigured',
      reason: 'unconfigured',
    });
  } finally {
    await f.close();
  }
});

it('retains admitted readiness failure identity when even the catch-time database read fails', async () => {
  const f = await fixture();
  const storage = { renamed: false };
  try {
    configure(f.database);
    f.daemon.beforeRequest(({ path }) => {
      if (!storage.renamed && path.includes('follow=true')) {
        f.database.exec('ALTER TABLE instances RENAME TO unavailable_instances');
        storage.renamed = true;
      }
    });
    expect(await f.service.start(START_USER)).toEqual({ status: 'starting', reason: 'starting' });
    await f.service.close();
    expect(storage.renamed).toBe(true);
    f.database.exec('ALTER TABLE unavailable_instances RENAME TO instances');
    storage.renamed = false;
    expect(f.database.prepare('SELECT status FROM instances').get()).toEqual({
      status: 'starting',
    });
    expect(() => f.service.status(START_USER)).toThrow('Instance operation failed');
    expect(() => f.service.resolveUpstream(START_USER)).toThrow('Instance operation failed');
  } finally {
    if (storage.renamed) f.database.exec('ALTER TABLE unavailable_instances RENAME TO instances');
    await f.close();
  }
});

it('retains a real replacement failure when storage becomes unreadable after verified absence', async () => {
  const f = await fixture();
  const storage = { renamed: false };
  try {
    configure(f.database);
    await f.owner.startUserContainer(f.input);
    f.database.prepare("UPDATE instances SET status='running',dsh_cookie='trusted-cookie'").run();
    f.daemon.removeContainer(START_CONTAINER);
    f.daemon.beforeRequest(({ path }) => {
      if (!storage.renamed && path === '/images/dsh-team-user%3Alocal/json') {
        f.database.exec('ALTER TABLE instances RENAME TO unavailable_instances');
        storage.renamed = true;
      }
    });

    await expect(f.service.start(START_USER)).rejects.toThrow('Instance operation failed');
    expect(storage.renamed).toBe(true);
    f.database.exec('ALTER TABLE unavailable_instances RENAME TO instances');
    storage.renamed = false;
    expect(() => f.service.status(START_USER)).toThrow('Instance operation failed');
    expect(() => f.service.resolveUpstream(START_USER)).toThrow('Instance operation failed');
  } finally {
    if (storage.renamed) f.database.exec('ALTER TABLE unavailable_instances RENAME TO instances');
    await f.close();
  }
});

it('writes only the latest activity timestamp for an existing user and respects the successful-write minute', async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(100_000);
  try {
    f.database
      .prepare(
        "INSERT INTO instances(user_id,status,last_started_at,last_error) VALUES (?, 'error', 101, 'historical diagnostic')",
      )
      .run(START_USER);
    const before = f.database
      .prepare<[string], Record<string, unknown>>('SELECT * FROM instances WHERE user_id = ?')
      .get(START_USER);
    f.service.recordActivity(START_USER, 99_000);
    await f.service.flushActivity();
    expect(f.database.prepare('SELECT * FROM instances WHERE user_id = ?').get(START_USER)).toEqual(
      {
        ...before,
        last_activity_at: 99_000,
      },
    );
    f.service.recordActivity(START_USER, 100_100);
    f.service.recordActivity(START_USER, 100_200);
    vi.setSystemTime(159_999);
    await f.service.flushActivity();
    expect(f.database.prepare('SELECT last_activity_at FROM instances').get()).toEqual({
      last_activity_at: 99_000,
    });
    vi.setSystemTime(160_000);
    await f.service.flushActivity();
    expect(f.database.prepare('SELECT last_activity_at FROM instances').get()).toEqual({
      last_activity_at: 100_200,
    });
    f.database.exec(
      "CREATE TRIGGER reject_extra_activity BEFORE UPDATE OF last_activity_at ON instances BEGIN SELECT RAISE(ABORT, 'unexpected extra write'); END",
    );
    vi.setSystemTime(300_000);
    await f.service.flushActivity();
    expect(f.database.prepare('SELECT last_activity_at FROM instances').get()).toEqual({
      last_activity_at: 100_200,
    });
  } finally {
    try {
      await f.close();
    } finally {
      vi.useRealTimers();
    }
  }
});

it('acknowledges absent and newer rows without creating instances or poisoning another user', async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(100_000);
  try {
    f.service.recordActivity(START_USER, 90_000);
    await f.service.flushActivity();
    expect(f.database.prepare('SELECT * FROM instances').all()).toEqual([]);
    f.database
      .prepare("INSERT INTO instances(user_id,status) VALUES (?, 'stopped')")
      .run(START_USER);
    await f.service.flushActivity();
    expect(f.database.prepare('SELECT last_activity_at FROM instances').get()).toEqual({
      last_activity_at: null,
    });
    f.service.recordActivity(START_USER, 100_000);
    await f.service.flushActivity();
    expect(f.database.prepare('SELECT last_activity_at FROM instances').get()).toEqual({
      last_activity_at: 100_000,
    });
    f.database.prepare('UPDATE instances SET last_activity_at=200000').run();
    vi.setSystemTime(160_000);
    f.service.recordActivity(START_USER, 100_001);
    await f.service.flushActivity();
    expect(f.database.prepare('SELECT last_activity_at FROM instances').get()).toEqual({
      last_activity_at: 200_000,
    });
    f.database
      .prepare("INSERT INTO instances(user_id,status) VALUES (?, 'stopped')")
      .run('mnopqrstuvwx');
    f.service.recordActivity('mnopqrstuvwx', 160_010);
    await f.service.flushActivity();
    expect(
      f.database
        .prepare('SELECT user_id,status,last_activity_at FROM instances ORDER BY user_id')
        .all(),
    ).toEqual([
      { user_id: START_USER, status: 'stopped', last_activity_at: 200_000 },
      { user_id: 'mnopqrstuvwx', status: 'stopped', last_activity_at: 160_010 },
    ]);
    vi.setSystemTime(160_020);
    f.service.recordActivity(START_USER, 200_001);
    await f.service.flushActivity();
    expect(
      f.database
        .prepare('SELECT last_activity_at FROM instances WHERE user_id = ?')
        .get(START_USER),
    ).toEqual({ last_activity_at: 200_001 });
  } finally {
    try {
      await f.close();
    } finally {
      vi.useRealTimers();
    }
  }
});

it('retains dirty activity after a real database write failure and coalesces the next normal flush', async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(100_000);
  try {
    f.database
      .prepare("INSERT INTO instances(user_id,status) VALUES (?, 'stopped')")
      .run(START_USER);
    f.service.recordActivity(START_USER, 100_000);
    await f.service.flushActivity();
    f.database.exec(
      "CREATE TRIGGER reject_activity BEFORE UPDATE OF last_activity_at ON instances BEGIN SELECT RAISE(ABORT, 'private-activity-diagnostic'); END",
    );
    vi.setSystemTime(160_000);
    f.service.recordActivity(START_USER, 160_000);
    await expect(f.service.flushActivity()).rejects.toThrow('Instance activity persistence failed');
    expect(f.database.prepare('SELECT last_activity_at FROM instances').get()).toEqual({
      last_activity_at: 100_000,
    });
    f.database.exec('DROP TRIGGER reject_activity');
    vi.setSystemTime(161_000);
    f.service.recordActivity(START_USER, 161_000);
    await f.service.flushActivity();
    expect(f.database.prepare('SELECT last_activity_at FROM instances').get()).toEqual({
      last_activity_at: 161_000,
    });
  } finally {
    try {
      await f.close();
    } finally {
      vi.useRealTimers();
    }
  }
});

it('coalesces activity behind held running reuse without breaking the complete-row fence or bursting overdue writes', async () => {
  const f = await fixture();
  const gate = startupBarrier();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(100_000);
  try {
    configure(f.database);
    await f.owner.startUserContainer(f.input);
    f.database.prepare("UPDATE instances SET status='running', dsh_cookie='trusted-cookie'").run();
    let delayPrimaryWrite = true;
    f.database.function('activity_write_completed_at', (userId: unknown) => {
      if (userId === START_USER && delayPrimaryWrite) {
        // Advance only inside the first successful SQLite UPDATE, not while its FIFO is held.
        vi.setSystemTime(Date.now() + 5_000);
        delayPrimaryWrite = false;
      }
      return Date.now();
    });
    f.database.exec(
      'CREATE TABLE activity_writes(user_id TEXT,at INTEGER,completed_at INTEGER); CREATE TRIGGER observe_activity AFTER UPDATE OF last_activity_at ON instances BEGIN INSERT INTO activity_writes VALUES (NEW.user_id,NEW.last_activity_at,activity_write_completed_at(NEW.user_id)); END',
    );
    const writes = f.database.prepare<[string], { at: number; completed_at: number }>(
      'SELECT at,completed_at FROM activity_writes WHERE user_id = ? ORDER BY rowid',
    );
    f.beforeRequest(async (method, path) => {
      if (method === 'GET' && path === `/containers/${START_CONTAINER}/json`) await gate.hold();
      return undefined;
    });
    const reuse = f.service.start(START_USER);
    await gate.reached;
    f.service.recordActivity(START_USER, 100_001);
    const flushing = f.service.flushActivity();
    for (const now of [160_000, 220_000, 280_000]) {
      vi.setSystemTime(now);
      f.service.recordActivity(START_USER, now);
      await f.service.flushActivity();
    }
    expect(writes.all(START_USER)).toEqual([]);
    expect(f.database.prepare('SELECT last_activity_at FROM instances').get()).toEqual({
      last_activity_at: null,
    });
    f.database
      .prepare("INSERT INTO instances(user_id,status) VALUES (?, 'stopped')")
      .run('mnopqrstuvwx');
    f.service.recordActivity('mnopqrstuvwx', 280_000);
    await f.service.flushActivity();
    expect(
      f.database
        .prepare('SELECT last_activity_at FROM instances WHERE user_id = ?')
        .get('mnopqrstuvwx'),
    ).toEqual({ last_activity_at: 280_000 });
    expect(writes.all('mnopqrstuvwx')).toEqual([{ at: 280_000, completed_at: 280_000 }]);
    expect(writes.all(START_USER)).toEqual([]);
    vi.setSystemTime(500_000);
    gate.release();
    expect(await reuse).toEqual({ status: 'running', reason: null });
    await flushing;
    expect(Date.now()).toBe(505_000);
    expect(writes.all(START_USER)).toEqual([{ at: 280_000, completed_at: 505_000 }]);
    f.service.recordActivity(START_USER, 505_001);
    f.service.recordActivity(START_USER, 505_002);
    vi.setSystemTime(559_999);
    await f.service.flushActivity();
    expect(writes.all(START_USER)).toEqual([{ at: 280_000, completed_at: 505_000 }]);
    vi.setSystemTime(564_999);
    await f.service.flushActivity();
    expect(writes.all(START_USER)).toEqual([{ at: 280_000, completed_at: 505_000 }]);
    vi.setSystemTime(565_000);
    await f.service.flushActivity();
    expect(writes.all(START_USER)).toEqual([
      { at: 280_000, completed_at: 505_000 },
      { at: 505_002, completed_at: 565_000 },
    ]);
    expect(writes.all('mnopqrstuvwx')).toEqual([{ at: 280_000, completed_at: 280_000 }]);
  } finally {
    gate.release();
    try {
      await f.close();
    } finally {
      vi.useRealTimers();
    }
  }
});

it('does not retry a failed activity write during shutdown and drains final submissions after close resolved', async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(100_000);
  try {
    f.database
      .prepare("INSERT INTO instances(user_id,status) VALUES (?, 'stopped')")
      .run(START_USER);
    f.database.exec(
      "CREATE TRIGGER reject_activity BEFORE UPDATE OF last_activity_at ON instances BEGIN SELECT RAISE(ABORT, 'private-write-diagnostic'); END",
    );
    f.service.recordActivity(START_USER, 100_000);
    await expect(f.service.flushActivity()).rejects.toThrow('Instance activity persistence failed');
    f.database.exec('DROP TRIGGER reject_activity');
    await f.service.flushActivity('shutdown');
    expect(f.database.prepare('SELECT last_activity_at FROM instances').get()).toEqual({
      last_activity_at: null,
    });
    vi.setSystemTime(101_000);
    await f.service.flushActivity();
    expect(f.database.prepare('SELECT last_activity_at FROM instances').get()).toEqual({
      last_activity_at: 100_000,
    });
    await f.service.close();
    await expect(f.service.start(START_USER)).rejects.toThrow('Instance service unavailable');
    vi.setSystemTime(161_000);
    f.service.recordActivity(START_USER, 161_000);
    await f.service.flushActivity('shutdown');
    expect(f.database.open).toBe(true);
    expect(f.database.prepare('SELECT last_activity_at FROM instances').get()).toEqual({
      last_activity_at: 161_000,
    });
  } finally {
    try {
      await f.close();
    } finally {
      vi.useRealTimers();
    }
  }
});

it('reports one user database failure before another held lifecycle settles and keeps their writes independent', async () => {
  const f = await fixture();
  const gate = startupBarrier();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(100_000);
  try {
    configure(f.database);
    await f.owner.startUserContainer(f.input);
    f.database.prepare("UPDATE instances SET status='running',dsh_cookie='trusted-cookie'").run();
    f.database
      .prepare("INSERT INTO instances(user_id,status) VALUES (?, 'stopped')")
      .run('mnopqrstuvwx');
    f.database.exec(
      "CREATE TRIGGER reject_sibling_activity BEFORE UPDATE OF last_activity_at ON instances WHEN NEW.user_id='mnopqrstuvwx' BEGIN SELECT RAISE(ABORT, 'private-sibling-diagnostic'); END",
    );
    f.beforeRequest(async (method, path) => {
      if (method === 'GET' && path === `/containers/${START_CONTAINER}/json`) await gate.hold();
      return undefined;
    });
    const reuse = f.service.start(START_USER);
    await gate.reached;
    f.service.recordActivity(START_USER, 100_000);
    f.service.recordActivity('mnopqrstuvwx', 100_000);
    await expect(f.service.flushActivity()).rejects.toThrow('Instance activity persistence failed');
    expect(
      f.database
        .prepare('SELECT last_activity_at FROM instances WHERE user_id = ?')
        .get(START_USER),
    ).toEqual({ last_activity_at: null });
    expect(
      f.database
        .prepare('SELECT last_activity_at FROM instances WHERE user_id = ?')
        .get('mnopqrstuvwx'),
    ).toEqual({ last_activity_at: null });
    f.database.exec('DROP TRIGGER reject_sibling_activity');
    vi.setSystemTime(101_000);
    f.service.recordActivity('mnopqrstuvwx', 101_000);
    await f.service.flushActivity();
    expect(
      f.database
        .prepare('SELECT last_activity_at FROM instances WHERE user_id = ?')
        .get('mnopqrstuvwx'),
    ).toEqual({ last_activity_at: 101_000 });
    gate.release();
    expect(await reuse).toEqual({ status: 'running', reason: null });
    await f.service.flushActivity('shutdown');
    expect(
      f.database
        .prepare('SELECT last_activity_at FROM instances WHERE user_id = ?')
        .get(START_USER),
    ).toEqual({ last_activity_at: 100_000 });
  } finally {
    gate.release();
    try {
      await f.close();
    } finally {
      vi.useRealTimers();
    }
  }
});

it('admits no removal after close', async () => {
  const f = await fixture();
  try {
    await f.service.close();

    const error = await f.service
      .removeUserResources(START_USER)
      .catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(UserResourcesRefusedError);
    expect(error).toHaveProperty('message', 'Instance service unavailable');
    expect(f.daemon.requests).toEqual([]);
  } finally {
    await f.close();
  }
});

it('refuses removal as lifecycle-unsettled while a start is in flight', async () => {
  const f = await fixture();
  const gate = startupBarrier();
  try {
    configure(f.database);
    f.beforeRequest(async (method, path) => {
      if (method === 'GET' && path.startsWith('/images/')) await gate.hold();
      return undefined;
    });
    const started = f.service.start(START_USER).catch(() => undefined);
    await gate.reached;
    const count = f.daemon.requests.length;

    const error = await f.service
      .removeUserResources(START_USER)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UserResourcesRefusedError);
    expect(error).toHaveProperty('reason', 'lifecycle-unsettled');
    expect(f.daemon.requests.length).toBe(count);
    gate.release();
    await started;
  } finally {
    gate.release();
    await f.close();
  }
});

it.each(['stop', 'reset'])(
  'refuses removal as lifecycle-unsettled while a %s is in flight',
  async (operation) => {
    const f = await fixture();
    try {
      const pending = (
        operation === 'stop'
          ? f.service.stop(START_USER, 'admin')
          : f.service.resetConfig(START_USER, () => undefined)
      ).catch(() => undefined);

      const error = await f.service
        .removeUserResources(START_USER)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(UserResourcesRefusedError);
      expect(error).toHaveProperty('reason', 'lifecycle-unsettled');
      await pending;
    } finally {
      await f.close();
    }
  },
);

it('removes through the owner with the configured managed overlay directory', async () => {
  const f = await fixture();
  try {
    const overlay = join(f.root, 'managed', `${START_USER}.patch.yml`);
    await mkdir(join(f.root, 'managed'));
    await writeFile(overlay, 'managed overlay\n');

    await f.service.removeUserResources(START_USER);

    expect(existsSync(overlay)).toBe(false);
    expect(f.daemon.requests.every(({ method }) => method === 'GET')).toBe(true);
  } finally {
    await f.close();
  }
});
