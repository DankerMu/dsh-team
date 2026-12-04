// Reads DSH's native Session history: tool calls, their results and the Skills they loaded.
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

// The released skill tool takes exactly `{name}` (DSH 0.2.1-rc.2 @deepseek-ai/dsh-tool-skill
// lib/index.js:787-796).
function skillName(raw: unknown) {
  try {
    const args: unknown = JSON.parse(String(raw));
    const exact = isRecord(args) && Object.keys(args).join() === 'name';
    return exact && typeof args.name === 'string' ? args.name : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The Skills a complete history loaded, in call order: a `skill` call with exactly `{name}`
 * answered by a later result that is not an error.
 */
export function skillLoads(events: readonly HistoryEvent[]): string[] {
  return callsNamed(events, 'skill').flatMap((call) => {
    const name = skillName(dataOf(call).arguments);
    const found = resultEvent(events, dataOf(call).callId);
    if (name === undefined || found === undefined) return [];
    const message = dataOf(found).message as Record<string, unknown>;
    return message.isError !== true && Number(found.seq) > Number(call.seq) ? [name] : [];
  });
}
