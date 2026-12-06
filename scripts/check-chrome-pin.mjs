// The Chrome pin has one source: CHROME_VERSION in scripts/probe-browser-runtime.mjs. Code derives
// from it; a tracked or new file may spell the version only if DOCUMENTS lists it, and each listed
// document must spell the current pin, so a bump that forgets one fails here.
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { CHROME_VERSION } from './probe-browser-runtime.mjs';

const SOURCE = 'scripts/probe-browser-runtime.mjs';
// Human-facing copies kept on purpose: the platform stack table and the browser image's deps note.
const DOCUMENTS = ['platform/AGENTS.md', 'images/browser-verification/Dockerfile'];
// Dated OpenSpec records are history, not copies.
const HISTORY = 'openspec/changes/archive/';

const listed = spawnSync('git', ['ls-files', '-z', '-c', '-o', '--exclude-standard'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
if (listed.status !== 0) {
  process.stderr.write(`check-chrome-pin: git ls-files failed: ${listed.stderr}`);
  process.exit(1);
}
const problems = [];
let scanned = 0;
for (const file of new Set(listed.stdout.split('\0'))) {
  if (file === '' || file === SOURCE || file.startsWith(HISTORY)) continue;
  let text;
  try {
    if (!lstatSync(file).isFile()) continue;
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  scanned += 1;
  if (DOCUMENTS.includes(file)) {
    if (!text.includes(CHROME_VERSION))
      problems.push(`  ${file}  does not name the pinned Chrome ${CHROME_VERSION}`);
    continue;
  }
  // Backslashes are dropped first, so a regex-escaped copy counts too.
  text.split('\n').forEach((line, index) => {
    if (line.replaceAll('\\', '').includes(CHROME_VERSION))
      problems.push(`  ${file}:${String(index + 1)}  copies the Chrome pin ${CHROME_VERSION}`);
  });
}
for (const file of DOCUMENTS)
  try {
    lstatSync(file);
  } catch {
    problems.push(`  ${file}  is listed as a pin document but is missing`);
  }

if (problems.length > 0) {
  process.stderr.write(
    `check-chrome-pin: Chrome pin drift:\n${problems.join('\n')}\n` +
      `  fix: derive from CHROME_VERSION in ${SOURCE}, or update the listed document\n`,
  );
  process.exit(1);
}
process.stdout.write(
  `check-chrome-pin: ${String(scanned)} files checked; CHROME_VERSION ${CHROME_VERSION} has one source.\n`,
);
