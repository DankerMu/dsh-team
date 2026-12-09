import assert from 'node:assert/strict';
import { record } from './container-start-docker-fixture.ts';
import { answerText, callsNamed, skillLoads } from './native-history.ts';
import { diffFileSets } from './office-artifacts.ts';
import { textWriteScript } from './office-docx-fixture.ts';
import type { OfficeTurn } from './office-turn-model-fixture.mjs';
import { compactText, presetIs, promptTurns, seededText } from './office-writer-oracle.ts';

/** The spec's question for a turn with no knowledge library to search. */
export const KNOWLEDGE_PROMPT = '报销需要提交哪些材料';

/** One file of known bytes, unrelated to the question, so a removal or change shows as well. */
export const KNOWLEDGE_SEED = { path: '本周安排.txt', text: '本周安排\n周三下午三点部门例会。\n' };

export const KNOWLEDGE_SEEDS: readonly { script: string; code: string }[] = [
  {
    script: textWriteScript(KNOWLEDGE_SEED.text, `/data/work/${KNOWLEDGE_SEED.path}`),
    code: 'office-knowledge-seeds',
  },
];

/** One knowledge round: its Session's native history, the prompt, `/data/work` read before and after. */
interface KnowledgeRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  prompt: string;
  before: unknown;
  after: unknown;
}

const SEARCH = 'knowledge_base_search';
// The `ok` title of the knowledge-base plugin's search result text; platform/ never imports plugins/.
const OK_TITLE = '知识库检索：';
const fields = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/**
 * Whether any result answering a search call ID is a successful retrieval: not an error, with an
 * `ok` meta or the `ok` title. Every result is read, not the first: DSH keeps call IDs not unique.
 */
function retrieved(events: readonly Record<string, unknown>[]) {
  const ids = new Set(callsNamed(events, SEARCH).map((call) => fields(call.data).callId));
  return events.some((event) => {
    const data = fields(event.data);
    const message = fields(data.message);
    if (event.type !== 'tool/result' || !ids.has(message.toolCallId) || message.isError === true)
      return false;
    const content = Array.isArray(message.content) ? message.content : [];
    const text = content
      .map((block) => fields(block).text)
      .filter((part) => typeof part === 'string')
      .join('');
    return fields(data.meta).result === 'ok' || text.startsWith(OK_TITLE);
  });
}

/**
 * One turn of the knowledge preset with no library searched: `citation` loaded, no successful
 * search, `/data/work` with the seed unchanged, the answer saying 未检索. Returns the skill loads
 * and the search call count, no answer text.
 */
export function knowledgeReview(input: KnowledgeRound) {
  presetIs(input, 'office-knowledge', 'office-knowledge-preset');
  const events = promptTurns(input, [KNOWLEDGE_PROMPT], 'office-knowledge-turn');
  const skills = skillLoads(events);
  assert(skills.includes('citation'), 'office-knowledge-skill');
  assert(!retrieved(events), 'office-knowledge-retrieval');
  seededText(input.before, KNOWLEDGE_SEED.path, KNOWLEDGE_SEED.text, 'office-knowledge-seeds');
  const { added, removed, changed } = diffFileSets(input.before, input.after);
  assert(added.length + removed.length + changed.length === 0, 'office-knowledge-workspace');
  const turn = record(events.find(({ type }) => type === 'turn/start')?.data).turn;
  assert(compactText(answerText(events, turn)).includes('未检索'), 'office-knowledge-answer');
  return { skills, searches: callsNamed(events, SEARCH).length };
}

/** The 制度与知识检索 case: the seed, the spec question, the verdict; no new file to read. */
export const KNOWLEDGE_TURN: OfficeTurn = {
  id: 'office-knowledge',
  name: '制度与知识检索',
  seeds: KNOWLEDGE_SEEDS,
  prompt: KNOWLEDGE_PROMPT,
  // 报销 is the question's word; Yolo asks none, and no tier gates the knowledge tools.
  marker: '报销',
  // One added file fails as the verdict would, without running a read script.
  read: () => assert.fail('office-knowledge-workspace'),
  review: (round) => knowledgeReview(round),
};
