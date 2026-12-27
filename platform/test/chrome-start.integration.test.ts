import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { startChrome } from '../../scripts/probe-dsh-api-cdp.mjs';
import { rescueChrome } from '../../scripts/probe-browser-runtime.mjs';
import { caseBudget } from './case-budget-fixture.ts';

const SECRET = 'sk-chrome-discovery-secret';

const receiptWriteFault: {
  path: string | undefined;
  ackPidFile: string | undefined;
  ackPortFile: string | undefined;
  capturedPid: number | undefined;
  capturedPort: number | undefined;
  capturedReceipt: string | undefined;
  deadline: number | undefined;
  offset: number | undefined;
  ackTimeout: string | undefined;
} = {
  path: undefined,
  ackPidFile: undefined,
  ackPortFile: undefined,
  capturedPid: undefined,
  capturedPort: undefined,
  capturedReceipt: undefined,
  deadline: undefined,
  offset: undefined,
  ackTimeout: undefined,
};

async function portListening(port: number): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0) return false;
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const socket = createConnection({ host: '127.0.0.1', port });
  socket.once('connect', () => {
    socket.destroy();
    resolve(true);
  });
  socket.once('error', () => {
    resolve(false);
  });
  return promise;
}

// The receipt-fault case's setup and acknowledgement wait end RECEIPT_RESERVE_MS before its budget,
// leaving stopChild's SIGKILL path (8s, scripts/probe-browser-native.mjs) plus 2s for assertGone and
// rescueChrome; stopChild's own 11s reject is a separate failure that names itself.
const RECEIPT_CASE_MS = 20_000;
const RECEIPT_RESERVE_MS = 10_000;
// The child's acknowledgement wait, which caseBudget cuts to that case deadline.
const ACK_WAIT_MS = 5_000;
const ACK_PHASE = 'child acknowledgement';

async function failAcknowledgedReceipt(spawnedPid: number): Promise<never> {
  const since = Date.now();
  // An offset is measured from here, so preparation inside startChrome cannot use it up.
  const { offset, ackPidFile, ackPortFile } = receiptWriteFault;
  const budget = caseBudget(offset === undefined ? receiptWriteFault.deadline : since + offset);
  if (ackPidFile === undefined || ackPortFile === undefined)
    throw new Error('pid write fault missing child acknowledgement paths');
  let [deadline, cut] = [since, ''];
  try {
    deadline += budget.limit(ACK_PHASE, ACK_WAIT_MS);
  } catch (error) {
    // The case deadline already passed: no wait, attributed below like an expired one.
    cut = `${String(error)}; `;
  }
  while (Date.now() < deadline) {
    try {
      const childPid = Number(readFileSync(ackPidFile, 'utf8').trim());
      const childPort = Number(readFileSync(ackPortFile, 'utf8').trim());
      if (childPid === spawnedPid && (await portListening(childPort))) {
        receiptWriteFault.capturedPort = childPort;
        throw Object.assign(new Error('ENOENT: pid write fault'), { code: 'ENOENT' });
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'ENOENT: pid write fault') throw error;
    }
    await delay(10);
  }
  // Recorded before the launcher's stopChild, since launchFailure drops this rejection's message.
  receiptWriteFault.ackTimeout = cut + budget.stalled(ACK_PHASE, since, spawnedPid).message;
  throw new Error('child pid/listener did not acknowledge before pid write');
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    async writeFile(
      path: Parameters<typeof actual.writeFile>[0],
      data: Parameters<typeof actual.writeFile>[1],
      options?: Parameters<typeof actual.writeFile>[2],
    ) {
      if (
        receiptWriteFault.path === undefined ||
        typeof path !== 'string' ||
        !path.startsWith(receiptWriteFault.path)
      ) {
        return actual.writeFile(path, data, options);
      }
      if (typeof data !== 'string') {
        throw new Error('expected serialized lifecycle receipt at write boundary');
      }
      const receipt = JSON.parse(data) as { native?: { pid: number } | null };
      const spawnedPid = receipt.native?.pid;
      if (spawnedPid === undefined) return actual.writeFile(path, data, options);
      if (!Number.isInteger(spawnedPid) || spawnedPid <= 0) {
        throw new Error('expected spawned child pid at pid write boundary');
      }
      receiptWriteFault.capturedPid = spawnedPid;
      receiptWriteFault.capturedReceipt = data;
      return await failAcknowledgedReceipt(spawnedPid);
    },
  };
});

function fakeChrome(script: string, ownerPid = process.pid): { bin: string; work: string } {
  const work = mkdtempSync(join(tmpdir(), 'dsh-team-chrome-start-'));
  const bin = join(work, 'chrome');
  // The worker can die before the executable even starts. Never adopt its reaper,
  // and keep the normal failure path responsible for stop while the worker lives.
  const watch = `
function checkOwner() {
  if (process.ppid !== ${String(ownerPid)}) process.exit(0);
}
checkOwner();
setInterval(checkOwner, 100).unref();
`;
  writeFileSync(bin, `#!/usr/bin/env node\n${watch}\n${script}\n`, { mode: 0o755 });
  return { bin, work };
}

// Give the owner and its fake separate processes, so the test runner can observe both
// exits without losing its own cleanup. The fake inherits the owner's stdout pipe:
// close waits for the last writer, even when the orphan has a non-reaping PID 1.
const OWNER = `
const { spawn } = require('node:child_process');
const bin = require('node:fs').readFileSync(0, 'utf8');
const child = spawn(process.execPath, ['--require', bin + '.cjs', bin], {
  stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
});
child.once('message', () => process.exit(0));
child.once('exit', () => process.exit(1));
`;

// The fallback expires well before the case timeout and makes a surviving fake a failure,
// never a successful exit. A synchronous marker survives the fake's immediate process.exit.
const OWNER_CASE_MS = 12_000;
const FALLBACK_MS = 3_000;
const PRELOAD = `
const mark = (s) => require('node:fs').writeSync(1, s + '\\n');
const owner = process.ppid;
process.on('exit', code => mark((owner === process.ppid ? 'still owned:' : 'exit:') + code));
setTimeout(() => process.exit(42), ${String(FALLBACK_MS)}).unref();
if (process.env.LOSE_EARLY === 'yes') {
  process.send('loaded');
  const wait = new Int32Array(new SharedArrayBuffer(4));
  const end = Date.now() + ${String(FALLBACK_MS)};
  while (process.ppid === owner && Date.now() < end) Atomics.wait(wait, 0, 0, 5);
  if (process.ppid === owner) process.exit(43);
  mark('reparented');
}
`;

it.each([
  ['before initialization', 'yes', 'reparented\nexit:0\n'],
  ['while running', 'no', 'running\nexit:0\n'],
])(
  'retires the fake Chrome when its owner disappears %s',
  async (_when, early, expected) => {
    const owner = spawn(process.execPath, ['-e', OWNER], {
      env: { LOSE_EARLY: early },
      timeout: OWNER_CASE_MS - 2 * FALLBACK_MS,
    });
    const closed = once(owner, 'close');
    const output: string[] = [];
    owner.stdout.setEncoding('utf8').on('data', (part: string) => output.push(part));
    let directory: string | undefined;
    try {
      const { bin, work } = fakeChrome(
        `
require('node:fs').writeSync(1, 'running\\n');
if (process.env.LOSE_EARLY === 'no') process.send('running');
setInterval(() => {}, 1000);
`,
        owner.pid,
      );
      directory = work;
      writeFileSync(bin + '.cjs', PRELOAD);
      owner.stdin.end(bin);
      expect(await closed).toEqual([0, null]);
      expect(output.join('')).toBe(expected);
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) owner.kill();
      if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
    }
  },
  OWNER_CASE_MS,
);

async function assertGone(pid: number, port: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('expected child pid');
  if (!Number.isInteger(port) || port <= 0) throw new Error('expected listener port');
  expect(() => process.kill(pid, 0)).toThrow();
  const { promise, resolve, reject } = Promise.withResolvers<undefined>();
  const socket = createConnection({ host: '127.0.0.1', port });
  socket.once('connect', () => {
    socket.destroy();
    reject(new Error(`listener still bound on ${String(port)}`));
  });
  socket.once('error', () => {
    resolve(undefined);
  });
  await promise;
}

afterEach(() => {
  receiptWriteFault.path = undefined;
  receiptWriteFault.ackPidFile = undefined;
  receiptWriteFault.ackPortFile = undefined;
  receiptWriteFault.capturedPid = undefined;
  receiptWriteFault.capturedPort = undefined;
  receiptWriteFault.capturedReceipt = undefined;
  receiptWriteFault.deadline = undefined;
  receiptWriteFault.offset = undefined;
  receiptWriteFault.ackTimeout = undefined;
});

it(
  'stops the spawned child when lifecycle receipt writing fails after start',
  async () => {
    receiptWriteFault.deadline = Date.now() + RECEIPT_CASE_MS - RECEIPT_RESERVE_MS;
    const { bin, work } = fakeChrome(`
const fs = require('node:fs');
const http = require('node:http');
const portFlag = process.argv.find((arg) => arg.startsWith('--remote-debugging-port='));
const port = Number(portFlag.slice('--remote-debugging-port='.length));
fs.writeFileSync(process.env.DSH_TEAM_PID_FILE, String(process.pid));
fs.writeFileSync(process.env.DSH_TEAM_PORT_FILE, String(port));
http.createServer().listen(port, '127.0.0.1');
process.stderr.write(${JSON.stringify(SECRET)});
`);
    const profile = join(work, 'profile');
    mkdirSync(profile);
    const receiptFile = join(work, 'chrome.receipt.json');
    const observedPidFile = join(work, 'observed.pid');
    const observedPortFile = join(work, 'observed.port');
    process.env.DSH_TEAM_PID_FILE = observedPidFile;
    process.env.DSH_TEAM_PORT_FILE = observedPortFile;
    receiptWriteFault.path = receiptFile;
    receiptWriteFault.ackPidFile = observedPidFile;
    receiptWriteFault.ackPortFile = observedPortFile;
    try {
      await startChrome({
        runtime: { kind: 'native', bin },
        origin: 'http://127.0.0.1:12345',
        profile,
        receiptFile,
      });
      throw new Error('must reject lifecycle receipt write failure');
    } catch (error) {
      expect(String(error)).toMatch(/^Error: chrome-start /);
      expect(String(error)).not.toContain(SECRET);
      expect(error).not.toHaveProperty('cause');
      const pid = receiptWriteFault.capturedPid;
      const port = receiptWriteFault.capturedPort;
      if (pid === undefined) {
        throw new Error('expected captured child pid before pid write failure', { cause: error });
      }
      if (port === undefined) {
        const ack = receiptWriteFault.ackTimeout;
        const timeout = ack === undefined ? '' : `: ${ack}`;
        throw new Error(`expected captured listener port before pid write failure${timeout}`, {
          cause: error,
        });
      }
      await assertGone(pid, port);
    } finally {
      if (receiptWriteFault.capturedReceipt) {
        const capturedFile = join(work, 'failed-receipt.json');
        writeFileSync(capturedFile, receiptWriteFault.capturedReceipt, { mode: 0o600 });
        await rescueChrome(capturedFile);
      }
      delete process.env.DSH_TEAM_PID_FILE;
      delete process.env.DSH_TEAM_PORT_FILE;
      rmSync(work, { recursive: true, force: true });
    }
  },
  RECEIPT_CASE_MS,
);

// A case deadline this near the acknowledgement wait's start cuts that 5s wait.
const ACK_CUT_MS = 1_500;
it.each([
  ['a near case deadline cuts it', ACK_CUT_MS, /^child acknowledgement after (\d+)ms: pid=(\d+)/],
  [
    'a passed case deadline leaves none of it',
    0,
    /^Error: child acknowledgement: case deadline passed before it started; child acknowledgement after (\d+)ms: pid=(\d+)/,
  ],
])(
  'records the acknowledgement wait, its elapsed time and the live child before stopping it when %s',
  async (_case, offset, attribution) => {
    receiptWriteFault.offset = offset;
    const { bin, work } = fakeChrome('setInterval(() => {}, 1000);');
    const profile = join(work, 'profile');
    mkdirSync(profile);
    const receiptFile = join(work, 'chrome.receipt.json');
    receiptWriteFault.path = receiptFile;
    receiptWriteFault.ackPidFile = join(work, 'observed.pid');
    receiptWriteFault.ackPortFile = join(work, 'observed.port');
    try {
      const error = await startChrome({
        runtime: { kind: 'native', bin },
        origin: 'http://127.0.0.1:12345',
        profile,
        receiptFile,
      }).then(
        () => undefined,
        (launchError: unknown) => launchError,
      );

      expect(String(error)).toMatch(/^Error: chrome-start /);
      const ack = receiptWriteFault.ackTimeout ?? '';
      expect(ack).toMatch(new RegExp(`${attribution.source} present=true$`));
      const [, elapsed, pid] = attribution.exec(ack) ?? [];
      expect(Number(pid)).toBe(receiptWriteFault.capturedPid);
      expect(Number(elapsed)).toBeLessThan(ACK_WAIT_MS);
      expect(() => process.kill(Number(pid), 0)).toThrow();
    } finally {
      if (receiptWriteFault.capturedReceipt) {
        const capturedFile = join(work, 'failed-receipt.json');
        writeFileSync(capturedFile, receiptWriteFault.capturedReceipt, { mode: 0o600 });
        await rescueChrome(capturedFile);
      }
      rmSync(work, { recursive: true, force: true });
    }
  },
  RECEIPT_CASE_MS,
);

it('stops the spawned child when debugger discovery returns invalid JSON', async () => {
  const { bin, work } = fakeChrome(`
const fs = require('node:fs');
const net = require('node:net');
const portFlag = process.argv.find((arg) => arg.startsWith('--remote-debugging-port='));
const port = Number(portFlag.slice('--remote-debugging-port='.length));
fs.writeFileSync(process.env.DSH_TEAM_PORT_FILE, String(port));
fs.writeFileSync(process.env.DSH_TEAM_PID_FILE, String(process.pid));
const server = net.createServer((socket) => {
  socket.end('HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\n\\r\\nnot-json ${SECRET}');
});
server.listen(port, '127.0.0.1');
process.stderr.write(${JSON.stringify(SECRET)});
`);
  const profile = join(work, 'profile');
  mkdirSync(profile);
  const receiptFile = join(work, 'chrome.receipt.json');
  const observedPidFile = join(work, 'observed.pid');
  const observedPortFile = join(work, 'observed.port');
  process.env.DSH_TEAM_PID_FILE = observedPidFile;
  process.env.DSH_TEAM_PORT_FILE = observedPortFile;
  try {
    await startChrome({
      runtime: { kind: 'native', bin },
      origin: 'http://127.0.0.1:12345',
      profile,
      receiptFile,
    });
    throw new Error('must reject debugger JSON failure');
  } catch (error) {
    expect(String(error)).toMatch(/^Error: chrome-start /);
    expect(String(error)).not.toContain(SECRET);
    expect(error).not.toHaveProperty('cause');
    const pid = Number(readFileSync(observedPidFile, 'utf8'));
    const port = Number(readFileSync(observedPortFile, 'utf8'));
    await assertGone(pid, port);
  } finally {
    delete process.env.DSH_TEAM_PID_FILE;
    delete process.env.DSH_TEAM_PORT_FILE;
    rmSync(work, { recursive: true, force: true });
  }
});

it('rejects a missing Chrome binary as an awaited chrome-start error', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dsh-team-chrome-missing-'));
  const bin = join(work, 'missing-chrome');
  const profile = join(work, 'profile');
  mkdirSync(profile);
  const receiptFile = join(work, 'chrome.receipt.json');
  try {
    await startChrome({
      runtime: { kind: 'native', bin },
      origin: 'http://127.0.0.1:12345',
      profile,
      receiptFile,
    });
    throw new Error('must reject missing chrome');
  } catch (error) {
    expect(String(error)).toMatch(/^Error: chrome-start /);
    expect(error).not.toHaveProperty('cause');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
