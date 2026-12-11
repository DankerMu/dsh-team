import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  assertManagedPolicyRuntime,
  assertRuntimeRejected,
  EXACT_TOOLS,
  EXCLUDED_TOOLS,
  OFFICE_SKILLS,
  RETAINED_TOOLS,
  SHIPPED_PRESET_IDS,
} from './managed-policy-oracle.ts';
import { OFFICE_AGENTS } from './managed-policy-bundle-read.ts';
import { EXPECTED, PLUGIN_PAGE } from './managed-policy-oracle-samples.ts';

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
  // From the tool-subagent-control row: inferred from DSH's own presets, not yet observed here.
  'send_message',
  'interrupt_agent',
];
// Written out: the writer mounts no tool-subagent-control, so it never holds send_message.
const OBSERVED_OFFICE_WRITER = [
  'working_directory',
  'build_docx',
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
    'office-general': [...office, 'send_message', 'interrupt_agent'],
    'office-writer': office,
    'office-proofreader': office,
    'office-minutes': ['read', 'write', 'edit', 'build_docx', 'skill', 'present'],
    'office-report': ['read', 'write', 'edit', 'build_docx', 'skill', 'present'],
    'office-event': ['read', 'write', 'edit', 'build_docx', 'skill', 'present'],
    'office-data': [
      ...['bash', 'read', 'write', 'edit'],
      ...['job_output', 'job_list', 'job_kill', 'skill', 'present'],
    ],
    'office-slides': [
      ...['bash', 'read', 'write', 'edit'],
      ...['job_output', 'job_list', 'job_kill', 'skill', 'present'],
    ],
    'office-files': [
      ...['bash', 'read', 'write', 'edit'],
      ...['job_output', 'job_list', 'job_kill', 'skill', 'present'],
    ],
  });
});

it('requires each office preset Skills and forbids its excluded tools by preset id', () => {
  expect(OFFICE_SKILLS).toEqual({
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
  });
  expect(EXCLUDED_TOOLS).toEqual({
    'office-general': ['build_docx'],
    'office-writer': [],
    'office-proofreader': ['job_output', 'job_list', 'job_kill', 'build_docx'],
    'office-minutes': ['bash', 'job_output', 'job_list', 'job_kill'],
    'office-report': ['bash', 'job_output', 'job_list', 'job_kill'],
    'office-event': ['bash', 'job_output', 'job_list', 'job_kill'],
    'office-data': ['build_docx', 'load_workspace_dependencies'],
    'office-slides': ['build_docx', 'load_workspace_dependencies'],
    'office-files': ['build_docx', 'load_workspace_dependencies'],
    'office-knowledge': [],
  });
  expect(EXACT_TOOLS).toEqual({
    'office-knowledge': [
      ...['working_directory', 'knowledge_base_search', 'knowledge_base_list'],
      ...['skill', 'present'],
    ],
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

it.each(['present', 'skill', 'bash', 'send_message', 'interrupt_agent'])(
  'rejects office-general missing the retained %s tool',
  (missing) => {
    const general = OBSERVED_OFFICE_GENERAL.filter((name) => name !== missing);
    expect(() => {
      assertManagedPolicyRuntime(officeObservation(general), SHIPPED_OFFICE_EXPECTED);
    }).toThrow('Invalid managed policy runtime observation');
  },
);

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

// The event row: event-plan only, build_docx required, bash still excluded.
const event = (toolNames: readonly string[]) => ({
  ...OFFICE_RUNTIME,
  presets: officeSkills('office-event', ['event-plan']).presets.map((preset) => ({
    ...preset,
    toolNames,
  })),
});
const EVENT_EXPECTED = { ...namedOffice('office-event'), retainedTools: RETAINED_TOOLS };
const eventTools = () => [...RETAINED_TOOLS['office-event']];

it('accepts office-event reporting event-plan with its retained tools', () => {
  expect(() => {
    assertManagedPolicyRuntime(event(eventTools()), EVENT_EXPECTED);
  }).not.toThrow();
});

it.each(['bash', 'job_output', 'job_list', 'job_kill'])(
  'rejects office-event carrying %s',
  (tool) => {
    expect(() => {
      assertManagedPolicyRuntime(event([...eventTools(), tool]), EVENT_EXPECTED);
    }).toThrow('Invalid managed policy runtime observation');
  },
);

it('rejects office-event without build_docx', () => {
  const tools = eventTools().filter((name) => name !== 'build_docx');

  expect(() => {
    assertManagedPolicyRuntime(event(tools), EVENT_EXPECTED);
  }).toThrow('Invalid managed policy runtime observation');
});

// The data, slides and files rows: their one Skill only, bash and the three job tools required,
// build_docx and the workspace dependency loader excluded.
describe.each([
  ['office-data', 'office-xlsx'],
  ['office-slides', 'office-pptx'],
  ['office-files', 'file-organizing'],
] as const)('%s', (id, skill) => {
  const row = (skills: readonly string[], toolNames: readonly string[]) => ({
    ...OFFICE_RUNTIME,
    presets: officeSkills(id, skills).presets.map((preset) => ({ ...preset, toolNames })),
  });
  const ROW_EXPECTED = { ...namedOffice(id), retainedTools: RETAINED_TOOLS };
  const rowTools = () => [...RETAINED_TOOLS[id]];

  it(`accepts ${id} reporting ${skill} with its nine retained tools`, () => {
    expect(rowTools()).toHaveLength(9);
    expect(() => {
      assertManagedPolicyRuntime(row([skill], rowTools()), ROW_EXPECTED);
    }).not.toThrow();
  });

  it.each(['build_docx', 'load_workspace_dependencies'])(`rejects ${id} carrying %s`, (tool) => {
    expect(() => {
      assertManagedPolicyRuntime(row([skill], [...rowTools(), tool]), ROW_EXPECTED);
    }).toThrow('Invalid managed policy runtime observation');
  });

  it.each(['bash', 'job_output', 'job_list', 'job_kill'])(`rejects ${id} without %s`, (tool) => {
    const tools = rowTools().filter((name) => name !== tool);

    expect(() => {
      assertManagedPolicyRuntime(row([skill], tools), ROW_EXPECTED);
    }).toThrow('Invalid managed policy runtime observation');
  });

  it(`rejects ${id} reporting only office-docx`, () => {
    expect(() => {
      assertManagedPolicyRuntime(row(['office-docx'], rowTools()), ROW_EXPECTED);
    }).toThrow('Invalid managed policy runtime observation');
  });
});

// The knowledge row: exactly its EXACT_TOOLS five in any order, whatever the expectation names.
const knowledge = (skills: readonly string[], toolNames: readonly string[]) => ({
  ...OFFICE_RUNTIME,
  presets: officeSkills('office-knowledge', skills).presets.map((preset) => ({
    ...preset,
    toolNames,
  })),
});
const KNOWLEDGE_TOOLS = [
  ...['present', 'knowledge_base_list', 'skill'],
  ...['working_directory', 'knowledge_base_search'],
];
const without = (tool: string) => KNOWLEDGE_TOOLS.filter((name) => name !== tool);

it('accepts office-knowledge reporting citation with exactly its five tools in any order', () => {
  expect(() => {
    assertManagedPolicyRuntime(
      knowledge(['citation'], KNOWLEDGE_TOOLS),
      namedOffice('office-knowledge'),
    );
  }).not.toThrow();
});

it.each([
  ['carrying read', ['citation'], [...KNOWLEDGE_TOOLS, 'read']],
  ['carrying build_docx', ['citation'], [...KNOWLEDGE_TOOLS, 'build_docx']],
  ['without knowledge_base_list', ['citation'], without('knowledge_base_list')],
  ['without working_directory', ['citation'], without('working_directory')],
  ['reporting only office-docx', ['office-docx'], KNOWLEDGE_TOOLS],
])('rejects office-knowledge %s', (_name, skills, tools) => {
  expect(() => {
    assertManagedPolicyRuntime(knowledge(skills, tools), namedOffice('office-knowledge'));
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
