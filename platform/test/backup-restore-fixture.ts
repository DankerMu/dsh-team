import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { dockerProxyEnvironment } from '../../scripts/docker-proxy-environment.mjs';
import { inspectAsync, record } from './container-start-docker-fixture.ts';
import { waitForDeployment } from './deployment-account-fixture.ts';
import { composeEnvironment, type DockerOutput } from './deployment-compose-fixture.ts';
import type { Deployment } from './deployment-fixture.ts';
import {
  bindDeploymentObservation,
  prepareDeploymentRestart,
} from './deployment-observer-fixture.ts';
import { DOCUMENT_SERVER, DOCUMENT_SERVER_NET } from './document-server-net-fixture.ts';
import { output } from './docker-cleanup.ts';
import { DOCKER_CLI_PATH, isAbsentResource } from './docker-command.ts';
import { ADMIN, request } from './stack-admin-fixture.ts';
import type { StackStorage } from './stack-storage-fixture.ts';
import type { Admin } from './stack-admin-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';

// deploy/backup.sh and deploy/restore.sh against a real deployment (tasks.md 32.2, 32.3): the
// scripts run as an operator would, in the deployment directory under /bin/dash, with real Docker
// behind a PATH wrapper gating the platform's start for the observer and supporting a failed
// `docker stop`. On Desktop, two Linux-only mkdir calls run in the verified volume holder.

/** Step lines for a failing run; never a secret, an environment value or file content. */
export const step = (line: string) => process.stderr.write(`backup-restore ${line}\n`);

// The platform stops within compose's 30s grace, the stand-in Document Server takes all 30s, the
// instances theirs, then archives, `up` and up to 120s of health probes: 600s bounds one run
// (32.2 cases budget it per script call) and keeps a hung script from outliving its case.
const SCRIPT_MS = 600_000;
// After a restart, reserve at most 30s of the script budget for retries and 2s for the last GET.
const RECONNECT_MS = 30_000;
const PROBE_MS = 2_000;
// How long a gated call waits for the test before failing; the test answers within one inspect.
const GATE_SECONDS = 120;
const POLL_MS = 200;

// Match 31.1's editor settle budget. An open editor, a busy instance and an unconfirmable
// response must all prevent the unforced backup. Bound each CLI probe by the remaining time.
const IDLE_MS = 120_000;
export async function waitForBackupIdle(
  run: DockerOutput,
  { now = () => performance.now(), wait = (ms: number) => delay(ms) } = {},
) {
  const deadline = now() + IDLE_MS;
  const args = ['exec', 'dsh-team-platform', 'node', 'platform/dist/cli.js', 'busy'];
  for (;;) {
    const left = deadline - now();
    if (left < 1) break;
    const answer = await run(args, Math.min(30_000, Math.floor(left))).catch(() => 'unknown');
    if (answer === '' && now() <= deadline) return;
    const remaining = deadline - now();
    if (remaining > 0) await wait(Math.min(5_000, remaining));
  }
  throw new Error('busy never reported nobody');
}

/** The Docker CLI the managed commands run, by absolute path, first in their PATH order. */
function realDocker(): string {
  const found = DOCKER_CLI_PATH.split(':')
    .map((dir) => join(dir, 'docker'))
    .find((path) => existsSync(path));
  if (found === undefined) throw new Error('No docker CLI in the managed PATH');
  return found;
}

// A .go receipt is issued only after the operation has actually succeeded.
// The waiter and gate live in this run's private scratch directory.
const WAIT_FOR_GATE = `gate="\${0%/*}/gate"
: > "$gate/$key.wait" || exit 1
i=0
while [ ! -e "$gate/$key.go" ]; do
  [ ! -e "$gate/failed" ] || exit 1
  i=$((i + 1))
  [ "$i" -le ${String(GATE_SECONDS * 10)} ] || exit 1
  sleep 0.1
done`;

/** Only the two Linux-only paths need the holder. The deployment tree stays on the host. */
function restoreMkdir(storage: StackStorage) {
  if (![storage.dataDir, storage.managedDir].every((path) => /^\/[a-z0-9_/-]+$/.test(path)))
    throw new Error('Invalid stack storage path');
  return `#!/bin/sh
set -eu
[ "$#" = 2 ] && [ "$1" = -p ] || exit 1
case $2 in
  '${storage.dataDir}') key=data-$$ ;;
  '${storage.managedDir}') key=managed-$$ ;;
  */../* | */.. ) exit 1 ;;
  . | ./deploy | ./deploy/*) exec /bin/mkdir "$@" ;;
  *) exit 1 ;;
esac
${WAIT_FOR_GATE}
`;
}

/** Real Docker handles every call. Gate platform starts and only inject the requested stop failure. */
function wrapper(real: string, failStop: string | undefined): string {
  const fail = failStop ? `case " $* " in ' stop '*' ${failStop} '*) exit 1 ;; esac\n` : '';
  return `#!/bin/sh
set -u
${fail}starts=false
case $1 in
  compose) case " $* " in *' up '*) case " $* " in *' --no-start '*) ;; *) starts=true ;; esac ;; esac ;;
  start | restart) starts=true ;;
esac
if $starts; then
  key=$$
  ${WAIT_FOR_GATE}
fi
exec '${real}' "$@"
`;
}

export interface ScriptResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

// The scripts mix fixed errors with file names, employee records and Compose output.
// Match only known categories. Never include raw diagnostics, the probe URL or any path.
function archiveFailure(line: string) {
  const parts =
    /^(?:restore|backup): (cannot archive|cannot unpack|cannot digest|content digest mismatch after unpacking) (.+)\.tar$/.exec(
      line,
    );
  if (!parts) return;
  const reason = new Map([
    ['cannot archive', 'archive'],
    ['cannot unpack', 'unpack'],
    ['cannot digest', 'digest'],
    ['content digest mismatch after unpacking', 'content-mismatch'],
  ]).get(parts[1] ?? '');
  const item = parts[2] ?? '';
  if (!reason) return;
  if (item === 'platform-data' || item === 'managed-config') return `directory/${reason}/${item}`;
  if (/^volume-dsh-team-(home|work)-[a-z0-9]{12}$/.test(item)) return 'employee/' + reason;
  if (/^documentserver-[0-9]+$/.test(item)) return 'document-server/' + reason;
  return undefined;
}

function stoppedAt(line: string) {
  if (!line.startsWith('restore: stopped at ')) return;
  const stage = line.slice('restore: stopped at '.length).split(';')[0] ?? '';
  if (stage.startsWith('restoring /')) return 'directory/unknown';
  if (stage.startsWith('restoring dsh-team-')) return 'employee/unknown';
  if (stage.startsWith('restoring the Document Server volume ')) return 'document-server/unknown';
  return new Map([
    ['writing .env and deploy/', 'deployment/unknown'],
    ['stopping the services', 'shutdown/unknown'],
    ['removing the employee containers', 'employee/removal'],
    ['disconnecting employee networks', 'employee/disconnect'],
    ['creating the containers', 'startup/create'],
    ['starting the services', 'startup/unknown'],
  ]).get(stage);
}

function failureCategory(stderr: string) {
  for (const line of stderr.split('\n')) {
    const reason = archiveFailure(line) ?? stoppedAt(line);
    if (reason) return reason;
    if (/^(backup|restore): cannot stop the employee containers$/.test(line))
      return 'shutdown/employee';
    if (
      /^(backup|restore): cannot stop (the platform|the Document Server|the services)$/.test(line)
    )
      return 'shutdown/compose';
    if (line === 'restore: cannot start the services') return 'startup/compose';
    if (line === 'restore: the platform is not healthy') return 'startup/health';
    if (line.startsWith('restore: cannot create /')) return 'directory/create';
    if (line.startsWith('backup: 忙碌或状态未知，')) return 'admission/busy';
    if (line.startsWith('backup: 备份已完成，服务没有恢复运行')) return 'startup/backup-complete';
  }
  return 'unknown';
}

export function scriptDiagnostic(label: string, result: ScriptResult) {
  const exit = `${label} (exit ${String(result.status)})`;
  return result.status === 0 ? exit : exit + ' ' + failureCategory(result.stderr);
}

/** Where and how a script runs: the deployment directory, its compose argv (for COMPOSE_FILE
 * and COMPOSE_PROJECT_NAME), the managed DOCKER_CONFIG, a private scratch directory, and the
 * employees this run registered with a read-only Docker runner to check the host against. */
export interface ScriptTarget {
  readonly cwd: string;
  readonly storage?: StackStorage;
  /** A reserved deployment generation must settle even when the HTTP probe fails. */
  readonly settleRestart?: () => Promise<void>;
  readonly compose: readonly string[];
  readonly dockerConfig: string;
  readonly scratch: string;
  /** The platform origin the lane's administrator and account clients use (global `fetch`). */
  readonly origin: string;
  /** Read afresh before each run: the accounts this run's platform holds. */
  readonly users: () => Promise<readonly string[]>;
  readonly read: (args: string[]) => Promise<string>;
}

/** Whether `fetch` failed below HTTP: undici's `fetch failed` TypeError (a reset or refused
 * socket) or the per-request timeout. An HTTP status of any kind is never one. */
const unanswered = (error: unknown) =>
  (error instanceof TypeError && error.message === 'fetch failed') ||
  (error instanceof DOMException && error.name === 'TimeoutError');

/**
 * Once a script has stopped and restarted the platform, the test's `fetch` pool may still hold a
 * kept-alive socket from before (Fastify keeps idle connections 72s) that Docker Desktop's port
 * forwarder never closed, or the published port may reset fresh connections for a moment. Probes
 * `/healthz` on that origin through the same `fetch` until anything answers over HTTP, retrying
 * only unanswered requests, every `intervalMs` for `boundMs` plus the last GET. Any status ends it: the
 * callers assert health themselves.
 */
export async function reconnectPlatform(
  origin: string,
  after: string,
  {
    boundMs = RECONNECT_MS,
    intervalMs = 500,
    now = () => performance.now(),
    wait = (ms: number): Promise<unknown> => delay(ms),
  }: {
    boundMs?: number;
    intervalMs?: number;
    now?: () => number;
    wait?: (ms: number) => Promise<unknown>;
  } = {},
): Promise<void> {
  const url = new URL('/healthz', origin);
  const deadline = now() + boundMs;
  for (;;) {
    try {
      const response = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(PROBE_MS),
      });
      // Headers prove reachability even if the peer has already closed the body.
      await response.body?.cancel().catch(() => undefined);
      return;
    } catch (error) {
      if (!unanswered(error)) throw error;
    }
    const remaining = deadline - now();
    if (remaining <= 0) throw new Error(`platform unreachable after ${after}`);
    await wait(Math.min(intervalMs, remaining));
  }
}

const ACCOUNTS_PAGE = 100;
/**
 * Every account this run's platform holds, disabled ones included (disabling only stops an
 * instance; its volumes stay until the account is deleted). Read from the platform, where every
 * registration lands, so an employee a later step registers cannot be missed; the platform is
 * fresh per run, so a foreign deployment's employees are never in it.
 */
export async function platformAccounts(administrator: Admin): Promise<string[]> {
  const ids: string[] = [];
  for (let page = 1; ; page += 1) {
    const path = `${ADMIN}/users?page=${String(page)}&pageSize=${String(ACCOUNTS_PAGE)}`;
    const { items, total } = await request<{ items: { id: string }[]; total: number }>(
      administrator,
      'GET',
      path,
    );
    ids.push(...items.map(({ id }) => id));
    if (items.length < ACCOUNTS_PAGE || ids.length >= total) return ids;
  }
}

const EMPLOYEE_VOLUME = /^dsh-team-(?:home|work)-(.*)$/;
/**
 * The scripts act host-wide: they stop and remove every container labelled `dsh-team.user` and
 * rewrite every `dsh-team-home-*`/`dsh-team-work-*` volume and disconnect the stopped platform
 * from employee bridges. Before a test runs one, every such resource must belong to an
 * employee this run registered; otherwise it throws,
 * naming the first foreign one (a developer's `pnpm dev` platform, a leftover on a shared host).
 * Only listings; nothing is changed.
 */
export async function requireOwnEmployees(
  read: (args: string[]) => Promise<string>,
  users: readonly string[],
): Promise<void> {
  const own = new Set(users);
  const format = '{{.Names}}\t{{.Label "dsh-team.user"}}';
  const containers = await read([
    'ps',
    '--all',
    '--filter',
    'label=dsh-team.user',
    '--format',
    format,
  ]);
  for (const line of containers.split('\n').filter((entry) => entry !== '')) {
    const [name = '', user = ''] = line.split('\t');
    if (!own.has(user))
      throw new Error(
        `Refusing to run a backup script: container ${name} belongs to employee "${user}", not to this run`,
      );
  }
  for (const name of (await read(['volume', 'ls', '--format', '{{.Name}}'])).split('\n')) {
    const user = EMPLOYEE_VOLUME.exec(name)?.[1];
    if (user !== undefined && !own.has(user))
      throw new Error(
        `Refusing to run a backup script: volume ${name} does not belong to this run`,
      );
  }
  for (const name of (await read(['network', 'ls', '--format', '{{.Name}}'])).split('\n')) {
    if (name.startsWith('dsh-team-net-') && !own.has(name.slice('dsh-team-net-'.length)))
      throw new Error(
        `Refusing to run a backup script: network ${name} does not belong to this run`,
      );
  }
}

async function prepareStackScript(
  target: ScriptTarget,
  script: string,
  args: readonly string[],
  bin: string,
) {
  if (!target.storage) return;
  if (script === 'backup') return target.storage.verify();
  const [backup, confirm] = args;
  if (!backup || args.length !== 2 || confirm !== '--confirm')
    throw new Error('Invalid stack restore arguments');
  await target.storage.verify({ backup, scratch: target.scratch });
  await writeFile(join(bin, 'mkdir'), restoreMkdir(target.storage), { mode: 0o755 });
}

async function settleScript(
  target: ScriptTarget,
  script: string,
  result: ScriptResult,
  deadline: number,
) {
  // Only the read-only probe may retry, never the script or the subsequent request.
  const remaining = deadline - performance.now() - PROBE_MS;
  const diagnostic = scriptDiagnostic(script, result);
  const failures = [];
  try {
    await reconnectPlatform(target.origin, diagnostic, {
      boundMs: Math.max(0, Math.min(RECONNECT_MS, remaining)),
    });
  } catch {
    failures.push('platform reconnect failed');
  }
  try {
    await target.settleRestart?.();
  } catch {
    failures.push('deployment observer failed');
  }
  if (failures.length) throw new Error([diagnostic, ...failures].join(', '));
  if (result.status === 0) await target.storage?.verify();
  return result;
}

/**
 * One script from the deployment directory's own deploy/, as `sh deploy/<script>.sh <args>`
 * under /bin/dash. `gated` runs for each call that would start the platform before it is let go.
 */
export async function runScript(
  target: ScriptTarget,
  script: 'backup' | 'restore',
  args: readonly string[],
  gated: () => Promise<void>,
  failStop?: string,
): Promise<ScriptResult> {
  if (!existsSync('/bin/dash')) throw new Error('/bin/dash is missing');
  await requireOwnEmployees(target.read, await target.users());
  const bin = await mkdtemp(join(target.scratch, 'script-bin-'));
  const gate = join(bin, 'gate');
  await mkdir(gate, { mode: 0o700 });
  await writeFile(join(bin, 'docker'), wrapper(realDocker(), failStop), { mode: 0o755 });
  await prepareStackScript(target, script, args, bin);
  step(script);
  // The managed commands' environment plus Compose's own file and project selection (macOS keeps
  // sha256sum in /sbin); never DOCKER_HOST or DOCKER_CONTEXT, never the test's environment.
  const child = spawn('/bin/dash', [`deploy/${script}.sh`, ...args], {
    cwd: target.cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: `${bin}:${DOCKER_CLI_PATH}:/usr/sbin:/sbin`,
      DOCKER_CONFIG: target.dockerConfig,
      ...dockerProxyEnvironment(),
      ...composeEnvironment(target.compose),
    },
  });
  let [stdout, stderr] = ['', ''];
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const state = { done: false, mkdirFailed: false };
  const scriptDeadline = performance.now() + SCRIPT_MS;
  const timer = setTimeout(() => child.kill('SIGTERM'), SCRIPT_MS);
  const closed = new Promise<number | null>((resolve) => {
    child.on('close', (code) => {
      state.done = true;
      clearTimeout(timer);
      resolve(code);
    });
  });
  const released = new Set<string>();
  const release = async (name: string) => {
    if (state.mkdirFailed) return;
    const kind = /^(data|managed)-\d+\.wait$/.exec(name)?.[1];
    if (target.storage && (kind === 'data' || kind === 'managed')) {
      try {
        await target.storage.ensure(kind);
      } catch {
        // Let restore.sh observe mkdir's nonzero exit and emit its own stage and reason.
        state.mkdirFailed = true;
        await writeFile(join(gate, 'failed'), '');
        return;
      }
    } else await gated();
    await writeFile(join(gate, name.replace(/\.wait$/, '.go')), '');
  };
  try {
    while (!state.done) {
      for (const name of await readdir(gate)) {
        if (!name.endsWith('.wait') || released.has(name)) continue;
        released.add(name);
        await release(name);
      }
      await delay(POLL_MS);
    }
  } catch (error) {
    // A failed gate never opens: every waiting or later gated call exits 1 at once, and the
    // script ends here instead of waiting out GATE_SECONDS (its trap's restart also fails fast).
    await writeFile(join(gate, 'failed'), '');
    child.kill('SIGTERM');
    await closed;
    throw error;
  }
  const status = await closed;
  step(`${script} exited ${String(status)}`);
  // Reconnect before the next host guard read, observer poll or administrator restart POST.
  const result = await settleScript(target, script, { status, stdout, stderr }, scriptDeadline);
  if (state.mkdirFailed)
    throw new Error(scriptDiagnostic(script, result) + ', stack storage mkdir failed');
  return result;
}

/**
 * runScript on an observed test:deploy deployment (its administrator lists the accounts the host
 * guard allows): at a gated start, a stopped platform first
 * gets its observer generation reserved (prepareDeploymentRestart requires its clean exit);
 * after the script, a restarted platform is bound to that generation and must become healthy.
 */
export async function runDeployScript(
  lifecycle: UserImageLifecycle,
  deployment: Deployment,
  administrator: { readonly cookie: string },
  script: 'backup' | 'restore',
  args: readonly string[],
  failStop?: string,
): Promise<ScriptResult> {
  if (deployment.deploymentDirectory === undefined)
    throw new Error('The deployment has no deployment directory');
  const scratch = dirname(lifecycle.overlayDirectory);
  const generation = { restarted: false };
  const target = {
    cwd: deployment.deploymentDirectory,
    compose: deployment.compose,
    dockerConfig: scratch,
    scratch,
    origin: deployment.base,
    settleRestart: async () => {
      if (!generation.restarted) return;
      await bindDeploymentObservation(deployment.observation, lifecycle);
      await waitForDeployment(deployment);
    },
    users: () => platformAccounts({ base: deployment.base, cookie: administrator.cookie }),
    read: async (command: string[]) =>
      output(await lifecycle.commandAsync(command, 30_000), command),
  };
  return runScript(
    target,
    script,
    args,
    async () => {
      const platform = await inspectAsync(lifecycle, 'dsh-team-platform');
      if (record(platform.State).Running !== false) return;
      step('gate: reserving the next platform generation');
      await prepareDeploymentRestart(deployment.observation, lifecycle, String(platform.Id));
      generation.restarted = true;
    },
    failStop,
  );
}

interface ContainerState {
  id: string;
  startedAt: string;
  running: boolean;
}
/** The fixed containers, the employees' instances and the labels of their volumes. */
export async function deploymentState(lifecycle: UserImageLifecycle, users: readonly string[]) {
  const containers: Record<string, ContainerState | 'absent'> = {};
  for (const name of [
    'dsh-team-platform',
    DOCUMENT_SERVER,
    DOCUMENT_SERVER_NET,
    ...users.map((id) => `dsh-team-u-${id}`),
  ]) {
    const result = await lifecycle.commandAsync(['container', 'inspect', name], 30_000);
    if (isAbsentResource(result, 'container', name)) {
      containers[name] = 'absent';
      continue;
    }
    const found = await inspectAsync(lifecycle, name);
    const state = record(found.State);
    containers[name] = {
      id: String(found.Id),
      startedAt: String(state.StartedAt),
      running: state.Running === true,
    };
  }
  const volumes: Record<string, string> = {};
  for (const id of users)
    for (const name of [`dsh-team-home-${id}`, `dsh-team-work-${id}`]) {
      const args = ['volume', 'inspect', '--format', '{{index .Labels "dsh-team.user"}}', name];
      const result = await lifecycle.commandAsync(args, 30_000);
      volumes[name] = result.status === 0 ? result.stdout.trim() : 'absent';
    }
  return { containers, volumes };
}

/** No helper container of either script outlives its run (`--rm`). */
export async function helperContainers(lifecycle: UserImageLifecycle): Promise<string> {
  const args = ['ps', '--all', '--filter', 'name=dsh-team-backup-', '--format', '{{.Names}}'];
  const result = await lifecycle.commandAsync(args, 30_000);
  if (result.status !== 0) throw new Error('Helper container inventory failed');
  return result.stdout.trim();
}
