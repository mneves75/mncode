import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE bot_rooms (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      lead_bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      thread_id TEXT,
      participant_bot_ids_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT
    )
  `;

  yield* sql`
    CREATE INDEX mncode_bot_rooms_lead_idx
    ON bot_rooms (lead_bot_id, archived_at)
  `;

  yield* sql`
    CREATE INDEX mncode_bot_rooms_thread_idx
    ON bot_rooms (thread_id)
  `;

  yield* sql`
    CREATE TABLE bot_work_items (
      id TEXT PRIMARY KEY NOT NULL,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      parent_thread_id TEXT NOT NULL,
      worker_thread_id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL,
      branch_name TEXT,
      worktree_path TEXT,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT,
      pr_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    )
  `;

  yield* sql`
    CREATE INDEX mncode_bot_work_parent_idx
    ON bot_work_items (parent_thread_id, updated_at)
  `;

  yield* sql`
    CREATE INDEX mncode_bot_work_bot_status_idx
    ON bot_work_items (bot_id, status)
  `;
});
