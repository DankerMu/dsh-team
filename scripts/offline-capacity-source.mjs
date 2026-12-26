// Canonical byte assembly for the packer and the independent trusted-host comparison.
import { spawnSync } from 'node:child_process';
import { LaneRefusal } from './vps-lane-record.mjs';

export const CAPACITY = 'scripts/capacity.mjs';
export const INTERFACE = 'scripts/capacity-interface.mjs';

// moduleRequests includes only static imports. Reject import-call syntax even when the
// argument is computed or comments intervene. Only the literal import.meta and static
// imports are needed here. Deliberately conservative even in non-executable text.
function hasDynamicImport(source) {
  const trivia = /\s+|\/\/[^\n\r\u2028\u2029]*|\/\*[\s\S]*?\*\//uy;
  for (const token of source.matchAll(/\bimport\b/g)) {
    let next = token.index + token[0].length;
    trivia.lastIndex = next;
    while (trivia.test(source)) next = trivia.lastIndex;
    if (source[next] === '(') return true;
  }
  return false;
}

// Node exposes the ES module parser behind a process flag. Parse only, never evaluate an
// archived script during packaging. Keep diagnostics independent of script contents.
function validateCapacity(sources) {
  if (sources.some(hasDynamicImport)) throw new LaneRefusal('dynamic capacity import');
  const parser = `
    import { readFileSync } from 'node:fs';
    import { isBuiltin } from 'node:module';
    import { SourceTextModule } from 'node:vm';
    for (const source of JSON.parse(readFileSync(0, 'utf8'))) {
      const { moduleRequests } = new SourceTextModule(source);
      if (moduleRequests.some(({specifier}) => !isBuiltin(specifier))) process.exitCode = 1;
    }
  `;
  const result = spawnSync(
    process.execPath,
    ['--experimental-vm-modules', '--input-type=module', '-e', parser],
    {
      input: JSON.stringify(sources),
      env: {},
      stdio: ['pipe', 'ignore', 'ignore'],
    },
  );
  if (result.status !== 0) throw new LaneRefusal('invalid capacity module');
}

// One static named import, matched by the interface's final export. No resolution of paths
// from source text. The two modules share no private names and need only Node built-ins.
/**
 * @param {Buffer} entryBytes
 * @param {Buffer|undefined} helperBytes
 * @returns {Buffer}
 */
export function capacitySource(entryBytes, helperBytes) {
  const decode = (bytes) =>
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const entry = decode(entryBytes);
  if (helperBytes === undefined) {
    validateCapacity([entry]);
    return entryBytes;
  }
  const helper = decode(helperBytes);
  const seam = /^import (\{[\w,\s]+\}) from '\.\/capacity-interface\.mjs';\n/m.exec(entry);
  const end = 'export ' + seam?.[1] + ';\n';
  if (!seam || !helper.endsWith(end)) throw new LaneRefusal('invalid capacity interface');
  const combined = entry.replace(seam[0], () => helper.slice(0, -end.length));
  validateCapacity([helper, combined]);
  return Buffer.from(combined);
}
