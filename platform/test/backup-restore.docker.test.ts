import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';
import { expect, it } from 'vitest';
import {
  deploymentState,
  helperContainers,
  runDeployScript,
  stderrTail,
  step,
} from './backup-restore-fixture.ts';
import { record } from './container-start-docker-fixture.ts';
import { tree } from './deploy-backup-fixture.ts';
import { output } from './docker-cleanup.ts';
import { configureDeployment, registerDeploymentEmployee } from './deployment-account-fixture.ts';
import { writeModelProviderOverride } from './deployment-compose-fixture.ts';
import { withDeployment } from './deployment-fixture.ts';
import type { Deployment } from './deployment-fixture.ts';
import { instanceGatewayFixture } from './instance-gateway-docker-fixture.ts';
import { awaitLocalModelReady, privatePlatformRead } from './local-model-readiness.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';

// Tasks.md 32.2: a real backup and restore of a test:deploy deployment, compared by content.
const FILE = '/data/work/backup-proof.txt';
const CHINESE = '报告-二〇二六.txt';
const DB = `import {join} from 'node:path';import {loadConfig} from './platform/dist/config.js';import {openDatabase,readSettings} from './platform/dist/db/index.js';const db=openDatabase(join(loadConfig(process.env).dataDir,'platform.db'));`;
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const OPTIONS = { deploymentDirectory: true };

interface User {
  id: string;
  email: string;
  cookie: string;
}

/** Docker reads in the platform and instances; a failed one rejects, never prints content. */
function reader(lifecycle: UserImageLifecycle) {
  const run = async (args: string[], timeout = 30_000) => ({
    stdout: output(await lifecycle.commandAsync(args, timeout), args),
  });
  const platformRead = (script: string) => privatePlatformRead(run, script);
  return {
    run,
    platformRead,
    /** Digests of the settings and the accounts (they hold credentials) and every audit row. */
    database: async () =>
      platformRead(
        `import {createHash} from 'node:crypto';${DB}const h=(v)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');try{process.stdout.write(JSON.stringify({settings:h(readSettings(db)),users:h(db.prepare('SELECT * FROM users ORDER BY id').all()),audit:db.prepare('SELECT * FROM audit_events ORDER BY id').all()}));}finally{db.close();}`,
      ),
    write: async (user: User, text: string) => {
      await run([
        'exec',
        '--user',
        '1001',
        `dsh-team-u-${user.id}`,
        'sh',
        '-c',
        `printf %s "$1" > ${FILE}`,
        'sh',
        text,
      ]);
    },
    /** C1: beside FILE, a Chinese-named file, a relative link to FILE and a 0600 file; `change`
     * removes the link, opens the mode and rewrites the Chinese-named file. */
    extras: async (user: User, change: boolean) => {
      const script = change
        ? 'cd /data/work && rm proof-link && chmod 644 private.txt && printf changed > "$1"'
        : 'cd /data/work && printf %s "$2" > "$1" && ln -s backup-proof.txt proof-link && printf %s "$2" > private.txt && chmod 600 private.txt';
      await run([
        'exec',
        '--user',
        '1001',
        `dsh-team-u-${user.id}`,
        'sh',
        '-c',
        script,
        'sh',
        CHINESE,
        user.email,
      ]);
    },
    /** Name, type, mode and link target of the three, then the two regular files' digests. */
    extrasState: async (user: User) =>
      (
        await run([
          'exec',
          '--user',
          '1001',
          `dsh-team-u-${user.id}`,
          'sh',
          '-c',
          `cd /data/work && find . -maxdepth 1 \\( -name "$1" -o -name proof-link -o -name private.txt \\) -printf '%P\\t%y %m %l\\n' | LC_ALL=C sort && sha256sum -- "$1" private.txt`,
          'sh',
          CHINESE,
        ])
      ).stdout,
    digest: async (user: User) =>
      (
        await run(['exec', '--user', '1001', `dsh-team-u-${user.id}`, 'sha256sum', FILE])
      ).stdout.slice(0, 64),
  };
}

/** The private backups directory, created and resolved as the scripts resolve paths. */
async function backupsDirectory(lifecycle: UserImageLifecycle) {
  const backups = join(dirname(lifecycle.overlayDirectory), 'backups');
  await mkdir(backups, { mode: 0o700 });
  return realpath(backups);
}

/** The backup directory as the fixture specifies it: 0700, exactly the manifest plus itself. */
async function verifyBackupDirectory(target: string) {
  expect((await stat(target)).mode & 0o777).toBe(0o700);
  const manifest = await readFile(join(target, 'manifest.sha256'), 'utf8');
  const listed = manifest.trimEnd().split('\n');
  for (const line of listed) {
    const [digest, path] = [line.slice(0, 64), line.slice(66)];
    expect(sha256(await readFile(join(target, path))), path).toBe(digest);
  }
  const files = (await readdir(target, { recursive: true, encoding: 'utf8' })).sort();
  const regular = [];
  for (const path of files) if ((await lstat(join(target, path))).isFile()) regular.push(path);
  expect(regular).toEqual([...listed.map((line) => line.slice(66)), 'manifest.sha256'].sort());
  return readFile(join(target, 'backup.json'), 'utf8');
}

/** The deployment's real secrets a script must never print: the Document Server JWT and the
 * fixture's .env canary (compose legitimately prints names and paths from .env, not these). */
async function secretValues(deployment: Deployment) {
  const env = parseEnv(await readFile(join(deployment.deploymentDirectory ?? '', '.env'), 'utf8'));
  const canary = env.DSH_TEAM_TEST_CANARY ?? '';
  if (canary === '' || deployment.documentServerJwt === '')
    throw new Error('Secret values missing');
  return [deployment.documentServerJwt, canary];
}

async function startInstance(gateway: ReturnType<typeof instanceGatewayFixture>, user: User) {
  await gateway.state(user.cookie, true);
  await gateway.ready(user.cookie);
}
async function sessions(gateway: ReturnType<typeof instanceGatewayFixture>, user: User) {
  const listed = await gateway.rpc(user.cookie, 'session/list', { _request: {} });
  if (!Array.isArray(listed.items)) throw new Error('Session inventory unavailable');
  return listed.items.map((item: unknown) => String(record(item).sessionId)).sort();
}

/** One running instance with a Session, FILE and the C1 extras; what the restore must bring back. */
async function prepareUser(
  gateway: ReturnType<typeof instanceGatewayFixture>,
  read: ReturnType<typeof reader>,
  user: User,
) {
  await startInstance(gateway, user);
  const created = await gateway.rpc(user.cookie, 'session/create', {
    request: { cwd: '/data/work', agentPreset: 'office-general' },
  });
  if (typeof created.sessionId !== 'string') throw new Error('Session identity missing');
  await read.write(user, `before ${user.email}`);
  await read.extras(user, false);
  const extras = await read.extrasState(user);
  const listed = extras.split('\n').slice(0, 3);
  expect(listed[0]).toMatch(/^private\.txt\tf 600 $/);
  expect(listed[1]).toBe('proof-link\tl 777 backup-proof.txt');
  expect(listed[2]?.startsWith(`${CHINESE}\tf `)).toBe(true);
  return { digest: await read.digest(user), sessions: await sessions(gateway, user), extras };
}

// 2_100_000 = 900_000 + 2 x 600_000: the docker project's 900_000 for the deployment, accounts,
// instances and cleanup, plus SCRIPT_MS for the backup and for the restore (each stops the
// stand-in Document Server, which uses its whole 30s grace, and waits up to 120s for health).
it('backs up a deployment with two employees and restores their files, Sessions, accounts, settings and audit', async () => {
  await withDeployment(
    async (lifecycle, start) => {
      const { deployment, employee, admin } = await configureDeployment(lifecycle, start);
      const second = await registerDeploymentEmployee(
        lifecycle,
        deployment,
        'second@deployment.example.test',
      );
      const users: User[] = [employee, second];
      const ids = users.map((user) => user.id);
      const read = reader(lifecycle);
      const gateway = instanceGatewayFixture({
        base: deployment.base,
        origin: deployment.base,
        lifecycle,
      });
      const target = join(await backupsDirectory(lifecycle), 'round-trip');
      try {
        step('two running instances with a file and a Session each');
        const before = new Map<string, { digest: string; sessions: string[]; extras: string }>();
        for (const user of users) before.set(user.id, await prepareUser(gateway, read, user));
        const was = (id: string) => {
          const prior = before.get(id);
          if (prior === undefined) throw new Error('No state before the backup');
          return prior;
        };
        const database = await read.database();

        step('backup');
        const backup = await runDeployScript(lifecycle, deployment, ids, 'backup', [target]);

        // Compose writes its progress to stderr; stdout carries only the script's own lines.
        expect(
          { status: backup.status, stdout: backup.stdout },
          stderrTail('backup', backup),
        ).toEqual({
          status: 0,
          stdout: `backup: wrote ${target}\n`,
        });
        const json = await verifyBackupDirectory(target);
        expect(json).toContain('  "documentServerVolumes": [],\n');
        expect(json).toContain('  "interrupted": []\n');
        for (const user of users)
          for (const kind of ['home', 'work'])
            expect(json).toContain(
              `{"name": "dsh-team-${kind}-${user.id}", "user": "${user.id}", `,
            );
        for (const value of await secretValues(deployment))
          expect(`${backup.stdout}${backup.stderr}`.includes(value)).toBe(false);
        for (const user of users) expect((await gateway.state(user.cookie)).status).toBe('stopped');
        expect(await helperContainers(lifecycle)).toBe('');

        step('change both employees after the backup');
        for (const user of users) {
          await startInstance(gateway, user);
          await read.write(user, `after ${user.email}`);
          await read.extras(user, true);
          expect(await read.extrasState(user)).not.toBe(was(user.id).extras);
          await gateway.rpc(user.cookie, 'session/create', {
            request: { cwd: '/data/work', agentPreset: 'office-general' },
          });
          expect(await sessions(gateway, user)).not.toEqual(was(user.id).sessions);
        }

        step('restore');
        const restored = await runDeployScript(lifecycle, deployment, ids, 'restore', [
          target,
          '--confirm',
        ]);

        expect(
          { status: restored.status, stdout: restored.stdout },
          stderrTail('restore', restored),
        ).toEqual({
          status: 0,
          stdout: `restore: restored ${target}\n`,
        });
        for (const value of await secretValues(deployment))
          expect(`${restored.stdout}${restored.stderr}`.includes(value)).toBe(false);
        expect(await helperContainers(lifecycle)).toBe('');
        // Before any login: startup reconciliation appends one instance.stopped (reason error)
        // for each instance the backup stopped while its row said running; nothing else differs.
        const after = await read.database();
        expect(after.settings).toEqual(database.settings);
        expect(after.users).toEqual(database.users);
        const audit = Array.isArray(database.audit) ? database.audit : [];
        const restoredAudit = Array.isArray(after.audit) ? after.audit : [];
        expect(restoredAudit.slice(0, audit.length)).toEqual(audit);
        expect(
          restoredAudit
            .slice(audit.length)
            .map((row: unknown) => {
              const r = record(row);
              return {
                type: r.event_type,
                target: r.target,
                details: JSON.parse(String(r.details)) as unknown,
              };
            })
            .sort((x, y) => String(x.target).localeCompare(String(y.target))),
        ).toEqual(
          users
            .map((user) => ({
              type: 'instance.stopped',
              target: user.id,
              details: { reason: 'error' },
            }))
            .sort((x, y) => x.target.localeCompare(y.target)),
        );
        expect(
          (
            await deploymentState(
              lifecycle,
              users.map((user) => user.id),
            )
          ).volumes,
        ).toEqual(
          Object.fromEntries(
            users.flatMap((user) => [
              [`dsh-team-home-${user.id}`, user.id],
              [`dsh-team-work-${user.id}`, user.id],
            ]),
          ),
        );
        for (const user of users) {
          await startInstance(gateway, user);
          expect(await read.digest(user)).toBe(was(user.id).digest);
          expect(await read.extrasState(user), 'name bytes, link, mode and content').toBe(
            was(user.id).extras,
          );
          expect(await sessions(gateway, user)).toEqual(was(user.id).sessions);
        }
        const login = await deployment.request(`${deployment.base}/_platform/api/login`, {
          method: 'POST',
          headers: { origin: deployment.base, 'content-type': 'application/json' },
          body: JSON.stringify({ email: admin.email, password: admin.password }),
        });
        expect(login.status).toBe(200);
      } finally {
        gateway.close();
      }
    },
    undefined,
    undefined,
    OPTIONS,
  );
}, 2_100_000);

const BUSY_FINAL = 'backup: 忙碌或状态未知，什么都没有停止；确认没有员工在工作后加 --force 重跑\n';

// 2_700_000 = 900_000 + 3 x 600_000: the docker project's 900_000 for the deployment, accounts,
// the held turn and cleanup, plus SCRIPT_MS for each of the three backups (the refused one ends
// within the busy check's 12s; the forced and the failing one stop and restart the deployment).
it('refuses a backup during a running turn, records it with --force, and restarts after a failed instance stop', async () => {
  const hold = `backup-hold-${randomUUID()}`;
  const model = 'backup-model';
  await withDeployment(
    async (lifecycle, start) => {
      const { deployment, employee, admin } = await configureDeployment(lifecycle, start);
      const read = reader(lifecycle);
      const gateway = instanceGatewayFixture({
        base: deployment.base,
        origin: deployment.base,
        lifecycle,
      });
      const backups = await backupsDirectory(lifecycle);
      try {
        step('a turn held by the deterministic model');
        await read.run([
          'exec',
          '--detach',
          'dsh-team-platform',
          'node',
          '/verification/model.ts',
          '/verification/model.json',
        ]);
        await awaitLocalModelReady(read.platformRead);
        const configured = await deployment.request(
          `${deployment.base}/_platform/api/admin/model-config`,
          {
            method: 'PUT',
            headers: {
              origin: deployment.base,
              cookie: admin.cookie,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              baseURL: 'http://dsh-team-platform:3099/v1',
              models: [{ name: model }],
              defaultModel: model,
              apiKey: 'backup-model-key',
            }),
          },
        );
        expect(configured.status).toBe(200);
        await configured.arrayBuffer();
        await startInstance(gateway, employee);
        const created = await gateway.rpc(employee.cookie, 'session/create', {
          request: { cwd: '/data/work', agentPreset: 'office-general' },
        });
        expect(
          await gateway.rpc(employee.cookie, 'session/prompt', {
            request: {
              sessionId: created.sessionId,
              requestId: randomUUID(),
              content: [{ type: 'text', text: `run ${hold}` }],
              mode: 'queue',
            },
          }),
        ).toEqual({ accepted: true });
        await expect
          .poll(
            async () =>
              (
                await read.platformRead(
                  "const r=await fetch('http://127.0.0.1:3099/health');process.stdout.write(JSON.stringify(await r.json()));",
                )
              ).held,
            { timeout: 60_000, interval: 1_000 },
          )
          .toBe(1);

        step('refused without --force');
        const users = [employee.id];
        const state = await deploymentState(lifecycle, users);
        const files = tree(deployment.deploymentDirectory ?? '');
        const refused = await runDeployScript(lifecycle, deployment, users, 'backup', [
          join(backups, 'refused'),
        ]);

        expect(refused).toEqual({
          status: 1,
          stdout: '',
          stderr: `backup: ${employee.email}\t回合运行中\n${BUSY_FINAL}`,
        });
        expect(await deploymentState(lifecycle, users)).toEqual(state);
        expect(tree(deployment.deploymentDirectory ?? ''), 'the deployment directory').toEqual(
          files,
        );
        expect(await readdir(backups)).toEqual([]);

        step('forced');
        const forcedTarget = join(backups, 'forced');
        const forced = await runDeployScript(lifecycle, deployment, users, 'backup', [
          '--force',
          forcedTarget,
        ]);

        expect(
          { status: forced.status, stdout: forced.stdout },
          stderrTail('forced backup', forced),
        ).toEqual({
          status: 0,
          stdout: `backup: interrupted: ${employee.id}\t回合运行中\nbackup: wrote ${forcedTarget}\n`,
        });
        expect(await verifyBackupDirectory(forcedTarget)).toContain(
          `  "interrupted": [\n    {"user": "${employee.id}", "reason": "回合运行中"}\n  ]\n`,
        );

        step('an instance stop that fails');
        await startInstance(gateway, employee);
        const failedTarget = join(backups, 'failed');
        const failed = await runDeployScript(
          lifecycle,
          deployment,
          users,
          'backup',
          [failedTarget],
          `dsh-team-u-${employee.id}`,
        );

        // The restart after the failure adds Compose's progress lines after the reason.
        expect(
          { status: failed.status, stdout: failed.stdout },
          stderrTail('backup with a failed stop', failed),
        ).toEqual({ status: 1, stdout: '' });
        expect(failed.stderr.split('\n')).toContain('backup: cannot stop the employee containers');
        expect(await readdir(backups)).toEqual(['forced']);
        const restarted = await deploymentState(lifecycle, users);
        expect(restarted.containers['dsh-team-platform']).toMatchObject({ running: true });
        expect(restarted.containers['dsh-team-documentserver']).toMatchObject({ running: true });
        expect(await helperContainers(lifecycle)).toBe('');
      } finally {
        gateway.close();
      }
    },
    async (lifecycle, deployment) => {
      deployment.compose.push(
        '--file',
        await writeModelProviderOverride(lifecycle.repositoryRoot, deployment.directory, {
          key: 'backup-model-key',
          model,
          marker: `marker-${hold}`,
          reply: 'backup reply',
          hold,
        }),
      );
    },
    undefined,
    OPTIONS,
  );
}, 2_700_000);
