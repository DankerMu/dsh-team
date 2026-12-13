// Reads DSH's native Session history: tool calls, their results, the Skills they loaded and answers.
type HistoryEvent = Record<string, unknown>;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const dataOf = (event: HistoryEvent) => (isRecord(event.data) ? event.data : {});

/** The calls named `name` in a history, and the native result of one call ID. */
export const callsNamed = (events: readonly HistoryEvent[], name: string) =>
  events.filter((event) => event.type === 'tool/call' && dataOf(event).name === name);
export const resultEvent = (events: readonly HistoryEvent[], callId: unknown) =>
  events.find(
    (event) =>
      event.type === 'tool/result' &&
      isRecord(dataOf(event).message) &&
      (dataOf(event).message as Record<string, unknown>).toolCallId === callId,
  );
const textOf = (message: Record<string, unknown>) =>
  (Array.isArray(message.content) ? message.content : [])
    .map((block: unknown) => (isRecord(block) && typeof block.text === 'string' ? block.text : ''))
    .join('');
export function resultOf(events: readonly HistoryEvent[], callId: unknown) {
  const found = resultEvent(events, callId);
  if (found === undefined) return undefined;
  const data = dataOf(found);
  const message = data.message as Record<string, unknown>;
  return { text: textOf(message), meta: data.meta, isError: message.isError === true };
}

/** One turn's answer: the text blocks of its `assistant/message` events, in event order. */
export const answerText = (events: readonly HistoryEvent[], turn: unknown) =>
  events
    .filter((event) => event.type === 'assistant/message' && dataOf(event).turn === turn)
    .flatMap((event) => {
      const message = dataOf(event).message;
      const content = isRecord(message) && Array.isArray(message.content) ? message.content : [];
      return content.flatMap((block: unknown) =>
        isRecord(block) && block.type === 'text' && typeof block.text === 'string'
          ? [block.text]
          : [],
      );
    })
    .join('\n');

// The released skill tool takes exactly `{name}` (DSH 0.2.1-rc.2 @deepseek-ai/dsh-tool-skill
// lib/index.js:787-796); DSH records `arguments` as a string.
function skillName(raw: unknown) {
  if (typeof raw !== 'string') return undefined;
  try {
    const args: unknown = JSON.parse(raw);
    const exact = isRecord(args) && Object.keys(args).join() === 'name';
    return exact && typeof args.name === 'string' ? args.name : undefined;
  } catch {
    return undefined;
  }
}

// DSH does not keep call IDs unique within a Session (a provider without IDs gets `call-<n>`), so
// a result answers a call only in the call's own turn and step, by both IDs, after the call.
export function answerOf(events: readonly HistoryEvent[], call: HistoryEvent) {
  const { callId, turn, step } = dataOf(call);
  return events.find((event) => {
    const data = dataOf(event);
    const message = isRecord(data.message) ? data.message : {};
    return (
      event.type === 'tool/result' &&
      data.turn === turn &&
      data.step === step &&
      message.toolCallId === callId &&
      isRecord(message.source) &&
      message.source.callId === callId &&
      Number(event.seq) > Number(call.seq)
    );
  });
}

/**
 * The Skills a complete history loaded, in call order: a `skill` call with exactly `{name}`
 * answered in its own turn and step by a later result that is not an error.
 */
export function skillLoads(events: readonly HistoryEvent[]): string[] {
  return callsNamed(events, 'skill').flatMap((call) => {
    const name = skillName(dataOf(call).arguments);
    const found = answerOf(events, call);
    if (name === undefined || found === undefined) return [];
    return (dataOf(found).message as Record<string, unknown>).isError !== true ? [name] : [];
  });
}

const stringOf = (value: unknown) => (typeof value === 'string' ? value : undefined);

/**
 * Every `build_docx` call, in call order: `ok` when answered in its own turn and step by a result
 * that is not an error, with that result's receipt `path` and `sha256`; `nativeFailed` when an
 * error result names the native construction failure (`docx-construction.js` `apply`).
 */
export function constructionReceipts(events: readonly HistoryEvent[]) {
  return callsNamed(events, 'build_docx').map((call) => {
    const found = answerOf(events, call);
    const data = found === undefined ? {} : dataOf(found);
    const message = isRecord(data.message) ? data.message : {};
    const meta = isRecord(data.meta) ? data.meta : {};
    const failed = message.isError === true;
    return {
      ok: found !== undefined && !failed,
      path: stringOf(meta.path),
      sha256: stringOf(meta.sha256),
      nativeFailed:
        failed && textOf(message).includes('Native DOCX construction failed or was denied'),
    };
  });
}
