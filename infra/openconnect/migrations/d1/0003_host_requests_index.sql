-- Cross-user lookup index for headless host-enrollment requests (`POST /v1/host-requests*`).
-- Maps request_id to the target user's UserVaultDO so host polls/claims stay single-hop.

CREATE TABLE IF NOT EXISTS host_request_routing (
  request_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_host_request_routing_exp ON host_request_routing(expires_at);
