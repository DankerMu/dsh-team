import { writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { args, world, random, read, reply } from './capacity-fixture.mjs';
import { parseCapacity } from './capacity.mjs';

const command = (path) => [...args(path, '3'), '--crash'];
const original = {
  dockerBefore: null,
  dockerAfter: null,
  platformAfter: null,
  peers: [null, null],
  restart: null,
  ready: null,
  fileRestored: null,
  sessionRestored: null,
};
const success = {
  dockerBefore: 'running',
  dockerAfter: 'exited',
  platformAfter: 'running',
  peers: [true, true],
  restart: 'starting',
  ready: true,
  fileRestored: true,
  sessionRestored: true,
};

function engine(w, target, { path, method }, body) {
  if (path.endsWith('/exec') && JSON.parse(body).Cmd[0] === 'sha256sum') {
    w.paths.push([path, JSON.parse(body).Cmd[1]]);
    if (w.restarts.length && w.corrupt) w.badFile = true;
  }
  if (path.endsWith('/kill?signal=KILL')) {
    w.kill.push([method, path, w.packets.filter((x) => x.startsWith('41')).length]);
    if (w.killFailed) return reply({}, 409);
    w.stopped = true;
    if (w.cancelKill) w.abort.abort();
    return reply('', 204);
  }
  if (path.startsWith('/v1.44/containers/') && path.endsWith('/json'))
    return inspection(w, target, path);
}
function inspection(w, target, path) {
  const user = w.users.find((u) => path === '/v1.44/containers/' + u.container + '/json');
  if (!user) return;
  const exited = w.stopped && user === target;
  const info = {
    Id: user.container,
    Name: '/dsh-team-u-' + user.id,
    Config: { Labels: { 'dsh-team.user': user.id } },
    State: {
      Status: exited ? 'exited' : 'running',
      Running: !exited,
      ExitCode: exited ? 137 : 0,
      FinishedAt: exited ? '2026-01-01T00:00:00Z' : null,
      OOMKilled: false,
      Paused: false,
      Restarting: false,
    },
  };
  w.inspect?.(info, user);
  return reply(info);
}
function administration(w, target, { path, headers, method }, body) {
  if (path.startsWith('/_platform/api/admin/users?') && !w.disabled.length && w.mismatch) {
    return reply({
      items: w.users.map((user, index) =>
        index === w.mismatch.index ? { ...user, ...w.mismatch.change } : user,
      ),
      total: w.users.length,
    });
  }
  if (path.endsWith('/restart')) {
    w.restarts.push([
      method,
      path,
      headers.cookie === 'platform_session=' + w.admin,
      JSON.parse(body),
      w.live.length,
    ]);
    w.stopped = false;
    if (!w.same) target.container = random();
    if (w.cancelRestart) w.abort.abort();
    if (w.restartFailed) return reply({}, 500);
    if (w.receipt) return reply(w.receipt(target));
    return reply({
      userId: w.wrongId ? 'wrongaccount' : target.id,
      status: 'starting',
      reason: 'starting',
    });
  }
}
async function page(w, target, readers, headers, body) {
  const user = w.users.find((x) => headers.cookie === 'platform_session=' + x.cookie);
  const address = JSON.parse(body).payload.args.request.address;
  if (!user || address.kind !== 'session' || address.sessionId !== user.session)
    throw Error(w.secret);
  w.pages.push(user.id);
  if (w.stopped) {
    w.live.push(user.id);
    if (w.live.length === 2) readers.resolve();
    await readers.promise;
    if (w.peerFailure && user === w.users[1]) return reply({}, 503);
    if (w.replaceAfter) target.container = random();
    if (w.cancelPeers) w.abort.abort();
  }
  if (w.restarts.length && w.wrongTurn) w.other = true;
}
function drill() {
  const w = world();
  w.runtime.maxRunningInstances = 3;
  w.start = (_, full) => reply({ status: full ? 'full' : 'running' });
  w.crash = () => w.invoke(command(w.path));
  w.kill = [];
  w.restarts = [];
  w.pages = [];
  w.stopped = false;
  w.live = [];
  w.paths = [];
  w.abort = new AbortController();
  w.signal = w.abort.signal;
  const readers = Promise.withResolvers();
  w.onRegister = (user) => {
    user.before = user.container;
  };
  w.intercept = async (opts, body) => {
    const { path, headers } = opts;
    const target = w.registrations[0]?.user;
    if (!target) return;
    if (opts.socketPath) return engine(w, target, opts, body);
    if (path.startsWith('/_platform/api/admin/')) return administration(w, target, opts, body);
    if (path === '/_platform/api/instance' && w.kill.length) {
      if (!w.restarts.length) return reply({ status: w.observed ?? 'running' });
      if (w.timeout) throw new DOMException('deadline', 'TimeoutError');
      return reply({ status: w.notReady ? 'error' : 'running' });
    }
    if (path === '/api/session/page') return page(w, target, readers, headers, body);
  };
  return w;
}

it('reserves an explicit crash command for exactly three employees, without a limit override', () => {
  const argv = command('report');
  expect(parseCapacity(argv)).toMatchObject({ levels: [3], crash: true, file: 'report' });
  for (const values of [
    [...args('file', '1,3'), '--crash'],
    [...args('file', '4'), '--crash'],
    [...argv, '--crash'],
    [...argv, '--limit', '2'],
    [...args('file', '3'), '--limit', '3', '--crash'],
    ['cleanup', 'report', '--crash'],
  ])
    expect(() => parseCapacity(values)).toThrow();
});

it('records Docker exit separately from lagging platform state and restores only the victim', async () => {
  const w = drill();
  const result = await w.crash();
  expect(result).toMatchObject({
    complete: true,
    crash: success,
    recommendedLimit: 3,
    cleanup: { pending: [], removed: 3, limitRestored: true },
  });
  const users = w.registrations.map((r) => r.user);
  const [first, second, third] = users;
  expect(w.kill).toEqual([['POST', '/v1.44/containers/' + first.before + '/kill?signal=KILL', 3]]);
  expect(w.restarts).toEqual([
    ['POST', '/_platform/api/admin/instances/' + first.id + '/restart', true, {}, 2],
  ]);
  expect(w.starts).toHaveLength(3);
  expect(w.pages).toEqual([first.id, second.id, third.id, second.id, third.id, first.id]);
  expect(w.live).toEqual([second.id, third.id]);
  expect(w.calls.filter((s) => s === '/api/session/prompt')).toHaveLength(3);
  expect(w.paths).toHaveLength(4);
  expect(w.paths[3]).toEqual(['/v1.44/containers/' + first.container + '/exec', w.paths[0][1]]);
  expect(w.paths[0][0]).not.toBe(w.paths[3][0]);
  expect(w.users).toEqual([]);
  const output = JSON.stringify(result) + read(w.path);
  for (const u of users)
    for (const value of [u.cookie, u.session, u.request, u.before, ...w.files.values()])
      expect(output).not.toContain(value);
  expect((await w.cleanup()).complete).toBe(true);
  expect(w.kill).toHaveLength(1);
  expect(w.restarts).toHaveLength(1);
});

it('keeps ordinary three-person measurements free of injected failures', async () => {
  const w = drill();
  const regular = await w.invoke(args(w.path, '3'));
  expect(regular.complete).toBe(true);
  expect(regular).not.toHaveProperty('crash');
  expect(w.kill).toEqual([]);
  expect(w.restarts).toEqual([]);
});

it.each([
  [
    'insufficient capacity',
    (w) => {
      w.runtime.maxRunningInstances = 2;
    },
  ],
  [
    'missing task evidence',
    (w) => {
      w.failed = true;
    },
  ],
  [
    'wrong employee ownership',
    (w) => {
      w.mismatch = { index: 0, change: { role: 'admin' } };
    },
  ],
  [
    'disabled peer',
    (w) => {
      w.mismatch = { index: 1, change: { status: 'disabled' } };
    },
  ],
  [
    'reassigned email',
    (w) => {
      w.mismatch = { index: 2, change: { id: 'otheraccount' } };
    },
  ],
  [
    'changed container',
    (w) => {
      w.inspect = (info) => {
        info.Id = random();
      };
    },
  ],
  [
    'changed name',
    (w) => {
      w.inspect = (info) => {
        info.Name = '/replacement';
      };
    },
  ],
  [
    'changed label',
    (w) => {
      w.inspect = (info) => {
        info.Config.Labels['dsh-team.user'] = 'otheraccount';
      };
    },
  ],
  [
    'paused peer',
    (w) => {
      w.inspect = (info, user) => {
        if (user === w.users[2]) info.State.Paused = true;
      };
    },
  ],
  [
    'not running',
    (w) => {
      w.inspect = (info) => {
        info.State.Running = false;
      };
    },
  ],
  [
    'cancelled after inspection',
    (w) => {
      w.inspect = () => w.abort.abort();
    },
  ],
])('never sends a kill on %s', async (_, prepare) => {
  const w = drill();
  prepare(w);
  const result = await w.crash();
  expect(result).toMatchObject({
    complete: false,
    crash: { ...original, dockerBefore: expect.toBeOneOf([null, 'running']) },
    cleanup:
      w.mismatch?.index === 0
        ? { pending: [{ index: 0, reason: 'ownership-uncertain' }], removed: 2 }
        : { pending: [], removed: 3 },
  });
  expect(w.kill).toEqual([]);
  expect(w.restarts).toEqual([]);
  if (w.mismatch?.index === 0) expect(w.disabled).not.toContain(w.registrations[0].user.id);
});

it('refuses a modified journal before submitting a kill', async () => {
  const w = drill();
  w.inspect = () => writeFileSync(w.path, '{}');
  const result = await w.crash();
  expect(result).toMatchObject({
    complete: false,
    reason: 'record-changed',
    cleanup: { removed: 3 },
  });
  expect(w.kill).toEqual([]);
});

it.each([
  ['kill failed', { killFailed: true }],
  [
    'ambiguous exit',
    {
      inspect: (info) => {
        if (!info.State.Running) info.State.OOMKilled = true;
      },
    },
  ],
  [
    'unconfirmed stop',
    {
      inspect: (info) => {
        if (!info.State.Running) info.State.Status = 'dead';
      },
    },
  ],
  [
    'incorrect exit',
    {
      inspect: (info) => {
        if (!info.State.Running) info.State.ExitCode = 0;
      },
    },
  ],
  ['cancelled after kill', { cancelKill: true }],
  ['cancelled during peer reads', { cancelPeers: true }],
  ['replacement before restart', { replaceAfter: true }],
  [
    'missing exit time',
    {
      inspect: (info) => {
        delete info.State.FinishedAt;
      },
    },
  ],
  ['untrusted status', { observed: 'untrusted' }],
])('does not retry or restart after %s', async (_, options) => {
  const w = Object.assign(drill(), options);
  const result = await w.crash();
  expect(result).toMatchObject({
    complete: false,
    crash: {
      dockerBefore: 'running',
      restart: null,
      ready: null,
      fileRestored: null,
      sessionRestored: null,
    },
  });
  expect(w.kill).toHaveLength(1);
  expect(w.restarts).toEqual([]);
  expect(w.users).toEqual([]);
  expect(JSON.stringify(result)).not.toContain('untrusted');
});

it.each([
  ['wrong restart employee', { wrongId: true }, { restart: null, ready: null }],
  ['restart refused', { restartFailed: true }, { restart: null, ready: null }],
  ['interrupted restart', { cancelRestart: true }, { ready: null }],
  ['restart failed', { notReady: true }, { restart: 'starting', ready: false }],
  ['restart timeout', { timeout: true }, { restart: 'starting', ready: false }],
  ['same container', { same: true }, { ready: false }],
  ['wrong file', { corrupt: true }, { fileRestored: false, sessionRestored: true }],
  ['wrong turn', { wrongTurn: true }, { fileRestored: true, sessionRestored: false }],
  ['one failed peer', { peerFailure: true }, { peers: [false, true] }],
  ['cleanup failure', { deleteFailed: true }, success],
])(
  'reports an incomplete drill on %s and cleans all confirmed users',
  async (_, options, partial) => {
    const w = Object.assign(drill(), options);
    const result = await w.crash();
    expect(result).toMatchObject({
      complete: false,
      crash: { dockerBefore: 'running', dockerAfter: 'exited', ...partial },
    });
    expect(w.kill).toHaveLength(1);
    expect(w.restarts).toHaveLength(1);
    expect(w.disabled).toHaveLength(3);
    expect(result.cleanup.pending).toHaveLength(options.deleteFailed ? 3 : 0);
    expect(w.changes).toEqual([]);
  },
);

function preciseCleanup(w, retained = []) {
  const confirmed = w.registrations
    .map((r) => r.user)
    .filter((_, index) => !retained.includes(index));
  expect(w.disabled).toEqual(confirmed.map((user) => user.id));
  expect(w.deletes.map((cmd) => cmd.at(-1))).toEqual(confirmed.map((user) => user.email));
  expect(w.users.map((user) => user.id)).toEqual(
    retained.map((index) => w.registrations[index].user.id),
  );
}

it.each(['error', 'full', 'stopped', 'unconfigured'])(
  'records the matching %s admission without probing recovery',
  async (status) => {
    const w = drill();
    w.observed = 'error';
    w.receipt = (target) => ({ userId: target.id, status, reason: status });
    const result = await w.crash();
    expect(result).toMatchObject({
      complete: false,
      reason: 'restart-failed',
      crash: {
        ...original,
        dockerBefore: 'running',
        dockerAfter: 'exited',
        platformAfter: 'error',
        peers: [true, true],
        restart: status,
      },
      cleanup: { pending: [], removed: 3 },
    });
    expect(w.restarts).toHaveLength(1);
    expect(w.kill).toHaveLength(1);
    expect(w.calls.filter((s) => s === '/_platform/api/instance')).toHaveLength(1);
    expect(w.pages).toHaveLength(5);
    expect(w.paths).toHaveLength(3);
    preciseCleanup(w);
  },
);

it.each([
  ['unverified employee', () => ({ userId: 'otheraccount', status: 'error', reason: 'error' })],
  ['unknown status', (target) => ({ userId: target.id, status: 'untrusted', reason: 'untrusted' })],
  ['absent status', (target) => ({ userId: target.id })],
])('keeps the restart observation null for %s', async (_, receipt) => {
  const w = drill();
  w.receipt = receipt;
  const result = await w.crash();
  expect(result).toMatchObject({
    complete: false,
    crash: { restart: null, ready: null, fileRestored: null, sessionRestored: null },
  });
  expect(JSON.stringify(result)).not.toContain('untrusted');
  expect(w.restarts).toHaveLength(1);
  expect(w.pages).toHaveLength(5);
  expect(w.paths).toHaveLength(3);
  preciseCleanup(w);
});

it.each([
  [
    'role',
    (w) => {
      w.users[0].role = 'admin';
    },
    [0],
  ],
  ['record', (w) => writeFileSync(w.path, '{}'), []],
  [
    'platform',
    (w) => {
      w.platform = random();
    },
    [0, 1, 2],
  ],
  [
    'exit time',
    (w) => {
      w.inspect = (info) => {
        info.State.FinishedAt = '2026-01-02T00:00:00Z';
      };
    },
    [],
  ],
])('rejects drift after peer responses in %s before restart', async (name, change, retained) => {
  const w = drill();
  const platform = w.platform;
  let responses = 0;
  w.after = (path) => {
    if (w.stopped && path === '/api/session/page' && ++responses === 2) change(w);
  };
  const result = await w.crash();
  expect(responses).toBe(2);
  expect(w.kill).toHaveLength(1);
  expect(w.restarts).toEqual([]);
  expect(result).toMatchObject({
    complete: false,
    crash: { peers: [true, true], restart: null, ready: null },
    cleanup: { removed: 3 - retained.length },
  });
  expect(result.cleanup.pending.map((item) => item.index)).toEqual(retained);
  preciseCleanup(w, retained);
  if (name === 'platform') {
    w.platform = platform;
    expect((await w.cleanup()).complete).toBe(true);
    preciseCleanup(w);
    expect(w.kill).toHaveLength(1);
    expect(w.restarts).toEqual([]);
  }
});

it.each([
  [
    'name',
    (info) => {
      info.Name = '/replacement';
    },
  ],
  [
    'owner label',
    (info) => {
      info.Config.Labels['dsh-team.user'] = 'otheraccount';
    },
  ],
  [
    'running state',
    (info) => {
      info.State.Running = false;
    },
  ],
])(
  'rejects replacement drift in %s before reading the original file or Session',
  async (_, change) => {
    const w = drill();
    w.inspect = (info) => {
      if (w.restarts.length) change(info);
    };
    const result = await w.crash();
    expect(result).toMatchObject({
      complete: false,
      crash: { restart: 'starting', ready: false, fileRestored: null, sessionRestored: null },
    });
    expect(w.restarts).toHaveLength(1);
    expect(w.kill).toHaveLength(1);
    expect(w.pages).toHaveLength(5);
    expect(w.paths).toHaveLength(3);
    preciseCleanup(w);
  },
);

const changed = [
  [
    'number',
    ([first, , last]) => {
      first.data.turn = 2;
      last.data.turn = 2;
    },
  ],
  [
    'start',
    ([first]) => {
      first.time += 1;
    },
  ],
  [
    'end',
    ([, , last]) => {
      last.time += 1;
    },
  ],
  [
    'completion',
    ([, , last]) => {
      last.data.reason.kind = 'error';
    },
  ],
];
it.each(changed)(
  'rejects a different recovered turn %s for the same request',
  async (_, change) => {
    const w = drill();
    w.history = (user, events) => {
      if (w.restarts.length && user === w.users[0]) change(events);
    };
    const result = await w.crash();
    expect(result).toMatchObject({
      complete: false,
      crash: { ...success, sessionRestored: false },
    });
    expect(w.restarts).toHaveLength(1);
    expect(w.calls.filter((s) => s === '/api/session/prompt')).toHaveLength(3);
    preciseCleanup(w);
  },
);
it.each(changed)(
  'reports a different peer turn %s independently for the same request',
  async (_, change) => {
    const w = drill();
    w.history = (user, events) => {
      if (w.stopped && user === w.users[2]) change(events);
    };
    const result = await w.crash();
    expect(result).toMatchObject({ complete: false, crash: { ...success, peers: [true, false] } });
    expect(w.restarts).toHaveLength(1);
    expect(w.calls.filter((s) => s === '/api/session/prompt')).toHaveLength(3);
    preciseCleanup(w);
  },
);
