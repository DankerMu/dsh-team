import type Database from 'better-sqlite3';
import { isPlainObject } from '../plain-object.ts';
import { SettingsValidationError } from './settings.ts';

interface AgentSettingRow {
  agent_id: string;
  enabled: number;
}

/** Stored administrator states by agent id; ids without a row are absent, not defaulted. */
export function readAgentSettings(db: Database.Database): Record<string, boolean> {
  const rows = db
    .prepare<[], AgentSettingRow>('SELECT agent_id, enabled FROM agent_settings ORDER BY rowid')
    .all();
  return Object.fromEntries(rows.map((row) => [row.agent_id, row.enabled === 1]));
}

/**
 * Replace every stored state. `states` must name exactly `knownIds`, each with a boolean;
 * the caller supplies the known ids because the db module does not read the agent manifest.
 */
export function writeAgentSettings(
  db: Database.Database,
  states: unknown,
  knownIds: readonly string[],
): void {
  if (
    !isPlainObject(states) ||
    Object.keys(states).length !== knownIds.length ||
    !knownIds.every((id) => Object.hasOwn(states, id) && typeof states[id] === 'boolean')
  )
    throw new SettingsValidationError('Invalid agent settings');
  const insert = db.prepare('INSERT INTO agent_settings (agent_id, enabled) VALUES (?, ?)');
  db.transaction(() => {
    db.prepare('DELETE FROM agent_settings').run();
    for (const id of knownIds) insert.run(id, states[id] === true ? 1 : 0);
  })();
}
