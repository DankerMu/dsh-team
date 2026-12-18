import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import type { DisabledRoute } from './office-disabled-route-case.ts';

export declare function runDisabledRouteScenario(
  io: {
    page: CdpPage;
    rpc: (method: string, args: unknown) => Promise<Record<string, unknown>>;
    exec: (script: string) => Promise<string>;
    evidence: string;
    /**
     * Switches the Agent catalog to exactly `disabled`; returns the overlay rows read afterwards
     * and the page in use, a new one after a restart.
     */
    catalog: (
      disabled: readonly string[],
    ) => Promise<{ readonly rows: readonly unknown[]; readonly page: CdpPage }>;
  },
  build: (marker: string) => DisabledRoute,
): Promise<void>;
