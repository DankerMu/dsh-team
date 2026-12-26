import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  platformIdentity,
  assertEmptyDeployment,
  capacityReport,
  capacityEvidence,
  readCapacityRecord,
  recoveryWitness,
  verifyAbsences,
} from './capacity-evidence.ts';
import {
  CAPACITY_MODES,
  CapacityFailure,
  requireProof,
  type CapacityCase,
} from './capacity-receipt.ts';
import { SettledPtyFailure, type runPty, type PtyResult } from './cli-process-fixture.ts';
import { record, OWNER_LABEL } from './docker-cleanup.ts';
import { isAbsentResource, type DockerCommand } from './docker-command.ts';
import { api, type OfflineHost, type OfflineDeployment } from './offline-deployment-fixture.ts';
import { configureModel, MODEL, PLACEHOLDER_KEY } from './offline-admin-fixture.ts';
import { withRealModelKey } from './offline-model-key.ts';

const PLATFORM = 'dsh-team-platform';
// Request only identity and bindings; full Docker inspect includes the environment.
const PLATFORM_VIEW =
  '[{{json .Id}},{{json .Name}},{{json .Image}},{{json (index .Config.Labels "com.docker.compose.project")}},{{json (index .Config.Labels "com.docker.compose.service")}},{{json .State.Running}},{{json .NetworkSettings.Ports}}]';
const DRIVER_VIEW =
  '[{{json .Id}},{{json .Name}},{{json .Image}},{{json (index .Config.Labels "dsh-team.test-run")}}]';
const STEPS = {
  levels: ['--levels', '1,2,3', '--record', '/records/levels.json'],
  crash: ['--levels', '3', '--record', '/records/crash.json', '--crash'],
  shared: ['--admission', 'shared', '--record', '/records/shared.json'],
} as const;
// Allow the three five-minute level bounds, one level plus restart, and three shared starts.
// The 60-minute case also includes installation, the Document Server and final teardown.
const BOUNDS = { levels: 900_000, crash: 480_000, shared: 360_000, cleanup: 180_000 };
interface Settlement {
  settled: boolean;
  employeesSettled: boolean;
}
interface Inputs {
  host: Pick<OfflineHost, 'command' | 'environment' | 'registerResourceAsync'>;
  deployment: OfflineDeployment;
  platformId: string;
  credentials: { email: string; password: string; key: string; cookie: string };
  state: Settlement;
  terminal: typeof runPty;
  socketGroup: number;
  report: (data: unknown) => void;
}
type Platform = ReturnType<typeof platformIdentity>;

function safeCauses(error: unknown): string[] {
  if (error instanceof AggregateError) return error.errors.flatMap(safeCauses);
  if (error instanceof CapacityFailure) return [error.message];
  return ['unclassified'];
}

/** No raw error, cause or terminal transcript may cross into vitest or the offline step log. */
export async function capacityCleanup(
  state: Settlement,
  execute: () => Promise<void>,
  cleanup: () => Promise<void>,
) {
  const failures: string[] = [];
  try {
    await execute();
  } catch (error) {
    failures.push(...safeCauses(error));
  }
  if (!state.settled) failures.push('unsettled-driver');
  else if (!state.employeesSettled)
    failures.push('unsettled-employees: retain-deployment, lock and records for operator recovery');
  else {
    try {
      await cleanup();
    } catch (error) {
      failures.push('teardown', ...safeCauses(error));
    }
  }
  if (failures.length) throw new CapacityFailure('capacity proof failed: ' + failures.join(', '));
}

export function inspectPlatform(command: DockerCommand, deployment: OfflineDeployment) {
  const result = command(['container', 'inspect', '--format', PLATFORM_VIEW, PLATFORM], 10000);
  requireProof(result.status === 0 && !result.error && !result.signal, 'platform-inspect');
  return platformIdentity(JSON.parse(result.stdout), deployment);
}
function confirm(input: Inputs, platform: Platform) {
  const current = inspectPlatform(input.host.command, input.deployment);
  requireProof(current.id === platform.id, 'platform-changed');
}

interface Driver {
  owner: string;
  name: string;
  image: string;
}
function settleDriver(input: Inputs, driver: Driver) {
  const { host, state } = input;
  const { name, owner, image } = driver;
  const inspect = () =>
    host.command(['container', 'inspect', '--format', DRIVER_VIEW, name], 10000);
  const result = inspect();
  if (isAbsentResource(result, 'container', name)) {
    state.settled = true;
    return;
  }
  requireProof(result.status === 0 && !result.error && !result.signal, 'driver-unconfirmed');
  const identity: unknown = JSON.parse(result.stdout);
  requireProof(
    Array.isArray(identity) &&
      typeof identity[0] === 'string' &&
      /^[a-f0-9]{64}$/.test(identity[0]) &&
      isDeepStrictEqual(identity, [identity[0], '/' + name, image, owner]),
    'driver-owner',
  );
  // PTY timeout can leave the attached Docker container alive. Give the script SIGTERM
  // to finish its own cleanup, and verify --rm independently before any recovery.
  const id: string = identity[0];
  host.command(['container', 'stop', '--time', '45', id], 60000);
  const byId = host.command(['container', 'inspect', id], 10000);
  state.settled =
    isAbsentResource(inspect(), 'container', name) && isAbsentResource(byId, 'container', id);
  throw new CapacityFailure(state.settled ? 'driver-outlived-client' : 'driver-unconfirmed');
}

function command(input: Inputs, driver: Driver, records: string) {
  const { deployment, socketGroup } = input;
  return [
    'docker',
    'run',
    '--rm',
    '--pull=never',
    '-it',
    '--network',
    'host',
    '--name',
    driver.name,
    '--label',
    OWNER_LABEL + '=' + driver.owner,
    '--user',
    String(process.getuid?.()) + ':' + String(process.getgid?.()),
    '--group-add',
    String(socketGroup),
    '-v',
    '/var/run/docker.sock:/var/run/docker.sock:ro',
    '-v',
    '/proc:/host/proc:ro',
    '-v',
    join(deployment.directory, 'scripts') + ':/capacity:ro',
    '-v',
    records + ':/records',
    driver.image,
    'node',
    '/capacity/capacity.mjs',
  ];
}

async function invoke(
  input: Inputs,
  platform: Platform,
  mode: CapacityCase,
  records: string,
  cleanup = false,
) {
  const { host, deployment, credentials, state, terminal } = input;
  const { email, password } = credentials;
  const owner = randomUUID();
  const driver = { owner, name: 'dsh-team-capacity-' + owner, image: platform.image };
  requireProof(state.settled, 'unsettled-driver');
  await host.registerResourceAsync('container', driver.name, { [OWNER_LABEL]: owner });
  confirm(input, platform);
  const { dataDir, directory } = deployment;
  const file = '/records/' + mode + '.json';
  state.settled = false;
  state.employeesSettled = false;
  let receipt: PtyResult | undefined;
  let processSettled: boolean;
  const errors: unknown[] = [];
  try {
    receipt = terminal(
      { directory, dataDir, databasePath: join(dataDir, 'platform.db') },
      {
        command: command(input, driver, records),
        args: cleanup ? ['cleanup', file] : STEPS[mode],
        actions: [
          { prompt: 'Administrator email: ', text: email },
          { prompt: 'Administrator password: ', text: password },
        ],
        secrets: [email, password],
        capacityMs: cleanup ? BOUNDS.cleanup : BOUNDS[mode],
        env: host.environment,
      },
    );
    processSettled = true;
  } catch (error) {
    processSettled = error instanceof SettledPtyFailure;
    errors.push(new CapacityFailure('driver-terminal'));
  }
  try {
    settleDriver(input, driver);
  } catch (error) {
    errors.push(error);
  }
  if (!processSettled) state.settled = false;
  if (errors.length || !receipt) throw new AggregateError(errors, 'capacity driver failed');
  return receipt;
}

async function adminRead(input: Inputs, path: string) {
  const response = await api(input.deployment.base, '/_platform/api/admin/' + path, {
    cookie: input.credentials.cookie,
  });
  requireProof(response.status === 200, 'admin-observation');
  return record(await response.json());
}
async function empty(input: Inputs, platform: Platform, runtime: Record<string, unknown>) {
  confirm(input, platform);
  const accounts = await adminRead(input, 'users?pageSize=100');
  const instances = await adminRead(input, 'instances');
  const current = await adminRead(input, 'runtime-config');
  confirm(input, platform);
  return assertEmptyDeployment(input.credentials.email, accounts, instances, runtime, current);
}
interface Context {
  input: Inputs;
  platform: Platform;
  mode: CapacityCase;
  records: string;
  file: string;
  runtime: Record<string, unknown>;
  adminId: string;
  seen: Set<string>;
}

async function checkRecords(c: Context, witness?: string) {
  const { input, platform, mode, file, runtime, adminId, seen } = c;
  const ids = readCapacityRecord(
    file,
    mode,
    platform.id,
    Number(runtime.maxRunningInstances),
    witness,
  );
  requireProof(
    ids.every((id) => id !== adminId && !seen.has(id)),
    'reused-identity',
  );
  requireProof((await empty(input, platform, runtime)) === adminId, 'administrator-changed');
  verifyAbsences(input.host.command, ids);
  for (const id of ids) seen.add(id);
  return {
    accountsAbsent: ids.length,
    containersAbsent: ids.length,
    volumesAbsent: ids.length * 2,
    networksAbsent: ids.length,
    limitRestored: true,
  };
}

async function recover(c: Context) {
  if (!c.input.state.settled || c.input.state.employeesSettled) return;
  // Only the installed script may use its signed private journal to select failed employees.
  // A successful rescue never turns the original invocation into acceptance evidence.
  try {
    requireProof(existsSync(c.file), 'missing-recovery-record');
    const witness = recoveryWitness(
      c.file,
      c.mode,
      c.platform.id,
      Number(c.runtime.maxRunningInstances),
    );
    const terminal = await invoke(c.input, c.platform, c.mode, c.records, true);
    const report = capacityReport(terminal);
    requireProof(terminal.exitCode === 0 && report.complete === true, 'recovery-failed');
    const verified = await checkRecords(c, witness);
    requireProof(
      isDeepStrictEqual(report.cleanup, {
        pending: [],
        removed: verified.accountsAbsent,
        limitRestored: true,
      }),
      'recovery-report',
    );
    c.input.state.employeesSettled = true;
  } catch (cause) {
    throw new CapacityFailure('recovery-failed', { cause });
  }
}

async function scenario(c: Context) {
  const { input, mode, platform, records, runtime } = c;
  let sample: ReturnType<typeof capacityEvidence> | undefined;
  let observed: Awaited<ReturnType<typeof checkRecords>> | undefined;
  let elapsed: number | null = null;
  const run = async () => {
    const terminal: PtyResult = await invoke(input, platform, mode, records);
    sample = capacityEvidence(mode, terminal, runtime);
  };
  const retire = async () => {
    if (sample === undefined) await recover(c);
    else {
      try {
        observed = await checkRecords(c);
        input.state.employeesSettled = true;
      } catch (error) {
        try {
          await recover(c);
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], 'capacity audit and recovery failed', {
            cause: cleanup,
          });
        }
        throw error;
      }
    }
  };
  if (mode === 'shared') {
    // Recovery is part of the proof, not teardown: a failed shared invocation
    // still needs the original deployment to verify its signed ledger.
    const errors: unknown[] = [];
    for (const step of [run, retire]) {
      try {
        await step();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'shared admission failed');
  } else {
    // Each capacity employee must have been deleted, so even on a successful key
    // restoration we require complete retirement rather than restarting an employee.
    await withRealModelKey(
      {
        configure: async (kind) => {
          confirm(input, platform);
          const key = kind === 'real' ? input.credentials.key : PLACEHOLDER_KEY;
          try {
            await configureModel(
              input.deployment.base,
              input.credentials.cookie,
              MODEL.baseURL,
              key,
            );
          } catch (cause) {
            throw new CapacityFailure('configure-' + kind, { cause });
          }
        },
        now: Date.now,
        restart: retire,
        stop: retire,
      },
      (window) => {
        elapsed = window.realKeyMs;
      },
      async (window) => {
        await window.open();
        try {
          await run();
        } finally {
          await window.close();
        }
      },
    );
  }
  requireProof(sample && observed, 'missing-evidence');
  input.report({
    mode,
    realKeyMs: elapsed,
    driver: 'platform-image',
    result: sample,
    verified: observed,
  });
}

export async function runCapacityCases(input: Inputs) {
  const platform = inspectPlatform(input.host.command, input.deployment);
  requireProof(platform.id === input.platformId, 'platform-changed');
  const runtime = await adminRead(input, 'runtime-config');
  requireProof(
    runtime.maxRunningInstances === 60 && runtime.memoryMiB === 4096 && runtime.cpuCores === 2,
    'runtime-baseline',
  );
  const adminId = await empty(input, platform, runtime);
  const seen = new Set<string>();
  for (const mode of CAPACITY_MODES) {
    const records = join(input.deployment.directory, 'capacity-' + mode);
    mkdirSync(records, { mode: 0o700 });
    const file = join(records, mode + '.json');
    try {
      await scenario({ input, platform, runtime, adminId, seen, mode, records, file });
    } catch (error) {
      throw new AggregateError([new CapacityFailure(mode), error], 'capacity mode failed', {
        cause: error,
      });
    }
  }
}
