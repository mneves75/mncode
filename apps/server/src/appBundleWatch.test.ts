import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";

import { stopOnAppBundleUpdate } from "./appBundleWatch.ts";
import { SERVICE_LAUNCHER_CONTEXT_ENV } from "./cloud/serviceProtocol.ts";

const APP_EXECUTABLE = "/Applications/mncode.app/Contents/Resources/bun-server/mncode-server";

const fileInfo = (ino: bigint, size = 10, mtimeMs = 1_000, mode = 0o755): FileSystem.File.Info => ({
  type: "File",
  mtime: Option.some(DateTime.toDateUtc(DateTime.makeUnsafe(mtimeMs))),
  atime: Option.none(),
  birthtime: Option.none(),
  dev: 1n,
  ino: Option.some(ino),
  mode,
  nlink: Option.none(),
  uid: Option.none(),
  gid: Option.none(),
  rdev: Option.none(),
  size: ByteSize.bytes(size),
  blksize: Option.none(),
  blocks: Option.none(),
});

const missingError = () =>
  PlatformError.systemError({
    _tag: "NotFound",
    module: "FileSystem",
    method: "stat",
  });

const makeLayer = (input: {
  readonly platform?: NodeJS.Platform;
  readonly executablePath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly readStat: () => FileSystem.File.Info | undefined;
}) =>
  Layer.mergeAll(
    Layer.succeed(HostProcess.Platform, input.platform ?? "darwin"),
    Layer.succeed(HostProcess.ExecutablePath, input.executablePath ?? APP_EXECUTABLE),
    Layer.succeed(HostProcess.Environment, input.env ?? { XPC_SERVICE_NAME: "com.example.mncode" }),
    Layer.succeed(
      FileSystem.FileSystem,
      FileSystem.makeNoop({
        stat: () => {
          const info = input.readStat();
          return info === undefined ? Effect.fail(missingError()) : Effect.succeed(info);
        },
      }),
    ),
  );

it.effect("waits for replacement to settle, requests shutdown, and exits if cleanup hangs", () =>
  Effect.gen(function* () {
    let current: FileSystem.File.Info | undefined = fileInfo(100n, 10, 1_000);
    let shutdowns = 0;
    let exits = 0;
    const cleanupDone = yield* Deferred.make<void>();
    const stuckCleanup = Effect.never.pipe(Effect.onInterrupt(() => Deferred.await(cleanupDone)));

    let interruptOuter = () => {};
    const fiber = yield* Effect.forkChild(
      stopOnAppBundleUpdate(stuckCleanup, {
        parentPid: 1,
        pollInterval: "5 seconds",
        settleInterval: "2 seconds",
        shutdownGrace: "5 seconds",
        requestShutdown: () => {
          shutdowns++;
          interruptOuter();
        },
        exit: () => void exits++,
      }).pipe(Effect.provide(makeLayer({ readStat: () => current }))),
    );
    interruptOuter = () => {
      fiber.interruptUnsafe();
    };

    yield* Effect.yieldNow;
    current = undefined;
    yield* TestClock.adjust("5 seconds");
    assert.strictEqual(shutdowns, 0);

    current = fileInfo(200n, 10, 2_000);
    yield* TestClock.adjust("5 seconds");
    assert.strictEqual(shutdowns, 0);

    yield* TestClock.adjust("2 seconds");
    assert.strictEqual(shutdowns, 1);
    assert.strictEqual(exits, 0);

    yield* TestClock.adjust("4 seconds");
    assert.strictEqual(exits, 0);
    yield* TestClock.adjust("1 second");
    assert.strictEqual(exits, 1);

    yield* Deferred.succeed(cleanupDone, undefined);
    yield* Fiber.await(fiber);
  }),
);

it.effect("does not restart unsupervised, service-launcher-managed, or non-bundle servers", () =>
  Effect.gen(function* () {
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly platform?: NodeJS.Platform;
      readonly executablePath?: string;
      readonly env?: NodeJS.ProcessEnv;
      readonly parentPid: number;
    }> = [
      {
        name: "non-init parent",
        parentPid: 4200,
        env: { XPC_SERVICE_NAME: "com.example.mncode" },
      },
      {
        name: "XPC_SERVICE_NAME=0",
        parentPid: 1,
        env: { XPC_SERVICE_NAME: "0" },
      },
      {
        name: "service-launcher managed",
        parentPid: 1,
        env: {
          XPC_SERVICE_NAME: "com.example.mncode",
          [SERVICE_LAUNCHER_CONTEXT_ENV]: "{}",
        },
      },
      {
        name: "non-app-bundle binary",
        parentPid: 1,
        executablePath: "/usr/local/bin/mncode",
        env: { XPC_SERVICE_NAME: "com.example.mncode" },
      },
      {
        name: "linux platform",
        parentPid: 1,
        platform: "linux",
        env: { XPC_SERVICE_NAME: "com.example.mncode" },
      },
    ];

    for (const testCase of cases) {
      let current: FileSystem.File.Info | undefined = fileInfo(100n, 10, 1_000);
      let shutdowns = 0;
      const done = yield* Deferred.make<void>();
      const fiber = yield* Effect.forkChild(
        stopOnAppBundleUpdate(Deferred.await(done), {
          parentPid: testCase.parentPid,
          pollInterval: "5 seconds",
          settleInterval: "2 seconds",
          requestShutdown: () => void shutdowns++,
        }).pipe(
          Effect.provide(
            makeLayer({
              ...(testCase.platform === undefined ? {} : { platform: testCase.platform }),
              ...(testCase.executablePath === undefined
                ? {}
                : { executablePath: testCase.executablePath }),
              ...(testCase.env === undefined ? {} : { env: testCase.env }),
              readStat: () => current,
            }),
          ),
        ),
      );
      yield* Effect.yieldNow;
      current = fileInfo(200n, 20, 2_000);
      yield* TestClock.adjust("5 seconds");
      yield* TestClock.adjust("2 seconds");
      yield* TestClock.adjust("5 seconds");
      assert.strictEqual(shutdowns, 0, testCase.name);
      yield* Deferred.succeed(done, undefined);
      yield* Fiber.await(fiber);
    }
  }),
);
