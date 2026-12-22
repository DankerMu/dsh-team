import { writeProfilePackage } from '../src/db/index.ts';
import type { DatabaseHandle } from '../src/db/index.ts';
import { readPluginCatalog } from '../src/plugin-catalog/index.ts';

/** The seed and employee-copy digest the fake helper reports unless a test scripts a package. */
export const SYNCED_DIGEST = '5'.repeat(64);
export const SEED_VERSION = '1.0.0';

/**
 * One preinstalled package (by npm name) in the fake image seed and home volume. Unset, the seed
 * is the measured `known` digest (else SYNCED_DIGEST) at SEED_VERSION and the copy is present at
 * SEED_VERSION with digest SYNCED_DIGEST; a copy digest of null is reported unrecognized.
 */
interface FixturePackage {
  seed?: string;
  seedVersion?: string;
  copy?: 'absent' | 'unrecognized' | 'manifest' | { version: string | null; sha256: string | null };
}
export interface FixtureProfile {
  recognized: boolean;
  readonly packages: Map<string, FixturePackage>;
}

export function fixtureProfile(): FixtureProfile {
  return { recognized: true, packages: new Map() };
}

/** Placed records equal to the default seed for every catalog package: one-helper starts. */
export function seedSyncedRecords(database: DatabaseHandle, userId: string): void {
  for (const { id } of readPluginCatalog().entries)
    writeProfilePackage(database, userId, id, {
      placedSha256: SYNCED_DIGEST,
      skippedSeedSha256: null,
      pendingSeedSha256: null,
    });
}

/** The JSON input a sync script embeds as `const <name> = …;`, or undefined for other scripts. */
function scriptInput(script: string, name: string): unknown {
  const match = new RegExp(`^\\s*const ${name} = (.*);$`, 'm').exec(script);
  return match?.[1] === undefined ? undefined : JSON.parse(match[1]);
}

function copyOf(profile: FixtureProfile, name: string) {
  const copy = profile.packages.get(name)?.copy ?? { version: SEED_VERSION, sha256: SYNCED_DIGEST };
  return profile.recognized ? copy : 'unrecognized';
}

/** Like the measuring script: the line, then the composition only when everything is synced. */
function measured(
  profile: FixtureProfile,
  packages: readonly { name: string; known: string }[],
  composition: string,
): string {
  let synced = profile.recognized;
  const rows = packages.map(({ name, known }) => {
    const entry = profile.packages.get(name);
    const seed = entry?.seed ?? (known === '' ? SYNCED_DIGEST : known);
    const copy = copyOf(profile, name);
    synced &&= seed === known && (copy === 'absent' || typeof copy === 'object');
    const shape = typeof copy === 'object' ? { copy: 'present', version: copy.version } : { copy };
    return { name, seed, seedVersion: entry?.seedVersion ?? SEED_VERSION, ...shape };
  });
  const line = JSON.stringify({ recognized: profile.recognized, packages: rows });
  return `${line}\n${synced ? composition : ''}`;
}

function digested(profile: FixtureProfile, names: readonly string[]): string {
  const packages = names.map((name) => {
    const copy = copyOf(profile, name);
    return {
      name,
      copy: typeof copy === 'object' && copy.sha256 !== null ? copy.sha256 : 'unrecognized',
    };
  });
  return `${JSON.stringify({ packages })}\n`;
}

/** Docker's multiplexed stdout frame for `text`; empty output has no frame. */
export function stdoutFrame(text: string): Buffer {
  const bytes = Buffer.from(text);
  if (bytes.length === 0) return bytes;
  const header = Buffer.alloc(8);
  header[0] = 1;
  header.writeUInt32BE(bytes.length, 4);
  return Buffer.concat([header, bytes]);
}

/** The script a fake helper container runs (`node --input-type=module -e <script>`). */
export function helperScript(config: Record<string, unknown>): string {
  const command = config.Cmd;
  return Array.isArray(command) && typeof command[3] === 'string' ? command[3] : '';
}

/** A helper's script kind by the input it embeds; the separate composition embeds none. */
export function helperKind(
  config: Record<string, unknown>,
): 'measure' | 'digest' | 'replace' | 'composition' {
  const script = helperScript(config);
  if (scriptInput(script, 'MEASURED_PACKAGES') !== undefined) return 'measure';
  if (scriptInput(script, 'DIGESTED_PACKAGES') !== undefined) return 'digest';
  if (scriptInput(script, 'REPLACED_PACKAGES') !== undefined) return 'replace';
  return 'composition';
}

/** A helper's logs by script kind; the composition (and anything else) prints `composition`. */
export function helperLogs(
  config: Record<string, unknown>,
  profile: FixtureProfile,
  composition: string,
): Buffer {
  const script = helperScript(config);
  // The platform's own script generator wrote these inputs with JSON.stringify.
  const measure = scriptInput(script, 'MEASURED_PACKAGES') as
    { name: string; known: string }[] | undefined;
  const digest = scriptInput(script, 'DIGESTED_PACKAGES') as string[] | undefined;
  if (measure !== undefined) return stdoutFrame(measured(profile, measure, composition));
  if (digest !== undefined) return stdoutFrame(digested(profile, digest));
  if (scriptInput(script, 'REPLACED_PACKAGES') !== undefined) return stdoutFrame('');
  return stdoutFrame(composition);
}
