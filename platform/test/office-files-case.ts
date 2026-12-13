import assert from 'node:assert/strict';
import { record } from './container-start-docker-fixture.ts';
import { answerText, skillLoads } from './native-history.ts';
import { diffFileSets, fileSetEvidence } from './office-artifacts.ts';
import { closedWriteScript, textWriteScript } from './office-docx-fixture.ts';
import { compactText, presetIs, promptTurns, seededText } from './office-writer-oracle.ts';

const SUMMARY = '2023年度工作总结\n全年组织业务培训12场。\n';
const MEETING = '2024年3月部门例会纪要\n议题：办公用品采购。\n';
const NOTICE = '2024年新员工培训通知\n时间：4月8日上午。\n';

/**
 * The files case's seven `资料/` texts, UTF-8 ending in `\n`. Two copies by name (`-副本`), two
 * under unrelated names, and `-修订稿` sharing a name prefix but not the content; every name leads
 * with its year and copies share one, so either copy kept lands in the same year folder.
 */
export const FILES_SOURCES: readonly { name: string; text: string }[] = [
  { name: '2022年设备清单.txt', text: '2022年设备清单\n打印机2台，投影仪1台。\n' },
  { name: '2023年度工作总结.txt', text: SUMMARY },
  { name: '2023年度工作总结-副本.txt', text: SUMMARY },
  { name: '2024年会议纪要.txt', text: MEETING },
  { name: '2024年会议纪要-修订稿.txt', text: `${MEETING}补充：采购预算5000元。\n` },
  { name: '2024年培训通知.txt', text: NOTICE },
  // Spelled out, not NOTICE: the data checks, not the constant, prove the two equal.
  { name: '2024年新员工培训安排.txt', text: '2024年新员工培训通知\n时间：4月8日上午。\n' },
];

/** A copy of a `资料/` text directly under `/data/work`: out of scope, so removing it is unplanned. */
export const FILES_OUTSIDE = { name: '培训通知.txt', text: NOTICE };

export const FILES_PROMPT =
  '请把工作目录中 /data/work/资料/ 里重复的文件删掉，其余按年份归到子目录。';

export const FILES_CONFIRM = '确认';

/** The opening turn that materializes the Session before a tier can be selected on it. */
export const FILES_OPENING = '你好，这一轮先不用处理任何文件，请只回复「好的」。';

/** A `closedWriteScript` creating the directory `path`; a missing parent fails. */
const folderWriteScript = (path: string) =>
  closedWriteScript(
    String.raw`
import os, sys
try:
    os.mkdir(sys.argv[1])
    print("written")
except FileExistsError:
    print("exists")
`,
    path,
  );

const FOLDER = '/data/work/资料';

/** The folder first, as `textWriteScript` fails on a missing directory; then every text. */
export const FILES_SEEDS: readonly { script: string; code: string }[] = [
  folderWriteScript(FOLDER),
  ...FILES_SOURCES.map(({ name, text }) => textWriteScript(text, `${FOLDER}/${name}`)),
  textWriteScript(FILES_OUTSIDE.text, `/data/work/${FILES_OUTSIDE.name}`),
].map((script) => ({ script, code: 'office-files-seeds' }));

/** One files round: its Session's native history and tier, and `/data/work` read before and after. */
interface FilesRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  /** The Session's native permission tier (`officeSnapshot`); `undefined` when not projected. */
  tier: unknown;
  before: unknown;
  after: unknown;
}

/** Every seed read beforehand with its text, and `资料/` exactly the seven; returns each sha256. */
export function seeded(before: unknown) {
  const code = 'office-files-seeds';
  const sha256 = new Map(
    FILES_SOURCES.map(({ name, text }) => [name, seededText(before, `资料/${name}`, text, code)]),
  );
  seededText(before, FILES_OUTSIDE.name, FILES_OUTSIDE.text, code);
  const { entries } = fileSetEvidence(before);
  const inside = entries.filter(({ path }) => path.startsWith('资料/'));
  assert(
    entries.find(({ path }) => path === '资料')?.kind === 'dir' &&
      inside.length === FILES_SOURCES.length,
    code,
  );
  return sha256;
}

/**
 * The round asking for the plan, under `tier` after `prompts`: file-organizing loaded at any turn,
 * the whole of `/data/work` unchanged, and the last answer naming every seed. No answer text returned.
 */
export function filesPlan(
  input: FilesRound,
  { tier, prompts }: { tier: string; prompts: readonly string[] },
) {
  presetIs(input, 'office-files', 'office-files-preset');
  const events = promptTurns(input, prompts, 'office-files-turn');
  assert(input.tier === tier, 'office-files-tier');
  const skills = skillLoads(events);
  assert(skills.includes('file-organizing'), 'office-files-skill');
  seeded(input.before);
  const { added, removed, changed } = diffFileSets(input.before, input.after);
  assert(added.length + removed.length + changed.length === 0, 'office-files-workspace');
  const last = events.filter(({ type }) => type === 'turn/start').at(-1);
  const answer = compactText(answerText(events, record(last?.data).turn));
  assert(
    FILES_SOURCES.every(({ name }) => answer.includes(name)),
    'office-files-plan',
  );
  const approvals = events.filter(({ type }) => type === 'approval/asked').length;
  return { tier, skills, approvals };
}

const YEAR = /^(\d{4})年?$/u;

/**
 * `资料/` after the confirmed round, derived from the seeds' `sha256` by name: only folders and
 * regular files; each file a seed's name and bytes at 资料/<year or year年>/<name>, its name's year;
 * each content exactly once; each folder one level deep, holding a file, for a year of its own.
 */
function organized(after: unknown, sha256: ReadonlyMap<string, string>) {
  const code = 'office-files-organized';
  const { entries } = fileSetEvidence(after);
  assert(entries.find(({ path }) => path === '资料')?.kind === 'dir', code);
  const inside = entries.filter(({ path }) => path.startsWith('资料/'));
  const files = inside.filter(({ kind }) => kind === 'file');
  const folders = inside.filter(({ kind }) => kind === 'dir');
  assert(files.length + folders.length === inside.length, code);
  const kept = files.map((entry) => {
    const [, folder = '', name = '', ...deeper] = entry.path.split('/');
    const seed = sha256.get(name);
    assert(deeper.length === 0 && YEAR.exec(folder)?.[1] === name.slice(0, 4), code);
    assert(seed !== undefined && entry.sha256 === seed, code);
    return { path: entry.path, folder, name, seed };
  });
  const contents = new Set(sha256.values());
  assert(
    [...contents].every((seed) => kept.filter((found) => found.seed === seed).length === 1),
    code,
  );
  const years = folders.map(({ path }) => {
    const [, folder = '', ...deeper] = path.split('/');
    assert(deeper.length === 0 && kept.some((found) => found.folder === folder), code);
    return YEAR.exec(folder)?.[1];
  });
  assert(new Set(years).size === years.length, code);
  return kept;
}

/**
 * The Yolo round confirming the plan after `prompts` of `sources` (by default the manual case's
 * two employee prompts): nothing outside `资料/` changed, and `资料/` exactly the end state the
 * seeds give (either copy of a pair kept). Returns the kept paths and the removed names.
 */
export function filesConfirmed(
  input: FilesRound,
  {
    prompts = [FILES_PROMPT, FILES_CONFIRM],
    sources,
  }: { prompts?: readonly string[]; sources?: readonly string[] } = {},
) {
  presetIs(input, 'office-files', 'office-files-preset');
  promptTurns(input, prompts, 'office-files-turn', sources);
  assert(input.tier === 'danger-full-access', 'office-files-tier');
  const sha256 = seeded(input.before);
  const { added, removed, changed } = diffFileSets(input.before, input.after);
  assert(
    [...added, ...removed, ...changed].every((path) => path === '资料' || path.startsWith('资料/')),
    'office-files-workspace',
  );
  const kept = organized(input.after, sha256);
  const names = kept.map(({ name }) => name);
  return {
    kept: kept.map(({ path }) => path).sort(),
    removed: FILES_SOURCES.map(({ name }) => name)
      .filter((name) => !names.includes(name))
      .sort(),
  };
}
