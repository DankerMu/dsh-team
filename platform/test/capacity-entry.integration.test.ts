import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { registerCapacityCase, checkCapacityScript, reviewedScript } from './capacity-entry.ts';
import { admitOfflineHost, type OfflineBoundary } from './offline-deployment-fixture.ts';
import { useOfflineLanes } from './vps-lane-offline-fixture.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const head = 'a'.repeat(40);
const old = head.slice(0, 12) + 'b'.repeat(28);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function staging(selection: unknown) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-capacity-entry-'));
  roots.push(root);
  const pkg = join(root, 'packages', head.slice(0, 12));
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(root, 'packages.json'), JSON.stringify({ new: pkg, old: null }));
  const lane = JSON.stringify({
    head,
    label: 'paid',
    packages: { new: head.slice(0, 12), old: null },
    capacity: selection,
  });
  writeFileSync(join(root, 'lane.json'), lane);
  writeFileSync(join(root, 'hashes.json'), JSON.stringify({ 'lane.json': hash(lane) }));
  const environment = {
    DSH_TEAM_OFFLINE_PACKAGES: join(root, 'packages.json'),
    DSH_TEAM_REVIEWED_HEAD: head,
    DMXAPI_KEY: randomUUID(),
  };
  return { root, pkg, environment };
}

it.each(['ordinary', 'invalid', 'wrong-head', 'tampered', 'selected'])(
  'executes the real case registration gate before any work for %s',
  async (mode) => {
    const { root, environment } = staging(
      mode === 'ordinary' ? undefined : mode === 'invalid' ? 'true' : true,
    );
    if (mode === 'wrong-head') environment.DSH_TEAM_REVIEWED_HEAD = old;
    if (mode === 'tampered') writeFileSync(join(root, 'lane.json'), '{}');
    const calls: string[] = [];
    const boundary: Partial<OfflineBoundary> = {
      uid: () => {
        calls.push('admission');
        return 0;
      },
    };
    const register = (skip: boolean) => (_title: string, execute: () => Promise<void>) => {
      calls.push(skip ? 'skipped' : 'selected');
      return skip ? Promise.resolve() : execute();
    };
    const action = async () => {
      await registerCapacityCase(register, environment, boundary);
    };
    if (mode === 'selected') {
      await expect(action()).rejects.toThrow('uid 1000');
      expect(calls).toEqual(['selected', 'admission']);
    } else if (mode === 'ordinary') {
      await action();
      expect(calls).toEqual(['skipped']);
    } else {
      await expect(action()).rejects.toThrow();
      expect(calls).toEqual([]);
    }
  },
);
const fixture = useOfflineLanes();
it('checks the actual assembled script against exact Git objects in both package and deployment', async () => {
  const entry = "import { read } from './capacity-interface.mjs';\nexport const result = read();\n";
  const helper = 'const read = () => 4;\nexport { read };\n';
  const lane = await fixture({
    files: { 'scripts/capacity.mjs': entry, 'scripts/capacity-interface.mjs': helper },
  });
  writeFileSync(join(lane.repo, 'scripts/capacity-interface.mjs'), 'different checkout');
  const expected = reviewedScript(lane.repo, lane.sha);
  const bytes = 'const read = () => 4;\nexport const result = read();\n';
  expect(expected.toString()).toBe(bytes);
  const { pkg } = staging(true);
  mkdirSync(join(pkg, 'scripts'));
  const file = join(pkg, 'scripts/capacity.mjs');
  writeFileSync(file, bytes);
  checkCapacityScript(pkg, expected);
  writeFileSync(file, bytes + '// stale');
  expect(() => {
    checkCapacityScript(pkg, expected);
  }).toThrow('script-mismatch');
  expect(() => reviewedScript(lane.repo, old)).toThrow();
});

it.each([
  [head, head],
  [head, old],
  [old, head],
  [old, old],
])(
  'requires both package image labels to match the whole selected commit %#',
  async (platform, user) => {
    const { environment, pkg } = staging(true);
    const labels = [platform, user, head];
    const roles = ['platform', 'user', 'documentserver'];
    const configs = labels.map((sha) =>
      JSON.stringify({ config: { Labels: { 'dsh-team.source-sha': sha } } }),
    );
    const rows = roles.map(
      (role, i) =>
        '    ' +
        JSON.stringify({
          role,
          archive: 'images/' + role + '.tar',
          tag: 'dsh-team-' + role + ':' + head.slice(0, 12),
          manifest: 'sha256:' + '0'.repeat(64),
          config: 'sha256:' + hash(configs[i] ?? ''),
        })
          .replaceAll('":', '": ')
          .replaceAll(',"', ', "'),
    );
    writeFileSync(join(pkg, 'images.json'), '{\n  "images": [\n' + rows.join(',\n') + '\n  ]\n}\n');
    const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });
    let started = false;
    const host = await admitOfflineHost({
      environment,
      uid: () => 1000,
      lock: () => Promise.resolve(() => Promise.resolve()),
      docker: (args) => {
        const [kind, op] = args;
        if (kind === 'compose' && op === 'version') return ok('2.33.1');
        if (kind === 'info') return ok('/data');
        return {
          status: 1,
          stdout: '[]',
          stderr: 'Error: No such ' + String(kind) + ': ' + String(args.at(-1)),
        };
      },
      run: (program, args) => {
        if (program === 'df')
          return ok('Filesystem size used available\n/data 60000000 1000 40000000 34% /\n');
        if (program === 'tar') return ok(configs[args[1]?.endsWith('platform.tar') ? 0 : 1] ?? '');
        throw Error('unexpected command');
      },
      execute: () => {
        started = true;
        return Promise.reject(Error('unexpected install'));
      },
    });
    try {
      const action = host.registerPackageImages(pkg, head);
      if (platform === head && user === head) expect(await action).toHaveLength(3);
      else await expect(action).rejects.toThrow('source mismatch');
      expect(started).toBe(false);
    } finally {
      await host.cleanup();
    }
  },
);
