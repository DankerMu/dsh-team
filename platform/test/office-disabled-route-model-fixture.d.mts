import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import type { DisabledRoute } from './office-disabled-route-case.ts';

export declare function runDisabledRouteScenario(
  io: {
    page: CdpPage;
    rpc: (method: string, args: unknown) => Promise<Record<string, unknown>>;
    exec: (script: string) => Promise<string>;
    evidence: string;
    /** Switches the Agent catalog to exactly `disabled`; returns the overlay rows read afterwards. */
    catalog: (disabled: readonly string[]) => Promise<readonly unknown[]>;
  },
  build: (marker: string) => DisabledRoute,
): Promise<void>;
