// The offline packer inlines the matching interface module from the same commit.
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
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
} from './capacity-interface.mjs';
export { exchange, openCollaboration, parseCapacity, readCredentials };

const WORK = '/data/work';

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
function journal({ file, cleanup, admission }, deployment, original, requested) {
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
  let data = {
    deployment,
    original,
    requested,
    admission,
    restored: !!admission || original === requested,
    users: [],
  };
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
    validateLimits(data.original, data.requested, data.admission);
    for (const user of data.users) {
      check(
        /^capacity-[a-f0-9]{40}@example\.invalid$/.test(user.email) &&
          (user.id === null || USER_ID.test(user.id)),
        'invalid-account',
      );
    }
  } else save();
  const verify = () => {
    check(inode === privateFile(path), 'record-changed');
    const saved = JSON.parse(fs.readFileSync(path, 'utf8'));
    check(
      saved.signature === signature(data) && saved.signature === signature(saved.data),
      'record-changed',
    );
  };
  return { data, save, verify };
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
  return { ...(await login(ctx.call, credentials, 'employee', user.id, signal)), ...user };
}

async function waitForInstance(employee, result, signal, validate) {
  validate?.(result);
  while (result.status === 'starting') {
    await delay(500, undefined, { signal });
    result = await employee.api('/instance', undefined, 'GET', 200, signal);
    validate?.(result);
  }
  return result;
}

async function start(employee, signal) {
  const begin = performance.now();
  const result = await waitForInstance(employee, await employee.api('/instance/start', {}), signal);
  if (result.status === 'running') employee.ms = Math.round(performance.now() - begin);
  else check(result.status === 'full', 'start-failed');
  return employee;
}

async function history(rpc, sessionId, requestId, signal, replay = false) {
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
      return {
        turn: start.data.turn,
        start: start.time,
        end: end.time,
        completed: end.data.reason.kind === 'completed',
      };
    }
    check(!replay, 'missing-turn');
    await delay(500, undefined, { signal });
  }
}

async function gatewayRequest({ json }, method, args, readSignal) {
  const envelope = {
    type: 'client-request',
    rpcId: randomUUID(),
    method,
    payload: { args },
  };
  const { type, result } = await json('/api/' + method, envelope, 'POST', 200, readSignal);
  check(type === 'server-response' && result.ok === true, 'rpc-failed');
  return result.value;
}

async function task(ctx, employee, signal) {
  const { json, id } = employee;
  const rpc = (method, request) => gatewayRequest(employee, method, { request });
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
  const { container, exec } = await ctx.employee(id, signal);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const intact = async (run) => (await run(['sha256sum', file])).split(' ')[0] === digest;
  check(await intact(exec), 'wrong-bytes');
  employee.container = container;
  employee.intact = intact;
  employee.replay = async (guard) => {
    const current = await history(rpc, sessionId, requestId, guard, true);
    const before = employee.turn;
    return (
      current.completed &&
      current.turn === before.turn &&
      current.start === before.start &&
      current.end === before.end
    );
  };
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

async function cleanupUser({ api, remove, absent, noContainer, confirmPlatform, data }, user) {
  const { id, email } = user;
  const current = await lookup(api, user);
  if (current) {
    check(['active', 'disabled'].includes(current.status));
    if (data.admission) await confirmPlatform();
    await api('/admin/users/' + id + '/status', { status: 'disabled' }, 'PUT', 204);
    const { items } = await api('/admin/instances');
    const row = items.find((x) => x.userId === id && x.email === email);
    if (row?.status === 'error') await noContainer(id);
    else check(['stopped', 'not-created'].includes(row?.status), 'not-stopped');
    // The deployed deletion command takes an email. Re-read the exact disabled identity last.
    check((await lookup(api, user))?.status === 'disabled', 'ownership-uncertain');
    await remove(email);
    check(!(await lookup(api, user)), 'account-remains');
  }
  const { items } = await api('/admin/instances');
  check(!items.some((x) => x.userId === id || x.email === email), 'account-remains');
  await absent(id);
}

async function setLimit(api, settings, maxRunningInstances) {
  const saved = await api(RUNTIME, { ...settings, maxRunningInstances }, 'PUT');
  check(saved.maxRunningInstances === maxRunningInstances);
}
async function restore({ api, data, save, confirmPlatform }) {
  if (data.restored) return;
  const current = await api(RUNTIME);
  if (current.maxRunningInstances !== data.original) {
    check(current.maxRunningInstances === data.requested, 'limit-changed');
    if (data.admission) await confirmPlatform();
    await setLimit(api, current, data.original);
  }
  if (data.admission) {
    await confirmPlatform();
    check((await api(RUNTIME)).maxRunningInstances === data.original, 'not-restored');
  }
  data.restored = true;
  save();
}

const failure = (e) => (e instanceof Refusal ? e.message : 'operation-failed');
async function cleanup(ctx, result) {
  for (const user of ctx.data.users) {
    if (user.removed) continue;
    try {
      // The drill can detect a replacement deployment between KILL and restart.
      // Never disable an employee via a port now served by a different platform.
      if (result.crash || ctx.data.admission) await ctx.confirmPlatform();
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

function crashReport() {
  return {
    dockerBefore: null,
    dockerAfter: null,
    platformAfter: null,
    peers: [null, null],
    restart: null,
    ready: null,
    fileRestored: null,
    sessionRestored: null,
  };
}

async function exited(ctx, target, signal) {
  const state = await ctx.inspect(target, signal);
  check(
    state.Running === false &&
      state.Status === 'exited' &&
      state.Restarting === false &&
      typeof state.FinishedAt === 'string' &&
      Date.parse(state.FinishedAt) > 0 &&
      state.ExitCode === 137 &&
      state.OOMKilled === false,
    'exit-unconfirmed',
  );
  return state.FinishedAt;
}

// Inspect the intended victim last. Resolve all three original, distinct identities before KILL.
async function injectCrash(ctx, people, report, signal) {
  check(
    people.length === 3 &&
      ctx.data.users.length === 3 &&
      new Set(people.map((p) => p.id)).size === 3 &&
      new Set(people.map((p) => p.container)).size === 3,
    'invalid-crash-cohort',
  );
  const [target, ...peers] = people;
  signal.throwIfAborted();
  await ctx.confirmPlatform();
  for (const p of [...peers, target]) {
    await active(ctx, p, signal);
    await live(ctx, p, signal);
  }
  report.dockerBefore = 'running';
  ctx.verify();
  signal.throwIfAborted();
  await ctx.kill(target.container);
  const finished = await exited(ctx, target, signal);
  report.dockerAfter = 'exited';
  signal.throwIfAborted();
  const { status } = await target.api('/instance');
  check(instanceStatus(status));
  report.platformAfter = status;
  return finished;
}

async function probe(fn, signal) {
  signal.throwIfAborted();
  try {
    return await fn();
  } catch {
    // A failed read is negative evidence. Never include the transport error in the report.
    return false;
  }
}

async function recover(ctx, target, finished, report, signal) {
  signal.throwIfAborted();
  await ctx.confirmPlatform();
  await active(ctx, target, signal);
  check((await exited(ctx, target, signal)) === finished, 'container-changed');
  ctx.verify();
  signal.throwIfAborted();
  const receipt = await ctx.api('/admin/instances/' + target.id + '/restart', {});
  check(receipt.userId === target.id && instanceStatus(receipt.status), 'restart-failed');
  report.restart = receipt.status;
  check(['starting', 'running'].includes(receipt.status), 'restart-failed');
  signal.throwIfAborted();
  report.ready = false;
  const state = await waitForInstance(target, receipt, signal);
  check(state.status === 'running', 'restart-failed');
  const next = await ctx.employee(target.id, signal);
  check(next.container !== target.container, 'container-not-replaced');
  await live(ctx, { id: target.id, container: next.container }, signal);
  report.ready = true;
  report.fileRestored = await probe(() => target.intact(next.exec), signal);
  report.sessionRestored = await probe(() => target.replay(signal), signal);
}

async function crashDrill(ctx, people, report, signal) {
  const [target, ...peers] = people;
  const finished = await injectCrash(ctx, people, report, signal);
  // Finish both requests while the original victim is demonstrably down.
  signal.throwIfAborted();
  await Promise.allSettled(
    peers.map(async (peer, i) => {
      report.peers[i] = await probe(async () => {
        await live(ctx, peer, signal);
        return peer.replay(signal);
      }, signal);
    }),
  );
  await recover(ctx, target, finished, report, signal);
  signal.throwIfAborted();
  check(
    report.peers.every(Boolean) && report.fileRestored && report.sessionRestored,
    'incomplete-crash',
  );
}

async function measure(ctx, target, row, crash) {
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
  const passed =
    !row.error &&
    [row.running, row.peakTasks, row.completedTasks, row.onlineDocuments].every(
      (n) => n === target,
    );
  if (passed && crash) await crashDrill(ctx, ready, crash, signal);
  return passed;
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
    const passed = await measure(ctx, target, row, result.crash);
    check(passed, row.error ?? (row.full ? 'full' : 'incomplete-level'));
    await cleanup(ctx, result);
    check(!result.cleanup.pending.length, 'cleanup-incomplete');
    result.recommendedLimit = target;
  }
}

async function applyPolicy(ctx, people, report, signal, watch) {
  const { data } = ctx;
  if (report.mode === 'shared') {
    check(people.length === 2, 'shared-count');
    for (const person of people) await serving(ctx, person, signal);
  }
  const current = await admissionPolicy(ctx, people, data.original, signal, watch);
  if (data.original !== data.requested) {
    // The initial shared record predates both incumbent starts. Only this
    // snapshot grants recovery of a potentially submitted config write.
    data.restored = false;
    try {
      ctx.save();
    } catch (error) {
      data.restored = true;
      throw error;
    }
    await setLimit(ctx.api, current, data.requested);
    await admissionPolicy(ctx, people, data.requested, signal, watch);
  }
  report.appliedLimit = data.requested;
}

async function serving(ctx, person, signal) {
  await active(ctx, person, signal);
  await live(ctx, person, signal);
  signal.throwIfAborted();
  const response = await gatewayRequest(person, 'session/list', { _request: {} }, signal);
  check(Array.isArray(response.items), 'gateway-invalid');
  await live(ctx, person, signal);
  return true;
}

async function observeStart(person, report, signal) {
  const initial = await person.api('/instance/start', {});
  const state = await waitForInstance(person, initial, signal, checkResponse);
  report.status = state.status;
  check(state.status !== 'full' || initial.status === 'full', 'late-full');
  return state.status;
}

async function recheckPeers(ctx, people, report, signal) {
  await ctx.confirmPlatform(signal);
  report.incumbents = await checkIncumbents(people, signal, (p, guard) => serving(ctx, p, guard));
  await ctx.confirmPlatform(signal);
}

async function evidence(ctx, people, person, report, signal) {
  await recheckPeers(ctx, people, report, signal);
  if (report.status && report.status !== 'running') {
    report.message = await waitMessage(ctx.call, report.status, signal);
    report.messageSource = 'wait-bundle';
  }
  check(people.length && report.incumbents.every(Boolean), 'service-unconfirmed');
  await active(ctx, person, signal);
  const { items } = await ctx.api('/admin/instances', undefined, 'GET', 200, signal);
  const row = items.find((x) => x.userId === person.id && x.email === person.email);
  isolated(
    items.filter((item) => item !== row),
    people,
  );
  check(
    (await ctx.api(RUNTIME, undefined, 'GET', 200, signal)).maxRunningInstances ===
      report.appliedLimit,
    'limit-changed',
  );
  await ctx.confirmPlatform(signal);
  if (report.status === 'full') {
    check(report.attempt === report.limit + 1 && row?.status === 'not-created', 'unexpected-full');
    await ctx.noContainer(person.id, signal);
    report.outcome = 'full';
  } else {
    check(
      report.mode === 'target' &&
        report.status === 'error' &&
        report.attempt <= report.limit &&
        ['error', 'not-created'].includes(row?.status),
      'unexpected-start',
    );
    report.outcome = 'startup-failed';
  }
}

async function runAdmission(ctx, report) {
  const people = [];
  const watch = maintainAdmission(ctx, people, report, (p, signal) => serving(ctx, p, signal));
  try {
    await admissionSteps(ctx, people, report, watch);
  } finally {
    await watch.stop();
  }
}

async function admissionSteps(ctx, people, report, watch) {
  const { original, requested } = ctx.data;
  // Bound each attempted start and its service checks independently of the chosen limit.
  for (let n = 1; n <= requested + 1; n++) {
    await watch.drain();
    const signal = AbortSignal.any([watch.signal, AbortSignal.timeout(300000)]);
    if (n === (report.mode === 'shared' ? 3 : 1))
      await applyPolicy(ctx, people, report, signal, watch);
    const expected = report.appliedLimit ?? original;
    await admissionPolicy(ctx, people, expected, signal, watch);
    const person = await register(ctx, signal);
    await active(ctx, person, signal);
    await admissionPolicy(ctx, people, expected, signal, watch);
    report.attempt = n;
    report.status = null;
    let status;
    try {
      status = await observeStart(person, report, signal);
    } catch (error) {
      if (Number.isInteger(error.httpStatus)) report.httpStatus = error.httpStatus;
      await watch.stop();
      signal.throwIfAborted();
      await recheckPeers(ctx, people, report, signal);
      if (report.httpStatus === 500) {
        report.message = await waitMessage(ctx.call, 'error', signal);
        report.messageSource = 'wait-bundle';
      }
      throw error;
    }
    if (status !== 'running' || n > requested) {
      await watch.stop();
      signal.throwIfAborted();
      return evidence(ctx, people, person, report, signal);
    }
    person.container = (await ctx.employee(person.id, signal)).container;
    check(
      !people.some((p) => p.id === person.id || p.container === person.container),
      'duplicate-employee',
    );
    await serving(ctx, person, signal);
    people.push(person);
  }
}

async function runRecorded(ctx, result, levels, settings) {
  try {
    ctx.signal.throwIfAborted();
    if (result.admission) await runAdmission(ctx, result.admission);
    else if (levels.length) await runLevels(ctx, result, levels, settings);
  } finally {
    if (!result.cleanup.pending.length) await cleanup(ctx, result);
    result.cleanup.removed = ctx.data.users.filter((user) => user.removed).length;
    result.cleanup.limitRestored = ctx.data.restored;
    await restore(ctx);
    result.cleanup.limitRestored = ctx.data.restored;
  }
  check(!result.cleanup.pending.length, 'cleanup-incomplete');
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
    if (options.crash) result.crash = crashReport();
    const credentials = await readCredentials(input, output, signal);
    const local = await localDeployment(request, signal);
    signal.throwIfAborted();
    const { api } = await login(local.call, credentials, 'admin');
    signal.throwIfAborted();
    const settings = await api(RUNTIME);
    signal.throwIfAborted();
    const original = settings.maxRunningInstances;
    const requested = options.limit ?? original;
    validateLimits(original, requested, options.admission);
    if (options.admission)
      result.admission = {
        mode: options.admission,
        originalLimit: original,
        limit: requested,
        appliedLimit: null,
        attempt: null,
        status: null,
        httpStatus: null,
        outcome: 'incomplete',
        message: null,
        messageSource: null,
        incumbents: [],
      };
    const levels = reachable(options.levels, requested);
    const record = journal(options, local.deployment, original, requested);
    const ctx = {
      ...record,
      ...local,
      api,
      signal,
      sample: sample ?? (() => sampleHost(options.file)),
    };
    await runRecorded(ctx, result, levels, settings);
    result.complete = true;
  } catch (error) {
    result.reason = failure(error);
  }
  result.firstFull = firstFull(result);
  if (signal.aborted) {
    result.complete = false;
    result.reason = 'interrupted';
  }
  return result;
}

function firstFull(result) {
  if (result.admission?.outcome === 'full') return result.admission.attempt;
  return result.levels.find((row) => row.full)?.target ?? null;
}

if (import.meta.main) {
  const cancel = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => cancel.abort());
  const result = await runCapacity(process.argv.slice(2), { signal: cancel.signal });
  process.stdout.write(JSON.stringify(result) + '\n');
  process.exitCode = result.complete ? 0 : 1;
}
