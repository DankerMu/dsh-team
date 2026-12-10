import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  EXPECTED_RAGFLOW_VERSION,
  MIN_DOCKER_MEM_TOTAL,
  STACK_CONFIG_RELATIVE_PATH,
} from '../../scripts/test-stack-prerequisites.mjs';
import { runTestStack } from '../../scripts/test-stack.mjs';
import { createDockerCommands } from './docker-command.ts';

type Options = Parameters<typeof runTestStack>[0];

const root = fileURLToPath(new URL('../../', import.meta.url));
const CASE = 'office-knowledge';
const USAGE = 'test:stack usage: pnpm test:stack [office-knowledge]\n';
const KEY =
  'test:stack prerequisite failed: DMXAPI_KEY is required for the office-knowledge case\n';
// A fake key: the real one is never read, spread or asserted here.
const key = randomUUID();
const PATH = '/usr/bin:/bin';
const PREREQUISITES = [
  'info --format {{json .}}',
  'compose version --short',
  'buildx version',
  'image inspect onlyoffice/documentserver:9.4.0',
];
const answer = (stdout: string) => ({ status: 0, stdout, stderr: '' });

// HOME and TMPDIR are private and empty; the run directory can appear only under `tmp`.
let base = '';
let home = '';
let tmp = '';
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'dsh-team-stack-selection-'));
  [home, tmp] = [join(base, 'home'), join(base, 'tmp')];
  await mkdir(home, { mode: 0o700 });
  await mkdir(tmp, { mode: 0o700 });
  vi.stubEnv('HOME', home);
  vi.stubEnv('TMPDIR', tmp);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

/** Every dependency recorded in call order; nothing reaches Docker, RAGFlow or vitest. */
function fakes(events: string[]) {
  return {
    dockerCommands: vi.fn<Options['dockerCommands']>((directory, config) =>
      createDockerCommands(directory, config, true, (args) => {
        events.push(args.join(' '));
        if (args[0] === 'info')
          return answer(JSON.stringify({ OSType: 'linux', MemTotal: MIN_DOCKER_MEM_TOTAL }));
        if (args[0] === 'compose') return answer('2.40.3\n');
        if (args[0] === 'image') return answer('[{}]\n');
        return answer('');
      }),
    ),
    probeVersion: vi.fn<Options['probeVersion']>(() => {
      events.push('version');
      const body = JSON.stringify({ code: 0, data: EXPECTED_RAGFLOW_VERSION, message: 'success' });
      return Promise.resolve({ status: 200, body });
    }),
    probeFonts: vi.fn(() => (events.push('fonts'), true)),
    probePython: vi.fn(() => (events.push('python'), true)),
    probeChromium: vi.fn(() => (events.push('chromium'), true)),
    spawnCases: vi.fn<Options['spawnCases']>(() => {
      events.push('cases');
      return Promise.resolve({ code: 0, signal: null, settled: true });
    }),
    retire: vi.fn<Options['retire']>(() => (events.push('retire'), Promise.resolve())),
    acquireLock: vi.fn<Options['acquireLock']>(() => Promise.resolve(() => Promise.resolve())),
  };
}

async function run(args: string[], env: NodeJS.ProcessEnv) {
  const events: string[] = [];
  const stderr: string[] = [];
  const dependencies = fakes(events);
  const code = await runTestStack({
    args,
    env,
    platform: 'darwin',
    arch: 'arm64',
    repositoryRoot: root,
    ...dependencies,
    stderr: (text) => stderr.push(text),
  });
  return { code, stderr, events, dependencies, left: await readdir(tmp) };
}

async function configure() {
  const file = join(home, STACK_CONFIG_RELATIVE_PATH);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const settings = {
    ragflowUrl: 'http://127.0.0.1:9',
    ragflowApiKey: randomUUID(),
    embeddingApiKey: randomUUID(),
  };
  await writeFile(file, JSON.stringify(settings), { mode: 0o600 });
}

it.each<[string, string[], NodeJS.ProcessEnv, string]>([
  ['a missing key', [CASE], { PATH }, KEY],
  ['an empty key', [CASE], { PATH, DMXAPI_KEY: '' }, KEY],
  ['a whitespace key', [CASE], { PATH, DMXAPI_KEY: ' \t\n ' }, KEY],
  ['an unknown argument', ['nonsense'], { PATH, DMXAPI_KEY: key }, USAGE],
  ['two arguments', [CASE, CASE], { PATH, DMXAPI_KEY: key }, USAGE],
])('refuses %s before the run directory or any dependency', async (_name, args, env, line) => {
  const { code, stderr, events, dependencies, left } = await run(args, env);

  expect({ code, stderr, events, left }).toEqual({ code: 1, stderr: [line], events: [], left: [] });
  for (const dependency of Object.values(dependencies)) expect(dependency).not.toHaveBeenCalled();
});

it.each<[string, string[], NodeJS.ProcessEnv]>([
  ['no argument', [], { PATH, DMXAPI_KEY: key, DSH_TEAM_STACK_CASE: CASE }],
  ['office-knowledge with a key', [CASE], { PATH, DMXAPI_KEY: key, DSH_TEAM_STACK_CASE: 'stale' }],
])(
  'runs %s in the unchanged order with only the selected case environment',
  async (_n, args, env) => {
    await configure();
    const { code, stderr, events, dependencies, left } = await run(args, env);
    const [caseEnv = {}] = dependencies.spawnCases.mock.calls[0] ?? [];
    const journal = caseEnv.DSH_TEAM_CI_RESOURCE_JOURNAL ?? '';

    expect({ code, left }).toEqual({ code: 0, left: [] });
    expect(stderr).toEqual([`test:stack run directory ${dirname(journal)}\n`]);
    expect(dirname(dirname(journal))).toBe(tmp);
    expect(events).toEqual([
      ...PREREQUISITES,
      'fonts',
      'python',
      'chromium',
      'version',
      'cases',
      'retire',
    ]);
    expect(caseEnv.PATH).toBe(PATH);
    if (args.length === 0) {
      expect(caseEnv).not.toHaveProperty('DMXAPI_KEY');
      expect(caseEnv).not.toHaveProperty('DSH_TEAM_STACK_CASE');
    } else expect(caseEnv).toMatchObject({ DMXAPI_KEY: key, DSH_TEAM_STACK_CASE: CASE });
  },
);

// The real entry under a refused remote Docker selection: should the gate ever let a run through,
// it stops at the prerequisites with nothing created instead of starting a stack.
it.each<[string, string[], NodeJS.ProcessEnv, string]>([
  ['without a key', [CASE], {}, KEY],
  ['with an unknown argument', ['nonsense'], { DMXAPI_KEY: key }, USAGE],
])('fails the actual entrypoint %s with one fixed line', async (_name, args, extra, line) => {
  const env = { PATH, HOME: home, TMPDIR: tmp, DOCKER_HOST: 'tcp://127.0.0.1:1', ...extra };
  const child = spawn(process.execPath, ['scripts/test-stack.mjs', ...args], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const [status] = (await once(child, 'close')) as [number | null];

  expect({ status, output, left: await readdir(tmp) }).toEqual({
    status: 1,
    output: line,
    left: [],
  });
});
