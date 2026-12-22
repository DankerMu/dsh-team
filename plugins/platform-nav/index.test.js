import { expect, it } from 'vitest';
import { apply } from './index.js';

function inject(config) {
  const handlers = new Map();
  apply({ on: (event, handler) => handlers.set(event, handler) }, config);
  const table = [];
  handlers.get('webserver/index-inject')(table);
  return { events: [...handlers.keys()], table };
}

const global = (value) => [{ kind: 'global', name: '__DSH_TEAM_PLATFORM_NAV__', value }];

it.each([
  ['an administrator', { admin: true }, true],
  ['an employee', { admin: false }, false],
  ['a missing flag', {}, false],
  ['a string flag', { admin: 'true' }, false],
  ['a numeric flag', { admin: 1 }, false],
  ['an absent config', undefined, false],
  ['a null config', null, false],
  ['a non-object config', 'admin', false],
])('publishes exactly one normalised page global for %s', (_name, config, admin) => {
  const { events, table } = inject(config);

  expect(events).toEqual(['webserver/index-inject']);
  expect(table).toEqual(global({ admin, pluginCatalog: {}, disabledAgents: [] }));
});

it('publishes the forced package states from the overlay row in their order', () => {
  const pluginCatalog = {
    '@dsh-team/office-agents': 'forced-off',
    '@dsh-team/permission-tiers': 'forced-on',
    'plain-package.name_1': 'forced-on',
  };

  const { table } = inject({ admin: false, pluginCatalog });

  expect(table).toEqual(global({ admin: false, pluginCatalog, disabledAgents: [] }));
  expect(Object.keys(table[0].value.pluginCatalog)).toEqual(Object.keys(pluginCatalog));
});

it('accepts an empty and a prototype-free state object', () => {
  const bare = Object.assign(Object.create(null), { '@dsh-team/zh-locale': 'forced-on' });

  expect(inject({ admin: true, pluginCatalog: {} }).table).toEqual(
    global({ admin: true, pluginCatalog: {}, disabledAgents: [] }),
  );
  expect(inject({ admin: true, pluginCatalog: bare }).table).toEqual(
    global({
      admin: true,
      pluginCatalog: { '@dsh-team/zh-locale': 'forced-on' },
      disabledAgents: [],
    }),
  );
});

const SECRET = 'leak-marker';
it.each([
  ['a null state object', null],
  ['an array', [`@dsh-team/${SECRET}`]],
  ['a string', SECRET],
  ['a number', 7],
  ['a non-plain object', new Map([[SECRET, 'forced-on']])],
  ['an employee state', { [`@dsh-team/${SECRET}`]: 'employee' }],
  ['an unknown state', { '@dsh-team/zh-locale': SECRET }],
  ['a non-string state', { '@dsh-team/zh-locale': true }],
  ['an upper-case name', { [`@dsh-team/${SECRET.toUpperCase()}`]: 'forced-on' }],
  ['a selector-breaking name', { [`${SECRET}"] *{display:none}`]: 'forced-on' }],
  ['an empty name', { '': 'forced-on' }],
  ['a scope without a name', { [`@${SECRET}/`]: 'forced-on' }],
  ['a nested scope', { [`@${SECRET}/a/b`]: 'forced-on' }],
])('rejects %s without echoing the input', (_name, pluginCatalog) => {
  const handlers = new Map();
  let thrown;
  try {
    apply({ on: (event, handler) => handlers.set(event, handler) }, { admin: true, pluginCatalog });
  } catch (error) {
    thrown = error;
  }

  expect(thrown).toBeInstanceOf(TypeError);
  expect(thrown.message).not.toContain(SECRET);
  expect(thrown.message).not.toContain(SECRET.toUpperCase());
  expect(handlers.size).toBe(0);
});

it('reads the launch-time values once and republishes them for every served page', () => {
  const handlers = new Map();
  const config = {
    admin: true,
    pluginCatalog: { '@dsh-team/zh-locale': 'forced-on' },
    disabledAgents: ['office-event'],
  };
  apply({ on: (event, handler) => handlers.set(event, handler) }, config);
  config.admin = false;
  config.pluginCatalog['@dsh-team/zh-locale'] = 'forced-off';
  config.pluginCatalog['@dsh-team/office-agents'] = 'forced-on';
  config.disabledAgents.push('office-data');
  const first = [];
  const second = [{ kind: 'style', text: '' }];

  handlers.get('webserver/index-inject')(first);
  handlers.get('webserver/index-inject')(second);

  expect(first).toEqual(
    global({
      admin: true,
      pluginCatalog: { '@dsh-team/zh-locale': 'forced-on' },
      disabledAgents: ['office-event'],
    }),
  );
  expect(second.at(-1)).toEqual(first[0]);
  expect(second).toHaveLength(2);
});

it('publishes the overlay row disabled Agent ids in their order', () => {
  const { table } = inject({
    admin: false,
    pluginCatalog: { '@dsh-team/office-agents': 'forced-on' },
    disabledAgents: ['office-slides', 'office-event', 'office-data'],
  });

  expect(table).toEqual(
    global({
      admin: false,
      pluginCatalog: { '@dsh-team/office-agents': 'forced-on' },
      disabledAgents: ['office-slides', 'office-event', 'office-data'],
    }),
  );
});

it('publishes no disabled Agent for an older row without the field', () => {
  const { table } = inject({ admin: true, pluginCatalog: { '@dsh-team/zh-locale': 'forced-on' } });

  expect(table[0].value.disabledAgents).toEqual([]);
});

it.each([
  ['a null list', null],
  ['a string', SECRET],
  ['an object', { 0: SECRET, length: 1 }],
  ['a non-string id', [SECRET, 7]],
  ['a null id', [null]],
  ['an empty id', ['']],
  ['an upper-case id', [SECRET.toUpperCase()]],
  ['an underscore id', [`${SECRET}_x`]],
  ['a leading hyphen', [`-${SECRET}`]],
  ['a trailing hyphen', [`${SECRET}-`]],
  ['a doubled hyphen', [`office--${SECRET}`]],
  ['a selector-breaking id', [`${SECRET}"]`]],
  ['a repeated id', [SECRET, 'office-event', SECRET]],
])('rejects disabled Agents holding %s without echoing the input', (_name, disabledAgents) => {
  const handlers = new Map();
  let thrown;
  try {
    apply(
      { on: (event, handler) => handlers.set(event, handler) },
      { admin: true, disabledAgents },
    );
  } catch (error) {
    thrown = error;
  }

  expect(thrown).toBeInstanceOf(TypeError);
  expect(thrown.message).not.toContain(SECRET);
  expect(thrown.message).not.toContain(SECRET.toUpperCase());
  expect(handlers.size).toBe(0);
});
