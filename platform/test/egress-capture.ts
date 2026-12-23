import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import type { DockerCommand } from './docker-command.ts';

const INVALID = 'Invalid egress capture';
const PORTS = ['53', '80', '443', '9'] as const;
const PORT_FILTER = 'port 53 or port 80 or port 443 or udp port 9';
// Connection initiations only: IPv4 TCP SYN without ACK, all UDP and ICMP; IPv6 whole (the
// tcpflags offset is IPv4-only), its TCP replies dropped by the parser.
const DESTINATION_FILTER = '(tcp[tcpflags] & (tcp-syn|tcp-ack)) == tcp-syn or udp or icmp or ip6';
// The port mode's printing; the destination mode adds -vv for DNS replies' questions (below).
const PORT_OPTIONS = ['-nn', '-l', '-s', '512'];
// Docker's embedded DNS DNATs a container's query for 127.0.0.11:53 to its own random port inside
// the namespace, so tcpdump never decodes the query as DNS; only the reply, whose source is port
// 53 again after the reverse NAT, is (lane o830b: no query, six answers). At the default
// verbosity a reply prints no question, so -vv: it prints `q: <type>? <name>` and each answer's
// owner, and an IPv4 header on a line of its own before the packet (tcpdump 4.99).
const DESTINATION_OPTIONS = ['-nn', '-vv', '-l', '-s', '512'];
const DESTINATION_LIMIT = 64;
type PortCounts = Record<(typeof PORTS)[number], number>;
// tcpdump >= 4.99 on `-i any` (LINUX_SLL2): time, interface, direction, then the IP header.
const PACKET = /^\d\d:\d\d:\d\d\.\d{6} (\S+) +(In|Out|B|M|P) +(IP6?) (\S+) > (\S+): (.*)$/;
const LISTENING = /^listening on any, link-type (\S+) /m;
// With -v[v] tcpdump 4.99 prints `tcpdump: data link type …` and then the listening line with the
// same `tcpdump: ` prefix (lane o830c, 4.99.4); other builds print it bare. Its exit counts stay
// bare either way (info() at exit).
const VERBOSE_LISTENING = /^(?:tcpdump: )?listening on any, link-type (\S+) /m;
const LISTEN_MS = 15_000;
// The relayed SIGINT arms `timeout -k 5`, so tcpdump is gone within 5s of it.
const CLOSE_MS = 15_000;
export const EXIT_CONFIRM_MS = 2_000;
/** drain's bound on the canary. */
export const DRAIN_MS = 5_000;

/** One datagram to the bridge gateway's discard port; the exec exits 0 only once it was sent. */
export const CANARY = `const s = require('node:dgram').createSocket('udp4');
s.send('1', 9, process.argv[1], (e) => { s.close(); process.exitCode = e ? 1 : 0; });`;

export interface EgressCounts {
  /** `ptr`: Docker embedded-DNS replies whose answers are all PTR, counted apart from `53`. */
  lo: PortCounts & { ptr: number };
  other: PortCounts;
  dnsQueries: string[];
  notable: string[];
  notableDropped: number;
}
interface CaptureFacts {
  tcpdumpPid: number;
  /** Spawn (right after `docker start` returned and the pid inspect) to tcpdump listening. */
  attachMs: number;
  captured: number;
  exitCode: number;
  exited: 'ESRCH';
}
type EgressEvidence = EgressCounts & CaptureFacts;
export interface EgressCapture {
  /** Resolves once the udp/9 canary was printed (or after DRAIN_MS): every earlier packet was too. */
  drain: () => Promise<unknown>;
  /** Idempotent: SIGINT to sudo, bounded close, then tcpdump's exit confirmed. */
  stop: () => Promise<EgressEvidence>;
}
/** What the destination mode keeps: never a payload, at most 64 distinct destinations. */
export interface DestinationRecord {
  /** `<address>:<port>/tcp|udp` or `<address>/<protocol>`, IPv6 bracketed when a port follows. */
  destinations: string[];
  /** The udp/9 canary's entry, listed apart and never among `destinations`. */
  canary: string;
  dnsQueries: string[];
  /** Docker's embedded DNS (127.0.0.11.53) answers on loopback, without their length. */
  dnsAnswers: string[];
  /** Every DNS reply (UDP from port 53), parsed. */
  dnsReplies: DnsReply[];
  /** DNS names, answers or replies beyond 64 each, counted instead of kept. */
  dnsDropped: number;
}
/** One DNS reply as tcpdump -vv prints it; the question is absent at lower verbosity. */
export interface DnsReply {
  readonly id: string;
  /** The response code when not NoError, e.g. `NXDomain`. */
  readonly rcode: string | null;
  readonly question: { readonly type: string; readonly name: string } | null;
  /** The answer section in order; `name` is the owner, printed only when verbose. */
  readonly answers: readonly { name: string | null; type: string; data: string }[];
  /** The reply was cut at the snap length (`[|domain]`): later answers are missing. */
  readonly truncated: boolean;
}
export interface DestinationCapture {
  /** Names the canary's gateway, then resolves once its datagram was printed (or after DRAIN_MS). */
  drain: (gateway: string) => Promise<unknown>;
  /** Idempotent like EgressCapture's; also fails when the announced canary never appeared. */
  stop: () => Promise<DestinationRecord & CaptureFacts>;
}
export interface Boundary {
  spawn: (argv: readonly string[]) => ChildProcess;
  children: (pid: number) => number[];
  comm: (pid: number) => string;
  kill: (pid: number, signal: 0) => void;
  now: () => number;
  /** Bounds of the listen wait, the close wait and confirmExited; LIVE's are 15s, 15s and 2s. */
  listenMs: number;
  closeMs: number;
  exitConfirmMs: number;
}

const SPAWN: SpawnOptions = {
  detached: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { PATH: '/usr/bin:/bin' },
};
const read = (pid: number, path: string): string =>
  readFileSync(`/proc/${String(pid)}/${path}`, 'utf8');
const LIVE: Boundary = {
  // Its own process group: sudo relays no signal sent from the group it was started in.
  spawn: ([file = '', ...args]) => spawn(file, args, SPAWN),
  children: (pid) =>
    readdirSync(`/proc/${String(pid)}/task`).flatMap((task) =>
      read(pid, `task/${task}/children`).split(' ').filter(Boolean).map(Number),
    ),
  comm: (pid) => read(pid, 'comm').trim(),
  kill: (pid, signal) => void process.kill(pid, signal),
  now: () => performance.now(),
  listenMs: LISTEN_MS,
  closeMs: CLOSE_MS,
  exitConfirmMs: EXIT_CONFIRM_MS,
};

function emptyCounts(): EgressCounts {
  const zero = (): PortCounts => ({ '53': 0, '80': 0, '443': 0, '9': 0 });
  const lo = { ...zero(), ptr: 0 };
  return { lo, other: zero(), dnsQueries: [], notable: [], notableDropped: 0 };
}

const port = (address: string): string => address.slice(address.lastIndexOf('.') + 1);

/** A port-53 non-query or off-loopback 80/443 line's header tokens (+ its decoded DNS text). */
function note(counts: EgressCounts, fields: string[], matched: string, query?: string): void {
  const [face, direction, source, target, rest = ''] = fields;
  const dns = matched === '53';
  if (query !== undefined || (!dns && (face === 'lo' || matched === '9'))) return;
  const answer = dns ? ` ${(rest.split(' (', 1)[0] ?? '').slice(0, 120)}` : '';
  const entry = `${String(face)} ${String(direction)} ${String(source)} > ${String(target)}${answer}`;
  if (counts.notable.includes(entry)) return;
  if (counts.notable.length < 32) counts.notable.push(entry);
  else counts.notableDropped += 1;
}

/** tcpdump's reply summary `<id><flags> <an>/<ns>/<ar> <answers> (<length>)`: every answer PTR. */
function ptrOnly(rest: string): boolean {
  const [, count, answers = ''] = /^\d+\*?-?\|?\$? (\d+)\/\d+\/\d+ (.+) \(\d+\)$/.exec(rest) ?? [];
  const records = answers.split(', ');
  return records.length === Number(count) && records.every((r) => /^PTR [^\s,]+$/.test(r));
}

/** Docker's embedded DNS answering on lo with PTR records only goes to `lo.ptr`, else face × port. */
function tally(counts: EgressCounts, fields: string[], matched: keyof PortCounts, query?: string) {
  const [face, source, rest = ''] = fields;
  const embedded = matched === '53' && face === 'lo' && source === '127.0.0.11.53';
  if (embedded && query === undefined && ptrOnly(rest)) counts.lo.ptr += 1;
  else counts[face === 'lo' ? 'lo' : 'other'][matched] += 1;
}

/** A rejected line's distinct C0 and DEL code points, e.g. ` (control U+000D)` for a pty's CR. */
function controls(line: string): string {
  const found = [...new Set(line)].filter((c) => c < ' ' || c === '\x7f');
  const points = found.map((c) => `U+${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return points.length > 0 ? ` (control ${points.join(' ').toUpperCase()})` : '';
}

/**
 * A rejected line's header, quoted, never its payload: up to the first ': ' after its first ' > '
 * (when no ': ' precedes that arrow), else up to its first ': ' or 80 characters.
 */
function header(line: string): string {
  const [arrow, colon] = [line.indexOf(' > '), line.indexOf(': ')];
  const end = colon < 0 ? 80 : arrow >= 0 && arrow < colon ? colon : Math.min(colon, 80);
  return JSON.stringify(line.slice(0, end)) + controls(line);
}

/**
 * Counts packet lines by loopback or not × filter port, keeps DNS query names, `note`s the rest.
 * A line of any other shape fails instead of being bucketed; the counts retain no payload, the
 * failure names only the line's header tokens (or `header` prefix) and `controls`.
 */
export function countEgress(lines: readonly string[], counts = emptyCounts()): EgressCounts {
  for (const line of lines) {
    const [, face, direction, ip, source = '', target = '', rest = ''] = PACKET.exec(line) ?? [];
    const matched = PORTS.find((p) => p === port(target)) ?? PORTS.find((p) => p === port(source));
    if (face === undefined) throw new Error(`${INVALID}: unparseable packet line ${header(line)}`);
    if (matched === undefined) {
      const tokens = `${face} ${String(direction)} ${String(ip)} ${source} > ${target}`;
      throw new Error(`${INVALID}: unparseable packet line ${tokens}${controls(line)}`);
    }
    const query = matched === '53' ? / \S+\? (\S+) /.exec(` ${rest}`)?.[1] : undefined;
    tally(counts, [face, source, rest], matched, query);
    if (query !== undefined && !counts.dnsQueries.includes(query)) counts.dnsQueries.push(query);
    note(counts, [face, String(direction), source, target, rest], matched, query);
  }
  return counts;
}

/** One capture mode: its tcpdump filter, a line consumer that throws on a rejected line, the
 * canary predicate and the stop's own result (which may fail the stop). */
interface Recorder<R> {
  readonly filter: string;
  readonly options: readonly string[];
  /** tcpdump's stderr line announcing it listens, the link type captured. */
  readonly listening: RegExp;
  /** Packets framed so far, when a packet may span lines; otherwise each line is one packet. */
  readonly framed?: () => number;
  readonly take: (line: string) => void;
  readonly canarySeen: () => boolean;
  readonly result: () => R;
}

function portRecorder(): Recorder<EgressCounts> {
  const counts = emptyCounts();
  return {
    filter: PORT_FILTER,
    options: PORT_OPTIONS,
    listening: LISTENING,
    take: (line) => void countEgress([line], counts),
    canarySeen: () => counts.other['9'] > 0,
    result: () => counts,
  };
}

const IPV4 = /^(\d{1,3}(?:\.\d{1,3}){3})(?:\.(\d{1,5}))?$/;
// Hex and colons only: an IPv4-mapped form names no unambiguous port and is rejected.
const IPV6 = /^([0-9a-f]*:[0-9a-f:]*)(?:\.(\d{1,5}))?$/;
interface Endpoint {
  readonly address: string;
  readonly port: string | undefined;
}

function endpoint(token: string, ip: string): Endpoint | undefined {
  const [, address, port] = (ip === 'IP' ? IPV4 : IPV6).exec(token) ?? [];
  return address === undefined ? undefined : { address, port };
}

/** `tcp` (SYN without ACK is `syn`), `udp` when both ends carry ports, else the first token. */
function protocol(rest: string, from: Endpoint, to: Endpoint) {
  const ports = [from.port, to.port].filter((port) => port !== undefined).length;
  const flags = /^Flags \[([^\]]*)\]/.exec(rest)?.[1];
  if (flags !== undefined) return ports === 2 ? { name: 'tcp', syn: /^S[EW]*$/.test(flags) } : null;
  if (ports !== 0) return ports === 2 ? { name: 'udp', syn: false } : null;
  const name = /^([A-Za-z][A-Za-z0-9-]*)[,: ]/.exec(rest)?.[1]?.toLowerCase();
  return name === undefined ? null : { name, syn: false };
}

function entry(to: Endpoint, name: string): string {
  if (name !== 'tcp' && name !== 'udp') return `${to.address}/${name}`;
  const host = to.address.includes(':') ? `[${to.address}]` : to.address;
  return `${host}:${String(to.port)}/${name}`;
}

// PACKET with -vv's parenthesised IP header (one nesting level) before the addresses.
const VERBOSE_PACKET =
  /^\d\d:\d\d:\d\d\.\d{6} (\S+) +(In|Out|B|M|P) +(IP6?) (?:\((?:[^()]|\([^()]*\))*\) )?(\S+) > (\S+): (.*)$/;
// An IPv4 header -vv prints on its own line; the packet follows on a line indented by spaces.
const IPV4_HEADER = /^\d\d:\d\d:\d\d\.\d{6} \S+ +(?:In|Out|B|M|P) +IP \((?:[^()]|\([^()]*\))*\)$/;
// The UDP/ICMP checksum verdicts -vv prints first, e.g. `[udp sum ok]`, `[bad udp cksum …!]`.
const VERDICTS = /^(?:\[[^\]]*\] )+/;

/** A packet line's interface, direction, endpoints and protocol; any other shape fails. */
function destinationLine(line: string) {
  const [, face, direction, ip, source = '', target = '', printed = ''] =
    VERBOSE_PACKET.exec(line) ?? [];
  if (face === undefined) throw new Error(`${INVALID}: unparseable packet line ${header(line)}`);
  const rest = printed.replace(VERDICTS, '');
  const [from, to] = [endpoint(source, String(ip)), endpoint(target, String(ip))];
  const kind = from && to && protocol(rest, from, to);
  if (!from || !to || !kind) {
    const tokens = `${face} ${String(direction)} ${String(ip)} ${source} > ${target}`;
    throw new Error(`${INVALID}: unparseable packet line ${tokens}${controls(line)}`);
  }
  return { face, direction, from, to, kind, rest };
}

// A reply after its checksum verdict: id, rcode words and flag characters, `[nq]`, the -vv
// question, then the an/ns/au counts (tcpdump(8) "UDP Name Server Responses").
const REPLY =
  /^(\d+)((?: [A-Za-z][A-Za-z0-9_]*)*)[*|-]*(?: \[\d+q\])?(?: q: ([A-Za-z0-9]+)\? (\S+))? \d+\/\d+\/\d+(.*)$/;
// One answer: the owner when verbose, an optional bracketed TTL, the type and its data.
const ANSWER = /^(?:(\S+\.) )?(?:\[[^\]]*\] )?([A-Z][A-Z0-9]*) (\S+)$/;

/** A DNS reply's printed text (length removed), or null when it is no reply. */
function dnsReply(text: string): DnsReply | null {
  const [, id, words = '', type, name, section = ''] = REPLY.exec(text) ?? [];
  if (id === undefined) return null;
  const cut = section.indexOf('[|domain]');
  const answersText = (cut < 0 ? section : section.slice(0, cut)).split(/ (?:ns|ar): /)[0] ?? '';
  const answers = answersText
    .split(',')
    .map((item) => ANSWER.exec(item.trim()))
    .flatMap((found) =>
      found === null
        ? []
        : [{ name: found[1] ?? null, type: found[2] ?? '', data: found[3] ?? '' }],
    );
  return {
    id,
    rcode: words.trim() === '' ? null : words.trim(),
    question: type === undefined || name === undefined ? null : { type, name },
    answers,
    truncated: cut >= 0,
  };
}

/**
 * Off-loopback outbound connection initiations by destination: TCP SYN without ACK, every UDP
 * datagram and any other protocol. Replies, inbound and loopback lines are parsed, never counted;
 * DNS query names (a decoded UDP query), the embedded resolver's answers and every parsed reply are
 * kept apart. Over 64
 * distinct destinations fails rather than drops.
 */
function destinationRecorder() {
  const seen = new Set<string>();
  const record = {
    dnsQueries: [] as string[],
    dnsAnswers: [] as string[],
    dnsReplies: [] as DnsReply[],
    dnsDropped: 0,
  };
  // Framing: a packet starts at an unindented line; every indented line after it is its own. An
  // IPv4 start (-vv's header line) needs its first indented line, the packet line; any later
  // indented line (ICMPv6 options, hex dumps, an ICMP error's quoted header) is detail and never
  // interpreted. A detail line after a DNS reply marks that reply cut (lane o830d).
  let framing: { held: string } | 'packet' | 'none' = 'none';
  let starts = 0;
  let reply: number | undefined;
  const recent: string[] = [];
  // The previous two raw lines, bounded, so one failed run shows the shape that broke.
  const rejected = (error: unknown): Error => {
    const text = error instanceof Error ? error.message : String(error);
    const before = recent.map((line) => line.slice(0, 160));
    return new Error(before.length > 0 ? `${text}; after ${JSON.stringify(before)}` : text);
  };
  // The snap length (512) bounds a line; a reply is parsed whole and stored up to 400 characters.
  const unsized = (rest: string) => rest.replace(/ \(\d+\)$/, '');
  const printed = (rest: string) => unsized(rest).slice(0, 400);
  let canary: string | undefined;
  const keep = (list: string[], text: string): void => {
    if (list.includes(text)) return;
    if (list.length < DESTINATION_LIMIT) list.push(text);
    else record.dnsDropped += 1;
  };
  const parse = (line: string) => {
    try {
      return destinationLine(line);
    } catch (error) {
      throw rejected(error);
    }
  };
  // A reply (UDP from 53) is kept parsed, a decoded query by name; the embedded answers raw too.
  const dns = ({ face, from, kind, rest }: ReturnType<typeof destinationLine>): void => {
    if (kind.name !== 'udp') return;
    const answer = from.port === '53' ? dnsReply(unsized(rest)) : null;
    const query = / \S+\? (\S+) /.exec(` ${rest}`)?.[1];
    if (answer !== null) {
      if (record.dnsReplies.length < DESTINATION_LIMIT) reply = record.dnsReplies.push(answer) - 1;
      else record.dnsDropped += 1;
      if (face === 'lo' && from.address === '127.0.0.11') keep(record.dnsAnswers, printed(rest));
    } else if (query !== undefined) keep(record.dnsQueries, query);
  };
  const packet = (line: string): void => {
    const parsed = parse(line);
    const { face, direction, to, kind } = parsed;
    reply = undefined;
    dns(parsed);
    if (face === 'lo' || direction !== 'Out' || (kind.name === 'tcp' && !kind.syn)) return;
    seen.add(entry(to, kind.name));
    if (seen.size > DESTINATION_LIMIT)
      throw new Error(`${INVALID}: more than ${String(DESTINATION_LIMIT)} destinations`);
  };
  const detail = (): void => {
    const cut = reply === undefined ? undefined : record.dnsReplies[reply];
    if (cut !== undefined && reply !== undefined)
      record.dnsReplies[reply] = { ...cut, truncated: true };
  };
  const frame = (line: string): void => {
    const indented = /^\s/.test(line);
    if (typeof framing === 'object') {
      if (!indented) throw rejected(`${INVALID}: IPv4 header without its packet line`);
      const { held } = framing;
      framing = 'packet';
      packet(`${held} ${line.trim()}`);
    } else if (indented) {
      if (framing === 'none') throw rejected(`${INVALID}: continuation line without its packet`);
      detail();
    } else if (IPV4_HEADER.test(line)) {
      starts += 1;
      framing = { held: line };
      reply = undefined;
    } else {
      starts += 1;
      framing = 'packet';
      packet(line);
    }
  };
  const take = (line: string): void => {
    try {
      frame(line);
    } finally {
      recent.push(line);
      if (recent.length > 2) recent.shift();
    }
  };
  return {
    filter: DESTINATION_FILTER,
    options: DESTINATION_OPTIONS,
    listening: VERBOSE_LISTENING,
    framed: () => starts,
    take,
    announce: (gateway: string): void => {
      canary = entry({ address: gateway, port: '9' }, 'udp');
    },
    canarySeen: () => canary !== undefined && seen.has(canary),
    result: (): DestinationRecord => {
      // tcpdump prints a packet whole before its SIGINT break: a lone header here is lost output.
      if (typeof framing === 'object')
        throw new Error(
          `${INVALID}: IPv4 header without its packet line at the end of the capture`,
        );
      if (canary === undefined) throw new Error(`${INVALID}: canary never announced`);
      if (!seen.has(canary)) throw new Error(`${INVALID}: canary ${canary} not captured`);
      const destinations = [...seen].filter((text) => text !== canary);
      return { destinations, canary, ...record };
    },
  } satisfies Recorder<DestinationRecord> & { announce: (gateway: string) => void };
}

/** The destination mode over finished lines, `gateway`'s udp/9 canary announced last. */
export function recordDestinations(lines: readonly string[], gateway: string): DestinationRecord {
  const recorder = destinationRecorder();
  for (const line of lines) recorder.take(line);
  recorder.announce(gateway);
  return recorder.result();
}

/** The one tcpdump below sudo, its use_pty monitor (when there is one) and timeout. */
export function findTcpdump(root: number, tree: Pick<Boundary, 'children' | 'comm'>): number {
  const found: number[] = [];
  const walk = (pid: number, depth: number): void => {
    for (const child of tree.children(pid)) {
      const name = tree.comm(child);
      if (name === 'tcpdump') found.push(child);
      else if ((name === 'sudo' || name === 'timeout') && depth < 2) walk(child, depth + 1);
      else throw new Error(`${INVALID}: unexpected process below sudo`);
    }
  };
  walk(root, 0);
  const [pid] = found;
  if (found.length !== 1 || pid === undefined)
    throw new Error(`${INVALID}: tcpdump not found below sudo`);
  return pid;
}

/** A timed-out wait's suffix (#656); never "listened after", which refusal cases match. */
const expired = (phase: string, milliseconds: number): string =>
  `; ${phase} wait expired at ${String(Math.round(milliseconds))}ms`;

/** `kill(pid, 0)` read as confirmExited reads it: ESRCH is gone, success or EPERM is alive. */
export function liveness(pid: number | undefined, os: Pick<Boundary, 'kill'>): string {
  if (pid === undefined) return 'unrecorded';
  try {
    os.kill(pid, 0);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code; // kill throws only errno errors
    if (code === 'ESRCH') return 'gone';
    if (code !== 'EPERM') return `unobservable ${String(code)}`;
  }
  return 'alive';
}

/**
 * Only ESRCH is absence; EPERM is a live root process, observed again at 20ms until exitConfirmMs
 * (2000ms unless given) ends.
 */
export async function confirmExited(
  pid: number,
  os: Pick<Boundary, 'kill' | 'now'> & Partial<Pick<Boundary, 'exitConfirmMs'>>,
) {
  const since = os.now();
  const endsAt = since + (os.exitConfirmMs ?? EXIT_CONFIRM_MS);
  for (;;) {
    try {
      os.kill(pid, 0);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ESRCH') return;
      if (code !== 'EPERM') throw error;
    }
    if (os.now() >= endsAt)
      throw new Error(`${INVALID}: tcpdump exit unconfirmed${expired('exit', os.now() - since)}`);
    await delay(20);
  }
}

// An unreferenced timer: a settled race leaves nothing holding the process.
const within = <T>(promise: Promise<T>, milliseconds: number): Promise<T | undefined> =>
  Promise.race([promise, delay(milliseconds, undefined, { ref: false })]);

interface CaptureTarget {
  pid: number;
  boundSeconds: number;
  /** Read once tcpdump listens: none of `before` may have been logged yet. */
  logs: () => string;
  before: readonly string[];
}

/** The one privileged argv both modes and the privilege probe run. */
function captureArgv(
  pid: number,
  seconds: number,
  filter: string,
  options: readonly string[],
): string[] {
  return [
    ...['/usr/bin/sudo', '-n', '/usr/bin/timeout', '-k', '5', `${String(seconds)}s`],
    ...['/usr/bin/nsenter', '-t', String(pid), '-n', '/usr/bin/tcpdump', '-i', 'any'],
    ...options,
    filter,
  ];
}

interface CaptureHandle<R> {
  /** Resolves once the recorder saw its canary; `check` re-reads it after an announcement. */
  readonly canary: Promise<undefined>;
  readonly check: () => void;
  readonly stop: () => Promise<R & CaptureFacts>;
}

/** Read-only capture in the target's netns: recorded in memory, never written, no payload kept. */
async function startCapture<R>(
  target: CaptureTarget,
  boundary: Boundary,
  recorder: Recorder<R>,
): Promise<CaptureHandle<R>> {
  const startedAt = boundary.now();
  const argv = captureArgv(target.pid, target.boundSeconds, recorder.filter, recorder.options);
  const child = boundary.spawn(argv);
  const listening = Promise.withResolvers<string>();
  const canary = Promise.withResolvers<undefined>();
  let [stderr, partial, lines, blank] = ['', '', 0, false];
  let rejection: Error | undefined;
  // tcpdump's SIGINT cleanup ends stdout with one bare newline: accepted only as the last line.
  const take = (line: string): void => {
    if (blank) throw new Error(`${INVALID}: line ${header(line)} after the interrupt newline`);
    blank = line === '';
    if (blank) return;
    recorder.take(line);
    lines += 1;
  };
  const check = (): void => {
    if (recorder.canarySeen()) canary.resolve(undefined);
  };
  const exited = (): null => null;
  const closed = once(child, 'close').then(([code]) => code as number | null, exited);
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
    const linkType = recorder.listening.exec(stderr)?.[1];
    if (linkType !== undefined) listening.resolve(linkType);
  });
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    const complete = (partial + chunk).split('\n');
    partial = complete.pop() ?? '';
    for (const line of complete) {
      try {
        take(line);
      } catch (error) {
        rejection ??= error as Error; // take throws Error only
      }
    }
    check();
  });
  let tcpdumpPid: number | undefined;
  let attachMs = 0;
  const sudo = (): string =>
    `sudo pid=${String(child.pid)} ${liveness(child.pid, boundary)} exitCode=${String(child.exitCode)} signalCode=${String(child.signalCode)}`;
  async function finish(): Promise<R & CaptureFacts> {
    const early = child.exitCode !== null || child.signalCode !== null;
    if (!early) child.kill('SIGINT');
    const closing = boundary.now();
    const exitCode = await within(closed, boundary.closeMs);
    if (exitCode === undefined) {
      const tcpdump = `tcpdump pid=${String(tcpdumpPid)} ${liveness(tcpdumpPid, boundary)}`;
      const waited = expired('close', boundary.now() - closing);
      throw new Error(`${INVALID}: capture did not close${waited}: ${tcpdump}; ${sudo()}`);
    }
    if (tcpdumpPid === undefined) throw new Error(`${INVALID}: tcpdump pid never recorded`);
    await confirmExited(tcpdumpPid, boundary);
    if (early) throw new Error(`${INVALID}: capture ended before its stop`);
    if (rejection !== undefined) throw rejection;
    if (partial !== '') throw new Error(`${INVALID}: unterminated packet line ${header(partial)}`);
    if (exitCode !== 0) throw new Error(`${INVALID}: capture exited ${String(exitCode)}`);
    // tcpdump counts packets: the port mode prints one line each, the destination mode frames them.
    const captured = Number(/^(\d+) packets? captured$/m.exec(stderr)?.[1]);
    // The port mode's text stays verbatim; only the destination mode names its numbers.
    const incomplete = (detail: string) =>
      new Error(`${INVALID}: incomplete capture${recorder.framed ? `: ${detail}` : ''}`);
    const framed = recorder.framed?.() ?? lines;
    if (captured !== framed)
      throw incomplete(`tcpdump captured ${String(captured)}, framed ${String(framed)}`);
    const dropped = /^(\d+) packets? dropped by kernel$/m.exec(stderr)?.[1];
    if (dropped !== '0') throw incomplete(`kernel dropped ${String(dropped)}`);
    return { tcpdumpPid, attachMs, ...recorder.result(), captured, exitCode, exited: 'ESRCH' };
  }
  let stopped: Promise<R & CaptureFacts> | undefined;
  const capture: CaptureHandle<R> = {
    canary: canary.promise,
    check,
    stop: () => (stopped ??= finish()),
  };
  try {
    const listen = boundary.now();
    const linkType = await within(
      Promise.race([listening.promise, closed.then(exited)]),
      boundary.listenMs,
    );
    const first = stderr.split('\n', 1)[0]?.slice(0, 120) ?? '';
    // Undefined is the expired wait; null an early close, which keeps its message unchanged.
    const waited =
      linkType === undefined ? `${expired('listen', boundary.now() - listen)}: ${sudo()}` : '';
    if (typeof linkType !== 'string')
      throw new Error(`${INVALID}: tcpdump never listened: ${first}${waited}`);
    attachMs = Math.round(boundary.now() - startedAt);
    tcpdumpPid = findTcpdump(child.pid ?? 0, boundary);
    if (linkType !== 'LINUX_SLL2')
      throw new Error(`${INVALID}: link type ${linkType} names no interface`);
    const logs = target.logs();
    if (target.before.some((text) => logs.includes(text))) {
      throw new Error(`${INVALID}: tcpdump listened after the instance announced`);
    }
  } catch (error) {
    await capture.stop().catch((stopError: unknown) => {
      throw new AggregateError([error, stopError], `${String(error)}; stop: ${String(stopError)}`);
    });
    throw error;
  }
  return capture;
}

/**
 * #409 39.C2: captures a running container's netns from right after its `docker start`. Docker is
 * asked only `inspect` and `logs`, which exit 0 in a passing run; sudo/tcpdump are not Docker
 * resources and go straight to `child_process`. The inner `timeout -k` is their only hard bound.
 */
async function attach<R>(
  command: DockerCommand,
  container: string,
  boundSeconds: number,
  before: readonly string[],
  recorder: Recorder<R>,
  boundary: Partial<Boundary>,
): Promise<CaptureHandle<R>> {
  if (!Number.isSafeInteger(boundSeconds) || boundSeconds < 1)
    throw new Error(`${INVALID}: bound must be a positive integer of seconds`);
  const docker = (args: string[]): string => {
    const result = command(args, 10_000);
    if (result.error !== undefined || result.status !== 0) {
      throw new Error(`${INVALID}: docker ${args[0] ?? ''} failed`);
    }
    return result.stdout + result.stderr;
  };
  const state = docker(['inspect', '-f', '{{.State.Pid}} {{.State.Running}}', container]);
  const [pid = '', running] = state.trim().split(' ');
  if (running !== 'true' || !/^[1-9]\d*$/.test(pid)) {
    throw new Error(`${INVALID}: container not running`);
  }
  const logs = (): string => docker(['logs', container]);
  const capture = { pid: Number(pid), boundSeconds, logs, before };
  return startCapture(capture, { ...LIVE, ...boundary }, recorder);
}

/** The counting mode by filter port (#409 39.C2). */
export async function captureContainer(
  command: DockerCommand,
  container: string,
  boundSeconds: number,
  before: readonly string[],
  boundary: Partial<Boundary> = {},
): Promise<EgressCapture> {
  const handle = await attach(command, container, boundSeconds, before, portRecorder(), boundary);
  return { drain: () => within(handle.canary, DRAIN_MS), stop: handle.stop };
}

/** The destination mode (#830): every outbound connection initiation of the container's netns. */
export async function captureDestinations(
  command: DockerCommand,
  container: string,
  boundSeconds: number,
  before: readonly string[],
  boundary: Partial<Boundary> = {},
): Promise<DestinationCapture> {
  const recorder = destinationRecorder();
  const handle = await attach(command, container, boundSeconds, before, recorder, boundary);
  return {
    drain: (gateway) => {
      recorder.announce(gateway);
      handle.check();
      return within(handle.canary, DRAIN_MS);
    },
    stop: handle.stop,
  };
}

// Only the bound's timeout ends the probe: tcpdump's SIGTERM exit becomes timeout's 124.
const PROBE_STATUS = 124;
type ProbeRun = (argv: readonly string[]) => { status: number | null; stderr: string };
const LIVE_PROBE: ProbeRun = ([file = '', ...args]) => {
  const result = spawnSync(file, args, {
    env: { PATH: '/usr/bin:/bin' },
    stdio: ['ignore', 'ignore', 'pipe'],
    encoding: 'utf8',
    // The 1s capture plus timeout's 5s kill grace and sudo's start.
    timeout: 15_000,
    killSignal: 'SIGKILL',
  });
  return { status: result.status, stderr: result.stderr };
};

/**
 * The destination capture's exact privileged argv for one second in `pid`'s netns (the test's
 * own): `sudo -n` must run it unattended and tcpdump must listen. Fails naming that command.
 */
export function probeCapturePrivilege(pid = process.pid, run = LIVE_PROBE): void {
  const argv = captureArgv(pid, 1, DESTINATION_FILTER, DESTINATION_OPTIONS);
  const { status, stderr } = run(argv);
  if (status === PROBE_STATUS && VERBOSE_LISTENING.exec(stderr)?.[1] === 'LINUX_SLL2') return;
  const shown = stderr.trim().split('\n').slice(0, 5).join(' | ');
  throw new Error(
    `Capture privilege unavailable: sudo -n must run ${argv.join(' ')} unattended (exit ${String(status)}: ${shown})`,
  );
}
