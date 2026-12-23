import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { requireOwnEmployees, runScript } from './backup-restore-fixture.ts';
import type { ScriptTarget } from './backup-restore-fixture.ts';

// The host guard and the gate of backup-restore-fixture.ts with a fake Docker runner and a fake
// deploy/backup.sh: no Docker daemon is involved (the wrapper never reaches the real CLI here).

const A = 'a1b2c3d4e5f6';
const B = 'b6f5e4d3c2a1';
const CONTAINERS =
  'ps --all --filter label=dsh-team.user --format {{.Names}}\t{{.Label "dsh-team.user"}}';
const VOLUMES = 'volume ls --format {{.Name}}';
const directories: string[] = [];
afterAll(async () => {
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

/** A read-only runner answering the two listings; records every call. */
function host(containers: string[], volumes: string[]) {
  const calls: string[] = [];
  const read = (args: string[]) => {
    const call = args.join(' ');
    calls.push(call);
    if (call === CONTAINERS) return Promise.resolve(containers.map((line) => `${line}\n`).join(''));
    if (call === VOLUMES) return Promise.resolve(volumes.map((line) => `${line}\n`).join(''));
    return Promise.reject(new Error(`unexpected docker ${call}`));
  };
  return { calls, read };
}

const OWN = {
  containers: [`dsh-team-u-${A}\t${A}`, `dsh-team-u-${B}\t${B}`],
  volumes: [`dsh-team-home-${A}`, `dsh-team-work-${A}`, `dsh-team-work-${B}`, 'unrelated'],
};

it('accepts a host whose employee containers and volumes are all this run’s, by listings only', async () => {
  const { calls, read } = host(OWN.containers, OWN.volumes);

  await requireOwnEmployees(read, [A, B]);

  expect(calls).toEqual([CONTAINERS, VOLUMES]);
}, 30_000);

it.each([
  [
    'a foreign employee container',
    [...OWN.containers, 'dsh-team-u-c0c0c0c0c0c0\tc0c0c0c0c0c0'],
    OWN.volumes,
    'container dsh-team-u-c0c0c0c0c0c0 belongs to employee "c0c0c0c0c0c0", not to this run',
  ],
  [
    'a labelled container with an empty label',
    [...OWN.containers, 'dsh-team-restore-1\t'],
    OWN.volumes,
    'container dsh-team-restore-1 belongs to employee "", not to this run',
  ],
  [
    'a foreign home volume',
    OWN.containers,
    [...OWN.volumes, 'dsh-team-home-c0c0c0c0c0c0'],
    'volume dsh-team-home-c0c0c0c0c0c0 does not belong to this run',
  ],
  [
    'a foreign work volume',
    OWN.containers,
    ['dsh-team-work-x', ...OWN.volumes],
    'volume dsh-team-work-x does not belong to this run',
  ],
])(
  'refuses %s, naming it',
  async (_case, containers, volumes, reason) => {
    const { read } = host(containers, volumes);

    await expect(requireOwnEmployees(read, [A, B])).rejects.toThrow(
      `Refusing to run a backup script: ${reason}`,
    );
  },
  30_000,
);

/** A deployment directory whose deploy/backup.sh writes its PID, then makes a starting call. */
async function fakeDeployment(): Promise<{ target: ScriptTarget; pid: string; ran: string }> {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-team-backup-gate-'));
  directories.push(scratch);
  const cwd = join(scratch, 'deployment');
  await mkdir(join(cwd, 'deploy'), { recursive: true });
  const [pid, ran] = [join(scratch, 'pid'), join(scratch, 'ran')];
  await writeFile(
    join(cwd, 'deploy/backup.sh'),
    `printf %s "$$" > '${pid}'\n: > '${ran}'\ndocker compose up -d\nexec sleep 300\n`,
  );
  const { read } = host(OWN.containers, OWN.volumes);
  const target = {
    cwd,
    compose: ['--file', join(cwd, 'deploy/compose.yml'), '--project-name', 'p'],
    dockerConfig: scratch,
    scratch,
    users: [A, B],
    read,
  };
  return { target, pid, ran };
}

it('runs no script when the host holds a foreign employee resource', async () => {
  const { target, ran } = await fakeDeployment();
  const foreign = host(OWN.containers, [...OWN.volumes, 'dsh-team-work-c0c0c0c0c0c0']);

  await expect(
    runScript({ ...target, read: foreign.read }, 'backup', ['b1'], () => Promise.resolve()),
  ).rejects.toThrow('volume dsh-team-work-c0c0c0c0c0c0 does not belong to this run');

  expect(existsSync(ran)).toBe(false);
}, 30_000);

it('ends the script at once when the gate handler fails', async () => {
  const { target, pid } = await fakeDeployment();
  const started = performance.now();

  await expect(
    runScript(target, 'backup', ['b1'], () => Promise.reject(new Error('gate refused'))),
  ).rejects.toThrow('gate refused');
  const scriptPid = Number(await readFile(pid, 'utf8'));

  // Without the kill the script would still run: its starting call waits 120s at the gate.
  expect(performance.now() - started).toBeLessThan(20_000);
  const alive = (() => {
    try {
      process.kill(scriptPid, 0);
      return true;
    } catch {
      return false;
    }
  })();
  expect(alive).toBe(false);
}, 30_000);
