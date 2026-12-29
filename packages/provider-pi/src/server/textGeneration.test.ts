import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelSelection } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import { makePiTextGeneration } from "./textGeneration.ts";

const decodeJsonLine = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonLine = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const makeFakePi = (
  reply: string,
  setModelError?: string,
  turnEvents: ReadonlyArray<Record<string, unknown>> = [],
  models?: ReadonlyArray<Record<string, unknown>>,
  version = "0.84.3",
  thinkingError?: string,
) =>
  Effect.gen(function* () {
    const stdout = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const received: Array<Record<string, unknown>> = [];
    const emit = (record: Record<string, unknown>) =>
      Queue.offer(stdout, new TextEncoder().encode(`${encodeJsonLine(record)}\n`));
    let buffered = "";
    const onStdin = (chunk: Uint8Array) =>
      Effect.gen(function* () {
        buffered += new TextDecoder().decode(chunk);
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";
        for (const line of lines.filter((candidate) => candidate.length > 0)) {
          const record = decodeJsonLine(line) as Record<string, unknown>;
          received.push(record);
          const response = { type: "response", id: record["id"], command: record["type"] };
          if (record["type"] === "prompt") {
            yield* emit({ ...response, success: true });
            for (const event of turnEvents) yield* emit(event);
            yield* emit({ type: "agent_settled" });
          } else if (record["type"] === "get_last_assistant_text") {
            yield* emit({ ...response, success: true, data: { text: reply } });
          } else if (record["type"] === "get_available_models" && models !== undefined) {
            yield* emit({ ...response, success: true, data: { models } });
          } else if (record["type"] === "set_model" && setModelError !== undefined) {
            yield* emit({ ...response, success: false, error: setModelError });
          } else if (record["type"] === "set_thinking_level" && thinkingError !== undefined) {
            yield* emit({ ...response, success: false, error: thinkingError });
          } else {
            yield* emit({ ...response, success: true });
          }
        }
      });
    const spawner = ChildProcessSpawner.make((command) => {
      const versionProbe =
        ChildProcess.isStandardCommand(command) && command.args.includes("--version");
      return Effect.succeed(
        ChildProcessSpawner.makeHandle({
          // Outside the valid pid range, so PiRpc's process-group kill never lands.
          pid: ChildProcessSpawner.ProcessId(999_999_999),
          exitCode: versionProbe ? Effect.succeed(ChildProcessSpawner.ExitCode(0)) : Effect.never,
          exitStatus: versionProbe
            ? Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) })
            : Effect.never,
          isRunning: Effect.succeed(true),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.forEach(onStdin),
          stdout: versionProbe
            ? Stream.make(new TextEncoder().encode(version))
            : Stream.fromQueue(stdout),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      );
    });
    return { spawner, received };
  });

it.effect("runs Pi offline, since the process is stopped as soon as it answers", () =>
  Effect.gen(function* () {
    const pi = yield* makeFakePi(JSON.stringify({ subject: "Update README", body: "" }));
    const launches: Array<ReadonlyArray<string>> = [];
    const spawner = ChildProcessSpawner.make((command) => {
      if (ChildProcess.isStandardCommand(command)) launches.push(command.args.map(String));
      return pi.spawner.spawn(command);
    });
    const textGeneration = yield* makePiTextGeneration(
      { enabled: true, binaryPath: "pi", launchArgs: "", toolProfile: "auto", customModels: [] },
      {},
    ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

    const result = yield* textGeneration.generateCommitMessage({
      cwd: process.cwd(),
      branch: "main",
      stagedSummary: "M README.md",
      stagedPatch: "diff --git a/README.md b/README.md",
      modelSelection: createModelSelection(ProviderInstanceId.make("pi"), "default"),
    });

    assert.equal(result.subject, "Update README");
    assert.deepEqual(
      launches.map((args) => args.filter((arg) => arg === "--offline")),
      [["--offline"]],
    );
  }),
);

it.effect("borrows a background gateway credential for the run and loads only its extension", () =>
  Effect.gen(function* () {
    const pi = yield* makeFakePi(JSON.stringify({ subject: "Update README", body: "" }));
    const launches: Array<{ args: ReadonlyArray<string>; env: unknown }> = [];
    const spawner = ChildProcessSpawner.make((command) => {
      if (ChildProcess.isStandardCommand(command)) {
        launches.push({ args: command.args.map(String), env: command.options.env });
      }
      return pi.spawner.spawn(command);
    });
    let released = false;
    const textGeneration = yield* makePiTextGeneration(
      {
        enabled: true,
        binaryPath: "pi",
        launchArgs: "-e /user/extension.ts",
        toolProfile: "auto",
        customModels: [],
      },
      {},
      undefined,
      {
        forSession: () => Effect.undefined,
        forBackground: Effect.acquireRelease(
          Effect.succeed({
            server: { serverId: "rtx", displayName: "rtx", models: [{ id: "GLM" }] },
            credential: { serverId: "rtx", baseUrl: "http://t3/inference/rtx/v1", token: "bg" },
            extensionPath: "/cache/pi-t3-gateway-extension.ts",
          }),
          () =>
            Effect.sync(() => {
              released = true;
            }),
        ),
      },
    ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

    yield* textGeneration.generateCommitMessage({
      cwd: process.cwd(),
      branch: "main",
      stagedSummary: "M README.md",
      stagedPatch: "diff --git a/README.md b/README.md",
      modelSelection: createModelSelection(ProviderInstanceId.make("pi"), "t3-rtx/GLM"),
    });

    const launch = launches[0]!;
    assert.deepEqual(launch.args.slice(-4), [
      "--no-extensions",
      "--no-tools",
      "--extension",
      "/cache/pi-t3-gateway-extension.ts",
    ]);
    assert.notInclude(launch.args, "/user/extension.ts");
    assert.include(launch.env as Record<string, string>, { T3_GATEWAY_TOKEN: "bg" });
    assert.isTrue(released);
  }),
);

const failedTurnWith = (errorMessage: string) => ({
  type: "message_end",
  message: { role: "assistant", stopReason: "error", errorMessage },
});

const failedTurn = failedTurnWith(
  '401: {"error":{"message":"Incorrect API key provided: sk-test-SECRET123"}}',
);

const generateCommitMessage = (turnEvents: ReadonlyArray<Record<string, unknown>>, reply = "") =>
  Effect.gen(function* () {
    const pi = yield* makeFakePi(reply, undefined, turnEvents);
    const textGeneration = yield* makePiTextGeneration(
      { enabled: true, binaryPath: "pi", launchArgs: "", toolProfile: "auto", customModels: [] },
      {},
    ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, pi.spawner));
    return yield* textGeneration.generateCommitMessage({
      cwd: process.cwd(),
      branch: "main",
      stagedSummary: "M README.md",
      stagedPatch: "diff --git a/README.md b/README.md",
      modelSelection: createModelSelection(ProviderInstanceId.make("pi"), "default"),
    });
  });

it.effect("keeps Pi's raw error text out of the error", () =>
  Effect.gen(function* () {
    const error = yield* generateCommitMessage([
      failedTurnWith("Invalid API key sk-test-SECRET123"),
    ]).pipe(Effect.flip);

    assert.equal(error.detail, "Pi could not generate text: the model provider reported an error.");
    assert.notInclude(error.message, "SECRET123");
  }),
);

it.effect("keeps the reply when Pi answers after a failed attempt", () =>
  Effect.gen(function* () {
    const result = yield* generateCommitMessage(
      [failedTurn, { type: "message_end", message: { role: "assistant", stopReason: "stop" } }],
      JSON.stringify({ subject: "Update README", body: "" }),
    );

    assert.equal(result.subject, "Update README");
  }),
);

it.effect.each([
  { model: "demo/demo-model", thinking: "off", expected: "off", version: "0.84.3" },
  { model: "demo/demo-model", thinking: undefined, expected: undefined, version: "0.84.3" },
])(
  "handles thinking=$thinking for $model on Pi $version",
  ({ model, thinking, expected, version }) =>
    Effect.gen(function* () {
      const pi = yield* makeFakePi(
        JSON.stringify({ subject: "Update README", body: "" }),
        undefined,
        [],
        undefined,
        version,
      );
      const textGeneration = yield* makePiTextGeneration(
        { enabled: true, binaryPath: "pi", launchArgs: "", toolProfile: "auto", customModels: [] },
        {},
        (_driver, detected) =>
          Effect.succeed(
            detected === "0.84.2"
              ? {
                  status: "broken" as const,
                  message: null,
                  recommendedVersion: null,
                  recommendedRange: ">=1.0.0",
                }
              : undefined,
          ),
      ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, pi.spawner));

      const generation = textGeneration.generateCommitMessage({
        cwd: process.cwd(),
        branch: "main",
        stagedSummary: "M README.md",
        stagedPatch: "diff --git a/README.md b/README.md",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("pi"),
          model,
          thinking === undefined ? [] : [{ id: "thinking", value: thinking }],
        ),
      });
      if (version === "0.84.2") {
        const error = yield* generation.pipe(Effect.flip);
        assert.include(error.detail, "Pi 0.84.2 does not work");
        assert.deepEqual(pi.received, []);
        return;
      }
      const result = yield* generation;

      assert.equal(result.subject, "Update README");
      assert.deepEqual(
        pi.received.map((record) => record["type"]),
        [
          ...(model === "default" ? [] : ["get_available_models", "set_model"]),
          ...(expected === undefined ? [] : ["set_thinking_level"]),
          "prompt",
          "get_last_assistant_text",
        ],
      );
      assert.equal(
        pi.received.find((record) => record["type"] === "set_thinking_level")?.["level"],
        expected,
      );
    }),
);

const BROKEN_PI_ADVISORY = {
  status: "broken" as const,
  message: null,
  recommendedVersion: null,
  recommendedRange: ">=1.0.0",
};

const basePiSettings = {
  enabled: true,
  binaryPath: "pi",
  launchArgs: "",
  toolProfile: "auto" as const,
  customModels: [],
};

const commitInput = (thinking = "low") => ({
  cwd: process.cwd(),
  branch: "main",
  stagedSummary: "M README.md",
  stagedPatch: "diff --git a/README.md b/README.md",
  modelSelection: createModelSelection(ProviderInstanceId.make("pi"), "default", [
    { id: "thinking", value: thinking },
  ]),
});

it.effect("reuses getCachedVersion and skips spawning `pi --version`", () =>
  Effect.gen(function* () {
    const pi = yield* makeFakePi(JSON.stringify({ subject: "Update README", body: "" }));
    const versionSpawns: Array<ReadonlyArray<string>> = [];
    const spawner = ChildProcessSpawner.make((command) => {
      if (ChildProcess.isStandardCommand(command) && command.args.includes("--version")) {
        versionSpawns.push(command.args.map(String));
      }
      return pi.spawner.spawn(command);
    });
    const textGeneration = yield* makePiTextGeneration(
      basePiSettings,
      {},
      (_driver, detected) => Effect.succeed(detected === "0.84.2" ? BROKEN_PI_ADVISORY : undefined),
      undefined,
      { getCachedVersion: Effect.succeed("1.12.0") },
    ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

    const result = yield* textGeneration.generateCommitMessage(commitInput());
    assert.equal(result.subject, "Update README");
    assert.deepEqual(versionSpawns, []);

    const brokenPi = yield* makeFakePi(JSON.stringify({ subject: "Nope", body: "" }));
    const brokenSpawns: Array<ReadonlyArray<string>> = [];
    const brokenSpawner = ChildProcessSpawner.make((command) => {
      if (ChildProcess.isStandardCommand(command)) brokenSpawns.push(command.args.map(String));
      return brokenPi.spawner.spawn(command);
    });
    const brokenGen = yield* makePiTextGeneration(
      basePiSettings,
      {},
      (_driver, detected) => Effect.succeed(detected === "0.84.2" ? BROKEN_PI_ADVISORY : undefined),
      undefined,
      { getCachedVersion: Effect.succeed("0.84.2") },
    ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, brokenSpawner));

    const error = yield* brokenGen.generateCommitMessage(commitInput()).pipe(Effect.flip);
    assert.include(error.detail, "Pi 0.84.2 does not work");
    assert.deepEqual(brokenSpawns, []);
  }),
);

it.effect("re-probes when getCachedVersion transitions from compatible to null", () =>
  Effect.gen(function* () {
    let snapshotVersion: string | null = "1.12.0";
    const pi = yield* makeFakePi(
      JSON.stringify({ subject: "Update README", body: "" }),
      undefined,
      [],
      undefined,
      "0.84.2",
    );
    const versionSpawns: Array<ReadonlyArray<string>> = [];
    const spawner = ChildProcessSpawner.make((command) => {
      if (ChildProcess.isStandardCommand(command) && command.args.includes("--version")) {
        versionSpawns.push(command.args.map(String));
      }
      return pi.spawner.spawn(command);
    });
    const textGeneration = yield* makePiTextGeneration(
      basePiSettings,
      {},
      (_driver, detected) => Effect.succeed(detected === "0.84.2" ? BROKEN_PI_ADVISORY : undefined),
      undefined,
      { getCachedVersion: Effect.sync(() => snapshotVersion) },
    ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

    const first = yield* textGeneration.generateCommitMessage(commitInput());
    assert.equal(first.subject, "Update README");
    assert.deepEqual(versionSpawns, []);

    snapshotVersion = null;
    const error = yield* textGeneration.generateCommitMessage(commitInput()).pipe(Effect.flip);
    assert.include(error.detail, "Pi 0.84.2 does not work");
    assert.equal(versionSpawns.length, 1);
  }),
);

it.effect("caches a probed compatible version and sets PI_SKIP_VERSION_CHECK=1", () =>
  Effect.gen(function* () {
    const pi = yield* makeFakePi(
      JSON.stringify({ subject: "Update README", body: "" }),
      undefined,
      [],
      undefined,
      "1.12.0",
    );
    const versionEnvs: Array<Record<string, unknown> | undefined> = [];
    const spawner = ChildProcessSpawner.make((command) => {
      if (ChildProcess.isStandardCommand(command) && command.args.includes("--version")) {
        versionEnvs.push(command.options.env);
      }
      return pi.spawner.spawn(command);
    });
    const textGeneration = yield* makePiTextGeneration(basePiSettings, {}).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

    assert.equal(
      (yield* textGeneration.generateCommitMessage(commitInput())).subject,
      "Update README",
    );
    assert.equal(
      (yield* textGeneration.generateCommitMessage(commitInput())).subject,
      "Update README",
    );
    assert.equal(versionEnvs.length, 1);
    assert.equal(versionEnvs[0]?.["PI_SKIP_VERSION_CHECK"], "1");
  }),
);

it.effect("reports non-zero `pi --version` exit distinctly", () =>
  Effect.gen(function* () {
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(999_999_999),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
          exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(1) }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.empty,
          stderr: Stream.make(new TextEncoder().encode("boom")),
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      ),
    );
    const textGeneration = yield* makePiTextGeneration(basePiSettings, {}).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

    const error = yield* textGeneration.generateCommitMessage(commitInput()).pipe(Effect.flip);
    assert.equal(error.detail, "Pi CLI failed while checking its version (`pi --version`).");
  }),
);

it.effect.each([
  { label: "default 10s timeout", env: {}, advance: "10 seconds" as const },
  {
    label: "T3CODE_PI_PROBE_TIMEOUT_MS override",
    env: { T3CODE_PI_PROBE_TIMEOUT_MS: "15000" },
    advance: "15 seconds" as const,
  },
])("times out `pi --version` using $label", ({ env, advance }) =>
  Effect.gen(function* () {
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(999_999_999),
          exitCode: Effect.never,
          exitStatus: Effect.never,
          isRunning: Effect.succeed(true),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.never,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      ),
    );
    const textGeneration = yield* makePiTextGeneration(basePiSettings, env).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const fiber = yield* textGeneration
      .generateCommitMessage(commitInput())
      .pipe(Effect.flip, Effect.forkChild);
    if (advance === "15 seconds") {
      yield* TestClock.adjust("10 seconds");
      assert.isUndefined(fiber.pollUnsafe());
      yield* TestClock.adjust("5 seconds");
    } else {
      yield* TestClock.adjust(advance);
    }
    const error = yield* Fiber.join(fiber);
    assert.equal(error.detail, "Timed out while checking the Pi version (`pi --version`).");
  }),
);
