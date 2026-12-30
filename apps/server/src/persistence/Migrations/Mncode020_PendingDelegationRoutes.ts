import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE mncode_pending_delegation_routes (
      command_id TEXT PRIMARY KEY NOT NULL,
      environment_id TEXT NOT NULL,
      project_id TEXT NOT NULL
    )
  `;
});
