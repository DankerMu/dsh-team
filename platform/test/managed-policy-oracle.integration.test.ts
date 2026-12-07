import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  assertManagedPolicyRuntime,
  assertRuntimeRejected,
  parseManagedPolicyRuntime,
  controlEmployeePolicyFailure,
  EXCLUDED_TOOLS,
  OFFICE_SKILLS,
  RETAINED_TOOLS,
  SHIPPED_PRESET_IDS,
  controlExposesEmployeePolicy,
  type ManagedPolicyRuntimeObservation,
  type ManagedPolicyRuntimeExpectation,
} from './managed-policy-oracle.ts';
import { OFFICE_AGENTS } from './managed-policy-bundle-read.ts';

const EXPECTED: Omit<ManagedPolicyRuntimeExpectation, 'presetIds'> = {
  intranetAddress: 'http://127.0.0.1:9/v1',
  defaultModel: 'beta',
  catalog: [{ id: 'intranet', models: ['alpha', 'beta'] }],
  alphaContextWindow: 500_000,
  betaContextWindow: 262_144,
  registryProbeEnabled: false,
};
// Live `ui-plugin-manager` config as the observer reads it; it must match the expected value.
const PLUGIN_PAGE = { registryProbeEnabled: false };

it('accepts a tool-less preset alongside independently required built-in tools', () => {
  const observation = {
    models: EXPECTED,
    presets: [
      { id: 'office-general', description: '综合办公', toolNames: [] },
      { id: 'standard', description: '', toolNames: ['bash', 'read'] },
    ],
    pluginPage: PLUGIN_PAGE,
  };

  assertManagedPolicyRuntime(observation, {
    ...EXPECTED,
    presetIds: ['office-general', 'standard'],
    retainedTools: { standard: ['bash', 'read'] },
  });

  expect(parseManagedPolicyRuntime(observation).presets).toEqual([
    { id: 'office-general', description: '综合办公', toolNames: [] },
    { id: 'standard', description: '', toolNames: ['bash', 'read'] },
  ]);
});

it.each([
  { reason: 'non-array tools', office: null, standard: ['bash', 'read'] },
  { reason: 'empty tool name', office: [''], standard: ['bash', 'read'] },
  { reason: 'non-string tool name', office: [42], standard: ['bash', 'read'] },
  { reason: 'missing required built-in tools', office: [], standard: [] },
  { reason: 'forbidden network tool', office: ['web_search'], standard: ['bash', 'read'] },
])('rejects $reason while permitting genuinely tool-less presets', ({ office, standard }) => {
  const observation = {
    models: EXPECTED,
    presets: [
      { id: 'office-general', description: '综合办公', toolNames: office },
      { id: 'standard', description: '', toolNames: standard },
    ],
    pluginPage: PLUGIN_PAGE,
  };

  expect(() => {
    assertManagedPolicyRuntime(observation, {
      ...EXPECTED,
      presetIds: ['office-general', 'standard'],
      retainedTools: { standard: ['bash', 'read'] },
    });
  }).toThrow('Invalid managed policy runtime observation');
});

// Lease-scope tool names the observer reported for the office presets on DSH 0.2.1-rc.2.
const OBSERVED_OFFICE_GENERAL = [
  'working_directory',
  'read',
  'write',
  'edit',
  'job_output',
  'job_list',
  'job_kill',
  'skill',
  'present',
  'bash',
  'read_image',
];
const OBSERVED_OFFICE_WRITER = [
  'working_directory',
  'build_docx',
  ...OBSERVED_OFFICE_GENERAL.slice(1),
];

function officeObservation(general: readonly string[]) {
  return {
    models: EXPECTED,
    presets: [
      { id: 'office-general', description: '综合办公', toolNames: general },
      { id: 'office-writer', description: '公文与材料写作', toolNames: OBSERVED_OFFICE_WRITER },
    ],
    pluginPage: PLUGIN_PAGE,
  };
}

const SHIPPED_OFFICE_EXPECTED = {
  ...EXPECTED,
  presetIds: ['office-general', 'office-writer'],
  retainedTools: RETAINED_TOOLS,
};

it('retains the shipped tool expectations except the agent-scoped subagent tool', () => {
  const office = ['bash', 'read', 'write', 'edit', 'skill', 'present'];
  expect(RETAINED_TOOLS).toEqual({
    standard: ['bash', 'read'],
    ptc: ['bash', 'read'],
    minimal: ['bash'],
    cordis: ['bash', 'read', 'plugin_manager'],
    'office-general': office,
    'office-writer': office,
    'office-proofreader': office,
    'office-minutes': ['read', 'write', 'edit', 'build_docx', 'skill', 'present'],
    'office-report': ['read', 'write', 'edit', 'build_docx', 'skill', 'present'],
  });
});

it('requires each office preset Skills and forbids its excluded tools by preset id', () => {
  expect(OFFICE_SKILLS).toEqual({
    'office-general': ['office-docx', 'official-writing'],
    'office-writer': ['office-docx', 'official-writing'],
    'office-proofreader': ['office-docx', 'proofreading'],
    'office-minutes': ['minutes-template'],
    'office-report': ['office-docx', 'report-structure'],
  });
  expect(EXCLUDED_TOOLS).toEqual({
    'office-general': ['build_docx'],
    'office-writer': [],
    'office-proofreader': ['job_output', 'job_list', 'job_kill', 'build_docx'],
    'office-minutes': ['bash', 'job_output', 'job_list', 'job_kill'],
    'office-report': ['bash', 'job_output', 'job_list', 'job_kill'],
  });
  // A manifest-derived officeNames keyed off the ids would leave every office check vacuous.
  const ids = Object.keys(OFFICE_SKILLS).sort();
  for (const table of [OFFICE_AGENTS.officeNames, OFFICE_AGENTS.officeVersions, EXCLUDED_TOOLS])
    expect(Object.keys(table).sort()).toEqual(ids);
  // The Docker fixture compares the read composition with SHIPPED_PRESET_IDS as an exact set.
  expect(SHIPPED_PRESET_IDS).toEqual(expect.arrayContaining(ids));
});

it('keeps the observer copy of OFFICE_SKILLS row for row', () => {
  // The observer runs in the container as a DSH plugin, so its copy is read as text, not imported.
  const source = readFileSync(new URL('./managed-policy-observer.js', import.meta.url), 'utf8');
  const table = /^const OFFICE_SKILLS = \{\n(.*?)^\};$/msu.exec(source)?.[1] ?? '';

  const rows = [...table.matchAll(/^ {2}'([a-z0-9-]+)': \[(.*)\],$/gmu)].map(([, id, names]) => [
    id,
    [...(names ?? '').matchAll(/'([^']+)'/gu)].map((name) => name[1]),
  ]);

  expect(rows).toHaveLength(table.split('\n').length - 1);
  expect(Object.fromEntries(rows)).toEqual(OFFICE_SKILLS);
});

it('accepts the lease-scope office tools observed on DSH 0.2.1 without subagent', () => {
  assertManagedPolicyRuntime(officeObservation(OBSERVED_OFFICE_GENERAL), SHIPPED_OFFICE_EXPECTED);
});

it.each(['present', 'skill', 'bash'])(
  'rejects office-general missing the retained %s tool',
  (missing) => {
    const general = OBSERVED_OFFICE_GENERAL.filter((name) => name !== missing);
    expect(() => {
      assertManagedPolicyRuntime(officeObservation(general), SHIPPED_OFFICE_EXPECTED);
    }).toThrow('Invalid managed policy runtime observation');
  },
);

function cordisObservation(cordis: readonly string[], office: readonly string[] = []) {
  return {
    models: EXPECTED,
    presets: [
      { id: 'office-general', description: '综合办公', toolNames: office },
      { id: 'cordis', description: '', toolNames: cordis },
    ],
    pluginPage: PLUGIN_PAGE,
  };
}

it('accepts the plugin manager tool when the expectation requires it', () => {
  assertManagedPolicyRuntime(cordisObservation(['bash', 'read', 'plugin_manager']), {
    ...EXPECTED,
    presetIds: ['office-general', 'cordis'],
    retainedTools: { cordis: ['bash', 'read', 'plugin_manager'] },
  });
});

it('rejects a preset missing the required plugin manager tool', () => {
  expect(() => {
    assertManagedPolicyRuntime(cordisObservation(['bash', 'read']), {
      ...EXPECTED,
      presetIds: ['office-general', 'cordis'],
      retainedTools: { cordis: ['bash', 'read', 'plugin_manager'] },
    });
  }).toThrow('Invalid managed policy runtime observation');
});

it('accepts an unrequired plugin manager tool on a preset that neither requires nor forbids it', () => {
  assertManagedPolicyRuntime(cordisObservation(['bash', 'read'], ['plugin_manager']), {
    ...EXPECTED,
    presetIds: ['office-general', 'cordis'],
    retainedTools: { cordis: ['bash', 'read'] },
  });
});

it('rejects office capability evidence that omits its required definition metadata', () => {
  const observation = {
    models: EXPECTED,
    presets: [{ id: 'office-general', description: '办公职责', toolNames: ['read', 'write'] }],
    pluginPage: PLUGIN_PAGE,
  };
  const expected = {
    ...EXPECTED,
    presetIds: ['office-general'],
    officeNames: { 'office-general': '综合办公' },
  };

  expect(() => {
    assertManagedPolicyRuntime(observation, expected);
  }).toThrow('Invalid managed policy runtime observation');
});

const OFFICE_METADATA = {
  name: '公文与材料写作',
  version: '0.2.0',
  enabled: true,
  instructionSha256: 'a'.repeat(64),
  skills: [
    { name: 'office-docx', bodySha256: 'b'.repeat(64) },
    { name: 'official-writing', bodySha256: 'c'.repeat(64) },
  ],
};
const OFFICE_RUNTIME = {
  models: EXPECTED,
  presets: [
    {
      id: 'office-writer',
      description: '公文职责',
      toolNames: ['read', 'write'],
      office: OFFICE_METADATA,
    },
  ],
  pluginPage: PLUGIN_PAGE,
};
const OFFICE_EXPECTED = {
  ...EXPECTED,
  presetIds: ['office-writer'],
  retainedTools: { 'office-writer': ['read', 'write'] },
  officeNames: { 'office-writer': '公文与材料写作' },
};

it('refuses to count a complete enabled office preset as rejected policy', () => {
  expect(() => {
    assertRuntimeRejected(OFFICE_RUNTIME, OFFICE_EXPECTED);
  }).toThrow('Invalid managed policy runtime observation');
});

const versioned = (officeNames: Record<string, string>, version: string) => ({
  ...OFFICE_EXPECTED,
  officeNames,
  officeVersions: { 'office-writer': version },
});

it.each([
  ['its manifest version', OFFICE_EXPECTED.officeNames, '0.2.0'],
  ['any version where officeNames does not name it', {}, '1.1.0'],
])('accepts an office preset at %s', (_name, officeNames, version) => {
  expect(() => {
    assertManagedPolicyRuntime(OFFICE_RUNTIME, versioned(officeNames, version));
  }).not.toThrow();
});

it('rejects a named office preset whose version differs from its manifest version', () => {
  expect(() => {
    assertManagedPolicyRuntime(OFFICE_RUNTIME, versioned(OFFICE_EXPECTED.officeNames, '1.1.0'));
  }).toThrow('Invalid managed policy runtime observation');
});

it('judges each office preset against its own id in officeVersions', () => {
  const office = (id: string, name: string, version: string) => ({
    ...OFFICE_RUNTIME.presets[0],
    id,
    office: { ...OFFICE_METADATA, name, version },
  });
  const observation = (general: string, writer: string) => ({
    ...OFFICE_RUNTIME,
    presets: [
      office('office-general', '综合办公', general),
      office('office-writer', '公文与材料写作', writer),
    ],
  });
  const expected = {
    ...OFFICE_EXPECTED,
    presetIds: ['office-general', 'office-writer'],
    officeNames: { 'office-general': '综合办公', 'office-writer': '公文与材料写作' },
    officeVersions: { 'office-general': '1.1.0', 'office-writer': '1.2.0' },
  };

  expect(() => {
    assertManagedPolicyRuntime(observation('1.1.0', '1.2.0'), expected);
  }).not.toThrow();
  expect(() => {
    assertManagedPolicyRuntime(observation('1.2.0', '1.1.0'), expected);
  }).toThrow('Invalid managed policy runtime observation');
});

const officeSkills = (id: string, names: readonly string[]) => ({
  ...OFFICE_RUNTIME,
  presets: [
    {
      ...OFFICE_RUNTIME.presets[0],
      id,
      office: {
        ...OFFICE_METADATA,
        skills: names.map((name) => ({ name, bodySha256: 'b'.repeat(64) })),
      },
    },
  ],
});
const namedOffice = (id: string) => ({
  ...OFFICE_EXPECTED,
  presetIds: [id],
  officeNames: { [id]: OFFICE_METADATA.name },
});

it('accepts an office preset reporting exactly its OFFICE_SKILLS row in any order', () => {
  expect(() => {
    assertManagedPolicyRuntime(
      officeSkills('office-writer', ['official-writing', 'office-docx']),
      namedOffice('office-writer'),
    );
  }).not.toThrow();
});

it.each([
  ['office-writer reporting only office-docx', 'office-writer', ['office-docx']],
  ['a named id without an OFFICE_SKILLS row', 'office-extra', ['office-docx', 'official-writing']],
  [
    'office-writer reporting a Skill beyond its row',
    'office-writer',
    ['office-docx', 'official-writing', 'proofreading'],
  ],
])('rejects %s', (_name, id, names) => {
  expect(() => {
    assertManagedPolicyRuntime(officeSkills(id, names), namedOffice(id));
  }).toThrow('Invalid managed policy runtime observation');
});

it('accepts office-proofreader reporting office-docx and proofreading', () => {
  expect(() => {
    assertManagedPolicyRuntime(
      officeSkills('office-proofreader', ['office-docx', 'proofreading']),
      namedOffice('office-proofreader'),
    );
  }).not.toThrow();
});

it.each(['job_output', 'job_list', 'job_kill', 'build_docx'])(
  'rejects office-proofreader carrying %s',
  (tool) => {
    const observation = officeSkills('office-proofreader', ['office-docx', 'proofreading']);
    const carrying = (toolNames: string[]) => ({
      ...observation,
      presets: observation.presets.map((preset) => ({ ...preset, toolNames })),
    });
    const tools = RETAINED_TOOLS['office-proofreader'];
    expect(() => {
      assertManagedPolicyRuntime(carrying([...tools]), namedOffice('office-proofreader'));
    }).not.toThrow();
    expect(() => {
      assertManagedPolicyRuntime(carrying([...tools, tool]), namedOffice('office-proofreader'));
    }).toThrow('Invalid managed policy runtime observation');
  },
);

// With its RETAINED_TOOLS row expected, build_docx is required and bash is still excluded.
const minutes = (toolNames: readonly string[]) => ({
  ...OFFICE_RUNTIME,
  presets: officeSkills('office-minutes', ['minutes-template']).presets.map((preset) => ({
    ...preset,
    toolNames,
  })),
});
const MINUTES_EXPECTED = { ...namedOffice('office-minutes'), retainedTools: RETAINED_TOOLS };
const minutesTools = () => [...RETAINED_TOOLS['office-minutes']];

it('accepts office-minutes reporting minutes-template with its retained tools', () => {
  expect(() => {
    assertManagedPolicyRuntime(minutes(minutesTools()), MINUTES_EXPECTED);
  }).not.toThrow();
});

it.each(['bash', 'job_output', 'job_list', 'job_kill'])(
  'rejects office-minutes carrying %s',
  (tool) => {
    expect(() => {
      assertManagedPolicyRuntime(minutes([...minutesTools(), tool]), MINUTES_EXPECTED);
    }).toThrow('Invalid managed policy runtime observation');
  },
);

it('rejects office-minutes without build_docx', () => {
  const tools = minutesTools().filter((name) => name !== 'build_docx');

  expect(() => {
    assertManagedPolicyRuntime(minutes(tools), MINUTES_EXPECTED);
  }).toThrow('Invalid managed policy runtime observation');
});

// The report row: office-docx beside report-structure, build_docx required, bash still excluded.
const report = (toolNames: readonly string[]) => ({
  ...OFFICE_RUNTIME,
  presets: officeSkills('office-report', ['report-structure', 'office-docx']).presets.map(
    (preset) => ({ ...preset, toolNames }),
  ),
});
const REPORT_EXPECTED = { ...namedOffice('office-report'), retainedTools: RETAINED_TOOLS };
const reportTools = () => [...RETAINED_TOOLS['office-report']];

it('accepts office-report reporting office-docx and report-structure with its retained tools', () => {
  expect(() => {
    assertManagedPolicyRuntime(report(reportTools()), REPORT_EXPECTED);
  }).not.toThrow();
});

it.each(['bash', 'job_output', 'job_list', 'job_kill'])(
  'rejects office-report carrying %s',
  (tool) => {
    expect(() => {
      assertManagedPolicyRuntime(report([...reportTools(), tool]), REPORT_EXPECTED);
    }).toThrow('Invalid managed policy runtime observation');
  },
);

it('rejects office-report without build_docx', () => {
  const tools = reportTools().filter((name) => name !== 'build_docx');

  expect(() => {
    assertManagedPolicyRuntime(report(tools), REPORT_EXPECTED);
  }).toThrow('Invalid managed policy runtime observation');
});

// EXCLUDED_TOOLS binds every observed preset, whether or not officeNames names it.
const generalTools = (toolNames: readonly string[]) => ({
  ...OFFICE_RUNTIME,
  presets: [
    {
      id: 'office-general',
      description: '综合办公职责',
      toolNames,
      office: { ...OFFICE_METADATA, name: '综合办公' },
    },
  ],
});
it.each([
  ['names it', { 'office-general': '综合办公' }],
  ['is empty', {}],
])('rejects office-general carrying build_docx when officeNames %s', (_name, officeNames) => {
  const expected = { ...EXPECTED, presetIds: ['office-general'], officeNames };
  const tools = RETAINED_TOOLS['office-general'];
  expect(() => {
    assertManagedPolicyRuntime(generalTools(tools), expected);
  }).not.toThrow();
  expect(() => {
    assertManagedPolicyRuntime(generalTools([...tools, 'build_docx']), expected);
  }).toThrow('Invalid managed policy runtime observation');
});

it.each([
  { id: 'unexpected-office' },
  { description: '' },
  { toolNames: [] },
  { toolNames: ['read', 'write', 'web_fetch'] },
  { office: { ...OFFICE_METADATA, name: '' } },
  { office: { ...OFFICE_METADATA, version: '' } },
  { office: { ...OFFICE_METADATA, enabled: false } },
  { office: { ...OFFICE_METADATA, instructionSha256: '' } },
  { office: { ...OFFICE_METADATA, skills: [] } },
  { office: { ...OFFICE_METADATA, skills: [{ name: 'office-docx', bodySha256: '' }] } },
])('rejects incomplete or disabled office definition evidence %#', (changed) => {
  const observation = {
    ...OFFICE_RUNTIME,
    presets: [{ ...OFFICE_RUNTIME.presets[0], ...changed }],
  };
  expect(() => {
    assertManagedPolicyRuntime(observation, OFFICE_EXPECTED);
  }).toThrow('Invalid managed policy runtime observation');
});

it('rejects a live runtime observation that omits the required custom grouped preset', () => {
  const observation = {
    models: {
      intranetAddress: EXPECTED.intranetAddress,
      defaultModel: EXPECTED.defaultModel,
      catalog: EXPECTED.catalog,
      alphaContextWindow: EXPECTED.alphaContextWindow,
      betaContextWindow: EXPECTED.betaContextWindow,
    },
    presets: [
      { id: 'standard', description: '', toolNames: ['bash', 'read'] },
      { id: 'minimal', description: '', toolNames: ['bash'] },
    ],
    pluginPage: PLUGIN_PAGE,
  };

  expect(() => {
    assertManagedPolicyRuntime(observation, {
      ...EXPECTED,
      presetIds: ['standard', 'minimal', 'custom-office'],
    });
  }).toThrow();
});

it.each([
  {
    label: 'an extra registered provider that advertises no models',
    catalog: [
      { id: 'intranet', models: ['alpha', 'beta'] },
      { id: 'deepseek-account', models: [] },
    ],
  },
  {
    label: 'a same-size catalog that substitutes another provider for intranet',
    catalog: [{ id: 'personal', models: ['alpha', 'beta'] }],
  },
  {
    label: 'an extra model on the sole intranet provider',
    catalog: [{ id: 'intranet', models: ['alpha', 'beta', 'gamma'] }],
  },
] as const)('rejects $label', ({ catalog }) => {
  const observation = {
    models: {
      intranetAddress: EXPECTED.intranetAddress,
      defaultModel: EXPECTED.defaultModel,
      catalog,
      alphaContextWindow: EXPECTED.alphaContextWindow,
      betaContextWindow: EXPECTED.betaContextWindow,
    },
    presets: [
      { id: 'standard', description: '', toolNames: ['bash', 'read'] },
      { id: 'minimal', description: '', toolNames: ['bash'] },
      { id: 'custom-office', description: 'brief-zh', toolNames: ['read', 'present'] },
    ],
    pluginPage: PLUGIN_PAGE,
  };

  expect(() => {
    assertManagedPolicyRuntime(observation, {
      ...EXPECTED,
      presetIds: ['standard', 'minimal', 'custom-office'],
    });
  }).toThrow();
});

const QUALIFIED_CONTROL: ManagedPolicyRuntimeObservation = {
  models: {
    intranetAddress: 'http://127.0.0.1:8/v1',
    defaultModel: 'alpha',
    catalog: [
      { id: 'intranet', models: ['alpha', 'beta'] },
      { id: 'personal', models: ['gamma'] },
      { id: 'deepseek-official', models: [] },
      { id: 'deepseek-account', models: [] },
    ],
    alphaContextWindow: 500_000,
    betaContextWindow: 262_144,
  },
  presets: [
    {
      id: 'custom-office',
      description: 'brief-zh',
      toolNames: ['read', 'present', 'web_search', 'web_fetch', 'plugin_manager'],
      readLimit: 500,
    },
  ],
  pluginPage: { registryProbeEnabled: true },
};

it.each([
  ['intranet-address', { intranetAddress: 'http://127.0.0.1:9/v1' }],
  ['default-model', { defaultModel: 'beta' }],
  ['intranet-models', { catalog: QUALIFIED_CONTROL.models.catalog.slice(1) }],
  [
    'intranet-models',
    {
      catalog: [
        { id: 'intranet', models: ['alpha'] },
        ...QUALIFIED_CONTROL.models.catalog.slice(1),
      ],
    },
  ],
  [
    'personal-model',
    { catalog: QUALIFIED_CONTROL.models.catalog.filter((row) => row.id !== 'personal') },
  ],
  [
    'official-provider',
    { catalog: QUALIFIED_CONTROL.models.catalog.filter((row) => row.id !== 'deepseek-official') },
  ],
  [
    'account-provider',
    { catalog: QUALIFIED_CONTROL.models.catalog.filter((row) => row.id !== 'deepseek-account') },
  ],
] as const)('identifies the failed employee control %s condition', (failure, models) => {
  const observation = {
    ...QUALIFIED_CONTROL,
    models: { ...QUALIFIED_CONTROL.models, ...models },
  };
  expect(controlEmployeePolicyFailure(observation, 'http://127.0.0.1:8/v1', 'alpha')).toBe(failure);
  expect(controlExposesEmployeePolicy(observation, 'http://127.0.0.1:8/v1', 'alpha')).toBe(false);
});

it.each([
  ['custom-preset', []],
  [
    'custom-web-search',
    [{ id: 'custom-office', description: '', toolNames: ['web_fetch'], readLimit: 500 }],
  ],
  [
    'custom-web-fetch',
    [{ id: 'custom-office', description: '', toolNames: ['web_search'], readLimit: 500 }],
  ],
  [
    'custom-plugin-manager',
    [
      {
        id: 'custom-office',
        description: '',
        toolNames: ['web_search', 'web_fetch'],
        readLimit: 500,
      },
    ],
  ],
] as const)('identifies the failed employee control %s preset condition', (failure, presets) => {
  const observation = { ...QUALIFIED_CONTROL, presets };
  expect(controlEmployeePolicyFailure(observation, 'http://127.0.0.1:8/v1', 'alpha')).toBe(failure);
  expect(controlExposesEmployeePolicy(observation, 'http://127.0.0.1:8/v1', 'alpha')).toBe(false);
});

it('qualifies employee control only when every provider, custom web tool and plugin manager is exposed', () => {
  expect(
    controlEmployeePolicyFailure(QUALIFIED_CONTROL, 'http://127.0.0.1:8/v1', 'alpha'),
  ).toBeUndefined();
  expect(controlExposesEmployeePolicy(QUALIFIED_CONTROL, 'http://127.0.0.1:8/v1', 'alpha')).toBe(
    true,
  );
});

it('reports only the first static control failure rather than employee-supplied values', () => {
  const observation = {
    ...QUALIFIED_CONTROL,
    models: {
      ...QUALIFIED_CONTROL.models,
      intranetAddress: 'https://employee:secret@invalid.example',
      defaultModel: 'employee-secret',
      catalog: [],
    },
    presets: [],
  };
  expect(controlEmployeePolicyFailure(observation, 'http://127.0.0.1:8/v1', 'alpha')).toBe(
    'intranet-address',
  );
});

it.each([undefined, 2000, 499] as const)(
  'rejects employee control with custom readLimit %s despite the retained read tool',
  (readLimit) => {
    const observation = {
      ...QUALIFIED_CONTROL,
      presets: [
        {
          id: 'custom-office',
          description: 'brief-zh',
          toolNames: ['read', 'present', 'web_search', 'web_fetch', 'plugin_manager'],
          ...(readLimit === undefined ? {} : { readLimit }),
        },
      ],
    };

    expect(controlEmployeePolicyFailure(observation, 'http://127.0.0.1:8/v1', 'alpha')).toBe(
      'custom-read-limit',
    );
    expect(controlExposesEmployeePolicy(observation, 'http://127.0.0.1:8/v1', 'alpha')).toBe(false);
  },
);

it.each([undefined, 2000, 499, '500', { __jsExpr: '250 + 250' }] as const)(
  'rejects managed restart with custom readLimit %s despite all other policy criteria',
  (readLimit) => {
    const observation = {
      models: {
        intranetAddress: EXPECTED.intranetAddress,
        defaultModel: EXPECTED.defaultModel,
        catalog: EXPECTED.catalog,
        alphaContextWindow: EXPECTED.alphaContextWindow,
        betaContextWindow: EXPECTED.betaContextWindow,
      },
      presets: [
        { id: 'standard', description: '', toolNames: ['bash', 'read'] },
        { id: 'minimal', description: '', toolNames: ['bash'] },
        {
          id: 'custom-office',
          description: 'brief-zh',
          toolNames: ['read', 'present'],
          ...(readLimit === undefined ? {} : { readLimit }),
        },
      ],
      pluginPage: PLUGIN_PAGE,
    };

    expect(() => {
      assertManagedPolicyRuntime(observation, {
        ...EXPECTED,
        presetIds: ['standard', 'minimal', 'custom-office'],
        descriptions: { 'custom-office': 'brief-zh' },
        retainedTools: {
          standard: ['bash', 'read'],
          minimal: ['bash'],
          'custom-office': ['read', 'present'],
        },
        readLimits: { 'custom-office': 500 },
      });
    }).toThrow('Invalid managed policy runtime observation');
  },
);

it.each([
  ['probe left on', { registryProbeEnabled: true }],
  ['probe missing', {}],
  ['probe not boolean', { registryProbeEnabled: 'false' }],
  ['no plugin page read', undefined],
] as const)('rejects managed policy with the plugin page %s', (_label, pluginPage) => {
  const observation = {
    models: EXPECTED,
    presets: [{ id: 'standard', description: '', toolNames: ['bash', 'read'] }],
    ...(pluginPage === undefined ? {} : { pluginPage }),
  };
  const expected = { ...EXPECTED, presetIds: ['standard'] };

  expect(() => {
    assertManagedPolicyRuntime(observation, expected);
  }).toThrow('Invalid managed policy runtime observation');
  assertManagedPolicyRuntime({ ...observation, pluginPage: PLUGIN_PAGE }, expected);
});

it('keeps the live plugin page probe value in parsed control evidence', () => {
  expect(parseManagedPolicyRuntime(QUALIFIED_CONTROL).pluginPage).toEqual({
    registryProbeEnabled: true,
  });
});

// Lease-scope tools with webToolsEnabled=true: only the three released presets that carry a
// tool-web row (dsh-web-app presets standard/ptc/cordis) expose them; minimal has none.
const WEB = ['web_search', 'web_fetch'];
function webObservation(
  tools: Partial<Record<'standard' | 'ptc' | 'minimal' | 'cordis', string[]>>,
) {
  const base = {
    standard: ['bash', ...WEB],
    ptc: ['bash', ...WEB],
    minimal: ['bash'],
    cordis: WEB,
  };
  return {
    models: EXPECTED,
    presets: Object.entries({ ...base, ...tools }).map(([id, toolNames]) => ({
      id,
      description: '',
      toolNames,
    })),
    pluginPage: PLUGIN_PAGE,
  };
}
const WEB_EXPECTED = { ...EXPECTED, presetIds: ['standard', 'ptc', 'minimal', 'cordis'] };

it('accepts the web tools on exactly standard, ptc and cordis when web tools are enabled', () => {
  assertManagedPolicyRuntime(webObservation({}), { ...WEB_EXPECTED, webToolsEnabled: true });
});

it.each([
  { reason: 'standard without web_fetch', tools: { standard: ['bash', 'web_search'] } },
  { reason: 'ptc without web_search', tools: { ptc: ['bash', 'web_fetch'] } },
  { reason: 'cordis without either', tools: { cordis: ['bash'] } },
  { reason: 'minimal with web_search', tools: { minimal: ['bash', 'web_search'] } },
  { reason: 'minimal with web_fetch', tools: { minimal: ['bash', 'web_fetch'] } },
])('rejects $reason when web tools are enabled', ({ tools }) => {
  expect(() => {
    assertManagedPolicyRuntime(webObservation(tools), { ...WEB_EXPECTED, webToolsEnabled: true });
  }).toThrow('Invalid managed policy runtime observation');
});

it.each([{ webToolsEnabled: false }, {}])(
  'rejects any web tool when web tools are disabled (%o)',
  (switchValue) => {
    expect(() => {
      assertManagedPolicyRuntime(webObservation({}), { ...WEB_EXPECTED, ...switchValue });
    }).toThrow('Invalid managed policy runtime observation');
    assertManagedPolicyRuntime(
      webObservation({ standard: ['bash'], ptc: ['bash'], cordis: ['bash'] }),
      { ...WEB_EXPECTED, ...switchValue },
    );
  },
);

// Only the listed presets carry web tools, office-general among the rest. Against the mutant
// "every preset but minimal" (`preset.id !== 'minimal'`), office-general without web tools and
// with both are the discriminating cases: the mutant requires both there. One tool alone is
// rejected by the mutant too, as it lacks the other.
const OFFICE_WEB_EXPECTED = {
  ...WEB_EXPECTED,
  presetIds: [...WEB_EXPECTED.presetIds, 'office-general'],
  webToolsEnabled: true,
};
function officeWebObservation(toolNames: readonly string[]) {
  const observation = webObservation({});
  return {
    ...observation,
    presets: [...observation.presets, { id: 'office-general', description: '', toolNames }],
  };
}

it('accepts office-general without web tools when web tools are enabled', () => {
  assertManagedPolicyRuntime(officeWebObservation(['read']), OFFICE_WEB_EXPECTED);
});

it.each([[['read', ...WEB]], [['read', 'web_search']]])(
  'rejects office-general carrying %j when web tools are enabled',
  (toolNames) => {
    expect(() => {
      assertManagedPolicyRuntime(officeWebObservation(toolNames), OFFICE_WEB_EXPECTED);
    }).toThrow('Invalid managed policy runtime observation');
  },
);
