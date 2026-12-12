import { validateStopReason } from '../audit/index.ts';
import { readSettings } from '../db/index.ts';
import type { DatabaseHandle } from '../db/index.ts';
import { readAgentManifest, readPluginCatalog } from '../plugin-catalog/index.ts';
import type { DockerClient } from './client.ts';
import { acquireDshCookie } from './credentials.ts';
import type { AcquireDshCookieInput as AcquisitionInput } from './credentials.ts';
import { waitForUserContainerReady } from './readiness.ts';
import { startUserContainer } from './start.ts';
import type { StartResult, StartUserContainerInput as StartupInput } from './start-identity.ts';
import { stopUserContainer } from './stop.ts';
import type { StopUserContainerInput as RetirementInput } from './stop.ts';
import { discoverReconciliationUsers, reconcileUser } from './reconcile.ts';
import type { ReconciliationInput } from './reconcile.ts';
import { NetworkCreationUnconfirmedError } from './networks.ts';
import type { TransportConfig, TransportContext } from './transport.ts';
import { discoverReconciliationNetworks, reconcileOrphanNetwork } from './network-reconcile.ts';
import { restoreUserProfiles } from './profile-restore.ts';
import type { RestoreUserProfilesInput } from './profile-restore.ts';
import { HomeHelperUnconfirmedError } from './home-helper.ts';
import { removeScheduled } from './user-resources.ts';
import {
  CreationQuarantinedError,
  readCreationAttempt,
  recoverCreationAttempt,
} from './creation-attempt.ts';

export interface OrchestratorDependencies {
  readonly client: DockerClient;
  readonly database: DatabaseHandle;
  readonly config: TransportConfig;
}

export type StartUserContainerInput = Omit<
  StartupInput,
  'client' | 'database' | 'transport' | 'pluginCatalog' | 'agentStates'
>;
export type AcquireDshCookieInput = Omit<AcquisitionInput, 'client' | 'database' | 'transport'>;
export type StopUserContainerInput = Omit<RetirementInput, 'client' | 'database' | 'transport'> & {
  readonly allowMissingInstance?: boolean;
};

interface IdleRetirementInput {
  readonly userId: string;
  readonly signal: AbortSignal;
  readonly eligible: () => Promise<boolean>;
  readonly onRetiring: () => (() => void) | undefined;
}

async function retireIfIdle(
  input: IdleRetirementInput &
    Pick<OrchestratorDependencies, 'client' | 'database'> & {
      readonly transport: TransportContext;
    },
  retire: (input: RetirementInput) => Promise<boolean>,
): Promise<void> {
  if (!(await input.eligible()) || input.signal.aborted) return;
  const release = input.onRetiring();
  if (release === undefined) return;
  try {
    // Already admitted: probe/shutdown aborts must not interrupt exact bounded retirement.
    // Never schedule the public stop from inside its own FIFO.
    await retire({
      userId: input.userId,
      reason: 'idle',
      client: input.client,
      database: input.database,
      transport: input.transport,
    });
  } finally {
    release();
  }
}

export interface Orchestrator {
  readonly startUserContainer: (input: StartUserContainerInput) => Promise<StartResult>;
  readonly acquireDshCookie: (input: AcquireDshCookieInput) => Promise<void>;
  readonly waitForUserContainerReady: (input: AcquireDshCookieInput) => Promise<void>;
  readonly stopUserContainer: (input: StopUserContainerInput) => Promise<void>;
  readonly restoreUserProfiles: (input: RestoreUserProfilesInput) => Promise<void>;
  readonly checkIdle: (input: IdleRetirementInput) => Promise<void>;
  readonly reconcile: (input?: { readonly signal?: AbortSignal }) => Promise<void>;
  readonly hasCapacity: (userId: string) => boolean;
  readonly recordActivity: (userId: string, lastActivityAt: number) => void;
  readonly flushActivity: (phase?: 'shutdown') => Promise<void>;
  readonly drain: () => Promise<void>;
  readonly removeUserResources: (input: {
    readonly userId: string;
    readonly managedConfigDir: string;
  }) => Promise<void>;
}

interface ActivityObservation {
  latest: number;
  dirty: boolean;
  writtenAt: number | null;
  failed: boolean;
  pending?: Promise<void>;
}
interface ActivityWritebackState {
  observations: Map<string, ActivityObservation>;
  update?: { run(at: number, userId: string, before: number): { changes: number } };
}

function recordActivity(
  state: ActivityWritebackState,
  userId: string,
  lastActivityAt: number,
): void {
  const observed = state.observations.get(userId);
  if (observed === undefined)
    state.observations.set(userId, {
      latest: lastActivityAt,
      dirty: true,
      writtenAt: null,
      failed: false,
    });
  else {
    observed.latest = Math.max(observed.latest, lastActivityAt);
    observed.dirty = true;
  }
}

async function flushActivity(
  database: DatabaseHandle,
  state: ActivityWritebackState,
  enqueue: (userId: string, operation: () => void) => Promise<void>,
  phase?: 'shutdown',
): Promise<void> {
  let work: Promise<void>[] | undefined;
  for (const [userId, observation] of state.observations) {
    if (
      observation.pending !== undefined ||
      !observation.dirty ||
      (phase === 'shutdown' && observation.failed) ||
      (observation.writtenAt !== null && Date.now() - observation.writtenAt < 60_000)
    )
      continue;
    const pending = enqueue(userId, () => {
      // The original FIFO may have been held across many timer ticks.
      const now = Date.now();
      if (observation.writtenAt !== null && now - observation.writtenAt < 60_000) return;
      // Deferred activity must not invalidate the durable complete-row recovery fence.
      if (readCreationAttempt({ database, userId }) !== undefined) return;
      state.update ??= database.prepare(
        'UPDATE instances SET last_activity_at = ? WHERE user_id = ? AND (last_activity_at IS NULL OR last_activity_at < ?)',
      );
      const changed = state.update.run(observation.latest, userId, observation.latest).changes;
      observation.dirty = false;
      observation.failed = false;
      if (changed !== 0) observation.writtenAt = Date.now();
      else if (observation.writtenAt === null) state.observations.delete(userId);
    }).then(
      () => {
        delete observation.pending;
      },
      () => {
        delete observation.pending;
        observation.failed = true;
        throw new Error('Instance activity persistence failed');
      },
    );
    observation.pending = pending;
    (work ??= []).push(pending);
  }
  if (work === undefined) return;
  // One user's failed DB write is observable even while another user's FIFO is held.
  // Promise.all observes every input; shutdown separately drains the original tails.
  await Promise.all(work);
}

function createLifecycleScheduler(
  tails: Map<string, Promise<undefined>>,
  client: DockerClient,
  database: DatabaseHandle,
  transport: TransportContext,
) {
  function schedule<
    Input extends { readonly userId: string; readonly signal?: AbortSignal },
    Result,
  >(
    input: Input,
    operation: (
      input: Input &
        Pick<OrchestratorDependencies, 'client' | 'database'> & {
          readonly transport: TransportContext;
        },
    ) => Promise<Result> | Result,
    failure: string,
    awaitSettlement = false,
    onSettled?: () => void,
  ): Promise<Result> {
    const captured = { ...input, client, database, transport };
    const { userId, signal } = captured;
    if (
      typeof userId !== 'string' ||
      userId.length !== 12 ||
      !/^[a-z0-9]{12}$/.test(userId) ||
      signal?.aborted
    ) {
      onSettled?.();
      return Promise.reject(new Error(failure));
    }
    const result = Promise.withResolvers<Result>();
    const canceled = () => {
      result.reject(new Error(failure));
    };
    if (!awaitSettlement) signal?.addEventListener('abort', canceled, { once: true });
    // Waiting cancellation rejects the caller, but its FIFO slot still follows the predecessor.
    const work = (tails.get(userId) ?? Promise.resolve(undefined)).then(async () => {
      // Active cancellation belongs to the operation, including its independent cleanup.
      signal?.removeEventListener('abort', canceled);
      if (signal?.aborted) {
        result.reject(new Error(failure));
        return undefined;
      }
      try {
        result.resolve(await operation(captured));
      } catch (error) {
        result.reject(error);
      }
      return undefined;
    });
    const tail: Promise<undefined> = work.then(() => {
      if (tails.get(userId) === tail) tails.delete(userId);
      onSettled?.();
      return undefined;
    });
    tails.set(userId, tail);
    return result.promise;
  }
  return schedule;
}

function hasInstanceCapacity(
  database: DatabaseHandle,
  pending: ReadonlySet<string>,
  userId: string,
): boolean {
  const { maxRunningInstances } = readSettings(database);
  const occupied = new Set(pending);
  const rows = database
    .prepare<[], { user_id: string }>(
      "SELECT user_id FROM instances WHERE status IN ('starting', 'running')",
    )
    .all();
  for (const row of rows) occupied.add(row.user_id);
  // Reaching admission means no live reusable identity; an exact-ID404 replacement owns its slot.
  occupied.delete(userId);
  return occupied.size < maxRunningInstances;
}

async function restoreProfiles(
  input: RestoreUserProfilesInput & Pick<OrchestratorDependencies, 'client' | 'database'>,
  unsettled: Set<string>,
): Promise<void> {
  if (unsettled.has(input.userId)) throw new Error('Home helper cleanup unconfirmed');
  try {
    await restoreUserProfiles(input);
  } catch (error) {
    if (error instanceof HomeHelperUnconfirmedError) unsettled.add(input.userId);
    throw error;
  }
}

function reserveInstanceCapacity(
  database: DatabaseHandle,
  pending: Set<string>,
  userId: string,
): boolean {
  // Read after asynchronous reuse inspection: settings may have changed while it was pending.
  if (!hasInstanceCapacity(database, pending, userId)) return false;
  pending.add(userId);
  return true;
}

async function retireScheduled(
  input: RetirementInput & Pick<StopUserContainerInput, 'allowMissingInstance'>,
  retire: (input: RetirementInput) => Promise<boolean>,
  assertNetworkConfirmed: (userId: string) => void,
): Promise<void> {
  const { database, userId } = input;
  try {
    validateStopReason(input.reason);
    if (
      input.reason === 'disabled' &&
      database.prepare("SELECT 1 FROM users WHERE id=? AND status='disabled'").get(userId) ===
        undefined
    )
      throw new Error();
    await recoverCreationAttempt(input);
  } catch {
    throw new Error('User container retirement failed');
  }
  // Only the original FIFO slot can confirm a no-row target after canceled creation settles.
  if (
    input.allowMissingInstance === true &&
    database.prepare('SELECT 1 FROM instances WHERE user_id=?').get(userId) === undefined
  ) {
    assertNetworkConfirmed(userId);
    return;
  }
  await retire(input);
}

async function reconcileCreationAttempt(
  input: ReconciliationInput,
): Promise<'none' | 'recovered' | 'quarantined'> {
  try {
    return (await recoverCreationAttempt(input)) ? 'recovered' : 'none';
  } catch (error) {
    if (error instanceof CreationQuarantinedError) return 'quarantined';
    throw error;
  }
}

/** One owner belongs to the platform/database lifetime, not to an individual request. */
export function createOrchestrator(dependencies: OrchestratorDependencies): Orchestrator {
  const { client, database } = dependencies;
  // Read once per owner, before listening: a missing or malformed catalog fails startup.
  const pluginCatalog = readPluginCatalog();
  // Same for the agent manifest; every agent is enabled until stored states are read (group 14).
  const agentStates = readAgentManifest().agents.map(({ id }) => ({ id, enabled: true }));
  const { instanceFontsDir } = dependencies.config;
  const transport: TransportContext = {
    config: Object.freeze({
      upstreamMode: dependencies.config.upstreamMode,
      platformContainerName: dependencies.config.platformContainerName,
      ...(instanceFontsDir === undefined ? {} : { instanceFontsDir }),
    }),
    platformId: undefined,
  };
  const tails = new Map<string, Promise<undefined>>();
  const schedule = createLifecycleScheduler(tails, client, database, transport);
  const pending = new Set<string>();
  // Creation uncertainty is owner-lifetime state, not a subnet reservation or durable recovery claim.
  const uncertainNetworks = new Set<string>();
  const unsettledHomeHelpers = new Set<string>();
  let allocationTail: Promise<unknown> = Promise.resolve();
  // Coalescing metadata belongs to this owner; enqueue always uses its original FIFO.
  const activity: ActivityWritebackState = { observations: new Map() };
  // Canceled FIFO waiters retain ownership until their original slot is drained.
  const idlePending = new Set<string>();
  const scheduleActivity = (userId: string, operation: () => void) =>
    schedule({ userId }, operation, 'Instance activity persistence failed');

  function assertNetworkConfirmed(userId: string): void {
    if (uncertainNetworks.has(userId)) throw new NetworkCreationUnconfirmedError();
  }

  function allocate<Result>(userId: string, operation: () => Promise<Result>): Promise<Result> {
    const result = allocationTail.then(async () => {
      assertNetworkConfirmed(userId);
      try {
        return await operation();
      } catch (error) {
        // Record provenance loss at the typed allocation boundary, before startup sanitizes it.
        if (error instanceof NetworkCreationUnconfirmedError) uncertainNetworks.add(userId);
        throw error;
      }
    });
    // Only discovery/create/validation (and its rollback) settle before the next selector.
    allocationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function hasCapacity(userId: string): boolean {
    return hasInstanceCapacity(database, pending, userId);
  }

  async function start(input: StartupInput): Promise<StartResult> {
    if (unsettledHomeHelpers.has(input.userId)) throw new Error('Home helper cleanup unconfirmed');
    try {
      return await startUserContainer(
        input,
        () => reserveInstanceCapacity(database, pending, input.userId),
        allocate,
        assertNetworkConfirmed,
        (signal, assertCurrent) =>
          retire(
            {
              client: input.client,
              database: input.database,
              transport: input.transport,
              userId: input.userId,
              reason: 'error',
              signal,
            },
            assertCurrent,
          ),
      );
    } catch (error) {
      if (error instanceof HomeHelperUnconfirmedError) unsettledHomeHelpers.add(input.userId);
      throw error;
    } finally {
      // Await actual work/cleanup, not caller cancellation. A durable active row remains counted.
      pending.delete(input.userId);
    }
  }

  async function retire(input: RetirementInput, assertCurrent?: () => void): Promise<boolean> {
    // A no-op or failed audit transaction cannot acknowledge the uncertain Engine identity.
    const retired = await stopUserContainer(input, assertCurrent);
    if (retired) uncertainNetworks.delete(input.userId);
    return retired;
  }

  async function reconcileConfirmed(input: ReconciliationInput): Promise<void> {
    // Automatic correction must not turn an unresolved create into name-based orphan cleanup.
    assertNetworkConfirmed(input.userId);
    if ((await reconcileCreationAttempt(input)) === 'quarantined') return;
    await reconcileUser(input);
  }

  async function reconcile(input: { readonly signal?: AbortSignal } = {}): Promise<void> {
    const signal = input.signal;
    const cancellation = signal === undefined ? {} : { signal };
    try {
      const users = await discoverReconciliationUsers({
        client,
        database,
        transport,
        ...cancellation,
      });
      // Observe every launched operation to actual settlement, including cancellation/failure.
      const results = await Promise.allSettled(
        users.map((userId) =>
          schedule(
            { ...cancellation, userId },
            reconcileConfirmed,
            'Instance reconciliation failed',
            true,
          ),
        ),
      );
      const failedUsers = new Set(
        users.filter((_user, index) => results[index]?.status === 'rejected'),
      );
      const networks = await discoverReconciliationNetworks({
        client,
        database,
        transport,
        ...cancellation,
      });
      const networkResults = await Promise.allSettled(
        networks.map((candidate) =>
          schedule(
            { ...cancellation, userId: candidate.userId },
            async (selected) => {
              assertNetworkConfirmed(selected.userId);
              if (failedUsers.has(selected.userId))
                throw new Error('Indexed reconciliation unsettled');
              if ((await reconcileCreationAttempt(selected)) !== 'none') return;
              await reconcileOrphanNetwork(selected, candidate);
            },
            'Instance reconciliation failed',
            true,
          ),
        ),
      );
      // Unknown network creation and genuine reconciliation failures remain fatal.
      if (
        signal?.aborted ||
        uncertainNetworks.size !== 0 ||
        [...results, ...networkResults].some((result) => result.status === 'rejected')
      )
        throw new Error();
    } catch {
      throw new Error('Instance reconciliation failed');
    }
  }

  return {
    restoreUserProfiles: (input) =>
      schedule(
        input,
        (captured) => restoreProfiles(captured, unsettledHomeHelpers),
        'Profile restoration failed',
      ),
    reconcile,
    checkIdle: (input) => {
      if (idlePending.has(input.userId)) return Promise.resolve();
      idlePending.add(input.userId);
      return schedule(
        input,
        (captured) => retireIfIdle(captured, retire),
        'Idle instance check failed',
        false,
        () => idlePending.delete(input.userId),
      );
    },
    hasCapacity,
    recordActivity: (userId, lastActivityAt) => {
      recordActivity(activity, userId, lastActivityAt);
    },
    flushActivity: (phase) => flushActivity(database, activity, scheduleActivity, phase),
    drain: async () => {
      // Caller cancellation may precede queued work; only queue tails prove actual settlement.
      while (tails.size !== 0) await Promise.all([...tails.values()]);
      await allocationTail;
    },
    startUserContainer: (input: StartUserContainerInput) =>
      schedule(
        { ...input, pluginCatalog, agentStates },
        start,
        'Container startup failed during account validation or cancellation',
      ),
    acquireDshCookie: (input: AcquireDshCookieInput) =>
      schedule(
        input,
        acquireDshCookie,
        'DSH credential acquisition failed during current instance or cancellation',
      ),
    waitForUserContainerReady: (input: AcquireDshCookieInput) =>
      schedule(
        input,
        waitForUserContainerReady,
        'DSH readiness failed before selecting an owned instance',
      ),
    stopUserContainer: (input: StopUserContainerInput) =>
      schedule(
        input,
        (captured) => retireScheduled(captured, retire, assertNetworkConfirmed),
        'User container retirement failed',
      ),
    removeUserResources: (input) =>
      schedule(
        input,
        (captured) => removeScheduled(captured, uncertainNetworks, unsettledHomeHelpers),
        'User resource removal failed',
      ),
  };
}
