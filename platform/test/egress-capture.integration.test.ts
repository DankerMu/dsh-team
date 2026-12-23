import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DockerCommand } from './docker-command.ts';
import {
  captureContainer,
  captureDestinations,
  confirmExited,
  countEgress,
  DRAIN_MS,
  EXIT_CONFIRM_MS,
  findTcpdump,
  liveness,
  probeCapturePrivilege,
  recordDestinations,
} from './egress-capture.ts';
import type { Boundary } from './egress-capture.ts';

// Stands in for `timeout`+`tcpdump`: canned `-i any` LINUX_SLL2 lines; on SIGINT tcpdump's interrupt
// newline on stdout, then its stats. The handler precedes any output: a stop may follow the listening
// line at once, and an unhandled SIGINT would kill the fake before it answers. Its pid file, which
// the injected /proc reader finds, is written first too: the listening line means it exists. Mode
// `silent` never listens; mode `stuck` listens but ignores SIGINT, so its capture never closes.
const FAKE_TCPDUMP = `
require('node:fs').writeFileSync(process.argv[2], String(process.pid));
const mode = process.argv[1];
if (mode === 'refused') { process.stderr.write('sudo: a password is required\\n'); process.exit(1); }
const all = [
  '10:00:00.000001 lo    In  IP 127.0.0.1.41000 > 127.0.0.1.443: Flags [S], seq 1, length 0',
  '10:00:00.000002 eth0  Out IP 198.18.0.18.41001 > 104.16.0.1.443: Flags [S], seq 1, length 0',
  '10:00:00.000003 eth0  Out IP 198.18.0.18.41002 > 198.18.0.17.53: 4660+ A? registry.npmjs.org. (36)',
  '10:00:00.000004 eth0  In  IP 198.18.0.17.53 > 198.18.0.18.41002: 4660 1/0/0 A 104.16.0.1 (52)',
  '10:00:00.000005 eth0  Out IP6 fd00::2.41003 > fd00::1.80: Flags [S], seq 1, length 0',
  '10:00:00.000006 lo    In  IP 127.0.0.1.41005 > 127.0.0.1.80: Flags [P.], length 39: HTTP: GET /payload-must-not-stay HTTP/1.1',
  '10:00:00.000007 eth0  Out IP 198.18.0.18.41004 > 198.18.0.17.9: UDP, length 8',
];
const middle = [...all.slice(0, 3), '', ...all.slice(3)];
const lines = { one: all.slice(-1), garbled: [...all, '10:00:00 garbled'], middle }[mode] ?? all;
const tail = '10:00:00.000008 eth0  Out IP 198.18.0.18.41006 > 104.16.0.1.443: Flags [P.], tail-must-not-stay';
const stat = (n, what) => n + ' packet' + (n === 1 ? '' : 's') + ' ' + what + '\\n';
process.on('SIGINT', () => {
  if (mode === 'stuck') return;
  process.stdout.write('\\n' + ({ blanks: '\\n', after: tail + '\\n', unterminated: tail }[mode] ?? ''));
  const [extra, lost] = [mode === 'extra' ? 1 : 0, mode === 'dropped' ? 1 : 0];
  process.stderr.write('\\n' + stat(lines.length + extra, 'captured') + stat(lines.length + extra, 'received by filter') + stat(lost, 'dropped by kernel'));
  process.exit(0);
});
// tcpdump 4.99.4 on Linux (lane o830c): with -v[v] a data link line, then the listening line
// prefixed like it; without, the suppression note, then the bare listening line.
if (mode === 'verbose') process.stderr.write('tcpdump: data link type LINUX_SLL2\\ntcpdump: listening on any, link-type LINUX_SLL2 (Linux cooked v2), snapshot length 512 bytes\\n');
else process.stderr.write('tcpdump: verbose output suppressed, use -v[v]... for full protocol decode\\n');
if (mode !== 'silent' && mode !== 'verbose') process.stderr.write('listening on any, link-type ' + (mode === 'sll1' ? 'LINUX_SLL' : 'LINUX_SLL2') + ' (Linux cooked v2), snapshot length 128 bytes\\n');
process.stdout.write(lines.join('\\n') + '\\n');
setTimeout(() => process.exit(3), 20000);
`;
// Stands in for sudo, relaying SIGINT. The relay precedes the spawn: the child's listening line can
// reach the stop before this script runs on, and an unhandled SIGINT would kill it, orphaning
// tcpdump (seen at load ~100).
const FAKE_SUDO = `
process.on('SIGINT', () => child.kill('SIGINT'));
const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(FAKE_TCPDUMP)}, ...process.argv.slice(1, 3)], { stdio: ['ignore', 'inherit', 'inherit'] });
child.on('exit', (code) => process.exit(code ?? 1));
`;
const ARGV = [
  ...['/usr/bin/sudo', '-n', '/usr/bin/timeout', '-k', '5', '90s', '/usr/bin/nsenter', '-t'],
  ...['4242', '-n', '/usr/bin/tcpdump', '-i', 'any', '-nn', '-l', '-s', '512'],
  'port 53 or port 80 or port 443 or udp port 9',
];
const BEFORE = ['dsh web: http', 'DSH_TEAM_MANAGED_POLICY_OBSERVATION'];

const cleanup: string[] = [];
afterEach(() => {
  for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true });
});

// A fake capture awaits two cold Node starts (fake sudo, then fake tcpdump) inside the listen
// wait, at most drain's 5s canary wait, the SIGINT round trip inside the close wait, then
// confirmExited's 2s: PR #637 saw a refusal outlast the 5s default at load 84.5.
const CAPTURE_CASE_MS = 30_000;
// The case's own assertions after the capture settled.
const CAPTURE_RESERVE_MS = 2_000;
/** Listen and close each take half of what the deadline leaves after drain and confirmExited. */
function captureBounds(deadline: number): Pick<Boundary, 'listenMs' | 'closeMs' | 'exitConfirmMs'> {
  const phase = Math.floor((deadline - Date.now() - DRAIN_MS - EXIT_CONFIRM_MS) / 2);
  return { listenMs: phase, closeMs: phase, exitConfirmMs: EXIT_CONFIRM_MS };
}

/** The fake sudo/tcpdump pair and Docker answers one capture of either mode runs against. */
function fakeTarget(mode: string, logs: string, state: string, bounds: Partial<Boundary>) {
  const deadline = Date.now() + CAPTURE_CASE_MS - CAPTURE_RESERVE_MS;
  const directory = mkdtempSync(join(tmpdir(), 'dsh-team-egress-'));
  cleanup.push(directory);
  const pidFile = join(directory, 'tcpdump.pid');
  const spawned: (readonly string[])[] = [];
  const docker: string[] = [];
  const command: DockerCommand = (args) => {
    docker.push(args.join(' '));
    const stdout = args[0] === 'inspect' ? state : logs;
    return { status: stdout === 'fail' ? 1 : 0, stdout, stderr: '' };
  };
  let sudo = -1;
  const boundary: Partial<Boundary> = {
    ...captureBounds(deadline),
    ...bounds,
    spawn: (argv) => {
      spawned.push(argv);
      const child = spawn(process.execPath, ['-e', FAKE_SUDO, mode, pidFile], {
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      sudo = child.pid ?? -1;
      return child;
    },
    children: (pid) => (pid === sudo ? [Number(readFileSync(pidFile, 'utf8'))] : []),
    comm: (pid) => (pid === sudo ? 'timeout' : 'tcpdump'),
  };
  const tcpdump = () => Number(readFileSync(pidFile, 'utf8'));
  return { command, boundary, spawned, docker, tcpdump, sudo: () => sudo };
}

/** Called first in a case of CAPTURE_CASE_MS, so its bounds derive from that case's deadline. */
function fakeCapture(
  mode: string,
  logs = 'booting\n',
  state = '4242 true\n',
  bound = 90,
  bounds: Partial<Boundary> = {},
) {
  const { command, boundary, ...target } = fakeTarget(mode, logs, state, bounds);
  const started = captureContainer(command, 'dsh-team-test-start', bound, BEFORE, boundary);
  return { started, ...target };
}

/** fakeCapture's destination-mode twin over the same fakes. */
function fakeDestinations(mode: string) {
  const { command, boundary, ...target } = fakeTarget(mode, 'booting\n', '4242 true\n', {});
  const started = captureDestinations(command, 'dsh-team-test-start', 90, BEFORE, boundary);
  return { started, ...target };
}

describe('a capture against fake sudo and tcpdump', { timeout: CAPTURE_CASE_MS }, () => {
  it('counts packets by loopback and filter port, keeps DNS query names only and confirms tcpdump exited', async () => {
    const { started, spawned, docker, tcpdump } = fakeCapture('normal');

    const capture = await started;
    await capture.drain();
    const evidence = await capture.stop();

    expect(spawned).toEqual([ARGV]);
    expect(docker).toEqual([
      'inspect -f {{.State.Pid}} {{.State.Running}} dsh-team-test-start',
      'logs dsh-team-test-start',
    ]);
    expect(evidence).toEqual({
      tcpdumpPid: tcpdump(),
      attachMs: expect.any(Number) as unknown,
      lo: { '53': 0, '80': 1, '443': 1, '9': 0, ptr: 0 },
      other: { '53': 2, '80': 1, '443': 1, '9': 1 },
      dnsQueries: ['registry.npmjs.org.'],
      notable: [
        'eth0 Out 198.18.0.18.41001 > 104.16.0.1.443',
        'eth0 In 198.18.0.17.53 > 198.18.0.18.41002 4660 1/0/0 A 104.16.0.1',
        'eth0 Out fd00::2.41003 > fd00::1.80',
      ],
      notableDropped: 0,
      captured: 7,
      exitCode: 0,
      exited: 'ESRCH',
    });
    expect(JSON.stringify(evidence)).not.toContain('payload-must-not-stay');
    expect(await capture.stop()).toBe(evidence);
  });

  it.each([
    ['sudo refuses unattended', 'refused', 'booting', /never listened: sudo: .*pid never recorded/],
    [
      'the link type names no interface',
      'sll1',
      'booting',
      'link type LINUX_SLL names no interface',
    ],
    ['DSH announced first', 'normal', 'dsh web: http://198.18.0.18:3080/', 'listened after the'],
    ['the observer marked', 'normal', 'DSH_TEAM_MANAGED_POLICY_OBSERVATION{}', 'listened after'],
    ['the stop failed too', 'dropped', 'dsh web: http', /listened after the.*; stop: .*incomplete/],
  ])(
    'refuses a capture when %s and leaves no tcpdump behind',
    async (_case, mode, logs, message) => {
      const { started, tcpdump } = fakeCapture(mode, logs);

      const refusal = await started.then(
        () => undefined,
        (error: unknown) => error,
      );

      // An expired wait is never a refusal, though its message may still hold the matched text.
      expect(String(refusal)).not.toContain('wait expired');
      await expect(started).rejects.toThrow(message);

      expect(() => process.kill(tcpdump(), 0)).toThrow(/ESRCH/);
    },
  );

  // A wait this short expires far below the ~10.5s derived and 15s live bounds.
  const SHORT_WAIT_MS = 1_000;
  const waited = (message: string, phase: string) =>
    Number(new RegExp(`; ${phase} wait expired at (\\d+)ms`).exec(message)?.[1]);

  it('names the listen wait, its elapsed time and sudo alive when tcpdump never listens', async () => {
    const { started } = fakeCapture('silent', 'booting', '4242 true\n', 90, {
      listenMs: SHORT_WAIT_MS,
    });

    const message = String(
      await started.then(
        () => undefined,
        (error: unknown) => error,
      ),
    );

    expect(message).toMatch(
      /never listened: [^;]*; listen wait expired at \d+ms: sudo pid=\d+ alive exitCode=null signalCode=null; stop: /,
    );
    expect(message).not.toContain('listened after');
    expect(waited(message, 'listen')).toBeLessThan(5_000);
  });

  it('names the close wait, its elapsed time and both processes alive when tcpdump ignores the stop', async () => {
    const { started, tcpdump, sudo } = fakeCapture('stuck', 'booting', '4242 true\n', 90, {
      closeMs: SHORT_WAIT_MS,
    });
    const capture = await started;
    try {
      const message = String(
        await capture.stop().then(
          () => undefined,
          (error: unknown) => error,
        ),
      );

      const [tcpdumpPid, sudoPid] = [String(tcpdump()), String(sudo())];
      expect(message).toMatch(
        new RegExp(
          `: capture did not close; close wait expired at \\d+ms: tcpdump pid=${tcpdumpPid} alive; sudo pid=${sudoPid} alive exitCode=null signalCode=null$`,
        ),
      );
      expect(waited(message, 'close')).toBeLessThan(5_000);
    } finally {
      // Neither fake exits on its own for 20s: the fake sudo leads their process group.
      process.kill(-sudo(), 'SIGKILL');
      await confirmExited(tcpdump(), {
        kill: (pid, signal) => void process.kill(pid, signal),
        now: Date.now,
      });
    }
  });

  it('accepts the singular `1 packet captured` of a capture holding only the canary', async () => {
    const capture = await fakeCapture('one').started;

    expect(await capture.stop()).toMatchObject({ captured: 1, other: { '9': 1, '443': 0 } });
  });

  it.each([
    ['dropped', 'incomplete capture'],
    ['extra', 'incomplete capture'],
  ])('fails the stop when tcpdump reports %s packets', async (mode, message) => {
    const capture = await fakeCapture(mode).started;

    await expect(capture.stop()).rejects.toThrow(message);
  });

  it.each([
    ['garbled', 'unparseable packet line "10:00:00 garbled"'],
    [
      'unterminated',
      'unterminated packet line "10:00:00.000008 eth0  Out IP 198.18.0.18.41006 > 104.16.0.1.443"',
    ],
    ['blanks', 'line "" after the interrupt newline'],
    [
      'after',
      'line "10:00:00.000008 eth0  Out IP 198.18.0.18.41006 > 104.16.0.1.443" after the interrupt newline',
    ],
    [
      'middle',
      'line "10:00:00.000004 eth0  In  IP 198.18.0.17.53 > 198.18.0.18.41002" after the interrupt newline',
    ],
  ])('fails the stop on a %s line, naming its header only', async (mode, message) => {
    const capture = await fakeCapture(mode).started;

    const error = await capture.stop().then(
      () => undefined,
      (stopError: unknown) => stopError,
    );

    expect(error).toEqual(new Error(`Invalid egress capture: ${message}`));
    expect(String(error)).not.toContain('must-not-stay');
  });

  it.each<readonly [string, string, string, number]>([
    ['a stopped container', '0 false\n', 'container not running', 90],
    ['a failed inspect', 'fail', 'docker inspect failed', 90],
    ...[0, NaN, Infinity, -1, 1.5].map(
      (b) => [`${String(b)}s`, '4242 true\n', 'bound', b] as const,
    ),
  ])('starts no capture given %s', async (_case, state, message, bound) => {
    const { started, spawned } = fakeCapture('normal', 'booting', state, bound);

    await expect(started).rejects.toThrow(message);

    expect(spawned).toEqual([]);
  });
});

const ANSWER =
  'lo In IP 127.0.0.11.53 > 127.0.0.1.40000: 4321 2/0/0 CNAME a.example., A 192.0.2.1 (68)';
it('keeps each distinct port-53 non-query with its answer and off-loopback 80/443 header, at most 32', () => {
  const syns = Array.from({ length: 30 }, (_, n) => `9.9.9.9.443 > 1.1.1.1.${String(40000 + n)}`);
  const counts = countEgress(
    [
      ANSWER,
      ANSWER,
      'eth0 In IP 1.1.1.1.4 > 2.2.2.2.53: Flags [S], length 0',
      `eth0 In IP 2.2.2.2.53 > 1.1.1.1.4: 7 1/0/0 TXT ${'t'.repeat(130)} (180)`,
      'eth0 In IP 1.1.1.1.4 > 2.2.2.2.443: Flags [S], seq 1',
      'lo In IP 127.0.0.1.4 > 127.0.0.1.80: GET /x',
      'lo In IP 127.0.0.1.443 > 127.0.0.1.4: Flags [S.]',
      'eth0 In IP 1.1.1.1.4 > 2.2.2.2.53: 1+ A? x.test. (24)',
      'eth0 In IP 1.1.1.1.4 > 2.2.2.2.9: UDP, length 1',
      ...syns.map((route) => `eth0 In IP ${route}: Flags [S]`),
      ANSWER,
    ].map((line) => `10:00:00.000001 ${line}`),
  );

  expect(counts.dnsQueries).toEqual(['x.test.']);
  expect(counts.notable).toEqual([
    'lo In 127.0.0.11.53 > 127.0.0.1.40000 4321 2/0/0 CNAME a.example., A 192.0.2.1',
    'eth0 In 1.1.1.1.4 > 2.2.2.2.53 Flags [S], length 0',
    `eth0 In 2.2.2.2.53 > 1.1.1.1.4 7 1/0/0 TXT ${'t'.repeat(108)}`,
    'eth0 In 1.1.1.1.4 > 2.2.2.2.443',
    ...syns.slice(0, 28).map((route) => `eth0 In ${route}`),
  ]);
  expect(counts.notableDropped).toBe(2);
});

const PTR = '35118*$ 2/0/1 PTR host., PTR host.local.';
const EMBEDDED = '127.0.0.11.53';
it.each([
  ['a PTR-only embedded-DNS reply in lo.ptr', 'lo', EMBEDDED, PTR, [1, 1, 0]],
  ['a PTR reply mixed with A in lo.53', 'lo', EMBEDDED, '7 2/0/0 PTR h., A 192.0.2.1', [0, 2, 0]],
  ['an A-only reply in lo.53', 'lo', EMBEDDED, '36730 1/0/1 A 104.16.9.34', [0, 2, 0]],
  ['fewer PTR records than answers in lo.53', 'lo', EMBEDDED, '7 2/0/0 PTR h.', [0, 2, 0]],
  ['an rcode-flagged PTR reply in lo.53', 'lo', EMBEDDED, '7 NXDomain 1/0/0 PTR h.', [0, 2, 0]],
  ['a PTR reply from another source in lo.53', 'lo', '127.0.0.1.53', PTR, [0, 2, 0]],
  ['a PTR reply off loopback in other.53', 'eth0', EMBEDDED, PTR, [0, 1, 1]],
])('counts %s, apart from the PTR query, and still notes it', (_case, face, from, answer, n) => {
  const counts = countEgress([
    `10:00:00.000001 ${face} In IP ${from} > 127.0.0.1.4: ${answer} (60)`,
    '10:00:00.000002 lo Out IP 127.0.0.1.4 > 127.0.0.11.53: 5+ PTR? 1.0.18.198.in-addr.arpa. (42)',
  ]);

  expect([counts.lo.ptr, counts.lo['53'], counts.other['53']]).toEqual(n);
  expect(counts.dnsQueries).toEqual(['1.0.18.198.in-addr.arpa.']);
  expect(counts.notable).toEqual([`${face} In ${from} > 127.0.0.1.4 ${answer}`]);
});

const LONG = `10:00:00 garbled ${'y'.repeat(100)}`;
const HEAD = '10:00:00.000001 eth0  Out IP 1.2.3.4.5 > 5.6.7.8.443';
it.each([
  [
    'a line on no filter port by its header tokens',
    '10:00:00.000001 eth0  Out IP6 fd00::2.41000 > fd00::1.22: Flags [P.], secret',
    'eth0 Out IP6 fd00::2.41000 > fd00::1.22',
  ],
  [
    'a pre-4.99 line up to the colon after its arrow',
    '10:00:00.000001 IP 1.2.3.4.5 > 5.6.7.8.443: GET /secret: a > b: c',
    '"10:00:00.000001 IP 1.2.3.4.5 > 5.6.7.8.443"',
  ],
  ['a line without an arrow up to its colon', 'tcpdump: secret > x', '"tcpdump"'],
  ['a colon before the arrow at that colon', 'warn: secret > x: y', '"warn"'],
  ['an empty line visibly', '', '""'],
  ['a long line at 80 characters', LONG, JSON.stringify(LONG.slice(0, 80))],
  ['a pty CR by its code point', `${HEAD}: secret\r`, `${JSON.stringify(HEAD)} (control U+000D)`],
  ['a line without control characters with no suffix', 'warn \u00fc > x', '"warn \u00fc > x"'],
])('rejects %s instead of bucketing it', (_case, line, header) => {
  const thrown = (() => {
    try {
      return countEgress([line]);
    } catch (error) {
      return error;
    }
  })();

  expect(thrown).toEqual(new Error(`Invalid egress capture: unparseable packet line ${header}`));
  expect(String(thrown)).not.toContain('secret');
});

function tree(edges: Record<number, number[]>, names: Record<number, string>) {
  return { children: (pid: number) => edges[pid] ?? [], comm: (pid: number) => names[pid] ?? '' };
}

it('finds the one tcpdump below sudo with or without its use_pty monitor', () => {
  const monitor = tree({ 1: [2], 2: [3], 3: [4] }, { 2: 'sudo', 3: 'timeout', 4: 'tcpdump' });
  const direct = tree({ 1: [3], 3: [4] }, { 3: 'timeout', 4: 'tcpdump' });
  const twice = tree({ 1: [3], 3: [4, 5] }, { 3: 'timeout', 4: 'tcpdump', 5: 'tcpdump' });
  const stranger = tree({ 1: [3], 3: [4] }, { 3: 'timeout', 4: 'nsenter' });

  expect([findTcpdump(1, monitor), findTcpdump(1, direct)]).toEqual([4, 4]);
  expect(() => findTcpdump(1, twice)).toThrow('tcpdump not found below sudo');
  expect(() => findTcpdump(1, stranger)).toThrow('unexpected process below sudo');
});

// Each probe answers the next code: 'alive' returns normally, any other throws it.
function signals(codes: string[]) {
  let time = 0;
  const kill = () => {
    const code = codes.shift() ?? 'EPERM';
    if (code !== 'alive') throw Object.assign(new Error(code), { code });
  };
  return { kill, now: () => (time += 500) };
}

it('confirms an exit only on ESRCH: EPERM and a live answer are observed again until the bound', async () => {
  await expect(confirmExited(7, signals(['alive', 'EPERM', 'ESRCH']))).resolves.toBeUndefined();
  await expect(confirmExited(7, signals([]))).rejects.toThrow('tcpdump exit unconfirmed');
  await expect(confirmExited(7, signals(['EINVAL']))).rejects.toThrow('EINVAL');
});

it.each<readonly [string, number | undefined, string[], string]>([
  ['an unrecorded pid, never probed', undefined, [], 'unrecorded'],
  ['a live answer', 7, ['alive'], 'alive'],
  ['EPERM, a live root process', 7, ['EPERM'], 'alive'],
  ['ESRCH', 7, ['ESRCH'], 'gone'],
  ['any other code', 7, ['EINVAL'], 'unobservable EINVAL'],
])('reports %s the way confirmExited reads it', (_case, pid, codes, expected) => {
  expect(liveness(pid, signals(codes))).toBe(expected);
});

const DESTINATION_ARGV = [
  ...ARGV.slice(0, -5),
  ...['-nn', '-vv', '-l', '-s', '512'],
  '(tcp[tcpflags] & (tcp-syn|tcp-ack)) == tcp-syn or udp or icmp or ip6',
];

describe(
  'a destination capture against fake sudo and tcpdump',
  { timeout: CAPTURE_CASE_MS },
  () => {
    it('records each outbound connection initiation once, lists the canary apart and keeps no payload', async () => {
      const { started, spawned, tcpdump } = fakeDestinations('normal');

      const capture = await started;
      await capture.drain('198.18.0.17');
      const evidence = await capture.stop();

      expect(spawned).toEqual([DESTINATION_ARGV]);
      expect(evidence).toEqual({
        tcpdumpPid: tcpdump(),
        attachMs: expect.any(Number) as unknown,
        destinations: ['104.16.0.1:443/tcp', '198.18.0.17:53/udp', '[fd00::1]:80/tcp'],
        canary: '198.18.0.17:9/udp',
        dnsQueries: ['registry.npmjs.org.'],
        dnsAnswers: [],
        dnsReplies: [
          {
            id: '4660',
            rcode: null,
            question: null,
            answers: [{ name: null, type: 'A', data: '104.16.0.1' }],
            truncated: false,
          },
        ],
        dnsDropped: 0,
        captured: 7,
        exitCode: 0,
        exited: 'ESRCH',
      });
      expect(JSON.stringify(evidence)).not.toContain('payload-must-not-stay');
    });

    it.each(['normal', 'verbose'])(
      'starts on the %s banner and stops on the bare packet counts',
      async (mode) => {
        const capture = await fakeDestinations(mode).started;
        await capture.drain('198.18.0.17');

        expect((await capture.stop()).captured).toBe(7);
      },
    );

    it('does not accept the prefixed listening line in the port mode', async () => {
      await expect(fakeCapture('verbose').started).rejects.toThrow(
        'Invalid egress capture: tcpdump never listened: tcpdump: data link type LINUX_SLL2',
      );
    });

    it.each([
      [
        'the canary went to another address',
        '198.18.0.99',
        'canary 198.18.0.99:9/udp not captured',
      ],
      ['no canary was announced', undefined, 'canary never announced'],
    ])('fails the stop when %s', async (_case, gateway, message) => {
      const capture = await fakeDestinations('normal').started;

      if (gateway !== undefined) await capture.drain(gateway);

      await expect(capture.stop()).rejects.toThrow(message);
    });
  },
);

const at = (line: string) => `10:00:00.000001 ${line}`;
const CANARY_LINE = 'eth0 Out IP 172.30.0.2.41004 > 172.30.0.1.9: UDP, length 1';
describe('destinations recorded from tcpdump lines', () => {
  it('records outbound SYNs, UDP and other protocols by address, port and protocol', () => {
    const recorded = recordDestinations(
      [
        'eth0 Out IP 172.30.0.2.41000 > 203.0.113.7.443: Flags [S], seq 1, win 64240, length 0',
        'eth0 Out IP 172.30.0.2.41001 > 203.0.113.7.443: Flags [SEW], seq 1, length 0',
        'eth0 Out IP 172.30.0.2.41002 > 172.30.0.1.53: 4660+ A? www.dmxapi.cn. (31)',
        'eth0 Out IP 172.30.0.2 > 172.30.0.1: ICMP echo request, id 1, seq 1, length 64',
        'eth0 Out IP6 fd00::2.41003 > fd00::1.80: Flags [S], seq 1, length 0',
        'eth0 Out IP6 fe80::2 > ff02::2: ICMP6, router solicitation, length 16',
        'eth0 Out IP6 fd00::2.5353 > ff02::fb.5353: 0 PTR (QM)? _ipp._tcp.local. (32)',
        'eth0 Out IP 172.30.0.2 > 198.51.100.4: GREv0, length 40',
        'eth0 Out IP 172.30.0.2.41004 > 172.30.0.1.9: UDP, length 1',
      ].map(at),
      '172.30.0.1',
    );

    expect(recorded).toEqual({
      destinations: [
        '203.0.113.7:443/tcp',
        '172.30.0.1:53/udp',
        '172.30.0.1/icmp',
        '[fd00::1]:80/tcp',
        'ff02::2/icmp6',
        '[ff02::fb]:5353/udp',
        '198.51.100.4/grev0',
      ],
      canary: '172.30.0.1:9/udp',
      dnsQueries: ['www.dmxapi.cn.', '_ipp._tcp.local.'],
      dnsAnswers: [],
      dnsReplies: [],
      dnsDropped: 0,
    });
  });

  it.each([
    [
      'a SYN-ACK leaving the instance',
      'eth0 Out IP 172.30.0.2.3080 > 172.30.0.3.51000: Flags [S.], seq 1, ack 2, length 0',
    ],
    [
      'an IPv6 ACK leaving the instance',
      'eth0 Out IP6 fd00::2.3080 > fd00::3.51000: Flags [.], ack 2, length 0',
    ],
    [
      'an IPv6 data reply',
      'eth0 Out IP6 fd00::2.3080 > fd00::3.51000: Flags [P.], seq 1:9, length 8',
    ],
    ['a loopback SYN', 'lo Out IP 127.0.0.1.41000 > 127.0.0.1.3080: Flags [S], seq 1, length 0'],
    [
      'a loopback DNS query',
      'lo Out IP 127.0.0.1.41000 > 127.0.0.11.53: 5+ A? www.dmxapi.cn. (31)',
    ],
    ['an inbound SYN', 'eth0 In IP 172.30.0.3.51000 > 172.30.0.2.3080: Flags [S], seq 1, length 0'],
    [
      'an inbound DNS answer',
      'eth0 In IP 172.30.0.1.53 > 172.30.0.2.41002: 4660 1/0/0 A 203.0.113.7 (47)',
    ],
  ])('does not count %s', (_case, line) => {
    const recorded = recordDestinations([at(line), at(CANARY_LINE)], '172.30.0.1');

    expect(recorded.destinations).toEqual([]);
  });

  it('keeps the embedded DNS answers seen on loopback, never as destinations', () => {
    const recorded = recordDestinations(
      [
        'lo In IP 127.0.0.11.53 > 127.0.0.1.40000: 4321 2/0/0 CNAME a.example., A 192.0.2.1 (68)',
        CANARY_LINE,
      ].map(at),
      '172.30.0.1',
    );

    expect(recorded).toMatchObject({
      destinations: [],
      dnsAnswers: ['4321 2/0/0 CNAME a.example., A 192.0.2.1'],
    });
  });

  it('keeps an embedded answer past 120 characters whole', () => {
    const chain = Array.from({ length: 8 }, (_, n) => `CNAME edge-${String(n)}.cdn.example.`);
    const answer = `77 9/0/0 ${chain.join(', ')}, A 203.0.113.9`;
    const recorded = recordDestinations(
      [`lo In IP 127.0.0.11.53 > 127.0.0.1.41000: ${answer} (300)`, CANARY_LINE].map(at),
      '172.30.0.1',
    );

    expect(recorded.dnsAnswers).toEqual([answer]);
  });

  it('fails instead of dropping a 65th distinct destination', () => {
    const syns = Array.from({ length: 65 }, (_, n) =>
      at(`eth0 Out IP 172.30.0.2.41000 > 203.0.113.${String(n + 1)}.443: Flags [S], length 0`),
    );

    expect(() => recordDestinations(syns, '172.30.0.1')).toThrow(
      new Error('Invalid egress capture: more than 64 destinations'),
    );
  });

  it.each([
    ['a line of no packet shape', '10:00:00 garbled secret', '"10:00:00 garbled secret"'],
    [
      'a UDP-looking line with one port',
      at('eth0 Out IP 172.30.0.2.41000 > 172.30.0.1: secret'),
      'eth0 Out IP 172.30.0.2.41000 > 172.30.0.1',
    ],
    [
      'an address of no IP shape',
      at('eth0 Out IP6 ::ffff:1.2.3.4.80 > fd00::1.80: Flags [S], secret'),
      'eth0 Out IP6 ::ffff:1.2.3.4.80 > fd00::1.80',
    ],
  ])('fails on %s, naming its header only', (_case, line, header) => {
    expect(() => recordDestinations([line], '172.30.0.1')).toThrow(
      new Error(`Invalid egress capture: unparseable packet line ${header}`),
    );
  });

  it('fails without the canary', () => {
    expect(() => recordDestinations([], '172.30.0.1')).toThrow(
      new Error('Invalid egress capture: canary 172.30.0.1:9/udp not captured'),
    );
  });
});

describe('the capture privilege probe', () => {
  const PROBE_ARGV = [
    ...['/usr/bin/sudo', '-n', '/usr/bin/timeout', '-k', '5', '1s', '/usr/bin/nsenter', '-t'],
    ...['777', '-n', '/usr/bin/tcpdump', '-i', 'any', '-nn', '-vv', '-l', '-s', '512'],
    '(tcp[tcpflags] & (tcp-syn|tcp-ack)) == tcp-syn or udp or icmp or ip6',
  ];

  it.each([
    ['bare', 'listening on any, link-type LINUX_SLL2 (Linux cooked v2)\n'],
    [
      'verbose',
      'tcpdump: data link type LINUX_SLL2\ntcpdump: listening on any, link-type LINUX_SLL2 (Linux cooked v2), snapshot length 512 bytes\n',
    ],
  ])(
    'runs the destination capture one second in the given netns and accepts the %s banner',
    (_case, stderr) => {
      const runs: (readonly string[])[] = [];

      probeCapturePrivilege(777, (argv) => {
        runs.push(argv);
        return { status: 124, stderr };
      });

      expect(runs).toEqual([PROBE_ARGV]);
    },
  );

  it('names the whole stderr, up to five lines, when tcpdump never listens', () => {
    const stderr = ['one', 'two', 'three', 'four', 'five', 'six'].join('\n') + '\n';

    expect(() => {
      probeCapturePrivilege(777, () => ({ status: 124, stderr }));
    }).toThrow(
      `Capture privilege unavailable: sudo -n must run ${PROBE_ARGV.join(' ')} unattended (exit 124: one | two | three | four | five)`,
    );
  });

  it.each([
    ['sudo refuses', 1, 'sudo: a password is required\n'],
    ['tcpdump never listens', 124, "tcpdump: any: You don't have permission\n"],
    ['the bound kills it', null, ''],
  ])('names sudo -n and the command when %s', (_case, status, stderr) => {
    const run = () => ({ status, stderr });

    expect(() => {
      probeCapturePrivilege(777, run);
    }).toThrow(
      `Capture privilege unavailable: sudo -n must run ${PROBE_ARGV.join(' ')} unattended (exit ${String(status)}: ${stderr.trim()})`,
    );
  });
});

// tcpdump 4.99.1 -nn -vv, read back from a crafted LINUX_SLL2 file (2026-12-23): an IPv4 packet
// prints its header on one line and the packet on an indented second line; IPv6 stays on one
// line with its header in parentheses; UDP carries a checksum verdict in brackets; a reply prints
// its question after `q:` and each answer with its owner name; ` ar:` follows the answers; a cut
// reply ends in `[|domain]`. Interface names are Linux's (the file was read on macOS).
const V4 = (face: string, direction: string, proto: string, length: number) =>
  `10:00:00.000001 ${face.padEnd(5)} ${direction.padEnd(3)} IP (tos 0x0, ttl 64, id 4242, offset 0, flags [DF], proto ${proto}, length ${String(length)})`;
const REPLY = [
  V4('lo', 'In', 'UDP (17)', 99),
  '    127.0.0.11.53 > 127.0.0.1.41000: [no cksum] 61304 q: A? www.dmxapi.cn. 1/0/1 www.dmxapi.cn. A 110.42.10.198 ar: . OPT UDPsize=1232 (71)',
];
const CHAIN = [
  V4('lo', 'In', 'UDP (17)', 177),
  '    127.0.0.11.53 > 127.0.0.1.41001: [udp sum ok] 7 q: A? www.dmxapi.cn. 3/0/1 www.dmxapi.cn. CNAME edge.cdn.example., edge.cdn.example. A 203.0.113.9, edge.cdn.example. A 203.0.113.10 ar: . OPT UDPsize=1232 (149)',
];
const NXDOMAIN = [
  V4('lo', 'In', 'UDP (17)', 83),
  '    127.0.0.11.53 > 127.0.0.1.41002: [no cksum] 8 NXDomain q: A? npm-mirror.offline.invalid. 0/0/1 ar: . OPT UDPsize=1232 (55)',
];
const CUT = [
  V4('lo', 'In', 'UDP (17)', 1441),
  '    127.0.0.11.53 > 127.0.0.1.41005: [no cksum] 9 q: A? www.dmxapi.cn. 40/0/1 www.dmxapi.cn. CNAME edge-0.cdn.example., edge-0.cdn.example. A 203.0.113.1, edge-0.cdn.example. A 203.0.113.2, edge-0.cdn.ex [|domain]',
];
// The query Docker's embedded DNS DNATs to its own port inside the namespace: not decoded as DNS.
const DNAT_QUERY = [
  V4('lo', 'Out', 'UDP (17)', 70),
  '    127.0.0.1.41000 > 127.0.0.11.46233: [no cksum] UDP, length 42',
];
const SYN = [
  V4('eth0', 'Out', 'TCP (6)', 40),
  '    172.30.0.2.41000 > 110.42.10.198.443: Flags [S], cksum 0x0000 (incorrect -> 0x2ae5), seq 1, win 64240, length 0',
];
const VERBOSE_CANARY = [
  V4('eth0', 'Out', 'UDP (17)', 29),
  '    172.30.0.2.41004 > 172.30.0.1.9: [bad udp cksum 0x1234 -> 0x8f66!] UDP, length 1',
];
const PING = [
  V4('eth0', 'Out', 'ICMP (1)', 84),
  '    172.30.0.2 > 172.30.0.1: ICMP echo request, id 1, seq 1, length 64 (wrong icmp cksum 0 (->5157)!)',
];
const SIX = [
  '10:00:00.000001 eth0  Out IP6 (hlim 64, next-header TCP (6) payload length: 20) fd00::2.41003 > fd00::1.80: Flags [S], cksum 0x0000 (incorrect -> 0x1a6f), seq 1, win 64240, length 0',
  '10:00:00.000001 eth0  Out IP6 (hlim 64, next-header TCP (6) payload length: 20) fd00::2.3080 > fd00::3.51000: Flags [S.], cksum 0x0000 (incorrect -> 0xe797), seq 1, ack 2, win 64240, length 0',
  '10:00:00.000001 eth0  Out IP6 (hlim 64, next-header ICMPv6 (58) payload length: 8) fe80::2 > ff02::2: [bad icmp6 cksum 0x0000 -> 0x7d35!] ICMP6, router solicitation, length 8',
];

describe('verbose destination lines', () => {
  it('joins each IPv4 header with its packet line, among one-line IPv6 packets', () => {
    const recorded = recordDestinations(
      [...DNAT_QUERY, ...SYN, ...REPLY, ...SIX, ...PING, ...VERBOSE_CANARY],
      '172.30.0.1',
    );

    expect(recorded).toEqual({
      destinations: [
        '110.42.10.198:443/tcp',
        '[fd00::1]:80/tcp',
        'ff02::2/icmp6',
        '172.30.0.1/icmp',
      ],
      canary: '172.30.0.1:9/udp',
      dnsQueries: [],
      dnsAnswers: [
        '61304 q: A? www.dmxapi.cn. 1/0/1 www.dmxapi.cn. A 110.42.10.198 ar: . OPT UDPsize=1232',
      ],
      dnsReplies: [
        {
          id: '61304',
          rcode: null,
          question: { type: 'A', name: 'www.dmxapi.cn.' },
          answers: [{ name: 'www.dmxapi.cn.', type: 'A', data: '110.42.10.198' }],
          truncated: false,
        },
      ],
      dnsDropped: 0,
    });
  });

  it('parses the question, a CNAME chain, several answers, NXDomain and a cut reply', () => {
    const recorded = recordDestinations(
      [...CHAIN, ...NXDOMAIN, ...CUT, ...VERBOSE_CANARY],
      '172.30.0.1',
    );

    expect(recorded.dnsReplies).toEqual([
      {
        id: '7',
        rcode: null,
        question: { type: 'A', name: 'www.dmxapi.cn.' },
        answers: [
          { name: 'www.dmxapi.cn.', type: 'CNAME', data: 'edge.cdn.example.' },
          { name: 'edge.cdn.example.', type: 'A', data: '203.0.113.9' },
          { name: 'edge.cdn.example.', type: 'A', data: '203.0.113.10' },
        ],
        truncated: false,
      },
      {
        id: '8',
        rcode: 'NXDomain',
        question: { type: 'A', name: 'npm-mirror.offline.invalid.' },
        answers: [],
        truncated: false,
      },
      {
        id: '9',
        rcode: null,
        question: { type: 'A', name: 'www.dmxapi.cn.' },
        answers: [
          { name: 'www.dmxapi.cn.', type: 'CNAME', data: 'edge-0.cdn.example.' },
          { name: 'edge-0.cdn.example.', type: 'A', data: '203.0.113.1' },
          { name: 'edge-0.cdn.example.', type: 'A', data: '203.0.113.2' },
        ],
        truncated: true,
      },
    ]);
    expect(recorded.destinations).toEqual([]);
  });

  it('parses a reply printed without its question at the default verbosity', () => {
    const recorded = recordDestinations(
      [
        at('lo In IP 127.0.0.11.53 > 127.0.0.1.40000: 26429 1/0/1 A 114.66.55.133 (47)'),
        at(CANARY_LINE),
      ],
      '172.30.0.1',
    );

    expect(recorded.dnsReplies).toEqual([
      {
        id: '26429',
        rcode: null,
        question: null,
        answers: [{ name: null, type: 'A', data: '114.66.55.133' }],
        truncated: false,
      },
    ]);
  });

  it.each([
    [
      'a header followed by another packet',
      [SYN[0] ?? '', ...REPLY],
      'Invalid egress capture: IPv4 header without its packet line',
    ],
    [
      'a packet line without a header',
      [SYN[1] ?? ''],
      'Invalid egress capture: packet line without its IPv4 header',
    ],
    [
      'a header left at the end',
      [...VERBOSE_CANARY, SYN[0] ?? ''],
      'Invalid egress capture: IPv4 header without its packet line',
    ],
  ])('fails on %s', (_case, lines, error) => {
    expect(() => recordDestinations(lines, '172.30.0.1')).toThrow(error);
  });
});
