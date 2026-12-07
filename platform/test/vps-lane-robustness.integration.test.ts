import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { diskRefusal } from '../../scripts/vps-lane-record.mjs';
import { ownedLeftovers } from '../../scripts/vps-lane-remote.mjs';
import {
  CASE_MS,
  dockerCalls,
  expectNoRemoteMutation,
  isLocalImageCall,
  ownImages,
  pnpmCalls,
  run,
  sshCommands,
  summary,
  tools,
  useLanes,
} from './vps-lane-fixture.ts';

const fixture = useLanes();
const EMPTY = { containers: [], volumes: [], networks: [], images: [], labelledImages: [] };
const LEFTOVER = '(the fence would fail; the lane removes nothing)';
const KIB_PER_GIB = 1024 ** 2;
const GIB = 1024 ** 3;
/** `df -Pk` output for a disk of `size` GiB with `free` KiB available, then staging names. */
const df = (size: number, free: number, ...staging: string[]) =>
  [
    'Filesystem 1024-blocks Used Available Capacity Mounted on',
    `/dev/vda1 ${String(size * KIB_PER_GIB)} ${String(size * KIB_PER_GIB - free)} ${String(free)} 50% /`,
    ...staging,
    '',
  ].join('\n');

it(
  'fence keeps an inspect error with its stderr tail, an unknown kind, and finds an untagged image absent',
  async () => {
    const lane = await fixture();
    await lane.scenario((scenario) => {
      scenario.targets.push(
        { kind: 'image', name: 'dsh-team-image-1' },
        { kind: 'secret', name: 'dsh-team-secret-1' },
      );
      scenario.hostAfter.inspectErrors = {
        'dsh-team-case-1': `${'x'.repeat(100)}${'y'.repeat(200)}`,
      };
    });

    const result = await run(lane, 'absence');
    const after = JSON.parse(
      readFileSync(join(lane.runDir('absence'), 'host-after.json'), 'utf8'),
    ) as { registeredPresent: string[][] };

    expect(result.status).toBe(1);
    expect(after.registeredPresent).toEqual([
      ['container', 'dsh-team-case-1', 'inspect-error', 'y'.repeat(200)],
      ['secret', 'dsh-team-secret-1', 'inspect-error', 'Error: No such secret: dsh-team-secret-1'],
    ]);
  },
  CASE_MS,
);

it(
  'refuses a host holding owned resources before any build, upload or remote write',
  async () => {
    const lane = await fixture();
    await lane.scenario((scenario) => {
      for (const view of [scenario.hostBefore, scenario.hostAfter]) {
        view.volumes.push('dsh-team-leftover');
        view.activeUnits.push('dsh-team-ci-1-run.service loaded active running CI run');
      }
    });

    const result = await run(lane, 'leftover');

    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      `lane:vps: host has owned resources before the run: volumes dsh-team-leftover; activeUnits dsh-team-ci-1-run.service ${LEFTOVER}\n`,
    );
    expect(dockerCalls(lane).filter(isLocalImageCall)).toEqual([]);
    expect(tools(lane, 'scp')).toEqual([]);
    expect(pnpmCalls(lane, 'install')).toBe(false);
    expect(existsSync(lane.runDir('leftover'))).toBe(false);
    expect(existsSync(join(lane.remote, '.local/share/dsh-team/verify'))).toBe(false);
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

it(
  'refuses the run when the remote owned-resource listing fails, never reading it as empty',
  async () => {
    const lane = await fixture();
    await writeFile(join(lane.state, 'ssh-fail'), "100000 'docker' 'volume' 'ls'");

    const result = await run(lane, 'unlisted');

    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      'lane:vps: remote owned-resource check failed: ssh: connect to host giap-vps port 22: Operation timed out\n',
    );
    expect(dockerCalls(lane).filter(isLocalImageCall)).toEqual([]);
    expect(tools(lane, 'scp')).toEqual([]);
    expect(existsSync(lane.runDir('unlisted'))).toBe(false);
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

it(
  'prepare refuses owned resources that appear after the precheck, before unpacking anything',
  async () => {
    const lane = await fixture();
    await lane.scenario((scenario) => {
      scenario.hostUploaded = { ...scenario.hostBefore, volumes: ['dsh-team-leftover'] };
    });

    const result = await run(lane, 'late');
    const { failure, remoteRoot } = summary(lane, 'late');
    const before = JSON.parse(readFileSync(join(remoteRoot, 'host-before.json'), 'utf8')) as {
      ownedInventory: { volumes: string[] };
    };

    expect(result.status).toBe(1);
    expect(failure).toEqual({
      step: 'prepare',
      reason: `vps-lane-remote: host has owned resources before the run: volumes dsh-team-leftover ${LEFTOVER}`,
    });
    expect(before.ownedInventory.volumes).toEqual(['dsh-team-leftover']);
    for (const name of ['source', 'layouts', 'images.json'])
      expect(existsSync(join(remoteRoot, name))).toBe(false);
    expect(pnpmCalls(lane, 'install')).toBe(false);
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

it('counts an owned kind that is no list as unreadable, never as empty', () => {
  const owned = { ...EMPTY, activeUnits: 'dsh-team-x' };
  expect(ownedLeftovers({ ownedInventory: owned })).toEqual(['activeUnits unreadable']);
  expect(ownedLeftovers({ ownedInventory: { ...EMPTY, activeUnits: [] } })).toEqual([]);
});

it('refuses staging that would leave less than max(10 GiB, 15%) free, at the exact edge', () => {
  const floor = 'must leave 10.0 GiB (10 GiB floor) free';
  // A 1000 GiB disk keeps 150 GiB: 100 GiB free refuses although the 10 GiB floor alone would pass.
  expect(diskRefusal(df(1000, 100 * KIB_PER_GIB), 0)).toContain(
    'has 100.0 GiB free of 1000.0 GiB; this run needs 0.0 GiB of staging and must leave 150.0 GiB (15%) free',
  );
  // Staging is twice the upload: 1 GiB uploaded needs exactly 2 GiB above the 10 GiB floor.
  expect(diskRefusal(df(20, 12 * KIB_PER_GIB), GIB)).toBeNull();
  expect(diskRefusal(df(20, 12 * KIB_PER_GIB - 1), GIB)).toContain(floor);
  expect(diskRefusal('Filesystem 1024-blocks Used Available Capacity Mounted on\n', 0)).toBe(
    'remote disk check failed: unparseable df output',
  );
  const names = Array.from({ length: 12 }, (_, at) => `pr${String(at)}-a-1a2b3c4d`);
  expect(diskRefusal(df(20, KIB_PER_GIB, ...names), 0)).toBe(
    `remote disk too low: ~/.local/share/dsh-team has 1.0 GiB free of 20.0 GiB; this run needs 0.0 GiB of staging and ${floor}; staging directories (never removed by the lane): ${names.slice(0, 10).join(', ')}, … (2 more)`,
  );
});

it(
  'refuses a remote disk too low for this run after the build, before any remote write',
  async () => {
    const lane = await fixture();
    const verify = join(lane.remote, '.local/share/dsh-team/verify');
    await mkdir(join(verify, 'old-run-1234abcd'), { recursive: true });
    await lane.scenario((scenario) => {
      scenario.disk = { sizeKiB: 80 * KIB_PER_GIB, availableKiB: 6 * KIB_PER_GIB };
    });

    const result = await run(lane, 'full');

    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      'lane:vps: remote disk too low: ~/.local/share/dsh-team has 6.0 GiB free of 80.0 GiB; this run needs 0.0 GiB of staging and must leave 12.0 GiB (15%) free; staging directories (never removed by the lane): old-run-1234abcd\n',
    );
    expect(dockerCalls(lane).filter(isLocalImageCall)).not.toEqual([]);
    expect(ownImages(lane)).toEqual([]);
    expect(tools(lane, 'scp')).toEqual([]);
    expect(existsSync(lane.runDir('full'))).toBe(false);
    expect(readdirSync(verify)).toEqual(['old-run-1234abcd']);
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

it(
  'refuses the run when the remote disk check fails, never reading it as ample',
  async () => {
    const lane = await fixture();
    await writeFile(join(lane.state, 'ssh-fail'), '1 df -Pk');

    const result = await run(lane, 'nodisk');

    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      'lane:vps: remote disk check failed: ssh: connect to host giap-vps port 22: Operation timed out\n',
    );
    expect(tools(lane, 'scp')).toEqual([]);
    expect(existsSync(lane.runDir('nodisk'))).toBe(false);
  },
  CASE_MS,
);

/** Every systemd-run call's `-p` properties, in call order. */
const unitProperties = (lane: Awaited<ReturnType<typeof fixture>>) =>
  tools(lane, 'systemd-run').map(({ args }) =>
    args.flatMap((arg, at) => (args[at - 1] === '-p' ? [arg] : [])),
  );

it(
  'bounds the prep and deploy units; a deploy stopped at its bound records SIGTERM and fails',
  async () => {
    const lane = await fixture();
    await writeFile(join(lane.state, 'unit-expire'), '-deploy-');
    await lane.scenario((scenario) => {
      scenario.hang = { 'test:deploy': 10 };
    });

    const result = await run(lane, 'expired');
    const { failed, deploy, steps } = summary(lane, 'expired');

    expect(result.status).toBe(1);
    expect(unitProperties(lane)).toEqual([
      ['UMask=0022', 'RuntimeMaxSec=1800', 'TimeoutStopSec=90'],
      ['UMask=0022', 'RuntimeMaxSec=3600', 'TimeoutStopSec=90'],
    ]);
    expect(failed).toEqual(['deploy-exit']);
    expect(deploy?.exit).toBeNull();
    expect(steps.filter(({ step }) => step === 'test:deploy')).toEqual([
      expect.objectContaining({ exit: null, signal: 'SIGTERM' }),
    ]);
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

it(
  'names the signal and the bound when the prep unit is stopped at its bound',
  async () => {
    const lane = await fixture();
    await writeFile(join(lane.state, 'unit-expire'), '-prep-');
    await lane.scenario((scenario) => {
      scenario.hang = { install: 10 };
    });

    const result = await run(lane, 'slowprep');
    const { failure, steps } = summary(lane, 'slowprep');

    expect(result.status).toBe(1);
    expect(failure).toEqual({ step: 'install', reason: 'signal SIGTERM (unit bound 1800 s)' });
    expect(steps).toEqual([expect.objectContaining({ step: 'install', signal: 'SIGTERM' })]);
    expect(pnpmCalls(lane, 'build')).toBe(false);
  },
  CASE_MS,
);

it(
  'uploads with the shared SSH options and retries one failed scp',
  async () => {
    const lane = await fixture();
    await writeFile(join(lane.state, 'scp-fail'), '1');

    const result = await run(lane, 'retried');
    const calls = tools(lane, 'scp');

    expect(result.status).toBe(0);
    expect(calls).toHaveLength(2);
    for (const { args } of calls) {
      expect(args.slice(0, 7)).toEqual([
        '-q',
        ...['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=30'],
      ]);
      expect(args.filter((arg) => arg.startsWith('BatchMode'))).toHaveLength(1);
    }
    expect(result.stdout).toContain('upload failed (1/3), retrying: lost connection\n');
  },
  CASE_MS,
);

it(
  'stops uploading after three failed scp attempts',
  async () => {
    const lane = await fixture();
    await writeFile(join(lane.state, 'scp-fail'), '100');

    const result = await run(lane, 'unsent');

    expect(result.status).toBe(1);
    expect(summary(lane, 'unsent').failure).toEqual({
      step: 'upload',
      reason: 'lost connection (3 attempts)',
    });
    expect(tools(lane, 'scp')).toHaveLength(3);
    expect(sshCommands(lane).some((command) => command.includes(' prepare '))).toBe(false);
  },
  CASE_MS,
);

it(
  'gives every scp attempt only what is left of the one transfer deadline',
  async () => {
    // Each attempt sleeps 2 s, then fails: the second is cut at the 3 s deadline before its sleep ends.
    const lane = await fixture({ transferMs: '3000' });
    await writeFile(join(lane.state, 'scp-sleep'), '2');
    await writeFile(join(lane.state, 'scp-fail'), '100');

    const result = await run(lane, 'deadline');

    expect(result.status).toBe(1);
    expect(summary(lane, 'deadline').failure).toEqual({
      step: 'upload',
      reason: 'spawnSync scp ETIMEDOUT (2 attempts)',
    });
    expect(tools(lane, 'scp')).toHaveLength(2);
    expect(readFileSync(join(lane.state, 'scp-slept'), 'utf8')).toBe('\n');
  },
  CASE_MS,
);
