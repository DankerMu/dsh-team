import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { unusedPort } from './gateway-http-fixture.ts';

const wire = fileURLToPath(new URL('./deployment-model-wire.ts', import.meta.url));
const BASE = { key: 'owned-key', model: 'owned-model', reply: 'owned reply', marker: 'mark-42' };
const SCRIPT = { path: '/data/work/stack-note.txt', content: 'scripted content\n' };
const WRITE_TOOL = { type: 'function', function: { name: 'write', parameters: {} } };
const READ_TOOL = { type: 'function', function: { name: 'read', parameters: {} } };
const owned: { child: ChildProcess; directory: string }[] = [];

afterEach(async () => {
  for (const { child, directory } of owned.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await once(child, 'close');
    }
    await rm(directory, { recursive: true, force: true });
  }
});

async function launch(config: unknown, port?: number | string) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-team-model-wire-'));
  const path = join(directory, 'model.json');
  await writeFile(path, JSON.stringify(config), { mode: 0o600 });
  const args = [wire, path, ...(port === undefined ? [] : [String(port)])];
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  owned.push({ child, directory });
  const closed = once(child, 'close').then(([code]) => ({ code: code as number | null, stderr }));
  return { child, closed };
}

async function start(config: unknown) {
  const port = await unusedPort();
  const { closed } = await launch(config, port);
  const origin = `http://127.0.0.1:${String(port)}`;
  const deadline = performance.now() + 10_000;
  const state = { exited: false };
  void closed.then(() => (state.exited = true));
  for (;;) {
    try {
      const health = await fetch(`${origin}/health`);
      if (health.status === 200) {
        await health.arrayBuffer();
        return origin;
      }
    } catch {
      // Not listening yet.
    }
    if (state.exited || performance.now() > deadline) throw new Error('Owned model wire not ready');
    await delay(50);
  }
}

function complete(origin: string, body: unknown, key = BASE.key) {
  return fetch(`${origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function streamed(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  const text = await response.text();
  expect(text.endsWith('data: [DONE]\n\n')).toBe(true);
  return text
    .split('\n\n')
    .filter((line) => line !== '' && line !== 'data: [DONE]')
    .map((line) => JSON.parse(line.slice('data: '.length)) as unknown);
}

const userTurn = (tools?: unknown[], extra: unknown[] = []) => ({
  model: BASE.model,
  stream: true,
  messages: [{ role: 'user', content: `please ${BASE.marker}` }, ...extra],
  ...(tools === undefined ? {} : { tools }),
});
const toolResult = [
  { role: 'assistant', content: null, tool_calls: [{ id: 'owned-write-1', type: 'function' }] },
  { role: 'tool', content: 'written', tool_call_id: 'owned-write-1' },
];
const writeCall = {
  index: 0,
  id: 'owned-write-1',
  type: 'function',
  function: {
    name: 'write',
    arguments: '{"file_path":"/data/work/stack-note.txt","content":"scripted content\\n"}',
  },
};
const chunk = (choice: unknown) => ({
  id: 'owned-completion',
  created: 1,
  model: 'owned-model',
  object: 'chat.completion.chunk',
  choices: [choice],
});
const replyChunks = [
  chunk({ index: 0, delta: { role: 'assistant', content: 'owned reply' }, finish_reason: null }),
  chunk({ index: 0, delta: {}, finish_reason: 'stop' }),
];

it('answers without a script byte-for-byte as before, streamed and non-streamed, even with tools', async () => {
  const origin = await start(BASE);
  const sse =
    'data: {"id":"owned-completion","created":1,"model":"owned-model","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":"owned reply"},"finish_reason":null}]}\n\n' +
    'data: {"id":"owned-completion","created":1,"model":"owned-model","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
    'data: [DONE]\n\n';
  for (const tools of [undefined, [WRITE_TOOL]]) {
    const response = await complete(origin, userTurn(tools));
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(await response.text()).toBe(sse);
  }
  const plain = await complete(origin, { ...userTurn([WRITE_TOOL]), stream: false });
  expect(plain.headers.get('content-type')).toBe('application/json');
  expect(await plain.text()).toBe(
    '{"id":"owned-completion","created":1,"model":"owned-model","object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":"owned reply"},"finish_reason":"stop"}]}',
  );
});

it('issues the scripted write call only to a write-capable request without a tool result', async () => {
  const origin = await start({ ...BASE, script: SCRIPT });
  expect(await streamed(await complete(origin, userTurn([READ_TOOL, WRITE_TOOL])))).toEqual([
    chunk({ index: 0, delta: { role: 'assistant', tool_calls: [writeCall] }, finish_reason: null }),
    chunk({ index: 0, delta: {}, finish_reason: 'tool_calls' }),
  ]);
  const plain = await complete(origin, { ...userTurn([WRITE_TOOL]), stream: false });
  expect(plain.headers.get('content-type')).toBe('application/json');
  expect(await plain.json()).toEqual({
    id: 'owned-completion',
    created: 1,
    model: 'owned-model',
    object: 'chat.completion',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: null, tool_calls: [writeCall] },
        finish_reason: 'tool_calls',
      },
    ],
  });
});

it.each([
  ['the tool-result round', userTurn([WRITE_TOOL], toolResult)],
  ['the tool-free title request', userTurn()],
  ['a request without the write tool', userTurn([READ_TOOL])],
  ['a tool history with an empty tool roster', userTurn([], toolResult)],
])('replies with text to %s under a script', async (_name, body) => {
  const origin = await start({ ...BASE, script: SCRIPT });
  expect(await streamed(await complete(origin, body))).toEqual(replyChunks);
});

it('counts authenticated requests, tool results and marked requests in its health', async () => {
  const origin = await start({ ...BASE, script: SCRIPT });
  const before = await fetch(`${origin}/health`);
  expect(await before.json()).toEqual({
    ready: true,
    markedRequests: 0,
    requests: 0,
    toolResults: 0,
  });
  const rejected = await complete(origin, userTurn([WRITE_TOOL]), 'wrong-key');
  expect(rejected.status).toBe(403);
  await rejected.arrayBuffer();
  for (const body of [
    userTurn([WRITE_TOOL]),
    userTurn([WRITE_TOOL], toolResult),
    userTurn(),
    { model: BASE.model, stream: true, messages: [{ role: 'user', content: 'unmarked' }] },
  ])
    await (await complete(origin, body)).arrayBuffer();
  const malformed = await complete(origin, { model: 'other-model', messages: [] });
  expect(malformed.status).toBe(400);
  await malformed.arrayBuffer();
  const after = await fetch(`${origin}/health`);
  expect(await after.json()).toEqual({
    ready: true,
    markedRequests: 3,
    requests: 5,
    toolResults: 1,
  });
});

it.each([
  ['an extra script key', { ...SCRIPT, mode: 'write' }],
  ['a missing content', { path: SCRIPT.path }],
  ['a non-string content', { ...SCRIPT, content: 7 }],
  ['a non-string path', { ...SCRIPT, path: 7 }],
  ['a relative path', { ...SCRIPT, path: 'data/work/x.txt' }],
  ['a path outside the work directory', { ...SCRIPT, path: '/data/home/x.txt' }],
  ['the work directory itself', { ...SCRIPT, path: '/data/work/' }],
  ['a traversing path', { ...SCRIPT, path: '/data/work/../home/x.txt' }],
  ['a non-object script', 'write'],
])('rejects %s before listening', async (_name, script) => {
  const { closed } = await launch({ ...BASE, script }, await unusedPort());
  const { code, stderr } = await closed;
  expect(code).not.toBe(0);
  expect(stderr).toContain('Invalid owned model configuration');
});

it('rejects a malformed port argument before listening', async () => {
  const { closed } = await launch(BASE, 'x');
  const { code, stderr } = await closed;
  expect(code).not.toBe(0);
  expect(stderr).toContain('Invalid owned model port');
});

const HOLD = 'hold-nonce-7';
const held = (tools?: unknown[], extra: unknown[] = []) => ({
  ...userTurn(tools, extra),
  messages: [{ role: 'user', content: `please ${HOLD}` }, ...extra],
});
const health = async (origin: string) => (await fetch(`${origin}/health`)).json() as unknown;
const release = (origin: string) => fetch(`${origin}/release`, { method: 'POST' });

it('holds only the first write-capable hold request without a tool result until released', async () => {
  const origin = await start({ ...BASE, script: SCRIPT, hold: HOLD });
  expect(await health(origin)).toEqual({
    ready: true,
    markedRequests: 0,
    requests: 0,
    toolResults: 0,
    held: 0,
  });
  const first = complete(origin, held([WRITE_TOOL]));
  for (;;) {
    const observed = (await health(origin)) as { held: number };
    if (observed.held === 1) break;
    await delay(20);
  }
  // Title requests, tool-result rounds, unmarked turns and a second hold request answer at once.
  expect(await streamed(await complete(origin, held()))).toEqual(replyChunks);
  expect(await streamed(await complete(origin, held([WRITE_TOOL], toolResult)))).toEqual(
    replyChunks,
  );
  expect(await streamed(await complete(origin, userTurn([WRITE_TOOL])))).toHaveLength(2);
  expect(await streamed(await complete(origin, held([WRITE_TOOL])))).toHaveLength(2);
  expect(await health(origin)).toMatchObject({ held: 1, requests: 5 });
  const released = await release(origin);
  expect(released.status).toBe(200);
  expect(await released.json()).toEqual({ released: 1 });
  expect(await streamed(await first)).toEqual([
    chunk({ index: 0, delta: { role: 'assistant', tool_calls: [writeCall] }, finish_reason: null }),
    chunk({ index: 0, delta: {}, finish_reason: 'tool_calls' }),
  ]);
  expect(await health(origin)).toMatchObject({ held: 0 });
  // Released and disarmed: a later hold request answers at once and a second release is empty.
  expect(await streamed(await complete(origin, held([WRITE_TOOL])))).toHaveLength(2);
  expect(await (await release(origin)).json()).toEqual({ released: 0 });
});

it('keeps release unavailable and health unchanged without a hold', async () => {
  const origin = await start(BASE);
  const rejected = await release(origin);
  expect(rejected.status).toBe(403);
  await rejected.arrayBuffer();
  await (await complete(origin, held([WRITE_TOOL]))).arrayBuffer();
  expect(await health(origin)).toEqual({
    ready: true,
    markedRequests: 0,
    requests: 1,
    toolResults: 0,
  });
});

it('counts requests whose body carries a forbidden string anywhere', async () => {
  const origin = await start({ ...BASE, forbidden: ['kb-scope', '知识库范围'] });
  for (const content of [
    '/kb-scope {}',
    '知识库范围：全部',
    'unrelated',
    `${BASE.marker} kb-scope`,
  ])
    await (
      await complete(origin, {
        model: BASE.model,
        stream: true,
        messages: [{ role: 'user', content }],
      })
    ).arrayBuffer();
  // Outside the messages: a tool description and a system field.
  const tool = { type: 'function', function: { name: 'read', description: '知识库范围' } };
  await (await complete(origin, { ...userTurn([tool]), messages: [] })).arrayBuffer();
  await (await complete(origin, { ...userTurn(), system: 'kb-scope' })).arrayBuffer();
  expect(await health(origin)).toEqual({
    ready: true,
    markedRequests: 2,
    requests: 6,
    toolResults: 0,
    forbiddenRequests: 5,
  });
});

it.each([
  ['a non-string hold', { hold: 7 }],
  ['an empty hold', { hold: '' }],
  ['a non-array forbidden', { forbidden: 'kb-scope' }],
  ['a non-string forbidden entry', { forbidden: ['kb-scope', 1] }],
  ['an empty forbidden entry', { forbidden: [''] }],
])('rejects %s before listening', async (_name, extra) => {
  const { closed } = await launch({ ...BASE, ...extra }, await unusedPort());
  const { code, stderr } = await closed;
  expect(code).not.toBe(0);
  expect(stderr).toContain('Invalid owned model configuration');
});

const DELEGATION = { childMarker: 'child-marker-9', question: '在琥珀报销台报销需要上传哪些材料' };
const SUBAGENT_TOOL = { type: 'function', function: { name: 'subagent', parameters: {} } };
const SEARCH_TOOL = {
  type: 'function',
  function: { name: 'knowledge_base_search', parameters: {} },
};
const delegated = (tools?: unknown[], extra: unknown[] = []) => ({
  ...userTurn(tools, extra),
  messages: [{ role: 'user', content: `please ${DELEGATION.childMarker}` }, ...extra],
});
const callChunks = (call: unknown) => [
  chunk({ index: 0, delta: { role: 'assistant', tool_calls: [call] }, finish_reason: null }),
  chunk({ index: 0, delta: {}, finish_reason: 'tool_calls' }),
];
const subagentCall = {
  index: 0,
  id: 'owned-subagent-1',
  type: 'function',
  function: {
    name: 'subagent',
    arguments: JSON.stringify({
      description: '检索知识库',
      prompt: `${DELEGATION.childMarker} 请调用 knowledge_base_search 检索：${DELEGATION.question}`,
      agent_preset: 'office-writer',
    }),
  },
};
const searchCall = {
  index: 0,
  id: 'owned-search-1',
  type: 'function',
  function: {
    name: 'knowledge_base_search',
    arguments: JSON.stringify({ question: DELEGATION.question }),
  },
};

it('delegates a marked parent turn and makes the marked child search, before script and hold', async () => {
  const origin = await start({ ...BASE, script: SCRIPT, hold: HOLD, delegation: DELEGATION });
  expect(await health(origin)).toEqual({
    ready: true,
    markedRequests: 0,
    requests: 0,
    toolResults: 0,
    held: 0,
    delegations: 0,
    searches: 0,
  });
  // The parent offers both tools (the search tool is global); the child lacks the subagent tool.
  const parentTools = [WRITE_TOOL, SUBAGENT_TOOL, SEARCH_TOOL];
  expect(await streamed(await complete(origin, delegated(parentTools)))).toEqual(
    callChunks(subagentCall),
  );
  const childTools = [WRITE_TOOL, SEARCH_TOOL];
  expect(await streamed(await complete(origin, delegated(childTools)))).toEqual(
    callChunks(searchCall),
  );
  const plain = await complete(origin, { ...delegated(childTools), stream: false });
  expect(await plain.json()).toMatchObject({
    choices: [{ message: { tool_calls: [searchCall] }, finish_reason: 'tool_calls' }],
  });
  expect(await health(origin)).toMatchObject({ delegations: 1, searches: 2, held: 0 });
});

it.each([
  ['the parent tool-result round', delegated([SUBAGENT_TOOL, SEARCH_TOOL], toolResult)],
  ['the child tool-result round', delegated([SEARCH_TOOL], toolResult)],
  ['the tool-free title request', delegated()],
  ['a marked request without either tool', delegated([READ_TOOL])],
])('replies with text to %s under a delegation', async (_name, body) => {
  const origin = await start({ ...BASE, delegation: DELEGATION });
  expect(await streamed(await complete(origin, body))).toEqual(replyChunks);
  expect(await health(origin)).toMatchObject({ delegations: 0, searches: 0 });
});

it('leaves unmarked turns to the script and the hold under a delegation', async () => {
  const origin = await start({ ...BASE, script: SCRIPT, delegation: DELEGATION });
  expect(await streamed(await complete(origin, userTurn([WRITE_TOOL, SUBAGENT_TOOL])))).toEqual(
    callChunks(writeCall),
  );
  expect(await streamed(await complete(origin, userTurn([SEARCH_TOOL])))).toEqual(replyChunks);
  expect(await health(origin)).toMatchObject({ delegations: 0, searches: 0 });
});

it.each([
  ['a non-object delegation', 'delegate'],
  ['an extra delegation key', { ...DELEGATION, mode: 'spawn' }],
  ['a missing question', { childMarker: DELEGATION.childMarker }],
  ['an empty marker', { ...DELEGATION, childMarker: '' }],
  ['a non-string question', { ...DELEGATION, question: 7 }],
])('rejects %s before listening', async (_name, delegation) => {
  const { closed } = await launch({ ...BASE, delegation }, await unusedPort());
  const { code, stderr } = await closed;
  expect(code).not.toBe(0);
  expect(stderr).toContain('Invalid owned model configuration');
});

const READ_BACK = { marker: 'read-back-5', command: 'python3 -c "print(1)"', nonce: 'EDITOR0A1B' };
const BASH_TOOL = { type: 'function', function: { name: 'bash', parameters: {} } };
const readBackTurn = (tools?: unknown[], extra: unknown[] = []) => ({
  ...userTurn(tools, extra),
  messages: [{ role: 'user', content: `please ${READ_BACK.marker}` }, ...extra],
});
const bashCall = {
  index: 0,
  id: 'owned-bash-1',
  type: 'function',
  function: {
    name: 'bash',
    arguments: JSON.stringify({ description: '读回文档', command: READ_BACK.command }),
  },
};
const nonceResult = (content: unknown) => [
  { role: 'assistant', content: null, tool_calls: [{ id: 'owned-bash-1', type: 'function' }] },
  { role: 'tool', content, tool_call_id: 'owned-bash-1' },
];

it.each([
  ['a non-object read-back', 'read'],
  ['an extra read-back key', { ...READ_BACK, mode: 'bash' }],
  ['a missing nonce', { marker: READ_BACK.marker, command: READ_BACK.command }],
  ['an empty marker', { ...READ_BACK, marker: '' }],
  ['an empty command', { ...READ_BACK, command: '' }],
  ['an empty nonce', { ...READ_BACK, nonce: '' }],
  ['a non-string command', { ...READ_BACK, command: 7 }],
])('rejects %s before listening', async (_name, readBack) => {
  const { closed } = await launch({ ...BASE, readBack }, await unusedPort());
  const { code, stderr } = await closed;
  expect(code).not.toBe(0);
  expect(stderr).toContain('Invalid owned model configuration');
});

it.each([
  ['a marked turn', readBackTurn([READ_TOOL, BASH_TOOL])],
  ['a history with a tool result', readBackTurn([BASH_TOOL], toolResult)],
  [
    'a marker after the tool result',
    userTurn([BASH_TOOL], [...toolResult, { role: 'user', content: READ_BACK.marker }]),
  ],
  [
    'the delegation and hold markers with their tools',
    {
      ...readBackTurn([WRITE_TOOL, BASH_TOOL, SUBAGENT_TOOL, SEARCH_TOOL]),
      messages: [
        { role: 'user', content: `${READ_BACK.marker} ${DELEGATION.childMarker} ${HOLD}` },
      ],
    },
  ],
])('issues one bash read-back to %s before delegation, hold and script', async (_name, body) => {
  const config = {
    ...BASE,
    script: SCRIPT,
    hold: HOLD,
    delegation: DELEGATION,
    readBack: READ_BACK,
  };
  const origin = await start(config);
  expect(await streamed(await complete(origin, body))).toEqual(callChunks(bashCall));
  expect(await health(origin)).toMatchObject({
    requests: 1,
    held: 0,
    delegations: 0,
    searches: 0,
    readBacks: 1,
    readBackHits: 0,
  });
});

it.each([
  [
    'a text that already carries the nonce',
    readBackTurn([BASH_TOOL], [{ role: 'user', content: READ_BACK.nonce }]),
  ],
  ['a request without the bash tool', readBackTurn([READ_TOOL])],
  ['the tool-free title request', readBackTurn()],
  ['an unmarked turn', userTurn([BASH_TOOL])],
])('replies with text to %s under a read-back', async (_name, body) => {
  const origin = await start({ ...BASE, readBack: READ_BACK });
  expect(await streamed(await complete(origin, body))).toEqual(replyChunks);
  expect(await health(origin)).toMatchObject({ readBacks: 0, readBackHits: 0 });
});

it('issues the read-back once and replies when its tool result lacks the nonce', async () => {
  const origin = await start({ ...BASE, readBack: READ_BACK });
  const plain = await complete(origin, { ...readBackTurn([BASH_TOOL]), stream: false });
  expect(await plain.json()).toMatchObject({
    choices: [{ message: { tool_calls: [bashCall] }, finish_reason: 'tool_calls' }],
  });
  for (const body of [
    readBackTurn([BASH_TOOL], nonceResult('Traceback: no such file')),
    readBackTurn([BASH_TOOL]),
  ])
    expect(await streamed(await complete(origin, body))).toEqual(replyChunks);
  expect(await health(origin)).toMatchObject({ readBacks: 1, readBackHits: 0, requests: 3 });
});

const afterNonce = (content: string) => [
  ...nonceResult(READ_BACK.nonce),
  { role: 'assistant', content: 'x' },
  { role: 'user', content },
];

it('counts tool messages carrying the nonce as hits and dispatches them as usual', async () => {
  const origin = await start({ ...BASE, script: SCRIPT, readBack: READ_BACK });
  // A hit before any read-back is counted and, its text carrying the nonce, starts none.
  const early = readBackTurn([BASH_TOOL], nonceResult(READ_BACK.nonce));
  expect(await streamed(await complete(origin, early))).toEqual(replyChunks);
  expect(await health(origin)).toMatchObject({ readBacks: 0, readBackHits: 1 });
  // Mid-history in an unmarked turn: still a hit; the tool result keeps the script out.
  const unmarked = userTurn([WRITE_TOOL], afterNonce('follow-up'));
  expect(await streamed(await complete(origin, unmarked))).toEqual(replyChunks);
  expect(await health(origin)).toMatchObject({ readBacks: 0, readBackHits: 2 });
  // The nonce mid-history, the marker last: a hit that starts no read-back.
  const marked = readBackTurn([BASH_TOOL], afterNonce(READ_BACK.marker));
  expect(await streamed(await complete(origin, marked))).toEqual(replyChunks);
  expect(await health(origin)).toMatchObject({ readBacks: 0, readBackHits: 3 });
  expect(await streamed(await complete(origin, readBackTurn([BASH_TOOL])))).toEqual(
    callChunks(bashCall),
  );
  for (const content of [
    `编辑写回探针。${READ_BACK.nonce}`,
    [{ type: 'text', text: READ_BACK.nonce }],
  ])
    expect(
      await streamed(await complete(origin, readBackTurn([BASH_TOOL], nonceResult(content)))),
    ).toEqual(replyChunks);
  // The nonce outside a tool message's content is no hit; an unmarked turn still gets the script.
  const outside = [
    { role: 'user', content: READ_BACK.nonce },
    { role: 'tool', content: 'none', tool_call_id: READ_BACK.nonce },
  ];
  expect(await streamed(await complete(origin, userTurn([WRITE_TOOL], outside)))).toEqual(
    replyChunks,
  );
  expect(await streamed(await complete(origin, userTurn([WRITE_TOOL])))).toEqual(
    callChunks(writeCall),
  );
  expect(await (await fetch(`${origin}/health`)).text()).toBe(
    '{"ready":true,"markedRequests":3,"requests":8,"toolResults":6,"readBacks":1,"readBackHits":5}',
  );
});

it('keeps health byte-identical and ignores the read-back marker without a read-back', async () => {
  const origin = await start({ ...BASE, script: SCRIPT });
  const tools = [BASH_TOOL];
  expect(
    await streamed(await complete(origin, readBackTurn(tools, nonceResult(READ_BACK.nonce)))),
  ).toEqual(replyChunks);
  expect(await streamed(await complete(origin, readBackTurn(tools)))).toEqual(replyChunks);
  expect(await (await fetch(`${origin}/health`)).text()).toBe(
    '{"ready":true,"markedRequests":0,"requests":2,"toolResults":1}',
  );
});

const REWRITES = [
  { marker: 'rewrite-a7', command: "python3 -c 'x' REWRITE0A", nonce: 'REWRITE0A' },
  { marker: 'rewrite-b8', command: "python3 -c 'x' REWRITE0B", nonce: 'REWRITE0B' },
] as const;
const [FIRST, SECOND] = REWRITES;
const rewriteTurn = (index: 0 | 1, tools?: unknown[], extra: unknown[] = []) => ({
  ...userTurn(tools, extra),
  messages: [{ role: 'user', content: `please ${REWRITES[index].marker}` }, ...extra],
});
const rewriteCall = (index: 0 | 1) => ({
  index: 0,
  id: `owned-rewrite-${String(index + 1)}`,
  type: 'function',
  function: {
    name: 'bash',
    arguments: JSON.stringify({ description: '改写文档', command: REWRITES[index].command }),
  },
});

it.each([
  ['a non-array rewrites', 'rewrite'],
  ['a single rewrite object', FIRST],
  ['an empty rewrites array', []],
  ['a rewrite missing its nonce', [FIRST, { marker: SECOND.marker, command: SECOND.command }]],
  ['a rewrite with an extra key', [{ ...FIRST, mode: 'bash' }]],
  ['a rewrite with an empty marker', [{ ...FIRST, marker: '' }]],
  ['a rewrite with an empty command', [FIRST, { ...SECOND, command: '' }]],
  ['a rewrite with an empty nonce', [{ ...FIRST, nonce: '' }]],
  ['a non-string rewrite nonce', [{ ...FIRST, nonce: 7 }]],
  ['a non-object rewrite', ['rewrite']],
  ['a null rewrite', [null]],
])('rejects %s before listening', async (_name, rewrites) => {
  const { closed } = await launch({ ...BASE, rewrites }, await unusedPort());
  const { code, stderr } = await closed;
  expect(code).not.toBe(0);
  expect(stderr).toContain('Invalid owned model configuration');
});

it('calls bash once per rewrite, on its first marked request offered bash whose text lacks its nonce', async () => {
  const origin = await start({ ...BASE, script: SCRIPT, rewrites: REWRITES });
  for (const body of [
    rewriteTurn(0, [READ_TOOL, WRITE_TOOL]),
    rewriteTurn(0),
    rewriteTurn(0, [BASH_TOOL], [{ role: 'user', content: FIRST.nonce }]),
  ])
    expect(await streamed(await complete(origin, body))).toHaveLength(2);
  expect(await health(origin)).toMatchObject({ rewriteCalls: [0, 0], rewriteHits: [0, 0] });
  expect(await streamed(await complete(origin, rewriteTurn(0, [WRITE_TOOL, BASH_TOOL])))).toEqual(
    callChunks(rewriteCall(0)),
  );
  expect(await streamed(await complete(origin, rewriteTurn(0, [BASH_TOOL])))).toEqual(replyChunks);
  const plain = await complete(origin, { ...rewriteTurn(1, [BASH_TOOL]), stream: false });
  expect(await plain.json()).toMatchObject({
    choices: [{ message: { tool_calls: [rewriteCall(1)] }, finish_reason: 'tool_calls' }],
  });
  expect(await streamed(await complete(origin, rewriteTurn(1, [BASH_TOOL])))).toEqual(replyChunks);
  expect(await health(origin)).toMatchObject({
    requests: 7,
    rewriteCalls: [1, 1],
    rewriteHits: [0, 0],
  });
});

it('leads with the read-back, then the rewrites, then the delegation', async () => {
  const config = { ...BASE, readBack: READ_BACK, delegation: DELEGATION, rewrites: REWRITES };
  const origin = await start(config);
  const tools = [BASH_TOOL, SUBAGENT_TOOL, SEARCH_TOOL];
  const markers = (...names: string[]) => ({
    ...userTurn(tools),
    messages: [{ role: 'user', content: names.join(' ') }],
  });
  const all = markers(READ_BACK.marker, FIRST.marker, DELEGATION.childMarker);
  expect(await streamed(await complete(origin, all))).toEqual(callChunks(bashCall));
  const rewrite = markers(FIRST.marker, SECOND.marker, DELEGATION.childMarker);
  expect(await streamed(await complete(origin, rewrite))).toEqual(callChunks(rewriteCall(0)));
  expect(await streamed(await complete(origin, rewrite))).toEqual(callChunks(rewriteCall(1)));
  expect(await streamed(await complete(origin, rewrite))).toEqual(callChunks(subagentCall));
  expect(await health(origin)).toMatchObject({
    ...{ readBacks: 1, delegations: 1 },
    ...{ rewriteCalls: [1, 1], rewriteHits: [0, 0] },
  });
});

const rewriteResult = (...contents: unknown[]) => [
  { role: 'assistant', content: null, tool_calls: [{ id: 'owned-rewrite-1', type: 'function' }] },
  ...contents.map((content) => ({ role: 'tool', content, tool_call_id: 'owned-rewrite-1' })),
];

it('counts a hit per rewrite whose nonce a tool message carries, the read-back apart', async () => {
  const origin = await start({ ...BASE, readBack: READ_BACK, rewrites: REWRITES });
  for (const extra of [
    rewriteResult(`${FIRST.nonce}\n`),
    rewriteResult([{ type: 'text', text: FIRST.nonce }], `改写 ${SECOND.nonce}`),
    rewriteResult(READ_BACK.nonce),
    [
      { role: 'user', content: SECOND.nonce },
      { role: 'tool', content: 'none', tool_call_id: SECOND.nonce },
    ],
  ])
    expect(await streamed(await complete(origin, userTurn([BASH_TOOL], extra)))).toEqual(
      replyChunks,
    );
  // The request the read-back takes still counts the rewrite's hit.
  const taken = readBackTurn([BASH_TOOL], rewriteResult(SECOND.nonce));
  expect(await streamed(await complete(origin, taken))).toEqual(callChunks(bashCall));
  expect(await (await fetch(`${origin}/health`)).text()).toBe(
    '{"ready":true,"markedRequests":4,"requests":5,"toolResults":5,"readBacks":1,"readBackHits":1,"rewriteCalls":[0,0],"rewriteHits":[2,2]}',
  );
});

it('keeps health byte-identical and ignores the rewrite markers without rewrites', async () => {
  const origin = await start({ ...BASE, script: SCRIPT });
  expect(
    await streamed(await complete(origin, rewriteTurn(0, [BASH_TOOL], rewriteResult(FIRST.nonce)))),
  ).toEqual(replyChunks);
  expect(await streamed(await complete(origin, rewriteTurn(1, [BASH_TOOL])))).toEqual(replyChunks);
  expect(await (await fetch(`${origin}/health`)).text()).toBe(
    '{"ready":true,"markedRequests":0,"requests":2,"toolResults":1}',
  );
});

const LINK = { marker: 'link-7', reply: '[工作通知.docx](工作通知.docx)' };
const linkTurn = (tools?: unknown[], extra: unknown[] = []) => ({
  ...userTurn(tools, extra),
  messages: [{ role: 'user', content: `please ${BASE.marker} ${LINK.marker}` }, ...extra],
});
const linkChunk = (content: string) => [
  chunk({ index: 0, delta: { role: 'assistant', content }, finish_reason: null }),
  chunk({ index: 0, delta: {}, finish_reason: 'stop' }),
];

it.each([true, false])(
  'replies with the link text once, to the first marked write-capable turn (streamed %s)',
  async (stream) => {
    const origin = await start({ ...BASE, script: SCRIPT, link: LINK });
    for (const body of [linkTurn(), linkTurn([READ_TOOL]), linkTurn([WRITE_TOOL], toolResult)])
      expect(await streamed(await complete(origin, body))).toEqual(replyChunks);
    const first = await complete(origin, { ...linkTurn([WRITE_TOOL]), stream });
    if (stream) expect(await streamed(first)).toEqual(linkChunk(LINK.reply));
    else
      expect(await first.json()).toMatchObject({
        choices: [{ message: { role: 'assistant', content: LINK.reply }, finish_reason: 'stop' }],
      });
    expect(await streamed(await complete(origin, linkTurn([WRITE_TOOL])))).toEqual(
      callChunks(writeCall),
    );
    expect(await health(origin)).toEqual({
      ...{ ready: true, markedRequests: 5, requests: 5, toolResults: 1, links: 1 },
    });
  },
);

it.each([
  ['a non-object link', 'link'],
  ['a link missing its reply', { marker: LINK.marker }],
  ['a link with an extra key', { ...LINK, mode: 'text' }],
  ['a link with an empty marker', { ...LINK, marker: '' }],
  ['a link with an empty reply', { ...LINK, reply: '' }],
])('rejects %s before listening', async (_name, link) => {
  const { closed } = await launch({ ...BASE, link }, await unusedPort());
  const { code, stderr } = await closed;
  expect(code).not.toBe(0);
  expect(stderr).toContain('Invalid owned model configuration');
});

const LIST = { marker: 'list-9', library: 'dsh-team-seed-policies' };
const LIST_TOOL = { type: 'function', function: { name: 'knowledge_base_list', parameters: {} } };
const listTurn = (tools?: unknown[], results = 0) => ({
  ...userTurn(tools),
  messages: [
    { role: 'user', content: `please ${LIST.marker}` },
    ...Array.from({ length: results }, (_, index) => [
      { role: 'assistant', content: null, tool_calls: [{ id: `owned-list-${String(index + 1)}` }] },
      { role: 'tool', content: 'listed', tool_call_id: `owned-list-${String(index + 1)}` },
    ]).flat(),
  ],
});
const listCall = (step: number, args: unknown) => ({
  index: 0,
  id: `owned-list-${String(step)}`,
  type: 'function',
  function: { name: 'knowledge_base_list', arguments: JSON.stringify(args) },
});

it('lists the libraries, then the library files, then replies, before the write script', async () => {
  const origin = await start({ ...BASE, script: SCRIPT, list: LIST });
  expect(await health(origin)).toEqual({
    ...{ ready: true, markedRequests: 0, requests: 0, toolResults: 0, lists: 0 },
  });
  const tools = [WRITE_TOOL, LIST_TOOL, SEARCH_TOOL];
  expect(await streamed(await complete(origin, listTurn(tools)))).toEqual(
    callChunks(listCall(1, {})),
  );
  expect(await streamed(await complete(origin, listTurn(tools, 1)))).toEqual(
    callChunks(listCall(2, { library: LIST.library })),
  );
  expect(await streamed(await complete(origin, listTurn(tools, 2)))).toEqual(replyChunks);
  expect(await health(origin)).toMatchObject({ toolResults: 2, lists: 2 });
});

it('leaves requests without the list marker or the list tool to the script and the reply', async () => {
  const origin = await start({ ...BASE, script: SCRIPT, list: LIST });
  expect(await streamed(await complete(origin, listTurn()))).toEqual(replyChunks);
  expect(await streamed(await complete(origin, listTurn([WRITE_TOOL])))).toEqual(
    callChunks(writeCall),
  );
  expect(await streamed(await complete(origin, userTurn([WRITE_TOOL, LIST_TOOL])))).toEqual(
    callChunks(writeCall),
  );
  expect(await health(origin)).toMatchObject({ lists: 0 });
});

it.each([
  ['a non-object list', 'list'],
  ['a list missing its library', { marker: LIST.marker }],
  ['a list with an extra key', { ...LIST, page: 2 }],
  ['a list with an empty marker', { ...LIST, marker: '' }],
  ['a list with an empty library', { ...LIST, library: '' }],
])('rejects %s before listening', async (_name, list) => {
  const { closed } = await launch({ ...BASE, list }, await unusedPort());
  const { code, stderr } = await closed;
  expect(code).not.toBe(0);
  expect(stderr).toContain('Invalid owned model configuration');
});
