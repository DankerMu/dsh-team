import { randomUUID } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createCliWorkspace, removeCliWorkspace, runPty } from './cli-process-fixture.ts';
import type { CliWorkspace } from './cli-process-fixture.ts';
import { isolateCapacityPort } from './offline-deployment-fixture.ts';

const dirs: CliWorkspace[] = [];
function workspace() {
  const w = createCliWorkspace();
  dirs.push(w);
  return w;
}
afterEach(() => {
  for (const w of dirs.splice(0)) removeCliWorkspace(w);
});

it.each([0, -1, 5.5, 900001])(
  'rejects unsupported capacity deadlines before spawning (%s)',
  (capacityMs) => {
    expect(() => runPty(workspace(), { capacityMs })).toThrow('Invalid capacity PTY bound');
  },
);

it('refuses to send credentials to an echoing capacity process', () => {
  const secret = randomUUID();
  const command = [
    process.execPath,
    '-e',
    `
  process.stdout.write('Administrator email: ');
  process.stdin.once('data',()=>process.exit(0));
 `,
  ];
  expect(() =>
    runPty(workspace(), {
      command,
      args: [],
      capacityMs: 3000,
      actions: [{ prompt: 'Administrator email: ', text: secret }],
      secrets: [secret],
    }),
  ).toThrow('PTY');
});
it('limits a stalled capacity driver independently of the ordinary administrator deadline', () => {
  const command = [process.execPath, '-e', 'setTimeout(()=>process.exit(0),2000)'];
  expect(() => runPty(workspace(), { command, args: [], capacityMs: 300 })).toThrow('PTY');
}, 10000);

it('passes both credentials only through a non-echoing terminal and restores the mode', () => {
  const email = randomUUID(),
    password = randomUUID();
  const command = [
    process.execPath,
    '--input-type=module',
    '-e',
    `
   import {readCredentials} from '${new URL('../../scripts/capacity.mjs', import.meta.url).href}';
   const input=await readCredentials(process.stdin,process.stderr,new AbortController().signal);
   if(!input.email||!input.password)throw Error();
   process.stdout.write('OK\\n');
 `,
  ];
  const answer = runPty(workspace(), {
    command,
    args: [],
    capacityMs: 5000,
    actions: [
      { prompt: 'Administrator email: ', text: email },
      { prompt: 'Administrator password: ', text: password },
    ],
    secrets: [email, password],
  });
  expect(answer).toMatchObject({
    exitCode: 0,
    modeRestored: true,
    leakedInput: false,
    echoDuring: [false, false],
    output: 'Administrator email: \nAdministrator password: \nOK\n',
  });
});
it('binds just the installed capacity copy of the platform to loopback and rejects changed templates', () => {
  const file = join(workspace().directory, 'compose.yml');
  copyFileSync(new URL('../../deploy/compose.yml', import.meta.url), file);
  const original = readFileSync(file, 'utf8');
  isolateCapacityPort(file);
  const installed = readFileSync(file, 'utf8');
  expect(installed).toContain('"127.0.0.1:${PLATFORM_PORT:?}:${PLATFORM_PORT:?}"');
  expect(installed.replace('127.0.0.1:${PLATFORM_PORT:?}', '${PLATFORM_PORT:?}')).toBe(original);
  expect(() => {
    isolateCapacityPort(file);
  }).toThrow();
  writeFileSync(file, original + original);
  expect(() => {
    isolateCapacityPort(file);
  }).toThrow();
});
