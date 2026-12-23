import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { awaitFile } from './browser-runtime-fixture.ts';
import { vitestSpawnInterception, vitestStandIn } from './vitest-stand-in-fixture.ts';

const wrapper = fileURLToPath(new URL('../../scripts/verify-browser-runtime.mjs', import.meta.url));
const vitest = fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url));
// Every case cold-starts two Node processes, the wrapper and the stand-in, so each gets this budget
// (the launch cases inherited vitest's 5000 ms before); SETTLE_MS is left for its `withCleanup`.
const CASE_MS = 20_000;
const SETTLE_MS = 3000;

interface WrapperRun {
  readonly root: string;
  readonly pid: number | undefined;
  readonly kill: (signal: NodeJS.Signals) => boolean;
  /** Written synchronously in the wrapper's `exit` event, for failure attribution. */
  readonly state: { exit?: Pick<WrapperExit, 'code' | 'signal'> };
  /** Settles on the wrapper's `exit`; `standInExited` is read synchronously inside that event. */
  readonly exited: Promise<WrapperExit>;
}

interface WrapperExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly standInExited: boolean;
  readonly output: string;
}

async function startWrapper(
  args: string[],
  hold: boolean,
  release?: string,
  extra: Record<string, string> = {},
): Promise<WrapperRun> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-team-verify-browser-runtime-'));
  const standIn = join(root, 'vitest-stand-in.cjs');
  await writeFile(
    standIn,
    vitestStandIn(root, hold, release === undefined ? undefined : join(root, release)),
    { mode: 0o600 },
  );
  const preload = join(root, 'preload.mjs');
  await writeFile(
    preload,
    `import { syncBuiltinESMExports } from 'node:module';
${vitestSpawnInterception(standIn, join(root, 'spawns.jsonl'))}
syncBuiltinESMExports();
`,
    { mode: 0o600 },
  );
  // `--help`/`-h` skips provisioning: no Docker call, no receipt directory, cleanup returns early.
  const child = spawn(process.execPath, ['--import', preload, wrapper, ...args], {
    cwd: root,
    env: { HOME: root, TMPDIR: root, PATH: '', DMXAPI_KEY: 'fake-dmxapi-key-for-tests', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const state: WrapperRun['state'] = {};
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const exited = new Promise<WrapperExit>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      state.exit = { code, signal };
      resolve({ code, signal, standInExited: existsSync(join(root, 'exit.json')), output });
    });
  });
  return { root, pid: child.pid, kill: (signal) => child.kill(signal), state, exited };
}

async function spawns(root: string): Promise<unknown[]> {
  const text = await readFile(join(root, 'spawns.jsonl'), 'utf8').catch(() => '');
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
}

async function standInPid(root: string): Promise<number | undefined> {
  const started = await readFile(join(root, 'started.json'), 'utf8').catch(() => '{}');
  const { pid } = JSON.parse(started) as { pid?: unknown };
  return typeof pid === 'number' ? pid : undefined;
}

/** Names the wrapper's exit, the stand-in markers and the stand-in's liveness behind `failure`. */
async function attribution(run: WrapperRun, failure: string): Promise<Error> {
  const { exit } = run.state;
  const wrapper = exit
    ? `wrapper exited code=${String(exit.code)} signal=${String(exit.signal)}`
    : 'wrapper not exited';
  const markers = ['started.json', 'signal.json', 'exit.json'].map(
    (name) => `${name} ${existsSync(join(run.root, name)) ? 'present' : 'absent'}`,
  );
  const pid = await standInPid(run.root);
  let standIn = 'stand-in pid unpublished';
  if (pid !== undefined) {
    standIn = `stand-in ${String(pid)} alive`;
    try {
      process.kill(pid, 0);
    } catch (error) {
      // Only ESRCH is absence, as in killStandIn.
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH')
        standIn = `stand-in ${String(pid)} absent`;
    }
  }
  return new Error(`${failure}; ${[wrapper, ...markers, standIn].join('; ')}`);
}

async function marker(
  run: WrapperRun,
  name: string,
  deadline: number,
): Promise<Record<string, unknown>> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw await attribution(run, `${name} not observed by the case deadline`);
  const cancel = new AbortController();
  const timeout = AbortSignal.timeout(remaining);
  try {
    await Promise.race([
      awaitFile(join(run.root, name), AbortSignal.any([cancel.signal, timeout])).catch(
        async (error: unknown) => {
          if (!timeout.aborted) throw error;
          throw await attribution(run, `${name} not observed by the case deadline`);
        },
      ),
      run.exited.then(({ code, signal, output }) => {
        if (existsSync(join(run.root, name))) return;
        throw new Error(
          `Wrapper exited before ${name}: code=${String(code)}; signal=${String(signal)}; output=${output}`,
        );
      }),
    ]);
    return JSON.parse(await readFile(join(run.root, name), 'utf8')) as Record<string, unknown>;
  } finally {
    cancel.abort();
  }
}

async function settled(run: WrapperRun, deadline: number): Promise<WrapperExit> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw await attribution(run, 'Wrapper did not exit by the case deadline');
  const cancel = new AbortController();
  try {
    return await Promise.race([
      run.exited,
      delay(remaining, undefined, { signal: cancel.signal }).then(async () => {
        throw await attribution(run, 'Wrapper did not exit by the case deadline');
      }),
    ]);
  } finally {
    cancel.abort();
  }
}

// A regression must not leave the held stand-in owning this test's pipes.
async function killStandIn(root: string): Promise<void> {
  const pid = await standInPid(root);
  if (pid === undefined) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ESRCH') throw error;
  }
}

type Remove = (path: string, options: { recursive: true; force: true }) => Promise<void>;

/**
 * Runs `body`, then stops the held stand-in and removes the case tree under `root`, each step
 * attempted even when the other fails. A cleanup failure joins the case failure as its residual.
 */
async function withCleanup(
  root: string,
  body: () => Promise<void>,
  kill: (root: string) => Promise<void> = killStandIn,
  remove: Remove = rm,
): Promise<void> {
  let failure: { error: unknown } | undefined;
  try {
    await body();
  } catch (error) {
    failure = { error };
  }
  const parts: string[] = [];
  try {
    await kill(root);
  } catch (error) {
    parts.push(`kill: ${String(error)}`);
  }
  try {
    await remove(root, { recursive: true, force: true });
  } catch (error) {
    parts.push(`rm: ${String(error)}`);
  }
  const residual = parts.length > 0 ? parts.join('; ') : undefined;
  if (failure === undefined) {
    if (residual !== undefined) throw new Error(residual);
    return;
  }
  if (residual !== undefined && failure.error instanceof Error)
    failure.error.message += `; cleanup: ${residual}`;
  throw failure.error;
}

it.each([
  ['docker', '--help'],
  ['model', '--help'],
  ['docker', '-h'],
])(
  'launches %s %s as vitest directly under this Node',
  async (lane, flag) => {
    const deadline = Date.now() + CASE_MS - SETTLE_MS;
    const run = await startWrapper([lane, flag], false);
    await withCleanup(run.root, async () => {
      const { code } = await settled(run, deadline);
      expect(await spawns(run.root)).toEqual([
        { file: process.execPath, args: [vitest, 'run', '--project', lane, flag] },
      ]);
      expect(code).toBe(0);
    });
  },
  CASE_MS,
);

it.each([
  [['model', 'office-writer', '--help'], {}, ['--help'], 'office-writer'],
  [['model', '--help'], { DSH_TEAM_MODEL_AGENTS: 'office-writer' }, ['--help'], null],
  [['docker', 'platform/test/user-image.docker.test.ts', '--help'], {}, null, null],
  [
    ['offline', '--reporter=default', '--reporter=json', '--outputFile.json=../r.json', '--help'],
    {},
    null,
    null,
  ],
] as const)(
  'hands vitest the Agent selection of %j only through the environment',
  async (args, extra, options, selection) => {
    const deadline = Date.now() + CASE_MS - SETTLE_MS;
    const run = await startWrapper([...args], false, undefined, extra);
    await withCleanup(run.root, async () => {
      const { code } = await settled(run, deadline);
      // A docker or offline command forwards every argument verbatim; a model command only options.
      const lane = args[0];
      const forwarded = options ?? args.slice(1);
      expect(await spawns(run.root)).toEqual([
        { file: process.execPath, args: [vitest, 'run', '--project', lane, ...forwarded] },
      ]);
      const started = JSON.parse(await readFile(join(run.root, 'started.json'), 'utf8')) as object;
      expect(started).toMatchObject({ selection });
      expect(code).toBe(0);
    });
  },
  CASE_MS,
);

it(
  'names every command, offline included, in its usage for an unknown one',
  async () => {
    const deadline = Date.now() + CASE_MS - SETTLE_MS;
    const run = await startWrapper(['bogus'], false);
    await withCleanup(run.root, async () => {
      const { code, output } = await settled(run, deadline);
      expect(output).toBe(
        'usage: verify-browser-runtime.mjs docker|model|offline|dsh-api|first-run\n',
      );
      expect(await spawns(run.root)).toEqual([]);
      expect(code).toBe(1);
    });
  },
  CASE_MS,
);

it.each([
  ['SIGTERM', 143],
  ['SIGINT', 130],
] as const)(
  'forwards %s to vitest and settles only after vitest has exited',
  async (signal, expected) => {
    const deadline = Date.now() + CASE_MS - SETTLE_MS;
    const run = await startWrapper(['docker', '--help'], true);
    await withCleanup(run.root, async () => {
      const started = await marker(run, 'started.json', deadline);
      expect(started.args).toEqual(['run', '--project', 'docker', '--help']);
      expect(run.kill(signal)).toBe(true);
      const { code, standInExited } = await settled(run, deadline);
      expect(JSON.parse(await readFile(join(run.root, 'signal.json'), 'utf8'))).toMatchObject({
        signal,
      });
      expect({ code, standInExited }).toEqual({ code: expected, standInExited: true });
    });
  },
  CASE_MS,
);

it(
  'keeps one idempotent handler for a second SIGTERM while vitest is still settling',
  async () => {
    const deadline = Date.now() + CASE_MS - SETTLE_MS;
    const run = await startWrapper(['docker', '--help'], true, 'release');
    await withCleanup(run.root, async () => {
      await marker(run, 'started.json', deadline);
      expect(run.kill('SIGTERM')).toBe(true);
      expect(await marker(run, 'signal.json', deadline)).toMatchObject({ signal: 'SIGTERM' });
      expect(run.kill('SIGTERM')).toBe(true);
      // Only a live wrapper handler can forward the second signal to the held stand-in.
      const second = await Promise.race([
        run.exited.then(({ code, signal }) => ({ code, signal })),
        marker(run, 'repeat.json', deadline).then(() => 'wrapper alive'),
      ]);
      expect(second).toBe('wrapper alive');
      await writeFile(join(run.root, 'release'), '', { mode: 0o600 });
      const { code, signal, standInExited } = await settled(run, deadline);
      expect({ code, signal, standInExited }).toEqual({
        code: 143,
        signal: null,
        standInExited: true,
      });
    });
  },
  CASE_MS,
);

it(
  'attributes a missing marker to its file, the wrapper and the live stand-in',
  async () => {
    const deadline = Date.now() + CASE_MS - SETTLE_MS;
    const run = await startWrapper(['docker', '--help'], true);
    await withCleanup(run.root, async () => {
      await marker(run, 'started.json', deadline);
      // No signal is sent, so signal.json can only be missing at this short deadline.
      const missing: unknown = await marker(run, 'signal.json', Date.now() + 1000).catch(
        (error: unknown) => error,
      );
      expect(missing).toBeInstanceOf(Error);
      const { message } = missing as Error;
      expect(message).toContain('signal.json not observed');
      expect(message).toContain('wrapper not exited');
      expect(message).toContain('started.json present');
      expect(message).toMatch(/stand-in \d+ alive/);
    });
  },
  CASE_MS,
);

it(
  'attributes a wrapper that does not exit by the deadline to the live stand-in',
  async () => {
    const deadline = Date.now() + CASE_MS - SETTLE_MS;
    const run = await startWrapper(['docker', '--help'], true);
    await withCleanup(run.root, async () => {
      await marker(run, 'started.json', deadline);
      // No signal is sent, so the held stand-in keeps the wrapper alive past this short deadline.
      const pending: unknown = await settled(run, Date.now() + 1000).catch(
        (error: unknown) => error,
      );
      expect(pending).toBeInstanceOf(Error);
      const { message } = pending as Error;
      expect(message).toContain('Wrapper did not exit by the case deadline');
      expect(message).toContain('wrapper not exited');
      expect(message).toMatch(/stand-in \d+ alive/);
    });
  },
  CASE_MS,
);

function failing(code: string, root: string): Promise<never> {
  const error = new Error(`${code}: operation failed on purpose, '${root}'`);
  return Promise.reject(Object.assign(error, { code }));
}

it(
  'keeps the case failure and names the case tree removal that failed after it',
  async () => {
    const deadline = Date.now() + CASE_MS - SETTLE_MS;
    const run = await startWrapper(['docker', '--help'], true);
    const recorded: { root?: string; pid?: number | undefined } = {};
    const thrown = new Error('case body failed on purpose');
    try {
      const failure: unknown = await withCleanup(
        run.root,
        async () => {
          await marker(run, 'started.json', deadline);
          recorded.pid = await standInPid(run.root);
          throw thrown;
        },
        killStandIn,
        (root) => {
          recorded.root = root;
          return failing('EBUSY', root);
        },
      ).catch((error: unknown) => error);

      expect(failure).toBe(thrown);
      expect(thrown.message).toMatch(/^case body failed on purpose; cleanup: rm: /);
      expect(thrown.message).toContain('rm: Error: EBUSY: ');
      // The stand-in is the wrapper's child, so its absence is observable only after the wrapper reaped it.
      await settled(run, deadline);
      if (recorded.pid === undefined) throw new Error('stand-in pid unpublished');
      const probe = recorded.pid;
      expect(() => process.kill(probe, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
    } finally {
      if (recorded.root !== undefined) await rm(recorded.root, { recursive: true, force: true });
    }
  },
  CASE_MS,
);

it(
  'keeps the case failure and still removes the case tree after the stand-in kill failed',
  async () => {
    const deadline = Date.now() + CASE_MS - SETTLE_MS;
    const run = await startWrapper(['docker', '--help'], true);
    const recorded: { root?: string } = {};
    const thrown = new Error('case body failed on purpose');
    try {
      const failure: unknown = await withCleanup(
        run.root,
        async () => {
          await marker(run, 'started.json', deadline);
          throw thrown;
        },
        async (root) => {
          recorded.root = root;
          await killStandIn(root);
          return failing('EPERM', root);
        },
      ).catch((error: unknown) => error);

      expect(failure).toBe(thrown);
      expect(thrown.message).toMatch(/^case body failed on purpose; cleanup: kill: Error: EPERM: /);
      expect(recorded.root).toBe(run.root);
      expect(existsSync(run.root)).toBe(false);
    } finally {
      if (recorded.root !== undefined) await rm(recorded.root, { recursive: true, force: true });
    }
  },
  CASE_MS,
);

it(
  'fails a passing case with the case tree removal that failed after it',
  async () => {
    const deadline = Date.now() + CASE_MS - SETTLE_MS;
    const run = await startWrapper(['docker', '--help'], true);
    const recorded: { root?: string } = {};
    try {
      const failure: unknown = await withCleanup(
        run.root,
        async () => {
          await marker(run, 'started.json', deadline);
        },
        killStandIn,
        (root) => {
          recorded.root = root;
          return failing('EBUSY', root);
        },
      ).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      // toBeInstanceOf narrows only at run time; the compiler still sees `unknown`.
      expect((failure as Error).message).toMatch(/^rm: Error: EBUSY: /);
    } finally {
      if (recorded.root !== undefined) await rm(recorded.root, { recursive: true, force: true });
    }
  },
  CASE_MS,
);
