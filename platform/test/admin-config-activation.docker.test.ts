import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { isolatedBrowserRuntime, rescueChrome } from '../../scripts/probe-browser-runtime.mjs';
import { acceptObservation, mappedFlags } from '../../scripts/probe-mapped-host.mjs';
import { inspectAsync, record } from './container-start-docker-fixture.ts';
import { startBrowserPlatform } from './instance-browser-docker-fixture.ts';
import { instanceGatewayFixture, orderedMounts } from './instance-gateway-docker-fixture.ts';
import { configureInstanceModel, registerInstanceUser } from './instance-fixture.ts';
import { waitDockerIdle, withDockerIdleInstance } from './instance-idle-docker-fixture.ts';
import { MANAGED_BOOT_ROSTER } from './managed-boot-roster.ts';
import { runUserImage } from './user-image-fixture.ts';
import { readAgentManifest } from '../src/plugin-catalog/index.ts';

// Default catalog settings: the four required packages are forced on, the office bundle is the employee's.
const REQUIRED_LOCKS = {
  '@dsh-team/office-hints': 'forced-on',
  '@dsh-team/permission-tiers': 'forced-on',
  '@dsh-team/platform-nav': 'forced-on',
  '@dsh-team/zh-locale': 'forced-on',
};
// The fixed insert row beside the platform entry; it carries no config.
const OFFICE_HINTS_ROW = {
  id: 'office-hints',
  name: '/opt/dsh-team/office-hints/index.js',
  disabled: false,
};

it('keeps the running model selector unchanged after save and activates the new exact list and default on administrator restart', async () => {
  isolatedBrowserRuntime();
  await runUserImage(
    'container-start',
    () => undefined,
    undefined,
    async (lifecycle) => {
      const host = 'dsh-team-config-activation.invalid';
      const platform = await startBrowserPlatform(lifecycle, host);
      const { app, database, base, origin } = platform;
      const gateway = instanceGatewayFixture({ base, origin, lifecycle });
      const evidence = resolve('.run/issue79', `activation-${lifecycle.runId}`);
      try {
        await mkdir(evidence, { recursive: true });
        const admin = await registerInstanceUser(base, origin, 'activation-admin@example.test');
        database.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.id);
        const employee = await registerInstanceUser(
          base,
          origin,
          'activation-employee@example.test',
        );
        const ownership = { 'dsh-team.user': employee.id };
        await lifecycle.registerResourceAsync('container', `dsh-team-u-${employee.id}`, ownership);
        for (const name of [`dsh-team-home-${employee.id}`, `dsh-team-work-${employee.id}`])
          await lifecycle.registerResourceAsync('volume', name, ownership);
        const headers = { cookie: admin.cookie, origin, 'content-type': 'application/json' };
        const config = {
          baseURL: 'http://model.invalid/v1',
          models: [{ name: 'alpha' }, { name: 'beta' }],
          defaultModel: 'beta',
        };
        const save = async (models: typeof config.models, defaultModel: string, key = false) => {
          const response = await fetch(`${base}/_platform/api/admin/model-config`, {
            method: 'PUT',
            headers,
            body: JSON.stringify({
              ...config,
              models,
              defaultModel,
              ...(key ? { apiKey: 'activation-fixture-not-provider-key' } : {}),
            }),
          });
          expect(response.status).toBe(200);
          return record(await response.json());
        };
        const identity = () => {
          const row = record(
            database.prepare('SELECT container_id FROM instances WHERE user_id=?').get(employee.id),
          );
          if (typeof row.container_id !== 'string')
            throw new Error('Missing ready activation identity');
          return row.container_id;
        };
        const observedSessions = new Set<string>();
        const newSession = async () => {
          const workspace = await gateway.rpc(employee.cookie, 'workspace/create', {
            request: { path: '/data/work' },
          });
          expect(workspace.created).toBe(false);
          const workspaceId = record(workspace.workspace).workspaceId;
          if (typeof workspaceId !== 'string') throw new Error('Missing seeded workspace');
          const created = await gateway.rpc(employee.cookie, 'session/create', {
            request: { workspaceId, agentPreset: 'standard' },
          });
          if (typeof created.sessionId !== 'string') throw new Error('Missing fresh Session');
          const sessionId = created.sessionId;
          const attached = await gateway.rpc(employee.cookie, 'workspace/create', {
            request: { path: '/data/work' },
          });
          expect(attached).toMatchObject({
            created: false,
            workspace: {
              workspaceId,
              path: '/data/work',
            },
          });
          expect(record(attached.workspace).sessionIds).toContain(sessionId);
          expect(observedSessions.has(sessionId)).toBe(false);
          observedSessions.add(sessionId);
          const history = await gateway.history(employee.cookie, sessionId);
          expect(
            history.some((value) => record(record(value).event).type === 'model/selection'),
          ).toBe(false);
          return sessionId;
        };
        const observe = async (
          label: string,
          models: string,
          expectedDefault: string,
          sessionId: string,
        ) => {
          const profile = await mkdtemp(join(tmpdir(), 'dsh-team-activation-browser-'));
          const receiptFile = join(profile, 'chrome.receipt.json');
          try {
            const observation = await acceptObservation({
              origin,
              cookie: employee.cookie,
              expectedHost: host,
              extraFlags: mappedFlags(host),
              composition: true,
              expectedRoster: MANAGED_BOOT_ROSTER,
              runtime: isolatedBrowserRuntime(lifecycle.runId),
              profile: join(profile, 'profile'),
              receiptFile,
              screenshot: join(evidence, `${label}.png`),
              browserMs: 30_000,
              workspace: { available: true, workBound: true },
              preserveModels: models,
              expectedDefault,
              preserveSessionId: sessionId,
            });
            await writeFile(join(evidence, `${label}.json`), JSON.stringify(observation, null, 2));
            expect(observation.accepted).toBe(true);
            expect(observation.reload?.accepted).toBe(true);
            expect(observation.consoleErrors).toEqual([]);
            expect(observation.sessionAddressObserved).toBe(true);
            expect(observation.preservation).toMatchObject({
              sessionId,
              exactModels: models.split(','),
              defaultModel: expectedDefault,
              selected: models.split(','),
              modelSend: false,
            });
          } finally {
            await rescueChrome(receiptFile);
            await rm(profile, { recursive: true, force: true });
          }
        };

        const observeAdministrator = async () => {
          const profile = await mkdtemp(join(tmpdir(), 'dsh-team-activation-admin-browser-'));
          const receiptFile = join(profile, 'chrome.receipt.json');
          try {
            const observation = await acceptObservation({
              origin,
              cookie: admin.cookie,
              expectedHost: host,
              extraFlags: mappedFlags(host),
              composition: true,
              expectedRoster: MANAGED_BOOT_ROSTER,
              runtime: isolatedBrowserRuntime(lifecycle.runId),
              profile: join(profile, 'profile'),
              receiptFile,
              screenshot: join(evidence, 'administrator.png'),
              browserMs: 30_000,
              workspace: { available: true, workBound: true },
              platformNav: 'admin',
            });
            await writeFile(
              join(evidence, 'administrator.json'),
              JSON.stringify(observation, null, 2),
            );
            expect(observation.accepted).toBe(true);
            expect(observation.reload?.accepted).toBe(true);
            expect(observation.consoleErrors).toEqual([]);
            const link = { target: null, visible: true, contained: true, labelFits: true };
            expect(observation.platformNav?.wide).toEqual([
              { ...link, href: '/_platform/account', text: '账号设置', label: null },
              { ...link, href: '/_platform/admin', text: '管理后台', label: null },
            ]);
            expect(observation.platformNav?.rail).toEqual([
              { ...link, href: '/_platform/account', text: '', label: '账号设置' },
              { ...link, href: '/_platform/admin', text: '', label: '管理后台' },
            ]);
            expect(observation.platformNav?.cordis).toBe('absent');
            expect(observation.platformNav?.destination).toEqual({
              path: '/_platform/admin',
              search: '',
              heading: '账号管理',
              workbench: { href: '/', text: '返回工作台', visible: true },
            });
          } finally {
            await rescueChrome(receiptFile);
            await rm(profile, { recursive: true, force: true });
          }
        };

        expect(await save(config.models, config.defaultModel, true)).toEqual({
          ...config,
          apiKeyConfigured: true,
          runningInstances: 0,
        });
        expect(await gateway.state(employee.cookie, true)).toEqual({
          status: 'starting',
          reason: 'starting',
        });
        await gateway.ready(employee.cookie);
        const firstId = identity();
        const firstSession = await newSession();
        await observe('before-save', 'alpha,beta', 'beta', firstSession);
        const before = await inspectAsync(lifecycle, firstId);
        const overlay = join(lifecycle.overlayDirectory, `${employee.id}.patch.yml`);
        const bytes = await readFile(overlay);
        const inode = (await stat(overlay)).ino;
        const models = [...config.models, { name: 'gamma' }];

        expect(await save(models, 'gamma')).toEqual({
          ...config,
          models,
          defaultModel: 'gamma',
          apiKeyConfigured: true,
          runningInstances: 1,
        });

        expect(identity()).toBe(firstId);
        expect(record((await inspectAsync(lifecycle, firstId)).State).StartedAt).toBe(
          record(before.State).StartedAt,
        );
        expect(await readFile(overlay)).toEqual(bytes);
        expect((await stat(overlay)).ino).toBe(inode);
        await observe('saved-not-restarted', 'alpha,beta', 'beta', firstSession);
        const restarted = await fetch(
          `${base}/_platform/api/admin/instances/${employee.id}/restart`,
          {
            method: 'POST',
            headers,
            body: '{}',
          },
        );
        expect(restarted.status).toBe(200);
        expect(await restarted.json()).toEqual({
          userId: employee.id,
          status: 'starting',
          reason: 'starting',
        });
        await gateway.ready(employee.cookie);
        const secondId = identity();
        expect(secondId).not.toBe(firstId);
        const after = await inspectAsync(lifecycle, secondId);
        expect(record(after.State).Running).toBe(true);
        expect(orderedMounts(after.Mounts)).toEqual(orderedMounts(before.Mounts));
        await observe('restarted', 'alpha,beta,gamma', 'gamma', await newSession());
        const fixedRows = async (userId: string) => {
          const text = await readFile(
            join(lifecycle.overlayDirectory, `${userId}.patch.yml`),
            'utf8',
          );
          const rows: unknown = JSON.parse(text);
          if (!Array.isArray(rows)) throw new Error('Managed overlay is not a row list');
          const inserts: unknown[] = rows.flatMap((row: unknown) => {
            const inserted = record(row).insert;
            if (!Array.isArray(inserted)) return [];
            const entries: readonly unknown[] = inserted;
            return entries;
          });
          return inserts.filter((row) => {
            const id = record(row).id;
            return id === 'platform-nav' || id === 'office-hints';
          });
        };
        expect(await fixedRows(employee.id)).toEqual([
          {
            id: 'platform-nav',
            name: '/opt/dsh-team/platform-nav/index.js',
            disabled: false,
            config: { admin: false, pluginCatalog: REQUIRED_LOCKS, disabledAgents: [] },
          },
          OFFICE_HINTS_ROW,
        ]);
        // The administrator's own instance carries the console flag from its launch-time role.
        const adminOwnership = { 'dsh-team.user': admin.id };
        await lifecycle.registerResourceAsync(
          'container',
          `dsh-team-u-${admin.id}`,
          adminOwnership,
        );
        for (const name of [`dsh-team-home-${admin.id}`, `dsh-team-work-${admin.id}`])
          await lifecycle.registerResourceAsync('volume', name, adminOwnership);
        expect(await gateway.state(admin.cookie, true)).toEqual({
          status: 'starting',
          reason: 'starting',
        });
        await gateway.ready(admin.cookie);
        expect(await fixedRows(admin.id)).toEqual([
          {
            id: 'platform-nav',
            name: '/opt/dsh-team/platform-nav/index.js',
            disabled: false,
            config: { admin: true, pluginCatalog: REQUIRED_LOCKS, disabledAgents: [] },
          },
          OFFICE_HINTS_ROW,
        ]);
        await observeAdministrator();
        return secondId;
      } finally {
        gateway.close();
        await app.close();
      }
    },
  );
});

it('keeps the running overlay when an Agent is saved disabled and drops it from the preset list on administrator restart', async () => {
  await runUserImage(
    'container-start',
    () => undefined,
    undefined,
    async (lifecycle) => {
      const { app, database, base, origin } = await startBrowserPlatform(
        lifecycle,
        'dsh-team-agent-activation.invalid',
      );
      const gateway = instanceGatewayFixture({ base, origin, lifecycle });
      try {
        // No model request is sent: this config only admits ordinary instance startup.
        configureInstanceModel(database);
        const admin = await registerInstanceUser(base, origin, 'agent-admin@example.test');
        database.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.id);
        const employee = await registerInstanceUser(base, origin, 'agent-employee@example.test');
        const ownership = { 'dsh-team.user': employee.id };
        await lifecycle.registerResourceAsync('container', `dsh-team-u-${employee.id}`, ownership);
        for (const name of [`dsh-team-home-${employee.id}`, `dsh-team-work-${employee.id}`])
          await lifecycle.registerResourceAsync('volume', name, ownership);
        const headers = { cookie: admin.cookie, origin, 'content-type': 'application/json' };
        const presetIds = async () => {
          const listed = await gateway.rpc(employee.cookie, 'agentPresets/list', {});
          if (!Array.isArray(listed.presets)) throw new Error('Missing native preset selector');
          return listed.presets.map((value: unknown) => record(value).id);
        };
        const overlay = join(lifecycle.overlayDirectory, `${employee.id}.patch.yml`);
        const overlayRows = async () => {
          const rows: unknown = JSON.parse(await readFile(overlay, 'utf8'));
          if (!Array.isArray(rows)) throw new Error('Managed overlay is not a row list');
          return rows.map((row: unknown) => record(row));
        };
        const disabledAgents = (rows: readonly Record<string, unknown>[]) =>
          rows
            .flatMap((row) => {
              const inserted = row.insert;
              if (!Array.isArray(inserted)) return [];
              const entries: readonly unknown[] = inserted;
              return entries.map((entry) => record(entry));
            })
            .filter((entry) => entry.id === 'platform-nav')
            .map((entry) => record(entry.config).disabledAgents);
        expect(await gateway.state(employee.cookie, true)).toEqual({
          status: 'starting',
          reason: 'starting',
        });
        await gateway.ready(employee.cookie);
        expect(await presetIds()).toContain('office-slides');
        const bytes = await readFile(overlay);
        const inode = (await stat(overlay)).ino;
        expect(disabledAgents(await overlayRows())).toEqual([[]]);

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
        expect(record(await saved.json()).runningInstances).toBe(1);
        expect(await readFile(overlay)).toEqual(bytes);
        expect((await stat(overlay)).ino).toBe(inode);
        const restarted = await fetch(
          `${base}/_platform/api/admin/instances/${employee.id}/restart`,
          { method: 'POST', headers, body: '{}' },
        );
        expect(restarted.status).toBe(200);
        await gateway.ready(employee.cookie);

        const rows = await overlayRows();
        expect(rows).toContainEqual({ id: 'preset-office-slides', disabled: true });
        expect(disabledAgents(rows)).toEqual([['office-slides']]);
        const presets = await presetIds();
        expect(presets).not.toContain('office-slides');
        expect(presets).toContain('office-general');
        const created = await gateway.rpc(employee.cookie, 'session/create', {
          request: { cwd: '/data/work' },
        });
        expect(typeof created.sessionId).toBe('string');
        return employee.id;
      } finally {
        gateway.close();
        await app.close();
      }
    },
  );
});

it('lets the same real held Agent turn finish after model configuration is saved', async () => {
  await withDockerIdleInstance(async (f) => {
    const admin = await registerInstanceUser(
      f.base,
      f.origin,
      'activation-task-admin@example.test',
    );
    f.database.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.id);
    const created = await f.rpc('session/create', {
      request: { cwd: '/data/work', agentPreset: 'standard' },
    });
    if (typeof created.sessionId !== 'string') throw new Error('Missing real held Session');
    const sessionId = created.sessionId;
    const nonce = randomUUID();
    await f.control({ op: 'adopt', sessionId });
    const idle = async () => {
      const items = (await f.rpc('session/list', { _request: {} })).items;
      if (!Array.isArray(items)) throw new Error('Missing real Session inventory');
      return items.some((value: unknown) => {
        const row = record(value);
        return row.sessionId === sessionId && row.running === false;
      });
    };
    await waitDockerIdle(idle);
    const held = async () => {
      const holds = (await f.control({ op: 'status' })).holds;
      if (!Array.isArray(holds)) throw new Error('Missing owned turn receipts');
      const entries: readonly unknown[] = holds;
      return entries.find((value) => record(value).nonce === nonce);
    };
    let released = false;
    try {
      await f.control({ op: 'hold', sessionId, nonce });
      await waitDockerIdle(async () => {
        const entered = await held();
        return entered !== undefined && record(entered).entered === true;
      });
      expect(await idle()).toBe(false);
      const active = { nonce, sessionId, entered: true, completed: false, aborted: false };
      expect(await held()).toEqual(active);
      const before = await inspectAsync(f.lifecycle, f.containerId);
      const response = await fetch(`${f.base}/_platform/api/admin/model-config`, {
        method: 'PUT',
        headers: { cookie: admin.cookie, origin: f.origin, 'content-type': 'application/json' },
        body: JSON.stringify({
          baseURL: 'http://model.invalid/v1',
          models: [{ name: 'owned' }, { name: 'added' }],
          defaultModel: 'added',
        }),
      });
      expect(response.status).toBe(200);
      expect(record(await response.json()).runningInstances).toBe(1);
      expect(await held()).toEqual(active);
      expect(await idle()).toBe(false);
      expect(record((await inspectAsync(f.lifecycle, f.containerId)).State).StartedAt).toBe(
        record(before.State).StartedAt,
      );

      await f.control({ op: 'release', nonce });
      released = true;
      await waitDockerIdle(idle);

      const completed = { ...active, completed: true };
      expect(await held()).toEqual(completed);
      const status = await f.control({ op: 'status' });
      expect(status.externalModelCalls).toBe(0);
      if (!Array.isArray(status.audit)) throw new Error('Missing genuine Agent turn audit');
      const events = status.audit
        .map((value: unknown) => record(value))
        .filter((event) => event.sessionId === sessionId);
      const start = events.findLast((event) => event.type === 'turn/start');
      const end = events.findLast((event) => event.type === 'turn/end');
      expect(end).toMatchObject({ data: { reason: { kind: 'completed' } } });
      expect(end?.seq).toBeGreaterThan(Number(start?.seq));
      const evidence = resolve('.run/issue79', `held-task-${f.lifecycle.runId}.json`);
      await mkdir(resolve('.run/issue79'), { recursive: true });
      await writeFile(
        evidence,
        JSON.stringify(
          {
            active,
            completed,
            startSequence: start?.seq,
            endSequence: end?.seq,
            externalModelCalls: status.externalModelCalls,
          },
          null,
          2,
        ),
      );
    } finally {
      if (!released) await f.control({ op: 'release', nonce });
    }
  });
});
