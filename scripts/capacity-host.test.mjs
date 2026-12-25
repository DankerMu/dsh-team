import { existsSync, mkdtempSync, readFileSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { sampleHost } from './capacity.mjs';

const directories = [];
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-host-'));
  directories.push(directory);
  return directory;
}
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it.each([
  { container: false, base: '/proc' },
  { container: true, base: '/host/proc' },
])(
  'uses $base aggregate CPU, available memory in KiB and the record filesystem',
  ({ container, base }) => {
    const directory = fixture();
    writeFileSync(join(directory, 'stat'), 'cpu  10 10 100 200 50 10 10 10 30 40\ncpu0 0 0\n');
    writeFileSync(join(directory, 'meminfo'), 'MemTotal:       4096 kB\nMemAvailable: 1024 kB\n');
    const { bsize, blocks } = statfsSync(directory);
    const reads = [];
    const options = {
      platform: 'linux',
      container,
      read(path, encoding) {
        reads.push(path);
        return readFileSync(join(directory, path.split('/').at(-1)), encoding);
      },
    };
    const snapshot = sampleHost(directory, options);
    expect(reads).toEqual([base + '/stat', base + '/meminfo']);
    expect(snapshot).toMatchObject({
      total: 400,
      idle: 250,
      memoryUsedBytes: 3145728,
      memoryBytes: 4194304,
      diskBytes: bsize * blocks,
    });
    expect(snapshot.diskUsedBytes).toBeGreaterThan(0);
    expect(snapshot.diskUsedBytes).toBeLessThanOrEqual(snapshot.diskBytes);
    rmSync(join(directory, 'meminfo'));
    expect(() => sampleHost(directory, options)).toThrow();
    expect(reads.slice(2)).toEqual([base + '/stat', base + '/meminfo']);
  },
);

it('aggregates Darwin CPU times across all cores and reports total minus free memory in bytes', () => {
  const directory = fixture();
  const host = {
    cpus: () => [
      { times: { user: 20, nice: 1, sys: 30, idle: 49, irq: 0 } },
      { times: { user: 50, nice: 0, sys: 5, idle: 42, irq: 3 } },
    ],
    totalmem: () => 4096,
    freemem: () => 1024,
  };
  const { bsize, blocks } = statfsSync(directory);
  const snapshot = sampleHost(directory, {
    platform: 'darwin',
    host,
    read() {
      throw Error('unexpected proc access');
    },
  });
  expect(snapshot).toMatchObject({
    total: 200,
    idle: 91,
    memoryBytes: 4096,
    memoryUsedBytes: 3072,
    diskBytes: bsize * blocks,
  });
  expect(() =>
    sampleHost(directory, { platform: 'darwin', host: { ...host, cpus: () => [] } }),
  ).toThrow();
});

it('reads the native host without substituting container counters for a missing proc mount', () => {
  const directory = fixture();
  if (process.platform === 'linux' && existsSync('/.dockerenv') && !existsSync('/host/proc/stat')) {
    expect(() => sampleHost(directory)).toThrow();
    return;
  }
  const snapshot = sampleHost(directory);
  if (process.platform === 'darwin') expect(snapshot.memoryBytes).toBe(totalmem());
  expect(snapshot.total).toBeGreaterThan(snapshot.idle);
  expect(snapshot.memoryUsedBytes).toBeGreaterThan(0);
  expect(snapshot.memoryUsedBytes).toBeLessThanOrEqual(snapshot.memoryBytes);
  expect(snapshot.diskUsedBytes).toBeGreaterThan(0);
});
