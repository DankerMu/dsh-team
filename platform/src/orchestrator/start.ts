import { createHash, randomBytes } from 'node:crypto';
import { recordAuditEvent } from '../audit/index.ts';
import { readSettings } from '../db/index.ts';
import type { Settings } from '../db/index.ts';
import {
  generateManagedConfig,
  hasCompleteModelSettings,
  ProfileIncompatibleError,
  readManagedComposition,
  writeManagedConfig,
} from '../managed-config/index.ts';
import type { ManagedComposition } from '../managed-config/index.ts';
import { catalogStates } from '../plugin-catalog/index.ts';
import type { PluginCatalog } from '../plugin-catalog/index.ts';
import { DockerHttpError } from './client.ts';
import type { DockerClient } from './client.ts';
import { ensureUserVolumes } from './volumes.ts';
import { instanceAddressLayout } from './subnet.ts';
import { containerId, object, ownedContainer, resolvedImageId } from './identity.ts';
import {
  HomeHelperUnconfirmedError,
  readSeccompPolicy,
  requireAbsent,
  runHomeHelper,
} from './home-helper.ts';
import { requireUnpublished, upstreamHost, verifiedPlatform } from './transport.ts';
import type { TransportContext } from './transport.ts';
import {
  documentServerDecision,
  officeOverlay,
  recordedDocumentServer,
  verifyDocumentServer,
} from './document-server.ts';
import type { DocumentServerDecision } from './document-server.ts';
import {
  attachDocumentServer,
  attachPlatform,
  captureUserNetwork,
  createUserNetwork,
  NetworkCreationUnconfirmedError,
  removeUserNetwork,
  stoppedNetwork,
  validateUserNetwork,
} from './networks.ts';
import type { OwnedNetwork } from './networks.ts';
import {
  assertCurrentSnapshot,
  inspectUserContainerEndpoint,
  inspectUserContainerState,
  retireCurrentErrorContainer,
  reuseCurrentContainer,
} from './start-identity.ts';
import type { StartResult, StartUserContainerInput } from './start-identity.ts';
import {
  beginCreationAttempt,
  bindCreatedContainer,
  consumeCreationAttempt,
  instanceFontsMounts,
  recoverCreationAttempt,
} from './creation-attempt.ts';
import type { CreationAttempt } from './creation-attempt.ts';
import { recordProfileIncompatible } from './start-failure.ts';
import { isRegistryEnvironmentName, registryEnvironment } from './registry-environment.ts';

// Composition may load the installed Web profile; a hung helper must not retain home access.
const START_TIMEOUT_MS = 60_000;
const CLEANUP_TIMEOUT_MS = 10_000;

/** A profile rejection is persisted before any network/container exists; the failure is rethrown. */
async function composition(
  input: StartUserContainerInput,
  user: Record<string, unknown>,
  helper: Omit<Parameters<typeof runHomeHelper>[0], 'role'>,
  bundleIds: readonly string[],
): Promise<ManagedComposition> {
  const rejected = { incompatible: false };
  try {
    // The helper reports only closed categories, so the rejection is observed inside it.
    return await runHomeHelper({ ...helper, role: 'managed-composition' }, (execute) =>
      readManagedComposition(execute, bundleIds).catch((error: unknown) => {
        rejected.incompatible = error instanceof ProfileIncompatibleError;
        throw error;
      }),
    );
  } catch (error) {
    if (rejected.incompatible) {
      try {
        recordProfileIncompatible(input, user);
      } catch {
        // The original start failure below stays the reported outcome either way.
      }
    }
    throw error;
  }
}

/**
 * Overlay catalog inputs and the instance registry env from the same registries; only
 * forced-state manageable bundles are read and validated.
 */
function catalogInput(catalog: PluginCatalog, settings: Settings) {
  const pluginCatalog = catalogStates(catalog, settings);
  const { webToolsEnabled, pluginRegistries, registryProbeEnabled } = settings;
  return {
    bundleIds: pluginCatalog
      .filter(({ category, state }) => category === 'manageable' && state !== 'employee')
      .map(({ id }) => id),
    overlay: { webToolsEnabled, pluginRegistries, registryProbeEnabled, pluginCatalog },
    registry: registryEnvironment(pluginRegistries),
  };
}

function validateModelEnvironment(name: string, key: string): void {
  if (
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ||
    isRegistryEnvironmentName(name) ||
    [
      'DSH_HOME',
      'DSH_TELEMETRY_DISABLED',
      'DSH_TEAM_ONLYOFFICE_FILE_SECRET',
      'DSH_TEAM_INSTANCE_TOKEN',
      'NODE_OPTIONS',
      'PATH',
      'HOME',
      'LD_PRELOAD',
    ].includes(name) ||
    key.includes('\0')
  ) {
    throw new Error('Invalid model credential environment');
  }
}

function startupFailure(stage: string, error: unknown): Error {
  // Retain only closed failure categories, never raw credential-bearing messages or causes.
  const cleanupFailed =
    error instanceof AggregateError &&
    error.errors.some(
      (failure: unknown) =>
        failure instanceof Error && failure.message === 'Managed composition cleanup failed',
    );
  const networkUnconfirmed = error instanceof NetworkCreationUnconfirmedError;
  const message = `Container startup failed during ${stage}${cleanupFailed ? '; managed composition cleanup failed' : ''}${networkUnconfirmed ? '; network creation outcome unconfirmed' : ''}`;
  const options = {
    cause: {
      stage,
      cleanupFailed,
      networkUnconfirmed,
      dockerStatus: error instanceof DockerHttpError ? error.statusCode : undefined,
    },
  };
  return error instanceof HomeHelperUnconfirmedError
    ? new HomeHelperUnconfirmedError([], message, options)
    : new Error(message, options);
}

function resourceLimit(value: number, unit: number): number {
  const limit = value * unit;
  // Docker interprets zero as unlimited; never round or overflow a persisted limit.
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error('Resource limit is not representable as a positive integral Docker value');
  return limit;
}

async function rollbackStartupNetwork(
  network: OwnedNetwork | undefined,
  client: DockerClient | undefined,
  userId: string,
  containerAttempted: boolean,
  transport: TransportContext,
): Promise<void> {
  if (network?.created !== true || containerAttempted || client === undefined) return;
  try {
    // A bridge this start created carries no Document Server endpoint.
    await removeUserNetwork(client, userId, transport, () => undefined, undefined, network, null);
  } catch (error) {
    throw startupFailure('network rollback failed', error);
  }
}

async function compensateStarted(
  input: StartUserContainerInput,
  account: Record<string, unknown>,
  id: string,
  image: string,
  instance: Record<string, unknown>,
  captured: OwnedNetwork,
): Promise<string> {
  const signal = AbortSignal.timeout(CLEANUP_TIMEOUT_MS);
  const client: DockerClient = {
    ...input.client,
    json: (method, path, body, _signal, maxBytes) =>
      input.client.json(method, path, body, signal, maxBytes),
  };
  if (instance.container_id !== id || instance.image_id !== image) throw new Error();
  // This start's decision, persisted before any connect; compensation never clears it.
  const documentServer = recordedDocumentServer(instance);
  const current = () => {
    assertCurrentSnapshot(input, account, instance, signal);
  };
  const persistenceSignal = new AbortController().signal;
  let outcome = 'started container compensation failed or unconfirmed';
  try {
    current();
    const network = await captureUserNetwork(
      client,
      input.userId,
      input.transport,
      id,
      captured.id,
      documentServer,
      'ignored',
    );
    if (network?.id !== captured.id || network.subnet !== captured.subnet)
      throw new Error('Captured network changed before compensation');
    const name = `dsh-team-u-${input.userId}`;
    const before = await client.json('GET', `/containers/${id}/json`);
    inspectUserContainerState(before, id, name, input.userId, image);
    requireUnpublished(before, input.transport.config.upstreamMode);
    // The started address may contradict its declaration; this check gates only cleanup authority.
    await validateUserNetwork(
      client,
      input.userId,
      before,
      input.transport,
      documentServer,
      network.id,
      true,
      false,
      'ignored',
    );
    current();
    await client.json('POST', `/containers/${id}/stop?t=1`);
    const stopped = await client.json('GET', `/containers/${id}/json`);
    if (inspectUserContainerState(stopped, id, name, input.userId, image)) throw new Error();
    requireUnpublished(stopped, input.transport.config.upstreamMode);
    if (stoppedNetwork(stopped, input.userId) !== captured.id)
      throw new Error('Captured instance network declaration changed during compensation');
    current();
    await client.json('DELETE', `/containers/${id}`);
    try {
      await client.json('GET', `/containers/${id}/json`);
      throw new Error('Compensated container remains');
    } catch (error) {
      if (!(error instanceof DockerHttpError) || error.statusCode !== 404) throw error;
    }
    await removeUserNetwork(
      client,
      input.userId,
      input.transport,
      current,
      undefined,
      network,
      documentServer,
    );
    outcome = 'started container and owned network removed';
  } catch {
    // Unknown endpoints, identity loss, failed stop/detach or lost outcomes preserve remaining resources.
  }
  input.database.transaction(() => {
    assertCurrentSnapshot(input, account, instance, persistenceSignal);
    input.database
      .prepare(
        "UPDATE instances SET status = 'error', dsh_cookie = NULL, instance_token_hash = NULL, last_error = ? WHERE user_id = ? AND container_id = ?",
      )
      .run(`Platform attachment/startup failed; ${outcome}`, input.userId, id);
    recordAuditEvent(input.database, {
      type: 'instance.start-failed',
      createdAt: Date.now(),
      targetEmail: String(account.email),
      target: input.userId,
    });
  })();
  return outcome;
}

async function startedUpstream(
  input: StartUserContainerInput,
  document: unknown,
  client: DockerClient,
  cleanup: DockerClient,
  network: OwnedNetwork,
  signal: AbortSignal,
  id: string,
  image: string,
  decision: DocumentServerDecision,
  attaching: (stage: string) => void,
): Promise<{ host: string; port: number }> {
  const networkMode = input.transport.config.upstreamMode === 'network';
  const documentServer = decision.containerId;
  await validateUserNetwork(
    client,
    input.userId,
    document,
    input.transport,
    documentServer,
    network.id,
    networkMode,
  );
  const port = inspectUserContainerEndpoint(
    document,
    id,
    `dsh-team-u-${input.userId}`,
    input.userId,
    image,
    input.transport.config.upstreamMode,
  );
  let currentDocument = document;
  if (networkMode) {
    attaching('platform attachment');
    signal.throwIfAborted();
    await attachPlatform(cleanup, input.transport, input.userId, id, network, documentServer);
    signal.throwIfAborted();
    if (documentServer !== null) {
      attaching('document server attachment');
      await attachDocumentServer(
        cleanup,
        input.transport,
        input.userId,
        id,
        network,
        documentServer,
        () => verifyDocumentServer(client, documentServer, input.config.documentServer),
      );
      signal.throwIfAborted();
    }
    currentDocument = await client.json('GET', `/containers/${id}/json`);
    await validateUserNetwork(
      client,
      input.userId,
      currentDocument,
      input.transport,
      documentServer,
      network.id,
      false,
      true,
      'checked',
      documentServer !== null,
    );
    const currentPort = inspectUserContainerEndpoint(
      currentDocument,
      id,
      `dsh-team-u-${input.userId}`,
      input.userId,
      image,
      input.transport.config.upstreamMode,
    );
    if (
      currentPort !== port ||
      upstreamHost(currentDocument, input.userId, input.transport.config.upstreamMode) !==
        upstreamHost(document, input.userId, input.transport.config.upstreamMode)
    )
      throw new Error('Started instance endpoint changed during platform attachment');
  }
  return {
    host: upstreamHost(currentDocument, input.userId, input.transport.config.upstreamMode),
    port,
  };
}

interface StartedIdentity {
  id: string;
  image: string;
  account: Record<string, unknown>;
  instance: Record<string, unknown>;
}

async function launchInstance(
  input: StartUserContainerInput,
  cleanup: DockerClient,
  id: string,
  image: string,
  account: Record<string, unknown>,
  instance: Record<string, unknown>,
  inspecting: () => void,
): Promise<{ document: unknown; confirmed: StartedIdentity | undefined }> {
  await cleanup.json('POST', `/containers/${id}/start`);
  inspecting();
  const document = await cleanup.json('GET', `/containers/${id}/json`);
  const confirmed = inspectUserContainerState(
    document,
    id,
    `dsh-team-u-${input.userId}`,
    input.userId,
    image,
  )
    ? { id, image, account, instance }
    : undefined;
  return { document, confirmed };
}

async function failedStartup(
  input: StartUserContainerInput,
  stage: string,
  error: unknown,
  network: OwnedNetwork | undefined,
  cleanup: DockerClient | undefined,
  attempted: boolean,
  started: StartedIdentity | undefined,
): Promise<never> {
  if (started !== undefined) {
    let outcome = 'started container compensation failed or unconfirmed';
    try {
      if (network === undefined) throw new Error('Captured network unavailable');
      outcome = await compensateStarted(
        input,
        started.account,
        started.id,
        started.image,
        started.instance,
        network,
      );
    } catch {
      // A changed current row/account is never mutation authority for the old operation.
    }
    throw new Error(`${startupFailure(stage, error).message}; ${outcome}`);
  }
  await rollbackStartupNetwork(network, cleanup, input.userId, attempted, input.transport);
  throw startupFailure(stage, error);
}

async function createInstance(
  input: StartUserContainerInput,
  client: DockerClient,
  name: string,
  network: OwnedNetwork,
  image: string,
  seccomp: string,
  volumes: { readonly home: string; readonly work: string },
  overlay: string,
  nanoCpus: number,
  memory: number,
  envName: string,
  modelKey: string,
  registry: Readonly<Record<string, string>>,
  attempt: CreationAttempt,
  documentServer: string | null,
  inspecting: () => void,
): Promise<{ id: string; attempt: CreationAttempt; instanceTokenHash: string }> {
  const { config, userId } = input;
  // Fresh per created container and never persisted; only this create body carries it.
  const fileTokenSecret = randomBytes(32).toString('hex');
  // Fresh per created container; only its SHA-256 leaves this function, never the token itself.
  const instanceToken = randomBytes(32).toString('hex');
  const instanceTokenHash = createHash('sha256').update(instanceToken).digest('hex');
  const id = containerId(
    await client.json('POST', `/containers/create?name=${name}`, {
      Image: image,
      Hostname: `u-${userId}`,
      User: '1001',
      WorkingDir: '/data/work',
      Env: [
        'DSH_HOME=/data/home',
        'DSH_TELEMETRY_DISABLED=1',
        `${envName}=${modelKey}`,
        `DSH_TEAM_ONLYOFFICE_FILE_SECRET=${fileTokenSecret}`,
        `DSH_TEAM_INSTANCE_TOKEN=${instanceToken}`,
        ...Object.entries(registry).map(([key, value]) => `${key}=${value}`),
      ],
      Cmd: [
        'dsh',
        '--profile',
        'web',
        '--patch',
        '/managed/patch.yml',
        '--no-open',
        '--trusted-host',
        config.authority,
      ],
      Labels: { 'dsh-team.user': userId, 'dsh-team.creation-attempt': attempt.attempt_id },
      ExposedPorts: { '3080/tcp': {} },
      HostConfig: {
        NetworkMode: network.id,
        NanoCpus: nanoCpus,
        Memory: memory,
        MemorySwap: memory,
        PidsLimit: 512,
        Privileged: false,
        CapAdd: [],
        SecurityOpt: [`seccomp=${seccomp}`],
        ...(input.transport.config.upstreamMode === 'published-loopback'
          ? { PortBindings: { '3080/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] } }
          : {}),
        Mounts: [
          { Type: 'volume', Source: volumes.home, Target: '/data/home' },
          { Type: 'volume', Source: volumes.work, Target: '/data/work' },
          { Type: 'bind', Source: overlay, Target: '/managed/patch.yml', ReadOnly: true },
          ...instanceFontsMounts(input.transport.config),
        ],
      },
      NetworkingConfig: {
        EndpointsConfig: {
          [network.id]: {
            Aliases: [`u-${userId}`],
            IPAMConfig: { IPv4Address: instanceAddressLayout(network.subnet).container },
          },
        },
      },
    }),
  );
  const bound = bindCreatedContainer(input, attempt, id);
  inspecting();
  const created = ownedContainer(
    await client.json('GET', `/containers/${id}/json`),
    name,
    userId,
    image,
  );
  if (created.Id !== id) throw new Error('Created container identity mismatch');
  requireUnpublished(created, input.transport.config.upstreamMode);
  // A reused bridge may already carry this start's Document Server endpoint.
  await validateUserNetwork(
    client,
    userId,
    created,
    input.transport,
    documentServer,
    network.id,
    true,
  );
  return { id, attempt: bound, instanceTokenHash };
}

function startupCleanupClient(input: StartUserContainerInput): DockerClient {
  return {
    ...input.client,
    json: (method, path, body, settlement, maxBytes) =>
      input.client.json(
        method,
        path,
        body,
        settlement ?? AbortSignal.timeout(CLEANUP_TIMEOUT_MS),
        maxBytes,
      ),
  };
}

/**
 * DSH binds only the address its overlay names, so the overlay follows the allocated bridge;
 * Office follows this start's Document Server decision.
 */
async function managedOverlay(
  input: StartUserContainerInput,
  network: OwnedNetwork,
  office: { readonly decision: DocumentServerDecision; readonly settings: Settings },
  composed: Omit<
    Parameters<typeof generateManagedConfig>[0],
    'instanceAddress' | 'platformPort' | 'office' | 'agentStates'
  >,
): Promise<string> {
  const layout = instanceAddressLayout(network.subnet);
  const { upstreamMode } = input.transport.config;
  const generated = generateManagedConfig({
    ...composed,
    agentStates: input.agentStates,
    instanceAddress: layout.container,
    platformPort: upstreamMode === 'network' ? input.config.port : null,
    office: officeOverlay(
      office.decision,
      office.settings,
      input.config.documentServer,
      upstreamMode,
      layout.documentServer,
      input.config.publicUrl,
    ),
  });
  // Checked complete above; throwing keeps the created bridge on the rollback path.
  if (generated.outcome === 'unconfigured')
    throw new Error('Managed overlay unexpectedly unconfigured');
  return writeManagedConfig(input.config.managedConfigDir, input.userId, generated.content);
}

function persistStarted(
  input: StartUserContainerInput,
  account: Record<string, unknown>,
  created: Record<string, unknown>,
  signal: AbortSignal,
  started: { readonly id: string; readonly host: string; readonly port: number },
): void {
  const { database, userId } = input;
  database.transaction(() => {
    assertCurrentSnapshot(input, account, created, signal);
    const changed = database
      .prepare(
        `UPDATE instances SET upstream_host = ?, upstream_port = ?, last_started_at = ?
        WHERE user_id = ? AND container_id = ? AND status = 'starting'`,
      )
      .run(started.host, started.port, Date.now(), userId, started.id);
    if (changed.changes !== 1) throw new Error();
    recordAuditEvent(database, {
      type: 'instance.started',
      createdAt: Date.now(),
      targetEmail: String(account.email),
      target: userId,
    });
  })();
}

function persistCreatedInstance(
  input: StartUserContainerInput,
  account: Record<string, unknown>,
  attempt: CreationAttempt,
  id: string,
  instanceTokenHash: string,
  decision: DocumentServerDecision,
): Record<string, unknown> {
  const { database, userId } = input;
  database.transaction(() => {
    consumeCreationAttempt(input, attempt, account);
    database
      .prepare(
        `INSERT INTO instances (user_id,status,container_id,image_tag,image_id,instance_token_hash,
      document_server_mode,document_server_container_id,document_server_reason)
      VALUES (?, 'starting', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET
      status='starting',container_id=excluded.container_id,image_tag=excluded.image_tag,
      image_id=excluded.image_id,instance_token_hash=excluded.instance_token_hash,
      upstream_host=NULL,upstream_port=NULL,dsh_cookie=NULL,last_started_at=NULL,last_error=NULL,
      document_server_mode=excluded.document_server_mode,
      document_server_container_id=excluded.document_server_container_id,
      document_server_reason=excluded.document_server_reason`,
      )
      .run(
        userId,
        id,
        attempt.image_tag,
        attempt.image_id,
        instanceTokenHash,
        decision.mode,
        decision.containerId,
        decision.reason,
      );
    recordAuditEvent(database, {
      type: 'instance.created',
      createdAt: Date.now(),
      targetEmail: String(account.email),
      target: userId,
    });
  })();
  return object(database.prepare('SELECT * FROM instances WHERE user_id=?').get(userId));
}

/** Create, reuse, or retire an admitted error identity before retry; readiness and cookies remain separate. */
export async function startUserContainer(
  input: StartUserContainerInput,
  reserve: () => boolean,
  allocate: <Result>(userId: string, operation: () => Promise<Result>) => Promise<Result>,
  assertNetworkConfirmed: (userId: string) => void,
  retire: (signal: AbortSignal, assertCurrent: () => void) => Promise<boolean>,
): Promise<StartResult> {
  let stage = 'account validation';
  let network: OwnedNetwork | undefined;
  let cleanupClient: DockerClient | undefined;
  let containerAttempted = false;
  let replaced: { previous: string | null } | undefined;
  let retryInstance: Record<string, unknown> | undefined;
  let confirmedStarted: StartedIdentity | undefined;
  try {
    const { database, config, userId } = input;
    if (!/^[a-z0-9]{12}$/.test(userId) || userId.length !== 12) throw new Error();
    const account: unknown = database.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    const user = object(account);
    if (user.status !== 'active' || typeof user.email !== 'string') throw new Error();
    // Key availability comes only from the exact credential that will enter Env.
    if (input.modelKey === undefined || input.modelKey.trim() === '')
      return { outcome: 'unconfigured' };
    const modelSettings = { ...input.modelSettings, apiKeyConfigured: true };
    if (!hasCompleteModelSettings(modelSettings)) return { outcome: 'unconfigured' };
    stage = 'model environment validation';
    validateModelEnvironment(modelSettings.apiKeyEnv, input.modelKey);
    stage = 'resource limits';
    const settings = readSettings(database);
    const { cpuCores, memoryMiB, defaultPermissionTier } = settings;
    const catalog = catalogInput(input.pluginCatalog, settings);
    const nanoCpus = resourceLimit(cpuCores, 1_000_000_000);
    const memory = resourceLimit(memoryMiB, 1_048_576);
    const deadline = AbortSignal.timeout(START_TIMEOUT_MS);
    const signal =
      input.signal === undefined ? deadline : AbortSignal.any([input.signal, deadline]);
    const client: DockerClient = {
      json: (method, path, body, _signal, maxBytes) =>
        input.client.json(method, path, body, signal, maxBytes),
      logs: (path) => input.client.logs(path, signal),
    };
    cleanupClient = startupCleanupClient(input);
    const name = `dsh-team-u-${userId}`;
    stage = 'current container validation';
    signal.throwIfAborted();
    stage = 'network allocation';
    assertNetworkConfirmed(userId);
    stage = 'current container validation';
    const reused = await reuseCurrentContainer(
      input,
      client,
      user,
      signal,
      (instance) => {
        replaced = { previous: recordedDocumentServer(instance) };
      },
      (instance) => {
        retryInstance = instance;
      },
    );
    if (reused !== undefined) return reused;
    stage = 'capacity admission';
    signal.throwIfAborted();
    if (!reserve()) return { outcome: 'full' };
    stage = 'creation recovery';
    await recoverCreationAttempt({ ...input, signal });
    if (retryInstance !== undefined) {
      stage = 'error container retirement';
      await retireCurrentErrorContainer(input, user, retryInstance, signal, retire);
    }
    stage = 'container conflict check';
    await requireAbsent(client, name);
    stage = 'platform identity';
    await verifiedPlatform(client, input.transport, true);
    // Before network allocation and the overlay: only this resolution may degrade Office.
    stage = 'document server identity';
    const documentServer = await documentServerDecision(
      client,
      settings,
      config.documentServer,
      input.transport.config.upstreamMode,
    );
    stage = 'seccomp policy';
    const seccomp = await readSeccompPolicy(config.seccompProfilePath, signal);
    stage = 'image resolution';
    const image = resolvedImageId(
      object(await client.json('GET', `/images/${encodeURIComponent(config.userImage)}/json`)).Id,
    );
    stage = 'owned volumes';
    const volumes = await ensureUserVolumes(client, userId);
    stage = 'managed composition';
    const helper = { client, cleanupClient, userId, home: volumes.home, imageId: image, seccomp };
    const observed = await composition(input, user, helper, catalog.bundleIds);
    stage = 'network allocation';
    const cleanup = cleanupClient;
    network = await allocate(userId, () =>
      createUserNetwork(
        client,
        cleanup,
        userId,
        config.subnetPool,
        input.transport,
        signal,
        documentServer.containerId,
        replaced,
      ),
    );
    stage = 'managed overlay';
    const overlay = await managedOverlay(
      input,
      network,
      { decision: documentServer, settings },
      {
        ...observed,
        admin: user.role === 'admin',
        defaultPermissionTier,
        modelSettings,
        ...catalog.overlay,
      },
    );
    stage = 'container creation';
    signal.throwIfAborted();
    const pendingCreation = beginCreationAttempt(
      input,
      user,
      network,
      image,
      config.userImage,
      overlay,
    );
    containerAttempted = true;
    const { id, attempt, instanceTokenHash } = await createInstance(
      input,
      client,
      name,
      network,
      image,
      seccomp,
      volumes,
      overlay,
      nanoCpus,
      memory,
      modelSettings.apiKeyEnv,
      input.modelKey,
      catalog.registry,
      pendingCreation,
      documentServer.containerId,
      () => {
        stage = 'created container inspection';
      },
    );
    stage = 'creation persistence';
    const createdInstance = persistCreatedInstance(
      input,
      user,
      attempt,
      id,
      instanceTokenHash,
      documentServer,
    );
    stage = 'container start';
    const launched = await launchInstance(
      input,
      cleanupClient,
      id,
      image,
      user,
      createdInstance,
      () => {
        stage = 'started container inspection';
      },
    );
    confirmedStarted = launched.confirmed;
    const { host, port } = await startedUpstream(
      input,
      launched.document,
      client,
      cleanupClient,
      network,
      signal,
      id,
      image,
      documentServer,
      (next) => {
        stage = next;
      },
    );
    stage = 'start persistence';
    persistStarted(input, user, createdInstance, signal, { id, host, port });
    return { outcome: 'starting', containerId: id, upstreamHost: host, upstreamPort: port };
  } catch (error) {
    return failedStartup(
      input,
      stage,
      error,
      network,
      cleanupClient,
      containerAttempted,
      confirmedStarted,
    );
  }
}
