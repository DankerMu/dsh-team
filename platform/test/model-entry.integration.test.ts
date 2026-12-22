import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import {
  MODEL_AGENT_CASES,
  MODEL_SELECTION_MESSAGES,
  modelAgentSelection,
  selectModelAgents,
} from '../../scripts/model-agents.mjs';
import { RUNNERS } from './model-agent-runners.ts';

const model = fileURLToPath(new URL('../../scripts/verify-browser-runtime.mjs', import.meta.url));
const operator = fileURLToPath(new URL('../../scripts/ci-vps-run.mjs', import.meta.url));
const manifest = fileURLToPath(new URL('../../plugins/office-agents/agents.json', import.meta.url));

function withoutProvisioning(entry: string, args: string[], env: Record<string, string> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-team-model-entry-'));
  try {
    const result = spawnSync(process.execPath, [entry, ...args], {
      cwd: directory,
      // No executable search path: rejection must precede Docker/browser/SSH/GitHub commands.
      env: { HOME: directory, TMPDIR: directory, PATH: '', ...env },
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(readdirSync(directory)).toEqual([]);
    return result.stderr;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it.each([undefined, ''])('rejects a missing model credential before provisioning (%s)', (key) => {
  const diagnostic = withoutProvisioning(
    model,
    ['model'],
    key === undefined ? {} : { DMXAPI_KEY: key },
  );
  expect(diagnostic).toContain('DMXAPI_KEY');
});

const MISSING_KEY = 'DMXAPI_KEY is required for real-model verification';
const KEY = { DMXAPI_KEY: 'fake-dmxapi-key-for-tests' };

it.each([
  ['a selected Agent without a credential', ['office-writer'], {}, MISSING_KEY],
  ['an unknown Agent id', ['office-unknown'], KEY, MODEL_SELECTION_MESSAGES.unknownAgent],
  [
    'a repeated Agent id',
    ['office-writer', 'office-writer'],
    KEY,
    MODEL_SELECTION_MESSAGES.duplicateAgent,
  ],
  ['an unknown Agent id without a credential', ['office-unknown'], {}, MISSING_KEY],
])('rejects %s before provisioning', (_, ids, env, message) => {
  expect(withoutProvisioning(model, ['model', ...ids], env)).toBe(`${message}\n`);
});

it('selects every case without ids and returns a valid selection unchanged', () => {
  expect(selectModelAgents([])).toEqual([]);
  const ids = ['office-writer'];
  expect(selectModelAgents(ids)).toBe(ids);
  expect(modelAgentSelection({})).toBeNull();
  expect(modelAgentSelection({ DSH_TEAM_MODEL_AGENTS: 'office-writer' })).toEqual(ids);
  const proofreader = ['office-proofreader'];
  expect(selectModelAgents(proofreader)).toBe(proofreader);
  const minutes = ['office-minutes'];
  expect(selectModelAgents(minutes)).toBe(minutes);
  const report = ['office-report'];
  expect(selectModelAgents(report)).toBe(report);
  const event = ['office-event'];
  expect(selectModelAgents(event)).toBe(event);
  const data = ['office-data'];
  expect(selectModelAgents(data)).toBe(data);
  const slides = ['office-slides'];
  expect(selectModelAgents(slides)).toBe(slides);
  const files = ['office-files'];
  expect(selectModelAgents(files)).toBe(files);
  const knowledge = ['office-knowledge'];
  expect(selectModelAgents(knowledge)).toBe(knowledge);
  const general = ['office-general'];
  expect(selectModelAgents(general)).toBe(general);
});

it.each([[''], ['office-unknown'], ['plugins/office-agents']])(
  'rejects the Agent id %j outside the manifest',
  (id) => {
    expect(() => selectModelAgents([id])).toThrow(MODEL_SELECTION_MESSAGES.unknownAgent);
  },
);

it('rejects an empty inherited selection as an unknown Agent id', () => {
  expect(() => modelAgentSelection({ DSH_TEAM_MODEL_AGENTS: '' })).toThrow(
    MODEL_SELECTION_MESSAGES.unknownAgent,
  );
});

it.each([
  [
    'a manifest Agent without a registered case',
    '{"agents":[{"id":"office-absent"}]}',
    'noAgentCase',
  ],
  ['a manifest that is not JSON', '{"agents":', 'manifestUnreadable'],
  ['a manifest Agent without a string id', '{"agents":[{"id":1}]}', 'manifestUnreadable'],
] as const)('rejects %s', (_, text, message) => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-team-model-agents-'));
  try {
    writeFileSync(join(directory, 'agents.json'), text);
    expect(() => selectModelAgents(['office-absent'], join(directory, 'agents.json'))).toThrow(
      MODEL_SELECTION_MESSAGES[message],
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('registers runners for exactly the registered cases of manifest Agents', () => {
  const cases = Object.entries(MODEL_AGENT_CASES).flatMap(([id, entries]) =>
    entries.map((entry) => `${id}/${entry.case}`),
  );
  expect(new Set(cases)).toEqual(new Set(Object.keys(RUNNERS)));
  const { agents } = JSON.parse(readFileSync(manifest, 'utf8')) as { agents: { id: string }[] };
  const ids = agents.map((agent) => agent.id);
  for (const id of Object.keys(MODEL_AGENT_CASES)) expect(ids).toContain(id);
});

it('runs twenty-four cases: each specialist manual then delegated, office-general manual, its four disabled routes, then the delegation failure last', () => {
  const cases = Object.entries(MODEL_AGENT_CASES).flatMap(([id, entries]) =>
    entries.map((entry) => [`${id}/${entry.case}`, entry.phase]),
  );

  expect(cases).toEqual([
    ['office-writer/manual', 'office-writer-docx'],
    ['office-writer/delegated', 'office-general-delegation'],
    ...[
      'proofreader',
      'minutes',
      'report',
      'event',
      'data',
      'slides',
      'files',
      'knowledge',
    ].flatMap((name) => [
      [`office-${name}/manual`, `office-${name}-manual`],
      [`office-${name}/delegated`, `office-${name}-delegated`],
    ]),
    ['office-general/manual', 'office-general-manual'],
    ...['writer', 'files', 'proofreader', 'all'].map((name) => [
      `office-general/disabled-${name}`,
      `office-general-disabled-${name}`,
    ]),
    ['office-general/delegation-failure', 'office-general-delegation-failure'],
  ]);
});

const SHA = 'a'.repeat(40);
const REF = 'refs/heads/codex/model';

const UNSAFE = [
  ['main', 'refs/heads/codex/model'],
  ['a'.repeat(40), 'refs/pull/1/merge'],
  ['a'.repeat(40), 'refs/heads/main;touch-owned'],
  ['a'.repeat(40), 'refs/heads/codex/model', '--rerun=../foreign'],
  ['a'.repeat(40), 'refs/heads/main', '--rerun=1', 'unexpected'],
  [SHA, REF, '--agents='],
  [SHA, REF, '--agents=office-writer,'],
  [SHA, REF, '--agents=,office-writer'],
  [SHA, REF, '--agents=office-writer,,office-general'],
  [SHA, REF, '--agents=Office-Writer'],
  [SHA, REF, '--agents=office_writer'],
  [SHA, REF, '--agents=../office-writer'],
  [SHA, REF, '--agents', 'office-writer'],
  [SHA, REF, '--agents=office-writer', '--agents=office-general'],
  [SHA, REF, '--rerun=1', '--rerun=2'],
];
// One array parameter per row, so %j titles show the whole argv.
it.each(UNSAFE.map((args) => [args]))(
  'rejects unsafe operator revision/ref arguments before creating authority (%j)',
  (args) => {
    expect(withoutProvisioning(operator, args)).toContain('Usage:');
  },
);

const ACCEPTED = [
  ['--rerun=1'],
  ['--agents=office-writer'],
  ['--agents=office-writer,office-general', '--rerun=1'],
  ['--rerun=1', '--agents=office-writer'],
];
it.each(ACCEPTED.map((options) => [options]))(
  'accepts operator options %j without bypassing reviewed-source availability',
  (options) => {
    const diagnostic = withoutProvisioning(operator, [SHA, REF, ...options]);
    expect(diagnostic).toContain('Reviewed operator source unavailable');
    expect(diagnostic).not.toContain('Usage:');
  },
);

const checkout = fileURLToPath(new URL('../..', import.meta.url));
const verbatim = (...paths: string[]) =>
  Object.fromEntries(paths.map((path) => [path, readFileSync(join(checkout, path), 'utf8')]));
const OWNER = 'scripts/ci-vps-owner.mjs';
const SELECTION = 'scripts/model-agents.mjs';
const MANIFEST = 'plugins/office-agents/agents.json';
const GENERAL = { [MANIFEST]: '{"agents":[{"id":"office-general"}]}' };
const REVIEWED = {
  ...verbatim(OWNER, 'scripts/probe-browser-receipt.mjs', SELECTION),
  ...GENERAL,
};
const BOTH = { [MANIFEST]: '{"agents":[{"id":"office-general"},{"id":"office-writer"}]}' };
// Client, real git and the staged owner run as processes; the operator log settles in ~1s.
const REVIEWED_CASE_TIMEOUT = 30_000;

/** Runs the real client in a temporary reviewed checkout whose PATH is only real git. */
function reviewedClient(
  committed: Record<string, string>,
  workspace: Record<string, string>,
  options = ['--agents=office-writer'],
) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-team-reviewed-')));
  const root = join(parent, 'repo');
  const put = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
  };
  const git = (...args: string[]) => {
    const identity = ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid'];
    const result = spawnSync('/usr/bin/git', [...identity, '-c', 'commit.gpgsign=false', ...args], {
      cwd: root,
      env: { HOME: parent, GIT_CONFIG_NOSYSTEM: '1' },
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    return result.stdout.trim();
  };
  try {
    mkdirSync(join(parent, 'bin'));
    symlinkSync('/usr/bin/git', join(parent, 'bin/git'));
    put(committed);
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'reviewed');
    put(workspace);
    const sha = git('rev-parse', 'HEAD');
    const result = spawnSync(process.execPath, [operator, sha, REF, ...options], {
      cwd: root,
      env: { HOME: parent, TMPDIR: parent, PATH: join(parent, 'bin') },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(result.status).toBe(1);
    const run = join(root, '.run/ci-model');
    const invocations = existsSync(run) ? readdirSync(run).map((name) => join(run, name)) : [];
    const files = invocations.map((directory) => ({
      invocation: basename(directory),
      request: readFileSync(join(directory, 'request.json'), 'utf8'),
      names: readdirSync(directory),
    }));
    return {
      output: `${result.stdout}${result.stderr}`,
      run: existsSync(join(root, '.run')),
      files,
      sha,
      root,
    };
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

it.each([
  [
    'an owner that differs from this checkout',
    { [OWNER]: '// another reviewed owner\n' },
    {},
    'Reviewed operator source differs from this checkout; --agents needs a checkout of the reviewed SHA',
  ],
  [
    'a reviewed SHA without a committed manifest',
    verbatim(OWNER, SELECTION),
    { [MANIFEST]: '{"agents":[{"id":"office-writer"}]}' },
    'Reviewed Agent selection unavailable',
  ],
  [
    'a reviewed SHA without the selection module',
    { ...verbatim(OWNER), ...GENERAL },
    {},
    'Reviewed Agent selection unavailable',
  ],
])(
  'rejects --agents for %s before creating any invocation directory',
  (_, committed, workspace, message) => {
    const result = reviewedClient(committed, workspace);
    expect(result.output).toContain(message);
    expect(result.run).toBe(false);
  },
  REVIEWED_CASE_TIMEOUT,
);

it(
  'stages the reviewed SHA selection files that the staged owner rejects before preparation',
  () => {
    const result = reviewedClient(REVIEWED, BOTH);
    expect(result.output).toContain(MODEL_SELECTION_MESSAGES.unknownAgent);
    expect(result.files).toHaveLength(1);
    expect(result.files[0]?.request).toContain('"agents":["office-writer"]');
    expect(result.files[0]?.names).not.toContain('result.json');
    expect(result.files[0]?.names).not.toContain('invocation.json');
  },
  REVIEWED_CASE_TIMEOUT,
);

it(
  'keeps the flagless request bytes and stages no selection before reaching preparation',
  () => {
    const result = reviewedClient(REVIEWED, BOTH, []);
    const [invocation] = result.files;
    // Offline: the owner fails at the absent gh after git rev-parse and still writes result.json.
    expect(invocation?.names).toContain('result.json');
    expect(invocation?.request).toBe(
      JSON.stringify({
        invocation: invocation?.invocation,
        sha: result.sha,
        ref: REF,
        repositoryRoot: result.root,
      }),
    );
    expect(invocation?.names).not.toContain('model-agents.mjs');
    expect(invocation?.names).not.toContain('agents.json');
  },
  REVIEWED_CASE_TIMEOUT,
);
