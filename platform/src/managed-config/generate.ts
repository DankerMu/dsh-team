import { isIPv4 } from 'node:net';
import type { Settings } from '../db/index.ts';
import { isPlainObject } from '../plain-object.ts';
import { KEBAB_ID } from '../plugin-catalog/index.ts';
import type { CatalogEntryState } from '../plugin-catalog/index.ts';

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

interface PluginEntry {
  readonly id?: string;
  readonly name?: string;
  readonly group?: boolean;
  readonly config?: Json | readonly PluginEntry[];
  readonly [key: string]: Json | readonly PluginEntry[] | undefined;
}

interface GroupPlugin extends PluginEntry {
  readonly group: true;
  readonly config: readonly PluginEntry[];
}

function isGroupPlugin(plugin: PluginEntry): plugin is GroupPlugin {
  return plugin.group === true && Array.isArray(plugin.config);
}

interface PresetConfig {
  readonly plugins: readonly PluginEntry[];
  readonly [key: string]: Json | readonly PluginEntry[];
}

interface PresetEntry {
  readonly id: string;
  readonly name?: string;
  readonly config: PresetConfig;
  readonly [key: string]: Json | PresetConfig | undefined;
}

export interface ManagedConfigInput {
  /** Whether the account was an administrator when this overlay was generated. */
  readonly admin: boolean;
  /** The employee container's fixed address (base+2 of its aligned /28); DSH binds only it. */
  readonly instanceAddress: string;
  readonly modelSettings: {
    readonly baseURL?: string | undefined;
    readonly apiKeyEnv: string;
    /**
     * Trusted callers own deriving this from the actual stored/injected
     * credential slot. A nonempty `apiKeyEnv` reference name is not availability.
     */
    readonly apiKeyConfigured: boolean;
    readonly models?: readonly Settings['models'][number][] | undefined;
    readonly defaultModel?: string | undefined;
  };
  readonly defaultPermissionTier: Settings['defaultPermissionTier'];
  readonly presets: readonly PresetEntry[];
  readonly localePatch: readonly Json[];
  readonly webToolsEnabled: boolean;
  /** First item is DSH's `registry`, the rest its `fallbackRegistries`; written verbatim. */
  readonly pluginRegistries: readonly string[];
  readonly registryProbeEnabled: boolean;
  /** `catalogStates` projection, in catalog file order; that order is the output order. */
  readonly pluginCatalog: readonly CatalogEntryState[];
  /**
   * Canonical patch and observed presence of each forced-state manageable bundle, plus the office
   * bundle's canonical patch in the `employee` state while an agent is disabled.
   */
  readonly bundles: readonly ManagedBundle[];
  /**
   * The platform's own listening port in network mode, where it is the instance bridge's +3;
   * null in published-loopback mode, where no platform address exists inside the instance.
   */
  readonly platformPort: number | null;
  /** This start's ONLYOFFICE configuration; null when Office is unavailable to the instance. */
  readonly office: ManagedOffice | null;
  /** Every office agent's enabled state in agent manifest order; the general agent is enabled. */
  readonly agentStates: readonly AgentState[];
}

interface AgentState {
  readonly id: string;
  readonly enabled: boolean;
}

/** The Document Server peer, its JWT and the platform's public origin, all nonempty. */
export interface ManagedOffice {
  readonly documentServerUrl: string;
  readonly jwtSecret: string;
  readonly publicBaseUrl: string;
}

interface ManagedBundle {
  readonly id: string;
  readonly patch: readonly Json[];
  readonly present: boolean;
}

export type ManagedConfigResult =
  { outcome: 'configured'; content: string } | { outcome: 'unconfigured' };

// Matched by package name: row ids are employee-renamable, names are what load.
const REMOVED_TOOLS: ReadonlySet<string> = new Set(['@deepseek-ai/dsh-tool-web']);

const PERMISSION_PRESETS = {
  approval: { sandbox: 'danger-full-access', approval: 'ask', name: '人工批准' },
  'auto-review': { sandbox: 'danger-full-access', approval: 'ask', name: 'Auto' },
  'danger-full-access': { sandbox: 'danger-full-access', approval: 'never', name: 'Yolo' },
};
const PERMISSION_DEFAULTS = {
  approval: 'approval',
  auto: 'auto-review',
  yolo: 'danger-full-access',
};

const PRESET_NAME = '@deepseek-ai/dsh-agent-preset';
const PRESET_REGISTRY = 'agent-preset-registry';
// The released default selection: dsh-web-app 0.2.1-rc.2 cordis.patch.yml:586-589.
const RELEASE_DEFAULT_PRESET = 'standard';
// The ONLYOFFICE sidebar plugin's catalog id, which is also its single inserted row id.
export const ONLYOFFICE = 'dsh-sidebar-onlyoffice';

// The office agent bundle's catalog id, its general agent and that agent's inserted preset row.
export const OFFICE_BUNDLE = 'office-agents';
const GENERAL_AGENT = 'office-general';
const GENERAL_PRESET = `preset-${GENERAL_AGENT}`;
// Matched by package name like REMOVED_TOOLS; the subagent-control tool is a different package.
const SUBAGENT_TOOL = '@deepseek-ai/dsh-tool-subagent';

/** Specialist agents split by state, each in agent state order; the general agent is never in either. */
interface AgentPolicy {
  readonly disabled: readonly string[];
  readonly enabled: readonly string[];
}

const presetId = (agent: string) => `preset-${agent}`;

/** Rewrites each plugin, then recurses into the groups it keeps; the input is never modified. */
function mapPlugins(
  plugins: readonly PluginEntry[],
  rewrite: (plugin: PluginEntry) => PluginEntry[],
): PluginEntry[] {
  return plugins.flatMap((plugin) =>
    rewrite(plugin).map((kept) =>
      isGroupPlugin(kept) ? { ...kept, config: mapPlugins(kept.config, rewrite) } : kept,
    ),
  );
}

const withoutWebTools = (plugin: PluginEntry): PluginEntry[] =>
  plugin.name !== undefined && REMOVED_TOOLS.has(plugin.name) ? [] : [plugin];

/** The delegation tool offers exactly the enabled specialists, with no default; none drops it. */
function delegateTo(enabled: readonly string[]) {
  return (plugin: PluginEntry): PluginEntry[] => {
    if (plugin.name !== SUBAGENT_TOOL) return [plugin];
    if (enabled.length === 0) return [];
    // Keys keep their order; the list replaces the shipped one in place.
    const config: Record<string, Json> = {};
    if (isPlainObject(plugin.config)) {
      for (const [key, value] of Object.entries(plugin.config)) {
        if (key !== 'agentPreset') config[key] = value;
      }
    }
    config.allowedAgentPresets = [...enabled];
    return [{ ...plugin, config }];
  };
}

function withPlugins(
  preset: PresetEntry,
  rewrite: (plugin: PluginEntry) => PluginEntry[],
): PresetEntry {
  return {
    ...preset,
    config: { ...preset.config, plugins: mapPlugins(preset.config.plugins, rewrite) },
  };
}

/** Web tools per the switch; the general preset's delegation list only once an agent is disabled. */
function transformPreset(
  preset: PresetEntry,
  webToolsEnabled: boolean,
  policy: AgentPolicy,
): PresetEntry {
  const filtered = webToolsEnabled ? preset : withPlugins(preset, withoutWebTools);
  if (policy.disabled.length === 0 || preset.id !== GENERAL_PRESET) return filtered;
  return withPlugins(filtered, delegateTo(policy.enabled));
}

type PatchRow = { readonly insert?: readonly PluginEntry[] } & PluginEntry;

function forcedBundle(
  entry: CatalogEntryState,
  bundles: readonly ManagedBundle[],
): { readonly rows: readonly PatchRow[]; readonly present: boolean } {
  const bundle = bundles.find((candidate) => candidate.id === entry.id);
  // Silently ignoring an administrator's forced state would be misconfiguration.
  if (bundle === undefined || bundle.patch.length === 0) {
    throw new TypeError(`Managed overlay forced catalog entry ${entry.id} has no canonical patch`);
  }
  // The composition reader validated every row as an object with id-bearing insert entries.
  return { rows: bundle.patch as PatchRow[], present: bundle.present };
}

function insertIds(rows: readonly PatchRow[]): string[] {
  return rows.flatMap((row) => (row.insert ?? []).map((plugin) => String(plugin.id)));
}

/**
 * Absent rows are re-inserted verbatim: insert is not idempotent, so a present bundle is only
 * enabled. Disabled agents' presets are neither enabled nor re-inserted: their own rows disable them.
 */
function forcedOnRows(
  rows: readonly PatchRow[],
  present: boolean,
  webToolsEnabled: boolean,
  policy: AgentPolicy,
): Json[] {
  const hidden = new Set(policy.disabled.map(presetId));
  if (present) {
    return insertIds(rows)
      .filter((id) => !hidden.has(id))
      .map((id) => ({ id, disabled: false }));
  }
  return rows.map((row) => {
    // PatchRow is a view of the reader's JSON row; writing it back keeps it JSON.
    if (row.insert === undefined) return row as Json;
    const insert = row.insert
      .filter((plugin) => !hidden.has(String(plugin.id)))
      .map((plugin) =>
        // Reader-validated preset entries carry config.plugins.
        plugin.name === PRESET_NAME
          ? transformPreset(plugin as PresetEntry, webToolsEnabled, policy)
          : plugin,
      );
    return { ...row, insert } as Json;
  });
}

/** Written regardless of presence: DSH re-appends the overlay when it recomposes at runtime. */
function forcedOffRows(entry: CatalogEntryState, rows: readonly PatchRow[]): Json[] {
  return rows.flatMap((row): Json[] => {
    if (row.insert !== undefined) return insertIds([row]).map((id) => ({ id, disabled: true }));
    if (row.id !== PRESET_REGISTRY) {
      throw new TypeError(
        `Managed overlay forced-off catalog entry ${entry.id} overrides ${String(row.id)}`,
      );
    }
    // Otherwise the registry retains a disabled default preset and new Sessions fail.
    return [{ id: PRESET_REGISTRY, config: { default: RELEASE_DEFAULT_PRESET } }];
  });
}

function catalogRows(
  input: ManagedConfigInput,
  policy: AgentPolicy,
): { rows: Json[]; disabled: Set<string> } {
  const rows: Json[] = [];
  // Disabled agents' observed presets are not rewritten whole either; their own rows disable them.
  const disabled = new Set(policy.disabled.map(presetId));
  for (const entry of input.pluginCatalog) {
    if (entry.category === 'required') {
      // Required activation is the fixed insert/locale rows below; only forced-on is coherent.
      if (entry.state !== 'forced-on') {
        throw new TypeError(`Managed overlay required catalog entry ${entry.id} must be forced-on`);
      }
      continue;
    }
    if (entry.state === 'employee') continue;
    const bundle = forcedBundle(entry, input.bundles);
    // Validated first, so a forced state starts or fails regardless of Office availability; the
    // single disabled row below replaces this plugin's rows and leaves no conflicting state.
    if (entry.id === ONLYOFFICE && input.office === null) continue;
    if (entry.state === 'forced-on') {
      rows.push(...forcedOnRows(bundle.rows, bundle.present, input.webToolsEnabled, policy));
      continue;
    }
    for (const id of insertIds(bundle.rows)) disabled.add(id);
    rows.push(...forcedOffRows(entry, bundle.rows));
  }
  return { rows, disabled };
}

function isAgentState(value: unknown): value is AgentState {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 2 &&
    typeof value.id === 'string' &&
    KEBAB_ID.test(value.id) &&
    typeof value.enabled === 'boolean'
  );
}

/** Validated agent states; the message never names an id. */
function agentPolicy(states: unknown): AgentPolicy {
  if (
    !Array.isArray(states) ||
    !states.every(isAgentState) ||
    new Set(states.map(({ id }) => id)).size !== states.length ||
    !states.some(({ id, enabled }) => id === GENERAL_AGENT && enabled)
  ) {
    throw new TypeError(
      'Managed overlay agent states must be unique kebab-case ids with boolean states, ' +
        'the general agent enabled',
    );
  }
  const specialists = states.filter(({ id }) => id !== GENERAL_AGENT);
  return {
    disabled: specialists.filter(({ enabled }) => !enabled).map(({ id }) => id),
    enabled: specialists.filter(({ enabled }) => enabled).map(({ id }) => id),
  };
}

/** The general preset entry of the office bundle's canonical patch. */
function canonicalGeneral(bundles: readonly ManagedBundle[]): PresetEntry {
  const bundle = bundles.find(({ id }) => id === OFFICE_BUNDLE);
  // The composition reader validated every row as an object with id-bearing insert entries.
  const inserted = ((bundle?.patch ?? []) as PatchRow[]).flatMap((row) => row.insert ?? []);
  const general = inserted.find(({ id }) => id === GENERAL_PRESET);
  if (general === undefined) {
    throw new TypeError(
      'Managed overlay disabled agents need the general preset of the office bundle canonical patch',
    );
  }
  // Reader-validated preset entries carry config.plugins.
  return general as PresetEntry;
}

/**
 * Disabled agents' rows, written whether or not their presets are composed so a runtime re-enable
 * of the bundle keeps them off; then the general preset's config when nothing else rewrites it.
 */
function agentRows(input: ManagedConfigInput, policy: AgentPolicy): Json[] {
  if (policy.disabled.length === 0) return [];
  const state = input.pluginCatalog.find(({ id }) => id === OFFICE_BUNDLE)?.state;
  // Forced-off already disables every preset the bundle inserts.
  if (state === 'forced-off') return [];
  const rows: Json[] = policy.disabled.map((id) => ({ id: presetId(id), disabled: true }));
  // Forced-on rewrites it inside the re-inserted rows; an observed preset is rewritten whole.
  if (state === 'forced-on' || input.presets.some(({ id }) => id === GENERAL_PRESET)) return rows;
  const general = transformPreset(canonicalGeneral(input.bundles), input.webToolsEnabled, policy);
  // Config only: DSH skips the row while the bundle is off and applies it after re-enabling.
  // PresetConfig is the reader's JSON preset config with its plugins rewritten.
  return [...rows, { id: GENERAL_PRESET, config: general.config as Json }];
}

type ForcedState = Exclude<CatalogEntryState['state'], 'employee'>;

/** Forced catalog states by package name in catalog order, for the platform entry's lock display. */
function forcedPackageStates(catalog: readonly CatalogEntryState[]): Record<string, ForcedState> {
  const states: Record<string, ForcedState> = {};
  for (const entry of catalog) {
    if (entry.state !== 'employee') states[entry.package] = entry.state;
  }
  return states;
}

function serializeModels(models: readonly Settings['models'][number][]): Json {
  const rows: Json[] = [];
  for (const model of models) {
    if (Object.hasOwn(model, 'contextWindow') && model.contextWindow !== undefined) {
      rows.push({ id: model.name, name: model.name, contextWindow: model.contextWindow });
    } else {
      rows.push({ id: model.name, name: model.name });
    }
  }
  return rows;
}

function isPresent(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

type CompleteModelSettings = ManagedConfigInput['modelSettings'] & {
  readonly baseURL: string;
  readonly models: readonly Settings['models'][number][];
  readonly defaultModel: string;
};

export function hasCompleteModelSettings(
  modelSettings: ManagedConfigInput['modelSettings'],
): modelSettings is CompleteModelSettings {
  const { baseURL, apiKeyEnv, apiKeyConfigured, models, defaultModel } = modelSettings;
  return (
    isPresent(baseURL) &&
    apiKeyConfigured &&
    isPresent(apiKeyEnv) &&
    models !== undefined &&
    models.length > 0 &&
    isPresent(defaultModel)
  );
}

/**
 * F18: the managed provider resolves `apiKeyEnv` only inside this labelled credentials realm.
 * Its store file never exists (the image directory is root 0555), so resolution falls back to
 * the platform-injected process environment; the employee's global store is never consulted.
 */
const PLATFORM_CREDENTIALS = { credentials: 'dsh-team-platform' };

function isInstanceAddress(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    isIPv4(value) &&
    value.split('.').map(Number).join('.') === value &&
    value !== '0.0.0.0' &&
    Number(value.split('.')[3]) % 16 === 2
  );
}

function isPlatformPort(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535)
  );
}

function isOffice(value: unknown): value is ManagedOffice | null {
  if (value === null) return true;
  if (typeof value !== 'object') return false;
  // Untyped fixture callers: read each member as unknown before trusting it.
  const office = value as Partial<Record<keyof ManagedOffice, unknown>>;
  return [office.documentServerUrl, office.jwtSecret, office.publicBaseUrl].every(
    (field) => typeof field === 'string' && field !== '',
  );
}

/** ONLYOFFICE's whole config when Office is available, else its single disabled row. */
function officeRows(instanceAddress: string, office: ManagedOffice | null): Json[] {
  if (office === null) return [{ id: ONLYOFFICE, disabled: true }];
  const { documentServerUrl, jwtSecret, publicBaseUrl } = office;
  // A row's config is whole: the plugin's other keys, legacy ones included, keep their defaults.
  const internalBaseUrl = `http://${instanceAddress}:3080`;
  return [
    { id: ONLYOFFICE, config: { documentServerUrl, jwtSecret, internalBaseUrl, publicBaseUrl } },
  ];
}

/** The knowledge-base plugin's whole config: only the platform's +3 address, never RAGFlow's. */
function knowledgeBaseRows(instanceAddress: string, platformPort: number | null): Json[] {
  if (platformPort === null) return [];
  const octets = instanceAddress.split('.');
  // The validated +2 address ends at most in .242, so +3 stays inside its /28.
  octets[3] = String(Number(octets[3]) + 1);
  const platformUrl = `http://${octets.join('.')}:${String(platformPort)}`;
  return [{ id: 'knowledge-base', config: { platformUrl } }];
}

export function generateManagedConfig(input: ManagedConfigInput): ManagedConfigResult {
  // Untyped fixture callers can omit the flag; never default it to either role.
  if (typeof input.admin !== 'boolean') {
    throw new TypeError('Managed overlay administrator flag must be boolean');
  }
  // DSH 0.2.1 rejects wildcard binds; a wrong concrete address would never announce or serve.
  if (!isInstanceAddress(input.instanceAddress)) {
    throw new TypeError(
      'Managed overlay instance address must be the fixed container address of an aligned /28',
    );
  }
  if (
    typeof input.webToolsEnabled !== 'boolean' ||
    typeof input.registryProbeEnabled !== 'boolean'
  ) {
    throw new TypeError('Managed overlay web tools and registry probe flags must be boolean');
  }
  // Untyped fixture callers can omit the list; checking an unknown view keeps the string type.
  const registries: unknown = input.pluginRegistries;
  const [registry, ...fallbackRegistries] = Array.isArray(registries) ? input.pluginRegistries : [];
  if (registry === undefined) {
    throw new TypeError('Managed overlay plugin registries must be a nonempty list');
  }
  // Untyped fixture callers can omit the port; never default it to either upstream mode.
  if (!isPlatformPort(input.platformPort)) {
    throw new TypeError('Managed overlay platform port must be null or an integer 1..65535');
  }
  // Untyped fixture callers can omit it; the message never names a value, the JWT included.
  if (!isOffice(input.office)) {
    throw new TypeError('Managed overlay Office config must be null or complete');
  }
  // Untyped fixture callers can omit them; invalid states fail even before model settings complete.
  const policy = agentPolicy(input.agentStates);
  if (!hasCompleteModelSettings(input.modelSettings)) {
    return { outcome: 'unconfigured' };
  }
  const { baseURL, apiKeyEnv, models, defaultModel } = input.modelSettings;
  const catalog = catalogRows(input, policy);
  return {
    outcome: 'configured',
    content: JSON.stringify([
      {
        id: 'webserver',
        config: { host: input.instanceAddress, port: 3080, compression: 'gzip' },
      },
      ...(input.webToolsEnabled ? [] : [{ id: 'tool-web', disabled: true }]),
      { id: 'llm-deepseek', disabled: true },
      { id: 'llm-deepseek-account', disabled: true },
      {
        id: 'llm-pi-ai',
        isolate: PLATFORM_CREDENTIALS,
        config: {
          providers: {
            intranet: {
              displayName: '内网模型',
              apiKeyEnv,
              api: 'openai-completions',
              baseURL,
              models: serializeModels(models),
            },
          },
        },
      },
      {
        id: 'agent-default-model',
        config: {
          provider: 'intranet',
          model: defaultModel,
        },
      },
      ...input.presets
        .filter((preset) => !catalog.disabled.has(preset.id))
        .map((preset) => transformPreset(preset, input.webToolsEnabled, policy)),
      ...input.localePatch,
      // Managed policy is last: profile/home/locale edits cannot replace it.
      ...catalog.rows,
      ...agentRows(input, policy),
      // After the catalog rows, so a forced-on whole patch has already inserted the target.
      ...officeRows(input.instanceAddress, input.office),
      ...knowledgeBaseRows(input.instanceAddress, input.platformPort),
      // Neither upstream row has a config; a row's config is whole, so this is all of it.
      { id: 'plugin-manager', config: { registry, fallbackRegistries } },
      { id: 'ui-plugin-manager', config: { registryProbeEnabled: input.registryProbeEnabled } },
      { id: 'auto-review', disabled: true },
      {
        id: 'permission',
        disabled: false,
        config: {
          presets: PERMISSION_PRESETS,
          defaultPreset: PERMISSION_DEFAULTS[input.defaultPermissionTier],
        },
      },
      {
        insert: [
          {
            id: 'managed-permissions',
            name: '/opt/dsh-team/permission-tiers/index.js',
            disabled: false,
          },
          {
            id: 'platform-nav',
            name: '/opt/dsh-team/platform-nav/index.js',
            disabled: false,
            config: {
              admin: input.admin,
              pluginCatalog: forcedPackageStates(input.pluginCatalog),
              disabledAgents: [...policy.disabled],
            },
          },
          // Always on: its client half itself detects whether an ONLYOFFICE viewer is in effect.
          { id: 'office-hints', name: '/opt/dsh-team/office-hints/index.js', disabled: false },
          {
            id: 'dsh-team-platform-credentials',
            name: '@deepseek-ai/dsh-credentials-local',
            disabled: false,
            isolate: PLATFORM_CREDENTIALS,
            // The path never changes and never exists, so no watcher is needed.
            config: {
              path: '/opt/dsh-team/credentials/platform.yaml',
              dshHome: '/data/home',
              watch: false,
            },
          },
        ],
      },
      { id: 'agent-loop', disabled: false, inject: ['managedPermissions'] },
    ]),
  };
}
