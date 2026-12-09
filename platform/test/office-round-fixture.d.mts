import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';

export declare function settleTurns(
  io: {
    page: CdpPage;
    rpc: (method: string, args: unknown) => Promise<Record<string, unknown>>;
  },
  sessionId: string,
  ends: number,
  marker: string,
  label: string,
): Promise<Record<string, unknown>>;
