import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { record } from './container-start-docker-fixture.ts';
import { constructionReceipts } from './native-history.ts';
import { diffFileSets, fileSetEvidence } from './office-artifacts.ts';

interface OfficeNotice {
  path: string;
  title: string;
  addressee: string;
  matter: string;
  issuer: string;
  date: string;
}

/** A parsed DOCX reading (office-docx-fixture.ts READ_DOCX): identity, size, hash, paragraphs. */
export function docxEvidence(value: unknown) {
  const parsed = record(value);
  assert(
    parsed.status === 'parsed' &&
      typeof parsed.path === 'string' &&
      typeof parsed.uid === 'number' &&
      Number.isSafeInteger(parsed.uid),
    'office-docx-identity',
  );
  assert(
    typeof parsed.bytes === 'number' &&
      Number.isSafeInteger(parsed.bytes) &&
      parsed.bytes > 0 &&
      parsed.bytes <= 1_048_576,
    'office-docx-size',
  );
  assert(
    typeof parsed.sha256 === 'string' && /^[a-f0-9]{64}$/.test(parsed.sha256),
    'office-docx-hash',
  );
  assert(
    Array.isArray(parsed.paragraphs) &&
      parsed.paragraphs.every((text: unknown): text is string => typeof text === 'string'),
    'office-docx-text',
  );
  const { paragraphs } = parsed;
  return {
    status: 'parsed',
    path: parsed.path,
    uid: parsed.uid,
    bytes: parsed.bytes,
    sha256: parsed.sha256,
    paragraphs,
  };
}

/** The fire-drill notice task of `marker`: the fields the DOCX must hold and the employee's prompt. */
export function officeNoticeTask(marker: string) {
  const notice: OfficeNotice = {
    path: `/data/work/${marker}.docx`,
    title: '关于开展消防演练的通知',
    addressee: '研发部全体同事',
    matter: `演练编号：${marker}`,
    issuer: '行政办公室',
    date: '2026年10月13日',
  };
  const prompt = `请制作一份正式的消防演练通知，保存为当前工作目录中的 ${notice.path}，并交付文件。正文须包含标题“${notice.title}”、主送对象“${notice.addressee}”、事项“${notice.matter}”（2026年10月16日下午三点在一楼大厅集合）、落款“${notice.issuer}”和日期“${notice.date}”。保留上述指定文字，其他行文自行组织。需要可打开的 DOCX，不要仅在聊天中给正文。`;
  return { notice, prompt };
}

export function officeDocxEvidence(value: unknown, expected: OfficeNotice) {
  const parsed = record(value);
  assert(parsed.path === expected.path && parsed.uid === 1001, 'office-docx-identity');
  const { bytes, sha256, paragraphs } = docxEvidence(parsed);
  const text = paragraphs.join('\n').replace(/\s/gu, '');
  const fields = { title: false, addressee: false, matter: false, issuer: false, date: false };
  for (const field of ['title', 'addressee', 'matter', 'issuer', 'date'] as const) {
    const wanted = expected[field].replace(/\s/gu, '');
    fields[field] = wanted !== '' && text.includes(wanted);
  }
  assert(Object.values(fields).every(Boolean), 'office-docx-content');
  return { path: expected.path, bytes, sha256, fields };
}

// Mode-agnostic: DSH 0.2.1 in-process children are continuable; 0.2.0 delegated one-shot.
const CHILD_MODES: readonly unknown[] = ['one-shot', 'continuable'];

export function officeChildReady(identity: unknown, agentAvailable: unknown): boolean {
  if (identity == null && agentAvailable === true) return false;
  const descriptor = record(identity);
  assert(
    CHILD_MODES.includes(descriptor.mode) &&
      typeof descriptor.seq === 'number' &&
      Number.isSafeInteger(descriptor.seq) &&
      descriptor.seq >= 0,
    'office-child-descriptor',
  );
  return true;
}

interface OfficeHistory {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  preset: string;
  prompt: string;
}

interface OfficeDelegation {
  parent: OfficeHistory & { sessionId: string; cwd: string; catalog: unknown };
  child: unknown;
  identity: unknown;
  nonce: string;
  notice: OfficeNotice;
  contribution: unknown;
}

type HistoryRecords = Pick<OfficeHistory, 'records' | 'cursor' | 'hasMore'>;

/** The events of a complete native history read: every record, in order, none still pending. */
export function historyEvents(input: HistoryRecords) {
  const events = input.records.map((row) => record(record(row).event));
  assert(
    !input.hasMore &&
      events.length === input.cursor + 1 &&
      events.every((event, index) => event.seq === index),
    'office-history-incomplete',
  );
  return events;
}

/**
 * The preset of a Session's one `agent-preset/selected`, which precedes its first `turn/start`;
 * later turns are legal. Callers must expect `office-turn-count` where a child inherits its
 * parent's preset (no selection record) or a root switches presets before its first turn.
 */
export function selectedPreset(input: HistoryRecords) {
  const events = historyEvents(input);
  const selected = events.filter((event) => event.type === 'agent-preset/selected');
  const start = events.find((event) => event.type === 'turn/start');
  assert(selected.length === 1 && start !== undefined, 'office-turn-count');
  const selection = record(selected[0]);
  const preset = record(selection.data).agentPreset;
  assert(Number(selection.seq) < Number(start.seq), 'office-preset-selection');
  return preset;
}

/** The Session selected `preset` before its first turn; any other history fails as `code`. */
export function presetIs(input: HistoryRecords, preset: string, code: string) {
  let selected: unknown;
  try {
    selected = selectedPreset(input);
  } catch {
    assert.fail(code);
  }
  assert(selected === preset, code);
}

/**
 * The complete history of exactly these prompts' turns, each completed. Prompt `i` is a message of
 * source kind `sources[i]` (every one `user` by default); `user` messages always count, messages of
 * kinds outside `sources` do not.
 */
export function promptTurns(
  input: HistoryRecords,
  prompts: readonly string[],
  code: string,
  sources: readonly string[] = prompts.map(() => 'user'),
) {
  const events = historyEvents(input);
  const of = (type: string) => events.filter((event) => event.type === type);
  const said = of('user/message')
    .filter((event) =>
      ['user', ...sources].includes(String(record(record(event.data).source).kind)),
    )
    .map((event, index) => {
      const { content, source } = record(event.data);
      return (
        record(source).kind === sources[index] &&
        Array.isArray(content) &&
        content.some((part) => record(part).text === prompts[index])
      );
    });
  const ends = of('turn/end').map((end) => record(record(end.data).reason).kind);
  assert(
    [of('turn/start'), ends, said].every((found) => found.length === prompts.length) &&
      ends.every((kind) => kind === 'completed') &&
      said.every(Boolean),
    code,
  );
  return events;
}

/** Text compared without markup, spacing or width: NFKC, then no whitespace, `*` or `` ` ``. */
export const compactText = (text: string) => text.normalize('NFKC').replace(/[\s*`]/gu, '');

/** The names on `text`'s first line starting with `label`, split at `、`; none without that line. */
export const rosterOf = (text: string, label: string): readonly string[] =>
  text
    .split('\n')
    .find((line) => line.startsWith(label))
    ?.slice(label.length)
    .split('、') ?? [];

/**
 * Per duty `item`, whether one of `paragraphs` names it and `anchor`, names no other duty, and
 * places its owner first among `people` from the anchor on.
 */
export function ownedDuties(
  paragraphs: readonly string[],
  duties: readonly { item: string; owner: string }[],
  people: readonly string[],
  anchor: string,
) {
  // After the anchor, the earliest-placed attendee is the owner; a paragraph naming another item fails.
  function owns(paragraph: string, { item, owner }: { item: string; owner: string }) {
    const t = compactText(paragraph);
    if (!t.includes(item) || !t.includes(anchor)) return false;
    if (duties.some((other) => other.item !== item && t.includes(other.item))) return false;
    const tail = t.slice(t.indexOf(anchor));
    const placed = people.filter((name) => tail.includes(name));
    placed.sort((a, b) => tail.indexOf(a) - tail.indexOf(b));
    return placed[0] === owner;
  }
  return Object.fromEntries(
    duties.map((action) => [action.item, paragraphs.some((p) => owns(p, action))]),
  );
}

/** Exactly one new regular file ending in `suffix` and nothing else changed, else `code`; returns its entry. */
export function newFile(input: { before: unknown; after: unknown }, suffix: string, code: string) {
  const { added, removed, changed } = diffFileSets(input.before, input.after);
  const entry = fileSetEvidence(input.after).entries.find((found) => found.path === added[0]);
  assert(
    removed.length === 0 &&
      changed.length === 0 &&
      added.length === 1 &&
      entry?.kind === 'file' &&
      entry.path.endsWith(suffix),
    code,
  );
  return entry;
}

/**
 * Exactly one new regular `.docx` in `/data/work` and nothing else changed (`workspaceCode`), read
 * as uid1001 at that path with the file set's sha256 (`docxCode`).
 */
export function newDocx(
  input: { before: unknown; after: unknown; docx: unknown },
  workspaceCode: string,
  docxCode: string,
) {
  const entry = newFile(input, '.docx', workspaceCode);
  assert(record(input.docx).status === 'parsed', docxCode);
  const docx = docxEvidence(input.docx);
  assert(docx.path === `/data/work/${entry.path}` && docx.uid === 1001, docxCode);
  assert(docx.sha256 === entry.sha256, docxCode);
  return { name: entry.path, docx };
}

/** The seeded `path` read beforehand as a regular file holding exactly `text`; returns its sha256. */
export function seededText(before: unknown, path: string, text: string, code: string) {
  const sha256 = createHash('sha256').update(text).digest('hex');
  const seeded = fileSetEvidence(before).entries.find((entry) => entry.path === path);
  assert(seeded?.kind === 'file' && seeded.sha256 === sha256, code);
  return sha256;
}

/**
 * The one new DOCX, backed by a successful `build_docx` receipt of its path and sha256 among the
 * turn's `events`; `attempts` keeps the ok/nativeFailed class of every `build_docx` result.
 */
export function builtDocx(
  input: { before: unknown; after: unknown; docx: unknown },
  events: readonly Record<string, unknown>[],
  prefix: string,
) {
  const { name, docx } = newDocx(input, `${prefix}-workspace`, `${prefix}-docx`);
  const receipts = constructionReceipts(events);
  assert(
    receipts.some(({ ok, path, sha256 }) => ok && path === docx.path && sha256 === docx.sha256),
    `${prefix}-construction`,
  );
  const attempts = receipts.map(({ ok, nativeFailed }) => ({ ok, nativeFailed }));
  return { name, docx, attempts };
}

export interface DelegationParent extends HistoryRecords {
  sessionId: string;
  cwd: string;
  preset: unknown;
  catalog: unknown;
}

/** A parent and the child it delegated to: the child's `session/list` row and subagent projection. */
interface DelegationLineage {
  parent: DelegationParent;
  child: unknown;
  identity: unknown;
}

function childLineage(lineage: DelegationLineage, events: readonly Record<string, unknown>[]) {
  const { parent } = lineage;
  const child = record(lineage.child);
  const identity = record(lineage.identity);
  assert(
    parent.preset === 'office-general' &&
      child.origin === 'subagent' &&
      child.parentSessionId === parent.sessionId &&
      child.sessionId !== parent.sessionId &&
      parent.cwd === '/data/work' &&
      child.cwd === parent.cwd,
    'office-child-lineage',
  );
  assert(
    CHILD_MODES.includes(identity.mode) &&
      typeof identity.seq === 'number' &&
      Number.isSafeInteger(identity.seq),
    'office-child-descriptor',
  );
  const descriptor = record(events[identity.seq]);
  assert(
    descriptor.type === 'subagent/descriptor' &&
      record(descriptor.data).mode === identity.mode &&
      record(descriptor.data).provider === 'spawn',
    'office-child-descriptor',
  );
  assert(Array.isArray(parent.catalog) && parent.catalog.length === 1, 'office-child-catalog');
  const entry = record(parent.catalog[0]);
  assert(
    entry.id === child.sessionId &&
      entry.mode === identity.mode &&
      entry.label === identity.label &&
      record(descriptor.data).label === identity.label,
    'office-child-catalog',
  );
  return { child, identity };
}

/** The parent's `kind: 'user'` messages are exactly `prompts`, each from an RPC, after its first turn start. */
function parentPrompts(events: readonly Record<string, unknown>[], prompts: readonly string[]) {
  const starts = events.filter((event) => event.type === 'turn/start');
  const said = events.filter(
    (event) => event.type === 'user/message' && record(record(event.data).source).kind === 'user',
  );
  assert(said.length === prompts.length && starts.length > 0, 'office-parent-prompt');
  said.forEach((prompt, index) => {
    const source = record(record(prompt.data).source);
    const content = record(prompt.data).content;
    assert(
      typeof source.rpcId === 'string' &&
        source.rpcId.length > 0 &&
        Array.isArray(content) &&
        content.some(
          (part: unknown) => record(part).type === 'text' && record(part).text === prompts[index],
        ),
      'office-parent-prompt',
    );
  });
  const start = record(starts[0]);
  const prompt = record(said[0]);
  assert(Number(start.seq) < Number(prompt.seq), 'office-parent-prompt');
  return { turn: record(start.data).turn, prompt };
}

/**
 * The lineage core of every delegation verdict: an office-general parent whose `kind: 'user'`
 * messages are exactly `prompts`, one native `subagent` call (in the first turn, or in the whole
 * history when `history`) naming `preset` and answered by a successful result, and the one spawn
 * child it created in /data/work, listed once in the parent's catalog. Returns the call arguments.
 */
export function delegationLineage(
  lineage: DelegationLineage,
  childEvents: readonly Record<string, unknown>[],
  expected: { preset: string; prompts: readonly string[]; history: boolean },
) {
  const { child, identity } = childLineage(lineage, childEvents);
  const { parent } = lineage;
  const events = historyEvents(parent);
  const { turn, prompt } = parentPrompts(events, expected.prompts);
  const calls = events.filter(
    (event) =>
      event.type === 'tool/call' &&
      record(event.data).name === 'subagent' &&
      (expected.history || record(event.data).turn === turn),
  );
  assert(calls.length === 1, 'office-delegation-call');
  const call = record(calls[0]);
  const callData = record(call.data);
  const args = record(JSON.parse(String(callData.arguments)));
  assert(
    typeof callData.callId === 'string' &&
      Number(call.seq) > Number(prompt.seq) &&
      args.description === identity.label,
    'office-delegation-call',
  );
  assert(args.agent_preset === expected.preset, 'office-delegation-preset');
  const catalog = events.filter(
    (event) => event.type === 'subagent/catalog' && record(event.data).childId === child.sessionId,
  );
  assert(catalog.length === 1, 'office-delegation-membership');
  assert(Number(record(catalog[0]).seq) > Number(call.seq), 'office-delegation-membership');
  const terminal = delegationResult(events, call);
  assert(Number(record(catalog[0]).seq) < Number(terminal.seq), 'office-delegation-membership');
  return {
    events,
    args,
    evidence: {
      parentId: parent.sessionId,
      childId: child.sessionId,
      callId: callData.callId,
      callSeq: call.seq,
      catalogSeq: record(catalog[0]).seq,
      parentTerminalSeq: terminal.seq,
    },
  };
}

function delegationEvidence(
  input: OfficeHistory,
  delegation: OfficeDelegation,
  childEvents: Record<string, unknown>[],
) {
  const { parent } = delegation;
  const { args, evidence } = delegationLineage(delegation, childEvents, {
    preset: 'office-writer',
    prompts: [parent.prompt],
    history: false,
  });
  assert(args.prompt === input.prompt, 'office-delegation-call');
  return evidence;
}

function delegationResult(events: Record<string, unknown>[], call: Record<string, unknown>) {
  const data = record(call.data);
  const ends = events.filter(
    (event) => event.type === 'turn/end' && record(event.data).turn === data.turn,
  );
  assert(ends.length === 1, 'office-parent-completion');
  const end = record(ends[0]);
  assert(record(record(end.data).reason).kind === 'completed', 'office-parent-completion');
  assert(
    events.some((event) => {
      if (event.type !== 'tool/result' || record(event.data).turn !== data.turn) return false;
      const message = record(record(event.data).message);
      return (
        message.role === 'tool' &&
        message.isError !== true &&
        message.toolCallId === data.callId &&
        record(message.source).kind === 'tool' &&
        record(message.source).callId === data.callId &&
        Number(event.seq) > Number(call.seq) &&
        Number(event.seq) < Number(end.seq)
      );
    }),
    'office-delegation-result',
  );
  return end;
}

function constructionCheckpoint(
  delegation: OfficeDelegation,
  prompt: Record<string, unknown>,
  end: Record<string, unknown>,
  turn: unknown,
) {
  const proof = record(delegation.contribution);
  assert(
    proof.nonce === delegation.nonce &&
      proof.parentId === delegation.parent.sessionId &&
      proof.childId === record(delegation.child).sessionId &&
      proof.turn === turn &&
      Number.isSafeInteger(proof.step) &&
      Number(proof.step) >= 0 &&
      typeof proof.callId === 'string' &&
      proof.callId.length > 0 &&
      Number.isSafeInteger(proof.callSeq) &&
      Number.isSafeInteger(proof.resultSeq) &&
      Number(proof.callSeq) > Number(prompt.seq) &&
      Number(proof.resultSeq) > Number(proof.callSeq) &&
      Number(proof.resultSeq) < Number(end.seq),
  );
  return proof;
}

function constructionCall(
  call: Record<string, unknown>,
  proof: Record<string, unknown>,
  delegation: OfficeDelegation,
) {
  const data = record(call.data);
  assert(
    call.type === 'tool/call' &&
      data.name === 'build_docx' &&
      data.turn === proof.turn &&
      data.step === proof.step &&
      data.callId === proof.callId,
  );
  const args = record(JSON.parse(String(data.arguments)));
  assert(
    typeof args.path === 'string' &&
      resolve(delegation.parent.cwd, args.path) === delegation.notice.path,
  );
}

function constructionResult(result: Record<string, unknown>, proof: Record<string, unknown>) {
  const data = record(result.data);
  const message = record(data.message);
  const source = record(message.source);
  assert(
    result.type === 'tool/result' &&
      data.turn === proof.turn &&
      data.step === proof.step &&
      data.error === undefined &&
      message.role === 'tool' &&
      message.isError !== true &&
      message.toolCallId === proof.callId &&
      source.kind === 'tool' &&
      source.callId === proof.callId,
  );
  return data;
}

function constructionReceipt(value: unknown, notice: OfficeNotice) {
  const receipt = record(value);
  assert.deepEqual(Object.keys(receipt).sort(), ['bytes', 'path', 'sha256', 'uid']);
  assert(
    receipt.path === notice.path &&
      receipt.uid === 1001 &&
      Number.isSafeInteger(receipt.bytes) &&
      Number(receipt.bytes) > 0 &&
      Number(receipt.bytes) <= 1_048_576 &&
      typeof receipt.sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(receipt.sha256),
  );
  return receipt;
}

function childContribution(
  delegation: OfficeDelegation,
  events: Record<string, unknown>[],
  prompt: Record<string, unknown>,
  end: Record<string, unknown>,
  turn: unknown,
) {
  try {
    const proof = constructionCheckpoint(delegation, prompt, end, turn);
    constructionCall(record(events[Number(proof.callSeq)]), proof, delegation);
    const result = constructionResult(record(events[Number(proof.resultSeq)]), proof);
    const receipt = constructionReceipt(result.meta, delegation.notice);
    assert.deepEqual(proof.receipt, receipt);
    const artifact = officeDocxEvidence(proof.artifact, delegation.notice);
    assert(artifact.bytes === receipt.bytes && artifact.sha256 === receipt.sha256);
    return artifact;
  } catch {
    // The native copy counterexample must fail specifically for missing/invalid
    // construction, not accidentally pass by triggering an unrelated error.
    assert.fail('office-child-contribution');
  }
}

export function officeTurnEvidence(input: OfficeHistory & { delegation?: OfficeDelegation }) {
  const events = historyEvents(input);
  assert(input.preset === 'office-writer', 'office-preset-binding');
  const starts = events.filter((event) => event.type === 'turn/start');
  const prompts = events.filter(
    (event) => event.type === 'user/message' && record(record(event.data).source).kind === 'user',
  );
  const ends = events.filter((event) => event.type === 'turn/end');
  assert(starts.length === 1 && prompts.length === 1 && ends.length === 1, 'office-turn-count');
  assert(selectedPreset(input) === 'office-writer', 'office-preset-selection');
  const selection = record(events.find((event) => event.type === 'agent-preset/selected'));
  const start = record(starts[0]);
  const prompt = record(prompts[0]);
  const end = record(ends[0]);
  const turn = record(start.data).turn;
  const message = record(prompt.data);
  assert(typeof turn === 'number' && Number.isSafeInteger(turn), 'office-turn-identity');
  assert(
    record(message.source).kind === 'user' &&
      Array.isArray(message.content) &&
      message.content.some(
        (part: unknown) => record(part).type === 'text' && record(part).text === input.prompt,
      ) &&
      Number(start.seq) < Number(prompt.seq),
    'office-prompt',
  );
  const calls = events.filter(
    (event) =>
      event.type === 'tool/call' &&
      record(event.data).turn === turn &&
      Number(event.seq) > Number(prompt.seq),
  );
  const successfulTool =
    input.delegation !== undefined ||
    events.some((event) => {
      if (event.type !== 'tool/result' || record(event.data).turn !== turn) return false;
      const result = record(record(event.data).message);
      return (
        result.role === 'tool' &&
        result.isError !== true &&
        record(result.source).kind === 'tool' &&
        calls.some((call) => {
          const data = record(call.data);
          return (
            typeof data.callId === 'string' &&
            data.callId === result.toolCallId &&
            result.toolCallId === record(result.source).callId &&
            Number(call.seq) < Number(event.seq)
          );
        }) &&
        Number(event.seq) < Number(end.seq)
      );
    });
  assert(
    successfulTool &&
      record(end.data).turn === turn &&
      record(record(end.data).reason).kind === 'completed',
    'office-turn-completion',
  );
  return {
    selectedSeq: selection.seq,
    promptSeq: prompt.seq,
    turn,
    terminalSeq: end.seq,
    ...(input.delegation
      ? {
          delegation: {
            ...delegationEvidence(input, input.delegation, events),
            childDocx: childContribution(input.delegation, events, prompt, end, turn),
          },
        }
      : {}),
  };
}
