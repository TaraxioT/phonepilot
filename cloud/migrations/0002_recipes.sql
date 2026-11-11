-- Lane R. Recipe storage (plan task R2).
CREATE TABLE recipes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  active_version INTEGER,
  webhook_token_hash TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE recipe_versions (
  recipe_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  body_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'retired')),
  created_by TEXT NOT NULL CHECK (created_by IN ('user', 'agent')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (recipe_id, version)
);

CREATE TABLE schedules (
  recipe_id TEXT PRIMARY KEY,
  rig_id TEXT NOT NULL,
  cron TEXT NOT NULL,
  params_json TEXT NOT NULL,
  next_run_at INTEGER NOT NULL
);
CREATE INDEX schedules_due ON schedules (next_run_at);
