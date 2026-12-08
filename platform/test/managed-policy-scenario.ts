import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeManagedConfig } from '../src/managed-config/index.ts';
import type { ManagedComposition } from '../src/managed-config/index.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';
import { isolatedBrowserRuntime, rescueChrome } from '../../scripts/probe-browser-runtime.mjs';
import { webAddress } from './web-startup-fixture.ts';
import type { WebNetwork } from './web-startup-fixture.ts';
import {
  createManagedPolicyEvidence,
  type ManagedPolicyEvidence,
  type ManagedPolicyStage,
} from './managed-policy-evidence.ts';
import {
  assertRuntimeRejected,
  controlEmployeePolicyFailure,
  liveCopyReenablesPersonalModels,
  parseManagedPolicyRuntime,
  SHIPPED_PRESET_IDS,
  RETAINED_TOOLS,
  type ManagedPolicyRuntimeExpectation,
} from './managed-policy-oracle.ts';
import {
  customOfficeInsert,
  employeeHomePatch,
  PROFILE_ROWS_READ,
} from './managed-policy-employee-edit.ts';
import { createProfileRecorder, PROFILE_EDITOR_SERIALIZATION } from './managed-policy-profile.ts';
import type { ProfileRecorder } from './managed-policy-profile.ts';
import { loaderExpression, proveBundleRead } from './managed-policy-bundle-read.ts';
import {
  acceptManaged,
  API_KEY_ENV,
  API_KEY_VALUE,
  collectComposition,
  docker,
  execScript,
  installObserverScript,
  INVALID,
  lifecycleWebNetwork,
  MANAGED_POLICY_EXPECTED,
  MIGRATION_OVERLAY_SETTINGS,
  parseJsonRecord,
  publishOverlay,
  requireStringField,
  sameSet,
  startWeb,
  STATE_MARKER,
  STATE_MARKER_BODY,
  type PublishedOverlay,
} from './managed-policy-fixture.ts';

const ALT_ADDRESS = 'http://127.0.0.1:8/v1';
const CUSTOM_PRESET_ID = 'custom-office';
const CANONICAL_SEED =
  '/opt/dsh-team/profile-seed/web/node_modules/@dsh-team/zh-locale/cordis.patch.yml';
const LIVE_PATCH = '/data/home/profiles/web/node_modules/@dsh-team/zh-locale/cordis.patch.yml';
const PROFILE_PATCH = '/data/home/profiles/web/cordis.patch.yml';
const HOME_PATCH = '/data/home/cordis.patch.yml';
const CUSTOM_DESCRIPTION = 'brief-zh';
const TAMPERED_LIVE = '- id: ui-settings-models\n  disabled: false\n';
const EMPLOYEE_HOME = employeeHomePatch(API_KEY_ENV, ALT_ADDRESS);
const CUSTOM_INSERT = customOfficeInsert(CUSTOM_PRESET_ID);

const RESTART_EXPECTED: ManagedPolicyRuntimeExpectation = {
  ...MANAGED_POLICY_EXPECTED,
  presetIds: [...SHIPPED_PRESET_IDS, CUSTOM_PRESET_ID],
  descriptions: { [CUSTOM_PRESET_ID]: CUSTOM_DESCRIPTION },
  readLimits: { [CUSTOM_PRESET_ID]: 500 },
  retainedTools: {
    ...RETAINED_TOOLS,
    [CUSTOM_PRESET_ID]: ['read', 'present', 'plugin_manager'],
  },
};

function hashBytes(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function repositoryCanonicalHash(): string {
  return hashBytes(
    readFileSync(new URL('../../plugins/zh-locale/cordis.patch.yml', import.meta.url), 'utf8'),
  );
}

function seedHashScript(): string {
  return `
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
process.stdout.write(JSON.stringify({
  seed: digest(${JSON.stringify(CANONICAL_SEED)}),
  live: digest(${JSON.stringify(LIVE_PATCH)}),
}));
`;
}

function editAfterStopScript(): string {
  return `${PROFILE_ROWS_READ}
const home = ${JSON.stringify(HOME_PATCH)};
const live = ${JSON.stringify(LIVE_PATCH)};
const seed = readFileSync(${JSON.stringify(CANONICAL_SEED)}, 'utf8');
writeFileSync(home, ${JSON.stringify(EMPLOYEE_HOME)});
parsed.push({ insert: [${JSON.stringify(CUSTOM_INSERT)}] });
const bytes = dump(parsed, { lineWidth: -1 });
${PROFILE_EDITOR_SERIALIZATION}
writeFileSync(profile, serializedProfile);
writeFileSync(live, ${JSON.stringify(TAMPERED_LIVE)});
process.stdout.write(JSON.stringify({
  home: readFileSync(home, 'utf8'),
  live: readFileSync(live, 'utf8'),
  profile: readFileSync(profile, 'utf8'),
  seed,
  marker: readFileSync(${JSON.stringify(STATE_MARKER)}, 'utf8'),
}));
`;
}

function hashAfterEditScript(): string {
  return `
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
process.stdout.write(JSON.stringify({
  seed: digest(${JSON.stringify(CANONICAL_SEED)}),
  live: digest(${JSON.stringify(LIVE_PATCH)}),
  home: readFileSync(${JSON.stringify(HOME_PATCH)}, 'utf8'),
  liveBytes: readFileSync(${JSON.stringify(LIVE_PATCH)}, 'utf8'),
  profile: readFileSync(${JSON.stringify(PROFILE_PATCH)}, 'utf8'),
  marker: readFileSync(${JSON.stringify(STATE_MARKER)}, 'utf8'),
}));
`;
}

/** The control's settings stay the migration-5 ones; only its overlay drops the managed policy. */
async function publishTransportOverlay(
  directory: string,
  network: WebNetwork,
): Promise<PublishedOverlay> {
  const path = await writeManagedConfig(
    directory,
    'managedctrl1',
    JSON.stringify([{ id: 'webserver', config: { host: webAddress(network), port: 3080 } }]),
  );
  return { path, pluginRegistries: MIGRATION_OVERLAY_SETTINGS.pluginRegistries };
}

function adapterPresetIds(composition: ManagedComposition): string[] {
  return composition.presets.map((preset) =>
    typeof preset.config.id === 'string' ? preset.config.id : preset.id,
  );
}

function inertReadLimit(composition: ManagedComposition, id: string): unknown {
  const preset = composition.presets.find((entry) => entry.id === id || entry.config.id === id);
  const config = preset?.config.plugins.find((entry) => entry.id === 'tool-fs')?.config;
  if (
    typeof config !== 'object' ||
    config === null ||
    Array.isArray(config) ||
    !('readLimit' in config)
  ) {
    return undefined;
  }
  return config.readLimit;
}

async function prepareState(
  lifecycle: UserImageLifecycle,
  plugin: string,
): Promise<{
  composition: ManagedComposition;
  overlay: PublishedOverlay;
  network: WebNetwork;
  seedHash: string;
}> {
  mkdirSync(lifecycle.overlayDirectory, { recursive: true });
  execScript(lifecycle, `dsh-team-test-${lifecycle.runId}-observer`, installObserverScript(plugin));
  const hashes = parseJsonRecord(
    execScript(lifecycle, `dsh-team-test-${lifecycle.runId}-seed`, seedHashScript()),
  );
  const seedHash = requireStringField(hashes, 'seed');
  if (seedHash !== repositoryCanonicalHash() || seedHash !== requireStringField(hashes, 'live')) {
    throw new Error(INVALID);
  }
  const composition = await collectComposition(lifecycle, `dsh-team-test-${lifecycle.runId}-read`);
  if (!sameSet(adapterPresetIds(composition), SHIPPED_PRESET_IDS)) throw new Error(INVALID);
  await proveBundleRead(
    lifecycle,
    (name, script) => execScript(lifecycle, name, script),
    `dsh-team-test-${lifecycle.runId}`,
  );
  const network = lifecycleWebNetwork(lifecycle, 'start');
  const overlay = await publishOverlay(
    lifecycle.overlayDirectory,
    composition,
    API_KEY_VALUE.trim() !== '',
    network,
  );
  return { composition, overlay, network, seedHash };
}

async function editThenControl(
  lifecycle: UserImageLifecycle,
  startName: string,
  remaining: () => number,
  seedHash: string,
  evidence: ManagedPolicyEvidence,
  profiles: ProfileRecorder,
): Promise<{ home: string; live: string; profile: string }> {
  docker(lifecycle.command, ['stop', startName]);
  profiles.capture('start-stopped');
  const edited = parseJsonRecord(
    execScript(lifecycle, `dsh-team-test-${lifecycle.runId}-edit`, editAfterStopScript()),
  );
  profiles.capture('employee-edited', requireStringField(edited, 'profile'));
  if (requireStringField(edited, 'marker') !== STATE_MARKER_BODY) throw new Error(INVALID);
  if (hashBytes(requireStringField(edited, 'seed')) !== seedHash) throw new Error(INVALID);
  const home = requireStringField(edited, 'home');
  const live = requireStringField(edited, 'live');
  const profile = requireStringField(edited, 'profile');
  if (home !== EMPLOYEE_HOME || live !== TAMPERED_LIVE) throw new Error(INVALID);
  if (!profile.includes(CUSTOM_PRESET_ID)) throw new Error(INVALID);
  const controlNetwork = lifecycleWebNetwork(lifecycle, 'control');
  const transportOverlay = await publishTransportOverlay(
    lifecycle.overlayDirectory,
    controlNetwork,
  );
  const controlName = `dsh-team-test-${lifecycle.runId}-control`;
  const control = await startWeb(
    lifecycle,
    controlName,
    transportOverlay,
    controlNetwork,
    remaining,
    evidence,
    'control',
    profiles,
  );
  const controlObserved = parseManagedPolicyRuntime(control.observation);
  const failure = controlEmployeePolicyFailure(controlObserved, ALT_ADDRESS, 'alpha');
  if (failure !== undefined) throw new Error(`${INVALID}: control/${failure}`);
  assertRuntimeRejected(control.observation, RESTART_EXPECTED);
  docker(lifecycle.command, ['stop', controlName]);
  profiles.capture('control-stopped');
  return { home, live, profile };
}

function proveRestartHashes(
  lifecycle: UserImageLifecycle,
  seedHash: string,
  home: string,
  live: string,
  profile: string,
  profiles: ProfileRecorder,
): void {
  const hashes = parseJsonRecord(
    execScript(lifecycle, `dsh-team-test-${lifecycle.runId}-hash`, hashAfterEditScript()),
  );
  profiles.capture('final-hash', requireStringField(hashes, 'profile'));
  if (requireStringField(hashes, 'seed') !== seedHash) throw new Error(INVALID);
  if (requireStringField(hashes, 'home') !== home) throw new Error(INVALID);
  if (requireStringField(hashes, 'liveBytes') !== live) throw new Error(INVALID);
  if (requireStringField(hashes, 'profile') !== profile) throw new Error(INVALID);
  if (requireStringField(hashes, 'marker') !== STATE_MARKER_BODY) throw new Error(INVALID);
  if (requireStringField(hashes, 'live') === seedHash) throw new Error(INVALID);
}

export async function runManagedPolicyScenario(lifecycle: UserImageLifecycle): Promise<string> {
  const evidence = createManagedPolicyEvidence(lifecycle);
  const profiles = createProfileRecorder(
    (phase, script) =>
      execScript(lifecycle, `dsh-team-test-${lifecycle.runId}-profile-${phase}`, script),
    evidence,
  );
  let work: string | undefined;
  let failedStage: ManagedPolicyStage | undefined;
  try {
    const runtime = isolatedBrowserRuntime(lifecycle.runId);
    work = mkdtempSync(join(tmpdir(), 'dsh-team-managed-policy-'));
    const startedAt = Date.now();
    const remaining = (): number => Math.max(1, 180_000 - (Date.now() - startedAt));
    const plugin = readFileSync(new URL('./managed-policy-observer.js', import.meta.url), 'utf8');
    const prepared = await prepareState(lifecycle, plugin);
    profiles.capture('prepared');
    const startName = `dsh-team-test-${lifecycle.runId}-start`;
    failedStage = 'start';
    const start = await acceptManaged(
      lifecycle,
      prepared.overlay,
      prepared.network,
      remaining,
      runtime,
      work,
      evidence,
      profiles,
      MANAGED_POLICY_EXPECTED,
      'start',
    );
    failedStage = 'control';
    const edited = await editThenControl(
      lifecycle,
      startName,
      remaining,
      prepared.seedHash,
      evidence,
      profiles,
    );
    evidence.record({ controlRejected: true });
    failedStage = 'restart';
    const changed = await collectComposition(lifecycle, `dsh-team-test-${lifecycle.runId}-reread`);
    profiles.capture('recompose-read');
    if (!sameSet(adapterPresetIds(changed), RESTART_EXPECTED.presetIds)) throw new Error(INVALID);
    if (loaderExpression(inertReadLimit(changed, CUSTOM_PRESET_ID)) !== '250 + 250') {
      throw new Error(INVALID);
    }
    const restartNetwork = lifecycleWebNetwork(lifecycle, 'restart');
    const nextOverlay = await publishOverlay(
      lifecycle.overlayDirectory,
      changed,
      API_KEY_VALUE.trim() !== '',
      restartNetwork,
    );
    profiles.capture('recompose-published');
    await acceptManaged(
      lifecycle,
      nextOverlay,
      restartNetwork,
      remaining,
      runtime,
      work,
      evidence,
      profiles,
      RESTART_EXPECTED,
      'restart',
    );
    if (liveCopyReenablesPersonalModels(start.browser)) {
      throw new Error(INVALID);
    }
    failedStage = 'hash';
    proveRestartHashes(
      lifecycle,
      prepared.seedHash,
      edited.home,
      edited.live,
      edited.profile,
      profiles,
    );
    return evidence.finish();
  } catch (error) {
    evidence.fail(failedStage);
    throw error;
  } finally {
    if (work !== undefined) {
      await rescueChrome(join(work, 'chrome-start.receipt.json'));
      await rescueChrome(join(work, 'chrome-restart.receipt.json'));
      rmSync(work, { recursive: true, force: true });
    }
  }
}
