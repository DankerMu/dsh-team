import { expect, it } from 'vitest';
import { record } from './container-start-docker-fixture.ts';
import { startBrowserPlatform } from './instance-browser-docker-fixture.ts';
import { instanceGatewayFixture } from './instance-gateway-docker-fixture.ts';
import { configureInstanceModel, registerInstanceUser } from './instance-fixture.ts';
import { waitDockerIdle } from './instance-idle-docker-fixture.ts';
import { runUserImage } from './user-image-fixture.ts';
import { readAgentManifest } from '../src/plugin-catalog/index.ts';

// The employee profile patch DSH's `settings/update` writes (11.1(b), design fact check 1).
const READ_PROFILE = `import { readFileSync } from 'node:fs';
let text = null;
try { text = readFileSync('/data/home/profiles/web/cordis.patch.yml'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
process.stdout.write(JSON.stringify({ base64: text === null ? null : text.toString('base64') }));`;

interface Observed {
  /** Profile patch bytes after `settings/update`, then after the administrator restart. */
  readonly before: string;
  readonly after: string | null;
  readonly audits: readonly Record<string, unknown>[];
  /** The preset a new Session without `agentPreset` is bound to after the restart. */
  readonly bound: unknown;
  readonly employee: { readonly id: string; readonly email: string };
}

/**
 * Through the real platform and orchestrator: every agent enabled and the office bundle the
 * employee's, so the overlay carries no registry row and `settings/update` is accepted (#807).
 * The employee sets `personalDefault`; the administrator disables office-slides and restarts.
 */
async function disableAfterPersonalDefault(label: string, personalDefault: string) {
  let observed: Observed | undefined;
  await runUserImage(
    'container-start',
    () => undefined,
    undefined,
    async (lifecycle) => {
      const { app, database, base, origin } = await startBrowserPlatform(
        lifecycle,
        `dsh-team-default-${label}.invalid`,
      );
      const gateway = instanceGatewayFixture({ base, origin, lifecycle });
      try {
        configureInstanceModel(database);
        const admin = await registerInstanceUser(
          base,
          origin,
          `default-${label}-admin@example.test`,
        );
        database.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.id);
        const email = `default-${label}-employee@example.test`;
        const employee = await registerInstanceUser(base, origin, email);
        const ownership = { 'dsh-team.user': employee.id };
        await lifecycle.registerResourceAsync('container', `dsh-team-u-${employee.id}`, ownership);
        for (const name of [`dsh-team-home-${employee.id}`, `dsh-team-work-${employee.id}`])
          await lifecycle.registerResourceAsync('volume', name, ownership);
        const headers = { cookie: admin.cookie, origin, 'content-type': 'application/json' };
        const containerId = () => {
          const row = record(
            database.prepare('SELECT container_id FROM instances WHERE user_id=?').get(employee.id),
          );
          if (typeof row.container_id !== 'string') throw new Error('Missing ready instance');
          return row.container_id;
        };
        // gateway.exec reads the volume file as uid 1001 inside the employee's current container.
        const profile = async () => {
          const read = record(JSON.parse(await gateway.exec(containerId(), READ_PROFILE)));
          return typeof read.base64 === 'string'
            ? Buffer.from(read.base64, 'base64').toString('utf8')
            : null;
        };

        expect(await gateway.state(employee.cookie, true)).toEqual({
          status: 'starting',
          reason: 'starting',
        });
        await gateway.ready(employee.cookie);
        // The settings service resolves with no value, so only the envelope's ok is asserted.
        const updated = await gateway.rpcResult(employee.cookie, 'settings/update', {
          ns: 'agent-preset-registry',
          patch: { selectedDefault: personalDefault },
        });
        expect(updated.ok).toBe(true);
        // The editor's write may land after the answer; wait until the profile holds the default.
        let before = '';
        await waitDockerIdle(async () => {
          before = (await profile()) ?? '';
          return before.includes(`selectedDefault: ${personalDefault}\n`);
        });

        const saved = await fetch(`${base}/_platform/api/admin/agent-catalog`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({
            entries: readAgentManifest().agents.map(({ id }) => ({
              id,
              enabled: id !== 'office-slides',
            })),
          }),
        });
        expect(saved.status).toBe(200);
        const restarted = await fetch(
          `${base}/_platform/api/admin/instances/${employee.id}/restart`,
          { method: 'POST', headers, body: '{}' },
        );
        expect(restarted.status).toBe(200);
        await gateway.ready(employee.cookie);

        const after = await profile();
        const audit = await fetch(
          `${base}/_platform/api/admin/audit-events?eventType=instance.agent-default-cleared`,
          { headers: { cookie: admin.cookie } },
        );
        expect(audit.status).toBe(200);
        const items = record(await audit.json()).items;
        if (!Array.isArray(items)) throw new Error('Missing audit items');
        // No agentPreset: DSH binds the personal default, else the deployment default.
        const created = await gateway.rpc(employee.cookie, 'session/create', {
          request: { cwd: '/data/work' },
        });
        if (typeof created.sessionId !== 'string') throw new Error('Missing new Session');
        const projections = await gateway.rpc(employee.cookie, 'session/projections', {
          request: { sessionId: created.sessionId },
        });
        observed = {
          before,
          after,
          audits: items.map((item: unknown) => record(item)),
          bound: record(projections.values).agentPreset,
          employee: { id: employee.id, email },
        };
        return employee.id;
      } finally {
        gateway.close();
        await app.close();
      }
    },
  );
  if (observed === undefined) throw new Error('Scenario produced no observation');
  return observed;
}

it('clears a personal default naming the disabled agent once, audits it and binds office-general', async () => {
  const { before, after, audits, bound, employee } = await disableAfterPersonalDefault(
    'cleared',
    'office-slides',
  );

  // The editor's row keeps the inherited `default`, so only the selectedDefault line goes.
  expect(before).toContain('default: office-general\n');
  const line = /^ +selectedDefault: office-slides\n/m;
  expect(before.split(line)).toHaveLength(2);
  expect(after).toBe(before.replace(line, ''));
  expect(audits).toHaveLength(1);
  expect(audits[0]).toMatchObject({
    type: 'instance.agent-default-cleared',
    actorEmail: null,
    targetEmail: employee.email,
    target: employee.id,
  });
  expect(audits[0]?.details).toEqual({ agent: 'office-slides' });
  expect(bound).toBe('office-general');
});

it('leaves a personal default naming an enabled agent byte for byte and writes no audit', async () => {
  const { before, after, audits, bound } = await disableAfterPersonalDefault('kept', 'office-data');

  expect(after).toBe(before);
  expect(audits).toEqual([]);
  expect(bound).toBe('office-data');
});
