import type { FastifyInstance } from 'fastify';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { openDatabase, writeProfilePackage } from '../src/db/index.ts';
import {
  createDockerClient,
  createInstanceService,
  PROFILE_INCOMPATIBLE_ERROR,
  PROFILE_UNRECOGNIZED_ERROR,
} from '../src/orchestrator/index.ts';
import { accountStatusFixture } from './account-status-fixture.ts';
import { administrator } from './admin-config-fixture.ts';
import { jsonRequestHeaders, PUBLIC_ORIGIN, SOURCE } from './auth-fixture.ts';
import {
  START_HELPER,
  START_USER,
  startupBarrier,
  startupUnixOwnerFixture,
} from './container-start-fixture.ts';
import { instanceConfig } from './instance-fixture.ts';

it.each(['connected', 'disconnected'] as const)(
  'settles accepted reset and audit before application/database close with a %s HTTP caller',
  async (caller) => {
    const f = await startupUnixOwnerFixture({
      rootPrefix: 'dsh-admin-reset-',
      users: { [START_USER]: 'reset-target@example.test' },
      userImage: 'image:test',
      subnetPool: '172.30.0.0/16',
      transport: { upstreamMode: 'published-loopback', platformContainerName: 'dsh-team-platform' },
    });
    const config = instanceConfig(f.root, {
      ...f.input.config,
      publicUrl: PUBLIC_ORIGIN,
      dockerSocketPath: join(f.root, 'engine.sock'),
    });
    const service = createInstanceService({
      database: f.database,
      config,
      client: createDockerClient(config.dockerSocketPath),
    });
    const gate = startupBarrier();
    let app: FastifyInstance | undefined;
    let closing: Promise<void> | undefined;
    try {
      app = await buildApp(config, f.database, undefined, undefined, service);
      const admin = await administrator(app, f.database);
      f.database
        .prepare("INSERT INTO instances(user_id,status) VALUES (?,'stopped')")
        .run(START_USER);
      f.daemon.overrides.set(`GET /volumes/dsh-team-home-${START_USER}`, {
        status: 200,
        document: { Name: `dsh-team-home-${START_USER}`, Labels: { 'dsh-team.user': START_USER } },
      });
      f.hold((method, path) =>
        method === 'DELETE' && path === `/containers/${START_HELPER}?force=true`
          ? gate.hold()
          : undefined,
      );
      const base = await app.listen({ host: '127.0.0.1', port: 0 });
      const sessions = f.database
        .prepare('SELECT * FROM platform_sessions ORDER BY token_hash')
        .all();
      const controller = new AbortController();
      const pending = fetch(`${base}/_platform/api/admin/instances/${START_USER}/reset-config`, {
        method: 'POST',
        headers: jsonRequestHeaders({ cookie: admin.cookie }),
        body: '{}',
        signal: controller.signal,
      }).then(async (response) => ({ status: response.status, body: await response.text() }));
      const observed = pending.catch((error: unknown) => {
        if (caller === 'disconnected' && error instanceof Error && error.name === 'AbortError')
          return undefined;
        throw error;
      });
      await gate.reached;
      if (caller === 'disconnected') {
        controller.abort();
        expect(await observed).toBeUndefined();
      }
      await expect(service.start(START_USER)).rejects.toThrow('Instance service unavailable');
      let closed = false;
      closing = app.close().then(() => {
        closed = true;
      });
      await setImmediate();
      expect(closed).toBe(false);
      expect(f.database.open).toBe(true);
      gate.release();
      if (caller === 'connected') expect(await observed).toEqual({ status: 204, body: '' });
      await closing;
      expect(f.database.open).toBe(false);
      expect(f.daemon.containers.size).toBe(0);
      const reopened = openDatabase(join(f.root, 'platform.db'));
      try {
        expect(
          reopened
            .prepare(
              "SELECT actor_email,target_email,target,details FROM audit_events WHERE event_type='instance.config-reset'",
            )
            .all(),
        ).toEqual([
          {
            actor_email: admin.user.email,
            target_email: 'reset-target@example.test',
            target: START_USER,
            details: '{}',
          },
        ]);
        expect(
          reopened.prepare('SELECT * FROM platform_sessions ORDER BY token_hash').all(),
        ).toEqual(sessions);
        expect(
          reopened
            .prepare('SELECT status,container_id FROM instances WHERE user_id=?')
            .get(START_USER),
        ).toEqual({ status: 'stopped', container_id: null });
      } finally {
        reopened.close();
      }
    } finally {
      gate.release();
      await closing;
      await app?.close();
      await service.close();
      await f.close();
    }
  },
);

it('reset of a profile-incompatible error row lists it stopped without the hint but with the log', async () => {
  const f = await accountStatusFixture();
  try {
    f.database
      .prepare("INSERT INTO instances(user_id,status,last_error) VALUES (?,'error',?)")
      .run(START_USER, PROFILE_INCOMPATIBLE_ERROR);
    f.daemon.overrides.set(`GET /volumes/dsh-team-home-${START_USER}`, {
      status: 200,
      document: { Name: `dsh-team-home-${START_USER}`, Labels: { 'dsh-team.user': START_USER } },
    });
    const listed = async () => {
      const response = await f.app.inject({
        method: 'GET',
        url: '/_platform/api/admin/instances',
        remoteAddress: SOURCE,
        headers: { cookie: f.admin.cookie },
      });
      expect(response.statusCode).toBe(200);
      const { items } = response.json<{ items: { userId: string }[] }>();
      return items.find((item) => item.userId === START_USER);
    };
    expect(await listed()).toMatchObject({
      status: 'error',
      lastErrorCode: 'profile-incompatible',
    });

    const reset = await f.app.inject({
      method: 'POST',
      url: `/_platform/api/admin/instances/${START_USER}/reset-config`,
      remoteAddress: SOURCE,
      headers: jsonRequestHeaders({ cookie: f.admin.cookie }),
      payload: '{}',
    });

    expect(reset.statusCode).toBe(204);
    expect(await listed()).toMatchObject({
      status: 'stopped',
      lastErrorCode: null,
      lastError: PROFILE_INCOMPATIBLE_ERROR,
    });
    expect(f.daemon.containers.size).toBe(0);
    expect(
      f.database
        .prepare("SELECT target FROM audit_events WHERE event_type='instance.config-reset'")
        .all(),
    ).toEqual([{ target: START_USER }]);
  } finally {
    await f.close();
  }
});

it('reset of a profile-unrecognized error row deletes only that user’s sync records', async () => {
  const f = await accountStatusFixture();
  try {
    const other = 'mnopqrstuvwx';
    const digest = 'd'.repeat(64);
    f.database
      .prepare("INSERT INTO instances(user_id,status,last_error) VALUES (?,'error',?)")
      .run(START_USER, PROFILE_UNRECOGNIZED_ERROR);
    writeProfilePackage(f.database, START_USER, 'office-agents', {
      placedSha256: null,
      skippedSeedSha256: null,
      pendingSeedSha256: digest,
    });
    writeProfilePackage(f.database, other, 'office-agents', {
      placedSha256: digest,
      skippedSeedSha256: digest,
      pendingSeedSha256: null,
    });
    f.daemon.overrides.set(`GET /volumes/dsh-team-home-${START_USER}`, {
      status: 200,
      document: { Name: `dsh-team-home-${START_USER}`, Labels: { 'dsh-team.user': START_USER } },
    });
    const tables = () =>
      Object.fromEntries(
        f.database
          .prepare<[], { name: string }>(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('instances','audit_events','profile_packages')",
          )
          .all()
          .map(({ name }) => [name, f.database.prepare(`SELECT * FROM "${name}"`).all()]),
      );
    const records = (user: string) =>
      f.database.prepare('SELECT * FROM profile_packages WHERE user_id=?').all(user);
    const listed = async () => {
      const response = await f.app.inject({
        method: 'GET',
        url: '/_platform/api/admin/instances',
        remoteAddress: SOURCE,
        headers: { cookie: f.admin.cookie },
      });
      expect(response.statusCode).toBe(200);
      const { items } = response.json<{ items: { userId: string }[] }>();
      return items.find((item) => item.userId === START_USER);
    };
    expect(records(START_USER).length).toBeGreaterThan(1);
    const others = records(other);
    const before = tables();
    const audits = f.database.prepare('SELECT * FROM audit_events').all();
    expect(await listed()).toMatchObject({
      status: 'error',
      lastErrorCode: 'profile-unrecognized',
    });

    const reset = await f.app.inject({
      method: 'POST',
      url: `/_platform/api/admin/instances/${START_USER}/reset-config`,
      remoteAddress: SOURCE,
      headers: jsonRequestHeaders({ cookie: f.admin.cookie }),
      payload: '{}',
    });

    expect(reset.statusCode).toBe(204);
    expect(records(START_USER)).toEqual([]);
    expect(records(other)).toEqual(others);
    expect(tables()).toEqual(before);
    expect(f.database.prepare('SELECT * FROM audit_events').all()).toEqual([
      ...audits,
      expect.objectContaining({ event_type: 'instance.config-reset', target: START_USER }),
    ]);
    expect(await listed()).toMatchObject({
      status: 'stopped',
      lastErrorCode: null,
      lastError: PROFILE_UNRECOGNIZED_ERROR,
    });
  } finally {
    await f.close();
  }
});
