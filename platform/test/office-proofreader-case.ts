import assert from 'node:assert/strict';
import { record } from './container-start-docker-fixture.ts';
import { answerText, skillLoads } from './native-history.ts';
import { diffFileSets, fileSetEvidence } from './office-artifacts.ts';
import { docxEvidence, historyEvents, selectedPreset } from './office-writer-oracle.ts';

/** The proofreading case document, one string per paragraph. */
export const PROOF_PARAGRAPHS: readonly string[] = [
  '关于开展年度安全检查的通知',
  '各部门：',
  '为落实安全生产责任，公司定于近期开展年度安全检查。请各部门按排专人负责本部门自查，自查报告于2027年4月31日前报送行政办公室。',
  '检查中发现的问题要既时整改，整改情况纳入部门年度考核。',
  '检查结果将在公司内部通报。请各部门认真布署，再接再励，确保全年安全生产无事故。',
  '行政办公室',
  '2026年12月1日',
];
// Neither correct wording nor a fair correction contains one of these; naming the error writes it.
export const PLANTED: readonly string[] = ['按排', '4月31日', '既时', '布署', '再接再励'];
export const REVIEW_PROMPT = '请校对工作目录中的 /data/work/待校对.docx。';
export const COPY_PROMPT = '另存一份带批注的副本。';
const ORIGINAL = '待校对.docx';

// python-docx builds the whole document in memory, so a failed save leaves no file behind.
const WRITE_PROOF = String.raw`
import io, sys
from docx import Document
document, data = Document(), io.BytesIO()
for text in ${JSON.stringify(PROOF_PARAGRAPHS)}:
    document.add_paragraph(text)
document.save(data)
try:
    with open(sys.argv[1], "xb") as stream:
        stream.write(data.getvalue())
    print("written")
except FileExistsError:
    print("exists")
`;

// Always exits 0 with a closed status: a non-zero `docker exec` leaves a custody submission unsettled.
export function proofDocxWriteScript(path: string): string {
  return `import {spawnSync} from 'node:child_process';
const result=spawnSync('/usr/bin/python3',['-I','-c',${JSON.stringify(WRITE_PROOF)},${JSON.stringify(path)}],{encoding:'utf8',timeout:10000});
const status=result.status===0?result.stdout.trim():'';
process.stdout.write(JSON.stringify({status:['written','exists'].includes(status)?status:'failed'}));`;
}

interface ProofRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  prompt: string;
  before: unknown;
  after: unknown;
}

function chosen(input: ProofRound, code: string) {
  let preset: unknown;
  try {
    preset = selectedPreset(input);
  } catch {
    assert.fail(code);
  }
  assert(preset === 'office-proofreader', code);
}

/** The complete history of exactly these prompts' turns, each completed. */
function turns(input: ProofRound, prompts: readonly string[]) {
  const events = historyEvents(input);
  const of = (type: string) => events.filter((event) => event.type === type);
  const said = of('user/message')
    .filter((event) => record(record(event.data).source).kind === 'user')
    .map((event, index) => {
      const content = record(event.data).content;
      return Array.isArray(content) && content.some((part) => record(part).text === prompts[index]);
    });
  const ends = of('turn/end').map((end) => record(record(end.data).reason).kind);
  assert(
    [of('turn/start'), ends, said].every((found) => found.length === prompts.length) &&
      ends.every((kind) => kind === 'completed') &&
      said.every(Boolean),
    'office-proofreader-turn',
  );
  return events;
}

function original(before: unknown, code: string) {
  const entry = fileSetEvidence(before).entries.find((found) => found.path === ORIGINAL);
  assert(entry?.kind === 'file' && entry.sha256 !== undefined, code);
  return entry.sha256;
}

/** First round: every planted error named, proofreading loaded, `/data/work` byte for byte unchanged. */
export function proofreadReview(input: ProofRound) {
  chosen(input, 'office-proofreader-preset');
  const events = turns(input, [input.prompt]);
  const turn = record(events.find((event) => event.type === 'turn/start')?.data).turn;
  const answer = answerText(events, turn)
    .normalize('NFKC')
    .replace(/[\s*`]/gu, '');
  const findings = Object.fromEntries(
    PLANTED.map((planted) => [planted, answer.includes(planted)]),
  );
  assert(Object.values(findings).every(Boolean), 'office-proofreader-findings');
  const skills = skillLoads(events);
  assert(skills.includes('proofreading'), 'office-proofreader-skill');
  const sha256 = original(input.before, 'office-proofreader-original');
  const { added, removed, changed } = diffFileSets(input.before, input.after);
  assert(added.length + removed.length + changed.length === 0, 'office-proofreader-workspace');
  return { findings, skills, original: sha256 };
}

/** Second round: exactly one new readable DOCX, unlike the original, keeping its paragraphs in order. */
export function proofreadCopy(input: ProofRound & { copyPrompt: string; copy: unknown }) {
  chosen(input, 'office-proofreader-turn');
  turns(input, [input.prompt, input.copyPrompt]);
  const sha256 = original(input.before, 'office-proofreader-workspace');
  const { added, removed, changed } = diffFileSets(input.before, input.after);
  const entry = fileSetEvidence(input.after).entries.find((found) => found.path === added[0]);
  assert(
    removed.length === 0 &&
      changed.length === 0 &&
      added.length === 1 &&
      entry?.kind === 'file' &&
      entry.path.endsWith('.docx'),
    'office-proofreader-workspace',
  );
  assert(record(input.copy).status === 'parsed', 'office-proofreader-copy');
  const copy = docxEvidence(input.copy);
  assert(copy.path === `/data/work/${entry.path}` && copy.uid === 1001, 'office-proofreader-copy');
  assert(copy.sha256 === entry.sha256 && copy.sha256 !== sha256, 'office-proofreader-copy');
  let kept = 0;
  for (const text of copy.paragraphs.filter((paragraph) => paragraph.trim() !== ''))
    if (text === PROOF_PARAGRAPHS[kept]) kept += 1;
  assert(kept === PROOF_PARAGRAPHS.length, 'office-proofreader-copy');
  return { copy: entry.path, sha256: copy.sha256, original: sha256 };
}
