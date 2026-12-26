import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { assertPackageTree } from './offline-package-tree.ts';

// A literal example of decision 16, independent of the packer and the assertion.
const FIXED = [
  '.env.example',
  'images.json',
  'scripts/capacity.mjs',
  'deploy/compose.yml',
  'deploy/document-server-command.conf',
  ...['import', 'install', 'backup', 'restore', 'upgrade', 'rollback'].map((x) => `deploy/${x}.sh`),
  ...['INSTALL', 'DEPLOY', 'CAPACITY_REPORT', 'INTRANET_CHECKLIST'].map((x) => `docs/${x}.md`),
  ...['platform', 'user', 'documentserver'].map((x) => `images/${x}.tar`),
];
const FONT = 'assets/fonts/中文 名称.TTC';
const MANIFEST = 'manifest.sha256';

function example(paths = [...FIXED, FONT]) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-package-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const dir = join(root, 'pkg');
  const lines = paths.map((path) => {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    const bytes = 'fixture ' + path;
    writeFileSync(file, bytes);
    return createHash('sha256').update(bytes).digest('hex') + '  ' + path + '\n';
  });
  const manifest = lines
    .sort((a, b) => Buffer.compare(Buffer.from(a.slice(66)), Buffer.from(b.slice(66))))
    .join('');
  writeFileSync(join(dir, MANIFEST), manifest);
  return { root, dir, manifest };
}

it('accepts a complete release with nested fonts, spaces and non-ASCII names', async () => {
  const { dir } = example([...FIXED, FONT, 'assets/fonts/sub/b.otf']);

  const counts = await assertPackageTree(dir);

  expect(counts).toEqual({ files: 21, directories: 7, fontFiles: 2 });
});

it.each(FIXED)('rejects a self-consistent package missing %s', async (missing) => {
  const { dir } = example([...FIXED.filter((file) => file !== missing), FONT]);

  await expect(assertPackageTree(dir)).rejects.toThrow('package files');
});

it.each(['scripts/capacity-interface.mjs', 'images/extra.tar', 'docs/notes.md', 'unexpected'])(
  'rejects a self-consistent package with an extra %s',
  async (extra) => {
    const { dir } = example([...FIXED, FONT, extra]);

    await expect(assertPackageTree(dir)).rejects.toThrow('package files');
  },
);

it.each(['docs/extra', 'empty', 'assets/fonts/sub/empty'])(
  'rejects an empty directory at %s even though the manifest covers files only',
  async (extra) => {
    const { dir } = example();
    mkdirSync(join(dir, extra), { recursive: true });

    await expect(assertPackageTree(dir)).rejects.toThrow('package directories');
  },
);

it.each(['absent', 'empty', 'non-font'])('refuses %s font input', async (kind) => {
  const { dir } = example(kind === 'non-font' ? [...FIXED, 'assets/fonts/NOTE'] : FIXED);
  if (kind === 'empty') mkdirSync(join(dir, 'assets/fonts'), { recursive: true });

  await expect(assertPackageTree(dir)).rejects.toThrow('no font');
});

it.each(['missing file', 'unlisted file', 'unlisted font', 'wrong bytes', 'no manifest'])(
  'rejects a package with a %s',
  async (change) => {
    const { dir } = example();
    if (change === 'missing file') rmSync(join(dir, 'images/user.tar'));
    if (change === 'unlisted file') writeFileSync(join(dir, 'docs/extra'), 'extra');
    if (change === 'unlisted font') writeFileSync(join(dir, 'assets/fonts/extra.otf'), 'extra');
    if (change === 'wrong bytes') writeFileSync(join(dir, FONT), 'changed');
    if (change === 'no manifest') rmSync(join(dir, MANIFEST));

    await expect(assertPackageTree(dir)).rejects.toThrow('package');
  },
);

it.each([
  ['duplicate entry', (s: string) => s + s],
  ['missing entry', (s: string) => s.slice(s.indexOf('\n') + 1)],
  ['uppercase digest', (s: string) => 'A' + s.slice(1)],
  ['wrong separator', (s: string) => s.replace('  ', ' *')],
  ['missing final newline', (s: string) => s.slice(0, -1)],
  ['self-reference', (s: string) => s + '0'.repeat(64) + '  manifest.sha256\n'],
  ['unordered entries', (s: string) => s.split('\n').reverse().join('\n').slice(1) + '\n'],
  ['parent traversal', (s: string) => s.replace(FONT, 'assets/fonts/../outside.ttf')],
  ['absolute path', (s: string) => s.replace(FONT, '/outside.ttf')],
  ['empty component', (s: string) => s.replace(FONT, 'assets/fonts//outside.ttf')],
  ['dot component', (s: string) => s.replace(FONT, 'assets/fonts/./outside.ttf')],
] as const)('rejects a manifest with %s', async (_, change) => {
  const { dir, manifest } = example();
  writeFileSync(join(dir, MANIFEST), change(manifest));

  await expect(assertPackageTree(dir)).rejects.toThrow('package manifest');
});

it.each(['bad\\name.otf', 'two\nlines.ttf', 'control\t.otc', 'del\x7f.ttf'])(
  'refuses forbidden font path bytes even with matching digests (%j)',
  async (name) => {
    const { dir } = example([...FIXED, FONT, 'assets/fonts/' + name]);

    await expect(assertPackageTree(dir)).rejects.toThrow('package path');
  },
);

it.each(['directory', 'file', 'hard link', 'symlink', 'linked directory', 'linked root', 'fifo'])(
  'rejects a substituted %s before opening package files',
  async (kind) => {
    const { root, dir } = example();
    const target =
      kind === 'linked root'
        ? dir
        : kind === 'file' || kind === 'linked directory'
          ? join(dir, 'docs')
          : join(dir, MANIFEST);
    const saved = join(root, 'saved');
    renameSync(target, saved);
    if (kind === 'directory') mkdirSync(target);
    else if (kind === 'file') writeFileSync(target, 'docs');
    else if (kind === 'hard link') linkSync(saved, target);
    else if (kind === 'fifo') execFileSync('/usr/bin/mkfifo', [target], { env: {}, timeout: 1000 });
    else symlinkSync(saved, target);

    await expect(assertPackageTree(dir)).rejects.toThrow('package');
  },
);
