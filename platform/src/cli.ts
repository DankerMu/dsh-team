import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { ACCOUNT_DELETION_MESSAGES, adminTokenPath } from './admin/index.ts';
import {
  administerAccount,
  AdministratorConflictError,
  normalizeEmail,
  PasswordPolicyError,
} from './auth/index.ts';
import { healthHost, runBusy } from './busy.ts';
import { loadConfig } from './config.ts';
import { applyMigrations, openDatabase } from './db/index.ts';
import type { DatabaseHandle } from './db/index.ts';
import { isPlainObject } from './plain-object.ts';
import { probeRagflow, readRagflowSettings } from './ragflow-proxy/index.ts';
import { createTerminal, TerminalInputError } from './terminal.ts';
import type { TerminalInput, TerminalOutput, TerminalSession } from './terminal.ts';

const USAGE = 'Usage: admin create <email> | admin delete <email> | probe ragflow | busy';
/** Above the 10s resource removal bound plus the deletion's transactions. */
const DELETE_DEADLINE_MS = 30_000;
const TOKEN = /^[0-9a-f]{64}$/;
const ACCOUNT_NOT_FOUND = { statusCode: 404, error: 'Not Found', message: 'Account not found' };
const NOT_RUNNING = 'Platform service is not running; nothing was deleted';
const NOT_ACCEPTED = 'Platform service did not accept the request; nothing was deleted';
// The outcome is unknown: the deletion may have run, so nothing is claimed either way.
const UNKNOWN = 'Account deletion failed; check the account before retrying';

const SUCCESS_MESSAGES = {
  created: 'Administrator created',
  promoted: 'Account promoted to administrator',
  reset: 'Administrator password reset',
  'promoted-and-reset': 'Account promoted to administrator and password reset',
  unchanged: 'Account is already an administrator; no changes made',
} as const;

export interface SignalSource {
  on: (signal: 'SIGINT' | 'SIGTERM', listener: () => void) => unknown;
  removeListener: (signal: 'SIGINT' | 'SIGTERM', listener: () => void) => unknown;
}

class CommandInputError extends Error {}

function commandEmail(
  args: readonly string[],
  input: TerminalInput,
  output: TerminalOutput,
): string {
  if (args.length !== 3 || args[0] !== 'admin' || args[1] !== 'create') {
    throw new CommandInputError(USAGE);
  }
  const email = normalizeEmail(args[2] ?? '');
  if (email === null) {
    throw new CommandInputError('Invalid email');
  }
  if (input.isTTY !== true || output.isTTY !== true) {
    throw new CommandInputError(
      'Administrator creation requires an interactive terminal for input and output',
    );
  }
  return email;
}

function failureMessage(error: unknown, cancelled: boolean): string {
  if (cancelled) {
    return 'Administrator operation cancelled';
  }
  if (
    error instanceof CommandInputError ||
    error instanceof AdministratorConflictError ||
    error instanceof PasswordPolicyError ||
    error instanceof TerminalInputError
  ) {
    return error.message;
  }
  return 'Administrator command failed';
}

/**
 * Probes the saved RAGFlow read-only. It needs no terminal and registers no signal listener:
 * there is no terminal state to restore, and every request ends at its own deadline.
 */
async function runProbe(
  env: NodeJS.ProcessEnv,
  output: Writable,
  errorOutput: Writable,
  open: (filename: string) => DatabaseHandle,
): Promise<number> {
  let database: DatabaseHandle | undefined;
  let message = '';
  try {
    const config = loadConfig(env);
    database = open(join(config.dataDir, 'platform.db'));
    applyMigrations(database);
    const settings = readRagflowSettings(database);
    if (settings.baseURL === '' || settings.apiKey === '') {
      message = 'RAGFlow is not configured';
      return 1;
    }
    const passed = await probeRagflow(settings, (text) => {
      output.write(text);
    });
    return passed ? 0 : 1;
  } catch {
    // Configuration and storage errors can quote paths or values; only the fixed text is written.
    message = 'RAGFlow probe failed';
    return 1;
  } finally {
    database?.close();
    if (message !== '') {
      errorOutput.write(`${message}\n`);
    }
  }
}

/** The token the running service wrote, or the fixed sentence for why there is none. */
async function readToken(dataDir: string): Promise<{ token: string } | { message: string }> {
  try {
    const token = await readFile(adminTokenPath(dataDir), 'utf8');
    return TOKEN.test(token) ? { token } : { message: NOT_ACCEPTED };
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
    return { message: missing ? NOT_RUNNING : NOT_ACCEPTED };
  }
}

/** The fixed sentence for the service's answer; null only for a deletion receipt. */
function deletionOutcome(status: number, body: unknown): string | null {
  if (status === 200 && isPlainObject(body) && Object.keys(body).length === 1)
    return typeof body.id === 'string' ? null : UNKNOWN;
  if (status === 401) return NOT_ACCEPTED;
  if (status === 404 && isDeepStrictEqual(body, ACCOUNT_NOT_FOUND)) return 'Account not found';
  const reason = status === 409 && isPlainObject(body) ? body.reason : undefined;
  if (typeof reason === 'string' && Object.hasOwn(ACCOUNT_DELETION_MESSAGES, reason))
    // `hasOwn` just proved the key is one of the table's own reasons.
    return ACCOUNT_DELETION_MESSAGES[reason as keyof typeof ACCOUNT_DELETION_MESSAGES];
  return UNKNOWN;
}

function refused(error: unknown): boolean {
  const cause: unknown = error instanceof Error ? error.cause : undefined;
  return isPlainObject(cause) && cause.code === 'ECONNREFUSED';
}

/**
 * `admin delete <email>`: asks the running platform service to delete through its local entry.
 * It never opens the database, reads stdin or needs a terminal; without a running service
 * nothing is deleted. Success is one stdout line; every other outcome one fixed stderr line.
 */
async function runDelete(
  rawEmail: string,
  env: NodeJS.ProcessEnv,
  output: Writable,
  errorOutput: Writable,
  send: typeof fetch,
): Promise<number> {
  const email = normalizeEmail(rawEmail);
  let message = 'Invalid email';
  try {
    if (email === null) return 1;
    message = UNKNOWN;
    const config = loadConfig(env);
    const read = await readToken(config.dataDir);
    if ('message' in read) {
      message = read.message;
      return 1;
    }
    const url = `http://${healthHost(config.host)}:${String(config.port)}/_platform/local/account-delete`;
    let response: Response;
    try {
      response = await send(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${read.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
        redirect: 'manual',
        signal: AbortSignal.timeout(DELETE_DEADLINE_MS),
      });
    } catch (error) {
      // Refused: no connection was made, so no request reached the service.
      if (refused(error)) message = NOT_RUNNING;
      return 1;
    }
    const text = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON: never the service's answer, and its text is never printed.
      body = undefined;
    }
    const outcome = deletionOutcome(response.status, body);
    if (outcome !== null) {
      message = outcome;
      return 1;
    }
    message = '';
    output.write('Account deleted\n');
    return 0;
  } catch {
    // Configuration errors and a body cut off or timed out mid-read: the outcome is unknown.
    return 1;
  } finally {
    if (message !== '') errorOutput.write(`${message}\n`);
  }
}

/** Help and the commands that need no terminal; undefined for everything else. */
function standaloneCommand(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  output: Writable,
  errorOutput: Writable,
  open: (filename: string) => DatabaseHandle,
  send: typeof fetch,
): Promise<number> | undefined {
  if (args.length === 1 && args[0] === '--help') {
    output.write(`${USAGE}\n`);
    return Promise.resolve(0);
  }
  if (args.length === 2 && args[0] === 'probe' && args[1] === 'ragflow') {
    return runProbe(env, output, errorOutput, open);
  }
  if (args.length === 1 && args[0] === 'busy') {
    // Not `open`: busy only reads an existing database and never creates or migrates one.
    return runBusy(env, output, errorOutput);
  }
  if (args.length === 3 && args[0] === 'admin' && args[1] === 'delete') {
    return runDelete(args[2] ?? '', env, output, errorOutput, send);
  }
  return undefined;
}

/** Runs the deployment command without starting HTTP or issuing a session cookie. */
export async function runCli(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  input: TerminalInput = process.stdin,
  output: TerminalOutput = process.stdout,
  errorOutput: Writable = process.stderr,
  signals: SignalSource = process,
  open: (filename: string) => DatabaseHandle = openDatabase,
  send: typeof fetch = fetch,
): Promise<number> {
  const standalone = standaloneCommand(args, env, output, errorOutput, open, send);
  if (standalone !== undefined) return standalone;
  let database: DatabaseHandle | undefined;
  let terminal: TerminalSession | undefined;
  const cancellation = new AbortController();
  const cancel = (): void => {
    cancellation.abort();
  };
  let message = '';
  let status = 1;
  try {
    const email = commandEmail(args, input, output);
    const config = loadConfig(env);
    signals.on('SIGINT', cancel);
    signals.on('SIGTERM', cancel);
    terminal = createTerminal(input, output, cancellation);
    cancellation.signal.throwIfAborted();
    database = open(join(config.dataDir, 'platform.db'));
    applyMigrations(database);
    const result = await administerAccount(
      database,
      email,
      terminal.readPassword,
      cancellation.signal,
    );
    output.write(`${SUCCESS_MESSAGES[result]}\n`);
    status = 0;
    return status;
  } catch (error) {
    message = failureMessage(error, cancellation.signal.aborted);
    return status;
  } finally {
    try {
      terminal?.close();
    } finally {
      signals.removeListener('SIGINT', cancel);
      signals.removeListener('SIGTERM', cancel);
      database?.close();
      if (message !== '') {
        errorOutput.write(`${message}\n`);
      }
    }
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await runCli(process.argv.slice(2), process.env);
  } catch {
    // Cleanup/output failures must not expose stacks containing terminal input or arguments.
    process.exitCode = 1;
    process.stderr.write('Administrator command failed\n');
  }
}
