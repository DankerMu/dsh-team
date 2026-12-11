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
 * Every result answering a search call ID that is not an error, with its meta and text. Every
 * result is read, not the first: DSH keeps call IDs not unique.
 */
function searchResults(events: readonly Record<string, unknown>[]) {
  const ids = new Set(callsNamed(events, SEARCH).map((call) => fields(call.data).callId));
  return events.flatMap((event) => {
    const data = fields(event.data);
    const message = fields(data.message);
    if (event.type !== 'tool/result' || !ids.has(message.toolCallId) || message.isError === true)
      return [];
    const content = Array.isArray(message.content) ? message.content : [];
    const text = content
      .map((block) => fields(block).text)
      .filter((part) => typeof part === 'string')
      .join('');
    return [{ meta: fields(data.meta), text }];
  });
}

/** Whether any search succeeded: an `ok` meta or the `ok` title. */
const retrieved = (events: readonly Record<string, unknown>[]) =>
  searchResults(events).some(({ meta, text }) => meta.result === 'ok' || text.startsWith(OK_TITLE));

/** The preset, the one completed turn of `prompt` and the `citation` load. */
function knowledgeTurn(input: KnowledgeRound, prompt: string) {
  presetIs(input, 'office-knowledge', 'office-knowledge-preset');
  const events = promptTurns(input, [prompt], 'office-knowledge-turn');
  const skills = skillLoads(events);
  assert(skills.includes('citation'), 'office-knowledge-skill');
  return { events, skills };
}

/** The answer of the one turn in `events`. */
const turnAnswer = (events: readonly Record<string, unknown>[]) =>
  answerText(events, record(events.find(({ type }) => type === 'turn/start')?.data).turn);

/** The seed was there before the turn and `/data/work` is the same file set after it. */
function workspaceKept(input: KnowledgeRound) {
  seededText(input.before, KNOWLEDGE_SEED.path, KNOWLEDGE_SEED.text, 'office-knowledge-seeds');
  const { added, removed, changed } = diffFileSets(input.before, input.after);
  assert(added.length + removed.length + changed.length === 0, 'office-knowledge-workspace');
}

/**
 * One turn of the knowledge preset asked `input.prompt` with no library searched: `citation` loaded, no successful
 * search, `/data/work` with the seed unchanged, the answer saying 未检索. Returns the skill loads
 * and the search call count, no answer text.
 */
export function knowledgeReview(input: KnowledgeRound) {
  const { events, skills } = knowledgeTurn(input, input.prompt);
  assert(!retrieved(events), 'office-knowledge-retrieval');
  workspaceKept(input);
  assert(compactText(turnAnswer(events)).includes('未检索'), 'office-knowledge-answer');
  return { skills, searches: callsNamed(events, SEARCH).length };
}

// The paired quotes and brackets a cited name may sit in; NFKC leaves all of these as they are.
const QUOTES: readonly (readonly [string, string])[] = [
  ['「', '」'],
  ['『', '』'],
  ['《', '》'],
  ['“', '”'],
  ['‘', '’'],
  ['"', '"'],
  ["'", "'"],
];
const unquoted = (name: string) =>
  QUOTES.some(([open, close]) => name.length > 1 && name.startsWith(open) && name.endsWith(close))
    ? name.slice(1, -1).trim()
    : name;
// The Skill's format note `（来源：文件名，知识库：知识库名）`, copied, names no file.
const PLACEHOLDER = '文件名';

/**
 * The names after each `来源:` in an answer, after NFKC without `*` or `` ` ``: up to `,` `;` `。`
 * `(` `)`, a newline or `知识库`, split at `、`, unquoted; empty names and the placeholder skipped.
 */
const citedNames = (answer: string) =>
  [
    ...answer
      .normalize('NFKC')
      .replace(/[*`]/gu, '')
      .matchAll(/来源\s*:([^,;。()\n]*)/gu),
  ]
    .flatMap(([, span = '']) => (span.split('知识库')[0] ?? '').split('、'))
    .map((name) => unquoted(name.trim()))
    .filter((name) => name !== '' && name !== PLACEHOLDER);

/**
 * One turn of the knowledge preset searching `dataset`: `citation` loaded, at most five searches,
 * an `ok` search with chunks all from `dataset`, every name cited after 来源 among the retrieved
 * file names, `/data/work` with the seed unchanged. Returns names only, no answer or chunk text.
 */
export function knowledgeSourceReview(input: KnowledgeRound & { dataset: string }) {
  const { events, skills } = knowledgeTurn(input, input.prompt);
  const searches = callsNamed(events, SEARCH).length;
  assert(searches <= 5, 'office-knowledge-budget');
  const chunks = searchResults(events).flatMap(({ meta }) =>
    meta.result === 'ok' && Array.isArray(meta.chunks) ? meta.chunks.map(fields) : [],
  );
  assert(chunks.length > 0, 'office-knowledge-retrieval');
  assert(
    chunks.every((chunk) => chunk.datasetName === input.dataset),
    'office-knowledge-scope',
  );
  const names = chunks.map(({ documentName }) => documentName);
  const sources = [...new Set(names.filter((name) => typeof name === 'string'))];
  const cited = [...new Set(citedNames(turnAnswer(events)))];
  assert(
    cited.length > 0 && cited.every((name) => sources.includes(name)),
    'office-knowledge-citation',
  );
  workspaceKept(input);
  return { skills, searches, sources, cited };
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
