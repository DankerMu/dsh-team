import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Real-model cases per Agent id, in run order. A delegated case belongs to the delegated-to
 * Agent; `phase` is the failure-diagnostic phase name. Later cases append to their Agent's entry.
 * @type {Readonly<Record<string, readonly { readonly case: string, readonly phase: string }[]>>}
 */
export const MODEL_AGENT_CASES = Object.freeze({
  'office-writer': Object.freeze([
    Object.freeze({ case: 'manual', phase: 'office-writer-docx' }),
    Object.freeze({ case: 'delegated', phase: 'office-general-delegation' }),
  ]),
  'office-proofreader': Object.freeze([
    Object.freeze({ case: 'manual', phase: 'office-proofreader-manual' }),
    Object.freeze({ case: 'delegated', phase: 'office-proofreader-delegated' }),
  ]),
  'office-minutes': Object.freeze([
    Object.freeze({ case: 'manual', phase: 'office-minutes-manual' }),
    Object.freeze({ case: 'delegated', phase: 'office-minutes-delegated' }),
  ]),
  'office-report': Object.freeze([
    Object.freeze({ case: 'manual', phase: 'office-report-manual' }),
    Object.freeze({ case: 'delegated', phase: 'office-report-delegated' }),
  ]),
  'office-event': Object.freeze([
    Object.freeze({ case: 'manual', phase: 'office-event-manual' }),
    Object.freeze({ case: 'delegated', phase: 'office-event-delegated' }),
  ]),
  'office-data': Object.freeze([
    Object.freeze({ case: 'manual', phase: 'office-data-manual' }),
    Object.freeze({ case: 'delegated', phase: 'office-data-delegated' }),
  ]),
  'office-slides': Object.freeze([
    Object.freeze({ case: 'manual', phase: 'office-slides-manual' }),
    Object.freeze({ case: 'delegated', phase: 'office-slides-delegated' }),
  ]),
  'office-files': Object.freeze([
    Object.freeze({ case: 'manual', phase: 'office-files-manual' }),
    Object.freeze({ case: 'delegated', phase: 'office-files-delegated' }),
  ]),
  'office-knowledge': Object.freeze([
    Object.freeze({ case: 'manual', phase: 'office-knowledge-manual' }),
    Object.freeze({ case: 'delegated', phase: 'office-knowledge-delegated' }),
  ]),
  // Last: its manual case is the lightest; the disabled routes follow it, since each changes the
  // Agent catalog for the rest of the run (two restarts) and leaves it disabled. The delegation
  // failure must be the very last case: it writes a home patch that breaks office-writer, restores
  // the catalog with a third restart and leaves both in force until the instance is removed.
  'office-general': Object.freeze([
    Object.freeze({ case: 'manual', phase: 'office-general-manual' }),
    ...['writer', 'files', 'proofreader', 'all'].map((name) =>
      Object.freeze({ case: `disabled-${name}`, phase: `office-general-disabled-${name}` }),
    ),
    Object.freeze({ case: 'delegation-failure', phase: 'office-general-delegation-failure' }),
  ]),
});

/** Agent id grammar; `scripts/check-pr-range.sh` keeps the lint:pr copy of this pattern. */
export const MODEL_AGENT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Selection rejections; each message is the only copy of its literal in the repository. */
export const MODEL_SELECTION_MESSAGES = Object.freeze({
  manifestUnreadable: 'office-agents manifest unreadable for real-model selection',
  unknownAgent: 'unknown Agent id for real-model verification',
  duplicateAgent: 'duplicate Agent id for real-model verification',
  noAgentCase: 'no real-model case registered for a selected Agent',
});

const MANIFEST = fileURLToPath(new URL('../plugins/office-agents/agents.json', import.meta.url));

/** @param {string} manifest @returns {Set<unknown>} */
function manifestIds(manifest) {
  let agents;
  try {
    agents = JSON.parse(readFileSync(manifest, 'utf8')).agents;
  } catch {
    throw new Error(MODEL_SELECTION_MESSAGES.manifestUnreadable);
  }
  if (!Array.isArray(agents) || !agents.every((agent) => typeof agent?.id === 'string'))
    throw new Error(MODEL_SELECTION_MESSAGES.manifestUnreadable);
  return new Set(agents.map((agent) => agent.id));
}

/**
 * Checks positional Agent ids against the manifest and the case registry; an empty list selects
 * every case without reading the manifest. Messages never echo a value.
 * @param {readonly string[]} ids
 * @param {string} [manifest]
 * @returns {readonly string[]}
 */
export function selectModelAgents(ids, manifest = MANIFEST) {
  if (ids.length === 0) return [];
  const known = manifestIds(manifest);
  if (!ids.every((id) => known.has(id))) throw new Error(MODEL_SELECTION_MESSAGES.unknownAgent);
  if (new Set(ids).size !== ids.length) throw new Error(MODEL_SELECTION_MESSAGES.duplicateAgent);
  if (!ids.every((id) => Object.hasOwn(MODEL_AGENT_CASES, id)))
    throw new Error(MODEL_SELECTION_MESSAGES.noAgentCase);
  return ids;
}

/**
 * The selection the entry passed in `DSH_TEAM_MODEL_AGENTS`; null runs every case.
 * @param {Readonly<Record<string, string | undefined>>} env
 * @returns {readonly string[] | null}
 */
export function modelAgentSelection(env) {
  const value = env.DSH_TEAM_MODEL_AGENTS;
  return value === undefined ? null : selectModelAgents(value.split(','));
}
