import { readAgentSettings } from '../db/index.ts';
import type { Settings } from '../db/index.ts';
import { OFFICE_BUNDLE } from '../managed-config/index.ts';
import { agentStates, catalogStates } from '../plugin-catalog/index.ts';
import { registryEnvironment } from './registry-environment.ts';
import type { StartUserContainerInput } from './start-identity.ts';

/**
 * Overlay catalog and agent inputs and the instance registry env from the same registries, read
 * at each start. Forced-state manageable bundles are read and validated whole; the office bundle
 * in the `employee` state is read for its canonical patch only while an agent is disabled.
 */
export function catalogInput(
  input: Pick<StartUserContainerInput, 'database' | 'pluginCatalog' | 'agentManifest'>,
  settings: Settings,
) {
  const pluginCatalog = catalogStates(input.pluginCatalog, settings);
  const agents = agentStates(input.agentManifest, readAgentSettings(input.database));
  const { webToolsEnabled, pluginRegistries, registryProbeEnabled } = settings;
  const manageable = pluginCatalog.filter(({ category }) => category === 'manageable');
  const employeeOffice =
    agents.some(({ enabled }) => !enabled) &&
    manageable.some(({ id, state }) => id === OFFICE_BUNDLE && state === 'employee');
  return {
    bundleIds: manageable.filter(({ state }) => state !== 'employee').map(({ id }) => id),
    employeeBundleIds: employeeOffice ? [OFFICE_BUNDLE] : [],
    overlay: {
      webToolsEnabled,
      pluginRegistries,
      registryProbeEnabled,
      pluginCatalog,
      agentStates: agents,
    },
    registry: registryEnvironment(pluginRegistries),
  };
}
