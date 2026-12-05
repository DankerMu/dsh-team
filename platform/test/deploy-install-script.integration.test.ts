import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { type Extra, FONT, ROLES, TAGS, ids, pack, roots, run } from './deploy-package-fixture.ts';

const repo = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const SCRIPT = repo('deploy/install.sh');
const USAGE = 'usage: deploy/install.sh <deployment-dir>\n';
// A case runs install.sh, and with it import.sh, at most twice: alone the slowest case took 968ms,
// but under the full parallel pnpm check that case passed the 5s default (cut off at 5953ms).
const CASE_MS = 30_000;
vi.setConfig({ testTimeout: CASE_MS });
const CALLS = [
  ...ROLES.map((role) => `load --input images/${role}.tar`),
  ...ROLES.map((role) => `image inspect --format {{.Id}} ${TAGS[role]}`),
];
// The repository's .env.example without PLATFORM_IMAGE, so the append shape stays covered after 27.1.
const EXAMPLE = readFileSync(repo('.env.example'), 'utf8').replace(/^PLATFORM_IMAGE=.*\n/gm, '');
const LOCAL = EXAMPLE.replace(/^PLATFORM_USER/m, 'PLATFORM_IMAGE=dsh-team-platform:local\n$&');
const userLine = (text: string) =>
  text.replace(/^PLATFORM_USER_IMAGE=.*$/gm, `PLATFORM_USER_IMAGE=${TAGS.user}`);
const own = (path: string, mode: number) => ({ body: readFileSync(repo(path), 'utf8'), mode });
// Package modes deliberately differ from the targets, so the installed modes come from install.sh.
const extras = (example = EXAMPLE): Extra => ({
  'deploy/import.sh': own('deploy/import.sh', 0o644),
  'deploy/install.sh': own('deploy/install.sh', 0o755),
  'deploy/compose.yml': own('deploy/compose.yml', 0o644),
  'docs/INSTALL.md': { body: 'install guide stand-in\n', mode: 0o600 },
  'scripts/capacity.mjs': { body: 'capacity stand-in\n', mode: 0o755 },
  '.env.example': { body: example, mode: 0o644 },
});

afterEach(() => {
  spawnSync('chmod', ['-R', 'u+rwx', ...roots]); // a mode-0555 directory would block rmSync
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function setup(extra = extras()) {
  const { root, dir } = pack(extra);
  const dest = join(root, 'dest');
  mkdirSync(dest);
  return { root, dir, dest };
}
const install = (root: string, cwd: string, args: string[]) =>
  run(root, args, ids('config'), '', { script: SCRIPT, cwd, umask: '077' });
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
/** Every entry below dir: mode, then the content digest, the link target or nothing (directory). */
function tree(dir: string) {
  const entries = readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();
  return Object.fromEntries(
    entries.map((path) => {
      const stat = lstatSync(join(dir, path));
      const mode = (stat.mode & 0o7777).toString(8);
      if (stat.isSymbolicLink()) return [path, `link ${readlinkSync(join(dir, path))}`];
      return [path, stat.isDirectory() ? `dir ${mode}` : `${mode} ${hash(join(dir, path))}`];
    }),
  );
}
const temporaries = (...dirs: string[]) =>
  dirs.flatMap((dir) => Object.keys(tree(dir)).filter((path) => path.includes('.install.')));
const installed = (dest: string) =>
  `install: installed into ${realpathSync(dest)}; complete .env before starting\n`;

it('installs the five path classes and a 0600 .env into an empty directory', () => {
  const { root, dir, dest } = setup();
  const before = tree(dir);

  const result = install(root, dir, [dest]);

  expect(result).toEqual({ status: 0, stderr: '', stdout: installed(dest), calls: CALLS });
  expect(tree(dir)).toEqual(before);
  const copied = (path: string, mode: string) => `${mode} ${hash(join(dir, path))}`;
  const { '.env': env, ...files } = tree(dest);
  expect(env).toMatch(/^600 [0-9a-f]{64}$/);
  expect(files).toEqual({
    '.env.example': copied('.env.example', '644'),
    assets: 'dir 755',
    'assets/fonts': 'dir 755',
    [FONT]: copied(FONT, '644'),
    deploy: 'dir 755',
    'deploy/compose.yml': copied('deploy/compose.yml', '644'),
    'deploy/import.sh': copied('deploy/import.sh', '755'),
    'deploy/install.sh': copied('deploy/install.sh', '755'),
    docs: 'dir 755',
    'docs/INSTALL.md': copied('docs/INSTALL.md', '644'),
    scripts: 'dir 755',
    'scripts/capacity.mjs': copied('scripts/capacity.mjs', '644'),
  });
});

it.each([
  ['appends PLATFORM_IMAGE', EXAMPLE, `${userLine(EXAMPLE)}PLATFORM_IMAGE=${TAGS.platform}\n`],
  ['replaces PLATFORM_IMAGE in place', LOCAL, userLine(LOCAL).replace(/:local$/m, ':0123456789ab')],
])('writes .env from .env.example and %s', (_case, example, expected) => {
  const { root, dir, dest } = setup(extras(example));

  install(root, dir, [dest]);

  expect(readFileSync(join(dest, '.env'), 'utf8')).toBe(expected);
});

type Paths = ReturnType<typeof setup>;
const file = (path: string) => {
  writeFileSync(path, 'X=1\n');
};
// Relative to the deployment directory: dangling until install.sh has copied deploy/compose.yml.
const link = (path: string) => {
  symlinkSync('deploy/compose.yml', path);
};
const folder = (mode: number) => (path: string) => mkdirSync(path, { recursive: true, mode });
it.each<[string, (env: string, paths: Paths) => unknown]>([
  ['a regular file', file],
  ['a dangling symlink', link],
  ['a directory', folder(0o755)],
  ['a completed install', (_env, { root, dir, dest }) => install(root, dir, [dest])],
])('refuses a deployment directory whose .env is %s', (_case, arrange) => {
  const paths = setup();
  arrange(join(paths.dest, '.env'), paths);
  const before = [tree(paths.dir), tree(paths.dest)];

  const result = install(paths.root, paths.dir, [paths.dest]);

  const reason = `${realpathSync(paths.dest)}/.env exists; use deploy/upgrade.sh`;
  expect(result).toEqual({ status: 1, stderr: `install: ${reason}\n`, calls: [] });
  expect([tree(paths.dir), tree(paths.dest)]).toEqual(before);
});

const INSIDE = 'the deployment directory is inside the package directory';
const OUTSIDE = 'run deploy/install.sh from the package directory';
const COPIED = 'the package directory is inside a copied deployment path';
function into({ dir, dest }: Paths, name: string) {
  renameSync(dir, join(dest, name));
  symlinkSync(join(dest, name), dir); // the old path, so tree(dir) still reads the package
  return [join(dest, name), dest];
}
it.each<[string, (paths: Paths) => string[], string]>([
  ['the package directory itself', ({ dir }) => [dir, dir], INSIDE],
  ['an empty package subdirectory', ({ dir }) => [dir, mkdtempSync(join(dir, 'sub'))], INSIDE],
  ['a run outside the package', ({ root, dest }) => [root, dest], OUTSIDE],
  ['a package at <dest>/deploy', (paths) => into(paths, 'deploy'), COPIED],
  ['a package at <dest>/docs', (paths) => into(paths, 'docs'), COPIED],
])('refuses %s before importing', (_case, arrange, reason) => {
  const { root, dir, dest } = setup();
  const [cwd = '', target = ''] = arrange({ root, dir, dest });
  const before = [tree(dir), tree(dest)];

  const result = install(root, cwd, [target]);

  expect(result).toEqual({ status: 1, stderr: `install: ${reason}\n`, calls: [] });
  expect([tree(dir), tree(dest)]).toEqual(before);
});

// Run from root, so the relative name of this directory starts with a dash.
const dashed = ({ root }: Paths) => [mkdtempSync(join(root, '-')).slice(root.length + 1)];
it.each<[string, (paths: Paths) => string[]]>([
  ['no argument', () => []],
  ['two arguments', ({ dest }) => [dest, dest]],
  ['a missing path', ({ root }) => [join(root, 'missing')]],
  ['a file', ({ dir }) => [join(dir, 'images.json')]],
  ['a directory named like an option', dashed],
])('prints the usage and exits 2 on %s', (_case, args) => {
  const paths = setup();

  const result = install(paths.root, paths.root, args(paths));

  expect(result).toEqual({ status: 2, stderr: USAGE, calls: [] });
});

it('installs nothing when the import fails', () => {
  const { root, dir, dest } = setup();
  writeFileSync(join(dir, 'images/user.tar'), 'user archivX');

  const result = install(root, dir, [dest]);

  const stderr =
    'import: digest mismatch: images/user.tar\ninstall: import failed; nothing was installed\n';
  expect(result).toEqual({ status: 1, stderr, calls: [] });
  expect(tree(dest)).toEqual({});
});

const noExample = extras();
delete noExample['.env.example'];
const unexpected = { ...extras(), 'extra/x.txt': { body: 'x', mode: 0o644 } };
it.each<[string, Extra, string]>([
  ['an unexpected path', unexpected, 'unexpected package path: extra/x.txt'],
  ['no .env.example', noExample, 'missing .env.example'],
])('refuses %s after the import and before any write', (_case, extra, reason) => {
  const { root, dir, dest } = setup(extra);

  const result = install(root, dir, [dest]);

  expect(result).toEqual({ status: 1, stderr: `install: ${reason}\n`, calls: CALLS });
  expect(tree(dest)).toEqual({});
});

const OBSTACLES: [string, string, (path: string) => unknown, string][] = [
  ['a target directory', 'docs/INSTALL.md', folder(0o755), 'not a regular file: docs/INSTALL.md'],
  ['a target link to a file', '.env.example', link, 'not a regular file: .env.example'],
  ['a read-only directory', 'docs', folder(0o555), 'cannot write docs/INSTALL.md'],
];
// Root writes into mode-0555 directories, so that row runs only as non-root (as on the CI runner).
it.each(OBSTACLES.filter(([name]) => !name.includes('read-only') || process.getuid?.() !== 0))(
  'stops at %s without a .env and installs once it is cleared',
  (_case, path, make, reason) => {
    const { root, dir, dest } = setup();
    make(join(dest, path));
    const obstacle = tree(dest)[path];

    const failed = install(root, dir, [dest]);
    const after = tree(dest);
    const leftovers = [after['.env'], temporaries(dir, dest), after[path]];
    rmSync(join(dest, path), { recursive: true });
    const rerun = install(root, dir, [dest]);

    expect(failed).toEqual({ status: 1, stderr: `install: ${reason}\n`, calls: CALLS });
    expect(leftovers).toEqual([undefined, [], obstacle]);
    expect(rerun.status).toBe(0);
  },
);

it('leaves operator files outside the five path classes untouched', () => {
  const { root, dir, dest } = setup();
  mkdirSync(join(dest, 'data'));
  writeFileSync(join(dest, 'data/keep'), 'operator data\n', { mode: 0o640 });
  const before = tree(join(dest, 'data'));

  const result = install(root, dir, [dest]);

  expect(result.status).toBe(0);
  expect(tree(join(dest, 'data'))).toEqual(before);
});

// Makes the link target a directory between install.sh's .env check and its ln.
const LN = '#!/bin/sh\nmkdir "$2"\nexec /bin/ln "$@"\n';
it('fails without writing through a .env directory that appears before the link', () => {
  const { root, dir, dest } = setup();
  writeFileSync(join(root, 'bin/ln'), LN, { mode: 0o755 });

  const result = install(root, dir, [dest]);

  expect(result).toEqual({ status: 1, stderr: 'install: cannot write .env\n', calls: CALLS });
  expect(tree(join(dest, '.env'))).toEqual({});
  expect(temporaries(dir, dest)).toEqual([]);
});
