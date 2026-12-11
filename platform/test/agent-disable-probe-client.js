/* Client half of the test-owned 11.1 client package (classic script, served by DSH's module loader).
 * It decides only from the page global's disabled ids (decision 13), never from error text, and
 * shows 「该 Agent 已被管理员停用」 through the candidate the test activates:
 *   blocks             — `sessions` list snapshot preset → `conversation.blocks.set` (composer placeholder)
 *   api-session-error  — the Remote `api-session/error` event → the same block
 *   slot               — a session-scoped `conversation.input.dock` entry reading the preset projection
 * Every decision, injected service and caught error is published on a page global for the test. */
(() => {
  const NOTICE = '该 Agent 已被管理员停用';
  const SERVICES = ['sessions', 'conversation', 'remote', 'slots'];
  const loader = Reflect.get(globalThis, '__ModuleLoader__');
  loader.load({
    id: '@dsh-team-test/agent-disable-probe-client',
    factory: (requireClient) => {
      const React = requireClient('react');
      return {
        inject: ['sessions'],
        apply(ctx) {
          const state = {
            declared: { module: ['sessions'], candidates: SERVICES },
            received: Object.fromEntries(
              SERVICES.map((name) => [name, ctx.get(name) !== undefined]),
            ),
            candidate: null,
            injected: [],
            decisions: [],
            events: [],
            errors: [],
          };
          Reflect.set(globalThis, '__DSH_TEAM_AGENT_DISABLE_PROBE_STATE__', state);
          const disabled = () => {
            const ids = Reflect.get(globalThis, '__DSH_TEAM_AGENT_DISABLE_PROBE__')?.disabledAgents;
            return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
          };
          const guard =
            (operation) =>
            (...args) => {
              try {
                return operation(...args);
              } catch (error) {
                state.errors.push(String(error?.stack ?? error).slice(0, 1000));
                return undefined;
              }
            };
          /** Records the basis once per Session and candidate; true when the preset is disabled. */
          const decide = (sessionId, agentPreset, via) => {
            const ids = disabled();
            if (typeof agentPreset !== 'string' || !ids.includes(agentPreset)) return false;
            if (!state.decisions.some((row) => row.sessionId === sessionId && row.via === via))
              state.decisions.push({
                sessionId,
                agentPreset,
                disabledAgents: ids,
                source: 'global',
                via,
              });
            return true;
          };
          const presetOf = (sessionId) =>
            ctx.sessions.list.getSnapshot().byId?.[sessionId]?.projectionValues?.agentPreset;
          const within = (names, use) =>
            ctx.inject(names, (scoped) => {
              state.injected.push(names);
              guard(use)(scoped);
            });
          const candidates = {
            blocks: () =>
              within(['conversation'], (scoped) => {
                const scan = guard(() => {
                  const { ids = [] } = ctx.sessions.list.getSnapshot();
                  for (const sessionId of ids)
                    if (decide(sessionId, presetOf(sessionId), 'blocks'))
                      scoped.conversation.blocks.set(sessionId, { reason: NOTICE });
                });
                ctx.sessions.list.subscribe(scan);
                scan();
              }),
            'api-session-error': () =>
              within(['conversation', 'remote'], (scoped) => {
                const relay = guard((sessionId, message) => {
                  state.events.push({ sessionId, message: String(message).slice(0, 1000) });
                  if (decide(sessionId, presetOf(sessionId), 'api-session-error'))
                    scoped.conversation.blocks.set(sessionId, { reason: NOTICE });
                });
                scoped.remote.$on('api-session/error', relay);
              }),
            slot: () =>
              within(['slots'], (scoped) => {
                const Dock = ({ sessionId, useProjection }) =>
                  decide(sessionId, useProjection('agentPreset'), 'slot')
                    ? React.createElement(
                        'div',
                        { role: 'status', 'data-agent-disable-probe': '' },
                        NOTICE,
                      )
                    : null;
                const entry = {
                  name: 'conversation.input.dock',
                  id: 'agent-disable-probe',
                  order: -1,
                };
                const inject = (sessionId) => ({ sessionId });
                scoped.slots.inject(entry.name, () =>
                  scoped.slots.register({ ...entry, inject }, Dock),
                );
              }),
          };
          Reflect.set(globalThis, '__DSH_TEAM_AGENT_DISABLE_PROBE_CONTROL__', {
            activate: (name) => {
              state.candidate = name;
              guard(candidates[name])();
              return { activated: name, errors: state.errors.length };
            },
          });
        },
      };
    },
  });
})();
