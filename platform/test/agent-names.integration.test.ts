import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { AGENT_NAMES } from '../web/src/agent-names.ts';

it('names exactly the Agents of the shipped office-agents manifest with their manifest names', async () => {
  // The shipped image manifest is the independent source of truth; browser code cannot read it.
  const file = new URL('../../plugins/office-agents/agents.json', import.meta.url);
  const manifest: unknown = JSON.parse(await readFile(file, 'utf8'));
  if (
    typeof manifest !== 'object' ||
    manifest === null ||
    !('agents' in manifest) ||
    !Array.isArray(manifest.agents)
  )
    throw new Error('Missing manifest agents');

  const names: Record<string, unknown> = {};
  // Array.isArray narrows to any[]; each manifest element is untrusted until checked below.
  for (const agent of manifest.agents as unknown[]) {
    if (
      typeof agent !== 'object' ||
      agent === null ||
      !('id' in agent) ||
      typeof agent.id !== 'string' ||
      !('name' in agent)
    )
      throw new Error('Missing manifest agent identity');
    names[agent.id] = agent.name;
  }

  expect(AGENT_NAMES).toStrictEqual(names);
});
