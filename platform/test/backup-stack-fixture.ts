import { existsSync } from 'node:fs';
import { mkdir, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from 'vitest';
import { runScript, stderrTail, step } from './backup-restore-fixture.ts';
import type { ScriptResult, ScriptTarget } from './backup-restore-fixture.ts';
import type { DockerOutput } from './deployment-compose-fixture.ts';
import {
  forgottenCopies,
  forgottenFiles,
  removeForgotten,
} from './document-server-forgotten-fixture.ts';
import { DOCUMENT_SERVER, DOCUMENT_SERVER_NET } from './document-server-net-fixture.ts';
import { docserviceSpawns, documentServerReady } from './office-hints-stack-fixture.ts';
import type { ArchiveLane } from './sidebar-archive-stack-fixture.ts';

// Tasks.md 32.3 in the local stack lane (real Document Server): deploy/backup.sh refused while
// two editors are open, and at the lane's end a backup and restore that brings back a forgotten
// copy. The scripts run from the lane's deployment directory, found through the labels Compose
// put on the platform container: the lanes hand their fixtures no compose argv. Imports no Office
// lane fixture: the editor lane calls the refusal, and office-forgotten-stack-fixture.ts wraps the
// round trip in its fresh forgotten copy.

const PLATFORM = 'dsh-team-platform';
const FINAL = 'backup: 忙碌或状态未知，什么都没有停止；确认没有员工在工作后加 --force 重跑';
const LABEL = (name: string) => `{{index .Config.Labels "com.docker.compose.${name}"}}`;
const nothing = () => Promise.resolve();

/** The deployment directory, compose files and project Compose recorded on the platform; the
 * lane's private directory (its DOCKER_CONFIG) holds the deployment directory. `instances` are
 * the containers of the employees this run registered, `dsh-team-u-<id>`. */
async function scriptTarget(
  run: DockerOutput,
  instances: readonly string[],
): Promise<ScriptTarget> {
  const label = async (name: string) =>
    (await run(['container', 'inspect', '--format', LABEL(name), PLATFORM])).trim();
  const cwd = await label('project.working_dir');
  const files = (await label('project.config_files')).split(',');
  const project = await label('project');
  if (basename(cwd) !== 'deployment' || !existsSync(join(cwd, '.env')))
    throw new Error('The platform was not started from a deployment directory');
  const compose = [...files.flatMap((file) => ['--file', file]), '--project-name', project];
  const users = instances.map((name) => name.replace(/^dsh-team-u-/, ''));
  return { cwd, compose, dockerConfig: dirname(cwd), scratch: dirname(cwd), users, read: run };
}

/** The private backups directory beside the deployment directory, resolved as the scripts do. */
async function backups(target: ScriptTarget) {
  const directory = join(target.scratch, 'backups');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return realpath(directory);
}

/** Identity and start time of the fixed containers and every running instance. */
async function containers(run: DockerOutput) {
  const listed = await run(['ps', '--filter', 'label=dsh-team.user', '--format', '{{.Names}}']);
  const instances = listed.split('\n').filter((name) => name.startsWith('dsh-team-u-'));
  const format = '{{.Name}} {{.Id}} {{.State.StartedAt}} {{.State.Running}}';
  const names = [PLATFORM, DOCUMENT_SERVER, DOCUMENT_SERVER_NET, ...instances.sort()];
  return (await run(['container', 'inspect', '--format', format, ...names])).trim().split('\n');
}

export interface BackupRefusal {
  readonly result: ScriptResult;
  readonly containersUnchanged: boolean;
  readonly backups: readonly string[];
}

/** deploy/backup.sh while A's and B's editors are open (beside 31.1's `busy`): its result, whether
 * every container kept its identity and start time, and what the backups directory holds. */
export async function backupWhileOpen(
  run: DockerOutput,
  instances: readonly string[],
): Promise<BackupRefusal> {
  const target = await scriptTarget(run, instances);
  const directory = await backups(target);
  const before = await containers(run);
  const result = await runScript(target, 'backup', [join(directory, 'refused')], nothing);
  const containersUnchanged = JSON.stringify(await containers(run)) === JSON.stringify(before);
  return { result, containersUnchanged, backups: await readdir(directory) };
}

/** The refusal lists exactly A and B with 「编辑器打开」 and the fixed last line, changing nothing. */
export function expectBackupRefused(refusal: BackupRefusal | undefined, emails: string[]) {
  const listed = [...emails].sort().map((email) => `backup: ${email}\t编辑器打开\n`);
  expect(refusal?.result, 'backup while both editors are open').toEqual({
    status: 1,
    stdout: '',
    stderr: `${listed.join('')}${FINAL}\n`,
  });
  expect(refusal?.containersUnchanged, 'no container stopped by the refused backup').toBe(true);
  expect(refusal?.backups, 'no backup directory after the refusal').toEqual([]);
}

// The settle bound of 31.1's editor lane (BUSY_SETTLE_MS in office-editor-stack-fixture.ts, whose
// measured settle time is 4s).
const IDLE_MS = 120_000;
/** Polls `busy` every 5s until it exits 0 with no output: a just-closed editor and its keep-alive
 * would otherwise refuse the backup. A busy or unconfirmable answer exits nonzero and rejects. */
async function idle(run: DockerOutput) {
  const start = performance.now();
  for (;;) {
    const answer = await run(['exec', PLATFORM, 'node', 'platform/dist/cli.js', 'busy']).catch(
      () => 'busy',
    );
    if (answer === '') return;
    if (performance.now() - start > IDLE_MS) throw new Error('busy never reported nobody');
    await delay(5_000);
  }
}

/** The Document Server's container identity and its anonymous volumes' names. */
async function documentServer(run: DockerOutput) {
  const format = '{{.Id}}{{range .Mounts}}{{if eq .Type "volume"}} {{.Name}}{{end}}{{end}}';
  const [id, ...volumes] = (
    await run(['container', 'inspect', '--format', format, DOCUMENT_SERVER])
  )
    .trim()
    .split(' ');
  return { id, volumes: volumes.sort() };
}

/** sha256 of A's whole work tree, every regular file by path. */
const workDigest = (lane: Pick<ArchiveLane, 'exec'>) =>
  lane.exec([
    'sh',
    '-c',
    'cd /data/work && find . -type f -print0 | sort -z | xargs -0 -r sha256sum | sha256sum',
  ]);

export interface RoundTripLane extends ArchiveLane {
  readonly run: DockerOutput;
  /** A's container; B's comes from `secondEmployee` (started once, retired before the end). */
  readonly instance: string;
  readonly secondEmployee: () => Promise<string>;
  /** The administrator restart of A's instance, awaited until it runs. */
  readonly restart: () => Promise<unknown>;
  /** The docservice count at the first Office lane and at the first healthy sample. */
  readonly documentServer: { readonly spawns: number };
  readonly health: { readonly spawns: number };
}

/** The lane's own docservice checks, moved here from its end: the round trip restarts the
 * Document Server, so they run before it. */
export async function expectNoDocserviceRespawn(lane: RoundTripLane) {
  const spawns = await docserviceSpawns(lane.run);
  expect(spawns, 'docservice spawned again during the Office lanes').toBe(
    lane.documentServer.spawns,
  );
  expect(lane.health.spawns, 'docservice spawned again after the first healthy sample').toBe(
    spawns,
  );
}

/**
 * With A's fresh forgotten copy under `kA`: an idle `busy`, a backup, the copy removed, a
 * restore, A restarted; the copy is back file by file (sha256 and mtime), the Document Server
 * keeps its container and anonymous volumes, and A's instance holds the same work tree.
 */
export async function forgottenRoundTrip(lane: RoundTripLane, kA: string): Promise<void> {
  const target = await scriptTarget(lane.run, [lane.instance, await lane.secondEmployee()]);
  const directory = join(await backups(target), 'round-trip');
  const copy = await forgottenFiles(lane, kA);
  expect(copy.length, 'the fresh forgotten copy holds files').toBeGreaterThan(0);
  const server = await documentServer(lane.run);
  expect(server.volumes.length, 'the Document Server anonymous volumes').toBe(3);
  const work = await workDigest(lane);
  step('stack: waiting for busy to report nobody');
  await idle(lane.run);

  const backup = await runScript(target, 'backup', [directory], nothing);
  expect(
    { status: backup.status, stdout: backup.stdout },
    stderrTail('stack backup', backup),
  ).toEqual({
    status: 0,
    stdout: `backup: wrote ${directory}\n`,
  });
  expect(await removeForgotten(lane, kA, '(backup removal)'), 'copy removed').toBe(1);
  expect(await forgottenCopies(lane, kA, '(after removal)')).toBe(0);
  const restore = await runScript(target, 'restore', [directory, '--confirm'], nothing);
  expect(
    { status: restore.status, stdout: restore.stdout },
    stderrTail('stack restore', restore),
  ).toEqual({
    status: 0,
    stdout: `restore: restored ${directory}\n`,
  });
  // The restore removed A's container; the readiness probe runs through A's proxy.
  await lane.restart();
  await documentServerReady(lane);

  expect(await forgottenFiles(lane, kA), 'the forgotten copy after the restore').toEqual(copy);
  expect(await documentServer(lane.run), 'Document Server container and volumes').toEqual(server);
  const helpers = ['ps', '--all', '--filter', 'name=dsh-team-backup-', '--format', '{{.Names}}'];
  expect((await lane.run(helpers)).trim(), 'no helper container left').toBe('');
  expect(await workDigest(lane), "A's work tree after the restore").toBe(work);
}
