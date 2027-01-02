import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Partial indexes for AttentionProjectionService hot queries:
 * eliminates table scans and temp B-tree sorts on pending runtime requests,
 * failed subagent runs, and auto-disabled scheduled tasks.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table'
  `;
  const existingTables = new Set(rows.map((row) => row.name));

  if (existingTables.has("orchestration_v2_projection_runtime_requests")) {
    yield* sql`
      CREATE INDEX IF NOT EXISTS mncode_runtime_requests_pending_created_idx
      ON orchestration_v2_projection_runtime_requests (created_at DESC, runtime_request_id ASC)
      WHERE status = 'pending'
    `;
  }

  if (existingTables.has("orchestration_v2_projection_runs")) {
    yield* sql`
      CREATE INDEX IF NOT EXISTS mncode_runs_failed_created_idx
      ON orchestration_v2_projection_runs (COALESCE(completed_at, requested_at) DESC, run_id ASC)
      WHERE status = 'failed'
    `;
  }

  if (existingTables.has("scheduled_tasks")) {
    yield* sql`
      CREATE INDEX IF NOT EXISTS mncode_scheduled_tasks_auto_disabled_idx
      ON scheduled_tasks (COALESCE(last_run_at, updated_at) DESC, task_id ASC)
      WHERE enabled = 0 AND last_run_error IS NOT NULL
    `;
  }
});
