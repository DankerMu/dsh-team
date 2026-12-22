// @ts-check
/**
 * Host half: publishes the launch-time role flag, forced catalog states and disabled Agent ids into
 * every served DSH page.
 */
export const name = 'dsh-team-platform-nav';
const GLOBAL = '__DSH_TEAM_PLATFORM_NAV__';
// npm package names as the catalog writes them; anything else could break the client's selectors.
const PACKAGE = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
// Agent ids as the plugin catalog writes them: `KEBAB_ID` in platform/src/plugin-catalog/catalog.ts
// (a plugin cannot import platform code).
const AGENT_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * The overlay row's forced states by package. A missing field is an older admin-only row; a present
 * one that is not exactly such a map is a tampered row and fails the plugin loudly.
 * @param {unknown} config
 * @returns {Record<string, 'forced-on' | 'forced-off'>}
 */
function pluginCatalog(config) {
  const value =
    typeof config === 'object' && config !== null
      ? Reflect.get(config, 'pluginCatalog')
      : undefined;
  if (value === undefined) return {};
  const prototype =
    typeof value === 'object' && value !== null ? Object.getPrototypeOf(value) : undefined;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError('platform-nav config.pluginCatalog must be a plain object');
  }
  /** @type {Record<string, 'forced-on' | 'forced-off'>} */
  const states = {};
  for (const [key, state] of Object.entries(/** @type {object} */ (value))) {
    if (!PACKAGE.test(key) || (state !== 'forced-on' && state !== 'forced-off')) {
      throw new TypeError('platform-nav config.pluginCatalog holds an invalid package state');
    }
    states[key] = state;
  }
  return states;
}

/**
 * The overlay row's disabled Agent ids, in their order. A missing field is an older row; a present
 * one that is not a list of distinct Agent ids is a tampered row and fails the plugin loudly.
 * @param {unknown} config
 * @returns {string[]}
 */
function disabledAgents(config) {
  const value =
    typeof config === 'object' && config !== null
      ? Reflect.get(config, 'disabledAgents')
      : undefined;
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new TypeError('platform-nav config.disabledAgents must be an array');
  }
  /** @type {string[]} */
  const ids = [];
  for (const id of value) {
    if (typeof id !== 'string' || !AGENT_ID.test(id) || ids.includes(id)) {
      throw new TypeError(
        'platform-nav config.disabledAgents holds an invalid or repeated Agent id',
      );
    }
    ids.push(id);
  }
  return ids;
}

/**
 * @param {import('./types.js').PlatformNavHostContext} ctx
 * @param {unknown} config managed overlay row config; only a literal `admin: true` grants the link
 */
export function apply(ctx, config) {
  const admin =
    typeof config === 'object' && config !== null && Reflect.get(config, 'admin') === true;
  const forced = pluginCatalog(config);
  const disabled = disabledAgents(config);
  ctx.on('webserver/index-inject', (table) => {
    table.push({
      kind: 'global',
      name: GLOBAL,
      value: { admin, pluginCatalog: forced, disabledAgents: disabled },
    });
  });
}
