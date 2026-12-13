import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProfileIncompatibleError, readManagedComposition } from './index.ts';
import type { ManagedComposition, ManagedConfigInput } from './index.ts';

const PRESET_NAME = '@deepseek-ai/dsh-agent-preset';
const SECRET = 'sk-injected-credential';
const protoKey = '__proto__';

const ROOT_PRESET: ManagedConfigInput['presets'][number] = {
  id: 'preset-root-writer',
  name: PRESET_NAME,
  config: {
    id: 'writer',
    title: 'Root writer',
    plugins: [{ id: 'fs', name: '@deepseek-ai/dsh-tool-fs' }],
  },
};

const GROUPED_PRESET = {
  id: 'preset-grouped-brief',
  name: PRESET_NAME,
  [protoKey]: 'brief-own-meta',
  config: {
    id: 'brief',
    greeting: { __jsExpr: 'ctx.locale.tag' },
    plugins: [
      { id: 'fs', name: '@deepseek-ai/dsh-tool-fs' },
      {
        id: 'persona',
        name: '@deepseek-ai/dsh-persona',
        config: {
          lookalike: [{ id: 'preset-lookalike', name: PRESET_NAME, config: { plugins: [] } }],
        },
      },
    ],
  },
};

const CANONICAL_LOCALE_PATCH: ManagedConfigInput['localePatch'] = [
  { id: 'ui-settings-models', disabled: true },
  { insert: [{ id: 'zh-locale', name: '@dsh-team/zh-locale' }] },
];

function completeObservation(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    skippedBundles: [],
    entries: [ROOT_PRESET],
    localePatch: CANONICAL_LOCALE_PATCH,
    bundles: [],
    clearedDefault: null,
    ...overrides,
  });
}

const INVALID = 'Invalid managed composition';

async function expectInvalid(
  raw: string,
  bundleIds: readonly string[] = [],
  employeeBundleIds: readonly string[] = [],
): Promise<void> {
  await expect(
    readManagedComposition(() => Promise.resolve(raw), bundleIds, employeeBundleIds),
  ).rejects.toThrow(INVALID);
}

function officePreset(id: string) {
  return {
    id: `preset-${id}`,
    name: PRESET_NAME,
    disabled: false,
    config: {
      id,
      plugins: [
        {
          id: 'skill-filesystem',
          name: '@deepseek-ai/dsh-skill-filesystem',
          config: { customSkillDirs: [{ __jsExpr: "require('node:path').join(baseUrl, 'x')" }] },
        },
      ],
    },
  };
}

const OFFICE_PATCH: ManagedConfigInput['bundles'][number]['patch'] = [
  { id: 'agent-preset-registry', config: { default: 'office-general' } },
  { insert: [officePreset('office-general'), officePreset('office-writer')] },
];

function bundleObservation(entries: readonly unknown[], patch: unknown = OFFICE_PATCH): string {
  return completeObservation({
    entries: [ROOT_PRESET, ...entries],
    bundles: [{ id: 'office-agents', patch }],
  });
}

// Docker's json-file driver stores a stdout line over 16 KiB as partial messages, and a multibyte
// character cut at a split comes back as U+FFFD; decoding each 16 KiB part alone simulates that.
function splitLikeJsonFileLog(bytes: Buffer): string {
  let text = '';
  for (let start = 0; start < bytes.length; start += 16 * 1024) {
    text += bytes.subarray(start, start + 16 * 1024).toString('utf8');
  }
  return text;
}

/** Runs the generated script like the helper (`node --input-type=module -e`), only app-boot stubbed. */
async function composeThroughHelperLog(observed: {
  skippedBundles: readonly unknown[];
  entries: readonly unknown[];
}): Promise<{ output: Buffer[]; result: unknown }> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-read-'));
  try {
    const boot = join(root, '@deepseek-ai', 'dsh-app-boot');
    mkdirSync(boot, { recursive: true });
    writeFileSync(join(boot, 'package.json'), '{"type":"module","main":"index.js"}');
    writeFileSync(
      join(boot, 'index.js'),
      `const observed = ${JSON.stringify({ ...observed, localePatch: ZH_LOCALE_PATCH })};
export const loadProfileDirectory = () => ({ skippedBundles: observed.skippedBundles, layers: [], patches: [] });
export const composeEntries = () => observed.entries;
export const loadOptionalPatches = () => null;
export const loadOverlayPatches = () => observed.localePatch;
export const bundlePatchPaths = () => [];
`,
    );
    const output: Buffer[] = [];
    const result = await readManagedComposition((script) => {
      // The installed image resolves app-boot from its anchor; NODE_PATH is the global fallback.
      const bytes = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        env: { NODE_PATH: root },
      });
      output.push(bytes);
      return Promise.resolve(splitLikeJsonFileLog(bytes));
    }, []).catch((failure: unknown) => failure);
    return { output, result };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Over three 16 KiB parts of 3-byte CJK, so some cut lands inside a character; astral pairs,
// units below U+1000 (whose escapes need zero padding) and the range ends U+0080 and U+FF1F.
const PERSONA_PRESET: ManagedConfigInput['presets'][number] = {
  id: 'preset-office-report',
  name: PRESET_NAME,
  config: {
    id: 'office-report',
    title: '报告 · é \u0080？ \u{20BB7}',
    plugins: [
      {
        id: 'persona',
        name: '@deepseek-ai/dsh-persona',
        config: { prefix: `${'写在同一段内，目标已存在。'.repeat(1400)}\u{1F600}` },
      },
    ],
  },
};

// Non-ASCII outside the entries too: the locale rows travel in the same line.
const ZH_LOCALE_PATCH: ManagedConfigInput['localePatch'] = [
  ...CANONICAL_LOCALE_PATCH,
  { id: 'zh-locale', config: { label: '简体中文' } },
];

describe('readManagedComposition', () => {
  it('rejects a skipped bundle even when presets and canonical locale rows are otherwise complete', async () => {
    const observation = completeObservation({
      skippedBundles: [{ packageName: '@deepseek-ai/dsh-base', reason: 'unreadable bundle' }],
      entries: [ROOT_PRESET],
    });

    await expect(readManagedComposition(() => Promise.resolve(observation), [])).rejects.toThrow();
  });

  it('raises the fixed profile-incompatible rejection for exactly the helper short-circuit', async () => {
    const error: unknown = await readManagedComposition(
      () => Promise.resolve('{"profileIncompatible":true}'),
      ['office-agents'],
    ).catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(ProfileIncompatibleError);
    expect(error).toHaveProperty(
      'message',
      'Managed composition rejected: incompatible DSH profile',
    );
  });

  it.each([
    ['an extra key', { profileIncompatible: true, skippedBundles: [] }],
    ['a leaked bundle name', { profileIncompatible: true, packageName: '@deepseek-ai/dsh-base' }],
    ['a false flag', { profileIncompatible: false }],
    ['a non-boolean flag', { profileIncompatible: 'true' }],
  ])('treats a short-circuit with %s as an ordinary invalid composition', async (_label, raw) => {
    const error: unknown = await readManagedComposition(
      () => Promise.resolve(JSON.stringify(raw)),
      [],
    ).catch((failure: unknown) => failure);

    expect(error).not.toBeInstanceOf(ProfileIncompatibleError);
    expect(error).toHaveProperty('message', INVALID);
  });

  it('prints the composition as ASCII-only JSON that survives the log driver splitting the line', async () => {
    const { output, result } = await composeThroughHelperLog({
      skippedBundles: [],
      entries: [PERSONA_PRESET],
    });

    const [bytes = Buffer.alloc(0)] = output;
    expect(bytes.length).toBeGreaterThan(3 * 16 * 1024);
    expect(result).toEqual({
      composition: { presets: [PERSONA_PRESET], localePatch: ZH_LOCALE_PATCH, bundles: [] },
      clearedDefault: null,
    });
    expect(bytes.findIndex((byte) => byte > 0x7f)).toBe(-1);
  });

  it('prints the profile-incompatible marker as the reader expects it from the running script', async () => {
    const { output, result } = await composeThroughHelperLog({
      skippedBundles: [{ packageName: '@deepseek-ai/dsh-base', reason: '无法读取' }],
      entries: [PERSONA_PRESET],
    });

    expect(output.map((bytes) => bytes.toString('latin1'))).toEqual([
      '{"profileIncompatible":true}',
    ]);
    expect(result).toBeInstanceOf(ProfileIncompatibleError);
  });

  it('short-circuits a skipped profile bundle right after loading, without names or reasons', async () => {
    const scripts: string[] = [];
    await readManagedComposition((script) => {
      scripts.push(script);
      return Promise.resolve(completeObservation());
    }, []);

    const [script = ''] = scripts;
    const check = script.indexOf('if (profile.skippedBundles.length > 0) {');
    expect(check).toBeGreaterThan(script.indexOf('const profile = loadProfileDirectory('));
    expect(check).toBeLessThan(script.indexOf('composeEntries('));
    expect(script.slice(check)).toMatch(
      /^if \(profile\.skippedBundles\.length > 0\) \{\n\s*process\.stdout\.write\('\{"profileIncompatible":true\}'\);\n\s*\} else \{/,
    );
    expect(script).not.toContain('process.exit(0)');
    // The personal default is cleared only on the compatible branch, after the composition is
    // complete and before its output.
    const clear = script.indexOf('clearDisabledDefault(require)');
    expect(clear).toBeGreaterThan(script.indexOf('const bundles = BUNDLE_IDS.map('));
    expect(clear).toBeLessThan(script.indexOf('process.stdout.write(JSON.stringify({'));
    expect(script.indexOf('const clearedDefault =')).toBe(
      script.lastIndexOf('const clearedDefault ='),
    );
  });

  it.each([
    [[], 'const DISABLED_AGENTS = [];'],
    [['office-data', 'office-slides'], 'const DISABLED_AGENTS = ["office-data","office-slides"];'],
  ])('embeds the disabled agent list %j in the script', async (disabled, line) => {
    const scripts: string[] = [];
    await readManagedComposition(
      (script) => {
        scripts.push(script);
        return Promise.resolve(completeObservation());
      },
      [],
      [],
      disabled,
    );

    expect(scripts[0]).toContain(line);
  });

  it('returns the cleared default beside the composition', async () => {
    const result = await readManagedComposition(
      () => Promise.resolve(completeObservation({ clearedDefault: 'office-slides' })),
      [],
      [],
      ['office-data', 'office-slides'],
    );

    expect(result).toEqual({
      composition: { presets: [ROOT_PRESET], localePatch: CANONICAL_LOCALE_PATCH, bundles: [] },
      clearedDefault: 'office-slides',
    });
  });

  it.each([
    ['a missing clearedDefault', completeObservation({ clearedDefault: undefined })],
    ['an agent that is not disabled', completeObservation({ clearedDefault: 'office-data' })],
    ['an empty agent', completeObservation({ clearedDefault: '' })],
    ['a non-string agent', completeObservation({ clearedDefault: 7 })],
    ['a list of agents', completeObservation({ clearedDefault: ['office-slides'] })],
  ])('rejects %s', async (_label, raw) => {
    await expect(
      readManagedComposition(() => Promise.resolve(raw), [], [], ['office-slides']),
    ).rejects.toThrow(INVALID);
  });

  it.each([
    ['malformed JSON', `{skippedBundles:[],entries:[${SECRET}`],
    ['truncated JSON', '{"skippedBundles":[],"entries":['],
    ['empty payload', ''],
    ['non-object envelope', '[]'],
    ['null envelope', 'null'],
    [
      'missing skippedBundles',
      JSON.stringify({ entries: [ROOT_PRESET], localePatch: CANONICAL_LOCALE_PATCH }),
    ],
    [
      'missing entries',
      JSON.stringify({ skippedBundles: [], localePatch: CANONICAL_LOCALE_PATCH }),
    ],
    ['missing localePatch', JSON.stringify({ skippedBundles: [], entries: [ROOT_PRESET] })],
    [
      'empty preset inventory',
      completeObservation({ entries: [{ id: 'webserver', config: { host: '172.30.0.2' } }] }),
    ],
    ['empty localePatch', completeObservation({ localePatch: [] })],
    ['non-object locale row', completeObservation({ localePatch: ['zh'] })],
    [
      'malformed group config',
      completeObservation({
        entries: [{ id: 'office-group', group: true, config: { id: 'not-entries' } }, ROOT_PRESET],
      }),
    ],
    [
      'preset missing plugins',
      completeObservation({
        entries: [{ id: 'preset-broken', name: PRESET_NAME, config: { id: 'broken' } }],
      }),
    ],
    [
      'nested group missing plugin list',
      completeObservation({
        entries: [
          {
            id: 'preset-nested',
            name: PRESET_NAME,
            config: {
              id: 'nested',
              plugins: [
                { id: 'planning', name: 'cordis:group', group: true, config: { id: 'not-list' } },
              ],
            },
          },
        ],
      }),
    ],
    [
      'preset missing config.id',
      completeObservation({
        entries: [
          {
            id: 'preset-no-config-id',
            name: PRESET_NAME,
            config: { plugins: [{ id: 'fs', name: '@deepseek-ai/dsh-tool-fs' }] },
          },
        ],
      }),
    ],
    [
      'child plugin missing nonempty name',
      completeObservation({
        entries: [
          {
            id: 'preset-unnamed-child',
            name: PRESET_NAME,
            config: {
              id: 'unnamed',
              plugins: [
                { id: 'planning', name: 'cordis:group', group: true, config: [{ id: 'fs' }] },
              ],
            },
          },
        ],
      }),
    ],
  ])('rejects %s', async (_label, raw) => {
    await expectInvalid(raw);
  });

  it('rejects duplicate targeted host ids rather than compose the later row', async () => {
    await expectInvalid(
      completeObservation({
        entries: [
          ROOT_PRESET,
          {
            id: 'desk-group',
            name: 'cordis:group',
            group: true,
            config: [{ ...ROOT_PRESET, id: 'preset-root-writer' }],
          },
        ],
      }),
    );
  });

  it('rejects executor failures without echoing credential-bearing diagnostics', async () => {
    try {
      await readManagedComposition(() => Promise.reject(new Error(`docker: ${SECRET}`)), []);
      throw new Error('must reject executor failure');
    } catch (error) {
      expect(error).toMatchObject({ message: INVALID });
      expect(error).not.toHaveProperty('cause');
      expect(String(error)).not.toContain(SECRET);
    }
  });

  it('projects only nested host-group presets in document order and ignores plugin-owned lookalikes', async () => {
    const observation = completeObservation({
      entries: [
        { id: 'webserver', config: { host: '172.30.0.2', port: 3080 } },
        ROOT_PRESET,
        { id: 'desk-group', name: 'cordis:group', group: true, config: [GROUPED_PRESET] },
      ],
    });

    const { composition }: { composition: ManagedComposition } = await readManagedComposition(
      () => Promise.resolve(observation),
      [],
    );

    expect(composition.presets.map((preset) => preset.id)).toEqual([
      'preset-root-writer',
      'preset-grouped-brief',
    ]);
    expect(composition.presets[0]).toEqual(ROOT_PRESET);
    expect(composition.presets[1]).toEqual(GROUPED_PRESET);
    expect(composition.localePatch).toEqual(CANONICAL_LOCALE_PATCH);
    expect(composition.bundles).toEqual([]);
  });

  it.each([
    [[], 'const BUNDLE_IDS = [];'],
    [['office-agents'], 'const BUNDLE_IDS = ["office-agents"];'],
  ])('asks the image to read only the requested bundles %j', async (bundleIds, line) => {
    const scripts: string[] = [];
    const bundles = bundleIds.map((id) => ({ id, patch: [] }));

    await readManagedComposition((script) => {
      scripts.push(script);
      return Promise.resolve(completeObservation({ bundles }));
    }, bundleIds);

    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain(line);
    // String and list `dsh.bundle.patch` forms both go through DSH's own resolver, in order.
    expect(scripts[0]).toContain('bundlePatchPaths(directory, manifest.dsh?.bundle)');
    expect(scripts[0]).toContain("'/opt/dsh-team/' + id");
    expect(scripts[0]).not.toContain('bundle.patch');
  });

  it.each([
    ['present', [officePreset('office-general'), officePreset('office-writer')], true],
    ['absent', [], false],
  ])(
    'projects a requested %s bundle with its canonical patch unchanged',
    async (_label, observed, present) => {
      const { composition } = await readManagedComposition(
        () => Promise.resolve(bundleObservation(observed)),
        ['office-agents'],
      );

      expect(composition.bundles).toEqual([{ id: 'office-agents', patch: OFFICE_PATCH, present }]);
      expect(JSON.stringify(composition.bundles)).toContain('{"__jsExpr":');
    },
  );

  it('reports an empty canonical patch as absent', async () => {
    const { composition } = await readManagedComposition(
      () => Promise.resolve(bundleObservation([], [])),
      ['office-agents'],
    );

    expect(composition.bundles).toEqual([{ id: 'office-agents', patch: [], present: false }]);
  });

  it.each([
    ['a partially present bundle', bundleObservation([officePreset('office-general')])],
    ['a non-array patch', bundleObservation([], { insert: [] })],
    ['a non-object patch row', bundleObservation([], ['row'])],
    ['an insert list that is not an array', bundleObservation([], [{ insert: {} }])],
    ['an inserted row without an id', bundleObservation([], [{ insert: [{ name: 'x' }] }])],
    [
      'an inserted preset without plugins',
      bundleObservation([], [{ insert: [{ id: 'p', name: PRESET_NAME, config: { id: 'p' } }] }]),
    ],
    ['missing bundles', completeObservation({ bundles: undefined })],
    ['a missing requested bundle', completeObservation()],
    ['a different bundle id', completeObservation({ bundles: [{ id: 'other', patch: [] }] })],
  ])('rejects %s', async (_label, raw) => {
    await expectInvalid(raw, ['office-agents']);
  });

  it('rejects a bundle that was not requested', async () => {
    await expectInvalid(bundleObservation([]), []);
  });

  it('projects a partially present employee bundle with its canonical patch instead of rejecting it', async () => {
    const { composition } = await readManagedComposition(
      () => Promise.resolve(bundleObservation([officePreset('office-general')])),
      [],
      ['office-agents'],
    );

    expect(composition.bundles).toEqual([
      { id: 'office-agents', patch: OFFICE_PATCH, present: false },
    ]);
  });

  it('still rejects a partially present forced bundle while an employee bundle is requested', async () => {
    const onlyoffice = { insert: [{ id: 'dsh-sidebar-onlyoffice', name: 'onlyoffice' }] };
    const raw = completeObservation({
      entries: [ROOT_PRESET, officePreset('office-general')],
      bundles: [
        { id: 'office-agents', patch: OFFICE_PATCH },
        { id: 'dsh-sidebar-onlyoffice', patch: [onlyoffice] },
      ],
    });

    await expectInvalid(raw, ['office-agents'], ['dsh-sidebar-onlyoffice']);
  });

  it('reads forced bundles first and employee bundles after them, each under its own id', async () => {
    const scripts: string[] = [];
    const onlyoffice = { insert: [{ id: 'dsh-sidebar-onlyoffice', name: 'onlyoffice' }] };
    const observed = completeObservation({
      entries: [ROOT_PRESET, { id: 'dsh-sidebar-onlyoffice', name: 'onlyoffice' }],
      bundles: [
        { id: 'dsh-sidebar-onlyoffice', patch: [onlyoffice] },
        { id: 'office-agents', patch: OFFICE_PATCH },
      ],
    });

    const { composition } = await readManagedComposition(
      (script) => {
        scripts.push(script);
        return Promise.resolve(observed);
      },
      ['dsh-sidebar-onlyoffice'],
      ['office-agents'],
    );

    expect(scripts[0]).toContain('const BUNDLE_IDS = ["dsh-sidebar-onlyoffice","office-agents"];');
    expect(composition.bundles).toEqual([
      { id: 'dsh-sidebar-onlyoffice', patch: [onlyoffice], present: true },
      { id: 'office-agents', patch: OFFICE_PATCH, present: false },
    ]);
  });

  it.each([
    ['an inserted row without an id', [{ insert: [{ name: 'x' }] }]],
    ['a non-object patch row', ['row']],
    [
      'an inserted preset without plugins',
      [{ insert: [{ id: 'p', name: PRESET_NAME, config: { id: 'p' } }] }],
    ],
  ])('rejects an employee bundle with %s like a forced one', async (_label, patch) => {
    await expectInvalid(bundleObservation([], patch), [], ['office-agents']);
  });

  it.each([
    ['forced', ['office-agents'], []],
    ['employee', [], ['office-agents']],
  ])(
    'fails a %s bundle whose canonical patch the image did not return',
    async (_label, forced, employee) => {
      await expectInvalid(completeObservation(), forced, employee);
    },
  );
});
