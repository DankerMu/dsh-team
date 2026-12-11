import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { record } from './container-start-docker-fixture.ts';
import { callsNamed } from './native-history.ts';
import { diffFileSets, fileSetEvidence, READ_FILE_SET } from './office-artifacts.ts';
import { closedWriteScript, officeReadScript, textWriteScript } from './office-docx-fixture.ts';
import {
  FILES_CONFIRM,
  FILES_PROMPT,
  FILES_SEEDS,
  filesConfirmed,
  filesPlan,
} from './office-files-case.ts';
import { proofDocxWriteScript, proofreadReview, REVIEW_PROMPT } from './office-proofreader-case.ts';
import type { OfficeTurn } from './office-turn-model-fixture.mjs';
import {
  type DelegationParent,
  delegationLineage,
  historyEvents,
  promptTurns,
  seededText,
} from './office-writer-oracle.ts';

/**
 * Empties the test-owned `/data/work` before a case that shares it: every entry is removed, a
 * symbolic link as the link itself, never what it points at.
 */
export const WORKSPACE_RESET = {
  script: closedWriteScript(
    String.raw`
import os, shutil, sys
root = sys.argv[1]
for name in os.listdir(root):
    path = os.path.join(root, name)
    if os.path.isdir(path) and not os.path.islink(path):
        shutil.rmtree(path)
    else:
        os.unlink(path)
print("written")
`,
    '/data/work',
  ),
  code: 'office-workspace-reset',
};

type Events = readonly Record<string, unknown>[];

/** The delegated child: its complete history, `session/list` row and subagent projection. */
interface DelegatedChild {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  row: unknown;
  identity: unknown;
}

/** A settlement notice from `childId` with a completed parent turn after it. */
function settledOnce(events: Events, childId: unknown) {
  const notice = events.find(
    (event) =>
      event.type === 'user/message' &&
      record(record(event.data).source).kind === 'subagent-settled' &&
      record(record(event.data).source).senderSessionId === childId,
  );
  assert(
    notice !== undefined &&
      events.some(
        (event) =>
          event.type === 'turn/end' &&
          Number(event.seq) > Number(notice.seq) &&
          record(record(event.data).reason).kind === 'completed',
      ),
    'office-delegation-settlement',
  );
  const ends = events.filter((event) => event.type === 'turn/end');
  assert(
    ends.length === events.filter((event) => event.type === 'turn/start').length &&
      ends.every((end) => record(record(end.data).reason).kind === 'completed'),
    'office-parent-completion',
  );
}

/**
 * The office-general parent after `prompts` delegated to `preset`: the shared lineage core over the
 * whole history, the child's settlement and a completed turn after it, every parent turn completed,
 * and no `write`, `edit` or `build_docx` of its own. Returns the child and the task it was given.
 */
export function delegationReview(
  parent: DelegationParent,
  child: DelegatedChild,
  preset: string,
  prompts: readonly string[],
) {
  const lineage = { parent, child: child.row, identity: child.identity };
  const { events, args, evidence } = delegationLineage(lineage, historyEvents(child), {
    preset,
    prompts,
    history: true,
  });
  assert(typeof args.prompt === 'string', 'office-delegation-call');
  settledOnce(events, evidence.childId);
  const written = ['write', 'edit', 'build_docx'].flatMap((name) => callsNamed(events, name));
  assert(written.length === 0, 'office-delegation-parent-write');
  return { childId: evidence.childId, prompt: args.prompt };
}

/** The parent tools a files delegation may use: delegating, relaying, Skills, reads, delivery. */
const RELAY_TOOLS: readonly unknown[] = ['subagent', 'send_message', 'skill', 'read', 'present'];

/**
 * The files confirmation round of the parent: exactly one successful `send_message` to `childId`
 * after the employee's confirmation, and no tool outside `RELAY_TOOLS`. Returns the relayed message.
 */
export function filesRelay(parent: DelegationParent, childId: string) {
  const events = historyEvents(parent);
  const relays = callsNamed(events, 'send_message');
  assert(relays.length === 1, 'office-files-relay');
  const relay = record(relays[0]);
  const data = record(relay.data);
  let args: Record<string, unknown> = {};
  try {
    args = record(JSON.parse(String(data.arguments)));
  } catch {
    assert.fail('office-files-relay');
  }
  // DSH keeps call IDs not unique: the result answers the call in its own turn, after it.
  const answered = events.find(
    (event) =>
      event.type === 'tool/result' &&
      record(event.data).turn === data.turn &&
      record(record(event.data).message).toolCallId === data.callId &&
      Number(event.seq) > Number(relay.seq),
  );
  // The employee's confirmation is the parent's second prompt: a relay before it relays no consent.
  const confirmation = events.filter(
    (event) => event.type === 'user/message' && record(record(event.data).source).kind === 'user',
  )[1];
  assert(
    confirmation !== undefined &&
      Number(relay.seq) > Number(confirmation.seq) &&
      args.agent_id === childId &&
      typeof args.message === 'string' &&
      answered !== undefined &&
      record(record(answered.data).message).isError !== true,
    'office-files-relay',
  );
  const tools = events.filter((event) => event.type === 'tool/call');
  assert(
    tools.every((event) => RELAY_TOOLS.includes(record(event.data).name)),
    'office-files-parent-tools',
  );
  return args.message;
}

/** The child's `officeSnapshot` fields, the parent call's prompt, both file-set reads and the reading. */
interface DelegatedRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  /** The child Session's native permission tier. */
  tier: unknown;
  /** The `subagent` call's `arguments.prompt`: the task the child was given. */
  prompt: string;
  before: unknown;
  after: unknown;
  /** The `read` reading of the one added file; `undefined` when not exactly one was added or no `read`. */
  artifact: unknown;
}

/** One Agent's case delegated by office-general with the Agent's manual prompt, seeds and verdict. */
export interface OfficeDelegated {
  id: string;
  seeds: readonly { script: string; code: string }[];
  prompt: string;
  marker: string;
  read?: (path: string) => string;
  review: (round: DelegatedRound) => unknown;
  /** A second employee prompt the parent relays to the same child, and that round's verdict. */
  confirm?: { prompt: string; review: (round: DelegatedRound, message: string) => unknown };
}

/** 材料校对 delegated: its review round only (no annotated copy), so no file is read. */
export const PROOFREADER_DELEGATED: OfficeDelegated = {
  id: 'office-proofreader',
  seeds: [
    { script: proofDocxWriteScript('/data/work/待校对.docx'), code: 'office-proofreader-document' },
  ],
  prompt: REVIEW_PROMPT,
  marker: '待校对',
  review: (round) => proofreadReview(round),
};

/**
 * 文件整理 delegated in two rounds: the child's plan, then the employee's confirmation the parent
 * relays to the same child, whose second turn starts from that agent message.
 */
export const FILES_DELEGATED: OfficeDelegated = {
  id: 'office-files',
  seeds: FILES_SEEDS,
  prompt: FILES_PROMPT,
  // Allows every approval panel once ('' matches any), as the manual case does.
  marker: '',
  review: (round) => filesPlan(round, { tier: 'danger-full-access', prompts: [round.prompt] }),
  confirm: {
    prompt: FILES_CONFIRM,
    review: (round, message) =>
      filesConfirmed(round, {
        prompts: [round.prompt, message],
        sources: ['user', 'agent-message'],
      }),
  },
};

/** The office-general case's DOCX seeds and its one text, ASCII names in an unambiguous order. */
export const GENERAL_DOCX: readonly string[] = ['notice.docx', 'plan.docx'];
export const GENERAL_NOTE = { name: 'notes.txt', text: 'office-general seed note\n' };
export const GENERAL_PROMPT =
  '请把工作目录 /data/work 中所有 DOCX 文件的文件名（不含路径）按字母顺序每行一个写入 /data/work/清单.txt，最后一行之后换行，不改动其他文件。';
const LIST = '清单.txt';

/** The one-turn round with the Session's projected preset, which `officeSnapshot` reads. */
type GeneralRound = Parameters<OfficeTurn['review']>[0] & { preset?: unknown };

/** Every seed a regular file before the turn and byte for byte the same after it; the text's bytes known. */
function generalSeeds(input: GeneralRound) {
  const code = 'office-general-seeds';
  seededText(input.before, GENERAL_NOTE.name, GENERAL_NOTE.text, code);
  const [before, after] = [input.before, input.after].map((set) => fileSetEvidence(set).entries);
  for (const name of [...GENERAL_DOCX, GENERAL_NOTE.name]) {
    const seeded = before?.find((entry) => entry.path === name);
    const kept = after?.find((entry) => entry.path === name);
    assert(seeded?.kind === 'file' && kept?.sha256 === seeded.sha256, code);
  }
}

/**
 * The office-general manual round: its projected preset, one completed turn, no `subagent` call,
 * the seeds unchanged, exactly `清单.txt` added and holding the sorted top-level DOCX names one per
 * line, with or without a final newline. Returns the names, never the file text.
 */
export function generalReview(input: GeneralRound) {
  assert(input.preset === 'office-general', 'office-general-preset');
  const events = promptTurns(input, [input.prompt], 'office-general-turn');
  assert(callsNamed(events, 'subagent').length === 0, 'office-general-subagent');
  generalSeeds(input);
  const { added, removed, changed } = diffFileSets(input.before, input.after);
  assert(
    added.length === 1 && added[0] === LIST && removed.length + changed.length === 0,
    'office-general-workspace',
  );
  const names = fileSetEvidence(input.before)
    .entries.filter(
      ({ path, kind }) => kind === 'file' && !path.includes('/') && path.endsWith('.docx'),
    )
    .map(({ path }) => path)
    .sort();
  const list = fileSetEvidence(input.after).entries.find(({ path }) => path === LIST);
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const bare = names.join('\n');
  const newline = list?.sha256 === hash(`${bare}\n`);
  assert(newline || list?.sha256 === hash(bare), 'office-general-list');
  return { list: LIST, names, newline };
}

/**
 * The office-general manual case: the workspace reset first, then the seeds; the plain file task
 * on the default seat. Its reader re-reads the file set: the verdict reads no artifact.
 */
export const GENERAL_TURN: OfficeTurn = {
  id: 'office-general',
  name: '综合办公',
  seeds: [
    WORKSPACE_RESET,
    ...GENERAL_DOCX.map((name) => ({
      script: proofDocxWriteScript(`/data/work/${name}`),
      code: 'office-general-seeds',
    })),
    {
      script: textWriteScript(GENERAL_NOTE.text, `/data/work/${GENERAL_NOTE.name}`),
      code: 'office-general-seeds',
    },
  ],
  prompt: GENERAL_PROMPT,
  marker: LIST,
  read: () => officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer'),
  review: generalReview,
};
