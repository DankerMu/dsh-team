import { expect, it } from 'vitest';
import {
  assertManagedPolicyRuntime,
  parseManagedPolicyRuntime,
  controlEmployeePolicyFailure,
  controlExposesEmployeePolicy,
  type ManagedPolicyRuntimeObservation,
} from './managed-policy-oracle.ts';
import { EXPECTED, PLUGIN_PAGE } from './managed-policy-oracle-samples.ts';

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

// The knowledge tools are global, so every office preset inherits them. The four released presets
// are not judged: catalog-policy forces the office bundle off and observes only those.
const KNOWLEDGE = ['knowledge_base_search', 'knowledge_base_list'];
const RELEASED = ['standard', 'ptc', 'minimal', 'cordis'];
function hostToolObservation(writer: readonly string[], released: readonly string[] = KNOWLEDGE) {
  return {
    models: EXPECTED,
    presets: [
      { id: 'office-general', description: '', toolNames: ['read', ...KNOWLEDGE] },
      { id: 'office-writer', description: '', toolNames: ['read', ...writer] },
      ...RELEASED.map((id) => ({ id, description: '', toolNames: released })),
    ],
    pluginPage: PLUGIN_PAGE,
  };
}
const HOST_PRESETS = { ...EXPECTED, presetIds: ['office-general', 'office-writer', ...RELEASED] };
const HOST_EXPECTED = { ...HOST_PRESETS, hostTools: KNOWLEDGE };

it('accepts the host knowledge tools on every office preset', () => {
  assertManagedPolicyRuntime(hostToolObservation(KNOWLEDGE), HOST_EXPECTED);
});

it('rejects an office preset missing knowledge_base_list', () => {
  expect(() => {
    assertManagedPolicyRuntime(hostToolObservation(['knowledge_base_search']), HOST_EXPECTED);
  }).toThrow('Invalid managed policy runtime observation');
});

it('accepts the four released presets without the host knowledge tools', () => {
  assertManagedPolicyRuntime(hostToolObservation(KNOWLEDGE, ['bash']), HOST_EXPECTED);
});

it('accepts an office preset without the knowledge tools when no hostTools are expected', () => {
  assertManagedPolicyRuntime(hostToolObservation([], ['bash']), HOST_PRESETS);
});
