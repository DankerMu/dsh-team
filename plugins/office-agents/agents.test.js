import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isAlias, parseDocument, visit } from 'yaml';

// agents.json is the single source of Agent metadata; this file is the one implementation
// of its digest (tasks.md group 2, Build shape 2.1–2.2).
const BUNDLE = fileURLToPath(new URL('.', import.meta.url));
const FIELDS = ['id', 'name', 'description', 'version', 'disableable', 'skillDirs', 'digest'];
const PRESET_PLUGIN = '@deepseek-ai/dsh-agent-preset';
const SKILL_PLUGIN = '@deepseek-ai/dsh-skill-filesystem';
const PRESET_START = /^ {4}- id: preset-(.+)$/;

/** A `!!js` value: the parsed result keeps the expression's source text and its tag. */
class JsExpression {
  /** @param {string} source */
  constructor(source) {
    this.source = source;
  }
}

const patchText = readFileSync(join(BUNDLE, 'cordis.patch.yml'), 'utf8');
const manifest = JSON.parse(readFileSync(join(BUNDLE, 'agents.json'), 'utf8'));

const lines = patchText.split('\n');
if (lines.at(-1) === '') lines.pop();
const textIds = lines.flatMap((line) => PRESET_START.exec(line)?.slice(1) ?? []);

const patch = parseDocument(patchText, {
  customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (source) => new JsExpression(source) }],
});
const presets = patch
  .toJS()
  .flatMap((entry) => entry.insert ?? [])
  .filter((row) => row.name === PRESET_PLUGIN);
const presetIds = presets.map((row) => row.config.id);
const presetById = new Map(presets.map((row) => [row.config.id, row]));

/** End (exclusive) of the row starting at `start`: every deeper-indented line after it. */
function rowEnd(start) {
  let end = start + 1;
  for (let i = end; i < lines.length; i += 1) {
    if (lines[i].trim() === '') continue;
    if (!lines[i].startsWith('     ')) break;
    end = i + 1;
  }
  return end;
}

/** The preset's whole row as text. */
function presetRow(id) {
  const starts = lines.flatMap((line, index) => (line === `    - id: preset-${id}` ? [index] : []));
  if (starts.length !== 1)
    throw new Error(`${id}: preset row start line appears ${starts.length} times`);
  const [start] = starts;
  const end = rowEnd(start);
  return Buffer.from(
    lines
      .slice(start, end)
      .map((line) => `${line}\n`)
      .join(''),
    'utf8',
  );
}

/** Every regular file under a skill directory as a bundle-relative POSIX path, never following links. */
function skillFiles(id, dir) {
  return readdirSync(join(BUNDLE, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (path.includes('\n'))
      throw new Error(`${id}: skill path ${JSON.stringify(path)} has a newline`);
    if (entry.isDirectory()) return skillFiles(id, path);
    if (entry.isFile()) return [path];
    throw new Error(`${id}: ${path} is a symbolic link or not a regular file`);
  });
}

function agentDigest(id, skillDirs) {
  const hash = createHash('sha256');
  const frame = (header, bytes) => hash.update(`${header}\n${bytes.length}\n`).update(bytes);
  frame('preset', presetRow(id));
  // Default sort compares UTF-16 code units: the JavaScript string order the fixture names.
  for (const path of skillDirs.flatMap((dir) => skillFiles(id, dir)).sort()) {
    frame(`file ${path}`, readFileSync(join(BUNDLE, path)));
  }
  return hash.digest('hex');
}

function presetOf(id) {
  const preset = presetById.get(id);
  expect(preset, `${id} has no preset in cordis.patch.yml`).toBeDefined();
  return preset;
}

const skillDirExpression = (dir) =>
  `process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('@dsh-team/office-agents/package.json')), '${dir}')`;

describe('cordis.patch.yml presets', () => {
  it('parses without errors or warnings, so an unregistered or misspelled tag cannot pass', () => {
    const problems = [...patch.errors, ...patch.warnings].map((issue) => issue.message);

    expect(problems).toEqual([]);
  });

  it('names each preset once in the text and as preset-<config.id> in the YAML', () => {
    const wrong = presets.filter((row) => row.id !== `preset-${row.config.id}`);
    const notOnce = presetIds.filter(
      (id) => textIds.filter((textId) => textId === id).length !== 1,
    );
    const textOnly = textIds.filter((id) => !presetById.has(id));

    expect(
      wrong.map((row) => row.config.id),
      'preset row id is not preset-<config.id>',
    ).toEqual([]);
    expect(notOnce, 'preset row start line is not exactly once in the text').toEqual([]);
    expect(textOnly, 'preset row start line without a YAML preset').toEqual([]);
  });

  it('puts every non-blank line from the first preset to the end inside a preset row', () => {
    const starts = lines.flatMap((line, index) => (PRESET_START.test(line) ? [index] : []));
    const covered = new Set(
      starts.flatMap((start) => lines.slice(start, rowEnd(start)).map((_, i) => start + i)),
    );
    const uncovered = lines
      .map((line, index) => ({ line, index }))
      .filter(({ line, index }) => index >= starts[0] && line.trim() !== '' && !covered.has(index))
      .map(({ line, index }) => `${index + 1}: ${line}`);

    expect(uncovered, 'cordis.patch.yml lines outside every preset row').toEqual([]);
  });

  it('uses no YAML anchors or aliases, so no preset borrows another preset text', () => {
    const found = [];
    visit(patch, (_key, node) => {
      if (isAlias(node)) found.push(`alias *${node.source}`);
      else if (node?.anchor) found.push(`anchor &${node.anchor}`);
    });

    expect(found, 'cordis.patch.yml anchors and aliases').toEqual([]);
  });

  it('lets office-general delegate to exactly the nine specialist presets, with no default and native continuation', () => {
    const { plugins } = presetOf('office-general').config;
    const at = plugins.findIndex((row) => row.id === 'tool-subagent');
    const specialists = manifest.agents
      .map((agent) => agent.id)
      .filter((id) => id !== 'office-general');

    expect(specialists, 'the nine specialists in manifest order').toHaveLength(9);
    expect(plugins[at]?.config, 'office-general tool-subagent config').toEqual({
      provider: 'spawn',
      toolName: 'subagent',
      allowedAgentPresets: specialists,
    });
    expect(plugins[at + 1], 'the row right after tool-subagent').toEqual({
      id: 'tool-subagent-control',
      name: '@deepseek-ai/dsh-tool-subagent-control',
    });
  });

  it('gives office-minutes files, build_docx, Skills and delivery only: no bash or office-docx', () => {
    const ids = presetOf('office-minutes').config.plugins.map((row) => row.id);

    expect(ids, 'office-minutes plugin rows').toEqual([
      ...['persona', 'tool-fs', 'docx-construction'],
      ...['skill-filesystem', 'tool-skill', 'tool-present'],
    ]);
  });

  it('gives office-report files, build_docx, office-docx, Skills and delivery only: no bash', () => {
    const ids = presetOf('office-report').config.plugins.map((row) => row.id);

    expect(ids, 'office-report plugin rows').toEqual([
      ...['persona', 'tool-fs', 'docx-construction', 'skill-office'],
      ...['skill-filesystem', 'tool-skill', 'tool-present'],
    ]);
  });

  it('gives office-event files, build_docx, Skills and delivery only: no bash or office-docx', () => {
    const ids = presetOf('office-event').config.plugins.map((row) => row.id);

    expect(ids, 'office-event plugin rows').toEqual([
      ...['persona', 'tool-fs', 'docx-construction'],
      ...['skill-filesystem', 'tool-skill', 'tool-present'],
    ]);
  });

  it.each(['office-data', 'office-slides'])(
    'gives %s files, shell, jobs and skill-office only, with no bundle Skill directory',
    (id) => {
      const { plugins } = presetOf(id).config;
      const skills = plugins.find((row) => row.id === 'skill-filesystem');

      expect(
        plugins.map((row) => row.id),
        `${id} plugin rows`,
      ).toEqual([
        ...['persona', 'tool-fs', 'tool-bash', 'tool-jobs', 'skill-office'],
        ...['skill-filesystem', 'tool-skill', 'tool-present'],
      ]);
      expect(skills?.config?.customSkillDirs, `${id} customSkillDirs`).toEqual([]);
    },
  );

  it('gives office-files files, shell, jobs and its own Skill directory only: no skill-office', () => {
    const ids = presetOf('office-files').config.plugins.map((row) => row.id);

    expect(ids, 'office-files plugin rows').toEqual([
      ...['persona', 'tool-fs', 'tool-bash', 'tool-jobs'],
      ...['skill-filesystem', 'tool-skill', 'tool-present'],
    ]);
  });

  it('gives office-knowledge its own Skill directory, skill loading and delivery only: no files, shell, jobs or build_docx', () => {
    const ids = presetOf('office-knowledge').config.plugins.map((row) => row.id);

    expect(ids, 'office-knowledge plugin rows').toEqual([
      'persona',
      'skill-filesystem',
      'tool-skill',
      'tool-present',
    ]);
  });
});

describe('agents.json', () => {
  it('has exactly the top-level version 1 and an agents list', () => {
    expect(Object.keys(manifest).sort()).toEqual(['agents', 'version']);
    expect(manifest.version).toBe(1);
    expect(Array.isArray(manifest.agents)).toBe(true);
  });

  it('lists every preset in cordis.patch.yml order and nothing else', () => {
    const ids = manifest.agents.map((agent) => agent.id);
    const missing = presetIds.filter((id) => !ids.includes(id));
    const unknown = ids.filter((id) => !presetById.has(id));
    const listed = ids.filter((id) => presetById.has(id));
    const expected = presetIds.filter((id) => ids.includes(id));
    const misplaced = listed.filter((id, index) => id !== expected[index]);

    expect(missing, 'agents.json lacks presets').toEqual([]);
    expect(unknown, 'agents.json lists ids with no preset').toEqual([]);
    expect(misplaced, 'agents.json order differs from cordis.patch.yml').toEqual([]);
  });

  describe.each(manifest.agents.map((agent, index) => [agent.id ?? `agents[${index}]`, agent]))(
    '%s',
    (id, agent) => {
      it('has exactly the manifest fields', () => {
        expect(Object.keys(agent).sort(), `${id} fields`).toEqual([...FIELDS].sort());
      });

      it('matches its preset name and description, version and disableable rules', () => {
        const preset = presetOf(id);

        expect(agent.name, `${id} name`).toBe(preset.config.name);
        expect(agent.description, `${id} description`).toBe(preset.config.description);
        expect(agent.version, `${id} version`).toMatch(
          /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/,
        );
        expect(agent.disableable, `${id} disableable`).toBe(id !== 'office-general');
      });

      it('lists distinct, non-nested skill directories that are real bundle directories', () => {
        const dirs = agent.skillDirs;
        expect(Array.isArray(dirs), `${id} skillDirs is a list`).toBe(true);
        const nested = dirs.filter((dir) =>
          dirs.some((other) => other !== dir && dir.startsWith(`${other}/`)),
        );
        const notDirs = dirs.filter(
          (dir) => !lstatSync(join(BUNDLE, dir), { throwIfNoEntry: false })?.isDirectory(),
        );

        for (const dir of dirs)
          expect(dir, `${id} skillDirs`).toMatch(/^skills(\/[a-z0-9][a-z0-9-]*)?$/);
        expect(new Set(dirs).size, `${id} skillDirs repeats a directory`).toBe(dirs.length);
        expect(nested, `${id} skillDirs nests a directory in another`).toEqual([]);
        expect(notDirs, `${id} skillDirs are not real directories`).toEqual([]);
      });

      it('mounts exactly its skillDirs through customSkillDirs', () => {
        const rows = presetOf(id).config.plugins.filter((row) => row.name === SKILL_PLUGIN);
        const dirs = rows[0]?.config?.customSkillDirs ?? [];

        expect(rows.length, `${id} skill-filesystem rows`).toBeLessThanOrEqual(1);
        expect(
          dirs.map((dir) => dir instanceof JsExpression),
          `${id} customSkillDirs items carry the !!js tag`,
        ).toEqual(dirs.map(() => true));
        expect(
          dirs.map((dir) => dir.source),
          `${id} customSkillDirs`,
        ).toEqual(agent.skillDirs.map(skillDirExpression));
      });

      it('records the digest of its preset row and skill files', () => {
        const computed = agentDigest(id, agent.skillDirs);

        expect(agent.digest, `${id} digest`).toBe(computed);
      });
    },
  );
});
