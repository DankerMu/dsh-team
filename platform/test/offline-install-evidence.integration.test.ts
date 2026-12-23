import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { DnsReply } from './egress-capture.ts';
import type { PackageImage } from './offline-deployment-fixture.ts';
import {
  answeredAddresses,
  announcedAt,
  attachedSubnets,
  auditDestinations,
  containerStartArgs,
  eventTimeMs,
  extServerAddresses,
  extServersLine,
  fontDifferences,
  fontListingArgs,
  fontMountProblems,
  getentAddresses,
  imageEventArgs,
  imageIdMatches,
  ipamGateway,
  isExternal,
  judgeImageEvents,
  networkAddresses,
  openEventStream,
  packageFonts,
  parseFontListing,
  placeholderQueries,
  placeholderReplies,
  replyPairs,
  telemetryFlag,
  turnOutcome,
  unreachableProblems,
  upstreamEntries,
} from './offline-install-evidence.ts';

const digest = (fill: string) => `sha256:${fill.repeat(64)}`;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const PLATFORM: PackageImage = {
  role: 'platform',
  archive: 'images/platform.tar',
  tag: 'dsh-team-platform:abc123def456',
  manifest: digest('1'),
  config: digest('4'),
};
const IMAGES: PackageImage[] = [
  PLATFORM,
  {
    role: 'user',
    archive: 'images/user.tar',
    tag: 'dsh-team-user:abc123def456',
    manifest: digest('2'),
    config: digest('5'),
  },
  {
    role: 'documentserver',
    archive: 'images/documentserver.tar',
    tag: 'onlyoffice/documentserver:9.4.0',
    manifest: digest('3'),
    config: digest('6'),
  },
];
const event = (Action: string, ID: string, name?: string) =>
  JSON.stringify({
    Type: 'image',
    Action,
    Actor: { ID, Attributes: name === undefined ? {} : { name } },
    scope: 'local',
    time: 1,
    timeNano: 1_000_000_000,
  });
// Invented shapes carrying a tag (Attributes.name or Actor.ID): not observed on this store.
const LOADS = [
  event('load', digest('1'), 'docker.io/library/dsh-team-platform:abc123def456'),
  event('load', 'dsh-team-user:abc123def456'),
  event('load', digest('6'), 'docker.io/onlyoffice/documentserver:9.4.0'),
];
const FOREIGN = [
  event('pull', 'nginx:1.27', 'nginx:1.27'),
  event('tag', digest('9'), 'other/thing:1'),
];

describe('the docker events argv', () => {
  it('streams image events since the start as JSON lines', () => {
    expect(imageEventArgs(1_766_448_000.5)).toEqual([
      'events',
      '--since',
      '1766448000.500',
      '--filter',
      'type=image',
      '--format',
      '{{json .}}',
    ]);
  });

  it('streams one container start since the given moment', () => {
    expect(containerStartArgs('dsh-team-u-abc', 1_766_448_000.25)).toEqual([
      'events',
      '--since',
      '1766448000.250',
      '--filter',
      'type=container',
      '--filter',
      'event=start',
      '--filter',
      'container=dsh-team-u-abc',
      '--format',
      '{{json .}}',
    ]);
  });
});

describe('image events judged for the package images', () => {
  it('accepts a load of each image and no pull, filtering out other images', () => {
    const verdict = judgeImageEvents([...FOREIGN, ...LOADS], IMAGES);

    expect(verdict).toEqual({
      filtered: LOADS,
      pulls: [],
      loads: {
        'dsh-team-platform:abc123def456': 1,
        'dsh-team-user:abc123def456': 1,
        'onlyoffice/documentserver:9.4.0': 1,
      },
      controls: {
        'dsh-team-platform:abc123def456': 'load',
        'dsh-team-user:abc123def456': 'load',
        'onlyoffice/documentserver:9.4.0': 'load',
      },
      failures: [],
    });
  });

  it('counts the load events of the containerd store, which name only the digest', () => {
    // Lane o830f's three events, field for field and in its text (timeNano exceeds a double);
    // only the 64-hex digests are stand-ins (the manifest digests images.json records).
    const observed = (manifest: string, attributes: Record<string, string>) => {
      const actor = JSON.stringify({ ID: manifest, Attributes: { ...attributes, name: manifest } });
      return `{"Type":"image","Action":"load","Actor":${actor},"scope":"local","time":1798017396,"timeNano":1798017396996156198}`;
    };
    const source = { 'dsh-team.source-sha': 'c0db6c8be3f5f003430b2e11602de76dae799095' };
    const real = [
      observed(digest('1'), source),
      observed(digest('2'), source),
      observed(digest('3'), {
        maintainer: 'Ascensio System SIA <support@onlyoffice.com>',
        'org.opencontainers.image.version': '24.04',
      }),
    ];

    const verdict = judgeImageEvents(real, IMAGES);

    expect(verdict.loads).toEqual({
      'dsh-team-platform:abc123def456': 1,
      'dsh-team-user:abc123def456': 1,
      'onlyoffice/documentserver:9.4.0': 1,
    });
    expect(verdict.failures).toEqual([]);
  });

  it('accepts the Document Server image present before the install with its ID and not pulled', () => {
    const verdict = judgeImageEvents(LOADS.slice(0, 2), IMAGES, [
      'onlyoffice/documentserver:9.4.0',
    ]);

    expect(verdict.controls).toEqual({
      'dsh-team-platform:abc123def456': 'load',
      'dsh-team-user:abc123def456': 'load',
      'onlyoffice/documentserver:9.4.0': 'present-before',
    });
    expect(verdict.failures).toEqual([]);
  });

  it('still requires a load of each package image present before the install', () => {
    const verdict = judgeImageEvents(
      LOADS.slice(2),
      IMAGES,
      IMAGES.map(({ tag }) => tag),
    );

    expect(verdict.controls).toEqual({
      'dsh-team-platform:abc123def456': 'none',
      'dsh-team-user:abc123def456': 'none',
      'onlyoffice/documentserver:9.4.0': 'load',
    });
    expect(verdict.failures).toEqual([
      'no load event for dsh-team-platform:abc123def456',
      'no load event for dsh-team-user:abc123def456',
    ]);
  });

  it('fails a pull of the image present before the install', () => {
    const pull = event('pull', 'onlyoffice/documentserver:9.4.0');

    expect(
      judgeImageEvents([...LOADS.slice(0, 2), pull], IMAGES, ['onlyoffice/documentserver:9.4.0'])
        .failures,
    ).toEqual(['1 pull event(s) for the package images']);
  });

  it.each([
    [
      'the pinned Document Server tag',
      event('pull', 'docker.io/onlyoffice/documentserver:9.4.0', 'onlyoffice/documentserver:9.4.0'),
    ],
    ['another tag of a package repository', event('pull', 'dsh-team-user:latest')],
    [
      'a package image by digest',
      event('pull', 'onlyoffice/documentserver@sha256:' + 'e'.repeat(64)),
    ],
  ])('fails on a pull of %s', (_case, pull) => {
    expect(judgeImageEvents([...LOADS, pull], IMAGES).failures).toEqual([
      '1 pull event(s) for the package images',
    ]);
  });

  it('fails the positive control when an image has no load event', () => {
    expect(judgeImageEvents(LOADS.slice(0, 2), IMAGES).failures).toEqual([
      'no load event for onlyoffice/documentserver:9.4.0',
    ]);
  });

  it('fails every control when the filter matches nothing, so zero pulls cannot pass alone', () => {
    expect(judgeImageEvents(FOREIGN, IMAGES).failures).toEqual(
      IMAGES.map(({ tag }) => `no load event for ${tag}`),
    );
  });

  it('refuses a line that is not JSON', () => {
    expect(() => judgeImageEvents(['not json'], IMAGES)).toThrow(
      'image event is not JSON: not json',
    );
  });
});

describe('the image ID rule', () => {
  it.each([
    ['the manifest digest', digest('1'), true],
    ['the config digest', digest('4'), true],
    ['another image', digest('7'), false],
  ])('accepts only the recorded digests: %s', (_case, id, expected) => {
    expect(imageIdMatches(id, PLATFORM)).toBe(expected);
  });
});

describe('fonts', () => {
  const ROOT = '/usr/share/fonts/truetype/custom';
  const files = {
    'SimHei.ttf': 'one',
    'Source Han/Regular.otf': 'two',
    '仿宋_GB2312.ttf': 'three',
  };
  const listing = Object.entries(files)
    .map(([name, body]) => `${sha(body)}  ${ROOT}/${name}\0`)
    .join('');
  const manifest = [
    `${sha('env')}  .env.example`,
    ...Object.entries(files).map(([name, body]) => `${sha(body)}  assets/fonts/${name}`),
    `${sha('compose')}  deploy/compose.yml`,
    '',
  ].join('\n');

  it('lists the container directory with NUL-separated sha256sum records', () => {
    expect(fontListingArgs('dsh-team-documentserver')).toEqual([
      'exec',
      'dsh-team-documentserver',
      'find',
      ROOT,
      '-type',
      'f',
      '-exec',
      'sha256sum',
      '-z',
      '--',
      '{}',
      '+',
    ]);
  });

  it('matches the container files and the package manifest both ways', () => {
    const container = parseFontListing(listing);

    expect([...container.keys()]).toEqual(Object.keys(files).sort());
    expect(fontDifferences(container, packageFonts(manifest))).toEqual([]);
  });

  it('names a font missing from the container, one the package lacks and one that differs', () => {
    const container = parseFontListing(
      `${sha('one')}  ${ROOT}/SimHei.ttf\0${sha('changed')}  ${ROOT}/仿宋_GB2312.ttf\0${sha('x')}  ${ROOT}/extra.ttf\0`,
    );

    expect(fontDifferences(container, packageFonts(manifest))).toEqual([
      'missing in the container: Source Han/Regular.otf',
      'digest differs: 仿宋_GB2312.ttf',
      'not in the package: extra.ttf',
    ]);
  });

  it('fails when the package lists no font', () => {
    expect(fontDifferences(new Map(), packageFonts(`${sha('env')}  .env.example\n`))).toEqual([
      'the package lists no font',
    ]);
  });

  it.each([
    [
      'an unterminated record',
      `${sha('one')}  ${ROOT}/a.ttf`,
      'font listing is not NUL-terminated',
    ],
    ['a record of another shape', 'garbled\0', 'font listing record 1 is malformed'],
    [
      'a file outside the font directory',
      `${sha('one')}  /etc/passwd\0`,
      'font listing record 1 is outside',
    ],
  ])('refuses %s', (_case, text, message) => {
    expect(() => parseFontListing(text)).toThrow(message);
  });

  it('requires one read-only bind of the deployment fonts at the font directory', () => {
    const mount = (patch: Record<string, unknown>) =>
      JSON.stringify([
        { Type: 'volume', Name: 'anon', Destination: '/var/lib/onlyoffice', RW: true },
        { Type: 'bind', Source: '/srv/d/assets/fonts', Destination: ROOT, RW: false, ...patch },
      ]);

    expect(fontMountProblems(mount({}), '/srv/d/assets/fonts')).toEqual([]);
    expect(fontMountProblems(mount({ RW: true }), '/srv/d/assets/fonts')).toEqual([
      'font mount is writable',
    ]);
    expect(fontMountProblems(mount({ Source: '/elsewhere' }), '/srv/d/assets/fonts')).toEqual([
      'font mount source is /elsewhere, not /srv/d/assets/fonts',
    ]);
    expect(fontMountProblems(mount({ Type: 'volume' }), '/srv/d/assets/fonts')).toEqual([
      'font mount is a volume, not a bind',
    ]);
    expect(fontMountProblems('[]', '/srv/d/assets/fonts')).toEqual([
      `expected one mount at ${ROOT}, found 0`,
    ]);
  });
});

describe('instance facts', () => {
  it('keeps the resolv.conf ExtServers line verbatim, or null', () => {
    const resolv =
      'nameserver 127.0.0.11\nsearch .\n# ExtServers: [host(127.0.0.53)]\noptions ndots:0\n';

    expect(extServersLine(resolv)).toBe('# ExtServers: [host(127.0.0.53)]');
    expect(extServersLine('nameserver 127.0.0.11\n')).toBeNull();
  });

  it('reads the first timestamp of a line holding the text, never the line', () => {
    const logs =
      '2026-12-23T10:00:00.000000000Z booting\n2026-12-23T10:00:01.234567890Z dsh web: http://x/?token=y\n';

    expect(announcedAt(logs, 'dsh web: http')).toBe(Date.parse('2026-12-23T10:00:01.234Z'));
    expect(announcedAt(logs, 'never printed')).toBeUndefined();
  });

  it('reads a docker event time in milliseconds', () => {
    expect(eventTimeMs('{"time":1766484000,"timeNano":1766484000123456789}')).toBe(
      1_766_484_000_123,
    );
  });

  it.each([
    ['one process with telemetry off', '[{"pid":7,"telemetryDisabled":true}]', true],
    ['one process with telemetry on', '[{"pid":7,"telemetryDisabled":false}]', false],
  ])('returns only the telemetry flag of %s', (_case, json, expected) => {
    expect(telemetryFlag(json)).toBe(expected);
  });

  it.each([
    ['no process', '[]'],
    ['two processes', '[{"pid":7},{"pid":8}]'],
  ])('refuses %s', (_case, json) => {
    expect(() => telemetryFlag(json)).toThrow('expected one DSH process');
  });

  it('reads the IPv4 IPAM gateway of a network', () => {
    expect(
      ipamGateway(
        '[{"Subnet":"fd00::/64","Gateway":"fd00::1"},{"Subnet":"172.18.0.0/16","Gateway":"172.18.0.1"}]',
      ),
    ).toBe('172.18.0.1');
    expect(() => ipamGateway('[{"Subnet":"172.18.0.0/16"}]')).toThrow(
      'network has no IPv4 IPAM gateway',
    );
  });
});

// A Node child stands in for `docker events`: it prints lines, then stays until stopped.
const STREAM = (lines: string[], stay: boolean) =>
  spawn(
    process.execPath,
    [
      '-e',
      `process.stdout.write(${JSON.stringify(lines.join('\n') + '\n')}); ${stay ? 'setInterval(() => {}, 1000);' : "process.stderr.write('denied\\n');"}`,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
// Two cold Node starts and a SIGTERM round trip, far inside the case's 5s default.
const FIRST_MS = 3_000;

describe('an event stream', () => {
  it('resolves its first line and returns every line once stopped', async () => {
    const stream = openEventStream(STREAM(['{"a":1}', '{"b":2}'], true));

    expect(await stream.first(FIRST_MS)).toBe('{"a":1}');
    expect(await stream.stop()).toEqual(['{"a":1}', '{"b":2}']);
    expect(await stream.stop()).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('rejects the first line of a stream that ended without one, naming its stderr', async () => {
    const stream = openEventStream(STREAM([], false));

    await expect(stream.first(FIRST_MS)).rejects.toThrow(
      'event stream ended before its first event: denied',
    );
    expect(await stream.stop()).toEqual([]);
  });

  it('rejects the first line after its bound', async () => {
    const stream = openEventStream(STREAM([''], true));

    await expect(stream.first(100)).rejects.toThrow('no event within 100 ms');
    await stream.stop();
  });
});

describe('the allowed destination set', () => {
  it('keeps only the ExtServers entries Docker forwards from the container namespace', () => {
    expect(extServerAddresses(null)).toEqual([]);
    expect(extServerAddresses('# ExtServers: [host(127.0.0.53)]')).toEqual([]);
    expect(extServerAddresses('# ExtServers: [10.0.0.2 host(127.0.0.53) fd00::53]')).toEqual([
      '10.0.0.2',
      'fd00::53',
    ]);
    expect(() => extServerAddresses('# ExtServers: [dns.example]')).toThrow(
      'unrecognised ExtServers entry dns.example',
    );
  });

  it('allows each upstream on port 53 over UDP and TCP', () => {
    expect(upstreamEntries(['10.0.0.2', 'fd00::53'])).toEqual([
      '10.0.0.2:53/udp',
      '10.0.0.2:53/tcp',
      '[fd00::53]:53/udp',
      '[fd00::53]:53/tcp',
    ]);
  });

  // Lane o830b's replies (two round-robin addresses) as tcpdump -vv prints them, parsed.
  const reply = (
    id: string,
    question: string | null,
    answers: DnsReply['answers'],
    rcode: string | null = null,
  ): DnsReply => ({
    id,
    rcode,
    question: question === null ? null : { type: 'A', name: question },
    answers,
    truncated: false,
  });
  const a = (name: string | null, data: string) => ({ name, type: 'A', data });
  const REPLIES = [
    reply('61304', 'www.dmxapi.cn.', [a('www.dmxapi.cn.', '110.42.10.198')]),
    reply('26429', 'www.dmxapi.cn.', [a('www.dmxapi.cn.', '114.66.55.133')]),
    reply('7', 'WWW.DMXAPI.CN.', [
      { name: 'www.dmxapi.cn.', type: 'CNAME', data: 'edge.cdn.example.' },
      a('edge.cdn.example.', '203.0.113.9'),
      a('other.example.', '198.51.100.9'),
    ]),
    reply('90', 'other.example.', [a('other.example.', '198.51.100.1')]),
    reply('91', null, [a(null, '198.51.100.2')]),
    reply('8', 'npm-mirror.offline.invalid.', [], 'NXDomain'),
  ];

  it('takes the A answers of the replies to the model host, along its CNAME chain', () => {
    expect(answeredAddresses(REPLIES, 'www.dmxapi.cn')).toEqual([
      '110.42.10.198',
      '114.66.55.133',
      '203.0.113.9',
    ]);
    expect(answeredAddresses(REPLIES.slice(3), 'www.dmxapi.cn')).toEqual([]);
  });

  it('pairs each reply question with its answers for the log', () => {
    expect(replyPairs(REPLIES)).toEqual([
      'A? www.dmxapi.cn. -> A 110.42.10.198',
      'A? www.dmxapi.cn. -> A 114.66.55.133',
      'A? WWW.DMXAPI.CN. -> CNAME edge.cdn.example., A 203.0.113.9, A 198.51.100.9',
      'A? other.example. -> A 198.51.100.1',
      '(no question) -> A 198.51.100.2',
      'A? npm-mirror.offline.invalid. -> NXDomain',
    ]);
  });

  it('finds replies, NXDomain included, whose question is the placeholder host', () => {
    expect(placeholderReplies(REPLIES, 'npm-mirror.offline.invalid')).toEqual([
      'A? npm-mirror.offline.invalid. -> NXDomain',
    ]);
    expect(placeholderReplies(REPLIES.slice(0, 5), 'npm-mirror.offline.invalid')).toEqual([]);
  });

  it('reads the distinct addresses getent ahostsv4 printed', () => {
    const stdout =
      '203.0.113.9     STREAM www.dmxapi.cn\n203.0.113.9     DGRAM  \n203.0.113.11    RAW    \n';

    expect(getentAddresses(stdout)).toEqual(['203.0.113.9', '203.0.113.11']);
    expect(getentAddresses('')).toEqual([]);
  });

  it('reads the named containers addresses on a network, and fails on a missing one', () => {
    const json = JSON.stringify({
      a: { Name: 'dsh-team-platform', IPv4Address: '172.30.0.3/24', IPv6Address: '' },
      b: { Name: 'dsh-team-documentserver-net', IPv4Address: '172.30.0.4/24' },
      c: { Name: 'dsh-team-u-x', IPv4Address: '172.30.0.2/24' },
    });

    expect(networkAddresses(json, ['dsh-team-platform', 'dsh-team-documentserver-net'])).toEqual([
      '172.30.0.3',
      '172.30.0.4',
    ]);
    expect(() => networkAddresses(json, ['dsh-team-absent'])).toThrow(
      'dsh-team-absent has no IPv4 address on the network',
    );
  });

  it('reads the IPv4 prefix of each network a container is attached to', () => {
    const json = JSON.stringify({
      offline_default: { IPAddress: '172.18.0.2', IPPrefixLen: 16 },
      'dsh-team-net-x': { IPAddress: '172.30.0.3', IPPrefixLen: 24 },
      v6only: { IPAddress: '', IPPrefixLen: 0 },
    });

    expect(attachedSubnets(json)).toEqual(['172.18.0.2/16', '172.30.0.3/24']);
  });

  it.each([
    ['10.1.2.3', false],
    ['172.16.0.1', false],
    ['172.31.255.255', false],
    ['192.168.1.1', false],
    ['127.0.0.1', false],
    ['169.254.1.1', false],
    ['224.0.0.251', false],
    ['fd00::1', false],
    ['fe80::1', false],
    ['ff02::2', false],
    ['172.32.0.1', true],
    ['192.0.2.1', true],
    ['203.0.113.9', true],
    ['2001:db8::9', true],
  ])('classifies %s as external: %s', (address, external) => {
    expect(isExternal(address)).toBe(external);
  });
});

describe('the destination audit', () => {
  const INSTANCE = {
    hosts: ['172.30.0.3', '172.30.0.4'],
    upstreams: ['9.9.9.9:53/udp'],
    model: ['203.0.113.9:443/tcp', '203.0.113.10:443/tcp'],
    requireModel: true,
  };

  it('accepts the platform, the Document Server, a DNS upstream and the model', () => {
    const destinations = [
      '172.30.0.4:80/tcp',
      '172.30.0.3:3080/tcp',
      '9.9.9.9:53/udp',
      '203.0.113.9:443/tcp',
    ];

    expect(auditDestinations(destinations, INSTANCE)).toEqual({
      outside: [],
      model: ['203.0.113.9:443/tcp'],
      external: [],
      failures: [],
    });
  });

  it('judges a private destination outside the set', () => {
    const audit = auditDestinations(['203.0.113.9:443/tcp', '172.30.0.9:22/tcp'], INSTANCE);

    expect(audit.failures).toEqual(['1 destination(s) outside the allowed set: 172.30.0.9:22/tcp']);
  });

  it('judges a second external address besides the model', () => {
    const audit = auditDestinations(['203.0.113.9:443/tcp', '198.51.100.7:443/tcp'], INSTANCE);

    expect(audit.failures).toEqual([
      '1 destination(s) outside the allowed set: 198.51.100.7:443/tcp',
      "external destination(s) other than the model host's addresses and the DNS upstreams: 198.51.100.7:443/tcp",
    ]);
  });

  it('fails when the model address never appears', () => {
    expect(auditDestinations(['172.30.0.4:80/tcp'], INSTANCE).failures).toEqual([
      "no destination to any of the model host's addresses (203.0.113.9:443/tcp, 203.0.113.10:443/tcp)",
    ]);
    expect(auditDestinations(['172.30.0.4:80/tcp'], { ...INSTANCE, model: [] }).failures).toEqual([
      "no destination to any of the model host's addresses (none resolved)",
    ]);
  });

  it('allows on-link IPv6 neighbour discovery, MLD and IGMP, never a global address', () => {
    // As the recorder renders a neighbour and a router solicitation, an MLDv2 report (behind its
    // hop-by-hop header) and an IGMP report.
    const onLink = [
      'ff02::1:ff00:2/icmp6',
      'ff02::2/icmp6',
      'ff02::16/hbh',
      'fe80::1/icmp6',
      '224.0.0.22/igmp',
    ];

    expect(auditDestinations(['203.0.113.9:443/tcp', ...onLink], INSTANCE).failures).toEqual([]);
    expect(
      auditDestinations(['203.0.113.9:443/tcp', ...onLink, '[2001:db8::1]:443/tcp'], INSTANCE)
        .failures,
    ).toEqual([
      '1 destination(s) outside the allowed set: [2001:db8::1]:443/tcp',
      "external destination(s) other than the model host's addresses and the DNS upstreams: [2001:db8::1]:443/tcp",
    ]);
    expect(
      auditDestinations(['[ff05::2]:547/udp', '239.1.1.1:5000/udp'], {
        ...INSTANCE,
        requireModel: false,
      }).outside,
    ).toEqual(['[ff05::2]:547/udp', '239.1.1.1:5000/udp']);
  });

  it('keeps every TCP or UDP entry to the on-link ranges outside the set, mDNS included', () => {
    const onLinkPorts = [
      '[fe80::1]:22/tcp',
      '[fe80::1]:3128/tcp',
      '[ff02::fb]:5353/udp',
      '224.0.0.251:5353/udp',
    ];

    expect(auditDestinations(['203.0.113.9:443/tcp', ...onLinkPorts], INSTANCE).outside).toEqual(
      onLinkPorts,
    );
  });

  it('allows the unreachable model address without requiring it', () => {
    const unreachable = { ...INSTANCE, model: ['192.0.2.1:80/tcp'], requireModel: false };

    expect(auditDestinations(['172.30.0.4:80/tcp', '192.0.2.1:80/tcp'], unreachable)).toEqual({
      outside: [],
      model: ['192.0.2.1:80/tcp'],
      external: [],
      failures: [],
    });
    expect(auditDestinations(['172.30.0.4:80/tcp'], unreachable).failures).toEqual([]);
  });

  it('allows the platform any private address on its networks and no external one', () => {
    const platform = {
      subnets: ['172.18.0.2/16', '172.30.0.3/24'],
      upstreams: [],
      model: [],
      requireModel: false,
    };
    const allowed = ['172.30.0.2:3080/tcp', '172.18.0.5:2375/tcp', '172.30.0.1/icmp'];

    expect(auditDestinations(allowed, platform).failures).toEqual([]);
    expect(
      auditDestinations([...allowed, '10.1.0.1:80/tcp', '[fd00::1]:80/tcp'], platform).failures,
    ).toEqual(['2 destination(s) outside the allowed set: 10.1.0.1:80/tcp, [fd00::1]:80/tcp']);
    expect(auditDestinations(['203.0.113.9:443/tcp'], platform).failures).toEqual([
      '1 destination(s) outside the allowed set: 203.0.113.9:443/tcp',
      "external destination(s) other than the model host's addresses and the DNS upstreams: 203.0.113.9:443/tcp",
    ]);
  });

  it('finds DNS questions for the placeholder host, a subdomain or a searched name', () => {
    const queries = [
      'www.dmxapi.cn.',
      'npm-mirror.offline.invalid.',
      'NPM-MIRROR.offline.invalid.corp.example.',
      'cdn.npm-mirror.offline.invalid.',
      'offline.invalid.',
    ];

    expect(placeholderQueries(queries, 'npm-mirror.offline.invalid')).toEqual(queries.slice(1, 4));
    expect(placeholderQueries(['www.dmxapi.cn.'], 'npm-mirror.offline.invalid')).toEqual([]);
  });
});

describe('a model turn outcome', () => {
  const events = (reason: Record<string, unknown> | null) => [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'user/message', data: { source: { rpcId: 'request-1' } } },
    ...(reason === null ? [] : [{ seq: 5, type: 'turn/end', data: { turn: 1, reason } }]),
  ];
  const failed = (code: string) => events({ kind: 'error', error: { code, message: 'x' } });

  it('correlates the terminal turn of the request with its reason and error code', () => {
    expect(turnOutcome(failed('TIMEOUT'), 'request-1')).toEqual({
      terminalSeq: 5,
      kind: 'error',
      errorCode: 'TIMEOUT',
    });
    expect(turnOutcome(events({ kind: 'completed' }), 'request-1')).toEqual({
      terminalSeq: 5,
      kind: 'completed',
      errorCode: null,
    });
    expect(turnOutcome(events(null), 'request-1')).toEqual({
      terminalSeq: null,
      kind: null,
      errorCode: null,
    });
    expect(turnOutcome(failed('TIMEOUT'), 'request-2').terminalSeq).toBeNull();
  });

  it.each([
    ['a transport error', failed('TRANSPORT'), []],
    ['a timeout', failed('TIMEOUT'), []],
    [
      'another error class',
      failed('AUTH'),
      ['the turn ended with AUTH, not a transport-class code'],
    ],
    ['a completed turn', events({ kind: 'completed' }), ['the turn ended completed, not in error']],
    ['no end', events(null), ['the turn did not end']],
  ])('judges %s against the unreachable model', (_case, history, problems) => {
    expect(unreachableProblems(turnOutcome(history, 'request-1'))).toEqual(problems);
  });
});
