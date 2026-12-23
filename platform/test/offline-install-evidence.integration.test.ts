import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PackageImage } from './offline-deployment-fixture.ts';
import {
  announcedAt,
  containerStartArgs,
  eventTimeMs,
  extServersLine,
  fontDifferences,
  fontListingArgs,
  fontMountProblems,
  imageEventArgs,
  imageIdMatches,
  ipamGateway,
  judgeImageEvents,
  openEventStream,
  packageFonts,
  parseFontListing,
  telemetryFlag,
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
      failures: [],
    });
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
