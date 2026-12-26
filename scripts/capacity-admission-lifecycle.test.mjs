import { afterEach, expect, it, vi } from 'vitest';
import { admission, reply, state } from './capacity-fixture.mjs';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ok = () => reply({ type: 'server-response', result: { ok: true, value: { items: [] } } });
const run = (w, mode) => (mode === 'shared' ? w.shared() : w.target(3));

function clock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const attempts = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    if (ms === 300000) {
      const timer = new AbortController();
      attempts.push(timer);
      return timer.signal;
    }
    return timeout(ms);
  });
  return attempts;
}

it.each(['shared', 'target'])(
  'keeps authorized %s employees usable when an earlier start deadline expires',
  async (mode) => {
    const attempts = clock();
    const w = admission(2);
    w.outcome = () => {
      if (w.starts.length === 2) attempts[0].abort();
    };
    const result = await run(w, mode);
    expect(attempts[0].signal.aborted).toBe(true);
    expect(result).toMatchObject({
      complete: true,
      admission: { outcome: 'full' },
      cleanup: { limitRestored: true },
    });
    const last = w.starts.length;
    const checked = w.requests.filter((x) => x.starts === last).map((x) => x.id);
    expect(checked.sort()).toEqual(
      w.starts
        .slice(0, -1)
        .map((x) => x.id)
        .sort(),
    );
    expect(w.users).toEqual([]);
  },
);

it.each(['step', 'parent'])(
  'propagates %s cancellation to the active incumbent read and drains it before cleanup',
  async (source) => {
    const attempts = clock();
    const w = admission(2);
    const events = [];
    w.gateway = async (user, signal) => {
      if (w.starts.length === 4 && user === w.users[0]) {
        (source === 'step' ? attempts.at(-1) : w.abort).abort();
        events.push(signal.aborted ? 'cancelled' : 'detached');
        await Promise.resolve();
        events.push('settled');
      }
      return ok();
    };
    w.afterDisable = () => events.push('cleanup');
    const result = await w.target(3);
    expect(result).toMatchObject({ complete: false, cleanup: { removed: 4, limitRestored: true } });
    expect(events.slice(0, 3)).toEqual(['cancelled', 'settled', 'cleanup']);
  },
);

it.each(['shared', 'target'])(
  'protects earlier %s employees across one-minute idle scans without changing idle settings',
  async (mode) => {
    clock();
    const w = admission(4);
    w.runtime.idleMinutes = 1;
    const last = new Map();
    const scans = [];
    let held = false;
    w.gateway = (user) => {
      last.set(user.id, Date.now());
      if (held) w.touches++;
    };
    w.touches = 0;
    w.outcome = async (_user, full) => {
      held = true;
      if (mode === 'shared' && w.starts.length === 2) {
        for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(60000);
      } else if (mode === 'target') {
        await vi.advanceTimersByTimeAsync(12000);
      }
      held = false;
      return state(full ? 'full' : 'running');
    };
    function scan() {
      for (const user of w.users) {
        if (last.has(user.id) && Date.now() - last.get(user.id) >= 60000) {
          user.started = false;
          scans.push(user.id);
        }
      }
      setTimeout(scan, 60000);
    }
    setTimeout(scan, 60000);
    const result = await (mode === 'shared' ? w.shared() : w.target(30));
    expect(scans).toEqual([]);
    expect(w.touches).toBeGreaterThan(0);
    expect(result.complete).toBe(true);
    expect(w.starts).toHaveLength(mode === 'shared' ? 3 : 31);
    expect(w.changes.every(({ data }) => data.idleMinutes === 1)).toBe(true);
    expect(w.calls.some((x) => /restart|kill/.test(x))).toBe(false);
    expect(w.users).toEqual([]);
  },
);

it('stops adding pressure when a live check fails but first records and cleans an in-flight registration', async () => {
  clock();
  const w = admission(2);
  let waiting = false;
  w.onRegister = async () => {
    if (w.registrations.length !== 2) return;
    waiting = true;
    await vi.advanceTimersByTimeAsync(40000);
    waiting = false;
  };
  w.gateway = () => (waiting ? reply({}, 503) : undefined);
  const result = await w.target(5);
  expect(result).toMatchObject({
    complete: false,
    reason: 'keepalive-failed',
    admission: { keepalive: { failedIndex: 0 } },
    cleanup: { removed: 2, limitRestored: true },
  });
  expect(w.starts).toHaveLength(1);
  expect(w.registrations).toHaveLength(2);
  expect(w.disabled).toEqual(w.registrations.map((x) => x.user.id));
  expect(w.users).toEqual([]);
  expect(w.runtime.maxRunningInstances).toBe(2);
});

it('keeps at most eight read-only checks in flight, without overlapping rounds or leaving timers after return', async () => {
  clock();
  const w = admission(2);
  let pending = 0,
    peak = 0,
    held = false;
  const touched = new Set();
  w.gateway = async (user) => {
    pending++;
    peak = Math.max(peak, pending);
    if (held) {
      touched.add(user.id);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    pending--;
    return ok();
  };
  w.outcome = async (_user, full) => {
    if (full) {
      held = true;
      await vi.advanceTimersByTimeAsync(36000);
      held = false;
    }
    return state(full ? 'full' : 'running');
  };
  const result = await w.target(18);
  expect(result.complete).toBe(true);
  expect(touched.size).toBe(18);
  expect(peak).toBeLessThanOrEqual(8);
  expect(pending).toBe(0);
  const calls = w.calls.length;
  await vi.advanceTimersByTimeAsync(120000);
  expect(w.calls).toHaveLength(calls);
});

it('cancels a blocked background read, awaiting both it and the pending start before any cleanup', async () => {
  clock();
  const w = admission(2);
  const events = [];
  w.gateway = async (user, signal) => {
    if (w.starts.length === 2 && user === w.users[0]) {
      events.push('read');
      return new Promise((resolve) => {
        signal.addEventListener(
          'abort',
          () => {
            events.push('cancelled');
            setTimeout(() => {
              events.push('settled');
              resolve(ok());
            }, 1000);
          },
          { once: true },
        );
      });
    }
    return ok();
  };
  w.outcome = async () => {
    if (w.starts.length === 2) {
      await vi.advanceTimersByTimeAsync(25000);
      w.abort.abort();
      await vi.advanceTimersByTimeAsync(1200);
      events.push('start settled');
    }
    return state('running');
  };
  w.afterDisable = () => events.push('cleanup');
  const result = await w.target(4);
  expect(result).toMatchObject({
    complete: false,
    reason: 'interrupted',
    cleanup: { removed: 2, limitRestored: true },
  });
  expect(events).toEqual(['read', 'cancelled', 'settled', 'start settled', 'cleanup', 'cleanup']);
});

function indexedFailure(indexStatus, retained = false) {
  const w = admission(2);
  w.outcome = (user) => {
    if (w.starts.length === 3) {
      user.started = false;
      user.indexStatus = indexStatus;
      user.terminal = 'error';
      return state('starting');
    }
  };
  w.status = () => state('error');
  w.before = ({ path }) => {
    const victim = w.registrations[2]?.user;
    if (retained && victim && path === '/v1.44/containers/dsh-team-u-' + victim.id + '/json')
      return reply({});
  };
  return w;
}

it('recognizes a persisted readiness error and verifies both original incumbents before restoring the ceiling', async () => {
  const w = indexedFailure('error');
  const result = await w.target(6);
  expect(result).toMatchObject({
    complete: true,
    admission: {
      attempt: 3,
      status: 'error',
      outcome: 'startup-failed',
      message: '启动失败，请重试。',
      incumbents: [true, true],
    },
    cleanup: { removed: 3, limitRestored: true },
  });
  expect(w.starts).toHaveLength(3);
  expect(w.runtime.maxRunningInstances).toBe(2);
  expect(w.users).toEqual([]);
});

it.each(['running', 'starting'])(
  'rejects a %s index that contradicts the reported error',
  async (indexStatus) => {
    const w = indexedFailure(indexStatus);
    const result = await w.target(6);
    expect(result).toMatchObject({
      complete: false,
      admission: { attempt: 3, status: 'error', outcome: 'incomplete', incumbents: [true, true] },
      cleanup: { removed: 3, limitRestored: true },
    });
    expect(w.starts).toHaveLength(3);
    expect(w.users).toEqual([]);
  },
);

it('reports a retained failed container without deleting the employee or losing the original limit', async () => {
  const w = indexedFailure('error', true);
  const result = await w.target(6);
  expect(result).toMatchObject({
    complete: false,
    admission: { outcome: 'startup-failed', incumbents: [true, true] },
    cleanup: { pending: [{ index: 2 }], removed: 2, limitRestored: true },
  });
  expect(w.deletes).toHaveLength(2);
  expect(w.users.map((u) => u.id)).toEqual([w.starts[2].id]);
  expect(w.runtime.maxRunningInstances).toBe(2);
  w.before = undefined;
  expect((await w.cleanup()).complete).toBe(true);
  expect(w.users).toEqual([]);
});

it('bounds a hanging keepalive round and stops escalation on its timeout', async () => {
  clock();
  const original = AbortSignal.timeout.getMockImplementation();
  AbortSignal.timeout.mockImplementation((ms) => {
    if (ms !== 15000) return original(ms);
    const abort = new AbortController();
    setTimeout(() => abort.abort(), ms);
    return abort.signal;
  });
  const w = admission(2);
  let pending = false;
  const events = [];
  w.gateway = async (_, signal) => {
    if (!pending) return ok();
    events.push('held');
    return new Promise((resolve) => {
      signal.addEventListener(
        'abort',
        () => {
          events.push('timeout');
          resolve(ok());
        },
        { once: true },
      );
    });
  };
  w.outcome = async (_user, full) => {
    if (w.starts.length === 2) {
      pending = true;
      await vi.advanceTimersByTimeAsync(45000);
      pending = false;
    }
    return state(full ? 'full' : 'running');
  };
  const result = await w.shared();
  expect(events).toEqual(['held', 'timeout']);
  expect(result).toMatchObject({
    complete: false,
    reason: 'keepalive-failed',
    cleanup: { removed: 2, limitRestored: true },
  });
  expect(w.starts).toHaveLength(2);
});

it('drains the active round before final probes and prevents a failed read from starting another employee', async () => {
  clock();
  const w = admission(2);
  const events = [];
  let waiting = false;
  let release;
  w.gateway = async () => {
    if (!waiting) return ok();
    events.push('read');
    return new Promise((resolve) => {
      release = () => {
        events.push('settled');
        resolve(reply({}, 503));
      };
    });
  };
  w.outcome = async (_user, full) => {
    if (w.starts.length === 2) {
      waiting = true;
      await vi.advanceTimersByTimeAsync(22500);
      waiting = false;
      events.push('start done');
    }
    return state(full ? 'full' : 'running');
  };
  w.afterDisable = () => events.push('cleanup');
  const pending = w.target(6);
  // Flush queued I/O while the check is outstanding.
  await vi.waitFor(() => expect(events).toContain('start done'));
  await vi.advanceTimersByTimeAsync(1);
  const starts = w.starts.length;
  release?.();
  const result = await pending;
  expect(starts).toBe(2);
  expect(events).toEqual(['read', 'start done', 'settled', 'cleanup', 'cleanup']);
  expect(result).toMatchObject({
    complete: false,
    reason: 'keepalive-failed',
    cleanup: { limitRestored: true },
  });
});

it('settles the check already running at registration before starting the next employee', async () => {
  clock();
  const w = admission(2);
  let checking = false;
  let release;
  w.gateway = () => {
    if (checking)
      return new Promise((resolve) => {
        release = () => resolve(reply({}, 503));
      });
    return ok();
  };
  w.onRegister = async () => {
    if (w.registrations.length !== 2) return;
    checking = true;
    await vi.advanceTimersByTimeAsync(22000);
    checking = false;
  };
  const pending = w.target(3);
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  await vi.advanceTimersByTimeAsync(1);
  release();
  const result = await pending;
  expect(result).toMatchObject({
    complete: false,
    reason: 'keepalive-failed',
    cleanup: { removed: 2, limitRestored: true },
  });
  expect(w.starts).toHaveLength(1);
});

it('rejects late Docker absence evidence after the last attempt deadline', async () => {
  const attempts = clock();
  const w = admission(2);
  w.before = ({ path }) => {
    const denied = w.registrations[2]?.user;
    if (denied && !w.disabled.length && path.endsWith('dsh-team-u-' + denied.id + '/json'))
      attempts.at(-1).abort();
  };
  const result = await w.shared();
  expect(result).toMatchObject({
    complete: false,
    firstFull: null,
    admission: { status: 'full', outcome: 'incomplete' },
    cleanup: { removed: 3, limitRestored: true },
  });
});
