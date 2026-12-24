import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

// Shared by the backup, restore and upgrade integration tests: the `docker`
// stand-in they put on PATH, its world, snapshots and the backup.json layout (tasks.md group 32).

interface Answer {
  status: number;
  stdout: string;
}
interface Container {
  image?: string;
  configImage?: string;
  env?: string[];
  /** Volume mounts as [volume name, mount path]. */
  mounts?: [string, string][];
  /** The `dsh-team.user` label, absent when the container has none. */
  user?: string;
  running?: boolean;
}
interface Bridge {
  name: string;
  id: string;
  /** Docker may clear the network ID in a stopped container's attachment. */
  attachedId?: string;
  user: string;
  driver?: string;
  subnet?: string;
  compose?: boolean;
  peer?: string;
}
export interface World {
  platformBridges: Bridge[];
  primary: string;
  composePlatform: string;
  platformRestarted: boolean;
  containers: Record<string, Container>;
  /** By tag and by ID: the image ID and the paths its config declares as volumes. */
  images: Record<string, { id: string; volumes: string[] }>;
  /** Volume name to its `dsh-team.user` label, null when it has none. */
  volumes: Record<string, string | null>;
  help: Answer;
  busy: Answer;
  /** Exit status of the in-container /healthz probe. */
  health: number;
  /** A call whose space-joined arguments contain one of these exits 1 and does nothing else. */
  fail: string[];
  /** Content digests by mount source; absent sources answer contentDigest(source). */
  digests: Record<string, string>;
  /** The archive helper of this mount source reports a stream digest that is not its output's. */
  badStream: string;
  /** A call containing this writes HELD, waits for RELEASE, then exits 1. */
  hold: string;
  /** Containers whose `{{.State.Running}}` stays `true` after any stop (another compose project
   * owns them); every other existing container answers `false`. */
  unstoppable: string[];
}
export interface Call {
  argv: string[];
  composeFile?: string;
  /** sha256 of the deployment directory's .env when a compose call starts. */
  env?: string;
  /** sha256 of the deployment directory's deploy/compose.yml when a compose call starts. */
  composeYml?: string;
  /** sha256 of what a restore helper read from its standard input. */
  stdin?: string;
}

const HELD = 'held';
const RELEASE = 'release';
export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export const contentDigest = (source: string) => sha256(`content of ${source}`);
export const archiveBody = (source: string) => `archive of ${source}\n`;
export const ENV_FORMAT = (key: string) =>
  `{{range .Config.Env}}{{if eq (index (split . "=") 0) "${key}"}}{{.}}{{end}}{{end}}`;
export const MOUNTS_FORMAT =
  '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name .Destination}}{{end}}{{end}}';
const LOCAL_BINDS =
  '{{range .Mounts}}{{if and (eq .Type "bind") .RW (eq .Source .Destination)}}{{println .Destination}}{{end}}{{end}}';
export const VOLUMES_FORMAT = '{{range $path, $v := .Config.Volumes}}{{println $path}}{{end}}';
export const LABEL_FORMAT = '{{index .Labels "dsh-team.user"}}';
export const PLATFORM_ID = sha256('platform container');
const ATTACHMENTS =
  '{{println .Id .Name .State.Running .HostConfig.NetworkMode}}{{range $n, $e := .NetworkSettings.Networks}}{{println $n $e.NetworkID}}{{end}}';
export const BRIDGE =
  '{{.Id}} {{.Name}} {{.Driver}} {{.Internal}} {{.EnableIPv6}} {{len .IPAM.Config}} {{range .IPAM.Config}}{{.Subnet}} {{end}}{{printf "%q" (index .Labels "dsh-team.user")}}{{if index .Labels "com.docker.compose.network"}} compose{{end}}{{range .Containers}}{{if ne .Name "dsh-team-documentserver-net"}} {{.Name}}{{end}}{{end}}';
export const employeeBridge = (user: string): Bridge => ({
  name: `dsh-team-net-${user}`,
  id: sha256(`bridge ${user}`),
  user,
});
export const PLATFORM_READS = [
  'compose --project-directory . --env-file .env ps --all --quiet platform',
  `container inspect --format ${ATTACHMENTS} ${PLATFORM_ID}`,
];

const repo = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
export const SCRIPTS = { backup: repo('deploy/backup.sh'), restore: repo('deploy/restore.sh') };
const TIME = '2026-12-23T08:09:10Z';
export const CANARY = `canary-${sha256('env canary').slice(0, 16)}`;
export const A = 'a1b2c3d4e5f6';
export const B = 'b6f5e4d3c2a1';
export const HELP = 'Usage: admin create <email> | admin delete <email> | probe ragflow | busy\n';
export const TAGS = {
  platform: 'dsh-team-platform:0123456789ab',
  user: 'dsh-team-user:0123456789ab',
  documentserver: 'onlyoffice/documentserver:9.4.0',
};
export const IDS = {
  platform: `sha256:${sha256('platform image')}`,
  user: `sha256:${sha256('user image')}`,
  documentserver: `sha256:${sha256('documentserver image')}`,
};
/** The three volumes the Document Server image declares, in byte order. */
export const DS_PATHS = ['/var/lib/onlyoffice', '/var/log/onlyoffice', '/var/www/onlyoffice/Data'];
export const anonymous = (path: string) => sha256(`anonymous ${path}`);
const volumeNames = (user: string) => [`dsh-team-home-${user}`, `dsh-team-work-${user}`];
/** The four employee volumes of A and B in byte order. */
export const EMPLOYEE_VOLUMES = [...volumeNames(A), ...volumeNames(B)].sort();

export interface Scene {
  /** Snapshotted: the deployment, data and managed-config directories and the backups. */
  root: string;
  deployment: string;
  data: string;
  managed: string;
  backups: string;
  /** Not snapshotted: the stand-in's bin, state and TMPDIR. */
  harness: string;
  world: World;
}
const scenes: string[] = [];

const ENV_KEYS = ['PLATFORM_DATA_DIR', 'PLATFORM_MANAGED_CONFIG_DIR', 'PLATFORM_USER_IMAGE'];
/** Each case's `docker`: POSIX sh, so a run of some 40 calls costs milliseconds, not node starts.
 * It logs every call (arguments joined by US, then RS-separated COMPOSE_FILE, the .env digest of
 * a compose call, the stdin digest of a restore helper and the deploy/compose.yml digest of a
 * compose call, GS-terminated) and answers from the
 * files writeWorld() makes. Only the exact `--format` templates of the scripts are known; any
 * other call exits 2, so a template change fails the case. Only upgrade tests install a
 * "started" handler to simulate Compose applying the image configuration on up. */
const STAND_IN = `#!/bin/sh
set -u
S=$DOCKER_STAND_IN
joined="$*"
unknown() {
  printf 'stand-in: unexpected call: %s\\n' "$joined" >&2
  exit 2
}
field() {
  awk -F '\\t' -v k="$2" '$1 == k { print $2; f = 1 } END { exit !f }' "$S/$1"
}
retag() {
  awk -F '\\t' -v k="$1" '$1 != k' "$S/images" > "$S/tags" || exit 1
  if [ -n "$2" ]; then printf '%s\\t%s\\n' "$1" "$2" >> "$S/tags"; fi
  /bin/mv "$S/tags" "$S/images" || exit 1
}
mount='' next='' last='' mode=''
for arg in "$@"; do
  [ "$next" != mount ] || mount=$arg
  next=''
  [ "$arg" != --mount ] || next=mount
  mode=$last
  last=$arg
done
cf='' env='' stdin='' yml=''
if [ "$1" = compose ]; then
  cf=\${COMPOSE_FILE-}
  env=$(sha256sum < .env | cut -c 1-64)
  yml=$(sha256sum < deploy/compose.yml | cut -c 1-64)
fi
if [ "$1" = run ] && [ "$mode" = restore ]; then stdin=$(sha256sum | cut -c 1-64); fi
{ printf '%s\\037' "$@"; printf '\\036%s\\036%s\\036%s\\036%s\\035' "$cf" "$env" "$stdin" "$yml"; } >> "$S/calls"
hold=''
read -r hold < "$S/hold" || :
if [ -n "$hold" ]; then
  case $joined in
    *"$hold"*)
      : > "$S/${HELD}"
      # dash runs its TERM trap only after this foreground child exits: wait for the test.
      while [ ! -e "$S/${RELEASE}" ]; do /bin/sleep 0.05; done
      exit 1 ;;
  esac
fi
while IFS= read -r part; do
  case $joined in *"$part"*) exit 1 ;; esac
done < "$S/fail"
case $1 in
  load)
    [ "$2" = --input ] && [ -f "$3" ] || unknown
    if [ "$3" = images/documentserver.tar ] && [ -f "$S/../loaded" ]; then
      retag '${TAGS.documentserver}' "$(cat "$S/../loaded")"
      if [ -e "$S/../partial-switch" ] && [ -e "$S/start" ]; then exit 1; fi
      if [ -e "$S/../partial-load" ]; then exit 1; fi
    fi ;;
  container)
    [ "$2 $3" = 'inspect --format' ] || unknown
    if [ "$5" = '${PLATFORM_ID}' ]; then
      case $4 in
        '${ATTACHMENTS}') cat "$S/attachments" ;;
        '{{.Name}} {{.State.Running}}') cat "$S/restarted" ;;
        *) unknown ;;
      esac
      exit 0
    fi
    d=$S/c.$5
    [ -d "$d" ] || exit 1
    case $4 in
      '{{.Image}}' | '{{if .State.Running}}{{.Image}}{{end}}') cat "$d/image" ;;
      '{{.Config.Image}}') cat "$d/config" ;;
      '{{.State.Running}}')
        if grep -q -x -F -e "$5" "$S/unstoppable"; then echo true; else echo false; fi ;;
      '${MOUNTS_FORMAT}') cat "$d/mounts" ;;
      '${LOCAL_BINDS}') cat "$d/binds" ;;
${ENV_KEYS.map((key) => `      '${ENV_FORMAT(key)}') grep '^${key}=' "$d/env" || echo ;;`).join('\n')}
      *) unknown ;;
    esac ;;
  image)
    case $2 in
      ls)
        [ "$3" = --filter ] && [ "$5 $6" = '--format {{.ID}}' ] || unknown
        field images "\${4#reference=}" || :
        exit 0 ;;
      tag)
        source=$(field images "$3") || exit 1
        retag "$4" "$source"
        exit 0 ;;
      rm)
        [ "$3" = --no-prune ] || unknown
        case $4 in dsh-team-rollback:*) ;; *) unknown ;; esac
        # Only a secondary reference may be released; never remove the image itself.
        id=$(field images "$4") || exit 1
        [ "$id" = "$(field images '${TAGS.documentserver}')" ] || exit 1
        retag "$4" ''
        exit 0 ;;
    esac
    [ "$2 $3" = 'inspect --format' ] || unknown
    id=$(field images "$5") || exit 1
    case $4 in
      '{{.Id}}')
        printf '%s\\n' "$id"
        if [ -e "$S/../failed-inspect" ] && [ "$5" = '${TAGS.documentserver}' ]; then exit 1; fi ;;
      '${VOLUMES_FORMAT}') awk -F '\\t' -v k="$id" '$1 == k { print $2 }' "$S/image-volumes" ;;
      *) unknown ;;
    esac ;;
  network)
    if [ "$2" = inspect ] && [ "$3" = --format ] && [ "$4" = '${BRIDGE}' ]; then
      field bridges "$5" || exit 1
    elif [ "$2" != disconnect ]; then
      unknown
    fi ;;
  volume)
    if [ "$*" = 'volume ls --format {{.Name}}' ]; then
      cut -f 1 "$S/volumes"
    elif [ "$2 $3" = 'inspect --format' ] && [ "$4" = '${LABEL_FORMAT}' ]; then
      field volumes "$5" || exit 1
    elif [ "$2" != create ]; then
      unknown
    fi ;;
  ps)
    case "$*" in
      'ps --filter label=dsh-team.user --format {{.Names}}') all=0 ;;
      'ps -a --filter label=dsh-team.user --format {{.Names}}') all=1 ;;
      'ps -a --format {{.Names}}') ls "$S" | sed -n -e 's/^c\\.//p'; exit 0 ;;
      *) unknown ;;
    esac
    awk -F '\\t' -v all="$all" '$2 == 1 || all == 1 { print $1 }' "$S/containers" ;;
  compose)
    [ "$2 $3 $4 $5" = '--project-directory . --env-file .env' ] || unknown
    shift 5
    case "$*" in
      'ps --all --quiet platform') cat "$S/compose-platform" ;;
      'exec -T platform node platform/dist/cli.js --help') cat "$S/help.out"; exit "$(cat "$S/help.status")" ;;
      'exec -T platform node platform/dist/cli.js busy') cat "$S/busy.out"; exit "$(cat "$S/busy.status")" ;;
      'exec -T platform node -e '*)
        [ "$#" -eq 6 ] || unknown
        if [ -f "$S/restoring" ] && [ "$(cat "$S/health")" = 0 ]; then : > "$S/restored"; fi
        exit "$(cat "$S/health")" ;;
      'stop --timeout 30 platform' | 'stop --timeout 30 documentserver' | 'stop --timeout 30') ;;
      'up --no-start') ;;
      'up -d' | 'up -d --wait' | 'up -d --wait --no-deps documentserver')
        if [ "$*" = 'up -d --wait' ]; then : > "$S/restoring"; fi
        if [ -x "$S/../started" ]; then "$S/../started" "$@" || exit 1; fi ;;
      *) unknown ;;
    esac ;;
  run)
    src=$(printf '%s\\n' "$mount" | sed -e 's/^.*"src=\\([^"]*\\)".*$/\\1/' -e t -e 's/^.*src=\\([^,]*\\).*$/\\1/')
    case $mode in
      archive)
        printf 'archive of %s\\n' "$src"
        said=$(printf 'archive of %s\\n' "$src" | sha256sum | cut -c 1-64)
        read -r bad < "$S/bad-stream" || :
        if [ "$src" = "$bad" ]; then said=$(printf '%s' "$said" | sha256sum | cut -c 1-64); fi
        printf 'tar: ./agent.sock: socket ignored\\n%s  -\\n' "$said" >&2 ;;
      digest)
        sum=$(field digests "$src") || sum=$(printf 'content of %s' "$src" | sha256sum | cut -c 1-64)
        printf '%s  -\\n' "$sum" ;;
      restore) ;;
      *) unknown ;;
    esac ;;
  stop | rm) ;;
  *) unknown ;;
esac
`;

/** The world as the stand-in's line files. */
function writeWorld(state: string, world: World) {
  const file = (name: string, lines: string[]) => {
    writeFileSync(join(state, name), lines.map((line) => `${line}\n`).join(''));
  };
  for (const [name, c] of Object.entries(world.containers)) {
    const dir = join(state, `c.${name}`);
    mkdirSync(dir, { recursive: true });
    file(`c.${name}/image`, [c.image ?? '']);
    file(`c.${name}/config`, [c.configImage ?? '']);
    file(`c.${name}/env`, c.env ?? []);
    file(
      `c.${name}/binds`,
      (c.env ?? [])
        .filter((item) => /^PLATFORM_(DATA|MANAGED_CONFIG)_DIR=/.test(item))
        .map((item) => item.slice(item.indexOf('=') + 1)),
    );
    file(
      `c.${name}/mounts`,
      (c.mounts ?? []).map(([volume, path]) => `${volume} ${path}`),
    );
  }
  const labelled = Object.entries(world.containers).filter(([, c]) => c.user !== undefined);
  file('compose-platform', [world.composePlatform]);
  file('restarted', [`/dsh-team-platform ${String(world.platformRestarted)}`]);
  file('attachments', [
    `${PLATFORM_ID} /dsh-team-platform false ${world.primary}`,
    `${world.primary} ${sha256('primary')}`,
    ...world.platformBridges.map((b) => `${b.name} ${b.attachedId ?? b.id}`),
  ]);
  file(
    'bridges',
    world.platformBridges.map(
      (b) =>
        `${b.name}\t${b.id} ${b.name} ${b.driver ?? 'bridge'} false false 1 ${b.subnet ?? '172.30.0.0/28'} "${b.user}"` +
        (b.compose ? ' compose' : '') +
        (b.peer ? ` ${b.peer}` : ''),
    ),
  );
  file(
    'containers',
    labelled.map(([name, c]) => `${name}\t${c.running ? '1' : '0'}`),
  );
  file(
    'images',
    Object.entries(world.images).map(([ref, { id }]) => `${ref}\t${id}`),
  );
  const declared = Object.values(world.images).flatMap(({ id, volumes }) =>
    volumes.map((p) => `${id}\t${p}`),
  );
  file('image-volumes', [...new Set(declared)]);
  file(
    'volumes',
    Object.entries(world.volumes).map(([name, label]) => `${name}\t${label ?? '<no value>'}`),
  );
  writeFileSync(join(state, 'help.out'), world.help.stdout);
  file('help.status', [String(world.help.status)]);
  writeFileSync(join(state, 'busy.out'), world.busy.stdout);
  file('busy.status', [String(world.busy.status)]);
  file('health', [String(world.health)]);
  file('fail', world.fail);
  file(
    'digests',
    Object.entries(world.digests).map(([src, digest]) => `${src}\t${digest}`),
  );
  file('bad-stream', [world.badStream]);
  file('hold', world.hold ? [world.hold] : []);
  file('unstoppable', world.unstoppable);
}

/** The stand-in's log: one Call per GS-terminated record. */
function readCalls(state: string): Call[] {
  const records = readFileSync(join(state, 'calls'), 'utf8').split('\x1d').filter(Boolean);
  return records.map((record) => {
    const [args = '', composeFile = '', env = '', stdin = '', composeYml = ''] =
      record.split('\x1e');
    const call: Call = { argv: args.split('\x1f').slice(0, -1) };
    if (call.argv[0] === 'compose') Object.assign(call, { composeFile, env, composeYml });
    if (stdin) call.stdin = stdin;
    return call;
  });
}

export function cleanup() {
  for (const dir of scenes.splice(0)) rmSync(dir, { recursive: true, force: true });
}

const DEPLOY_FILES = { 'deploy/compose.yml': 0o644, 'deploy/backup.sh': 0o755 };
const ENV = `PLATFORM_IMAGE=${TAGS.platform}\nDOCUMENT_SERVER_JWT_SECRET=${CANARY}\n`;
/** The .env a prepared backup holds: not the deployment's, so a compose call can show which. */
export const BACKUP_ENV = `${ENV}PLATFORM_LOG_LEVEL=info\n`;
/** The deploy/compose.yml a prepared backup holds; the deployment's own is `deploy/compose.yml bytes`. */
export const BACKUP_COMPOSE = 'services: {}\n';

function defaultWorld(data: string, managed: string): World {
  return {
    primary: 'project_default',
    composePlatform: PLATFORM_ID,
    platformRestarted: false,
    platformBridges: [],
    containers: {
      'dsh-team-platform': {
        image: IDS.platform,
        configImage: TAGS.platform,
        env: [
          'PATH=/usr/local/bin:/usr/bin:/bin',
          `PLATFORM_DATA_DIR=${data}`,
          `PLATFORM_MANAGED_CONFIG_DIR=${managed}`,
          `PLATFORM_USER_IMAGE=${TAGS.user}`,
          `DOCUMENT_SERVER_JWT_SECRET=${CANARY}`,
        ],
        running: true,
      },
      'dsh-team-documentserver': {
        image: IDS.documentserver,
        configImage: TAGS.documentserver,
        mounts: [],
        running: true,
      },
      'dsh-team-documentserver-net': { running: true },
      [`dsh-team-u-${B}`]: { user: B, running: true },
      'dsh-team-restore-1': { user: A, running: true },
      [`dsh-team-u-${A}`]: { user: A, running: true },
      'dsh-team-u-c0c0c0c0c0c0': { user: 'c0c0c0c0c0c0', running: false },
    },
    images: {
      [TAGS.user]: { id: IDS.user, volumes: [] },
      [IDS.platform]: { id: IDS.platform, volumes: [] },
      [IDS.user]: { id: IDS.user, volumes: [] },
      [IDS.documentserver]: { id: IDS.documentserver, volumes: DS_PATHS },
    },
    volumes: {
      [`dsh-team-work-${B}`]: B,
      [`dsh-team-home-${A}`]: A,
      'dsh-team-restore-x': null,
      [`dsh-team-work-${A}`]: A,
      [`dsh-team-home-${B}`]: B,
      unrelated: null,
    },
    help: { status: 0, stdout: HELP },
    busy: { status: 0, stdout: '' },
    health: 0,
    fail: [],
    digests: {},
    badStream: '',
    hold: '',
    unstoppable: [],
  };
}
/** The Document Server's three anonymous volumes, mounted in an order that is not byte order. */
export const withDocumentServerVolumes = (world: World) => {
  const ds = world.containers['dsh-team-documentserver'];
  if (ds) ds.mounts = [2, 0, 1].map((i) => [anonymous(DS_PATHS[i] ?? ''), DS_PATHS[i] ?? '']);
};

/** A deployment directory, data and managed-config directories whose paths hold a space and a
 * comma (Docker's --mount is CSV), and a stand-in world matching them. */
export function scene(): Scene {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-team-backup-')));
  const harness = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-team-backup-harness-')));
  scenes.push(root, harness);
  const deployment = join(root, 'deployment');
  const data = join(root, 'srv data', 'platform');
  const managed = join(root, 'srv data', 'managed,config');
  const backups = join(root, 'backups');
  for (const dir of [data, managed, backups, join(deployment, 'deploy')])
    mkdirSync(dir, { recursive: true });
  writeFileSync(join(deployment, '.env'), ENV, { mode: 0o600 });
  for (const [path, mode] of Object.entries(DEPLOY_FILES)) {
    writeFileSync(join(deployment, path), `${path} bytes\n`);
    chmodSync(join(deployment, path), mode);
  }
  writeFileSync(join(data, 'platform.db'), 'database');
  mkdirSync(join(harness, 'bin'));
  mkdirSync(join(harness, 'state'));
  mkdirSync(join(harness, 'tmp'));
  writeFileSync(join(harness, 'bin', 'docker'), STAND_IN, { mode: 0o755 });
  // Fixed time for the byte-exact backup.json; no waiting between health probes.
  writeFileSync(join(harness, 'bin', 'date'), `#!/bin/sh\nprintf '%s\\n' ${TIME}\n`, {
    mode: 0o755,
  });
  writeFileSync(join(harness, 'bin', 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return { root, deployment, data, managed, backups, harness, world: defaultWorld(data, managed) };
}

export interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
  calls: Call[];
}
// A held call waits for the test; the stand-in announces itself within milliseconds of the call,
// so this bound only stops a broken hold from hanging the case before its own timeout.
const HOLD_WAIT_MS = 15_000;

interface ScriptOptions {
  interrupt?: boolean;
  cwd?: string;
  composeFile?: string;
  project?: string;
  platform?: string;
  user?: string;
  dataDir?: string;
  managedDir?: string;
}
/** Runs backup/restore from the repository or upgrade/rollback from the test package/deployment.
 * Only the stand-ins, POSIX tools and a private TMPDIR; with `interrupt`, sends TERM once the
 * held call has started, then lets that call exit. */
export async function runScript(
  s: Scene,
  script: keyof typeof SCRIPTS | 'upgrade' | 'rollback',
  args: string[],
  {
    interrupt,
    cwd = s.deployment,
    composeFile,
    project,
    platform,
    user,
    dataDir,
    managedDir,
  }: ScriptOptions = {},
): Promise<Result> {
  if (!existsSync('/bin/dash')) throw new Error('/bin/dash is missing');
  const entry =
    script === 'upgrade' || script === 'rollback'
      ? join(cwd, 'deploy', `${script}.sh`)
      : SCRIPTS[script];
  if (!existsSync(entry)) throw new Error(`${entry} does not exist`);
  const state = join(s.harness, 'state');
  for (const file of [HELD, RELEASE]) rmSync(join(state, file), { force: true });
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state);
  writeFileSync(join(state, 'calls'), '');
  writeWorld(state, s.world);
  const child = spawn('/bin/dash', [entry, ...args], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      // macOS keeps sha256sum in /sbin.
      PATH: `${join(s.harness, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`,
      TMPDIR: join(s.harness, 'tmp'),
      DOCKER_STAND_IN: state,
      ...(composeFile ? { COMPOSE_FILE: composeFile } : {}),
      COMPOSE_PROJECT_NAME: project,
      PLATFORM_IMAGE: platform,
      PLATFORM_USER_IMAGE: user,
      PLATFORM_DATA_DIR: dataDir,
      PLATFORM_MANAGED_CONFIG_DIR: managedDir,
    },
  });
  let [stdout, stderr] = ['', ''];
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const closed = new Promise<number | null>((resolve) => child.on('close', resolve));
  if (interrupt) {
    const end = Date.now() + HOLD_WAIT_MS;
    while (!existsSync(join(state, HELD))) {
      if (Date.now() > end) throw new Error('the held call never started');
      await sleep(20);
    }
    child.kill('SIGTERM');
    writeFileSync(join(state, RELEASE), '');
  }
  const status = await closed;
  const calls = readCalls(state);
  return { status, stdout, stderr, calls };
}

/** A call as one line: the helper and probe texts as <helper> and <probe>, the PID as <pid>. */
export function shown(script: keyof typeof SCRIPTS, call: Call): string {
  const [helper, probe] = [scriptText(script, 'HELPER'), scriptText(script, 'PROBE')];
  const short = (arg: string) => (arg === helper ? '<helper>' : arg === probe ? '<probe>' : arg);
  return call.argv
    .map((arg) => short(arg).replace(/^dsh-team-backup-\d+-/, 'dsh-team-backup-<pid>-'))
    .join(' ');
}
const READS = [
  'container inspect ',
  'image inspect ',
  'image ls ',
  'volume inspect ',
  'volume ls ',
  'ps ',
  'network inspect ',
  'compose --project-directory . --env-file .env ps ',
];
const EXEC = 'compose --project-directory . --env-file .env exec ';
/** Every call but inspections, listings and `compose exec` (help, busy, health). */
export const writes = (calls: Call[]) =>
  calls.filter((call) => {
    const line = `${call.argv.join(' ')} `;
    return !READS.some((read) => line.startsWith(read)) && !line.startsWith(EXEC);
  });

/** The text of a single-quoted top-level assignment (HELPER, PROBE) of a script. */
export function scriptText(script: keyof typeof SCRIPTS, name: string): string {
  const text = new RegExp(`^${name}='([^']*)'$`, 'm').exec(readFileSync(SCRIPTS[script], 'utf8'));
  if (!text?.[1]) throw new Error(`${script}.sh has no ${name} assignment`);
  return text[1];
}

const hash = (path: string) => sha256(readFileSync(path));
/** Every entry below dir: mode, then the content digest, the link target or nothing (directory). */
export function tree(dir: string) {
  const entries = readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();
  return Object.fromEntries(
    entries.map((path) => {
      const stat = lstatSync(join(dir, path));
      const mode = (stat.mode & 0o7777).toString(8);
      if (stat.isSymbolicLink()) return [path, `link ${readlinkSync(join(dir, path))}`];
      return [path, stat.isDirectory() ? `dir ${mode}` : `${mode} ${hash(join(dir, path))}`];
    }),
  );
}

interface Image {
  tag: string;
  id: string;
}
export interface BackupRecord {
  time: string;
  /** platform, user, documentserver. */
  images: [Image, Image, Image];
  dataDir: string;
  dataDigest: string;
  managedConfigDir: string;
  managedConfigDigest: string;
  volumes: { name: string; user: string; digest: string }[];
  documentServerVolumes: { mount: string; digest: string }[];
  interrupted: { user?: string; reason: string }[];
}
const ROLES = ['platform', 'user', 'documentserver'];
const array = (key: string, items: string[], comma: string) =>
  items.length === 0
    ? `  "${key}": []${comma}\n`
    : `  "${key}": [\n${items.map((item) => `    ${item}`).join(',\n')}\n  ]${comma}\n`;
/** backup.json, the byte layout of tasks.md group 32 transcribed. */
export function backupJson(b: BackupRecord): string {
  const images = b.images.map(
    ({ tag, id }, i) => `{"role": "${ROLES[i] ?? ''}", "tag": "${tag}", "id": "${id}"}`,
  );
  const volumes = b.volumes.map(
    ({ name, user, digest }) =>
      `{"name": "${name}", "user": "${user}", "archive": "volume-${name}.tar", "digest": "${digest}"}`,
  );
  const mounts = b.documentServerVolumes.map(
    ({ mount, digest }, i) =>
      `{"mount": "${mount}", "archive": "documentserver-${String(i + 1)}.tar", "digest": "${digest}"}`,
  );
  const interrupted = b.interrupted.map(({ user, reason }) =>
    user === undefined ? `{"reason": "${reason}"}` : `{"user": "${user}", "reason": "${reason}"}`,
  );
  return (
    `{\n  "time": "${b.time}",\n${array('images', images, ',')}` +
    `  "dataDir": "${b.dataDir}", "dataDigest": "${b.dataDigest}",\n` +
    `  "managedConfigDir": "${b.managedConfigDir}", "managedConfigDigest": "${b.managedConfigDigest}",\n` +
    `${array('volumes', volumes, ',')}${array('documentServerVolumes', mounts, ',')}` +
    `${array('interrupted', interrupted, '')}}\n`
  );
}

/** What backing up the default scene records; Document Server volumes from `mounts`. */
export function expected(s: Scene, mounts: string[] = []): BackupRecord {
  return {
    time: TIME,
    images: [
      { tag: TAGS.platform, id: IDS.platform },
      { tag: TAGS.user, id: IDS.user },
      { tag: TAGS.documentserver, id: IDS.documentserver },
    ],
    dataDir: s.data,
    dataDigest: contentDigest(s.data),
    managedConfigDir: s.managed,
    managedConfigDigest: contentDigest(s.managed),
    volumes: EMPLOYEE_VOLUMES.map((name) => ({
      name,
      user: name.slice(-12),
      digest: contentDigest(name),
    })),
    documentServerVolumes: mounts.map((mount) => ({
      mount,
      digest: contentDigest(anonymous(mount)),
    })),
    interrupted: [],
  };
}

/** The archives a backup of `b` holds, by file name. */
export function archives(b: BackupRecord): Record<string, string> {
  const files: Record<string, string> = {
    'platform-data.tar': archiveBody(b.dataDir),
    'managed-config.tar': archiveBody(b.managedConfigDir),
  };
  for (const { name } of b.volumes) files[`volume-${name}.tar`] = archiveBody(name);
  b.documentServerVolumes.forEach(({ mount }, i) => {
    files[`documentserver-${String(i + 1)}.tar`] = archiveBody(anonymous(mount));
  });
  return files;
}

/** A backup directory as backup.sh writes it: 0700 directories, 0600 files except deploy/,
 * whose files keep their modes, and a manifest of every other file in byte order. */
export function writeBackup(dir: string, b: BackupRecord, json = backupJson(b)) {
  const files: Record<string, [string, number]> = {
    env: [BACKUP_ENV, 0o600],
    'backup.json': [json, 0o600],
    'deploy/compose.yml': [BACKUP_COMPOSE, 0o644],
    'deploy/restore.sh': ['restore stand-in\n', 0o755],
  };
  for (const [name, body] of Object.entries(archives(b))) files[name] = [body, 0o600];
  for (const [path, [body, mode]] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, path), body);
    chmodSync(join(dir, path), mode);
  }
  chmodSync(dir, 0o700);
  const listed = Object.keys(files)
    .sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)))
    .map((path) => `${hash(join(dir, path))}  ${path}\n`);
  writeFileSync(join(dir, 'manifest.sha256'), listed.join(''), { mode: 0o600 });
}

/**
 * R2: `paths` at mode 0000 while `body` runs, as a platform directory owned by uid 1000 with mode
 * 0700 looks to another operator: it exists, its parent is searchable, it cannot be entered. Fails
 * first if the directories can still be entered (a root test run would otherwise pass vacuously).
 */
export async function withUnenterable<T>(paths: string[], body: () => Promise<T>): Promise<T> {
  for (const path of paths) chmodSync(path, 0o000);
  try {
    for (const path of paths)
      expect(() => {
        accessSync(path, constants.X_OK);
      }, `${path} must not be enterable (is the test running as root?)`).toThrow();
    return await body();
  } finally {
    for (const path of paths) chmodSync(path, 0o700);
  }
}
