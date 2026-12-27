// Fake docker/pnpm/gh/systemctl/ip/df for the VPS lane and offline-pack tests (vps-lane-fixture.ts).
// Shims call `node vps-lane-fake.mjs <state> <tool> ...`. Every call is appended to
// <state>/calls.log as `tool\x1farg\x1farg...`; answers come only from <state>/scenario.json,
// so no real Docker Engine, GitHub or host is ever reached.
import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const [state, tool, ...args] = process.argv.slice(2);
appendFileSync(join(state, 'calls.log'), `${[tool, ...args].join('\x1f')}\n`);
const scenario = JSON.parse(readFileSync(join(state, 'scenario.json'), 'utf8'));
const host = () =>
  existsSync(join(state, 'custody-started'))
    ? scenario.hostAfter
    : (existsSync(join(state, 'uploaded')) && scenario.hostUploaded) || scenario.hostBefore;
const out = (text) => process.stdout.write(text);
const fail = (message, code = 1) => {
  process.stderr.write(`${message}\n`);
  process.exitCode = code;
};
const lines = (values) => out(values.map((value) => `${value}\n`).join(''));
const json = (file) => JSON.parse(readFileSync(join(state, file), 'utf8'));
const save = (file, value) => writeFileSync(join(state, file), JSON.stringify(value));

/** Pops the next scripted answer; the last one repeats. */
function next(name, values) {
  const file = join(state, `${name}.index`);
  const index = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;
  writeFileSync(file, String(index + 1));
  return values[Math.min(index, values.length - 1)];
}

// buildx takes its role from the -f Dockerfile and needs it and ../source.tar relative to its
// cwd, so only the extracted source/ works; later calls find the image by its tag.
const DOCKERFILES = {
  'platform/Dockerfile': 'platform',
  'images/dsh-user/Dockerfile': 'user',
  'images/browser-verification/Dockerfile': 'browser',
};
const imageFile = (tag) => join(state, 'images', encodeURIComponent(tag));

// `scenario.buildHold` blocks its role's build, after writing <state>/build-held, for up to 20 s.
// SIGTERM writes <state>/build-terminated; like a late `--load`, the tag then appears once the lane
// removed its build directory, <state>/build-release appears or `linger` seconds pass.
function holdBuild(tag, role, linger) {
  const load = () => writeFileSync(imageFile(tag), role);
  writeFileSync(join(state, 'build-held'), '');
  const held = setTimeout(load, 20_000);
  process.once('SIGTERM', () => {
    clearTimeout(held);
    writeFileSync(join(state, 'build-terminated'), '');
    const end = Date.now() + linger * 1000;
    const release = () => !existsSync('../source.tar') || existsSync(join(state, 'build-release'));
    const timer = setInterval(() => {
      if (!release() && Date.now() < end) return;
      clearInterval(timer);
      load();
      writeFileSync(join(state, 'build-closed'), '');
      process.exit(143);
    }, 20);
  });
}

function localDocker() {
  const tag = args.at(-1) ?? '';
  if (args[0] === 'buildx') {
    const dockerfile = args[args.indexOf('-f') + 1] ?? '';
    const role = DOCKERFILES[dockerfile];
    if (!role || !existsSync(dockerfile) || !existsSync('../source.tar'))
      return fail(`ERROR: no ${dockerfile} and ../source.tar in ${process.cwd()}`);
    if (scenario.buildFail === role) return fail('ERROR: failed to solve: exit code 1');
    mkdirSync(join(state, 'images'), { recursive: true });
    const built = args[args.indexOf('-t') + 1];
    const { buildHold } = scenario;
    if (buildHold?.role === role) return holdBuild(built, role, buildHold.linger);
    return writeFileSync(imageFile(built), role);
  }
  if (!existsSync(imageFile(tag))) return fail(`Error: No such image: ${tag}`);
  if (args[0] === 'save') {
    copyFileSync(scenario.oci[readFileSync(imageFile(tag), 'utf8')], args[args.indexOf('-o') + 1]);
    return undefined;
  }
  if (args[0] === 'image' && args[1] === 'inspect') {
    const id = createHash('sha256').update(tag).digest('hex');
    return out(`sha256:${id}|linux/amd64\n`);
  }
  rmSync(imageFile(tag));
  return out(`Untagged: ${tag}\n`);
}

/** The offline package's Document Server calls; `pull <name>@<digest>` records no tag. */
function documentServerDocker() {
  const ref = args.at(-1) ?? '';
  if (args[0] === 'pull') {
    if (scenario.pullFail) return fail('Error response from daemon: pull access denied');
    mkdirSync(join(state, 'images'), { recursive: true });
    return writeFileSync(imageFile(ref), 'documentserver');
  }
  if (scenario.claimOnRepoDigests) {
    mkdirSync(scenario.claimOnRepoDigests, { recursive: true });
    writeFileSync(join(scenario.claimOnRepoDigests, 'sentinel'), 'other process');
  }
  if (!existsSync(imageFile(ref))) return fail(`Error: No such image: ${ref}`);
  return out(`${JSON.stringify(scenario.repoDigests?.[ref] ?? [])}\n`);
}

function remoteDocker() {
  const view = host();
  const listing = {
    'ps -a --format {{.ID}} {{.Names}}': view.containers.map((c) => `${c.id} ${c.name}`),
    'ps -a --format {{.Names}}': view.containers.map((c) => c.name),
    'volume ls --format {{.Name}}': view.volumes,
    'network ls --format {{.Name}}': view.networks,
    'image ls --format {{.Repository}}:{{.Tag}}': view.images,
    'image ls -q --filter label=dsh-team.test-run': view.labelledImages,
  }[args.join(' ')];
  if (listing) return lines(listing);
  if (args[0] === 'inspect') {
    const container = view.containers.find((c) => c.id === args.at(-1));
    return container ? out(`${container.detail}\n`) : fail('Error: No such object');
  }
  // Docker names an untagged image's absence as <name>:latest.
  const name = args.at(-1);
  const absent = args[0] === 'image' && !name.includes(':') ? `${name}:latest` : name;
  if (args[1] === 'inspect')
    return view.present.includes(name)
      ? out('[{}]\n')
      : fail(view.inspectErrors?.[name] ?? `Error: No such ${args[0]}: ${absent}`);
  return fail(`fake docker: unexpected ${args.join(' ')}`, 97);
}

function docker() {
  // The lane's and the offline package's own image calls; the host observer only lists, inspects
  // by name or by ID.
  const own = `${args[0]} ${args[1]}`;
  const local =
    ['buildx', 'save', 'pull'].includes(args[0]) ||
    own === 'image rm' ||
    (own === 'image inspect' && args[2] === '--format');
  if (!local) return remoteDocker();
  const documentServer = args[0] === 'pull' || args[3] === '{{json .RepoDigests}}';
  return documentServer ? documentServerDocker() : localDocker();
}

function registration(target, runId) {
  const ownership = { 'dsh-team.test-run': runId };
  return JSON.stringify({ runId, target: { ownership, ...target } }) + '\n';
}

function custody() {
  const [operation, identity] = args.slice(2);
  if (operation === 'start') {
    const invocation = randomUUID();
    const directory = join(homedir(), '.local/share/dsh-team/docker-verification', invocation);
    mkdirSync(directory, { recursive: true });
    const raw = join(state, 'custody.jsonl');
    const journal = join(directory, 'resources.jsonl');
    if (existsSync(join(state, 'journal-directory'))) mkdirSync(journal);
    else if (existsSync(raw)) copyFileSync(raw, journal);
    else writeFileSync(journal, scenario.targets.map((t) => registration(t, invocation)).join(''));
    save('custody-start-env.json', {
      names: Object.keys(process.env).sort(),
      images: process.env.DSH_TEAM_VERIFICATION_IMAGES,
      cwd: process.cwd(),
    });
    writeFileSync(join(state, 'custody-started'), invocation);
    const owner = { pid: 1, birth: 'linux:1:1' };
    return out(`${JSON.stringify({ invocation, head: identity, directory, owner })}\n`);
  }
  const invocation = readFileSync(join(state, 'custody-started'), 'utf8');
  if (identity !== invocation) return fail('unknown invocation');
  if (operation === 'logs')
    return scenario.logsFail
      ? fail('Trusted Docker output authority incomplete')
      : out(scenario.stdout);
  const status = next('status', scenario.statuses);
  if (status === 'fail') return fail('Trusted Docker custody operation failed');
  return out(`${JSON.stringify({ invocation, root: process.cwd(), ...status })}\n`);
}

/** A `scenario.hang` step stays for its seconds; on SIGTERM it winds down cleanly, exit 0. */
function hang(step) {
  const seconds = scenario.hang?.[step];
  if (!seconds) return;
  process.once('SIGTERM', () => process.exit(0));
  writeFileSync(join(state, 'hanging'), '');
  setTimeout(() => undefined, seconds * 1000);
}

/**
 * The offline step, `exec node scripts/verify-browser-runtime.mjs offline <reporter options>`:
 * records its argv and package variable, prints the model key it was given, and writes
 * `scenario.offlineReport` (vitest JSON reporter shape; a string is written as is) to the
 * `--outputFile.json` path; no report when absent.
 */
function offlineStep() {
  const { DSH_TEAM_OFFLINE_PACKAGES: packages, DMXAPI_KEY: key } = process.env;
  save('offline-run.json', { args, packages, cwd: process.cwd() });
  out(`model key ${String(key)}\n`);
  if (scenario.capacitySamples) {
    const lane = JSON.parse(readFileSync('../lane.json', 'utf8'));
    const pkg = JSON.parse(readFileSync(packages, 'utf8')).new;
    const manifestSha256 = createHash('sha256')
      .update(readFileSync(join(pkg, 'manifest.sha256')))
      .digest('hex');
    writeFileSync(
      '../test-offline-capacity.json',
      JSON.stringify({
        head: lane.head,
        label: lane.label,
        manifestSha256,
        samples: scenario.capacitySamples,
      }),
    );
  }
  const report = scenario.offlineReport;
  const output = args.find((value) => value.startsWith('--outputFile.json='))?.slice(18);
  if (report === undefined || output === undefined) return;
  const results = (rows) =>
    rows.map(({ file, statuses }) => ({
      name: join(process.cwd(), file),
      status: statuses.includes('failed') ? 'failed' : 'passed',
      assertionResults: statuses.map((status) => ({ status, title: status })),
    }));
  const text =
    typeof report === 'string' ? report : JSON.stringify({ testResults: results(report) });
  writeFileSync(join(process.cwd(), output), text);
}

const JOURNALS = { 'test:deploy': 'deployTargets', 'test:offline': 'offlineTargets' };

function pnpm() {
  if (args[0] === '--silent' && args[1] === 'verify:docker') return custody();
  const step = args[0] === 'exec' ? `test:${args[3]}` : args[0];
  const journal = process.env.DSH_TEAM_CI_RESOURCE_JOURNAL;
  if (JOURNALS[step] && journal)
    for (const target of scenario[JOURNALS[step]] ?? [])
      appendFileSync(journal, registration(target, randomUUID()));
  save(`pnpm-${step.replace(':', '-')}-env.json`, Object.keys(process.env).sort());
  if (step === 'test:offline') offlineStep();
  out(scenario.output?.[step] ?? `${step} done\n`);
  process.stderr.write(scenario.errput?.[step] ?? '');
  process.exitCode = scenario.exits?.[step] ?? 0;
  hang(step);
  return undefined;
}

function systemctl() {
  const text = args.join(' ');
  if (text === 'show docker.service --property=MainPID --value')
    return out(`${host().daemonPid}\n`);
  if (text.startsWith('--user list-units')) return lines(host().activeUnits);
  if (text.startsWith('--user show -p SubState --value ')) {
    const file = join(state, 'units', args.at(-1));
    return out(`${existsSync(file) ? readFileSync(file, 'utf8').trim() : 'dead'}\n`);
  }
  return fail(`fake systemctl: unexpected ${text}`, 97);
}

function ghApi() {
  const gh = json('gh.json');
  if (args[1] === 'user') return out(`${gh.login}\n`);
  if (gh.failStatus > 0) {
    save('gh.json', { ...gh, failStatus: gh.failStatus - 1 });
    return fail('HTTP 502: Bad Gateway');
  }
  const field = (name) =>
    args.find((value) => value.startsWith(`${name}=`))?.slice(name.length + 1);
  const status = {
    sha: args
      .find((value) => value.includes('/statuses/'))
      ?.split('/')
      .at(-1),
    state: field('state'),
    context: field('context'),
    description: field('description'),
    creator: { login: gh.login },
  };
  save('gh.json', { ...gh, statuses: [status, ...gh.statuses] });
  return out(`${JSON.stringify(status)}\n`);
}

function gh() {
  const gh = json('gh.json');
  const command = `${args[0]} ${args[1]}`;
  if (args[0] === 'api') return ghApi();
  if (command === 'pr view')
    return out(`${JSON.stringify({ headRefOid: gh.head, body: gh.body })}\n`);
  if (command === 'pr edit') {
    if (gh.failEdit > 0) {
      save('gh.json', { ...gh, failEdit: gh.failEdit - 1 });
      return fail('GraphQL: Something went wrong');
    }
    return save('gh.json', { ...gh, body: readFileSync(0, 'utf8'), edits: gh.edits + 1 });
  }
  if (command === 'run list') {
    const head = args[args.indexOf('--commit') + 1];
    return out(`${JSON.stringify(gh.runs.filter((run) => run.headSha === head))}\n`);
  }
  if (command === 'run rerun') return out(`Requested rerun of run ${args[2]}\n`);
  return fail(`fake gh: unexpected ${args.join(' ')}`, 97);
}

/** `df -Pk <path>` in POSIX format; 1 TiB with half free unless the scenario says otherwise. */
function df() {
  if (args.length !== 2 || args[0] !== '-Pk')
    return fail(`fake df: unexpected ${args.join(' ')}`, 97);
  const { sizeKiB, availableKiB } = scenario.disk ?? { sizeKiB: 2 ** 30, availableKiB: 2 ** 29 };
  const used = sizeKiB - availableKiB;
  return out(
    `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/vda1 ${sizeKiB} ${used} ${availableKiB} ${Math.ceil((100 * used) / sizeKiB)}% /\n`,
  );
}

const tools = {
  df,
  docker,
  pnpm,
  systemctl,
  gh,
  ip: () => out(`${JSON.stringify([host().docker0])}\n`),
};
tools[tool]();
