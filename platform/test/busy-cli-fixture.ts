import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { applyMigrations, openDatabase } from '../src/db/index.ts';
import { CLI_ORIGIN } from './cli-process-fixture.ts';
import type { CliWorkspace } from './cli-process-fixture.ts';

const cliPath = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

/** The one Document Server holder every running row records, as in production. */
const HOLDER = 'ab'.repeat(32);
const EXEC_ID = 'cd'.repeat(32);
const EXEC_BODY =
  '{"AttachStdin":false,"AttachStdout":true,"AttachStderr":true,"Tty":false,"User":"65534:65534","Cmd":["cat","/proc/net/tcp"]}';
const START_BODY = '{"Detach":false,"Tty":false}';
const HEADER =
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';
/** One `/proc/net/tcp` row; addresses are the kernel's hex text, written out by hand. */
export const tcpRow = (local: string, remote: string, st: string) =>
  `   0: ${local} ${remote} ${st} 00000000:00000000 00:00000000 00000000 65534        0 1 1 0000000000000000 20 4 30 10 -1`;
export const tcpTable = (rows: readonly string[]) => [HEADER, ...rows, ''].join('\n');

type Turn = boolean | 500;
export interface BusySeed {
  readonly id: string;
  readonly email: string;
  readonly host: string;
  readonly cookie: string | null;
  readonly mode: 'bundled' | 'external' | 'unconfigured';
  readonly turn: Turn;
}

async function listening(server: Server, at: string | { host: string; port: number }) {
  server.listen(at);
  await once(server, 'listening');
  const address = server.address();
  return {
    // A Unix socket listener's address is its path; it has no port.
    port: typeof address === 'object' && address !== null ? address.port : 0,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

async function received(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  // A request without a set encoding yields Buffers.
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString();
}

/** The platform's `/healthz` on 127.0.0.1, answering as `health.ts` does. */
export async function startHealth() {
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url ?? '');
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
  });
  return { paths, ...(await listening(server, { host: '127.0.0.1', port: 0 })) };
}

/** A port nothing listens on: bound once, then released. */
async function closedPort() {
  const { port, close } = await listening(createServer(), { host: '127.0.0.1', port: 0 });
  await close();
  return port;
}

/** DSH's Session list, answering by cookie with the request's `rpcId` and a title canary. */
async function startDsh(rows: readonly BusySeed[], title: string) {
  const cookies: string[] = [];
  const server = createServer((request, response) => {
    void received(request).then((text) => {
      const cookie = request.headers.cookie ?? '';
      cookies.push(cookie);
      const turn = rows.find((row) => row.cookie === cookie)?.turn;
      if (turn === undefined || turn === 500) {
        response.writeHead(500).end();
        return;
      }
      // The platform's own request body; only its rpcId is echoed back.
      const { rpcId } = JSON.parse(text) as { rpcId: unknown };
      const value = { items: [{ title, running: turn }] };
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ type: 'server-response', rpcId, result: { ok: true, value } }));
    });
  });
  return { cookies, ...(await listening(server, { host: '127.0.0.1', port: 0 })) };
}

const frame = (stream: 1 | 2, text: string) => {
  const data = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(data.length, 4);
  return Buffer.concat([header, data]);
};

/** The Engine on a Unix socket: exec create answers `{Id}`, start one stdout or stderr frame. */
async function startDocker(socket: string, table: string, stderr = false) {
  const requests: [string, string, string][] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void received(request).then((text) => {
      requests.push([request.method ?? '', request.url ?? '', text]);
      if (request.url === `/containers/${HOLDER}/exec`) {
        response.writeHead(201, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ Id: EXEC_ID }));
      } else if (request.url === `/exec/${EXEC_ID}/start`) {
        response.writeHead(200, { 'content-type': 'application/vnd.docker.multiplexed-stream' });
        response.end(stderr ? frame(2, 'cat: /proc/net/tcp: denied\n') : frame(1, table));
      } else response.writeHead(404).end();
    });
  });
  return { requests, ...(await listening(server, socket)) };
}

/** A runtime canary: it never appears in a fixture literal, so finding it in output is a leak. */
const canary = (prefix: string) => `${prefix}-${randomBytes(8).toString('hex')}`;

/** Users and running instance rows, migrated as the platform would, recording `HOLDER`. */
function seedBusy(databasePath: string, rows: readonly BusySeed[], port: number) {
  const database = openDatabase(databasePath);
  try {
    applyMigrations(database);
    for (const row of rows) {
      database
        .prepare(
          "INSERT INTO users (id, email, password_hash, role, status, created_at) VALUES (?, ?, 'unused', 'employee', 'active', 1)",
        )
        .run(row.id, row.email);
      database
        .prepare(
          `INSERT INTO instances (user_id, status, container_id, image_id, image_tag, upstream_host,
          upstream_port, dsh_cookie, last_started_at, document_server_mode,
          document_server_container_id) VALUES (?, 'running', ?, ?, 'image:test', ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          row.id,
          `container-${row.id}`,
          `sha256:${'e'.repeat(64)}`,
          row.host,
          port,
          row.cookie,
          row.mode,
          row.mode === 'bundled' ? HOLDER : null,
        );
    }
  } finally {
    database.close();
  }
}

const BUSY_KILL_MS = 15_000;
/** Each busy case's budget: above the child's 15s kill, so a hung `busy` fails on its own signal. */
export const BUSY_CASE_MS = BUSY_KILL_MS + 5_000;

export interface BusyRun {
  readonly status: number | string | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** `busy` in its own process with only the platform variables it reads; no Document Server. */
function runBusyCli(
  directory: string,
  env: Record<'dataDir' | 'origin' | 'port' | 'socket', string>,
): Promise<BusyRun> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [cliPath, 'busy'],
      {
        cwd: directory,
        env: {
          PLATFORM_DATA_DIR: env.dataDir,
          PLATFORM_PUBLIC_URL: env.origin,
          PLATFORM_HOST: '127.0.0.1',
          PLATFORM_PORT: env.port,
          PLATFORM_DOCKER_SOCKET: env.socket,
        },
        encoding: 'utf8',
        // Above the command's own bound of about 12s (2s health, 10s reads).
        timeout: BUSY_KILL_MS,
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

/** `letter`'s user and bundled running row: localhost, a cookie canary, no running turn. */
export const busySeed = (letter: string, patch: Partial<BusySeed> = {}): BusySeed => ({
  ...{ id: `busy${letter.repeat(8)}`, email: `${letter}-busy@example.com` },
  ...{ host: '127.0.0.1', cookie: canary('owned-cookie'), mode: 'bundled', turn: false },
  ...patch,
});
export const busyLine = (row: BusySeed, reason: string) => `${row.id}\t${row.email}\t${reason}\n`;
/** The holder exec's two Engine requests, bodies as pinned. */
export const BUSY_EXEC = [
  ['POST', `/containers/${HOLDER}/exec`, EXEC_BODY],
  ['POST', `/exec/${EXEC_ID}/start`, START_BODY],
];

/**
 * Seeds `rows`, runs `busy` against the health (unless `healthPort` is undefined), DSH and Docker
 * doubles, and checks that no output holds a cookie, the title canary, the holder or exec ID, an
 * address or any connection row. Returns the run, DSH's cookies and the Engine's requests.
 */
export async function busyAgainstDoubles(
  workspace: CliWorkspace,
  healthPort: number | undefined,
  rows: readonly BusySeed[],
  table: string,
  stderr: boolean,
) {
  const title = canary('owned-title-marker');
  const socket = join(workspace.directory, 'engine.sock');
  const dsh = await startDsh(rows, title);
  const docker = await startDocker(socket, table, stderr);
  try {
    if (rows.length > 0) seedBusy(workspace.databasePath, rows, dsh.port);
    const port = String(healthPort ?? (await closedPort()));
    const env = { dataDir: workspace.dataDir, origin: CLI_ORIGIN, port, socket };
    const run = await runBusyCli(workspace.directory, env);
    const output = `${run.stdout}${run.stderr}`;
    const secrets = [title, HOLDER, EXEC_ID, '127.0.0.', ...table.split('\n').slice(1)];
    for (const row of rows) if (row.cookie !== null) secrets.push(row.cookie);
    expect(secrets.filter((secret) => secret !== '' && output.includes(secret))).toEqual([]);
    expect(run.signal).toBeNull();
    return { run, dsh: dsh.cookies, docker: docker.requests };
  } finally {
    await Promise.all([dsh.close(), docker.close()]);
  }
}
