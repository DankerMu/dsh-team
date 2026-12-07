import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';

/** The turn's `officeSnapshot` fields, the prompt, both file-set reads and the new DOCX's reading. */
interface DocxRound {
  records: readonly unknown[];
  cursor: number;
  hasMore: boolean;
  prompt: string;
  before: unknown;
  after: unknown;
  /** The READ_DOCX reading of the one added file; `undefined` when not exactly one was added. */
  docx: unknown;
}

/** One manual one-turn DOCX case; each seed must report `written`, else fails with its `code`. */
export interface DocxTurn {
  id: string;
  name: string;
  seeds: readonly { script: string; code: string }[];
  prompt: string;
  marker: string;
  review: (round: DocxRound) => unknown;
}

export declare function runDocxTurnScenario(
  io: {
    page: CdpPage;
    rpc: (method: string, args: unknown) => Promise<Record<string, unknown>>;
    exec: (script: string) => Promise<string>;
    evidence: string;
  },
  turn: DocxTurn,
): Promise<void>;
