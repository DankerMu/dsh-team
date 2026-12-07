import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constructionReceipts, skillLoads } from './native-history.ts';
import { fileSetEvidence } from './office-artifacts.ts';
import { closedWriteScript } from './office-docx-fixture.ts';
import { compactText, newDocx, presetIs, promptTurns } from './office-writer-oracle.ts';

/** The minutes case record `会议记录.txt`: 18 lines, one trailing newline, UTF-8 without BOM. */
export const MINUTES_RECORD = `${[
  '行政部第四季度工作例会记录',
  '时间：2026年12月3日下午2点',
  '地点：三楼第二会议室',
  '主持人：周明',
  '记录人：陈静',
  '参会人员：周明、刘洋、孙丽、郑凯、何睿、陈静',
  '一、差旅报销',
  '刘洋：本季度差旅报销平均审批要9个工作日，主要卡在纸质单据流转。',
  '周明：改为线上审批。刘洋负责修订《差旅报销办法》，12月15日前交我审阅。',
  '二、合同扫描',
  '孙丽：2025年的合同还有一半没有扫描。',
  '周明：这项交给郑凯，12月31日前扫描完毕并编制《合同档案目录》。',
  '三、新员工培训',
  '孙丽：明年一季度有8名新员工入职，现有培训材料已经过时。',
  '周明：孙丽负责编写《新员工入职手册》，12月20日前出初稿。',
  '四、会议室使用',
  '何睿：会议室经常撞期，建议统一登记。',
  '周明：同意，何睿负责制作《会议室预约登记表》，12月10日前启用。',
].join('\n')}\n`;

// Each name sits once in a 《…》 on its owner's line; 合同档案目录 was raised by 孙丽, owned by 郑凯.
export const ACTION_ITEMS: readonly { item: string; owner: string }[] = [
  { item: '差旅报销办法', owner: '刘洋' },
  { item: '合同档案目录', owner: '郑凯' },
  { item: '入职手册', owner: '孙丽' },
  { item: '会议室预约登记表', owner: '何睿' },
];

const ROSTER = '参会人员：';
/** The attendees on the record's own 参会人员 line, not a second copy of them. */
export const ATTENDEES: readonly string[] =
  MINUTES_RECORD.split('\n')
    .find((line) => line.startsWith(ROSTER))
    ?.slice(ROSTER.length)
    .split('、') ?? [];

export const MINUTES_PROMPT =
  '请把工作目录中的 /data/work/会议记录.txt 整理成会议纪要，保存为 DOCX，待办写清责任人。';

// Creates the record exclusively; a missing directory raises, which the shell reports as failed.
const WRITE_RECORD = String.raw`
import sys
try:
    with open(sys.argv[1], "xb") as stream:
        stream.write(${JSON.stringify(MINUTES_RECORD)}.encode("utf-8"))
    print("written")
except FileExistsError:
    print("exists")
`;

export const minutesRecordWriteScript = (path: string) => closedWriteScript(WRITE_RECORD, path);

interface MinutesRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  prompt: string;
  before: unknown;
  after: unknown;
  /** The READ_DOCX reading of the one added file; `undefined` when not exactly one was added. */
  minutes: unknown;
}

const ANCHOR = '责任人';

// After the anchor, the earliest-placed attendee is the owner; a paragraph naming another item fails.
function owns(paragraph: string, { item, owner }: { item: string; owner: string }) {
  const t = compactText(paragraph);
  if (!t.includes(item) || !t.includes(ANCHOR)) return false;
  if (ACTION_ITEMS.some((other) => other.item !== item && t.includes(other.item))) return false;
  const tail = t.slice(t.indexOf(ANCHOR));
  const placed = ATTENDEES.filter((name) => tail.includes(name));
  placed.sort((a, b) => tail.indexOf(a) - tail.indexOf(b));
  return placed[0] === owner;
}

/**
 * One turn of the minutes preset: the template loaded, the seeded record untouched, exactly one new
 * DOCX built by `build_docx`, and every action item in a paragraph of its own naming its owner.
 */
export function minutesReview(input: MinutesRound) {
  presetIs(input, 'office-minutes', 'office-minutes-preset');
  const events = promptTurns(input, [input.prompt], 'office-minutes-turn');
  const skills = skillLoads(events);
  assert(skills.includes('minutes-template'), 'office-minutes-skill');
  const record = createHash('sha256').update(MINUTES_RECORD).digest('hex');
  const seeded = fileSetEvidence(input.before).entries.find(
    (entry) => entry.path === '会议记录.txt',
  );
  assert(seeded?.kind === 'file' && seeded.sha256 === record, 'office-minutes-record');
  const { name, docx } = newDocx(
    { before: input.before, after: input.after, docx: input.minutes },
    'office-minutes-workspace',
    'office-minutes-docx',
  );
  const receipts = constructionReceipts(events);
  assert(
    receipts.some(({ ok, path, sha256 }) => ok && path === docx.path && sha256 === docx.sha256),
    'office-minutes-construction',
  );
  const owners = Object.fromEntries(
    ACTION_ITEMS.map((action) => [action.item, docx.paragraphs.some((p) => owns(p, action))]),
  );
  assert(Object.values(owners).every(Boolean), 'office-minutes-owners');
  const attempts = receipts.map(({ ok, nativeFailed }) => ({ ok, nativeFailed }));
  return { owners, skills, record, docx: name, sha256: docx.sha256, attempts };
}
