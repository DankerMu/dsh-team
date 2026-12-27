import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { offline, useOfflineLanes } from './vps-lane-offline-fixture.ts';
import { readCleanupJournal } from './docker-cleanup.ts';
import { ROLES } from '../../scripts/vps-lane-build.mjs';
import { diskRefusal, scpAttempt, stepReason } from '../../scripts/vps-lane-record.mjs';
import { ownedLeftovers } from '../../scripts/vps-lane-remote.mjs';
import {
  CASE_MS,
  dockerCalls,
  expectNoRemoteMutation,
  interrupt,
  isLocalImageCall,
  ownImages,
  passed,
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

const runId = '11111111-2222-4333-8444-555555555555';
const ownership = { 'dsh-team.test-run': runId };
const target = { kind: 'network', name: 'dsh-team-sample', ownership };
const row = (value: unknown) => JSON.stringify(value);
const sibling = { ...target, name: 'dsh-team-valid' };
const valid = row({ runId, target: sibling, extra: '字' });
const limit = valid + ' '.repeat(1_048_576 - Buffer.byteLength(valid));

it.each([
  ['missing target', [row({ runId })]],
  ['missing kind', [row({ runId, target: { name: target.name, ownership } })]],
  ['missing name', [row({ runId, target: { kind: target.kind, ownership } })]],
  ['missing ownership', [row({ runId, target: { kind: target.kind, name: target.name } })]],
  [
    'bad run or ownership',
    [
      row({ runId: 'd', target }),
      row({ target }),
      row({ runId, target: { ...target, ownership: {} } }),
      row({ runId, target: { ...target, ownership: { external: 'ignored' } } }),
      row({ runId, target: { ...target, ownership: { 'dsh-team.test-run': 'x'.repeat(81) } } }),
    ],
  ],
  [
    'bad kind or name',
    [
      ...['rm', 'secret', null].map((kind) => row({ runId, target: { ...target, kind } })),
      ...['other', '--help', 'dsh-team-', 12].map((name) =>
        row({ runId, target: { ...target, name } }),
      ),
    ],
  ],
  ['invalid entry or JSON', ['null', '{', row({ runId, target: null })]],
] as const)(
  'fence rejects %s without inspecting invalid rows or dropping valid siblings',
  async (_reason, bad) => {
    const lane = await fixture();
    const file = join(lane.state, 'custody.jsonl');
    for (const line of bad) {
      await writeFile(file, line);
      expect(() => readCleanupJournal(file)).toThrow();
    }
    await writeFile(
      file,
      [
        row({ runId, target: { ...target, kind: 'container', name: 'dsh-team-case-1' } }),
        ...bad,
        valid,
        valid,
        row({ runId, target: { ...target, kind: 'image', name: 'dsh-team-untagged' } }),
        row({ runId, target: { ...target, kind: 'volume', name: 'dsh-team-volume-1' } }),
      ].join('\n'),
    );
    const result = await run(lane, 'mixed');
    const record = summary(lane, 'mixed');
    expect(result.status).toBe(1);
    expect(record.failed).toEqual(['fence-registered-targets']);
    const after: unknown = JSON.parse(
      readFileSync(join(lane.runDir('mixed'), 'host-after.json'), 'utf8'),
    );
    const journal = join(
      lane.remote,
      '.local/share/dsh-team/docker-verification',
      String(record.custody?.invocation),
      'resources.jsonl',
    );
    expect(after).toMatchObject({
      registeredTargets: 4,
      registeredPresent: [['journal', journal, 'malformed']],
    });
    expect(
      dockerCalls(lane).filter((args) => args[1] === 'inspect' && !isLocalImageCall(args)),
    ).toEqual([
      ['container', 'inspect', '--', 'dsh-team-case-1'],
      ['network', 'inspect', '--', 'dsh-team-valid'],
      ['image', 'inspect', '--', 'dsh-team-untagged:latest'],
      ['volume', 'inspect', '--', 'dsh-team-volume-1'],
    ]);
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

it.each(['at-limit', 'overflow', 'directory'])(
  'fence and cleanup require regular journals of at most 1 MiB (%s)',
  async (variant) => {
    const refused = variant !== 'at-limit';
    const lane = await fixture();
    await lane.scenario((s) => {
      s.deployTargets = [];
    });
    const file = join(lane.state, 'custody.jsonl');
    if (variant === 'directory') {
      await mkdir(join(lane.state, 'journal-directory'));
      expect(() => readCleanupJournal(lane.state)).toThrow();
    } else {
      await writeFile(file, limit + (refused ? ' ' : ''));
      if (refused) expect(() => readCleanupJournal(file)).toThrow('Cleanup journal exceeds bound');
      else expect(readCleanupJournal(file)).toEqual([{ runId, target: sibling }]);
    }
    const result = await run(lane, 'bound');
    expect(result.status).toBe(refused ? 1 : 0);
    expect(summary(lane, 'bound').failed).toEqual(refused ? ['fence-registered-targets'] : []);
    const after: unknown = JSON.parse(
      readFileSync(join(lane.runDir('bound'), 'host-after.json'), 'utf8'),
    );
    expect(after).toMatchObject({
      registeredTargets: refused ? 0 : 1,
      registeredPresent: refused ? [['journal', expect.any(String), 'malformed']] : [],
    });
    expect(
      dockerCalls(lane).filter((args) => args[0] === 'network' && args[1] === 'inspect'),
    ).toEqual(refused ? [] : [['network', 'inspect', '--', sibling.name]]);
  },
  CASE_MS,
);

const offlineLane = useOfflineLanes();
const project = 'dsh-team-offline-0123abcd';
const compose = { 'com.docker.compose.project': project };
const platform = { kind: 'container', name: 'dsh-team-platform', ownership: compose };
const network = { kind: 'network', name: project + '_default', ownership: compose };
const composeTargets = [
  platform,
  { ...platform, name: 'dsh-team-documentserver' },
  { ...platform, name: 'dsh-team-documentserver-net' },
  network,
];
const wrongCompose = [
  { ...platform, ownership: { 'com.docker.compose.project': project.toUpperCase() } },
  { ...platform, ownership: { 'com.docker.compose.project': project + 'a' } },
  { ...platform, ownership: { 'com.docker.compose.project': 'dsh-team-offline-0123ABCd' } },
  { ...platform, ownership: { 'com.docker.compose.project': 123 } },
  { ...platform, ownership: { 'com.docker.compose.service': project } },
  { ...platform, ownership: { ...compose, ...ownership } },
  { ...platform, name: 'dsh-team-other' },
  { ...network, name: 'dsh-team-offline-1234abcd_default' },
  { ...network, kind: 'container' },
  { ...platform, kind: 'volume' },
  { ...platform, kind: 'image' },
];

it.each(['offline', 'invalid', 'ordinary'])(
  'the offline Compose exception is restricted to installer registrations (%s)',
  async (variant) => {
    const lane = await offlineLane();
    const file = join(lane.state, 'custody.jsonl');
    for (const entry of composeTargets) {
      await writeFile(file, row({ runId, target: entry }));
      expect(() => readCleanupJournal(file)).toThrow('Invalid cleanup ownership');
    }
    const images = ['platform', 'user'].map((role) => ({
      kind: 'image',
      name: 'dsh-team-' + role + ':0123456789ab',
      ownership: { 'dsh-team.source-sha': 'a'.repeat(40) },
    }));
    const ordinary = variant === 'ordinary';
    const validOffline = variant === 'offline';
    await lane.scenario((s) => {
      s.offlineTargets = [...images, ...(validOffline ? composeTargets : wrongCompose)];
      s.deployTargets = composeTargets;
      if (ordinary) s.statuses = [passed(lane.sha)];
    });
    await writeFile(file, composeTargets.map((target) => row({ runId, target })).join('\n'));
    const result = ordinary ? await run(lane, 'project') : await offline(lane, 'project', '-');
    expect(result.status).toBe(validOffline ? 0 : 1);
    const record = summary(lane, 'project');
    expect(record.failed).toEqual(validOffline ? [] : ['fence-registered-targets']);
    const after: unknown = JSON.parse(
      readFileSync(join(lane.runDir('project'), 'host-after.json'), 'utf8'),
    );
    const bad = ['journal', expect.any(String), 'malformed'];
    expect(after).toMatchObject({
      registeredPresent: ordinary ? [bad, bad] : validOffline ? [] : [bad],
    });
    const calls = dockerCalls(lane).filter(
      (args) => args[1] === 'inspect' && !isLocalImageCall(args),
    );
    const observed = ordinary ? [] : validOffline ? [...images, ...composeTargets] : images;
    expect(calls).toEqual(observed.map(({ kind, name }) => [kind, 'inspect', '--', name]));
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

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
      ['journal', expect.stringMatching(/resources\.jsonl$/), 'malformed'],
      ['container', 'dsh-team-case-1', 'inspect-error', 'y'.repeat(200)],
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
  "refuses a remote disk short of twice this run's upload, after the build, before any remote write",
  async () => {
    const lane = await fixture();
    const verify = join(lane.remote, '.local/share/dsh-team/verify');
    await mkdir(join(verify, 'old-run-1234abcd'), { recursive: true });
    expect((await run(lane, 'sized')).status).toBe(0);
    // The upload of a passed run: every hashed file plus hashes.json; equal-length labels match it.
    const root = summary(lane, 'sized').remoteRoot;
    const hashes = JSON.parse(readFileSync(join(root, 'hashes.json'), 'utf8')) as object;
    const names = [...Object.keys(hashes), 'hashes.json'];
    const upload = names.reduce((sum, name) => sum + statSync(join(root, name)).size, 0);
    // 512 bytes short of the 10 GiB floor plus twice the upload: once the upload, or twice it
    // without the image archives, would fit.
    await lane.scenario((scenario) => {
      const extra = Math.floor((2 * upload - 512) / 1024);
      scenario.disk = { sizeKiB: 20 * KIB_PER_GIB, availableKiB: 10 * KIB_PER_GIB + extra };
    });

    const result = await run(lane, 'short');

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /^lane:vps: remote disk too low: ~\/\.local\/share\/dsh-team has 10\.0 GiB free of 20\.0 GiB; this run needs 0\.0 GiB of staging and must leave 10\.0 GiB \(10 GiB floor\) free; staging directories \(never removed by the lane\): old-run-1234abcd, sized-[a-f0-9]{8}\n$/,
    );
    expect(tools(lane, 'df').map(({ args }) => args)).toEqual([
      ['-Pk', '.local/share/dsh-team'],
      ['-Pk', '.local/share/dsh-team'],
    ]);
    expect(ownImages(lane)).toEqual([]);
    expect(tools(lane, 'scp')).toHaveLength(1);
    expect(existsSync(lane.runDir('short'))).toBe(false);
    expect(readdirSync(verify)).toHaveLength(2);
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
    expect(readFileSync(join(lane.runDir('expired'), 'summary.txt'), 'utf8')).toContain(
      'steps install=0 build=0 test:deploy=SIGTERM\n',
    );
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

it("names only SIGTERM as the unit bound's stop", () => {
  const stopped = { exit: null, signal: 'SIGTERM' };
  expect(stepReason('test:deploy', stopped)).toBe('signal SIGTERM (unit bound 3600 s)');
  expect(stepReason('build', { exit: null, signal: 'SIGKILL' })).toBe('signal SIGKILL');
  expect(stepReason('build', { exit: 1, signal: null })).toBe('exit 1');
  expect(stepReason('build', undefined)).toBe('no exit record');
});

it('allows three scp attempts, each bounded by what is left of the one deadline', () => {
  expect(scpAttempt({ made: 0, deadline: 5000, now: 0 })).toEqual({ timeout: 5000 });
  expect(scpAttempt({ made: 2, deadline: 5000, now: 4999 })).toEqual({ timeout: 1 });
  expect(scpAttempt({ made: 3, deadline: 5000, now: 0 })).toEqual({ stop: '3 attempts' });
  expect(scpAttempt({ made: 1, deadline: 5000, now: 5000 })).toEqual({ stop: '1 attempt' });
});

it(
  'uploads with the shared SSH options, retries a failed scp and cuts a hung one at the deadline',
  async () => {
    // The first scp fails at once; the second blocks until the 5 s transfer deadline kills it.
    const lane = await fixture({ transferMs: '5000' });
    await writeFile(join(lane.state, 'scp-fail'), '1');
    await writeFile(join(lane.state, 'scp-hang'), '');

    const result = await run(lane, 'deadline');
    const calls = tools(lane, 'scp');

    expect(result.status).toBe(1);
    expect(summary(lane, 'deadline').failure).toEqual({
      step: 'upload',
      reason: 'spawnSync scp ETIMEDOUT (2 attempts)',
    });
    expect(calls).toHaveLength(2);
    for (const { args } of calls) {
      expect(args.slice(0, 7)).toEqual([
        '-q',
        ...['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=30'],
      ]);
      expect(args.filter((arg) => arg.startsWith('BatchMode'))).toHaveLength(1);
    }
    expect(result.stdout).toContain('upload failed (1/3), retrying: lost connection\n');
    expect(result.stdout).not.toContain('upload failed (2/3)');
  },
  CASE_MS,
);

type World = Awaited<ReturnType<typeof fixture>>;

/** Nothing of a refused or interrupted run is left: run directory, image tags, upload, staging. */
function expectNothingLeft(lane: World, label: string) {
  expect(existsSync(lane.runDir(label))).toBe(false);
  expect(ownImages(lane)).toEqual([]);
  expect(tools(lane, 'scp')).toEqual([]);
  expect(existsSync(join(lane.remote, '.local/share/dsh-team/verify'))).toBe(false);
}

it(
  'checks gzip layers from one extraction of each saved archive',
  async () => {
    const lane = await fixture({ gzipLayers: 'whole' });

    const result = await run(lane, 'gzip');
    const reads = (role: string) =>
      tools(lane, 'tar').filter(({ args }) => args.includes(`${role}-image.tar`)).length;

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(ROLES.map(reads)).toEqual([1, 0, 1]);
  },
  CASE_MS,
);

it(
  'refuses a saved layer tar cannot list, naming its role and blob, before any upload',
  async () => {
    const lane = await fixture({ gzipLayers: 'truncated' });

    const result = await run(lane, 'cut');

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /^lane:vps: saved layer unreadable: platform blob sha256:[a-f0-9]{64}: \S/,
    );
    expectNothingLeft(lane, 'cut');
  },
  CASE_MS,
);

const held = (lane: World, name: string) => existsSync(join(lane.state, name));
// A held fake build outlives its lane by at most its 20 s hold; CASE_MS leaves room for it.
const SETTLE_MS = 30_000;
/** Polls `ready` every 20 ms, failing after SETTLE_MS; a terminated held build ends this way. */
async function until(ready: () => boolean) {
  for (let waited = 0; !ready(); waited += 20) {
    if (waited > SETTLE_MS) throw new Error('condition not reached');
    await delay(20);
  }
}
const before = (signal: string, label: string) =>
  `lane:vps: interrupted by ${signal} before upload; this run's images and build directory removed, label ${label} is free\n`;

it(
  'a SIGINT during the build stops every build child before removing its tags, then the run',
  async () => {
    const lane = await fixture();
    await lane.scenario((scenario) => {
      scenario.buildHold = { role: 'user', linger: 2 };
    });

    const result = await interrupt(lane, 'stopped', {
      signal: 'SIGINT',
      when: () => held(lane, 'build-held') && ownImages(lane).length === 2,
    });
    await until(() => !held(lane, 'build-terminated') || held(lane, 'build-closed'));

    expect(result.stderr).toBe(before('SIGINT', 'stopped'));
    expect(result.status).toBe(130);
    expect(held(lane, 'build-terminated')).toBe(true);
    expectNothingLeft(lane, 'stopped');
  },
  CASE_MS,
);

it(
  'a SIGINT pnpm forwards right after the process-group Ctrl-C is the same interrupt',
  async () => {
    const lane = await fixture();
    await lane.scenario((scenario) => {
      scenario.buildHold = { role: 'user', linger: 2 };
    });
    const signal = 'SIGINT';

    const result = await interrupt(
      lane,
      'doubled',
      { signal, group: true, when: () => held(lane, 'build-held') && ownImages(lane).length === 2 },
      { signal, when: () => true },
    );

    expect(result.stderr).toBe(before('SIGINT', 'doubled'));
    expect(result.status).toBe(130);
    expectNothingLeft(lane, 'doubled');
  },
  CASE_MS,
);

// The lane's window in which a repeated signal is the same interrupt, plus a margin.
const REPEAT_MS = 1000 + 200;

it(
  'a second SIGINT more than 1 s after the first keeps its default action and ends the lane',
  async () => {
    const lane = await fixture();
    await lane.scenario((scenario) => {
      scenario.buildHold = { role: 'user', linger: 20 };
    });
    const signal = 'SIGINT';
    // When the first signal was sent; the second waits for the window to pass.
    let first = Infinity;
    const building = () => held(lane, 'build-held') && ownImages(lane).length === 2;

    const result = await interrupt(
      lane,
      'twice',
      { signal, when: () => building() && (first = Date.now()) > 0 },
      { signal, when: () => held(lane, 'build-terminated') && Date.now() - first > REPEAT_MS },
    );
    await writeFile(join(lane.state, 'build-release'), '');
    await until(() => !held(lane, 'build-terminated') || held(lane, 'build-closed'));

    expect(result.signal).toBe('SIGINT');
    expect(summary(lane, 'twice').state).toBe('running');
  },
  CASE_MS,
);

it.each([
  ['SIGHUP to the process group kills', 'printf', 'SIGHUP', true, 129],
  ['SIGINT to the lane alone outlasts', 'df -Pk', 'SIGINT', false, 130],
  ['SIGTERM to the lane alone outlasts', 'printf', 'SIGTERM', false, 143],
] as const)(
  'a %s a remote query before the upload and removes the run',
  async (_name, query, signal, group, status) => {
    const lane = await fixture();
    await writeFile(join(lane.state, 'ssh-delay'), `${group ? '20' : '5'} ${query}`);

    const result = await interrupt(lane, 'query', {
      signal,
      group,
      when: () => !held(lane, 'ssh-delay'),
    });

    expect(result.stderr).toBe(before(signal, 'query'));
    expect(result.status).toBe(status);
    expectNothingLeft(lane, 'query');
  },
  CASE_MS,
);

it.each([
  ['the staging mkdir', 'ssh-delay', '5 umask 077', ' prepare ', 0, '1'],
  ['the upload', 'scp-delay', '5', ' prepare ', 1, '1'],
  ['the step record read', 'ssh-delay', '5 steps.jsonl', ' launch ', 1, '1'],
  // A long poll interval: only an abortable wait lets the lane notice the signal.
  ['a running unit', '', '', ' launch ', 1, '600000'],
] as const)(
  'a SIGINT during %s after the remote start marks the run failed and stops nothing remote',
  async (_name, holdFile, holdText, absent, scps, interval) => {
    const lane = await fixture({ interval });
    if (holdFile) await writeFile(join(lane.state, holdFile), holdText);
    await lane.scenario((scenario) => {
      scenario.hang = holdFile ? {} : { install: 8 };
    });

    const result = await interrupt(lane, 'late', {
      signal: 'SIGINT',
      when: (stdout) =>
        holdFile
          ? !held(lane, holdFile)
          : stdout.includes(' in user unit ') && held(lane, 'hanging'),
    });
    const recorded = summary(lane, 'late');

    expect(result.stderr).toBe(
      `lane:vps: interrupted by SIGINT after the remote start; summary marked failed, nothing remote stopped (staging ${recorded.remoteRoot})\n`,
    );
    expect(result.status).toBe(130);
    expect(recorded.state).toBe('failed');
    expect(recorded.failure).toEqual({
      step: 'interrupted',
      reason: 'SIGINT; remote units and custody keep running',
    });
    expect(sshCommands(lane).filter((command) => command.includes(absent))).toEqual([]);
    expect(tools(lane, 'scp')).toHaveLength(scps);
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);
