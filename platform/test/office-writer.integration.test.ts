import { expect, it } from 'vitest';
import {
  compactText,
  docxEvidence,
  newDocx,
  officeDocxEvidence,
  officeTurnEvidence,
  presetIs,
  promptTurns,
  selectedPreset,
} from './office-writer-oracle.ts';
import { EVENTS, NOTICE, PARSED, PROMPT, TURN } from './office-writer-samples.ts';

it('binds readable DOCX content to the requested notice without retaining document text', () => {
  const proof = officeDocxEvidence(PARSED, NOTICE);
  expect(proof).toEqual({
    path: NOTICE.path,
    bytes: 2048,
    sha256: PARSED.sha256,
    fields: { title: true, addressee: true, matter: true, issuer: true, date: true },
  });
  expect(JSON.stringify(proof)).not.toContain(NOTICE.matter);
});

it.each(['title', 'addressee', 'matter', 'issuer', 'date'] as const)(
  'rejects a notice missing its requested %s',
  (field) => {
    expect(() =>
      officeDocxEvidence(
        {
          ...PARSED,
          paragraphs: PARSED.paragraphs.filter((text) => text !== NOTICE[field]),
        },
        NOTICE,
      ),
    ).toThrow('office-docx-content');
  },
);

it.each([
  { status: 'missing' },
  { status: 'unreadable' },
  { path: '/data/work/other.docx' },
  { uid: 0 },
  { paragraphs: ['another task'] },
  { paragraphs: null },
  { sha256: '' },
])('rejects absent, invalid or unrelated document evidence %#', (change) => {
  expect(() => officeDocxEvidence({ ...PARSED, ...change }, NOTICE)).toThrow();
});

it.each([
  { change: { status: 'missing' }, code: 'office-docx-identity' },
  { change: { path: '/data/work/other.docx' }, code: 'office-docx-identity' },
  { change: { uid: 0 }, code: 'office-docx-identity' },
  { change: { uid: 0, bytes: 0 }, code: 'office-docx-identity' },
  { change: { bytes: 0 }, code: 'office-docx-size' },
  { change: { bytes: 1_048_577 }, code: 'office-docx-size' },
  { change: { sha256: '' }, code: 'office-docx-hash' },
  { change: { paragraphs: null }, code: 'office-docx-text' },
  { change: { paragraphs: [1] }, code: 'office-docx-text' },
])('names the first broken DOCX property: $code %#', ({ change, code }) => {
  expect(() => officeDocxEvidence({ ...PARSED, ...change }, NOTICE)).toThrow(code);
});

it('reads any parsed DOCX without binding it to a notice', () => {
  const reading = { ...PARSED, uid: 0, paragraphs: ['任意内容'] };

  expect(docxEvidence(reading)).toEqual(reading);
});

it.each([
  { change: { status: 'unreadable' }, code: 'office-docx-identity' },
  { change: { path: null }, code: 'office-docx-identity' },
  { change: { bytes: 0 }, code: 'office-docx-size' },
  { change: { sha256: 'A'.repeat(64) }, code: 'office-docx-hash' },
  { change: { paragraphs: 'text' }, code: 'office-docx-text' },
])('rejects a DOCX reading with a broken $code', ({ change, code }) => {
  expect(() => docxEvidence({ ...PARSED, ...change })).toThrow(code);
});

it('binds manual writer selection to its exact prompt, successful tool activity and terminal turn', () => {
  expect(officeTurnEvidence(TURN)).toEqual({
    selectedSeq: 1,
    promptSeq: 3,
    turn: 1,
    terminalSeq: 6,
  });
});

it('distinguishes the human task from native skill catalog and instruction messages', () => {
  const injected = ['skill-catalog', 'skill-invocation'].map((kind) => ({
    type: 'user/message',
    data: { source: { kind }, content: [{ type: 'text', text: PROMPT }] },
  }));
  const records = [...EVENTS.slice(0, 4), ...injected, ...EVENTS.slice(4)].map((event, seq) => ({
    event: { seq, ...event },
  }));
  expect(officeTurnEvidence({ ...TURN, records, cursor: records.length - 1 })).toEqual({
    selectedSeq: 1,
    promptSeq: 3,
    turn: 1,
    terminalSeq: 8,
  });
});

it.each([
  { preset: 'office-general' },
  { prompt: 'a different task' },
  { hasMore: true },
  { cursor: 99 },
  { records: TURN.records.slice(1) },
])('rejects mismatched or incomplete native writer history %#', (change) => {
  expect(() => officeTurnEvidence({ ...TURN, ...change })).toThrow();
});

const OTHER_PRESET = { type: 'agent-preset/selected', data: { agentPreset: 'office-general' } };
const history = (events: readonly object[], change: object = {}) => ({
  ...TURN,
  cursor: events.length - 1,
  records: events.map((event, seq) => ({ event: { seq, ...event } })),
  ...change,
});
const writerEvents = (...indices: number[]) => indices.map((index) => EVENTS[index] ?? {});

it.each([
  { events: EVENTS, change: { hasMore: true }, code: 'office-history-incomplete' },
  { events: EVENTS, change: { preset: 'office-general' }, code: 'office-preset-binding' },
  {
    events: writerEvents(0, 2, 3, 4, 5, 6),
    change: { preset: 'office-general' },
    code: 'office-preset-binding',
  },
  { events: writerEvents(0, 2, 3, 4, 5, 6), code: 'office-turn-count' },
  { events: writerEvents(0, 1, 1, 2, 3, 4, 5, 6), code: 'office-turn-count' },
  { events: writerEvents(0, 1, 3, 4, 5, 6), code: 'office-turn-count' },
  { events: writerEvents(0, 2, 1, 2, 3, 4, 5, 6), code: 'office-turn-count' },
  { events: writerEvents(0, 2, 1, 3, 4, 5, 6), code: 'office-preset-selection' },
  {
    events: [...writerEvents(0), OTHER_PRESET, ...EVENTS.slice(2)],
    code: 'office-preset-selection',
  },
])('names the first broken writer history property: $code %#', ({ events, change, code }) => {
  expect(() => officeTurnEvidence(history(events, change))).toThrow(code);
});

it('reads the preset a multi-turn Session selected before its first turn', () => {
  const second = [
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'turn/end', data: { turn: 2 } },
  ];
  const events = [...writerEvents(0), OTHER_PRESET, ...EVENTS.slice(2), ...second];

  expect(selectedPreset(history(events))).toBe('office-general');
});

it.each([
  { events: writerEvents(0, 1, 1, 2, 3), code: 'office-turn-count' },
  { events: writerEvents(0, 1, 3), code: 'office-turn-count' },
  { events: writerEvents(0, 2, 1, 3), code: 'office-preset-selection' },
  {
    events: [...writerEvents(0, 2, 1), { type: 'turn/start', data: { turn: 2 } }],
    code: 'office-preset-selection',
  },
  { events: EVENTS, change: { hasMore: true }, code: 'office-history-incomplete' },
  { events: EVENTS, change: { cursor: 99 }, code: 'office-history-incomplete' },
])('rejects a preset selection record: $code %#', ({ events, change, code }) => {
  expect(() => selectedPreset(history(events, change))).toThrow(code);
});

it('checks the named preset and prompt turns under the caller-supplied codes', () => {
  const preset = (events: readonly object[], name: string) => () => {
    presetIs(history(events), name, 'x-preset');
  };
  expect(preset(EVENTS, 'office-writer')).not.toThrow();
  expect(preset(EVENTS, 'office-general')).toThrow('x-preset');
  expect(preset(EVENTS.slice(2), 'office-writer')).toThrow('x-preset');
  const seqs = (events: readonly object[]) => events.map((event, seq) => ({ seq, ...event }));
  expect(promptTurns(history(EVENTS), [PROMPT], 'x-turn')).toEqual(seqs(EVENTS));
  expect(() => promptTurns(history(EVENTS), ['other'], 'x-turn')).toThrow('x-turn');
  expect(compactText('**１２** `会议`\n纪 要')).toBe('12会议纪要');
});

const said = (kind: string, text: string) => ({
  type: 'user/message',
  data: { source: { kind }, content: [{ type: 'text', text }] },
});
const injected = ['skill-catalog', 'skill-invocation'].map((kind) => said(kind, PROMPT));
const SKILLED = [...EVENTS.slice(0, 4), ...injected, ...EVENTS.slice(4)];
const SECOND = [
  { type: 'turn/start', data: { turn: 2 } },
  said('user', 'next'),
  { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
];

it.each([
  { events: SKILLED, prompts: [PROMPT] },
  { events: [...SKILLED, ...SECOND], prompts: [PROMPT, 'next'] },
])('matches prompts only to human messages, not injected Skill messages %#', (turns) => {
  expect(() => promptTurns(history(turns.events), turns.prompts, 'x-turn')).not.toThrow();
});

const file = (path: string, sha256 = PARSED.sha256) => ({ path, kind: 'file', size: 9, sha256 });
const set = (...entries: object[]) => ({ status: 'parsed', path: '/data/work', entries });
const NEW = { before: set(file('a.txt', 'b'.repeat(64))), docx: PARSED };
const ADDED = { ...NEW, after: set(file('a.txt', 'b'.repeat(64)), file('notice-test.docx')) };

it('finds exactly one new readable DOCX matching its file-set entry', () => {
  expect(newDocx(ADDED, 'x-workspace', 'x-docx')).toEqual({
    name: 'notice-test.docx',
    docx: docxEvidence(PARSED),
  });
});

it.each([
  ['workspace', { after: set(file('a.txt', 'b'.repeat(64))) }],
  ['workspace', { after: set(file('a.txt'), file('notice-test.docx')) }],
  ['workspace', { after: set(file('a.txt', 'b'.repeat(64)), file('b.docx'), file('c.docx')) }],
  ['workspace', { after: set(file('a.txt', 'b'.repeat(64)), file('notice-test.txt')) }],
  ['docx', { docx: { status: 'unreadable', path: PARSED.path, uid: 1001 } }],
  ['docx', { docx: { ...PARSED, uid: 0 } }],
  ['docx', { docx: { ...PARSED, sha256: 'c'.repeat(64) } }],
])('rejects a new DOCX under x-%s %#', (code, change) => {
  expect(() => newDocx({ ...ADDED, ...change }, 'x-workspace', 'x-docx')).toThrow(`x-${code}`);
});

it.each([
  { index: 1, data: { agentPreset: 'office-general' } },
  { index: 2, data: { turn: 2 } },
  {
    index: 3,
    data: { source: { kind: 'skill-invocation' }, content: [{ type: 'text', text: PROMPT }] },
  },
  {
    index: 5,
    data: {
      turn: 1,
      message: { role: 'tool', toolCallId: 'other', source: { kind: 'tool', callId: 'other' } },
    },
  },
  {
    index: 5,
    data: {
      turn: 1,
      message: {
        role: 'tool',
        toolCallId: 'call',
        isError: true,
        source: { kind: 'tool', callId: 'call' },
      },
    },
  },
  { index: 6, data: { turn: 1, reason: { kind: 'failed' } } },
  { index: 6, data: { turn: 2, reason: { kind: 'completed' } } },
])('rejects false selection, tool or completion provenance %#', ({ index, data }) => {
  const records = TURN.records.map((row, position) =>
    position === index ? { event: { ...row.event, data } } : row,
  );
  expect(() => officeTurnEvidence({ ...TURN, records })).toThrow();
});
