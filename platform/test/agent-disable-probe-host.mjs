/* 11.1 disabled-agent probe (test-owned, not model acceptance). As a DSH host plugin it is the
 * deterministic model: every request appends its Session, bound preset, tool names and `subagent`
 * parameters to a log. Run with `runPlan` by the test's container script it boots DSH Web on the
 * same home, drives each step through the real HTTP RPC wire and rewrites that step's evidence file
 * after every observation (field forms: agent-disable-probe-evidence.ts). */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const HOME = '/data/home';
const PREFIX = 'agent-disable-probe';
const ADAPTER_LOG = `${HOME}/${PREFIX}-adapter.jsonl`;
const READY = 'DSH_TEAM_AGENT_DISABLE_PROBE_READY';
const PROVIDER = 'agent-disable-probe';
const MODEL = 'owned';
const TRUSTED = 'agent-disable.test:3080';
// 14.1 (#806): a user text carrying this marker makes the Session's first model call delegate to
// office-slides; every other request is answered with text exactly as before.
const DELEGATE = 'agent-enable-delegate';

export const name = 'agent-disable-probe';
export const inject = ['llm', 'agents', 'agentPresets'];

export async function apply(ctx) {
  const anchor = createRequire('/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json');
  const llm = await import(pathToFileURL(anchor.resolve('@deepseek-ai/dsh-llm')).href);
  const info = { name: 'Owned 11.1 probe' };
  const delegated = new Set();
  class ProbeAdapter extends llm.LlmAdapter {
    providerInfo(provider) {
      return { id: provider, ...info };
    }
    async listModels(provider) {
      return [{ provider, id: MODEL, ...info }];
    }
    async resolveModel(provider, id) {
      if (provider !== PROVIDER || id !== MODEL) throw new Error('Unexpected probe model route');
      return {
        provider,
        id,
        ...info,
        context: { contextWindow: 500000 },
        inputModalities: ['text'],
      };
    }
    async *stream(options) {
      const agent = ctx.agents.get(options.sessionId);
      const tools = options.tools ?? [];
      const entry = {
        sessionId: options.sessionId,
        preset: agent === undefined ? null : (ctx.agentPresets.composedPreset(agent.ctx) ?? null),
        tools: tools.map((tool) => tool.name),
        subagent: tools.find((tool) => tool.name === 'subagent')?.parameters ?? null,
      };
      appendFileSync(ADAPTER_LOG, `${JSON.stringify(entry)}\n`);
      const asked = [...(options.messages ?? [])]
        .flatMap((message) => (message.role === 'user' ? message.content : []))
        .some((part) => part?.type === 'text' && part.text.includes(DELEGATE));
      if (asked && !delegated.has(options.sessionId)) {
        delegated.add(options.sessionId);
        const call = {
          type: 'tool-call',
          id: llm.ToolCallId(randomUUID()),
          name: 'subagent',
          arguments: JSON.stringify({
            description: 'Owned disabled-agent delegation',
            prompt: 'agent-enable delegated task',
            agent_preset: 'office-slides',
          }),
        };
        yield { type: 'block-start', index: 0, blockType: call.type };
        const delta = { id: call.id, name: call.name, argumentsDelta: call.arguments };
        yield { type: 'tool-call-delta', index: 0, ...delta };
        yield { type: 'block-end', index: 0, block: call };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      const text = 'Owned 11.1 probe turn settled.';
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter([PROVIDER], new ProbeAdapter());
  process.stdout.write(`${READY}\n`);
}

const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value));
const stepPath = (step) => `${HOME}/${PREFIX}-step-${step}.json`;
const readStep = (step) =>
  existsSync(stepPath(step)) ? JSON.parse(readFileSync(stepPath(step), 'utf8')).fields : {};
/** The boot record never carries a launch token. */
export function bootRecord(label, error, logs) {
  const redact = (text) => text.replace(/token=[A-Za-z0-9_-]+/g, 'token=<redacted>');
  const failure = redact(String(error?.stack ?? error)).slice(0, 2000);
  return { label, error: failure, logTail: redact(logs).slice(-4000) };
}

/** One step's evidence, rewritten whole after every observation so a crash keeps what was seen. */
function stepFile(step) {
  const fields = {};
  const out = (field, value) => {
    fields[field] = value;
    writeJson(stepPath(step), { step, fields });
    return value;
  };
  out.skip = (names, reason) => names.forEach((field) => out(field, { notApplicable: reason }));
  return out;
}

const outcome = (envelope) => ({ measured: envelope });
const na = (reason) => ({ notApplicable: reason });
function observe(envelope, pick = (value) => value) {
  if (envelope.ok === true) return { measured: pick(envelope.value) };
  const error = envelope.error;
  const text = typeof error === 'object' && error !== null ? `${error.code}: ${error.message}` : '';
  return { failed: text || JSON.stringify(envelope) };
}
// `session/projections` answers null for an absent Session: wrapped, it stays a measured value.
const wrapProjections = (value) => ({ projections: value });

function http({ path, ...options }, body) {
  return new Promise((resolve, reject) => {
    const req = request({ ...options, path, port: 3080 }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error(`HTTP deadline ${path.split('?')[0]}`)));
    req.end(body);
  });
}

/** Authenticates like a browser (Host-bound launch-token cookie) and returns the RPC caller. */
async function rpcClient(host, token) {
  const path = `/?token=${encodeURIComponent(token)}`;
  const exchange = await http({ host, path, headers: { host: TRUSTED } });
  const cookie = exchange.headers['set-cookie']?.[0]?.split(';', 1)[0];
  if (exchange.status !== 303 || !cookie) throw new Error(`token exchange ${exchange.status}`);
  const headers = { cookie, host: TRUSTED, origin: `http://${TRUSTED}` };
  headers['content-type'] = 'application/json';
  return async function rpc(method, args, attempt = 0) {
    const body = { type: 'client-request', rpcId: randomUUID(), method, payload: { args } };
    const options = { host, path: `/api/${method}`, method: 'POST', headers };
    let res;
    try {
      res = await http(options, JSON.stringify(body));
    } catch (error) {
      // A runtime recomposition (setBundleEnabled) may briefly drop connections; no answer is a failure.
      if (attempt < 5 && ['ECONNREFUSED', 'ECONNRESET'].includes(error.code)) {
        await sleep(500);
        return rpc(method, args, attempt + 1);
      }
      throw new Error(`RPC ${method} gave no response`, { cause: error });
    }
    const parsed = res.text.startsWith('{') ? JSON.parse(res.text) : undefined;
    if (parsed?.type === 'server-response') return parsed.result;
    if (res.status === 200) throw new Error(`RPC ${method} answered no envelope`);
    return { ok: false, error: { code: `http-${res.status}`, message: res.text.slice(0, 500) } };
  };
}

async function until(check, milliseconds) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(250);
  }
  return false;
}

const KEEP = new Set(['user/message', 'agent-preset/selected', 'turn/end']);
const compactPage = ({ hasMore, records }) => ({
  hasMore,
  records: records.map(({ event: { seq, type, data } }) =>
    KEEP.has(type) ? { seq, type, data } : { seq, type },
  ),
});
// 14.1 (#806) reads tool results and their errors, which the 11.1 compact form drops.
const fullPage = ({ hasMore, records }) => ({
  hasMore,
  records: records.map(({ event: { seq, type, data } }) => ({ seq, type, data })),
});
// 17.1 (#809): an a-step given `full: true` keeps its evidence pages whole; without it, compact.
const pageOf = (step) => (step?.full === true ? fullPage : compactPage);
const count = (page, type) =>
  page.measured?.records?.filter((row) => row.type === type).length ?? 0;

async function history(rpc, sessionId, pick = compactPage) {
  const envelope = await rpc('session/projections', { request: { sessionId } });
  const projections = observe(envelope, wrapProjections);
  const throughSeq = envelope.ok === true ? envelope.value?.asOfSeq : undefined;
  if (typeof throughSeq !== 'number')
    return { projections, page: na('session/projections gave no sequenced cut') };
  const address = { kind: 'session', sessionId };
  const page = await rpc('session/page', { request: { address, throughSeq, maxMessages: 500 } });
  return { projections, page: observe(page, pick) };
}

function prompt(rpc, sessionId, text) {
  const content = [{ type: 'text', text }];
  return rpc('session/prompt', {
    request: { requestId: randomUUID(), sessionId, mode: 'queue', content },
  });
}

/** Admits one prompt; once accepted, whether the Session recorded its `turn/end` within 15s. */
async function turn(rpc, sessionId, text, ends) {
  const answer = await prompt(rpc, sessionId, text);
  const ended = async () => count((await history(rpc, sessionId)).page, 'turn/end') >= ends;
  return [answer, answer.ok === true && (await until(ended, 15000))];
}

const adapterEntries = () =>
  existsSync(ADAPTER_LOG)
    ? readFileSync(ADAPTER_LOG, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];

async function adapterAfter(sessionId, mark) {
  const last = () =>
    adapterEntries()
      .slice(mark)
      .findLast((row) => row.sessionId === sessionId);
  if (await until(() => last() !== undefined, 10000)) return { measured: last() };
  return { failed: 'no adapter request for the Session before the deadline' };
}

const sessionOf = () => readStep('a1').created?.measured?.sessionId;
const create = (rpc, agentPreset) =>
  rpc('session/create', {
    request: { cwd: '/data/work', ...(agentPreset === undefined ? {} : { agentPreset }) },
  });

/** DSH home files by `size:mtime`; package trees and the probe's own files are not employee state. */
function snapshot(directory = HOME, files = new Map()) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith(PREFIX)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) snapshot(path, files);
    else if (entry.isFile()) files.set(path, `${statSync(path).size}:${statSync(path).mtimeMs}`);
  }
  return files;
}

/** Every `selectedDefault` line of the given files, with its 1-based line number. */
const locate = (paths) =>
  paths.flatMap((file) =>
    !existsSync(file) || statSync(file).size > 1048576
      ? []
      : readFileSync(file, 'utf8')
          .split('\n')
          .flatMap((text, index) =>
            text.includes('selectedDefault')
              ? [{ file, line: index + 1, text: text.trim().slice(0, 300) }]
              : [],
          ),
  );

const STEPS = {
  async a1(rpc, step) {
    const out = stepFile('a1');
    const created = await create(rpc, 'office-event');
    out('created', observe(created));
    if (created.ok !== true)
      return out.skip(['page', 'projections'], 'a1 Session creation was refused');
    const sessionId = created.value.sessionId;
    for (const [index, label] of ['first', 'second'].entries()) {
      const [answer, ended] = await turn(
        rpc,
        sessionId,
        `agent-disable-probe a1 ${label}`,
        index + 1,
      );
      if (ended) continue;
      const why = answer.ok === true ? 'turn did not end within 15s' : observe(answer).failed;
      out('page', { failed: `a1 ${label} prompt: ${why}` });
      return out.skip(['projections'], 'a1 did not complete two turns');
    }
    const { projections, page } = await history(rpc, sessionId, pageOf(step));
    out('page', page);
    out('projections', projections);
  },
  async a2(rpc, step) {
    const out = stepFile('a2');
    const sessionId = sessionOf();
    const fields = ['pageBefore', 'prompt', 'pageAfter', 'projections'];
    if (sessionId === undefined) return out.skip(fields, 'a1 created no Session');
    out('pageBefore', (await history(rpc, sessionId, pageOf(step))).page);
    out('prompt', outcome(await prompt(rpc, sessionId, 'agent-disable-probe a2 disabled')));
    // Lets any turn the prompt might have started reach the log before it is read again.
    await sleep(3000);
    const after = await history(rpc, sessionId, pageOf(step));
    out('pageAfter', after.page);
    out('projections', after.projections);
  },
  async a3(rpc, step) {
    const out = stepFile('a3');
    const sessionId = sessionOf();
    if (sessionId === undefined)
      return out.skip(['prompt', 'page', 'projections', 'adapter'], 'a1 created no Session');
    const mark = adapterEntries().length;
    const [answer, ended] = await turn(rpc, sessionId, 'agent-disable-probe a3 re-enabled', 3);
    out('prompt', outcome(answer));
    const { projections, page } = await history(rpc, sessionId, pageOf(step));
    out('page', answer.ok !== true || ended ? page : { failed: 'a3 turn did not end within 15s' });
    out('projections', projections);
    const refused = na('a3 prompt refused');
    out('adapter', answer.ok === true ? await adapterAfter(sessionId, mark) : refused);
  },
  async settings(rpc, step) {
    const out = stepFile(step.name);
    const before = snapshot();
    const patch = { selectedDefault: step.value };
    out('update', observe(await rpc('settings/update', { ns: 'agent-preset-registry', patch })));
    await sleep(1000); // a deferred profile write still lands inside the observed window
    const after = snapshot();
    const kind = (path) =>
      !before.has(path) ? 'added' : !after.has(path) ? 'removed' : 'modified';
    const changes = [...new Set([...before.keys(), ...after.keys()])]
      .filter((path) => before.get(path) !== after.get(path))
      .sort()
      .map((path) => ({ path, change: kind(path) }));
    out('changes', { measured: changes });
    const present = changes.filter((row) => row.change !== 'removed').map((row) => row.path);
    out('location', { measured: locate(present) });
  },
  async session(rpc, step) {
    const out = stepFile(step.name);
    const enable = { name: step.bundle, enabled: true };
    if (enable.name !== undefined)
      out('bundleEnabled', outcome(await rpc('pluginManager/setBundleEnabled', enable)));
    if (step.list) out('list', observe(await rpc('agentPresets/list', {})));
    const created = await create(rpc, step.agentPreset);
    out('created', outcome(created));
    const sessionId = created.ok === true ? created.value.sessionId : undefined;
    const refused = 'Session creation was refused';
    const projections = () => rpc('session/projections', { request: { sessionId } });
    out(
      'bound',
      sessionId === undefined ? na(refused) : observe(await projections(), wrapProjections),
    );
    if (step.personal) {
      const located = readStep('b-set').location?.measured ?? [];
      const files = [...new Set(located.map((row) => row.file))];
      const none = na('b-set located no selectedDefault line');
      out('personalDefault', files.length > 0 ? { measured: locate(files) } : none);
    }
    if (!step.turn) return;
    // 17.2 (#810): `full: true` also keeps whether the turn ended and its full page.
    const full = step.full === true;
    const skipped = full ? ['prompt', 'ended', 'adapter', 'page'] : ['prompt', 'adapter'];
    if (sessionId === undefined) return out.skip(skipped, refused);
    const mark = adapterEntries().length;
    const [answer, ended] = await turn(rpc, sessionId, `agent-disable-probe ${step.name}`, 1);
    out('prompt', observe(answer));
    if (full) out('ended', { measured: ended });
    out('adapter', answer.ok === true ? await adapterAfter(sessionId, mark) : na('prompt refused'));
    if (full) out('page', (await history(rpc, sessionId, fullPage)).page);
  },
  /** 14.1 (#806): one Session and one turn, with full tool results and its child Sessions. */
  async round(rpc, step) {
    const out = stepFile(step.name);
    out('list', observe(await rpc('agentPresets/list', {})));
    const created = await create(rpc, step.agentPreset);
    out('created', outcome(created));
    if (created.ok !== true)
      return out.skip(['prompt', 'ended', 'adapter', 'page', 'children'], 'Session refused');
    const sessionId = created.value.sessionId;
    const mark = adapterEntries().length;
    const [answer, ended] = await turn(rpc, sessionId, step.text, 1);
    out('prompt', observe(answer));
    out('ended', { measured: ended });
    out('adapter', answer.ok === true ? await adapterAfter(sessionId, mark) : na('prompt refused'));
    out('page', (await history(rpc, sessionId, fullPage)).page);
    const children = ({ items }) =>
      items.filter((row) => row.parentSessionId === sessionId).map((row) => row.sessionId);
    out('children', observe(await rpc('session/list', { _request: {} }), children));
  },
};

async function withBoot(address, rows, label, use) {
  const overlay = `${HOME}/${PREFIX}-overlay.json`;
  writeJson(overlay, rows);
  const args = ['--profile', 'web', '--patch', overlay, '--no-open', '--trusted-host', TRUSTED];
  const env = { ...process.env, DSH_TEAM_TEST_KEY: 'owned-nonsecret', DSH_TELEMETRY_DISABLED: '1' };
  const child = spawn('dsh', args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env });
  let logs = '';
  const closed = new Promise((resolve) => child.on('close', resolve));
  child.on('error', (error) => (logs += `\nspawn: ${error.message}`));
  const host = address.replaceAll('.', '\\.');
  const launch = new RegExp(`dsh web: http://${host}:3080/\\?token=([A-Za-z0-9_-]{43})\\r?\\n`);
  const token = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DSH readiness deadline (12s)')), 12000);
    const receive = (chunk) => {
      logs = (logs + chunk).slice(-16000);
      const match = launch.exec(logs);
      if (match === null || !logs.includes(READY)) return;
      clearTimeout(timer);
      resolve(match[1]);
    };
    child.stdout.on('data', receive);
    child.stderr.on('data', receive);
    closed.then((code) => {
      clearTimeout(timer);
      reject(new Error(`DSH exited ${code} before readiness`));
    });
  });
  const signal = (name) => {
    try {
      process.kill(-child.pid, name);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  };
  try {
    await use(await rpcClient(address, await token));
  } catch (error) {
    writeJson(`${HOME}/${PREFIX}-boot-${label}.json`, bootRecord(label, error, logs));
    throw error;
  } finally {
    signal('SIGTERM');
    const kill = setTimeout(() => signal('SIGKILL'), 3000);
    await closed;
    clearTimeout(kill);
  }
}

/** At most three boots per container: `docker wait` bounds the whole script at 60s. */
export async function runPlan(plan) {
  const deadline = setTimeout(() => {
    const expired = { label: plan.label, error: 'in-container 55s deadline' };
    writeJson(`${HOME}/${PREFIX}-boot-${plan.label}.json`, expired);
    process.exit(1);
  }, 55000);
  try {
    const base = JSON.parse(readFileSync(plan.base, 'utf8'));
    for (const boot of plan.boots)
      await withBoot(plan.address, [...base, ...boot.rows], boot.label, async (rpc) => {
        for (const step of boot.steps) await STEPS[step.kind](rpc, step);
      });
  } finally {
    clearTimeout(deadline);
  }
}
