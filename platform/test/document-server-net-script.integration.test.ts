import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { groupSettlesAfterClose } from '../../scripts/trusted-docker-record.mjs';

const SCRIPT = fileURLToPath(new URL('../../deploy/document-server-net.sh', import.meta.url));
// Logs each call with whether the marker already exists; STUB_FAIL fails one `<tool> <option>`,
// STUB_ACCEPT makes that tool's `-S` report an ACCEPT policy, STUB_DELAY slows that one call after
// its log line by DELAY_MS (the absolute sleep: PATH's `sleep` is the stub below).
const DELAY_MS = 1_000;
const DELAY_S = String(DELAY_MS / 1_000);
const IPTABLES = `#!/bin/sh
tool=\${0##*/}
ready=0; [ -e "$DSH_TEAM_FIREWALL_READY" ] && ready=1
echo "$ready $tool $*" >> "$STUB_LOG"
[ "$tool $1" = "\${STUB_DELAY:-}" ] && /bin/sleep ${DELAY_S}
[ "$tool $1" = "\${STUB_FAIL:-}" ] && exit 1
if [ "$1" = -S ]; then
  if [ "$tool" = "\${STUB_ACCEPT:-}" ]; then echo '-P INPUT ACCEPT'; else echo '-P INPUT DROP'; fi
fi
exit 0
`;
// #910: Darwin arm64, 14 cores. IPv6 failures exceeded 11 s in three six-worker runs.
// Replaying each three times beside four busy workers (1-min load 10.08–41.44)
// took at most 13,894 ms to exit without a marker. Allow ~1.8x for cold stub launches.
const SETTLE_MS = 25_000;
// Reaching the marker or an exit: the settle bound plus one injected STUB_DELAY.
const READY_MS = SETTLE_MS + DELAY_MS;
// Exiting once held, from the SIGTERM. Measured TERM-to-exit maxima (#741), this file alone on
// Darwin arm64 (14 cores) under bounded `yes` load: 2 ms over 3 runs at 1-minute load 13-67
// (14.6-19.9) and 7 ms over 12 runs at load >= 67 (67.3-99.6).
// The test runs dash, the image's /bin/sh (#752); #741's maxima above were measured under
// macOS bash 3.2.
const EXIT_MS = 3_000;
// Both phase bounds plus the former 5 s headroom for setup and the forced group kill.
const CASE_TIMEOUT_MS = READY_MS + EXIT_MS + 5_000;
const MATCHES = ['-i lo', '-m conntrack --ctstate ESTABLISHED,RELATED', '-p tcp --dport 80'];
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Every call the holder must make for `tool`, in order, all before the marker exists. */
const calls = (tool: string, matches: string[]) => [
  ...matches.map((match) => `0 ${tool} -A INPUT ${match} -j ACCEPT`),
  `0 ${tool} -P INPUT DROP`,
  ...matches.map((match) => `0 ${tool} -C INPUT ${match} -j ACCEPT`),
  `0 ${tool} -S INPUT`,
];
const V4 = calls('iptables', MATCHES);
const V6 = calls('ip6tables', [...MATCHES, '-p ipv6-icmp']);

async function reportTimeout(
  stage: 'ready' | 'exit',
  elapsed: number,
  pid: number | undefined,
  probe = groupSettlesAfterClose,
): Promise<never> {
  const phase = `${expect.getState().currentTestName ?? 'holder'}: holder ${stage} after ${String(elapsed)}ms`;
  const settled = await probe(pid).catch((cause: unknown) => {
    throw new Error(phase + ': group settlement failed', { cause });
  });
  if (!settled) throw new Error(phase + ': group unsettled');
  throw new Error(phase + ': timeout');
}

/** Runs the script against stubs; once the marker appears it sends SIGTERM, as `docker stop` does. */
async function holder(options: {
  ipv6: boolean;
  /** Force each timeout independently in the regression cases below. */
  readyMs?: number;
  stopSignal?: 'SIGSTOP';
  env?: Record<string, string>;
  /** Test-only: the exit bound actually used once held, kept out of the result. */
  exitBound?: (ms: number) => void;
}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-team-holder-'));
  roots.push(root);
  for (const [name, body] of [
    ['iptables', IPTABLES],
    ['ip6tables', IPTABLES],
    // GNU `sleep infinity` stand-in that also exists on macOS.
    ['sleep', '#!/bin/sh\nexec /bin/sleep 1000\n'],
  ] as const) {
    writeFileSync(join(root, name), body);
    chmodSync(join(root, name), 0o755);
  }
  const ready = join(root, 'firewall-ready');
  const ifInet6 = join(root, 'if_inet6');
  if (options.ipv6) writeFileSync(ifInet6, '');
  const log = join(root, 'log');
  writeFileSync(log, '');
  const env = { PATH: `${root}:/usr/bin:/bin`, STUB_LOG: log, ...options.env };
  // The image's /bin/sh is dash (node:24.13.1-bookworm-slim); macOS /bin/sh is bash 3.2, which
  // occasionally loses the first SIGTERM (#752). No fallback shell: a missing dash fails the case.
  if (!existsSync('/bin/dash')) throw new Error('/bin/dash is missing');
  const child = spawn('/bin/dash', [SCRIPT], {
    env: { ...env, DSH_TEAM_FIREWALL_READY: ready, DSH_TEAM_IF_INET6: ifInet6 },
    detached: true,
    stdio: 'ignore',
  });
  const exited = once(child, 'exit');
  const running = () => child.exitCode === null && child.signalCode === null;
  // Each phase's bound starts with it (#656): a slow marker cannot shorten the TERM exit. Returns
  // the deadline it polled against, so the exit bound is observed where it is used.
  const settle = async (done: () => boolean, until: number) => {
    while (running() && !done() && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 20));
    return until;
  };
  let started = Date.now();
  await settle(() => existsSync(ready), started + (options.readyMs ?? READY_MS));
  const held = running() && existsSync(ready);
  let timedOut: false | 'ready' | 'exit' = running() && !held ? 'ready' : false;
  if (held) {
    const termAt = Date.now();
    started = termAt;
    child.kill(options.stopSignal ?? 'SIGTERM');
    const polledUntil = await settle(() => false, termAt + EXIT_MS);
    options.exitBound?.(polledUntil - termAt);
    if (running()) timedOut = 'exit';
  }
  const elapsed = Date.now() - started;
  const [code, signal] = [child.exitCode, child.signalCode];
  try {
    if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
  } catch {
    // ESRCH: the held `sleep` already ended with its group.
  }
  // Bounded: an overdue script has just been SIGKILLed with its group.
  await exited;
  if (timedOut) return await reportTimeout(timedOut, elapsed, child.pid);
  const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return { held, timedOut, code, signal, marker: existsSync(ready), lines };
}

it(
  'writes the marker only after every v4 and v6 rule, the DROP policy and each check, then exits 0 on TERM',
  async () => {
    const result = await holder({ ipv6: true });

    expect(result).toEqual({
      held: true,
      timedOut: false,
      code: 0,
      signal: null,
      marker: true,
      lines: [...V4, ...V6],
    });
  },
  CASE_TIMEOUT_MS,
);

it(
  'skips IPv6 only when the kernel has no IPv6',
  async () => {
    const result = await holder({ ipv6: false });

    expect(result).toEqual({
      held: true,
      timedOut: false,
      code: 0,
      signal: null,
      marker: true,
      lines: V4,
    });
  },
  CASE_TIMEOUT_MS,
);

it.each([
  ['an IPv4 append', { STUB_FAIL: 'iptables -A' }, 1],
  ['the IPv4 policy', { STUB_FAIL: 'iptables -P' }, 4],
  ['an IPv4 check', { STUB_FAIL: 'iptables -C' }, 5],
  ['an IPv4 policy readback', { STUB_ACCEPT: 'iptables' }, V4.length],
  ['an IPv6 append', { STUB_FAIL: 'ip6tables -A' }, V4.length + 1],
  ['an IPv6 check', { STUB_FAIL: 'ip6tables -C' }, V4.length + 6],
  ['an IPv6 policy readback', { STUB_ACCEPT: 'ip6tables' }, V4.length + V6.length],
])(
  'fails without the marker on %s',
  async (_step, env, made) => {
    const result = await holder({ ipv6: true, env });

    expect(result.held).toBe(false);
    expect(result.timedOut).toBe(false);
    expect(result.marker).toBe(false);
    expect(result.code).not.toBe(0);
    expect(result.lines).toEqual([...V4, ...V6].slice(0, made));
  },
  CASE_TIMEOUT_MS,
);

it(
  'gives the TERM exit its full bound after a slow marker',
  async () => {
    let bound: number | undefined;

    const result = await holder({
      ipv6: true,
      env: { STUB_DELAY: 'ip6tables -S' },
      exitBound: (ms) => (bound = ms),
    });

    expect(bound).toBe(EXIT_MS);
    expect(result).toEqual({
      held: true,
      timedOut: false,
      code: 0,
      signal: null,
      marker: true,
      lines: [...V4, ...V6],
    });
  },
  CASE_TIMEOUT_MS,
);

it.each(['ready', 'exit'] as const)(
  'attributes holder %s timeout after cleanup',
  async (phase) => {
    const stall =
      phase === 'ready'
        ? { readyMs: 250, env: { STUB_DELAY: 'iptables -A' } }
        : { stopSignal: 'SIGSTOP' as const };
    await expect(holder({ ipv6: false, ...stall })).rejects.toThrow(
      new RegExp(`attributes holder ${phase} timeout.*holder ${phase} after \\d+ms: timeout`),
    );
  },
  CASE_TIMEOUT_MS,
);

it.each(['ready', 'exit'] as const)(
  'keeps holder %s attribution for each group observation',
  async (stage) => {
    const prefix = `keeps holder ${stage} attribution for each group observation: holder ${stage} after 731ms: `;
    const denied = Object.assign(new Error('probe denied'), { code: 'EPERM' });
    const observed = (probe: () => Promise<boolean>) =>
      reportTimeout(stage, 731, undefined, probe).catch((error: unknown) => error);
    const failure = await observed(() => Promise.reject(denied));
    expect(failure).toHaveProperty('message', prefix + 'group settlement failed');
    expect(failure).toHaveProperty('cause');
    expect((failure as Error).cause).toBe(denied);
    for (const [settled, reason] of [
      [false, 'group unsettled'],
      [true, 'timeout'],
    ] as const) {
      const result = await observed(() => Promise.resolve(settled));
      expect(result).toHaveProperty('message', prefix + reason);
      expect(result).not.toHaveProperty('cause');
    }
  },
  CASE_TIMEOUT_MS,
);
