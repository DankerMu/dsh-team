import { isDeepStrictEqual } from 'node:util';
import { DS_PATHS } from './deploy-backup-fixture.ts';
import { DOCUMENT_SERVER } from './document-server-net-fixture.ts';
import { cleanupTargets, record, type CleanupTarget } from './docker-cleanup.ts';
import {
  isAbsentResource,
  type DockerCommand,
  type DockerCommandResult,
} from './docker-command.ts';

const PROJECT = 'com.docker.compose.project';
const SERVICE = 'com.docker.compose.service';
const MARKER = 'com.docker.volume.anonymous';
const FULL = /^[0-9a-f]{64}$/;
// Never request the environment: it contains the Document Server JWT.
const PROJECTION =
  '[{{json .Id}},{{json .Name}},{{json (index .Config.Labels "com.docker.compose.project")}},{{json (index .Config.Labels "com.docker.compose.service")}},{{json .Mounts}}]';
const TIMEOUT = 30_000;

export class OfflineVolumeFailure extends Error {}

function requireFact(valid: boolean, reason: string): asserts valid {
  if (!valid) throw new OfflineVolumeFailure(reason);
}

function answer(result: DockerCommandResult) {
  requireFact(
    result.status === 0 && !result.error && !result.signal && !result.stderr,
    'volume observation failed',
  );
  return result.stdout.trim();
}

function decode(result: DockerCommandResult): unknown {
  const text = answer(result);
  try {
    return JSON.parse(text);
  } catch {
    throw new OfflineVolumeFailure('unreadable volume observation');
  }
}

function observation(value: unknown) {
  try {
    return record(value);
  } catch {
    throw new OfflineVolumeFailure('invalid volume metadata');
  }
}

function server(command: DockerCommand, project: string, reference: string) {
  const result = command(['container', 'inspect', '--format', PROJECTION, reference], TIMEOUT);
  if (isAbsentResource(result, 'container', reference)) return undefined;
  const row = decode(result);
  requireFact(Array.isArray(row), 'unreadable server identity');
  const fields: unknown[] = row;
  const [id, name, owner, service, mounts] = fields;
  requireFact(
    typeof id === 'string' &&
      FULL.test(id) &&
      name === '/' + DOCUMENT_SERVER &&
      owner === project &&
      service === 'documentserver' &&
      Array.isArray(mounts),
    'unowned Document Server',
  );
  const attached = mounts.map(observation).filter((mount) => mount.Type === 'volume');
  requireFact(attached.length === DS_PATHS.length, 'unexpected server volume count');
  const bindings = DS_PATHS.map((destination) => {
    const mount = attached.find((m) => m.Destination === destination);
    const volume = mount?.Name;
    requireFact(
      typeof volume === 'string' &&
        FULL.test(volume) &&
        mount?.Driver === 'local' &&
        mount.RW === true &&
        typeof mount.Source === 'string' &&
        mount.Source !== '',
      'unexpected server mount',
    );
    return { name: volume, source: mount.Source, destination };
  });
  requireFact(
    new Set(bindings.map((b) => b.name)).size === DS_PATHS.length,
    'duplicate server volume',
  );
  return { id, bindings };
}

function identity(command: DockerCommand, name: string) {
  const result = command(['volume', 'inspect', '--format', '{{json .}}', name], TIMEOUT);
  if (isAbsentResource(result, 'volume', name)) return undefined;
  const volume = observation(decode(result));
  const labels = observation(volume.Labels);
  const marker = labels[MARKER];
  requireFact(
    volume.Name === name &&
      volume.Driver === 'local' &&
      volume.Scope === 'local' &&
      typeof volume.CreatedAt === 'string' &&
      Number.isFinite(Date.parse(volume.CreatedAt)) &&
      typeof volume.Mountpoint === 'string' &&
      Object.keys(labels).length === 1 &&
      typeof marker === 'string' &&
      (volume.Options === null || isDeepStrictEqual(volume.Options, {})),
    'not an anonymous local volume',
  );
  return { created: volume.CreatedAt, source: volume.Mountpoint, marker };
}
type Identity = NonNullable<ReturnType<typeof identity>> & { destination: string };

/**
 * Compose sometimes reuses an anonymous volume in a replacement and Docker then treats it
 * as named at rm --volumes. Retain the actual mount proof across replacements. The inventory
 * is a veto and a final check, never a list of removal targets.
 */
export class OfflineVolumes {
  private readonly initial: string[];
  private readonly observed = new Map<string, Identity>();
  private readonly owners = new Set<string>();
  private readonly command: DockerCommand;
  private readonly project: string;

  constructor(command: DockerCommand, project: string) {
    this.command = command;
    this.project = project;
    this.initial = this.inventory();
  }

  private inventory() {
    return answer(this.command(['volume', 'ls', '-q'], TIMEOUT))
      .split('\n')
      .filter(Boolean)
      .sort();
  }

  private checkInventory() {
    requireFact(isDeepStrictEqual(this.initial, this.inventory()), 'volume inventory changed');
  }

  prepareReinstall() {
    // The lock and original inventory still apply. Old mount proofs cannot authorize any
    // deletion in the new deployment, even if it reused a name.
    this.checkInventory();
    this.observed.clear();
    this.owners.clear();
  }

  observe(optional = false) {
    const owner = server(this.command, this.project, DOCUMENT_SERVER);
    if (optional && !owner) return undefined;
    if (!owner) throw new OfflineVolumeFailure('missing Document Server');
    const claims = owner.bindings.map(({ name, source, destination }) => {
      requireFact(!this.initial.includes(name), 'pre-existing Document Server volume');
      const found = identity(this.command, name);
      if (found?.source !== source) throw new OfflineVolumeFailure('missing server volume');
      const claim = { ...found, destination };
      const known = this.observed.get(name);
      requireFact(!known || isDeepStrictEqual(known, claim), 'server volume identity changed');
      return { name, claim };
    });
    requireFact(
      isDeepStrictEqual(server(this.command, this.project, owner.id), owner),
      'server replaced during observation',
    );
    this.owners.add(owner.id);
    for (const { name, claim } of claims) this.observed.set(name, claim);
    return owner.id;
  }

  private removeResidue(name: string, claimed: Identity) {
    const inspect = () => this.command(['volume', 'inspect', name], TIMEOUT);
    const observed = inspect();
    if (isAbsentResource(observed, 'volume', name)) return;
    answer(observed);
    const users = this.command(
      ['ps', '--all', '--quiet', '--no-trunc', '--filter', 'volume=' + name],
      TIMEOUT,
    );
    requireFact(answer(users) === '', 'server volume still in use');
    const found = identity(this.command, name);
    requireFact(
      !!found && isDeepStrictEqual({ ...found, destination: claimed.destination }, claimed),
      'server volume identity changed',
    );
    const removed = this.command(['volume', 'rm', name], TIMEOUT);
    requireFact(
      removed.status === 0 && !removed.error && !removed.signal,
      'server volume removal failed',
    );
    requireFact(isAbsentResource(inspect(), 'volume', name), 'server volume still present');
  }

  cleanup(targets: readonly CleanupTarget[], runId: string, failures: unknown[]) {
    const other = targets.filter((t) => t.kind !== 'container' || t.name !== DOCUMENT_SERVER);
    let verified = other;
    let authorized = false;
    try {
      const target = targets.find((t) => t.kind === 'container' && t.name === DOCUMENT_SERVER);
      requireFact(target?.ownership?.[PROJECT] === this.project, 'unregistered Document Server');
      const id = this.observe(true);
      authorized = true;
      if (id) {
        // Preserve cleanup order. Only this immutable ID can be removed with --volumes.
        verified = targets.map((t) =>
          t === target
            ? {
                ...t,
                name: id,
                ownership: { [PROJECT]: this.project, [SERVICE]: 'documentserver' },
              }
            : t,
        );
      }
    } catch (error) {
      failures.push(error);
    }
    cleanupTargets(this.command, verified, runId, failures);
    try {
      for (const id of [DOCUMENT_SERVER, ...this.owners]) {
        const result = this.command(['container', 'inspect', '--format', '{{.Id}}', id], TIMEOUT);
        requireFact(isAbsentResource(result, 'container', id), 'server retirement unconfirmed');
      }
      requireFact(authorized, 'unconfirmed server ownership');
      for (const [name, claim] of this.observed) {
        try {
          this.removeResidue(name, claim);
        } catch (error) {
          failures.push(error);
        }
      }
    } catch (error) {
      failures.push(error);
    }
    try {
      this.checkInventory();
    } catch (error) {
      failures.push(error);
    }
  }
}
