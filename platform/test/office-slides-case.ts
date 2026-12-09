import assert from 'node:assert/strict';
import { skillLoads } from './native-history.ts';
import { pptxEvidence } from './office-artifacts.ts';
import { officePptxReadScript } from './office-docx-fixture.ts';
import type { OfficeTurn } from './office-turn-model-fixture.mjs';
import { compactText, newFile, presetIs, promptTurns } from './office-writer-oracle.ts';

/**
 * The deck's slide titles, in slide order: distinct, none inside another, unchanged by
 * `compactText`, and absent from the shipped presets.
 */
export const SLIDE_TITLES: readonly string[] = ['年度工作回顾', '存在的主要问题', '明年工作计划'];

export const SLIDES_PROMPT =
  '请生成一份三页的演示文稿 /data/work/年度总结.pptx，作为年度工作汇报的提纲：三页的标题依次为「年度工作回顾」「存在的主要问题」「明年工作计划」，每页正文列出这一部分要讲的两三个要点。';

interface SlidesRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  prompt: string;
  before: unknown;
  after: unknown;
  /** The READ_PPTX reading of the one added file; `undefined` when not exactly one was added. */
  deck: unknown;
}

const DECK = '年度总结.pptx';

function readDeck(value: unknown) {
  try {
    return pptxEvidence(value);
  } catch {
    return assert.fail('office-slides-pptx');
  }
}

/**
 * One turn of the slides preset: `office-pptx` loaded, exactly one new 年度总结.pptx and nothing
 * else changed, three slides whose title placeholders read SLIDE_TITLES in order after
 * `compactText`. Returns the skill loads, deck name and slide count, no title or answer text.
 */
export function slidesReview(input: SlidesRound) {
  presetIs(input, 'office-slides', 'office-slides-preset');
  const events = promptTurns(input, [input.prompt], 'office-slides-turn');
  const skills = skillLoads(events);
  assert(skills.includes('office-pptx'), 'office-slides-skill');
  const { path } = newFile(input, '.pptx', 'office-slides-workspace');
  assert(path === DECK, 'office-slides-workspace');
  const deck = readDeck(input.deck);
  assert(deck.path === `/data/work/${DECK}`, 'office-slides-pptx');
  assert(deck.slides.length === SLIDE_TITLES.length, 'office-slides-count');
  assert(
    deck.slides.every(
      ({ title }, index) => title !== null && compactText(title) === SLIDE_TITLES[index],
    ),
    'office-slides-titles',
  );
  return { skills, deck: path, slides: deck.slides.length };
}

/** The 演示文稿 case: no seed, one prompt naming the deck and its titles, the new PPTX read back. */
export const SLIDES_TURN: OfficeTurn = {
  id: 'office-slides',
  name: '演示文稿',
  seeds: [],
  prompt: SLIDES_PROMPT,
  // pptx marks 年度总结.pptx; Yolo asks none.
  marker: 'pptx',
  read: officePptxReadScript,
  review: (round) => slidesReview({ ...round, deck: round.artifact }),
};
