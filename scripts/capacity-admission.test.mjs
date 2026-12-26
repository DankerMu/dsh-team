import fs from 'node:fs';
import { expect, it } from 'vitest';
import { random, read, reply, world } from './capacity-fixture.mjs';
import { parseCapacity, runCapacity } from './capacity.mjs';

const shared = (file) => ['--admission', 'shared', '--record', file];
const target = (file, n) => ['--admission', 'target', '--record', file, '--limit', String(n)];
const fullMessage = '当前使用人数已满，请稍后再试';
const errorMessage = '启动失败，请重试。';
const asset = '/_platform/assets/index-B48PCw9F.js';
const html =
  '<!doctype html><html><head><script type="module" crossorigin src="' +
  asset +
  '"></script></head><body><div id="root"></div></body></html>';
const bundle =
  'var re={starting:`启动中`,full:`当前使用人数已满，请稍后再试`,unconfigured:`管理员尚未完成模型配置`,error:`启动失败，请重试。`,stopped:`实例已停止，请点击重试。`};function code(){return `/_platform/api/instance/start`}';
const state = (status) => reply({ status, reason: status === 'running' ? null : status });
const runtime = '/_platform/api/admin/runtime-config';

function inspect(w, path) {
  const user = w.users.find((x) => path === '/v1.44/containers/' + x.container + '/json');
  if (!user) return;
  const info = {
    Id: user.container,
    Name: '/dsh-team-u-' + user.id,
    Config: { Labels: { 'dsh-team.user': user.id } },
    State: { Status: 'running', Running: true, Paused: false, Restarting: false },
  };
  w.inspect?.(info, user);
  return reply(info);
}

function sessions(w, method, headers, body) {
  const user = w.users.find((x) => headers.cookie === 'platform_session=' + x.cookie);
  const envelope = JSON.parse(body);
  if (
    !user?.started ||
    method !== 'POST' ||
    envelope.method !== 'session/list' ||
    envelope.type !== 'client-request' ||
    JSON.stringify(envelope.payload.args) !== '{"_request":{}}'
  )
    return reply({}, 400);
  w.requests.push({ id: user.id, starts: w.starts.length });
  return (
    w.gateway?.(user) ??
    reply({ type: 'server-response', result: { ok: true, value: { items: [] } } })
  );
}

function admission(original = 6) {
  const w = world();
  w.runtime.maxRunningInstances = original;
  w.shared = () => w.invoke(shared(w.path));
  w.target = (n) => w.invoke(target(w.path, n));
  w.abort = new AbortController();
  w.signal = w.abort.signal;
  w.limitAtStart = [];
  w.requests = [];
  w.static = [];
  w.puts = [];
  w.start = (user, full) => {
    w.limitAtStart.push(w.runtime.maxRunningInstances);
    return w.outcome?.(user, full) ?? state(full ? 'full' : 'running');
  };
  w.intercept = async (options, body) => {
    const { method, path, headers, socketPath } = options;
    const custom = await w.before?.(options, body);
    if (custom) return custom;
    if (socketPath) return inspect(w, path);
    if (path === runtime && method === 'PUT')
      w.puts.push({
        started: w.starts.length,
        registered: w.registrations.length,
        reads: w.requests.length,
      });
    if (path === '/api/session/list') return sessions(w, method, headers, body);
    if ([asset, '/_platform/wait'].includes(path)) {
      w.static.push([method, path, headers.cookie, options.hostname]);
      if (path === asset)
        return reply(w.bundle ?? bundle, 200, { 'content-type': 'text/javascript; charset=utf-8' });
      return reply(w.html ?? html, 200, { 'content-type': 'text/html; charset=utf-8' });
    }
  };
  return w;
}

it('admits two employees before lowering only their ceiling, then confirms a third is refused and both still serve', async () => {
  const w = admission();
  const result = await w.shared();
  expect(result).toMatchObject({
    complete: true,
    firstFull: 3,
    admission: {
      mode: 'shared',
      originalLimit: 6,
      limit: 2,
      appliedLimit: 2,
      attempt: 3,
      status: 'full',
      outcome: 'full',
      message: fullMessage,
      messageSource: 'wait-bundle',
      incumbents: [true, true],
    },
    cleanup: { pending: [], removed: 3, limitRestored: true },
  });
  expect(w.limitAtStart).toEqual([6, 6, 2]);
  expect(w.puts[0]).toMatchObject({ started: 2, registered: 2 });
  expect(w.puts[0].reads).toBeGreaterThanOrEqual(2);
  expect(w.changes.map((x) => x.data.maxRunningInstances)).toEqual([2, 6]);
  expect(JSON.parse(w.changes[0].record).data).toMatchObject({
    original: 6,
    requested: 2,
    restored: false,
  });
  const incumbents = w.starts.slice(0, 2).map((x) => x.id);
  for (const id of incumbents) {
    expect(w.requests.some((r) => r.id === id && r.starts <= 2)).toBe(true);
    expect(w.requests.some((r) => r.id === id && r.starts === 3)).toBe(true);
  }
  expect(w.static).toEqual([
    ['GET', '/_platform/wait', undefined, '127.0.0.1'],
    ['GET', asset, undefined, '127.0.0.1'],
  ]);
  expect(w.probes).toContain('/containers/dsh-team-u-' + w.starts[2].id + '/json');
  expect(w.logins).toBe(1);
  expect(w.users).toEqual([]);
  expect(w.calls.some((path) => /kill|restart|prompt|onlyoffice/.test(path))).toBe(false);
});

it('requires a single explicit mode and reserves one extra employee even at the maximum target', () => {
  expect(parseCapacity(shared('report'))).toEqual({
    file: 'report',
    admission: 'shared',
    limit: 2,
  });
  expect(parseCapacity(target('report', 127))).toEqual({
    file: 'report',
    admission: 'target',
    limit: 127,
  });
  for (const args of [
    ['--admission', 'target', '--record', 'r'],
    ['--admission', 'unknown', '--record', 'r'],
    [...shared('r'), '--limit', '2'],
    [...shared('r'), '--crash'],
    [...shared('r'), '--levels', '3'],
    [...shared('r'), '--admission', 'shared'],
    ['cleanup', 'r', '--admission', 'target'],
    [...target('r', 4), '--limit', '4'],
    [...target('r', 4), '--crash'],
    ['--admission', 'shared', '--record', ''],
    ['--admission', 'shared', '--record', '-x'],
    ...['', '0', '-1', '1', '2.0', '01', '1e2', '128', '10000000'].map((n) => target('r', n)),
  ])
    expect(() => parseCapacity(args)).toThrow();
});

it('refuses unattended or unauthorized access before registration or changing settings', async () => {
  const w = admission();
  const unattended = await runCapacity(shared(w.path), { input: { isTTY: false } });
  expect(unattended.reason).toBe('interactive-terminal-required');
  w.role = 'employee';
  expect((await w.shared()).reason).toBe('identity-mismatch');
  expect(w.registrations).toHaveLength(0);
  expect(w.changes).toHaveLength(0);
  expect(fs.existsSync(w.path)).toBe(false);
});

it.each([
  ['shared', 1],
  ['target', 3],
  ['target', 4],
])('refuses %s with incompatible original limit %i', async (mode, original) => {
  const w = admission(original);
  const result = await (mode === 'shared' ? w.shared() : w.target(3));
  expect(result).toMatchObject({ complete: false, reason: 'invalid-limit' });
  expect(w.changes).toHaveLength(0);
  expect(w.registrations).toHaveLength(0);
});

it('never writes a ceiling already equal to the shared count', async () => {
  const w = admission(2);
  const result = await w.shared();
  expect(result).toMatchObject({
    complete: true,
    firstFull: 3,
    admission: { originalLimit: 2, appliedLimit: 2 },
  });
  expect(w.changes).toHaveLength(0);
  expect(w.limitAtStart).toEqual([2, 2, 2]);
});

it('raises only the chosen target limit, observes a policy refusal at its boundary and restores unrelated changes', async () => {
  const w = admission(2);
  w.afterDisable = () => {
    w.runtime.cpuCores = 3;
  };
  const result = await w.target(3);
  expect(result).toMatchObject({
    complete: true,
    firstFull: 4,
    admission: {
      mode: 'target',
      originalLimit: 2,
      limit: 3,
      appliedLimit: 3,
      attempt: 4,
      status: 'full',
      outcome: 'full',
      message: fullMessage,
      incumbents: [true, true, true],
    },
    cleanup: { removed: 4, limitRestored: true },
  });
  expect(w.puts[0]).toMatchObject({ registered: 0, started: 0 });
  expect(w.limitAtStart).toEqual([3, 3, 3, 3]);
  expect(w.changes.map((x) => x.data.maxRunningInstances)).toEqual([3, 2]);
  expect(w.runtime).toMatchObject({ maxRunningInstances: 2, cpuCores: 3 });
  expect(w.users).toEqual([]);
});

it('can request the bounded maximum, stopping on the first observed startup error without inferring exhaustion', async () => {
  const w = admission(2);
  w.outcome = (user) => {
    if (w.starts.length === 3) {
      user.started = false;
      return state('starting');
    }
  };
  w.status = () => state('error');
  const result = await w.target(127);
  expect(result).toMatchObject({
    complete: true,
    firstFull: null,
    admission: {
      mode: 'target',
      limit: 127,
      attempt: 3,
      status: 'error',
      outcome: 'startup-failed',
      message: errorMessage,
      messageSource: 'wait-bundle',
      incumbents: [true, true],
    },
    cleanup: { removed: 3, limitRestored: true },
  });
  expect(w.limitAtStart).toEqual([127, 127, 127]);
  expect(w.changes.map((x) => x.data.maxRunningInstances)).toEqual([127, 2]);
  expect(w.users).toEqual([]);
});

it.each(['starting', 'running'])(
  'waits for actual %s admission before moving to the next employee',
  async (initial) => {
    const w = admission(3);
    let ready = 0;
    w.outcome = (user, full) => {
      if (w.starts.length !== ready + 1) return reply({}, 500);
      if (full) return state('full');
      if (initial === 'running') ready++;
      return state(initial);
    };
    w.status = () => {
      ready++;
      return state('running');
    };
    expect((await w.shared()).complete).toBe(true);
    expect(ready).toBe(2);
  },
);

it.each(['shared', 'target'])(
  'rejects unrelated running or starting instances before %s load',
  async (mode) => {
    for (const status of ['running', 'starting']) {
      const w = admission(3);
      w.before = ({ path }) =>
        path.endsWith('/admin/instances')
          ? reply({ items: [{ userId: 'other', status }] })
          : undefined;
      const result = await (mode === 'shared' ? w.shared() : w.target(5));
      expect(result).toMatchObject({ complete: false, reason: 'deployment-not-isolated' });
      expect(w.changes).toEqual([]);
      expect(w.starts).toEqual([]);
      expect(w.disabled).toEqual([]);
      expect(w.registrations).toEqual([]);
    }
  },
);

it('does not set the shared limit after a foreign start appears, even when the synthetic count remains two', async () => {
  const w = admission();
  w.before = ({ path }) => {
    if (path.endsWith('/admin/instances') && w.starts.length === 2 && !w.disabled.length)
      return reply({
        items: [
          ...w.users.map(({ id: userId, email }) => ({ userId, email, status: 'running' })),
          { userId: 'another', status: 'starting' },
        ],
      });
  };
  const result = await w.shared();
  expect(result).toMatchObject({ complete: false, cleanup: { removed: 2 } });
  expect(w.starts).toHaveLength(2);
  expect(w.changes).toEqual([]);
  expect(w.disabled).toEqual(w.starts.map((x) => x.id));
});

it.each(['identity', 'container', 'service', 'limit'])(
  'does not change a limit before confirming both incumbents and current %s',
  async (change) => {
    const w = admission();
    w.outcome = (user) => {
      if (w.starts.length !== 2) return;
      if (change === 'limit') w.runtime.maxRunningInstances = 2;
      if (change === 'identity') user.role = 'admin';
      if (change === 'container')
        w.inspect = (info) => {
          info.Config.Labels['dsh-team.user'] = 'other';
        };
      if (change === 'service') w.gateway = () => reply({}, 503);
    };
    const result = await w.shared();
    expect(result.complete).toBe(false);
    expect(w.starts).toHaveLength(2);
    expect(w.changes).toEqual([]);
    if (change === 'identity') expect(w.disabled).not.toContain(w.starts[1].id);
    if (change === 'limit') expect(w.runtime.maxRunningInstances).toBe(2);
  },
);

it.each(['error', 'stopped', 'unconfigured', 'full'])(
  'records an unexpected %s result below the target and stops further attempts',
  async (status) => {
    const w = admission(2);
    w.outcome = (user) => {
      user.started = false;
      return state(status);
    };
    const result = await w.target(4);
    expect(result).toMatchObject({
      complete: false,
      admission: { attempt: 1, status, incumbents: [] },
      cleanup: { removed: 1, limitRestored: true },
    });
    expect(w.starts).toHaveLength(1);
    expect(w.changes.map((x) => x.data.maxRunningInstances)).toEqual([4, 2]);
  },
);

it.each([
  ['wrong reason', () => reply({ status: 'full', reason: 'error' })],
  ['extra keys', () => reply({ status: 'full', reason: 'full', extra: true })],
  ['unknown', () => state('weird')],
  ['missing reason', () => reply({ status: 'full' })],
  ['invalid progress', () => reply({ status: 'starting', reason: 'error' })],
  [
    'request timeout',
    () => {
      throw new DOMException('deadline', 'TimeoutError');
    },
  ],
  ['failure page', () => reply('<html></html>', 500)],
  ['unexpected success', () => state('running')],
  ['not configured', () => state('unconfigured')],
  ['stopped', () => state('stopped')],
  ['startup error', () => state('error')],
])('never accepts %s as a full receipt', async (_, response) => {
  const w = admission();
  w.outcome = (_user, full) => (full ? response() : undefined);
  const result = await w.shared();
  expect(result).toMatchObject({
    complete: false,
    admission: { attempt: 3, incumbents: [true, true] },
    cleanup: { removed: 3, limitRestored: true },
  });
  expect(result.admission.message).not.toBe(fullMessage);
  expect(result.firstFull).toBe(null);
  expect(w.starts).toHaveLength(3);
});

it('does not treat a late full observation after startup admission as a refusal', async () => {
  const w = admission();
  w.outcome = (_, full) => (full ? state('starting') : undefined);
  w.status = () => state('full');
  const result = await w.shared();
  expect(result).toMatchObject({
    complete: false,
    admission: { attempt: 3 },
    cleanup: { removed: 3, limitRestored: true },
  });
  expect(result.firstFull).toBe(null);
});

it.each(['running', 'container', 'changed-limit'])(
  'requires evidence of a genuine denied start, rejecting %s',
  async (problem) => {
    const w = admission();
    w.outcome = (user, full) => {
      if (!full) return;
      if (problem === 'running') user.started = true;
      if (problem === 'changed-limit') w.runtime.maxRunningInstances = 7;
      if (problem === 'container')
        w.before = ({ path }) => {
          if (!w.disabled.length && path.endsWith('dsh-team-u-' + user.id + '/json'))
            return reply({});
        };
    };
    const result = await w.shared();
    expect(result).toMatchObject({
      complete: false,
      admission: { attempt: 3, status: 'full' },
      cleanup: { removed: 3 },
    });
    expect(w.starts).toHaveLength(3);
    if (problem === 'changed-limit') expect(w.runtime.maxRunningInstances).toBe(7);
  },
);

it.each(['replaced', 'wrong-name', 'wrong-label', 'paused', 'rpc', 'invalid-list', 'inactive'])(
  'does not assume service from a running index after %s',
  async (problem) => {
    const w = admission();
    w.outcome = (_, full) => {
      if (!full) return;
      const first = w.users[0];
      if (problem === 'replaced') first.container = random();
      if (problem === 'inactive') first.status = 'disabled';
      w.inspect = (info, user) => {
        if (user !== first) return;
        if (problem === 'wrong-name') info.Name = '/other';
        if (problem === 'wrong-label') info.Config.Labels['dsh-team.user'] = 'other';
        if (problem === 'paused') info.State.Paused = true;
      };
      w.gateway = (user) => {
        if (user !== first) return;
        if (problem === 'rpc') return reply({}, 503);
        if (problem === 'invalid-list')
          return reply({ type: 'server-response', result: { ok: true, value: { items: null } } });
      };
    };
    const result = await w.shared();
    expect(result).toMatchObject({
      complete: false,
      admission: { attempt: 3, status: 'full', incumbents: [false, true] },
      cleanup: { removed: 3, limitRestored: true },
    });
    expect(w.users).toEqual([]);
  },
);

it.each([
  'missing',
  'ambiguous',
  'outside',
  'traversal',
  'html',
  'wrong-message',
  'other-key',
  'redirect',
  'bad-mime',
])('refuses unverified wait message on %s', async (problem) => {
  const w = admission();
  if (problem === 'missing') w.html = '<html></html>';
  if (problem === 'ambiguous') w.html = html + html;
  if (problem === 'outside') w.html = html.replace(asset, 'https://other.invalid/asset.js');
  if (problem === 'traversal') w.html = html.replace(asset, '/_platform/assets/../index-A.js');
  if (problem === 'html') w.bundle = '<html>' + fullMessage + '</html>';
  if (problem === 'wrong-message') w.bundle = bundle.replace(fullMessage, w.secret);
  if (problem === 'other-key') w.bundle = bundle.replace('full:', 'other:');
  if (problem === 'redirect')
    w.before = ({ path }) =>
      path === asset ? reply('', 302, { location: '/external' }) : undefined;
  if (problem === 'bad-mime')
    w.before = ({ path }) =>
      path === asset ? reply(bundle, 200, { 'content-type': 'text/html' }) : undefined;
  const result = await w.shared();
  expect(result).toMatchObject({
    complete: false,
    admission: { status: 'full', message: null, messageSource: null, incumbents: [true, true] },
    cleanup: { removed: 3, limitRestored: true },
  });
  expect(
    w.calls.some(
      (path) => path.includes('other.invalid') || path.includes('..') || path === '/external',
    ),
  ).toBe(false);
});

it.each(['refused', 'lost', 'not-applied', 'abort'])(
  'checks the effective ceiling and settles %s config writes before any target starts',
  async (problem) => {
    const w = admission(2);
    w.before = ({ path, method }, body) => {
      if (path !== runtime || method !== 'PUT' || w.wrote) return;
      w.wrote = true;
      const settings = JSON.parse(body);
      w.saved = JSON.parse(read(w.path)).data;
      if (problem === 'refused') return reply({}, 400);
      if (problem === 'not-applied') return reply(settings);
      w.runtime = settings;
      if (problem === 'abort') w.abort.abort();
      if (problem === 'lost') throw Error(w.secret);
      return reply(settings);
    };
    const result = await w.target(3);
    expect(result).toMatchObject({ complete: false, cleanup: { limitRestored: true } });
    expect(w.saved).toMatchObject({ requested: 3, original: 2, restored: false });
    expect(w.registrations).toEqual([]);
    expect(w.runtime.maxRunningInstances).toBe(2);
  },
);

it('stops new work after an in-flight registration and still deletes the returned ID and restores the ceiling', async () => {
  const w = admission(2);
  w.onRegister = () => w.abort.abort();
  const result = await w.target(4);
  expect(result).toMatchObject({
    complete: false,
    reason: 'interrupted',
    cleanup: { removed: 1, limitRestored: true },
  });
  expect(w.starts).toEqual([]);
  expect(w.disabled).toEqual([w.registrations[0].user.id]);
  expect(w.runtime.maxRunningInstances).toBe(2);
});

it('does not restore a changed ceiling or touch a replacement deployment', async () => {
  const w = admission(2);
  const original = w.platform;
  w.outcome = () => {
    w.platform = random();
  };
  const result = await w.target(3);
  expect(result).toMatchObject({ complete: false, cleanup: { limitRestored: false, removed: 0 } });
  expect(w.registrations).toHaveLength(1);
  expect(w.disabled).toEqual([]);
  expect(w.changes.map((x) => x.data.maxRunningInstances)).toEqual([3]);
  expect((await w.cleanup()).complete).toBe(false);
  w.platform = original;
  expect((await w.cleanup()).complete).toBe(true);
  expect(w.runtime.maxRunningInstances).toBe(2);
});

it('recovers a raised limit from a signed crash snapshot, retries cleanup and restoration, preserves external fields', async () => {
  const w = admission(2);
  expect((await w.target(3)).complete).toBe(true);
  fs.writeFileSync(w.path, w.starts[0].record);
  w.users.push({ ...w.registrations[0].user, status: 'active', started: true });
  w.runtime = { ...w.runtime, maxRunningInstances: 3, cpuCores: 4 };
  w.putFailed = true;
  w.deleteFailed = true;
  const failed = await w.cleanup();
  expect(failed).toMatchObject({ complete: false, cleanup: { removed: 0, limitRestored: false } });
  expect(failed.cleanup.pending).toHaveLength(1);
  w.putFailed = false;
  w.deleteFailed = false;
  expect((await w.cleanup()).complete).toBe(true);
  expect(w.runtime).toMatchObject({ maxRunningInstances: 2, cpuCores: 4 });
  const count = w.changes.length;
  expect((await w.cleanup()).complete).toBe(true);
  expect(w.changes).toHaveLength(count);
  expect(w.users).toEqual([]);
});

it('leaves the raised limit pending if the restore response was successful but the change was not applied', async () => {
  const w = admission(2);
  w.before = ({ path, method }, body) => {
    if (path === runtime && method === 'PUT' && w.disabled.length) return reply(JSON.parse(body));
  };
  const result = await w.target(3);
  expect(result).toMatchObject({ complete: false, cleanup: { limitRestored: false, removed: 4 } });
  expect(w.runtime.maxRunningInstances).toBe(3);
  w.before = undefined;
  expect((await w.cleanup()).complete).toBe(true);
  expect(w.runtime.maxRunningInstances).toBe(2);
});

it('confirms the first employee still serves when both are running before changing the shared policy', async () => {
  const w = admission();
  w.gateway = (user) => (w.starts.length === 2 && user === w.users[0] ? reply({}, 503) : undefined);
  const result = await w.shared();
  expect(result).toMatchObject({ complete: false, cleanup: { removed: 2 } });
  expect(w.changes).toEqual([]);
  expect(w.starts).toHaveLength(2);
});

it('refuses a full report if a foreign startup appears during the request', async () => {
  const w = admission();
  w.before = ({ path }) => {
    if (path.endsWith('/admin/instances') && w.starts.length === 3 && !w.disabled.length)
      return reply({
        items: [
          ...w.users.map(({ id: userId, email, started }) => ({
            userId,
            email,
            status: started ? 'running' : 'not-created',
          })),
          { userId: 'another', status: 'starting' },
        ],
      });
  };
  const result = await w.shared();
  expect(result).toMatchObject({
    complete: false,
    admission: { status: 'full', incumbents: [true, true] },
    cleanup: { removed: 3, limitRestored: true },
  });
  expect(w.disabled).toEqual(w.starts.map((x) => x.id));
});

it('keeps HTTP 500 and the fallback message distinct from a trusted error state', async () => {
  const w = admission(2);
  w.outcome = (user) => {
    if (w.starts.length !== 2) return;
    user.started = false;
    return reply(w.secret, 500);
  };
  const result = await w.target(5);
  expect(result).toMatchObject({
    complete: false,
    admission: {
      attempt: 2,
      httpStatus: 500,
      status: null,
      outcome: 'incomplete',
      message: errorMessage,
      incumbents: [true],
    },
    cleanup: { removed: 2, limitRestored: true },
  });
  expect(w.starts).toHaveLength(2);
});

it('records a peer rejection without loading an arbitrary status or leaking session material', async () => {
  const w = admission();
  w.outcome = (user, full) => (full ? state(w.secret) : undefined);
  const result = await w.shared();
  expect(result).toMatchObject({
    complete: false,
    admission: { status: null, message: null, incumbents: [true, true] },
    cleanup: { removed: 3 },
  });
  const data = read(w.path) + JSON.stringify(result);
  for (const { user } of w.registrations) {
    expect(data).not.toContain(user.session);
    expect(data).not.toContain(user.cookie);
  }
  expect(w.static).toEqual([]);
});

it('will not start the first employee if the pending identity changes immediately after registration', async () => {
  const w = admission();
  w.after = (path) => {
    if (path === '/_platform/api/login' && w.users.length === 1) w.users[0].role = 'admin';
  };
  const result = await w.shared();
  expect(result).toMatchObject({ complete: false, cleanup: { removed: 0 } });
  expect(w.starts).toHaveLength(0);
  expect(w.disabled).toEqual([]);
  expect(w.changes).toEqual([]);
});

it('recovers a shared record saved before an attempted change without undoing another writer', async () => {
  const w = admission();
  expect((await w.shared()).complete).toBe(true);
  fs.writeFileSync(w.path, w.starts[0].record);
  w.users.push({ ...w.registrations[0].user, status: 'active', started: true });
  w.runtime.maxRunningInstances = 2;
  const count = w.changes.length;
  expect((await w.cleanup()).complete).toBe(true);
  expect(w.runtime.maxRunningInstances).toBe(2);
  expect(w.changes).toHaveLength(count);
  expect(w.users).toEqual([]);
});
