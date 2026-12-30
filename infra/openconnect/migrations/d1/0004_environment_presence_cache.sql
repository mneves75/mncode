-- Cached environment presence fallback for `GET /v1/environments?includeStatus=1`
-- when an EnvironmentEdgeDO read times out (>350 ms) or is transiently unreachable.
CREATE TABLE IF NOT EXISTS environment_presence_cache (
  environment_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  e2ee_supported INTEGER NOT NULL DEFAULT 0,
  lan_hints_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
