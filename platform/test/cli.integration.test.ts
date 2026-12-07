import { execFile, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { queryAuditEvents } from '../src/audit/index.ts';
import { getSessionUser, verifyPassword } from '../src/auth/index.ts';
import { applyMigrations, openDatabase, writeSettings } from '../src/db/index.ts';
import type { DatabaseHandle } from '../src/db/index.ts';
import {
  CLI_EMAIL,
  CLI_ID,
  CLI_ORIGIN,
  CLI_PASSWORD,
  CLI_REPLACEMENT,
  createCliWorkspace,
  expectRestoredTerminal,
  matchingPasswords,
  postCliLogin,
  readAccount,
  readCliState,
  removeCliWorkspace,
  runPty,
  seedCliAccounts,
  withCliHttp,
} from './cli-process-fixture.ts';
import type { CliWorkspace, PromptAction } from './cli-process-fixture.ts';
import { sessionCookieToken } from './auth-fixture.ts';
import {
  BUSY_CASE_MS,
  busyAgainstDoubles,
  BUSY_EXEC,
  busyLine,
  busySeed,
  startHealth,
  tcpRow,
  tcpTable,
} from './busy-cli-fixture.ts';
import type { BusySeed } from './busy-cli-fixture.ts';
import { startModelUpstream } from './model-upstream-fixture.ts';
import type { ModelUpstream } from './model-upstream-fixture.ts';

const cliPath = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

describe('administrator deployment command', () => {
  it('prints standalone help with invalid configuration and no terminal or data side effects', () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-team-cli-help-'));
    try {
      const result = spawnSync(process.execPath, [cliPath, '--help'], {
        cwd: directory,
        env: { PLATFORM_PUBLIC_URL: 'invalid', PLATFORM_DATA_DIR: join(directory, 'data') },
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 3000,
        killSignal: 'SIGKILL',
      });

      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('admin create');
      expect(result.stderr).toBe('');
      expect(readdirSync(directory)).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects piped administrator creation without exposing arguments or creating data', () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-team-cli-'));
    const email = 'user@example.com';
    const terminalInput = 'piped-password-sentinel';

    try {
      const result = spawnSync(process.execPath, [cliPath, 'admin', 'create', email], {
        cwd: directory,
        env: {
          PLATFORM_DATA_DIR: join(directory, 'data'),
          PLATFORM_PUBLIC_URL: 'http://platform.example.test',
        },
        encoding: 'utf8',
        input: `${terminalInput}\n${terminalInput}\n`,
        stdio: ['pipe', 'pipe', 'pipe'],
        // Kill a CLI that waits for interaction instead of rejecting pipes before Vitest times out.
        timeout: 3000,
        killSignal: 'SIGKILL',
      });

      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.status).not.toBeNull();
      expect(result.status).not.toBe(0);
      const output = `${result.stdout}${result.stderr}`;
      const leakedInput = output.includes(email) || output.includes(terminalInput);
      const sanitizedOutput = output
        .replaceAll(email, '[redacted]')
        .replaceAll(terminalInput, '[redacted]');
      expect(leakedInput).toBe(false);
      expect(sanitizedOutput).toMatch(/interactive terminal/i);
      expect(readdirSync(directory)).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

const hex = () => randomBytes(8).toString('hex');
const RAGFLOW_KEY = `owned-ragflow-key-${hex()}`;
const CHUNK_MARKER = `owned-chunk-marker-${hex()}`;
const FILE_MARKER = `owned-file-marker-${hex()}`;
const MESSAGE_MARKER = `owned-message-marker-${hex()}`;
const [DATASET_A, DATASET_B] = [randomBytes(16).toString('hex'), randomBytes(16).toString('hex')];
const LIST_PATH = '/api/v1/datasets?page=1&page_size=1001&orderby=create_time&desc=false';
const RETRIEVAL_PATH = '/api/v1/retrieval';
const documentsPath = (id: string) =>
  `/api/v1/datasets/${id}/documents?page=1&page_size=1&orderby=create_time&desc=false`;
type Handler = Parameters<ModelUpstream['setHandler']>[0];

/**
 * Answers like RAGFlow v1.0.0-rc2 for the key: list rows with their embedding model, a document
 * page and retrieval chunks whose text and file name are markers; anything else is a marked 404.
 * `served` counts the chunks it returned.
 */
function rc2(models: readonly [string, string], served: { chunks: number }): Handler {
  return (request, response) => {
    const answer = (status: number, body: Record<string, unknown>) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: MESSAGE_MARKER, ...body }));
    };
    const datasets = [DATASET_A, DATASET_B];
    const documents = datasets.find((id) => request.path === documentsPath(id));
    if (request.headers.authorization !== `Bearer ${RAGFLOW_KEY}`) answer(401, { code: 401 });
    else if (request.method === 'GET' && request.path === LIST_PATH) {
      const data = datasets.map((id, index) => ({
        id,
        name: index === 0 ? '制度库' : '产品库',
        embedding_model: models[index],
        description: MESSAGE_MARKER,
      }));
      answer(200, { code: 0, data, total_datasets: data.length });
    } else if (request.method === 'GET' && documents !== undefined) {
      const docs = [
        { id: randomBytes(16).toString('hex'), name: FILE_MARKER, dataset_id: documents },
      ];
      answer(200, { code: 0, data: { total: 3, docs } });
    } else if (request.method === 'POST' && request.path === RETRIEVAL_PATH) {
      const { dataset_ids: ids } = JSON.parse(request.body) as { dataset_ids: string[] }; // the client's body
      const chunks = ids.map((id) => ({
        content: CHUNK_MARKER,
        document_keyword: FILE_MARKER,
        dataset_id: id,
      }));
      served.chunks += chunks.length;
      answer(200, { code: 0, data: { chunks, total: chunks.length } });
    } else answer(404, { code: 404 });
  };
}

interface ProbeRun {
  readonly status: number | string | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** `probe ragflow` in its own process, started asynchronously so the fake RAGFlow can answer. */
function runProbe(directory: string, dataDir: string): Promise<ProbeRun> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [cliPath, 'probe', 'ragflow'],
      {
        cwd: directory,
        env: { PLATFORM_DATA_DIR: dataDir, PLATFORM_PUBLIC_URL: CLI_ORIGIN },
        encoding: 'utf8',
        // Kill a probe that does not finish on its own before Vitest times the case out.
        timeout: 3000,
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

/** Saves `patch` in the workspace's database and closes it before the probe opens it. */
function saveSettings(databasePath: string, patch: Record<string, string>): void {
  const database = openDatabase(databasePath);
  try {
    applyMigrations(database);
    writeSettings(database, patch);
  } finally {
    database.close();
  }
}

/** Which canaries reached stdout or stderr: none may, and the process ended on its own. */
function expectNoLeak(run: ProbeRun, upstream: ModelUpstream, keys = [RAGFLOW_KEY]): void {
  const output = `${run.stdout}${run.stderr}`;
  const canaries = [
    ...keys,
    CHUNK_MARKER,
    FILE_MARKER,
    MESSAGE_MARKER,
    new URL(upstream.origin).host,
  ];
  expect(canaries.filter((canary) => output.includes(canary))).toEqual([]);
  expect(run.signal).toBeNull();
}

describe('RAGFlow probe command', () => {
  let upstream: ModelUpstream;
  const served = { chunks: 0 };
  let workspace: CliWorkspace;
  beforeEach(async () => {
    workspace = createCliWorkspace();
    served.chunks = 0;
    upstream = await startModelUpstream(
      rc2(['BAAI/bge-m3@Builtin', 'BAAI/bge-m3@Builtin'], served),
    );
  });
  afterEach(async () => {
    await upstream.close();
    removeCliWorkspace(workspace);
  });
  const sequence = () => upstream.requests.map(({ method, path }) => [method, path]);
  const sentBody = (index: number): unknown => JSON.parse(upstream.requests[index]?.body ?? '');

  it('reads, retrieves and passes with consistent embedding models', async () => {
    saveSettings(workspace.databasePath, {
      ragflowBaseUrl: upstream.origin,
      ragflowApiKey: RAGFLOW_KEY,
    });

    const run = await runProbe(workspace.directory, workspace.dataDir);

    expectNoLeak(run, upstream);
    expect(run.status).toBe(0);
    expect(run.stderr).toBe('');
    expect(run.stdout).toBe(
      [
        'datasets: ok 2',
        'documents "制度库": ok 3',
        'documents "产品库": ok 3',
        'retrieval "制度库": ok 1',
        'embedding: consistent "BAAI/bge-m3@Builtin"',
        'multi-retrieval: ok 2 "制度库" "产品库"',
        'probe: pass',
        '',
      ].join('\n'),
    );
    expect(sequence()).toEqual([
      ['GET', LIST_PATH],
      ['GET', documentsPath(DATASET_A)],
      ['GET', documentsPath(DATASET_B)],
      ['GET', LIST_PATH],
      ['POST', RETRIEVAL_PATH],
      ['GET', LIST_PATH],
      ['POST', RETRIEVAL_PATH],
    ]);
    expect([sentBody(4), sentBody(6)]).toMatchObject([
      { question: '制度', dataset_ids: [DATASET_A] },
      { question: '制度', dataset_ids: [DATASET_A, DATASET_B] },
    ]);
    expect(upstream.requests.map(({ headers }) => headers.authorization)).toEqual(
      Array.from({ length: 7 }, () => `Bearer ${RAGFLOW_KEY}`),
    );
    expect(served.chunks).toBe(3);
  });

  it('lists each model and skips the multi-dataset retrieval when the models differ', async () => {
    upstream.setHandler(rc2(['BAAI/bge-m3@Builtin', 'text-embedding-v3@Tongyi'], served));
    saveSettings(workspace.databasePath, {
      ragflowBaseUrl: upstream.origin,
      ragflowApiKey: RAGFLOW_KEY,
    });

    const run = await runProbe(workspace.directory, workspace.dataDir);

    expectNoLeak(run, upstream);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe('');
    expect(run.stdout.split('\n').slice(-4)).toEqual([
      'embedding: inconsistent "制度库"="BAAI/bge-m3@Builtin" "产品库"="text-embedding-v3@Tongyi"',
      'multi-retrieval: skipped, embedding models differ',
      'probe: fail',
      '',
    ]);
    expect(sequence()).toEqual([
      ['GET', LIST_PATH],
      ['GET', documentsPath(DATASET_A)],
      ['GET', documentsPath(DATASET_B)],
      ['GET', LIST_PATH],
      ['POST', RETRIEVAL_PATH],
    ]);
  });

  it.each([
    ['nothing is saved', () => ({})],
    ['only the address is saved', () => ({ ragflowBaseUrl: upstream.origin, ragflowApiKey: '' })],
  ])('sends nothing and exits 1 when %s', async (_label, patch) => {
    saveSettings(workspace.databasePath, patch());

    const run = await runProbe(workspace.directory, workspace.dataDir);

    expectNoLeak(run, upstream);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toBe('RAGFlow is not configured\n');
    expect(upstream.requests).toEqual([]);
  });

  it('sends nothing when the saved key cannot form a request header', async () => {
    const halves = [`owned-ragflow-key-${hex()}`, `owned-ragflow-key-tail-${hex()}`];
    saveSettings(workspace.databasePath, {
      ragflowBaseUrl: upstream.origin,
      ragflowApiKey: halves.join('\n'),
    });

    const run = await runProbe(workspace.directory, workspace.dataDir);

    expectNoLeak(run, upstream, halves);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('datasets: not-configured\nprobe: fail\n');
    expect(run.stderr).toBe('');
    expect(upstream.requests).toEqual([]);
  });
});

function expectDeploymentAudits(
  database: DatabaseHandle,
  types: readonly string[],
  target: string,
) {
  const audits = queryAuditEvents(database, { page: 1, pageSize: 20 });
  expect(
    audits.map(({ type, actorEmail, targetEmail, target: userId, sourceAddress, details }) => ({
      type,
      actorEmail,
      targetEmail,
      target: userId,
      sourceAddress,
      details,
    })),
  ).toEqual(
    types.map((type) => ({
      type,
      actorEmail: null,
      targetEmail: CLI_EMAIL,
      target,
      sourceAddress: null,
      details: {},
    })),
  );
  if (types.length === 2) {
    expect(audits[0]?.createdAt).toBe(audits[1]?.createdAt);
  }
  return audits;
}

// The harness has a bounded prompt/exit deadline; allow cleanup and real password/HTTP verification.
const PTY_TEST_TIMEOUT = 15000;

describe('administrator deployment command over actual PTYs', () => {
  it.each([
    { launcher: 'direct Node', sourceWrapper: false },
    { launcher: 'pinned silent pnpm', sourceWrapper: true },
  ])(
    'creates a canonical active administrator through $launcher with hidden Unicode input and real HTTP identity',
    async ({ sourceWrapper }) => {
      const workspace = createCliWorkspace();
      const environmentPassword = 'environment-password-sentinel';
      const emailArgument = ' User@Example.com ';
      try {
        const startedAt = Date.now();
        const result = runPty(workspace, {
          sourceWrapper,
          args: ['admin', 'create', emailArgument],
          actions: matchingPasswords(CLI_REPLACEMENT),
          secrets: [CLI_REPLACEMENT, environmentPassword, emailArgument],
          env: {
            PLATFORM_ADMIN_PASSWORD: environmentPassword,
            ADMIN_PASSWORD: environmentPassword,
          },
        });

        expect(result.exitCode).toBe(0);
        expectRestoredTerminal(result);
        expect(result.echoDuring).toEqual([false, false]);
        await withCliHttp(workspace, async (baseUrl, database) => {
          const account = readAccount(database);
          if (account === undefined) {
            throw new Error('expected created administrator');
          }
          expect(account.id).toMatch(/^[a-z0-9]{12}$/);
          expect(account.password_hash).toMatch(/^scrypt-utf16le\$/);
          expect(Number.isSafeInteger(account.created_at)).toBe(true);
          expect(account.created_at).toBeGreaterThanOrEqual(startedAt);
          expect(account.created_at).toBeLessThanOrEqual(Date.now());
          expect(account).toEqual({
            id: account.id,
            email: CLI_EMAIL,
            password_hash: account.password_hash,
            role: 'admin',
            status: 'active',
            created_at: account.created_at,
          });
          const state = readCliState(database);
          expect(state.sessions).toEqual([]);
          expect(state.users).toEqual([account]);
          const audits = expectDeploymentAudits(database, ['admin.created'], account.id);
          expect(audits[0]?.createdAt).toBe(account.created_at);
          expect(await verifyPassword(CLI_REPLACEMENT, account.password_hash)).toBe(true);
          expect(await verifyPassword(CLI_REPLACEMENT.trim(), account.password_hash)).toBe(false);
          expect(await verifyPassword(environmentPassword, account.password_hash)).toBe(false);

          const login = await postCliLogin(baseUrl, CLI_REPLACEMENT);
          expect(login.status).toBe(200);
          expect(await login.json()).toEqual({ id: account.id, email: CLI_EMAIL, role: 'admin' });
          const token = sessionCookieToken(login.headers.getSetCookie());
          expect(getSessionUser(database, token, Date.now(), false)).toEqual({
            id: account.id,
            email: CLI_EMAIL,
            role: 'admin',
          });
          const environmentLogin = await postCliLogin(baseUrl, environmentPassword);
          expect(environmentLogin.status).toBe(401);
        });
      } finally {
        removeCliWorkspace(workspace);
      }
    },
    PTY_TEST_TIMEOUT,
  );

  it.each(['active', 'disabled'] as const)(
    'promotes a %s employee with default-no reset while preserving every other field and session',
    async (status) => {
      const workspace = createCliWorkspace();
      try {
        const seeded = await seedCliAccounts(workspace, 'employee', status);
        const result = runPty(workspace, {
          actions: [{ prompt: 'Reset password? [y/N]: ', text: '' }],
        });

        expect(result.exitCode).toBe(0);
        expectRestoredTerminal(result);
        expect(result.echoDuring).toEqual([false]);
        await withCliHttp(workspace, async (baseUrl, database) => {
          expect(readAccount(database)).toEqual({ ...seeded.account, role: 'admin' });
          expect(readAccount(database, 'other@example.com')).toEqual(seeded.otherAccount);
          expect(readCliState(database).sessions).toEqual(seeded.before.sessions);
          expectDeploymentAudits(database, ['admin.promoted'], CLI_ID);
          const login = await postCliLogin(baseUrl, CLI_PASSWORD);
          expect(login.status).toBe(status === 'active' ? 200 : 403);
          if (status === 'active') {
            expect(await login.json()).toEqual({ id: CLI_ID, email: CLI_EMAIL, role: 'admin' });
          }
        });
      } finally {
        removeCliWorkspace(workspace);
      }
    },
    PTY_TEST_TIMEOUT,
  );

  it(
    'leaves an already-administrator disabled account and all persisted state unchanged without reset',
    async () => {
      const workspace = createCliWorkspace();
      try {
        const seeded = await seedCliAccounts(workspace, 'admin', 'disabled');
        const result = runPty(workspace, {
          actions: [{ prompt: 'Reset password? [y/N]: ', text: 'n' }],
        });

        expect(result.exitCode).toBe(0);
        expectRestoredTerminal(result);
        expect(result.output).toMatch(/already an administrator/i);
        const database = openDatabase(workspace.databasePath);
        try {
          expect(readCliState(database)).toEqual(seeded.before);
        } finally {
          database.close();
        }
      } finally {
        removeCliWorkspace(workspace);
      }
    },
    PTY_TEST_TIMEOUT,
  );

  it.each([
    { role: 'employee', status: 'active' },
    { role: 'admin', status: 'active' },
    { role: 'admin', status: 'disabled' },
  ] as const)(
    'resets a $status $role with correct audits and complete target-session revocation',
    async ({ role, status }) => {
      const workspace = createCliWorkspace();
      try {
        const seeded = await seedCliAccounts(workspace, role, status);
        const result = runPty(workspace, {
          actions: [
            { prompt: 'Reset password? [y/N]: ', text: 'y' },
            ...matchingPasswords(CLI_REPLACEMENT),
          ],
          secrets: [CLI_REPLACEMENT, CLI_PASSWORD],
        });

        expect(result.exitCode).toBe(0);
        expectRestoredTerminal(result);
        expect(result.echoDuring).toEqual([false, false, false]);
        await withCliHttp(workspace, async (baseUrl, database) => {
          const account = readAccount(database);
          if (account === undefined) {
            throw new Error('expected reset administrator');
          }
          expect(account.password_hash).not.toBe(seeded.account.password_hash);
          expect(account).toEqual({
            ...seeded.account,
            role: 'admin',
            password_hash: account.password_hash,
          });
          expect(readAccount(database, 'other@example.com')).toEqual(seeded.otherAccount);
          expect(await verifyPassword(CLI_REPLACEMENT, account.password_hash)).toBe(true);
          expect(await verifyPassword(CLI_PASSWORD, account.password_hash)).toBe(false);
          for (const token of seeded.oldTokens) {
            expect(getSessionUser(database, token, Date.now(), false)).toBeNull();
          }
          expect(getSessionUser(database, seeded.otherToken, Date.now(), false)).toEqual({
            id: 'mnopqrstuvwx',
            email: 'other@example.com',
            role: 'employee',
          });
          expect(
            database.prepare('SELECT * FROM platform_sessions WHERE user_id = ?').all(CLI_ID),
          ).toEqual([]);
          const otherSessions = database
            .prepare("SELECT * FROM platform_sessions WHERE user_id = 'mnopqrstuvwx'")
            .all();
          expect(otherSessions).toEqual(
            seeded.before.sessions.filter(
              (session) =>
                typeof session === 'object' &&
                session !== null &&
                'user_id' in session &&
                session.user_id === 'mnopqrstuvwx',
            ),
          );
          expectDeploymentAudits(
            database,
            role === 'employee' ? ['password.reset', 'admin.promoted'] : ['password.reset'],
            CLI_ID,
          );

          if (status === 'active') {
            const oldLogin = await postCliLogin(baseUrl, CLI_PASSWORD);
            expect(oldLogin.status).toBe(401);
            const newLogin = await postCliLogin(baseUrl, CLI_REPLACEMENT);
            expect(newLogin.status).toBe(200);
            expect(await newLogin.json()).toEqual({ id: CLI_ID, email: CLI_EMAIL, role: 'admin' });
            for (const token of seeded.oldTokens) {
              const logout = await fetch(`${baseUrl}/_platform/api/logout`, {
                method: 'POST',
                headers: {
                  origin: CLI_ORIGIN,
                  'content-type': 'application/json',
                  cookie: `platform_session=${token}`,
                },
                body: '{}',
              });
              expect(logout.status).toBe(401);
            }
          } else {
            const login = await postCliLogin(baseUrl, CLI_REPLACEMENT);
            expect(login.status).toBe(403);
          }
        });
      } finally {
        removeCliWorkspace(workspace);
      }
    },
    PTY_TEST_TIMEOUT,
  );

  it.each([
    {
      kind: 'mismatched confirmation',
      password: CLI_REPLACEMENT,
      confirmation: 'different-password-sentinel',
    },
    { kind: 'five Unicode code points', password: '😀'.repeat(5), confirmation: '😀'.repeat(5) },
    {
      kind: '257 Unicode code points',
      // Keep this actual-PTY burst below Darwin's input queue while retaining 257 code points.
      // Pure-astral count boundaries remain covered by the password and administrator unit tests.
      password: `😀${'a'.repeat(256)}`,
      confirmation: `😀${'a'.repeat(256)}`,
    },
  ])(
    'rejects $kind without changing populated account/session/audit state',
    async ({ password, confirmation }) => {
      const workspace = createCliWorkspace();
      try {
        const seeded = await seedCliAccounts(workspace);
        const result = runPty(workspace, {
          actions: [
            { prompt: 'Reset password? [y/N]: ', text: 'yes' },
            { prompt: 'Password: ', text: password },
            { prompt: 'Confirm password: ', text: confirmation },
          ],
          secrets: [password, confirmation],
        });

        expect(result.exitCode).toBeGreaterThan(0);
        expectRestoredTerminal(result);
        expect(result.echoDuring).toEqual([false, false, false]);
        const database = openDatabase(workspace.databasePath);
        try {
          expect(readCliState(database)).toEqual(seeded.before);
        } finally {
          database.close();
        }
      } finally {
        removeCliWorkspace(workspace);
      }
    },
    PTY_TEST_TIMEOUT,
  );

  const cancellations: readonly { kind: string; actions: readonly PromptAction[] }[] = [
    { kind: 'terminal EOF', actions: [{ prompt: 'Password: ', control: 'EOF' }] },
    { kind: 'Ctrl-C', actions: [{ prompt: 'Password: ', control: 'Ctrl-C' }] },
    {
      kind: 'SIGTERM during confirmation',
      actions: [
        { prompt: 'Password: ', text: CLI_REPLACEMENT },
        { prompt: 'Confirm password: ', signal: 'SIGTERM' },
      ],
    },
  ];
  it.each(cancellations)(
    'cancels on $kind with unchanged populated state and restored echo',
    async ({ actions }) => {
      const workspace = createCliWorkspace();
      try {
        const seeded = await seedCliAccounts(workspace);
        const result = runPty(workspace, {
          actions: [{ prompt: 'Reset password? [y/N]: ', text: 'y' }, ...actions],
          secrets: [CLI_REPLACEMENT],
        });

        expect(result.exitCode).toBeGreaterThan(0);
        expectRestoredTerminal(result);
        const database = openDatabase(workspace.databasePath);
        try {
          expect(readCliState(database)).toEqual(seeded.before);
        } finally {
          database.close();
        }
      } finally {
        removeCliWorkspace(workspace);
      }
    },
    PTY_TEST_TIMEOUT,
  );

  it.each([
    { kind: 'piped input', stdinMode: 'pipe' },
    { kind: 'redirected output', stdoutMode: 'pipe' },
  ] as const)(
    'rejects $kind independently before creating its data directory',
    ({ kind }) => {
      const workspace = createCliWorkspace();
      const sentinel = 'piped-input-sentinel';
      try {
        const result = runPty(workspace, {
          ...(kind === 'piped input' ? { stdinMode: 'pipe' } : { stdoutMode: 'pipe' }),
          pipedInput: `${sentinel}\n`,
          secrets: [sentinel],
        });

        expect(result.exitCode).toBeGreaterThan(0);
        expectRestoredTerminal(result);
        expect(result.output).toMatch(/interactive terminal/i);
        expect(readdirSync(workspace.directory)).toEqual([]);
      } finally {
        removeCliWorkspace(workspace);
      }
    },
    PTY_TEST_TIMEOUT,
  );

  it.each([
    {
      launcher: 'direct Node',
      sourceWrapper: false,
      kind: 'positional password',
      extra: ['argument-password-sentinel'],
    },
    {
      launcher: 'direct Node',
      sourceWrapper: false,
      kind: 'password option',
      extra: ['--password=argument-password-sentinel'],
    },
    { launcher: 'direct Node', sourceWrapper: false, kind: 'extra option', extra: ['--force'] },
    {
      launcher: 'pinned silent pnpm',
      sourceWrapper: true,
      kind: 'positional password',
      extra: ['wrapper-password-sentinel'],
    },
    {
      launcher: 'pinned silent pnpm',
      sourceWrapper: true,
      kind: 'password option',
      extra: ['--password=wrapper-password-sentinel'],
    },
  ])(
    'rejects $kind through $launcher without argument disclosure or data creation',
    ({ sourceWrapper, extra }) => {
      const workspace = createCliWorkspace();
      try {
        const result = runPty(workspace, {
          sourceWrapper,
          args: ['admin', 'create', CLI_EMAIL, ...extra],
          secrets: [...extra, 'argument-password-sentinel', 'wrapper-password-sentinel'],
        });

        expect(result.exitCode).toBeGreaterThan(0);
        expectRestoredTerminal(result);
        expect(result.output).toMatch(/usage/i);
        expect(readdirSync(workspace.directory)).toEqual([]);
      } finally {
        removeCliWorkspace(workspace);
      }
    },
    PTY_TEST_TIMEOUT,
  );
});

describe('busy command', { timeout: BUSY_CASE_MS }, () => {
  let workspace: CliWorkspace;
  let health: Awaited<ReturnType<typeof startHealth>> | undefined;
  beforeEach(async () => {
    workspace = createCliWorkspace();
    health = await startHealth();
  });
  afterEach(async () => {
    await health?.close();
    removeCliWorkspace(workspace);
  });
  const busy = (rows: BusySeed[], table: string, stderr = false) =>
    busyAgainstDoubles(workspace, health?.port, rows, table, stderr);

  it('exits 0 with no output when the only instance has no turn and no matching connection', async () => {
    const a = busySeed('a');
    // 127.0.0.5 TIME_WAIT on :80; established on :8000; the Document Server's own connection to
    // DSH's 3080; and 127.0.0.32, inside the /24 but outside a's /28.
    const table = tcpTable([
      tcpRow('0400007F:0050', '0500007F:D431', '06'),
      tcpRow('0400007F:1F40', '0500007F:D432', '01'),
      tcpRow('0400007F:D433', '0200007F:0C08', '01'),
      tcpRow('0400007F:0050', '2000007F:D434', '01'),
    ]);

    const result = await busy([a], table);

    expect([result.run.status, result.run.stdout, result.run.stderr]).toEqual([0, '', '']);
    expect(result.dsh).toEqual([a.cookie]);
    expect(result.docker).toEqual(BUSY_EXEC);
  });

  it('lists an instance whose Agent turn is running', async () => {
    const a = busySeed('a', { turn: true });

    const result = await busy([a], tcpTable([]));

    expect([result.run.status, result.run.stdout, result.run.stderr]).toEqual([
      1,
      busyLine(a, '回合运行中'),
      '',
    ]);
    expect(result.dsh).toEqual([a.cookie]);
  });

  it("attributes one holder's open editor to the instance in whose /28 the peer is", async () => {
    const a = busySeed('a');
    // b's turn is unknown without a cookie and no DSH request is made; its editor is still read.
    const b = busySeed('b', { host: '127.0.0.17', cookie: null });

    const result = await busy([b, a], tcpTable([tcpRow('0400007F:0050', '0500007F:D435', '01')]));

    expect([result.run.status, result.run.stdout, result.run.stderr]).toEqual([
      1,
      `${busyLine(a, '编辑器打开')}${busyLine(b, '状态未知')}`,
      '',
    ]);
    expect(result.dsh).toEqual([a.cookie]);
    expect(result.docker).toEqual(BUSY_EXEC);
  });

  it.each([
    ['the Session list answers 500', { turn: 500 } as const, false],
    ['the holder exec writes to stderr', {}, true],
  ])('lists the instance as unknown when %s', async (_case, patch, stderr) => {
    const a = busySeed('a', patch);

    const result = await busy([a], tcpTable([]), stderr);

    expect([result.run.status, result.run.stdout, result.run.stderr]).toEqual([
      1,
      busyLine(a, '状态未知'),
      '',
    ]);
    expect(result.dsh).toEqual([a.cookie]);
    expect(result.docker).toEqual(BUSY_EXEC);
  });

  it('lists an instance started with the external Document Server as unknown', async () => {
    const a = busySeed('a', { mode: 'external' });

    const result = await busy([a], tcpTable([]));

    expect([result.run.status, result.run.stdout, result.run.stderr]).toEqual([
      1,
      busyLine(a, '状态未知'),
      '',
    ]);
    expect(result.dsh).toEqual([a.cookie]);
    expect(result.docker).toEqual([]);
  });

  it('counts an instance started without a Document Server as having no editor', async () => {
    const a = busySeed('a', { mode: 'unconfigured' });

    const result = await busy([a], tcpTable([]));

    expect([result.run.status, result.run.stdout, result.run.stderr]).toEqual([0, '', '']);
    expect(result.dsh).toEqual([a.cookie]);
    expect(result.docker).toEqual([]);
  });

  it('cannot confirm when the platform does not answer its health check', async () => {
    await health?.close();
    health = undefined;
    const a = busySeed('a', { turn: true });

    const result = await busy([a], tcpTable([]));

    expect([result.run.status, result.run.stdout, result.run.stderr]).toEqual([
      1,
      '',
      '无法确认：平台没有运行\n',
    ]);
    expect([result.dsh, result.docker]).toEqual([[], []]);
  });

  it('cannot confirm without the platform database and creates none', async () => {
    const result = await busy([], tcpTable([]));

    expect([result.run.status, result.run.stdout, result.run.stderr]).toEqual([
      1,
      '',
      '无法确认\n',
    ]);
    expect(health?.paths).toEqual(['/healthz']);
    expect(existsSync(workspace.databasePath)).toBe(false);
  });
});
