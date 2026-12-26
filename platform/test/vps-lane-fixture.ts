import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterEach, expect } from 'vitest';
import { TAGS } from './deploy-package-fixture.ts';
import type { Digests } from './deploy-package-fixture.ts';

const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));
const FAKE = fileURLToPath(new URL('./vps-lane-fake.mjs', import.meta.url));
// One lane child: a few hundred fake processes at a 1 ms interval; generous for loaded runners.
export const LANE_MS = 60_000;
// Background fake units settle within one lane bound after the lane itself returned.
const UNIT_SETTLE_MS = 10_000;
export const NODE_PIN = '24.9.1';
const PNPM_PIN = '10.9.2';
const HURL_PIN = '7.7.7';
// Differs from the lane checkout's own pin, so every run proves the pin is read from <sha>.
const CHROME_PIN = '150.0.7000.1';
const CHROME_LINE = /^(export const CHROME_VERSION = ')[^']*(';)$/m;
const TOOLCHAIN = '.local/share/dsh-team/toolchain';
const ACCEPTED_LOGIN = 'DankerMu';
const EMPTY_SHA256 = createHash('sha256').update('').digest('hex');
export const DOCUMENT_SERVER = TAGS.documentserver;
export const PIN = 'sha256:e3da62a847b9a5d51a11f73cfea1d9c13c3be3809614490d4edddcf01dcf919b';

interface Host {
  daemonPid: string;
  docker0: { ifindex: number; address: string; mtu: number };
  containers: { id: string; name: string; detail: string }[];
  volumes: string[];
  networks: string[];
  images: string[];
  labelledImages: string[];
  activeUnits: string[];
  present: string[];
  /** `docker <kind> inspect <name>` stderr, exit 1, by name. */
  inspectErrors?: Record<string, string>;
}

interface GhRun {
  databaseId: number;
  headSha: string;
  conclusion: string;
}

interface GhState {
  login: string;
  head: string;
  body: string;
  runs: GhRun[];
  statuses: { sha: string; state: string; context: string; creator: { login: string } }[];
  failEdit: number;
  failStatus: number;
  edits: number;
}

export interface Scenario {
  buildFail?: string;
  pullFail?: boolean;
  repoDigests?: Record<string, string[]>;
  /** Created, with a sentinel file, just before the RepoDigests answer. */
  claimOnRepoDigests?: string;
  logsFail?: boolean;
  oci: Record<string, string>;
  hostBefore: Host;
  hostAfter: Host;
  /** The host view from the upload until custody start; hostBefore when absent. */
  hostUploaded?: Host;
  targets: { kind: string; name: string }[];
  deployTargets: { kind: string; name: string }[];
  statuses: unknown[];
  stdout: string;
  exits: Record<string, number>;
  output: Record<string, string>;
  errput?: Record<string, string>;
  /** The remote `df -Pk` answer; ample when absent. */
  disk?: { sizeKiB: number; availableKiB: number };
  /** Seconds a pnpm step blocks after writing <state>/hanging. */
  hang?: Record<string, number>;
  /** A role whose build blocks, and `linger` seconds it outlasts SIGTERM (vps-lane-fake.mjs). */
  buildHold?: { role: string; linger: number };
  /** The offline step's resource journal entries; no journal when absent or empty. */
  offlineTargets?: { kind: string; name: string }[];
  /** The offline step's report: per file its test statuses; a string is written as is. */
  offlineReport?: { file: string; statuses: string[] }[] | string;
  /** The capacity proof file from the fake offline step, deliberately independent of vitest counts. */
  capacitySamples?: unknown[];
  /** The fake packer's answers (vps-lane-offline-fake.mjs). */
  pack?: { fail?: string; hold?: string; holdMs?: number };
}

export interface LaneOptions {
  /** `.tool-versions` text at the lane sha. */
  toolVersions?: string;
  /** Extra browser Dockerfile line, e.g. a COPY naming an absent file. */
  browserCopy?: string;
  /** `git config tar.umask`, which `git archive` applies to every entry. */
  tarUmask?: string;
  /** Remote toolchain entry left absent. */
  missingTool?: 'node' | 'pnpm' | 'hurl' | 'chrome';
  /** Platform layer mode for the first migration file. */
  migrationMode?: number;
  /** CHROME_VERSION at the lane sha; null removes the pin line. */
  chromePin?: string | null;
  /** DSH_TEAM_LANE_QUERY_MS for the lane child. */
  queryMs?: string;
  /** DSH_TEAM_LANE_TRANSFER_MS for the lane child. */
  transferMs?: string;
  /** DSH_TEAM_LANE_INTERVAL_MS for the lane child; 1 when absent. */
  interval?: string;
  /** Extra committed files; `deploy/*.sh` are committed 100755. */
  files?: Record<string, string | Buffer>;
  /** Extra committed symbolic links: path to link target. */
  links?: Record<string, string>;
  /** Gzip every saved layer; `truncated` keeps only the first half of each. */
  gzipLayers?: ArchiveShape['gzip'];
}

/** A signal sent to the lane once `when` holds; `group` sends it to the lane's process group. */
export interface Interrupt {
  signal: NodeJS.Signals;
  when: (stdout: string) => boolean;
  group?: boolean;
}

/** An offline package archive: `manifest.json` tags `tag`; `name` annotates the image manifest. */
export interface ArchiveShape {
  tag?: string;
  architecture?: string;
  name?: string;
  /** An attestation entry first in `index.json`. */
  attestation?: boolean;
  /** A second image manifest. */
  twoImages?: boolean;
  /** Layer compression; `truncated` gzips and keeps only the first half. */
  gzip?: 'whole' | 'truncated' | undefined;
}

export const STDOUT =
  '\u001b[32m Test Files  41 passed (41)\u001b[39m\n      Tests  377 passed (377)\n   Duration  1873.21s (transform 2.1s)\n';
const DEPLOY = ' Test Files  2 passed (2)\n      Tests  9 passed (9)\n   Duration  412.50s\n';
export const BODY =
  '## Summary\r\nShip it.\r\n\r\n## Test plan\r\n- unit\r\n\r\n## Runtime evidence\r\n\r\nPending.\r\n\r\n## Risk\r\nLow.\r\n';

const host = (): Host => ({
  daemonPid: '4242',
  docker0: { ifindex: 3, address: '02:42:ac:11:00:01', mtu: 1500 },
  containers: [
    {
      id: 'f00d',
      name: 'ragflow-rc2-ragflow-cpu-1',
      detail: 'f00dfeed|running|2026-11-01T00:00:00Z|0',
    },
  ],
  volumes: ['ragflow-rc2_esdata'],
  networks: ['bridge', 'host', 'none'],
  images: ['node:24.13.1-bookworm-slim'],
  labelledImages: [],
  activeUnits: [],
  present: [],
});

export const passed = (head: string) => ({
  head,
  state: 'passed',
  command: { exitCode: 0, signal: null, settled: true },
  interruption: 'none',
  failure: null,
  output: {
    complete: true,
    stdout: {
      bytes: Buffer.byteLength(STDOUT),
      sha256: createHash('sha256').update(STDOUT).digest('hex'),
    },
    stderr: { bytes: 0, sha256: EMPTY_SHA256 },
  },
  cleanup: { state: 'confirmed' },
});

function execute(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', COPYFILE_DISABLE: '1', ...env },
  });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

async function put(path: string, content: string | Buffer, mode = 0o644) {
  await mkdir(dirname(path), { recursive: true, mode: 0o755 });
  await writeFile(path, content);
  await chmod(path, mode);
}

const digest = (bytes: Buffer | string) =>
  `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/** A docker-save style OCI archive with one layer holding `files`, uncompressed unless `gzip`. */
async function ociArchive(directory: string, files: [string, number][], shape: ArchiveShape = {}) {
  const layer = join(directory, 'layer');
  for (const [path, mode] of files) {
    if (path.endsWith('/')) await mkdir(join(layer, path), { recursive: true });
    else await put(join(layer, path), `${path}\n`);
    await chmod(join(layer, path), mode);
  }
  const top = [...new Set(files.map(([path]) => path.split('/')[0] ?? ''))];
  for (const name of top) await chmod(join(layer, name), 0o755);
  execute('tar', ['-cf', join(directory, 'layer.tar'), '-C', layer, ...top], directory);
  const blobs = join(directory, 'oci', 'blobs', 'sha256');
  const blob = async (bytes: Buffer | string) => {
    const id = digest(bytes);
    await put(join(blobs, id.slice(7)), bytes);
    return { id, size: Buffer.byteLength(bytes) };
  };
  const tar = readFileSync(join(directory, 'layer.tar'));
  const packed = shape.gzip ? gzipSync(tar) : tar;
  const kept = shape.gzip === 'truncated' ? packed.length / 2 : packed.length;
  const layerBlob = await blob(packed.subarray(0, kept));
  const layerType = `application/vnd.oci.image.layer.v1.tar${shape.gzip ? '+gzip' : ''}`;
  const rootfs = { type: 'layers', diff_ids: [digest(tar)] };
  const architecture = shape.architecture ?? 'amd64';
  const config = await blob(JSON.stringify({ architecture, os: 'linux', rootfs }));
  const manifest = await blob(
    JSON.stringify({
      schemaVersion: 2,
      config: { mediaType: 'application/vnd.oci.image.config.v1+json', digest: config.id },
      layers: [{ mediaType: layerType, digest: layerBlob.id }],
    }),
  );
  const index = {
    schemaVersion: 2,
    manifests: [
      {
        mediaType: 'application/vnd.oci.image.manifest.v1+json',
        digest: manifest.id,
        size: manifest.size,
      },
    ],
  };
  const members = ['oci-layout', 'index.json', 'blobs'];
  if (shape.tag !== undefined) {
    const blobPath = (id: string) => `blobs/sha256/${id.slice(7)}`;
    const tagged = {
      Config: blobPath(config.id),
      RepoTags: [shape.tag],
      Layers: [blobPath(layerBlob.id)],
    };
    await put(join(directory, 'oci', 'manifest.json'), JSON.stringify([tagged]));
    members.push('manifest.json');
    const named = {
      annotations: { 'io.containerd.image.name': shape.name },
      platform: { os: 'linux', architecture },
    };
    const entry = async (body: string, extra: object) => {
      const made = await blob(body);
      return {
        mediaType: 'application/vnd.oci.image.manifest.v1+json',
        digest: made.id,
        size: made.size,
        ...extra,
      };
    };
    if (shape.name !== undefined) Object.assign(index.manifests[0] ?? {}, named);
    const subject = { annotations: { 'io.containerd.manifest.subject': manifest.id } };
    if (shape.attestation) index.manifests.unshift(await entry('{"attestation":1}', subject));
    if (shape.twoImages) index.manifests.push(await entry('{"image":2}', named));
  }
  await put(join(directory, 'oci', 'index.json'), JSON.stringify(index));
  await put(join(directory, 'oci', 'oci-layout'), '{"imageLayoutVersion":"1.0.0"}');
  const archive = join(directory, 'image.tar');
  execute('tar', ['-cf', archive, '-C', join(directory, 'oci'), ...members], directory);
  return { archive, manifest: manifest.id, config: config.id };
}

/** Each role's layer: the platform holds the files whose modes buildImages checks. */
const layers = (migrationMode: number): Record<string, [string, number][]> => ({
  platform: [
    ['app/platform/dist/db/migrations/', 0o755],
    ['app/platform/dist/db/migrations/1-initial.sql', migrationMode],
    ['app/images/dsh-user/catalog.json', 0o644],
  ],
  user: [['opt/dsh-team/catalog.json', 0o444]],
  browser: [['opt/dsh-team/probe-browser-runtime.mjs', 0o644]],
});

async function images(directory: string, migrationMode: number, gzip: ArchiveShape['gzip']) {
  const archives: Record<string, string> = {};
  for (const [role, files] of Object.entries(layers(migrationMode))) {
    await mkdir(join(directory, role), { recursive: true });
    archives[role] = (await ociArchive(join(directory, role), files, { gzip })).archive;
  }
  return archives;
}

/** The lane checkout's browser runtime script with the pin line set to `pin` (null: removed). */
function browserRuntime(pin: string | null) {
  const text = readFileSync(join(REPOSITORY, 'scripts/probe-browser-runtime.mjs'), 'utf8');
  if (!CHROME_LINE.test(text))
    throw new Error('probe-browser-runtime.mjs has no CHROME_VERSION line');
  return text.replace(CHROME_LINE, pin === null ? '' : `$1${pin}$2`);
}

async function repository(directory: string, options: LaneOptions) {
  const copy = (name: string) => `COPY --from=browser-runtime /${name} /opt/dsh-team/${name}\n`;
  const files: Record<string, string> = {
    '.tool-versions': options.toolVersions ?? `nodejs ${NODE_PIN}\npnpm ${PNPM_PIN}\n`,
    '.github/workflows/ci.yml': `env:\n  HURL_VERSION: "${HURL_PIN}"\n`,
    'images/browser-verification/Dockerfile': `FROM base\n${copy('probe-browser-runtime.mjs')}${copy('byte-listener.mjs')}${options.browserCopy ?? ''}`,
    'scripts/probe-browser-runtime.mjs': browserRuntime(
      options.chromePin === undefined ? CHROME_PIN : options.chromePin,
    ),
    'scripts/byte-listener.mjs': 'export {};\n',
    'platform/Dockerfile': 'FROM base\n',
    'images/dsh-user/Dockerfile': 'FROM base\n',
    'plugins/alpha/index.js': 'export {};\n',
    'plugins/beta/index.js': 'export {};\n',
  };
  for (const [path, content] of Object.entries(files)) await put(join(directory, path), content);
  for (const [path, content] of Object.entries(options.files ?? {}))
    await put(join(directory, path), content, /^deploy\/[^/]+\.sh$/.test(path) ? 0o755 : 0o644);
  for (const [path, target] of Object.entries(options.links ?? {}))
    await symlink(target, join(directory, path));
  const git = (...args: string[]) => execute('git', args, directory, { HOME: directory });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=lane', '-c', 'user.email=lane@example.invalid', 'add', '.');
  git('-c', 'user.name=lane', '-c', 'user.email=lane@example.invalid', 'commit', '-qm', 'base');
  if (options.tarUmask) git('config', 'tar.umask', options.tarUmask);
  return git('rev-parse', 'HEAD');
}

async function toolchain(home: string, options: LaneOptions, pnpmShim: string) {
  const root = join(home, TOOLCHAIN);
  const node = join(root, `node-v${NODE_PIN}-linux-x64`, 'bin');
  const pnpm = join(root, `pnpm-${PNPM_PIN}`, 'node_modules', '.bin');
  const chrome = join(root, `chrome-${CHROME_PIN}`, 'chrome-headless-shell-linux64');
  if (options.missingTool !== 'node') {
    await mkdir(node, { recursive: true });
    await symlink(process.execPath, join(node, 'node'));
  }
  if (options.missingTool !== 'pnpm') await put(join(pnpm, 'pnpm'), pnpmShim, 0o755);
  if (options.missingTool !== 'hurl')
    await mkdir(join(root, `hurl-${HURL_PIN}`, 'usr', 'bin'), { recursive: true });
  if (options.missingTool !== 'chrome') await put(join(chrome, 'chrome-headless-shell'), '', 0o755);
}

const shim = (state: string, tool: string) =>
  `#!/bin/bash\nexec "${process.execPath}" "${FAKE}" "${state}" ${tool} "$@"\n`;

/** Fast bash fakes: SSH retries spawn many of them. */
function bashFakes(state: string, bin: string, remote: string) {
  const log = `{ printf '%s' "$(basename "$0")"; for a in "$@"; do printf '\\037%s' "$a"; done; printf '\\n'; } >> "${state}/calls.log"`;
  const ssh = `#!/bin/bash
${log}
while [ $# -gt 0 ]; do case $1 in -o) shift 2;; -*) shift;; *) break;; esac; done
[ "$1" = giap-vps ] || exit 255
shift; cmd="$*"
if [ -f "${state}/ssh-fail" ]; then
  read -r count pattern < "${state}/ssh-fail"
  if [ "$count" -gt 0 ] && [[ "$cmd" == *"$pattern"* ]]; then
    echo "$((count - 1)) $pattern" > "${state}/ssh-fail"
    echo 'ssh: connect to host giap-vps port 22: Operation timed out' >&2; exit 255
  fi
fi
run() { cd "${remote}" && /usr/bin/env -i HOME="${remote}" PATH="${bin}:/usr/bin:/bin" LANG=C.UTF-8 /bin/bash -c "$cmd"; }
# ssh-drop: run the first matching command with no session I/O, then lose the connection.
if [ -f "${state}/ssh-drop" ] && [[ "$cmd" == *"$(cat "${state}/ssh-drop")"* ]]; then
  rm "${state}/ssh-drop"; run < /dev/null > /dev/null 2>&1
  echo 'Connection to giap-vps closed by remote host.' >&2; exit 255
fi
# ssh-delay: hold the first matching command for <seconds> before it runs.
if [ -f "${state}/ssh-delay" ]; then
  read -r seconds pattern < "${state}/ssh-delay"
  if [[ "$cmd" == *"$pattern"* ]]; then rm "${state}/ssh-delay"; sleep "$seconds"; fi
fi
cd "${remote}" && exec /usr/bin/env -i HOME="${remote}" PATH="${bin}:/usr/bin:/bin" LANG=C.UTF-8 /bin/bash -c "$cmd"
`;
  const scp = `#!/bin/bash
${log}
files=(); while [ $# -gt 0 ]; do case $1 in -o) shift 2;; -*) shift;; *) files+=("$1"); shift;; esac; done
dest=\${files[\${#files[@]}-1]}; unset 'files[\${#files[@]}-1]'
[ "\${dest%%:*}" = giap-vps ] || exit 255
if [ -f "${state}/scp-fail" ]; then
  read -r count < "${state}/scp-fail"
  if [ "$count" -gt 0 ]; then echo "$((count - 1))" > "${state}/scp-fail"; echo 'lost connection' >&2; exit 1; fi
fi
# scp-delay <seconds>: the first call past the scp-fail count waits, then copies as usual.
if [ -f "${state}/scp-delay" ]; then read -r s < "${state}/scp-delay"; rm "${state}/scp-delay"; sleep "$s"; fi
# scp-hang: a call past the scp-fail count blocks until killed.
[ -f "${state}/scp-hang" ] && exec sleep 600 < /dev/null > /dev/null 2>&1
cp "\${files[@]}" "\${dest#giap-vps:}" || exit 1
if [ -f "${state}/scp-tamper" ]; then printf x >> "\${dest#giap-vps:}/$(cat "${state}/scp-tamper")"; fi
# scp-swap <name> <file>: the copied <name> becomes <file>, and its hashes.json digest follows it.
if [ -f "${state}/scp-swap" ]; then
  read -r name file < "${state}/scp-swap"; d=\${dest#giap-vps:}; cp "$file" "$d/$name" || exit 1
  sum=$(sha256sum < "$d/$name") && sed -E "s/(\\"$name\\":\\")[0-9a-f]{64}/\\1\${sum%% *}/" "$d/hashes.json" > "$d/h" && mv "$d/h" "$d/hashes.json"
fi
touch "${state}/uploaded"
`;
  // Records every tar call, local or remote, then runs the system tar.
  const tar = `#!/bin/bash\n${log}\nPATH=/usr/bin:/bin exec tar "$@"\n`;
  const sg = `#!/bin/bash\n${log}\n[ "$1" = docker ] && [ "$2" = -c ] || exit 2\nexec /bin/bash -c "$3"\n`;
  const systemdRun = `#!/bin/bash
${log}
unit=; bound=; while [ $# -gt 0 ]; do case $1 in --unit) unit=$2; shift 2;; -p) [[ $2 == RuntimeMaxSec=* ]] && bound=1; shift 2;; --) shift; break;; -*) shift;; *) break;; esac; done
mkdir -p "${state}/units"; echo running > "${state}/units/$unit"
# unit-expire <part>: a bounded unit whose name holds <part> is stopped as RuntimeMaxSec stops it,
# SIGTERM to its whole process group, once a step hangs.
expire=; [ -n "$bound" ] && [ -f "${state}/unit-expire" ] && [[ $unit == *"$(cat "${state}/unit-expire")"* ]] && expire=1
( set -m; "$@" & pid=$!
  if [ -n "$expire" ]; then
    while kill -0 "$pid" 2> /dev/null && [ ! -f "${state}/hanging" ]; do sleep 0.05; done
    kill -TERM -- -"$pid"
  fi
  wait "$pid"; echo dead > "${state}/units/$unit" ) < /dev/null > /dev/null 2>&1 &
`;
  return { ssh, scp, sg, 'systemd-run': systemdRun, tar };
}

export interface Lane {
  repo: string;
  sha: string;
  remote: string;
  state: string;
  /** The fake tools directory, for children that are not the lane. */
  bin: string;
  runDir: (label: string) => string;
  scenario: (change: (scenario: Scenario) => void) => Promise<void>;
  gh: (change: (state: GhState) => void) => Promise<void>;
  ghState: () => GhState;
  calls: () => { tool: string; args: string[] }[];
  /** Runs a root node script, under `umask` when given, sending `interrupts` in order. */
  lane: (
    script: 'lane:vps' | 'lane:vps:offline' | 'lane:vps:post' | 'offline:pack',
    args: string[],
    umask?: string,
    interrupts?: Interrupt[],
  ) => Promise<LaneResult>;
  secret: string;
  local: string;
  cleanup: () => Promise<void>;
}

interface LaneResult {
  status: number | null;
  signal?: NodeJS.Signals;
  stdout: string;
  stderr: string;
}

function laneArgv(script: string) {
  const pkg = JSON.parse(readFileSync(join(REPOSITORY, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  const [command, entry, ...rest] = (pkg.scripts[script] ?? '').split(' ');
  if (command !== 'node' || entry === undefined) throw new Error(`${script} is not a node script`);
  return [join(REPOSITORY, entry), ...rest];
}

/** Sends each interrupt, in order, once its condition on the lane's stdout so far holds. */
function sendInterrupts(child: ChildProcess, stdout: () => string, interrupts: Interrupt[]) {
  const pending = [...interrupts];
  const timer = setInterval(() => {
    const next = pending[0];
    if (!next?.when(stdout())) return;
    pending.shift();
    if (!next.group) child.kill(next.signal);
    else if (child.exitCode === null && child.signalCode === null)
      process.kill(-(child.pid ?? 0), next.signal);
  }, 20);
  child.once('close', () => {
    clearInterval(timer);
  });
}

async function settleUnits(state: string) {
  const units = join(state, 'units');
  // Bounded wait for background fake units so cleanup never races a running child.
  for (let waited = 0; waited < UNIT_SETTLE_MS && existsSync(units); waited += 20) {
    const running = readdirSync(units).some(
      (name) => readFileSync(join(units, name), 'utf8').trim() === 'running',
    );
    if (!running) return;
    await delay(20);
  }
}

async function setUpLane(root: string, options: LaneOptions): Promise<Lane> {
  const [local, remote, fake] = ['local', 'remote', 'fake'].map((name) => join(root, name)) as [
    string,
    string,
    string,
  ];
  const [repo, home, bin, state] = [
    join(local, 'repo'),
    join(local, 'home'),
    join(fake, 'bin'),
    join(fake, 'state'),
  ];
  for (const directory of [repo, home, bin, state, remote])
    await mkdir(directory, { recursive: true });
  const sha = await repository(repo, options);
  const secret = `CANARY${randomUUID().replaceAll('-', '')}`;
  await put(
    join(remote, '.config/dsh-team/docker-proxy.json'),
    JSON.stringify({ HTTP_PROXY: `http://lane:${secret}@127.0.0.1:9/`, NO_PROXY: 'localhost' }),
    0o600,
  );
  await chmod(join(remote, '.config/dsh-team'), 0o700);
  await toolchain(remote, options, shim(state, 'pnpm'));
  for (const tool of ['docker', 'gh', 'systemctl', 'ip', 'df'])
    await put(join(bin, tool), shim(state, tool), 0o755);
  for (const [tool, body] of Object.entries(bashFakes(state, bin, remote)))
    await put(join(bin, tool), body, 0o755);
  const scenario: Scenario = {
    oci: await images(join(fake, 'oci'), options.migrationMode ?? 0o644, options.gzipLayers),
    hostBefore: host(),
    hostAfter: host(),
    targets: [
      { kind: 'container', name: 'dsh-team-case-1' },
      { kind: 'network', name: 'dsh-team-net-1' },
    ],
    deployTargets: [{ kind: 'volume', name: 'dsh-team-volume-1' }],
    statuses: [{ head: sha, state: 'running' }, passed(sha)],
    stdout: STDOUT,
    exits: {},
    output: { 'test:deploy': DEPLOY },
  };
  const gh: GhState = {
    login: ACCEPTED_LOGIN,
    head: sha,
    body: BODY,
    runs: [
      { databaseId: 11, headSha: sha, conclusion: 'failure' },
      { databaseId: 12, headSha: sha, conclusion: 'success' },
      { databaseId: 13, headSha: 'f'.repeat(40), conclusion: 'failure' },
    ],
    statuses: [],
    failEdit: 0,
    failStatus: 0,
    edits: 0,
  };
  const json = (file: string, value: unknown) =>
    writeFile(join(state, file), JSON.stringify(value));
  await json('scenario.json', scenario);
  await json('gh.json', gh);
  await writeFile(join(state, 'calls.log'), '');
  const ghState = () => JSON.parse(readFileSync(join(state, 'gh.json'), 'utf8')) as GhState;
  return {
    repo,
    sha,
    remote,
    state,
    bin,
    secret,
    local,
    runDir: (label) => join(repo, '.run', 'vps-lane', label),
    scenario: async (change) => {
      change(scenario);
      await json('scenario.json', scenario);
    },
    gh: async (change) => {
      const current = ghState();
      change(current);
      await json('gh.json', current);
    },
    ghState,
    calls: () =>
      readFileSync(join(state, 'calls.log'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [tool = '', ...args] = line.split('\x1f');
          return { tool, args };
        }),
    lane: (script, args, umask, interrupts = []) =>
      new Promise((resolve, reject) => {
        const argv = [process.execPath, ...laneArgv(script), ...args];
        // spawn has no umask option: the shell sets it, then execs node (deploy-package-fixture).
        const shell = umask ? ['-c', 'umask "$0" && exec "$@"', umask, ...argv] : undefined;
        const child = spawn(shell ? '/bin/sh' : process.execPath, shell ?? argv.slice(1), {
          cwd: repo,
          env: {
            // macOS keeps sha256sum, which the package self-check needs, in /sbin.
            PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
            HOME: home,
            LANG: 'C.UTF-8',
            DSH_TEAM_LANE_INTERVAL_MS: options.interval ?? '1',
            ...(options.queryMs === undefined ? {} : { DSH_TEAM_LANE_QUERY_MS: options.queryMs }),
            ...(options.transferMs === undefined
              ? {}
              : { DSH_TEAM_LANE_TRANSFER_MS: options.transferMs }),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: LANE_MS,
          // The lane handles SIGTERM, the default; only SIGKILL ends a stuck one at the bound.
          killSignal: 'SIGKILL',
          // Its own process group, so a group interrupt reaches the lane's children as Ctrl-C does.
          detached: interrupts.length > 0,
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
        child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
        child.once('error', reject);
        if (interrupts.length) sendInterrupts(child, () => stdout, interrupts);
        child.once('close', (status, signal) => {
          resolve({ status, stdout, stderr, ...(signal ? { signal } : {}) });
        });
      }),
    cleanup: async () => {
      await settleUnits(state);
      await rm(root, { recursive: true, force: true });
    },
  };
}

/** A fresh lane world; a failed setup removes its own temporary root. */
export async function createLane(options: LaneOptions = {}): Promise<Lane> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-team-vps-lane-'));
  try {
    return await setUpLane(root, options);
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

// A case runs at most three lane children (run, post, rerun) back to back.
export const CASE_MS = LANE_MS * 3;
export const OTHER = 'e'.repeat(40);

/** Registers this file's lane cleanup; returns the lane creator its cases use. */
export function useLanes() {
  const lanes: Lane[] = [];
  afterEach(async () => {
    for (const lane of lanes.splice(0)) await lane.cleanup();
  });
  return async (options: LaneOptions = {}) => {
    const lane = await createLane(options);
    lanes.push(lane);
    return lane;
  };
}

export const run = (lane: Lane, label: string, sha = lane.sha, branch = 'main') =>
  lane.lane('lane:vps', [label, sha, branch]);
/** Runs the lane on `main` at the fixture head, sending `interrupts` in order. */
export const interrupt = (lane: Lane, label: string, ...interrupts: Interrupt[]) =>
  lane.lane('lane:vps', [label, lane.sha, 'main'], undefined, interrupts);
export const post = (lane: Lane, label: string, ...extra: string[]) =>
  lane.lane('lane:vps:post', ['42', label, ...extra]);
export const summary = (lane: Lane, label: string) =>
  JSON.parse(readFileSync(join(lane.runDir(label), 'summary.json'), 'utf8')) as {
    state: string;
    head: string;
    failed: string[];
    remoteRoot: string;
    failure: { step: string; reason: string } | null;
    custody: { state: string; invocation: string; observer?: string } | null;
    deploy: { exit: number | null; reason: string | null } | null;
    steps: { step: string; exit: number | null; signal: string | null }[];
    images: Record<string, { id: string; sha256: string }>;
  };
export const tools = (lane: Lane, tool: string) =>
  lane.calls().filter((call) => call.tool === tool);
export const sshCommands = (lane: Lane) => tools(lane, 'ssh').map((call) => call.args.at(-1) ?? '');
export const ownImages = (lane: Lane) =>
  existsSync(join(lane.state, 'images')) ? readdirSync(join(lane.state, 'images')) : [];
export const pnpmCalls = (lane: Lane, step: string) =>
  existsSync(join(lane.state, `pnpm-${step}-env.json`));

/** No call removes, stops or cancels anything except the lane's own local image tags. */
export function expectNoRemoteMutation(lane: Lane) {
  for (const command of sshCommands(lane))
    expect(command).not.toMatch(/\b(rm|rmdir|unlink|cancel|stop|prune|kill)\b/);
  for (const call of tools(lane, 'docker')) {
    if (call.args[0] === 'image' && call.args[1] === 'rm')
      expect(call.args[2]).toMatch(/^dsh-team-test-[a-f0-9-]{36}:(platform|user|browser)$/);
    else expect(call.args.join(' ')).not.toMatch(/\b(rm|rmi|prune|kill|stop)\b/);
  }
  for (const call of tools(lane, 'systemctl')) expect(call.args).not.toContain('stop');
}

const PLUGINS = ['--build-context', 'alpha=plugins/alpha', '--build-context', 'beta=plugins/beta'];
const BROWSER = 'images/browser-verification';
/** Each role's buildx arguments after `-t <tag>`, for the fixture repository. */
export const ROLE_ARGS: Record<string, string[]> = {
  platform: ['-f', 'platform/Dockerfile', '.'],
  user: ['-f', 'images/dsh-user/Dockerfile', ...PLUGINS, 'images/dsh-user'],
  browser: [
    ...['-f', `${BROWSER}/Dockerfile`, '--build-context', 'browser-runtime=../browser-context'],
    BROWSER,
  ],
};

/** Only the `--build-context` pairs between `-f <file>` and the context compare as a set. */
export function contextsAsSet(args: string[]) {
  const from = args.indexOf('-f') + 2;
  const pairs: string[][] = [];
  for (let at = from; at < args.length - 1; at += 2) pairs.push(args.slice(at, at + 2));
  return [...args.slice(0, from), ...pairs.sort().flat(), ...args.slice(-1)];
}

/** A docker call the fake answers as a local image call (vps-lane-fake.mjs `docker`). */
export const isLocalImageCall = ([verb = '', noun, flag]: string[]) =>
  ['buildx', 'save', 'pull'].includes(verb) ||
  (verb === 'image' && (noun === 'rm' || (noun === 'inspect' && flag === '--format')));
export const dockerCalls = (lane: Lane) =>
  lane
    .calls()
    .filter(({ tool }) => tool === 'docker')
    .map(({ args }) => args);

/**
 * Archives as `docker save` writes them for the offline package's tags, each with an attestation
 * entry first (the Document Server in its real shape), and a local Document Server tag carrying
 * `PIN`. Returns each archive's image manifest and config digest.
 */
export async function packageImages(lane: Lane, documentServer: ArchiveShape = {}) {
  const sha12 = lane.sha.slice(0, 12);
  const { platform = [], user = [] } = layers(0o644);
  const ds = { tag: DOCUMENT_SERVER, name: `docker.io/${DOCUMENT_SERVER}`, attestation: true };
  const shapes: [keyof Digests, [string, number][], ArchiveShape][] = [
    ['platform', platform, { tag: `dsh-team-platform:${sha12}`, attestation: true }],
    ['user', user, { tag: `dsh-team-user:${sha12}`, attestation: true }],
    ['documentserver', [['etc/onlyoffice/local.json', 0o644]], { ...ds, ...documentServer }],
  ];
  const digests = {} as Digests;
  const oci: Record<string, string> = {};
  for (const [role, files, shape] of shapes) {
    const directory = join(dirname(lane.state), 'package', role);
    await mkdir(directory, { recursive: true });
    const { archive, ...pair } = await ociArchive(directory, files, shape);
    oci[role] = archive;
    digests[role] = pair;
  }
  await lane.scenario((scenario) => {
    scenario.oci = { ...scenario.oci, ...oci };
    scenario.repoDigests = { [DOCUMENT_SERVER]: [`onlyoffice/documentserver@${PIN}`] };
  });
  await put(join(lane.state, 'images', encodeURIComponent(DOCUMENT_SERVER)), 'documentserver');
  return digests;
}
