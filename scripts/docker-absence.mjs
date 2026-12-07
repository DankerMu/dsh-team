// Docker's exact absence answer, re-exported by platform/test/docker-command.ts. The VPS lane
// uploads this file as a fence helper, so it imports nothing.

const KINDS = new Set(['container', 'image', 'volume', 'network']);

/**
 * Docker resolves an untagged image name to `<name>:latest` and names its absence that way.
 * @param {string} name
 * @returns {string}
 */
export function canonicalImageReference(name) {
  return name.includes(':') ? name : `${name}:latest`;
}

/**
 * Only exact-target daemon absence is safe to preserve through Web diagnostic redaction. Any
 * other kind is never absent.
 * @param {{ readonly status: number | null, readonly stdout: string, readonly stderr: string, readonly error?: Error }} result
 * @param {'container' | 'image' | 'volume' | 'network'} kind
 * @param {string} name
 * @returns {boolean}
 */
export function isAbsentResource(result, kind, name) {
  if (!KINDS.has(kind) || result.error !== undefined || result.status !== 1) return false;
  const stdout = result.stdout.replace(/\r?\n$/, '');
  if (stdout !== '' && stdout !== '[]') return false;
  const diagnostic = result.stderr.replace(/\r?\n$/, '');
  const absent = [kind, 'object'].some((missingKind) =>
    ['Error response from daemon:', 'Error:'].some(
      (prefix) => diagnostic === `${prefix} No such ${missingKind}: ${name}`,
    ),
  );
  return (
    absent ||
    (kind === 'volume' &&
      diagnostic === `Error response from daemon: get ${name}: no such volume`) ||
    (kind === 'network' && diagnostic === `Error response from daemon: network ${name} not found`)
  );
}
