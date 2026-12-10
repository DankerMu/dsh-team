interface ManagedPolicyCatalogObservation {
  readonly id: string;
  readonly models: readonly string[];
}

interface ManagedPolicyModelObservation {
  readonly intranetAddress: string;
  readonly defaultModel: string;
  readonly catalog: readonly ManagedPolicyCatalogObservation[];
  readonly alphaContextWindow: number;
  readonly betaContextWindow: number;
}

interface OfficeMetadata {
  readonly name: string;
  readonly version: string;
  readonly enabled: boolean;
  readonly instructionSha256: string;
  readonly skills: readonly { readonly name: string; readonly bodySha256: string }[];
}

interface ManagedPolicyPresetObservation {
  readonly id: string;
  readonly description: string;
  readonly toolNames: readonly string[];
  readonly readLimit?: number;
  readonly office?: OfficeMetadata;
}

/** The live `ui-plugin-manager` entry config: the only runtime evidence of the probe row. */
interface PluginPageObservation {
  readonly registryProbeEnabled: boolean;
}

export interface ManagedPolicyRuntimeObservation {
  readonly models: ManagedPolicyModelObservation;
  readonly presets: readonly ManagedPolicyPresetObservation[];
  readonly pluginPage: PluginPageObservation;
}

export interface ManagedPolicyRuntimeExpectation {
  readonly intranetAddress: string;
  readonly defaultModel: string;
  readonly catalog: readonly ManagedPolicyCatalogObservation[];
  readonly alphaContextWindow: number;
  readonly betaContextWindow: number;
  readonly presetIds: readonly string[];
  /** The administrator value the overlay wrote; the live plugin page must match it. */
  readonly registryProbeEnabled: boolean;
  readonly descriptions?: Readonly<Record<string, string>>;
  readonly retainedTools?: Readonly<Record<string, readonly string[]>>;
  readonly readLimits?: Readonly<Record<string, number>>;
  readonly officeNames?: Readonly<Record<string, string>>;
  /** Each office preset's agents.json version; judged only where `officeNames` names the preset. */
  readonly officeVersions?: Readonly<Record<string, string>>;
  /** The overlay's web tools switch; absent or false forbids web tools on every preset. */
  readonly webToolsEnabled?: boolean;
  /** Global tools every observed office preset inherits; DSH's released presets are not judged. */
  readonly hostTools?: readonly string[];
}

const INVALID_RUNTIME = 'Invalid managed policy runtime observation';
const RELEASED_BETA_CONTEXT_WINDOW = 262_144;
const NETWORK_TOOLS = new Set(['web_search', 'web_fetch']);
const PLUGIN_MANAGER_TOOL = 'plugin_manager';
// dsh-web-app 0.2.1-rc.2 presets: standard.patch.yml:116, ptc.patch.yml:118 and cordis.patch.yml:115
// carry a tool-web row, minimal has none; the global row stays disabled (cordis.patch.yml:579).
const WEB_TOOL_PRESETS: ReadonlySet<string> = new Set(['standard', 'ptc', 'cordis']);

export const SHIPPED_PRESET_IDS = [
  'standard',
  'ptc',
  'minimal',
  'cordis',
  'office-general',
  'office-writer',
  'office-proofreader',
  'office-minutes',
  'office-report',
  'office-event',
  'office-data',
  'office-slides',
  'office-files',
  'office-knowledge',
] as const;
export const RETAINED_TOOLS = {
  standard: ['bash', 'read'],
  ptc: ['bash', 'read'],
  minimal: ['bash'],
  // dsh-v0.2.1-rc.2 presets/cordis.patch.yml:131-133 enables tool-plugin-manager in profile
  // (web) instances; standard.patch.yml:123-125 and ptc.patch.yml:129-131 keep it
  // `disabled: true`, minimal and the office presets have no such row.
  cordis: ['bash', 'read', 'plugin_manager'],
  // No `subagent`: in dsh-tool-subagent@0.2.1-rc.2 lib/index.js the tool is registered only by
  // `install` (:373) through `runtimeCtx.tools.register(definition)` (:489, mounted at :506-508).
  // A row with `allowedAgentPresets` (office-general's `tool-subagent` row in
  // plugins/office-agents/cordis.patch.yml) in a preset composition scope without a Session skips
  // the direct install (:532-537) and installs per Agent on `agent/created` (:570-588, :605-607),
  // so a preset lease scope without an Agent never holds it. office-delegation.docker.test.ts
  // proves the tool through real child creation. `send_message` and `interrupt_agent` come from
  // the `tool-subagent-control` row, whose `apply` registers them directly
  // (dsh-tool-subagent-control@0.2.1-rc.2 lib/index.js:21-92) in a scope with `subagents`. That a
  // preset lease scope holds them is inferred (DSH's own presets mount the row), not yet observed.
  'office-general': [
    ...['bash', 'read', 'write', 'edit', 'skill', 'present'],
    ...['send_message', 'interrupt_agent'],
  ],
  'office-writer': ['bash', 'read', 'write', 'edit', 'skill', 'present'],
  'office-proofreader': ['bash', 'read', 'write', 'edit', 'skill', 'present'],
  // No bash row: build_docx is the minutes preset's only way to write a DOCX.
  'office-minutes': ['read', 'write', 'edit', 'build_docx', 'skill', 'present'],
  // Report likewise has no bash row; it mounts office-docx for reference only.
  'office-report': ['read', 'write', 'edit', 'build_docx', 'skill', 'present'],
  // Event, as minutes: no bash row and no office-docx.
  'office-event': ['read', 'write', 'edit', 'build_docx', 'skill', 'present'],
  // Data needs background jobs (spec: 后台任务), so all three job tools are required here.
  'office-data': [
    ...['bash', 'read', 'write', 'edit'],
    ...['job_output', 'job_list', 'job_kill', 'skill', 'present'],
  ],
  // Slides, as data: the same plugin rows, so the same nine tools.
  'office-slides': [
    ...['bash', 'read', 'write', 'edit'],
    ...['job_output', 'job_list', 'job_kill', 'skill', 'present'],
  ],
  // Files, as data without skill-office: the same nine tools.
  'office-files': [
    ...['bash', 'read', 'write', 'edit'],
    ...['job_output', 'job_list', 'job_kill', 'skill', 'present'],
  ],
} as const;
/**
 * Office preset id -> the Skills it must report: the observer's own copy of this table decides
 * which Skills it reads. A preset `officeNames` names without a row here never matches.
 */
export const OFFICE_SKILLS: Readonly<Record<string, readonly string[]>> = {
  'office-general': ['office-docx', 'official-writing'],
  'office-writer': ['office-docx', 'official-writing'],
  'office-proofreader': ['office-docx', 'proofreading'],
  'office-minutes': ['minutes-template'],
  'office-report': ['office-docx', 'report-structure'],
  'office-event': ['event-plan'],
  'office-data': ['office-xlsx'],
  'office-slides': ['office-pptx'],
  'office-files': ['file-organizing'],
  'office-knowledge': ['citation'],
};
/** Preset id -> tools that must not appear, judged on every observed preset. */
export const EXCLUDED_TOOLS: Readonly<Record<string, readonly string[]>> = {
  'office-general': ['build_docx'],
  'office-writer': [],
  'office-proofreader': ['job_output', 'job_list', 'job_kill', 'build_docx'],
  'office-minutes': ['bash', 'job_output', 'job_list', 'job_kill'],
  'office-report': ['bash', 'job_output', 'job_list', 'job_kill'],
  'office-event': ['bash', 'job_output', 'job_list', 'job_kill'],
  // Design decision 2: no preset mounts the workspace dependency loader.
  'office-data': ['build_docx', 'load_workspace_dependencies'],
  'office-slides': ['build_docx', 'load_workspace_dependencies'],
  'office-files': ['build_docx', 'load_workspace_dependencies'],
  // Its exact set is EXACT_TOOLS; this empty row keeps the key set equal to OFFICE_SKILLS.
  'office-knowledge': [],
};
/**
 * Preset id -> its whole tool set, judged on every observed preset as sorted equality, where
 * "contains" cannot say "exactly". Knowledge mounts no tool-fs: DSH's global working_directory,
 * the knowledge-base plugin's two global tools (present once its token is set) and its own two.
 */
export const EXACT_TOOLS: Readonly<Record<string, readonly string[]>> = {
  'office-knowledge': [
    ...['working_directory', 'knowledge_base_search', 'knowledge_base_list'],
    ...['skill', 'present'],
  ],
};

function invalid(): never {
  throw new Error(INVALID_RUNTIME);
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalid();
  }
  // JSON observations arrive untyped; field checks below are the contract.
  return value as Record<string, unknown>;
}

function requireString(value: unknown): string {
  if (typeof value !== 'string' || value === '') {
    invalid();
  }
  return value;
}

function requireNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    invalid();
  }
  return value;
}

function requireStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    invalid();
  }
  return value.map(requireString);
}

function parseCatalog(value: unknown): ManagedPolicyCatalogObservation[] {
  if (!Array.isArray(value) || value.length === 0) {
    invalid();
  }
  return value.map((entry) => {
    const row = asObject(entry);
    if (!Array.isArray(row.models)) {
      invalid();
    }
    return {
      id: requireString(row.id),
      models: row.models.map(requireString),
    };
  });
}

function parseModels(value: unknown): ManagedPolicyModelObservation {
  const models = asObject(value);
  return {
    intranetAddress: requireString(models.intranetAddress),
    defaultModel: requireString(models.defaultModel),
    catalog: parseCatalog(models.catalog),
    alphaContextWindow: requireNumber(models.alphaContextWindow),
    betaContextWindow: requireNumber(models.betaContextWindow),
  };
}

function requireTextHash(value: unknown): string {
  const hash = requireString(value);
  if (!/^[a-f0-9]{64}$/.test(hash)) invalid();
  return hash;
}

function parseOffice(value: unknown): OfficeMetadata {
  const office = asObject(value);
  if (typeof office.enabled !== 'boolean' || !Array.isArray(office.skills)) invalid();
  const version = requireString(office.version);
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) invalid();
  return {
    name: requireString(office.name),
    version,
    enabled: office.enabled,
    instructionSha256: requireTextHash(office.instructionSha256),
    skills: office.skills.map((value: unknown) => {
      const skill = asObject(value);
      return { name: requireString(skill.name), bodySha256: requireTextHash(skill.bodySha256) };
    }),
  };
}

function parsePreset(value: unknown): ManagedPolicyPresetObservation {
  const preset = asObject(value);
  const description = preset.description;
  return {
    id: requireString(preset.id),
    description: typeof description === 'string' ? description : '',
    toolNames: requireStringList(preset.toolNames),
    ...(preset.readLimit === undefined ? {} : { readLimit: requireNumber(preset.readLimit) }),
    ...(preset.office === undefined ? {} : { office: parseOffice(preset.office) }),
  };
}

function parsePluginPage(value: unknown): PluginPageObservation {
  const page = asObject(value);
  if (typeof page.registryProbeEnabled !== 'boolean') invalid();
  return { registryProbeEnabled: page.registryProbeEnabled };
}

export function parseManagedPolicyRuntime(value: unknown): ManagedPolicyRuntimeObservation {
  const record = asObject(value);
  if (!Array.isArray(record.presets)) {
    invalid();
  }
  return {
    models: parseModels(record.models),
    presets: record.presets.map(parsePreset),
    pluginPage: parsePluginPage(record.pluginPage),
  };
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameCatalog(
  left: readonly ManagedPolicyCatalogObservation[],
  right: readonly ManagedPolicyCatalogObservation[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((entry, index) => {
    const expected = right[index];
    return expected?.id === entry.id && sameStrings(entry.models, expected.models);
  });
}

function retainsExpectedTools(
  preset: ManagedPolicyPresetObservation,
  expected: ManagedPolicyRuntimeExpectation,
): boolean {
  const retained = expected.retainedTools?.[preset.id];
  return retained === undefined || retained.every((name) => preset.toolNames.includes(name));
}

function matchesOffice(
  preset: ManagedPolicyPresetObservation,
  name: string | undefined,
  version: string | undefined,
): boolean {
  if (name === undefined) return true;
  const skills = Object.hasOwn(OFFICE_SKILLS, preset.id) ? OFFICE_SKILLS[preset.id] : undefined;
  if (skills === undefined) return false;
  return (
    preset.description.trim() !== '' &&
    preset.office?.name === name &&
    (version === undefined || preset.office.version === version) &&
    preset.office.enabled &&
    sameStrings(preset.office.skills.map((skill) => skill.name).sort(), [...skills].sort())
  );
}

function hasExpectedNetworkTools(
  preset: ManagedPolicyPresetObservation,
  expected: ManagedPolicyRuntimeExpectation,
): boolean {
  if (expected.webToolsEnabled === true && WEB_TOOL_PRESETS.has(preset.id)) {
    return [...NETWORK_TOOLS].every((name) => preset.toolNames.includes(name));
  }
  return !preset.toolNames.some((name) => NETWORK_TOOLS.has(name));
}

function hasExcludedTool(preset: ManagedPolicyPresetObservation): boolean {
  const excluded = Object.hasOwn(EXCLUDED_TOOLS, preset.id) ? EXCLUDED_TOOLS[preset.id] : [];
  return excluded?.some((name) => preset.toolNames.includes(name)) ?? false;
}

function inheritsHostTools(
  preset: ManagedPolicyPresetObservation,
  expected: ManagedPolicyRuntimeExpectation,
): boolean {
  if (!Object.hasOwn(OFFICE_SKILLS, preset.id)) return true;
  return (expected.hostTools ?? []).every((name) => preset.toolNames.includes(name));
}

function hasExactTools(preset: ManagedPolicyPresetObservation): boolean {
  const exact = Object.hasOwn(EXACT_TOOLS, preset.id) ? EXACT_TOOLS[preset.id] : undefined;
  return exact === undefined || sameStrings([...preset.toolNames].sort(), [...exact].sort());
}

function matchesExpectedPreset(
  preset: ManagedPolicyPresetObservation,
  expected: ManagedPolicyRuntimeExpectation,
): boolean {
  const description = expected.descriptions?.[preset.id];
  const readLimit = expected.readLimits?.[preset.id];
  return (
    (description === undefined || preset.description === description) &&
    (readLimit === undefined || preset.readLimit === readLimit) &&
    retainsExpectedTools(preset, expected) &&
    inheritsHostTools(preset, expected) &&
    hasExactTools(preset) &&
    matchesOffice(preset, expected.officeNames?.[preset.id], expected.officeVersions?.[preset.id])
  );
}

export function assertManagedPolicyRuntime(
  observation: unknown,
  expected: ManagedPolicyRuntimeExpectation,
): void {
  const observed = parseManagedPolicyRuntime(observation);
  if (
    observed.models.intranetAddress !== expected.intranetAddress ||
    observed.models.defaultModel !== expected.defaultModel ||
    !sameCatalog(observed.models.catalog, expected.catalog) ||
    observed.models.alphaContextWindow !== expected.alphaContextWindow ||
    observed.models.betaContextWindow !== expected.betaContextWindow ||
    observed.models.betaContextWindow !== RELEASED_BETA_CONTEXT_WINDOW ||
    observed.pluginPage.registryProbeEnabled !== expected.registryProbeEnabled
  ) {
    invalid();
  }
  const observedIds = observed.presets.map((preset) => preset.id);
  if (!sameStrings([...observedIds].sort(), [...expected.presetIds].sort())) {
    invalid();
  }
  for (const preset of observed.presets) {
    if (!hasExpectedNetworkTools(preset, expected) || hasExcludedTool(preset)) {
      invalid();
    }
    if (!matchesExpectedPreset(preset, expected)) {
      invalid();
    }
  }
}

export function assertRuntimeRejected(
  observation: unknown,
  expected: ManagedPolicyRuntimeExpectation,
): void {
  let accepted = false;
  try {
    assertManagedPolicyRuntime(observation, expected);
    accepted = true;
  } catch (error) {
    if (!(error instanceof Error) || error.message !== INVALID_RUNTIME) throw error;
  }
  if (accepted) invalid();
}

export type EmployeeControlFailure =
  | 'intranet-address'
  | 'default-model'
  | 'intranet-models'
  | 'personal-model'
  | 'official-provider'
  | 'account-provider'
  | 'custom-preset'
  | 'custom-web-search'
  | 'custom-web-fetch'
  | 'custom-plugin-manager'
  | 'custom-read-limit';

function customPresetFailure(
  presets: readonly ManagedPolicyPresetObservation[],
): EmployeeControlFailure | undefined {
  const custom = presets.find((preset) => preset.id === 'custom-office');
  if (custom === undefined) return 'custom-preset';
  if (!custom.toolNames.includes('web_search')) return 'custom-web-search';
  if (!custom.toolNames.includes('web_fetch')) return 'custom-web-fetch';
  if (!custom.toolNames.includes(PLUGIN_MANAGER_TOOL)) return 'custom-plugin-manager';
  if (custom.readLimit !== 500) return 'custom-read-limit';
  return undefined;
}

/** Returns only the first failed condition's static identifier, never observed values. */
export function controlEmployeePolicyFailure(
  observation: ManagedPolicyRuntimeObservation,
  address: string,
  defaultModel: string,
): EmployeeControlFailure | undefined {
  if (observation.models.intranetAddress !== address) return 'intranet-address';
  if (observation.models.defaultModel !== defaultModel) return 'default-model';
  const catalog = observation.models.catalog;
  const intranet = catalog.find((row) => row.id === 'intranet');
  const personal = catalog.find((row) => row.id === 'personal');
  if (!intranet?.models.includes('alpha') || !intranet.models.includes('beta')) {
    return 'intranet-models';
  }
  if (!personal?.models.includes('gamma')) return 'personal-model';
  if (!catalog.some((row) => row.id === 'deepseek-official')) return 'official-provider';
  if (!catalog.some((row) => row.id === 'deepseek-account')) return 'account-provider';
  return customPresetFailure(observation.presets);
}

export function controlExposesEmployeePolicy(
  observation: ManagedPolicyRuntimeObservation,
  address: string,
  defaultModel: string,
): boolean {
  return controlEmployeePolicyFailure(observation, address, defaultModel) === undefined;
}

export function liveCopyReenablesPersonalModels(observation: unknown): boolean {
  if (typeof observation !== 'object' || observation === null || Array.isArray(observation)) {
    return false;
  }
  const record = observation as Record<string, unknown>;
  const roster = record.bootRoster;
  if (typeof roster !== 'object' || roster === null || Array.isArray(roster)) return false;
  const ids = (roster as Record<string, unknown>).ids;
  return Array.isArray(ids) && ids.includes('@deepseek-ai/dsh-client-ui-settings-models');
}
