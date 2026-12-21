import type { CdpPage } from '../../scripts/probe-dsh-api-cdp.mjs';
import type { ModelObserver } from './model-observer-fixture.ts';
import { DATA_TURN } from './office-data-case.ts';
import { runOfficeDelegatedScenario } from './office-delegated-model-fixture.mjs';
import { FILES_DELEGATED, GENERAL_TURN, PROOFREADER_DELEGATED } from './office-delegation-case.ts';
import { DELEGATION_FAILURE } from './office-delegation-failure-case.ts';
import { DISABLED_ROUTES } from './office-disabled-route-case.ts';
import { runDisabledRouteScenario } from './office-disabled-route-model-fixture.mjs';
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
  /**
   * Switches the Agent catalog to exactly `disabled`, restarting the instance and opening a new
   * browser only when the set changes; returns the employee's managed overlay rows and the page in
   * use, which replaces `page` for the rest of the case. The state lasts until the next call.
   */
  readonly catalog: (
    disabled: readonly string[],
  ) => Promise<{ readonly rows: readonly unknown[]; readonly page: CdpPage }>;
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
const general: Runner = (io) => runOfficeTurnScenario(io, GENERAL_TURN);
/** The same Agent's case delegated by office-general: its manual prompt, seeds and verdict. */
const by =
  (delegated: Parameters<typeof runOfficeDelegatedScenario>[1]): Runner =>
  (io) =>
    runOfficeDelegatedScenario(io, delegated);
/** An office-general disabled route of `DISABLED_ROUTES`; a missing name fails at registration. */
const disabled = (name: string): Runner => {
  const build = DISABLED_ROUTES[name];
  if (!build) throw new Error(`Missing disabled route ${name}`);
  return (io) => runDisabledRouteScenario(io, build);
};

/** Last of the run: its home patch and the broken writer stay until the instance goes. */
const delegationFailure: Runner = (io) => runDisabledRouteScenario(io, DELEGATION_FAILURE);

/**
 * One runner per `<id>/<case>` of `MODEL_AGENT_CASES` (`scripts/model-agents.mjs`); the
 * integration project checks that both key sets are equal.
 */
export const RUNNERS: Readonly<Record<string, Runner>> = {
  'office-writer/manual': manual,
  'office-writer/delegated': delegated,
  'office-proofreader/manual': runOfficeProofreaderScenario,
  'office-proofreader/delegated': by(PROOFREADER_DELEGATED),
  'office-minutes/manual': minutes,
  'office-minutes/delegated': by(MINUTES_TURN),
  'office-report/manual': report,
  'office-report/delegated': by(REPORT_TURN),
  'office-event/manual': event,
  'office-event/delegated': by(EVENT_TURN),
  'office-data/manual': data,
  'office-data/delegated': by(DATA_TURN),
  'office-slides/manual': slides,
  'office-slides/delegated': by(SLIDES_TURN),
  'office-files/manual': runOfficeFilesScenario,
  'office-files/delegated': by(FILES_DELEGATED),
  'office-knowledge/manual': knowledge,
  'office-knowledge/delegated': by(KNOWLEDGE_TURN),
  'office-general/manual': general,
  'office-general/disabled-writer': disabled('writer'),
  'office-general/disabled-files': disabled('files'),
  'office-general/disabled-proofreader': disabled('proofreader'),
  'office-general/disabled-all': disabled('all'),
  'office-general/delegation-failure': delegationFailure,
};
