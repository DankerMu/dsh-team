export const NOTICE = {
  path: '/data/work/notice-test.docx',
  title: '关于消防演练的通知',
  addressee: '研发部全体同事',
  matter: '演练编号：notice-test；周五下午在一楼大厅集合',
  issuer: '行政办公室',
  date: '2026年10月13日',
};
export const PARSED = {
  status: 'parsed',
  path: NOTICE.path,
  uid: 1001,
  bytes: 2048,
  sha256: 'a'.repeat(64),
  paragraphs: [NOTICE.title, NOTICE.addressee, NOTICE.matter, NOTICE.issuer, NOTICE.date],
};
export const PROMPT = '请生成指定通知 DOCX。';
export const EVENTS = [
  { type: 'session/create', data: {} },
  { type: 'agent-preset/selected', data: { agentPreset: 'office-writer' } },
  { type: 'turn/start', data: { turn: 1 } },
  {
    type: 'user/message',
    data: { source: { kind: 'user', rpcId: 'request' }, content: [{ type: 'text', text: PROMPT }] },
  },
  { type: 'tool/call', data: { turn: 1, callId: 'call', name: 'bash' } },
  {
    type: 'tool/result',
    data: {
      turn: 1,
      message: { role: 'tool', toolCallId: 'call', source: { kind: 'tool', callId: 'call' } },
    },
  },
  { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
];
export const TURN = {
  preset: 'office-writer',
  prompt: PROMPT,
  cursor: EVENTS.length - 1,
  hasMore: false,
  records: EVENTS.map((event, seq) => ({ event: { seq, ...event } })),
};
