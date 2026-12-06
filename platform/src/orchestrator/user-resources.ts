import type { DatabaseHandle } from '../db/index.ts';
import { removeManagedConfig } from '../managed-config/index.ts';
import { DockerHttpError } from './client.ts';
import type { DockerClient } from './client.ts';
import { readCreationAttempt } from './creation-attempt.ts';
import { recordedDocumentServer } from './document-server.ts';
import { object } from './identity.ts';
import { deleteEmptyUserNetwork, inspectedNetwork } from './networks.ts';
import type { OwnedNetwork } from './networks.ts';
import { MAX_DISCOVERY_BYTES } from './reconcile.ts';
import { assertUserVolume } from './volumes.ts';

type UserResourcesRefusal =
  | 'lifecycle-unsettled'
  | 'creation-attempt'
  | 'owner-mismatch'
  | 'network-endpoints'
  | 'container-present';

/** Raised only before the first deletion request: nothing was removed. */
export class UserResourcesRefusedError extends Error {
  readonly reason: UserResourcesRefusal;
  constructor(reason: UserResourcesRefusal) {
    super(`User resource removal refused: ${reason}`);
    this.reason = reason;
  }
}

interface UserResourcesInput {
  readonly client: DockerClient;
  readonly database: DatabaseHandle;
  readonly userId: string;
  readonly managedConfigDir: string;
}

// Like stop: bounds every Docker request; FIFO queueing before the slot does not consume it.
const REMOVAL_TIMEOUT_MS = 10_000;

/** Only an exact 404 is absence; every other read failure propagates. */
async function read(client: DockerClient, path: string): Promise<unknown> {
  try {
    return await client.json('GET', path, undefined, undefined, MAX_DISCOVERY_BYTES);
  } catch (error) {
    if (error instanceof DockerHttpError && error.statusCode === 404) return undefined;
    throw error;
  }
}

function owned<Result>(check: () => Result): Result {
  try {
    return check();
  } catch {
    throw new UserResourcesRefusedError('owner-mismatch');
  }
}

async function presentVolumes(client: DockerClient, userId: string): Promise<string[]> {
  const present: string[] = [];
  for (const name of [`dsh-team-home-${userId}`, `dsh-team-work-${userId}`]) {
    const document = await read(client, `/volumes/${name}`);
    if (document === undefined) continue;
    owned(() => {
      assertUserVolume(document, name, userId);
    });
    present.push(name);
  }
  return present;
}

/** The label-key listing can only refuse; it never names a deletion target. */
async function assertNoUserContainers(client: DockerClient, userId: string): Promise<void> {
  const filters = encodeURIComponent(JSON.stringify({ label: ['dsh-team.user'] }));
  const rows = await read(client, `/containers/json?all=1&filters=${filters}`);
  if (!Array.isArray(rows)) throw new Error('Invalid Docker container list');
  if (rows.some((row) => object(object(row).Labels)['dsh-team.user'] === userId))
    throw new UserResourcesRefusedError('container-present');
}

async function presentNetwork(
  client: DockerClient,
  database: DatabaseHandle,
  userId: string,
): Promise<OwnedNetwork | undefined> {
  const document = await read(client, `/networks/dsh-team-net-${userId}`);
  if (document === undefined) return undefined;
  const network = owned(() => inspectedNetwork(document, userId));
  // A stopped recorded Document Server is invisible in the network view but still attached.
  const row = database
    .prepare('SELECT document_server_container_id FROM instances WHERE user_id = ?')
    .get(userId);
  if (
    Object.keys(object(object(document).Containers)).length !== 0 ||
    recordedDocumentServer(row) !== null
  )
    throw new UserResourcesRefusedError('network-endpoints');
  return network;
}

async function deleteVolume(client: DockerClient, name: string): Promise<void> {
  try {
    await client.json('DELETE', `/volumes/${name}`);
  } catch (error) {
    if (!(error instanceof DockerHttpError) || error.statusCode !== 404) throw error;
  }
  if ((await read(client, `/volumes/${name}`)) !== undefined)
    throw new Error('User volume remains');
}

/** Every refusal is decided before the first deletion; deletion touches only checked items. */
async function removeUserResources(input: UserResourcesInput): Promise<void> {
  const { database, userId } = input;
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort();
  }, REMOVAL_TIMEOUT_MS);
  const client: DockerClient = {
    json: (method, path, body, _signal, maxBytes) =>
      input.client.json(method, path, body, deadline.signal, maxBytes),
    logs: (path) => input.client.logs(path, deadline.signal),
  };
  try {
    if (readCreationAttempt({ database, userId }) !== undefined)
      throw new UserResourcesRefusedError('creation-attempt');
    const volumes = await presentVolumes(client, userId);
    await assertNoUserContainers(client, userId);
    const network = await presentNetwork(client, database, userId);
    for (const name of volumes) await deleteVolume(client, name);
    if (network !== undefined) {
      await deleteEmptyUserNetwork(client, userId, network, () => undefined);
      if ((await read(client, `/networks/dsh-team-net-${userId}`)) !== undefined)
        throw new Error('User network remains');
    }
    await removeManagedConfig(input.managedConfigDir, userId);
  } finally {
    clearTimeout(timer);
  }
}

/** Runs inside the user's FIFO slot, so owner-lifetime markers are read in order. */
export async function removeScheduled(
  captured: UserResourcesInput,
  uncertainNetworks: ReadonlySet<string>,
  unsettledHomeHelpers: ReadonlySet<string>,
): Promise<void> {
  if (uncertainNetworks.has(captured.userId) || unsettledHomeHelpers.has(captured.userId))
    throw new UserResourcesRefusedError('lifecycle-unsettled');
  // Like retirement: only the refusal reason or fixed text crosses the owner, never a diagnostic.
  await removeUserResources(captured).catch((error: unknown) => {
    throw error instanceof UserResourcesRefusedError
      ? error
      : new Error('User resource removal failed');
  });
}
