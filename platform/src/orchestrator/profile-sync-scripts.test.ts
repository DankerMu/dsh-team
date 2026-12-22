import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readManagedComposition } from '../managed-config/index.ts';
import {
  copyDigestScript,
  measureScript,
  parseCopyDigests,
  parseMeasurement,
  replaceScript,
  restoreScript,
} from './profile-sync-scripts.ts';

const OFFICE = '@dsh-team/office-agents';
const SIDEBAR = 'dsh-better-sidebar';
const NAMES = [OFFICE, SIDEBAR];

const roots: string[] = [];
// Owner-writable modes below `path`: a copy of the read-only seed, a mode-000 case, cleanup.
function writable(path: string): void {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined || stat.isSymbolicLink()) return;
  chmodSync(path, stat.isDirectory() ? 0o755 : 0o644);
  if (stat.isDirectory()) for (const name of readdirSync(path)) writable(join(path, name));
}
afterEach(() => {
  for (const root of roots.splice(0)) {
    writable(root);
    rmSync(root, { recursive: true, force: true });
  }
});

function files(directory: string, entries: Record<string, string>): void {
  for (const [name, content] of Object.entries(entries)) {
    mkdirSync(join(directory, name, '..'), { recursive: true });
    writeFileSync(join(directory, name), content);
  }
}

function readOnly(path: string): void {
  const stat = lstatSync(path);
  if (stat.isDirectory()) for (const name of readdirSync(path)) readOnly(join(path, name));
  chmodSync(path, stat.isDirectory() ? 0o555 : 0o444);
}

/** A read-only seed like the image's and an employee profile copied from it like a new volume. */
function tree() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-sync-'));
  roots.push(root);
  const home = join(root, 'home');
  const seed = join(root, 'seed');
  const seedModules = join(seed, 'web', 'node_modules');
  files(join(seed, 'web'), { 'package.json': '{"dependencies":{}}' });
  files(join(seedModules, OFFICE), {
    'package.json': '{"name":"@dsh-team/office-agents","version":"0.3.0"}',
    'agents/writer.md': 'writer',
    'lib/index.js': 'export {};',
  });
  files(join(seedModules, SIDEBAR), { 'package.json': '{"version":"1.0.0"}', 'index.js': 'x' });
  readOnly(seed);
  const web = join(home, 'profiles', 'web');
  cpSync(join(seed, 'web'), web, { recursive: true });
  writable(home);
  files(web, { 'cordis.yml': 'plugins: []', 'node_modules/other/package.json': '{}' });
  const modules = join(web, 'node_modules');
  const outside = join(root, 'outside');
  files(outside, { 'package.json': '{"version":"0.3.0"}', 'sentinel.txt': 'sentinel-content' });
  return {
    root,
    home,
    seed,
    web,
    modules,
    outside,
    roots: { home, seed },
    snapshot: () => snapshot(outside),
  };
}

function snapshot(path: string): unknown {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return { link: true };
  if (!stat.isDirectory()) return { mode: stat.mode, bytes: readFileSync(path, 'hex') };
  const children = Object.fromEntries(
    readdirSync(path).map((name) => [name, snapshot(join(path, name))]),
  );
  return { mode: stat.mode, children };
}

function node(script: string) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: {},
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const unknown = NAMES.map((name) => ({ name, known: '' }));

function measured(t: ReturnType<typeof tree>, packages = unknown) {
  const result = node(measureScript(packages, t.roots));
  expect(result.status).toBe(0);
  expect(result.stdout.endsWith('\n')).toBe(true);
  return parseMeasurement(
    result.stdout.slice(0, -1),
    packages.map(({ name }) => name),
  );
}

function digests(t: ReturnType<typeof tree>, names = NAMES) {
  const result = node(copyDigestScript(names, t.roots));
  expect(result).toMatchObject({ status: 0, stderr: '' });
  return parseCopyDigests(result.stdout, names);
}

const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const hex = (text: string) => Buffer.from(text).toString('hex');
/** `json` padded with trailing spaces to exactly `size` bytes; still valid JSON. */
const padded = (json: string, size: number) => json + ' '.repeat(size - Buffer.byteLength(json));
const MANIFEST_LIMIT = 1024 * 1024;
// Root reads mode-000 entries and deletes read-only ones, so those cases prove nothing as root.
const ROOT = process.getuid?.() === 0;

describe('package digest', () => {
  it('equals the byte definition written out independently, for seed and copy alike', async () => {
    const t = tree();
    const copy = join(t.modules, SIDEBAR);
    mkdirSync(join(copy, 'empty'));
    symlinkSync('../elsewhere', join(copy, 'link'));
    // A socket is neither directory, file nor symlink; bound at a short path (sun_path limit).
    const bound = join(mkdtempSync(join(tmpdir(), 'dsh-sock-')), 's');
    roots.push(join(bound, '..'));
    const server = createServer().listen(bound);
    await once(server, 'listening');
    renameSync(bound, join(copy, 'pipe'));
    server.close();
    const expected = sha(
      [
        `${hex('empty')} d \n`,
        `${hex('index.js')} f ${sha('x')}\n`,
        `${hex('link')} l ${hex('../elsewhere')}\n`,
        `${hex('package.json')} f ${sha('{"version":"1.0.0"}')}\n`,
        `${hex('pipe')} o \n`,
      ].join(''),
    );
    const office = sha(
      [
        `${hex('agents')} d \n`,
        `${hex('agents/writer.md')} f ${sha('writer')}\n`,
        `${hex('lib')} d \n`,
        `${hex('lib/index.js')} f ${sha('export {};')}\n`,
        `${hex('package.json')} f ${sha('{"name":"@dsh-team/office-agents","version":"0.3.0"}')}\n`,
      ].join(''),
    );

    expect(digests(t)).toEqual([office, expected]);
    expect(measured(t).packages.map(({ seed }) => seed)).toEqual([
      office,
      sha(
        [
          `${hex('index.js')} f ${sha('x')}\n`,
          `${hex('package.json')} f ${sha('{"version":"1.0.0"}')}\n`,
        ].join(''),
      ),
    ]);
  });

  it('is stable for one tree, ignores modes and follows content, path and type changes', () => {
    const t = tree();
    const copy = join(t.modules, OFFICE);
    const [original] = digests(t);
    chmodSync(join(copy, 'lib', 'index.js'), 0o600);
    chmodSync(join(copy, 'agents'), 0o711);
    expect(digests(t)[0]).toBe(original);
    expect(measured(t).packages[0]?.seed).toBe(original);

    writeFileSync(join(copy, 'lib', 'index.js'), 'export {}; ');
    const content = digests(t)[0];
    rmSync(join(copy, 'lib', 'index.js'));
    writeFileSync(join(copy, 'lib', 'main.js'), 'export {};');
    const path = digests(t)[0];
    rmSync(join(copy, 'lib', 'main.js'));
    mkdirSync(join(copy, 'lib', 'index.js'));
    const type = digests(t)[0];

    expect(new Set([original, content, path, type]).size).toBe(4);
  });

  it('hashes a file larger than the read chunk over all of its bytes', () => {
    const t = tree();
    const big = randomBytes(200 * 1024);
    writeFileSync(join(t.modules, SIDEBAR, 'big.bin'), big);

    expect(digests(t)[1]).toBe(
      sha(
        [
          `${hex('big.bin')} f ${sha(big)}\n`,
          `${hex('index.js')} f ${sha('x')}\n`,
          `${hex('package.json')} f ${sha('{"version":"1.0.0"}')}\n`,
        ].join(''),
      ),
    );
  });
});

describe('measurement', () => {
  it('reports each seed and present copy with versions on one closed ASCII line', () => {
    const t = tree();
    const result = node(measureScript(unknown, t.roots));

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^[\x20-\x7e]+\n$/);
    expect(parseMeasurement(result.stdout.trimEnd(), NAMES)).toEqual({
      recognized: true,
      packages: [
        {
          seed: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
          seedVersion: '0.3.0',
          copy: 'present',
          version: '0.3.0',
        },
        {
          seed: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
          seedVersion: '1.0.0',
          copy: 'present',
          version: '1.0.0',
        },
      ],
    });
  });

  it.each([
    ['node_modules', ''],
    ['the scope directory', '@dsh-team'],
    ['the package directory', OFFICE],
  ])('reports a copy absent when %s is missing', (_label, part) => {
    const t = tree();
    rmSync(join(t.modules, part), { recursive: true });

    expect(measured(t).packages[0]).toMatchObject({ copy: 'absent' });
  });

  it.each([
    ['profiles', ['profiles']],
    ['profiles/web', ['profiles', 'web']],
  ])(
    'reports the whole profile unrecognized when %s is missing, a file or a symlink',
    (_label, parts) => {
      for (const make of ['missing', 'file', 'symlink'] as const) {
        const t = tree();
        const path = join(t.home, ...parts);
        rmSync(path, { recursive: true });
        if (make === 'file') writeFileSync(path, 'x');
        if (make === 'symlink') symlinkSync(t.outside, path);
        const before = t.snapshot();

        const result = measured(t);

        expect(result.recognized).toBe(false);
        expect(result.packages.map(({ copy }) => copy)).toEqual(['unrecognized', 'unrecognized']);
        expect(t.snapshot()).toEqual(before);
      }
    },
  );

  it.each([
    ['node_modules', ''],
    ['the scope directory', '@dsh-team'],
    ['the package directory', OFFICE],
  ])(
    'reports a package unrecognized without reading through %s as a symlink or a file',
    (_label, part) => {
      for (const make of ['symlink', 'file'] as const) {
        const t = tree();
        const path = join(t.modules, part);
        rmSync(path, { recursive: true });
        if (make === 'symlink') symlinkSync(join(t.outside, part === OFFICE ? '' : '..'), path);
        else writeFileSync(path, '{"version":"0.3.0"}');
        const before = t.snapshot();

        const result = node(measureScript(unknown, t.roots));

        expect(parseMeasurement(result.stdout.trimEnd(), NAMES).packages[0]).toMatchObject({
          copy: 'unrecognized',
        });
        expect(result.stdout).not.toContain('sentinel');
        expect(result.stdout).not.toContain(t.root);
        expect(t.snapshot()).toEqual(before);
      }
    },
  );

  function expectManifestDefect(change: (path: string, outside: string) => void) {
    const t = tree();
    change(join(t.modules, OFFICE, 'package.json'), t.outside);
    const before = t.snapshot();

    expect(measured(t).packages[0]).toEqual({
      seed: expect.any(String) as unknown,
      seedVersion: '0.3.0',
      copy: 'manifest',
    });
    expect(t.snapshot()).toEqual(before);
  }

  it.each([
    [
      'missing',
      (path: string) => {
        rmSync(path);
      },
    ],
    [
      'a symlink',
      (path: string, outside: string) => {
        rmSync(path);
        symlinkSync(join(outside, 'package.json'), path);
      },
    ],
    [
      'not JSON',
      (path: string) => {
        writeFileSync(path, '{"version":');
      },
    ],
    [
      'an array',
      (path: string) => {
        writeFileSync(path, '["0.3.0"]');
      },
    ],
    [
      'null',
      (path: string) => {
        writeFileSync(path, 'null');
      },
    ],
    [
      'larger than 1 MiB',
      (path: string) => {
        writeFileSync(path, padded('{"version":"0.3.0"}', MANIFEST_LIMIT + 1));
      },
    ],
  ])('reports a manifest defect when package.json is %s', (_label, change) => {
    expectManifestDefect(change);
  });

  it.skipIf(ROOT)('reports a manifest defect when package.json is unreadable (not as root)', () => {
    expectManifestDefect((path) => {
      chmodSync(path, 0o000);
    });
  });

  it('reads a package.json of exactly 1 MiB', () => {
    const t = tree();
    writeFileSync(
      join(t.modules, OFFICE, 'package.json'),
      padded('{"version":"0.3.0"}', MANIFEST_LIMIT),
    );

    expect(measured(t).packages[0]).toMatchObject({ copy: 'present', version: '0.3.0' });
  });

  it.each([
    ['no version', '{}'],
    ['a numeric version', '{"version":3}'],
    ['a 65-character version', `{"version":"${'1'.repeat(65)}"}`],
    ['a non-ASCII version', '{"version":"0.3.0-é"}'],
    ['a control character', '{"version":"0.3.0\\n"}'],
  ])('reports a present copy without version for %s', (_label, manifest) => {
    const t = tree();
    writeFileSync(join(t.modules, OFFICE, 'package.json'), manifest);

    expect(measured(t).packages[0]).toMatchObject({ copy: 'present', version: null });
  });

  it('reports a 64-character printable version and an empty one as they are', () => {
    const t = tree();
    writeFileSync(join(t.modules, OFFICE, 'package.json'), `{"version":"${'~'.repeat(64)}"}`);
    writeFileSync(join(t.modules, SIDEBAR, 'package.json'), '{"version":""}');

    expect(measured(t).packages.map((row) => row.copy === 'present' && row.version)).toEqual([
      '~'.repeat(64),
      '',
    ]);
  });

  function expectSeedDefect(change: (seed: string) => void) {
    const t = tree();
    const seed = join(t.seed, 'web', 'node_modules');
    writable(t.seed);
    change(seed);

    const result = node(`${measureScript(unknown, t.roots)}\nprocess.stdout.write('FOLLOWED');`);

    expect(result).toEqual({ status: 1, stdout: '', stderr: 'Invalid profile seed\n' });
  }

  it.each([
    [
      'a missing seed package',
      (seed: string) => {
        rmSync(join(seed, SIDEBAR), { recursive: true });
      },
    ],
    [
      'a seed package that is a symlink',
      (seed: string) => {
        rmSync(join(seed, SIDEBAR), { recursive: true });
        symlinkSync(join(seed, OFFICE), join(seed, SIDEBAR));
      },
    ],
    [
      'a seed without package.json',
      (seed: string) => {
        rmSync(join(seed, SIDEBAR, 'package.json'));
      },
    ],
    [
      'a seed manifest that is not JSON',
      (seed: string) => {
        writeFileSync(join(seed, SIDEBAR, 'package.json'), '{');
      },
    ],
    [
      'an empty seed version',
      (seed: string) => {
        writeFileSync(join(seed, SIDEBAR, 'package.json'), '{"version":""}');
      },
    ],
    [
      'a non-ASCII seed version',
      (seed: string) => {
        writeFileSync(join(seed, SIDEBAR, 'package.json'), '{"version":"1.0.0-é"}');
      },
    ],
    [
      'a seed manifest larger than 1 MiB',
      (seed: string) => {
        const manifest = padded('{"version":"1.0.0"}', MANIFEST_LIMIT + 1);
        writeFileSync(join(seed, SIDEBAR, 'package.json'), manifest);
      },
    ],
  ])('exits 1 without a measurement line for %s', (_label, change) => {
    expectSeedDefect(change);
  });

  it.skipIf(ROOT)(
    'exits 1 without a measurement line for an unreadable seed file (not as root)',
    () => {
      expectSeedDefect((seed) => {
        chmodSync(join(seed, SIDEBAR, 'index.js'), 0o000);
      });
    },
  );

  it('continues into the following script only when every seed equals its known digest', () => {
    const t = tree();
    const { packages } = measured(t);
    const known = NAMES.map((name, index) => ({ name, known: packages[index]?.seed ?? '' }));
    const office = { name: OFFICE, known: packages[0]?.seed ?? '' };
    const follow = "\nprocess.stdout.write('FOLLOWED');";

    const synced = node(measureScript(known, t.roots) + follow);
    const stale = node(
      measureScript([office, { name: SIDEBAR, known: 'f'.repeat(64) }], t.roots) + follow,
    );
    const unknownOne = node(
      measureScript([office, { name: SIDEBAR, known: '' }], t.roots) + follow,
    );
    rmSync(join(t.modules, SIDEBAR), { recursive: true });
    symlinkSync(t.outside, join(t.modules, SIDEBAR));
    const linked = node(measureScript(known, t.roots) + follow);
    rmSync(join(t.modules, SIDEBAR));
    const absent = node(measureScript(known, t.roots) + follow);
    writeFileSync(join(t.modules, OFFICE, 'package.json'), '[]');
    const manifest = node(measureScript(known, t.roots) + follow);

    expect(synced.stdout).toMatch(/^[^\n]+\nFOLLOWED$/);
    expect(absent.stdout).toMatch(/^[^\n]+\nFOLLOWED$/);
    expect(parseMeasurement(linked.stdout.split('\n')[0] ?? '', NAMES).packages[1]).toMatchObject({
      copy: 'unrecognized',
    });
    for (const result of [stale, unknownOne, linked, manifest])
      expect(result).toEqual({
        status: 0,
        stdout: expect.stringMatching(/^[^\n]+\n$/) as unknown,
        stderr: '',
      });
  });

  it('precedes the real composition script without a name clash', async () => {
    const t = tree();
    let composition = '';
    await readManagedComposition(
      (script) => {
        composition = script;
        return Promise.reject(new Error('captured'));
      },
      ['office-agents'],
      [],
      ['office-writer'],
    ).catch(() => undefined);
    const { packages } = measured(t);
    const known = NAMES.map((name, index) => ({ name, known: packages[index]?.seed ?? '' }));

    const synced = node(measureScript(known, t.roots) + composition);
    const unsynced = node(measureScript(unknown, t.roots) + composition);

    expect(composition).toContain('Invalid managed composition');
    expect(synced).toEqual({
      status: 1,
      stdout: expect.stringMatching(/^[^\n]+\n$/) as unknown,
      stderr: 'Invalid managed composition\n',
    });
    expect(unsynced).toEqual({
      status: 0,
      stdout: node(measureScript(unknown, t.roots)).stdout,
      stderr: '',
    });
  });

  it('refuses a package name that could leave node_modules', () => {
    for (const name of ['../x', '@scope/../x', '/abs', 'a/b/c', '.hidden', 'A', 'a\nb'])
      expect(() => measureScript([{ name, known: '' }])).toThrow('Invalid profile package');
    expect(() => copyDigestScript(['..'])).toThrow('Invalid profile package');
    expect(() => replaceScript(['@x/..'])).toThrow('Invalid profile package');
  });
});

describe('copy digest', () => {
  it.each([
    ['node_modules', ''],
    ['the scope directory', '@dsh-team'],
    ['the package directory', OFFICE],
  ])('reports unrecognized without following %s as a symlink', (_label, part) => {
    const t = tree();
    const path = join(t.modules, part);
    rmSync(path, { recursive: true });
    symlinkSync(join(t.outside, part === OFFICE ? '' : '..'), path);
    const before = t.snapshot();

    const result = node(copyDigestScript([OFFICE], t.roots));

    expect(parseCopyDigests(result.stdout, [OFFICE])).toEqual([null]);
    expect(result.stdout).not.toContain('sentinel');
    expect(t.snapshot()).toEqual(before);
  });

  function expectCopyUnrecognized(change: (copy: string) => void) {
    const t = tree();
    change(join(t.modules, OFFICE));

    expect(digests(t)).toEqual([null, expect.stringMatching(/^[0-9a-f]{64}$/) as unknown]);
  }

  it.skipIf(ROOT).each([
    [
      'an unreadable file',
      (copy: string) => {
        chmodSync(join(copy, 'lib', 'index.js'), 0o000);
      },
    ],
    [
      'an unreadable directory',
      (copy: string) => {
        chmodSync(join(copy, 'agents'), 0o000);
      },
    ],
  ])('reports unrecognized for %s and still exits 0 (not as root)', (_label, change) => {
    expectCopyUnrecognized(change);
  });

  it.each([
    [
      'an absent copy',
      (copy: string) => {
        rmSync(copy, { recursive: true });
      },
    ],
    [
      'a manifest defect',
      (copy: string) => {
        writeFileSync(join(copy, 'package.json'), '1');
      },
    ],
  ])('reports unrecognized for %s and still exits 0', (_label, change) => {
    expectCopyUnrecognized(change);
  });

  it('reports unrecognized for every package when the profile is not a real directory', () => {
    const t = tree();
    rmSync(t.web, { recursive: true });
    symlinkSync(t.outside, t.web);

    expect(digests(t)).toEqual([null, null]);
  });

  // APFS refuses names that are not UTF-8, so only filesystems that store raw bytes can hold one.
  it.runIf(process.platform === 'linux')('reports an undecodable file name unrecognized', () => {
    const t = tree();
    const directory = Buffer.from(join(t.modules, OFFICE, 'agents'));
    writeFileSync(Buffer.concat([directory, Buffer.from([0x2f, 0xff, 0xfe])]), 'x');

    expect(digests(t)).toEqual([null, expect.stringMatching(/^[0-9a-f]{64}$/) as unknown]);
  });
});

describe('replacement', () => {
  function replaced(t: ReturnType<typeof tree>, names = [OFFICE]) {
    const result = node(replaceScript(names, t.roots));
    expect(result).toEqual({ status: 0, stdout: '', stderr: '' });
  }

  function untouched(t: ReturnType<typeof tree>) {
    return {
      sidebar: snapshot(join(t.modules, SIDEBAR)),
      other: snapshot(join(t.modules, 'other')),
      manifest: readFileSync(join(t.web, 'package.json'), 'utf8'),
      cordis: readFileSync(join(t.web, 'cordis.yml'), 'utf8'),
      outside: t.snapshot(),
    };
  }

  function expectSeedCopy(t: ReturnType<typeof tree>) {
    const [seed] = measured(t).packages;
    expect(digests(t, [OFFICE])).toEqual([seed?.seed]);
    const copy = join(t.modules, OFFICE);
    writeFileSync(join(copy, 'lib', 'index.js'), 'writable');
    mkdirSync(join(copy, 'agents', 'new'));
  }

  it('replaces only the named package with a writable seed copy', () => {
    const t = tree();
    const copy = join(t.modules, OFFICE);
    writeFileSync(join(copy, 'agents', 'writer.md'), 'employee edit');
    writeFileSync(join(copy, 'extra.txt'), 'extra');
    const before = untouched(t);

    replaced(t);

    expectSeedCopy(t);
    expect(untouched(t)).toEqual(before);
  });

  it('creates a missing node_modules and scope but nothing else', () => {
    const t = tree();
    rmSync(t.modules, { recursive: true });

    replaced(t);

    expect(readdirSync(t.modules)).toEqual(['@dsh-team']);
    expectSeedCopy(t);
  });

  it('removes a symlinked target itself, never its destination', () => {
    const t = tree();
    const copy = join(t.modules, OFFICE);
    rmSync(copy, { recursive: true });
    symlinkSync(t.outside, copy);
    const before = untouched(t);

    replaced(t);

    expectSeedCopy(t);
    expect(untouched(t)).toEqual(before);
  });

  it.skipIf(ROOT)('retries over a read-only leftover of an interrupted copy (not as root)', () => {
    const t = tree();
    const copy = join(t.modules, OFFICE);
    rmSync(join(copy, 'lib', 'index.js'));
    readOnly(copy);

    replaced(t);

    expectSeedCopy(t);
  });

  it.skipIf(ROOT).each(['replacement', 'reset'] as const)(
    'succeeds for a %s over an employee directory of mode 000 (not as root)',
    (kind) => {
      const t = tree();
      const before = untouched(t);
      const { mode } = statSync(join(t.modules, 'other'));
      chmodSync(join(t.modules, OFFICE, 'agents'), 0o000);
      chmodSync(join(t.modules, 'other'), 0o000);

      const result = node(
        kind === 'reset' ? restoreScript(t.roots) : replaceScript([OFFICE], t.roots),
      );

      expect(result).toEqual({ status: 0, stdout: '', stderr: '' });
      expectSeedCopy(t);
      if (kind === 'replacement') {
        expect(lstatSync(join(t.modules, 'other')).mode & 0o777).toBe(0);
        chmodSync(join(t.modules, 'other'), mode & 0o7777);
        expect(untouched(t)).toEqual(before);
      } else expect(readdirSync(t.modules).sort()).toEqual(['@dsh-team', SIDEBAR]);
    },
  );

  it.each([
    ['node_modules', ''],
    ['the scope directory', '@dsh-team'],
    ['profiles/web', '..'],
    ['profiles', '../..'],
  ])('exits 1 without following %s as a symlink', (_label, part) => {
    const t = tree();
    const path = join(t.modules, part);
    rmSync(path, { recursive: true });
    symlinkSync(t.outside, path);
    mkdirSync(join(t.outside, '@dsh-team', 'office-agents'), { recursive: true });
    const before = t.snapshot();

    const result = node(replaceScript([OFFICE], t.roots));

    expect(result).toEqual({ status: 1, stdout: '', stderr: 'Profile sync replacement failed\n' });
    expect(t.snapshot()).toEqual(before);
  });

  it('exits 1 when a later package fails, after replacing the earlier one', () => {
    const t = tree();
    writable(t.seed);
    rmSync(join(t.seed, 'web', 'node_modules', SIDEBAR), { recursive: true });
    writeFileSync(join(t.modules, OFFICE, 'extra.txt'), 'extra');

    const result = node(replaceScript([OFFICE, SIDEBAR], t.roots));

    expect(result).toEqual({ status: 1, stdout: '', stderr: 'Profile sync replacement failed\n' });
    expect(readdirSync(join(t.modules, OFFICE))).not.toContain('extra.txt');
  });
});

describe('restoration', () => {
  it('replaces the whole profiles tree with a writable seed copy, removing a symlinked profiles', () => {
    const t = tree();
    rmSync(join(t.home, 'profiles'), { recursive: true });
    symlinkSync(t.outside, join(t.home, 'profiles'));
    const before = t.snapshot();

    expect(node(restoreScript(t.roots))).toEqual({ status: 0, stdout: '', stderr: '' });

    expect(lstatSync(join(t.home, 'profiles')).isDirectory()).toBe(true);
    expect(readdirSync(t.modules).sort()).toEqual(['@dsh-team', SIDEBAR]);
    writeFileSync(join(t.modules, OFFICE, 'lib', 'index.js'), 'writable');
    expect(t.snapshot()).toEqual(before);
  });
});

describe('output parsing', () => {
  const SEED = 'a'.repeat(64);
  const row = (overrides: Record<string, unknown> = {}) => ({
    name: OFFICE,
    seed: SEED,
    seedVersion: '0.3.0',
    copy: 'present',
    version: '0.3.0',
    ...overrides,
  });
  const line = (packages: unknown[], recognized: unknown = true) =>
    JSON.stringify({ recognized, packages });

  it('accepts every closed copy shape', () => {
    const shapes = [
      row(),
      row({ version: null }),
      ...(['absent', 'unrecognized', 'manifest'] as const).map((copy) => ({
        name: OFFICE,
        seed: SEED,
        seedVersion: '0.3.0',
        copy,
      })),
    ];

    expect(
      parseMeasurement(
        line(shapes),
        shapes.map(() => OFFICE),
      ).packages,
    ).toEqual([
      { seed: SEED, seedVersion: '0.3.0', copy: 'present', version: '0.3.0' },
      { seed: SEED, seedVersion: '0.3.0', copy: 'present', version: null },
      { seed: SEED, seedVersion: '0.3.0', copy: 'absent' },
      { seed: SEED, seedVersion: '0.3.0', copy: 'unrecognized' },
      { seed: SEED, seedVersion: '0.3.0', copy: 'manifest' },
    ]);
  });

  it.each([
    ['not JSON', '{'],
    ['an extra key', JSON.stringify({ recognized: true, packages: [row()], path: '/x' })],
    ['a missing key', JSON.stringify({ packages: [row()] })],
    ['a non-boolean recognition', line([row()], 'true')],
    ['another package', line([row({ name: SIDEBAR })])],
    ['a missing package', line([])],
    ['an extra package', line([row(), row()])],
    ['a short seed digest', line([row({ seed: 'a'.repeat(63) })])],
    ['an uppercase seed digest', line([row({ seed: 'A'.repeat(64) })])],
    ['an empty seed version', line([row({ seedVersion: '' })])],
    ['a non-ASCII copy version', line([row({ version: 'é' })])],
    ['a present copy without version', line([{ ...row(), version: undefined }])],
    ['an absent copy with a version', line([row({ copy: 'absent' })])],
    ['an unknown copy shape', line([{ ...row({ copy: 'other' }), version: undefined }])],
    ['an extra package key', line([row({ path: '/x' })])],
  ])('rejects a measurement with %s', (_label, text) => {
    expect(() => parseMeasurement(text, [OFFICE])).toThrow('Invalid profile sync output');
  });

  it('reads copy digests in order with null for unrecognized', () => {
    const stdout = `${JSON.stringify({
      packages: [
        { name: OFFICE, copy: SEED },
        { name: SIDEBAR, copy: 'unrecognized' },
      ],
    })}\n`;

    expect(parseCopyDigests(stdout, NAMES)).toEqual([SEED, null]);
  });

  it.each([
    ['not JSON', ''],
    ['an extra key', JSON.stringify({ packages: [{ name: OFFICE, copy: SEED }], extra: 1 })],
    ['another package', JSON.stringify({ packages: [{ name: SIDEBAR, copy: SEED }] })],
    ['a missing package', JSON.stringify({ packages: [] })],
    ['a non-digest', JSON.stringify({ packages: [{ name: OFFICE, copy: 'absent' }] })],
    [
      'a present copy',
      JSON.stringify({ packages: [{ name: OFFICE, copy: 'present', version: '1' }] }),
    ],
    [
      'an extra package key',
      JSON.stringify({ packages: [{ name: OFFICE, copy: SEED, path: '/' }] }),
    ],
  ])('rejects copy digests with %s', (_label, stdout) => {
    expect(() => parseCopyDigests(stdout, [OFFICE])).toThrow('Invalid profile sync output');
  });
});
