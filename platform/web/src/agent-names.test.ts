import { expect, it } from 'vitest';
import { AGENT_NAMES } from './agent-names.ts';

it('names all ten office Agents, the presentation Agent as 演示文稿', () => {
  expect(Object.keys(AGENT_NAMES)).toHaveLength(10);
  expect(AGENT_NAMES['office-slides']).toBe('演示文稿');
  expect(AGENT_NAMES['office-general']).toBe('综合办公');
});

it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty'])(
  'does not own the prototype key %s',
  (key) => {
    expect(Object.hasOwn(AGENT_NAMES, key)).toBe(false);
  },
);
