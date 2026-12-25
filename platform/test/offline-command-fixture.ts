import { spawn } from 'node:child_process';
import { groupIsAbsent, groupSettlesAfterClose } from '../../scripts/trusted-docker-record.mjs';
import type { DockerCommandResult } from './docker-command.ts';

export type OfflineCommand = (
  file: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly timeout: number },
) => Promise<DockerCommandResult>;

const OUTPUT_BYTES = 16 * 1024 * 1024;
// After terminating the group, bound waiting for close independently from the 2 s group probe.
const CLOSE_MS = 2_000;

export class UnsettledOfflineCommand extends Error {
  constructor() {
    super('offline command group unsettled; retaining lock, journal and deployment');
  }
}

/** A rejected process boundary cannot certify group exit. Keep the rejected observation:
 * retirement and every subsequent mutation must fail closed even if the caller catches it. */
export function serializedCommands(execute: OfflineCommand) {
  let active: Promise<DockerCommandResult> | undefined;
  let closed = false;
  const run: OfflineCommand = async (...args) => {
    if (closed) throw new Error('offline commands closed');
    if (active) throw new UnsettledOfflineCommand();
    active = Promise.resolve()
      .then(() => execute(...args))
      .catch(() => {
        throw new UnsettledOfflineCommand();
      });
    const result = await active;
    active = undefined;
    return result;
  };
  return {
    run,
    settled: async (close = false) => {
      if (closed) throw new Error('offline commands closed');
      closed = close;
      await active;
    },
  };
}

/** The package scripts nest shells and Docker CLI processes. A leader exit alone cannot
 * authorize cleanup: terminate a remaining group even when it closed both output pipes. */
export function offlineCommand(environment: Readonly<Record<string, string>>): OfflineCommand {
  return async (file, args, { cwd, timeout }) => {
    const child = spawn(file, args, {
      cwd,
      env: environment,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = Promise.withResolvers<boolean>();
    let failure: Error | undefined;
    let closing: NodeJS.Timeout | undefined;
    const stop = (reason: string) => {
      if (failure) return;
      failure = new Error(`offline process ${reason}`);
      closing = setTimeout(() => {
        closed.resolve(false);
      }, CLOSE_MS);
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Only the separate close and group absence observations can authorize cleanup.
      }
    };
    const capture = (stream: typeof child.stdout) => {
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (chunk: Buffer) => {
        if (failure) return;
        size += chunk.length;
        if (size > OUTPUT_BYTES) stop('output limit');
        else chunks.push(chunk);
      });
      stream.once('error', () => {
        stop('output failed');
      });
      return () => Buffer.concat(chunks).toString('utf8');
    };
    const stdout = capture(child.stdout);
    const stderr = capture(child.stderr);
    const timer = setTimeout(() => {
      stop('timeout');
    }, timeout);
    child.once('error', () => {
      stop('launch failed');
    });
    child.once('exit', () => {
      if (failure) return;
      try {
        if (!groupIsAbsent(child.pid)) stop('left a live descendant');
      } catch {
        // A dying Darwin zombie may deny a probe. The bounded settlement check decides.
      }
    });
    child.once('close', () => {
      closed.resolve(true);
    });
    const observed = await closed.promise;
    clearTimeout(timer);
    clearTimeout(closing);
    if (!observed) {
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      throw new UnsettledOfflineCommand();
    }
    if (!(await groupSettlesAfterClose(child.pid))) throw new UnsettledOfflineCommand();
    if (failure) return { status: null, stdout: '', stderr: '', error: failure };
    return { status: child.exitCode, signal: child.signalCode, stdout: stdout(), stderr: stderr() };
  };
}
