import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  generateManagedConfig,
  readManagedComposition,
  writeManagedConfig,
} from '../src/managed-config/index.ts';
import type { ManagedComposition } from '../src/managed-config/index.ts';
import {
  catalogStates,
  readAgentManifest,
  readPluginCatalog,
} from '../src/plugin-catalog/index.ts';
import {
  acceptObservation,
  exchangeLaunchToken,
  mappedFlags,
  mappedRpc,
} from '../../scripts/probe-mapped-host.mjs';
import type {
  MappedHostAcceptResult,
  MappedHostPluginPageOptions,
} from '../../scripts/probe-mapped-host.mjs';
import type { DockerCommand } from './docker-command.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';
import type { BrowserRuntime } from '../../scripts/probe-browser-runtime.mjs';
import { createWebNetwork, runWebStartup, webAddress } from './web-startup-fixture.ts';
import type { WebNetwork, WebStartedHook } from './web-startup-fixture.ts';
import {
  extractLaunchToken,
  instanceAddressLayout,
  registryEnvironment,
} from '../src/orchestrator/index.ts';
import { rejectPluginFailures } from './plugin-failure-markers.ts';
import {
  managedPolicyEvidenceRoot,
  recordBrowserObservation,
  type ManagedPolicyEvidence,
} from './managed-policy-evidence.ts';
import {
  assertManagedPolicyRuntime,
  SHIPPED_PRESET_IDS,
  RETAINED_TOOLS,
  type ManagedPolicyRuntimeExpectation,
} from './managed-policy-oracle.ts';
import { PROFILE_ROWS_READ } from './managed-policy-employee-edit.ts';
import type { ProfileRecorder } from './managed-policy-profile.ts';
import { MANAGED_BOOT_ROSTER } from './managed-boot-roster.ts';
import { OFFICE_AGENTS } from './managed-policy-bundle-read.ts';

const USER_ID = 'managedpol01';
const MANAGED_ADDRESS = 'http://127.0.0.1:9/v1';
const HOSTNAME = 'dsh-team-managed.invalid';
const OBSERVER_ID = 'dsh-team-managed-policy-observer';
export const OBSERVER_MARK = 'DSH_TEAM_MANAGED_POLICY_OBSERVATION';
export const INVALID = 'Invalid managed policy runtime observation';
export const API_KEY_ENV = 'DMXAPI_KEY';
export const API_KEY_VALUE = 'test-owned-nonsecret';
// Test-owned, not a secret: a valid instance token makes the knowledge-base host plugin available.
const KNOWLEDGE_TOKEN = 'e'.repeat(64);
const OBSERVER_PATH = '/data/home/profiles/web/node_modules/@dsh-team/managed-policy-observer.js';
export const STATE_MARKER = '/data/home/dsh-team-user-state.txt';
export const STATE_MARKER_BODY = 'keep-across-restart\n';
const WORKSPACE_PATH = '/data/work';
// The generated overlay's yolo default, observed through the managed execution service.
const MANAGED_YOLO_PERMISSIONS = { managedPermissions: true, defaultPreset: 'danger-full-access' };
/**
 * The employee-state knowledge-base row: present, enabled, active (cordis fiber 2) and holding the
 * network's +3 with the port `publishOverlay` passes (no platform listens; 15.1 sends nothing).
 */
function knowledgeBaseLoaded(network: WebNetwork) {
  const platformUrl = `http://${instanceAddressLayout(network.subnet).platform}:8080`;
  return { present: true, enabled: true, fiberState: 2, config: { platformUrl } };
}
const OBSERVER_INSERT = { id: OBSERVER_ID, name: OBSERVER_PATH };

/** Migration-5 settings: web tools off, DSH default sources, probe on, every manageable entry `employee`. */
export const MIGRATION_OVERLAY_SETTINGS = {
  webToolsEnabled: false,
  pluginRegistries: ['https://registry.npmjs.org/', 'https://registry.npmmirror.com/'],
  registryProbeEnabled: true,
  pluginCatalog: catalogStates(readPluginCatalog(), { pluginCatalog: {} }),
};

/**
 * Generator input from a collected composition under the migration-5 overlay settings, without a
 * platform address or Office: these fixtures run no platform or Document Server on the instance
 * bridge (published-loopback), so ONLYOFFICE is disabled.
 */
export function migrationOverlayInput(composition: ManagedComposition) {
  return {
    ...composition,
    ...MIGRATION_OVERLAY_SETTINGS,
    platformPort: null,
    office: null,
    // Every shipped agent enabled, as the orchestrator projects an empty agent settings table.
    agentStates: readAgentManifest().agents.map(({ id }) => ({ id, enabled: true })),
  };
}

export const MANAGED_POLICY_EXPECTED: ManagedPolicyRuntimeExpectation = {
  intranetAddress: MANAGED_ADDRESS,
  defaultModel: 'beta',
  catalog: [{ id: 'intranet', models: ['alpha', 'beta'] }],
  alphaContextWindow: 500_000,
  betaContextWindow: 262_144,
  presetIds: [...SHIPPED_PRESET_IDS],
  registryProbeEnabled: MIGRATION_OVERLAY_SETTINGS.registryProbeEnabled,
  retainedTools: RETAINED_TOOLS,
  hostTools: ['knowledge_base_search', 'knowledge_base_list'],
  ...OFFICE_AGENTS,
};

export function docker(command: DockerCommand, args: readonly string[], timeout = 30_000): string {
  const result = command(args, timeout);
  if (result.error !== undefined || result.status !== 0) {
    throw new Error('Web Docker operation failed');
  }
  return result.stdout;
}

/** One owned /28 bridge per DSH Web container, registered with the lifecycle before creation. */
export function lifecycleWebNetwork(lifecycle: UserImageLifecycle, suffix: string): WebNetwork {
  return createWebNetwork(lifecycle.command, lifecycle.runId, suffix, (name, ownership) => {
    lifecycle.registerResource('network', name, ownership);
  });
}

/**
 * Offline (`--network none`) unless the script launches DSH Web itself: DSH 0.2.1 binds only the
 * overlay's concrete address, so such a container sits at its owned network's base+2.
 */
export function execScript(
  lifecycle: UserImageLifecycle,
  name: string,
  script: string,
  network?: WebNetwork,
): string {
  const owned = docker(lifecycle.command, [
    'volume',
    'inspect',
    '--format',
    '{{ index .Labels "dsh-team.test-run" }}',
    lifecycle.stateVolume,
  ]).trim();
  if (owned !== lifecycle.runId) throw new Error('Web volume ownership mismatch');
  lifecycle.registerContainer(name);
  docker(lifecycle.command, [
    'create',
    '--name',
    name,
    '--label',
    `dsh-team.test-run=${lifecycle.runId}`,
    '--user',
    '1001',
    ...(network === undefined
      ? ['--network', 'none']
      : ['--network', network.name, '--ip', webAddress(network)]),
    '--mount',
    `type=volume,source=${lifecycle.stateVolume},target=/data/home`,
    lifecycle.imageId,
    'node',
    '--input-type=module',
    '-e',
    script,
  ]);
  const identity = parseJsonRecord(
    // The full inspection repeats the entire script argv and can exceed the bounded buffer.
    docker(lifecycle.command, [
      'container',
      'inspect',
      '--format',
      '{"Image":{{json .Image}}}',
      name,
    ]),
  );
  if (identity.Image !== lifecycle.imageId) throw new Error(INVALID);
  const mounts: unknown = JSON.parse(
    docker(lifecycle.command, ['container', 'inspect', '--format', '{{json .Mounts}}', name]),
  );
  if (
    !Array.isArray(mounts) ||
    !mounts.some(
      (mount: unknown) =>
        typeof mount === 'object' &&
        mount !== null &&
        'Type' in mount &&
        mount.Type === 'volume' &&
        'Name' in mount &&
        mount.Name === lifecycle.stateVolume &&
        'Destination' in mount &&
        mount.Destination === '/data/home' &&
        'RW' in mount &&
        mount.RW === true,
    )
  ) {
    throw new Error(INVALID);
  }
  // Not `--attach`: its CLI exit mirrors the container's, leaving a nonzero start unsettled.
  docker(lifecycle.command, ['start', name]);
  const exit = docker(lifecycle.command, ['wait', name], 60_000).replace(/\r?\n$/, '');
  const stdout = docker(lifecycle.command, ['logs', name]);
  if (exit !== '0') throw new Error(INVALID);
  return stdout;
}

export function parseJsonRecord(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(INVALID);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(INVALID);
  }
  // JSON.parse yields unknown; object/array checks above are the contract.
  return value as Record<string, unknown>;
}

export function requireStringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new Error(INVALID);
  return value;
}

function requirePort(record: Record<string, unknown>): number {
  const value = record.hostPort;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(INVALID);
  }
  return value;
}

export function installObserverScript(plugin: string): string {
  return `${PROFILE_ROWS_READ}
import { mkdirSync } from 'node:fs';
mkdirSync('/data/home/profiles/web/node_modules/@dsh-team', { recursive: true });
writeFileSync(${JSON.stringify(OBSERVER_PATH)}, ${JSON.stringify(plugin)});
writeFileSync(${JSON.stringify(STATE_MARKER)}, ${JSON.stringify(STATE_MARKER_BODY)});
parsed.push({ insert: [${JSON.stringify(OBSERVER_INSERT)}] });
writeFileSync(profile, dump(parsed, { lineWidth: -1 }));
process.stdout.write(JSON.stringify({ installed: true }));
`;
}

export async function collectComposition(
  lifecycle: UserImageLifecycle,
  name: string,
  // Forced-state manageable bundle ids; the migration-5 catalog forces none.
  bundleIds: readonly string[] = [],
  // `employee` bundles read for their canonical patch only (the office bundle with an agent disabled).
  employeeBundleIds: readonly string[] = [],
): Promise<ManagedComposition> {
  let sequence = 0;
  const { composition } = await readManagedComposition(
    (script) => Promise.resolve(execScript(lifecycle, `${name}-${String(sequence++)}`, script)),
    bundleIds,
    employeeBundleIds,
  );
  return composition;
}

/** A written overlay and the registries it was generated from, which also set the start's env. */
export interface PublishedOverlay {
  path: string;
  pluginRegistries: readonly string[];
}

export async function publishOverlay(
  directory: string,
  composition: ManagedComposition,
  apiKeyConfigured: boolean,
  network: WebNetwork,
  settings: Partial<typeof MIGRATION_OVERLAY_SETTINGS> = {},
): Promise<PublishedOverlay> {
  const overlay = { ...migrationOverlayInput(composition), ...settings };
  const generated = generateManagedConfig({
    admin: false,
    instanceAddress: webAddress(network),
    modelSettings: {
      baseURL: MANAGED_ADDRESS,
      apiKeyEnv: API_KEY_ENV,
      apiKeyConfigured,
      models: [{ name: 'alpha', contextWindow: 500000 }, { name: 'beta' }],
      defaultModel: 'beta',
    },
    defaultPermissionTier: 'yolo',
    ...overlay,
    // After the spread, replacing its null: stands in for PLATFORM_PORT (knowledgeBaseLoaded).
    platformPort: 8080,
  });
  if (generated.outcome !== 'configured') {
    throw new Error('Managed policy generation returned no document');
  }
  const path = await writeManagedConfig(directory, USER_ID, generated.content);
  return { path, pluginRegistries: overlay.pluginRegistries };
}

function parseObservation(text: string): unknown {
  const marker = new RegExp(`^${OBSERVER_MARK}(.+)$`, 'gm');
  let last: string | undefined;
  for (;;) {
    const match = marker.exec(text);
    if (match === null) break;
    last = match[1];
  }
  if (last === undefined) throw new Error(INVALID);
  try {
    return JSON.parse(last);
  } catch {
    throw new Error(INVALID);
  }
}

export async function waitObservation(
  command: DockerCommand,
  name: string,
  remaining: () => number,
): Promise<unknown> {
  for (;;) {
    const logs = docker(command, ['logs', name], Math.min(5_000, remaining()));
    try {
      return parseObservation(logs);
    } catch {
      if (remaining() <= 1) throw new Error(INVALID);
      await delay(Math.min(250, remaining()));
    }
  }
}

export function sameSet(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    [...left].sort().every((value, index) => value === [...right].sort()[index])
  );
}

async function bindWorkWorkspace(
  origin: string,
  cookie: string,
): Promise<{ available: true; workBound: true }> {
  const created = await mappedRpc(origin, cookie, 'workspace/create', {
    request: { path: WORKSPACE_PATH },
  });
  const record = asRemoteRecord(created);
  const workspace = asRemoteRecord(record.workspace ?? record.value);
  const path = workspace.path ?? asRemoteRecord(workspace.workspace).path;
  if (path !== WORKSPACE_PATH) throw new Error(INVALID);
  return { available: true, workBound: true };
}

function asRemoteRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(INVALID);
  }
  // RPC envelopes are unknown until the ok/value checks below.
  const record = value as Record<string, unknown>;
  if (record.ok === false) throw new Error(INVALID);
  if (record.ok === true && record.value !== undefined) {
    if (typeof record.value !== 'object' || record.value === null || Array.isArray(record.value)) {
      throw new Error(INVALID);
    }
    // Nested RPC value is an object after the checks above.
    return record.value as Record<string, unknown>;
  }
  return record;
}

function requireAccepted(
  result: MappedHostAcceptResult,
  screenshot: string,
  defaultModel: string,
): void {
  if (!result.accepted) throw new Error(INVALID);
  if (result.reload?.accepted !== true) throw new Error(INVALID);
  const preservation = result.preservation;
  if (preservation?.general !== true) throw new Error(INVALID);
  if (!sameSet(preservation.exactModels ?? [], ['alpha', 'beta'])) throw new Error(INVALID);
  if (preservation.defaultModel !== defaultModel) throw new Error(INVALID);
  if (result.screenshot?.screenshot !== screenshot) throw new Error(INVALID);
}

export async function qualifyHostSession(
  hostPort: number,
  logs: string,
  address: string,
  token = extractLaunchToken(logs, address),
): Promise<{ origin: string; cookie: string; workspace: { available: true; workBound: true } }> {
  if (token === undefined) throw new Error(INVALID);
  const cookie = await exchangeLaunchToken({
    host: '127.0.0.1',
    port: hostPort,
    token,
    cookieHost: HOSTNAME,
  });
  const wrongHost = await mappedRpc(
    `http://dsh-team.test:${String(hostPort)}`,
    cookie,
    'settings/describe',
    {},
  );
  const wrongRecord =
    typeof wrongHost === 'object' && wrongHost !== null && !Array.isArray(wrongHost)
      ? (wrongHost as Record<string, unknown>)
      : {};
  if (wrongRecord.status !== 403 || wrongRecord.error !== 'http-403') throw new Error(INVALID);
  const origin = `http://${HOSTNAME}:${String(hostPort)}`;
  const describe = await mappedRpc(origin, cookie, 'settings/describe', {});
  const describeRecord =
    typeof describe === 'object' && describe !== null && !Array.isArray(describe)
      ? (describe as Record<string, unknown>)
      : {};
  if (describeRecord.ok !== true || describeRecord.status !== 200) throw new Error(INVALID);
  const workspace = await bindWorkWorkspace(origin, cookie);
  return { origin, cookie, workspace };
}

export async function startWeb(
  lifecycle: UserImageLifecycle,
  name: string,
  overlay: PublishedOverlay,
  network: WebNetwork,
  remaining: () => number,
  evidence: ManagedPolicyEvidence,
  stage: 'start' | 'control' | 'restart',
  profiles: ProfileRecorder,
  browser?: {
    runtime: BrowserRuntime;
    profile: string;
    screenshot: string;
    roster: readonly string[];
    pluginPage?: MappedHostPluginPageOptions;
    onStarted?: WebStartedHook;
  },
): Promise<{ hostPort: number; observation: unknown; browser?: MappedHostAcceptResult }> {
  lifecycle.registerContainer(name);
  const summary = parseJsonRecord(
    await runWebStartup(lifecycle.command, {
      container: name,
      imageId: lifecycle.imageId,
      runId: lifecycle.runId,
      stateVolume: lifecycle.stateVolume,
      workVolume: lifecycle.workVolume,
      overlay: overlay.path,
      seccomp: lifecycle.seccomp,
      network,
      trustedHost: HOSTNAME,
      // The product's registry env for the overlay's registries (#608), not a hand copy.
      env: {
        [API_KEY_ENV]: API_KEY_VALUE,
        DSH_TEAM_INSTANCE_TOKEN: KNOWLEDGE_TOKEN,
        ...registryEnvironment(overlay.pluginRegistries),
      },
      onStarted: browser?.onStarted,
    }),
  );
  const hostPort = requirePort(summary);
  const logs = docker(lifecycle.command, ['logs', name]);
  const observation = await waitObservation(lifecycle.command, name, remaining);
  // Retain acquired facts before schema, browser, or policy qualification can reject them.
  evidence.record(
    stage === 'control'
      ? { controlObservation: observation }
      : stage === 'start'
        ? { startPort: hostPort, startObservation: observation }
        : { restartPort: hostPort, restartObservation: observation },
  );
  profiles.capture(stage === 'control' ? 'control-runtime' : `${stage}-runtime`);
  if (browser === undefined) {
    return { hostPort, observation };
  }
  const announced = requireStringField(summary, 'announcedHost');
  const { origin, cookie, workspace } = await qualifyHostSession(hostPort, logs, announced);
  const browserResult = await acceptObservation({
    origin,
    cookie,
    extraFlags: mappedFlags(HOSTNAME),
    screenshot: browser.screenshot,
    browserMs: Math.min(60_000, remaining()),
    composition: true,
    runtime: browser.runtime,
    profile: browser.profile,
    receiptFile: `${browser.profile}.receipt.json`,
    expectedHost: HOSTNAME,
    expectedRoster: browser.roster,
    workspace,
    preserveModels: 'alpha,beta',
    expectedDefault: 'beta',
    ...(browser.pluginPage === undefined ? {} : { pluginPage: browser.pluginPage }),
  });
  recordBrowserObservation(evidence, stage, browserResult);
  profiles.capture(stage === 'start' ? 'start-browser' : 'restart-browser');
  return { hostPort, observation, browser: browserResult };
}

/**
 * Every delivered plugin loaded (#393): DSH 0.2.1 skips an incompatible bundle, disables an inserted
 * row or leaves an optional entry inactive and still boots (see `rejectPluginFailures`).
 * permission-tiers is host-only, so its evidence is the effective managed tier and the injected
 * execution service; the knowledge-base host half is evidenced by its active loader row.
 */
function assertPluginsLoaded(
  lifecycle: UserImageLifecycle,
  name: string,
  observation: unknown,
  network: WebNetwork,
) {
  const logs = lifecycle.command(['logs', name], 30_000);
  if (logs.error !== undefined || logs.status !== 0) throw new Error(INVALID);
  rejectPluginFailures(logs, INVALID);
  const { permissions, knowledgeBase } = parseJsonRecord(JSON.stringify(observation));
  if (!isDeepStrictEqual(permissions, MANAGED_YOLO_PERMISSIONS))
    throw new Error(`${INVALID}: managed permission tier`);
  if (!isDeepStrictEqual(knowledgeBase, knowledgeBaseLoaded(network)))
    throw new Error(`${INVALID}: knowledge-base plugin row`);
}

export async function acceptManaged(
  lifecycle: UserImageLifecycle,
  overlay: PublishedOverlay,
  network: WebNetwork,
  remaining: () => number,
  runtime: BrowserRuntime,
  work: string,
  evidence: ManagedPolicyEvidence,
  profiles: ProfileRecorder,
  expected: ManagedPolicyRuntimeExpectation,
  label: 'start' | 'restart',
  options: { pluginPage?: MappedHostPluginPageOptions; onStarted?: WebStartedHook } = {},
): Promise<{
  hostPort: number;
  observation: unknown;
  screenshot: string;
  browser: MappedHostAcceptResult;
}> {
  const screenshot = join(managedPolicyEvidenceRoot(lifecycle.runId), `${label}.png`);
  const name = `dsh-team-test-${lifecycle.runId}-${label}`;
  const started = await startWeb(
    lifecycle,
    name,
    overlay,
    network,
    remaining,
    evidence,
    label,
    profiles,
    {
      runtime,
      profile: join(work, `chrome-${label}`),
      screenshot,
      roster: MANAGED_BOOT_ROSTER,
      ...options,
    },
  );
  assertManagedPolicyRuntime(started.observation, expected);
  assertPluginsLoaded(lifecycle, name, started.observation, network);
  if (started.browser === undefined) throw new Error(INVALID);
  requireAccepted(started.browser, screenshot, expected.defaultModel);
  return {
    hostPort: started.hostPort,
    observation: started.observation,
    screenshot,
    browser: started.browser,
  };
}
