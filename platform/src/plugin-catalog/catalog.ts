import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CatalogState, Settings } from '../db/index.ts';
import { isPlainObject } from '../plain-object.ts';

/** Source tree, build output and platform image all place images/ and plugins/ three levels above this module. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DEFAULT_CATALOG_PATH = join(ROOT, 'images', 'dsh-user', 'catalog.json');
const DEFAULT_AGENTS_PATH = join(ROOT, 'plugins', 'office-agents', 'agents.json');
export const KEBAB_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
type FieldRules = Readonly<Record<string, (value: unknown) => boolean>>;
const isId = (value: unknown) => typeof value === 'string' && KEBAB_ID.test(value);
const isText = (value: unknown) => typeof value === 'string' && value.trim() !== '';

interface ManifestShape {
  /** Error prefix naming the file kind. */
  readonly title: string;
  /** Top-level key holding the item array; the only other top-level key is `version`. */
  readonly listKey: string;
  readonly itemLabel: string;
  /** Exact key set of every item, each with its value rule. */
  readonly rules: FieldRules;
  /** Keys whose values no two items may share. */
  readonly unique: readonly string[];
  readonly nonEmpty: boolean;
}

const CATALOG_SHAPE: ManifestShape = {
  title: 'Plugin catalog',
  listKey: 'entries',
  itemLabel: 'entry',
  rules: {
    id: isId,
    package: isText,
    name: isText,
    category: (value) => value === 'required' || value === 'manageable',
    imageDefaultEnabled: (value) => typeof value === 'boolean',
  },
  unique: ['id', 'package'],
  nonEmpty: false,
};
const AGENT_SHAPE: ManifestShape = {
  title: 'Agent manifest',
  listKey: 'agents',
  itemLabel: 'agent',
  rules: {
    id: isId,
    name: isText,
    description: isText,
    version: (value) => typeof value === 'string' && SEMVER.test(value),
    disableable: (value) => typeof value === 'boolean',
    skillDirs: (value) => Array.isArray(value) && value.every(isText),
    digest: (value) => typeof value === 'string' && SHA256_HEX.test(value),
  },
  unique: ['id'],
  nonEmpty: true,
};

interface CatalogEntry {
  readonly id: string;
  readonly package: string;
  readonly name: string;
  readonly category: 'required' | 'manageable';
  readonly imageDefaultEnabled: boolean;
}
export interface PluginCatalog {
  readonly entries: readonly CatalogEntry[];
}
export interface CatalogEntryState extends CatalogEntry {
  readonly state: CatalogState;
}
interface AgentEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly disableable: boolean;
  readonly skillDirs: readonly string[];
  readonly digest: string;
}
export interface AgentManifest {
  readonly agents: readonly AgentEntry[];
}

function parseItems(
  raw: unknown,
  shape: ManifestShape,
  fail: (detail: string) => Error,
): Record<string, unknown>[] {
  if (!isPlainObject(raw)) throw fail('must be an object');
  if (Object.keys(raw).some((key) => key !== 'version' && key !== shape.listKey))
    throw fail('has an unknown key');
  if (raw.version !== 1) throw fail('version must be 1');
  const items = raw[shape.listKey];
  if (!Array.isArray(items) || (shape.nonEmpty && items.length === 0))
    throw fail(`${shape.listKey} must be ${shape.nonEmpty ? 'a non-empty array' : 'an array'}`);
  const fields = Object.keys(shape.rules);
  const claimed = shape.unique.map((key) => ({ key, seen: new Set<unknown>() }));
  return items.map((item: unknown, index) => {
    const label = `${shape.itemLabel} ${String(index)}`;
    if (!isPlainObject(item)) throw fail(`${label} must be an object`);
    const keys = Object.keys(item);
    if (keys.length !== fields.length || !fields.every((key) => keys.includes(key)))
      throw fail(`${label} key set must be exactly ${fields.join(', ')}`);
    for (const key of fields)
      if (shape.rules[key]?.(item[key]) !== true) throw fail(`${label} field ${key} is invalid`);
    for (const { key, seen } of claimed) {
      if (seen.has(item[key])) throw fail(`${label} repeats ${key}`);
      seen.add(item[key]);
    }
    return item;
  });
}

/** Read and shape-check one shipped JSON manifest; errors name the path and position, never content. */
function readManifest(path: string, shape: ManifestShape): Record<string, unknown>[] {
  const fail = (detail: string) => new Error(`${shape.title} ${path} ${detail}`);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    const code = isPlainObject(error) && typeof error.code === 'string' ? error.code : 'unknown';
    throw fail(`cannot be read (${code})`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw fail('is not JSON');
  }
  return parseItems(raw, shape, fail);
}

/** Read and shape-check the image plugin catalog. */
export function readPluginCatalog(path = DEFAULT_CATALOG_PATH): PluginCatalog {
  // CATALOG_SHAPE's exact key set and value rules are the CatalogEntry type.
  return { entries: readManifest(path, CATALOG_SHAPE) as unknown as CatalogEntry[] };
}

/** Read and shape-check the office agent manifest shipped with the platform. */
export function readAgentManifest(path = DEFAULT_AGENTS_PATH): AgentManifest {
  // AGENT_SHAPE's exact key set and value rules are the AgentEntry type.
  return { agents: readManifest(path, AGENT_SHAPE) as unknown as AgentEntry[] };
}

/** Effective administrator state per catalog entry; ids absent from the catalog are ignored. */
export function catalogStates(
  catalog: PluginCatalog,
  settings: Pick<Settings, 'pluginCatalog'>,
): CatalogEntryState[] {
  return catalog.entries.map((entry) => {
    if (entry.category === 'required') return { ...entry, state: 'forced-on' };
    const stored = Object.hasOwn(settings.pluginCatalog, entry.id)
      ? settings.pluginCatalog[entry.id]
      : undefined;
    return { ...entry, state: stored ?? 'employee' };
  });
}

/**
 * Effective enabled state per manifest agent, in manifest order: stored ids outside the manifest
 * are ignored, an agent without a stored row is enabled and a non-disableable agent always is.
 */
export function agentStates(
  manifest: AgentManifest,
  stored: Readonly<Record<string, boolean>>,
): { readonly id: string; readonly enabled: boolean }[] {
  return manifest.agents.map(({ id, disableable }) => ({
    id,
    enabled: !disableable || stored[id] !== false,
  }));
}
