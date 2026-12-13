import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isSeq, parseDocument, Scalar, visit } from 'yaml';
import { ProfileIncompatibleError, readManagedComposition } from '../src/managed-config/index.ts';
import type { ManagedComposition } from '../src/managed-config/index.ts';

const INVALID = 'Invalid managed composition';
// The reader's image anchor: the generated script resolves app-boot from it twice (createRequire
// and loadProfileDirectory); both must point at the fake or the host's global DSH could win.
const INSTALL_ANCHOR = JSON.stringify('/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json');
// The employee home paths the script reads and writes, replaced by the run's own directory.
const PROFILE_DIR = JSON.stringify('/data/home/profiles/web');
const HOME_PATCH = JSON.stringify('/data/home/cordis.patch.yml');
// The repository's yaml@2.9.1, standing in for the copy the installed config editor depends on.
const YAML_PACKAGE = dirname(createRequire(import.meta.url).resolve('yaml/package.json'));
const PAST = new Date('2026-01-02T03:04:05Z');
const CASE_MS = 20_000;
// The child is killed this long before the case timeout, so a hung script fails as this case.
const RESERVE_MS = 5000;
const PRESET_NAME = '@deepseek-ai/dsh-agent-preset';

/**
 * Stand-in for the released `@deepseek-ai/dsh-app-boot` (0.2.1-rc.2 lib/index.js `composeEntries`
 * :1084-1089 over `applyEntryPatches` :61-104): layers are flattened, cloned and applied in order;
 * each skipped row calls `warn` once with `%C` already replaced by `JSON.stringify` of its value.
 * Every message is also logged before `warn` runs, so a rejection shows which row caused it.
 */
const FAKE_APP_BOOT = `
import { appendFileSync, readFileSync } from 'node:fs';
const LAYERS = JSON.parse(readFileSync(new URL('./layers.json', import.meta.url), 'utf8'));
const LOG = new URL('./warnings.log', import.meta.url);
export function loadProfileDirectory() {
  return { layers: LAYERS.bundles.map((patches) => ({ patches })), patches: LAYERS.profile, skippedBundles: LAYERS.skipped ?? [] };
}
export function loadOptionalPatches() {
  return LAYERS.home;
}
export function loadOverlayPatches() {
  return LAYERS.locale;
}
export function bundlePatchPaths() {
  throw new Error('no manageable bundle is read in this test');
}
export function composeEntries(layers, warn) {
  const entries = [];
  const byId = new Map();
  const index = (list) => {
    for (const entry of list) {
      if (entry.id) byId.set(entry.id, entry);
      if (entry.group && Array.isArray(entry.config)) index(entry.config);
    }
  };
  const skip = (template, ...args) => {
    let next = 0;
    const message = template.replace(/%C/g, () => JSON.stringify(args[next++]));
    appendFileSync(LOG, JSON.stringify(message) + '\\n');
    warn(message);
  };
  for (const { id, insert, name, ...overrides } of structuredClone(layers.flat())) {
    if (insert) {
      if (id) {
        const target = byId.get(id);
        if (!target) { skip('patch insert: entry %C not found', id); continue; }
        if (!target.group) { skip('patch insert: entry %C is not a group', id); continue; }
        if (!Array.isArray(target.config)) target.config = [];
        target.config.push(...insert);
      } else entries.push(...insert);
      index(insert);
      continue;
    }
    if (!id) { skip('patch: id is required for non-insert patches'); continue; }
    const target = byId.get(id);
    if (!target) { skip('patch: entry %C not found', id); continue; }
    if (name && name !== target.name) {
      skip('patch: name mismatch for %C (expected %C, got %C), skipping', id, target.name, name);
      continue;
    }
    Object.assign(target, overrides);
  }
  return entries;
}
`;

function preset(id: string) {
  return {
    id: `preset-${id}`,
    name: PRESET_NAME,
    config: { id, plugins: [{ id: 'fs', name: '@deepseek-ai/dsh-tool-fs' }] },
  };
}

const STANDARD = preset('standard');
const WRITER = preset('writer');
const LOCALE = [{ insert: [{ id: 'zh-locale', name: '@dsh-team/zh-locale' }] }];
const PLUGIN_MANAGER = { id: 'plugin-manager', name: '@deepseek-ai/dsh-plugin-manager' };
/** dsh-base-like bundle layers: a root insert, then an override of a row it inserted. */
const BUNDLES = [
  [{ insert: [STANDARD, { id: 'tools', name: 'cordis:group', group: true, config: [] }] }],
  [{ insert: [PLUGIN_MANAGER] }, { id: 'plugin-manager', config: { fallbackRegistries: [] } }],
];
// Inserted only by the overlay, which DSH applies after the profile (#601).
const UNMATCHED = { id: 'zh-locale', disabled: true };
const NOT_FOUND = 'patch: entry "zh-locale" not found';

interface Layers {
  bundles: readonly (readonly object[])[];
  profile: readonly object[];
  home?: readonly object[];
  skipped?: readonly object[];
}

/** The employee profile patch file around one run: its bytes (absent: null) and the agents disabled. */
interface Clearing {
  disabled?: readonly string[];
  file?: string | null;
  /** Whether the install tree has the config editor and its yaml (default true). */
  editor?: boolean;
}

interface ProfileFile {
  bytes: string;
  mtimeMs: number;
  mode: number;
}

interface Composed {
  outcome: unknown;
  anchors: number;
  child: SpawnSyncReturns<string> | undefined;
  warnings: string[];
  /** The profile patch file after the run, or null when absent. */
  after: ProfileFile | null;
  /** Every name in the profile directory after the run. */
  listing: string[];
}

function profileFile(path: string): ProfileFile | null {
  if (!existsSync(path)) return null;
  const { mtimeMs, mode } = statSync(path);
  return { bytes: readFileSync(path, 'utf8'), mtimeMs, mode: mode & 0o777 };
}

/** The fake install tree: app-boot with the given layers and, unless left out, the config editor. */
function installTree(root: string, layers: Layers, editor: boolean): void {
  const scope = join(root, 'node_modules', '@deepseek-ai');
  const boot = join(scope, 'dsh-app-boot');
  mkdirSync(boot, { recursive: true });
  writeFileSync(
    join(boot, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', type: 'module', main: 'index.js' }),
  );
  writeFileSync(join(boot, 'index.js'), FAKE_APP_BOOT);
  writeFileSync(join(boot, 'layers.json'), JSON.stringify({ ...layers, locale: LOCALE }));
  if (!editor) return;
  const configEditor = join(scope, 'dsh-config-editor');
  mkdirSync(join(configEditor, 'node_modules'), { recursive: true });
  writeFileSync(
    join(configEditor, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-config-editor', type: 'module' }),
  );
  symlinkSync(YAML_PACKAGE, join(configEditor, 'node_modules', 'yaml'), 'dir');
}

/**
 * Runs the reader's generated script in its own Node process, as the image does, against the fake
 * app-boot in a temporary install root; no manageable bundle is read (its copies live under /opt).
 * The profile directory is the run's own: the script never touches the host's /data/home.
 */
async function compose(layers: Layers, clearing: Clearing = {}): Promise<Composed> {
  const { disabled = [], file = null, editor = true } = clearing;
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-composition-'));
  try {
    installTree(root, layers, editor);
    const profileDir = join(root, 'home', 'profiles', 'web');
    mkdirSync(profileDir, { recursive: true });
    const patch = join(profileDir, 'cordis.patch.yml');
    if (file !== null) {
      writeFileSync(patch, file, { mode: 0o644 });
      utimesSync(patch, PAST, PAST);
    }
    const anchor = JSON.stringify(
      join(root, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    );
    let anchors = 0;
    let child: SpawnSyncReturns<string> | undefined;
    const outcome = await readManagedComposition(
      (script) => {
        anchors = script.split(INSTALL_ANCHOR).length - 1;
        const local = script
          .replaceAll(INSTALL_ANCHOR, anchor)
          .replaceAll(PROFILE_DIR, JSON.stringify(profileDir))
          .replaceAll(HOME_PATCH, JSON.stringify(join(root, 'home', 'cordis.patch.yml')));
        expect(local).not.toContain('/data/home');
        child = spawnSync(
          process.execPath,
          ['--input-type=module', '-e', local],
          // Nothing inherited: NODE_OPTIONS or NODE_PATH would change what the script resolves.
          { env: {}, encoding: 'utf8', timeout: CASE_MS - RESERVE_MS, killSignal: 'SIGKILL' },
        );
        return child.status === 0
          ? Promise.resolve(child.stdout)
          : Promise.reject(new Error(child.stderr));
      },
      [],
      [],
      disabled,
    ).catch((error: unknown) => error);
    const log = join(root, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'warnings.log');
    const warnings = existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => JSON.parse(line) as string)
      : [];
    return {
      outcome,
      anchors,
      child,
      warnings,
      after: profileFile(patch),
      listing: readdirSync(profileDir),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function accepted(composed: Composed): {
  observed: unknown;
  composition: ManagedComposition;
  clearedDefault: unknown;
} {
  expect(composed.anchors).toBe(2);
  expect(composed.child?.status).toBe(0);
  expect(composed.outcome).not.toBeInstanceOf(Error);
  const { composition, clearedDefault } = composed.outcome as {
    composition: ManagedComposition;
    clearedDefault: unknown;
  };
  return { observed: JSON.parse(composed.child?.stdout ?? ''), composition, clearedDefault };
}

function rejected(composed: Composed, warnings: readonly string[]): void {
  expect(composed.anchors).toBe(2);
  expect(composed.outcome).toBeInstanceOf(Error);
  expect(composed.outcome).toHaveProperty('message', INVALID);
  expect(composed.child?.status).toBe(1);
  expect(composed.child?.stdout).toBe('');
  expect(composed.child?.stderr).toBe(`${INVALID}\n`);
  // The failure is the composition's own: its last skip is the row under test.
  expect(composed.warnings).toEqual(warnings);
}

describe('managed composition script', () => {
  it(
    'composes the bundle layers with no profile or home rows',
    async () => {
      const { composition } = accepted(await compose({ bundles: BUNDLES, profile: [] }));
      expect(composition).toEqual({ presets: [STANDARD], localePatch: LOCALE, bundles: [] });
    },
    CASE_MS * 2,
  );

  it.each([
    ['profile', { bundles: BUNDLES, profile: [UNMATCHED] }],
    ['home', { bundles: BUNDLES, profile: [], home: [UNMATCHED] }],
  ])(
    'skips a %s row whose target is absent, as DSH does',
    async (_layer, layers: Layers) => {
      const baseline = accepted(await compose({ bundles: BUNDLES, profile: [] }));
      const composed = await compose(layers);
      const { observed, composition } = accepted(composed);
      expect(composed.warnings).toEqual([NOT_FOUND]);
      expect(observed).toEqual(baseline.observed);
      expect(composition).toEqual(baseline.composition);
    },
    CASE_MS * 2,
  );

  // JSON.stringify leaves U+2028/U+2029 unescaped, so DSH's warning carries them raw (#651).
  it.each([
    [
      'profile',
      { bundles: BUNDLES, profile: [{ id: 'a\u2028b', disabled: true }] },
      'patch: entry "a\u2028b" not found',
    ],
    [
      'home',
      { bundles: BUNDLES, profile: [], home: [{ id: 'a\u2029b', disabled: true }] },
      'patch: entry "a\u2029b" not found',
    ],
  ])(
    'skips a %s row whose absent target id contains a line separator',
    async (_layer, layers: Layers, warning: string) => {
      const baseline = accepted(await compose({ bundles: BUNDLES, profile: [] }));
      const composed = await compose(layers);
      const { observed, composition } = accepted(composed);
      expect(composed.warnings).toEqual([warning]);
      expect(observed).toEqual(baseline.observed);
      expect(composition).toEqual(baseline.composition);
    },
    CASE_MS * 2,
  );

  it(
    'returns the composition of all layers, keeping profile rows that apply around a skipped one',
    async () => {
      const composed = await compose({
        bundles: BUNDLES,
        profile: [UNMATCHED, { insert: [WRITER] }],
      });
      const { composition } = accepted(composed);
      expect(composed.warnings).toEqual([NOT_FOUND]);
      expect(composition.presets).toEqual([STANDARD, WRITER]);
    },
    CASE_MS,
  );

  it.each([
    [
      'a name mismatch',
      [{ ...PLUGIN_MANAGER, name: '@other/plugin-manager', disabled: true }],
      [
        'patch: name mismatch for "plugin-manager" (expected "@deepseek-ai/dsh-plugin-manager", got "@other/plugin-manager"), skipping',
      ],
    ],
    [
      'an insert into an absent group',
      [{ id: 'absent-group', insert: [WRITER] }],
      ['patch insert: entry "absent-group" not found'],
    ],
    [
      'an insert into a non-group',
      [{ id: 'plugin-manager', insert: [WRITER] }],
      ['patch insert: entry "plugin-manager" is not a group'],
    ],
    ['a row without id', [{ disabled: true }], ['patch: id is required for non-insert patches']],
    ['a non-string absent id', [{ id: 5, disabled: true }], ['patch: entry 5 not found']],
    [
      'a name mismatch after a skipped absent row',
      [UNMATCHED, { ...PLUGIN_MANAGER, name: '@other/plugin-manager' }],
      [
        NOT_FOUND,
        'patch: name mismatch for "plugin-manager" (expected "@deepseek-ai/dsh-plugin-manager", got "@other/plugin-manager"), skipping',
      ],
    ],
  ])(
    'rejects a profile row with %s',
    async (_label, profile: readonly object[], warnings: readonly string[]) => {
      rejected(await compose({ bundles: BUNDLES, profile }), warnings);
    },
    CASE_MS,
  );

  // A line separator in the id must not let any other warning through the whitelist (#651).
  it.each([
    [
      'a name mismatch',
      [{ insert: [{ id: 'a\u2028b', name: 'x' }] }, { id: 'a\u2028b', name: 'y' }],
      ['patch: name mismatch for "a\u2028b" (expected "x", got "y"), skipping'],
    ],
    [
      'an insert into an absent group',
      [{ id: 'a\u2028b', insert: [WRITER] }],
      ['patch insert: entry "a\u2028b" not found'],
    ],
  ])(
    'rejects a profile row with %s whose id contains a line separator',
    async (_label, profile: readonly object[], warnings: readonly string[]) => {
      rejected(await compose({ bundles: BUNDLES, profile }), warnings);
    },
    CASE_MS,
  );

  it(
    'rejects a bundle-layer row whose target is absent',
    async () => {
      rejected(await compose({ bundles: [...BUNDLES, [UNMATCHED]], profile: [] }), [NOT_FOUND]);
    },
    CASE_MS,
  );
});

/**
 * Bytes as the installed config editor writes them (0.2.1-rc.2 `ConfigEditor.edit`, lib/index.js
 * :91-121): parsed with its `!!js` tag, block style, inert expression maps as `!!js` scalars.
 */
function writerFormat(text: string): string {
  const document = parseDocument(text, {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }],
  });
  if (document.errors.length > 0 || !isSeq(document.contents)) throw new Error('Bad fixture');
  document.contents.flow = false;
  visit(document, {
    Map(_key, node) {
      if (node.items.length !== 1 || typeof node.get('__jsExpr') !== 'string') return undefined;
      const expression = new Scalar(node.get('__jsExpr'));
      expression.tag = 'tag:yaml.org,2002:js';
      return expression;
    },
  });
  return String(document);
}

const REGISTRY = (config: string, extra = '') =>
  `- id: agent-preset-registry\n  name: "@deepseek-ai/dsh-agent-preset-registry"\n${extra}  config:\n${config}`;
// Comments, other rows and a `!!js` loader expression around the employee's settings row.
const PROFILE = writerFormat(`# employee profile
- id: ui-settings-models
  disabled: true # kept
${REGISTRY('    default: office-general\n    selectedDefault: office-slides\n')}- id: preset-own
  name: "@deepseek-ai/dsh-agent-preset"
  config:
    id: own
    plugins:
      - id: skills
        name: "@deepseek-ai/dsh-skill-filesystem"
        config:
          customSkillDirs:
            - __jsExpr: "require('node:path').join(baseUrl, 'skills')"
`);
const SLIDES_LINE = '    selectedDefault: office-slides\n';
const DATA_LINE = '    selectedDefault: office-data\n';
const SLIDES = ['office-slides'];

/** Input bytes that must contain `line` exactly once; the expected output lacks only that line. */
function without(text: string, ...lines: string[]): string {
  let next = text;
  for (const line of lines) {
    expect(next.split(line)).toHaveLength(2);
    next = next.replace(line, '');
  }
  return next;
}

function cleared(composed: Composed, bytes: string, agent: string): void {
  expect(accepted(composed).clearedDefault).toBe(agent);
  expect(composed.after).toMatchObject({ bytes, mode: 0o600 });
  expect(composed.after?.mtimeMs).not.toBe(PAST.getTime());
  expect(composed.listing).toEqual(['cordis.patch.yml']);
}

function untouched(composed: Composed, file: string | null): void {
  expect(composed.after).toEqual(
    file === null ? null : { bytes: file, mtimeMs: PAST.getTime(), mode: 0o644 },
  );
  expect(composed.listing).toEqual(file === null ? [] : ['cordis.patch.yml']);
}

const EMPTY = { bundles: BUNDLES, profile: [] };

describe('managed composition script clearing a disabled personal default', () => {
  it(
    'deletes only the selectedDefault line, keeping comments, other rows and keys, and !!js',
    async () => {
      expect(PROFILE).toContain("!!js require('node:path')");
      expect(PROFILE).toContain('# employee profile\n');
      const composed = await compose(EMPTY, { disabled: SLIDES, file: PROFILE });
      cleared(composed, without(PROFILE, SLIDES_LINE), 'office-slides');
      // The composition itself is the same as without a profile file.
      const baseline = accepted(await compose(EMPTY, { disabled: SLIDES }));
      expect(accepted(composed).composition).toEqual(baseline.composition);
      expect(baseline.clearedDefault).toBeNull();
    },
    CASE_MS * 2,
  );

  it(
    'judges by the last registry row with a config and deletes the key from every row',
    async () => {
      const file = writerFormat(
        `${REGISTRY(DATA_LINE)}${REGISTRY(SLIDES_LINE, '  disabled: false\n')}- id: agent-preset-registry\n  disabled: false\n`,
      );
      const composed = await compose(EMPTY, { disabled: SLIDES, file });
      // The earlier row's enabled office-data goes too, or it would take effect once the later key
      // is gone. Both rows end with only id/name (and `disabled`): the first goes, the second stays.
      const expected = without(file, REGISTRY(DATA_LINE), `  config:\n${SLIDES_LINE}`);
      cleared(composed, expected, 'office-slides');
    },
    CASE_MS,
  );

  it.each([
    ['an enabled default', PROFILE.replace(SLIDES_LINE, DATA_LINE)],
    [
      'a disabled default overridden by a later row',
      writerFormat(`${REGISTRY(SLIDES_LINE)}${REGISTRY(DATA_LINE)}`),
    ],
    [
      'a disabled default whose later row has an empty config',
      writerFormat(`${REGISTRY(SLIDES_LINE)}- id: agent-preset-registry\n  config: {}\n`),
    ],
    [
      'only an insert row naming the registry',
      writerFormat(
        `- id: agent-preset-registry\n  insert:\n    - id: x\n      config:\n${SLIDES_LINE.replace('    ', '        ')}`,
      ),
    ],
    ['no registry row', writerFormat('- id: ui-settings-models\n  disabled: true\n')],
    ['a non-string default', PROFILE.replace(SLIDES_LINE, '    selectedDefault: 7\n')],
    ['an empty file', ''],
    [
      'a mapping instead of a sequence',
      'id: agent-preset-registry\nconfig:\n  selectedDefault: office-slides\n',
    ],
  ])(
    'leaves the file bytes and mtime unchanged for %s',
    async (_label, file) => {
      const composed = await compose(EMPTY, { disabled: SLIDES, file });
      expect(accepted(composed).clearedDefault).toBeNull();
      untouched(composed, file);
    },
    CASE_MS,
  );

  it(
    'creates no file when the employee profile has none',
    async () => {
      const composed = await compose(EMPTY, { disabled: SLIDES });
      expect(accepted(composed).clearedDefault).toBeNull();
      untouched(composed, null);
    },
    CASE_MS,
  );

  it.each([
    ['unparsable YAML', { file: `${PROFILE}- id: [unclosed\n` }],
    ['yaml that cannot be resolved from the config editor', { file: PROFILE, editor: false }],
  ])(
    'fails the composition on %s and leaves the file unchanged',
    async (_label, clearing: Clearing) => {
      const composed = await compose(EMPTY, { disabled: SLIDES, ...clearing });
      expect(composed.outcome).toHaveProperty('message', INVALID);
      expect(composed.child?.stdout).toBe('');
      expect(composed.child?.stderr).toBe(`${INVALID}\n`);
      untouched(composed, clearing.file ?? null);
    },
    CASE_MS,
  );

  it(
    'does not rewrite the profile when it is incompatible',
    async () => {
      const skipped = [{ packageName: '@deepseek-ai/dsh-base', reason: 'unreadable' }];
      const composed = await compose({ ...EMPTY, skipped }, { disabled: SLIDES, file: PROFILE });
      expect(composed.outcome).toBeInstanceOf(ProfileIncompatibleError);
      untouched(composed, PROFILE);
    },
    CASE_MS,
  );
});
