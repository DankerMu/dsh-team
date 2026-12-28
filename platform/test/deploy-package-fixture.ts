import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../deploy/import.sh', import.meta.url));
// Logs every call; `load` fails for the archive named by DOCKER_FAIL_LOAD; `image inspect` prints
// the ID that DOCKER_IDS lists for the tag and fails when it lists none. Silent on stderr.
const DOCKER = `#!/bin/sh
echo "$*" >> "$DOCKER_LOG"
if [ "$1" = load ]; then [ "$3" != "\${DOCKER_FAIL_LOAD:-}" ]; exit; fi
awk -v tag="$5" '$1 == tag { print $2; found = 1 } END { exit !found }' "$DOCKER_IDS"
`;
export const ROLES = ['platform', 'user', 'documentserver'] as const;
type Role = (typeof ROLES)[number];
export const TAGS: Record<Role, string> = {
  platform: 'dsh-team-platform:0123456789ab',
  user: 'dsh-team-user:0123456789ab',
  documentserver: 'onlyoffice/documentserver:9.4.0',
};
export const FONT = 'assets/fonts/思源 黑体.ttf';
export const M = 'manifest.sha256';
export const roots: string[] = [];

export const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');
export const digest = (role: Role, field: string) => `sha256:${sha256(`${role} ${field}`)}`;
export const ids = (field: string) =>
  Object.fromEntries(ROLES.map((r) => [TAGS[r], digest(r, field)]));
export type Digests = Record<Role, { manifest: string; config: string }>;
/** The group-26 layout of tasks.md, transcribed; synthetic digests unless `digests` is given. */
const entry = (role: Role, tag: string, digests?: Digests) =>
  `    {"role": "${role}", "archive": "images/${role}.tar", "tag": "${tag}", ` +
  `"manifest": "${digests?.[role].manifest ?? digest(role, 'manifest')}", ` +
  `"config": "${digests?.[role].config ?? digest(role, 'config')}"}`;
export const imagesJson = (tags = TAGS, digests?: Digests) =>
  `{\n  "images": [\n${ROLES.map((role) => entry(role, tags[role], digests)).join(',\n')}\n  ]\n}\n`;

export type Extra = Record<string, { body: string; mode: number }>;

/** A sound package: three archives, a font whose path has a space and non-ASCII, images.json,
 * plus the extra files, each listed and given its own mode. */
export function pack(extra: Extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-import-'));
  roots.push(root);
  // Named like an option: from root, the relative argument reaches the usage's `-*` branch.
  const dir = join(root, '-package');
  const files: Record<string, string> = { 'images.json': imagesJson(), [FONT]: 'font bytes' };
  for (const role of ROLES) files[`images/${role}.tar`] = `${role} archive`;
  for (const [path, { body }] of Object.entries(extra)) files[path] = body;
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  // writeFileSync's mode is masked by the umask; chmod sets the exact one.
  for (const [path, { mode }] of Object.entries(extra)) chmodSync(join(dir, path), mode);
  const lines = Object.entries(files).map(([path, body]) => `${sha256(body)}  ${path}\n`);
  writeFileSync(join(dir, M), lines.join(''));
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin', 'docker'), DOCKER, { mode: 0o755 });
  return { root, dir };
}

export function packageCommand(
  root: string,
  args: string[],
  idMap: Record<string, string> = {},
  failLoad = '',
  { script = SCRIPT, umask = '' } = {},
) {
  // The deployment host's /bin/sh is dash; no fallback shell, and no silent pass without a script.
  if (!existsSync('/bin/dash')) throw new Error('/bin/dash is missing');
  if (!existsSync(script)) throw new Error(`${script} does not exist`);
  const [log, idFile] = [join(root, 'log'), join(root, 'ids')];
  writeFileSync(log, '');
  const idLines = Object.entries(idMap).map(([tag, id]) => `${tag} ${id}\n`);
  writeFileSync(idFile, idLines.join(''));
  // spawnSync has no umask option: the child sets it, then execs the script.
  const argv = umask ? ['-c', 'umask "$0" && exec /bin/dash "$@"', umask] : [];
  const env = {
    // macOS keeps sha256sum in /sbin.
    PATH: `${join(root, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`,
    TMPDIR: root,
    DOCKER_LOG: log,
    DOCKER_IDS: idFile,
    DOCKER_FAIL_LOAD: failLoad,
  };
  const collect = (result: { status: number | null; stderr: string; stdout: string }) => {
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    // Empty stdout is undefined, which toEqual ignores: an expectation without stdout means none.
    const stdout = result.stdout || undefined;
    return { status: result.status, stderr: result.stderr, stdout, calls };
  };
  return { argv: [...argv, script, ...args], env, collect };
}

/** The install tests also exercise a caller-selected working directory and umask. */
export function run(
  root: string,
  args: string[],
  idMap: Record<string, string>,
  failLoad: string,
  options: { script: string; cwd: string; umask: string },
) {
  const { argv, env, collect } = packageCommand(root, args, idMap, failLoad, options);
  return collect(spawnSync('/bin/dash', argv, { cwd: options.cwd, encoding: 'utf8', env }));
}
