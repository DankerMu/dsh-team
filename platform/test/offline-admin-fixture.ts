import { expect } from 'vitest';
import {
  api,
  login,
  type OfflineDeployment,
  type OfflineHost,
} from './offline-deployment-fixture.ts';

export const MODEL = { baseURL: 'https://www.dmxapi.cn/v1', name: 'deepseek-v4.1-flash' };
// Configured whenever the real key is not needed: without an explicit key the platform would keep
// the last one. The real key is configured only around the proof turn (offline-model-key.ts).
export const PLACEHOLDER_KEY = 'offline-placeholder-key';
// An unresolvable placeholder (RFC 2606): the instance must never ask any registry.
export const PLUGIN_SOURCE = 'http://npm-mirror.offline.invalid/';
/** PUT model-config with `apiKey`; the answer never echoes the key and reports one configured. */
export async function configureModel(
  base: string,
  cookie: string,
  baseURL: string,
  apiKey: string,
) {
  const configured = await api(base, '/_platform/api/admin/model-config', {
    cookie,
    method: 'PUT',
    body: { baseURL, models: [{ name: MODEL.name }], defaultModel: MODEL.name, apiKey },
  });
  const text = await configured.text();
  expect(configured.status).toBe(200);
  expect(text.includes(apiKey)).toBe(false);
  expect(JSON.parse(text)).toMatchObject({ baseURL, apiKeyConfigured: true });
}

/**
 * The administrator by the documented PTY command, logged in, then the offline settings. The
 * model gets its real address and name with the placeholder key: the real key would otherwise be
 * configured, on a port published on every host interface, for the whole run.
 */
export async function administer(
  host: OfflineHost,
  deployment: OfflineDeployment,
  email: string,
  password: string,
) {
  host.createAdministrator(deployment, email, password);
  const { base } = deployment;
  const cookie = await login(base, email, password);
  const sources = { pluginRegistries: [PLUGIN_SOURCE], registryProbeEnabled: false };
  const saved = await api(base, '/_platform/api/admin/plugin-sources', {
    cookie,
    method: 'PUT',
    body: sources,
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject(sources);
  const tools = await api(base, '/_platform/api/admin/web-tools', { cookie });
  expect(tools.status).toBe(200);
  expect(await tools.json()).toMatchObject({ webToolsEnabled: false });
  await configureModel(base, cookie, MODEL.baseURL, PLACEHOLDER_KEY);
  return cookie;
}
