// oxlint-disable unicorn/require-post-message-target-origin -- worker_threads parentPort.postMessage takes no targetOrigin.
"use strict";

// Keep in step with workerSource in nodeSqliteClient.ts. nodeSqliteWorker.test.ts checks it.

const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");

const NOT_WAL = "ERR_SQLITE_NOT_WAL";
const READER_CACHE_KIB = 16 * 1024;
const connectionSettings = [
  "analysis_limit",
  "automatic_index",
  "busy_timeout",
  "cache_size",
  "cache_spill",
  "case_sensitive_like",
  "cell_size_check",
  "checkpoint_fullfsync",
  "foreign_keys",
  "fullfsync",
  "ignore_check_constraints",
  "journal_size_limit",
  "legacy_alter_table",
  "locking_mode",
  "max_page_count",
  "mmap_size",
  "query_only",
  "read_uncommitted",
  "recursive_triggers",
  "reverse_unordered_selects",
  "secure_delete",
  "synchronous",
  "temp_store",
  "threads",
  "trusted_schema",
  "wal_autocheckpoint",
  "writable_schema",
];
const settingPragma = new RegExp(
  `^\\s*PRAGMA\\s+((?:\\w+\\s*\\.\\s*)?(?:${connectionSettings.join("|")}))\\s*[=(]`,
  "i",
);
const incrementalVacuum = /^\s*PRAGMA\s+incremental_vacuum\s*\(\s*[1-9]\d{0,3}\s*\)/i;

if (workerData.threadPriorityModule) {
  try {
    const system = require(workerData.threadPriorityModule).load("/usr/lib/libSystem.B.dylib");
    const self = system.func("void *pthread_self()")();
    const param = Buffer.alloc(8);
    param.writeInt32LE(37);
    system.func("int pthread_setschedparam(void *, int, void *)")(self, 1, param);
  } catch {}
}

const describe = (error) => ({
  message: String(error && error.message ? error.message : error),
  code: error && error.code,
  errcode: error && error.errcode,
  errstr: error && error.errstr,
});

let db;
try {
  // A read-only open cannot be undone by SQL, unlike PRAGMA query_only.
  const next = new DatabaseSync(workerData.filename, {
    readOnly: workerData.readOnly,
    allowExtension: workerData.allowExtension,
  });
  next.exec("PRAGMA busy_timeout = 5000;");
  if (workerData.readOnly) next.exec(`PRAGMA cache_size = -${READER_CACHE_KIB};`);
  for (const setting of workerData.settings) next.prepare(setting).all();
  // Reads the header, so a file that is not a database fails here rather than on first use.
  const mode = String(next.prepare("PRAGMA journal_mode").get().journal_mode).toLowerCase();
  // Without WAL a reader's shared lock blocks the writer's commits, so refuse.
  if (workerData.requireWal && mode !== "wal") {
    throw Object.assign(new Error("database uses journal_mode " + mode + ", not wal"), {
      code: NOT_WAL,
    });
  }
  db = next;
  parentPort.postMessage({ type: "ready" });
} catch (error) {
  parentPort.postMessage({ type: "unavailable", ...describe(error) });
}

// Reported as each one succeeds, because a later statement in its batch can still fail.
const reportSetting = (entry, sql) => {
  entry.setting ??= settingPragma.exec(sql)?.[1].toLowerCase() ?? "";
  if (entry.setting === "") return;
  // SQLite silently ignores this one inside a transaction, so report the value in effect.
  const applied = entry.setting.endsWith("foreign_keys")
    ? "PRAGMA foreign_keys = " + db.prepare("PRAGMA foreign_keys").get().foreign_keys
    : sql;
  parentPort.postMessage({ type: "setting", name: entry.setting, sql: applied });
};

const statements = new Map();
let lastSql;
let lastEntry;
// Why the open transaction's BEGIN failed. Its other statements may already be queued behind that
// failure, and running them would commit each one on its own.
let refused;
const prepare = (sql, cached) => {
  if (!cached) return { statement: db.prepare(sql) };
  if (sql === lastSql && lastEntry !== undefined) return lastEntry;
  const entry = statements.get(sql) ?? { statement: db.prepare(sql) };
  statements.delete(sql);
  if (statements.size >= workerData.prepareCacheSize)
    statements.delete(statements.keys().next().value);
  statements.set(sql, entry);
  lastSql = sql;
  lastEntry = entry;
  return entry;
};

parentPort.on("message", (request) => {
  if (request.type === "close") {
    // Closing lets SQLite checkpoint and remove the WAL, which terminating would skip.
    try {
      if (db !== undefined) db.close();
    } catch {}
    parentPort.close();
    return;
  }
  if (request.type === "end") {
    try {
      db.exec(request.sql);
    } catch {
      try {
        db.exec("ROLLBACK");
      } catch {}
    }
    return;
  }
  const { id, values, raw, safeIntegers, received, savepoints, batch } = request;
  let sql = request.sql;
  let operation = "open";
  let iterator;
  let atomic = false;
  try {
    if (db === undefined) throw new Error("database connection is unavailable");
    operation = "execute";
    if (request.atomic) {
      db.exec("BEGIN IMMEDIATE");
      atomic = true;
    }
    if (sql === "ROLLBACK") refused = undefined;
    if (request.begin !== undefined) {
      try {
        db.exec(request.begin);
      } catch (error) {
        refused = error;
      }
    }
    if (refused !== undefined) {
      // Its savepoints were never made, so there is nothing to roll back to.
      if (!/^ROLLBACK TO /.test(sql)) throw refused;
      parentPort.postMessage({ id, rows: [] });
      return;
    }
    for (let i = 0; i < savepoints.length; i++) db.exec(savepoints[i]);
    const isReadOnly = workerData.readOnly;
    let rows = [];
    let bytes = 0;
    let pendingBatch = false;
    const counts = batch ? [] : undefined;
    const queryCount = batch ? batch.length : 1;
    for (let queryIndex = 0; queryIndex < queryCount; queryIndex++) {
      const query = batch ? batch[queryIndex] : request;
      sql = query.sql;
      operation = "prepare";
      const entry = prepare(sql, query.cached);
      const { statement } = entry;
      operation = "execute";
      entry.hasRows ??= statement.columns().length > 0 || incrementalVacuum.test(sql);
      if (!entry.hasRows) {
        // A discarded result is read as BigInt: see the same line in the in-process client.
        const wantBigInts = !raw || safeIntegers;
        if (entry.readBigInts !== wantBigInts) {
          statement.setReadBigInts(wantBigInts);
          entry.readBigInts = wantBigInts;
        }
        const result = statement.run(...query.params);
        reportSetting(entry, sql);
        if (raw) rows = result;
        counts?.push(0);
        continue;
      }
      // A sort or aggregate can scan the entire table before yielding its first row.
      if (isReadOnly && Atomics.load(received, 1)) break;
      if (entry.readBigInts !== safeIntegers) {
        statement.setReadBigInts(safeIntegers);
        entry.readBigInts = safeIntegers;
      }
      let count = 0;
      // Node 23.11 returns objects and has no array mode. Atomic batches use objects.
      const wantArrays = values ?? false;
      if (entry.returnArrays !== wantArrays) {
        if (values || statement.setReturnArrays) statement.setReturnArrays(wantArrays);
        entry.returnArrays = wantArrays;
      }
      iterator = statement.iterate(...query.params);
      for (const row of iterator) {
        let rowBytes = 0;
        for (const key in row) {
          const value = row[key];
          rowBytes +=
            typeof value === "string"
              ? value.length * 2
              : ArrayBuffer.isView(value)
                ? value.byteLength
                : 8;
        }
        if (rows.length > 0 && (rows.length >= 16384 || bytes + rowBytes > 8 * 1024 * 1024)) {
          // Build the next batch during receipt, but allow only one unacknowledged message.
          if (pendingBatch) Atomics.wait(received, 0, 0);
          if (isReadOnly && Atomics.load(received, 1)) break;
          Atomics.store(received, 0, 0);
          parentPort.postMessage({ id, rows, more: true });
          rows = [];
          bytes = 0;
          pendingBatch = true;
        }
        rows.push(row);
        count++;
        bytes += rowBytes;
      }
      reportSetting(entry, sql);
      counts?.push(count);
    }
    if (pendingBatch) Atomics.wait(received, 0, 0);
    if (atomic) {
      db.exec("COMMIT");
      atomic = false;
    }
    if (counts) parentPort.postMessage({ id, rows, counts });
    else parentPort.postMessage({ id, rows: isReadOnly && Atomics.load(received, 1) ? [] : rows });
  } catch (error) {
    // A step that throws leaves its statement active; an active write blocks every later COMMIT.
    try {
      iterator?.return();
    } catch {}
    if (atomic && db.isTransaction !== false) {
      // Never lend a connection with a failed rollback to another writer.
      try {
        db.exec("ROLLBACK");
      } catch (rollback) {
        // Older node:sqlite versions lack isTransaction, and SQLite can roll back on its own.
        if (!/no transaction is active/i.test(rollback.message)) {
          try {
            db.close();
          } catch {}
          db = undefined;
          parentPort.close();
        }
      }
    }
    // A failed iterator can report its previous SQLite error when the statement is reused.
    statements.delete(sql);
    if (sql === lastSql) {
      lastSql = undefined;
      lastEntry = undefined;
    }
    parentPort.postMessage({
      id,
      error: { operation, ...describe(error) },
      refused: refused !== undefined,
    });
  }
});
