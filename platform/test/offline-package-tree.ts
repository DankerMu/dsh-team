import { isUtf8 } from 'node:buffer';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { probeFonts } from '../../scripts/test-stack-prerequisites.mjs';
import { sha256File } from '../../scripts/vps-lane-remote.mjs';

// Decision 16 after all delivery groups. Keep the expected paths independent of
// the packer's file list and of any potentially incomplete, self-consistent manifest.
export const FIXED_PACKAGE_FILES = [
  '.env.example',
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
  'scripts/capacity.mjs',
];

function inventory(root: string) {
  const files = new Set<string>();
  const directories = new Set<string>();
  // Check each component before descending. No directory or file is opened
  // through a link and no unverified manifest path is ever used for I/O.
  function visit(path: string) {
    const full = join(root, path);
    const stat = lstatSync(full);
    if (stat.isDirectory()) {
      if (path) directories.add(path);
      for (const name of readdirSync(full, { encoding: 'buffer' })) {
        const part = name.toString();
        if (!isUtf8(name) || /[\p{Cc}\\]/u.test(part) || part === '.env')
          throw new Error('unsafe offline package path');
        visit(join(path, part));
      }
    } else if (stat.isFile() && stat.nlink === 1) files.add(path);
    else throw new Error('unexpected offline package entry type');
  }
  visit('');
  return { files, directories };
}

/** Rebuild the byte-ordered manifest from the actual regular files. Stream
 * archives one at a time, including on the verification host before installation.
 * The local packer test separately checks modes before tar transport. */
export async function assertPackageTree(root: string) {
  const { files, directories } = inventory(root);
  const fonts = [...files].filter((path) => path.startsWith('assets/fonts/'));
  if (!probeFonts(join(root, 'assets/fonts'))) throw new Error('offline package has no font');
  const expected = [...FIXED_PACKAGE_FILES, ...fonts];
  if (files.size !== expected.length || expected.some((file) => !files.has(file)))
    throw new Error('unexpected offline package files');
  const parents = new Set<string>();
  for (const file of expected) {
    for (let dir = dirname(file); dir !== '.'; dir = dirname(dir)) parents.add(dir);
  }
  if (directories.size !== parents.size || [...parents].some((dir) => !directories.has(dir)))
    throw new Error('unexpected offline package directories');

  expected.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const lines = [];
  for (const file of expected) {
    if (file !== 'manifest.sha256') lines.push(`${await sha256File(join(root, file))}  ${file}\n`);
  }
  if (!readFileSync(join(root, 'manifest.sha256')).equals(Buffer.from(lines.join(''))))
    throw new Error('offline package manifest differs from the release tree');
  return { files: files.size, directories: directories.size, fontFiles: fonts.length };
}
