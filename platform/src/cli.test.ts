import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from './cli.ts';
import { applyMigrations, openDatabase, writeSettings } from './db/index.ts';
import type { DatabaseHandle } from './db/index.ts';

async function invoke(
  args: readonly string[],
  inputTTY = false,
  outputTTY = false,
  env: NodeJS.ProcessEnv = {},
  open?: (filename: string) => DatabaseHandle,
  send?: typeof fetch,
) {
  const input = Object.assign(new PassThrough(), { isTTY: inputTTY });
  const output = Object.assign(new PassThrough(), { isTTY: outputTTY });
  const errors = new PassThrough();
  const signals = new EventEmitter();
  let stdout = '';
  let stderr = '';
  output.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  errors.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  try {
    // Missing required config also proves rejection occurs before configuration/database access.
    const status = await runCli(args, env, input, output, errors, signals, open, send);
    return { status, stdout, stderr, signals };
  } finally {
    input.destroy();
    output.destroy();
    errors.destroy();
  }
}

describe('administrator command validation', () => {
  it('serves standalone help before configuration or interactive lifecycle setup', async () => {
    const result = await invoke(['--help']);

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      'Usage: admin create <email> | admin delete <email> | probe ragflow | busy\n',
    );
    expect(result.stderr).toBe('');
    expect(result.signals.eventNames()).toEqual([]);
  });

  it.each(
    [
      [],
      ['admin'],
      ['admin', 'create'],
      ['employee', 'create', 'user@example.com'],
      ['admin', 'delete'],
      ['admin', 'delete', 'a@b.c', 'x'],
      ['admin', 'create', 'user@example.com', 'secret-password-sentinel'],
      ['admin', 'create', 'user@example.com', '--password=secret-password-sentinel'],
      ['--help', 'secret-password-sentinel'],
      ['--help', '--password=secret-password-sentinel'],
      ['admin', '--help'],
    ].map((args) => ({ args })),
  )('rejects unsupported arguments without disclosing supplied values: %j', async ({ args }) => {
    const result = await invoke(args);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/usage/i);
    expect(result.stderr).not.toContain('user@example.com');
    expect(result.stderr).not.toContain('secret-password-sentinel');
    expect(result.signals.eventNames()).toEqual([]);
  });

  it.each(['', 'invalid-email-sentinel', 'a@@b', 'a @b', `${'a'.repeat(253)}@b`])(
    'rejects invalid email without echo before terminal/configuration access: %j',
    async (email) => {
      const result = await invoke(['admin', 'create', email]);

      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/invalid email/i);
      expect(result.stderr).not.toContain('sentinel');
    },
  );

  it.each([
    [false, false],
    [false, true],
    [true, false],
  ])(
    'requires interactive input=%s and output=%s before configuration access',
    async (inputTTY, outputTTY) => {
      const result = await invoke(['admin', 'create', 'user@example.com'], inputTTY, outputTTY);

      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/interactive terminal/i);
      expect(result.stderr).not.toContain('user@example.com');
      expect(result.signals.eventNames()).toEqual([]);
    },
  );

  it('fails safely when required platform configuration is missing', async () => {
    const result = await invoke(['admin', 'create', 'user@example.com'], true, true);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/administrator command failed/i);
    expect(result.stderr).not.toContain('Error:');
    expect(result.stderr).not.toContain('user@example.com');
    expect(result.signals.eventNames()).toEqual([]);
  });
});

const ENV = { PLATFORM_PUBLIC_URL: 'http://platform.example.test', PLATFORM_DATA_DIR: '/absent' };
/** A migrated in-memory database holding `patch`, handed to the CLI in place of its file. */
function memory(patch: Record<string, string> = {}) {
  const database = openDatabase(':memory:');
  applyMigrations(database);
  writeSettings(database, patch);
  return { database, open: vi.fn(() => database) };
}

describe('RAGFlow probe command', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([[['probe']], [['probe', 'ragflow', 'x']], [['probe', 'other']]])(
    'rejects %j as a usage error without opening data',
    async (args) => {
      const { open } = memory();

      const result = await invoke(args, false, false, ENV, open);

      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(
        'Usage: admin create <email> | admin delete <email> | probe ragflow | busy\n',
      );
      expect(open).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['nothing', {}],
    ['only the address', { ragflowBaseUrl: 'https://kb.invalid' }],
  ])('reports %s saved as not configured and closes the database', async (_label, patch) => {
    const { database, open } = memory(patch);

    const result = await invoke(['probe', 'ragflow'], false, false, ENV, open);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('RAGFlow is not configured\n');
    expect(open).toHaveBeenCalledWith('/absent/platform.db');
    expect(database.open).toBe(false);
    expect(result.signals.eventNames()).toEqual([]);
  });

  it('fails with a fixed message when the platform configuration is missing', async () => {
    const result = await invoke(['probe', 'ragflow']);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('RAGFlow probe failed\n');
  });

  it('exits 1 through the probe when the saved key cannot form a request header', async () => {
    const halves = [randomBytes(8).toString('hex'), randomBytes(8).toString('hex')];
    const fetch = vi.spyOn(globalThis, 'fetch');
    const { open } = memory({
      ragflowBaseUrl: 'https://kb.invalid',
      ragflowApiKey: `owned-ragflow-key-${halves.join('\n')}`,
    });

    const result = await invoke(['probe', 'ragflow'], false, false, ENV, open);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('datasets: not-configured\nprobe: fail\n');
    expect(result.stderr).toBe('');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('busy command dispatch', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([[['busy', 'x']], [['busy', '--help']], [['admin', 'busy']]])(
    'rejects %j as a usage error without opening data',
    async (args) => {
      const { open } = memory();

      const result = await invoke(args, false, false, ENV, open);

      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(
        'Usage: admin create <email> | admin delete <email> | probe ragflow | busy\n',
      );
      expect(open).not.toHaveBeenCalled();
    },
  );

  it('cannot confirm without platform configuration', async () => {
    const result = await invoke(['busy']);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('无法确认\n');
    expect(result.signals.eventNames()).toEqual([]);
  });

  it("opens only an existing database file, never the command's creating open", async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{"status":"ok"}', { status: 200 }));
    const { open } = memory();

    const result = await invoke(['busy'], false, false, ENV, open);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('无法确认\n');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['http://127.0.0.1:8080/healthz']);
    expect(open).not.toHaveBeenCalled();
  });
});

// The deletion command's texts and the eleven reason sentences, written from the task fixture.
const DELETED = 'Account deleted\n';
const NOT_RUNNING = 'Platform service is not running; nothing was deleted\n';
const NOT_ACCEPTED = 'Platform service did not accept the request; nothing was deleted\n';
const UNKNOWN = 'Account deletion failed; check the account before retrying\n';
const REASONS = {
  self: 'Cannot delete your own account',
  'last-administrator': 'Cannot delete the last administrator account',
  'not-disabled': 'Account must be disabled before deletion',
  'instance-active': 'Instance must be stopped before deletion',
  'creation-attempt': 'Instance creation is unsettled',
  'email-unredactable': 'Account email cannot be redacted',
  'lifecycle-unsettled': 'Instance lifecycle operation in progress',
  'owner-mismatch': 'Employee resources have unexpected ownership',
  'container-present': 'Employee container still exists',
  'network-endpoints': 'Employee network still has endpoints',
  'operation-in-progress': 'Account operation in progress',
};
const EMAIL = 'zhang.san@example.com';
const SENTINEL = `response-text-sentinel-${randomBytes(4).toString('hex')}`;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refusal = (reason: string) =>
  json(409, { statusCode: 409, error: 'Conflict', message: SENTINEL, reason });

describe('account deletion command', () => {
  const roots: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  /** A data directory holding `token` (none when null) as the running service would write it. */
  async function dataDir(token: string | null = randomBytes(32).toString('hex')) {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-team-cli-delete-'));
    roots.push(directory);
    if (token !== null) await writeFile(join(directory, 'admin.token'), token, { mode: 0o600 });
    return { directory, token: token ?? '' };
  }

  async function remove(
    answer: () => Promise<Response>,
    args: readonly string[] = ['admin', 'delete', ` ${EMAIL.toUpperCase()} `],
    data?: { directory: string; token: string },
    host?: string,
  ) {
    const { directory, token } = data ?? (await dataDir());
    const send = vi.fn<typeof fetch>(answer);
    const { open } = memory();
    const env = {
      ...ENV,
      PLATFORM_DATA_DIR: directory,
      ...(host === undefined ? {} : { PLATFORM_HOST: host }),
    };
    const result = await invoke(args, false, false, env, open, send);
    const output = `${result.stdout}${result.stderr}`;
    expect(output).not.toContain(EMAIL);
    expect(output.toLowerCase()).not.toContain('zhang');
    expect(output).not.toContain(SENTINEL);
    if (token !== '') expect(output).not.toContain(token);
    expect(result.signals.eventNames()).toEqual([]);
    expect(open).not.toHaveBeenCalled();
    return { ...result, send, token };
  }

  it('sends one bounded POST with the token and the normalized email to the local entry', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');

    const result = await remove(() => Promise.resolve(json(200, { id: 'target000001' })));

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(DELETED);
    expect(result.stderr).toBe('');
    expect(result.send).toHaveBeenCalledTimes(1);
    const [url, init] = result.send.mock.calls[0] ?? [];
    expect(url).toBe('http://127.0.0.1:8080/_platform/local/account-delete');
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'manual',
      headers: { authorization: `Bearer ${result.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ email: EMAIL }),
    });
    // Above the 10s resource removal bound plus the transactions, as the fixture sets it.
    expect(timeout.mock.calls).toEqual([[30_000]]);
    expect(init?.signal).toBe(timeout.mock.results[0]?.value);
    expect(init?.signal?.aborted).toBe(false);
  });

  it.each([
    ['::', 'http://[::1]:8080/_platform/local/account-delete'],
    ['fd00::5', 'http://[fd00::5]:8080/_platform/local/account-delete'],
    ['10.0.0.5', 'http://10.0.0.5:8080/_platform/local/account-delete'],
  ])('addresses the service listening on %s as busy does', async (host, url) => {
    const result = await remove(
      () => Promise.resolve(json(200, { id: 'target000001' })),
      undefined,
      undefined,
      host,
    );

    expect(result.send.mock.calls[0]?.[0]).toBe(url);
  });

  it.each([
    [['admin', 'delete']],
    [['admin', 'delete', EMAIL, 'x']],
    [['admin', 'delete', EMAIL, '--yes']],
    [['admin', 'delete', '', '']],
  ])('rejects %j as a usage error before reading the token or sending', async (args) => {
    const result = await remove(() => Promise.reject(new Error('unexpected')), args);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(
      'Usage: admin create <email> | admin delete <email> | probe ragflow | busy\n',
    );
    expect(result.send).not.toHaveBeenCalled();
  });

  it.each(['', 'zhang', 'a@@b', `${'a'.repeat(253)}@b`])(
    'rejects invalid email %j before configuration, the token or a request',
    async (email) => {
      const send = vi.fn<typeof fetch>();

      const result = await invoke(['admin', 'delete', email], false, false, {}, undefined, send);

      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('Invalid email\n');
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('fails without a request when the platform configuration is missing', async () => {
    const send = vi.fn<typeof fetch>();

    const result = await invoke(['admin', 'delete', EMAIL], false, false, {}, undefined, send);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(UNKNOWN);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['no token file', null, NOT_RUNNING],
    ['a short token', 'abc', NOT_ACCEPTED],
    ['a token with a newline', `${'a'.repeat(64)}\n`, NOT_ACCEPTED],
    ['an uppercase token', 'A'.repeat(64), NOT_ACCEPTED],
    ['an empty token file', '', NOT_ACCEPTED],
  ])('reports %s without a request', async (_label, token, text) => {
    const data = await dataDir(token);

    const result = await remove(() => Promise.reject(new Error('unexpected')), undefined, data);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(text);
    expect(result.send).not.toHaveBeenCalled();
  });

  it('reports an unreadable token file as not accepted without a request', async () => {
    const data = await dataDir(null);
    await mkdir(join(data.directory, 'admin.token'));

    const result = await remove(() => Promise.reject(new Error('unexpected')), undefined, data);

    expect(result.stderr).toBe(NOT_ACCEPTED);
    expect(result.status).toBe(1);
    expect(result.send).not.toHaveBeenCalled();
  });

  const refused = new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
  const reset = new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
  const broken = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":'));
          controller.error(new Error('connection lost'));
        },
      }),
      { status: 200 },
    );
  it.each<[string, () => Promise<Response>, string]>([
    ['a refused connection', () => Promise.reject(refused), NOT_RUNNING],
    ['a 401', () => Promise.resolve(json(401, { message: SENTINEL })), NOT_ACCEPTED],
    [
      'the account 404',
      () =>
        Promise.resolve(
          json(404, { statusCode: 404, error: 'Not Found', message: 'Account not found' }),
        ),
      'Account not found\n',
    ],
    [
      'the unknown-path 404',
      () =>
        Promise.resolve(json(404, { statusCode: 404, error: 'Not Found', message: 'Not Found' })),
      UNKNOWN,
    ],
    [
      'a 404 with a different body',
      () => Promise.resolve(json(404, { message: SENTINEL })),
      UNKNOWN,
    ],
    ['an unknown reason', () => Promise.resolve(refusal(SENTINEL)), UNKNOWN],
    ['a prototype reason', () => Promise.resolve(refusal('toString')), UNKNOWN],
    ['a __proto__ reason', () => Promise.resolve(refusal('__proto__')), UNKNOWN],
    ['a constructor reason', () => Promise.resolve(refusal('constructor')), UNKNOWN],
    ['a 409 without a reason', () => Promise.resolve(json(409, { message: SENTINEL })), UNKNOWN],
    ['a non-JSON 409', () => Promise.resolve(new Response(SENTINEL, { status: 409 })), UNKNOWN],
    ['a 400', () => Promise.resolve(json(400, { message: SENTINEL })), UNKNOWN],
    ['a 500', () => Promise.resolve(json(500, { message: SENTINEL })), UNKNOWN],
    ['a 503', () => Promise.resolve(json(503, { message: SENTINEL })), UNKNOWN],
    ['a redirect', () => Promise.resolve(new Response(null, { status: 302 })), UNKNOWN],
    ['a 200 without an id', () => Promise.resolve(json(200, { ok: SENTINEL })), UNKNOWN],
    ['a 200 with a numeric id', () => Promise.resolve(json(200, { id: 1 })), UNKNOWN],
    ['a 200 with extra keys', () => Promise.resolve(json(200, { id: 'x', more: 1 })), UNKNOWN],
    ['a non-JSON 200', () => Promise.resolve(new Response(SENTINEL, { status: 200 })), UNKNOWN],
    ['a broken body', () => Promise.resolve(broken()), UNKNOWN],
    [
      'a timeout',
      () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError')),
      UNKNOWN,
    ],
    ['a reset connection', () => Promise.reject(reset), UNKNOWN],
  ])('reports %s with its fixed text and exit 1', async (_label, answer, text) => {
    const result = await remove(answer);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(text);
  });

  it.each(Object.entries(REASONS))(
    'reports the %s refusal with its fixed sentence, never the response text',
    async (reason, sentence) => {
      const result = await remove(() => Promise.resolve(refusal(reason)));

      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(`${sentence}\n`);
    },
  );
});
