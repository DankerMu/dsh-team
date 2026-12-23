import { statSync } from 'node:fs';
import { isIPv4, isIPv6 } from 'node:net';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { loadConfig } from './config.ts';
import type { PlatformConfig } from './config.ts';
import { openDatabase } from './db/index.ts';
import type { DatabaseHandle } from './db/index.ts';
import {
  complete,
  createDockerClient,
  readTaskState,
  recordedDocumentServer,
} from './orchestrator/index.ts';
import type { DockerClient } from './orchestrator/index.ts';

/** One shared bound on every DSH request and holder read; with the 2s health check, about 12s. */
const BUSY_DEADLINE_MS = 10_000;
const HEALTH_MS = 2_000;
const MAX_TABLE_BYTES = 1024 * 1024;
const NOT_RUNNING = '无法确认：平台没有运行';
const UNCONFIRMED = '无法确认';
// The spec's quoted reasons; 32.1 and 33.1 copy them verbatim into `interrupted`.
const TURN = '回合运行中';
const EDITOR = '编辑器打开';
const UNKNOWN = '状态未知';

const EXEC = {
  AttachStdin: false,
  AttachStdout: true,
  AttachStderr: true,
  Tty: false,
  User: '65534:65534',
  Cmd: ['cat', '/proc/net/tcp'],
};
const EXEC_ID = /^[a-f0-9]{64}$/;
const HEADER = /^\s*sl\s+local_address\s+rem_address\s+st\s/;
const CONNECTION =
  /^\s*\d+:\s+([0-9A-F]{8}):([0-9A-F]{4})\s+([0-9A-F]{8}):([0-9A-F]{4})\s+([0-9A-F]{2})\s/;
const ESTABLISHED = '01';
const EDITOR_PORT = 0x0050;
// Every instance bridge is an aligned /28 of its own (orchestrator README).
const SUBNET_MASK = 0xfffffff0;

const QUERY = `SELECT instances.status, instances.user_id, instances.container_id, instances.image_id,
  instances.image_tag, instances.last_started_at, instances.last_activity_at, instances.last_error,
  instances.upstream_host, instances.upstream_port, instances.dsh_cookie,
  instances.document_server_mode, instances.document_server_container_id, users.email
  FROM instances JOIN users ON users.id = instances.user_id
  WHERE instances.status IN ('running', 'starting') ORDER BY users.email`;

export interface BusyDependencies {
  readonly send: typeof fetch;
  readonly docker: DockerClient;
  readonly readTask: typeof readTaskState;
  readonly deadlineMs: number;
}

type Row = Parameters<typeof complete>[0] & {
  readonly email: string;
  readonly document_server_mode: string | null;
  readonly document_server_container_id: string | null;
};
interface Connection {
  readonly local: number;
  readonly peer: number;
  readonly state: string;
}
type Axis = 'busy' | 'idle' | 'unknown';
type Read = (holder: string) => Promise<readonly Connection[]>;

/** The platform's database, only when it already exists as a regular file: nothing is created. */
export function openExisting(filename: string): DatabaseHandle {
  if (statSync(filename, { throwIfNoEntry: false })?.isFile() !== true)
    throw new Error('Platform database is not an existing file');
  return openDatabase(filename);
}

/** The address this machine reaches the service at: a wildcard listen maps to loopback. */
export function healthHost(host: string): string {
  if (host === '0.0.0.0') return '127.0.0.1';
  if (host === '::') return '[::1]';
  return isIPv6(host) ? `[${host}]` : host;
}

/** `/healthz` answers 200 and exactly `{"status":"ok"}` within 2 seconds. */
async function platformRunning(config: PlatformConfig, send: typeof fetch): Promise<boolean> {
  try {
    const url = `http://${healthHost(config.host)}:${String(config.port)}/healthz`;
    const response = await send(url, { signal: AbortSignal.timeout(HEALTH_MS) });
    const text = await response.text();
    return response.status === 200 && isDeepStrictEqual(JSON.parse(text), { status: 'ok' });
  } catch {
    // Refused, timed out or not JSON: nothing answered as the platform.
    return false;
  }
}

/** Every row of a whole `/proc/net/tcp`; one unreadable line fails the read. */
function connections(text: string): Connection[] {
  const [header = '', ...lines] = text.split('\n');
  if (!HEADER.test(header)) throw new Error('Unreadable connection table');
  return lines
    .filter((line) => line !== '')
    .map((line) => {
      const [, , local = '', peer = '', , state = ''] = CONNECTION.exec(line) ?? [];
      if (state === '') throw new Error('Unreadable connection table');
      // The kernel prints the network-order address as a host-order word; both targets are
      // little-endian, so `0100007F` is 127.0.0.1. Ports are printed in plain hex.
      return { local: parseInt(local, 16), peer: Buffer.from(peer, 'hex').readUInt32LE(0), state };
    });
}

/** The holder's connection table, read as nobody by `cat` inside its network namespace. */
async function readHolder(docker: DockerClient, holder: string, signal: AbortSignal) {
  const created = await docker.json('POST', `/containers/${holder}/exec`, EXEC, signal);
  const id = typeof created === 'object' && created !== null && 'Id' in created && created.Id;
  if (typeof id !== 'string' || !EXEC_ID.test(id)) throw new Error('Invalid Docker exec');
  const chunks: Buffer[] = [];
  let bytes = 0;
  const start = { Detach: false, Tty: false };
  for await (const { stream, data } of docker.logs(`/exec/${id}/start`, signal, start)) {
    bytes += data.length;
    if (stream === 'stderr' || bytes > MAX_TABLE_BYTES) throw new Error('Invalid holder output');
    chunks.push(data);
  }
  return connections(Buffer.concat(chunks).toString());
}

function ipv4(address: string): number {
  return address.split('.').reduce((value, part) => value * 256 + Number(part), 0);
}

/** From the row's own record only: the editor mode and holder it started with. */
async function editor(row: Row, read: Read): Promise<Axis> {
  if (row.document_server_mode === 'unconfigured') return 'idle';
  if (row.document_server_mode !== 'bundled') return 'unknown';
  const holder = recordedDocumentServer(row);
  if (holder === null) return 'idle';
  if (row.upstream_host === null || !isIPv4(row.upstream_host)) return 'unknown';
  // Counted against this row's own /28: one holder serves every instance network.
  const subnet = ipv4(row.upstream_host) & SUBNET_MASK;
  const open = (await read(holder)).some(
    ({ local, peer, state }) =>
      state === ESTABLISHED && local === EDITOR_PORT && (peer & SUBNET_MASK) === subnet,
  );
  return open ? 'busy' : 'idle';
}

async function turn(
  row: Row,
  config: PlatformConfig,
  readTask: BusyDependencies['readTask'],
  signal: AbortSignal,
): Promise<Axis> {
  if (!complete(row) || (row.container_id ?? '') === '' || (row.image_id ?? '') === '')
    return 'unknown';
  const { authority, publicUrl } = config;
  const { upstream_host: host, upstream_port: port, dsh_cookie: cookie } = row;
  return readTask({ host, port, cookie, authority, publicUrl, signal });
}

const settled = (work: () => Promise<Axis>) => work().catch((): Axis => 'unknown');

/** A row's reasons in their fixed order; both axes are read even when one is already unknown. */
async function reasons(row: Row, axes: (row: Row) => [Promise<Axis>, Promise<Axis>]) {
  if (row.status === 'starting') return [UNKNOWN];
  const [task, office] = await Promise.all(axes(row));
  return [
    ...(task === 'busy' ? [TURN] : []),
    ...(office === 'busy' ? [EDITOR] : []),
    ...(task === 'unknown' || office === 'unknown' ? [UNKNOWN] : []),
  ];
}

/**
 * `busy`: exit 0 only when the platform answers its health check, its database is readable and
 * every running or starting instance is affirmatively without a turn and without an editor.
 * Otherwise exit 1 with `<user id>\t<email>\t<reason>` lines, or with nothing on stdout and a fixed
 * stderr line when nothing can be confirmed.
 */
export async function runBusy(
  env: NodeJS.ProcessEnv,
  output: Writable,
  errorOutput: Writable,
  open: (filename: string) => DatabaseHandle = openExisting,
  deps: Partial<BusyDependencies> = {},
): Promise<number> {
  let database: DatabaseHandle | undefined;
  let message = '';
  try {
    const config = loadConfig(env);
    if (!(await platformRunning(config, deps.send ?? fetch))) {
      message = NOT_RUNNING;
      return 1;
    }
    database = open(join(config.dataDir, 'platform.db'));
    const rows = database.prepare<[], Row>(QUERY).all();
    const docker = deps.docker ?? createDockerClient(config.dockerSocketPath);
    const readTask = deps.readTask ?? readTaskState;
    const signal = AbortSignal.timeout(deps.deadlineMs ?? BUSY_DEADLINE_MS);
    // One read per recorded holder; each row counts its own matches in it.
    const tables = new Map<string, Promise<readonly Connection[]>>();
    const read: Read = (holder) => {
      const table = tables.get(holder) ?? readHolder(docker, holder, signal);
      tables.set(holder, table);
      return table;
    };
    const axes = (row: Row): [Promise<Axis>, Promise<Axis>] => [
      settled(() => turn(row, config, readTask, signal)),
      settled(() => editor(row, read)),
    ];
    const listed = await Promise.all(
      rows.map(async (row) =>
        (await reasons(row, axes)).map((reason) => `${row.user_id}\t${row.email}\t${reason}\n`),
      ),
    );
    const text = listed.flat().join('');
    if (text !== '') output.write(text);
    return text === '' ? 0 : 1;
  } catch {
    // Configuration, storage and query errors can quote paths or values; only the fixed text.
    message = UNCONFIRMED;
    return 1;
  } finally {
    database?.close();
    if (message !== '') errorOutput.write(`${message}\n`);
  }
}
