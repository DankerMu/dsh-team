import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  agentStates,
  CATALOG_STATES,
  catalogStates,
  readAgentManifest,
  readPluginCatalog,
} from './index.ts';

const REPOSITORY_CATALOG = new URL('../../../images/dsh-user/catalog.json', import.meta.url);
const REPOSITORY_AGENTS = new URL('../../../plugins/office-agents/agents.json', import.meta.url);
const SENTINEL = 'CATALOG_CONTENT_SENTINEL';
const entry = (id: string, category: 'required' | 'manageable' = 'manageable') => ({
  id,
  package: `@${SENTINEL}/${id}`,
  name: `${SENTINEL} ${id}`,
  category,
  imageDefaultEnabled: true,
});
const VALID = { version: 1, entries: [entry('alpha'), entry('beta', 'required')] };
const withEntry = (change: Record<string, unknown>, drop?: string) => {
  const first: Record<string, unknown> = { ...entry('alpha'), ...change };
  if (drop !== undefined) Reflect.deleteProperty(first, drop);
  return { version: 1, entries: [first, VALID.entries[1]] };
};

describe('readPluginCatalog', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-catalog-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const write = (content: string) => {
    const path = join(dir, 'catalog.json');
    writeFileSync(path, content);
    return path;
  };

  it('reads the image catalog from the module-relative default path in file order', () => {
    const shipped = JSON.parse(readFileSync(REPOSITORY_CATALOG, 'utf8')) as {
      entries: unknown[];
    };

    const catalog = readPluginCatalog();

    expect(catalog.entries.map(({ id }) => id)).toEqual([
      'dsh-better-sidebar',
      'dsh-sidebar-onlyoffice',
      'knowledge-base',
      'office-agents',
      'office-hints',
      'permission-tiers',
      'platform-nav',
      'zh-locale',
    ]);
    expect(catalog.entries).toEqual(shipped.entries);
    expect(readPluginCatalog(REPOSITORY_CATALOG.pathname)).toEqual(catalog);
  });

  it('reads a valid catalog from an explicit path', () => {
    expect(readPluginCatalog(write(JSON.stringify(VALID)))).toEqual({ entries: VALID.entries });
  });

  it('names only the path when the catalog file is missing', () => {
    const path = join(dir, 'absent.json');
    expect(() => readPluginCatalog(path)).toThrow(`Plugin catalog ${path} cannot be read`);
  });

  it.each([
    ['non-JSON', `{"${SENTINEL}":`, 'is not JSON'],
    ['an array', `["${SENTINEL}"]`, 'must be an object'],
    ['version 2', JSON.stringify({ ...VALID, version: 2 }), 'version must be 1'],
    ['an unknown top-level key', JSON.stringify({ ...VALID, [SENTINEL]: 1 }), 'unknown key'],
    ['non-array entries', JSON.stringify({ version: 1, entries: SENTINEL }), 'entries'],
    ['a non-object entry', JSON.stringify({ version: 1, entries: [SENTINEL] }), 'entry 0'],
    ['a missing key', JSON.stringify(withEntry({}, 'imageDefaultEnabled')), 'entry 0 key'],
    ['an extra key', JSON.stringify(withEntry({ [SENTINEL]: true })), 'entry 0 key'],
    ['a malformed id', JSON.stringify(withEntry({ id: `${SENTINEL}!` })), 'entry 0 field id'],
    ['an empty package', JSON.stringify(withEntry({ package: '' })), 'entry 0 field package'],
    ['a blank name', JSON.stringify(withEntry({ name: '  ' })), 'entry 0 field name'],
    ['an open category', JSON.stringify(withEntry({ category: SENTINEL })), 'field category'],
    [
      'a string default',
      JSON.stringify(withEntry({ imageDefaultEnabled: 'true' })),
      'field imageDefaultEnabled',
    ],
    ['a duplicate id', JSON.stringify(withEntry({ id: 'beta' })), 'entry 1 repeats id'],
    [
      'a duplicate package',
      JSON.stringify(withEntry({ package: VALID.entries[1]?.package })),
      'entry 1 repeats package',
    ],
  ])('rejects %s without echoing file contents', (_label, content, message) => {
    const path = write(content);
    let error: unknown;
    try {
      readPluginCatalog(path);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain(`Plugin catalog ${path}`);
    expect(String(error)).toContain(message);
    expect(String(error)).not.toContain(SENTINEL);
  });
});

describe('catalogStates', () => {
  const catalog = {
    entries: [entry('alpha'), entry('beta', 'required'), entry('constructor'), entry('gamma')],
  };

  it('forces required entries on, reads stored manageable states and defaults the rest to employee', () => {
    const states = catalogStates(catalog, {
      pluginCatalog: { alpha: 'forced-off', beta: 'forced-off', retired: 'forced-on' },
    });

    expect(states).toEqual([
      { ...catalog.entries[0], state: 'forced-off' },
      { ...catalog.entries[1], state: 'forced-on' },
      { ...catalog.entries[2], state: 'employee' },
      { ...catalog.entries[3], state: 'employee' },
    ]);
  });

  it('exposes the closed frozen state set', () => {
    expect(CATALOG_STATES).toEqual(['employee', 'forced-on', 'forced-off']);
    expect(Object.isFrozen(CATALOG_STATES)).toBe(true);
  });
});

describe('readAgentManifest', () => {
  const agent = (id: string) => ({
    id,
    name: `${SENTINEL} ${id}`,
    description: `${SENTINEL} description`,
    version: '1.20.0',
    disableable: true,
    skillDirs: [`skills/${SENTINEL}`],
    digest: 'a'.repeat(64),
  });
  const VALID_AGENTS = { version: 1, agents: [agent('alpha'), agent('beta')] };
  const withAgent = (change: Record<string, unknown>, drop?: string) => {
    const first: Record<string, unknown> = { ...agent('alpha'), ...change };
    if (drop !== undefined) Reflect.deleteProperty(first, drop);
    return JSON.stringify({ version: 1, agents: [first, VALID_AGENTS.agents[1]] });
  };
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-agents-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const write = (content: string) => {
    const path = join(dir, 'agents.json');
    writeFileSync(path, content);
    return path;
  };

  it('reads the shipped agent manifest from the module-relative default path in file order', () => {
    const shipped = JSON.parse(readFileSync(REPOSITORY_AGENTS, 'utf8')) as { agents: unknown[] };

    const manifest = readAgentManifest();

    expect(manifest.agents.map(({ id }) => id)).toEqual([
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
    ]);
    expect(manifest.agents.filter(({ disableable }) => !disableable).map(({ id }) => id)).toEqual([
      'office-general',
    ]);
    expect(manifest.agents).toEqual(shipped.agents);
    expect(readAgentManifest(REPOSITORY_AGENTS.pathname)).toEqual(manifest);
  });

  it('reads a valid manifest with an empty skill directory list from an explicit path', () => {
    const content = { version: 1, agents: [{ ...agent('alpha'), skillDirs: [] }, agent('beta')] };

    expect(readAgentManifest(write(JSON.stringify(content)))).toEqual({ agents: content.agents });
  });

  it('names only the path when the manifest file is missing', () => {
    const path = join(dir, 'absent.json');
    expect(() => readAgentManifest(path)).toThrow(`Agent manifest ${path} cannot be read`);
  });

  it.each([
    ['non-JSON', `{"${SENTINEL}":`, 'is not JSON'],
    ['an array', `["${SENTINEL}"]`, 'must be an object'],
    ['version 2', JSON.stringify({ ...VALID_AGENTS, version: 2 }), 'version must be 1'],
    ['an unknown top-level key', JSON.stringify({ ...VALID_AGENTS, [SENTINEL]: 1 }), 'unknown key'],
    [
      'an empty agent list',
      JSON.stringify({ version: 1, agents: [] }),
      'agents must be a non-empty array',
    ],
    ['non-array agents', JSON.stringify({ version: 1, agents: SENTINEL }), 'agents must be'],
    ['a non-object agent', JSON.stringify({ version: 1, agents: [SENTINEL] }), 'agent 0 must be'],
    ['a missing key', withAgent({}, 'digest'), 'agent 0 key set'],
    ['an extra key', withAgent({ [SENTINEL]: true }), 'agent 0 key set'],
    ['a malformed id', withAgent({ id: `${SENTINEL}!` }), 'agent 0 field id'],
    ['a blank name', withAgent({ name: '  ' }), 'agent 0 field name'],
    ['a non-string description', withAgent({ description: 1 }), 'agent 0 field description'],
    ['a two-part version', withAgent({ version: '1.2' }), 'agent 0 field version'],
    ['a leading-zero version', withAgent({ version: '1.02.0' }), 'agent 0 field version'],
    ['a pre-release version', withAgent({ version: `1.2.0-${SENTINEL}` }), 'field version'],
    ['a string disableable', withAgent({ disableable: 'false' }), 'agent 0 field disableable'],
    ['non-array skill directories', withAgent({ skillDirs: SENTINEL }), 'field skillDirs'],
    [
      'an empty skill directory',
      withAgent({ skillDirs: ['skills/shared', ''] }),
      'field skillDirs',
    ],
    ['an uppercase digest', withAgent({ digest: 'A'.repeat(64) }), 'agent 0 field digest'],
    ['a short digest', withAgent({ digest: 'a'.repeat(63) }), 'agent 0 field digest'],
    ['a duplicate id', withAgent({ id: 'beta' }), 'agent 1 repeats id'],
  ])('rejects %s without echoing file contents', (_label, content, message) => {
    const path = write(content);
    let error: unknown;
    try {
      readAgentManifest(path);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain(`Agent manifest ${path}`);
    expect(String(error)).toContain(message);
    expect(String(error)).not.toContain(SENTINEL);
  });
});

describe('agentStates', () => {
  const agent = (id: string, disableable = true) => ({
    id,
    name: id,
    description: id,
    version: '1.0.0',
    disableable,
    skillDirs: [],
    digest: 'a'.repeat(64),
  });
  const manifest = { agents: [agent('general', false), agent('writer'), agent('slides')] };

  it('projects every manifest agent in manifest order, enabled when it has no stored row', () => {
    expect(agentStates(manifest, {})).toEqual([
      { id: 'general', enabled: true },
      { id: 'writer', enabled: true },
      { id: 'slides', enabled: true },
    ]);
  });

  it('reads stored states for manifest ids and ignores stored ids outside the manifest', () => {
    const states = agentStates(manifest, { retired: false, slides: false, writer: true });

    expect(states).toEqual([
      { id: 'general', enabled: true },
      { id: 'writer', enabled: true },
      { id: 'slides', enabled: false },
    ]);
  });

  it('keeps an agent that is not disableable enabled even when stored as disabled', () => {
    const states = agentStates(manifest, { general: false, writer: false, slides: false });

    expect(states).toEqual([
      { id: 'general', enabled: true },
      { id: 'writer', enabled: false },
      { id: 'slides', enabled: false },
    ]);
  });

  it('projects the shipped manifest with every specialist disabled and office-general enabled', () => {
    const shipped = readAgentManifest();
    const stored = Object.fromEntries(shipped.agents.map(({ id }) => [id, false]));

    expect(agentStates(shipped, stored)).toEqual([
      { id: 'office-general', enabled: true },
      ...[
        'office-writer',
        'office-proofreader',
        'office-minutes',
        'office-report',
        'office-event',
        'office-data',
        'office-slides',
        'office-files',
        'office-knowledge',
      ].map((id) => ({ id, enabled: false })),
    ]);
  });
});
