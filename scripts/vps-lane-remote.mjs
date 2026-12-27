// Remote half of the parent-side VPS lane (`pnpm lane:vps`, scripts/vps-lane.mjs). The lane
// uploads this file and the helpers it imports into its private
// staging directory <R> and runs it with the pinned toolchain Node. It observes the host read-only
// and never removes, stops or cancels anything; proxy fields and the offline step's model key are
// loaded here, never printed or put in argv, and redacted from every step log.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  appendFileSync,
  constants,
  createReadStream,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseEnv } from 'node:util';
import { canonicalImageReference, isAbsentResource } from './docker-absence.mjs';
import { readResourceJournal } from './docker-journal.mjs';
import { hostProxyEnvironment } from './docker-proxy-environment.mjs';
import { capturePrivateOutput, proxyOutputSecrets } from './trusted-docker-output.mjs';

const ROLES = ['user', 'platform', 'browser'];
const STEPS = {
  install: ['install', '--frozen-lockfile'],
  build: ['build'],
  'test:deploy': ['test:deploy'],
  // The whole `offline` vitest project, its browser role image qualified as for test:docker; the
  // JSON report lands in <R>, beside source/, and never leaves the host.
  'test:offline': [
    'exec',
    'node',
    'scripts/verify-browser-runtime.mjs',
    'offline',
    '--reporter=default',
    '--reporter=json',
    '--outputFile.json=../test-offline-report.json',
  ],
};
// The host's trusted model key file (baseline D16), read only for the offline step.
const MODEL_ENV = '.config/dsh-team/env';
const INVENTORY = ['containers', 'volumes', 'networks', 'images', 'labelledImages', 'activeUnits'];
const SHA = /^[a-f0-9]{40}$/;
export const INVOCATION = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const UNIT = /^dsh-team-lane-[a-z0-9-]{1,80}$/;
const SHA12 = /^[a-f0-9]{12}$/;
const OUTPUT_LIMIT = 64 * 1024 * 1024;

/**
 * RuntimeMaxSec of the unit running `names`: test:deploy ran 462-474 s on the host; test:offline's
 * 7200 s is a starting point without measurements (tasks.md 29.1).
 */
export function unitBound(names) {
  if (names.includes('test:offline')) return 7200;
  return names.includes('test:deploy') ? 3600 : 1800;
}

/** POSIX single-quote quoting for one shell word. */
export function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

const stepFile = (step) => step.replace(':', '-');
const ownedName = (name) => name.startsWith('dsh-team') || name.startsWith('dsh-browser');
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const emptyList = (value) => Array.isArray(value) && value.length === 0;

/** Each owned kind the snapshot holds, `volumes a, b`; a kind that is no list is unreadable. */
export function ownedLeftovers(snapshot) {
  const owned = snapshot.ownedInventory ?? {};
  return INVENTORY.flatMap((kind) => {
    if (!Array.isArray(owned[kind])) return [`${kind} unreadable`];
    return owned[kind].length ? [`${kind} ${owned[kind].join(', ')}`] : [];
  });
}

/** Refuses, by name, a host that already holds owned resources: the fence would fail. */
export function refuseLeftovers(snapshot) {
  const leftovers = ownedLeftovers(snapshot);
  if (leftovers.length)
    fail(
      `host has owned resources before the run: ${leftovers.join('; ')} (the fence would fail; the lane removes nothing)`,
    );
}

/**
 * Names of the fence fields that differ between two host snapshots; the after snapshot must also
 * show every registered target absent and no owned leftover. A missing snapshot fails every field.
 */
export function fenceFailures(before, after) {
  if (!before || !after) return ['snapshot'];
  const failures = [];
  if (!emptyList(after.registeredPresent)) failures.push('registered-targets');
  if (ownedLeftovers(after).length) failures.push('owned-leftovers');
  if (!/^[1-9][0-9]*$/.test(before.daemonPid ?? '') || before.daemonPid !== after.daemonPid)
    failures.push('daemon-pid');
  if (!before.docker0 || !same(before.docker0, after.docker0)) failures.push('docker0');
  const [was, now] = [before.foreignContainers, after.foreignContainers];
  if (!was || !now || !same(Object.entries(was).sort(), Object.entries(now).sort()))
    failures.push('foreign-containers');
  return failures;
}

function fail(message) {
  throw new Error(message);
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const runtimeDirectory = () => process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid()}`;

function which(name) {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    try {
      accessSync(join(directory, name), constants.X_OK);
      return join(directory, name);
    } catch {
      // Not in this PATH entry; try the next.
    }
  }
  return fail(`${name} not found on PATH`);
}

/** Pinned toolchain paths below this session's HOME, from the uploaded lane.json. */
function toolchain(root) {
  const lane = readJson(join(root, 'lane.json'));
  const home = homedir();
  const at = (key) => join(home, lane.toolchain[key]);
  return { lane, node: join(at('node'), 'node'), pnpm: join(at('pnpm'), 'pnpm'), at };
}

function toolEnvironment(root) {
  const { lane, at } = toolchain(root);
  return {
    HOME: homedir(),
    LANG: 'C.UTF-8',
    CI: 'true',
    XDG_RUNTIME_DIR: runtimeDirectory(),
    PATH: [at('node'), at('pnpm'), at('hurl'), '/usr/local/bin', '/usr/bin', '/bin'].join(':'),
    CHROME_BIN: at('chrome'),
    DSH_TEAM_REVIEWED_HEAD: lane.head,
    DSH_TEAM_VERIFICATION_IMAGES: join(root, 'images.json'),
  };
}

/** Streaming sha256 of a file of any size, hex. */
export async function sha256File(path) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

function command(file, args, options = {}) {
  const result = spawnSync(file, args, {
    encoding: 'utf8',
    maxBuffer: OUTPUT_LIMIT,
    timeout: 600_000,
    ...options,
    env: { ...process.env, XDG_RUNTIME_DIR: runtimeDirectory(), ...options.env },
  });
  if (result.error || result.status !== 0)
    fail(
      `${file} ${args[0]} failed${result.stderr ? `: ${result.stderr.trim().slice(-300)}` : ''}`,
    );
  return result.stdout;
}

function blobPath(layout, digest) {
  if (!/^sha256:[a-f0-9]{64}$/.test(digest ?? '')) fail('invalid OCI digest');
  return join(layout, 'blobs', 'sha256', digest.slice(7));
}

async function verifiedBlob(layout, digest) {
  const path = blobPath(layout, digest);
  const info = lstatSync(path);
  if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o077) !== 0)
    fail(`OCI blob is not a private single-link file: ${digest}`);
  if (`sha256:${await sha256File(path)}` !== digest) fail(`OCI blob digest mismatch: ${digest}`);
  return readJson(path);
}

/** Follows an image index to its single linux/amd64 manifest. */
async function resolveManifest(layout, descriptor) {
  const document = await verifiedBlob(layout, descriptor.digest);
  if (!Array.isArray(document.manifests)) return { descriptor, manifest: document };
  let candidates = document.manifests.filter(
    (entry) => entry.platform?.os === 'linux' && entry.platform.architecture === 'amd64',
  );
  if (candidates.length === 0)
    candidates = document.manifests.filter(
      (entry) => !JSON.stringify(entry.annotations ?? {}).includes('attestation'),
    );
  if (candidates.length !== 1) fail('OCI index has no single linux/amd64 manifest');
  return resolveManifest(layout, candidates[0]);
}

async function prepareLayout(root, role) {
  const layout = join(root, 'layouts', role);
  mkdirSync(layout, { recursive: true, mode: 0o700 });
  command('tar', ['-xf', join(root, `${role}-image.tar`), '-C', layout]);
  command('chmod', ['-R', 'go-rwx', layout]);
  const index = readJson(join(layout, 'index.json'));
  if (index.manifests?.length !== 1) fail(`${role} OCI index must name exactly one manifest`);
  const { descriptor, manifest } = await resolveManifest(layout, index.manifests[0]);
  const configId = manifest.config?.digest;
  const config = await verifiedBlob(layout, configId);
  if (config.os !== 'linux' || config.architecture !== 'amd64')
    fail(`${role} image is not linux/amd64`);
  return { layout, manifestDigest: descriptor.digest, configId };
}

/**
 * Unpacks each offline package lane.json names into packages/<sha12>/, where the package's own
 * `deploy/import.sh --verify-only` must accept it; writes packages.json (directories only) and
 * returns each package's manifest.sha256 digest for the lane to compare with its own.
 */
async function unpackPackages(root, packages, hashes, head) {
  const valid = (sha12) => sha12 === null || SHA12.test(sha12 ?? '');
  if (packages.new !== head.slice(0, 12) || !valid(packages.old) || packages.old === packages.new)
    fail('lane.json names invalid packages');
  const directories = {};
  const reported = {};
  for (const role of ['new', 'old']) {
    const sha12 = packages[role];
    [directories[role], reported[role]] = [null, null];
    if (sha12 === null) continue;
    const archive = `package-${sha12}.tar`;
    if (!Object.hasOwn(hashes, archive)) fail(`hashes.json lacks ${archive}`);
    const directory = join(root, 'packages', sha12);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    command('tar', ['-xf', join(root, archive), '-C', directory]);
    const verify = spawnSync('sh', ['deploy/import.sh', '--verify-only', '.'], {
      cwd: directory,
      encoding: 'utf8',
      timeout: 600_000,
    });
    if (verify.status !== 0)
      fail(
        `package ${directory} failed its own deploy/import.sh --verify-only: ${(verify.stderr ?? '').trim().slice(-300)}`,
      );
    directories[role] = directory;
    reported[role] = await sha256File(join(directory, 'manifest.sha256'));
  }
  writeFileSync(join(root, 'packages.json'), JSON.stringify(directories), {
    mode: 0o600,
    flag: 'wx',
  });
  return reported;
}

/** Paid work is opt-in only via a verified upload. Recheck before running the test. */
export function capacitySelected(root, head) {
  const raw = readFileSync(join(root, 'lane.json'));
  const digest = readJson(join(root, 'hashes.json'))['lane.json'];
  if (createHash('sha256').update(raw).digest('hex') !== digest) fail('unverified lane metadata');
  const lane = JSON.parse(raw.toString());
  if (!SHA.test(head ?? '') || lane.head !== head || lane.packages?.new !== head.slice(0, 12))
    fail('offline selection head mismatch');
  if (!Object.hasOwn(lane, 'capacity')) return false;
  if (lane.capacity !== true) fail('invalid capacity selection');
  return true;
}

async function prepare(root, head) {
  // The before snapshot comes first: a host with owned leftovers is refused before any unpack.
  const before = observe([]);
  writeFileSync(join(root, 'host-before.json'), JSON.stringify(before), {
    mode: 0o600,
    flag: 'wx',
  });
  refuseLeftovers(before);
  const hashes = readJson(join(root, 'hashes.json'));
  for (const [name, digest] of Object.entries(hashes))
    if ((await sha256File(join(root, name))) !== digest) fail(`hash mismatch: ${name}`);
  const { lane } = toolchain(root);
  if (lane.head !== head) fail('lane.json names another head');
  const source = join(root, 'source');
  command('git', ['clone', '-q', join(root, 'source.bundle'), source]);
  command('git', ['-C', source, 'checkout', '-q', head]);
  if (command('git', ['-C', source, 'rev-parse', 'HEAD']).trim() !== head)
    fail('source checkout is not at the lane head');
  const roles = {};
  for (const role of ROLES) roles[role] = await prepareLayout(root, role);
  writeFileSync(join(root, 'images.json'), JSON.stringify({ roles }), { mode: 0o600, flag: 'wx' });
  const offline = lane.packages && {
    ...(capacitySelected(root, head) ? { capacity: true } : {}),
    packages: await unpackPackages(root, lane.packages, hashes, head),
  };
  process.stdout.write(`${JSON.stringify({ verified: true, roles, ...offline })}\n`);
}

function registeredTargets(journals) {
  const targets = new Map();
  const present = [];
  for (const { path, required, offline = false } of journals) {
    let malformed = false;
    try {
      const entries = readResourceJournal(path, {
        offline,
        onMalformed() {
          malformed = true;
        },
      });
      for (const {
        target: { kind, name },
      } of entries)
        targets.set(`${kind} ${name}`, [kind, name]);
    } catch (error) {
      if (error.code === 'ENOENT') {
        if (required) present.push(['journal', path, 'missing']);
        continue;
      }
      malformed = true;
    }
    if (malformed) present.push(['journal', path, 'malformed']);
  }
  for (const [kind, name] of targets.values()) {
    const reference = kind === 'image' ? canonicalImageReference(name) : name;
    const result = spawnSync('docker', [kind, 'inspect', '--', reference], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    if (result.status === 0) present.push([kind, name]);
    else if (!isAbsentResource(result, kind, reference))
      present.push([kind, name, 'inspect-error', `${result.stderr ?? ''}`.trim().slice(-200)]);
  }
  return { registeredTargets: targets.size, registeredPresent: present };
}

/** Read-only host snapshot: daemon, docker0, foreign containers, owned inventory, targets. */
function observe(journals) {
  const list = (...args) => command('docker', args).split('\n').filter(Boolean);
  const link = JSON.parse(command('ip', ['-j', 'link', 'show', 'docker0']))[0];
  const foreignContainers = {};
  for (const line of list('ps', '-a', '--format', '{{.ID}} {{.Names}}')) {
    const [id, name = ''] = line.split(' ');
    if (!ownedName(name))
      foreignContainers[name] = command('docker', [
        'inspect',
        '--format',
        '{{.Id}}|{{.State.Status}}|{{.State.StartedAt}}|{{.RestartCount}}',
        id,
      ]).trim();
  }
  return {
    daemonPid: command('systemctl', [
      'show',
      'docker.service',
      '--property=MainPID',
      '--value',
    ]).trim(),
    docker0: { ifindex: link.ifindex, address: link.address, mtu: link.mtu },
    foreignContainers,
    ownedInventory: ownedInventory(command),
    ...registeredTargets(journals),
  };
}

/** The host's owned resources, read-only; `run(file, args)` returns a host command's stdout. */
export function ownedInventory(run) {
  const list = (...args) => run('docker', args).split('\n').filter(Boolean);
  const units = run('systemctl', [
    '--user',
    'list-units',
    '--all',
    '--plain',
    '--no-legend',
    '--state=active,activating,deactivating',
    'dsh-team-*',
  ]);
  return {
    containers: list('ps', '-a', '--format', '{{.Names}}').filter(ownedName),
    volumes: list('volume', 'ls', '--format', '{{.Name}}').filter(ownedName),
    networks: list('network', 'ls', '--format', '{{.Name}}').filter(ownedName),
    images: list('image', 'ls', '--format', '{{.Repository}}:{{.Tag}}').filter(ownedName),
    labelledImages: list('image', 'ls', '-q', '--filter', 'label=dsh-team.test-run'),
    // The unit name only: the other columns change while the unit runs.
    activeUnits: units.split('\n').flatMap((line) => line.trim().split(/\s+/, 1).filter(Boolean)),
  };
}

/** The after snapshot over `journals`, printed with the before one and the failed fields. */
function fence(root, journals) {
  const before = readJson(join(root, 'host-before.json'));
  const after = observe(journals);
  writeFileSync(join(root, 'host-after.json'), JSON.stringify(after), { mode: 0o600 });
  process.stdout.write(
    `${JSON.stringify({ before, after, failed: fenceFailures(before, after) })}\n`,
  );
}

/** One pnpm step, stdout and stderr in one pipe, written to `path` with the secrets redacted. */
async function runStep(pnpm, args, options, path, secrets) {
  const child = spawn('/bin/sh', ['-c', 'exec "$0" "$@" 2>&1', pnpm, ...args], {
    ...options,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = new Promise((resolve) => {
    child.once('error', () => resolve({ status: null, signal: null }));
    child.once('close', (status, signal) => resolve({ status, signal }));
  });
  const [, result] = await Promise.all([capturePrivateOutput(child.stdout, path, secrets), closed]);
  return result;
}

/** The model key from `home`'s env file, parsed without touching process.env; never echoed. */
export function modelKey(home = homedir()) {
  let text;
  try {
    text = readFileSync(join(home, MODEL_ENV), 'utf8');
  } catch {
    return { reason: `~/${MODEL_ENV} unreadable` };
  }
  const key = parseEnv(text).DMXAPI_KEY;
  return key?.trim() ? { key } : { reason: `DMXAPI_KEY missing or empty in ~/${MODEL_ENV}` };
}

/**
 * Each report file's `{file, passed, failed, skipped}`, file relative to source/ and sorted, into
 * test-offline-counts.json; nothing when the report is missing or not vitest's JSON shape.
 */
export function writeCounts(root) {
  let results;
  try {
    results = readJson(join(root, 'test-offline-report.json')).testResults;
  } catch {
    return;
  }
  if (!Array.isArray(results)) return;
  // vitest names each file by its resolved path; the staging root may be reached by a link.
  const real = (path) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const source = real(join(root, 'source'));
  const rows = [];
  for (const result of results) {
    const statuses = result?.assertionResults;
    if (typeof result?.name !== 'string' || !Array.isArray(statuses)) return;
    const count = (...names) => statuses.filter((test) => names.includes(test?.status)).length;
    if (count('passed', 'failed', 'skipped', 'pending', 'todo') !== statuses.length) return;
    rows.push({
      file: relative(source, real(result.name)),
      passed: count('passed'),
      failed: count('failed'),
      skipped: count('skipped', 'pending', 'todo'),
    });
  }
  rows.sort((a, b) => (a.file < b.file ? -1 : Number(a.file > b.file)));
  writeFileSync(join(root, 'test-offline-counts.json'), JSON.stringify(rows), { mode: 0o600 });
}

/** The offline step: the model key and package paths join its environment only; never vitest
 * without the key. */
async function offlineStep(root, pnpm, options, log, secrets) {
  const model = modelKey();
  if (!model.key) {
    writeFileSync(log, `${model.reason}; vitest not started\n`, { mode: 0o600 });
    return { status: null, signal: null, reason: model.reason };
  }
  const env = {
    ...options.env,
    DSH_TEAM_OFFLINE_PACKAGES: join(root, 'packages.json'),
    DMXAPI_KEY: model.key,
  };
  const args = STEPS['test:offline'];
  const result = await runStep(pnpm, args, { ...options, env }, log, [...secrets, model.key]);
  writeCounts(root);
  return result;
}

/** Runs inside the systemd user unit; records one steps.jsonl row per step. */
async function steps(root, names) {
  const { pnpm } = toolchain(root);
  const proxy = hostProxyEnvironment(process.getuid());
  const environment = { ...toolEnvironment(root), ...proxy };
  // RuntimeMaxSec stops the unit with SIGTERM to every process: outlive the step to record it as
  // stopped, whatever it exits with, and run no further step.
  let stopped = false;
  process.on('SIGTERM', () => (stopped = true));
  for (const step of names) {
    const file = stepFile(step);
    const started = Date.now();
    const options = {
      cwd: join(root, 'source'),
      env: { ...environment, DSH_TEAM_CI_RESOURCE_JOURNAL: join(root, `${file}-resources.jsonl`) },
    };
    const log = join(root, `${file}.log`);
    const secrets = proxyOutputSecrets(proxy);
    const result =
      step === 'test:offline'
        ? await offlineStep(root, pnpm, options, log, secrets)
        : await runStep(pnpm, STEPS[step], options, log, secrets);
    const seconds = Math.round((Date.now() - started) / 1000);
    const end = stopped ? { status: null, signal: 'SIGTERM' } : result;
    const row = { step, exit: end.status, signal: end.signal, seconds };
    if (result.reason) row.reason = result.reason;
    appendFileSync(join(root, 'steps.jsonl'), `${JSON.stringify(row)}\n`, { mode: 0o600 });
    if (end.status !== 0) return;
  }
}

function unit(root, head, name, names) {
  const { node } = toolchain(root);
  const inner = [
    'exec /usr/bin/env -i',
    `HOME=${shellQuote(homedir())}`,
    'PATH=/usr/bin:/bin',
    shellQuote(node),
    shellQuote(join(root, 'vps-lane-remote.mjs')),
    'steps',
    shellQuote(root),
    head,
    ...names,
  ].join(' ');
  const sg = which('sg');
  command('systemd-run', [
    '--user',
    '--unit',
    name,
    '--collect',
    '-p',
    'UMask=0022',
    '-p',
    `RuntimeMaxSec=${String(unitBound(names))}`,
    '-p',
    'TimeoutStopSec=90',
    '--',
    sg,
    'docker',
    '-c',
    inner,
  ]);
}

async function launch(root, head) {
  const { pnpm } = toolchain(root);
  const environment = { ...toolEnvironment(root), ...hostProxyEnvironment(process.getuid()) };
  process.umask(0o022);
  const result = spawnSync(
    which('sg'),
    ['docker', '-c', `exec ${shellQuote(pnpm)} --silent verify:docker start ${head}`],
    {
      cwd: join(root, 'source'),
      env: environment,
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: OUTPUT_LIMIT,
    },
  );
  if (result.status !== 0)
    fail(
      `custody start exited ${String(result.status)}: ${(result.stderr ?? '').trim().slice(-300)}`,
    );
  const start = JSON.parse(result.stdout);
  if (!INVOCATION.test(start.invocation ?? '')) fail('custody start returned no invocation');
  writeFileSync(join(root, 'custody-start.json'), JSON.stringify(start), {
    mode: 0o600,
    flag: 'wx',
  });
  process.stdout.write(`${JSON.stringify({ ready: true, start })}\n`);
  // The observing SSH session: stay attached until the lane closes stdin.
  for await (const chunk of process.stdin) void chunk;
}

function custody(root, operation, invocation) {
  if (!INVOCATION.test(invocation ?? '')) fail('invalid custody invocation');
  const { pnpm } = toolchain(root);
  const args = [
    '--silent',
    'verify:docker',
    operation,
    invocation,
    ...(operation === 'logs' ? ['stdout'] : []),
  ];
  const child = spawn(pnpm, args, {
    cwd: join(root, 'source'),
    env: toolEnvironment(root),
    stdio: 'inherit',
  });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 1));
  });
}

const checked = (pattern, what) => (value) =>
  pattern.test(value ?? '') ? value : fail(`invalid ${what}`);
const head = checked(SHA, 'head');
const invocation = checked(INVOCATION, 'custody invocation');
const unitName = checked(UNIT, 'unit');
const known = (names) =>
  names.length > 0 && names.every((step) => Object.hasOwn(STEPS, step))
    ? names
    : fail('unknown step');
const OPERATIONS = {
  prepare: (root, [sha]) => prepare(root, head(sha)),
  launch: (root, [sha]) => launch(root, head(sha)),
  fence: (root, [id]) => {
    const custody = join(homedir(), '.local/share/dsh-team/docker-verification', invocation(id));
    return fence(root, [
      { path: join(custody, 'resources.jsonl'), required: true },
      { path: join(root, 'test-deploy-resources.jsonl'), required: false },
    ]);
  },
  'fence-offline': (root) =>
    fence(root, [
      { path: join(root, 'test-offline-resources.jsonl'), required: true, offline: true },
    ]),
  'custody-status': (root, [id]) => custody(root, 'status', invocation(id)),
  'custody-logs': (root, [id]) => custody(root, 'logs', invocation(id)),
  steps: (root, [sha, ...names]) => head(sha) && steps(root, known(names)),
  unit: (root, [sha, name, ...names]) => unit(root, head(sha), unitName(name), known(names)),
};

async function main([operation, root, ...rest]) {
  if (operation === 'unit-state') {
    const name = unitName(root);
    process.stdout.write(
      command('systemctl', ['--user', 'show', '-p', 'SubState', '--value', name]),
    );
    return 0;
  }
  if (!Object.hasOwn(OPERATIONS, operation ?? '')) fail(`unknown operation ${String(operation)}`);
  if (!root?.startsWith('/')) fail('staging root must be absolute');
  return (await OPERATIONS[operation](root, rest)) ?? 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`vps-lane-remote: ${error.message}\n`);
    process.exitCode = 1;
  }
}
