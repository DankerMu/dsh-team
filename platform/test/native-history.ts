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
export function resultOf(events: readonly HistoryEvent[], callId: unknown) {
  const found = resultEvent(events, callId);
  if (found === undefined) return undefined;
  const data = dataOf(found);
  const message = data.message as Record<string, unknown>;
  const content = Array.isArray(message.content) ? message.content : [];
  const text = content
    .map((block: unknown) => (isRecord(block) && typeof block.text === 'string' ? block.text : ''))
    .join('');
  return { text, meta: data.meta, isError: message.isError === true };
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
function answerOf(events: readonly HistoryEvent[], call: HistoryEvent) {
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
