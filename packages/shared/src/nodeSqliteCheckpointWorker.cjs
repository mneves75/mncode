// oxlint-disable unicorn/require-post-message-target-origin -- worker_threads parentPort.postMessage takes no targetOrigin.
"use strict";

const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");

if (workerData.threadPriorityModule) {
  try {
    const system = require(workerData.threadPriorityModule).load("/usr/lib/libSystem.B.dylib");
    const self = system.func("void *pthread_self()")();
    const param = Buffer.alloc(8);
    param.writeInt32LE(37);
    system.func("int pthread_setschedparam(void *, int, void *)")(self, 1, param);
  } catch {}
}

let db;
let frames;
let passive;
let deadline;
let lastAttempt = 0;

const check = (force) => {
  if (db === undefined) {
    db = new DatabaseSync(workerData.filename);
    db.exec("PRAGMA busy_timeout = 5000;");
    // macOS requires F_FULLFSYNC to flush the drive cache.
    db.exec("PRAGMA checkpoint_fullfsync = ON;");
    frames = db.prepare("PRAGMA wal_checkpoint(NOOP)");
    passive = db.prepare("PRAGMA wal_checkpoint(PASSIVE)");
  }
  let state = frames.get();
  // While a reader pins the WAL, count new frames instead of retrying on every writer reply.
  if (state.log >= 0 && state.log < lastAttempt) lastAttempt = 0;
  const added = state.log - Math.max(state.checkpointed, lastAttempt);
  const attempted = added >= workerData.frames || (force && state.log > state.checkpointed);
  if (attempted) {
    lastAttempt = state.log;
    passive.get();
    state = frames.get();
    if (state.log >= 0 && state.log < lastAttempt) lastAttempt = 0;
  }
  const pending = state.busy || state.log > state.checkpointed;
  if (force || attempted || !pending) {
    clearTimeout(deadline);
    deadline = undefined;
  }
  // Retry even if a reader pinned frame zero and writes have stopped.
  if (pending) deadline ??= setTimeout(() => run(true), workerData.maxAgeMs);
  else lastAttempt = 0;
  parentPort.postMessage({ type: "checked", log: state.log, checkpointed: state.checkpointed });
};

const run = (force) => {
  try {
    check(force);
  } catch (error) {
    parentPort.postMessage({
      type: "failed",
      message: String(error && error.message ? error.message : error),
    });
  }
};

parentPort.on("message", () => run(false));
