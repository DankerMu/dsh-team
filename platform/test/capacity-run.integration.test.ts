import { result } from './capacity-sample-fixture.ts';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runCapacityCases, capacityCleanup } from './capacity-run.ts';
import { createResourceRegistration } from './user-image-fixture.ts';
import type { CleanupTarget } from './docker-cleanup.ts';
import type { DockerCommand } from './docker-command.ts';
import type { runPty } from './cli-process-fixture.ts';
import { MODEL, PLACEHOLDER_KEY } from './offline-admin-fixture.ts';

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const image = 'sha256:' + '3'.repeat(64);
const platform = '2'.repeat(64);
const project = 'dsh-team-offline-12345678';
const admin = 'owner@example.invalid';
const runtime = {
  idleMinutes: 30,
  maxRunningInstances: 60,
  memoryMiB: 4096,
  cpuCores: 2,
  defaultPermissionTier: 'yolo',
};
const first = { id: 'adminuser123', email: admin, role: 'admin', status: 'active' };
interface Faults {
  changedPlatform?: boolean;
  missingProcessReceipt?: boolean;
  crashFailed?: boolean;
  partial?: boolean;
  changedRecovery?: boolean;
  conflictingLimit?: boolean;
  sharedFailed?: boolean;
  publicPort?: boolean;
  refuseReal?: boolean;
  refuseRestore?: boolean;
  corrupt?: boolean;
  leak?: boolean;
  failed?: boolean;
  recoveryFailed?: boolean;
  missing?: boolean;
  residual?: boolean;
  lingering?: boolean;
  foreign?: boolean;
}
function world(f: Faults = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-team-drill-'));
  roots.push(dir);
  const owner = randomBytes(32);
  const events: string[] = [];
  const calls: string[][] = [];
  const targets: CleanupTarget[] = [];
  const reported: unknown[] = [];
  const secret = randomUUID();
  const credentials = { password: randomUUID(), email: admin, cookie: randomUUID(), key: secret };
  const driver = { id: '4'.repeat(64), active: false };
  const command: DockerCommand = (args) => {
    const [kind = '', action] = args;
    const name = args.at(-1) ?? '';
    const reply = (value: unknown) => ({ status: 0, stdout: JSON.stringify(value), stderr: '' });
    if (name === 'dsh-team-platform') {
      const ports = {
        '8080/tcp': null,
        '4555/tcp': [{ HostIp: f.publicPort ? '0.0.0.0' : '127.0.0.1', HostPort: '4555' }],
      };
      return reply([platform, '/dsh-team-platform', image, project, 'platform', true, ports]);
    }
    if (kind === 'container' && action === 'stop') {
      events.push('stop:' + name);
      driver.active = false;
      return reply(name);
    }
    if (driver.active && name.startsWith('dsh-team-capacity-')) {
      const target = targets.find((t) => t.name === name);
      return reply([
        driver.id,
        '/' + name,
        image,
        f.foreign ? 'foreign' : target?.ownership?.['dsh-team.test-run'],
      ]);
    }
    if (kind === 'network' && name.startsWith('dsh-team-net-')) {
      events.push('network');
      if (f.residual) return reply({});
    }
    return {
      status: 1,
      stdout: '[]',
      stderr: 'Error response from daemon: No such ' + kind + ': ' + name + '\n',
    };
  };
  const registration = createResourceRegistration(targets, randomUUID(), command, (args, ms) =>
    Promise.resolve(command(args, ms)),
  );
  const host = { ...registration, command, environment: { DOCKER_CONFIG: dir } };
  const deployment = {
    base: 'http://127.0.0.1:4555',
    directory: dir,
    dataDir: dir,
    managedDir: dir,
    project,
    network: project + '_default',
    package: dir,
    timings: { install: 0, up: 0, documentServer: 0, platform: 0 },
    images: [{ role: 'platform', tag: 'platform', manifest: image, config: image, archive: '' }],
  } as const;
  vi.stubGlobal('fetch', (url: string, options: RequestInit) => {
    if (options.redirect !== 'error' || !options.signal) throw Error('unsafe request');
    if (url.endsWith('/runtime-config'))
      return Response.json(
        f.conflictingLimit && events.includes('cleanup')
          ? { ...runtime, maxRunningInstances: 5 }
          : runtime,
      );
    if (url.includes('/users')) return Response.json({ items: [first], total: 1 });
    if (url.endsWith('/instances'))
      return Response.json({ items: [{ userId: first.id, email: admin, status: 'not-created' }] });
    if (!url.endsWith('/model-config')) throw Error(secret);
    if (typeof options.body !== 'string') throw Error('body');
    const value = JSON.parse(options.body) as { apiKey: string }; // local HTTP request
    const real = value.apiKey === secret;
    if (!real && value.apiKey !== PLACEHOLDER_KEY) throw Error('key');
    events.push(real ? 'real' : 'placeholder');
    if (real ? f.refuseReal : f.refuseRestore) throw Error(secret);
    return Response.json({ baseURL: MODEL.baseURL, apiKeyConfigured: true });
  });
  let serial = 0;
  let afterRescue: (() => void) | undefined;
  function checkRequest(options: Parameters<typeof runPty>[1]) {
    const argv = [...(options?.command ?? []), ...(options?.args ?? [])];
    const name = argv[argv.indexOf('--name') + 1];
    if (!targets.some((t) => t.name === name)) throw Error('unregistered runner');
    if (
      !options?.actions ||
      options.actions[0]?.text !== admin ||
      options.actions[1]?.text !== credentials.password
    )
      throw Error('wrong input method');
    if (
      Object.values(credentials).some((text) =>
        JSON.stringify([options.command, options.args, options.env]).includes(text),
      )
    )
      throw Error('credential escaped');
    return argv;
  }
  function storeRecord(argv: string[], shared: boolean, crash: boolean) {
    const records = argv.find((value) => value.endsWith(':/records'))?.slice(0, -9) ?? '';
    const file = argv.find((value) => value.startsWith('/records/'))?.slice(9) ?? '';
    const users = Array.from({ length: f.partial ? 1 : shared || crash ? 3 : 6 }, () => ({
      id: String(++serial).padStart(12, '0'),
      email: 'capacity-' + String(serial).padStart(40, '0') + '@example.invalid',
      removed: !f.partial,
    }));
    const data = {
      deployment: platform,
      original: 60,
      requested: shared ? 2 : 60,
      admission: shared ? 'shared' : undefined,
      restored: true,
      users,
    };
    writeFileSync(join(records, '.capacity-owner'), owner, { mode: 0o600 });
    const save = () => {
      const signature = createHmac('sha256', owner).update(JSON.stringify(data)).digest('hex');
      writeFileSync(
        join(records, file),
        JSON.stringify({ data, signature: f.corrupt ? 'invalid' : signature }),
        { mode: 0o600 },
      );
    };
    save();
    afterRescue = () => {
      for (const user of data.users) {
        user.removed = true;
        if (f.changedRecovery) user.id = 'a'.repeat(12);
      }
      save();
    };
  }
  function exitCode(cleanup: boolean, shared: boolean, crash: boolean) {
    return (
      cleanup
        ? f.recoveryFailed
        : f.failed || (f.sharedFailed && shared) || (f.crashFailed && crash)
    )
      ? 1
      : 0;
  }
  const terminal: typeof runPty = (_, options) => {
    const argv = checkRequest(options);
    if (f.missingProcessReceipt) throw new Error(secret);
    calls.push(argv);
    const cleanup = argv.includes('cleanup');
    const shared = argv.includes('--admission');
    const crash = argv.includes('--crash');
    events.push(cleanup ? 'cleanup' : crash ? 'crash' : shared ? 'shared' : 'levels');
    if (!cleanup && !f.missing) storeRecord(argv, shared, crash);
    if (cleanup) afterRescue?.();
    driver.active = Boolean(f.lingering && !cleanup);
    const output = cleanup
      ? {
          complete: true,
          cleanup: {
            pending: [],
            removed: f.partial ? 1 : argv.includes('/records/levels.json') ? 6 : 3,
            limitRestored: true,
          },
        }
      : result(argv);
    return {
      exitCode: exitCode(cleanup, shared, crash),
      leakedInput: Boolean(f.leak),
      canonicalBefore: true,
      canonicalAfter: true,
      modeRestored: true,
      echoBefore: true,
      echoAfter: true,
      echoDuring: [false, false],
      harnessError: null,
      output:
        'Administrator email: \nAdministrator password: \n' +
        JSON.stringify({ ...output, private: secret }) +
        '\n',
    };
  };
  const state = { settled: true, employeesSettled: true };
  const run = () =>
    runCapacityCases({
      host,
      platformId: f.changedPlatform ? '7'.repeat(64) : platform,
      deployment,
      credentials,
      state,
      terminal,
      socketGroup: 42,
      report: (data: unknown) => reported.push(data),
    });
  return { dir, run, calls, events, targets, secret, reported, state };
}
it('drives three distinct shipped scripts once, scopes the key and independently checks all twelve records', async () => {
  const w = world();
  await w.run();
  expect(w.calls).toHaveLength(3);
  expect(w.targets).toHaveLength(3);
  expect(w.events.filter((s) => s !== 'network')).toEqual([
    'real',
    'levels',
    'placeholder',
    'real',
    'crash',
    'placeholder',
    'shared',
  ]);
  expect(w.events.filter((s) => s === 'network')).toHaveLength(12);
  expect(w.reported).toHaveLength(3);
  expect(JSON.stringify(w.reported)).not.toContain(w.secret);
  for (const args of w.calls) {
    expect(args).toEqual(
      expect.arrayContaining([
        'docker',
        'run',
        '--rm',
        '--pull=never',
        '-it',
        '--network',
        'host',
        '--group-add',
        '42',
        '/var/run/docker.sock:/var/run/docker.sock:ro',
        '/proc:/host/proc:ro',
        image,
        'node',
        '/capacity/capacity.mjs',
      ]),
    );
    expect(args).not.toContain('target');
    expect(args.some((a) => a.endsWith('/scripts:/capacity:ro'))).toBe(true);
  }
  expect(w.calls[0]).toContain('1,2,3');
  expect(w.calls[1]).toContain('--crash');
  expect(w.calls[2]).toContain('shared');
});
it.each([
  'publicPort',
  'refuseReal',
  'refuseRestore',
  'corrupt',
  'leak',
  'missing',
  'residual',
  'failed',
] as const)('stops on %s without attempting any more paid work', async (fault) => {
  const w = world({ [fault]: true });
  await expect(w.run()).rejects.toThrow();
  expect(w.events.filter((x) => x === 'levels').length).toBeLessThanOrEqual(1);
  expect(w.events).not.toContain('crash');
  expect(w.events).not.toContain('shared');
  if (fault === 'publicPort') expect(w.events).toEqual([]);
  else expect(w.events).toContain('placeholder');
  if (fault === 'refuseReal') expect(w.calls).toEqual([]);
  if (fault === 'failed') expect(w.events).toContain('cleanup');
  expect(w.reported).toEqual([]);
});
it('retains the deployment on lost PTY process settlement even when no container is visible', async () => {
  const w = world({ missingProcessReceipt: true });
  let cleaned = false;
  await expect(
    capacityCleanup(w.state, w.run, () => {
      cleaned = true;
      return Promise.resolve();
    }),
  ).rejects.toThrow('unsettled');
  expect(w.events).toEqual(['real', 'placeholder']);
  expect(cleaned).toBe(false);
});
it('preserves the failing shared command and its recovery outcome', async () => {
  const w = world({ sharedFailed: true, recoveryFailed: true });
  const failure = await capacityCleanup(w.state, w.run, () => Promise.resolve()).catch(
    (e: unknown) => (e instanceof Error ? e.message : ''),
  );
  expect(failure).toContain('command-failed');
  expect(failure).toContain('recovery');
  expect(failure).not.toContain(w.secret);
  expect(w.events.filter((x) => x === 'shared')).toHaveLength(1);
});
it('never acts on an unconfirmed lingering driver or starts concurrent deployment teardown', async () => {
  const w = world({ lingering: true, foreign: true });
  const calls: string[] = [];
  await expect(
    capacityCleanup(w.state, w.run, () => {
      calls.push('retired');
      return Promise.resolve();
    }),
  ).rejects.toThrow('unsettled');
  expect(w.events.some((x) => x.startsWith('stop:'))).toBe(false);
  expect(calls).toEqual([]);
});
it('stops a lingering owned driver by exact ID before recovery but never accepts its output', async () => {
  const w = world({ lingering: true });
  await expect(w.run()).rejects.toThrow();
  expect(w.events).toContain('stop:' + '4'.repeat(64));
  expect(w.state.settled).toBe(true);
  expect(w.events).toContain('cleanup');
});
it('keeps both the original and cleanup failures with no untrusted details', async () => {
  const w = world({ failed: true, recoveryFailed: true });
  const message = await capacityCleanup(w.state, w.run, () => Promise.reject(Error(w.secret))).then(
    () => '',
    (e: unknown) => (e instanceof Error ? e.message : ''),
  );
  expect(message).toContain('command-failed');
  expect(message).toContain('recovery');
  expect(message).toContain('retain-deployment');
  expect(message).not.toContain('teardown');
  expect(message).not.toContain(w.secret);
});

it('keeps the original platform pin when starting the first scenario', async () => {
  const w = world({ changedPlatform: true });
  await expect(w.run()).rejects.toThrow('platform-changed');
  expect(w.events).toEqual([]);
});

it.each([
  ['levels', { failed: true, recoveryFailed: true }],
  ['crash', { crashFailed: true, recoveryFailed: true }],
  ['shared', { sharedFailed: true, recoveryFailed: true }],
  ['levels', { failed: true, conflictingLimit: true }],
  ['levels', { failed: true, partial: true, changedRecovery: true }],
  ['levels', { failed: true, residual: true }],
  ['levels', { corrupt: true }],
  ['levels', { missing: true }],
] as const)(
  'retains original deployment and recovery files on unsettled %s %#',
  async (mode, fault) => {
    const w = world(fault);
    const file = join(w.dir, 'capacity-' + mode, mode + '.json');
    const retire = () => {
      rmSync(w.dir, { recursive: true });
      return Promise.resolve();
    };
    await expect(capacityCleanup(w.state, w.run, retire)).rejects.toThrow('retain-deployment');
    expect(w.state).toMatchObject({ settled: true, employeesSettled: false });
    expect(existsSync(w.dir)).toBe(true);
    if (!('missing' in fault)) expect(existsSync(file)).toBe(true);
    expect(w.events.filter((event) => event === 'placeholder').length).toBeGreaterThanOrEqual(1);
    expect(w.events.filter((event) => event === mode)).toHaveLength(1);
  },
);
it('rechecks every recorded resource after a partial registration rescue before allowing teardown', async () => {
  const w = world({ failed: true, partial: true });
  const retire = () => {
    w.events.push('retire');
    return Promise.resolve();
  };
  await expect(capacityCleanup(w.state, w.run, retire)).rejects.toThrow('command-failed');
  expect(w.events).toEqual(['real', 'levels', 'placeholder', 'cleanup', 'network', 'retire']);
  expect(w.state.employeesSettled).toBe(true);
});
it('retains original command and teardown failures when successful rescue allows teardown', async () => {
  const w = world({ failed: true });
  const message = await capacityCleanup(w.state, w.run, () => Promise.reject(Error(w.secret))).then(
    () => '',
    (e: unknown) => (e instanceof Error ? e.message : ''),
  );
  expect(message).toContain('command-failed');
  expect(message).toContain('teardown');
  expect(message).not.toContain(w.secret);
});
