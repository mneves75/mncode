import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import {
  makeMessage,
  makeProviderThread,
  makeRun,
  makeThread,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as PromptSuggestionFallbackService from "./PromptSuggestionFallbackService.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

const now = DateTime.makeUnsafe("2026-12-29T00:00:01.000Z");
const projectId = ProjectId.make("project:prompt-suggestion-fallback");
const titleModel = {
  instanceId: ProviderInstanceId.make("claude"),
  model: "claude-haiku-4-5",
  options: [{ id: "reasoningEffort", value: "low" }],
} as const;

interface FixtureState {
  readonly thread: OrchestrationV2AppThread;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
}

const makeHarness = (options: {
  readonly state: FixtureState;
  readonly settings?: Partial<ServerSettings>;
  readonly nativeRuns?: ReadonlySet<string>;
  readonly onGenerate?: (
    input: TextGeneration.PromptSuggestionGenerationInput,
  ) => Effect.Effect<TextGeneration.PromptSuggestionGenerationResult>;
}) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const generateCalls: Array<TextGeneration.PromptSuggestionGenerationInput> = [];
    const published: Array<{
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly text: string;
      readonly onlyIfMissing?: boolean;
    }> = [];
    const nativeRuns = new Set(options.nativeRuns ?? []);
    const latestState = options.state;

    const layer = Layer.mergeAll(
      Layer.succeed(Orchestrator.OrchestratorV2, {
        streamDomainEvents: Stream.fromQueue(events),
      } as unknown as Orchestrator.OrchestratorV2["Service"]),
      Layer.succeed(ProviderSessionManager.ProviderSessionManagerV2, {
        hasNativePromptSuggestion: (threadId, runId) =>
          Effect.sync(() => nativeRuns.has(`${threadId}\0${runId}`)),
        publishPromptSuggestion: (input) =>
          Effect.sync(() => {
            if (input.onlyIfMissing && nativeRuns.has(`${input.threadId}\0${input.runId}`)) {
              return;
            }
            published.push(input);
          }),
      } as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
      Layer.succeed(ProjectionStore.ProjectionStoreV2, {
        getThreadRecords: () =>
          Effect.sync(() => ({
            thread: latestState.thread,
            messages: latestState.messages,
            runs: latestState.runs,
            providerThreads: latestState.providerThreads,
          })),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
      Layer.succeed(ProjectStore.ProjectStoreV2, {
        get: () =>
          Effect.succeedSome({
            id: projectId,
            title: "mncode",
            workspaceRoot: "/repo",
            defaultModelSelection: titleModel,
            scripts: [],
            createdAt: "2026-12-29T00:00:00.000Z",
            updatedAt: "2026-12-29T00:00:00.000Z",
            deletedAt: null,
          }),
      } as unknown as ProjectStore.ProjectStoreV2["Service"]),
      ServerSettingsService.layerTest({
        ...DEFAULT_SERVER_SETTINGS,
        promptSuggestionsEnabled: true,
        textGenerationModelSelection: titleModel,
        ...options.settings,
      }),
      Layer.succeed(TextGeneration.TextGeneration, {
        generatePromptSuggestion: (input: TextGeneration.PromptSuggestionGenerationInput) => {
          generateCalls.push(input);
          return options.onGenerate
            ? options.onGenerate(input)
            : Effect.succeed({ suggestion: "Run the tests next" });
        },
      } as unknown as TextGeneration.TextGeneration["Service"]),
      Layer.succeed(ProviderAdapterRegistry.ProviderAdapterRegistryV2, {
        get: () => Effect.die("unused"),
        list: () => Effect.succeed([]),
        getMetadata: (instanceId) =>
          Effect.succeed({
            driver: ProviderDriverKind.make(String(instanceId)),
            continuationKey: String(instanceId),
            enabled: true,
            capabilities: {} as never,
          }),
      } satisfies ProviderAdapterRegistry.ProviderAdapterRegistryV2Shape),
      FileSystem.layerNoop({ exists: () => Effect.succeed(true) }),
    );

    yield* PromptSuggestionFallbackService.makeReactor.pipe(Effect.provide(layer));

    const emitRun = (run: OrchestrationV2Run) =>
      Queue.offer(events, {
        id: EventId.make(`event:${run.id}:${run.status}`),
        type: "run.updated",
        threadId: run.threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: run,
      });

    const drain = Effect.gen(function* () {
      for (let i = 0; i < 6; i += 1) {
        yield* Effect.yieldNow;
      }
    });

    return { generateCalls, published, nativeRuns, emitRun, drain };
  });

const baseFixture = (
  driver: string,
  runOverrides: Partial<OrchestrationV2Run> = {},
  messageOverrides: Partial<OrchestrationV2ConversationMessage> = {},
  threadOverrides: Partial<OrchestrationV2AppThread> = {},
): FixtureState => {
  const threadId = ThreadId.make(`thread:${driver}`);
  const runId = RunId.make(`run:${driver}`);
  const providerThreadId = ProviderThreadId.make(`pt:${driver}`);
  const userMessageId = MessageId.make(`msg:user:${driver}`);
  const assistantMessageId = MessageId.make(`msg:assistant:${driver}`);
  const instanceId = ProviderInstanceId.make(driver);
  const thread = makeThread(threadId, now, {
    projectId,
    providerInstanceId: instanceId,
    ...threadOverrides,
  });
  const providerThread = makeProviderThread(threadId, providerThreadId, now, {
    driver: ProviderDriverKind.make(driver),
    providerInstanceId: instanceId,
  });
  const run = makeRun(threadId, runId, now, {
    ordinal: 1,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "agent-model" },
    providerThreadId,
    userMessageId,
    status: "completed",
    completedAt: now,
    ...runOverrides,
  });
  const userMessage = makeMessage(threadId, userMessageId, now, {
    runId,
    role: "user",
    text: "Fix the failing build",
    createdBy: "user",
    creationSource: "web",
    ...messageOverrides,
  });
  const assistantMessage = makeMessage(threadId, assistantMessageId, now, {
    runId,
    role: "assistant",
    text: "Fixed the import error.",
    createdBy: "agent",
    creationSource: "server",
  });
  return {
    thread,
    runs: [run],
    messages: [userMessage, assistantMessage],
    providerThreads: [providerThread],
  };
};

describe("PromptSuggestionFallbackService", () => {
  it.effect(
    "generates suggestions for non-native providers using textGenerationModelSelection",
    () =>
      Effect.gen(function* () {
        const done = yield* Deferred.make<void>();
        const state = baseFixture("cursor");
        const harness = yield* makeHarness({
          state,
          onGenerate: () =>
            Deferred.succeed(done, undefined).pipe(Effect.as({ suggestion: "Run the tests next" })),
        });
        yield* harness.emitRun(state.runs[0]!);
        yield* Deferred.await(done);
        yield* harness.drain;
        assert.strictEqual(harness.generateCalls.length, 1);
        assert.deepStrictEqual(harness.generateCalls[0]?.modelSelection, titleModel);
        assert.strictEqual(harness.published.length, 1);
        assert.deepStrictEqual(harness.published[0], {
          threadId: state.thread.id,
          runId: state.runs[0]!.id,
          text: "Run the tests next",
          onlyIfMissing: true,
        });
      }).pipe(Effect.scoped),
  );

  it.effect("skips fallback for native providers (codex, claudeAgent, pi)", () =>
    Effect.gen(function* () {
      for (const driver of ["codex", "claudeAgent", "pi"]) {
        const state = baseFixture(driver);
        const harness = yield* makeHarness({ state });
        yield* harness.emitRun(state.runs[0]!);
        yield* harness.drain;
        assert.strictEqual(harness.generateCalls.length, 0, driver);
        assert.strictEqual(harness.published.length, 0, driver);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("uses fallback for ACP providers only when no native suggestion arrived", () =>
    Effect.gen(function* () {
      const withNative = baseFixture("antigravity");
      const nativeHarness = yield* makeHarness({
        state: withNative,
        nativeRuns: new Set([`${withNative.thread.id}\0${withNative.runs[0]!.id}`]),
      });
      yield* nativeHarness.emitRun(withNative.runs[0]!);
      yield* nativeHarness.drain;
      assert.strictEqual(nativeHarness.generateCalls.length, 0);

      const done = yield* Deferred.make<void>();
      const withoutNative = baseFixture("kiro");
      const fallbackHarness = yield* makeHarness({
        state: withoutNative,
        onGenerate: () =>
          Deferred.succeed(done, undefined).pipe(Effect.as({ suggestion: "Check edge cases" })),
      });
      yield* fallbackHarness.emitRun(withoutNative.runs[0]!);
      yield* Deferred.await(done);
      yield* fallbackHarness.drain;
      assert.strictEqual(fallbackHarness.generateCalls.length, 1);
      assert.strictEqual(fallbackHarness.published[0]?.text, "Check edge cases");
    }).pipe(Effect.scoped),
  );

  it.effect("skips fallback when disabled or for ineligible runs", () =>
    Effect.gen(function* () {
      const disabledState = baseFixture("opencode");
      const disabledHarness = yield* makeHarness({
        state: disabledState,
        settings: { promptSuggestionsEnabled: false },
      });
      yield* disabledHarness.emitRun(disabledState.runs[0]!);
      yield* disabledHarness.drain;
      assert.strictEqual(disabledHarness.generateCalls.length, 0);

      const cases = [
        baseFixture("opencode", {}, { scheduledTaskId: ScheduledTaskId.make("task:1") }),
        baseFixture("opencode", {}, { createdBy: "agent", creationSource: "server" }),
        baseFixture("opencode", { usageLimitContinuationOfRunId: RunId.make("run:prev") }),
        baseFixture(
          "opencode",
          {},
          {},
          {
            lineage: {
              parentThreadId: ThreadId.make("parent"),
              relationshipToParent: "subagent",
              rootThreadId: ThreadId.make("parent"),
            },
          },
        ),
      ];
      for (const state of cases) {
        const harness = yield* makeHarness({ state });
        yield* harness.emitRun(state.runs[0]!);
        yield* harness.drain;
        assert.strictEqual(harness.generateCalls.length, 0);
      }
    }).pipe(Effect.scoped),
  );

  it.effect(
    "interrupts in-flight fallback on new active run and respects late native arrivals",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const gate = yield* Deferred.make<void>();
        const state = baseFixture("cursor");
        const harness = yield* makeHarness({
          state,
          onGenerate: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(gate)),
              Effect.as({ suggestion: "Stale suggestion" }),
            ),
        });
        yield* harness.emitRun(state.runs[0]!);
        yield* Deferred.await(started);
        yield* harness.emitRun({
          ...state.runs[0]!,
          id: RunId.make("run:next"),
          ordinal: 2,
          status: "running",
        });
        yield* harness.drain;
        yield* Deferred.succeed(gate, undefined);
        yield* harness.drain;
        assert.strictEqual(harness.published.length, 0);

        const nativeStarted = yield* Deferred.make<void>();
        const nativeGate = yield* Deferred.make<void>();
        const acpState = baseFixture("acpRegistry");
        const acpHarness = yield* makeHarness({
          state: acpState,
          onGenerate: () =>
            Deferred.succeed(nativeStarted, undefined).pipe(
              Effect.andThen(Deferred.await(nativeGate)),
              Effect.as({ suggestion: "Fallback suggestion" }),
            ),
        });
        yield* acpHarness.emitRun(acpState.runs[0]!);
        yield* Deferred.await(nativeStarted);
        acpHarness.nativeRuns.add(`${acpState.thread.id}\0${acpState.runs[0]!.id}`);
        yield* Deferred.succeed(nativeGate, undefined);
        yield* acpHarness.drain;
        assert.strictEqual(acpHarness.published.length, 0);
      }).pipe(Effect.scoped),
  );
});
