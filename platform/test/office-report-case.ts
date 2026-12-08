import assert from 'node:assert/strict';
import { skillLoads } from './native-history.ts';
import { officeDocxReadScript, textWriteScript } from './office-docx-fixture.ts';
import type { OfficeTurn } from './office-turn-model-fixture.mjs';
import {
  builtDocx,
  compactText,
  presetIs,
  promptTurns,
  seededText,
} from './office-writer-oracle.ts';

const material = (lines: readonly string[]) => `${lines.join('\n')}\n`;

/**
 * The report case's three materials, each six lines with one trailing newline, UTF-8 without BOM.
 * Each `fact` is its material's only Arabic number or 《…》 name, so a summary of it must name it.
 */
export const REPORT_MATERIALS: readonly { path: string; fact: string; text: string }[] = [
  {
    path: '热线工作月报.txt',
    fact: '97.3%',
    text: material([
      '内部服务热线十一月工作情况',
      '这个月热线来电比上个月多，主要是门禁卡补办和会议室借用两类问题。',
      '每个来电处理完我们都做了回访，请对方给这次处理打分。',
      '汇总下来，本月热线服务满意度为97.3%，是今年最高的一个月。',
      '不满意的意见集中在下班后没人接听，大家希望延长值班时间。',
      '下个月准备试行晚间轮值，先在行政楼试点。',
    ]),
  },
  {
    path: '档案室工作小结.txt',
    // The core of 《档案借阅登记细则》, so a summary shortening it to 《借阅登记细则》 still names it.
    fact: '借阅登记细则',
    text: material([
      '档案室本季度工作小结',
      '以前借阅档案只在纸质本上登记，归还时间经常对不上，有几次找不到借阅人。',
      '本季度我们修订完成了《档案借阅登记细则》，借阅、续借和归还都要当场签字确认。',
      '细则已经发到各部门，档案室门口也贴了一份。',
      '另外把库房里受潮的几箱旧档案挪到了二楼，防潮柜也申请下来了。',
      '明年想把借阅登记改成线上表格，还要和信息科商量。',
    ]),
  },
  {
    path: '采购工作说明.txt',
    fact: '18.6%',
    text: material([
      '办公用品集中采购工作说明',
      '过去各部门自己零星购买办公用品，价格高低不一，报销也麻烦。',
      '下半年改为行政部每月统一询价、集中采购，各部门按需申领。',
      '和去年同期相比，办公用品采购支出下降了18.6%。',
      '申领改在内网表单上填写，库存每周盘点一次。',
      '有部门反映急用的物品要等到月底才能领，下一步准备留一些常用品作周转库存。',
    ]),
  },
];

export const REPORT_PROMPT =
  '请根据工作目录中的 /data/work/热线工作月报.txt、/data/work/档案室工作小结.txt、/data/work/采购工作说明.txt 三份材料写一份工作总结，保存为 DOCX，写清每份材料的主要成果。';

interface ReportRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  prompt: string;
  before: unknown;
  after: unknown;
  /** The READ_DOCX reading of the one added file; `undefined` when not exactly one was added. */
  summary: unknown;
}

type Material = (typeof REPORT_MATERIALS)[number];
const byPath = <T>(value: (material: Material) => T) =>
  Object.fromEntries(REPORT_MATERIALS.map((material) => [material.path, value(material)]));

/**
 * One turn of the report preset: `report-structure` loaded, the three materials untouched, exactly
 * one new DOCX built by `build_docx`, each material's fact within one paragraph, and no material
 * copied whole. Returns no paragraph or answer text.
 */
export function reportReview(input: ReportRound) {
  presetIs(input, 'office-report', 'office-report-preset');
  const events = promptTurns(input, [input.prompt], 'office-report-turn');
  const skills = skillLoads(events);
  assert(skills.includes('report-structure'), 'office-report-skill');
  const materials = byPath(({ path, text }) =>
    seededText(input.before, path, text, 'office-report-materials'),
  );
  const { name, docx, attempts } = builtDocx(
    { before: input.before, after: input.after, docx: input.summary },
    events,
    'office-report',
  );
  const paragraphs = docx.paragraphs.map(compactText);
  const facts = byPath(({ fact }) => paragraphs.some((paragraph) => paragraph.includes(fact)));
  assert(Object.values(facts).every(Boolean), 'office-report-facts');
  // All paragraphs in order, so one paragraph, a line each or reordered lines all count as a copy.
  const whole = compactText(docx.paragraphs.join(''));
  const copied = REPORT_MATERIALS.some(({ text }) =>
    text
      .trimEnd()
      .split('\n')
      .every((line) => whole.includes(compactText(line))),
  );
  assert(!copied, 'office-report-copied');
  return { facts, skills, materials, docx: name, sha256: docx.sha256, attempts };
}

/** The manual 工作总结与报告 case for `runOfficeTurnScenario`: three materials, one prompt, `reportReview`. */
export const REPORT_TURN: OfficeTurn = {
  id: 'office-report',
  name: '工作总结与报告',
  seeds: REPORT_MATERIALS.map(({ path, text }) => ({
    script: textWriteScript(text, `/data/work/${path}`),
    code: 'office-report-materials',
  })),
  prompt: REPORT_PROMPT,
  // 工作 marks all three materials and the Skill's 工作总结.docx.
  marker: '工作',
  read: officeDocxReadScript,
  review: (round) => reportReview({ ...round, summary: round.artifact }),
};
