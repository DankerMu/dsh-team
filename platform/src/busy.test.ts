import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { openExisting, runBusy } from './busy.ts';
import { applyMigrations, openDatabase } from './db/index.ts';
import { DockerHttpError } from './orchestrator/index.ts';
import type { DockerClient } from './orchestrator/index.ts';

type TaskState = 'idle' | 'busy' | 'unknown';
const HOLDER = 'ab'.repeat(32);
const OTHER_HOLDER = 'cd'.repeat(32);
const execOf = (holder: string) => `${holder.slice(0, 62)}ff`;
const HEADER =
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';
/** One `/proc/net/tcp` row; the holder (172.30.0.4) on the left unless stated. */
const tcp = (remote: string, st = '01', local = '04001EAC:0050') =>
  `   0: ${local} ${remote}:D431 ${st} 00000000:00000000 00:00000000 00000000 65534        0 1 1 0000000000000000 20 4 30 10 -1`;
const table = (...rows: string[]) => [HEADER, ...rows, ''].join('\n');
// 172.30.0.5, written little-endian as the kernel prints it on amd64 and arm64.
const OPEN_A = tcp('05001EAC');
const ENV = { PLATFORM_PUBLIC_URL: 'http://platform.example.test', PLATFORM_PORT: '9090' };

interface Seed {
  readonly id: string;
  readonly email: string;
  readonly status: 'running' | 'starting';
  readonly host: string | null;
  readonly cookie: string | null;
  readonly container: string | null;
  readonly image: string | null;
  readonly mode: 'bundled' | 'external' | 'unconfigured' | null;
  readonly holder: string | null;
  readonly account?: 'active' | 'disabled';
}
const seed = (letter: string, patch: Partial<Seed> = {}): Seed => ({
  ...{ id: `user${letter.repeat(8)}`, email: `${letter}@example.com`, status: 'running' },
  ...{ host: '172.30.0.2', cookie: `cookie-${letter}`, container: `c-${letter}` },
  ...{ image: `i-${letter}`, mode: 'bundled', holder: HOLDER },
  ...patch,
});
const line = (row: Seed, reason: string) => `${row.id}\t${row.email}\t${reason}\n`;

/** A migrated in-memory database holding `rows`, handed to `busy` in place of its file. */
function memory(rows: readonly Seed[]) {
  const database = openDatabase(':memory:');
  applyMigrations(database);
  for (const row of rows) {
    database
      .prepare(
        "INSERT INTO users (id, email, password_hash, role, status, created_at) VALUES (?, ?, 'x', 'employee', ?, 1)",
      )
      .run(row.id, row.email, row.account ?? 'active');
    database
      .prepare(
        `INSERT INTO instances (user_id, status, container_id, image_id, upstream_host, upstream_port,
        dsh_cookie, document_server_mode, document_server_container_id) VALUES (?, ?, ?, ?, ?, 3080, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.status,
        row.container,
        row.image,
        row.host,
        row.cookie,
        row.mode,
        row.holder,
      );
  }
  return { database, open: vi.fn(() => database) };
}

interface HolderOutput {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly id?: unknown;
  readonly fails?: boolean;
}
/** The Engine as `busy` sees it: one exec per holder, recording each call and its signal. */
function engine(outputs: Readonly<Record<string, HolderOutput>> = { [HOLDER]: {} }) {
  const calls: [string, string, unknown][] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const holderOf = (path: string) =>
    Object.keys(outputs).find((holder) => path.includes(holder) || path.includes(execOf(holder)));
  const client: DockerClient = {
    json(method, path, body, signal) {
      calls.push([method, path, body]);
      signals.push(signal);
      const output = outputs[holderOf(path) ?? ''];
      if (output?.fails === true) return Promise.reject(new DockerHttpError(404));
      const holder = holderOf(path) ?? '';
      return Promise.resolve({ Id: output?.id ?? execOf(holder) });
    },
    async *logs(path, signal, body) {
      calls.push(['POST', path, body]);
      signals.push(signal);
      await Promise.resolve();
      const output = outputs[holderOf(path) ?? ''];
      yield { stream: 'stdout', data: Buffer.from(output?.stdout ?? table()) };
      if (output?.stderr !== undefined)
        yield { stream: 'stderr', data: Buffer.from(output.stderr) };
    },
  };
  return {
    client,
    calls,
    signals,
    creates: () => calls.filter(([, path]) => path.endsWith('/exec')),
  };
}

/** Rejects once `signal` aborts; without a signal it never settles, as a hung Engine would not. */
const hung = (signal?: AbortSignal) =>
  new Promise<never>((_resolve, reject) => {
    signal?.addEventListener('abort', () => {
      reject(new Error('aborted'));
    });
  });

const healthy = () => Promise.resolve(new Response('{"status":"ok"}', { status: 200 }));

interface Options {
  readonly docker?: DockerClient;
  readonly turns?: Readonly<Record<string, TaskState>>;
  readonly send?: typeof fetch;
  readonly env?: NodeJS.ProcessEnv;
  readonly deadlineMs?: number;
  readonly open?: (filename: string) => ReturnType<typeof openDatabase>;
}
async function busy(rows: readonly Seed[], options: Options = {}) {
  const writes: string[] = [];
  let stderr = '';
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      writes.push(chunk.toString());
      done();
    },
  });
  const errors = new Writable({
    write(chunk: Buffer, _encoding, done) {
      stderr += chunk.toString();
      done();
    },
  });
  const docker = engine();
  const store = memory(rows);
  const readTask = vi.fn((input: { readonly cookie: string; readonly signal: AbortSignal }) =>
    Promise.resolve(options.turns?.[input.cookie] ?? 'idle'),
  );
  const send = vi.fn(options.send ?? healthy);
  const status = await runBusy(options.env ?? ENV, output, errors, options.open ?? store.open, {
    send,
    docker: options.docker ?? docker.client,
    readTask,
    deadlineMs: options.deadlineMs ?? 5_000,
  });
  const stdout = writes.join('');
  return { status, stdout, stderr, writes, readTask, send, docker, store };
}

describe('busy health gate', () => {
  it.each([
    ['0.0.0.0', 'http://127.0.0.1:9090/healthz'],
    ['::', 'http://[::1]:9090/healthz'],
    ['2001:db8::1', 'http://[2001:db8::1]:9090/healthz'],
    ['192.0.2.7', 'http://192.0.2.7:9090/healthz'],
    ['platform.internal', 'http://platform.internal:9090/healthz'],
  ])('asks the platform listening on %s at %s', async (host, url) => {
    const result = await busy([], { env: { ...ENV, PLATFORM_HOST: host } });

    expect([result.status, result.stdout, result.stderr]).toEqual([0, '', '']);
    expect(result.send.mock.calls.map(([target]) => target)).toEqual([url]);
    expect(result.send.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ['a non-200 answer', () => Promise.resolve(new Response('{"status":"ok"}', { status: 503 }))],
    ['another body', () => Promise.resolve(new Response('{"status":"ok","x":1}', { status: 200 }))],
    ['a non-JSON body', () => Promise.resolve(new Response('ok', { status: 200 }))],
    ['a failed request', () => Promise.reject(new Error('ECONNREFUSED 127.0.0.1:9090'))],
  ])('cannot confirm on %s and reads nothing else', async (_case, send) => {
    const result = await busy([seed('a')], { send, turns: { 'cookie-a': 'busy' } });

    expect([result.status, result.stdout, result.stderr]).toEqual([
      1,
      '',
      '无法确认：平台没有运行\n',
    ]);
    expect(result.store.open).not.toHaveBeenCalled();
    expect(result.readTask).not.toHaveBeenCalled();
    expect(result.docker.calls).toEqual([]);
  });

  it('cannot confirm on invalid configuration without asking the platform', async () => {
    const result = await busy([seed('a')], { env: { PLATFORM_PUBLIC_URL: 'invalid-secret' } });

    expect([result.status, result.stdout, result.stderr]).toEqual([1, '', '无法确认\n']);
    expect(result.send).not.toHaveBeenCalled();
  });
});

describe('busy database', () => {
  it('opens an existing regular file only, creating nothing', () => {
    const absent = join(tmpdir(), `dsh-team-busy-${randomBytes(8).toString('hex')}`, 'platform.db');

    expect(() => openExisting(absent)).toThrow();
    expect(() => openExisting(tmpdir())).toThrow();
    expect(existsSync(absent)).toBe(false);
  });

  it.each([
    [
      'the database cannot be opened',
      () => {
        throw new Error('SQLITE_CANTOPEN /data/platform.db');
      },
    ],
    ['the database has no instances table', () => openDatabase(':memory:')],
  ])('cannot confirm when %s', async (_case, open) => {
    const result = await busy([], { open });

    expect([result.status, result.stdout, result.stderr]).toEqual([1, '', '无法确认\n']);
  });

  it('closes the database it opened', async () => {
    const result = await busy([seed('a')]);

    expect(result.status).toBe(0);
    expect(result.store.open).toHaveBeenCalledWith('data/platform.db');
    expect(result.store.database.open).toBe(false);
  });
});

describe('busy decision table', () => {
  const external = { mode: 'external', holder: null } as const;
  it.each([
    ['a starting instance', { status: 'starting' }, {}, ['状态未知'], 0, 0],
    ['no DSH cookie', { cookie: null }, {}, ['状态未知'], 0, 1],
    ['no container ID', { container: null }, {}, ['状态未知'], 0, 1],
    ['no image ID', { image: null }, {}, ['状态未知'], 0, 1],
    ['no recorded editor mode', { mode: null, holder: null }, {}, ['状态未知'], 1, 0],
    ['the external Document Server', external, {}, ['状态未知'], 1, 0],
    ['no Document Server configured', { mode: 'unconfigured', holder: null }, {}, [], 1, 0],
    ['no recorded holder', { holder: null }, {}, [], 1, 0],
    [
      'a malformed recorded holder',
      { holder: 'dsh-team-documentserver-net' },
      {},
      ['状态未知'],
      1,
      0,
    ],
    ['a non-IPv4 upstream host', { host: 'dsh.internal' }, {}, ['状态未知'], 1, 0],
    ['a running turn', {}, { turn: 'busy' }, ['回合运行中'], 1, 1],
    ['an unknown turn', {}, { turn: 'unknown' }, ['状态未知'], 1, 1],
    [
      'a running turn and an open editor',
      {},
      { turn: 'busy', open: true },
      ['回合运行中', '编辑器打开'],
      1,
      1,
    ],
    [
      'a running turn and an unknown editor',
      external,
      { turn: 'busy' },
      ['回合运行中', '状态未知'],
      1,
      0,
    ],
    [
      'an unknown turn and an open editor',
      { cookie: null },
      { open: true },
      ['编辑器打开', '状态未知'],
      0,
      1,
    ],
    [
      'an unknown turn and an unknown editor',
      { cookie: null, ...external },
      {},
      ['状态未知'],
      0,
      0,
    ],
  ] as const)('lists %s', async (_case, patch, state, reasons, tasks, execs) => {
    const a = seed('a', patch);
    const docker = engine({ [HOLDER]: { stdout: 'open' in state ? table(OPEN_A) : table() } });
    const turns = 'turn' in state ? { 'cookie-a': state.turn } : {};

    const result = await busy([a], { docker: docker.client, turns });

    expect(result.stdout).toBe(reasons.map((reason) => line(a, reason)).join(''));
    expect([result.status, result.stderr]).toEqual([reasons.length > 0 ? 1 : 0, '']);
    expect([result.readTask.mock.calls.length, docker.creates().length]).toEqual([tasks, execs]);
  });

  it("reads the turn at the row's own endpoint with its cookie and the platform's authority", async () => {
    const result = await busy([seed('a')]);

    expect(result.readTask.mock.calls).toEqual([
      [
        {
          host: '172.30.0.2',
          port: 3080,
          cookie: 'cookie-a',
          authority: 'platform.example.test',
          publicUrl: 'http://platform.example.test',
          signal: expect.any(AbortSignal) as unknown,
        },
      ],
    ]);
  });

  it('writes every line at once, ordered by email, with one unknown reason per instance', async () => {
    // Ids run against the emails, and b's account is disabled: neither id order nor account status filters.
    const [c, a] = [
      seed('c', { id: 'useraaaaaaaa' }),
      seed('a', { id: 'usercccccccc', cookie: null }),
    ];
    const b = seed('b', { account: 'disabled' });
    const turns = { 'cookie-b': 'busy', 'cookie-c': 'unknown' } as const;
    const docker = engine({ [HOLDER]: { stderr: 'denied' } });

    const result = await busy([c, a, b], { docker: docker.client, turns });

    expect(result.writes).toEqual([
      line(a, '状态未知') + line(b, '回合运行中') + line(b, '状态未知') + line(c, '状态未知'),
    ]);
    expect(result.status).toBe(1);
  });
});

describe('busy holder reads', () => {
  it('runs one pinned exec per distinct recorded holder, bounded by the shared deadline', async () => {
    const docker = engine({ [HOLDER]: {}, [OTHER_HOLDER]: {} });
    const rows = [seed('a'), seed('b'), seed('c', { holder: OTHER_HOLDER })];

    const result = await busy(rows, { docker: docker.client });

    expect(result.status).toBe(0);
    const exec = {
      AttachStdin: false,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      User: '65534:65534',
      Cmd: ['cat', '/proc/net/tcp'],
    };
    expect(docker.calls).toEqual(
      expect.arrayContaining([
        ['POST', `/containers/${HOLDER}/exec`, exec],
        ['POST', `/exec/${execOf(HOLDER)}/start`, { Detach: false, Tty: false }],
        ['POST', `/containers/${OTHER_HOLDER}/exec`, exec],
        ['POST', `/exec/${execOf(OTHER_HOLDER)}/start`, { Detach: false, Tty: false }],
      ]) as unknown,
    );
    expect(docker.calls).toHaveLength(4);
    const [first] = docker.signals;
    expect(first).toBeInstanceOf(AbortSignal);
    expect(docker.signals.every((signal) => signal === first)).toBe(true);
  });

  it("attributes one holder's connection to the row in whose own /28 the peer is", async () => {
    // 172.30.0.18, in the second row's 172.30.0.16/28 only.
    const docker = engine({ [HOLDER]: { stdout: table(tcp('12001EAC')) } });
    const [a, b] = [seed('a'), seed('b', { host: '172.30.0.18' })];

    const result = await busy([a, b], { docker: docker.client });

    expect([result.status, result.stdout]).toEqual([1, line(b, '编辑器打开')]);
    expect(docker.creates()).toHaveLength(1);
  });

  it.each([
    ['empty output', { stdout: '' }],
    ['no header', { stdout: `${OPEN_A}\n` }],
    ['a malformed row', { stdout: table(OPEN_A, '   1: garbage') }],
    ['a lowercase address', { stdout: table(tcp('05001eac')) }],
    ['any stderr byte', { stdout: table(), stderr: '!' }],
    ['over 1 MiB of rows', { stdout: table(...Array<string>(9_000).fill(tcp('05001EAD'))) }],
    ['an exec ID that is not 64 hex digits', { id: 'short' }],
    ['a failed exec create', { fails: true }],
  ])('counts %s as an unknown editor, never as no connection', async (_case, output) => {
    const a = seed('a');
    const docker = engine({ [HOLDER]: output });

    const result = await busy([a], { docker: docker.client });

    expect([result.status, result.stdout, result.stderr]).toEqual([1, line(a, '状态未知'), '']);
  });

  it.each(['exec create', 'exec start'])(
    'ends on its own at the deadline when the %s never answers',
    async (stage) => {
      const a = seed('a');
      const docker: DockerClient = {
        json: (_method, _path, _body, signal) =>
          stage === 'exec create' ? hung(signal) : Promise.resolve({ Id: execOf(HOLDER) }),
        async *logs(_path, signal) {
          yield* [];
          await hung(signal);
        },
      };

      const result = await busy([a], { docker, deadlineMs: 20 });

      expect([result.status, result.stdout]).toEqual([1, line(a, '状态未知')]);
    },
  );
});

describe('busy connection match', () => {
  it.each([
    ['172.30.0.5 read little-endian', true, tcp('05001EAC')],
    ['172.30.0.5 only when read big-endian', false, tcp('AC1E0005')],
    ['172.30.0.15, the last address of the /28', true, tcp('0F001EAC')],
    ['172.30.0.16, the next /28', false, tcp('10001EAC')],
    ['172.29.255.255, just below the /28', false, tcp('FFFF1DAC')],
    ['a TIME_WAIT connection', false, tcp('05001EAC', '06')],
    ['a connection to port 8000', false, tcp('05001EAC', '01', '04001EAC:1F40')],
  ])('counts %s as an open editor: %s', async (_case, open, row) => {
    const a = seed('a');
    const docker = engine({ [HOLDER]: { stdout: table(row) } });

    const result = await busy([a], { docker: docker.client });

    expect([result.status, result.stdout]).toEqual(open ? [1, line(a, '编辑器打开')] : [0, '']);
  });
});
