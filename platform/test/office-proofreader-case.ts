import assert from 'node:assert/strict';
import { record } from './container-start-docker-fixture.ts';
import { answerText, skillLoads } from './native-history.ts';
import { diffFileSets, fileSetEvidence } from './office-artifacts.ts';
import { closedWriteScript } from './office-docx-fixture.ts';
import { compactText, newDocx, presetIs, promptTurns } from './office-writer-oracle.ts';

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

export const proofDocxWriteScript = (path: string) => closedWriteScript(WRITE_PROOF, path);

interface ProofRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  prompt: string;
  before: unknown;
  after: unknown;
}

export function original(before: unknown, code: string) {
  const entry = fileSetEvidence(before).entries.find((found) => found.path === ORIGINAL);
  assert(entry?.kind === 'file' && entry.sha256 !== undefined, code);
  return entry.sha256;
}

/** First round: every planted error named, proofreading loaded, `/data/work` byte for byte unchanged. */
export function proofreadReview(input: ProofRound) {
  presetIs(input, 'office-proofreader', 'office-proofreader-preset');
  const events = promptTurns(input, [input.prompt], 'office-proofreader-turn');
  const turn = record(events.find((event) => event.type === 'turn/start')?.data).turn;
  const answer = compactText(answerText(events, turn));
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
  presetIs(input, 'office-proofreader', 'office-proofreader-turn');
  promptTurns(input, [input.prompt, input.copyPrompt], 'office-proofreader-turn');
  const sha256 = original(input.before, 'office-proofreader-workspace');
  const { name, docx: copy } = newDocx(
    { before: input.before, after: input.after, docx: input.copy },
    'office-proofreader-workspace',
    'office-proofreader-copy',
  );
  assert(copy.sha256 !== sha256, 'office-proofreader-copy');
  let kept = 0;
  for (const text of copy.paragraphs.filter((paragraph) => paragraph.trim() !== ''))
    if (text === PROOF_PARAGRAPHS[kept]) kept += 1;
  assert(kept === PROOF_PARAGRAPHS.length, 'office-proofreader-copy');
  return { copy: name, sha256: copy.sha256, original: sha256 };
}
