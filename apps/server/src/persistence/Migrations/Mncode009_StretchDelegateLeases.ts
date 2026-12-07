import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Persists delegated task -> stretch lease ownership so terminal settlement
 * releases the exact original stretch slot idempotently across server restarts.
 * Lives in `mncode_migrations` so upstream `effect_sql_migrations` ids never collide.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_stretch_delegate_leases (
      task_id TEXT PRIMARY KEY NOT NULL,
      stretch_id TEXT NOT NULL,
      acquired_at TEXT NOT NULL,
      released_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_stretch_delegate_leases_open
      ON orchestration_v2_stretch_delegate_leases (stretch_id)
      WHERE released_at IS NULL
  `;
});
