// Independent observations for the two-package lane. Only fixed messages leave these checks:
// neither an assertion diff of a Session list nor deployment environment values belong in CI.
import { isDeepStrictEqual } from 'node:util';
import { appendFileSync, readFileSync } from 'node:fs';
import { waitForBackupIdle } from './backup-restore-fixture.ts';
import { DS_PATHS } from './deploy-backup-fixture.ts';
import { record } from './docker-cleanup.ts';
import type { DockerCommand, DockerCommandResult } from './docker-command.ts';
import { UnsettledOfflineCommand } from './offline-command-fixture.ts';
import { OfflineVolumeFailure } from './offline-volumes-fixture.ts';
import { role } from './offline-deployment-fixture.ts';
import type { PackageImage } from './offline-deployment-fixture.ts';
import { imageIdMatches } from './offline-install-evidence.ts';

const EARLY = '忙碌状态未知（平台早于忙碌检查）';

/** Only closed diagnoses from these checks can appear in the offline report. */
export class DrillFailure extends Error {}

class DrillStepFailure extends Error {}

// Docker errors can contain arguments, credentials and response bodies. Never retain the raw
// cause on the reported error, including when retirement itself has several failures.
function diagnoses(error: unknown): string[] {
  if (error instanceof AggregateError) return error.errors.flatMap(diagnoses);
  if (
    error instanceof DrillFailure ||
    error instanceof UnsettledOfflineCommand ||
    error instanceof OfflineVolumeFailure
  )
    return [error.message];
  return [];
}

export async function drillStep<T>(stage: string, action: () => T | Promise<T>): Promise<T> {
  const start = performance.now();
  let reason: string | undefined;
  try {
    return await action();
  } catch (error) {
    reason = [...new Set(diagnoses(error))].join(', ') || 'unclassified';
    const suffix = reason === 'unclassified' ? '' : ': ' + reason;
    throw new DrillStepFailure(`upgrade drill failed at ${stage}${suffix}`);
  } finally {
    const ms = Math.round(performance.now() - start);
    process.stdout.write(
      `upgrade-drill ${JSON.stringify({ stage, passed: reason === undefined, ms, reason })}\n`,
    );
  }
}

export async function withDrillCleanup(action: () => Promise<void>, cleanup: () => Promise<void>) {
  const failures: DrillStepFailure[] = [];
  for (const task of [action, cleanup]) {
    try {
      await task();
    } catch (error) {
      failures.push(
        error instanceof DrillStepFailure ? error : new DrillStepFailure('upgrade drill failed'),
      );
    }
  }
  if (failures.length === 1 && failures[0]) throw failures[0];
  if (failures.length)
    throw new AggregateError(failures, failures.map((error) => error.message).join('; '));
}

function busyDiagnosis(result: DockerCommandResult) {
  if (result.status === 1 && !result.error && !result.signal) {
    if (result.stdout.includes('\t状态未知\n')) return 'unknown state';
    if (result.stdout.includes('\t回合运行中\n')) return 'active turn';
    if (result.stdout.includes('\t编辑器打开\n')) return 'open editor';
  }
  return 'unconfirmed probe';
}

export async function waitForIdleDeployment(
  command: DockerCommand,
  clock?: Parameters<typeof waitForBackupIdle>[1],
) {
  let reason = 'unconfirmed probe';
  try {
    await waitForBackupIdle(
      (args, timeout) =>
        Promise.resolve().then(() => {
          reason = 'unconfirmed probe';
          const result = command(args, timeout ?? 30_000);
          reason = busyDiagnosis(result);
          return result.status === 0 && !result.error && !result.signal && result.stderr === ''
            ? result.stdout
            : 'unknown';
        }),
      clock,
    );
  } catch {
    throw new DrillFailure('busy did not confirm idle: ' + reason);
  }
}

/** Both packages can ship identical Compose bytes. Only the invocation's private, installed
 * old copy gets a YAML comment. Never change the checkout model, either package or a backup. */
export function composeVersions(path: string, fresh: Buffer, installedPackage?: Buffer) {
  if (installedPackage) {
    if (!readFileSync(path).equals(installedPackage))
      throw new DrillFailure('wrong initial Compose');
    appendFileSync(path, '\n# Pre-upgrade offline deployment\n');
  }
  const original = readFileSync(path);
  if (original.equals(fresh)) throw new DrillFailure('indistinguishable Compose snapshots');
  return { old: original, new: fresh };
}

export const matchesVersion = (
  snapshots: ReturnType<typeof composeVersions>,
  version: 'old' | 'new',
  actual: Buffer,
) => snapshots[version].equals(actual);

/** The drill has no authority to retag different third-party images on the shared host.
 * A pair from the same pinned amd64 member changes only project-owned images. */
export function assertUpgradePair(
  previous: readonly PackageImage[],
  fresh: readonly PackageImage[],
) {
  if (!isDeepStrictEqual(role(previous, 'documentserver'), role(fresh, 'documentserver')))
    throw new DrillFailure('different Document Server archives');
  for (const name of ['platform', 'user'] as const) {
    const before = role(previous, name);
    const after = role(fresh, name);
    if (
      before.tag === after.tag ||
      before.manifest === after.manifest ||
      before.config === after.config
    )
      throw new DrillFailure(`indistinguishable ${name} versions`);
  }
}

export interface Release {
  readonly platform: string;
  readonly user: string;
  readonly documentserver: string;
  readonly holder: string;
  readonly platformTag: string | undefined;
  readonly userTag: string | undefined;
  readonly composeMatches: boolean;
  readonly local: string | undefined;
}

export function assertRelease(images: readonly PackageImage[], actual: Release, checkout?: string) {
  for (const image of images) {
    if (!imageIdMatches(actual[image.role], image))
      throw new DrillFailure(`wrong ${image.role} image`);
  }
  if (!actual.composeMatches) throw new DrillFailure('wrong Compose file');
  if (actual.holder !== actual.platform) throw new DrillFailure('wrong namespace holder image');
  if (actual.platformTag !== (checkout === 'stage2' ? undefined : role(images, 'platform').tag))
    throw new DrillFailure('wrong platform tag');
  if (actual.userTag !== role(images, 'user').tag) throw new DrillFailure('wrong employee tag');
  if (checkout && actual.local !== (checkout === 'stage2' ? actual.platform : checkout))
    throw new DrillFailure('local platform tag lost');
}

interface BackupSource {
  readonly dataDir: string;
  readonly managedDir: string;
  readonly tag: string;
  readonly id: string;
  readonly employee: string | undefined;
}

/** Never let the restore write outside the two directories and volumes of this invocation. */
export function assertBackup(value: unknown, source: BackupSource, interrupted: boolean) {
  const backup = record(value);
  if (backup.dataDir !== source.dataDir || backup.managedConfigDir !== source.managedDir)
    throw new DrillFailure('backup directories differ from the deployment');
  const platform = Array.isArray(backup.images)
    ? backup.images.map(record).filter((image) => image.role === 'platform')
    : [];
  if (platform.length !== 1 || platform[0]?.tag !== source.tag || platform[0].id !== source.id)
    throw new DrillFailure('backup platform identity mismatch');
  if (!isDeepStrictEqual(backup.interrupted, interrupted ? [{ reason: EARLY }] : []))
    throw new DrillFailure('backup interruption mismatch');
  assertVolumes(backup, source.employee);
}

function assertVolumes(backup: Record<string, unknown>, user: string | undefined) {
  const mounts = backup.documentServerVolumes;
  if (
    !Array.isArray(mounts) ||
    !isDeepStrictEqual(
      mounts.map((item) => record(item).mount),
      DS_PATHS,
    )
  )
    throw new DrillFailure('backup Document Server mount mismatch');
  const expected = user ? ['home', 'work'].map((kind) => `dsh-team-${kind}-${user}`) : [];
  const volumes = Array.isArray(backup.volumes) ? backup.volumes.map(record) : undefined;
  if (
    volumes?.length !== expected.length ||
    expected.some((name) => !volumes.some((entry) => entry.name === name && entry.user === user))
  )
    throw new DrillFailure('backup employee volumes mismatch');
}

export interface DrillData {
  readonly sessions: string[];
  readonly digest: string;
  readonly idleMinutes: number;
}
export function assertDrillData(expected: DrillData, actual: DrillData) {
  if (actual.idleMinutes !== expected.idleMinutes)
    throw new DrillFailure('database setting differs');
  if (actual.digest !== expected.digest) throw new DrillFailure('workspace bytes differ');
  if (!isDeepStrictEqual(actual.sessions, expected.sessions))
    throw new DrillFailure('Session list differs');
}

export function assertScript(result: DockerCommandResult, refusal?: 'early' | 'damaged') {
  if (result.error || result.signal || result.status !== (refusal ? 1 : 0)) {
    const codes = [
      'digest mismatch',
      'cannot unpack',
      'platform health',
      'cannot start',
      'cannot verify',
      'unexpected running image',
      'missing image',
      'tag has drifted',
      'backup failed',
      'import failed',
      'cannot inspect',
      'cannot read',
      'cannot list',
      'cannot stop',
      'cannot archive',
      'cannot digest',
      'cannot copy',
      'cannot create',
      'cannot write',
      'cannot rename',
      'cannot disconnect',
      'invalid employee volume',
      'unexpected Document Server volume',
      'unexpected image ID',
      '备份已完成，服务没有恢复运行',
    ];
    const code = result.stderr.includes('backup: 忙碌或状态未知')
      ? 'busy or unknown'
      : codes.find((text) => result.stderr.includes(text));
    throw new DrillFailure(
      `script failed (exit ${String(result.status)})${code ? ': ' + code : ''}`,
    );
  }
  if (!refusal) return;
  const expected =
    refusal === 'early' ? `backup: ${EARLY}` : 'restore: digest mismatch: platform-data.tar';
  if (!result.stderr.split('\n').includes(expected))
    throw new DrillFailure('unexpected refusal reason');
}
