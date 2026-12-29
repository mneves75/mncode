import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import { SERVICE_LAUNCHER_CONTEXT_ENV } from "./cloud/serviceProtocol.ts";

const DEFAULT_POLL_INTERVAL = Duration.seconds(5);
const DEFAULT_SETTLE_INTERVAL = Duration.seconds(2);
const DEFAULT_SHUTDOWN_GRACE = Duration.seconds(5);

const startupParentPid = process.ppid;

export interface AppBundleWatchOptions {
  readonly parentPid?: number;
  readonly pollInterval?: Duration.Input;
  readonly settleInterval?: Duration.Input;
  readonly shutdownGrace?: Duration.Input;
  readonly requestShutdown?: () => void;
  readonly exit?: () => void;
}

const isMacAppBundleExecutable = (executablePath: string) =>
  executablePath.includes(".app/Contents/");

const isLaunchdSupervised = (parentPid: number, env: NodeJS.ProcessEnv) =>
  parentPid === 1 &&
  typeof env.XPC_SERVICE_NAME === "string" &&
  env.XPC_SERVICE_NAME.length > 0 &&
  env.XPC_SERVICE_NAME !== "0";

const isExecutableRegularFile = (info: FileSystem.File.Info) =>
  info.type === "File" && (info.mode & 0o111) !== 0;

const sameIdentity = (a: FileSystem.File.Info, b: FileSystem.File.Info) =>
  a.dev === b.dev && Option.isSome(a.ino) && Equal.equals(a.ino, b.ino);

const sameSnapshot = (a: FileSystem.File.Info, b: FileSystem.File.Info) =>
  sameIdentity(a, b) &&
  Equal.equals(a.size, b.size) &&
  Option.getOrUndefined(a.mtime)?.getTime() === Option.getOrUndefined(b.mtime)?.getTime();

// Replacing a macOS .app via ShipIt leaves an older launchd-managed server on a deleted binary,
// causing tccd proc_pidpath_audittoken ENOENT floods into sandboxd.
const awaitAppBundleReplacement = Effect.fn("appBundleWatch.awaitAppBundleReplacement")(function* (
  options?: AppBundleWatchOptions,
): Effect.fn.Return<void, never, FileSystem.FileSystem> {
  const platform = yield* HostProcess.Platform;
  const executablePath = yield* HostProcess.ExecutablePath;
  const env = yield* HostProcess.Environment;
  if (
    platform !== "darwin" ||
    !isMacAppBundleExecutable(executablePath) ||
    env[SERVICE_LAUNCHER_CONTEXT_ENV] !== undefined
  ) {
    return yield* Effect.never;
  }

  const fs = yield* FileSystem.FileSystem;
  const initial = yield* fs.stat(executablePath).pipe(Effect.option);
  if (Option.isNone(initial) || Option.isNone(initial.value.ino)) {
    return yield* Effect.never;
  }

  const supervised = isLaunchdSupervised(options?.parentPid ?? startupParentPid, env);
  const pollInterval = options?.pollInterval ?? DEFAULT_POLL_INTERVAL;
  const settleInterval = options?.settleInterval ?? DEFAULT_SETTLE_INTERVAL;

  let pending: FileSystem.File.Info | undefined;
  while (true) {
    yield* Effect.sleep(pending === undefined ? pollInterval : settleInterval);
    const current = yield* fs.stat(executablePath).pipe(Effect.option);
    if (Option.isNone(current) || !isExecutableRegularFile(current.value)) {
      pending = undefined;
      continue;
    }
    if (sameIdentity(initial.value, current.value)) {
      pending = undefined;
      continue;
    }
    if (pending === undefined || !sameSnapshot(pending, current.value)) {
      pending = current.value;
      continue;
    }
    if (!supervised) {
      yield* Effect.logWarning(
        "app bundle executable was replaced on disk; restart this server to load the updated binary and avoid macOS TCC errors",
        { executablePath },
      );
      return yield* Effect.never;
    }
    yield* Effect.logWarning(
      "app bundle executable was replaced on disk; shutting down so launchd restarts on the updated binary",
      { executablePath, xpcServiceName: env.XPC_SERVICE_NAME },
    );
    return;
  }
});

/**
 * Watches a macOS `.app/Contents/` server executable for in-place bundle replacement and triggers
 * clean shutdown (exit 0 via `SIGTERM` in `binCli.ts`) when supervised by `launchd`.
 */
export const stopOnAppBundleUpdate = <A, E, R>(
  run: Effect.Effect<A, E, R>,
  options?: AppBundleWatchOptions,
) =>
  Effect.raceFirst(
    run,
    awaitAppBundleReplacement(options).pipe(
      Effect.andThen(
        Effect.forkDetach(
          Effect.sleep(options?.shutdownGrace ?? DEFAULT_SHUTDOWN_GRACE).pipe(
            Effect.andThen(
              Effect.logWarning("server shutdown timed out after app bundle replacement"),
            ),
            Effect.andThen(Effect.sync(options?.exit ?? (() => process.exit(1)))),
          ),
        ),
      ),
      Effect.andThen(Effect.sync(options?.requestShutdown ?? (() => void process.emit("SIGTERM")))),
      Effect.andThen(Effect.interrupt),
    ),
  );
