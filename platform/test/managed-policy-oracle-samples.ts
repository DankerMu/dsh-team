import type { ManagedPolicyRuntimeExpectation } from './managed-policy-oracle.ts';

export const EXPECTED: Omit<ManagedPolicyRuntimeExpectation, 'presetIds'> = {
  intranetAddress: 'http://127.0.0.1:9/v1',
  defaultModel: 'beta',
  catalog: [{ id: 'intranet', models: ['alpha', 'beta'] }],
  alphaContextWindow: 500_000,
  betaContextWindow: 262_144,
  registryProbeEnabled: false,
};
// Live `ui-plugin-manager` config as the observer reads it; it must match the expected value.
export const PLUGIN_PAGE = { registryProbeEnabled: false };
