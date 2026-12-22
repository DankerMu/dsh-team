import { isPlainObject } from '../plain-object.ts';

/** The home volume and image seed the helper scripts use; tests substitute temporary trees. */
interface ProfileRoots {
  readonly home: string;
  readonly seed: string;
}
const PROFILE_ROOTS: ProfileRoots = { home: '/data/home', seed: '/opt/dsh-team/profile-seed' };

// npm package names as directory paths: an optional scope, never `.`, `..`, `/` or a control byte.
const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COPY_VERSION = /^[\x20-\x7e]{0,64}$/;
const SEED_VERSION = /^[\x20-\x7e]{1,64}$/;
const INVALID_OUTPUT = 'Invalid profile sync output';

/**
 * Make removable, delete, copy, make writable: shared by the per-package replacement and the
 * profile reset. Before rmSync, every real directory under the target (found by lstat, never
 * through a symlink) gains owner rwx, so a read-only leftover of an interrupted copy (the seed is
 * read-only and cpSync carries its modes) cannot stop removal. rmSync unlinks a symlink target
 * itself without traversal. `walk` accepts only directories and regular files.
 */
const REPLACE_TREE = String.raw`
function walk(path, writable) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() && !stat.isFile()) throw new Error('Unsupported profile seed entry');
  if (writable) chmodSync(path, (stat.mode & 0o777) | (stat.isDirectory() ? 0o700 : 0o600));
  if (stat.isDirectory()) for (const name of readdirSync(path)) walk(path + '/' + name, writable);
}
function removable(path) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  if (!stat.isDirectory()) return;
  chmodSync(path, (stat.mode & 0o777) | 0o700);
  for (const name of readdirSync(path, { encoding: 'buffer' }))
    removable(Buffer.concat([Buffer.from(path), Buffer.from('/'), name]));
}
function replaceTree(target, source) {
  removable(target);
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true });
  walk(target, true);
}
`;

// Measurement and copy digests: lstat only, every level from the home down to the package.
// The package digest hashes one line per entry below the package directory,
// `<relative path bytes as hex> <d|f|l|o> <payload>\n` (payload: file bytes' sha256, a symlink's
// readlink bytes as hex, else empty), sorted by relative path bytes; modes, owners and times are
// not hashed. An undecodable name is a read error. The output carries no path, name or content
// of the employee's files; package names and versions are printable ASCII. Files are hashed in
// 64 KiB chunks and a package.json over 1 MiB is not read, so no employee file fills memory.
const INSPECT = String.raw`
const WEB = HOME + '/profiles/web';
const SLASH = Buffer.from('/');
const UTF8 = new TextDecoder('utf-8', { fatal: true });
function fileDigest(path) {
  const hash = createHash('sha256');
  const chunk = Buffer.alloc(65536);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    let read;
    while ((read = readSync(fd, chunk, 0, chunk.length, null)) > 0) hash.update(chunk.subarray(0, read));
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}
function directory(path) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
  if (!stat.isDirectory()) throw new Error('Not a directory');
  return true;
}
function digest(root) {
  const lines = [];
  const visit = (path, relative) => {
    for (const name of readdirSync(path, { encoding: 'buffer' })) {
      UTF8.decode(name);
      const child = Buffer.concat([path, SLASH, name]);
      const key = relative === null ? name : Buffer.concat([relative, SLASH, name]);
      const stat = lstatSync(child);
      if (stat.isDirectory()) {
        lines.push([key, 'd', '']);
        visit(child, key);
      } else if (stat.isFile()) lines.push([key, 'f', fileDigest(child)]);
      else if (stat.isSymbolicLink())
        lines.push([key, 'l', readlinkSync(child, { encoding: 'buffer' }).toString('hex')]);
      else lines.push([key, 'o', '']);
    }
  };
  visit(Buffer.from(root), null);
  lines.sort(([left], [right]) => Buffer.compare(left, right));
  const hash = createHash('sha256');
  for (const [key, type, payload] of lines) hash.update(key.toString('hex') + ' ' + type + ' ' + payload + '\n');
  return hash.digest('hex');
}
function manifest(path) {
  const stat = lstatSync(path + '/package.json');
  if (!stat.isFile() || stat.size > 1048576) return undefined;
  const parsed = JSON.parse(readFileSync(path + '/package.json', 'utf8'));
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : undefined;
}
function recognizedProfile() {
  try {
    return directory(HOME + '/profiles') && directory(WEB);
  } catch {
    return false;
  }
}
function inspect(name) {
  let path = WEB;
  try {
    for (const part of ['node_modules', ...name.split('/')]) {
      path += '/' + part;
      if (!directory(path)) return { copy: 'absent' };
    }
  } catch {
    return { copy: 'unrecognized' };
  }
  let parsed;
  try {
    parsed = manifest(path);
  } catch {
    parsed = undefined;
  }
  if (parsed === undefined) return { copy: 'manifest' };
  const { version } = parsed;
  return { copy: 'present', version: typeof version === 'string' && /^[\x20-\x7e]{0,64}$/.test(version) ? version : null, path };
}
`;

/** One helper script over `roots`: aliased imports and a block, so it can precede another script. */
function helperScript(roots: ProfileRoots, input: string, names: readonly string[], body: string) {
  if (!names.every((name) => PACKAGE_NAME.test(name))) throw new Error('Invalid profile package');
  return String.raw`
import * as profileSyncCrypto from 'node:crypto';
import * as profileSyncFs from 'node:fs';
{
  const { createHash } = profileSyncCrypto;
  const { chmodSync, closeSync, constants, cpSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, rmSync, writeSync } = profileSyncFs;
  const HOME = ${JSON.stringify(roots.home)};
  const SEED = ${JSON.stringify(roots.seed)};
  ${input}
  ${body}
}
`;
}

/**
 * The first helper run's prefix: seeds (a seed defect exits 1) and the employee copies' shapes as
 * one stdout line. Only when the profile is recognized, every copy is absent or present and every
 * seed digest equals its `known` digest does the process continue into the script that follows;
 * otherwise it exits 0 after the line.
 */
export function measureScript(
  packages: readonly { readonly name: string; readonly known: string }[],
  roots = PROFILE_ROOTS,
): string {
  const names = packages.map(({ name }) => name);
  return helperScript(
    roots,
    `const MEASURED_PACKAGES = ${JSON.stringify(packages)};`,
    names,
    String.raw`${INSPECT}
  function seed(name) {
    const path = SEED + '/web/node_modules/' + name;
    if (!lstatSync(path).isDirectory()) throw new Error('Seed is not a directory');
    const version = manifest(path)?.version;
    if (typeof version !== 'string' || !/^[\x20-\x7e]{1,64}$/.test(version)) throw new Error('Invalid seed version');
    return { seed: digest(path), seedVersion: version };
  }
  let seeds;
  try {
    seeds = MEASURED_PACKAGES.map(({ name }) => seed(name));
  } catch {
    process.stderr.write('Invalid profile seed\n');
    process.exit(1);
  }
  const recognized = recognizedProfile();
  const packages = MEASURED_PACKAGES.map(({ name }, index) => {
    const { copy, version } = recognized ? inspect(name) : { copy: 'unrecognized' };
    return { name, ...seeds[index], copy, ...(copy === 'present' ? { version } : {}) };
  });
  const synced = recognized && packages.every(({ seed, copy }, index) =>
    (copy === 'absent' || copy === 'present') && seed === MEASURED_PACKAGES[index].known);
  writeSync(1, JSON.stringify({ recognized, packages }) + '\n');
  if (!synced) process.exit(0);`,
  );
}

/** The named employee copies' digests, or `unrecognized` when a check or a read fails. */
export function copyDigestScript(names: readonly string[], roots = PROFILE_ROOTS): string {
  return helperScript(
    roots,
    `const DIGESTED_PACKAGES = ${JSON.stringify(names)};`,
    names,
    String.raw`${INSPECT}
  const recognized = recognizedProfile();
  const packages = DIGESTED_PACKAGES.map((name) => {
    const found = recognized ? inspect(name) : { copy: 'unrecognized' };
    if (found.copy !== 'present') return { name, copy: 'unrecognized' };
    try {
      return { name, copy: digest(found.path) };
    } catch {
      return { name, copy: 'unrecognized' };
    }
  });
  writeSync(1, JSON.stringify({ packages }) + '\n');`,
  );
}

/**
 * Replace each named package directory with its seed copy, no output. Every level above the
 * package must be a real directory (`node_modules` and a scope are created when missing); any
 * failure exits 1. Nothing outside the named package directories is touched.
 */
export function replaceScript(names: readonly string[], roots = PROFILE_ROOTS): string {
  return helperScript(
    roots,
    `const REPLACED_PACKAGES = ${JSON.stringify(names)};`,
    names,
    String.raw`${REPLACE_TREE}
  try {
    for (const name of REPLACED_PACKAGES) {
      const parts = ['profiles', 'web', 'node_modules', ...name.split('/')];
      const leaf = parts.pop();
      let parent = HOME;
      parts.forEach((part, index) => {
        parent += '/' + part;
        let stat;
        try {
          stat = lstatSync(parent);
        } catch (error) {
          if (error?.code !== 'ENOENT' || index < 2) throw error;
          mkdirSync(parent);
          return;
        }
        if (!stat.isDirectory()) throw new Error('Not a directory');
      });
      replaceTree(parent + '/' + leaf, SEED + '/web/node_modules/' + name);
    }
  } catch {
    process.stderr.write('Profile sync replacement failed\n');
    process.exit(1);
  }`,
  );
}

/** The profile reset: the whole seed profile tree replaces the employee's `profiles`. */
export function restoreScript(roots = PROFILE_ROOTS): string {
  return String.raw`
import { cpSync, rmSync, lstatSync, readdirSync, chmodSync } from 'node:fs';
const seed = ${JSON.stringify(roots.seed)};
const target = ${JSON.stringify(`${roots.home}/profiles`)};
${REPLACE_TREE}
if (!lstatSync(seed + '/web/package.json').isFile()) throw new Error('Missing profile seed');
walk(seed, false);
replaceTree(target, seed);
`;
}

function invalid(): never {
  throw new Error(INVALID_OUTPUT);
}

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!isPlainObject(value)) invalid();
  const actual = Object.keys(value);
  if (actual.length !== keys.length || !keys.every((key) => actual.includes(key))) invalid();
  return value;
}

function entries(value: unknown, keys: readonly string[], names: readonly string[]) {
  if (!Array.isArray(value) || value.length !== names.length) invalid();
  return names.map((name, index) => {
    const entry: unknown = value[index];
    const present = isPlainObject(entry) && entry.copy === 'present';
    const row = record(entry, present ? [...keys, 'version'] : keys);
    if (row.name !== name) invalid();
    return row;
  });
}

/** An employee copy as measured; `present` carries its version, null when it has none. */
type CopyShape =
  | { readonly copy: 'absent' | 'unrecognized' | 'manifest' }
  | { readonly copy: 'present'; readonly version: string | null };
export type PackageMeasurement = {
  readonly seed: string;
  readonly seedVersion: string;
} & CopyShape;
export interface Measurement {
  readonly recognized: boolean;
  readonly packages: readonly PackageMeasurement[];
}

function copyShape(row: Record<string, unknown>): CopyShape {
  const { copy, version } = row;
  if (copy === 'absent' || copy === 'unrecognized' || copy === 'manifest') return { copy };
  if (copy !== 'present' || (version !== null && !matches(version, COPY_VERSION))) invalid();
  return { copy, version };
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

/** The measurement line for `names`, in order; anything else is invalid helper output. */
export function parseMeasurement(line: string, names: readonly string[]): Measurement {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    invalid();
  }
  const { recognized, packages } = record(raw, ['recognized', 'packages']);
  if (typeof recognized !== 'boolean') invalid();
  const rows = entries(packages, ['name', 'seed', 'seedVersion', 'copy'], names);
  return {
    recognized,
    packages: rows.map((row) => {
      const { seed, seedVersion } = row;
      if (!matches(seed, SHA256) || !matches(seedVersion, SEED_VERSION)) invalid();
      return { seed, seedVersion, ...copyShape(row) };
    }),
  };
}

/** Each named copy's digest in order, null when the helper reported it unrecognized. */
export function parseCopyDigests(stdout: string, names: readonly string[]): (string | null)[] {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    invalid();
  }
  const { packages } = record(raw, ['packages']);
  return entries(packages, ['name', 'copy'], names).map(({ copy }) => {
    if (copy === 'unrecognized') return null;
    if (!matches(copy, SHA256)) invalid();
    return copy;
  });
}
