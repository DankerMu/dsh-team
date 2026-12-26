import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, vi } from 'vitest';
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
    w.history?.(user, events);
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
    const items = w.users.map(({ id: userId, email, status, started, terminal, indexStatus }) => {
      const stopped = status === 'disabled' && !w.notStopped;
      const current = indexStatus ?? (started ? 'running' : 'not-created');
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
      container: random(),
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
        Id: user.container,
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
    input.isRaw = false;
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
        const handled = await w.intercept?.(options, body);
        if (handled) return handled;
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

const shared = (file) => ['--admission', 'shared', '--record', file];
const target = (file, n) => ['--admission', 'target', '--record', file, '--limit', String(n)];
const asset = '/_platform/assets/index-B48PCw9F.js';
function waitMarkup(scenario = 'default') {
  switch (scenario) {
    case 'default':
      return '<!doctype html><html><head><script type="module" crossorigin src="/_platform/assets/index-B48PCw9F.js"></script></head><body><div id="root"></div></body></html>';
    case 'missing':
      return '<html></html>';
    case 'ambiguous':
      return '<html><head><script type="module" crossorigin src="/_platform/assets/index-B48PCw9F.js"></script><script type="module" crossorigin src="/_platform/assets/index-B48PCw9F.js"></script></head></html>';
    case 'outside':
      return '<html><head><script type="module" crossorigin src="https://other.invalid/asset.js"></script></head></html>';
    case 'traversal':
      return '<html><head><script type="module" crossorigin src="/_platform/assets/../index-A.js"></script></head></html>';
    default:
      throw new Error('Unknown wait page scenario');
  }
}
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

function sessions(w, method, headers, body, signal) {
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
    w.gateway?.(user, signal) ??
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
    if (path === '/api/session/list') return sessions(w, method, headers, body, options.signal);
    if ([asset, '/_platform/wait'].includes(path)) {
      w.static.push([method, path, headers.cookie, options.hostname]);
      if (path === asset)
        return reply(w.bundle ?? bundle, 200, { 'content-type': 'text/javascript; charset=utf-8' });
      return reply(waitMarkup(w.waitScenario), 200, { 'content-type': 'text/html; charset=utf-8' });
    }
  };
  return w;
}

export {
  admission,
  asset,
  bundle,
  runtime,
  shared,
  state,
  target,
  ADMIN,
  args,
  auth,
  editor,
  license,
  message,
  opened,
  random,
  read,
  reply,
  world,
};
