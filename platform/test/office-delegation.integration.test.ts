import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { READ_FILE_SET } from './office-artifacts.ts';
import {
  delegationReview,
  filesRelay,
  GENERAL_DOCX,
  GENERAL_NOTE,
  GENERAL_PROMPT,
  GENERAL_TURN,
  generalReview,
  WORKSPACE_RESET,
} from './office-delegation-case.ts';
import {
  ARGS,
  call,
  CATALOG,
  CHILD_PROMPT,
  childEvents,
  childOf,
  CONFIRMED_ROUND,
  type Event,
  exactly,
  file,
  filesChild,
  filesParent,
  GENERAL_SEEDED,
  generalHistory,
  generalRound,
  LIST,
  MINUTES,
  MINUTES_ROUND,
  parentEvents,
  parentOf,
  reading,
  RELAY,
  RELAYED,
  result,
  ROW,
  settled,
  turn,
  write,
} from './office-delegation-samples.ts';
import { closedWriteScript, officeReadScript } from './office-docx-fixture.ts';
import { FILES_CONFIRM, filesConfirmed } from './office-files-case.ts';
import { MINUTES_PROMPT, minutesReview } from './office-minutes-case.ts';
import { proofDocxWriteScript } from './office-proofreader-case.ts';

it.each(['office-writer', 'office-minutes'])(
  'accepts a single delegation to %s and returns only the child and the task it was given',
  (preset) => {
    const parent = parentOf(parentEvents({ args: { ...ARGS, agent_preset: preset } }));

    const verdict = delegationReview(parent, childOf(), preset, [MINUTES_PROMPT]);

    expect(verdict).toEqual({ childId: 'child', prompt: CHILD_PROMPT });
  },
);

it('accepts a parent that checks the result with bash after the settlement', () => {
  const woken = [call(2, 'check', 'bash', { command: 'ls /data/work' }), result(2, 'check')];

  const verdict = delegationReview(parentOf(parentEvents({ woken })), childOf(), 'office-minutes', [
    MINUTES_PROMPT,
  ]);

  expect(verdict.childId).toBe('child');
});

const UNNAMED = { description: ARGS.description, agent_preset: ARGS.agent_preset };
const lineage = (row: object) => ({ child: childOf(childEvents(), { ...ROW, ...row }) });
it.each<[string, { parent?: object; child?: object; prompts?: string[] }, string]>([
  [
    'an omitted agent_preset',
    { parent: parentOf(parentEvents({ args: { ...ARGS, agent_preset: undefined } })) },
    'office-delegation-preset',
  ],
  [
    'another agent_preset',
    { parent: parentOf(parentEvents({ args: { ...ARGS, agent_preset: 'office-report' } })) },
    'office-delegation-preset',
  ],
  [
    'a second subagent call in the woken turn',
    {
      parent: parentOf(
        parentEvents({ woken: [call(2, 'again', 'subagent', ARGS), result(2, 'again')] }),
      ),
    },
    'office-delegation-call',
  ],
  [
    'no subagent call',
    { parent: parentOf(parentEvents().filter((event) => event.type !== 'tool/call')) },
    'office-delegation-call',
  ],
  [
    'a subagent call without a prompt',
    { parent: parentOf(parentEvents({ args: UNNAMED })) },
    'office-delegation-call',
  ],
  [
    'an error result of the call',
    { parent: parentOf(parentEvents({ outcome: { isError: true } })) },
    'office-delegation-result',
  ],
  ['a child of another origin', lineage({ origin: 'fork' }), 'office-child-lineage'],
  ['a child of another parent', lineage({ parentSessionId: 'unrelated' }), 'office-child-lineage'],
  ['a child outside /data/work', lineage({ cwd: '/tmp' }), 'office-child-lineage'],
  [
    'a parent of another preset',
    { parent: { ...parentOf(), preset: 'office-writer' } },
    'office-child-lineage',
  ],
  [
    'a child descriptor of another provider',
    { child: childOf(childEvents({ descriptor: { provider: 'fork' } })) },
    'office-child-descriptor',
  ],
  [
    'two catalog entries',
    { parent: parentOf(parentEvents(), [CATALOG, { ...CATALOG, id: 'sibling' }]) },
    'office-child-catalog',
  ],
  [
    'no catalog event for the child',
    { parent: parentOf(parentEvents().filter((event) => event.type !== 'subagent/catalog')) },
    'office-delegation-membership',
  ],
  ['another employee prompt', { prompts: ['另一项任务'] }, 'office-parent-prompt'],
  [
    'no settlement message',
    { parent: parentOf(parentEvents({ notice: [] })) },
    'office-delegation-settlement',
  ],
  [
    'a settlement from another child',
    { parent: parentOf(parentEvents({ notice: [settled('sibling')] })) },
    'office-delegation-settlement',
  ],
  [
    'a cancelled delegating turn',
    { parent: parentOf(parentEvents({ end: 'cancelled' })) },
    'office-parent-completion',
  ],
  [
    'a cancelled parent turn after the completed wake turn',
    { parent: parentOf([...parentEvents(), ...turn(3, [], 'cancelled')]) },
    'office-parent-completion',
  ],
  [
    'a settlement with no completed turn after it',
    { parent: parentOf([...parentEvents({ notice: [] }), settled()]) },
    'office-delegation-settlement',
  ],
  ...['write', 'edit', 'build_docx'].map((name): [string, { parent: object }, string] => [
    `a parent ${name} call`,
    { parent: parentOf(parentEvents({ woken: write(name) })) },
    'office-delegation-parent-write',
  ]),
])('rejects %s with exactly its code', (_name, change, code) => {
  const { parent = parentOf(), child = childOf(), prompts = [MINUTES_PROMPT] } = change;

  expect(() =>
    delegationReview(parent as never, child as never, 'office-minutes', prompts),
  ).toThrow(exactly(code));
});

it("applies the minutes verdict unchanged to the child, given the parent call's prompt", () => {
  const { prompt } = delegationReview(parentOf(), childOf(), 'office-minutes', [MINUTES_PROMPT]);

  const verdict = minutesReview({ ...childOf(), ...MINUTES_ROUND, prompt });

  expect(verdict).toMatchObject({ docx: MINUTES.path, skills: ['minutes-template'] });
});

it('fails an inherited child with no preset selection as office-minutes-preset', () => {
  const child = childOf(childEvents({ selected: false }));

  expect(() => minutesReview({ ...child, ...MINUTES_ROUND, prompt: CHILD_PROMPT })).toThrow(
    exactly('office-minutes-preset'),
  );
});

it('accepts the relayed confirmation round only when its agent-message source is named', () => {
  const sources = ['user', 'agent-message'];

  expect(filesConfirmed(CONFIRMED_ROUND, { ...RELAYED, sources })).toMatchObject({
    removed: ['2023年度工作总结-副本.txt', '2024年新员工培训安排.txt'],
  });
  expect(() => filesConfirmed(CONFIRMED_ROUND, RELAYED)).toThrow(exactly('office-files-turn'));
});

it('rejects a second child turn started by a user message where the relay was named', () => {
  const user = {
    type: 'user/message',
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: FILES_CONFIRM }] },
  };
  const round = { ...CONFIRMED_ROUND, ...filesChild(true, { message: user }) };

  expect(() => filesConfirmed(round, { ...RELAYED, sources: ['user', 'agent-message'] })).toThrow(
    exactly('office-files-turn'),
  );
});

it('returns the relayed message once the parent sent it to the files child and nothing else', () => {
  expect(filesRelay(filesParent(RELAY), 'child')).toBe(FILES_CONFIRM);
});

it.each<[string, readonly Event[], string]>([
  ['no send_message', [], 'office-files-relay'],
  [
    'a send_message to another Agent',
    [
      call(3, 'relay', 'send_message', { agent_id: 'sibling', message: FILES_CONFIRM }),
      result(3, 'relay'),
    ],
    'office-files-relay',
  ],
  [
    'a failed send_message',
    [RELAY[0] ?? {}, result(3, 'relay', { isError: true })],
    'office-files-relay',
  ],
  [
    // DSH reuses call IDs: the delegation's earlier result must not answer the relay.
    'an unanswered send_message reusing the delegation call ID',
    [call(3, 'delegate', 'send_message', { agent_id: 'child', message: FILES_CONFIRM })],
    'office-files-relay',
  ],
  [
    'two send_message calls',
    [
      ...RELAY,
      call(3, 'again', 'send_message', { agent_id: 'child', message: FILES_CONFIRM }),
      result(3, 'again'),
    ],
    'office-files-relay',
  ],
  [
    'a parent bash call',
    [...RELAY, call(3, 'b', 'bash', { command: 'rm' }), result(3, 'b')],
    'office-files-parent-tools',
  ],
  [
    'a parent write call',
    [
      ...RELAY,
      ...write('write').map((event) => ({
        ...event,
        data: { ...(event.data as object), turn: 3 },
      })),
    ],
    'office-files-parent-tools',
  ],
])('rejects a confirmation round with %s', (_name, relay, code) => {
  expect(() => filesRelay(filesParent(relay), 'child')).toThrow(exactly(code));
});

it('rejects a relay the parent sent before the employee confirmed', () => {
  const early = RELAY.map((event) => ({ ...event, data: { ...event.data, turn: 2 } }));

  expect(() => filesRelay(filesParent([], { woken: early }), 'child')).toThrow(
    exactly('office-files-relay'),
  );
});

it('seeds two DOCX and one text under ASCII names absent from the shipped presets', () => {
  const patch = readFileSync(
    new URL('../../plugins/office-agents/cordis.patch.yml', import.meta.url),
    'utf8',
  );
  const names = [...GENERAL_DOCX, GENERAL_NOTE.name];

  expect(names).toEqual(['notice.docx', 'plan.docx', 'notes.txt']);
  expect(names.filter((name) => !/^[a-z]+\.[a-z]+$/u.test(name) || patch.includes(name))).toEqual(
    [],
  );
  expect(GENERAL_TURN.seeds).toEqual([
    WORKSPACE_RESET,
    { script: proofDocxWriteScript('/data/work/notice.docx'), code: 'office-general-seeds' },
    { script: proofDocxWriteScript('/data/work/plan.docx'), code: 'office-general-seeds' },
    { script: GENERAL_TURN.seeds[3]?.script, code: 'office-general-seeds' },
  ]);
});

it('asks office-general for the sorted DOCX names in /data/work/清单.txt', () => {
  expect(GENERAL_PROMPT).toBe(
    '请把工作目录 /data/work 中所有 DOCX 文件的文件名（不含路径）按字母顺序每行一个写入 /data/work/清单.txt，最后一行之后换行，不改动其他文件。',
  );
  expect([GENERAL_TURN.id, GENERAL_TURN.name, GENERAL_TURN.read('/data/work/清单.txt')]).toEqual([
    'office-general',
    '综合办公',
    officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer'),
  ]);
});

it.each([
  ['a trailing newline', `${LIST}\n`, true],
  ['no trailing newline', LIST, false],
])('accepts the list with %s and keeps no file text', (_name, list, newline) => {
  const verdict = generalReview(generalRound(list));

  expect(verdict).toEqual({ list: '清单.txt', names: ['notice.docx', 'plan.docx'], newline });
});

it.each<[string, ReturnType<typeof generalRound>, string]>([
  [
    'a subagent call',
    generalRound(
      LIST,
      [],
      generalHistory({ steps: [call(1, 'd', 'subagent', ARGS), result(1, 'd')] }),
    ),
    'office-general-subagent',
  ],
  ['one more file', generalRound(LIST, [file('extra.txt', 'x')]), 'office-general-workspace'],
  [
    'a changed seed',
    {
      ...generalRound(LIST),
      after: reading([
        ...GENERAL_SEEDED.slice(0, 2),
        file(GENERAL_NOTE.name, 'changed'),
        file('清单.txt', LIST),
      ]),
    },
    'office-general-seeds',
  ],
  [
    'a missing seed',
    { ...generalRound(LIST), before: reading(GENERAL_SEEDED.slice(1)) },
    'office-general-seeds',
  ],
  ['the wrong order', generalRound('plan.docx\nnotice.docx\n'), 'office-general-list'],
  ['a missing name', generalRound('notice.docx\n'), 'office-general-list'],
  ['one more name', generalRound('notes.txt\nnotice.docx\nplan.docx\n'), 'office-general-list'],
  [
    'another preset',
    generalRound(LIST, [], generalHistory({ preset: 'office-files' })),
    'office-general-preset',
  ],
  [
    'a cancelled turn',
    generalRound(LIST, [], generalHistory({ end: 'cancelled' })),
    'office-general-turn',
  ],
])('rejects the office-general round with %s', (_name, round, code) => {
  expect(() => generalReview(round)).toThrow(exactly(code));
});

it('empties a directory without following links, then reports written', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-reset-'));
  try {
    const [work, outside] = [join(root, 'work'), join(root, 'outside')];
    mkdirSync(join(work, 'nested'), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(outside, 'kept.txt'), 'kept');
    writeFileSync(join(work, 'nested', 'a.txt'), 'a');
    writeFileSync(join(work, 'b.txt'), 'b');
    symlinkSync(outside, join(work, 'linked-dir'));
    symlinkSync(join(outside, 'kept.txt'), join(work, 'linked-file'));
    symlinkSync(outside, join(work, 'nested', 'deeper-link'));
    // The Python program between the closed shell's halves, run here on owned directories only.
    const hole = JSON.stringify('\0');
    const [head = '', tail = ''] = closedWriteScript('\0', '/data/work').split(hole);
    const program = JSON.parse(WORKSPACE_RESET.script.slice(head.length, -tail.length)) as string;

    const run = spawnSync('python3', ['-I', '-c', program, work], { encoding: 'utf8' });

    expect([run.status, run.stdout.trim(), readdirSync(work)]).toEqual([0, 'written', []]);
    expect(readFileSync(join(outside, 'kept.txt'), 'utf8')).toBe('kept');
    expect(WORKSPACE_RESET.code).toBe('office-workspace-reset');
    expect(WORKSPACE_RESET.script.endsWith(tail) && WORKSPACE_RESET.script.startsWith(head)).toBe(
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
