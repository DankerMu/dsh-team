import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import type { DockerCommand } from './docker-command.ts';
import {
  assertOfficeLibrariesReadback,
  officeLibrariesReadback as accepted,
  officeLibrariesScript,
  libraryRejections,
} from './office-libraries-fixture.ts';
import { runUserImage } from './user-image-fixture.ts';

const { openpyxl, pandas, pptx, wheels, pip } = accepted;
const imageId = `sha256:${'d'.repeat(64)}`;

/** Substitute daemon boundary for one offline probe with a chosen exit status and stdout. */
function daemon(exit: string, stdout: string) {
  const owned = new Map<string, string>();
  const created: (readonly string[])[] = [];
  const replies: Record<string, string> = {
    ...{ version: '28.0.0', start: '', wait: exit, logs: stdout, '{{.Id}}': imageId },
    ...{ '{{.HostConfig.NetworkMode}}': 'none', '{{.Config.User}}': 'dsh' },
  };
  const command: DockerCommand = (args) => {
    const [operation = '', subcommand] = args;
    const name = args.at(-1) ?? '';
    const after = (flag: string) => args[args.indexOf(flag) + 1] ?? '';
    if (operation === 'create') created.push(args);
    if (operation === 'build' || operation === 'create')
      owned.set(after(operation === 'build' ? '--tag' : '--name'), after('--label').slice(18));
    else if (subcommand === 'rm') owned.delete(name);
    else if (subcommand === 'inspect' && !owned.has(name)) {
      const stderr = `Error response from daemon: No such ${operation}: ${name}\n`;
      return { status: 1, stdout: '', stderr };
    }
    const reply = replies[args[3] ?? ''] ?? replies[operation] ?? owned.get(name) ?? '';
    return { status: 0, stdout: reply, stderr: '' };
  };
  return { command, created, owned };
}

it('runs the probe script offline, accepts its exact readback and cleans up', () => {
  const { command, created, owned } = daemon('0', JSON.stringify(accepted));

  runUserImage('office-libraries', assertOfficeLibrariesReadback, command);

  expect(created.map((args) => args.slice(0, 3))).toEqual([['create', '--network', 'none']]);
  expect(created[0]?.slice(-4)).toEqual(['python3', '-c', officeLibrariesScript, 'fresh']);
  expect([...owned]).toEqual([]);
});

it('reports the JSON of a probe that exits nonzero and cleans up', () => {
  const stdout = `{"errors": {"pptx": {"error": ["No module named 'pptx'"]}}}`;
  const { command, owned } = daemon('1', stdout);

  expect(() => runUserImage('office-libraries', () => undefined, command)).toThrow(
    `office-libraries container exited 1:\n${stdout}`,
  );
  expect([...owned]).toEqual([]);
});

it.each([
  ['a root probe', { effectiveUid: 0 }],
  ['an altered cell', { openpyxl: { ...openpyxl, rows: [['部门', '金额']] } }],
  ['an unreferenced chart part', { openpyxl: { ...openpyxl, referencedCharts: [] } }],
  ['another numpy', { pandas: { ...pandas, versions: { pandas: '1.5.3', numpy: '1.24.3' } } }],
  ['a lost merged row', { pandas: { ...pandas, merged: pandas.merged.slice(0, -1) } }],
  ['a missing slide', { pptx: pptx.slice(1) }],
  ['a group-writable file', { wheels: { ...wheels, owners: ['0:0 -rw-rw-r--'] } }],
  ['a successful rename', { wheels: { ...wheels, denied: [13, 13, 13, 13, 13, 0] } }],
  ['a pip command', { pip: { ...pip, commands: [null, '/usr/bin/pip3'] } }],
  ['a usable pip module', { pip: { ...pip, module: [0, ''] } }],
  ['a section error', { errors: { pptx: { status: 1, error: [] } } }],
])('rejects %s', (_name, invalid) => {
  const stdout = JSON.stringify({ ...accepted, ...invalid });

  expect(() => {
    assertOfficeLibrariesReadback(stdout);
  }).toThrow('Offline office library readback must match exactly');
});

// BuildKit echoes Dockerfile text to stderr, so a literal there would match without the failure.
it.each(libraryRejections)(
  'changes exactly one input and spells out no expected message when %s',
  (_name, change, expected) => {
    const copy = mkdtempSync(join(tmpdir(), 'dsh-team-test-libraries-'));
    const source = fileURLToPath(new URL('../../images/dsh-user', import.meta.url));
    const read = (root: string) =>
      ['Dockerfile', 'python-requirements.txt'].map((name) => readFileSync(join(root, name)));
    try {
      cpSync(source, copy, { recursive: true });

      change(copy);

      const original = read(source);
      expect(read(copy).filter((bytes, i) => !bytes.equals(original[i] ?? bytes))).toHaveLength(1);
      expect(Buffer.concat(read(copy)).includes(expected)).toBe(false);
      expect(() => {
        change(copy);
      }).toThrow('copy must contain exactly one');
    } finally {
      rmSync(copy, { recursive: true });
    }
  },
);
