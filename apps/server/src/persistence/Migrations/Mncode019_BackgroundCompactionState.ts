import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE mncode_background_compaction_state (
      provider_thread_id TEXT PRIMARY KEY NOT NULL,
      app_thread_id TEXT NOT NULL,
      provider_session_id TEXT NOT NULL,
      provider_instance_id TEXT NOT NULL,
      source_native_thread_id TEXT NOT NULL,
      state TEXT NOT NULL,
      used_tokens_at_cut INTEGER NOT NULL,
      skip_reason TEXT,
      skip_attempt_id TEXT,
      skip_input_tokens INTEGER,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX mncode_background_compaction_app_thread_idx
    ON mncode_background_compaction_state (app_thread_id)
  `;
});
