import { request as httpRequest } from 'node:http';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

const USER_ID = /^[a-z0-9]{12}$/;
const DOCKER_ID = /^[a-f0-9]{64}$/;
const API = '/_platform/api';
const RUNTIME = '/admin/runtime-config';
const JSON_TYPE = { 'content-type': 'application/json' };
class Refusal extends Error {}
function check(ok, reason = 'invalid-response') {
  if (!ok) throw new Refusal(reason);
}
const positive = (n) => Number.isSafeInteger(n) && n > 0;

async function readCredentials(input, output, signal) {
  check(input.isTTY && output.isTTY && !input.isRaw, 'interactive-terminal-required');
  const terminal = createInterface({
    input,
    output: new Writable({
      write(_data, _encoding, done) {
        done();
      },
    }),
    terminal: true,
    historySize: 0,
  });
  const stop = () => terminal.close();
  terminal.once('SIGINT', stop).once('error', stop);
  output.once('error', stop);
  signal.addEventListener('abort', stop, { once: true });
  const lines = terminal[Symbol.asyncIterator]();
  async function ask(label) {
    signal.throwIfAborted();
    output.write('Administrator ' + label + ': ');
    const { value: answer } = await lines.next();
    output.write('\n');
    check(answer?.length, 'missing-input');
    return answer;
  }
  try {
    return { email: (await ask('email')).trim().toLowerCase(), password: await ask('password') };
  } finally {
    signal.removeEventListener('abort', stop);
    output.off('error', stop);
    terminal.close();
  }
}

function exchange(options, body) {
  return new Promise((accept, reject) => {
    // Never delegate local sessions to a proxy-enabled global agent.
    const req = httpRequest({ ...options, agent: false }, (res) => {
      let size = 0;
      const chunks = [];
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) res.destroy(new Refusal('oversize-response'));
        else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        const { statusCode: status, headers } = res;
        accept({ status, headers, body: Buffer.concat(chunks).toString() });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function localDeployment(request, signal) {
  const docker = async (path, payload, status = 200, readSignal) => {
    const timeout = AbortSignal.timeout(120000);
    readSignal?.throwIfAborted();
    const response = await request(
      {
        socketPath: '/var/run/docker.sock',
        path: '/v1.44' + path,
        method: payload ? 'POST' : 'GET',
        headers: JSON_TYPE,
        signal: readSignal ? AbortSignal.any([readSignal, timeout]) : timeout,
      },
      JSON.stringify(payload),
    );
    readSignal?.throwIfAborted();
    check(response.status === status, 'docker-failed');
    if (status !== 404 && status !== 204)
      return path.endsWith('/start') ? response.body.trim() : JSON.parse(response.body);
  };
  const execute = async (container, Cmd, User, guard) => {
    guard?.throwIfAborted();
    const { Id } = await docker(
      '/containers/' + container + '/exec',
      { AttachStdout: true, AttachStderr: true, Tty: true, User, Cmd },
      201,
    );
    check(DOCKER_ID.test(Id));
    guard?.throwIfAborted();
    const output = await docker('/exec/' + Id + '/start', { Detach: false, Tty: true });
    const state = await docker('/exec/' + Id + '/json');
    check(
      state.ContainerID === container && state.Running === false && state.ExitCode === 0,
      'exec-failed',
    );
    return output;
  };
  const container = async (name, guard) => {
    const filters = encodeURIComponent(JSON.stringify({ name: ['^/' + name + '$'] }));
    const rows = await docker('/containers/json?filters=' + filters, undefined, 200, guard);
    const row = rows.find((r) => r.Names.includes('/' + name));
    check(row?.State === 'running' && DOCKER_ID.test(row.Id), 'container-missing');
    return row;
  };
  signal.throwIfAborted();
  const platform = await container('dsh-team-platform');
  check(
    platform.Labels['com.docker.compose.service'] === 'platform' &&
      platform.Labels['com.docker.compose.project'],
    'unexpected-platform',
  );
  const { PublicPort: port } = platform.Ports.find(
    (p) =>
      p.Type === 'tcp' && p.PublicPort === p.PrivatePort && ['127.0.0.1', '0.0.0.0'].includes(p.IP),
  );
  const cmd = ['node', '-p', 'process.env.PLATFORM_PUBLIC_URL'];
  const { host, origin } = new URL(await execute(platform.Id, cmd, undefined, signal));
  const call = async (path, method, body, extra, cancel) => {
    const timeout = AbortSignal.timeout(120000);
    const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
    const headers = { ...extra, host, origin };
    return request({ hostname: '127.0.0.1', port, path, method, headers, signal }, body);
  };
  async function employee(id, guard) {
    guard.throwIfAborted();
    const row = await container('dsh-team-u-' + id, guard);
    check(row.Labels['dsh-team.user'] === id, 'container-mismatch');
    return { container: row.Id, exec: (cmd) => execute(row.Id, cmd, '1001', guard) };
  }
  // Inspect the exact container used to verify the file. Never resolve a fresh kill target by name.
  async function inspect({ id, container: expected }, guard) {
    guard.throwIfAborted();
    check(DOCKER_ID.test(expected) && expected !== platform.Id, 'container-mismatch');
    const info = await docker('/containers/' + expected + '/json', undefined, 200, guard);
    check(
      info.Id === expected &&
        info.Name === '/dsh-team-u-' + id &&
        info.Config.Labels['dsh-team.user'] === id,
      'container-mismatch',
    );
    return info.State;
  }
  const confirmPlatform = async (guard) =>
    check((await container('dsh-team-platform', guard)).Id === platform.Id, 'deployment-changed');
  const kill = (id) => docker('/containers/' + id + '/kill?signal=KILL', {}, 204);
  const remove = async (email) => {
    check(
      (await execute(platform.Id, ['node', 'platform/dist/cli.js', 'admin', 'delete', email])) ===
        'Account deleted',
      'delete-failed',
    );
  };
  const noContainer = (id, guard) =>
    docker('/containers/dsh-team-u-' + id + '/json', undefined, 404, guard);
  const absent = async (id) => {
    await noContainer(id);
    for (const path of [
      '/volumes/dsh-team-home-' + id,
      '/volumes/dsh-team-work-' + id,
      '/networks/dsh-team-net-' + id,
    ])
      await docker(path, undefined, 404);
  };
  return {
    deployment: platform.Id,
    call,
    remove,
    absent,
    employee,
    noContainer,
    inspect,
    confirmPlatform,
    kill,
  };
}

async function login(call, credentials, role, id, signal) {
  signal?.throwIfAborted();
  const response = await call(API + '/login', 'POST', JSON.stringify(credentials), JSON_TYPE);
  check(response.status === 200, 'login-rejected');
  const account = JSON.parse(response.body);
  check(
    account.role === role &&
      account.email === credentials.email &&
      USER_ID.test(account.id) &&
      (!id || account.id === id),
    'identity-mismatch',
  );
  const cookie = response.headers['set-cookie'][0].split(';')[0];
  check(/^platform_session=[a-f0-9]{64}$/.test(cookie));
  // A session can outlive the attempt that registered it. Bind read-only probes to
  // the current operation. Never abandon a submitted mutation on cancellation.
  async function json(path, body, method = body ? 'POST' : 'GET', expected = 200, readSignal) {
    (readSignal ?? signal)?.throwIfAborted();
    const res = await call(
      path,
      method,
      JSON.stringify(body),
      body ? { cookie, ...JSON_TYPE } : { cookie },
      readSignal,
    );
    readSignal?.throwIfAborted();
    if (res.status !== expected)
      throw Object.assign(new Refusal('platform-request-failed'), { httpStatus: res.status });
    if (expected !== 204) return JSON.parse(res.body);
  }
  async function poll(path, body, signal) {
    const res = await call(
      path,
      body ? 'POST' : 'GET',
      body,
      { cookie, 'content-type': 'text/plain;charset=UTF-8' },
      signal,
    );
    check(res.status === 200, 'collaboration-transport');
    return res.body;
  }
  return { json, poll, api: (path, ...args) => json(API + path, ...args) };
}

function connectPacket({ document, editorConfig, token }) {
  const { key: id, url, title, permissions, fileType: format } = document;
  const { user, callbackUrl: documentCallbackUrl, mode } = editorConfig;
  check(
    /^[a-zA-Z0-9._=-]{1,128}$/.test(id) &&
      typeof token === 'string' &&
      token.length > 0 &&
      permissions.edit === true &&
      mode === 'edit' &&
      format === 'docx',
  );
  const openCmd = {
    c: 'open',
    id,
    userid: user.id,
    format,
    url,
    title,
    nobase64: true,
    outputformat: 8193,
  };
  const data = {
    type: 'auth',
    docid: id,
    documentCallbackUrl,
    user: { id: user.id, username: user.name },
    editorType: 0,
    documentFormatSave: 65,
    // A resumed editor can authenticate without opening the initial document.
    sessionId: null,
    sessionTimeConnect: null,
    sessionTimeIdle: 0,
    lastOtherSaveTime: -1,
    isCloseCoAuthoring: false,
    block: [],
    mode,
    permissions,
    token,
    jwtOpen: token,
    openCmd,
  };
  return { token, data };
}

function socketEvent(state, packet, auth, send) {
  check(!/^(1|41|44)/.test(packet), 'disconnected');
  if (packet.startsWith('40')) state.connected = true;
  if (!packet.startsWith('42')) return;
  const [event, msg] = JSON.parse(packet.slice(2));
  if (event !== 'message') return;
  check(!['error', 'disconnectReason', 'drop'].includes(msg.type));
  // Document Server 9.4.0 issues the license after Socket.IO CONNECT. CONNECT
  // alone does not authorize the document. Send the signed auth event exactly once.
  if (msg.type === 'license') {
    check(state.connected && msg.result !== false, 'license-rejected');
    if (state.sent) return;
    state.sent = true;
    return send('42' + JSON.stringify(['message', auth.data]));
  }
  participant(state, msg);
}

function participant(state, msg) {
  if (msg.type === 'auth') {
    check(state.sent && msg.result === 1 && positive(msg.indexUser));
    state.id = state.user + msg.indexUser;
  }
  if (state.id && ['auth', 'connectState'].includes(msg.type)) {
    check(
      msg.participants.some(
        (p) => p.id === state.id && p.idOriginal === state.user && p.view === false,
      ),
      'editor-absent',
    );
  }
  if (msg.type === 'documentOpen') {
    const { type, status, data } = msg.data;
    check(state.sent && type === 'open' && status === 'ok' && data?.['Editor.bin'], 'open-failed');
    state.open = true;
  }
}

// Socket.IO over Engine.IO polling via the employee's same-origin ONLYOFFICE proxy.
// Readiness is revocable. Keep consuming heartbeats and disconnects until the shared sample.
async function openCollaboration(config, poll, signal = AbortSignal.timeout(120000)) {
  signal.throwIfAborted();
  const auth = connectPacket(config);
  const base = '/sidebar/onlyoffice/ds/doc/' + config.document.key + '/c/?EIO=4&transport=polling';
  const hello = await poll(base, undefined, signal);
  check(hello.startsWith('0'));
  const { sid, pingInterval, pingTimeout } = JSON.parse(hello.slice(1));
  check(sid && positive(pingInterval) && positive(pingTimeout));
  const path = base + '&sid=' + encodeURIComponent(sid);
  const state = { user: config.editorConfig.user.id };
  const stop = new AbortController();
  let closing = false;
  const ready = Promise.withResolvers();
  const send = async (body) => check((await poll(path, body)) === 'ok');
  const loop = async () => {
    signal.throwIfAborted();
    await send('40' + JSON.stringify(auth));
    while (!closing) {
      signal.throwIfAborted();
      const deadline = AbortSignal.timeout(pingInterval + pingTimeout);
      const read = AbortSignal.any([signal, stop.signal, deadline]);
      const payload = await poll(path, undefined, read);
      if (closing) return;
      for (const packet of payload.split('\x1e')) {
        signal.throwIfAborted();
        if (packet === '2') await send('3');
        else await socketEvent(state, packet, auth, send);
      }
      if (state.id && state.open) ready.resolve();
    }
  };
  const finished = loop().catch(() => {
    stop.abort();
    ready.resolve();
  });
  await ready.promise;
  return {
    online: () => !stop.signal.aborted,
    async close() {
      closing = true;
      try {
        // Aborting the outstanding GET first can make Engine.IO discard the SID.
        await send('41\x1e1');
      } finally {
        stop.abort();
        await finished;
      }
    },
  };
}

async function lookup(api, { id, email }, signal) {
  check(id, 'unconfirmed-registration');
  const { items, total } = await api(
    '/admin/users?pageSize=100&search=' + encodeURIComponent(email),
    undefined,
    'GET',
    200,
    signal,
  );
  check(items.length === total);
  const account = items.find((x) => x.email === email);
  if (account) check(id && account.id === id && account.role === 'employee', 'ownership-uncertain');
  return account;
}

async function active(ctx, user, signal) {
  signal.throwIfAborted();
  check(
    ctx.data.users.some(
      (entry) => !entry.removed && entry.id === user.id && entry.email === user.email,
    ),
    'missing-registration',
  );
  check((await lookup(ctx.api, user, signal))?.status === 'active', 'inactive-employee');
}

async function live(ctx, employee, signal) {
  const state = await ctx.inspect(employee, signal);
  check(
    state.Running === true &&
      state.Status === 'running' &&
      state.Paused === false &&
      state.Restarting === false,
    'not-running',
  );
}

const instanceStatus = (status) =>
  ['running', 'stopped', 'error', 'starting', 'full', 'unconfigured'].includes(status);

// The employee wait page rejects extra fields and inconsistent reasons.
function checkResponse(body) {
  check(
    body &&
      Object.keys(body).length === 2 &&
      instanceStatus(body.status) &&
      body.reason === (body.status === 'running' ? null : body.status),
    'invalid-instance-response',
  );
}

// No authentication, redirects, path resolution or code evaluation. Accept only the
// supported Vite entry and the deployed wait page's known message table.
async function waitMessage(call, status, signal) {
  const get = async (path, type) => {
    signal.throwIfAborted();
    const response = await call(path, 'GET', undefined, {}, signal);
    const mime = response.headers['content-type']?.split(';')[0].trim().toLowerCase();
    check(response.status === 200 && type.includes(mime), 'invalid-wait-asset');
    return response.body;
  };
  const html = await get('/_platform/wait', ['text/html']);
  const scripts = html.match(/<script\b[^>]*>/gi);
  check(
    scripts?.length === 1 && !html.includes('<!--') && !/<base\b/i.test(html),
    'invalid-wait-page',
  );
  const path =
    /^<script type="module" crossorigin src="(\/_platform\/assets\/index-[\w-]+\.js)">$/.exec(
      scripts[0],
    )?.[1];
  check(path, 'invalid-wait-page');
  const js = await get(path, ['text/javascript', 'application/javascript']);
  const table =
    /\{starting:`启动中`,full:`(当前使用人数已满，请稍后再试)`,unconfigured:`(管理员尚未完成模型配置)`,error:`(启动失败，请重试。)`,stopped:`(实例已停止，请点击重试。)`\}/g;
  const matches = Array.from(js.matchAll(table));
  check(
    matches.length === 1 && js.includes('/_platform/api/instance/start'),
    'invalid-wait-message',
  );
  const [, full, unconfigured, error, stopped] = matches[0];
  const message = { full, unconfigured, error, stopped }[status];
  check(message, 'invalid-wait-message');
  return message;
}

// The maintenance window is exclusive. A running or pending instance outside the
// verified cohort invalidates the experiment before another registration or PUT.
function isolated(items, people) {
  const inUse = items.filter((x) => !['stopped', 'not-created'].includes(x.status));
  check(
    inUse.length === people.length &&
      people.every((p) =>
        inUse.some((x) => x.userId === p.id && x.email === p.email && x.status === 'running'),
      ),
    'deployment-not-isolated',
  );
}

async function admissionPolicy(ctx, people, expected, signal, watch) {
  signal.throwIfAborted();
  const { items } = await ctx.api('/admin/instances', undefined, 'GET', 200, signal);
  isolated(items, people);
  await watch.drain();
  const current = await ctx.api(RUNTIME, undefined, 'GET', 200, signal);
  check(current.maxRunningInstances === expected, 'limit-changed');
  await ctx.confirmPlatform(signal);
  ctx.verify();
  signal.throwIfAborted();
  return current;
}

// Limit Docker inspections and employee gateway reads even at the largest target.
// A refusal in a background round cancels new admissions immediately. A final
// round instead collects a separate result for every incumbent.
async function checkIncumbents(people, signal, serve, onFailure) {
  const results = people.map(() => null);
  let next = 0;
  async function worker() {
    while (next < people.length && !signal.aborted) {
      const i = next++;
      try {
        results[i] = await serve(people[i], signal);
      } catch {
        results[i] = false;
        onFailure?.(i);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, people.length) }, worker));
  signal.throwIfAborted();
  return results;
}

function maintainAdmission(ctx, people, report, serve) {
  const failure = new AbortController();
  const signal = AbortSignal.any([ctx.signal, failure.signal]);
  const record = { rounds: 0, failedIndex: null };
  report.keepalive = record;
  let stopped = false;
  let timer;
  let pending = Promise.resolve();
  function fail(index = null) {
    if (signal.aborted) return;
    record.failedIndex = index;
    failure.abort(new Refusal('keepalive-failed'));
  }
  // The minimum idle interval is 60s. Even the last worker in a round
  // must finish within 15s + 20s + 15s of its previous observation.
  function schedule() {
    if (!stopped && !signal.aborted)
      timer = setTimeout(() => {
        pending = round().finally(schedule);
      }, 20000);
  }
  async function round() {
    if (!people.length || signal.aborted) return;
    const cohort = people.slice();
    const guard = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
    record.rounds++;
    try {
      await ctx.confirmPlatform(guard);
      await checkIncumbents(cohort, guard, serve, fail);
    } catch {
      fail();
    }
  }
  async function drain() {
    await pending;
    signal.throwIfAborted();
  }
  schedule();
  return {
    signal,
    drain,
    stop() {
      stopped = true;
      clearTimeout(timer);
      return drain();
    },
  };
}

// Every ready employee issues a real model request and holds an editor at once.
const MAX_LEVEL = 128;
function reachable(levels, limit) {
  if (!levels) return [];
  const last = levels.find((n) => n > limit) ?? levels.at(-1);
  check(last <= MAX_LEVEL && last - limit <= 1, 'level-too-large');
  return levels.filter((n) => n <= last);
}

function admissionOptions(argv, file) {
  const [, admission, record, , flag, value] = argv;
  check(record === '--record', 'usage');
  if (admission === 'shared') {
    check(argv.length === 4, 'usage');
    return { file, admission, limit: 2 };
  }
  check(admission === 'target' && argv.length === 6 && flag === '--limit', 'usage');
  const limit = Number(value);
  check(
    positive(limit) && String(limit) === value && limit >= 2 && limit < MAX_LEVEL,
    'invalid-limit',
  );
  return { file, admission, limit };
}

function parseCapacity(argv) {
  const cleanup = argv[0] === 'cleanup';
  const [first, values, flag, path, optional, limit] = argv;
  const file = cleanup ? values : path;
  check(file?.trim() && !/^-|[\p{Cc}]|(?:^|\/)\.{0,2}$/u.test(file), 'invalid-path');
  if (cleanup) {
    check(argv.length === 2, 'usage');
    return { cleanup, file };
  }
  if (first === '--admission') return admissionOptions(argv, file);
  check(first === '--levels' && flag === '--record', 'usage');
  const levels = values.split(',').map(Number);
  check(
    levels.join(',') === values && levels.every((n, i) => positive(n) && n > (levels[i - 1] ?? 0)),
    'invalid-levels',
  );
  if (optional === '--crash') {
    check(argv.length === 5 && values === '3', 'invalid-crash');
    return { file, levels, crash: true };
  }
  if (argv.length === 6) {
    check(
      optional === '--limit' && positive(Number(limit)) && String(Number(limit)) === limit,
      'invalid-limit',
    );
  } else check(argv.length === 4, 'usage');
  return { file, levels, limit: limit ? Number(limit) : null };
}

function validateLimits(original, requested, mode) {
  check(positive(original) && positive(requested), 'invalid-limit');
  if (mode === 'target') check(requested > original && requested < MAX_LEVEL, 'invalid-limit');
  else {
    check(requested <= original, 'invalid-limit');
    if (mode !== undefined) check(mode === 'shared' && requested === 2, 'invalid-limit');
  }
}

export {
  API,
  JSON_TYPE,
  RUNTIME,
  Refusal,
  USER_ID,
  active,
  admissionPolicy,
  check,
  checkIncumbents,
  checkResponse,
  exchange,
  instanceStatus,
  isolated,
  live,
  localDeployment,
  login,
  lookup,
  maintainAdmission,
  openCollaboration,
  parseCapacity,
  positive,
  reachable,
  readCredentials,
  validateLimits,
  waitMessage,
};
