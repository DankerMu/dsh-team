import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { runCapacity } from './capacity.mjs';

const directories = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const path of directories.splice(0)) fs.rmSync(path, { recursive: true, force: true });
});
const args = (path, levels = '1') => ['--levels', levels, '--record', path];
const read = (path) => fs.readFileSync(path, 'utf8');
const random = () => randomBytes(32).toString('hex');
const ADMIN = 'admin@example.test';

const message = (value) => '42' + JSON.stringify(['message', value]);
const license = message({ type: 'license' });
const editor = { id: 'dsh1', idOriginal: 'dsh', view: false };
const auth = message({ type: 'auth', result: 1, indexUser: 1, participants: [editor] });
const opened = message({
  type: 'documentOpen',
  data: { type: 'open', status: 'ok', data: { 'Editor.bin': 'opaque' } },
});
const reply = (body, status = 200, headers = {}) => ({
  status,
  headers,
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

function terminal(input, output, secret, abort) {
  input.isTTY = output.isTTY = true;
  input.setRawMode = (on) => {
    input.isRaw = on;
  };
  let prompts = '';
  output.on('data', (chunk) => {
    prompts += chunk;
    if (String(chunk).includes('email')) setImmediate().then(() => input.write(ADMIN + '\r'));
    if (String(chunk).includes('password'))
      setImmediate().then(() => input.write(abort ? '\x03' : secret + '\r'));
  });
  return () => prompts;
}

function firstSession(data) {
  return (
    data.sessionId === null &&
    data.sessionTimeConnect === null &&
    data.sessionTimeIdle === 0 &&
    data.lastOtherSaveTime === -1 &&
    data.isCloseCoAuthoring === false
  );
}

function authorizeEditor(w, user, body) {
  const [event, data] = JSON.parse(body.slice(2));
  w.authMessages++;
  if (
    event !== 'message' ||
    data.type !== 'auth' ||
    !user.licensed ||
    !data.token ||
    data.token !== user.grant ||
    data.jwtOpen !== user.grant ||
    data.docid !== user.connect.data.docid ||
    data.openCmd?.id !== data.docid
  )
    return reply('', 403);
  // 9.4.0 can acknowledge the editor without opening the initial document.
  if (!firstSession(user.connect.data) || !firstSession(data)) user.frames.push(auth);
  else user.frames.push(...(w.frames ?? [auth, opened]));
  return reply('ok');
}
function office(w, user, body, signal) {
  if (body?.startsWith('40')) {
    const connect = JSON.parse(body.slice(2));
    w.docs.push(connect);
    user.connect = connect;
    user.frames = w.handshake ?? ['40{}', '2', license, license];
    return reply('ok');
  }
  if (body?.startsWith('42')) return authorizeEditor(w, user, body);
  if (body) {
    w.packets.push(body);
    return reply('ok');
  }
  if (!user.frames)
    return reply('0' + JSON.stringify({ sid: randomUUID(), pingInterval: 40, pingTimeout: 100 }));
  if (user.frames.length) {
    const frame = user.frames.shift();
    if (frame === license) user.licensed = true;
    return reply(frame);
  }
  return new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
  );
}

async function rpc(w, user, { method, payload }) {
  const { request } = payload.args;
  const ok = (value) => reply({ type: 'server-response', result: { ok: true, value } });
  if (method === 'session/create') return ok({ sessionId: user.session });
  if (method === 'session/prompt') {
    user.request = request.requestId;
    const [, file, bytes] = /file_path "([^"]+)" and content "([^"]+)"/.exec(
      request.content[0].text,
    );
    w.files.set(file, bytes);
    await setImmediate();
    return ok({ accepted: true });
  }
  if (method === 'session/projections') return ok({ asOfSeq: 3 });
  if (method === 'session/page') {
    await setImmediate();
    const offset = w.sequential ? w.users.indexOf(user) * 1000 : 0;
    const source = { rpcId: w.other ? 'other' : user.request };
    const reason = { kind: w.failed ? 'error' : 'completed' };
    const events = [
      { seq: 1, time: 1000 + offset, type: 'turn/start', data: { turn: 1 } },
      { seq: 2, type: 'user/message', data: { source } },
      { seq: 3, time: 2000 + offset, type: 'turn/end', data: { turn: 1, reason } },
    ];
    return ok({ hasMore: false, records: events.map((event) => ({ event })) });
  }
  throw Error();
}

function directory(w, path, method, data) {
  if (path === '/admin/runtime-config') {
    if (method === 'PUT') {
      w.changes.push({ data, record: read(w.path) });
      if (w.putFailed) return reply({}, 500);
      w.runtime = { ...data };
    }
    return reply(w.runtime);
  }
  if (path === '/admin/users') return reply({ items: w.users, total: w.users.length });
  if (path === '/admin/instances') {
    const items = w.users.map(({ id: userId, email, status, started, terminal }) => {
      const stopped = status === 'disabled' && !w.notStopped;
      const current = started ? 'running' : 'not-created';
      return { userId, email, status: stopped ? (terminal ?? 'stopped') : current };
    });
    return reply({ items });
  }
  if (path.endsWith('/status') && method === 'PUT' && data.status === 'disabled') {
    const user = w.users.find((x) => path === '/admin/users/' + x.id + '/status');
    w.disabled.push(user.id);
    user.status = 'disabled';
    w.afterDisable?.(user);
    return reply('', 204);
  }
  throw Error();
}

async function platform(w, options, body) {
  const { method, headers, signal } = options;
  const url = new URL(options.path, 'http://local');
  const path = url.pathname.replace('/_platform/api', '');
  const data = body && !path.includes('/ds/') ? JSON.parse(body) : null;
  if (path === '/login' && data.email === ADMIN) {
    w.logins++;
    if (data.password !== w.secret) throw Error();
    return reply({ id: 'abcdefgh1234', role: w.role, email: ADMIN }, w.loginStatus, {
      'set-cookie': ['platform_session=' + w.admin + '; Path=/'],
    });
  }
  if (path.startsWith('/admin/') && headers.cookie === 'platform_session=' + w.admin)
    return directory(w, path, method, data);
  if (path === '/register') {
    const user = {
      email: data.email,
      id: String(100000000000 + w.registrations.length),
      role: 'employee',
      status: 'active',
      cookie: random(),
      session: randomUUID(),
    };
    w.registrations.push({ user, before: read(w.path) });
    if (w.reject) return reply({}, 409);
    w.users.push(user);
    await w.onRegister?.(user);
    return reply(user, 201);
  }
  if (path === '/login') {
    const user = w.users.find((x) => x.email === data.email);
    return reply(user, 200, { 'set-cookie': ['platform_session=' + user.cookie + '; Path=/'] });
  }
  return gateway(w, path, headers, url, data, body, signal);
}

async function gateway(w, path, headers, url, data, body, signal) {
  const user = w.users.find((x) => headers.cookie === 'platform_session=' + x.cookie);
  if (path === '/instance/start') {
    w.starts.push({ id: user.id, record: read(w.path) });
    const full = w.users.filter((x) => x.started).length >= w.runtime.maxRunningInstances;
    user.started = !full;
    if (w.start) return w.start(user, full);
    await setImmediate();
    return reply({ status: full ? 'full' : 'starting' });
  }
  if (path === '/instance') {
    if (w.status) return w.status(user);
    if (w.timedOut) throw new DOMException('deadline', 'TimeoutError');
    return reply({ status: w.instance ?? 'running' });
  }
  if (path.startsWith('/api/')) return rpc(w, user, data);
  if (path.includes('/ds/')) return office(w, user, body, signal);
  if (path.endsWith('/config') && url.searchParams.get('sessionId') === user.session) {
    user.grant = random();
    const userInfo = { id: 'dsh', name: 'User' };
    const editorConfig = {
      user: userInfo,
      mode: 'edit',
      callbackUrl: 'http://internal.invalid/callback',
    };
    const doc = {
      fileType: 'docx',
      title: 'file.docx',
      key: randomUUID(),
      permissions: { edit: true },
    };
    const document = { ...doc, url: 'http://internal.invalid/file' };
    const config = { documentType: 'word', document, token: user.grant, editorConfig };
    return reply({ ok: true, signed: true, config });
  }
  throw Error();
}

function runCommand(w, { Cmd, User }) {
  if (Cmd.includes('delete')) {
    const email = Cmd.at(-1);
    w.deletes.push(Cmd);
    if (!w.deleteFailed) w.users = w.users.filter((x) => x.email !== email);
    return 'Account deleted\r\n';
  }
  if (!User) return w.origin ?? 'http://team.example.test:8080\r\n';
  if (Cmd[0] === 'sha256sum') {
    const bytes = w.files.get(Cmd.at(-1));
    return (
      (w.badFile ? random() : createHash('sha256').update(bytes).digest('hex')) + '  ' + Cmd.at(-1)
    );
  }
  if (User === '1001' && Cmd.at(-1).endsWith('.docx')) {
    w.after?.('create-docx');
    return '';
  }
  throw Error();
}

function docker(w, path, body) {
  const endpoint = path.replace('/v1.44', '');
  if (endpoint.startsWith('/containers/json')) {
    return reply([
      {
        Id: w.platform,
        Names: ['/dsh-team-platform'],
        State: 'running',
        Labels: { 'com.docker.compose.service': 'platform', 'com.docker.compose.project': 'team' },
        Ports: [{ PrivatePort: 8080, PublicPort: 8080, Type: 'tcp', IP: '0.0.0.0' }],
      },
      ...w.users.map((user) => ({
        Id: random(),
        State: 'running',
        Names: ['/dsh-team-u-' + user.id],
        Labels: { 'dsh-team.user': user.id },
      })),
    ]);
  }
  if (endpoint.endsWith('/exec')) {
    const id = random();
    w.execs.set(id, { container: endpoint.split('/')[2], ...JSON.parse(body) });
    return reply({ Id: id }, 201);
  }
  if (endpoint.startsWith('/exec/')) {
    const exec = w.execs.get(endpoint.split('/')[2]);
    if (endpoint.endsWith('/start')) return reply(runCommand(w, exec));
    return reply({
      ContainerID: exec.container,
      Running: false,
      ExitCode: w.deleteFailed && exec.Cmd.includes('delete') ? 1 : 0,
    });
  }
  w.probes.push(endpoint);
  if (endpoint === '/containers/dsh-team-u-' + w.registrations[0]?.user.id + '/json')
    return reply({}, w.containerCode ?? 404);
  return w.leftover && endpoint.includes('work-') ? reply({}) : reply({}, 404);
}

function world() {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'dsh-capacity-')));
  directories.push(dir);
  const w = {
    path: join(dir, 'run'),
    role: 'admin',
    secret: random(),
    admin: random(),
    platform: random(),
    logins: 0,
    registrations: [],
    users: [],
    starts: [],
    files: new Map(),
    execs: new Map(),
    deletes: [],
    disabled: [],
    docs: [],
    authMessages: 0,
    packets: [],
    probes: [],
    changes: [],
    calls: [],
    runtime: {
      cpuCores: 2,
      memoryMiB: 4096,
      maxRunningInstances: 2,
      idleMinutes: 30,
      defaultPermissionTier: 'yolo',
    },
  };
  w.invoke = async (argv = args(w.path)) => {
    const input = new PassThrough(),
      output = new PassThrough();
    const prompts = terminal(input, output, w.secret, w.cancel);
    const before = w.logins;
    let tick = 0;
    const result = await runCapacity(argv, {
      input,
      output,
      signal: w.signal,
      async request(options, body) {
        const path = options.path.split('?')[0];
        w.calls.push(path);
        if (options.socketPath) return docker(w, options.path, body);
        if (
          options.hostname !== '127.0.0.1' ||
          options.port !== 8080 ||
          options.headers.origin !== (w.canonical ?? 'http://team.example.test:8080') ||
          options.headers.host !== new URL(w.canonical ?? 'http://team.example.test:8080').host
        )
          throw Error();
        options.signal.throwIfAborted();
        const response = await platform(w, options, body);
        await w.after?.(path);
        return response;
      },
      sample: () => {
        if (w.resourceFailure) throw Error(w.secret);
        tick++;
        const memory = { memoryBytes: 4000, memoryUsedBytes: 2000 };
        const disk = { diskBytes: 10000, diskUsedBytes: 7000 };
        return { total: tick * 400, idle: tick * 200, ...memory, ...disk };
      },
    });
    expect(input.isRaw).toBe(false);
    expect(w.logins - before).toBeLessThanOrEqual(1);
    const visible = prompts() + JSON.stringify(result);
    for (const value of [ADMIN, w.secret, w.admin, ...w.docs.map((x) => x.token)])
      expect(visible).not.toContain(value);
    return result;
  };
  w.cleanup = () => w.invoke(['cleanup', w.path]);
  return w;
}

it('persists intent then IDs before concurrent starts, measures real overlap and stops at admission', async () => {
  const w = world();
  const result = await w.invoke(args(w.path, '1,2,3,4'));
  expect(result).toMatchObject({
    complete: false,
    firstFull: 3,
    recommendedLimit: 2,
    cleanup: { pending: [] },
  });
  expect(w.logins).toBe(1);
  expect(result.levels).toHaveLength(3);
  expect(result.levels[1]).toMatchObject({
    target: 2,
    running: 2,
    peakTasks: 2,
    completedTasks: 2,
    onlineDocuments: 2,
    limits: { maxRunningInstances: 2, cpuCores: 2, memoryMiB: 4096 },
    resources: { cpuPercent: 50, memoryUsedBytes: 2000, diskBytes: 10000 },
  });
  expect(result.levels[2]).toMatchObject({ target: 3, running: 2, full: 1 });
  expect(fs.statSync(w.path).mode & 0o777).toBe(0o600);
  expect(w.registrations).toHaveLength(6);
  for (const { user, before } of w.registrations) {
    expect(before).toContain(user.email);
    expect(before).not.toContain(user.id);
    expect(before).toContain('"original":2');
    expect(w.starts.find((s) => s.id === user.id).record).toContain(user.id);
    expect(w.deletes).toContainEqual([
      'node',
      'platform/dist/cli.js',
      'admin',
      'delete',
      user.email,
    ]);
    for (const name of ['work', 'home'])
      expect(w.probes).toContain('/volumes/dsh-team-' + name + '-' + user.id);
    expect(w.probes).toContain('/networks/dsh-team-net-' + user.id);
    for (const value of [w.secret, w.admin, ADMIN, user.cookie, user.session, ...w.files.values()])
      expect(read(w.path)).not.toContain(value);
  }
  expect(w.docs).toHaveLength(5);
  expect(w.authMessages).toBe(5);
  expect(w.docs[0].data).toMatchObject({
    type: 'auth',
    mode: 'edit',
    editorType: 0,
    documentFormatSave: 65,
    openCmd: { format: 'docx', outputformat: 8193 },
  });
  expect(w.packets.filter((x) => x === '3')).toHaveLength(5);
  expect(w.packets.filter((x) => x.startsWith('41'))).toHaveLength(5);
  expect(w.users).toEqual([]);
  expect((await w.cleanup()).complete).toBe(true);
  expect(w.deletes).toHaveLength(6);
});

it.each([{ cancel: true }, { loginStatus: 302 }, { loginStatus: 401 }, { role: 'employee' }])(
  'fails closed on %o',
  async (options) => {
    const w = Object.assign(world(), options);
    expect((await w.invoke()).complete).toBe(false);
    expect(w.registrations).toHaveLength(0);
    expect(w.changes).toHaveLength(0);
  },
);

it.each([
  { badFile: true },
  { failed: true },
  { other: true },
  { instance: 'error' },
  { timedOut: true },
  { resourceFailure: true },
])('never recommends an unverified level %o', async (options) => {
  const w = Object.assign(world(), options);
  const result = await w.invoke();
  expect(result).toMatchObject({ complete: false, recommendedLimit: null });
  expect(result.reason).toBeTruthy();
  if (!w.resourceFailure) expect(result.levels[0].completedTasks).toBe(0);
  expect(w.users).toEqual([]);
});
it.each([
  ['timeout after namespace connection', ['40{}']],
  ['rejected namespace', ['44{}']],
  ['license refused', ['40{}', message({ type: 'license', result: false }), '1']],
  ['unsolicited confirmation', ['40{}', auth, opened]],
  ['early license', [license, '1']],
])('does not authorize an editor on %s', async (_, handshake) => {
  const w = Object.assign(world(), { handshake });
  const result = await w.invoke();
  expect(result.levels[0].onlineDocuments).toBe(0);
  expect(w.authMessages).toBe(0);
  expect(result.complete).toBe(false);
});
it.each([
  ['timeout after authorization', []],
  ['no confirmation', [opened, '1']],
  [
    'authorization refused',
    [message({ type: 'auth', result: 0, indexUser: 1, participants: [editor] }), opened, '1'],
  ],
  [
    'missing Editor.bin',
    [auth, message({ type: 'documentOpen', data: { type: 'open', status: 'ok', data: {} } }), '1'],
  ],
  [
    'viewer',
    [
      message({ type: 'auth', indexUser: 1, result: 1, participants: [{ ...editor, view: true }] }),
      opened,
      '1',
    ],
  ],
  [
    'open failed',
    [auth, message({ type: 'documentOpen', data: { type: 'open', status: 'err' } }), '1'],
  ],
  ['lost before sample', [auth, opened, '41']],
  ['participant left', [auth, opened, message({ type: 'connectState', participants: [] })]],
])('excludes unconfirmed or disconnected editors: %s', async (_, frames) => {
  const w = Object.assign(world(), { frames });
  const result = await w.invoke();
  expect(result.levels[0]).toMatchObject({ completedTasks: 1, onlineDocuments: 0 });
  expect(result.complete).toBe(false);
  expect(w.users).toEqual([]);
});

it('preserves an unconfirmed account on registration response loss, continues with other IDs', async () => {
  const w = world();
  w.onRegister = (user) => {
    if (user === w.users[0]) throw Error(w.secret);
  };
  const result = await w.invoke(args(w.path, '2'));
  expect(result.complete).toBe(false);
  expect(result.cleanup.pending).toHaveLength(1);
  expect(w.users).toHaveLength(1);
  expect(w.disabled).toEqual([w.registrations[1].user.id]);
  expect((await w.cleanup()).complete).toBe(false);
  expect(w.disabled).toHaveLength(1);
});
it('never starts after a journal write failure or a registration failure', async () => {
  const w = world();
  w.onRegister = () => {
    fs.rmSync(w.path);
    fs.symlinkSync('absent', w.path);
  };
  expect((await w.invoke()).complete).toBe(false);
  expect(w.starts).toHaveLength(0);
  const other = Object.assign(world(), { reject: true });
  const rejected = await other.invoke();
  expect(rejected.complete).toBe(false);
  expect(rejected.cleanup.pending).toHaveLength(1);
  expect(other.starts).toHaveLength(0);
});

it.each([
  { role: 'admin' },
  { id: 'newaccount12' },
  { status: 'active' },
  { email: 'other@example.test' },
])('rechecks immediately before deletion after %o', async (change) => {
  const w = world();
  w.afterDisable = (user) => Object.assign(user, change);
  const result = await w.invoke();
  expect(result.cleanup.pending).toHaveLength(1);
  expect(w.deletes).toHaveLength(0);
  expect(result.complete).toBe(false);
});

it('requires a stopped instance and retries CLI failure and residual volume without repeating deletion', async () => {
  const w = Object.assign(world(), { notStopped: true });
  w.users.push({
    email: 'capacity-unrelated@example.invalid',
    id: 'outsider0001',
    role: 'employee',
    status: 'active',
  });
  expect((await w.invoke()).complete).toBe(false);
  expect(w.deletes).toHaveLength(0);
  w.notStopped = false;
  w.deleteFailed = true;
  expect((await w.cleanup()).complete).toBe(false);
  w.deleteFailed = false;
  w.leftover = true;
  expect((await w.cleanup()).complete).toBe(false);
  w.leftover = false;
  expect((await w.cleanup()).complete).toBe(true);
  expect(w.deletes).toHaveLength(2);
  expect(w.users.map((x) => x.id)).toEqual(['outsider0001']);
  expect(w.disabled).not.toContain('outsider0001');
});

it('rejects overwrites, links, unsafe mode, modified identity and cross-deployment recovery', async () => {
  const w = Object.assign(world(), { notStopped: true });
  await w.invoke();
  const saved = read(w.path);
  expect((await w.invoke()).complete).toBe(false);
  expect(read(w.path)).toBe(saved);
  for (const link of [fs.symlinkSync, fs.linkSync]) {
    link(w.path, w.path + '-link');
    expect((await w.invoke(['cleanup', w.path + '-link'])).complete).toBe(false);
    fs.rmSync(w.path + '-link');
  }
  fs.chmodSync(w.path, 0o644);
  expect((await w.cleanup()).complete).toBe(false);
  fs.chmodSync(w.path, 0o600);
  w.notStopped = false;
  fs.writeFileSync(w.path, saved.replace(w.users[0].id, 'outsider0001'));
  expect((await w.cleanup()).complete).toBe(false);
  fs.writeFileSync(w.path, saved);
  w.platform = random();
  expect((await w.cleanup()).complete).toBe(false);
  expect(w.deletes).toHaveLength(0);
});

it.each(['SIGINT', 'SIGTERM'])('waits out registration and cleanup on %s', async (reason) => {
  const w = world();
  const cancel = new AbortController();
  w.signal = cancel.signal;
  w.onRegister = async () => {
    if (w.registrations.length === 1) return;
    cancel.abort(reason);
    await setImmediate();
  };
  const result = await w.invoke(args(w.path, '1,2'));
  expect(result.complete).toBe(false);
  expect(result.levels[0].completedTasks).toBe(1);
  expect(w.deletes).toHaveLength(w.registrations.length);
  expect(w.calls.filter((path) => path.endsWith('/login'))).toHaveLength(2);
  expect(w.users).toEqual([]);
});

it('restores only the recorded ceiling once, preserving new settings and conflicting limits', async () => {
  for (const conflict of [false, true]) {
    const w = world();
    w.afterDisable = () => {
      w.runtime.cpuCores = 4;
      if (conflict) w.runtime.maxRunningInstances = 5;
    };
    const result = await w.invoke([...args(w.path), '--limit', '1']);
    expect(w.changes[0].record).toContain('"original":2');
    expect(w.changes[0].record).toContain('"requested":1');
    expect(w.runtime).toMatchObject({ cpuCores: 4, maxRunningInstances: conflict ? 5 : 2 });
    expect(result.complete).toBe(!conflict);
    if (!conflict) {
      w.runtime.maxRunningInstances = 1;
      expect((await w.cleanup()).complete).toBe(true);
      expect(w.runtime.maxRunningInstances).toBe(1);
    }
  }
});

it('does not count neighboring, non-overlapping real turn intervals as simultaneous', async () => {
  const w = Object.assign(world(), { sequential: true });
  const result = await w.invoke(args(w.path, '2'));
  expect(result.levels[0]).toMatchObject({ completedTasks: 2, peakTasks: 1 });
  expect(result.recommendedLimit).toBeNull();
});

it('finishes other users even when interrupted during cleanup', async () => {
  const w = world();
  const stop = new AbortController();
  w.signal = stop.signal;
  w.afterDisable = () => stop.abort();
  const result = await w.invoke(args(w.path, '2'));
  expect(result).toMatchObject({
    complete: false,
    reason: 'interrupted',
    cleanup: { pending: [] },
  });
  expect(w.deletes).toHaveLength(2);
  expect(w.users).toHaveLength(0);
});

it('recovers a signed snapshot taken between registration writes after abrupt process loss', async () => {
  const w = world();
  const simulated = await w.invoke();
  expect(simulated.complete).toBe(true);
  const { user, before } = w.registrations[0];
  // Restore exactly the first durable snapshot and the server side of an unacknowledged creation.
  fs.writeFileSync(w.path, before);
  w.users.push({ ...user, status: 'active' });
  const result = await w.cleanup();
  expect(result.complete).toBe(false);
  expect(w.deletes).toHaveLength(1);
  expect(w.disabled).toHaveLength(1);
  expect(w.users).toHaveLength(1);
});

it('does not mark a missing email as clean if the stored ID is present under another address', async () => {
  const w = Object.assign(world(), { notStopped: true });
  await w.invoke();
  w.users[0].email = 'replacement@example.test';
  const result = await w.cleanup();
  expect(result.complete).toBe(false);
  expect(w.deletes).toHaveLength(0);
});

it('uses only Node built-ins to materialize the image DOCX template as the employee', async () => {
  const w = world();
  expect((await w.invoke()).complete).toBe(true);
  const task = [...w.execs.values()].find((x) => x.Cmd.at(-1).endsWith('.docx'));
  expect(task.User).toBe('1001');
  expect(task.Cmd.slice(0, 2)).toEqual(['node', '-e']);
  expect(task.Cmd[3]).toBe('/usr/lib');
  const root = join(w.path, '..', 'lib');
  const dir = join(root, 'python3/dist-packages/docx/templates');
  fs.mkdirSync(dir, { recursive: true });
  const bytes = randomBytes(48);
  fs.writeFileSync(join(dir, 'default.docx'), bytes);
  const output = join(root, 'work.docx');
  const create = () => spawnSync(process.execPath, ['-e', task.Cmd[2], root, output]);
  expect(create().status).toBe(0);
  expect(fs.readFileSync(output)).toEqual(bytes);
  expect(create().status).not.toBe(0);
});

it('requires exact container absence after a terminal error and retries without blocking peers', async () => {
  const w = Object.assign(world(), { instance: 'error', containerCode: 200 });
  w.afterDisable = (user) => {
    if (user === w.users[0]) user.terminal = 'error';
  };
  const result = await w.invoke(args(w.path, '2'));
  expect(result.cleanup.pending).toHaveLength(1);
  expect(w.deletes).toHaveLength(1);
  w.containerCode = 500;
  expect((await w.cleanup()).complete).toBe(false);
  expect(w.deletes).toHaveLength(1);
  w.containerCode = 404;
  expect((await w.cleanup()).complete).toBe(true);
  expect(w.deletes).toHaveLength(2);
  expect(w.users).toEqual([]);
});

it('aborts during the second level configuration read before registering anyone else', async () => {
  const w = world();
  const cancel = new AbortController();
  w.signal = cancel.signal;
  let reads = 0;
  w.after = async (path) => {
    if (path.endsWith('/runtime-config') && ++reads === 4) {
      cancel.abort();
      await setImmediate();
    }
  };
  const result = await w.invoke([...args(w.path, '1,2'), '--limit', '1']);
  expect(result).toMatchObject({
    complete: false,
    reason: 'interrupted',
    recommendedLimit: 1,
    cleanup: { limitRestored: true },
  });
  expect(w.registrations).toHaveLength(1);
  expect(w.runtime.maxRunningInstances).toBe(2);
});

it.each([
  ['/_platform/api/login', '/_platform/api/admin/runtime-config'],
  ['/api/session/projections', '/api/session/page'],
  ['/api/session/page', '/sidebar/onlyoffice/config'],
  ['create-docx', '/sidebar/onlyoffice/config'],
  ['/sidebar/onlyoffice/config', '/sidebar/onlyoffice/ds/'],
])('does not dispatch follow-up work after interruption at %s', async (stage, next) => {
  const w = world();
  const cancel = new AbortController();
  w.signal = cancel.signal;
  w.after = (path) => {
    if (path === stage) cancel.abort();
  };
  expect((await w.invoke()).reason).toBe('interrupted');
  expect(w.calls.some((path) => path.startsWith(next))).toBe(false);
  expect(w.users).toEqual([]);
});

it.each([
  [2, '1,4', 2],
  [2, '3', 1],
  [100000000, '100000000', 100000000],
  [1000, '129', 1000],
  [Number.MAX_SAFE_INTEGER, '9007199254740991', Number.MAX_SAFE_INTEGER],
])(
  'rejects unmeasurable targets before changing anything under limit %d: %s',
  async (original, levels, requested) => {
    const w = Object.assign(world(), { resourceFailure: true }); // backstop before any allocation
    w.runtime.maxRunningInstances = original;
    const result = await w.invoke([...args(w.path, levels), '--limit', String(requested)]);
    expect(result.reason).toBe('level-too-large');
    expect(fs.existsSync(w.path)).toBe(false);
    expect(w.changes).toHaveLength(0);
    expect(w.registrations).toHaveLength(0);
  },
);

it('canonicalizes deployed authority and recovers a registered employee and lowered limit after restart', async () => {
  const w = Object.assign(world(), {
    origin: 'HTTPS://TeAm.Example.Test:443/\r\n',
    canonical: 'https://team.example.test',
  });
  const initial = { ...w.runtime, maxRunningInstances: 1 };
  expect((await w.invoke([...args(w.path), '--limit', '1'])).complete).toBe(true);
  expect(w.changes[0].data).toEqual(initial);
  fs.writeFileSync(w.path, w.starts[0].record);
  const { user } = w.registrations[0];
  w.users.push({ ...user, status: 'active' });
  w.runtime = { ...initial, cpuCores: 3, defaultPermissionTier: 'auto' };
  w.putFailed = true;
  w.probes = [];
  const failed = await w.cleanup();
  expect(failed.complete).toBe(false);
  expect(failed.cleanup.limitRestored).toBe(false);
  expect(w.disabled).toEqual([user.id, user.id]);
  expect(w.deletes).toHaveLength(2);
  expect(w.probes).toContain('/networks/dsh-team-net-' + user.id);
  for (const kind of ['home', 'work'])
    expect(w.probes).toContain('/volumes/dsh-team-' + kind + '-' + user.id);
  w.putFailed = false;
  expect((await w.cleanup()).complete).toBe(true);
  const changed = { cpuCores: 3, defaultPermissionTier: 'auto' };
  expect(w.runtime).toEqual({ ...initial, ...changed, maxRunningInstances: 2 });
  expect((await w.cleanup()).complete).toBe(true);
  expect(w.deletes).toHaveLength(2);
  expect(w.changes).toHaveLength(4);
});

it.each([4, 2])(
  'waits for all %d starts and times only actual running responses',
  async (target) => {
    const w = world();
    w.runtime.maxRunningInstances = target - 1;
    const peers = Promise.withResolvers();
    let time = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => time);
    w.start = async (user, full) => {
      if (w.starts.length === target) peers.resolve();
      await peers.promise;
      const failed = w.users.indexOf(user) === target - 2;
      return reply({ status: full ? 'full' : failed ? 'error' : 'starting' });
    };
    w.status = (user) => {
      if (w.users.indexOf(user) === 1 && !user.polled) {
        user.polled = true;
        return reply({ status: 'starting' });
      }
      time += 650;
      return reply({ status: 'running' });
    };
    const result = await w.invoke(args(w.path, String(target)));
    const n = target - 2;
    expect(result.levels[0]).toMatchObject({
      readyMs: n ? { min: 650, median: 975, max: 1300 } : null,
      full: 1,
      running: n,
      completedTasks: n,
      peakTasks: n,
      onlineDocuments: n,
    });
  },
);
