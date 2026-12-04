import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../deploy/import.sh', import.meta.url));
// Logs every call; `load` fails for the archive named by DOCKER_FAIL_LOAD; `image inspect` prints
// the ID that DOCKER_IDS lists for the tag and fails when it lists none. Silent on stderr.
const DOCKER = `#!/bin/sh
echo "$*" >> "$DOCKER_LOG"
if [ "$1" = load ]; then [ "$3" != "\${DOCKER_FAIL_LOAD:-}" ]; exit; fi
awk -v tag="$5" '$1 == tag { print $2; found = 1 } END { exit !found }' "$DOCKER_IDS"
`;
const USAGE = 'usage: deploy/import.sh [--verify-only] <package-dir>\n';
const ROLES = ['platform', 'user', 'documentserver'] as const;
type Role = (typeof ROLES)[number];
const TAGS: Record<Role, string> = {
  platform: 'dsh-team-platform:0123456789ab',
  user: 'dsh-team-user:0123456789ab',
  documentserver: 'onlyoffice/documentserver:9.4.0',
};
const FONT = 'assets/fonts/思源 黑体.ttf';
const LOADS = ROLES.map((role) => `load --input images/${role}.tar`);
const INSPECTS = ROLES.map((role) => `image inspect --format {{.Id}} ${TAGS[role]}`);
const HEX = 'f'.repeat(64);
const M = 'manifest.sha256';
const roots: string[] = [];

afterEach(() => {
  spawnSync('chmod', ['-R', 'u+rwx', ...roots]); // a mode-000 directory would block rmSync
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');
const digest = (role: Role, field: string) => `sha256:${sha256(`${role} ${field}`)}`;
const ids = (field: string) => Object.fromEntries(ROLES.map((r) => [TAGS[r], digest(r, field)]));
/** The group-26 layout of tasks.md, transcribed. */
const entry = (role: Role, tag: string) =>
  `    {"role": "${role}", "archive": "images/${role}.tar", "tag": "${tag}", ` +
  `"manifest": "${digest(role, 'manifest')}", "config": "${digest(role, 'config')}"}`;
const imagesJson = (tags = TAGS) =>
  `{\n  "images": [\n${ROLES.map((role) => entry(role, tags[role])).join(',\n')}\n  ]\n}\n`;

/** A sound package: three archives, a font whose path has a space and non-ASCII, images.json. */
function pack() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-import-'));
  roots.push(root);
  // Named like an option: from root, the relative argument reaches the usage's `-*` branch.
  const dir = join(root, '-package');
  const files: Record<string, string> = { 'images.json': imagesJson(), [FONT]: 'font bytes' };
  for (const role of ROLES) files[`images/${role}.tar`] = `${role} archive`;
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  const lines = Object.entries(files).map(([path, body]) => `${sha256(body)}  ${path}\n`);
  writeFileSync(join(dir, M), lines.join(''));
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin', 'docker'), DOCKER, { mode: 0o755 });
  return { root, dir };
}

function run(root: string, args: string[], idMap: Record<string, string> = {}, failLoad = '') {
  // The deployment host's /bin/sh is dash; no fallback shell, and no silent pass without a script.
  if (!existsSync('/bin/dash')) throw new Error('/bin/dash is missing');
  if (!existsSync(SCRIPT)) throw new Error(`${SCRIPT} does not exist`);
  const [log, idFile] = [join(root, 'log'), join(root, 'ids')];
  writeFileSync(log, '');
  const idLines = Object.entries(idMap).map(([tag, id]) => `${tag} ${id}\n`);
  writeFileSync(idFile, idLines.join(''));
  const result = spawnSync('/bin/dash', [SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      // macOS keeps sha256sum in /sbin.
      PATH: `${join(root, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`,
      TMPDIR: root,
      DOCKER_LOG: log,
      DOCKER_IDS: idFile,
      DOCKER_FAIL_LOAD: failLoad,
    },
  });
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return { status: result.status, stderr: result.stderr, calls };
}

type Mutation = (dir: string) => void;
type Row = [string, Mutation, string];
type Change = (text: string) => string;
const put = (path: string, body: string) => (dir: string) => {
  writeFileSync(join(dir, path), body);
};
const edit = (path: string, change: Change) => (dir: string) => {
  writeFileSync(join(dir, path), change(readFileSync(join(dir, path), 'utf8')));
};
const remove = (path: string) => (dir: string) => {
  rmSync(join(dir, path));
};
const link = (path: string) => (dir: string) => {
  symlinkSync('user.tar', join(dir, path));
};
const unreadable = (path: string) => (dir: string) => {
  chmodSync(join(dir, path), 0);
};
const lockedDir = (dir: string) => mkdirSync(join(dir, 'locked'), { mode: 0, recursive: true });
const manifest = (change: Change) => edit(M, change);
const append = (line: string) => manifest((text) => `${text}${line}`);
const firstLine = (text: string) => text.slice(0, text.indexOf('\n') + 1);
/** Rewrites images.json and its manifest digest, so only the layout check can reject it. */
const reseal = (json: string) => (dir: string) => {
  put('images.json', json)(dir);
  manifest((t) => t.replace(sha256(imagesJson()), sha256(json)))(dir);
};
/** Removes a file together with its manifest line. */
const unlist = (path: string) => (dir: string) => {
  const line = `${sha256(readFileSync(join(dir, path), 'utf8'))}  ${path}\n`;
  manifest((t) => t.replace(line, ''))(dir);
  remove(path)(dir);
};
const userByte = edit('images/user.tar', (t) => `${t.slice(0, -1)}X`);
const upperHex = manifest((t) => t.replace(/^\S+/, (hex) => hex.toUpperCase()));
const otherSha12 = reseal(imagesJson({ ...TAGS, user: 'dsh-team-user:0123456789ac' }));
const badLayout = reseal(imagesJson().replace(': [', ':['));
const upperSha12 = reseal(imagesJson().replace(/0123456789ab/g, '0123456789AB'));
const nonHex = reseal(imagesJson().replace(digest('user', 'config'), `sha256:${'g'.repeat(64)}`));
const LAYOUT = 'images.json does not match the layout';
const CALLS = [...LOADS, ...INSPECTS];
// Root reads mode-000 entries, so these rows run only as non-root (as on the CI runner).
const UNREADABLE = (
  [
    ['an unreadable manifest', unreadable(M), `cannot read ${M}`],
    ['an unreadable archive', unreadable('images/user.tar'), 'cannot read images/user.tar'],
    ['an unreadable directory', lockedDir, 'cannot list the package'],
  ] satisfies Row[]
).filter(() => process.getuid?.() !== 0);

it.each(['manifest', 'config'])(
  'loads the three archives in order and accepts image IDs equal to the recorded %s digests',
  (field) => {
    const { root, dir } = pack();

    const result = run(root, [dir], ids(field));

    expect(result).toEqual({ status: 0, stderr: '', calls: CALLS });
  },
);

it('verifies a sound package without calling docker under --verify-only', () => {
  const { root, dir } = pack();

  const result = run(root, ['--verify-only', dir]);

  expect(result).toEqual({ status: 0, stderr: '', calls: [] });
});

it.each<Row>([
  ['a changed archive byte', userByte, 'digest mismatch: images/user.tar'],
  ['a deleted listed file', remove(FONT), `missing ${FONT}`],
  ['an unlisted file', put('extra.txt', ''), 'unlisted extra.txt'],
  ['a symlink', link('images/link.tar'), 'not a regular file: images/link.tar'],
  ['a symlink forging a line', link('x\\nimport: ok'), 'not a regular file: xnimport: ok'],
  ['a symlink with an ESC', link('e\u001b[2J'), 'not a regular file: e[2J'],
  ['a file name with a newline', put('a\nb', ''), 'a file name contains a newline'],
  ['a file name with a control byte', put('a\u0001b', ''), 'package: forbidden byte in a path'],
  ['no manifest.sha256', remove(M), `missing ${M}`],
  ...UNREADABLE,
  ['no images.json', unlist('images.json'), 'missing images.json'],
  ['no archive at all', unlist('images/user.tar'), 'missing images/user.tar'],
  ['an empty manifest', manifest(() => ''), `${M} is empty`],
  ['a CRLF line', manifest((t) => t.replace('\n', '\r\n')), `${M}: forbidden byte`],
  ['a backslash', append(`${HEX}  a\\b\n`), `${M}: forbidden byte`],
  ['no final newline', manifest((t) => t.slice(0, -1)), `${M}: last line lacks a newline`],
  ['uppercase hex', upperHex, `${M}: malformed line`],
  ['one space', manifest((t) => t.replace('  ', ' ')), `${M}: malformed line`],
  ['the path /x', append(`${HEX}  /x\n`), `${M}: invalid path`],
  ['the path a//b', append(`${HEX}  a//b\n`), `${M}: invalid path`],
  ['the path ./a', append(`${HEX}  ./a\n`), `${M}: invalid path`],
  ['the path ../x', append(`${HEX}  ../x\n`), `${M}: invalid path`],
  ['a repeated path', manifest((t) => t + firstLine(t)), `${M}: duplicate path images.json`],
  ['a self-listing', append(`${HEX}  ${M}\n`), `${M} lists itself`],
  ['a layout change', badLayout, LAYOUT],
  ['an uppercase <sha12>', upperSha12, LAYOUT],
  ['a non-hex digest', nonHex, LAYOUT],
  ['two <sha12>', otherSha12, 'images.json: platform and user tags differ'],
])('rejects %s before any docker call', (_case, mutate, reason) => {
  const { root, dir } = pack();
  mutate(dir);

  const result = run(root, [dir], ids('config'));

  expect(result).toEqual({ status: 1, stderr: `import: ${reason}\n`, calls: [] });
});

const THIRD = { ...ids('config'), [TAGS.user]: digest('user', 'other') };
const NO_DS = Object.fromEntries(Object.entries(ids('config')).slice(0, 2));
it.each<[string, Record<string, string>, string, string, number]>([
  ['a failed load', ids('config'), 'images/user.tar', 'docker load failed: images/user.tar', 2],
  ['a third image ID', THIRD, '', `unexpected image ID for ${TAGS.user}`, 5],
  ['a failed inspect', NO_DS, '', `cannot inspect ${TAGS.documentserver}`, 6],
])('fails on %s after loading', (_case, idMap, failLoad, reason, made) => {
  const { root, dir } = pack();

  const result = run(root, [dir], idMap, failLoad);

  expect(result).toEqual({ status: 1, stderr: `import: ${reason}\n`, calls: CALLS.slice(0, made) });
});

it.each<[string, (dir: string) => string[]]>([
  ['no package directory', () => []],
  ['two package directories', (d) => [d, d]],
  ['a file instead of a directory', (d) => [join(d, 'images.json')]],
  ['--verify-only alone', () => ['--verify-only']],
  ['an unknown option', (d) => ['--bogus', d]],
  ['a directory named like an option', () => ['-package']],
])('prints the usage and exits 2 on %s', (_case, args) => {
  const { root, dir } = pack();

  const result = run(root, args(dir), ids('config'));

  expect(result).toEqual({ status: 2, stderr: USAGE, calls: [] });
});
