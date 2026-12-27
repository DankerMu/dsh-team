// Parent-side exact-head VPS lane: `pnpm lane:vps <label> <sha> <branch>` (run),
// `pnpm lane:vps:offline <label> <old-sha|-> <new-sha> <branch> [--capacity]` (offline, the offline packages'
// steps instead of custody and test:deploy; scripts/vps-lane-offline.mjs) and
// `pnpm lane:vps:post <pr> <label> [--note <text>]` (post, scripts/vps-lane-post.mjs).
// Run builds the images locally, uploads them with hashes to giap-vps, prepares a private
// staging directory, runs install/build, custody `pnpm test:docker`, then `pnpm test:deploy`,
// fences the host before and after, and records everything in .run/vps-lane/<label>/.
// It never removes, stops or cancels anything remotely; a transport failure is never a verdict.
// SIGINT, SIGTERM or SIGHUP stops the lane: before the remote start it clears the run, after it
// marks the run failed; a repeat more than REPEAT_MS later keeps its default action.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { constants } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setImmediate as immediate, setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { buildImages, ROLES } from './vps-lane-build.mjs';
import {
  admitOffline,
  offlineArguments,
  offlineCounts,
  fetchCapacityReceipt,
  offlineFailures,
  offlineSummaryText,
  packageNames,
  packageRecords,
  packageTars,
  packLeftovers,
  preparedPackages,
  preparePackages,
} from './vps-lane-offline.mjs';
import { postLane } from './vps-lane-post.mjs';
import {
  capture,
  diskRefusal,
  HOST,
  LABEL,
  labelState,
  laneFailures,
  LaneRefusal,
  repositoryRoot,
  runDirectory,
  SCP_ATTEMPTS,
  scpAttempt,
  SHA,
  stepReason,
  summaryText,
  tail,
  vitestCounts,
  writeSummary,
} from './vps-lane-record.mjs';
import {
  INVOCATION,
  ownedInventory,
  refuseLeftovers,
  shellQuote as q,
  sha256File,
} from './vps-lane-remote.mjs';

const USAGE = 'usage: pnpm lane:vps <label> <sha> <branch>';
const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const SSH = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=30'];
const TOOLCHAIN = '.local/share/dsh-team/toolchain';
// Lane tooling from this checkout, not from <sha>; the remote helper imports the others.
const HELPERS = [
  'vps-lane-remote.mjs',
  'docker-absence.mjs',
  'docker-journal.mjs',
  'docker-proxy-environment.mjs',
  'trusted-docker-output.mjs',
];
const UPLOADS = [
  'source.bundle',
  'user-image.tar',
  'platform-image.tar',
  'browser-image.tar',
  'lane.json',
  ...HELPERS,
];
// Seconds between attempts. DSH_TEAM_LANE_INTERVAL_MS replaces every interval (tests only).
const INTERVAL_OVERRIDE = 'DSH_TEAM_LANE_INTERVAL_MS';
const RETRY_S = 60;
const STATUS_S = 180;
const UNIT_S = 60;
// Consecutive transport failures before a remote state is UNKNOWN: two hours at RETRY_S.
const ATTEMPTS = 120;
// Custody start returns within its own 60 s admission plus SSH setup.
const LAUNCH_MS = 300_000;
const OBSERVER_CLOSE_MS = 30_000;
// One short SSH query. DSH_TEAM_LANE_QUERY_MS replaces it (tests only).
const SSH_MS = 120_000;
const QUERY_OVERRIDE = 'DSH_TEAM_LANE_QUERY_MS';
// Hashing, cloning and extracting the uploaded images on the host.
const PREPARE_MS = 3_600_000;
// The read-only fence inspects every registered target in turn (each bounded at 60 s on the
// host); about a thousand targets outlast one query, so the fence gets the prepare order bound.
const FENCE_MS = 3_600_000;
// One deadline for every scp attempt and the waits between them. DSH_TEAM_LANE_TRANSFER_MS
// replaces it (tests only).
const TRANSFER_MS = 10_800_000;
const TRANSFER_OVERRIDE = 'DSH_TEAM_LANE_TRANSFER_MS';
const UNIT_DONE = new Set(['dead', 'exited', 'failed']);
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
// Under pnpm a terminal Ctrl-C arrives twice: through the process group and forwarded by pnpm a
// few ms later. A repeat within this window is the same interrupt.
const REPEAT_MS = 1000;
// Aborted, with the signal's name as reason, by the first of SIGNALS; nothing else touches it.
const interruption = new AbortController();
const interrupt = interruption.signal;
let interruptedAt = 0;

/** The first signal aborts; one more than REPEAT_MS later restores its default action. */
function onSignal(name) {
  if (!interrupt.aborted) {
    interruptedAt = Date.now();
    interruption.abort(name);
  } else if (Date.now() - interruptedAt > REPEAT_MS) {
    for (const signal of SIGNALS) process.off(signal, onSignal);
    process.kill(process.pid, name);
  }
}

// What differs between the two kinds of run once admitted: message prefix, criteria, summary.txt.
const KINDS = {
  run: { prefix: 'lane:vps', failures: laneFailures, text: summaryText },
  offline: { prefix: 'lane:vps:offline', failures: offlineFailures, text: offlineSummaryText },
};

const log = (message) =>
  process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${message}\n`);

function stop(step, reason) {
  return Object.assign(new LaneRefusal(`${step} failed: ${reason}`), { step, reason });
}

/** A test-only millisecond override from the environment; undefined when unset. */
function override(name) {
  const value = process.env[name];
  if (value === undefined) return undefined;
  if (!/^[1-9][0-9]{0,5}$/.test(value))
    throw new LaneRefusal(`${name} must be 1-999999 milliseconds`, 2);
  return Number(value);
}
const queryMs = () => override(QUERY_OVERRIDE) ?? SSH_MS;

// Whether a signal arrived; one sent during a spawnSync is dispatched only by the event loop's
// poll phase, which always runs between a timer and the next immediate.
async function interrupted() {
  await delay(0);
  await immediate();
  return interrupt.aborted;
}
/** Stops before the next remote step once a signal arrived, even one sent during a spawnSync. */
async function checkpoint() {
  if (await interrupted()) throw interrupt.reason;
}

function readPins(root, sha) {
  const show = (path) =>
    spawnSync('git', ['show', `${sha}:${path}`], { cwd: root, encoding: 'utf8' }).stdout ?? '';
  const pin = (text, pattern, name, file) => {
    const value = pattern.exec(text)?.[1];
    if (!value || !/^[0-9A-Za-z.+-]+$/.test(value))
      throw new LaneRefusal(`pin missing: ${name} in ${file}`);
    return value;
  };
  const versions = show('.tool-versions');
  const ci = show('.github/workflows/ci.yml');
  const browser = 'scripts/probe-browser-runtime.mjs';
  return {
    node: pin(versions, /^nodejs[ \t]+(\S+)[ \t]*$/m, 'nodejs', '.tool-versions'),
    pnpm: pin(versions, /^pnpm[ \t]+(\S+)[ \t]*$/m, 'pnpm', '.tool-versions'),
    hurl: pin(
      ci,
      /^[ \t]*HURL_VERSION:[ \t]*"?([^"\s]+)"?[ \t]*$/m,
      'HURL_VERSION',
      '.github/workflows/ci.yml',
    ),
    chrome: pin(
      show(browser),
      /^export const CHROME_VERSION = '([^']+)';$/m,
      'CHROME_VERSION',
      browser,
    ),
  };
}

/** Remote toolchain entries relative to the SSH session's HOME. */
const toolchainLayout = (pins) => ({
  node: `${TOOLCHAIN}/node-v${pins.node}-linux-x64/bin`,
  pnpm: `${TOOLCHAIN}/pnpm-${pins.pnpm}/node_modules/.bin`,
  hurl: `${TOOLCHAIN}/hurl-${pins.hurl}/usr/bin`,
  chrome: `${TOOLCHAIN}/chrome-${pins.chrome}/chrome-headless-shell-linux64/chrome-headless-shell`,
});

function runArguments(args) {
  const [label, sha, branch, ...extra] = args;
  if (
    extra.length ||
    !LABEL.test(label ?? '') ||
    !SHA.test(sha ?? '') ||
    !branch ||
    branch.startsWith('-')
  )
    throw new LaneRefusal(USAGE, 2);
  return { label, sha, branch };
}

/** Argument grammar, label claim, branch and pins: all checked before any remote command. */
function admit(args, kind) {
  const parsed = kind === 'offline' ? offlineArguments(args) : runArguments(args);
  const { label, sha, branch } = parsed;
  const interval = override(INTERVAL_OVERRIDE);
  queryMs(); // refuses malformed query and transfer overrides before any write
  override(TRANSFER_OVERRIDE);
  const root = repositoryRoot();
  const dir = runDirectory(root, label);
  if (existsSync(dir))
    throw new LaneRefusal(`label ${label} already holds a ${labelState(dir)} run`);
  const at = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${branch}^{commit}`], {
    cwd: root,
    encoding: 'utf8',
  });
  if (at.stdout?.trim() !== sha) throw new LaneRefusal(`branch ${branch} is not at ${sha}`);
  if (kind === 'offline') admitOffline(root, parsed);
  const pins = readPins(root, sha);
  mkdirSync(dirname(dir), { recursive: true });
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch {
    throw new LaneRefusal(`label ${label} was claimed concurrently`);
  }
  process.umask(0o022);
  const summary = {
    version: 1,
    label,
    head: sha,
    branch,
    ...(kind === 'offline' ? { kind, old: parsed.old, capacity: parsed.capacity } : {}),
    state: 'running',
    pid: process.pid,
    failure: null,
    toolchain: pins,
  };
  const lane = { label, sha, branch, root, dir, interval, pins, summary, remoteStarted: false };
  Object.assign(lane, {
    kind: KINDS[kind],
    uploads: UPLOADS,
    offline: kind === 'offline' && parsed,
  });
  writeSummary(dir, summary);
  return lane;
}

const save = (lane) => writeSummary(lane.dir, lane.summary);
const wait = (lane, seconds) =>
  delay(lane.interval ?? seconds * 1000, undefined, { signal: interrupt });
const ssh = (command, options = {}) => {
  interrupt.throwIfAborted();
  return spawnSync('ssh', [...SSH, HOST, command], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: queryMs(),
    ...options,
  });
};
const remote = (lane, operation, ...args) =>
  [q(lane.node), q(`${lane.remoteRoot}/vps-lane-remote.mjs`), operation, ...args.map(q)].join(' ');

// ssh exits 255 for its own failures; a timeout or spawn error is transport too. Any other
// non-zero exit is the remote command's own answer and is not retried.
const transport = (result) =>
  result.error !== undefined || result.signal !== null || result.status === 255;
const miss = (result) => {
  const reason = tail(result.stderr) || `exit ${String(result.status)}`;
  return transport(result) ? { reason } : { answer: reason };
};

/**
 * Repeats `query` until it yields a value. `pending` waits `seconds` without counting; `reason`
 * is a transport failure, retried up to ATTEMPTS in a row; `answer` is final. Both misses end
 * in undefined (UNKNOWN or unavailable), never in a verdict.
 */
async function poll(lane, what, query, seconds = RETRY_S) {
  for (let failures = 0; ;) {
    const outcome = query();
    if ('value' in outcome) return outcome.value;
    if (outcome.answer !== undefined) {
      log(`${what} answered: ${outcome.answer}`);
      return undefined;
    }
    if (outcome.pending) {
      failures = 0;
      await wait(lane, seconds);
      continue;
    }
    failures += 1;
    if (failures >= ATTEMPTS) return undefined;
    log(`${what} failed (${failures}), retrying: ${outcome.reason}`);
    await wait(lane, RETRY_S);
  }
}

function remoteHome() {
  const result = ssh(`printf '%s' "$HOME"`);
  if (result.status !== 0)
    throw new LaneRefusal(`remote HOME unavailable over ssh: ${tail(result.stderr)}`);
  if (!/^\/[A-Za-z0-9._/-]+$/.test(result.stdout))
    throw new LaneRefusal('remote HOME is not a plain absolute path');
  return result.stdout;
}

function checkToolchain(layout) {
  const entries = Object.entries(layout);
  const paths = entries.map(([, path]) => q(path)).join(' ');
  const result = ssh(`cd && for p in ${paths}; do test -e "$p" || printf '%s\\n' "$p"; done`);
  if (result.status !== 0)
    throw new LaneRefusal(`remote toolchain check failed: ${tail(result.stderr)}`);
  const missing = new Set(result.stdout.split('\n').filter(Boolean));
  const named = entries
    .filter(([, path]) => missing.has(path))
    .map(([item, path]) => `${item} (~/${path})`);
  if (named.length) throw new LaneRefusal(`remote toolchain missing: ${named.join(', ')}`);
}

/** Refuses, before the build, a host whose owned resources would fail the fence; read-only. */
function checkLeftovers() {
  const overSsh = (file, args) => {
    // As the remote helper's own commands: systemctl --user needs the session's runtime directory.
    const env = 'XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"';
    const result = ssh(`${env} ${[file, ...args].map(q).join(' ')}`);
    if (result.status !== 0)
      throw new LaneRefusal(`remote owned-resource check failed: ${tail(result.stderr)}`);
    return result.stdout;
  };
  refuseLeftovers({ ownedInventory: ownedInventory(overSsh) });
}

/** Refuses, before any remote write, a staging filesystem this run's upload would crowd. */
function checkDisk(lane) {
  const names = [...lane.uploads, 'hashes.json'];
  const bytes = names.reduce((sum, name) => sum + statSync(join(lane.build, name)).size, 0);
  const result = ssh(
    'cd && df -Pk .local/share/dsh-team && { ls -1 .local/share/dsh-team/verify 2>/dev/null || true; }',
  );
  if (result.status !== 0)
    throw new LaneRefusal(`remote disk check failed: ${tail(result.stderr) || 'no answer'}`);
  const refusal = diskRefusal(result.stdout, bytes);
  if (refusal) throw new LaneRefusal(refusal);
}

/** Everything before the first remote write; a failure here clears the whole run directory. */
async function preUpload(lane) {
  lane.home = remoteHome();
  const layout = toolchainLayout(lane.pins);
  checkToolchain(layout);
  checkLeftovers();
  lane.node = `${lane.home}/${layout.node}/node`;
  lane.build = join(lane.dir, 'build');
  log(`build images from ${lane.sha}`);
  const run = randomUUID();
  const images = await buildImages({
    root: lane.root,
    sha: lane.sha,
    build: lane.build,
    tags: Object.fromEntries(ROLES.map((role) => [role, `dsh-team-test-${run}:${role}`])),
    labels: { 'dsh-team.test-run': run, 'dsh-team.source-sha': lane.sha },
    signal: interrupt,
  });
  lane.summary.images = images;
  capture('git', ['bundle', 'create', join(lane.build, 'source.bundle'), lane.branch], {
    cwd: lane.root,
  });
  const packages = lane.packages ? { packages: packageNames(lane.packages) } : {};
  writeFileSync(
    join(lane.build, 'lane.json'),
    JSON.stringify({
      head: lane.sha,
      label: lane.label,
      toolchain: layout,
      ...packages,
      capacity: lane.summary.capacity,
    }),
  );
  for (const helper of HELPERS) copyFileSync(join(SCRIPTS, helper), join(lane.build, helper));
  if (lane.packages) lane.uploads = [...UPLOADS, ...packageTars(lane.build, lane.packages)];
  const hashes = {};
  for (const name of lane.uploads)
    hashes[name] =
      images[name.replace('-image.tar', '')]?.sha256 ?? (await sha256File(join(lane.build, name)));
  writeFileSync(join(lane.build, 'hashes.json'), JSON.stringify(hashes));
  checkDisk(lane);
  save(lane);
}

/** scp to the staging root: any failure is retried, SCP_ATTEMPTS in all, within one deadline. */
async function send(lane) {
  const deadline = Date.now() + (override(TRANSFER_OVERRIDE) ?? TRANSFER_MS);
  let reason = '';
  for (let made = 0; ; made += 1) {
    const next = scpAttempt({ made, deadline, now: Date.now() });
    if (next.stop) throw stop('upload', `${reason} (${next.stop})`);
    await checkpoint();
    const sent = spawnSync(
      'scp',
      ['-q', ...SSH, ...lane.uploads, 'hashes.json', `${HOST}:${lane.remoteRoot}/`],
      { cwd: lane.build, encoding: 'utf8', timeout: next.timeout },
    );
    if (sent.status === 0) return;
    reason = tail(sent.stderr) || sent.error?.message || `scp exit ${String(sent.status)}`;
    if (scpAttempt({ made: made + 1, deadline, now: Date.now() }).stop) continue;
    log(`upload failed (${String(made + 1)}/${String(SCP_ATTEMPTS)}), retrying: ${reason}`);
    await wait(lane, RETRY_S);
  }
}

async function upload(lane) {
  await checkpoint();
  const staging = `${lane.home}/.local/share/dsh-team/verify`;
  lane.remoteRoot = `${staging}/${lane.label}-${randomBytes(4).toString('hex')}`;
  lane.summary.remoteRoot = lane.remoteRoot;
  lane.remoteStarted = true;
  save(lane);
  const made = ssh(`umask 077 && mkdir -p ${q(staging)} && mkdir ${q(lane.remoteRoot)}`);
  if (made.status !== 0) throw stop('upload', tail(made.stderr) || 'staging directory not created');
  log(`upload to ${HOST}:${lane.remoteRoot}`);
  await send(lane);
  await checkpoint();
  const prepared = ssh(remote(lane, 'prepare', lane.remoteRoot, lane.sha), { timeout: PREPARE_MS });
  if (prepared.status !== 0)
    throw stop('prepare', tail(prepared.stderr) || `exit ${String(prepared.status)}`);
  // An offline run compares each package's reported manifest digest with its own, before any unit.
  const checked = lane.packages
    ? preparedPackages(prepared.stdout, lane.packages, lane.summary.capacity)
    : { record: { verified: true } };
  lane.summary.prepare = checked.record;
  save(lane);
  if (!checked.record.verified) throw stop('prepare', checked.reason);
}

/** Reads one remote staging file (read-only `cat`), retrying transport failures. */
function fetchText(lane, name) {
  return poll(lane, `${name} read`, () => {
    const result = ssh(`cat ${q(`${lane.remoteRoot}/${name}`)}`);
    return result.status === 0 ? { value: result.stdout } : miss(result);
  });
}

async function runUnit(lane, kind, steps) {
  const name = `dsh-team-lane-${lane.label}-${kind}-${randomBytes(3).toString('hex')}`;
  log(`remote ${steps.join('+')} in user unit ${name}`);
  await checkpoint();
  const started = ssh(remote(lane, 'unit', lane.remoteRoot, lane.sha, name, ...steps));
  // A transport failure may follow a started unit; its deterministic name is polled either way.
  if (started.status !== 0 && !transport(started))
    return { reason: `unit not started: ${tail(started.stderr)}` };
  if (started.status !== 0) log(`unit ${name} start unconfirmed, polling: ${tail(started.stderr)}`);
  const state = await poll(
    lane,
    `unit ${name} state query`,
    () => {
      const result = ssh(remote(lane, 'unit-state', name));
      const value = result.stdout?.trim();
      if (result.status !== 0) return miss(result);
      if (!value) return { reason: 'empty unit state' };
      return UNIT_DONE.has(value) ? { value } : { pending: true };
    },
    UNIT_S,
  );
  if (state === undefined) return { reason: `unit ${name} state UNKNOWN`, unknown: true };
  const rows = (await fetchText(lane, 'steps.jsonl'))
    ?.split('\n')
    .filter(Boolean)
    .map((row) => JSON.parse(row));
  lane.summary.steps = rows ?? lane.summary.steps;
  // An unregistered unit reads `dead` too: after an unconfirmed start, no row of its own means it
  // may not have started yet, not that it finished.
  if (started.status !== 0 && !rows?.some((row) => steps.includes(row.step)))
    return {
      reason: `unit ${name} state UNKNOWN: start unconfirmed, no step record`,
      unknown: true,
    };
  return { rows: rows ?? [] };
}

async function installAndBuild(lane) {
  const { rows, reason } = await runUnit(lane, 'prep', ['install', 'build']);
  if (reason) throw stop('install', reason);
  for (const step of ['install', 'build']) {
    const row = rows.find((candidate) => candidate.step === step);
    if (row?.exit !== 0) throw stop(step, stepReason(step, row));
  }
  save(lane);
}

async function launchCustody(lane) {
  log('start custody pnpm test:docker with one observing SSH');
  await checkpoint();
  const deadline = Date.now() + LAUNCH_MS;
  const child = spawn('ssh', [...SSH, HOST, remote(lane, 'launch', lane.remoteRoot, lane.sha)], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk.toString()));
  const start = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), LAUNCH_MS);
    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const message = JSON.parse(line);
        if (message.ready === true) resolve(message.start);
      } catch {
        // Only the helper's JSON ready line matters; other output is ignored.
      }
    });
    child.once('close', () => resolve(undefined));
    child.once('close', () => clearTimeout(timer));
    // Interrupted: stop waiting; the observer is closed as usual and custody keeps running.
    interrupt.addEventListener('abort', () => resolve(undefined), { once: true });
  });
  return { child, start, deadline, stderr: () => tail(stderr) };
}

/**
 * The start custody recorded on the host when the observing SSH ended without its ready line:
 * the start object, null when the remote answered that none was recorded, or undefined when the
 * host stayed unreachable. A lost connection is never a custody-start verdict by itself.
 */
async function recordedStart(lane, observer) {
  const { child } = observer;
  // After a transport loss the remote helper may still be inside custody start: let its bound pass.
  if (child.exitCode === null || child.exitCode === 255)
    await delay(lane.interval ?? Math.max(0, observer.deadline - Date.now()), undefined, {
      signal: interrupt,
    });
  const text = await poll(lane, 'custody-start.json read', () => {
    const result = ssh(`cat ${q(`${lane.remoteRoot}/custody-start.json`)}`);
    if (result.status === 0) return { value: result.stdout };
    return transport(result) ? miss(result) : { value: null };
  });
  if (text === null || text === undefined) return text;
  try {
    const start = JSON.parse(text);
    return INVOCATION.test(start.invocation ?? '') ? start : null;
  } catch {
    return null;
  }
}

async function closeObserver(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((resolve) => child.once('close', resolve));
  child.stdin.end();
  const timer = setTimeout(() => child.kill('SIGTERM'), OBSERVER_CLOSE_MS);
  await closed;
  clearTimeout(timer);
}

function custodyStatus(lane, invocation) {
  return poll(
    lane,
    'custody status query',
    () => {
      const result = ssh(remote(lane, 'custody-status', lane.remoteRoot, invocation));
      let value;
      try {
        value = JSON.parse(result.stdout);
      } catch {
        // Unparseable output is a transport failure, never a verdict.
      }
      if (result.status !== 0 || typeof value?.state !== 'string')
        return { reason: tail(result.stderr) || `exit ${String(result.status)}` };
      return value.state === 'running' ? { pending: true } : { value };
    },
    STATUS_S,
  );
}

async function fetchStdout(lane, invocation) {
  const file = join(lane.dir, 'custody-stdout.log');
  const fetched = await poll(lane, 'custody stdout fetch', () => {
    interrupt.throwIfAborted();
    const output = openSync(file, 'w', 0o600);
    const result = spawnSync(
      'ssh',
      [...SSH, HOST, remote(lane, 'custody-logs', lane.remoteRoot, invocation)],
      {
        stdio: ['ignore', output, 'pipe'],
        encoding: 'utf8',
        timeout: PREPARE_MS,
      },
    );
    closeSync(output);
    return result.status === 0 ? { value: true } : miss(result);
  });
  if (!fetched) return;
  lane.summary.custody.stdoutSha256 = await sha256File(file);
  lane.summary.custody.tests = vitestCounts(readFileSync(file, 'utf8'));
}

async function custody(lane) {
  const observer = await launchCustody(lane);
  try {
    // Without the ready line the observer is lost and the host's own start record decides.
    const observed = observer.start ? {} : { observer: 'lost' };
    const unknown = (reason) => {
      lane.summary.custody = { ...observed, state: 'unknown', reason };
      process.stderr.write(`lane:vps: ${reason}; state UNKNOWN, nothing removed\n`);
      return false;
    };
    const start = observer.start ?? (await recordedStart(lane, observer));
    if (start === undefined) return unknown('custody start unrecorded, host unreachable');
    if (start === null) throw stop('custody-start', observer.stderr() || 'no ready line');
    const invocation = start.invocation;
    observed.invocation = invocation;
    if (!observer.start) log('observing SSH lost; continuing with the recorded custody start');
    lane.summary.custody = { ...observed, state: 'running' };
    save(lane);
    log(`custody invocation ${invocation}`);
    const status = await custodyStatus(lane, invocation);
    if (status === undefined) return unknown('custody status unreachable');
    writeFileSync(join(lane.dir, 'custody-status.json'), `${JSON.stringify(status, null, 2)}\n`);
    lane.summary.custody = {
      ...observed,
      state: status.state,
      head: status.head,
      cleanup: status.cleanup?.state,
      command: status.command,
      interruption: status.interruption,
      failure: status.failure,
      statusStdoutSha256: status.output?.stdout?.sha256 ?? null,
      stdoutSha256: null,
      tests: null,
    };
    log(`custody state ${status.state}`);
    if (status.state !== 'passed' && status.state !== 'failed') return false;
    await fetchStdout(lane, invocation);
    return true;
  } finally {
    await closeObserver(observer.child);
  }
}

async function deployAndFence(lane) {
  const { rows, reason, unknown } = await runUnit(lane, 'deploy', ['test:deploy']);
  const row = rows?.find((candidate) => candidate.step === 'test:deploy');
  const text = await fetchText(lane, 'test-deploy.log');
  if (text !== undefined) writeFileSync(join(lane.dir, 'test-deploy.log'), text);
  lane.summary.deploy = {
    exit: row?.exit ?? null,
    reason: reason ?? null,
    tests: text ? vitestCounts(text) : null,
  };
  if (unknown) {
    // test:deploy may still be running: an after snapshot now would observe nothing settled.
    process.stderr.write(
      'lane:vps: test:deploy unit state UNKNOWN; no host fence, nothing removed\n',
    );
    return;
  }
  log(`test:deploy exit ${String(lane.summary.deploy.exit)}; host fence`);
  await hostFence(lane, remote(lane, 'fence', lane.remoteRoot, lane.summary.custody.invocation));
}

/** The remote fence `command`'s before and after snapshots, retried as any read; recorded. */
async function hostFence(lane, command) {
  const fence = await poll(lane, 'host fence observation', () => {
    const result = ssh(command, { timeout: FENCE_MS });
    if (result.status !== 0) return miss(result);
    try {
      const { before, after } = JSON.parse(result.stdout);
      if (before && after) return { value: { before, after } };
    } catch {
      // Missing or partial output: retry, never a verdict.
    }
    return { reason: 'incomplete fence output' };
  });
  lane.summary.fence = fence ?? null;
  for (const side of ['before', 'after'])
    if (fence)
      writeFileSync(
        join(lane.dir, `host-${side}.json`),
        `${JSON.stringify(fence[side], null, 2)}\n`,
      );
}

/** Packs or reuses the offline packages before anything remote; a signal waits for the packer. */
async function packages(lane) {
  lane.packages = await preparePackages(lane.root, lane.offline, interrupt);
  lane.summary.packages = packageRecords(lane.packages);
  save(lane);
}

/** The offline unit, its log and counts, then the fence over the offline step's own journal. */
async function offlineAndFence(lane) {
  const { rows, reason, unknown } = await runUnit(lane, 'offline', ['test:offline']);
  const row = rows?.find((candidate) => candidate.step === 'test:offline');
  const text = await fetchText(lane, 'test-offline.log');
  if (text !== undefined) writeFileSync(join(lane.dir, 'test-offline.log'), text);
  const counts = await fetchText(lane, 'test-offline-counts.json');
  if (counts !== undefined) writeFileSync(join(lane.dir, 'test-offline-counts.json'), counts);
  lane.summary.offline = {
    exit: row?.exit ?? null,
    signal: row?.signal ?? null,
    reason: reason ?? row?.reason ?? null,
    counts: counts === undefined ? null : offlineCounts(counts),
    receipt: await fetchCapacityReceipt(lane.summary, (name) => fetchText(lane, name)),
  };
  if (unknown) {
    // The offline tests may still be running: an after snapshot now would observe nothing settled.
    process.stderr.write(
      'lane:vps:offline: test:offline unit state UNKNOWN; no host fence, nothing removed\n',
    );
    return;
  }
  log(`test:offline exit ${String(lane.summary.offline.exit)}; host fence`);
  await hostFence(lane, remote(lane, 'fence-offline', lane.remoteRoot));
}

function complete(lane) {
  lane.summary.state = 'completed';
  lane.summary.failed = lane.kind.failures(lane.summary);
  save(lane);
  writeFileSync(join(lane.dir, 'summary.txt'), lane.kind.text(lane.summary));
  const failed = lane.summary.failed;
  if (failed.length)
    process.stderr.write(`${lane.kind.prefix}: not a pass: ${failed.join(', ')}\n`);
  else log(`lane passed; evidence in .run/vps-lane/${lane.label}/`);
  return failed.length ? 1 : 0;
}

/**
 * The refusal for an interrupted run, exit 128 plus the signal number, and its failure record;
 * before upload, an offline run names what an unfinished packer left.
 */
function interruptedRun(lane) {
  const signal = interrupt.reason;
  const what = lane.remoteStarted
    ? `after the remote start; summary marked failed, nothing remote stopped (staging ${lane.remoteRoot})`
    : `before upload; this run's images and build directory removed, label ${lane.label} is free`;
  const refusal = new LaneRefusal(
    `interrupted by ${signal} ${what}${lane.offline && !lane.remoteStarted ? packLeftovers(lane.root, lane.offline) : ''}`,
    128 + constants.signals[signal],
  );
  const reason = `${signal}; remote units and custody keep running`;
  return Object.assign(refusal, { step: 'interrupted', reason });
}

async function runLane(args, kind) {
  for (const name of SIGNALS) process.on(name, onSignal);
  const lane = admit(args, kind);
  try {
    if (lane.offline) await packages(lane);
    await preUpload(lane);
    try {
      await upload(lane);
    } finally {
      rmSync(lane.build, { recursive: true, force: true });
    }
    await installAndBuild(lane);
    if (lane.offline) await offlineAndFence(lane);
    else if (await custody(lane)) await deployAndFence(lane);
    await checkpoint();
    return complete(lane);
  } catch (error) {
    // A signal decides, whatever failed after it: a child it stopped, or the abort itself.
    const fault = (await interrupted()) ? interruptedRun(lane) : error;
    if (!lane.remoteStarted) {
      rmSync(lane.dir, { recursive: true, force: true });
      throw fault;
    }
    lane.summary.state = 'failed';
    lane.summary.failure = { step: fault.step ?? 'lane', reason: fault.reason ?? fault.message };
    save(lane);
    writeFileSync(join(lane.dir, 'summary.txt'), lane.kind.text(lane.summary));
    throw fault;
  }
}

const [operation, ...args] = process.argv.slice(2);
const prefix = operation === 'post' ? 'lane:vps:post' : (KINDS[operation]?.prefix ?? 'lane:vps');
try {
  if (Object.hasOwn(KINDS, operation ?? '')) process.exitCode = await runLane(args, operation);
  else if (operation === 'post') process.exitCode = postLane(args);
  else throw new LaneRefusal('usage: vps-lane.mjs run|offline|post <arguments>', 2);
} catch (error) {
  process.stderr.write(`${prefix}: ${error.message}\n`);
  process.exitCode = error instanceof LaneRefusal ? error.code : 1;
}
