// Also shipped unchanged in the offline package. Use the platform image's Node runtime.
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { request as httpRequest } from 'node:http';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';

const USER_ID = /^[a-z0-9]{12}$/;
const DOCKER_ID = /^[a-f0-9]{64}$/;
const RUNTIME = '/admin/runtime-config';
const WORK = '/data/work';
const API = '/_platform/api';
const JSON_TYPE = { 'content-type': 'application/json' };
class Refusal extends Error {}
function check(ok, reason = 'invalid-response') {
  if (!ok) throw new Refusal(reason);
}
const positive = (n) => Number.isSafeInteger(n) && n > 0;
// Every ready employee issues a real model request and holds an editor at once.
const MAX_LEVEL = 128;
function reachable(levels, limit) {
  if (!levels) return [];
  const last = levels.find((n) => n > limit) ?? levels.at(-1);
  check(last <= MAX_LEVEL && last - limit <= 1, 'level-too-large');
  return levels.filter((n) => n <= last);
}

export function parseCapacity(argv) {
  const cleanup = argv[0] === 'cleanup';
  const [first, values, flag, path, optional, limit] = argv;
  const file = cleanup ? values : path;
  check(file?.trim() && !/^-|[\p{Cc}]|(?:^|\/)\.{0,2}$/u.test(file), 'invalid-path');
  if (cleanup) {
    check(argv.length === 2, 'usage');
    return { cleanup, file };
  }
  check(first === '--levels' && flag === '--record', 'usage');
  const levels = values.split(',').map(Number);
  check(
    levels.join(',') === values && levels.every((n, i) => positive(n) && n > (levels[i - 1] ?? 0)),
    'invalid-levels',
  );
  if (argv.length === 6) {
    check(
      optional === '--limit' && positive(Number(limit)) && String(Number(limit)) === limit,
      'invalid-limit',
    );
  } else check(argv.length === 4, 'usage');
  return { file, levels, limit: limit ? Number(limit) : null };
}

export async function readCredentials(input, output, signal) {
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

// Synchronous commits serialize concurrent registration replies. Rename only fully synced
// snapshots. The private directory, including its independent signing key, stays with its owner.
function durable(path, content) {
  const fd = fs.openSync(path, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function privateFile(path) {
  const stat = fs.lstatSync(path);
  check(
    stat.isFile() &&
      stat.nlink === 1 &&
      stat.uid === process.getuid() &&
      (stat.mode & 0o777) === 0o600,
    'unsafe-record',
  );
  return stat.ino;
}
function journal({ file, cleanup }, deployment, original, requested) {
  const path = resolve(file);
  const dir = dirname(path);
  const stat = fs.lstatSync(dir);
  check(
    stat.isDirectory() &&
      dir === fs.realpathSync(dir) &&
      stat.uid === process.getuid() &&
      !(stat.mode & 0o077),
    'private-directory-required',
  );
  const keyPath = join(dir, '.capacity-owner');
  check(path !== keyPath, 'invalid-path');
  if (!cleanup && !fs.existsSync(keyPath)) durable(keyPath, randomBytes(32));
  privateFile(keyPath);
  const key = fs.readFileSync(keyPath);
  check(key.length === 32, 'invalid-owner');
  const signature = (data) => createHmac('sha256', key).update(JSON.stringify(data)).digest('hex');
  let data = { deployment, original, requested, restored: original === requested, users: [] };
  let inode;
  const save = () => {
    const content = JSON.stringify({ data, signature: signature(data) });
    if (inode === undefined) durable(path, content);
    else {
      check(inode === privateFile(path), 'record-changed');
      const next = join(dir, '.capacity-' + randomUUID());
      durable(next, content);
      fs.renameSync(next, path);
    }
    inode = privateFile(path);
    const fd = fs.openSync(dir, 'r');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  };
  if (cleanup) {
    inode = privateFile(path);
    const saved = JSON.parse(fs.readFileSync(path, 'utf8'));
    check(
      saved.signature === signature(saved.data) && saved.data.deployment === deployment,
      'record-mismatch',
    );
    data = saved.data;
    check(
      positive(data.original) && positive(data.requested) && data.requested <= data.original,
      'invalid-limits',
    );
    for (const user of data.users) {
      check(
        /^capacity-[a-f0-9]{40}@example\.invalid$/.test(user.email) &&
          (user.id === null || USER_ID.test(user.id)),
        'invalid-account',
      );
    }
  } else save();
  return { data, save };
}

export function exchange(options, body) {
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
  const docker = async (path, payload, status = 200) => {
    const response = await request(
      {
        socketPath: '/var/run/docker.sock',
        path: '/v1.44' + path,
        method: payload ? 'POST' : 'GET',
        headers: JSON_TYPE,
        signal: AbortSignal.timeout(120000),
      },
      JSON.stringify(payload),
    );
    check(response.status === status, 'docker-failed');
    if (status !== 404)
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
  const container = async (name) => {
    const filters = encodeURIComponent(JSON.stringify({ name: ['^/' + name + '$'] }));
    const rows = await docker('/containers/json?filters=' + filters);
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
    const row = await container('dsh-team-u-' + id);
    check(row.Labels['dsh-team.user'] === id, 'container-mismatch');
    return (cmd) => execute(row.Id, cmd, '1001', guard);
  }
  const remove = async (email) => {
    check(
      (await execute(platform.Id, ['node', 'platform/dist/cli.js', 'admin', 'delete', email])) ===
        'Account deleted',
      'delete-failed',
    );
  };
  const noContainer = (id) => docker('/containers/dsh-team-u-' + id + '/json', undefined, 404);
  const absent = async (id) => {
    await noContainer(id);
    for (const path of [
      '/volumes/dsh-team-home-' + id,
      '/volumes/dsh-team-work-' + id,
      '/networks/dsh-team-net-' + id,
    ])
      await docker(path, undefined, 404);
  };
  return { deployment: platform.Id, call, remove, absent, employee, noContainer };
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
  async function json(path, body, method = body ? 'POST' : 'GET', expected = 200) {
    signal?.throwIfAborted();
    const res = await call(
      path,
      method,
      JSON.stringify(body),
      body ? { cookie, ...JSON_TYPE } : { cookie },
    );
    check(res.status === expected, 'platform-request-failed');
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
export async function openCollaboration(config, poll, signal = AbortSignal.timeout(120000)) {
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

async function register(ctx, signal) {
  signal.throwIfAborted();
  const user = {
    email: 'capacity-' + randomBytes(20).toString('hex') + '@example.invalid',
    id: null,
  };
  ctx.data.users.push(user);
  ctx.save();
  const credentials = { email: user.email, password: randomBytes(24).toString('hex') };
  const res = await ctx.call(API + '/register', 'POST', JSON.stringify(credentials), JSON_TYPE);
  check(res.status === 201, 'registration-failed');
  const account = JSON.parse(res.body);
  check(USER_ID.test(account.id) && account.email === user.email && account.role === 'employee');
  user.id = account.id;
  ctx.save();
  return { ...(await login(ctx.call, credentials, 'employee', user.id, signal)), id: user.id };
}

async function start(employee, signal) {
  const begin = performance.now();
  let result = await employee.api('/instance/start', {});
  while (result.status === 'starting') {
    await delay(500, undefined, { signal });
    result = await employee.api('/instance');
  }
  if (result.status === 'running') employee.ms = Math.round(performance.now() - begin);
  else check(result.status === 'full', 'start-failed');
  return employee;
}

async function history(rpc, sessionId, requestId, signal) {
  for (;;) {
    signal.throwIfAborted();
    const { asOfSeq: throughSeq } = await rpc('session/projections', { sessionId });
    const { records, hasMore } = await rpc('session/page', {
      address: { kind: 'session', sessionId },
      throughSeq,
      maxMessages: 100,
    });
    check(hasMore === false);
    const events = records.map((r) => r.event);
    const end = events.find((e) => e.type === 'turn/end');
    if (end) {
      const start = events.find((e) => e.type === 'turn/start');
      const user = events.find((e) => e.type === 'user/message');
      check(start.seq < user.seq && user.seq < end.seq && user.data.source.rpcId === requestId);
      check(start.data.turn === end.data.turn && positive(start.time) && end.time > start.time);
      return { start: start.time, end: end.time, completed: end.data.reason.kind === 'completed' };
    }
    await delay(500, undefined, { signal });
  }
}

async function task(ctx, employee, signal) {
  const { json, id } = employee;
  const rpc = async (method, request) => {
    const envelope = {
      type: 'client-request',
      rpcId: randomUUID(),
      method,
      payload: { args: { request } },
    };
    const { type, result } = await json('/api/' + method, envelope);
    check(type === 'server-response' && result.ok === true, 'rpc-failed');
    return result.value;
  };
  const { sessionId } = await rpc('session/create', { cwd: WORK, agentPreset: 'standard' });
  check(typeof sessionId === 'string' && sessionId);
  const requestId = randomUUID();
  const file = WORK + '/' + randomUUID() + '.txt';
  const bytes = randomUUID();
  const text =
    'Use the write tool exactly once with file_path "' +
    file +
    '" and content "' +
    bytes +
    '" (no newline). Do not use bash, run_code, or other tools. After the tool result, reply briefly.';
  signal.throwIfAborted();
  const sent = await rpc('session/prompt', {
    sessionId,
    requestId,
    content: [{ type: 'text', text }],
    mode: 'queue',
  });
  check(sent.accepted === true);
  employee.turn = await history(rpc, sessionId, requestId, signal);
  check(employee.turn.completed, 'turn-failed');
  const exec = await ctx.employee(id, signal);
  const actual = await exec(['sha256sum', file]);
  check(actual.split(' ')[0] === createHash('sha256').update(bytes).digest('hex'), 'wrong-bytes');
  employee.done = true;
  const path = WORK + '/' + randomUUID() + '.docx';
  // Use the blank Office template already shipped by the user image's python3-docx package.
  const copyTemplate = `
    const fs = require('node:fs');
    const [source] = fs.globSync(process.argv[1] + '/python*/dist-packages/docx/templates/default.docx');
    fs.copyFileSync(source, process.argv[2], fs.constants.COPYFILE_EXCL);
  `;
  await exec(['node', '-e', copyTemplate, '/usr/lib', path]);
  const params = new URLSearchParams({ sessionId, cwd: WORK, path, mode: 'edit' });
  const { ok, signed, config } = await json('/sidebar/onlyoffice/config?' + params);
  check(ok && signed && config.documentType === 'word');
  employee.doc = await openCollaboration(config, employee.poll, signal);
}

export function timing(values) {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const i = (values.length - 1) / 2;
  const median = (sorted[Math.floor(i)] + sorted[Math.ceil(i)]) / 2;
  return { min: sorted[0], median, max: sorted.at(-1) };
}

function linuxCounters(container, read) {
  const dir = container ? '/host/proc' : '/proc';
  const cpu = read(join(dir, 'stat'), 'utf8').split('\n')[0].split(/\s+/).slice(1, 9).map(Number);
  const total = cpu.reduce((sum, n) => sum + n, 0);
  const idle = cpu[3] + cpu[4];
  const info = read(join(dir, 'meminfo'), 'utf8');
  const memoryBytes = Number(/^MemTotal:\s+(\d+) kB/m.exec(info)[1]) * 1024;
  const memoryUsedBytes = memoryBytes - Number(/^MemAvailable:\s+(\d+) kB/m.exec(info)[1]) * 1024;
  return { total, idle, memoryBytes, memoryUsedBytes };
}

function darwinCounters(host) {
  const cores = host.cpus();
  check(cores.length, 'missing-cpu-counters');
  let total = 0;
  let idle = 0;
  for (const { times } of cores) {
    total += times.user + times.nice + times.sys + times.idle + times.irq;
    idle += times.idle;
  }
  const memoryBytes = host.totalmem();
  return { total, idle, memoryBytes, memoryUsedBytes: memoryBytes - host.freemem() };
}

export function sampleHost(
  file,
  {
    platform = process.platform,
    container = fs.existsSync('/.dockerenv'),
    read = fs.readFileSync,
    host = os,
  } = {},
) {
  check(platform === 'darwin' || platform === 'linux', 'unsupported-host');
  const counters = platform === 'darwin' ? darwinCounters(host) : linuxCounters(container, read);
  const { blocks, bfree, bsize } = fs.statfsSync(file);
  const diskBytes = blocks * bsize;
  return {
    ...counters,
    diskBytes,
    diskUsedBytes: diskBytes - bfree * bsize,
  };
}

function resources(before, { idle, total, ...bytes }) {
  const percent = 100 * (1 - (idle - before.idle) / (total - before.total));
  check(
    total > before.total &&
      percent >= 0 &&
      percent <= 100 &&
      positive(bytes.memoryBytes) &&
      bytes.memoryUsedBytes <= bytes.memoryBytes &&
      positive(bytes.diskBytes) &&
      bytes.diskUsedBytes <= bytes.diskBytes &&
      Object.values(bytes).every((n) => Number.isSafeInteger(n) && n >= 0),
    'invalid-host-sample',
  );
  return { ...bytes, cpuPercent: Math.round(percent * 100) / 100 };
}

async function cleanupUser({ api, remove, absent, noContainer }, { id, email }) {
  check(id, 'unconfirmed-registration');
  async function lookup() {
    const { items, total } = await api(
      '/admin/users?pageSize=100&search=' + encodeURIComponent(email),
    );
    check(items.length === total);
    const account = items.find((x) => x.email === email);
    if (account)
      check(id && account.id === id && account.role === 'employee', 'ownership-uncertain');
    return account;
  }
  const current = await lookup();
  if (current) {
    check(['active', 'disabled'].includes(current.status));
    await api('/admin/users/' + id + '/status', { status: 'disabled' }, 'PUT', 204);
    const { items } = await api('/admin/instances');
    const row = items.find((x) => x.userId === id && x.email === email);
    if (row?.status === 'error') await noContainer(id);
    else check(['stopped', 'not-created'].includes(row?.status), 'not-stopped');
    // The deployed deletion command takes an email. Re-read the exact disabled identity last.
    check((await lookup())?.status === 'disabled', 'ownership-uncertain');
    await remove(email);
    check(!(await lookup()), 'account-remains');
  }
  const { items } = await api('/admin/instances');
  check(!items.some((x) => x.userId === id || x.email === email), 'account-remains');
  await absent(id);
}

async function setLimit(api, settings, maxRunningInstances) {
  const saved = await api(RUNTIME, { ...settings, maxRunningInstances }, 'PUT');
  check(saved.maxRunningInstances === maxRunningInstances);
}
async function restore({ api, data, save }) {
  if (data.restored) return;
  const current = await api(RUNTIME);
  if (current.maxRunningInstances !== data.original) {
    check(current.maxRunningInstances === data.requested, 'limit-changed');
    await setLimit(api, current, data.original);
  }
  data.restored = true;
  save();
}

const failure = (e) => (e instanceof Refusal ? e.message : 'operation-failed');
async function cleanup(ctx, result) {
  for (const user of ctx.data.users) {
    if (user.removed) continue;
    try {
      await cleanupUser(ctx, user);
      user.removed = true;
      ctx.save();
    } catch (error) {
      result.cleanup.pending.push({ index: ctx.data.users.indexOf(user), reason: failure(error) });
    }
  }
}

async function batch(items, fn, row) {
  const settled = await Promise.allSettled(items.map(fn));
  const values = [];
  for (const item of settled) {
    if (item.status === 'fulfilled') values.push(item.value);
    else row.error ??= failure(item.reason);
  }
  return values;
}

async function measure(ctx, target, row) {
  const { maxRunningInstances, cpuCores, memoryMiB } = await ctx.api(RUNTIME);
  ctx.signal.throwIfAborted();
  check(maxRunningInstances === ctx.data.requested && positive(memoryMiB) && cpuCores > 0);
  row.limits = { maxRunningInstances, cpuCores, memoryMiB };
  const before = ctx.sample();
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(300000)]);
  const people = await batch(Array.from({ length: target }), () => register(ctx, signal), row);
  signal.throwIfAborted();
  const started = await batch(people, (e) => start(e, signal), row);
  const ready = started.filter((e) => e.ms !== undefined);
  row.full = started.length - ready.length;
  row.readyMs = timing(ready.map((e) => e.ms));
  try {
    signal.throwIfAborted();
    await batch(ready, (e) => task(ctx, e, signal), row);
    signal.throwIfAborted();
    const turns = ready.map((e) => e.turn).filter(Boolean);
    row.peakTasks = Math.max(
      0,
      ...turns.map(({ start }) => turns.filter((t) => t.start <= start && start < t.end).length),
    );
    row.completedTasks = ready.filter((e) => e.done).length;
    const { items } = await ctx.api('/admin/instances');
    signal.throwIfAborted();
    row.running = ready.filter((e) =>
      items.some((x) => x.userId === e.id && x.status === 'running'),
    ).length;
    row.onlineDocuments = ready.filter((e) => e.doc?.online()).length;
    row.resources = resources(before, ctx.sample());
    signal.throwIfAborted();
  } finally {
    await batch(ready, (e) => e.doc?.close(), row);
  }
  return (
    !row.error &&
    [row.running, row.peakTasks, row.completedTasks, row.onlineDocuments].every((n) => n === target)
  );
}

async function runLevels(ctx, result, levels, settings) {
  if (!ctx.data.restored) await setLimit(ctx.api, settings, ctx.data.requested);
  for (const target of levels) {
    ctx.signal.throwIfAborted();
    const row = {
      target,
      full: 0,
      readyMs: null,
      running: 0,
      peakTasks: 0,
      completedTasks: 0,
      onlineDocuments: 0,
      resources: null,
    };
    result.levels.push(row);
    const passed = await measure(ctx, target, row);
    check(passed, row.error ?? (row.full ? 'full' : 'incomplete-level'));
    await cleanup(ctx, result);
    check(!result.cleanup.pending.length, 'cleanup-incomplete');
    result.recommendedLimit = target;
  }
}

export async function runCapacity(
  argv,
  {
    request = exchange,
    input = process.stdin,
    output = process.stderr,
    signal = new AbortController().signal,
    sample,
  } = {},
) {
  const result = {
    complete: false,
    levels: [],
    recommendedLimit: null,
    firstFull: null,
    cleanup: { pending: [] },
  };
  try {
    const options = parseCapacity(argv);
    const credentials = await readCredentials(input, output, signal);
    const local = await localDeployment(request, signal);
    signal.throwIfAborted();
    const { api } = await login(local.call, credentials, 'admin');
    signal.throwIfAborted();
    const settings = await api(RUNTIME);
    signal.throwIfAborted();
    const original = settings.maxRunningInstances;
    const requested = options.limit ?? original;
    check(positive(original) && requested <= original, 'invalid-limit');
    const levels = reachable(options.levels, requested);
    const record = journal(options, local.deployment, original, requested);
    const ctx = {
      ...record,
      ...local,
      api,
      signal,
      sample: sample ?? (() => sampleHost(options.file)),
    };
    try {
      signal.throwIfAborted();
      if (!options.cleanup) await runLevels(ctx, result, levels, settings);
    } finally {
      if (!result.cleanup.pending.length) await cleanup(ctx, result);
      result.cleanup.removed = ctx.data.users.filter((user) => user.removed).length;
      result.cleanup.limitRestored = ctx.data.restored;
      await restore(ctx);
      result.cleanup.limitRestored = ctx.data.restored;
    }
    check(!result.cleanup.pending.length, 'cleanup-incomplete');
    result.complete = true;
  } catch (error) {
    result.reason = failure(error);
  }
  result.firstFull = result.levels.find((row) => row.full)?.target ?? null;
  if (signal.aborted) {
    result.complete = false;
    result.reason = 'interrupted';
  }
  return result;
}

if (import.meta.main) {
  const cancel = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => cancel.abort());
  const result = await runCapacity(process.argv.slice(2), { signal: cancel.signal });
  process.stdout.write(JSON.stringify(result) + '\n');
  process.exitCode = result.complete ? 0 : 1;
}
