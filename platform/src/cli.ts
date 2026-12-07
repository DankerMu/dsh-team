import { join } from 'node:path';
import type { Writable } from 'node:stream';
import {
  administerAccount,
  AdministratorConflictError,
  normalizeEmail,
  PasswordPolicyError,
} from './auth/index.ts';
import { runBusy } from './busy.ts';
import { loadConfig } from './config.ts';
import { applyMigrations, openDatabase } from './db/index.ts';
import type { DatabaseHandle } from './db/index.ts';
import { probeRagflow, readRagflowSettings } from './ragflow-proxy/index.ts';
import { createTerminal, TerminalInputError } from './terminal.ts';
import type { TerminalInput, TerminalOutput, TerminalSession } from './terminal.ts';

const USAGE = 'Usage: admin create <email> | probe ragflow | busy';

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

/** Help and the commands that need no terminal; undefined for everything else. */
function standaloneCommand(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  output: Writable,
  errorOutput: Writable,
  open: (filename: string) => DatabaseHandle,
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
): Promise<number> {
  const standalone = standaloneCommand(args, env, output, errorOutput, open);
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
