// Shared by the cleanup reader and the remote VPS fence. Staged without a checkout.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';

const LIMIT = 1_048_576;

/** Bound the actual read even if the journal grows after the size check. @param {string} path */
function journalText(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error('Invalid cleanup journal file');
    if (info.size > LIMIT) throw new Error('Cleanup journal exceeds bound');
    const bytes = Buffer.allocUnsafe(LIMIT + 1);
    let size = 0;
    while (size <= LIMIT) {
      const n = readSync(fd, bytes, size, bytes.length - size, null);
      if (n === 0) return bytes.toString('utf8', 0, size);
      size += n;
    }
    throw new Error('Cleanup journal exceeds bound');
  } finally {
    closeSync(fd);
  }
}

const PROJECT = 'com.docker.compose.project';
const OFFLINE_CONTAINERS = [
  'dsh-team-platform',
  'dsh-team-documentserver',
  'dsh-team-documentserver-net',
];

/** Only offline-deployment-fixture's fixed containers and the same project's default network. */
function offlineProject(kind, name, project) {
  if (!/^dsh-team-offline-[0-9a-f]{8}$/.test(project)) return false;
  return kind === 'container'
    ? OFFLINE_CONTAINERS.includes(name)
    : kind === 'network' && name === project + '_default';
}

/** @param {unknown} value */
function cleanupOwnership(value, kind, name, offline) {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Missing cleanup ownership');
  if (
    offline &&
    Object.keys(value).length === 1 &&
    PROJECT in value &&
    typeof value[PROJECT] === 'string' &&
    offlineProject(kind, name, value[PROJECT])
  )
    return { [PROJECT]: value[PROJECT] };
  /** @type {Record<string, string>} */
  const labels = {};
  for (const [key, label] of Object.entries(value)) {
    if (
      !/^dsh-team\.[a-z-]+$/.test(key) ||
      typeof label !== 'string' ||
      !/^[a-zA-Z0-9-]{1,80}$/.test(label)
    )
      throw new Error('Invalid cleanup ownership');
    labels[key] = label;
  }
  if (Object.keys(labels).length === 0) throw new Error('Empty cleanup ownership');
  return labels;
}

/** @param {unknown} value */
function cleanupTarget(value, offline) {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Invalid cleanup target');
  if (!('kind' in value) || !('name' in value) || !('ownership' in value))
    throw new Error('Incomplete cleanup target');
  const { kind, name, ownership } = value;
  if (kind !== 'container' && kind !== 'network' && kind !== 'volume' && kind !== 'image')
    throw new Error('Invalid cleanup resource kind');
  if (typeof name !== 'string' || !/^dsh-team-[a-zA-Z0-9_.:-]+$/.test(name))
    throw new Error('Invalid cleanup resource name');
  return /** @type {const} */ ({
    kind,
    name,
    ownership: cleanupOwnership(ownership, kind, name, offline),
  });
}

/** @param {string} line */
function parseEntry(line, offline) {
  /** @type {unknown} */
  const entry = JSON.parse(line);
  if (typeof entry !== 'object' || entry === null || !('runId' in entry) || !('target' in entry))
    throw new Error('Invalid cleanup journal entry');
  if (typeof entry.runId !== 'string' || !/^[a-f0-9-]{36}$/.test(entry.runId))
    throw new Error('Invalid cleanup invocation');
  return { runId: entry.runId, target: cleanupTarget(entry.target, offline) };
}

/**
 * Cleanup fails at the first invalid entry. Only read-only observation reports a
 * malformed journal and continues inspecting the valid rows.
 * @param {string} path
 * @param {{offline: boolean, onMalformed: () => void}} [observation]
 */
export function readResourceJournal(path, observation) {
  const entries = [];
  for (const line of journalText(path).split('\n')) {
    if (!line) continue;
    try {
      entries.push(parseEntry(line, observation?.offline === true));
    } catch (error) {
      if (!observation) throw error;
      observation.onMalformed();
    }
  }
  return entries;
}
