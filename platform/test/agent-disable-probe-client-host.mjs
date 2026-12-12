/* Host half of the test-owned 11.1 client package: decision 13's path, the overlay row's
 * `disabledAgents` published to every served page as one released `webserver/index-inject` global. */
export const name = 'agent-disable-probe-client';

export function apply(ctx, config) {
  const ids = typeof config === 'object' && config !== null ? config.disabledAgents : undefined;
  const disabledAgents = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  ctx.on('webserver/index-inject', (table) => {
    table.push({
      kind: 'global',
      name: '__DSH_TEAM_AGENT_DISABLE_PROBE__',
      value: { disabledAgents },
    });
  });
}
