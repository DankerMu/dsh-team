// Independent observations for the two-package lane. Only fixed messages leave these checks:
// neither an assertion diff of a Session list nor deployment environment values belong in CI.
import { isDeepStrictEqual } from 'node:util';
import { appendFileSync, readFileSync } from 'node:fs';
import { DS_PATHS } from './deploy-backup-fixture.ts';
import { record } from './docker-cleanup.ts';
import type { DockerCommandResult } from './docker-command.ts';
import { role } from './offline-deployment-fixture.ts';
import type { PackageImage } from './offline-deployment-fixture.ts';
import { imageIdMatches } from './offline-install-evidence.ts';

const EARLY = '忙碌状态未知（平台早于忙碌检查）';

/** Only closed diagnoses from these checks can appear in the offline report. */
export class DrillFailure extends Error {}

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
    ];
    const code = codes.find((text) => result.stderr.includes(text));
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
