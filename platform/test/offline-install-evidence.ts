// The offline install proof's Docker argv and readings as pure functions, plus the docker events
// stream reader, so platform/test/offline-install.offline.test.ts keeps only host interaction.
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { PackageImage } from './offline-deployment-fixture.ts';

const FONT_ROOT = '/usr/share/fonts/truetype/custom';
const FONT_PREFIX = 'assets/fonts/';
// After SIGTERM the docker CLI closes at once; a stuck one is killed.
const STOP_MS = 10_000;

const seconds = (since: number) => since.toFixed(3);

/** Image events streamed from `since` (Unix seconds): never a later one-shot query (#830). */
export function imageEventArgs(since: number): string[] {
  return ['events', '--since', seconds(since), '--filter', 'type=image', '--format', '{{json .}}'];
}

/** `container`'s start events from `since`, which replays one that preceded the subscription. */
export function containerStartArgs(container: string, since: number): string[] {
  return [
    ...['events', '--since', seconds(since), '--filter', 'type=container'],
    ...['--filter', 'event=start', '--filter', `container=${container}`, '--format', '{{json .}}'],
  ];
}

export interface EventStream {
  /** The first complete line; rejects after `timeoutMs` or when the process ends without one. */
  readonly first: (timeoutMs: number) => Promise<string>;
  /** Idempotent: SIGTERM, close confirmed (SIGKILL after 10 s), then every line read. */
  readonly stop: () => Promise<string[]>;
  /** The last 500 characters of the process's stderr. */
  readonly stderr: () => string;
}

/** Reads a `docker events --format '{{json .}}'` process line by line until stopped. */
export function openEventStream(child: ChildProcess): EventStream {
  const lines: string[] = [];
  let [partial, stderr] = ['', ''];
  const arrived = Promise.withResolvers<string>();
  // Only first() observes the rejection; a stream nobody asks for its first line must not throw.
  arrived.promise.catch(() => undefined);
  const closed = once(child, 'close').then(
    () => undefined,
    () => undefined,
  );
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    const complete = (partial + chunk).split('\n');
    partial = complete.pop() ?? '';
    for (const line of complete.filter((text) => text !== '')) {
      lines.push(line);
      arrived.resolve(line);
    }
  });
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-500);
  });
  void closed.then(() => {
    arrived.reject(new Error(`event stream ended before its first event: ${stderr.trim()}`));
  });
  let stopped: Promise<string[]> | undefined;
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const settled = await Promise.race([
      closed.then(() => true),
      delay(STOP_MS, false, { ref: false }),
    ]);
    if (!settled) {
      child.kill('SIGKILL');
      await closed;
    }
    return partial === '' ? [...lines] : [...lines, partial];
  };
  return {
    first: (timeoutMs) =>
      Promise.race([
        arrived.promise,
        delay(timeoutMs, undefined, { ref: false }).then(() => {
          throw new Error(`no event within ${String(timeoutMs)} ms`);
        }),
      ]),
    stop: () => (stopped ??= stop()),
    stderr: () => stderr,
  };
}

interface DockerEvent {
  Action?: unknown;
  status?: unknown;
  id?: unknown;
  from?: unknown;
  time?: unknown;
  timeNano?: unknown;
  Actor?: { ID?: unknown; Attributes?: Record<string, unknown> };
}

function parseEvent(line: string): DockerEvent {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new Error(`image event is not JSON: ${line.slice(0, 80)}`);
  }
  if (typeof value !== 'object' || value === null) throw new Error('image event is no object');
  return value; // Docker's event JSON; each consumed field is type-checked where it is read
}

const normalized = (reference: string) => reference.replace(/^docker\.io\/(library\/)?/, '');
/** A reference without its tag or digest. */
function repository(reference: string): string {
  const [name = ''] = reference.split('@');
  const colon = name.lastIndexOf(':');
  return colon > name.lastIndexOf('/') ? name.slice(0, colon) : name;
}

function references(event: DockerEvent): string[] {
  const candidates = [event.Actor?.ID, event.Actor?.Attributes?.name, event.id, event.from];
  return candidates.filter((value) => typeof value === 'string').map(normalized);
}

export interface ImageEventVerdict {
  /** The raw lines naming one of the images by repository, tag or image ID. */
  readonly filtered: string[];
  readonly pulls: string[];
  /** `load` events per tag, matched by exact tag or recorded image ID: the positive control. */
  readonly loads: Record<string, number>;
  readonly failures: string[];
}

/**
 * Zero pulls of any of the images' repositories, and at least one load of each image: without the
 * second, a filter that matches nothing would pass the first.
 */
export function judgeImageEvents(
  lines: readonly string[],
  images: readonly PackageImage[],
): ImageEventVerdict {
  const repositories = new Set(images.map(({ tag }) => repository(tag)));
  const verdict: ImageEventVerdict = {
    filtered: [],
    pulls: [],
    loads: Object.fromEntries(images.map(({ tag }) => [tag, 0])),
    failures: [],
  };
  for (const line of lines) {
    const event = parseEvent(line);
    const named = references(event);
    const exact = images.filter(({ tag, manifest, config }) =>
      [tag, manifest, config].some((value) => named.includes(value)),
    );
    const byRepository = named.some((reference) => repositories.has(repository(reference)));
    if (!byRepository && exact.length === 0) continue;
    verdict.filtered.push(line);
    const action = typeof event.Action === 'string' ? event.Action : event.status;
    if (action === 'pull') verdict.pulls.push(line);
    if (action === 'load')
      for (const { tag } of exact) verdict.loads[tag] = (verdict.loads[tag] ?? 0) + 1;
  }
  if (verdict.pulls.length > 0)
    verdict.failures.push(`${String(verdict.pulls.length)} pull event(s) for the package images`);
  for (const { tag } of images)
    if (verdict.loads[tag] === 0) verdict.failures.push(`no load event for ${tag}`);
  return verdict;
}

/** deploy/import.sh's rule: a loaded image's ID is its recorded manifest or config digest. */
export function imageIdMatches(id: string, image: PackageImage): boolean {
  return id === image.manifest || id === image.config;
}

/** Every file below the Document Server's font directory with its sha256, NUL-separated. */
export function fontListingArgs(container: string): string[] {
  return ['exec', container, 'find', FONT_ROOT, '-type', 'f'].concat([
    '-exec',
    'sha256sum',
    '-z',
    '--',
    '{}',
    '+',
  ]);
}

/** `sha256sum -z` records (no name escaping) to name below the font directory -> digest. */
export function parseFontListing(stdout: string): Map<string, string> {
  const records = stdout.split('\0');
  if (records.pop() !== '') throw new Error('font listing is not NUL-terminated');
  const fonts = records.map((record, index) => {
    const [, digest, path = ''] = /^([0-9a-f]{64}) [ *](.+)$/s.exec(record) ?? [];
    if (digest === undefined)
      throw new Error(`font listing record ${String(index + 1)} is malformed`);
    if (!path.startsWith(`${FONT_ROOT}/`))
      throw new Error(`font listing record ${String(index + 1)} is outside ${FONT_ROOT}`);
    return [path.slice(FONT_ROOT.length + 1), digest] as const;
  });
  return new Map(fonts.sort(([left], [right]) => (left < right ? -1 : 1)));
}

/** manifest.sha256's `assets/fonts/` lines: name below the font directory -> digest. */
export function packageFonts(manifest: string): Map<string, string> {
  const fonts = manifest.split('\n').flatMap((line) => {
    const [, digest, path = ''] = /^([0-9a-f]{64}) {2}(.+)$/.exec(line) ?? [];
    return digest !== undefined && path.startsWith(FONT_PREFIX)
      ? [[path.slice(FONT_PREFIX.length), digest] as const]
      : [];
  });
  return new Map(fonts.sort(([left], [right]) => (left < right ? -1 : 1)));
}

/** Both directions: each package font present with its digest, and no container file besides. */
export function fontDifferences(
  container: ReadonlyMap<string, string>,
  pkg: ReadonlyMap<string, string>,
): string[] {
  if (pkg.size === 0) return ['the package lists no font'];
  const differences: string[] = [];
  for (const [name, digest] of pkg) {
    const found = container.get(name);
    if (found === undefined) differences.push(`missing in the container: ${name}`);
    else if (found !== digest) differences.push(`digest differs: ${name}`);
  }
  for (const name of container.keys())
    if (!pkg.has(name)) differences.push(`not in the package: ${name}`);
  return differences;
}

/** The Document Server's font mount: one read-only bind of the deployment's assets/fonts. */
export function fontMountProblems(mountsJson: string, source: string): string[] {
  const mounts: unknown = JSON.parse(mountsJson);
  const at = (Array.isArray(mounts) ? mounts : []).filter(
    (mount: unknown) => (mount as Record<string, unknown> | null)?.Destination === FONT_ROOT, // Docker JSON
  ) as Record<string, unknown>[]; // the filter kept objects only
  const [mount] = at;
  if (at.length !== 1 || mount === undefined)
    return [`expected one mount at ${FONT_ROOT}, found ${String(at.length)}`];
  const problems: string[] = [];
  if (mount.Type !== 'bind') problems.push(`font mount is a ${String(mount.Type)}, not a bind`);
  if (mount.RW !== false) problems.push('font mount is writable');
  if (mount.Source !== source)
    problems.push(`font mount source is ${String(mount.Source)}, not ${source}`);
  return problems;
}

/** resolv.conf's `# ExtServers:` line as Docker wrote it, or null. */
export function extServersLine(resolv: string): string | null {
  return resolv.split('\n').find((line) => line.startsWith('# ExtServers:')) ?? null;
}

const STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d) /;

/** `docker logs --timestamps`: the first line holding `text`, as epoch milliseconds only. */
export function announcedAt(logs: string, text: string): number | undefined {
  const line = logs.split('\n').find((candidate) => candidate.includes(text));
  const [, base, fraction = '', zone = ''] = STAMP.exec(line ?? '') ?? [];
  if (base === undefined) return undefined;
  return Date.parse(`${base}${zone}`) + Number(fraction.slice(0, 3).padEnd(3, '0'));
}

/** A docker event's time in epoch milliseconds (timeNano, else time). */
export function eventTimeMs(line: string): number {
  const { time, timeNano } = parseEvent(line);
  if (typeof timeNano === 'number') return Math.floor(timeNano / 1e6);
  if (typeof time === 'number') return time * 1000;
  throw new Error('docker event has no time');
}

/** web-startup-fixture's processScript output reduced to the one telemetry flag. */
export function telemetryFlag(json: string): boolean {
  const found: unknown = JSON.parse(json);
  if (!Array.isArray(found) || found.length !== 1)
    throw new Error(
      `expected one DSH process, found ${String(Array.isArray(found) ? found.length : 0)}`,
    );
  return (found[0] as Record<string, unknown> | null)?.telemetryDisabled === true; // script JSON
}

/** `docker network inspect --format '{{json .IPAM.Config}}'`: the IPv4 gateway. */
export function ipamGateway(json: string): string {
  const config: unknown = JSON.parse(json);
  for (const entry of Array.isArray(config) ? config : []) {
    const gateway = (entry as Record<string, unknown> | null)?.Gateway; // Docker JSON
    if (typeof gateway === 'string' && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(gateway)) return gateway;
  }
  throw new Error('network has no IPv4 IPAM gateway');
}
