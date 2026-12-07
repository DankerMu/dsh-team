// Local image build shared by the parent-side VPS lane and the offline package: the caller's
// linux/amd64 images from `git archive <sha>`, tagged and labelled as the caller says, saved to
// OCI archives and checked. Docker runs with the extracted source as cwd and relative paths only.
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
} from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { capture, LaneRefusal } from './vps-lane-record.mjs';
import { sha256File } from './vps-lane-remote.mjs';

export const ROLES = ['platform', 'user', 'browser'];
// Files that uid 1000/nonroot must read; Docker COPY keeps context modes (pr512b: EACCES).
const LAYER_MODES = {
  platform: [
    ['app/platform/dist/db/migrations/', 'drwxr-xr-x'],
    ['app/platform/dist/db/migrations/1-initial.sql', '-rw-r--r--'],
    ['app/images/dsh-user/catalog.json', '-rw-r--r--'],
  ],
  browser: [['opt/dsh-team/probe-browser-runtime.mjs', '-rw-r--r--']],
};

/** First file not readable, or directory not traversable, by others below `base`. */
function unreadable(base, directory = base) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const mode = lstatSync(path).mode;
    if (entry.isDirectory()) {
      if ((mode & 0o005) !== 0o005) return relative(base, path);
      const nested = unreadable(base, path);
      if (nested) return nested;
    } else if (entry.isFile() && (mode & 0o004) === 0) return relative(base, path);
  }
  return undefined;
}

/** Copies exactly the files the browser Dockerfile takes from its `browser-runtime` context. */
async function browserContext(source, context) {
  const dockerfile = readFileSync(join(source, 'images/browser-verification/Dockerfile'), 'utf8');
  const names = [...dockerfile.matchAll(/COPY --from=browser-runtime \/(\S+)/g)].map((m) => m[1]);
  mkdirSync(context);
  for (const name of names) {
    if (name.includes('/') || !existsSync(join(source, 'scripts', name)))
      throw new LaneRefusal(`browser Dockerfile names ${name}, which scripts/ lacks`);
    await copyFile(join(source, 'scripts', name), join(context, name));
  }
}

function buildArguments(source) {
  const plugins = readdirSync(join(source, 'plugins'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => ['--build-context', `${entry.name}=plugins/${entry.name}`]);
  return {
    platform: ['-f', 'platform/Dockerfile', '.'],
    user: ['-f', 'images/dsh-user/Dockerfile', ...plugins, 'images/dsh-user'],
    browser: [
      '-f',
      'images/browser-verification/Dockerfile',
      '--build-context',
      'browser-runtime=../browser-context',
      'images/browser-verification',
    ],
  };
}

/** Exit code once the child closed (an abort's `error` comes before that), -1 for a signal. */
function exited(child) {
  return new Promise((resolve) => {
    child.on('error', () => undefined);
    child.once('close', (code) => resolve(code ?? -1));
  });
}

async function buildAll({ source, build, roles, tags, labels, signal }) {
  const args = buildArguments(source);
  const codes = await Promise.all(
    roles.map((role) => {
      const log = openSync(join(build, `build-${role}.log`), 'w', 0o600);
      const child = spawn(
        'docker',
        [
          'buildx',
          'build',
          '--platform',
          'linux/amd64',
          '--load',
          '--progress=plain',
          ...Object.entries(labels).flatMap(([key, value]) => ['--label', `${key}=${value}`]),
          '-t',
          tags[role],
          ...args[role],
        ],
        { cwd: source, stdio: ['ignore', log, log], signal },
      );
      return exited(child);
    }),
  );
  const failed = roles.filter((_role, index) => codes[index] !== 0);
  if (failed.length) {
    const tail = readFileSync(join(build, `build-${failed[0]}.log`), 'utf8').slice(-2000);
    throw new LaneRefusal(`image build failed: ${failed.join(', ')}\n${tail}`);
  }
}

/** True for a blob whose first non-blank byte is `{`: an index, manifest or config, not a layer. */
function jsonBlob(path) {
  const head = Buffer.alloc(64);
  const file = openSync(path, 'r');
  const read = readSync(file, head);
  closeSync(file);
  return head.toString('latin1', 0, read).trimStart().startsWith('{');
}

/** Every saved layer entry for `path` must carry `want`; later layers cannot hide a bad one. */
function checkLayerModes(oci, role, wanted) {
  const found = new Map(wanted.map(([path]) => [path, new Set()]));
  for (const hex of readdirSync(join(oci, 'blobs/sha256'))) {
    const blob = `blobs/sha256/${hex}`;
    if (jsonBlob(join(oci, blob))) continue;
    const listing = capture('tar', ['-tvf', blob], {
      cwd: oci,
      what: `saved layer unreadable: ${role} blob sha256:${hex}`,
    });
    for (const line of listing.split('\n')) {
      const fields = line.trim().split(/\s+/);
      found.get(fields.at(-1) ?? '')?.add(fields[0]);
    }
  }
  for (const [path, want] of wanted) {
    const modes = [...(found.get(path) ?? [])];
    const bad = modes.find((mode) => mode !== want);
    if (modes.length === 0 || bad)
      throw new LaneRefusal(`saved layer mode: ${path} is ${bad ?? 'missing'}, want ${want}`);
  }
}

/** Removes only the caller's tags; a tag a failed build never created is already absent. */
function removeImages(roles, tags) {
  for (const role of roles) spawnSync('docker', ['image', 'rm', tags[role]], { stdio: 'ignore' });
}

/**
 * The keys of `tags` decide which roles are built, in `ROLES` order. Builds each as `tags[role]`
 * with `labels` (in insertion order), saves it to `<build>/<role>-image.tar` and checks it, then
 * removes those tags on every path. `build` must not exist; it becomes a 0700 directory. The caller
 * sets umask 022 first: extracted source modes follow it. Returns each image's ID and archive
 * sha256. `signal` aborts the builds; the tags are removed only once every build child has ended.
 */
export async function buildImages({ root, sha, build, tags, labels, signal }) {
  mkdirSync(build, { mode: 0o700 });
  const archive = openSync(join(build, 'source.tar'), 'w', 0o600);
  capture('git', ['archive', '--format=tar', sha], {
    cwd: root,
    stdio: ['ignore', archive, 'pipe'],
  });
  const source = join(build, 'source');
  mkdirSync(source);
  capture('tar', ['-xf', '../source.tar'], { cwd: source });
  const contexts = [source];
  const roles = ROLES.filter((role) => Object.hasOwn(tags, role));
  if (roles.includes('browser')) {
    await browserContext(source, join(build, 'browser-context'));
    contexts.push(join(build, 'browser-context'));
  }
  for (const base of contexts) {
    const path = unreadable(base);
    if (path)
      throw new LaneRefusal(`build input not world-readable: ${relative(build, join(base, path))}`);
  }
  try {
    await buildAll({ source, build, roles, tags, labels, signal });
    const images = {};
    for (const role of roles) {
      const tag = tags[role];
      const identity = capture('docker', [
        'image',
        'inspect',
        '--format',
        '{{.Id}}|{{.Os}}/{{.Architecture}}',
        tag,
      ]).trim();
      const [id, platform] = identity.split('|');
      if (platform !== 'linux/amd64')
        throw new LaneRefusal(`${role} image is ${String(platform)}, not linux/amd64`);
      capture('docker', ['save', '--platform', 'linux/amd64', '-o', `../${role}-image.tar`, tag], {
        cwd: source,
      });
      images[role] = { id, sha256: await sha256File(join(build, `${role}-image.tar`)) };
    }
    for (const [role, wanted] of Object.entries(LAYER_MODES)) {
      if (!roles.includes(role)) continue;
      // One extraction per archive; each layer is listed as a file, so any tar detects compression.
      const extracted = join(build, `${role}-oci`);
      mkdirSync(extracted);
      try {
        capture('tar', ['-xf', `${role}-image.tar`, '-C', `${role}-oci`], { cwd: build });
        checkLayerModes(extracted, role, wanted);
      } finally {
        rmSync(extracted, { recursive: true, force: true });
      }
    }
    return images;
  } finally {
    removeImages(roles, tags);
  }
}
