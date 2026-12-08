import { rosterOf } from './office-writer-oracle.ts';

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
