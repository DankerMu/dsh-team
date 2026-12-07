import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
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
    const status = await runCli(args, env, input, output, errors, signals, open);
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
    expect(result.stdout).toBe('Usage: admin create <email> | probe ragflow | busy\n');
    expect(result.stderr).toBe('');
    expect(result.signals.eventNames()).toEqual([]);
  });

  it.each(
    [
      [],
      ['admin'],
      ['admin', 'create'],
      ['employee', 'create', 'user@example.com'],
      ['admin', 'delete', 'user@example.com'],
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
      expect(result.stderr).toBe('Usage: admin create <email> | probe ragflow | busy\n');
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
      expect(result.stderr).toBe('Usage: admin create <email> | probe ragflow | busy\n');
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
