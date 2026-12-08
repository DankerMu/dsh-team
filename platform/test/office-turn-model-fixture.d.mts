import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';

/** The turn's `officeSnapshot` fields, the prompt, both file-set reads and the new file's reading. */
interface OfficeRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  prompt: string;
  before: unknown;
  after: unknown;
  /** The `turn.read` reading of the one added file; `undefined` when not exactly one was added. */
  artifact: unknown;
}

/** One manual one-turn Office case; each seed must report `written`, else fails with its `code`. */
export interface OfficeTurn {
  id: string;
  name: string;
  seeds: readonly { script: string; code: string }[];
  prompt: string;
  marker: string;
  /** The shell script that reads the one added file at `path`; no default. */
  read: (path: string) => string;
  review: (round: OfficeRound) => unknown;
}

export declare function runOfficeTurnScenario(
  io: {
    page: CdpPage;
    rpc: (method: string, args: unknown) => Promise<Record<string, unknown>>;
    exec: (script: string) => Promise<string>;
    evidence: string;
  },
  turn: OfficeTurn,
): Promise<void>;
