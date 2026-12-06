import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// preinstalled-version-pin (design decision 12): a volume without a sync record is synced only
// while its package versions equal the seed's, so every version change must show in review.
const ROOT = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');
const show = (value) => JSON.stringify(value);

/** The manifest, the catalog's ids and packages, each repository plugin's version, the Dockerfile. */
function readRepository() {
  const entries = JSON.parse(read('images/dsh-user/catalog.json')).entries.map((entry) => ({
    id: entry.id,
    package: entry.package,
  }));
  const pluginVersions = Object.fromEntries(
    entries
      .filter(({ id }) => existsSync(new URL(`plugins/${id}/package.json`, ROOT)))
      .map(({ id }) => [id, JSON.parse(read(`plugins/${id}/package.json`)).version]),
  );
  return {
    manifest: JSON.parse(read('images/dsh-user/preinstalled-versions.json')),
    entries,
    pluginVersions,
    dockerfile: read('images/dsh-user/Dockerfile'),
  };
}

/** Versions of the whitespace-separated `<name>@<version>` tokens outside comment lines. */
function dockerfilePins(dockerfile, name) {
  return dockerfile
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n')
    .split(/\s+/)
    .filter((token) => token.startsWith(`${name}@`))
    .map((token) => token.slice(name.length + 1));
}

/** A repository plugin's package.json version, else exactly one Dockerfile install pin. */
function versionProblems(entry, expected, pluginVersions, dockerfile) {
  const name = entry.package;
  if (Object.hasOwn(pluginVersions, entry.id)) {
    const version = pluginVersions[entry.id];
    if (version === expected) return [];
    return [`${name} manifest=${show(expected)} plugins/${entry.id}/package.json=${show(version)}`];
  }
  const pins = dockerfilePins(dockerfile, name);
  if (pins.length !== 1) return [`${name} has ${String(pins.length)} Dockerfile pins, expected 1`];
  return pins[0] === expected
    ? []
    : [`${name} manifest=${show(expected)} Dockerfile=${show(pins[0])}`];
}

function pinProblems({ manifest, entries, pluginVersions, dockerfile }) {
  const keys = Object.keys(manifest);
  const packages = new Set(entries.map((entry) => entry.package));
  const sorted = [...keys].sort();
  const problems = [];
  if (keys.some((key, index) => key !== sorted[index]))
    problems.push('manifest keys are not in ascending order');
  for (const name of packages)
    if (!Object.hasOwn(manifest, name)) problems.push(`${name} is missing from the manifest`);
  for (const key of keys)
    if (!packages.has(key)) problems.push(`${key} is in the manifest but not in the catalog`);
  for (const entry of entries)
    if (Object.hasOwn(manifest, entry.package))
      problems.push(...versionProblems(entry, manifest[entry.package], pluginVersions, dockerfile));
  return problems.map((problem) => `preinstalled-version-pin: ${problem}`);
}

const repository = readRepository();
const SIDEBAR = 'dsh-better-sidebar@0.28.0';
const OFFICE = 'preinstalled-version-pin: @dsh-team/office-agents manifest="0.3.0"';
const UNSORTED = 'preinstalled-version-pin: manifest keys are not in ascending order';
const EXTRA_PLUGIN =
  'preinstalled-version-pin: @dsh-team/extra-plugin is missing from the manifest';
const pins = (count) =>
  `preinstalled-version-pin: dsh-better-sidebar has ${String(count)} Dockerfile pins, expected 1`;
const raiseOffice = (inputs) => (inputs.pluginVersions['office-agents'] = '0.4.0');
const addEntry = (inputs) =>
  inputs.entries.push({ id: 'extra-plugin', package: '@dsh-team/extra-plugin' });
const reverseKeys = (inputs) =>
  (inputs.manifest = Object.fromEntries(Object.entries(inputs.manifest).reverse()));
const appendDockerfile = (line) => (inputs) => (inputs.dockerfile += `\n${line}\n`);

it('matches every catalog package to its package.json or Dockerfile pin', () => {
  const problems = pinProblems(repository);

  expect(problems).toEqual([]);
});

it.each([
  {
    name: 'a repository plugin version changes',
    change: raiseOffice,
    expected: [`${OFFICE} plugins/office-agents/package.json="0.4.0"`],
  },
  {
    name: 'a Dockerfile install pin changes',
    change: (inputs) =>
      (inputs.dockerfile = inputs.dockerfile.replace(SIDEBAR, 'dsh-better-sidebar@0.28.1')),
    expected: [
      'preinstalled-version-pin: dsh-better-sidebar manifest="0.28.0" Dockerfile="0.28.1"',
    ],
  },
  { name: 'a catalog entry has no manifest entry', change: addEntry, expected: [EXTRA_PLUGIN] },
  {
    name: 'a manifest entry is removed',
    change: (inputs) => delete inputs.manifest['@dsh-team/zh-locale'],
    expected: ['preinstalled-version-pin: @dsh-team/zh-locale is missing from the manifest'],
  },
  {
    name: 'a manifest version changes',
    change: (inputs) => (inputs.manifest['dsh-sidebar-onlyoffice'] = '0.2.1'),
    expected: [
      'preinstalled-version-pin: dsh-sidebar-onlyoffice manifest="0.2.1" Dockerfile="0.2.0"',
    ],
  },
  {
    name: 'the manifest names a package outside the catalog',
    change: (inputs) => (inputs.manifest['extra-package'] = '0.1.0'),
    expected: ['preinstalled-version-pin: extra-package is in the manifest but not in the catalog'],
  },
  { name: 'the manifest keys are reversed', change: reverseKeys, expected: [UNSORTED] },
  {
    name: 'the Dockerfile pins a package twice',
    change: appendDockerfile(`RUN npm install ${SIDEBAR}`),
    expected: [pins(2)],
  },
  {
    name: 'the Dockerfile pin is removed',
    change: (inputs) => (inputs.dockerfile = inputs.dockerfile.replace(SIDEBAR, '')),
    expected: [pins(0)],
  },
  {
    name: 'a comment names another version',
    change: appendDockerfile('# dsh-better-sidebar@9.9.9'),
    expected: [],
  },
  {
    name: 'several rules fail at once',
    change: (inputs) => {
      reverseKeys(inputs);
      addEntry(inputs);
      raiseOffice(inputs);
      appendDockerfile(`RUN npm install ${SIDEBAR}`)(inputs);
    },
    expected: [
      UNSORTED,
      EXTRA_PLUGIN,
      pins(2),
      `${OFFICE} plugins/office-agents/package.json="0.4.0"`,
    ],
  },
])('reports exactly the problems when $name', ({ change, expected }) => {
  const inputs = structuredClone(repository);
  change(inputs);

  const problems = pinProblems(inputs);

  expect(problems).toEqual(expected);
});
