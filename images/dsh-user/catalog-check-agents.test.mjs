import { appendFileSync, lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { imageTree, OPT, removeImageTrees, run, write } from './catalog-check-fixture.mjs';

afterEach(removeImageTrees);

const OFFICE = `${OPT}/office-agents`;
const UNREADABLE = `agents manifest unreadable: ${OFFICE}/agents.json\n`;
// The repository manifest's ids, in order: imageTree copies the same agents.json and presets.
const IDS = JSON.parse(
  readFileSync(new URL('../../plugins/office-agents/agents.json', import.meta.url), 'utf8'),
).agents.map(({ id }) => id);
const REVERSED = [...IDS].reverse().join(',');
const differ = (manifest, presets = IDS.join(',')) =>
  `agents manifest ids differ from presets: manifest=${manifest} presets=${presets}\n`;

/** Relative path -> mode and file bytes of every entry below path; the check must write nothing. */
const snapshot = (path) =>
  readdirSync(path, { recursive: true })
    .sort()
    .map((entry) => {
      const stat = lstatSync(join(path, entry));
      return [entry, stat.mode, stat.isFile() ? readFileSync(join(path, entry), 'utf8') : null];
    });

function editAgents(root, edit) {
  const manifest = JSON.parse(readFileSync(join(root, OFFICE, 'agents.json'), 'utf8'));
  write(root, `${OFFICE}/agents.json`, { ...manifest, agents: edit(manifest.agents) });
}

const reverse = (root) => editAgents(root, (agents) => agents.reverse());
const hideDsStore = (root) => write(root, `${OFFICE}/skills/shared/.DS_Store`, '');

it.each([
  ['the repository files', () => undefined, 0, ''],
  ['a reversed manifest', reverse, 1, differ(REVERSED)],
  [
    'a manifest without office-writer',
    (root) => editAgents(root, (agents) => agents.filter(({ id }) => id !== 'office-writer')),
    1,
    differ(IDS.filter((id) => id !== 'office-writer').join(',')),
  ],
  [
    'an extra preset',
    (root) =>
      appendFileSync(join(root, OFFICE, 'cordis.patch.yml'), '    - id: preset-office-extra\n'),
    1,
    differ(IDS.join(','), [...IDS, 'office-extra'].join(',')),
  ],
  ['a missing manifest', (root) => rmSync(join(root, OFFICE, 'agents.json')), 1, UNREADABLE],
  ...['{', '[]', '{"agents":{}}', '{"agents":[{"id":1}]}'].map((content) => [
    `the manifest ${content}`,
    (root) => write(root, `${OFFICE}/agents.json`, content),
    1,
    UNREADABLE,
  ]),
  [
    'missing presets',
    (root) => rmSync(join(root, OFFICE, 'cordis.patch.yml')),
    1,
    `agents presets unreadable: ${OFFICE}/cordis.patch.yml\n`,
  ],
  [
    'a missing skills directory',
    (root) => rmSync(join(root, OFFICE, 'skills'), { recursive: true }),
    1,
    `skills directory unreadable: ${OFFICE}/skills\n`,
  ],
  ['a .DS_Store', hideDsStore, 1, `skills entry hidden: ${OFFICE}/skills/shared/.DS_Store\n`],
  [
    'a dot-named directory, reported alone',
    (root) => write(root, `${OFFICE}/skills/.cache/x.md`, ''),
    1,
    `skills entry hidden: ${OFFICE}/skills/.cache\n`,
  ],
  [
    'a dot inside a file name',
    (root) => write(root, `${OFFICE}/skills/shared/official-writing/notes.v2.md`, ''),
    0,
    '',
  ],
  [
    'a reversed manifest and a .DS_Store, the id comparison first',
    (root) => {
      reverse(root);
      hideDsStore(root);
    },
    1,
    differ(REVERSED) + `skills entry hidden: ${OFFICE}/skills/shared/.DS_Store\n`,
  ],
])('checks the office manifest ids and skills entries for %s', (_name, change, status, stderr) => {
  const { root } = imageTree(false);
  change(root);
  const before = snapshot(join(root, OFFICE));

  expect(run(['agents', '--root', root])).toEqual({ status, stderr });
  expect(snapshot(join(root, OFFICE))).toEqual(before);
});
