import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { chmod, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { FONT, imagesJson } from './deploy-package-fixture.ts';
import {
  DOCUMENT_SERVER as DS,
  LANE_MS,
  PIN,
  ROLE_ARGS,
  contextsAsSet,
  createLane,
  dockerCalls,
  isLocalImageCall,
  packageImages,
} from './vps-lane-fixture.ts';
import type { ArchiveShape, Lane, LaneOptions, Scenario } from './vps-lane-fixture.ts';

const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));
const SUBFONT = 'assets/fonts/sub/b.otf';
const ENTRY = 'scripts/capacity.mjs';
const SUPPORT = 'scripts/capacity-interface.mjs';
// Design decision 16's tree through 41.1, with the fixture's two synthetic fonts.
const TREE = [
  '.env.example',
  FONT,
  SUBFONT,
  'deploy/backup.sh',
  'deploy/compose.yml',
  'deploy/document-server-command.conf',
  'deploy/import.sh',
  'deploy/install.sh',
  'deploy/restore.sh',
  'deploy/rollback.sh',
  'deploy/upgrade.sh',
  'docs/CAPACITY_REPORT.md',
  'docs/DEPLOY.md',
  'docs/INSTALL.md',
  'docs/INTRANET_CHECKLIST.md',
  'images.json',
  'images/documentserver.tar',
  'images/platform.tar',
  'images/user.tar',
  'manifest.sha256',
  ENTRY,
];
// The package's source files, committed into the fixture repository with their real bytes.
const FILES = TREE.filter((path) => !/^(assets\/|images|manifest\.sha256$)/.test(path));
const PACKAGE_FILES = Object.fromEntries(
  FILES.map((path) => [path, readFileSync(join(REPOSITORY, path))]),
);
const SOURCES: Record<string, Buffer> = {
  ...PACKAGE_FILES,
  [SUPPORT]: readFileSync(join(REPOSITORY, SUPPORT)),
};
const DIRECTORIES = [
  '',
  'assets',
  'assets/fonts',
  'assets/fonts/sub',
  'deploy',
  'docs',
  'images',
  'scripts',
];
const EXECUTABLES = [
  'deploy/backup.sh',
  'deploy/import.sh',
  'deploy/install.sh',
  'deploy/restore.sh',
  'deploy/rollback.sh',
  'deploy/upgrade.sh',
];
const lanes: Lane[] = [];

afterEach(async () => {
  for (const lane of lanes.splice(0)) await lane.cleanup();
});

interface Setup {
  options?: LaneOptions;
  documentServer?: ArchiveShape;
  change?: (scenario: Scenario) => void;
}

/** A fixture repository holding the package sources and synthetic fonts, never licensed ones. */
async function fixture({ options = {}, documentServer, change }: Setup = {}) {
  const lane = await createLane({ files: SOURCES, ...options });
  lanes.push(lane);
  await mkdir(join(lane.repo, 'assets/fonts/sub'), { recursive: true });
  await writeFile(join(lane.repo, FONT), 'synthetic font one');
  await chmod(join(lane.repo, FONT), 0o600);
  await writeFile(join(lane.repo, SUBFONT), 'synthetic font two');
  const digests = await packageImages(lane, documentServer);
  if (change) await lane.scenario(change);
  // git reports the resolved path (/private/var/... on macOS), and so does every message.
  const out = join(realpathSync(lane.repo), '.run/offline-pack');
  const sha12 = lane.sha.slice(0, 12);
  const pkg = join(out, `dsh-team-${sha12}`);
  const tags = {
    platform: `dsh-team-platform:${sha12}`,
    user: `dsh-team-user:${sha12}`,
    documentserver: DS,
  };
  return { lane, digests, out, pkg, work: `${pkg}.work`, sha12, tags };
}
type World = Awaited<ReturnType<typeof fixture>>;

const pack = (world: World, args = [world.lane.sha], umask?: string) =>
  world.lane.lane('offline:pack', args, umask);
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const tree = (directory: string) =>
  existsSync(directory) ? readdirSync(directory, { recursive: true }).map(String).sort() : [];
/** Each path below `directory` with its file's content; a directory maps to '/'. */
function contents(directory: string) {
  return Object.fromEntries(
    tree(directory).map((path) => {
      const full = join(directory, path);
      return [path, statSync(full).isDirectory() ? '/' : readFileSync(full, 'utf8')];
    }),
  );
}
/** The fake's local image records: reference to role. */
const records = (lane: Lane) =>
  Object.fromEntries(
    Object.entries(contents(join(lane.state, 'images'))).map(([name, role]) => [
      decodeURIComponent(name),
      role,
    ]),
  );
/** Every docker call, each required to be a local image call: never a tag, rmi or other call. */
function localCalls(lane: Lane) {
  const calls = dockerCalls(lane);
  expect(calls.filter((args) => !isLocalImageCall(args))).toEqual([]);
  return calls;
}
const verbs = (lane: Lane) => localCalls(lane).map((args) => args.slice(0, 2).join(' '));

it(
  'packs a commit, not the working tree, into a package that its own import script accepts',
  async () => {
    const world = await fixture();
    const { lane, pkg, tags } = world;
    await writeFile(join(lane.repo, 'deploy/compose.yml'), 'services: {}\n');
    await writeFile(join(lane.repo, 'deploy/import.sh'), 'exit 1\n');
    await writeFile(join(lane.repo, 'docs/CAPACITY_REPORT.md'), 'local measurements\n');
    await writeFile(join(lane.repo, 'docs/INTRANET_CHECKLIST.md'), 'local acceptance notes\n');
    await writeFile(join(lane.repo, ENTRY), 'modified entry');
    await writeFile(join(lane.repo, SUPPORT), 'modified interface');
    const before = records(lane);

    const result = await pack(world, [lane.sha], '077');

    expect(result).toEqual({
      status: 0,
      stderr: '',
      stdout:
        `offline-pack: pull onlyoffice/documentserver@${PIN}\n` +
        `offline-pack: build images from ${lane.sha}\noffline-pack: wrote ${pkg}\n`,
    });
    expect(readdirSync(world.out)).toEqual([`dsh-team-${world.sha12}`]);
    expect(tree(pkg)).toEqual([...DIRECTORIES.slice(1), ...TREE].sort());
    for (const path of FILES) {
      const actual = readFileSync(join(pkg, path));
      if (path === ENTRY) {
        const source = readFileSync(join(REPOSITORY, ENTRY), 'utf8');
        const helper = readFileSync(join(REPOSITORY, SUPPORT), 'utf8');
        const body = helper.slice(0, helper.lastIndexOf('export {'));
        const prefix = source.slice(0, source.indexOf('import {\n  API,'));
        const suffix = source.slice(source.indexOf('export { exchange,'));
        expect(actual.equals(Buffer.from(prefix + body + suffix))).toBe(true);
        const isolated = join(lane.local, 'isolated');
        await mkdir(isolated);
        await writeFile(join(isolated, 'capacity.mjs'), actual);
        const probe = spawnSync(
          process.execPath,
          ['capacity.mjs', '--levels', '3', '--record', 'unused', '--crash'],
          { cwd: isolated, env: {}, encoding: 'utf8' },
        );
        expect([probe.status, probe.stderr]).toEqual([1, '']);
        expect(JSON.parse(probe.stdout)).toMatchObject({
          complete: false,
          reason: 'interactive-terminal-required',
        });
        expect(tree(isolated)).toEqual(['capacity.mjs']);
      } else expect(actual).toEqual(SOURCES[path]);
    }
    for (const path of [FONT, SUBFONT])
      expect(readFileSync(join(pkg, path))).toEqual(readFileSync(join(lane.repo, path)));
    const { oci } = JSON.parse(readFileSync(join(lane.state, 'scenario.json'), 'utf8')) as Scenario;
    for (const role of ['platform', 'user', 'documentserver'])
      expect(readFileSync(join(pkg, `images/${role}.tar`))).toEqual(readFileSync(oci[role] ?? ''));
    expect(statSync(join(lane.repo, FONT)).mode & 0o777).toBe(0o600);
    const modes = (paths: string[]) => paths.map((path) => statSync(join(pkg, path)).mode & 0o777);
    expect(modes([...DIRECTORIES, ...EXECUTABLES])).toEqual(Array(14).fill(0o755));
    expect(modes(TREE.filter((path) => !EXECUTABLES.includes(path)))).toEqual(
      Array(15).fill(0o644),
    );
    expect(readFileSync(join(pkg, 'images.json'), 'utf8')).toBe(imagesJson(tags, world.digests));
    const listed = TREE.filter((path) => path !== 'manifest.sha256')
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
      .map((path) => `${sha256(readFileSync(join(pkg, path)))}  ${path}\n`);
    expect(readFileSync(join(pkg, 'manifest.sha256'), 'utf8')).toBe(listed.join(''));
    const verify = spawnSync('/bin/sh', [join(pkg, 'deploy/import.sh'), '--verify-only', pkg], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
    });
    expect([verify.status, verify.stderr]).toEqual([0, '']);

    const calls = localCalls(lane);
    const stage = join(world.work, `dsh-team-${world.sha12}`);
    expect(calls.slice(0, 5)).toEqual([
      ['image', 'inspect', '--format', '{{.Id}}', tags.platform],
      ['image', 'inspect', '--format', '{{.Id}}', tags.user],
      ['image', 'inspect', '--format', '{{json .RepoDigests}}', DS],
      ['pull', '--platform', 'linux/amd64', `onlyoffice/documentserver@${PIN}`],
      ['save', '--platform', 'linux/amd64', '-o', join(stage, 'images/documentserver.tar'), DS],
    ]);
    const build = (role: 'platform' | 'user') => [
      ...['buildx', 'build', '--platform', 'linux/amd64', '--load', '--progress=plain'],
      ...['--label', `dsh-team.source-sha=${lane.sha}`, '-t', tags[role]],
      ...(ROLE_ARGS[role] ?? []),
    ];
    expect(calls.slice(5, 7).map(contextsAsSet).sort()).toEqual(
      [build('platform'), build('user')].map(contextsAsSet).sort(),
    );
    const inspect = '{{.Id}}|{{.Os}}/{{.Architecture}}';
    expect(calls.slice(7)).toEqual([
      ['image', 'inspect', '--format', inspect, tags.platform],
      ['save', '--platform', 'linux/amd64', '-o', '../platform-image.tar', tags.platform],
      ['image', 'inspect', '--format', inspect, tags.user],
      ['save', '--platform', 'linux/amd64', '-o', '../user-image.tar', tags.user],
      ['image', 'rm', tags.platform],
      ['image', 'rm', tags.user],
    ]);
    expect(records(lane)).toEqual({
      ...before,
      [`onlyoffice/documentserver@${PIN}`]: 'documentserver',
    });
  },
  LANE_MS,
);

const USAGE = 'usage: pnpm offline:pack <sha>';
const FULL = 'the argument must be a full 40-character lowercase commit sha';
const FONTS = 'assets/fonts directory missing or has no font file';
const OTHER = 'e'.repeat(40);
const none = () => Promise.resolve();
const sha = (world: World) => [world.lane.sha];
const keep = async (directory: string) => {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'keep'), 'operator');
};
const noFonts = (world: World) => rm(join(world.lane.repo, 'assets/fonts'), { recursive: true });
const exists = (key: 'pkg' | 'work') => (world: World) => `${world[key]} exists; remove it first`;
const record = (world: World, ref: string) =>
  join(world.lane.state, 'images', encodeURIComponent(ref));
const local = (role: 'platform' | 'user') => (world: World) =>
  writeFile(record(world, world.tags[role]), role);
const isLocal = (role: 'platform' | 'user') => (world: World) =>
  `${world.tags[role]} is already a local image; remove it first`;
const readmeOnly = async (world: World) => {
  await noFonts(world);
  await keep(join(world.lane.repo, 'assets/fonts'));
  await writeFile(join(world.lane.repo, 'assets/fonts/README.txt'), 'fonts go here');
};
const link = (world: World) => symlink('b.otf', join(world.lane.repo, 'assets/fonts/sub/l.ttf'));
const noDs = (world: World) => rm(record(world, DS));
const unpinned = (world: World) =>
  world.lane.scenario((scenario) => {
    scenario.repoDigests = { [DS]: [`onlyoffice/documentserver@sha256:${'a'.repeat(64)}`] };
  });
const LINK = 'not a regular file: assets/fonts/sub/l.ttf';
const NO_DS = `${DS} is not local; docker pull ${DS} first`;
const UNPINNED = `local ${DS} is not ${PIN}; it is left unchanged`;
type Of<T> = T | ((world: World) => T);
const of = <T>(value: Of<T>, world: World) =>
  typeof value === 'function' ? (value as (world: World) => T)(world) : value;

it.each<[string, (world: World) => Promise<unknown>, Of<string[]>, number, Of<string>]>([
  ['no argument', none, [], 2, USAGE],
  ['two arguments', none, (world) => [world.lane.sha, world.lane.sha], 2, USAGE],
  ['a 7-character sha', none, (world) => [world.lane.sha.slice(0, 7)], 2, FULL],
  ['a branch name', none, ['main'], 2, FULL],
  ['an uppercase sha', none, (world) => [world.lane.sha.toUpperCase()], 2, FULL],
  ['no commit', none, [OTHER], 1, `${OTHER} is not a commit in this repository`],
  ['no font directory', noFonts, sha, 1, FONTS],
  ['only README.txt in the font directory', readmeOnly, sha, 1, FONTS],
  ['a symbolic link among the fonts', link, sha, 1, LINK],
  ['an existing package directory', (world) => keep(world.pkg), sha, 1, exists('pkg')],
  ['an existing work directory', (world) => keep(world.work), sha, 1, exists('work')],
  ['a local dsh-team-platform tag', local('platform'), sha, 1, isLocal('platform')],
  ['a local dsh-team-user tag', local('user'), sha, 1, isLocal('user')],
  ['no local Document Server tag', noDs, sha, 1, NO_DS],
  ['a local Document Server tag without the pin', unpinned, sha, 1, UNPINNED],
])(
  'refuses %s before any write, pull or build',
  async (_name, arrange, args, status, message) => {
    const world = await fixture();
    await arrange(world);
    const [recorded, written] = [records(world.lane), contents(world.out)];

    const result = await pack(world, of(args, world));

    expect(result).toEqual({ status, stdout: '', stderr: `offline-pack: ${of(message, world)}\n` });
    expect(verbs(world.lane).filter((verb) => !verb.startsWith('image inspect'))).toEqual([]);
    expect(records(world.lane)).toEqual(recorded);
    expect(contents(world.out)).toEqual(written);
  },
  LANE_MS,
);

const exactly = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\n$`);
const archive = (reason: string) => exactly(`offline-pack: images/documentserver.tar: ${reason}`);
const withoutDeployDoc = { ...SOURCES };
delete withoutDeployDoc['docs/DEPLOY.md'];
const withoutReport = { ...SOURCES };
delete withoutReport['docs/CAPACITY_REPORT.md'];
const withoutChecklist = { ...SOURCES };
delete withoutChecklist['docs/INTRANET_CHECKLIST.md'];
const patched = (patch: Partial<Scenario>): Setup => ({
  change: (scenario) => Object.assign(scenario, patch),
});
const refusing = { ...SOURCES, 'deploy/import.sh': "printf 'import: refused\\n' >&2; exit 1\n" };
const BUILD = ['buildx build'];
// From <stage>/deploy, six levels up is the lane's local directory: outside the package and repo.
const withoutCompose = { ...SOURCES };
delete withoutCompose['deploy/compose.yml'];
const linked = {
  files: withoutCompose,
  links: { 'deploy/compose.yml': '../../../../../../outside' },
};

it.each<[string, Setup, RegExp, string[]]>([
  [
    'a commit without docs/INTRANET_CHECKLIST.md',
    { options: { files: withoutChecklist } },
    /^offline-pack: git archive failed: [^\n]*docs\/INTRANET_CHECKLIST\.md/,
    ['pull --platform', ...BUILD],
  ],
  [
    'a commit without docs/CAPACITY_REPORT.md',
    { options: { files: withoutReport } },
    /^offline-pack: git archive failed: [^\n]*docs\/CAPACITY_REPORT\.md/,
    ['pull --platform', ...BUILD],
  ],
  [
    'a commit without docs/DEPLOY.md',
    { options: { files: withoutDeployDoc } },
    /^offline-pack: git archive failed: [^\n]*docs\/DEPLOY\.md/,
    ['pull --platform', ...BUILD],
  ],
  [
    'a failed Document Server pull',
    patched({ pullFail: true }),
    /^offline-pack: docker pull failed: /,
    BUILD,
  ],
  [
    'a build input not world-readable',
    { options: { tarUmask: '0077' } },
    /^offline-pack: build input not world-readable: source\//,
    BUILD,
  ],
  [
    'a failed user image build',
    patched({ buildFail: 'user' }),
    /^offline-pack: image build failed: user\nERROR: failed to solve: exit code 1\n/,
    [],
  ],
  [
    'an arm64 Document Server archive',
    { documentServer: { architecture: 'arm64' } },
    archive('image is linux/arm64, not linux/amd64'),
    BUILD,
  ],
  [
    'a Document Server archive tagged otherwise',
    { documentServer: { tag: 'onlyoffice/documentserver:9.3.0' } },
    archive(`manifest.json must tag exactly ${DS}`),
    BUILD,
  ],
  [
    'a Document Server archive naming another image',
    { documentServer: { name: 'docker.io/onlyoffice/documentserver:9.3.0' } },
    archive(`index.json does not name docker.io/${DS}`),
    BUILD,
  ],
  [
    'a Document Server archive with two image manifests',
    { documentServer: { twoImages: true } },
    archive('index.json must name exactly one image manifest'),
    BUILD,
  ],
  [
    'a package whose import script refuses it',
    { options: { files: refusing } },
    /^import: refused\noffline-pack: deploy\/import\.sh --verify-only refused the package\n$/,
    [],
  ],
  [
    'a committed symbolic link, without touching its target',
    { options: linked },
    /^import: not a regular file: deploy\/compose\.yml\noffline-pack: deploy\/import\.sh --verify-only refused the package\n$/,
    [],
  ],
])(
  'refuses %s after the claim and leaves no package or work directory',
  async (_name, setup, stderr, absent) => {
    const world = await fixture(setup);
    const outside = join(world.lane.local, 'outside');
    await writeFile(outside, 'not the package', { mode: 0o600 });

    const result = await pack(world);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(stderr);
    expect(readdirSync(world.out)).toEqual([]);
    const after = records(world.lane);
    expect(Object.keys(after).filter((ref) => ref.startsWith('dsh-team-'))).toEqual([]);
    expect(after[DS]).toBe('documentserver');
    expect(statSync(outside).mode & 0o777).toBe(0o600);
    const called = verbs(world.lane);
    for (const verb of absent) expect(called).not.toContain(verb);
  },
  LANE_MS,
);

it(
  'leaves a work directory another process claimed after the checks',
  async () => {
    const world = await fixture();
    await world.lane.scenario((scenario) => {
      scenario.claimOnRepoDigests = world.work;
    });

    const result = await pack(world);

    expect(result).toEqual({
      status: 1,
      stdout: '',
      stderr: `offline-pack: ${world.work} was claimed concurrently\n`,
    });
    expect(readFileSync(join(world.work, 'sentinel'), 'utf8')).toBe('other process');
    expect(readdirSync(world.out)).toEqual([`dsh-team-${world.sha12}.work`]);
    expect(verbs(world.lane)).not.toContain('pull --platform');
  },
  LANE_MS,
);

const SPLIT =
  "import { measurement } from './capacity-interface.mjs';\nexport const units = measurement;\n";
const SENTINEL = "throw new Error('archived code ran during packing');\n";
const HELPER = 'const measurement = 3;\n' + SENTINEL + 'export { measurement };\n';

it(
  'assembles exactly the committed capacity sources without evaluating either module',
  async () => {
    const world = await fixture({
      options: { files: { ...SOURCES, [ENTRY]: SPLIT, [SUPPORT]: HELPER } },
    });
    await writeFile(join(world.lane.repo, ENTRY), 'unexpected');
    await writeFile(join(world.lane.repo, SUPPORT), 'unexpected');
    expect((await pack(world)).status).toBe(0);
    expect(readFileSync(join(world.pkg, ENTRY), 'utf8')).toBe(
      'const measurement = 3;\n' + SENTINEL + 'export const units = measurement;\n',
    );
    expect(existsSync(join(world.pkg, SUPPORT))).toBe(false);
  },
  LANE_MS,
);

it.each<[string, Partial<LaneOptions>]>([
  ['missing module', {}],
  ['helper link', { links: { [SUPPORT]: '../outside' } }],
  ['missing export', { files: { [SUPPORT]: 'const measurement = 3;\n' } }],
  ['mismatched export', { files: { [SUPPORT]: 'const other = 3;\nexport { other };\n' } }],
  ['syntax error', { files: { [SUPPORT]: 'const measurement = ;\nexport { measurement };\n' } }],
  ['unexpected dependency', { files: { [SUPPORT]: "import './other.mjs';\n" + HELPER } }],
  ['outside module', { files: { [ENTRY]: "import '../other.mjs';\n" } }],
  [
    'dynamic import in one file',
    { files: { [ENTRY]: "export const load = () => import('./extra.mjs');\n" } },
  ],
  [
    'dynamic import with computed path',
    { files: { [ENTRY]: 'export const load = path => import  \n (path);\n' } },
  ],
  [
    'dynamic import with intervening comments',
    {
      files: {
        [ENTRY]: 'export const load = path => import /* before */ // name\n /* after */ (path);\n',
      },
    },
  ],
  [
    'dynamic import in split entry',
    {
      files: {
        [ENTRY]: SPLIT + "export const load = () => import('./extra.mjs');\n",
        [SUPPORT]: HELPER,
      },
    },
  ],
  [
    'dynamic import in split interface',
    { files: { [SUPPORT]: 'const load = path => import/**/ (path);\n' + HELPER } },
  ],
])(
  'does not publish a broken capacity entry on %s',
  async (_, overrides) => {
    const files = { ...PACKAGE_FILES, [ENTRY]: SPLIT, ...overrides.files };
    const world = await fixture({ options: { ...overrides, files } });
    const result = await pack(world);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('capacity');
    expect(verbs(world.lane)).not.toContain('pull --platform');
    expect(readdirSync(world.out)).toEqual([]);
  },
  LANE_MS,
);

it(
  'preserves the exact original single-file capacity script from pre-split commits',
  async () => {
    const source =
      "import /* builtin */ fs from 'node:fs';\nexport const measure = () => fs.statfsSync('.');\nif (import.meta.main) measure();\n";
    const files = { ...PACKAGE_FILES, [ENTRY]: source };
    const world = await fixture({ options: { files } });
    expect((await pack(world)).status).toBe(0);
    expect(readFileSync(join(world.pkg, ENTRY), 'utf8')).toBe(source);
    expect(tree(world.pkg)).toEqual([...DIRECTORIES.slice(1), ...TREE].sort());
  },
  LANE_MS,
);
