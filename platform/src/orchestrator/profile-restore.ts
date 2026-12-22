import { isDeepStrictEqual } from 'node:util';
import type { PlatformConfig } from '../config.ts';
import { deleteProfilePackages } from '../db/index.ts';
import type { DatabaseHandle } from '../db/index.ts';
import type { DockerClient } from './client.ts';
import { isTerminalInstance, object, resolvedImageId } from './identity.ts';
import { assertCurrentSnapshot } from './start-identity.ts';
import {
  HomeHelperUnconfirmedError,
  readSeccompPolicy,
  requireAbsent,
  runHomeHelper,
} from './home-helper.ts';
import { readUserHomeVolume } from './volumes.ts';
import { restoreScript } from './profile-sync-scripts.ts';

export interface RestoreUserProfilesInput {
  readonly userId: string;
  readonly config: Pick<PlatformConfig, 'userImage' | 'seccompProfilePath'>;
  readonly signal?: AbortSignal;
}

function assertRestoreMount(helper: Record<string, unknown>, home: string): void {
  const config = object(helper.Config);
  const host = object(helper.HostConfig);
  const mounts = helper.Mounts;
  if (
    config.User !== '1001' ||
    host.NetworkMode !== 'none' ||
    host.Privileged !== false ||
    (host.CapAdd !== null && (!Array.isArray(host.CapAdd) || host.CapAdd.length !== 0)) ||
    !Array.isArray(mounts) ||
    mounts.length !== 1 ||
    object(helper.State).Running !== false
  )
    throw new Error('Unsafe profile restoration helper');
  const mount = object(mounts[0]);
  if (
    mount.Type !== 'volume' ||
    mount.Name !== home ||
    mount.Destination !== '/data/home' ||
    mount.RW !== true
  )
    throw new Error('Unexpected profile restoration mount');
}

function restorationFailure(error: unknown): Error {
  return error instanceof HomeHelperUnconfirmedError
    ? error
    : new Error('Profile restoration failed');
}

/**
 * Runs only in the owner's per-user FIFO; never stops, starts, allocates volumes or writes audits.
 * After success, one transaction rechecks the account and row, deletes all of the user's profile
 * sync records (pending ones too) and makes its one index write: a container-less error row
 * becomes stopped, keeping last_error, so a reset clears the failure hint; any other row is left
 * unchanged.
 */
export async function restoreUserProfiles(
  input: RestoreUserProfilesInput & {
    readonly client: DockerClient;
    readonly database: DatabaseHandle;
  },
): Promise<void> {
  try {
    const { userId, database, config } = input;
    const deadline = AbortSignal.timeout(60_000);
    const signal =
      input.signal === undefined ? deadline : AbortSignal.any([input.signal, deadline]);
    signal.throwIfAborted();
    const account = object(database.prepare('SELECT * FROM users WHERE id = ?').get(userId));
    const instance = object(
      database.prepare('SELECT * FROM instances WHERE user_id = ?').get(userId),
    );
    if (!isTerminalInstance(instance.status, instance.container_id)) throw new Error();
    const client: DockerClient = {
      json: (method, path, body, _signal, maxBytes) =>
        input.client.json(method, path, body, method === 'POST' ? deadline : signal, maxBytes),
      logs: (path) => input.client.logs(path, signal),
    };
    const cleanupClient: DockerClient = {
      ...input.client,
      json: (method, path, body, _signal, maxBytes) =>
        input.client.json(method, path, body, AbortSignal.timeout(10_000), maxBytes),
    };
    const name = `dsh-team-u-${userId}`;
    await requireAbsent(client, name);
    const volume = await readUserHomeVolume(client, userId);
    const imageId = resolvedImageId(
      object(await client.json('GET', `/images/${encodeURIComponent(config.userImage)}/json`)).Id,
    );
    const seccomp = await readSeccompPolicy(config.seccompProfilePath, signal);
    const assertCurrent = () => {
      assertCurrentSnapshot(input, account, instance, signal);
    };
    const beforeStart = async (helper: Record<string, unknown>) => {
      assertRestoreMount(helper, `dsh-team-home-${userId}`);
      await requireAbsent(client, name);
      if (!isDeepStrictEqual(await readUserHomeVolume(client, userId), volume)) throw new Error();
      assertCurrent();
    };
    assertCurrent();
    await runHomeHelper(
      {
        client,
        cleanupClient,
        userId,
        home: `dsh-team-home-${userId}`,
        imageId,
        seccomp,
        role: 'profile-reset',
        beforeStart,
      },
      (run) => run(restoreScript()),
    );
    database.transaction(() => {
      assertCurrent();
      deleteProfilePackages(database, userId);
      database
        .prepare(
          "UPDATE instances SET status='stopped' WHERE user_id=? AND status='error' AND container_id IS NULL",
        )
        .run(userId);
    })();
  } catch (error) {
    throw restorationFailure(error);
  }
}
