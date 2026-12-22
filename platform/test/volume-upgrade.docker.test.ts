import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { applyMigrations, openDatabase, writeProfilePackage } from '../src/db/index.ts';
import type { DatabaseHandle } from '../src/db/index.ts';
import { writeManagedConfig } from '../src/managed-config/index.ts';
import {
  createOrchestrator,
  lastErrorCode,
  PROFILE_INCOMPATIBLE_ERROR,
} from '../src/orchestrator/index.ts';
import type { Orchestrator } from '../src/orchestrator/index.ts';
import {
  bridgeAddress,
  createStandInPlatform,
  inspectAsync,
  instanceRpcScript,
  record,
  runNetworkAcceptance,
  startDockerInstance,
  startupClient,
  volumeProbe,
} from './container-start-docker-fixture.ts';
import { isAbsentResource } from './docker-command.ts';
import type { DockerCommandResult } from './docker-command.ts';
import { lifecycleWebNetwork, qualifyHostSession } from './managed-policy-fixture.ts';
import {
  completeOwnedTurn,
  mappedSessionRpc,
  OWNED_COMPLETION_URL,
  ownedCompletionInstallScript,
  ownedCompletionRows,
  ownedTurnCompleted,
  sessionEvents,
} from './owned-completion-fixture.ts';
import type { SessionRpc } from './owned-completion-fixture.ts';
import { runOneShot } from './one-shot-container.ts';
import { profileSeedOracle, profileSeedScript } from './profile-seed-fixture.ts';
import { STAGE1_PLUGIN_CONTEXTS, userImageBuildArgs } from './user-image-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';
import { execWebScript, runWebStartup, webAddress } from './web-startup-fixture.ts';
import type { WebContainer } from './web-startup-fixture.ts';

// The pre-upgrade main commit (this branch's parent): its user image is the real stage-1 image.
const STAGE1_COMMIT = '3482a5205be018c0716b5bd4e7718023f8e3af98';
const HOST = 'dsh-team-managed.invalid';
const AUTHORITY = 'volume-upgrade.example:8443';
const KEY_ENV = 'DMXAPI_KEY';
const MARKER = '/data/work/dsh-team-legacy-marker.txt';
const MARKER_BODY = 'stage-1 workspace file survives the DSH 0.2.1-rc.2 upgrade\n';
const PROMPT = 'stage-1 Session survives the DSH 0.2.1-rc.2 upgrade';
// A placed digest equal to neither the stage-1 copies nor the current seeds (#819).
const FOREIGN_PLACED = '0'.repeat(64);
// images/dsh-user/catalog.json ids in ascending order, written down independently of the catalog.
const CATALOG_IDS = [
  'dsh-better-sidebar',
  'dsh-sidebar-onlyoffice',
  'knowledge-base',
  'office-agents',
  'office-hints',
  'permission-tiers',
  'platform-nav',
  'zh-locale',
];
// 0.2.0-rc.2 announced its loopback URL plus a LAN suffix; 0.2.1 parsing rejects this line.
const STAGE1_LAUNCH =
  /(?:^|\r?\n)dsh web: http:\/\/127\.0\.0\.1:3080\/\?token=([A-Za-z0-9_-]+)(?: \(LAN: http:\/\/[^\s/?]+:3080\/\?token=[A-Za-z0-9_-]+\))?(?:\r?\n|$)/;

function stage1Token(logs: string): string | undefined {
  return STAGE1_LAUNCH.exec(logs)?.[1];
}

/** Failures report only the verb, exit facts and timing: args and output may carry credentials. */
function failure(verb: string, result: DockerCommandResult, elapsed: number, timeout: number) {
  return new Error(
    `Volume upgrade Docker ${verb} failed (status ${String(result.status)}, signal ${result.signal ?? 'null'}, ${String(elapsed)}ms of ${String(timeout)}ms)`,
  );
}

function docker(lifecycle: UserImageLifecycle, args: string[], timeout = 30_000): string {
  const started = performance.now();
  const result = lifecycle.command(args, timeout);
  const elapsed = Math.round(performance.now() - started);
  if (result.status !== 0 || result.error !== undefined)
    throw failure(args[0] ?? 'operation', result, elapsed, timeout);
  return result.stdout;
}

// One-shot failures keep the replaced foreground command's verb.
const ONE_SHOT_VERB = 'run';

/** Elapsed spans the four CLI calls, so it may exceed the `wait` bound. */
function oneShot(lifecycle: UserImageLifecycle, args: string[], timeout = 30_000): string {
  const started = performance.now();
  const result = runOneShot(lifecycle.command, args, timeout);
  if (result.status !== 0 || result.error !== undefined)
    throw failure(ONE_SHOT_VERB, result, Math.round(performance.now() - started), timeout);
  return result.stdout;
}

/** `git archive <commit> <user-image sources> | tar -x`; a missing object fails, never skips. */
function extractStage1Sources(repositoryRoot: string, directory: string): void {
  const paths = ['images/dsh-user', ...STAGE1_PLUGIN_CONTEXTS.map((plugin) => `plugins/${plugin}`)];
  const archive = spawnSync('git', ['-C', repositoryRoot, 'archive', STAGE1_COMMIT, ...paths], {
    maxBuffer: 64 * 1024 * 1024,
  });
  if (archive.status !== 0 || archive.error !== undefined)
    throw new Error(`Stage-1 commit ${STAGE1_COMMIT} is not available in this checkout`);
  const extract = spawnSync('tar', ['-x', '-C', directory], { input: archive.stdout });
  if (extract.status !== 0 || extract.error !== undefined)
    throw new Error('Stage-1 source extraction failed');
  const dockerfile = readFileSync(join(directory, 'images/dsh-user/Dockerfile'), 'utf8');
  if (!dockerfile.includes('@deepseek-ai/dsh@0.2.0-rc.2'))
    throw new Error('Stage-1 Dockerfile must pin @deepseek-ai/dsh@0.2.0-rc.2');
}

function buildStage1Image(lifecycle: UserImageLifecycle, sources: string): string {
  // Explicit tag: Docker reports an untagged missing name as `<name>:latest`, which the exact
  // absence predicate would not match.
  const tag = `dsh-team-test-${lifecycle.runId}:legacy-0.2.0-rc.2`;
  lifecycle.registerResource('image', tag, { 'dsh-team.test-run': lifecycle.runId });
  docker(
    lifecycle,
    userImageBuildArgs(lifecycle.runId, tag, undefined, sources, undefined, STAGE1_PLUGIN_CONTEXTS),
    600_000,
  );
  const imageId = docker(lifecycle, ['image', 'inspect', '--format', '{{.Id}}', tag]).trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) throw new Error('Stage-1 image identity missing');
  const probe = `dsh-team-test-${lifecycle.runId}-legacy-version`;
  lifecycle.registerContainer(probe);
  const version = oneShot(lifecycle, [
    '--name',
    probe,
    '--label',
    `dsh-team.test-run=${lifecycle.runId}`,
    '--network',
    'none',
    imageId,
    'dsh',
    '--version',
  ]).trim();
  if (version !== '0.2.0-rc.2') throw new Error(`Stage-1 image reports DSH ${version}`);
  return imageId;
}

/** Orchestrator volume names/labels, pre-created and first mounted (copy-up) by stage 1. */
function initializeStage1Volumes(lifecycle: UserImageLifecycle, userId: string, image: string) {
  const ownership = { 'dsh-team.user': userId, 'dsh-team.test-run': lifecycle.runId };
  for (const volume of [lifecycle.stateVolume, lifecycle.workVolume]) {
    lifecycle.registerResource('volume', volume, ownership);
    docker(lifecycle, [
      'volume',
      'create',
      ...Object.entries(ownership).flatMap(([label, value]) => ['--label', `${label}=${value}`]),
      volume,
    ]);
  }
  const init = `dsh-team-test-${lifecycle.runId}-legacy-init`;
  lifecycle.registerContainer(init);
  oneShot(lifecycle, [
    '--name',
    init,
    '--label',
    `dsh-team.test-run=${lifecycle.runId}`,
    '--network',
    'none',
    '--mount',
    `type=volume,source=${lifecycle.stateVolume},target=/data/home`,
    '--mount',
    `type=volume,source=${lifecycle.workVolume},target=/data/work`,
    image,
    'node',
    '--input-type=module',
    '-e',
    ownedCompletionInstallScript(),
  ]);
}

/**
 * Session headers of every generation log of one Session, observed read-only. 0.2.1
 * `dsh-session-persistence-jsonl` defaults to zstd (`<sessionDir>/v4.jsonl.zstd`); plain `.jsonl`
 * stays covered in case the stage-1 release wrote it. A zstd log is read whole and decompressed in
 * memory only; logs above 8 MiB or failing decompression are recorded as skipped, never judged.
 * The header line is tagged `type: "session"` (dsh-session-format-v1-to-v2 `encodeHeader`).
 */
function sessionHeaderScript(sessionId: string): string {
  return `
import { createHash } from 'node:crypto';
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
const MAX_LOG_BYTES = 8 * 1024 * 1024;
const headers = [];
const skipped = [];
const plainHead = (path) => {
  const handle = openSync(path, 'r');
  const buffer = Buffer.alloc(65536);
  const length = readSync(handle, buffer, 0, buffer.length, 0);
  closeSync(handle);
  return buffer.subarray(0, length);
};
const zstdLog = (path, file) => {
  if (statSync(path).size > MAX_LOG_BYTES) {
    skipped.push({ file, reason: 'oversized' });
    return undefined;
  }
  try {
    return zstdDecompressSync(readFileSync(path), { maxOutputLength: 8 * MAX_LOG_BYTES });
  } catch {
    skipped.push({ file, reason: 'decompress' });
    return undefined;
  }
};
const compressionOf = (name) =>
  name.endsWith('.jsonl.zstd') ? 'zstd' : name.endsWith('.jsonl') ? 'none' : undefined;
const walk = (directory, depth) => {
  if (depth > 6) return;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path, depth + 1);
    const compression = entry.isFile() ? compressionOf(entry.name) : undefined;
    if (compression === undefined) continue;
    const bytes = compression === 'zstd' ? zstdLog(path, entry.name) : plainHead(path);
    if (bytes === undefined) continue;
    try {
      const header = JSON.parse(bytes.toString('utf8').split('\\n')[0]);
      if (header.type === 'session' && header.id === ${JSON.stringify(sessionId)})
        headers.push({ file: entry.name, formatVersion: header.version, compression });
    } catch {}
  }
};
walk('/data/home/sessions', 0);
const profile = readFileSync('/data/home/profiles/web/package.json');
process.stdout.write(JSON.stringify({
  headers: headers.sort((left, right) => left.file.localeCompare(right.file)),
  skipped,
  bundles: JSON.parse(profile).dsh?.profile?.bundles ?? null,
  profileSha256: createHash('sha256').update(profile).digest('hex'),
  marker: readFileSync(${JSON.stringify(MARKER)}, 'utf8'),
}));`;
}

/** Stage-1 Web on its own bridge with a wildcard overlay; one real Session and one owned turn. */
async function stage1Session(lifecycle: UserImageLifecycle, image: string) {
  const network = lifecycleWebNetwork(lifecycle, 'legacy');
  const overlay = await writeManagedConfig(
    lifecycle.overlayDirectory,
    'stageoneweb1',
    JSON.stringify([
      // 0.2.0-rc.2 accepts only 127.0.0.1 or 0.0.0.0; loopback is unreachable via publication.
      { id: 'webserver', config: { host: '0.0.0.0', port: 3080 } },
      {
        id: 'llm-pi-ai',
        config: {
          providers: {
            intranet: {
              displayName: '内网模型',
              apiKeyEnv: KEY_ENV,
              api: 'openai-completions',
              baseURL: OWNED_COMPLETION_URL,
              models: [{ id: 'owned', name: 'owned' }],
            },
          },
        },
      },
      { id: 'agent-default-model', config: { provider: 'intranet', model: 'owned' } },
      ...ownedCompletionRows(),
    ]),
  );
  const container: WebContainer = {
    container: `dsh-team-test-${lifecycle.runId}-legacy-web`,
    imageId: image,
    runId: lifecycle.runId,
    stateVolume: lifecycle.stateVolume,
    workVolume: lifecycle.workVolume,
    overlay,
    seccomp: lifecycle.seccomp,
    network,
    trustedHost: HOST,
    env: { [KEY_ENV]: 'stage1-owned-nonsecret' },
    announced: (logs) => stage1Token(logs) !== undefined,
  };
  lifecycle.registerContainer(container.container);
  const startup = record(JSON.parse(await runWebStartup(lifecycle.command, container)));
  const logs = docker(lifecycle, ['logs', '--tail', '50', container.container]);
  if (typeof startup.hostPort !== 'number') throw new Error('Stage-1 Web publication missing');
  const host = await qualifyHostSession(
    startup.hostPort,
    logs,
    webAddress(network),
    stage1Token(logs),
  );
  const sessionId = await completeOwnedTurn(mappedSessionRpc(host.origin, host.cookie), PROMPT);
  execWebScript(
    lifecycle.command,
    container,
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(MARKER)}, ${JSON.stringify(MARKER_BODY)});`,
  );
  const observed = record(
    JSON.parse(execWebScript(lifecycle.command, container, sessionHeaderScript(sessionId))),
  );
  docker(lifecycle, ['stop', container.container]);
  docker(lifecycle, ['rm', container.container]);
  return { sessionId, observed };
}

/** 0.2.1 reads the stage-1 profile bundles as incompatible; the read-only mount keeps them. */
function skippedBeforeReset(lifecycle: UserImageLifecycle): Record<string, unknown> {
  const name = `dsh-team-test-${lifecycle.runId}-legacy-dump`;
  lifecycle.registerContainer(name);
  return record(
    JSON.parse(
      oneShot(
        lifecycle,
        [
          '--name',
          name,
          '--label',
          `dsh-team.test-run=${lifecycle.runId}`,
          '--network',
          'none',
          '--mount',
          `type=volume,source=${lifecycle.stateVolume},target=/data/home,readonly,volume-nocopy`,
          lifecycle.imageId,
          'python3',
          '-c',
          `
import json, subprocess
run = subprocess.run(["dsh", "--profile", "web", "--dump-default-config"], capture_output=True, timeout=60)
lines = run.stderr.decode("utf-8", "replace").splitlines()
print(json.dumps({"exit": run.returncode, "skippingBundle": any(line.startswith("dsh: skipping profile bundle") for line in lines)}))
`,
        ],
        90_000,
      ),
    ),
  );
}

/** The user's preinstalled-package sync audits as `{package, outcome}`, sorted by package. */
function syncAudits(database: DatabaseHandle, userId: string): unknown[] {
  return database
    .prepare(
      "SELECT details FROM audit_events WHERE event_type='instance.profile-synced' AND target=?",
    )
    .all(userId)
    .map((row) => record(JSON.parse(String(record(row).details))))
    .sort((left, right) => String(left.package).localeCompare(String(right.package)));
}

/** The user's sync records; after a reset and start each is only a placed digest. */
function syncRecords(database: DatabaseHandle, userId: string): unknown[] {
  return database
    .prepare(
      'SELECT package, placed_sha256, skipped_seed_sha256, pending_seed_sha256 FROM profile_packages WHERE user_id=? ORDER BY package',
    )
    .all(userId);
}

const placedOnly = (id: string) => ({
  package: id,
  placed_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
  skipped_seed_sha256: null,
  pending_seed_sha256: null,
});

/**
 * The stage-1 volume started as-is on 0.2.1 is rejected by the managed composition before any
 * network or container exists: an error row without a container and a coded audit, never an
 * automatic reset. That terminal state is what the following reset accepts.
 */
async function startBeforeReset(
  owner: Orchestrator,
  lifecycle: UserImageLifecycle,
  database: DatabaseHandle,
  userId: string,
): Promise<{ status: unknown; code: string | null }> {
  const outcome = await startDockerInstance(owner, lifecycle, userId, AUTHORITY).then(
    () => 'started',
    () => 'failed',
  );
  expect(outcome).toBe('failed');
  const row = record(database.prepare('SELECT * FROM instances WHERE user_id=?').get(userId));
  expect(row.status).toBe('error');
  expect(row.container_id).toBeNull();
  expect(row.last_error).toBe(PROFILE_INCOMPATIBLE_ERROR);
  const audit = record(
    database
      .prepare(
        "SELECT details FROM audit_events WHERE event_type='instance.start-failed' AND target=? ORDER BY id DESC LIMIT 1",
      )
      .get(userId),
  );
  expect(audit.details).toBe('{"code":"profile-incompatible"}');
  for (const [kind, name] of [
    ['container', `dsh-team-u-${userId}`],
    ['network', `dsh-team-net-${userId}`],
  ] as const)
    expect(isAbsentResource(lifecycle.command([kind, 'inspect', name], 15_000), kind, name)).toBe(
      true,
    );
  const code = typeof row.last_error === 'string' ? lastErrorCode(row.last_error) : null;
  return { status: row.status, code };
}

async function upgradeScenario(lifecycle: UserImageLifecycle): Promise<string> {
  const userId = lifecycle.runId.replaceAll('-', '').slice(0, 12);
  const sources = mkdtempSync(join(tmpdir(), 'dsh-team-test-stage1-'));
  const database = openDatabase(join(dirname(lifecycle.overlayDirectory), 'volume-upgrade.db'));
  const platformName = `dsh-team-test-platform-${lifecycle.runId}`;
  const { client } = startupClient(lifecycle);
  const owner = createOrchestrator({
    client,
    database,
    config: loadConfig({
      PLATFORM_PUBLIC_URL: `http://${AUTHORITY}`,
      PLATFORM_CONTAINER_NAME: platformName,
    }),
  });
  try {
    extractStage1Sources(lifecycle.repositoryRoot, sources);
    const stage1Image = buildStage1Image(lifecycle, sources);
    initializeStage1Volumes(lifecycle, userId, stage1Image);
    const stage1 = await stage1Session(lifecycle, stage1Image);
    expect(stage1.observed.marker).toBe(MARKER_BODY);
    const dump = skippedBeforeReset(lifecycle);
    expect(dump.skippingBundle).toBe(true);

    applyMigrations(database);
    lifecycle.registerResource('container', `dsh-team-u-${userId}`, { 'dsh-team.user': userId });
    database
      .prepare("INSERT INTO users VALUES (?, ?, 'unused', 'employee', 'active', 1)")
      .run(userId, `${userId}@volume-upgrade.example`);
    // A stage-1 account at rest: a stopped row without a container, as retirement leaves it.
    database.prepare("INSERT INTO instances(user_id,status) VALUES (?,'stopped')").run(userId);
    // The stage-1 office and locale copies are the seeds' versions with other content. Records
    // naming another placed digest make them employee-managed, so the sync skips them instead of
    // replacing them before the composition; the six absent packages skip without a record.
    for (const id of ['office-agents', 'zh-locale'])
      writeProfilePackage(database, userId, id, {
        placedSha256: FOREIGN_PLACED,
        skippedSeedSha256: null,
        pendingSeedSha256: null,
      });
    createStandInPlatform(lifecycle, platformName);
    const beforeReset = await startBeforeReset(owner, lifecycle, database, userId);
    const skipped = CATALOG_IDS.map((id) => ({ package: id, outcome: 'skipped' }));
    expect(syncAudits(database, userId)).toEqual(skipped);
    expect(syncRecords(database, userId)).toEqual(
      CATALOG_IDS.map((id) => ({
        package: id,
        placed_sha256: ['office-agents', 'zh-locale'].includes(id) ? FOREIGN_PLACED : null,
        skipped_seed_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
        pending_seed_sha256: null,
      })),
    );
    const restore = () =>
      owner.restoreUserProfiles({
        userId,
        config: { userImage: lifecycle.imageId, seccompProfilePath: lifecycle.seccomp },
      });
    await restore();
    const reset = record(database.prepare('SELECT * FROM instances WHERE user_id=?').get(userId));
    expect(reset.status).toBe('stopped');
    expect(reset.container_id).toBeNull();
    profileSeedOracle()(await volumeProbe(lifecycle, userId, profileSeedScript, 'fresh'));
    // The oracle's own uid1001 edit probe changed the live profile; reset it once more.
    await restore();
    const started = await startDockerInstance(owner, lifecycle, userId, AUTHORITY);
    const container = await inspectAsync(lifecycle, started.containerId);
    expect(container.Image).toBe(lifecycle.imageId);
    const row = record(database.prepare('SELECT * FROM instances WHERE user_id=?').get(userId));
    expect(row.status).toBe('running');
    if (typeof row.dsh_cookie !== 'string') throw new Error('Upgraded instance not authenticated');
    // The reset dropped the records; its seed copies are placed again without an audit.
    expect(syncAudits(database, userId)).toEqual(skipped);
    expect(syncRecords(database, userId)).toEqual(CATALOG_IDS.map(placedOnly));
    const exec = async (script: string) => {
      const result = await lifecycle.commandAsync(
        [
          'exec',
          '--user',
          '1001',
          started.containerId,
          'node',
          '--input-type=module',
          '-e',
          script,
        ],
        15_000,
      );
      if (result.status !== 0 || result.error !== undefined)
        throw new Error('Upgraded instance probe failed');
      return result.stdout;
    };
    const target = {
      host: bridgeAddress(container, userId),
      authority: AUTHORITY,
      origin: `http://${AUTHORITY}`,
      cookie: row.dsh_cookie,
    };
    const rpc: SessionRpc = async (method, args) =>
      record(JSON.parse(await exec(instanceRpcScript(target, method, args, randomUUID()))));
    const list = await rpc('session/list', { _request: {} });
    expect(
      Array.isArray(list.items) &&
        list.items.some((item: unknown) => record(item).sessionId === stage1.sessionId),
    ).toBe(true);
    expect(ownedTurnCompleted(await sessionEvents(rpc, stage1.sessionId), PROMPT)).toBe(true);
    const upgraded = record(JSON.parse(await exec(sessionHeaderScript(stage1.sessionId))));
    expect(upgraded.marker).toBe(MARKER_BODY);

    const networkId = String(
      record(record(record(container.NetworkSettings).Networks)[`dsh-team-net-${userId}`])
        .NetworkID,
    );
    await owner.stopUserContainer({ userId, reason: 'admin' });
    for (const [kind, id] of [
      ['container', started.containerId],
      ['network', networkId],
    ] as const)
      expect(isAbsentResource(lifecycle.command([kind, 'inspect', id], 15_000), kind, id)).toBe(
        true,
      );
    return JSON.stringify({
      stage1: {
        dsh: '0.2.0-rc.2',
        bundles: stage1.observed.bundles,
        profileSha256: stage1.observed.profileSha256,
        sessionHeaders: stage1.observed.headers,
        skippedLogs: stage1.observed.skipped,
      },
      skippedBeforeReset: dump.skippingBundle,
      dumpExit: dump.exit,
      startBeforeReset: beforeReset,
      profilesEqual: true,
      markerIntact: true,
      sessionReadable: true,
      upgraded: {
        bundles: upgraded.bundles,
        profileSha256: upgraded.profileSha256,
        sessionHeaders: upgraded.headers,
        skippedLogs: upgraded.skipped,
      },
      retired: true,
    });
  } finally {
    await owner.drain();
    database.close();
    rmSync(sources, { recursive: true, force: true });
  }
}

/** Distinct format versions of a non-empty header list; each must be a positive safe integer. */
function headerVersions(headers: unknown): number[] {
  expect(Array.isArray(headers) && headers.length > 0).toBe(true);
  const versions = (headers as unknown[]).map((header) => record(header).formatVersion);
  for (const version of versions)
    expect(Number.isSafeInteger(version) && Number(version) > 0).toBe(true);
  return [...new Set(versions as number[])].sort((left, right) => left - right);
}

it('resets a stage-1 DSH 0.2.0-rc.2 volume pair to the 0.2.1-rc.2 seed and keeps its Session and files', async () => {
  await runNetworkAcceptance(upgradeScenario, 'volume upgrade', (summary) => {
    expect(JSON.parse(summary)).toMatchObject({
      stage1: { dsh: '0.2.0-rc.2' },
      skippedBeforeReset: true,
      startBeforeReset: { status: 'error', code: 'profile-incompatible' },
      profilesEqual: true,
      markerIntact: true,
      sessionReadable: true,
      retired: true,
    });
    // The recorded summary carries the observed version; stage-1 and upgraded logs must agree.
    const { stage1, upgraded } = JSON.parse(summary) as Record<string, Record<string, unknown>>;
    expect(headerVersions(upgraded?.sessionHeaders)).toEqual(
      headerVersions(stage1?.sessionHeaders),
    );
  });
});
