import { isPlainObject } from '../plain-object.ts';
import type { ManagedConfigInput } from './generate.ts';

export type ManagedComposition = Pick<ManagedConfigInput, 'presets' | 'localePatch' | 'bundles'>;

type PresetEntry = ManagedConfigInput['presets'][number];

const INVALID_COMPOSITION = 'Invalid managed composition';
const PROFILE_INCOMPATIBLE_OUTPUT = '{"profileIncompatible":true}';
const PRESET_NAME = '@deepseek-ai/dsh-agent-preset';
const INSTALL_ANCHOR = '/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json';
const PROFILE_DIR = '/data/home/profiles/web';
const HOME_PATCH = '/data/home/cordis.patch.yml';
const CANONICAL_LOCALE_PATCH =
  '/opt/dsh-team/profile-seed/web/node_modules/@dsh-team/zh-locale/cordis.patch.yml';

// Installed-image ESM payload. app-boot and the config editor's yaml are resolved from the image
// anchor at runtime; a static platform import would add a forbidden host dependency.
// Bundle ids are kebab-case catalog ids; canonical copies are root-only under /opt/dsh-team.
// Disabled agents are kebab-case manifest ids; the employee's personal default naming one of them
// is cleared from the profile patch (see clearDisabledDefault) after composing, before the output.
const managedCompositionCommand = (
  bundleIds: readonly string[],
  disabledAgents: readonly string[],
) => `\
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const FAIL = ${JSON.stringify(INVALID_COMPOSITION)};
const BUNDLE_IDS = ${JSON.stringify(bundleIds)};
const DISABLED_AGENTS = ${JSON.stringify(disabledAgents)};
const PROFILE_DIR = ${JSON.stringify(PROFILE_DIR)};
function fail() {
  process.stderr.write(FAIL + '\\n');
  process.exit(1);
}
// The effective personal default is config.selectedDefault of the last non-insert registry row
// with a config (DSH replaces config per row). When it names a disabled agent, the key is deleted
// from every such row (an earlier one would otherwise take effect), an emptied config and a row
// left with only id/name go too, like the config editor's own reset. DSH's writer's yaml (with its
// !!js tag) keeps the rest of the file; the replacement is atomic and 0600 like the writer's.
// Returns the cleared id, or null when nothing changed and the file was not written.
function clearDisabledDefault(installRequire) {
  const editor = createRequire(installRequire.resolve('@deepseek-ai/dsh-config-editor/package.json'));
  const { isMap, isSeq, parseDocument } = editor('yaml');
  const path = PROFILE_DIR + '/cordis.patch.yml';
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  const document = parseDocument(text, { customTags: [{
    tag: 'tag:yaml.org,2002:js',
    resolve: (value) => value,
  }] });
  if (document.errors.length > 0) throw new Error(FAIL);
  if (!isSeq(document.contents)) return null;
  const items = document.contents.items;
  const rows = items.filter((row) => isMap(row) && row.get('id') === 'agent-preset-registry' && !row.has('insert'));
  const effective = rows.findLast((row) => row.has('config'))?.get('config');
  const cleared = isMap(effective) ? effective.get('selectedDefault') : undefined;
  if (typeof cleared !== 'string' || !DISABLED_AGENTS.includes(cleared)) return null;
  for (const row of rows) {
    const config = row.get('config');
    if (!isMap(config) || !config.delete('selectedDefault')) continue;
    if (config.items.length === 0) row.delete('config');
    if (row.items.length === Number(row.has('id')) + Number(row.has('name'))) items.splice(items.indexOf(row), 1);
  }
  const next = path + '.' + randomUUID();
  try {
    writeFileSync(next, String(document), { mode: 0o600, flag: 'wx' });
    renameSync(next, path);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
  return cleared;
}
try {
  const require = createRequire(${JSON.stringify(INSTALL_ANCHOR)});
  const {
    loadProfileDirectory,
    composeEntries,
    loadOptionalPatches,
    loadOverlayPatches,
    bundlePatchPaths,
  } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href);
  const profile = loadProfileDirectory('dsh', PROFILE_DIR, ${JSON.stringify(INSTALL_ANCHOR)});
  // A skipped bundle comes from the profile's own list; later steps must not mask that verdict,
  // and bundle names and reasons never leave the helper.
  if (profile.skippedBundles.length > 0) {
    process.stdout.write('${PROFILE_INCOMPATIBLE_OUTPUT}');
  } else {
    const homePatch = loadOptionalPatches('dsh', ${JSON.stringify(HOME_PATCH)}) ?? [];
    const bundleLayers = profile.layers.map((layer) => layer.patches);
    composeEntries(bundleLayers, () => {
      throw new Error(FAIL);
    });
    // Rows apply in order, so bundle rows meet the same state as in the bundle-only pass, which
    // threw on any skip: a skip here is a profile/home row. Like DSH, only a row whose target is
    // absent (e.g. an overlay-inserted id) is skipped; every other skip still fails.
    const entries = composeEntries([...bundleLayers, profile.patches, homePatch], (message) => {
      if (!/^patch: entry ".*" not found$/s.test(message)) throw new Error(FAIL);
    });
    const localePatch = loadOverlayPatches('dsh', ${JSON.stringify(CANONICAL_LOCALE_PATCH)});
    const bundles = BUNDLE_IDS.map((id) => {
      const directory = '/opt/dsh-team/' + id;
      const manifest = JSON.parse(readFileSync(directory + '/package.json', 'utf8'));
      // A missing dsh.bundle or patch declaration throws here, like any unreadable file.
      const paths = bundlePatchPaths(directory, manifest.dsh?.bundle);
      return { id, patch: paths.flatMap((path) => loadOverlayPatches('dsh', path)) };
    });
    // With no disabled agent nothing can be cleared, so neither the file nor yaml is touched.
    const clearedDefault = DISABLED_AGENTS.length === 0 ? null : clearDisabledDefault(require);
    // Docker's json-file driver stores a line over 16 KiB as partial messages, and a multibyte
    // character cut at a split comes back as U+FFFD. Escaping every non-ASCII UTF-16 unit (each
    // surrogate half too) keeps the line ASCII and JSON.parse yields the same values.
    process.stdout.write(JSON.stringify({
      skippedBundles: profile.skippedBundles,
      entries,
      localePatch,
      bundles,
      clearedDefault,
    }).replace(/[\\u0080-\\uffff]/g, (unit) => '\\\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')));
  }
} catch {
  fail();
}
`;

/** The employee profile lists a bundle the installed DSH skips; only a profile reset clears it. */
export class ProfileIncompatibleError extends Error {
  constructor() {
    super('Managed composition rejected: incompatible DSH profile');
    this.name = 'ProfileIncompatibleError';
  }
}

function invalid(): never {
  throw new Error(INVALID_COMPOSITION);
}

function asObject(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    invalid();
  }
  return value;
}

function requirePlugins(value: unknown): void {
  if (!Array.isArray(value)) {
    invalid();
  }
  for (const plugin of value) {
    const record = asObject(plugin);
    if (typeof record.name !== 'string' || record.name === '') {
      invalid();
    }
    if (record.group === true) {
      requirePlugins(record.config);
    }
  }
}

function requirePreset(entry: Record<string, unknown>): PresetEntry {
  if (typeof entry.id !== 'string' || entry.id === '') {
    invalid();
  }
  const config = asObject(entry.config);
  if (typeof config.id !== 'string' || config.id === '') {
    invalid();
  }
  requirePlugins(config.plugins);
  // Validated against the generator's preset input contract; JSON.parse cannot name PresetEntry.
  return entry as PresetEntry;
}

function collectHost(entries: readonly unknown[], seen: Set<string>, presets: PresetEntry[]): void {
  for (const value of entries) {
    const entry = asObject(value);
    if (Object.hasOwn(entry, 'id')) {
      if (typeof entry.id !== 'string' || entry.id === '' || seen.has(entry.id)) {
        invalid();
      }
      seen.add(entry.id);
    }
    if (entry.group === true) {
      if (!Array.isArray(entry.config)) {
        invalid();
      }
      collectHost(entry.config, seen, presets);
    }
    if (entry.name === PRESET_NAME) {
      presets.push(requirePreset(entry));
    }
  }
}

function bundleInsertIds(row: Record<string, unknown>): string[] {
  if (!Object.hasOwn(row, 'insert')) return [];
  if (!Array.isArray(row.insert)) invalid();
  return row.insert.map((value: unknown) => {
    const entry = asObject(value);
    if (typeof entry.id !== 'string' || entry.id === '') invalid();
    if (entry.name === PRESET_NAME) requirePreset(entry);
    return entry.id;
  });
}

function projectBundles(
  value: unknown,
  requested: { readonly forced: readonly string[]; readonly employee: readonly string[] },
  seen: ReadonlySet<string>,
): ManagedComposition['bundles'] {
  const bundleIds = [...requested.forced, ...requested.employee];
  if (!Array.isArray(value) || value.length !== bundleIds.length) invalid();
  return bundleIds.map((id, index) => {
    const bundle = asObject(value[index]);
    if (bundle.id !== id || !Array.isArray(bundle.patch)) invalid();
    const ids = bundle.patch.flatMap((row: unknown) => bundleInsertIds(asObject(row)));
    const found = ids.filter((entry) => seen.has(entry)).length;
    // A partially composed forced bundle is neither safely re-insertable nor enabled; an employee
    // bundle's rows are the employee's, and only its canonical patch is used.
    if (index < requested.forced.length && found !== 0 && found !== ids.length) invalid();
    // Rows were validated as JSON objects; the generator accepts arbitrary JSON rows.
    const patch = bundle.patch as ManagedComposition['bundles'][number]['patch'];
    return { id, patch, present: ids.length !== 0 && found === ids.length };
  });
}

function projectComposition(
  observed: unknown,
  requested: Parameters<typeof projectBundles>[1],
): ManagedComposition {
  const record = asObject(observed);
  if (!Array.isArray(record.skippedBundles) || record.skippedBundles.length > 0) {
    invalid();
  }
  if (!Array.isArray(record.entries) || !Array.isArray(record.localePatch)) {
    invalid();
  }
  if (record.localePatch.length === 0) {
    invalid();
  }
  for (const row of record.localePatch) {
    asObject(row);
  }
  const presets: PresetEntry[] = [];
  const seen = new Set<string>();
  collectHost(record.entries, seen, presets);
  if (presets.length === 0) {
    invalid();
  }
  const bundles = projectBundles(record.bundles, requested, seen);
  // Locale rows are validated as JSON objects; the generator accepts arbitrary JSON.
  return { presets, localePatch: record.localePatch as ManagedComposition['localePatch'], bundles };
}

/**
 * `bundleIds` are the forced-state manageable catalog ids, validated whole; `employeeBundleIds`
 * are `employee` bundles whose canonical patch the caller needs (the office bundle while an agent
 * is disabled), structurally validated but never rejected for partial presence. Results follow
 * that order. No other `employee` bundle is read. `disabledAgents` are this start's disabled
 * specialists: `clearedDefault` is the one whose personal default the helper removed from the
 * employee's profile patch, or null.
 */
export async function readManagedComposition(
  execute: (script: string) => Promise<string>,
  bundleIds: readonly string[],
  employeeBundleIds: readonly string[] = [],
  disabledAgents: readonly string[] = [],
): Promise<{ composition: ManagedComposition; clearedDefault: string | null }> {
  let raw: string;
  try {
    raw = await execute(
      managedCompositionCommand([...bundleIds, ...employeeBundleIds], disabledAgents),
    );
  } catch {
    invalid();
  }
  let observed: unknown;
  try {
    observed = JSON.parse(raw);
  } catch {
    invalid();
  }
  if (JSON.stringify(observed) === PROFILE_INCOMPATIBLE_OUTPUT)
    throw new ProfileIncompatibleError();
  const composition = projectComposition(observed, {
    forced: bundleIds,
    employee: employeeBundleIds,
  });
  // projectComposition accepted `observed` as a plain object.
  const { clearedDefault } = observed as Record<string, unknown>;
  if (
    clearedDefault !== null &&
    (typeof clearedDefault !== 'string' || !disabledAgents.includes(clearedDefault))
  )
    invalid();
  return { composition, clearedDefault };
}
