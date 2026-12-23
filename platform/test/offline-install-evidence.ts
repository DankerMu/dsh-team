// The offline install proof's Docker argv and readings as pure functions, plus the docker events
// stream reader, so platform/test/offline-install.offline.test.ts keeps only host interaction.
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { DnsReply } from './egress-capture.ts';
import { modelRefusalTurn } from './model-refusal-oracle.ts';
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
  /** The rule each image's control passed by, or `none`. */
  readonly controls: Record<string, 'load' | 'present-before' | 'none'>;
  readonly failures: string[];
}

/**
 * Zero pulls of any of the images' repositories, and a positive control per image: without it, a
 * filter that matches nothing would pass the first. The control is a load, matched by the
 * recorded manifest or config digest as well as the tag: on the containerd image store a `load`
 * event names the manifest digest only (Actor.ID and Attributes.name), never a tag (lane o830a).
 * The Document Server image stays on the host between runs and `docker load` of an image already
 * present may emit no event, so for it alone `presentBefore` (tags present before the install
 * with their recorded ID) passes the control too; the two package images always need a load.
 */
export function judgeImageEvents(
  lines: readonly string[],
  images: readonly PackageImage[],
  presentBefore: readonly string[] = [],
): ImageEventVerdict {
  const repositories = new Set(images.map(({ tag }) => repository(tag)));
  const verdict: ImageEventVerdict = {
    filtered: [],
    pulls: [],
    loads: Object.fromEntries(images.map(({ tag }) => [tag, 0])),
    controls: {},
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
  for (const image of images) {
    verdict.controls[image.tag] = control(verdict.loads[image.tag] ?? 0, image, presentBefore);
    if (verdict.controls[image.tag] === 'none')
      verdict.failures.push(`no load event for ${image.tag}`);
  }
  return verdict;
}

function control(loads: number, { tag, role }: PackageImage, presentBefore: readonly string[]) {
  if (loads > 0) return 'load';
  return role === 'documentserver' && presentBefore.includes(tag) ? 'present-before' : 'none';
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

const DOTTED = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const HEXCOLON = /^[0-9a-f]*:[0-9a-f:]*$/i;
const hostPart = (address: string) => (address.includes(':') ? `[${address}]` : address);
const dnsName = (name: string) => name.toLowerCase().replace(/\.$/, '');
// Docker and DSH JSON: each consumed field is type-checked where it is read.
const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
const jsonRecord = (json: string) => asRecord(JSON.parse(json));

/**
 * The `# ExtServers:` line's upstreams that Docker's embedded DNS reaches from the container's
 * own namespace; a `host(…)` entry is forwarded from the host's namespace and never seen there.
 */
export function extServerAddresses(line: string | null): string[] {
  if (line === null) return [];
  const list = /\[([^\]]*)\]/.exec(line)?.[1] ?? '';
  return list
    .split(/\s+/)
    .filter((entry) => entry !== '' && !/^host\(.*\)$/.test(entry))
    .map((entry) => {
      if (!DOTTED.test(entry) && !HEXCOLON.test(entry))
        throw new Error(`unrecognised ExtServers entry ${entry}`);
      return entry;
    });
}

/** Each upstream on port 53, over UDP and (for truncated answers) TCP. */
export function upstreamEntries(addresses: readonly string[]): string[] {
  return addresses.flatMap((address) => [
    `${hostPart(address)}:53/udp`,
    `${hostPart(address)}:53/tcp`,
  ]);
}

/**
 * The A answers of the DNS replies whose question is `host`, following its CNAME chain in answer
 * order. The reply alone carries the question (tcpdump -vv): the query is never decoded (see
 * egress-capture.ts), and a reply printed without its question is not tied to any name.
 */
export function answeredAddresses(replies: readonly DnsReply[], host: string): string[] {
  const found = replies.flatMap(({ question, answers }) => {
    if (question === null || dnsName(question.name) !== dnsName(host)) return [];
    const names = new Set([dnsName(host)]);
    return answers.flatMap(({ name, type, data }) => {
      const owned = name === null || names.has(dnsName(name));
      if (owned && type === 'CNAME') names.add(dnsName(data));
      return owned && type === 'A' ? [data] : [];
    });
  });
  return [...new Set(found)];
}

/** Each reply as `<question> -> <answers or rcode>`, distinct, for the step log. */
export function replyPairs(replies: readonly DnsReply[]): string[] {
  const pairs = replies.map(({ question, rcode, answers }) => {
    const asked = question === null ? '(no question)' : `${question.type}? ${question.name}`;
    const answered = answers.map(({ type, data }) => `${type} ${data}`);
    return `${asked} -> ${[...(rcode === null ? [] : [rcode]), ...answered].join(', ') || '(none)'}`;
  });
  return [...new Set(pairs)];
}

/** The replies, NXDomain included, whose question names `host` (as placeholderQueries). */
export function placeholderReplies(replies: readonly DnsReply[], host: string): string[] {
  const asked = replies.filter(
    ({ question }) => question !== null && placeholderQueries([question.name], host).length > 0,
  );
  return replyPairs(asked);
}

/** `getent ahostsv4`: the distinct addresses, in order. */
export function getentAddresses(stdout: string): string[] {
  const found = stdout.split('\n').flatMap((line) => {
    const [address = ''] = line.trim().split(/\s+/);
    return DOTTED.test(address) ? [address] : [];
  });
  return [...new Set(found)];
}

/** `docker network inspect --format '{{json .Containers}}'`: each named container's IPv4. */
export function networkAddresses(json: string, names: readonly string[]): string[] {
  const containers = Object.values(jsonRecord(json)).map(asRecord);
  return names.map((name) => {
    const found = containers.find((entry) => entry.Name === name)?.IPv4Address;
    const address = typeof found === 'string' ? found.split('/')[0] : undefined;
    if (address === undefined || !DOTTED.test(address))
      throw new Error(`${name} has no IPv4 address on the network`);
    return address;
  });
}

/** `docker container inspect --format '{{json .NetworkSettings.Networks}}'`: address/prefix each. */
export function attachedSubnets(json: string): string[] {
  return Object.values(jsonRecord(json)).flatMap((entry) => {
    const { IPAddress: address, IPPrefixLen: prefix } = asRecord(entry);
    return typeof address === 'string' && DOTTED.test(address) && typeof prefix === 'number'
      ? [`${address}/${String(prefix)}`]
      : [];
  });
}

const ipv4 = (address: string) =>
  address.split('.').reduce((value, octet) => value * 256 + Number(octet), 0);
const IPV4_LOCAL = [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['224.0.0.0', 24],
  ['255.255.255.255', 32],
] as const;

/** Whether an IPv4 address lies in `address/prefix`. */
function inSubnet(address: string, cidr: string): boolean {
  const [base = '', bits = '32'] = cidr.split('/');
  if (!DOTTED.test(address) || !DOTTED.test(base)) return false;
  const size = 2 ** (32 - Number(bits));
  return Math.floor(ipv4(address) / size) === Math.floor(ipv4(base) / size);
}

/** Outside the private, loopback, link-local and local-multicast ranges of IPv4 and IPv6. */
export function isExternal(address: string): boolean {
  if (DOTTED.test(address))
    return !IPV4_LOCAL.some(([base, bits]) => inSubnet(address, `${base}/${String(bits)}`));
  const lower = address.toLowerCase();
  return !(lower === '::1' || /^(?:f[cd]|fe[89ab]|ff02)/.test(lower));
}

/** A destination entry's address: `a.b.c.d:port/proto`, `[v6]:port/proto` or `address/proto`. */
function destinationAddress(destination: string): string {
  const bracketed = /^\[([^\]]+)\]:/.exec(destination)?.[1];
  if (bracketed !== undefined) return bracketed;
  const [head = ''] = destination.split('/');
  return DOTTED.test(head.split(':')[0] ?? '') ? (head.split(':')[0] ?? '') : head;
}

export interface DestinationRules {
  /** Addresses reached on any port: the platform and the Document Server on the employee network. */
  readonly hosts?: readonly string[];
  /** `address/prefix` networks whose private addresses are reached on any port. */
  readonly subnets?: readonly string[];
  /** Exact DNS upstream entries (upstreamEntries). */
  readonly upstreams: readonly string[];
  /** Exact model entries; with `requireModel`, at least one of them must appear. */
  readonly model: readonly string[];
  readonly requireModel: boolean;
}

export interface DestinationAudit {
  readonly outside: string[];
  readonly model: string[];
  /** External destinations other than the model host's addresses (one class) and the upstreams. */
  readonly external: string[];
  readonly failures: string[];
}

/**
 * On-link control traffic: a portless entry (`address/<protocol>`, never tcp or udp: ICMPv6
 * neighbour and router discovery, an MLD report behind its hop-by-hop header, IGMP) to IPv6
 * link-local unicast (fe80::/10), interface- or link-local multicast (ff01::/16, ff02::/16) or
 * IPv4's local network control block (224.0.0.0/24). Any TCP or UDP entry to these ranges is not
 * (a proxy on the bridge's link-local address, mDNS: none appeared in lanes o830b-o830f).
 */
function onLink(destination: string, address: string): boolean {
  if (/\/(?:tcp|udp)$/.test(destination) || destination.includes(']:')) return false;
  if (DOTTED.test(address)) return inSubnet(address, '224.0.0.0/24');
  return /^(?:fe[89ab][0-9a-f]?:|ff0[12]:)/i.test(address);
}

/**
 * The captured destinations against the allowed set: contained in it, the model where required.
 * Allowed: the exact upstream and model entries, the named hosts on any port, private addresses
 * inside the given subnets, and portless on-link control traffic (onLink) of either namespace.
 */
export function auditDestinations(
  destinations: readonly string[],
  rules: DestinationRules,
): DestinationAudit {
  const exact = new Set([...rules.upstreams, ...rules.model]);
  const allowed = (destination: string) => {
    const address = destinationAddress(destination);
    return (
      exact.has(destination) ||
      onLink(destination, address) ||
      (rules.hosts ?? []).includes(address) ||
      (!isExternal(address) && (rules.subnets ?? []).some((cidr) => inSubnet(address, cidr)))
    );
  };
  const outside = destinations.filter((destination) => !allowed(destination));
  const model = destinations.filter((destination) => rules.model.includes(destination));
  const external = destinations.filter(
    (destination) => isExternal(destinationAddress(destination)) && !exact.has(destination),
  );
  const failures: string[] = [];
  if (outside.length > 0)
    failures.push(
      `${String(outside.length)} destination(s) outside the allowed set: ${outside.join(', ')}`,
    );
  if (rules.requireModel && model.length === 0)
    failures.push(
      `no destination to any of the model host's addresses (${rules.model.join(', ') || 'none resolved'})`,
    );
  if (external.length > 0)
    failures.push(
      `external destination(s) other than the model host's addresses and the DNS upstreams: ${external.join(', ')}`,
    );
  return { outside, model, external, failures };
}

/** DNS questions naming `host`, a subdomain of it, or it with a search domain appended. */
export function placeholderQueries(queries: readonly string[], host: string): string[] {
  const target = dnsName(host);
  return queries.filter((query) => {
    const name = dnsName(query);
    return name === target || name.endsWith(`.${target}`) || name.startsWith(`${target}.`);
  });
}

export interface TurnOutcome {
  readonly terminalSeq: number | null;
  readonly kind: string | null;
  readonly errorCode: string | null;
}

/** modelRefusalTurn's correlation over sessionEvents' events, with the terminal reason's kind. */
export function turnOutcome(
  events: readonly Record<string, unknown>[],
  requestId: string,
): TurnOutcome {
  const turn = modelRefusalTurn(
    events.map((event) => ({ event })),
    requestId,
  );
  const end = events.find((event) => event.type === 'turn/end' && event.seq === turn.terminalSeq);
  const reason = asRecord(asRecord(end?.data).reason);
  const kind = turn.terminalSeq !== null && typeof reason.kind === 'string' ? reason.kind : null;
  return { terminalSeq: turn.terminalSeq, kind, errorCode: turn.errorCode };
}

// pi-ai's codes for a connection that never answered (DSH packages/llm/llm-pi-ai/src/stream.ts).
const TRANSPORT_CODES = ['TRANSPORT', 'TIMEOUT'];

/** The unreachable model's turn ends in error with a transport-class code; no text is judged. */
export function unreachableProblems(outcome: TurnOutcome): string[] {
  if (outcome.terminalSeq === null) return ['the turn did not end'];
  if (outcome.kind !== 'error') return [`the turn ended ${String(outcome.kind)}, not in error`];
  return TRANSPORT_CODES.includes(outcome.errorCode ?? '')
    ? []
    : [`the turn ended with ${String(outcome.errorCode)}, not a transport-class code`];
}
