import { describe, expect, it } from 'vitest';
import { recordDestinations } from './egress-capture.ts';

// The destination mode's verbose (-vv) framing and DNS reply parsing over finished lines.
const at = (line: string) => `10:00:00.000001 ${line}`;
const CANARY_LINE = 'eth0 Out IP 172.30.0.2.41004 > 172.30.0.1.9: UDP, length 1';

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
      'Invalid egress capture: continuation line without its packet',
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

// Exact `tcpdump -nn -vv -r` output of tcpdump 4.99.1 (Apple version 158, libpcap 1.10.1) for a
// LINUX_SLL2 file built on 2026-12-23 with valid checksums: an ICMPv6 neighbour solicitation
// with a nonce option (14), a router solicitation, an MLDv2 report, an IPv6 TCP SYN, an IPv4 TCP
// SYN with options, an IPv4 UDP datagram, an ICMP port unreachable (the original header follows
// on continuation lines), DNS replies with a CNAME and two A records, NXDomain, and one longer
// than the 512-byte snap length. Only the interface names are Linux's (macOS printed its own for
// the file's interface indexes). The host runs 4.99.4; its next run confirms the shapes.
const REAL_VV = [
  '10:00:00.000000 eth0  Out IP6 (hlim 255, next-header ICMPv6 (58) payload length: 32) :: > ff02::1:ff00:2: [icmp6 sum ok] ICMP6, neighbor solicitation, length 32, who has fe80::42:acff:fe1e:2',
  '\t  unknown option (14), length 8 (1): ',
  '\t    0x0000:  1122 3344 5566',
  '10:00:00.000001 eth0  Out IP6 (hlim 255, next-header ICMPv6 (58) payload length: 16) fe80::42:acff:fe1e:2 > ff02::2: [icmp6 sum ok] ICMP6, router solicitation, length 16',
  '\t  source link-address option (1), length 8 (1): 02:42:ac:1e:00:02',
  '\t    0x0000:  0242 ac1e 0002',
  '10:00:00.000002 eth0  Out IP6 (hlim 1, next-header Options (0) payload length: 36) fe80::42:acff:fe1e:2 > ff02::16: HBH (rtalert: 0x0000) (padn) [icmp6 sum ok] ICMP6, multicast listener report v2, 1 group record(s) [gaddr ff02::1:ff1e:2 to_ex { }]',
  '10:00:00.000003 eth0  Out IP6 (hlim 64, next-header TCP (6) payload length: 20) 2001:db8::2.41003 > 2001:db8::1.443: Flags [S], cksum 0xb795 (correct), seq 1, win 64240, length 0',
  '10:00:00.000004 eth0  Out IP (tos 0x0, ttl 64, id 4242, offset 0, flags [DF], proto TCP (6), length 60)',
  '    172.30.0.2.41000 > 110.42.10.198.443: Flags [S], cksum 0x55e1 (correct), seq 1, win 64240, options [mss 1460,sackOK,TS val 12345 ecr 0,nop,wscale 7], length 0',
  '10:00:00.000005 eth0  Out IP (tos 0x0, ttl 64, id 4242, offset 0, flags [DF], proto UDP (17), length 29)',
  '    172.30.0.2.41004 > 172.30.0.1.9: [udp sum ok] UDP, length 1',
  '10:00:00.000006 eth0  Out IP (tos 0x0, ttl 64, id 4242, offset 0, flags [DF], proto ICMP (1), length 56)',
  '    172.30.0.2 > 172.30.0.3: ICMP 192.0.2.1 udp port 9 unreachable, length 36',
  '\tIP (tos 0x0, ttl 64, id 4242, offset 0, flags [DF], proto UDP (17), length 29)',
  '    172.30.0.2.41006 > 192.0.2.1.9: UDP, length 1',
  '10:00:00.000007 lo    In  IP (tos 0x0, ttl 64, id 4242, offset 0, flags [DF], proto UDP (17), length 177)',
  '    127.0.0.11.53 > 127.0.0.1.41001: [udp sum ok] 7 q: A? www.dmxapi.cn. 3/0/1 www.dmxapi.cn. CNAME edge.cdn.example., edge.cdn.example. A 110.42.10.198, edge.cdn.example. A 114.66.55.133 ar: . OPT UDPsize=1232 (149)',
  '10:00:00.000008 lo    In  IP (tos 0x0, ttl 64, id 4242, offset 0, flags [DF], proto UDP (17), length 83)',
  '    127.0.0.11.53 > 127.0.0.1.41002: [udp sum ok] 8 NXDomain q: A? npm-mirror.offline.invalid. 0/0/1 ar: . OPT UDPsize=1232 (55)',
  '10:00:00.000009 lo    In  IP (tos 0x0, ttl 64, id 4242, offset 0, flags [DF], proto UDP (17), length 1441)',
  '    127.0.0.11.53 > 127.0.0.1.41005: 9 q: A? www.dmxapi.cn. 40/0/1 www.dmxapi.cn. CNAME edge-0.cdn.example., edge-0.cdn.example. A 203.0.113.1, edge-0.cdn.example. A 203.0.113.2, edge-0.cdn.example. A 203.0.113.3, edge-0.cdn.example. A 203.0.113.4, edge-0.cdn.example. A 203.0.113.5, edge-0.cdn.example. A 203.0.113.6, edge-0.cdn.example. A 203.0.113.7, edge-0.cdn.example. A 203.0.113.8, edge-0.cdn.example. A 203.0.113.9, edge-0.cdn.example. A 203.0.113.10, edge-0.cdn.example. A 203.0.113.11, edge-0.cdn.ex [|domain]',
];

describe('verbose packets with detail lines', () => {
  it('frames each packet from its first line and ignores its detail lines', () => {
    const recorded = recordDestinations(REAL_VV, '172.30.0.1');

    expect(recorded.destinations).toEqual([
      'ff02::1:ff00:2/icmp6',
      'ff02::2/icmp6',
      'ff02::16/hbh',
      '[2001:db8::1]:443/tcp',
      '110.42.10.198:443/tcp',
      '172.30.0.3/icmp',
    ]);
    expect(recorded.canary).toBe('172.30.0.1:9/udp');
    expect(recorded.dnsReplies.map(({ id, rcode, truncated }) => [id, rcode, truncated])).toEqual([
      ['7', null, false],
      ['8', 'NXDomain', false],
      ['9', null, true],
    ]);
    expect(recorded.dnsReplies[0]?.answers.map(({ type, data }) => `${type} ${data}`)).toEqual([
      'CNAME edge.cdn.example.',
      'A 110.42.10.198',
      'A 114.66.55.133',
    ]);
  });

  it('keeps a reply followed by detail lines as truncated with what was printed', () => {
    // Constructed: no real reply wrapped onto detail lines; the payload line is REAL_VV's.
    const reply = REAL_VV.slice(16, 18);
    const recorded = recordDestinations(
      [...reply, '\t    0x0000:  0000', ...REAL_VV.slice(10, 12)],
      '172.30.0.1',
    );

    expect(recorded.dnsReplies).toMatchObject([{ id: '7', truncated: true }]);
    expect(recorded.dnsReplies[0]?.answers).toHaveLength(3);
  });

  it('fails on a detail line before any packet', () => {
    expect(() => recordDestinations([REAL_VV[1] ?? '', ...REAL_VV], '172.30.0.1')).toThrow(
      'Invalid egress capture: continuation line without its packet',
    );
  });

  it('names the rejected line by its header and the two raw lines before it', () => {
    const lines = [...REAL_VV.slice(0, 3), '10:00:00 garbled'];

    expect(() => recordDestinations(lines, '172.30.0.1')).toThrow(
      `Invalid egress capture: unparseable packet line "10:00:00 garbled"; after ${JSON.stringify(REAL_VV.slice(1, 3))}`,
    );
  });
});
