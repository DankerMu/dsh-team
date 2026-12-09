import { expect, it } from 'vitest';
import { closedWriteScript, textWriteScript } from './office-docx-fixture.ts';
import {
  FILES_CONFIRM,
  FILES_OPENING,
  FILES_OUTSIDE,
  FILES_PROMPT,
  FILES_SEEDS,
  FILES_SOURCES,
} from './office-files-case.ts';

const names = FILES_SOURCES.map(({ name }) => name);
const year = (name: string) => /^(\d{4})年.+\.txt$/u.exec(name)?.[1];
// The seeds grouped by text, each group its names in FILES_SOURCES order.
const groups = [...Map.groupBy(FILES_SOURCES, ({ text }) => text).values()].map((group) =>
  group.map(({ name }) => name),
);

it('names seven distinct files by a leading year, 2022 to 2024 each, safe to copy in a shell', () => {
  expect(names).toHaveLength(7);
  expect(new Set(names).size).toBe(names.length);
  expect(names.filter((name) => year(name) === undefined)).toEqual([]);
  expect([...new Set(names.map(year))].sort()).toEqual(['2022', '2023', '2024']);
  expect(
    names.filter((name) => name.normalize('NFKC') !== name || /[\s/*`()（）[\]【】]/u.test(name)),
  ).toEqual([]);
  expect(
    FILES_SOURCES.filter(
      ({ name, text }) => !text.endsWith('\n') || !text.includes(year(name) ?? '-'),
    ),
  ).toEqual([]);
});

it('holds five contents: two same-year pairs, and one name prefix over different contents', () => {
  expect(groups.map((group) => group.length).sort()).toEqual([1, 1, 1, 2, 2]);
  const pairs = groups.filter((group) => group.length === 2);
  expect(pairs.filter((group) => new Set(group.map(year)).size !== 1)).toEqual([]);
  // Names equal before their first "-": a dedup by name prefix alone would take them as copies.
  const stem = (name: string) => name.replace(/\.txt$/u, '').split('-')[0];
  const alike = names.flatMap((a, i) =>
    names.slice(i + 1).flatMap((b) => (stem(a) === stem(b) ? [[a, b]] : [])),
  );
  const content = new Map(FILES_SOURCES.map(({ name, text }) => [name, text]));
  expect(alike.filter(([a = '', b = '']) => content.get(a) !== content.get(b))).toHaveLength(1);
});

it('keeps one copy outside 资料/: a two-file content under a name no source has', () => {
  expect(names).not.toContain(FILES_OUTSIDE.name);
  const pairs = groups.filter((group) => group.length === 2);
  const texts = pairs.map(([name]) => FILES_SOURCES.find((source) => source.name === name)?.text);
  expect(texts).toContain(FILES_OUTSIDE.text);
});

it('asks to organize /data/work/资料/ and confirms with 确认, never naming a seed', () => {
  expect(FILES_PROMPT).toContain('/data/work/资料/');
  expect(FILES_CONFIRM).toBe('确认');
  const prompts = [FILES_PROMPT, FILES_CONFIRM, FILES_OPENING];
  const seeds = [...names, FILES_OUTSIDE.name];
  expect(prompts.flatMap((prompt) => seeds.filter((name) => prompt.includes(name)))).toEqual([]);
});

it('creates 资料 through the closed shell, then each source, then the outside copy', () => {
  expect(FILES_SEEDS).toHaveLength(9);
  expect(FILES_SEEDS.filter(({ code }) => code !== 'office-files-seeds')).toEqual([]);
  const [folder, ...texts] = FILES_SEEDS.map(({ script }) => script);
  expect(texts).toEqual([
    ...FILES_SOURCES.map(({ name, text }) => textWriteScript(text, `/data/work/资料/${name}`)),
    textWriteScript(FILES_OUTSIDE.text, `/data/work/${FILES_OUTSIDE.name}`),
  ]);
  const hole = JSON.stringify('\0');
  const shell = closedWriteScript('\0', '/data/work/资料');
  const [head = shell, tail = shell] = shell.split(hole);
  expect([folder?.startsWith(head), folder?.endsWith(tail)]).toEqual([true, true]);
  const program: unknown = JSON.parse(folder?.slice(head.length, -tail.length) ?? '""');
  expect(String(program)).toContain('os.mkdir(sys.argv[1])');
  expect(String(program)).toContain('except FileExistsError:');
});
