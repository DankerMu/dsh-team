import type { FastifyPluginCallback } from 'fastify';
import type { PlatformConfig } from '../config.ts';
import { ONLYOFFICE } from '../managed-config/index.ts';
import { officeUnavailableReason } from '../orchestrator/index.ts';
import { CATALOG_STATES, catalogStates } from '../plugin-catalog/index.ts';
import type { PluginCatalog } from '../plugin-catalog/index.ts';
import { entriesBodySchema, registerConfigRoute, submittedEntries } from './config-route.ts';
import type { AdminConfigOptions } from './config-route.ts';

const STATE_SCHEMA = { type: 'string', enum: CATALOG_STATES } as const;
const BODY_SCHEMA = entriesBodySchema(
  'Every catalog id exactly once; required entries must be forced-on.',
  'state',
  STATE_SCHEMA,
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
        required: [
          'id',
          'package',
          'name',
          'category',
          'imageDefaultEnabled',
          'state',
          'unavailableReason',
        ],
        properties: {
          id: { type: 'string' },
          package: { type: 'string' },
          name: { type: 'string' },
          category: { type: 'string', enum: ['required', 'manageable'] },
          imageDefaultEnabled: { type: 'boolean' },
          state: STATE_SCHEMA,
          unavailableReason: {
            type: ['string', 'null'],
            enum: ['published-loopback', 'external-jwt-missing', 'bundled-unconfigured', null],
          },
        },
      },
    },
  },
} as const;

export const pluginCatalogRoutes: FastifyPluginCallback<
  AdminConfigOptions & {
    catalog: PluginCatalog;
    documentServerBundled: boolean;
    upstreamMode: PlatformConfig['upstreamMode'];
  }
> = (app, { catalog, documentServerBundled, upstreamMode, ...options }, done) => {
  registerConfigRoute(app, options, {
    name: 'plugin-catalog',
    path: '/_platform/api/admin/plugin-catalog',
    auditType: 'plugin-catalog.updated',
    bodySchema: BODY_SCHEMA,
    responseSchema: RESPONSE_SCHEMA,
    invalidMessage:
      'Invalid plugin catalog; provide exactly { entries: [{ id, state }] } covering every catalog entry once. ' +
      `Allowed states: ${CATALOG_STATES.join(' | ')}; required entries must be forced-on`,
    patch(body) {
      const states = submittedEntries(body, catalog.entries.length, 'state');
      if (states === null) return null;
      const pluginCatalog: Record<string, unknown> = {};
      for (const { id, category } of catalog.entries) {
        const state = states.get(id);
        if (typeof state !== 'string' || !CATALOG_STATES.some((allowed) => allowed === state))
          return null;
        if (category === 'required') {
          if (state !== 'forced-on') return null;
        } else pluginCatalog[id] = state;
      }
      // The whole map is replaced, so ids that left the catalog disappear on save.
      return { pluginCatalog };
    },
    project(settings) {
      // Only the bundled deployment fact reaches admin; its container name and JWT never do.
      const office = officeUnavailableReason(settings, documentServerBundled, upstreamMode);
      return {
        entries: catalogStates(catalog, settings).map((entry) => ({
          ...entry,
          unavailableReason: entry.id === ONLYOFFICE ? office : null,
        })),
      };
    },
  });
  done();
};
