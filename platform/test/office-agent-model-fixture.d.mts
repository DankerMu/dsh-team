import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';

type Rpc = (method: string, args: unknown) => Promise<Record<string, unknown>>;

/** The composer's preset seat button. */
export declare const SEAT: string;

export declare function officeSnapshot(
  rpc: Rpc,
  sessionId: string,
  address?: Record<string, unknown>,
  child?: Record<string, unknown>,
): Promise<false | Record<string, unknown>>;

export declare function startOfficeTask(
  page: CdpPage,
  id: string,
  name: string,
  evidence: string,
): Promise<void>;

export declare function boundSession(
  rpc: Rpc,
  priorIds: ReadonlySet<string>,
  preset: string,
  label: string,
): Promise<Record<string, unknown>>;
