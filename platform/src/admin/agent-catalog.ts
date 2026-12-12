import type { FastifyPluginCallback } from 'fastify';
import { readAgentSettings, writeAgentSettings } from '../db/index.ts';
import { agentStates } from '../plugin-catalog/index.ts';
import type { AgentManifest } from '../plugin-catalog/index.ts';
import { entriesBodySchema, registerConfigRoute, submittedEntries } from './config-route.ts';
import type { AdminConfigOptions } from './config-route.ts';

const BODY_SCHEMA = entriesBodySchema(
  'Every manifest agent id exactly once; non-disableable agents must stay enabled.',
  'enabled',
  { type: 'boolean' },
);
const RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['entries'],
  properties: {
    entries: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'description', 'version', 'disableable', 'enabled'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          version: { type: 'string' },
          disableable: { type: 'boolean' },
          enabled: { type: 'boolean' },
        },
      },
    },
  },
} as const;

export const agentCatalogRoutes: FastifyPluginCallback<
  AdminConfigOptions & { manifest: AgentManifest }
> = (app, { manifest, ...options }, done) => {
  const ids = manifest.agents.map(({ id }) => id);
  registerConfigRoute(app, options, {
    name: 'agent-catalog',
    path: '/_platform/api/admin/agent-catalog',
    auditType: 'agent-catalog.updated',
    bodySchema: BODY_SCHEMA,
    responseSchema: RESPONSE_SCHEMA,
    invalidMessage:
      'Invalid agent catalog; provide exactly { entries: [{ id, enabled }] } covering every manifest agent once. ' +
      'enabled must be a boolean; agents that are not disableable must stay enabled',
    store: {
      read: readAgentSettings,
      // The whole table is replaced, so ids that left the manifest disappear on save.
      write: (database, patch) => {
        writeAgentSettings(database, patch, ids);
      },
    },
    patch(body) {
      const submitted = submittedEntries(body, ids.length, 'enabled');
      if (submitted === null) return null;
      const states: Record<string, boolean> = {};
      for (const { id, disableable } of manifest.agents) {
        const enabled = submitted.get(id);
        if (typeof enabled !== 'boolean' || (!disableable && !enabled)) return null;
        states[id] = enabled;
      }
      return states;
    },
    project(stored) {
      const enabled = new Map(agentStates(manifest, stored).map((row) => [row.id, row.enabled]));
      return {
        entries: manifest.agents.map(({ id, name, description, version, disableable }) => ({
          id,
          name,
          description,
          version,
          disableable,
          enabled: enabled.get(id) === true,
        })),
      };
    },
  });
  done();
};
