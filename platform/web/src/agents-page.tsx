import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AdminNavigation } from './admin-navigation.tsx';
import { adminRequest } from './admin-request.ts';
import { useRequestOwner } from './request-owner.ts';

interface Agent {
  id: string;
  name: string;
  description: string;
  version: string;
  disableable: boolean;
  enabled: boolean;
}
interface View {
  phase: 'load' | 'save' | 'ready' | 'failure' | 'denied';
  /** The answered catalog with the administrator's unsaved switches applied. */
  agents: Agent[] | null;
  notice: { text: string; alert: boolean } | null;
  /** Running instances when the last successful save committed. */
  count: number | null;
}
/** A settled request either leaves the page or yields its next view. */
type Settled = 'login' | 'denied' | ((previous: View) => View);

const API = '/_platform/api/admin/agent-catalog';
const FIELDS = ['id', 'name', 'description', 'version', 'disableable', 'enabled'];
const HINT = '修改在每个实例下次启动时生效；保存不会重启正在运行的实例。';
const SAVED = '已保存，实例下次启动时生效。';
const SAVE_FAILED = '保存失败，请重试。';
// The page always submits every answered id with locked ones enabled, so a 400 means a stale page.
const INVALID = 'Agent 目录状态无效，请刷新后重试。';
const PHASE_TEXT: Record<Exclude<View['phase'], 'ready'>, string> = {
  load: '加载中…',
  save: '正在保存…',
  failure: 'Agent 目录加载失败，请重试。',
  denied: '无权限',
};
const INITIAL: View = { phase: 'load', agents: null, notice: null, count: null };
const DENIED: View = { ...INITIAL, phase: 'denied' };

/** A JSON object with exactly `keys`; each value is checked by the caller. */
function closed(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Invalid agent catalog object');
  // The runtime object/array check establishes a JSON object, but not its field domains.
  const body = value as Record<string, unknown>;
  if (Object.keys(body).length !== keys.length || keys.some((key) => !Object.hasOwn(body, key)))
    throw new Error('Invalid agent catalog fields');
  return body;
}
function readAgent(value: unknown): Agent {
  const { id, name, description, version, disableable, enabled } = closed(value, FIELDS);
  if (
    typeof id !== 'string' ||
    typeof name !== 'string' ||
    typeof description !== 'string' ||
    typeof version !== 'string' ||
    typeof disableable !== 'boolean' ||
    typeof enabled !== 'boolean' ||
    (!disableable && !enabled)
  )
    throw new Error('Invalid agent entry');
  return { id, name, description, version, disableable, enabled };
}
/** Exactly `{entries}`, plus the save count on a PUT answer; anything else fails. */
function readCatalog(value: unknown, saved: boolean): { agents: Agent[]; count: number | null } {
  const body = closed(value, saved ? ['entries', 'runningInstances'] : ['entries']);
  if (!Array.isArray(body.entries)) throw new Error('Invalid agent list');
  const agents = body.entries.map(readAgent);
  if (!saved) return { agents, count: null };
  const count = body.runningInstances;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0)
    throw new Error('Invalid running count');
  return { agents, count };
}
function alerting(text: string) {
  return (previous: View): View => ({ ...previous, phase: 'ready', notice: { text, alert: true } });
}
/** One GET (no payload) or PUT; every body is read before the page decides anything. */
async function exchange(payload: unknown, signal: AbortSignal): Promise<Settled> {
  const saving = payload !== undefined;
  const result = await adminRequest(API, signal, saving ? 'PUT' : 'GET', payload);
  if (result.status === 401) return 'login';
  if (result.status === 403) return 'denied';
  if (saving && result.status === 400) return alerting(INVALID);
  try {
    if (result.status !== 200) throw new Error('Unexpected status');
    const { agents, count } = readCatalog(result.body, saving);
    const notice = saving ? { text: SAVED, alert: false } : null;
    // The server re-reads inside its transaction, so the PUT answer is the reloaded catalog.
    return () => ({ phase: 'ready', agents, notice, count });
  } catch {
    return saving ? alerting(SAVE_FAILED) : () => ({ ...INITIAL, phase: 'failure' });
  }
}

function useAgents() {
  const [view, setView] = useState<View>(INITIAL);
  const owner = useRequestOwner();
  const run = useCallback(async (payload?: unknown) => {
    // One page-level owner: no load or save starts while another is in flight.
    const claim = owner.claim();
    if (claim === null) return;
    setView((previous) =>
      payload === undefined ? INITIAL : { ...previous, phase: 'save', notice: null, count: null },
    );
    try {
      const settled = await exchange(payload, claim.signal);
      // A response for an aborted (departed) owner never touches the page.
      if (!claim.current()) return;
      if (typeof settled === 'function') setView(settled);
      else {
        setView(DENIED);
        if (settled === 'login') window.location.assign('/_platform/login');
      }
    } finally {
      claim.release();
    }
  }, []);
  useEffect(() => {
    void run();
  }, [run]);
  function save(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (owner.busy() || view.agents === null) return;
    // The whole catalog, every locked entry enabled whatever the switch shows.
    void run({
      entries: view.agents.map(({ id, disableable, enabled }) => ({
        id,
        enabled: !disableable || enabled,
      })),
    });
  }
  function choose(id: string, enabled: boolean): void {
    setView((previous) =>
      previous.agents === null || previous.phase !== 'ready'
        ? previous
        : {
            ...previous,
            agents: previous.agents.map((agent) =>
              agent.id === id ? { ...agent, enabled } : agent,
            ),
          },
    );
  }
  return { view, run, save, choose };
}

export function AgentsPage() {
  const { view, run, save, choose } = useAgents();
  const alert = view.phase === 'failure' || view.phase === 'denied' || view.notice?.alert === true;
  const busy = view.phase !== 'ready';
  return (
    <main className="admin">
      <AdminNavigation page="agents" />
      <div className="admin-content">
        <h1>Agent 目录</h1>
        <p id="agents-status" role={alert ? 'alert' : 'status'}>
          {view.phase === 'ready' ? (view.notice?.text ?? '') : PHASE_TEXT[view.phase]}
        </p>
        {view.count !== null && (
          <p id="agents-count">保存时运行中的实例数：{view.count}（非实时统计）。</p>
        )}
        {view.phase === 'failure' && (
          <button
            onClick={() => {
              void run();
            }}
          >
            重试
          </button>
        )}
        {view.agents !== null && (
          <>
            <p>{HINT}</p>
            <form className="plugins-form" aria-label="办公 Agent" aria-busy={busy} onSubmit={save}>
              <fieldset disabled={busy}>
                <legend>办公 Agent</legend>
                <AgentTable agents={view.agents} choose={choose} />
                <button type="submit">保存 Agent 目录</button>
              </fieldset>
            </form>
          </>
        )}
      </div>
    </main>
  );
}

function AgentTable({
  agents,
  choose,
}: {
  agents: Agent[];
  choose: (id: string, enabled: boolean) => void;
}) {
  return (
    <div className="admin-table">
      <table>
        <thead>
          <tr>
            <th>中文名</th>
            <th>标识</th>
            <th>职责</th>
            <th>版本</th>
            <th>启用</th>
          </tr>
        </thead>
        <tbody>
          {agents.map((agent) => (
            <tr key={agent.id}>
              <td>{agent.name}</td>
              <td>{agent.id}</td>
              <td>{agent.description}</td>
              <td>{agent.version}</td>
              <td>
                <label className="toggle">
                  <input
                    type="checkbox"
                    aria-label={`${agent.name} 的启用状态`}
                    checked={agent.enabled}
                    disabled={!agent.disableable}
                    onChange={(event) => {
                      choose(agent.id, event.currentTarget.checked);
                    }}
                  />
                  {!agent.disableable && <small>不可停用</small>}
                </label>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
