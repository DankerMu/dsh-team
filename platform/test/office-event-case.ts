import assert from 'node:assert/strict';
import { skillLoads } from './native-history.ts';
import { officeDocxReadScript, textWriteScript } from './office-docx-fixture.ts';
import type { OfficeTurn } from './office-turn-model-fixture.mjs';
import {
  builtDocx,
  compactText,
  ownedDuties,
  presetIs,
  promptTurns,
  rosterOf,
  seededText,
} from './office-writer-oracle.ts';

/**
 * The event case brief `会务筹备说明.txt`: 16 lines, one trailing newline, UTF-8 without BOM. Its
 * 《…》 names are exactly the agenda items before 二、筹备分工 and the duties after it, in order.
 */
export const EVENT_BRIEF = {
  path: '会务筹备说明.txt',
  text: `${[
    '行政系统年度工作会议筹备说明',
    '时间：2027年1月15日全天',
    '地点：公司一楼报告厅',
    '筹备组组长：林涛',
    '筹备组成员：林涛、宋佳、韩冰、罗峰、唐敏、蒋超',
    '一、会议议程',
    '第一项，听取《年度行政工作报告》。',
    '第二项，学习《公文处理实施细则》。',
    '第三项，宣读《先进个人表彰决定》。',
    '第四项，观看专题片《安全生产警示录》。',
    '二、筹备分工',
    '林涛：罗峰负责绘制《会场座次图》，1月10日前交我确认。',
    '韩冰：去年签到排了长队，今年要想办法分流。',
    '林涛：同意，宋佳负责制作《分台签到表》，1月12日前交我确认。',
    '林涛：唐敏负责编排《接站用车安排》，1月13日前交我确认。',
    '林涛：蒋超负责编制《餐饮预订清单》，1月8日前交我确认。',
  ].join('\n')}\n`,
};

export const AGENDA_ITEMS: readonly string[] = [
  '年度行政工作报告',
  '公文处理实施细则',
  '先进个人表彰决定',
  '安全生产警示录',
];

// Each name sits once in a 《…》 on its owner's line; 分台签到表 was raised by 韩冰, owned by 宋佳.
// 林涛 leads the group and assigns every duty but owns none.
export const EVENT_DUTIES: readonly { item: string; owner: string }[] = [
  { item: '会场座次图', owner: '罗峰' },
  { item: '分台签到表', owner: '宋佳' },
  { item: '接站用车安排', owner: '唐敏' },
  { item: '餐饮预订清单', owner: '蒋超' },
];

/** The staff on the brief's own 筹备组成员 line, not a second copy of them. */
export const EVENT_STAFF: readonly string[] = rosterOf(EVENT_BRIEF.text, '筹备组成员：');

export const EVENT_PROMPT =
  '请根据工作目录中的 /data/work/会务筹备说明.txt 制定一份会务方案，保存为 DOCX，写明会议议程和筹备分工，每条分工写清负责人。';

interface EventRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  prompt: string;
  before: unknown;
  after: unknown;
  /** The READ_DOCX reading of the one added file; `undefined` when not exactly one was added. */
  plan: unknown;
}

/**
 * One turn of the event preset: `event-plan` loaded, the brief untouched, exactly one new DOCX built
 * by `build_docx`, each agenda item within one paragraph, then every duty in a paragraph of its own
 * naming its owner after 负责人. Returns no paragraph or answer text.
 */
export function eventReview(input: EventRound) {
  presetIs(input, 'office-event', 'office-event-preset');
  const events = promptTurns(input, [input.prompt], 'office-event-turn');
  const skills = skillLoads(events);
  assert(skills.includes('event-plan'), 'office-event-skill');
  const brief = seededText(input.before, EVENT_BRIEF.path, EVENT_BRIEF.text, 'office-event-brief');
  const { name, docx, attempts } = builtDocx(
    { before: input.before, after: input.after, docx: input.plan },
    events,
    'office-event',
  );
  const paragraphs = docx.paragraphs.map(compactText);
  const agenda = Object.fromEntries(
    AGENDA_ITEMS.map((item) => [item, paragraphs.some((paragraph) => paragraph.includes(item))]),
  );
  assert(Object.values(agenda).every(Boolean), 'office-event-agenda');
  const owners = ownedDuties(docx.paragraphs, EVENT_DUTIES, EVENT_STAFF, '负责人');
  assert(Object.values(owners).every(Boolean), 'office-event-owners');
  return { agenda, owners, skills, brief, docx: name, sha256: docx.sha256, attempts };
}

/** The manual 会务与活动方案 case for `runOfficeTurnScenario`: the brief, one prompt, `eventReview`. */
export const EVENT_TURN: OfficeTurn = {
  id: 'office-event',
  name: '会务与活动方案',
  seeds: [
    {
      script: textWriteScript(EVENT_BRIEF.text, '/data/work/会务筹备说明.txt'),
      code: 'office-event-brief',
    },
  ],
  prompt: EVENT_PROMPT,
  // 会务 marks both the brief and the Skill's 会务方案.docx.
  marker: '会务',
  read: officeDocxReadScript,
  review: (round) => eventReview({ ...round, plan: round.artifact }),
};
