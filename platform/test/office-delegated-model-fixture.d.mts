import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import type { OfficeDelegated } from './office-delegation-case.ts';

export declare function runOfficeDelegatedScenario(
  io: {
    page: CdpPage;
    rpc: (method: string, args: unknown) => Promise<Record<string, unknown>>;
    exec: (script: string) => Promise<string>;
    evidence: string;
  },
  delegated: OfficeDelegated,
): Promise<void>;
