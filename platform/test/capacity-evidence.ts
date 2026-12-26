// The offline proof accepts only public observations. Never print or include the raw PTY,
// model configuration, employee identities, signed ledger or Docker output in a diagnostic.
import { createHmac } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { record } from './docker-cleanup.ts';
import { isAbsentResource, type DockerCommand } from './docker-command.ts';
import { imageIdMatches } from './offline-install-evidence.ts';
import { role, type OfflineDeployment } from './offline-deployment-fixture.ts';
import {
  capacityCount,
  capacityResult,
  CapacityFailure,
  requireProof,
  type CapacityCase,
} from './capacity-receipt.ts';
import type { PtyResult } from './cli-process-fixture.ts';

export function platformIdentity(
  value: unknown,
  deployment: Pick<OfflineDeployment, 'project' | 'base' | 'images'>,
) {
  requireProof(Array.isArray(value), 'platform-inspect');
  const parts: unknown[] = value;
  const [id, name, image, project, service, running, ports] = parts;
  const { port, hostname } = new URL(deployment.base);
  requireProof(
    typeof id === 'string' &&
      /^[a-f0-9]{64}$/.test(id) &&
      name === '/dsh-team-platform' &&
      typeof image === 'string' &&
      imageIdMatches(image, role(deployment.images, 'platform')) &&
      project === deployment.project &&
      service === 'platform' &&
      running === true,
    'platform-owner',
  );
  // An unbound EXPOSE from the image (8080) is reported as null on a random deployment port.
  const published = Object.fromEntries(
    Object.entries(record(ports)).filter(([, bindings]) => bindings !== null),
  );
  requireProof(
    hostname === '127.0.0.1' &&
      port &&
      isDeepStrictEqual(published, { [port + '/tcp']: [{ HostIp: '127.0.0.1', HostPort: port }] }),
    'platform-binding',
  );
  return { id, image };
}

export function assertEmptyDeployment(
  email: string,
  accounts: unknown,
  instances: unknown,
  original: unknown,
  current: unknown,
) {
  const { items, total } = record(accounts);
  requireProof(total === 1 && Array.isArray(items) && items.length === 1, 'employee-remains');
  const admin = record(items[0]);
  requireProof(
    admin.email === email &&
      admin.role === 'admin' &&
      admin.status === 'active' &&
      typeof admin.id === 'string' &&
      /^[a-z0-9]{12}$/.test(admin.id),
    'administrator-identity',
  );
  const rows = record(instances).items;
  requireProof(Array.isArray(rows) && rows.length === 1, 'instance-remains');
  const row = record(rows[0]);
  requireProof(
    row.email === email && row.userId === admin.id && row.status === 'not-created',
    'administrator-instance',
  );
  requireProof(isDeepStrictEqual(original, current), 'runtime-drift');
  return admin.id;
}

function privateBytes(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    requireProof(
      stat.isFile() &&
        stat.nlink === 1 &&
        stat.uid === process.getuid?.() &&
        (stat.mode & 0o777) === 0o600 &&
        stat.size <= 16_384,
      'unsafe-record',
    );
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function signedLedger(file: string, mode: CapacityCase, platform: string, original: number) {
  const key = privateBytes(join(dirname(file), '.capacity-owner'));
  const saved = record(JSON.parse(privateBytes(file).toString('utf8')));
  const data = record(saved.data);
  requireProof(
    key.length === 32 &&
      saved.signature === createHmac('sha256', key).update(JSON.stringify(data)).digest('hex'),
    'record-signature',
  );
  requireProof(
    data.deployment === platform &&
      data.original === original &&
      typeof data.restored === 'boolean' &&
      data.admission === (mode === 'shared' ? 'shared' : undefined) &&
      data.requested === (mode === 'shared' ? 2 : original),
    'record-context',
  );
  const { users } = data;
  requireProof(Array.isArray(users) && users.length <= capacityCount(mode), 'record-count');
  // Bind even an incomplete cohort to the same operator and exact ordered identities
  // across the recovery command. Only removed / restored may change.
  const members = users.map((user: unknown) => {
    const { id, email } = record(user);
    return { id, email };
  });
  const witness = createHmac('sha256', key).update(JSON.stringify(members)).digest('hex');
  return { users, restored: data.restored, witness };
}

export function recoveryWitness(
  file: string,
  mode: CapacityCase,
  platform: string,
  original: number,
) {
  return signedLedger(file, mode, platform, original).witness;
}

export function readCapacityRecord(
  file: string,
  mode: CapacityCase,
  platform: string,
  original: number,
  witness?: string,
) {
  const ledger = signedLedger(file, mode, platform, original);
  requireProof(
    ledger.restored &&
      (witness === undefined
        ? ledger.users.length === capacityCount(mode)
        : ledger.witness === witness),
    'record-incomplete',
  );
  return recordedIds(ledger.users);
}
function recordedIds(users: readonly unknown[]) {
  const emails = new Set<string>();
  const ids = new Set<string>();
  for (const item of users) {
    const { removed, id, email } = record(item);
    requireProof(
      removed === true &&
        typeof id === 'string' &&
        /^[a-z0-9]{12}$/.test(id) &&
        !ids.has(id) &&
        typeof email === 'string' &&
        /^capacity-[0-9a-f]{40}@example\.invalid$/.test(email) &&
        !emails.has(email),
      'record-identity',
    );
    ids.add(id);
    emails.add(email);
  }
  return [...ids];
}

export function verifyAbsences(command: DockerCommand, ids: readonly string[]) {
  for (const id of ids) {
    for (const [kind, name] of [
      ['container', 'dsh-team-u-' + id],
      ['volume', 'dsh-team-home-' + id],
      ['volume', 'dsh-team-work-' + id],
      ['network', 'dsh-team-net-' + id],
    ] as const) {
      const result = command([kind, 'inspect', name], 5000);
      requireProof(
        !result.signal && isAbsentResource(result, kind, name),
        'resource-remains-' + kind,
      );
    }
  }
}

export function capacityReport(terminal: PtyResult) {
  requireProof(
    terminal.harnessError === null &&
      terminal.echoBefore &&
      terminal.echoAfter &&
      terminal.canonicalBefore &&
      terminal.canonicalAfter &&
      terminal.modeRestored &&
      isDeepStrictEqual(terminal.echoDuring, [false, false]) &&
      !terminal.leakedInput,
    'terminal-integrity',
  );
  const lines = /^Administrator email: \nAdministrator password: \n([^\n]+)\n$/.exec(
    terminal.output,
  );
  requireProof(lines?.[1], 'terminal-output');
  try {
    return record(JSON.parse(lines[1]));
  } catch {
    throw new CapacityFailure('terminal-json');
  }
}

// Only these fixed public categories help diagnose a paid run without rerunning the model.
const SAFE_FAILURES = new Set([
  'login-rejected',
  'registration-failed',
  'identity-mismatch',
  'invalid-response',
  'platform-request-failed',
  'docker-failed',
  'container-missing',
  'container-mismatch',
  'exec-failed',
  'delete-failed',
  'start-failed',
  'wrong-bytes',
  'rpc-failed',
  'turn-failed',
  'incomplete-level',
  'collaboration-transport',
  'license-rejected',
  'open-failed',
  'editor-absent',
  'incomplete-crash',
  'exit-unconfirmed',
  'restart-failed',
  'cleanup-incomplete',
  'invalid-wait-asset',
  'invalid-wait-page',
  'invalid-wait-message',
  'unexpected-full',
  'service-unconfirmed',
  'deployment-not-isolated',
  'keepalive-failed',
  'operation-failed',
  'interrupted',
  'full',
]);

export function capacityEvidence(
  mode: CapacityCase,
  terminal: PtyResult,
  runtime: Record<string, unknown>,
) {
  const report = capacityReport(terminal);
  const { complete, reason } = report;
  requireProof(
    terminal.exitCode === 0 && complete === true && reason === undefined,
    typeof reason === 'string' && SAFE_FAILURES.has(reason)
      ? 'command-failed: ' + reason
      : 'command-failed',
  );
  return capacityResult(mode, report, runtime);
}
