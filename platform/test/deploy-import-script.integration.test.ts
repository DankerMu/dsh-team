import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  FONT,
  M,
  ROLES,
  TAGS,
  digest,
  ids,
  imagesJson,
  pack,
  roots,
  packageCommand,
  sha256,
} from './deploy-package-fixture.ts';
import { offlineCommand } from './offline-command-fixture.ts';

// #910: Darwin arm64, 14 cores, three six-worker script runs at 1-min load 3.20–5.31.
// Cold temporary executables dominated: 8,328 ms in dash of 8,333 ms worst case.
// Allow ~1.8x for execution and 5 s for setup, group shutdown and assertions.
const IMPORT_MS = 15_000;
const CASE_TIMEOUT_MS = IMPORT_MS + 5_000;

async function run(
  root: string,
  args: string[],
  idMap: Record<string, string> = {},
  failLoad = '',
  timeout = IMPORT_MS,
) {
  const { argv, env, collect } = packageCommand(root, args, idMap, failLoad);
  const since = performance.now();
  const observed = () =>
    `${expect.getState().currentTestName ?? 'import'}: import execution after ${String(Math.round(performance.now() - since))}ms`;
  const result = await offlineCommand(env)('/bin/dash', argv, { cwd: root, timeout }).catch(
    (cause: unknown) => {
      throw new Error(observed() + ': group settlement failed', { cause });
    },
  );
  if (result.error || result.signal)
    throw new Error(observed() + ': ' + (result.error?.message ?? String(result.signal)));
  return collect(result);
}

const USAGE = 'usage: deploy/import.sh [--verify-only] <package-dir>\n';
const LOADS = ROLES.map((role) => `load --input images/${role}.tar`);
const INSPECTS = ROLES.map((role) => `image inspect --format {{.Id}} ${TAGS[role]}`);
const HEX = 'f'.repeat(64);

afterEach(() => {
  spawnSync('chmod', ['-R', 'u+rwx', ...roots]); // a mode-000 directory would block rmSync
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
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
  async (field) => {
    const { root, dir } = pack();

    const result = await run(root, [dir], ids(field));

    expect(result).toEqual({ status: 0, stderr: '', calls: CALLS });
  },
  CASE_TIMEOUT_MS,
);

it(
  'verifies a sound package without calling docker under --verify-only',
  async () => {
    const { root, dir } = pack();

    const result = await run(root, ['--verify-only', dir]);

    expect(result).toEqual({ status: 0, stderr: '', calls: [] });
  },
  CASE_TIMEOUT_MS,
);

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
])(
  'rejects %s before any docker call',
  async (_case, mutate, reason) => {
    const { root, dir } = pack();
    mutate(dir);

    const result = await run(root, [dir], ids('config'));

    expect(result).toEqual({ status: 1, stderr: `import: ${reason}\n`, calls: [] });
  },
  CASE_TIMEOUT_MS,
);

const THIRD = { ...ids('config'), [TAGS.user]: digest('user', 'other') };
const NO_DS = Object.fromEntries(Object.entries(ids('config')).slice(0, 2));
it.each<[string, Record<string, string>, string, string, number]>([
  ['a failed load', ids('config'), 'images/user.tar', 'docker load failed: images/user.tar', 2],
  ['a third image ID', THIRD, '', `unexpected image ID for ${TAGS.user}`, 5],
  ['a failed inspect', NO_DS, '', `cannot inspect ${TAGS.documentserver}`, 6],
])(
  'fails on %s after loading',
  async (_case, idMap, failLoad, reason, made) => {
    const { root, dir } = pack();

    const result = await run(root, [dir], idMap, failLoad);

    expect(result).toEqual({
      status: 1,
      stderr: `import: ${reason}\n`,
      calls: CALLS.slice(0, made),
    });
  },
  CASE_TIMEOUT_MS,
);

it.each<[string, (dir: string) => string[]]>([
  ['no package directory', () => []],
  ['two package directories', (d) => [d, d]],
  ['a file instead of a directory', (d) => [join(d, 'images.json')]],
  ['--verify-only alone', () => ['--verify-only']],
  ['an unknown option', (d) => ['--bogus', d]],
  ['a directory named like an option', () => ['-package']],
])(
  'prints the usage and exits 2 on %s',
  async (_case, args) => {
    const { root, dir } = pack();

    const result = await run(root, args(dir), ids('config'));

    expect(result).toEqual({ status: 2, stderr: USAGE, calls: [] });
  },
  CASE_TIMEOUT_MS,
);

it(
  'attributes import timeout after retiring the stalled group',
  async () => {
    const { root, dir } = pack();
    writeFileSync(join(root, 'bin', 'docker'), '#!/bin/sh\n/bin/sleep 2\n');
    await expect(run(root, [dir], ids('config'), '', 250)).rejects.toThrow(
      /attributes import timeout.*import execution after \d+ms: offline process timeout/,
    );
  },
  CASE_TIMEOUT_MS,
);
