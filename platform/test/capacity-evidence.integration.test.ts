import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  capacityEvidence,
  readCapacityRecord,
  assertEmptyDeployment,
  platformIdentity,
  verifyAbsences,
} from './capacity-evidence.ts';
import type { PtyResult } from './cli-process-fixture.ts';

const runtime = {
  maxRunningInstances: 60,
  cpuCores: 2,
  memoryMiB: 4096,
  idleMinutes: 30,
  defaultPermissionTier: 'yolo',
};
const row = (target: number) => ({
  target,
  running: target,
  full: 0,
  completedTasks: target,
  peakTasks: target,
  onlineDocuments: target,
  limits: { maxRunningInstances: 60, cpuCores: 2, memoryMiB: 4096 },
  readyMs: { min: 2000, median: 2050, max: 2100 },
  resources: {
    cpuPercent: 48.8,
    memoryUsedBytes: 3000,
    memoryBytes: 6000,
    diskUsedBytes: 1000,
    diskBytes: 3000,
  },
});
const result = (removed = 6) => ({
  complete: true,
  levels: [row(1), row(2), row(3)],
  firstFull: null,
  recommendedLimit: 3,
  cleanup: { removed, pending: [], limitRestored: true },
});
function terminal(value: unknown): PtyResult {
  return {
    exitCode: 0,
    echoBefore: true,
    echoAfter: true,
    canonicalBefore: true,
    canonicalAfter: true,
    modeRestored: true,
    echoDuring: [false, false],
    leakedInput: false,
    harnessError: null,
    output: 'Administrator email: \nAdministrator password: \n' + JSON.stringify(value) + '\n',
  };
}
const crash = {
  dockerBefore: 'running',
  dockerAfter: 'exited',
  platformAfter: 'running',
  peers: [true, true],
  restart: 'starting',
  ready: true,
  fileRestored: true,
  sessionRestored: true,
};
const admission = {
  mode: 'shared',
  originalLimit: 60,
  limit: 2,
  appliedLimit: 2,
  attempt: 3,
  status: 'full',
  httpStatus: null,
  outcome: 'full',
  message: '当前使用人数已满，请稍后再试',
  messageSource: 'wait-bundle',
  incumbents: [true, true],
  keepalive: { rounds: 1, failedIndex: null },
};

it('projects all three complete cases without returning extra fields or untrusted strings', () => {
  const marker = randomUUID();
  const proof = {
    ...result(),
    extra: marker,
    levels: [{ ...row(1), extra: marker }, row(2), row(3)],
  };
  const measured = capacityEvidence('levels', terminal(proof), runtime);
  expect(measured).toMatchObject(result());
  expect(JSON.stringify(measured)).not.toContain(marker);
  const interrupted = { ...result(3), levels: [row(3)], crash };
  expect(capacityEvidence('crash', terminal(interrupted), runtime)).toMatchObject(interrupted);
  const shared = { ...result(3), levels: [], firstFull: 3, recommendedLimit: null, admission };
  expect(capacityEvidence('shared', terminal(shared), runtime)).toMatchObject(shared);
});
it.each([
  { exitCode: 1 },
  { leakedInput: true },
  { modeRestored: false },
  { echoBefore: false },
  { echoAfter: false },
  { echoDuring: [true, false] },
  { echoDuring: [false] },
  { canonicalAfter: false },
  { harnessError: 'refused' },
  { output: 'foreign' },
  { output: '{}\n{}\n' },
])('refuses a compromised terminal %#', (change) => {
  expect(() => capacityEvidence('levels', { ...terminal(result()), ...change }, runtime)).toThrow();
});
it.each([
  { complete: false },
  { firstFull: 2 },
  { recommendedLimit: 2 },
  { reason: 'unknown' },
  { levels: [row(1), row(3)] },
  { cleanup: { removed: 5, pending: [], limitRestored: true } },
  { cleanup: { removed: 6, pending: [{ index: 0 }], limitRestored: true } },
  { cleanup: { removed: 6, pending: [], limitRestored: false } },
])('rejects incomplete measurement %#', (change) => {
  expect(() => capacityEvidence('levels', terminal({ ...result(), ...change }), runtime)).toThrow();
});
it.each([
  { target: 1 },
  { running: 1 },
  { peakTasks: 0 },
  { completedTasks: 1 },
  { onlineDocuments: 0 },
  { full: 1 },
  { error: 'bad' },
  { limits: { ...row(2).limits, maxRunningInstances: 4 } },
  { readyMs: null },
  { readyMs: { min: 50, median: 10, max: 50 } },
  { resources: null },
  { resources: { ...row(2).resources, cpuPercent: 101 } },
  { resources: { ...row(2).resources, diskUsedBytes: 4000 } },
  { resources: { ...row(2).resources, memoryBytes: 1 } },
])('rejects incorrect level proof %#', (change) => {
  const value = { ...result(), levels: [row(1), { ...row(2), ...change }, row(3)] };
  expect(() => capacityEvidence('levels', terminal(value), runtime)).toThrow();
});
it.each([
  { peers: [true, false] },
  { ready: false },
  { fileRestored: false },
  { sessionRestored: false },
  { dockerBefore: null },
  { dockerAfter: 'running' },
  { platformAfter: 'foreign' },
  { restart: 'full' },
])('rejects incomplete recovery %#', (change) => {
  const value = { ...result(3), levels: [row(3)], crash: { ...crash, ...change } };
  expect(() => capacityEvidence('crash', terminal(value), runtime)).toThrow();
});
it.each([
  { mode: 'target' },
  { originalLimit: 2 },
  { appliedLimit: 4 },
  { limit: 3 },
  { attempt: 4 },
  { status: 'error' },
  { outcome: 'incomplete' },
  { message: 'wrong' },
  { messageSource: null },
  { incumbents: [false, true] },
  { keepalive: { rounds: 1, failedIndex: 0 } },
  { httpStatus: 500 },
])('rejects incomplete admission %#', (change) => {
  const value = {
    ...result(3),
    levels: [],
    firstFull: 3,
    recommendedLimit: null,
    admission: { ...admission, ...change },
  };
  expect(() => capacityEvidence('shared', terminal(value), runtime)).toThrow();
});

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const platform = '1'.repeat(64);
const email = 'owner@example.invalid';
const id = 'adminuser123';
const admin = { id, email, role: 'admin', status: 'active' };
const users = { items: [admin], total: 1 };
const instances = { items: [{ userId: id, email, status: 'not-created' }] };
function journal() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-team-capacity-'));
  roots.push(dir);
  const key = randomBytes(32);
  const owner = join(dir, '.capacity-owner');
  const file = join(dir, 'shared.json');
  writeFileSync(owner, key, { mode: 0o600 });
  const data = {
    deployment: platform,
    admission: 'shared',
    original: 60,
    requested: 2,
    restored: true,
    users: [1, 2, 3].map((i) => ({
      id: String(i).repeat(12),
      email: 'capacity-' + String(i).repeat(40) + '@example.invalid',
      removed: true,
    })),
  };
  function sign(change: object = {}) {
    const current = { ...data, ...change };
    const signature = createHmac('sha256', key).update(JSON.stringify(current)).digest('hex');
    writeFileSync(file, JSON.stringify({ data: current, signature }), { mode: 0o600 });
  }
  sign();
  const read = () => readCapacityRecord(file, 'shared', platform, 60);
  return { read, file, owner, sign, data };
}
it('accepts only signed records and probes every exact resource for each distinct user', () => {
  const w = journal();
  const ids = w.read();
  expect(ids).toEqual(['111111111111', '222222222222', '333333333333']);
  const seen: string[] = [];
  verifyAbsences((args) => {
    const [kind = '', , name = ''] = args;
    seen.push(args.join(' '));
    return {
      status: 1,
      stdout: '[]\n',
      stderr: `Error response from daemon: No such ${kind}: ${name}\n`,
    };
  }, ids);
  expect(seen).toHaveLength(12);
  for (const user of ids)
    expect(seen).toEqual(
      expect.arrayContaining([
        'container inspect dsh-team-u-' + user,
        'volume inspect dsh-team-home-' + user,
        'volume inspect dsh-team-work-' + user,
        'network inspect dsh-team-net-' + user,
      ]),
    );
});
it.each([
  { status: 1, stderr: 'daemon unavailable' },
  { status: 1, stderr: 'Error: No such volume: other' },
  { status: 0, stderr: '' },
])('requires exact absence %#', (reply) => {
  expect(() => {
    verifyAbsences(() => ({ ...reply, stdout: '' }), journal().read());
  }).toThrow();
});
it.each([
  { original: 59 },
  { requested: 3 },
  { restored: false },
  { deployment: '2'.repeat(64) },
  { admission: 'target' },
  { users: [] },
])('refuses even signed but mismatched recording %#', (change) => {
  const w = journal();
  w.sign(change);
  expect(w.read).toThrow();
});
it.each([
  { id: null },
  { id: '111111111111' },
  { email: 'capacity-' + '1'.repeat(40) + '@example.invalid' },
  { email: 'other@example.invalid' },
  { removed: false },
])('refuses unverified ownership or cleanup %#', (change) => {
  const w = journal();
  const user = w.data.users[1];
  if (!user) throw Error('missing fixture employee');
  Object.assign(user, change);
  w.sign();
  expect(w.read).toThrow();
});
it('rejects swapped keys, symlinks, public records and missing or malformed data', () => {
  const w = journal();
  chmodSync(w.file, 0o640);
  expect(w.read).toThrow();
  chmodSync(w.file, 0o600);
  writeFileSync(w.owner, randomBytes(32));
  expect(w.read).toThrow();
  writeFileSync(w.file, '{');
  expect(w.read).toThrow();
  rmSync(w.file);
  expect(w.read).toThrow();
  symlinkSync(w.owner, w.file);
  expect(w.read).toThrow();
});
it('requires only the original administrator, no employee instance and unchanged runtime', () => {
  expect(assertEmptyDeployment(email, users, instances, runtime, runtime)).toBe(id);
  for (const change of [
    { total: 2 },
    { items: [admin, admin] },
    { items: [] },
    { items: [{ ...admin, role: 'employee' }] },
  ])
    expect(() =>
      assertEmptyDeployment(email, { ...users, ...change }, instances, runtime, runtime),
    ).toThrow();
  for (const change of [
    { status: 'running' },
    { userId: 'other' },
    { email: 'other@example.invalid' },
  ])
    expect(() =>
      assertEmptyDeployment(
        email,
        users,
        { items: [{ ...instances.items[0], ...change }] },
        runtime,
        runtime,
      ),
    ).toThrow();
  expect(() =>
    assertEmptyDeployment(email, users, instances, runtime, { ...runtime, maxRunningInstances: 2 }),
  ).toThrow();
});
const image = 'sha256:' + 'd'.repeat(64);
const project = 'dsh-team-offline-1a2b3c4d';
const binding = { HostIp: '127.0.0.1', HostPort: '4812' };
const expected = {
  project,
  base: 'http://127.0.0.1:4812',
  images: [{ role: 'platform', tag: 'test', archive: '', manifest: image, config: image }],
} as const;
const inspect = [
  platform,
  '/dsh-team-platform',
  image,
  project,
  'platform',
  true,
  { '4812/tcp': [binding] },
];
it('requires the actual owned loopback-only platform and loaded package image', () => {
  expect(platformIdentity(inspect, expected)).toEqual({ id: platform, image });
  expect(
    platformIdentity(
      [...inspect.slice(0, -1), { '4812/tcp': [binding], '8080/tcp': null }],
      expected,
    ),
  ).toEqual({ id: platform, image });
  for (const [index, value] of [
    [0, 'bad'],
    [1, '/other'],
    [2, 'sha256:' + 'b'.repeat(64)],
    [3, 'other'],
    [4, 'employee'],
    [5, false],
    [6, { '4812/tcp': [binding, binding] }],
    [6, { '4812/tcp': [{ ...binding, HostIp: '0.0.0.0' }] }],
    [6, { '4812/tcp': [binding], '8080/tcp': [binding] }],
  ] as const) {
    const broken: unknown[] = [...inspect];
    broken[index] = value;
    expect(() => platformIdentity(broken, expected)).toThrow();
  }
});

it('retains safe failure categories from the paid run without reflecting arbitrary terminal data', () => {
  const marker = randomUUID();
  const refused = (reason: string) => () =>
    capacityEvidence(
      'levels',
      terminal({ ...result(), complete: false, reason, detail: marker }),
      runtime,
    );
  expect(refused('wrong-bytes')).toThrow('command-failed: wrong-bytes');
  expect(refused(marker)).toThrow(/^command-failed$/);
});
