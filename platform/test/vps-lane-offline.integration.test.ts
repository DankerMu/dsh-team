import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { appendFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { stepReason } from '../../scripts/vps-lane-record.mjs';
import { PACK_FAILURE, writePackage } from './vps-lane-offline-fake.mjs';
import {
  MODEL_ENV,
  OFFLINE_ARGS,
  OFFLINE_TARGET,
  OFFLINE_TEST,
  OFFLINE_USAGE,
  offline,
  offlineSummary,
  summaryText,
  useOfflineLanes,
} from './vps-lane-offline-fixture.ts';
import type { OfflineLane } from './vps-lane-offline-fixture.ts';
import {
  CASE_MS,
  NODE_PIN,
  OTHER,
  expectNoRemoteMutation,
  pnpmCalls,
  post,
  sshCommands,
  tools,
} from './vps-lane-fixture.ts';
import type { LaneOptions, Scenario } from './vps-lane-fixture.ts';

const fixture = useOfflineLanes();
const PACKER = 'scripts/offline-pack.mjs';
// The existing lane's uploads, in its order (scripts/README.md § Parent-side VPS lane, step 3).
const UPLOADS = [
  'source.bundle',
  'user-image.tar',
  'platform-image.tar',
  'browser-image.tar',
  'lane.json',
  'vps-lane-remote.mjs',
  'docker-absence.mjs',
  'docker-proxy-environment.mjs',
  'trusted-docker-output.mjs',
];
// `-q` and the six SSH option words precede the files; the destination follows them.
const SCP_FILES = 7;

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const manifestDigest = (directory: string) =>
  sha256(readFileSync(join(directory, 'manifest.sha256')));
const packs = (lane: OfflineLane) => tools(lane, 'offline-pack').map((call) => call.args);
const unitBounds = (lane: OfflineLane) =>
  tools(lane, 'systemd-run').map((call) => call.args.find((a) => a.startsWith('RuntimeMaxSec=')));
const envNames = (lane: OfflineLane, step: string) =>
  JSON.parse(readFileSync(join(lane.state, `pnpm-${step}-env.json`), 'utf8')) as string[];
/** Every file below `directory` with its bytes, for an unchanged-tree check. */
const files = (directory: string) =>
  Object.fromEntries(
    readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => [
        join(entry.parentPath, entry.name),
        readFileSync(join(entry.parentPath, entry.name)),
      ]),
  );
/** An uncompressed tar of a package directory plus `extra` members, as the lane would upload. */
function packageTar(directory: string, output: string, extra: string[] = []) {
  const listed = readFileSync(join(directory, 'manifest.sha256'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(66));
  const members = [...listed, 'manifest.sha256', ...extra];
  const result = spawnSync('tar', ['-cf', output, '-C', directory, ...members], {
    env: { PATH: '/usr/bin:/bin', COPYFILE_DISABLE: '1' },
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`tar: ${result.stderr}`);
}
const tarMembers = (archive: string) =>
  spawnSync('tar', ['-tf', archive], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
    .stdout.split('\n')
    .filter(Boolean)
    .sort();
const listedPaths = (directory: string) =>
  readFileSync(join(directory, 'manifest.sha256'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(66));

interface Refusal {
  args: string[];
  message: string;
  status: number;
}

it.each<[string, (lane: OfflineLane) => Promise<Refusal> | Refusal, LaneOptions?]>([
  ['three arguments', (l) => ({ args: ['x', '-', l.sha], message: OFFLINE_USAGE, status: 2 }), {}],
  [
    'five arguments',
    (l) => ({ args: ['x', '-', l.sha, 'main', 'more'], message: OFFLINE_USAGE, status: 2 }),
  ],
  [
    'a label outside the grammar',
    (l) => ({ args: ['../x', '-', l.sha, 'main'], message: OFFLINE_USAGE, status: 2 }),
  ],
  [
    'a new sha that is not 40 lowercase hex',
    (l) => ({ args: ['x', '-', l.sha.slice(0, 7), 'main'], message: OFFLINE_USAGE, status: 2 }),
  ],
  [
    'an old sha that is neither - nor 40 lowercase hex',
    (l) => ({ args: ['x', l.old.toUpperCase(), l.sha, 'main'], message: OFFLINE_USAGE, status: 2 }),
  ],
  [
    'a branch named like an option',
    (l) => ({ args: ['x', '-', l.sha, '-main'], message: OFFLINE_USAGE, status: 2 }),
  ],
  [
    'an old sha that is no commit',
    (l) => ({
      args: ['x', OTHER, l.sha, 'main'],
      message: `${OTHER} is not a commit in this repository`,
      status: 1,
    }),
  ],
  [
    'an old sha equal to the new one',
    (l) => ({
      args: ['x', l.sha, l.sha, 'main'],
      message: `old and new packages would share dsh-team-${l.sha.slice(0, 12)}`,
      status: 1,
    }),
  ],
  [
    'an old sha sharing the first 12 digits of the new one',
    (l) => ({
      args: ['x', `${l.sha.slice(0, 12)}${'0'.repeat(28)}`, l.sha, 'main'],
      message: `old and new packages would share dsh-team-${l.sha.slice(0, 12)}`,
      status: 1,
    }),
  ],
  [
    'a branch not at the new sha',
    (l) => ({
      args: ['x', '-', l.old, 'main'],
      message: `branch main is not at ${l.old}`,
      status: 1,
    }),
  ],
  [
    'a new commit without an offline test, whatever the work tree holds',
    async (l) => {
      l.git('rm', '-q', OFFLINE_TEST);
      l.git('commit', '-q', '-m', 'drop');
      await mkdir(join(l.repo, 'platform/test'), { recursive: true });
      await writeFile(join(l.repo, OFFLINE_TEST), 'export {};\n');
      const sha = l.git('rev-parse', 'HEAD');
      return {
        args: ['x', '-', sha, 'main'],
        message: `new commit ${sha} has no platform/test/**/*.offline.test.ts`,
        status: 1,
      };
    },
  ],
  [
    'a missing pin at the new sha',
    (l) => ({
      args: ['x', '-', l.sha, 'main'],
      message: 'pin missing: pnpm in .tool-versions',
      status: 1,
    }),
    { toolVersions: `nodejs ${NODE_PIN}\n` },
  ],
])(
  'refuses %s with its fixed text, no pack, no remote call and no run directory',
  async (_name, refusal, options = {}) => {
    const lane = await fixture(options);
    const { args, message, status } = await refusal(lane);

    const result = await lane.lane('lane:vps:offline', args);

    expect(result.stderr).toBe(`lane:vps:offline: ${message}\n`);
    expect(result.status).toBe(status);
    expect(lane.calls()).toEqual([]);
    expect(existsSync(join(lane.repo, '.run'))).toBe(false);
  },
  CASE_MS,
);

it(
  'refuses a label whose run directory exists, leaving it as it was',
  async () => {
    const lane = await fixture();
    await mkdir(lane.runDir('taken'), { recursive: true });

    const result = await offline(lane, 'taken', '-');

    expect(result.stderr).toBe('lane:vps:offline: label taken already holds a unrecorded run\n');
    expect(result.status).toBe(1);
    expect(lane.calls()).toEqual([]);
    expect(readdirSync(lane.runDir('taken'))).toEqual([]);
  },
  CASE_MS,
);

it(
  'a two-commit run packs old then new, uploads both packages, runs the offline step and passes',
  async () => {
    const lane = await fixture();

    const result = await offline(lane, 'pass', lane.old);

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(packs(lane)).toEqual([
      [PACKER, lane.old],
      [PACKER, lane.sha],
    ]);
    const [oldDir, newDir] = [lane.packageDir(lane.old), lane.packageDir(lane.sha)];
    const [old12, new12] = [lane.old.slice(0, 12), lane.sha.slice(0, 12)];
    const recorded = offlineSummary(lane, 'pass');
    const root = recorded.remoteRoot;
    expect(recorded).toMatchObject({
      kind: 'offline',
      state: 'completed',
      head: lane.sha,
      old: lane.old,
      failed: [],
      packages: {
        new: { sha: lane.sha, manifestSha256: manifestDigest(newDir), reused: false },
        old: { sha: lane.old, manifestSha256: manifestDigest(oldDir), reused: false },
      },
      prepare: {
        verified: true,
        reported: { new: manifestDigest(newDir), old: manifestDigest(oldDir) },
      },
      offline: {
        exit: 0,
        reason: null,
        counts: [{ file: OFFLINE_TEST, passed: 2, failed: 0, skipped: 1 }],
      },
    });
    expect(recorded.steps.map(({ step, exit }) => [step, exit])).toEqual([
      ['install', 0],
      ['build', 0],
      ['test:offline', 0],
    ]);
    expect(unitBounds(lane)).toEqual(['RuntimeMaxSec=1800', 'RuntimeMaxSec=7200']);

    const [scp, ...more] = tools(lane, 'scp');
    expect(more).toEqual([]);
    const tars = [`package-${old12}.tar`, `package-${new12}.tar`];
    expect(scp?.args.slice(SCP_FILES, -1)).toEqual([...UPLOADS, ...tars, 'hashes.json']);
    const hashes = JSON.parse(readFileSync(join(root, 'hashes.json'), 'utf8')) as object;
    expect(Object.keys(hashes)).toEqual([...UPLOADS, ...tars]);
    for (const [tar, directory] of [
      [tars[0], oldDir],
      [tars[1], newDir],
    ] as const) {
      const uploaded = join(root, tar ?? '');
      expect(hashes).toHaveProperty([tar ?? ''], sha256(readFileSync(uploaded)));
      expect(tarMembers(uploaded)).toEqual([...listedPaths(directory), 'manifest.sha256'].sort());
    }
    const laneJson = JSON.parse(readFileSync(join(root, 'lane.json'), 'utf8')) as object;
    expect(laneJson).toMatchObject({ head: lane.sha, packages: { new: new12, old: old12 } });
    const packagesJson = join(root, 'packages.json');
    expect(JSON.parse(readFileSync(packagesJson, 'utf8'))).toEqual({
      new: join(root, 'packages', new12),
      old: join(root, 'packages', old12),
    });
    expect(JSON.parse(readFileSync(join(lane.state, 'offline-run.json'), 'utf8'))).toEqual({
      args: OFFLINE_ARGS,
      packages: packagesJson,
      // The fake pnpm reports its cwd resolved, as process.cwd() does.
      cwd: realpathSync(join(root, 'source')),
    });

    const commands = sshCommands(lane);
    expect(commands.filter((command) => command.includes("mjs' fence-offline '"))).toHaveLength(1);
    expect(commands.some((command) => command.includes("mjs' fence "))).toBe(false);
    expect(recorded.fence?.after.registeredTargets).toBe(1);
    const after = readFileSync(join(lane.runDir('pass'), 'host-after.json'), 'utf8');
    expect(after).toContain('"registeredPresent": []');
    expect(existsSync(newDir) && existsSync(oldDir)).toBe(true);
    expect(existsSync(join(lane.runDir('pass'), 'build'))).toBe(false);
    const text = summaryText(lane, 'pass');
    expect(text).toContain(`${OFFLINE_TEST} 2 passed, 0 failed, 1 skipped`);
    expect(text).toContain('criteria failed: none\nverdict PASS\n');
    for (const absent of ['test:docker', 'test:deploy', 'custody'])
      expect(text).not.toContain(absent);
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

it(
  'reuses an existing package its own import script accepts, never packing it again',
  async () => {
    const lane = await fixture();
    writePackage(lane.packageDir(lane.sha), lane.sha.slice(0, 12));

    const result = await offline(lane, 'reuse', '-');

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(packs(lane)).toEqual([]);
    const recorded = offlineSummary(lane, 'reuse');
    expect(recorded.packages).toEqual({
      new: expect.objectContaining({ sha: lane.sha, reused: true }) as object,
      old: null,
    });
    const root = recorded.remoteRoot;
    const new12 = lane.sha.slice(0, 12);
    expect(tools(lane, 'scp')[0]?.args.slice(SCP_FILES, -1)).toEqual([
      ...UPLOADS,
      `package-${new12}.tar`,
      'hashes.json',
    ]);
    expect(JSON.parse(readFileSync(join(root, 'packages.json'), 'utf8'))).toEqual({
      new: join(root, 'packages', new12),
      old: null,
    });
    expect(summaryText(lane, 'reuse')).toContain('(reused)');
  },
  CASE_MS,
);

it(
  'refuses an existing package that fails its own verification, leaving it untouched',
  async () => {
    const lane = await fixture();
    const directory = lane.packageDir(lane.sha);
    writePackage(directory, lane.sha.slice(0, 12));
    await appendFile(join(directory, 'images/platform.tar'), 'x');
    const before = files(directory);

    const result = await offline(lane, 'broken', '-');

    expect(result.stderr).toBe(
      'import: digest mismatch: images/platform.tar\n' +
        `lane:vps:offline: package ${directory} failed its own deploy/import.sh --verify-only; the lane never removes it\n`,
    );
    expect(result.status).toBe(1);
    expect(files(directory)).toEqual(before);
    expect(lane.calls()).toEqual([]);
    expect(existsSync(lane.runDir('broken'))).toBe(false);
  },
  CASE_MS,
);

it(
  'stops at a failed pack, naming its last stderr line, with no further pack and no remote call',
  async () => {
    const lane = await fixture();
    await lane.scenario((scenario) => {
      scenario.pack = { fail: lane.old };
    });

    const result = await offline(lane, 'packfail', lane.old);

    expect(result.stderr).toBe(
      `lane:vps:offline: offline-pack ${lane.old} failed: ${PACK_FAILURE}\n`,
    );
    expect(result.status).toBe(1);
    expect(lane.calls()).toEqual([{ tool: 'offline-pack', args: [PACKER, lane.old] }]);
    expect(existsSync(lane.runDir('packfail'))).toBe(false);
  },
  CASE_MS,
);

it.each<[string, (lane: OfflineLane) => Promise<string>]>([
  [
    'a package tar whose bytes differ from its hash',
    async (lane) => {
      const tar = `package-${lane.sha.slice(0, 12)}.tar`;
      await writeFile(join(lane.state, 'scp-tamper'), tar);
      return `hash mismatch: ${tar}`;
    },
  ],
  [
    'a package tar carrying a ._x member the package manifest does not list',
    async (lane) => {
      const sha12 = lane.sha.slice(0, 12);
      writePackage(lane.packageDir(lane.sha), sha12);
      const swap = join(lane.local, 'swap');
      writePackage(swap, sha12);
      await writeFile(join(swap, '._x'), 'resource fork');
      packageTar(swap, join(lane.local, 'swap.tar'), ['._x']);
      await writeFile(join(lane.state, 'scp-swap'), `package-${sha12}.tar ${lane.local}/swap.tar`);
      // bsdtar reads a `._` member as AppleDouble metadata and refuses this one while extracting;
      // GNU tar, the host's, extracts it and the package's own check refuses the unlisted file.
      return process.platform === 'darwin'
        ? 'tar: Error exit delayed from previous errors.'
        : `package ${sha12} failed its own deploy/import.sh --verify-only: import: unlisted ._x`;
    },
  ],
  [
    'another self-consistent package with its tar hash rewritten in transit',
    async (lane) => {
      const sha12 = lane.sha.slice(0, 12);
      writePackage(lane.packageDir(lane.sha), sha12);
      const swap = join(lane.local, 'swap');
      writePackage(swap, sha12, 'other');
      packageTar(swap, join(lane.local, 'swap.tar'));
      await writeFile(join(lane.state, 'scp-swap'), `package-${sha12}.tar ${lane.local}/swap.tar`);
      const [got, want] = [manifestDigest(swap), manifestDigest(lane.packageDir(lane.sha))];
      return `package ${sha12} manifest.sha256 sha256 ${got} is not ${want}`;
    },
  ],
])(
  'fails prepare on %s before any unit starts, and is not a pass',
  async (_name, arrange) => {
    const lane = await fixture();
    const reason = await arrange(lane);

    const result = await offline(lane, 'mismatch', '-');

    expect(result.status).toBe(1);
    const recorded = offlineSummary(lane, 'mismatch');
    expect(recorded).toMatchObject({ state: 'failed', failure: { step: 'prepare' } });
    expect(recorded.failure?.reason).toContain(reason);
    expect(tools(lane, 'systemd-run')).toEqual([]);
    expect(pnpmCalls(lane, 'install')).toBe(false);
    expect(summaryText(lane, 'mismatch')).toContain('verdict NOT A PASS\n');
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

it.each<[string, (scenario: Scenario) => void, string[]]>([
  [
    'an offline step exiting non-zero',
    (scenario) => (scenario.exits['test:offline'] = 1),
    ['offline-exit'],
  ],
  [
    'an exit 0 with a failed test',
    (scenario) =>
      (scenario.offlineReport = [{ file: OFFLINE_TEST, statuses: ['passed', 'failed'] }]),
    ['offline-failed'],
  ],
  [
    'an exit 0 with every test skipped',
    (scenario) =>
      (scenario.offlineReport = [{ file: OFFLINE_TEST, statuses: ['skipped', 'pending', 'todo'] }]),
    ['offline-passed'],
  ],
  ['no report', (scenario) => delete scenario.offlineReport, ['offline-counts']],
  [
    'an unparseable report',
    (scenario) => (scenario.offlineReport = '{"testResults": ['),
    ['offline-counts'],
  ],
  [
    'a registered target left on the host',
    (scenario) => scenario.hostBefore.present.push(OFFLINE_TARGET.name),
    ['fence-registered-targets'],
  ],
  [
    'no offline resource journal',
    (scenario) => (scenario.offlineTargets = []),
    ['fence-registered-targets'],
  ],
])(
  'records %s as not a pass',
  async (_name, change, failed) => {
    const lane = await fixture();
    await lane.scenario(change);

    const result = await offline(lane, 'notpass', '-');

    expect(result.status).toBe(1);
    expect(result.stderr).toBe(`lane:vps:offline: not a pass: ${failed.join(', ')}\n`);
    expect(offlineSummary(lane, 'notpass')).toMatchObject({ state: 'completed', failed });
    expect(summaryText(lane, 'notpass')).toContain(
      `criteria failed: ${failed.join(', ')}\nverdict NOT A PASS\n`,
    );
  },
  CASE_MS,
);

it.each<[string, (lane: OfflineLane) => Promise<void>, string]>([
  [
    'an unreadable host env file',
    (lane) => rm(join(lane.remote, MODEL_ENV)),
    `~/${MODEL_ENV} unreadable`,
  ],
  [
    'a host env file without the key',
    (lane) => writeFile(join(lane.remote, MODEL_ENV), 'OTHER=1\n'),
    `DMXAPI_KEY missing or empty in ~/${MODEL_ENV}`,
  ],
  [
    'a host env file with an empty key',
    (lane) => writeFile(join(lane.remote, MODEL_ENV), 'DMXAPI_KEY=\n'),
    `DMXAPI_KEY missing or empty in ~/${MODEL_ENV}`,
  ],
])(
  'never starts vitest with %s, and records the step as failed without an exit',
  async (_name, arrange, reason) => {
    const lane = await fixture();
    await arrange(lane);

    const result = await offline(lane, 'nokey', '-');

    expect(result.status).toBe(1);
    expect(pnpmCalls(lane, 'test-offline')).toBe(false);
    const recorded = offlineSummary(lane, 'nokey');
    expect(recorded.steps.at(-1)).toMatchObject({ step: 'test:offline', exit: null, reason });
    expect(recorded.offline).toMatchObject({ exit: null, reason, counts: null });
    expect(recorded.failed).toEqual(['offline-exit', 'offline-counts', 'fence-registered-targets']);
    expect(summaryText(lane, 'nokey')).toContain(reason);
  },
  CASE_MS,
);

it(
  'takes no host fence while the offline unit state is UNKNOWN, and is not a pass',
  async () => {
    const lane = await fixture();
    await writeFile(
      join(lane.state, 'ssh-fail'),
      "100000 unit-state 'dsh-team-lane-stuck-offline-",
    );

    const result = await offline(lane, 'stuck', '-');

    expect(result.status).toBe(1);
    const recorded = offlineSummary(lane, 'stuck');
    expect(recorded.failed).toEqual(expect.arrayContaining(['offline-exit', 'fence-snapshot']));
    expect(recorded.offline?.reason).toContain('UNKNOWN');
    expect(result.stderr).toContain(
      'lane:vps:offline: test:offline unit state UNKNOWN; no host fence, nothing removed\n',
    );
    expect(sshCommands(lane).some((command) => command.includes("mjs' fence-offline "))).toBe(
      false,
    );
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

it(
  'hands the model key only to the offline step, never to a log or record, and post refuses the run',
  async () => {
    const lane = await fixture();

    const result = await offline(lane, 'key', '-');
    const posted = await post(lane, 'key');

    expect(result.status).toBe(0);
    expect(packs(lane)).toEqual([[PACKER, lane.sha]]);
    expect(envNames(lane, 'test-offline')).toEqual(
      expect.arrayContaining(['DMXAPI_KEY', 'DSH_TEAM_OFFLINE_PACKAGES', 'HTTP_PROXY']),
    );
    for (const step of ['install', 'build']) {
      expect(envNames(lane, step)).not.toContain('DMXAPI_KEY');
      expect(envNames(lane, step)).not.toContain('DSH_TEAM_OFFLINE_PACKAGES');
    }
    const { remoteRoot } = offlineSummary(lane, 'key');
    const logs = [
      join(lane.runDir('key'), 'test-offline.log'),
      join(remoteRoot, 'test-offline.log'),
    ];
    for (const log of logs) expect(readFileSync(log, 'utf8')).toContain('model key [REDACTED]\n');
    const records = [
      readFileSync(join(lane.state, 'calls.log'), 'utf8'),
      ...readdirSync(lane.runDir('key')).map((name) =>
        readFileSync(join(lane.runDir('key'), name), 'utf8'),
      ),
      ...logs.map((log) => readFileSync(log, 'utf8')),
      result.stdout,
      result.stderr,
    ];
    for (const text of records) {
      expect(text).not.toContain(lane.key);
      expect(text).not.toContain(lane.secret);
    }

    expect(posted.stderr).toBe(
      'lane:vps:post: label key is an offline run; paste its summary.txt by hand, it is never posted\n',
    );
    expect(posted.status).toBe(1);
    expect(tools(lane, 'gh')).toEqual([]);
    expect(lane.ghState()).toMatchObject({ statuses: [], edits: 0 });
  },
  CASE_MS,
);

// The fake pack's hold; long enough that a lane not waiting for it exits first.
const HOLD_MS = 1500;

it(
  'a SIGINT during a pack waits for the packer, then clears the run and names what it left',
  async () => {
    const lane = await fixture();
    await lane.scenario((scenario) => {
      scenario.pack = { hold: lane.sha, holdMs: HOLD_MS };
    });
    const held = join(lane.state, 'pack-held');

    const result = await offline(lane, 'held', '-', [
      { signal: 'SIGINT', when: () => existsSync(held) },
    ]);
    const closed = existsSync(join(lane.state, 'pack-closed'));

    const work = `${lane.packageDir(lane.sha)}.work`;
    const sha12 = lane.sha.slice(0, 12);
    expect(result.stderr).toBe(
      `lane:vps:offline: interrupted by SIGINT before upload; this run's images and build directory removed, label held is free; offline-pack ${lane.sha} did not finish: the lane removes neither ${work} nor a dsh-team-platform:${sha12} or dsh-team-user:${sha12} tag it may have left\n`,
    );
    expect(result.status).toBe(130);
    expect(closed).toBe(true);
    expect(existsSync(work)).toBe(true);
    expect(lane.calls()).toEqual([{ tool: 'offline-pack', args: [PACKER, lane.sha] }]);
    expect(existsSync(lane.runDir('held'))).toBe(false);
  },
  CASE_MS,
);

it("names the offline unit's own bound when its step is stopped there", () => {
  expect(stepReason('test:offline', { signal: 'SIGTERM' })).toBe(
    'signal SIGTERM (unit bound 7200 s)',
  );
});
