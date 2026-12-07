import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ownedLeftovers } from '../../scripts/vps-lane-remote.mjs';
import {
  CASE_MS,
  dockerCalls,
  expectNoRemoteMutation,
  isLocalImageCall,
  pnpmCalls,
  run,
  summary,
  tools,
  useLanes,
} from './vps-lane-fixture.ts';

const fixture = useLanes();
const EMPTY = { containers: [], volumes: [], networks: [], images: [], labelledImages: [] };
const LEFTOVER = '(the fence would fail; the lane removes nothing)';

it(
  'fence keeps an inspect error with its stderr tail, an unknown kind, and finds an untagged image absent',
  async () => {
    const lane = await fixture();
    await lane.scenario((scenario) => {
      scenario.targets.push(
        { kind: 'image', name: 'dsh-team-image-1' },
        { kind: 'secret', name: 'dsh-team-secret-1' },
      );
      scenario.hostAfter.inspectErrors = {
        'dsh-team-case-1': `${'x'.repeat(100)}${'y'.repeat(200)}`,
      };
    });

    const result = await run(lane, 'absence');
    const after = JSON.parse(
      readFileSync(join(lane.runDir('absence'), 'host-after.json'), 'utf8'),
    ) as { registeredPresent: string[][] };

    expect(result.status).toBe(1);
    expect(after.registeredPresent).toEqual([
      ['container', 'dsh-team-case-1', 'inspect-error', 'y'.repeat(200)],
      ['secret', 'dsh-team-secret-1', 'inspect-error', 'Error: No such secret: dsh-team-secret-1'],
    ]);
  },
  CASE_MS,
);

it(
  'refuses a host holding owned resources before any build, upload or remote write',
  async () => {
    const lane = await fixture();
    await lane.scenario((scenario) => {
      for (const view of [scenario.hostBefore, scenario.hostAfter]) {
        view.volumes.push('dsh-team-leftover');
        view.activeUnits.push('dsh-team-ci-1-run.service loaded active running CI run');
      }
    });

    const result = await run(lane, 'leftover');

    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      `lane:vps: host has owned resources before the run: volumes dsh-team-leftover; activeUnits dsh-team-ci-1-run.service ${LEFTOVER}\n`,
    );
    expect(dockerCalls(lane).filter(isLocalImageCall)).toEqual([]);
    expect(tools(lane, 'scp')).toEqual([]);
    expect(pnpmCalls(lane, 'install')).toBe(false);
    expect(existsSync(lane.runDir('leftover'))).toBe(false);
    expect(existsSync(join(lane.remote, '.local/share/dsh-team/verify'))).toBe(false);
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

it(
  'refuses the run when the remote owned-resource listing fails, never reading it as empty',
  async () => {
    const lane = await fixture();
    await writeFile(join(lane.state, 'ssh-fail'), "100000 'docker' 'volume' 'ls'");

    const result = await run(lane, 'unlisted');

    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      'lane:vps: remote owned-resource check failed: ssh: connect to host giap-vps port 22: Operation timed out\n',
    );
    expect(dockerCalls(lane).filter(isLocalImageCall)).toEqual([]);
    expect(tools(lane, 'scp')).toEqual([]);
    expect(existsSync(lane.runDir('unlisted'))).toBe(false);
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

it(
  'prepare refuses owned resources that appear after the precheck, before unpacking anything',
  async () => {
    const lane = await fixture();
    await lane.scenario((scenario) => {
      scenario.hostUploaded = { ...scenario.hostBefore, volumes: ['dsh-team-leftover'] };
    });

    const result = await run(lane, 'late');
    const { failure, remoteRoot } = summary(lane, 'late');
    const before = JSON.parse(readFileSync(join(remoteRoot, 'host-before.json'), 'utf8')) as {
      ownedInventory: { volumes: string[] };
    };

    expect(result.status).toBe(1);
    expect(failure).toEqual({
      step: 'prepare',
      reason: `vps-lane-remote: host has owned resources before the run: volumes dsh-team-leftover ${LEFTOVER}`,
    });
    expect(before.ownedInventory.volumes).toEqual(['dsh-team-leftover']);
    for (const name of ['source', 'layouts', 'images.json'])
      expect(existsSync(join(remoteRoot, name))).toBe(false);
    expect(pnpmCalls(lane, 'install')).toBe(false);
    expectNoRemoteMutation(lane);
  },
  CASE_MS,
);

it('counts an owned kind that is no list as unreadable, never as empty', () => {
  const owned = { ...EMPTY, activeUnits: 'dsh-team-x' };
  expect(ownedLeftovers({ ownedInventory: owned })).toEqual(['activeUnits unreadable']);
  expect(ownedLeftovers({ ownedInventory: { ...EMPTY, activeUnits: [] } })).toEqual([]);
});
