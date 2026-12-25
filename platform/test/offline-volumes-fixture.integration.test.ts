import { expect, it } from 'vitest';
import { localVolume, serverMounts } from './offline-volume-inspect-fixture.ts';
import type { DockerCommand, DockerCommandResult } from './docker-command.ts';
import { OfflineVolumes } from './offline-volumes-fixture.ts';

const PROJECT = 'dsh-team-offline-abcdef00';
const DS = 'dsh-team-documentserver';
const first = 'a'.repeat(64);
const second = 'b'.repeat(64);
const names = serverMounts().map((m) => m.Name);
const one = names[0] ?? '';
const success = (stdout = ''): DockerCommandResult => ({ status: 0, stdout, stderr: '' });
const absent = (kind: string, name: string): DockerCommandResult => ({
  status: 1,
  stdout: '',
  stderr: `Error response from daemon: No such ${kind}: ${name}`,
});

function world() {
  const calls: string[][] = [];
  const volumes = new Map<string, Record<string, unknown>>();
  const server = {
    id: first,
    name: '/' + DS,
    project: PROJECT,
    service: 'documentserver',
    present: true,
    mounts: serverMounts(),
  };
  const populate = () => {
    for (const name of names)
      volumes.set(name, localVolume(name, { 'com.docker.volume.anonymous': '' }));
  };
  const options = {
    inUse: false,
    auto: false,
    removeFails: false,
    inconsistent: false,
    retain: false,
    unknown: false,
    failedLookup: false,
  };
  const serverInspect = (args: readonly string[], name: string) => {
    if (!server.present || (name !== DS && name !== server.id)) return absent('container', name);
    if (args[3]?.includes('index .Config.Labels') && !args[3].startsWith('['))
      return success(args[3].includes('service') ? server.service : server.project);
    const id = name === DS || !options.inconsistent ? server.id : second;
    return success(
      JSON.stringify([id, server.name, server.project, server.service, server.mounts]),
    );
  };
  const refusal = { status: 1, stdout: '', stderr: 'private' };
  const volume = (args: readonly string[], name: string) => {
    if (args[1] === 'ls') return success([...volumes.keys()].join('\n'));
    if (args[1] === 'inspect') {
      if (options.failedLookup && args.length === 3) return refusal;
      return volumes.has(name)
        ? success(JSON.stringify(volumes.get(name)))
        : absent('volume', name);
    }
    if (args[1] === 'rm' && args.length === 3) {
      if (options.removeFails) return refusal;
      if (!options.retain) volumes.delete(name);
      return success();
    }
    throw new Error('unexpected volume request');
  };
  const command: DockerCommand = (args) => {
    calls.push([...args]);
    const [kind, verb] = args;
    const name = args.at(-1) ?? '';
    if (kind === 'volume') return volume(args, name);
    if (kind === 'container' && verb === 'inspect') return serverInspect(args, name);
    if (kind === 'container' && verb === 'rm' && name === server.id) {
      server.present = false;
      if (options.auto) volumes.clear();
      return success();
    }
    if (kind === 'ps' && args.includes('--all') && args.includes('--filter'))
      return options.unknown
        ? refusal
        : success(options.inUse && args.includes('volume=' + one) ? 'another-container' : '');
    throw new Error('unexpected request');
  };
  const start = () => {
    const tracked = new OfflineVolumes(command, PROJECT);
    populate();
    return tracked;
  };
  const retire = (tracked: OfflineVolumes) => {
    const failures: unknown[] = [];
    tracked.cleanup(
      [{ kind: 'container', name: DS, ownership: { 'com.docker.compose.project': PROJECT } }],
      'run',
      failures,
    );
    return failures;
  };
  const removed = () => calls.filter(([kind, verb]) => kind === 'volume' && verb === 'rm');
  return { command, calls, volumes, server, options, start, retire, removed };
}

it.each([true, false])(
  'checks exact absence and retires only proved residue after a replacement, auto=%s',
  (auto) => {
    const w = world();
    const tracked = w.start();
    tracked.observe();
    w.server.id = second;
    w.options.auto = auto;

    const failures = w.retire(tracked);

    expect(failures).toEqual([]);
    expect(w.calls).toContainEqual(['container', 'rm', '--force', '--volumes', second]);
    expect(w.removed()).toEqual(auto ? [] : names.map((name) => ['volume', 'rm', name]));
    for (const name of names) expect(w.calls).toContainEqual(['volume', 'inspect', name]);
    expect(w.volumes.size).toBe(0);
  },
);

it('can retire the captured volumes after the server disappears on an error path', () => {
  const w = world();
  const tracked = w.start();
  tracked.observe();
  w.server.present = false;

  expect(w.retire(tracked)).toEqual([]);
  expect(w.removed().length).toBe(3);
});

it('does not adopt a pre-existing volume or any difference without mount provenance', () => {
  const w = world();
  w.volumes.set(one, {});
  const tracked = w.start();
  w.volumes.set('unrelated', {});

  expect(() => tracked.observe()).toThrow();
  expect(w.retire(tracked).length).toBeGreaterThan(0);
  expect(w.removed()).toEqual([]);
  expect(w.server.present).toBe(true);
});

it.each([
  'project',
  'service',
  'id',
  'name',
  'renamed',
  'path',
  'count',
  'type',
  'driver',
  'read-only',
  'not anonymous',
])('refuses authority when the %s does not match', (fault) => {
  const w = world();
  const tracked = w.start();
  const mount = w.server.mounts[0];
  if (!mount) throw new Error('missing fixture mount');
  if (fault === 'project') w.server.project = 'other';
  if (fault === 'service') w.server.service = 'platform';
  if (fault === 'name') w.server.name = '/other';
  if (fault === 'id') w.server.id = 'short';
  if (fault === 'renamed') w.options.inconsistent = true;
  if (fault === 'path') mount.Destination = '/unexpected';
  if (fault === 'count') w.server.mounts.pop();
  if (fault === 'type') mount.Type = 'bind';
  if (fault === 'driver') mount.Driver = 'other';
  if (fault === 'read-only') mount.RW = false;
  if (fault === 'not anonymous') w.volumes.set(one, { ...w.volumes.get(one), Labels: {} });
  expect(() => tracked.observe()).toThrow();
  expect(w.retire(tracked).length).toBeGreaterThan(0);
  expect(w.removed()).toEqual([]);
  expect(w.server.present).toBe(true);
});

it.each([
  { CreatedAt: '2026-12-25T12:00:01+08:00' },
  { Driver: 'remote' },
  { Scope: 'global' },
  { Name: second },
  { Labels: {} },
  { Labels: { 'com.docker.volume.anonymous': '', foreign: '1' } },
  { Mountpoint: '/another' },
  { Options: { device: '/foreign' } },
])('preserves an unrecognizable or replaced volume %#', (change) => {
  const w = world();
  const tracked = w.start();
  tracked.observe();
  w.server.present = false;
  w.volumes.set(one, { ...w.volumes.get(one), ...change });

  expect(w.retire(tracked).length).toBeGreaterThan(0);
  expect(w.removed()).not.toContainEqual(['volume', 'rm', one]);
  expect(w.volumes.has(one)).toBe(true);
});

it.each(['inUse', 'removeFails', 'retain', 'unknown', 'failedLookup'] as const)(
  'fails closed on %s without force or erasing evidence',
  (fault) => {
    const w = world();
    const tracked = w.start();
    tracked.observe();
    w.options[fault] = true;

    expect(w.retire(tracked).length).toBeGreaterThan(0);
    if (['inUse', 'unknown', 'failedLookup'].includes(fault))
      expect(w.removed()).not.toContainEqual(['volume', 'rm', one]);
    expect(w.removed().every((args) => args.length === 3)).toBe(true);
    expect(w.volumes.has(one)).toBe(true);
  },
);

it('keeps both generations when a replacement has different anonymous mounts', () => {
  const w = world();
  const tracked = w.start();
  tracked.observe();
  w.server.id = second;
  const fresh = ['6', '7', '8'].map((digit) => digit.repeat(64));
  for (const [i, mount] of w.server.mounts.entries()) {
    const name = fresh[i] ?? '';
    mount.Name = name;
    mount.Source = '/vol/' + name;
    w.volumes.set(name, localVolume(name, { 'com.docker.volume.anonymous': '' }, 2));
  }
  tracked.observe();
  w.server.present = false;

  expect(w.retire(tracked)).toEqual([]);
  expect(w.removed()).toEqual([...names, ...fresh].map((name) => ['volume', 'rm', name]));
});

it('retains residue if the registered cleanup target disappeared', () => {
  const w = world();
  const tracked = w.start();
  tracked.observe();
  w.server.present = false;
  const failures: unknown[] = [];

  tracked.cleanup([], 'run', failures);

  expect(failures.length).toBeGreaterThan(0);
  expect(w.removed()).toEqual([]);
});

it('refuses a changed inventory between retirement and reinstall', () => {
  const w = world();
  const tracked = w.start();
  tracked.observe();
  expect(w.retire(tracked)).toEqual([]);
  w.volumes.set('foreign', {});

  expect(() => {
    tracked.prepareReinstall();
  }).toThrow('volume inventory changed');
  expect(w.volumes.has('foreign')).toBe(true);
});

it('captures a partial installation on a failure before its first health check', () => {
  const w = world();
  const tracked = w.start();

  expect(w.retire(tracked)).toEqual([]);
  expect(w.removed()).toEqual(names.map((name) => ['volume', 'rm', name]));
});
