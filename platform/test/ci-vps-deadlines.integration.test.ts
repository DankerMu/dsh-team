import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import config from '../../vitest.config.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = (path: string) => readFileSync(`${root}${path}`, 'utf8');

/** The one literal `pattern` captures; the source must match it exactly once. */
function literal(text: string, pattern: RegExp): number {
  const matches = [...text.matchAll(pattern)];
  expect(matches.length, pattern.source).toBe(1);
  return Number(matches[0]?.[1]?.replaceAll('_', ''));
}

function modelTestTimeout(): unknown {
  const model = (config.test?.projects ?? []).filter(
    (project) => typeof project === 'object' && 'test' in project && project.test.name === 'model',
  );
  expect(model).toHaveLength(1);
  const [project] = model;
  return typeof project === 'object' && 'test' in project ? project.test.testTimeout : undefined;
}

function modelJobMinutes(): unknown {
  const workflow = parse(source('.github/workflows/model.yml')) as {
    jobs?: { model?: Record<string, unknown> };
  };
  return workflow.jobs?.model?.['timeout-minutes'];
}

// All in seconds. A: the owner's admission window; T1–T9 as the model-channel deadline chain.
function deadlines() {
  const worker = source('platform/test/ci-vps-worker.ts');
  const owner = source('scripts/ci-vps-owner.mjs');
  return {
    A: literal(owner, /expiresAt: Math\.floor\(Date\.now\(\) \/ 1000\) \+ (\d+),$/gm),
    T1: Number(modelTestTimeout()) / 1000,
    T2: literal(worker, /admitted\.startedAt \+ ([\d_]+)\)$/gm) / 1000,
    T3: literal(owner, /dsh-team-ci-\$\{invocation\}-run`\).* --property=RuntimeMaxSec=(\d+) /gm),
    T4: literal(worker, /^async function awaitFinal\(timeout = ([\d_]+)\) \{$/gm) / 1000,
    T5: Number(modelJobMinutes()) * 60,
    T6: literal(worker, /awaitFinal\(mode === 'await' \? ([\d_]+) : /gm) / 1000,
    T7: literal(owner, /new Date\(Date\.now\(\) \+ ([\d_]+)\)\.toISOString\(\)/gm) / 1000,
    T8: literal(owner, /^ {2}const timeoutMs = ([\d_]+);$/gm) / 1000,
    T9: literal(owner, /dsh-team-ci-\$\{invocation\}-watch`\).* --property=RuntimeMaxSec=(\d+) /gm),
  };
}

it('pins the admission window and the nine model-channel deadlines', () => {
  const values = deadlines();

  expect(values).toEqual({
    A: 600,
    T1: 1900,
    T2: 2200,
    T3: 2900,
    T4: 2400,
    T5: 2700,
    T6: 3000,
    T7: 3000,
    T8: 3050,
    T9: 3300,
  });
});

type Deadlines = ReturnType<typeof deadlines>;

it.each([
  ['T1 < T2', (d: Deadlines) => d.T1 < d.T2],
  ['A + T2 + 100 <= T3', (d: Deadlines) => d.A + d.T2 + 100 <= d.T3],
  ['T3 < T6', (d: Deadlines) => d.T3 < d.T6],
  ['T2 < T4', (d: Deadlines) => d.T2 < d.T4],
  ['T4 < T5', (d: Deadlines) => d.T4 < d.T5],
  ['A + T2 + 200 <= T6', (d: Deadlines) => d.A + d.T2 + 200 <= d.T6],
  ['T6 = T7', (d: Deadlines) => d.T6 === d.T7],
  ['T7 < T8', (d: Deadlines) => d.T7 < d.T8],
  ['T8 < T9', (d: Deadlines) => d.T8 < d.T9],
])('keeps the deadline chain inequality %s', (_name, holds) => {
  const values = deadlines();

  expect(holds(values)).toBe(true);
});
