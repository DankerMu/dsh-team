import { randomUUID } from 'node:crypto';
import { chmod, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { arch, platform } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { trackVerificationDockerClient } from '../../scripts/verification-submissions.mjs';
import {
  createDockerClient,
  DockerHttpError,
  instanceAddressLayout,
} from '../src/orchestrator/index.ts';
import type { Orchestrator } from '../src/orchestrator/index.ts';
import type { DatabaseHandle } from '../src/db/index.ts';
import type { PlatformConfig } from '../src/config.ts';
import { START_MODEL } from './container-start-fixture.ts';
import { runUserImage } from './user-image-fixture.ts';
import type { UserImageLifecycle } from './user-image-fixture.ts';
import { containerDocument, record } from './docker-cleanup.ts';
import { runOneShotAsync } from './one-shot-container.ts';

// Existing acceptance fixtures import the canonical inspect boundary through this module.
export { record };

export function inspect(lifecycle: UserImageLifecycle, name: string): Record<string, unknown> {
  return containerDocument(lifecycle.command(['container', 'inspect', name], 15_000));
}

export async function inspectAsync(
  lifecycle: UserImageLifecycle,
  name: string,
): Promise<Record<string, unknown>> {
  return containerDocument(await lifecycle.commandAsync(['container', 'inspect', name], 15_000));
}

/** DSH 0.2.1 announces the address it bound: the instance's own bridge address in both modes. */
export function bridgeAddress(container: Record<string, unknown>, userId: string): string {
  const networks = record(record(container.NetworkSettings).Networks);
  const address = record(networks[`dsh-team-net-${userId}`]).IPAddress;
  if (typeof address !== 'string' || address === '')
    throw new Error('Missing instance bridge address');
  return address;
}

/**
 * One-off offline probe over the user's existing home/work pair; never triggers copy-up. It runs
 * as the image's uid1001 unless `user` names another (`--user`).
 */
export async function volumeProbe(
  lifecycle: UserImageLifecycle,
  userId: string,
  script: string,
  phase: string,
  user?: string,
): Promise<string> {
  const name = `dsh-team-test-${lifecycle.runId}-${randomUUID()}`;
  lifecycle.registerContainer(name);
  const result = await runOneShotAsync(
    lifecycle.commandAsync,
    [
      '--name',
      name,
      '--label',
      `dsh-team.test-run=${lifecycle.runId}`,
      '--network',
      'none',
      '--mount',
      `type=volume,source=dsh-team-home-${userId},target=/data/home,volume-nocopy`,
      '--mount',
      `type=volume,source=dsh-team-work-${userId},target=/data/work,volume-nocopy`,
      ...(user === undefined ? [] : ['--user', user]),
      lifecycle.imageId,
      'python3',
      '-c',
      script,
      phase,
    ],
    30_000,
  );
  if (result.status !== 0 || result.error !== undefined)
    throw new Error('Owned volume probe failed');
  return result.stdout;
}

/** The released DSH RPC endpoint inside the instance, reached at its own bridge address. */
export interface InstanceRpcTarget {
  readonly host: string;
  readonly authority: string;
  readonly origin: string;
  readonly cookie: string;
}

/** A uid1001 Node script that performs one bounded RPC and prints only its result value. */
export function instanceRpcScript(
  target: InstanceRpcTarget,
  method: string,
  args: unknown,
  rpcId: string,
): string {
  const body = JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } });
  return `import {request} from 'node:http'; const {promise,resolve,reject}=Promise.withResolvers(); const req=request({host:${JSON.stringify(target.host)},port:3080,path:${JSON.stringify(`/api/${method}`)},method:'POST',headers:{Host:${JSON.stringify(target.authority)},Origin:${JSON.stringify(target.origin)},Cookie:${JSON.stringify(target.cookie)},'content-type':'application/json'},signal:AbortSignal.timeout(10000),maxHeaderSize:8192},res=>{let text='';res.on('data',chunk=>{text+=chunk;if(text.length>1048576)req.destroy(new Error('limit'));});res.on('error',reject);res.on('end',()=>res.statusCode===200&&res.complete?resolve(text):reject(new Error('http')));});req.on('error',reject);req.end(${JSON.stringify(body)}); const parsed=JSON.parse(await promise);if(parsed.type!=='server-response'||parsed.rpcId!==${JSON.stringify(rpcId)}||parsed.result?.ok!==true)throw new Error('rpc');process.stdout.write(JSON.stringify(parsed.result.value));`;
}

export async function corruptOwnedOverlay(
  lifecycle: UserImageLifecycle,
  userId: string,
  containerId: string,
  contents = '- id: webserver\n  config: [\n',
): Promise<void> {
  const container = await inspectAsync(lifecycle, containerId);
  expect(container.Id).toBe(containerId);
  expect(container.Name).toBe(`/dsh-team-u-${userId}`);
  expect(container.Image).toBe(lifecycle.imageId);
  expect(record(container.Config).Labels).toMatchObject({ 'dsh-team.user': userId });
  expect(record(container.State).Running).toBe(false);
  const overlay = join(lifecycle.overlayDirectory, `${userId}.patch.yml`);
  expect(container.Mounts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        Type: 'bind',
        Source: overlay,
        Destination: '/managed/patch.yml',
        RW: false,
      }),
    ]),
  );
  const before = await stat(overlay);
  expect(before.isFile()).toBe(true);
  expect(before.mode & 0o777).toBe(0o444);
  // In-place overwrite preserves the inode Docker bound during real container creation.
  await chmod(overlay, 0o644);
  try {
    await writeFile(overlay, contents, 'utf8');
  } finally {
    await chmod(overlay, 0o444);
  }
  const after = await stat(overlay);
  expect(after.ino).toBe(before.ino);
  expect(after.dev).toBe(before.dev);
  expect(after.mode & 0o777).toBe(0o444);
}

export function assertFailedStartupLogs(row: Record<string, unknown>, actualOutput: string): void {
  expect(row.status).toBe('error');
  expect(row.dsh_cookie === null).toBe(true);
  if (typeof row.last_error !== 'string') throw new Error('Missing startup failure diagnostic');
  const actualLines = actualOutput.split(/\r?\n/).map((line) =>
    Array.from(line)
      .filter((character) => {
        const code = character.charCodeAt(0);
        return (code >= 32 && code !== 127) || [9, 10, 13].includes(code);
      })
      .join(''),
  );
  const retained = row.last_error.split('\n').slice(1);
  expect(retained.some((line) => line.length > 0 && actualLines.includes(line))).toBe(true);
  expect(retained.every((line) => !line.startsWith('Startup logs unavailable:'))).toBe(true);
}

export function inspectNetwork(lifecycle: UserImageLifecycle, id: string): Record<string, unknown> {
  const result = lifecycle.command(['network', 'inspect', id], 15_000);
  if (result.status !== 0 || result.error !== undefined)
    throw new Error('Independent network inspect failed');
  const rows: unknown = JSON.parse(result.stdout);
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error('Network inspect unavailable');
  return record(rows[0]);
}

/** The single IPAM subnet of the instance's owned bridge. */
export function bridgeSubnet(lifecycle: UserImageLifecycle, userId: string): string {
  const configs = record(inspectNetwork(lifecycle, `dsh-team-net-${userId}`).IPAM).Config;
  const subnet = Array.isArray(configs) && configs.length === 1 ? record(configs[0]).Subnet : null;
  if (typeof subnet !== 'string') throw new Error('Missing instance bridge subnet');
  return subnet;
}

/** Also the Document Server stand-in; `network` may share another owned stand-in's namespace. */
export function createStandInPlatform(
  lifecycle: UserImageLifecycle,
  name: string,
  network = 'bridge',
) {
  lifecycle.registerResource('container', name, { 'dsh-team.test-run': lifecycle.runId });
  const result = lifecycle.command(
    [
      'run',
      '--detach',
      '--name',
      name,
      '--network',
      network,
      '--label',
      `dsh-team.test-run=${lifecycle.runId}`,
      lifecycle.imageId,
      'sleep',
      'infinity',
    ],
    30_000,
  );
  if (result.status !== 0 || result.error !== undefined) throw new Error('Stand-in startup failed');
  const container = inspect(lifecycle, name);
  expect(container.Image).toBe(lifecycle.imageId);
  return container;
}

export function platformHttpStatus(
  lifecycle: UserImageLifecycle,
  id: string,
  host: string,
  authority: string,
  cookie = '',
): number {
  const script = `
import urllib.request, urllib.error, sys
request = urllib.request.Request('http://' + sys.argv[1] + ':3080/', headers={'Host': sys.argv[2], 'Cookie': sys.argv[3]})
try:
    response = urllib.request.urlopen(request, timeout=5)
    print(response.status)
except urllib.error.HTTPError as error:
    print(error.code)
`;
  const result = lifecycle.command(
    ['exec', id, 'python3', '-c', script, host, authority, cookie],
    10_000,
  );
  if (result.status !== 0 || result.error !== undefined || !/^\d{3}$/.test(result.stdout.trim()))
    throw new Error('Stand-in HTTP connection failed');
  return Number(result.stdout.trim());
}

/** Normalize only incidental mount ordering; preserve every mount and other inspect attribute. */
export function normalizeInspectMounts(
  container: Record<string, unknown>,
): Record<string, unknown> {
  if (!Array.isArray(container.Mounts)) throw new Error('Container mount inventory unavailable');
  const mounts = container.Mounts.map((value: unknown) => {
    const mount = record(value);
    if (typeof mount.Destination !== 'string' || mount.Destination === '')
      throw new Error('Container mount destination unavailable');
    // The boundary check proves Destination; the indexed JSON record cannot express that field.
    return mount as Record<string, unknown> & { Destination: string };
  });
  mounts.sort((left, right) =>
    left.Destination < right.Destination ? -1 : left.Destination > right.Destination ? 1 : 0,
  );
  return { ...container, Mounts: mounts };
}

async function registerCreatedNetwork(lifecycle: UserImageLifecycle, body: unknown): Promise<void> {
  const network = record(body);
  const labels = record(network.Labels);
  const user = labels['dsh-team.user'];
  if (typeof user !== 'string' || network.Name !== `dsh-team-net-${user}`)
    throw new Error('Network registration ownership mismatch');
  await lifecycle.registerResourceAsync('network', network.Name, { 'dsh-team.user': user });
}

/** Shared actual-start transport: registers production helpers before their create request. */
export function startupClient(lifecycle: UserImageLifecycle) {
  const raw = trackVerificationDockerClient(
    createDockerClient('/var/run/docker.sock'),
    DockerHttpError,
  );
  const helperIds: string[] = [];
  const requests: { method: string; path: string }[] = [];
  const client: typeof raw = {
    logs: (path, signal) => raw.logs(path, signal),
    async json(method, path, body, signal, maxBytes) {
      requests.push({ method, path });
      if (method === 'POST' && path === '/networks/create')
        await registerCreatedNetwork(lifecycle, body);
      const helperCreate =
        method === 'POST' &&
        (path.startsWith('/containers/create?name=dsh-team-compose-') ||
          path.startsWith('/containers/create?name=dsh-team-restore-'));
      let helperName = '';
      let userId = '';
      if (helperCreate) {
        helperName = new URL(`http://docker${path}`).searchParams.get('name') ?? '';
        const labels = record(record(body).Labels);
        const invocation = labels['dsh-team.invocation'];
        const user = labels['dsh-team.user'];
        if (typeof invocation !== 'string' || typeof user !== 'string')
          throw new Error('Helper ownership missing');
        userId = user;
        await lifecycle.registerResourceAsync('container', helperName, {
          'dsh-team.user': userId,
          'dsh-team.role': String(labels['dsh-team.role']),
          'dsh-team.invocation': invocation,
        });
      }
      const deadline = AbortSignal.timeout(30_000);
      const result = await raw.json(
        method,
        path,
        body,
        signal === undefined ? deadline : AbortSignal.any([signal, deadline]),
        maxBytes,
      );
      if (helperCreate) {
        const helper = await inspectAsync(lifecycle, helperName);
        expect(helper.Image).toBe(lifecycle.imageId);
        const configuration = record(helper.Config);
        expect(configuration.User).toBe('1001');
        expect(configuration.Env).not.toEqual(
          expect.arrayContaining([expect.stringMatching(/^DMXAPI_KEY=/)]),
        );
        expect(configuration.Env).not.toEqual(
          expect.arrayContaining([
            expect.stringMatching(/^(DSH_TEAM_ONLYOFFICE_FILE_SECRET|DSH_TEAM_INSTANCE_TOKEN)=/),
          ]),
        );
        const host = record(helper.HostConfig);
        expect(host.NetworkMode).toBe('none');
        expect(host.Privileged).toBe(false);
        expect(
          host.PortBindings === null || Object.keys(record(host.PortBindings)).length === 0,
        ).toBe(true);
        expect(helper.Mounts).toEqual([
          expect.objectContaining({
            Type: 'volume',
            Name: `dsh-team-home-${userId}`,
            Destination: '/data/home',
            RW: true,
          }),
        ]);
        helperIds.push(String(helper.Id));
      }
      return result;
    },
  };
  return { raw, client, helperIds, requests };
}

/** Registration precedes every production mutation and keeps the existing exact cleanup authority. */
export function registerStartupUsers(
  lifecycle: UserImageLifecycle,
  database: DatabaseHandle,
  users: readonly string[],
  emailDomain: string,
): void {
  for (const user of users) {
    const ownership = { 'dsh-team.user': user };
    lifecycle.registerResource('container', `dsh-team-u-${user}`, ownership);
    lifecycle.registerResource('volume', `dsh-team-home-${user}`, ownership);
    lifecycle.registerResource('volume', `dsh-team-work-${user}`, ownership);
    database
      .prepare("INSERT INTO users VALUES (?, ?, 'unused', 'employee', 'active', 1)")
      .run(user, `${user}@${emailDomain}`);
  }
}

/** The common production start input; protocol and isolation assertions remain per test. */
export function dockerStartInput(
  lifecycle: UserImageLifecycle,
  userId: string,
  authority: string,
  documentServer: PlatformConfig['documentServer'] = null,
) {
  return {
    userId,
    config: {
      userImage: lifecycle.imageId,
      seccompProfilePath: lifecycle.seccomp,
      managedConfigDir: lifecycle.overlayDirectory,
      authority,
      publicUrl: `https://${authority}`,
      subnetPool: '172.30.0.0/16',
      port: 8080,
      documentServer,
    },
    modelSettings: START_MODEL,
    modelKey: 'docker-acceptance-only-not-a-model-credential',
  };
}

/** Only common production input/launch is shared; protocol and isolation assertions remain independent. */
export async function startDockerInstance(
  owner: Orchestrator,
  lifecycle: UserImageLifecycle,
  userId: string,
  authority: string,
  documentServer: PlatformConfig['documentServer'] = null,
) {
  const result = await owner.startUserContainer(
    dockerStartInput(lifecycle, userId, authority, documentServer),
  );
  if (result.outcome !== 'starting') throw new Error('Production instance did not start');
  await owner.waitForUserContainerReady({ userId, authority });
  return result;
}

/** Real Docker accepts the requested layout platform address on connect and echoes it. */
export function expectPlatformAtLayout(
  lifecycle: UserImageLifecycle,
  platformId: string,
  user: string,
  networkId: string,
): void {
  const bridge = inspectNetwork(lifecycle, networkId);
  const configs = record(bridge.IPAM).Config;
  if (!Array.isArray(configs) || configs.length !== 1)
    throw new Error('Unexpected instance network IPAM');
  const { platform: address } = instanceAddressLayout(String(record(configs[0]).Subnet));
  expect(record(record(bridge.Containers)[platformId]).IPv4Address).toBe(`${address}/28`);
  const attachment = record(
    record(record(inspect(lifecycle, platformId).NetworkSettings).Networks)[`dsh-team-net-${user}`],
  );
  expect(attachment.NetworkID).toBe(networkId);
  expect(attachment.IPAddress).toBe(address);
  expect(record(attachment.IPAMConfig).IPv4Address).toBe(address);
}

export async function runNetworkAcceptance(
  scenario: (lifecycle: UserImageLifecycle) => Promise<string>,
  evidenceName: string,
  assertSummary: (summary: string) => void,
): Promise<void> {
  if (platform() !== 'linux' || arch() !== 'x64')
    throw new Error('Docker verification requires the trusted giap-vps Linux amd64 environment');
  const result = await runUserImage('container-start', assertSummary, undefined, scenario);
  process.stdout.write(
    `Docker ${evidenceName} verified: run=${result.runId} image=${result.image} readback=${result.stdout} cleanup=complete\n`,
  );
}

export async function cookieHttpStatus(
  port: number,
  authority: string,
  cookie: string,
): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  const outgoing = request(
    {
      hostname: '127.0.0.1',
      port,
      path: '/',
      headers: { Host: authority, Cookie: cookie },
      signal: AbortSignal.timeout(5000),
    },
    (response) => {
      resolve(response.statusCode ?? 0);
      response.destroy();
    },
  );
  outgoing.on('error', () => {
    reject(new Error('Independent authenticated HTTP failed'));
  });
  try {
    outgoing.end();
    return await promise;
  } finally {
    outgoing.destroy();
  }
}
