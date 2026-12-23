import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE bot_automation_deliveries (
      id TEXT PRIMARY KEY NOT NULL,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      idempotency_key TEXT NOT NULL,
      payload_sha256 TEXT NOT NULL,
      status TEXT NOT NULL,
      source TEXT NOT NULL,
      notification_mode TEXT NOT NULL,
      thread_id TEXT,
      run_id TEXT,
      receipt_summary TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      UNIQUE(bot_id, idempotency_key)
    )
  `;

  yield* sql`
    CREATE INDEX mncode_bot_automation_deliveries_status_idx
    ON bot_automation_deliveries (status, updated_at)
  `;

  yield* sql`
    CREATE INDEX mncode_bot_automation_deliveries_thread_run_idx
    ON bot_automation_deliveries (thread_id, run_id)
  `;

  yield* sql`
    CREATE TABLE bot_channel_bindings (
      id TEXT PRIMARY KEY NOT NULL,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      channel_kind TEXT NOT NULL,
      external_peer_id TEXT NOT NULL,
      external_chat_id TEXT NOT NULL,
      display_name TEXT,
      thread_id TEXT,
      pairing_status TEXT NOT NULL,
      pairing_code_hash TEXT,
      pairing_code_hint TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(bot_id, channel_kind, external_peer_id, external_chat_id)
    )
  `;

  yield* sql`
    CREATE INDEX mncode_bot_channel_bindings_bot_idx
    ON bot_channel_bindings (bot_id, pairing_status)
  `;

  yield* sql`
    CREATE TABLE bot_instruction_proposals (
      id TEXT PRIMARY KEY NOT NULL,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      target_kind TEXT NOT NULL,
      target_path TEXT NOT NULL,
      title TEXT NOT NULL,
      rationale TEXT NOT NULL,
      proposed_content TEXT NOT NULL,
      base_sha256 TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    )
  `;

  yield* sql`
    CREATE INDEX mncode_bot_instruction_proposals_bot_status_idx
    ON bot_instruction_proposals (bot_id, status, created_at)
  `;

  yield* sql`
    CREATE TABLE bot_attention_overrides (
      item_id TEXT PRIMARY KEY NOT NULL,
      state TEXT NOT NULL,
      snooze_until TEXT,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE bot_routine_metadata (
      scheduled_task_id TEXT PRIMARY KEY NOT NULL,
      delivery_mode TEXT NOT NULL DEFAULT 'alongside',
      notification_mode TEXT NOT NULL DEFAULT 'inbox_only',
      ends_at TEXT,
      escalate_after_seconds INTEGER,
      updated_at TEXT NOT NULL
    )
  `;
});
