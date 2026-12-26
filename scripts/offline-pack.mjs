// `pnpm offline:pack <sha>`: the offline install package of a reviewed commit in
// <root>/.run/offline-pack/dsh-team-<sha12>/, accepted by its own `deploy/import.sh --verify-only`.
// Contract: openspec/changes/stage-3-agents-offline-capacity/tasks.md task 28.2.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { buildImages } from './vps-lane-build.mjs';
import { capture, LaneRefusal, repositoryRoot, SHA } from './vps-lane-record.mjs';
import { sha256File } from './vps-lane-remote.mjs';
import { DOCUMENT_SERVER_IMAGE, probeFonts } from './test-stack-prerequisites.mjs';

// The package's source files, taken from `git archive <sha>`, in byte order. A group that adds a
// package file adds it here, to the tree in offline-pack.integration.test.ts and to the fixture.
const CAPACITY = 'scripts/capacity.mjs';
const INTERFACE = 'scripts/capacity-interface.mjs';
const FILES = [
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
  CAPACITY,
];
// The OCI index digest of onlyoffice/documentserver:9.4.0 on Docker Hub (baseline §4).
const PIN = 'sha256:e3da62a847b9a5d51a11f73cfea1d9c13c3be3809614490d4edddcf01dcf919b';
const PINNED = `${DOCUMENT_SERVER_IMAGE.slice(0, DOCUMENT_SERVER_IMAGE.lastIndexOf(':'))}@${PIN}`;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

const log = (line) => process.stdout.write(`offline-pack: ${line}\n`);
/** Directories and files below `base`, relative, in readdir order. */
const entries = (base) =>
  readdirSync(base, { recursive: true, withFileTypes: true }).map((entry) => ({
    entry,
    path: relative(base, join(entry.parentPath, entry.name)),
  }));

/** `docker image inspect --format <format> <ref>`: its stdout, or undefined when absent. */
function inspectLocal(format, ref) {
  const result = spawnSync('docker', ['image', 'inspect', '--format', format, ref], {
    encoding: 'utf8',
  });
  if (result.status === 0) return result.stdout;
  if (result.status !== null && String(result.stderr).includes('No such image')) return undefined;
  throw new LaneRefusal(`cannot check local image ${ref}`);
}

/** The regular font files below `fonts`, refusing any other kind of entry by name. */
function fontFiles(fonts) {
  if (!probeFonts(fonts))
    throw new LaneRefusal('assets/fonts directory missing or has no font file');
  const found = entries(fonts);
  const other = found.find(({ entry }) => !entry.isDirectory() && !entry.isFile());
  if (other) {
    const shown = other.path.replace(/[\p{Cc}\\]/gu, '');
    throw new LaneRefusal(`not a regular file: assets/fonts/${shown}`);
  }
  return found.filter(({ entry }) => entry.isFile()).map(({ path }) => path);
}

/** Every refusal before the first write, pull or build, in the contract's order. */
function precheck(args) {
  if (args.length !== 1) throw new LaneRefusal('usage: pnpm offline:pack <sha>', 2);
  const [sha] = args;
  if (!SHA.test(sha))
    throw new LaneRefusal('the argument must be a full 40-character lowercase commit sha', 2);
  const root = repositoryRoot();
  const at = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], {
    cwd: root,
    encoding: 'utf8',
  });
  if (at.stdout?.trim() !== sha) throw new LaneRefusal(`${sha} is not a commit in this repository`);
  const fonts = fontFiles(join(root, 'assets/fonts'));
  const sha12 = sha.slice(0, 12);
  const out = join(root, '.run', 'offline-pack');
  const pkg = join(out, `dsh-team-${sha12}`);
  for (const path of [pkg, `${pkg}.work`])
    if (existsSync(path)) throw new LaneRefusal(`${path} exists; remove it first`);
  const tags = { platform: `dsh-team-platform:${sha12}`, user: `dsh-team-user:${sha12}` };
  for (const tag of Object.values(tags))
    if (inspectLocal('{{.Id}}', tag) !== undefined)
      throw new LaneRefusal(`${tag} is already a local image; remove it first`);
  const digests = inspectLocal('{{json .RepoDigests}}', DOCUMENT_SERVER_IMAGE);
  if (digests === undefined)
    throw new LaneRefusal(
      `${DOCUMENT_SERVER_IMAGE} is not local; docker pull ${DOCUMENT_SERVER_IMAGE} first`,
    );
  if (!JSON.parse(digests)?.includes(PINNED))
    throw new LaneRefusal(`local ${DOCUMENT_SERVER_IMAGE} is not ${PIN}; it is left unchanged`);
  return { root, sha, fonts, out, pkg, tags: { ...tags, documentserver: DOCUMENT_SERVER_IMAGE } };
}

/**
 * The digests of a saved archive's one image manifest (attestations excluded) and its linux/amd64
 * config, read without unpacking; the Document Server's manifest must also name its image.
 */
function readArchive(stage, role, tag) {
  const archive = join(stage, 'images', `${role}.tar`);
  const member = (path) => JSON.parse(capture('tar', ['-xOf', archive, path]));
  const refuse = (reason) => new LaneRefusal(`images/${role}.tar: ${reason}`);
  const images = member('index.json').manifests.filter(
    (manifest) => !Object.hasOwn(manifest.annotations ?? {}, 'io.containerd.manifest.subject'),
  );
  if (images.length !== 1 || !DIGEST.test(images[0].digest))
    throw refuse('index.json must name exactly one image manifest');
  const tagged = member('manifest.json');
  const config = tagged[0]?.Config;
  const exact = tagged.length === 1 && JSON.stringify(tagged[0].RepoTags) === JSON.stringify([tag]);
  if (!exact || !/^blobs\/sha256\/[0-9a-f]{64}$/.test(config))
    throw refuse(`manifest.json must tag exactly ${tag}`);
  const { os, architecture } = member(config);
  if (os !== 'linux' || architecture !== 'amd64')
    throw refuse(`image is ${os}/${architecture}, not linux/amd64`);
  const name = `docker.io/${DOCUMENT_SERVER_IMAGE}`;
  if (role === 'documentserver' && images[0].annotations?.['io.containerd.image.name'] !== name)
    throw refuse(`index.json does not name ${name}`);
  return { manifest: images[0].digest, config: `sha256:${config.slice('blobs/sha256/'.length)}` };
}

// moduleRequests includes only static imports. Reject import-call syntax even when the
// argument is computed or comments intervene. Only the literal import.meta and static
// imports are needed here. Deliberately conservative even in non-executable text.
function hasDynamicImport(source) {
  const trivia = /\s+|\/\/[^\n\r\u2028\u2029]*|\/\*[\s\S]*?\*\//uy;
  for (const token of source.matchAll(/\bimport\b/g)) {
    let next = token.index + token[0].length;
    trivia.lastIndex = next;
    while (trivia.test(source)) next = trivia.lastIndex;
    if (source[next] === '(') return true;
  }
  return false;
}

// Node exposes the ES module parser behind a process flag. Parse only, never evaluate an
// archived script during packaging. Keep diagnostics independent of script contents.
function validateCapacity(sources) {
  if (sources.some(hasDynamicImport)) throw new LaneRefusal('dynamic capacity import');
  const parser = `
    import { readFileSync } from 'node:fs';
    import { isBuiltin } from 'node:module';
    import { SourceTextModule } from 'node:vm';
    for (const source of JSON.parse(readFileSync(0, 'utf8'))) {
      const { moduleRequests } = new SourceTextModule(source);
      if (moduleRequests.some(({specifier}) => !isBuiltin(specifier))) process.exitCode = 1;
    }
  `;
  const result = spawnSync(
    process.execPath,
    ['--experimental-vm-modules', '--input-type=module', '-e', parser],
    {
      input: JSON.stringify(sources),
      env: {},
      stdio: ['pipe', 'ignore', 'ignore'],
    },
  );
  if (result.status !== 0) throw new LaneRefusal('invalid capacity module');
}

// One static named import, matched by the interface's final export. No resolution of paths
// from source text. The two modules share no private names and need only Node built-ins.
function assembleCapacity(stage, split) {
  const source = (path) => {
    const file = join(stage, path);
    if (!lstatSync(file).isFile()) throw new LaneRefusal('invalid capacity file');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
  };
  const entry = source(CAPACITY);
  if (!split) return validateCapacity([entry]);
  const helper = source(INTERFACE);
  const seam = /^import (\{[\w,\s]+\}) from '\.\/capacity-interface\.mjs';\n/m.exec(entry);
  const end = 'export ' + seam?.[1] + ';\n';
  if (!seam || !helper.endsWith(end)) throw new LaneRefusal('invalid capacity interface');
  const combined = entry.replace(seam[0], () => helper.slice(0, -end.length));
  validateCapacity([helper, combined]);
  writeFileSync(join(stage, CAPACITY), combined);
  rmSync(join(stage, INTERFACE));
}

/** Steps 1-8 into `stage`; any failure propagates to the caller's cleanup. */
async function assemble({ root, sha, fonts, tags }, work, stage) {
  mkdirSync(join(stage, 'images'), { recursive: true });
  // Earlier commits already have a standalone entry. Do not borrow modules from the checkout.
  const split =
    capture('git', ['ls-tree', '--name-only', sha, '--', INTERFACE], { cwd: root }).trim() ===
    INTERFACE;
  const filesToExtract = split ? [...FILES, INTERFACE] : FILES;
  capture(
    'git',
    ['archive', '--format=tar', '-o', join(work, 'files.tar'), sha, '--', ...filesToExtract],
    {
      cwd: root,
    },
  );
  capture('tar', ['-xf', join(work, 'files.tar')], { cwd: stage });
  assembleCapacity(stage, split);

  log(`pull ${PINNED}`);
  capture('docker', ['pull', '--platform', 'linux/amd64', PINNED]);
  const saved = join(stage, 'images', 'documentserver.tar');
  capture('docker', ['save', '--platform', 'linux/amd64', '-o', saved, DOCUMENT_SERVER_IMAGE]);
  const read = { documentserver: readArchive(stage, 'documentserver', tags.documentserver) };

  log(`build images from ${sha}`);
  const build = join(work, 'build');
  const built = await buildImages({
    root,
    sha,
    build,
    tags: { platform: tags.platform, user: tags.user },
    labels: { 'dsh-team.source-sha': sha },
  });
  const hashes = {};
  for (const role of ['platform', 'user']) {
    renameSync(join(build, `${role}-image.tar`), join(stage, 'images', `${role}.tar`));
    read[role] = readArchive(stage, role, tags[role]);
    hashes[`images/${role}.tar`] = built[role].sha256;
  }

  for (const path of fonts) {
    mkdirSync(dirname(join(stage, 'assets/fonts', path)), { recursive: true });
    copyFileSync(join(root, 'assets/fonts', path), join(stage, 'assets/fonts', path));
  }
  // Entry types are lstat's: a symbolic link is never chmodded, so nothing outside the stage is.
  for (const { entry, path } of entries(stage)) {
    if (entry.isDirectory()) chmodSync(join(stage, path), 0o755);
    else if (entry.isFile())
      chmodSync(join(stage, path), /^deploy\/[^/]+\.sh$/.test(path) ? 0o755 : 0o644);
  }
  chmodSync(stage, 0o755);

  const rows = ['platform', 'user', 'documentserver'].map(
    (role) =>
      `    {"role": "${role}", "archive": "images/${role}.tar", "tag": "${tags[role]}", ` +
      `"manifest": "${read[role].manifest}", "config": "${read[role].config}"}`,
  );
  writeFileSync(join(stage, 'images.json'), `{\n  "images": [\n${rows.join(',\n')}\n  ]\n}\n`);
  const files = entries(stage)
    .filter(({ entry }) => entry.isFile())
    .map(({ path }) => path)
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const lines = [];
  for (const path of files)
    lines.push(`${hashes[path] ?? (await sha256File(join(stage, path)))}  ${path}\n`);
  writeFileSync(join(stage, 'manifest.sha256'), lines.join(''));

  const verify = spawnSync('sh', ['deploy/import.sh', '--verify-only', '.'], {
    cwd: stage,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  if (verify.status !== 0)
    throw new LaneRefusal('deploy/import.sh --verify-only refused the package');
}

async function pack(args) {
  const target = precheck(args);
  process.umask(0o022);
  mkdirSync(target.out, { recursive: true });
  const work = `${target.pkg}.work`;
  // Outside the cleanup: EEXIST is another process's claim, never ours to remove.
  try {
    mkdirSync(work, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') throw new LaneRefusal(`${work} was claimed concurrently`);
    throw error;
  }
  try {
    const stage = join(work, `dsh-team-${target.sha.slice(0, 12)}`);
    await assemble(target, work, stage);
    renameSync(stage, target.pkg);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  log(`wrote ${target.pkg}`);
}

try {
  await pack(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`offline-pack: ${error.message}\n`);
  process.exitCode = error instanceof LaneRefusal ? error.code : 1;
}
