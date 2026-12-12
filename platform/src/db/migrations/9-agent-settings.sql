-- No rows are seeded: an agent without a row is enabled.
CREATE TABLE agent_settings (
  agent_id TEXT NOT NULL PRIMARY KEY,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);
