import { ok } from 'node:assert';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readAgentManifest } from '../plugin-catalog/index.ts';
import type { CatalogEntryState } from '../plugin-catalog/index.ts';
import { generateManagedConfig } from './index.ts';
import type { ManagedConfigInput } from './index.ts';

type Input = ManagedConfigInput;
type Preset = Input['presets'][number];
type Json = Input['localePatch'][number];
// Plugins and presets that are both generator input entries and canonical bundle patch JSON.
type Tool = Preset['config']['plugins'][number] & Readonly<Record<string, Json>>;
type OfficePreset = Preset & Readonly<Record<string, Json>>;
type BundleState = CatalogEntryState['state'];

const PRESET_NAME = '@deepseek-ai/dsh-agent-preset';
const SUBAGENT = '@deepseek-ai/dsh-tool-subagent';
const SUBAGENT_CONTROL: Tool = {
  id: 'tool-subagent-control',
  name: '@deepseek-ai/dsh-tool-subagent-control',
};
const WEB_TOOL: Tool = { id: 'tool-web', name: '@deepseek-ai/dsh-tool-web' };
const GENERAL = 'office-general';
// The shipped manifest's ids in its order (plugins/office-agents/agents.json); fixed here so the
// baselines below do not move with the manifest, which only the binding test reads.
const AGENT_IDS = [
  GENERAL,
  'office-writer',
  'office-proofreader',
  'office-minutes',
  'office-report',
  'office-event',
  'office-data',
  'office-slides',
  'office-files',
  'office-knowledge',
];
const SPECIALISTS = AGENT_IDS.filter((id) => id !== GENERAL);
const REGISTRY_ROW = { id: 'agent-preset-registry', config: { default: GENERAL } };
const LOCALE_ROW = { insert: [{ id: 'zh-locale', name: '@dsh-team/zh-locale' }] };
const ONLYOFFICE_OFF = { id: 'dsh-sidebar-onlyoffice', disabled: true };
const persona = (id: string): Tool => ({
  id: 'persona',
  name: '@deepseek-ai/dsh-persona',
  config: { prefix: id },
});
// Differs from every enabled list and names a default, so a rule applied with nothing disabled shows.
const SHIPPED_DELEGATION: Tool = {
  id: 'tool-subagent',
  name: SUBAGENT,
  config: {
    provider: 'spawn',
    allowedAgentPresets: ['office-writer'],
    agentPreset: 'office-writer',
  },
};
const delegation = (allowed: readonly string[]): Tool => ({
  id: 'tool-subagent',
  name: SUBAGENT,
  config: { provider: 'spawn', allowedAgentPresets: [...allowed] },
});

function preset(id: string, delegationTool: Tool = SHIPPED_DELEGATION): OfficePreset {
  const plugins =
    id === GENERAL
      ? [persona(id), WEB_TOOL, delegationTool, SUBAGENT_CONTROL]
      : [persona(id), WEB_TOOL];
  return { id: `preset-${id}`, name: PRESET_NAME, disabled: false, config: { id, plugins } };
}

/** A preset as the overlay writes it with web tools off: the web tool removed, nothing else. */
function expectedPreset(id: string, generalPlugins: readonly Tool[] = []): OfficePreset {
  const plugins = id === GENERAL ? [persona(id), ...generalPlugins] : [persona(id)];
  return { id: `preset-${id}`, name: PRESET_NAME, disabled: false, config: { id, plugins } };
}

const OFFICE_PATCH = [REGISTRY_ROW, { insert: AGENT_IDS.map((id) => preset(id)) }];
const STANDARD: Preset = {
  id: 'preset-standard',
  name: PRESET_NAME,
  config: { id: 'standard', plugins: [WEB_TOOL] },
};

function entry(id: string, category: 'required' | 'manageable', state: BundleState) {
  return { id, package: `@dsh-team/${id}`, name: id, category, imageDefaultEnabled: true, state };
}

const states = (disabled: readonly string[] = []): Input['agentStates'] =>
  AGENT_IDS.map((id) => ({ id, enabled: !disabled.includes(id) }));

/** The office bundle in `state`, observed or not; employee bundles carry no canonical patch. */
function input(state: BundleState, present: boolean, disabled: readonly string[] = []): Input {
  return {
    admin: false,
    instanceAddress: '172.30.0.2',
    modelSettings: {
      baseURL: 'http://127.0.0.1:9/v1',
      apiKeyEnv: 'DMXAPI_KEY',
      apiKeyConfigured: true,
      models: [{ name: 'alpha' }],
      defaultModel: 'alpha',
    },
    defaultPermissionTier: 'approval',
    presets: present ? [STANDARD, ...AGENT_IDS.map((id) => preset(id))] : [STANDARD],
    localePatch: [LOCALE_ROW],
    webToolsEnabled: false,
    pluginRegistries: ['https://registry.npmjs.org/'],
    registryProbeEnabled: true,
    pluginCatalog: [
      entry('platform-nav', 'required', 'forced-on'),
      entry('office-agents', 'manageable', state),
    ],
    bundles: state === 'employee' ? [] : [{ id: 'office-agents', patch: OFFICE_PATCH, present }],
    platformPort: null,
    office: null,
    agentStates: states(disabled),
  };
}

/** Employee-chosen and absent, with the canonical patch the composition reader supplies. */
function withPatch(disabled: readonly string[], patch: Input['bundles'][number]['patch']): Input {
  return {
    ...input('employee', false, disabled),
    bundles: [{ id: 'office-agents', patch, present: false }],
  };
}

function content(value: Input): string {
  const generated = generateManagedConfig(value);
  ok(generated.outcome === 'configured');
  return generated.content;
}

function rows(value: Input): Record<string, unknown>[] {
  const parsed: unknown = JSON.parse(content(value));
  ok(Array.isArray(parsed));
  return parsed as Record<string, unknown>[];
}

const withId = (all: readonly Record<string, unknown>[], id: string) =>
  all.filter((row) => row.id === id);

function navigation(all: readonly Record<string, unknown>[]): Record<string, unknown> {
  const inserted = all.flatMap((row) =>
    Array.isArray(row.insert) ? (row.insert as Record<string, unknown>[]) : [],
  );
  const [row, ...rest] = withId(inserted, 'platform-nav');
  ok(row !== undefined && rest.length === 0);
  return row.config as Record<string, unknown>;
}

/** The document with the platform entry's `disabledAgents` removed, re-serialized. */
function withoutDisabledAgents(text: string): string {
  const all = JSON.parse(text) as Record<string, unknown>[];
  delete navigation(all).disabledAgents;
  return JSON.stringify(all);
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** The plugins of the general preset the overlay writes as a whole row (observed or re-inserted). */
function generalPlugins(all: readonly Record<string, unknown>[]): unknown {
  const inserted = all.flatMap((row) =>
    Array.isArray(row.insert) ? (row.insert as Record<string, unknown>[]) : [],
  );
  const [general, ...rest] = [...withId(all, 'preset-office-general'), ...inserted].filter(
    (row) => row.name === PRESET_NAME,
  );
  ok(general !== undefined && rest.length === 0);
  return (general.config as Record<string, unknown>).plugins;
}

const DISABLED_DATA = { id: 'preset-office-data', disabled: true };
const DISABLED_SLIDES = { id: 'preset-office-slides', disabled: true };

describe('generateManagedConfig agent states compatibility', () => {
  /*
   * Baselines: sha256 of `withoutDisabledAgents(content)` produced by the generator at base
   * 47db0e76 (platform/src/managed-config/generate.ts unchanged up to 313936a2), which ignores
   * `agentStates`; captured by running this test file before generate.ts changed. The new
   * generator must match them once the platform entry's `disabledAgents: []` is removed.
   */
  it.each([
    ['employee', true, 'c0f50f8c4dc2baa74f854f2c1971a61d2c7caa4e9f46ffd138b892329dc5f5db'],
    ['employee', false, '71c1e80be10d2da36158a4b13763ad88b7b13721cefb33e549a9efbf46f764a1'],
    ['forced-on', true, 'b51a8526bf4ca9c805a868554d6296f25d82f0c5d296e33f5e9730f3ee09425a'],
    ['forced-on', false, '65b05d136924c468019d0e8d164c38ce34c98f5b46e65183043818751167b1d3'],
    ['forced-off', true, '513aebb118886653e29a9449a45b2b6da8c8090339acebdcecd322874197d826'],
  ] as const)(
    'matches the base generator for a %s bundle (present %s) when every agent is enabled',
    (state, present, baseline) => {
      const document = content(input(state, present));

      expect(sha256(withoutDisabledAgents(document))).toBe(baseline);
    },
  );
});

describe('generateManagedConfig disabled agent rows', () => {
  it('disables one specialist, drops its whole row and narrows the general delegation list', () => {
    const all = rows(input('employee', true, ['office-slides']));

    expect(withId(all, 'preset-office-slides')).toEqual([DISABLED_SLIDES]);
    expect(generalPlugins(all)).toEqual([
      persona(GENERAL),
      delegation(SPECIALISTS.filter((id) => id !== 'office-slides')),
      SUBAGENT_CONTROL,
    ]);
    expect(withId(all, 'agent-preset-registry')).toEqual([]);
    expect(navigation(all).disabledAgents).toEqual(['office-slides']);
  });

  it('writes disabled rows in agent state order, after the catalog rows and before Office', () => {
    const all = rows(input('forced-on', true, ['office-slides', 'office-data']));
    const office = all.findIndex((row) => row.id === ONLYOFFICE_OFF.id);

    expect(all.slice(office - 3, office + 1)).toEqual([
      { id: 'preset-office-knowledge', disabled: false },
      DISABLED_DATA,
      DISABLED_SLIDES,
      ONLYOFFICE_OFF,
    ]);
  });

  it('follows the given agent state order rather than any fixed order', () => {
    const reversed = {
      ...input('employee', true),
      agentStates: states(['office-data', 'office-slides']).toReversed(),
    };

    const all = rows(reversed);
    const office = all.findIndex((row) => row.id === ONLYOFFICE_OFF.id);

    expect(all.slice(office - 2, office)).toEqual([DISABLED_SLIDES, DISABLED_DATA]);
    expect(navigation(all).disabledAgents).toEqual(['office-slides', 'office-data']);
    expect(generalPlugins(all)).toContainEqual(
      delegation(
        SPECIALISTS.filter((id) => id !== 'office-slides' && id !== 'office-data').toReversed(),
      ),
    );
  });

  it('writes a disabled row even when the preset is absent from the composition', () => {
    const all = rows(withPatch(['office-slides'], OFFICE_PATCH));

    expect(withId(all, 'preset-office-slides')).toEqual([DISABLED_SLIDES]);
  });

  it('never flips a disabled preset back on for a present forced-on bundle', () => {
    const all = rows(input('forced-on', true, ['office-slides']));

    expect(withId(all, 'preset-office-slides')).toEqual([DISABLED_SLIDES]);
    expect(withId(all, 'preset-office-data')).toEqual([
      expect.objectContaining({ config: expectedPreset('office-data').config }),
      { id: 'preset-office-data', disabled: false },
    ]);
  });

  it('writes the same preset rows as forced-off alone, without duplicate disabled rows', () => {
    for (const present of [true, false]) {
      const disabled = content(input('forced-off', present, ['office-data']));
      const enabled = content(input('forced-off', present));

      expect(withoutDisabledAgents(disabled)).toBe(withoutDisabledAgents(enabled));
      expect(navigation(JSON.parse(disabled) as Record<string, unknown>[]).disabledAgents).toEqual([
        'office-data',
      ]);
      expect(
        withId(JSON.parse(disabled) as Record<string, unknown>[], 'preset-office-data'),
      ).toEqual([DISABLED_DATA]);
    }
  });

  it('disables all nine specialists and removes the delegation tool, keeping the rest', () => {
    const all = rows(input('employee', true, SPECIALISTS));

    for (const id of SPECIALISTS) {
      expect(withId(all, `preset-${id}`)).toEqual([{ id: `preset-${id}`, disabled: true }]);
    }
    expect(generalPlugins(all)).toEqual([persona(GENERAL), SUBAGENT_CONTROL]);
    expect(withId(all, 'preset-standard')).toEqual([
      { ...STANDARD, config: { id: 'standard', plugins: [] } },
    ]);
  });
});

describe('generateManagedConfig forced-on office bundle rewritten with disabled agents', () => {
  it('drops disabled entries, filters delegation and keeps the registry row verbatim', () => {
    const all = rows(input('forced-on', false, ['office-slides']));
    const start = all.findIndex((row) => row.id === 'agent-preset-registry');
    const enabled = AGENT_IDS.filter((id) => id !== 'office-slides');

    expect(all.slice(start, start + 4)).toEqual([
      REGISTRY_ROW,
      {
        insert: enabled.map((id) =>
          expectedPreset(id, [
            delegation(enabled.filter((agent) => agent !== GENERAL)),
            SUBAGENT_CONTROL,
          ]),
        ),
      },
      DISABLED_SLIDES,
      ONLYOFFICE_OFF,
    ]);
    expect(withId(all, 'agent-preset-registry')).toEqual([REGISTRY_ROW]);
  });
});

describe('generateManagedConfig delegation list filtering', () => {
  it('matches the delegation tool by package name, not by row id', () => {
    const renamed: Tool = {
      id: 'renamed',
      name: SUBAGENT,
      config: {
        provider: 'spawn',
        allowedAgentPresets: ['office-writer'],
        agentPreset: 'office-writer',
      },
    };
    const value = input('employee', true, ['office-data']);
    const presets = value.presets.map((row) =>
      row.id === 'preset-office-general' ? preset(GENERAL, renamed) : row,
    );

    const all = rows({ ...value, presets });

    expect(generalPlugins(all)).toContainEqual({
      ...delegation(SPECIALISTS.filter((id) => id !== 'office-data')),
      id: 'renamed',
    });
  });

  it('filters inside groups together with the web tool filter, without mutating input', () => {
    const group = {
      id: 'team',
      name: 'cordis:group',
      group: true,
      config: [WEB_TOOL, SHIPPED_DELEGATION, SUBAGENT_CONTROL],
    };
    const value = input('employee', true, ['office-data']);
    const presets = value.presets.map((row) =>
      row.id === 'preset-office-general' ? preset(GENERAL, group) : row,
    );
    const given = { ...value, presets };
    const before = structuredClone(given);

    const all = rows(given);

    expect(generalPlugins(all)).toEqual([
      persona(GENERAL),
      {
        ...group,
        config: [delegation(SPECIALISTS.filter((id) => id !== 'office-data')), SUBAGENT_CONTROL],
      },
      SUBAGENT_CONTROL,
    ]);
    expect(given).toEqual(before);
  });

  it('gives a delegation tool without a config only the enabled list', () => {
    const bare: Tool = { id: 'tool-subagent', name: SUBAGENT };
    const value = input('employee', true, ['office-data']);
    const presets = value.presets.map((row) =>
      row.id === 'preset-office-general' ? preset(GENERAL, bare) : row,
    );

    const all = rows({ ...value, presets });

    expect(generalPlugins(all)).toContainEqual({
      id: 'tool-subagent',
      name: SUBAGENT,
      config: { allowedAgentPresets: SPECIALISTS.filter((id) => id !== 'office-data') },
    });
  });

  it('keeps the web tool when web tools are enabled and still filters delegation', () => {
    const all = rows({ ...input('employee', true, ['office-data']), webToolsEnabled: true });

    expect(generalPlugins(all)).toEqual([
      persona(GENERAL),
      WEB_TOOL,
      delegation(SPECIALISTS.filter((id) => id !== 'office-data')),
      SUBAGENT_CONTROL,
    ]);
  });
});

describe('generateManagedConfig general preset row without the bundle in the composition', () => {
  it('writes a config-only general row after the disabled rows from the canonical patch', () => {
    const all = rows(withPatch(['office-data'], OFFICE_PATCH));
    const office = all.findIndex((row) => row.id === ONLYOFFICE_OFF.id);

    expect(all.slice(office - 2, office)).toEqual([
      DISABLED_DATA,
      {
        id: 'preset-office-general',
        config: expectedPreset(GENERAL, [
          delegation(SPECIALISTS.filter((id) => id !== 'office-data')),
          SUBAGENT_CONTROL,
        ]).config,
      },
    ]);
    expect(withId(all, 'agent-preset-registry')).toEqual([]);
    expect(all.filter((row) => row.name === PRESET_NAME)).toEqual([
      { ...STANDARD, config: { id: 'standard', plugins: [] } },
    ]);
  });

  it('writes the same row when the catalog has no office bundle entry', () => {
    const value = withPatch(['office-data'], OFFICE_PATCH);
    const catalog = value.pluginCatalog.filter(({ id }) => id !== 'office-agents');

    const all = rows({ ...value, pluginCatalog: catalog });

    expect(withId(all, 'preset-office-general')).toEqual(
      withId(rows(value), 'preset-office-general'),
    );
    expect(withId(all, 'preset-office-general')).toHaveLength(1);
  });

  it('rewrites only the observed general preset when the bundle is present', () => {
    const all = rows(input('employee', true, ['office-data']));

    expect(withId(all, 'preset-office-general')).toEqual([
      expectedPreset(GENERAL, [
        delegation(SPECIALISTS.filter((id) => id !== 'office-data')),
        SUBAGENT_CONTROL,
      ]),
    ]);
  });

  it.each([
    ['no office bundle', []],
    [
      'no general entry in the office bundle',
      [
        {
          id: 'office-agents',
          patch: [REGISTRY_ROW, { insert: [preset('office-data')] }],
          present: false,
        },
      ],
    ],
  ] as const)('throws without naming a value when the input has %s', (_, bundles) => {
    const value = { ...input('employee', false, ['office-data']), bundles };

    expect(() => generateManagedConfig(value)).toThrow(TypeError);
    expect(() => generateManagedConfig(value)).not.toThrow(/office-|preset-/);
  });

  it('writes no general row and no disabled row for a forced-off bundle', () => {
    const all = rows(input('forced-off', false, ['office-data']));

    expect(withId(all, 'preset-office-general')).toEqual([
      { id: 'preset-office-general', disabled: true },
    ]);
    expect(withId(all, 'agent-preset-registry')).toEqual([
      { id: 'agent-preset-registry', config: { default: 'standard' } },
    ]);
  });
});

describe('generateManagedConfig deployment default with disabled agents', () => {
  it.each([
    ['employee', true],
    ['employee', false],
    ['forced-on', true],
  ] as const)('writes no preset registry row for a %s bundle (present %s)', (state, present) => {
    const value =
      state === 'employee' && !present
        ? withPatch(['office-data'], OFFICE_PATCH)
        : input(state, present, ['office-data']);

    expect(withId(rows(value), 'agent-preset-registry')).toEqual([]);
  });
});

describe('generateManagedConfig platform entry disabled agents', () => {
  it.each(['employee', 'forced-on', 'forced-off'] as const)(
    'publishes disabled agents in manifest order for a %s bundle',
    (state) => {
      const config = navigation(rows(input(state, true, ['office-slides', 'office-data'])));

      expect(Object.keys(config)).toEqual(['admin', 'pluginCatalog', 'disabledAgents']);
      expect(config.disabledAgents).toEqual(['office-data', 'office-slides']);
    },
  );

  it.each([
    ['employee', true],
    ['employee', false],
    ['forced-on', true],
    ['forced-on', false],
    ['forced-off', true],
  ] as const)('publishes an empty list for a %s bundle (present %s)', (state, present) => {
    const config = navigation(rows(input(state, present)));

    expect(Object.keys(config)).toEqual(['admin', 'pluginCatalog', 'disabledAgents']);
    expect(config.disabledAgents).toEqual([]);
  });

  it('binds manifest ids to preset row ids and to the published list', () => {
    const agentStates = readAgentManifest().agents.map(({ id }) => ({
      id,
      enabled: id !== 'office-data' && id !== 'office-slides',
    }));

    const all = rows({ ...input('employee', true), agentStates });

    expect(
      all.filter((row) => row.disabled === true && String(row.id).startsWith('preset-')),
    ).toEqual([DISABLED_DATA, DISABLED_SLIDES]);
    expect(navigation(all).disabledAgents).toEqual(['office-data', 'office-slides']);
  });
});

describe('generateManagedConfig agent state validation', () => {
  const general = { id: GENERAL, enabled: true };
  const secret = 'secret-agent-7';

  it.each([
    ['missing', undefined],
    ['not a list', { [secret]: true }],
    ['a list with a non-object item', [general, secret]],
    ['an item with an extra key', [general, { id: secret, enabled: true, name: secret }]],
    ['an item without its state', [general, { id: secret }]],
    ['an id that is not kebab-case', [general, { id: 'Secret_Agent_7', enabled: true }]],
    ['a non-string id', [general, { id: 7, enabled: true }]],
    ['a repeated id', [general, { id: secret, enabled: true }, { id: secret, enabled: false }]],
    ['a non-boolean state', [general, { id: secret, enabled: 'false' }]],
    ['no general agent', [{ id: secret, enabled: true }]],
    [
      'the general agent disabled',
      [
        { id: GENERAL, enabled: false },
        { id: secret, enabled: true },
      ],
    ],
  ])('rejects agent states that are %s without naming a value', (_, agentStates) => {
    const value = { ...input('employee', true), agentStates } as unknown as Input;
    const unconfigured = {
      ...value,
      modelSettings: { ...value.modelSettings, models: [] },
    } as unknown as Input;

    for (const given of [value, unconfigured]) {
      expect(() => generateManagedConfig(given)).toThrow(TypeError);
      expect(() => generateManagedConfig(given)).not.toThrow(/secret|Secret|office-|7/);
    }
  });

  it('generates byte-identical documents for identical agent states', () => {
    const value = withPatch(['office-data', 'office-slides'], OFFICE_PATCH);

    expect(content(structuredClone(value))).toBe(content(value));
  });
});
