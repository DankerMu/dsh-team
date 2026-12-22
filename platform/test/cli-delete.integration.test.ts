import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { adminTokenPath } from '../src/admin/index.ts';
import type { DatabaseHandle } from '../src/db/index.ts';
import { accountStatusFixture, dockerResources, seedResources } from './account-status-fixture.ts';
import { jsonRequestHeaders } from './auth-fixture.ts';
import {
  CLI_EMAIL,
  CLI_ORIGIN,
  createCliWorkspace,
  pinnedPnpmCommand,
  removeCliWorkspace,
  seedCliAccounts,
} from './cli-process-fixture.ts';
import { START_USER } from './container-start-fixture.ts';

const cliPath = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const EMAIL = `${START_USER}@example.test`;
const USAGE = 'Usage: admin create <email> | admin delete <email> | probe ragflow | busy\n';
const NOT_RUNNING = 'Platform service is not running; nothing was deleted\n';
/** A CLI that waits for stdin or a held answer is killed here and fails on its own signal. */
const KILL_MS = 10_000;
/** Each case: the kill bound plus the fixture, pnpm start-up and teardown. */
const CASE_MS = KILL_MS + 10_000;

interface Run {
  readonly status: number | string | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** The command in its own process, asynchronously: the in-process app keeps its event loop. */
function run(
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  command: readonly string[] = [process.execPath, cliPath],
): Promise<Run> {
  const [file = '', ...prefix] = command;
  return new Promise((resolve) => {
    execFile(
      file,
      [...prefix, ...args],
      {
        cwd: tmpdir(),
        // Only the variables the command reads; stdin stays an open pipe, never a terminal.
        env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, ...env },
        encoding: 'utf8',
        timeout: KILL_MS,
        killSignal: 'SIGKILL',
      },
      (error, stdout, stderr) => {
        resolve({
          status: error === null ? 0 : (error.code ?? null),
          signal: error?.signal ?? null,
          stdout,
          stderr,
        });
      },
    );
  });
}

const platformEnv = (dataDir: string, port: number) => ({
  PLATFORM_DATA_DIR: dataDir,
  PLATFORM_PUBLIC_URL: CLI_ORIGIN,
  PLATFORM_HOST: '127.0.0.1',
  PLATFORM_PORT: String(port),
});

function rows(database: DatabaseHandle): unknown[] {
  return [
    'SELECT * FROM users ORDER BY rowid',
    'SELECT * FROM platform_sessions ORDER BY rowid',
    'SELECT * FROM instances ORDER BY rowid',
    'SELECT * FROM audit_events ORDER BY id',
  ].map((sql) => database.prepare(sql).all());
}

/**
 * The listening platform with its token. START_USER has `status` and either a stopped instance
 * with its two volumes and network, or a running one with its container and network.
 */
async function deployment(status: 'active' | 'disabled' = 'disabled', running = false) {
  const f = await accountStatusFixture(undefined, undefined, true);
  try {
    f.database.prepare('UPDATE users SET status=? WHERE id=?').run(status, START_USER);
    if (running) f.seedRunning();
    else {
      f.database
        .prepare("INSERT INTO instances(user_id,status) VALUES (?,'stopped')")
        .run(START_USER);
      seedResources(f.daemon, START_USER, '172.30.0.0/28');
    }
    const base = await f.app.listen({ host: '127.0.0.1', port: 0 });
    const env = platformEnv(f.config.dataDir, Number(new URL(base).port));
    const state = () => ({
      rows: rows(f.database),
      docker: structuredClone(dockerResources(f.daemon, START_USER)),
      requests: f.daemon.requests.length,
    });
    return { ...f, base, env, state };
  } catch (error) {
    await f.close();
    throw error;
  }
}

/** A port nothing listens on: bound once, then released. */
async function closedPort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  await once(server, 'close');
  if (typeof address !== 'object' || address === null) throw new Error('No bound port');
  return address.port;
}

describe('admin delete deployment command', { timeout: CASE_MS }, () => {
  it.each([
    ['node', undefined],
    ['the silent pnpm wrapper', pinnedPnpmCommand],
  ])(
    'deletes a disabled, stopped account through the running service via %s',
    async (_label, wrapper) => {
      const f = await deployment();
      try {
        expect(dockerResources(f.daemon, START_USER).volumes).toHaveLength(2);
        const audits = f.database.prepare('SELECT COUNT(*) AS n FROM audit_events').get();

        const result = await run(['admin', 'delete', EMAIL.toUpperCase()], f.env, wrapper?.());

        expect(result).toEqual({
          status: 0,
          signal: null,
          stdout: 'Account deleted\n',
          stderr: '',
        });
        expect(f.database.prepare('SELECT * FROM users WHERE id=?').all(START_USER)).toEqual([]);
        expect(
          f.database.prepare('SELECT * FROM instances WHERE user_id=?').all(START_USER),
        ).toEqual([]);
        expect(dockerResources(f.daemon, START_USER)).toEqual({ volumes: [], networks: [] });
        expect(f.database.prepare('SELECT COUNT(*) AS n FROM audit_events').get()).toEqual({
          n: (audits as { n: number }).n + 1,
        });
        expect(
          f.database
            .prepare(
              "SELECT actor_email,source_address,target_email,target FROM audit_events WHERE event_type='account.deleted'",
            )
            .all(),
        ).toEqual([
          {
            actor_email: null,
            source_address: null,
            target_email: 'a***@example.test',
            target: START_USER,
          },
        ]);
      } finally {
        await f.close();
      }
    },
  );

  it.each<[string, 'active' | 'disabled', boolean, readonly string[], string]>([
    [
      'an active account',
      'active',
      false,
      ['admin', 'delete', EMAIL],
      'Account must be disabled before deletion\n',
    ],
    [
      'a running instance',
      'disabled',
      true,
      ['admin', 'delete', EMAIL],
      'Instance must be stopped before deletion\n',
    ],
    [
      'an unknown email',
      'disabled',
      false,
      ['admin', 'delete', 'nobody@example.test'],
      'Account not found\n',
    ],
    ['an extra argument', 'disabled', false, ['admin', 'delete', EMAIL, 'extra'], USAGE],
  ])(
    'refuses %s with exit 1, its fixed text and no change',
    async (_label, status, running, args, text) => {
      const f = await deployment(status, running);
      try {
        const before = f.state();

        const result = await run(args, f.env);

        expect(result).toEqual({ status: 1, signal: null, stdout: '', stderr: text });
        expect(f.state()).toEqual(before);
        expect(before.docker.networks).toHaveLength(1);
        expect(before.docker.volumes).toHaveLength(running ? 0 : 2);
      } finally {
        await f.close();
      }
    },
  );

  it('refuses while an administrator deletion of the same account holds its volumes', async () => {
    const f = await deployment();
    try {
      const gate = f.holdEngine(
        (method, path) => method === 'DELETE' && path.startsWith('/volumes/'),
      );
      const route = fetch(`${f.base}/_platform/api/admin/users/${START_USER}`, {
        method: 'DELETE',
        headers: jsonRequestHeaders({ cookie: f.admin.cookie }),
        body: JSON.stringify({ email: EMAIL }),
      });
      await gate.reached;

      const result = await run(['admin', 'delete', EMAIL], f.env);
      gate.release();
      const deleted = await route;

      expect(result).toEqual({
        status: 1,
        signal: null,
        stdout: '',
        stderr: 'Account operation in progress\n',
      });
      expect(deleted.status).toBe(200);
      expect(await deleted.json()).toEqual({ id: START_USER });
      expect(f.database.prepare('SELECT * FROM users WHERE id=?').all(START_USER)).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it.each([
    ['without a token file', false],
    ['with a leftover token file and nothing listening', true],
  ])('changes nothing when the service is not running, %s', async (_label, leftover) => {
    const workspace = createCliWorkspace();
    try {
      await seedCliAccounts(workspace, 'employee', 'disabled');
      if (leftover)
        writeFileSync(adminTokenPath(workspace.dataDir), randomBytes(32).toString('hex'), {
          mode: 0o600,
        });
      const files = () =>
        readdirSync(workspace.dataDir)
          .sort()
          .map((name) => [name, readFileSync(join(workspace.dataDir, name))]);
      const before = files();

      const result = await run(
        ['admin', 'delete', CLI_EMAIL],
        platformEnv(workspace.dataDir, await closedPort()),
      );

      expect(result).toEqual({ status: 1, signal: null, stdout: '', stderr: NOT_RUNNING });
      expect(files()).toEqual(before);
    } finally {
      removeCliWorkspace(workspace);
    }
  });

  it('lists both administrator commands and busy in help without creating data', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-team-cli-delete-help-'));
    try {
      const result = await run(['--help'], platformEnv(join(directory, 'data'), 8080));

      expect(result).toEqual({ status: 0, signal: null, stdout: USAGE, stderr: '' });
      expect(readdirSync(directory)).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
