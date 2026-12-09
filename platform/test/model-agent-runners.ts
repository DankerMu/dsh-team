import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import type { ModelObserver } from './model-observer-fixture.ts';
import { DATA_TURN } from './office-data-case.ts';
import { EVENT_TURN } from './office-event-case.ts';
import { runOfficeFilesScenario } from './office-files-model-fixture.mjs';
import { KNOWLEDGE_TURN } from './office-knowledge-case.ts';
import { MINUTES_TURN } from './office-minutes-case.ts';
import { runOfficeProofreaderScenario } from './office-proofreader-model-fixture.mjs';
import { REPORT_TURN } from './office-report-case.ts';
import { SLIDES_TURN } from './office-slides-case.ts';
import { runOfficeTurnScenario } from './office-turn-model-fixture.mjs';
import { runOfficeWriterScenario } from './office-writer-model-fixture.mjs';

/** What the shared real-model provisioning hands every Agent case. */
interface ModelAgentContext {
  readonly page: CdpPage;
  readonly rpc: (method: string, args: unknown) => Promise<Record<string, unknown>>;
  readonly exec: (script: string) => Promise<string>;
  readonly evidence: string;
  readonly officeObserver: ModelObserver;
}

type Runner = (context: ModelAgentContext) => Promise<void>;

const manual: Runner = ({ page, rpc, exec, evidence }) =>
  runOfficeWriterScenario({ page, rpc, exec, evidence, mode: 'manual' });
const delegated: Runner = ({ page, rpc, exec, evidence, officeObserver }) =>
  runOfficeWriterScenario({
    page,
    rpc,
    exec,
    evidence,
    mode: 'delegated',
    observer: officeObserver,
  });
const minutes: Runner = (io) => runOfficeTurnScenario(io, MINUTES_TURN);
const report: Runner = (io) => runOfficeTurnScenario(io, REPORT_TURN);
const event: Runner = (io) => runOfficeTurnScenario(io, EVENT_TURN);
const data: Runner = (io) => runOfficeTurnScenario(io, DATA_TURN);
const slides: Runner = (io) => runOfficeTurnScenario(io, SLIDES_TURN);
const knowledge: Runner = (io) => runOfficeTurnScenario(io, KNOWLEDGE_TURN);

/**
 * One runner per `<id>/<case>` of `MODEL_AGENT_CASES` (`scripts/model-agents.mjs`); the
 * integration project checks that both key sets are equal.
 */
export const RUNNERS: Readonly<Record<string, Runner>> = {
  'office-writer/manual': manual,
  'office-writer/delegated': delegated,
  'office-proofreader/manual': runOfficeProofreaderScenario,
  'office-minutes/manual': minutes,
  'office-report/manual': report,
  'office-event/manual': event,
  'office-data/manual': data,
  'office-slides/manual': slides,
  'office-files/manual': runOfficeFilesScenario,
  'office-knowledge/manual': knowledge,
};
