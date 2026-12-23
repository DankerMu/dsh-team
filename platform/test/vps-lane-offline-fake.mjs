// Fake `node scripts/offline-pack.mjs <sha>` for the offline lane tests (vps-lane-offline-fixture.ts):
// the fixture repository's untracked scripts/offline-pack.mjs calls `pack(<state>, argv)` in the
// lane's child. Every call is appended to <state>/calls.log as `offline-pack\x1f<script>\x1f<sha>`;
// <state>/scenario.json `pack` scripts a failure or a hold, so no image is ever built.
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { imagesJson } from './deploy-package-fixture.ts';

const IMPORT = fileURLToPath(new URL('../../deploy/import.sh', import.meta.url));
export const PACK_FAILURE = 'offline-pack: docker buildx build failed: exit code 1';

/**
 * A package its own `deploy/import.sh --verify-only` accepts: the checkout's import script,
 * three archives whose bytes carry `variant`, images.json for `sha12` and manifest.sha256 listing
 * every other file in byte order.
 */
export function writePackage(directory, sha12, variant = 'packed') {
  const tags = {
    platform: `dsh-team-platform:${sha12}`,
    user: `dsh-team-user:${sha12}`,
    documentserver: 'onlyoffice/documentserver:9.4.0',
  };
  const files = { 'deploy/import.sh': readFileSync(IMPORT), 'images.json': imagesJson(tags) };
  for (const role of Object.keys(tags)) files[`images/${role}.tar`] = `${role} ${variant}\n`;
  const paths = Object.keys(files).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const lines = [];
  for (const path of paths) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), files[path]);
    lines.push(`${createHash('sha256').update(files[path]).digest('hex')}  ${path}\n`);
  }
  writeFileSync(join(directory, 'manifest.sha256'), lines.join(''));
  return paths;
}

/**
 * `scenario.pack.fail` names a sha that fails before any write; `scenario.pack.hold` one that
 * claims its `.work`, writes <state>/pack-held, stays `holdMs` and exits 130 leaving the `.work`
 * as a pack ended by a signal does, writing last <state>/pack-closed: the run directories under
 * `.run/vps-lane/` that still exist at that moment.
 */
export async function pack(state, argv) {
  const [script = '', sha = ''] = argv.slice(1);
  const call = ['offline-pack', relative(process.cwd(), script), sha];
  appendFileSync(join(state, 'calls.log'), `${call.join('\x1f')}\n`);
  const {
    fail,
    hold,
    holdMs = 0,
  } = JSON.parse(readFileSync(join(state, 'scenario.json'), 'utf8')).pack ?? {};
  const out = join(process.cwd(), '.run', 'offline-pack', `dsh-team-${sha.slice(0, 12)}`);
  if (fail === sha) {
    process.stderr.write(`offline-pack: build images from ${sha}\n${PACK_FAILURE}\n`);
    process.exitCode = 1;
    return;
  }
  mkdirSync(`${out}.work`, { recursive: true });
  if (hold === sha) {
    writeFileSync(join(state, 'pack-held'), '');
    await delay(holdMs);
    const runs = join(process.cwd(), '.run', 'vps-lane');
    writeFileSync(
      join(state, 'pack-closed'),
      JSON.stringify(existsSync(runs) ? readdirSync(runs) : []),
    );
    process.exitCode = 130;
    return;
  }
  const stage = join(`${out}.work`, 'stage');
  writePackage(stage, sha.slice(0, 12));
  renameSync(stage, out);
  rmSync(`${out}.work`, { recursive: true });
  process.stdout.write(`offline-pack: wrote ${out}\n`);
}
