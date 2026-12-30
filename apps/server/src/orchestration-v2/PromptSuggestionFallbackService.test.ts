import { assert, describe, it } from "@effect/vitest";
import {
  CheckpointId,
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
import {
  DEFAULT_SERVER_SETTINGS,
  type ProjectSettingsOverrides,
  type ServerSettings,
} from "@t3tools/contracts/settings";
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

const t1 = DateTime.makeUnsafe("2026-12-29T00:00:01.000Z");
const t2 = DateTime.makeUnsafe("2026-12-29T00:00:02.000Z");
const t3 = DateTime.makeUnsafe("2026-12-29T00:00:03.000Z");
const projectId = ProjectId.make("project:prompt-suggestion-fallback");
const titleModel = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-haiku-4-5",
  options: [{ id: "reasoningEffort", value: "low" }],
} as const;
const projectTitleModel = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4-mini",
  options: [],
} as const;

interface FixtureState {
  thread: OrchestrationV2AppThread;
  runs: Array<OrchestrationV2Run>;
  messages: Array<OrchestrationV2ConversationMessage>;
  providerThreads: Array<OrchestrationV2ProviderThread>;
}

const makeHarness = (options: {
  readonly state: FixtureState;
  readonly settings?: Partial<ServerSettings>;
  readonly projectSettings?: ProjectSettingsOverrides;
  readonly nativeRuns?: ReadonlySet<string>;
  readonly onGenerate?: (
    input: TextGeneration.PromptSuggestionGenerationInput,
  ) => Effect.Effect<TextGeneration.PromptSuggestionGenerationResult>;
  readonly onPublish?: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly text: string;
    readonly onlyIfMissing?: boolean;
  }) => Effect.Effect<void>;
  readonly onClear?: (threadId: ThreadId) => Effect.Effect<void>;
  readonly onProjectionRead?: (
    callIndex: number,
    fields: ReadonlyArray<string>,
  ) => Effect.Effect<void>;
}) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<{
      readonly event: OrchestrationV2DomainEvent;
      readonly handled: Deferred.Deferred<void>;
    }>();
    const reactorKinds: Array<string> = [];
    const projectionCalls: Array<{
      readonly fields: ReadonlyArray<string>;
      readonly filter?: ProjectionStore.ProjectionRecordFilter;
    }> = [];
    const generateCalls: Array<TextGeneration.PromptSuggestionGenerationInput> = [];
    const published: Array<{
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly text: string;
      readonly onlyIfMissing?: boolean;
    }> = [];
    const cleared: Array<ThreadId> = [];
    const nativeRuns = new Set(options.nativeRuns ?? []);
    const state = options.state;
    const settingsRef = {
      value: {
        ...DEFAULT_SERVER_SETTINGS,
        promptSuggestionsEnabled: true,
        textGenerationModelSelection: titleModel,
        ...(options.projectSettings === undefined
          ? {}
          : {
              projectSettingsOverrides: {
                [projectId]: options.projectSettings,
              },
            }),
        ...options.settings,
      } as ServerSettings,
    };

    const layer = Layer.mergeAll(
      Layer.succeed(Orchestrator.OrchestratorV2, {
        streamDomainEvents: Stream.die("Expected streamReactorEvents('lifecycle')"),
        streamReactorEvents: (reactor: string) => {
          reactorKinds.push(reactor);
          return Stream.unwrap(
            Effect.sync(() => {
              let previous: Deferred.Deferred<void> | undefined;
              return Stream.fromEffectRepeat(
                Effect.gen(function* () {
                  if (previous !== undefined) yield* Deferred.succeed(previous, undefined);
                  const next = yield* Queue.take(events);
                  previous = next.handled;
                  return next.event;
                }),
              );
            }),
          );
        },
      } as unknown as Orchestrator.OrchestratorV2["Service"]),
      Layer.succeed(ProviderSessionManager.ProviderSessionManagerV2, {
        hasNativePromptSuggestion: (threadId, runId) =>
          Effect.sync(() => nativeRuns.has(`${threadId}\0${runId}`)),
        clearPromptSuggestion: (threadId) =>
          Effect.sync(() => {
            cleared.push(threadId);
            for (const key of nativeRuns) {
              if (key.startsWith(`${threadId}\0`)) nativeRuns.delete(key);
            }
          }).pipe(Effect.andThen(options.onClear ? options.onClear(threadId) : Effect.void)),
        publishPromptSuggestion: (input) =>
          Effect.sync(() => {
            if (input.onlyIfMissing && nativeRuns.has(`${input.threadId}\0${input.runId}`)) {
              return;
            }
            published.push(input);
          }).pipe(Effect.andThen(options.onPublish ? options.onPublish(input) : Effect.void)),
      } as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
      Layer.succeed(ProjectionStore.ProjectionStoreV2, {
        getThreadRecords: (
          _threadId: ThreadId,
          fields: ReadonlyArray<string>,
          filter?: ProjectionStore.ProjectionRecordFilter,
        ) =>
          Effect.gen(function* () {
            projectionCalls.push({
              fields: [...fields],
              ...(filter === undefined ? {} : { filter }),
            });
            const callIndex = projectionCalls.length;
            if (options.onProjectionRead) {
              yield* options.onProjectionRead(callIndex, fields);
            }
            const messages =
              filter?.messageRunIds === undefined
                ? state.messages
                : state.messages.filter(
                    (message) =>
                      message.runId !== null && filter.messageRunIds!.includes(message.runId),
                  );
            const filteredMessages =
              filter?.messageRoles === undefined
                ? messages
                : messages.filter((message) => filter.messageRoles!.includes(message.role));
            return {
              thread: state.thread,
              messages:
                filter?.recentMessageLimit === undefined
                  ? filteredMessages
                  : filteredMessages.slice(-filter.recentMessageLimit),
              runs: state.runs,
              providerThreads: state.providerThreads,
            };
          }),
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
      ServerSettingsService.layerTest(settingsRef.value),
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

    const emitEvent = (event: OrchestrationV2DomainEvent) =>
      Effect.gen(function* () {
        const handled = yield* Deferred.make<void>();
        yield* Queue.offer(events, { event, handled });
        yield* Deferred.await(handled);
      });

    const emitRun = (
      run: OrchestrationV2Run,
      type: "run.created" | "run.updated" = "run.updated",
      suffix: string = run.status,
    ) =>
      emitEvent({
        id: EventId.make(`event:${run.id}:${type}:${suffix}`),
        type,
        threadId: run.threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: t1,
        payload: run,
      });

    return {
      reactorKinds,
      projectionCalls,
      generateCalls,
      published,
      cleared,
      nativeRuns,
      emitEvent,
      emitRun,
    };
  });

const baseFixture = (
  driver: string,
  runOverrides: Partial<OrchestrationV2Run> = {},
  messageOverrides: Partial<OrchestrationV2ConversationMessage> = {},
  threadOverrides: Partial<OrchestrationV2AppThread> = {},
): FixtureState => {
  const threadId = ThreadId.make(`thread:${driver}`);
  const runId = RunId.make(`run:${driver}:1`);
  const providerThreadId = ProviderThreadId.make(`pt:${driver}`);
  const userMessageId = MessageId.make(`msg:user:${driver}:1`);
  const assistantMessageId = MessageId.make(`msg:assistant:${driver}:1`);
  const instanceId = ProviderInstanceId.make(driver);
  const thread = makeThread(threadId, t1, {
    projectId,
    providerInstanceId: instanceId,
    ...threadOverrides,
  });
  const providerThread = makeProviderThread(threadId, providerThreadId, t1, {
    driver: ProviderDriverKind.make(driver),
    providerInstanceId: instanceId,
  });
  const run = makeRun(threadId, runId, t1, {
    ordinal: 1,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "agent-model" },
    providerThreadId,
    userMessageId,
    status: "completed",
    startedAt: t1,
    completedAt: t1,
    ...runOverrides,
  });
  const userMessage = makeMessage(threadId, userMessageId, t1, {
    runId,
    role: "user",
    text: "Fix the failing build",
    createdBy: "user",
    creationSource: "web",
    ...messageOverrides,
  });
  const assistantMessage = makeMessage(threadId, assistantMessageId, t1, {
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
    "subscribes to lifecycle events and uses project textGenerationModelSelection override",
    () =>
      Effect.gen(function* () {
        const published = yield* Deferred.make<void>();
        const state = baseFixture("cursor");
        const harness = yield* makeHarness({
          state,
          projectSettings: { textGenerationModelSelection: projectTitleModel },
          onPublish: () => Deferred.succeed(published, undefined).pipe(Effect.asVoid),
        });
        yield* harness.emitRun(state.runs[0]!);
        yield* Deferred.await(published);
        assert.deepStrictEqual(harness.reactorKinds, ["lifecycle"]);
        assert.strictEqual(harness.generateCalls.length, 1);
        assert.deepStrictEqual(harness.generateCalls[0]?.modelSelection, projectTitleModel);
        assert.deepStrictEqual(harness.published, [
          {
            threadId: state.thread.id,
            runId: state.runs[0]!.id,
            text: "Run the tests next",
            onlyIfMissing: true,
          },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "deduplicates duplicate completed events for the same run both in-flight and after finish",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const secondStarted = yield* Deferred.make<void>();
        const gate = yield* Deferred.make<void>();
        const interrupted = yield* Deferred.make<void>();
        const published = yield* Deferred.make<void>();
        const state = baseFixture("cursor");
        const harness = yield* makeHarness({
          state,
          onGenerate: (input) =>
            input.conversation.includes("Now verify lint")
              ? Deferred.succeed(secondStarted, undefined).pipe(
                  Effect.as({ suggestion: "Run build next" }),
                )
              : Deferred.succeed(started, undefined).pipe(
                  Effect.andThen(Deferred.await(gate)),
                  Effect.as({ suggestion: "Run the tests next" }),
                  Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
                ),
          onPublish: () => Deferred.succeed(published, undefined).pipe(Effect.asVoid),
        });
        const firstRun = state.runs[0]!;
        yield* harness.emitRun(firstRun, "run.updated", "finalized");
        yield* Deferred.await(started);
        yield* harness.emitRun(
          { ...firstRun, checkpointId: CheckpointId.make("cp:1") },
          "run.updated",
          "checkpoint-inflight",
        );
        yield* Deferred.succeed(gate, undefined);
        yield* Deferred.await(published);
        assert.isFalse(yield* Deferred.isDone(interrupted));
        yield* harness.emitRun(
          { ...firstRun, checkpointId: CheckpointId.make("cp:1") },
          "run.updated",
          "checkpoint-after",
        );
        // Trigger a subsequent distinct run so its start proves the duplicate event was processed.
        const nextRunId = RunId.make("run:cursor:2");
        const nextUserMsgId = MessageId.make("msg:user:cursor:2");
        const nextRun = makeRun(state.thread.id, nextRunId, t2, {
          ordinal: 2,
          providerInstanceId: firstRun.providerInstanceId,
          modelSelection: firstRun.modelSelection,
          providerThreadId: firstRun.providerThreadId,
          userMessageId: nextUserMsgId,
          status: "completed",
          startedAt: t2,
          completedAt: t2,
        });
        state.runs.push(nextRun);
        state.messages.push(
          makeMessage(state.thread.id, nextUserMsgId, t2, {
            runId: nextRunId,
            role: "user",
            text: "Now verify lint",
            createdBy: "user",
            creationSource: "web",
          }),
        );
        yield* harness.emitRun(nextRun, "run.updated", "second-completed");
        yield* Deferred.await(secondStarted);
        assert.strictEqual(
          harness.generateCalls.filter((call) => !call.conversation.includes("Now verify lint"))
            .length,
          1,
        );
        assert.strictEqual(harness.generateCalls.length, 2);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "filters queued, cancelled-before-start, and rolled-back messages while keeping steers",
    () =>
      Effect.gen(function* () {
        const published = yield* Deferred.make<void>();
        const state = baseFixture("opencode");
        const threadId = state.thread.id;
        const instanceId = state.runs[0]!.providerInstanceId;
        const providerThreadId = state.runs[0]!.providerThreadId;
        const rolledBackRunId = RunId.make("run:opencode:rolled-back");
        const cancelledRunId = RunId.make("run:opencode:cancelled");
        const queuedRunId = RunId.make("run:opencode:queued");
        state.runs.push(
          makeRun(threadId, rolledBackRunId, t2, {
            ordinal: 2,
            providerInstanceId: instanceId,
            modelSelection: { instanceId, model: "agent-model" },
            providerThreadId,
            userMessageId: MessageId.make("msg:rolled-back"),
            status: "rolled_back",
            startedAt: t2,
            completedAt: t2,
          }),
          makeRun(threadId, cancelledRunId, t2, {
            ordinal: 3,
            providerInstanceId: instanceId,
            modelSelection: { instanceId, model: "agent-model" },
            providerThreadId,
            userMessageId: MessageId.make("msg:cancelled"),
            status: "cancelled",
            startedAt: null,
            completedAt: t2,
          }),
          makeRun(threadId, queuedRunId, t3, {
            ordinal: 4,
            providerInstanceId: instanceId,
            modelSelection: { instanceId, model: "agent-model" },
            providerThreadId,
            userMessageId: MessageId.make("msg:queued"),
            status: "queued",
            startedAt: null,
            completedAt: null,
          }),
        );
        state.messages.push(
          makeMessage(threadId, MessageId.make("msg:steer"), t1, {
            runId: state.runs[0]!.id,
            role: "user",
            text: "Also update the changelog",
            createdBy: "user",
            creationSource: "web",
          }),
          makeMessage(threadId, MessageId.make("msg:rolled-back"), t2, {
            runId: rolledBackRunId,
            role: "user",
            text: "REVERTED_PROMPT",
            createdBy: "user",
            creationSource: "web",
          }),
          makeMessage(threadId, MessageId.make("msg:cancelled"), t2, {
            runId: cancelledRunId,
            role: "user",
            text: "CANCELLED_BEFORE_START_PROMPT",
            createdBy: "user",
            creationSource: "web",
          }),
          makeMessage(threadId, MessageId.make("msg:queued"), t3, {
            runId: queuedRunId,
            role: "user",
            text: "QUEUED_FUTURE_PROMPT",
            createdBy: "user",
            creationSource: "web",
          }),
        );
        const harness = yield* makeHarness({
          state,
          onPublish: () => Deferred.succeed(published, undefined).pipe(Effect.asVoid),
        });
        yield* harness.emitRun(state.runs[0]!);
        yield* Deferred.await(published);
        assert.strictEqual(harness.generateCalls.length, 1);
        const conversation = harness.generateCalls[0]!.conversation;
        assert.include(conversation, "Fix the failing build");
        assert.include(conversation, "Also update the changelog");
        assert.notInclude(conversation, "REVERTED_PROMPT");
        assert.notInclude(conversation, "CANCELLED_BEFORE_START_PROMPT");
        assert.notInclude(conversation, "QUEUED_FUTURE_PROMPT");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "skips native drivers before reading projection history and gates ACP on native arrival",
    () =>
      Effect.gen(function* () {
        for (const driver of ["codex", "claudeAgent", "pi"]) {
          const state = baseFixture(driver);
          const harness = yield* makeHarness({ state });
          yield* harness.emitRun(state.runs[0]!);
          assert.strictEqual(harness.projectionCalls.length, 0, driver);
          assert.strictEqual(harness.generateCalls.length, 0, driver);
        }

        const withNative = baseFixture("antigravity");
        const nativeHarness = yield* makeHarness({
          state: withNative,
          nativeRuns: new Set([`${withNative.thread.id}\0${withNative.runs[0]!.id}`]),
        });
        yield* nativeHarness.emitRun(withNative.runs[0]!);
        assert.strictEqual(nativeHarness.projectionCalls.length, 0);
        assert.strictEqual(nativeHarness.generateCalls.length, 0);

        const published = yield* Deferred.make<void>();
        const withoutNative = baseFixture("kiro");
        const fallbackHarness = yield* makeHarness({
          state: withoutNative,
          onPublish: () => Deferred.succeed(published, undefined).pipe(Effect.asVoid),
        });
        yield* fallbackHarness.emitRun(withoutNative.runs[0]!);
        yield* Deferred.await(published);
        assert.strictEqual(fallbackHarness.generateCalls.length, 1);
        assert.strictEqual(fallbackHarness.published[0]?.text, "Run the tests next");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "cancels on run.created(starting), rollback, interrupted, and archive/delete, and drops stale post-generation results",
    () =>
      Effect.gen(function* () {
        const started1 = yield* Deferred.make<void>();
        const interrupted1 = yield* Deferred.make<void>();
        const state1 = baseFixture("cursor");
        const harness1 = yield* makeHarness({
          state: state1,
          onGenerate: () =>
            Deferred.succeed(started1, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted1, undefined)),
            ),
        });
        yield* harness1.emitRun(state1.runs[0]!);
        yield* Deferred.await(started1);
        yield* harness1.emitRun(
          {
            ...state1.runs[0]!,
            id: RunId.make("run:cursor:2"),
            ordinal: 2,
            status: "starting",
            completedAt: null,
          },
          "run.created",
          "starting",
        );
        yield* Deferred.await(interrupted1);
        assert.strictEqual(harness1.published.length, 0);

        const started2 = yield* Deferred.make<void>();
        const interrupted2 = yield* Deferred.make<void>();
        const state2 = baseFixture("cursor");
        const harness2 = yield* makeHarness({
          state: state2,
          onGenerate: () =>
            Deferred.succeed(started2, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted2, undefined)),
            ),
        });
        yield* harness2.emitRun(state2.runs[0]!);
        yield* Deferred.await(started2);
        yield* harness2.emitEvent({
          id: EventId.make("event:rollback"),
          type: "checkpoint.rollback-requested",
          threadId: state2.thread.id,
          occurredAt: t2,
          payload: {
            threadId: state2.thread.id,
            checkpointId: CheckpointId.make("cp:1"),
            requestId: "req:rollback" as never,
            restoreFiles: false,
            keepDraft: false,
          },
        } as unknown as OrchestrationV2DomainEvent);
        yield* Deferred.await(interrupted2);

        const started3 = yield* Deferred.make<void>();
        const interrupted3 = yield* Deferred.make<void>();
        const cleared3 = yield* Deferred.make<void>();
        const state3 = baseFixture("cursor");
        const harness3 = yield* makeHarness({
          state: state3,
          onGenerate: () =>
            Deferred.succeed(started3, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted3, undefined)),
            ),
          onClear: () => Deferred.succeed(cleared3, undefined).pipe(Effect.asVoid),
        });
        yield* harness3.emitRun(state3.runs[0]!);
        yield* Deferred.await(started3);
        yield* harness3.emitEvent({
          id: EventId.make("event:archive"),
          type: "thread.archived",
          threadId: state3.thread.id,
          occurredAt: t2,
          payload: { threadId: state3.thread.id, archivedAt: t2 },
        } as unknown as OrchestrationV2DomainEvent);
        yield* Deferred.await(interrupted3);
        yield* Deferred.await(cleared3);
        assert.deepStrictEqual(harness3.cleared, [state3.thread.id]);

        const started4 = yield* Deferred.make<void>();
        const gate4 = yield* Deferred.make<void>();
        const postGenChecked4 = yield* Deferred.make<void>();
        const runBPublished4 = yield* Deferred.make<void>();
        const state4 = baseFixture("cursor");
        const runBId4 = RunId.make("run:cursor:2");
        const harness4 = yield* makeHarness({
          state: state4,
          onProjectionRead: (callIndex, fields) =>
            callIndex === 3 && fields.length === 1 && fields[0] === "runs"
              ? Deferred.succeed(postGenChecked4, undefined).pipe(Effect.asVoid)
              : Effect.void,
          onGenerate: (input) =>
            input.conversation.includes("Verify Run B")
              ? Effect.succeed({ suggestion: "Run B suggestion" })
              : Deferred.succeed(started4, undefined).pipe(
                  Effect.andThen(Deferred.await(gate4)),
                  Effect.as({ suggestion: "Stale Run A" }),
                ),
          onPublish: (input) =>
            input.runId === runBId4
              ? Deferred.succeed(runBPublished4, undefined).pipe(Effect.asVoid)
              : Effect.void,
        });
        yield* harness4.emitRun(state4.runs[0]!);
        yield* Deferred.await(started4);
        // Simulate Run B becoming latest in storage without cancelling Run A first.
        const runB4 = makeRun(state4.thread.id, runBId4, t2, {
          ordinal: 2,
          providerInstanceId: state4.runs[0]!.providerInstanceId,
          modelSelection: state4.runs[0]!.modelSelection,
          providerThreadId: state4.runs[0]!.providerThreadId,
          userMessageId: MessageId.make("msg:user:cursor:2"),
          status: "completed",
          startedAt: t2,
          completedAt: t2,
        });
        state4.runs.push(runB4);
        state4.messages.push(
          makeMessage(state4.thread.id, MessageId.make("msg:user:cursor:2"), t2, {
            runId: runBId4,
            role: "user",
            text: "Verify Run B",
            createdBy: "user",
            creationSource: "web",
          }),
        );
        yield* Deferred.succeed(gate4, undefined);
        // Wait for Run A's post-generation validation read without emitting a rollback cancel.
        yield* Deferred.await(postGenChecked4);
        yield* harness4.emitRun(runB4, "run.updated", "run-b-completed");
        yield* Deferred.await(runBPublished4);
        assert.deepStrictEqual(
          harness4.published.map((entry) => entry.runId),
          [runBId4],
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "retains deduplication across archive and reopen so delayed checkpoint capture never regenerates",
    () =>
      Effect.gen(function* () {
        const publishedA = yield* Deferred.make<void>();
        const clearedA = yield* Deferred.make<void>();
        const secondStarted = yield* Deferred.make<void>();
        const state = baseFixture("cursor");
        const harness = yield* makeHarness({
          state,
          onGenerate: (input) =>
            input.conversation.includes("Now verify lint")
              ? Deferred.succeed(secondStarted, undefined).pipe(
                  Effect.as({ suggestion: "Run build next" }),
                )
              : Effect.succeed({ suggestion: "Run the tests next" }),
          onPublish: (input) =>
            input.runId === state.runs[0]!.id
              ? Deferred.succeed(publishedA, undefined).pipe(Effect.asVoid)
              : Effect.void,
          onClear: () => Deferred.succeed(clearedA, undefined).pipe(Effect.asVoid),
        });
        const firstRun = state.runs[0]!;
        yield* harness.emitRun(firstRun, "run.updated", "finalized");
        yield* Deferred.await(publishedA);

        state.thread = { ...state.thread, archivedAt: t2 };
        yield* harness.emitEvent({
          id: EventId.make("event:archive-reopen:archive"),
          type: "thread.archived",
          threadId: state.thread.id,
          occurredAt: t2,
          payload: state.thread,
        });
        yield* Deferred.await(clearedA);

        state.thread = { ...state.thread, archivedAt: null };
        yield* harness.emitEvent({
          id: EventId.make("event:archive-reopen:unarchive"),
          type: "thread.unarchived",
          threadId: state.thread.id,
          occurredAt: t3,
          payload: state.thread,
        });
        yield* harness.emitRun(
          { ...firstRun, checkpointId: CheckpointId.make("cp:delayed") },
          "run.updated",
          "checkpoint-after-reopen",
        );

        const nextRunId = RunId.make("run:cursor:2");
        const nextUserMsgId = MessageId.make("msg:user:cursor:2");
        const nextRun = makeRun(state.thread.id, nextRunId, t3, {
          ordinal: 2,
          providerInstanceId: firstRun.providerInstanceId,
          modelSelection: firstRun.modelSelection,
          providerThreadId: firstRun.providerThreadId,
          userMessageId: nextUserMsgId,
          status: "completed",
          startedAt: t3,
          completedAt: t3,
        });
        state.runs.push(nextRun);
        state.messages.push(
          makeMessage(state.thread.id, nextUserMsgId, t3, {
            runId: nextRunId,
            role: "user",
            text: "Now verify lint",
            createdBy: "user",
            creationSource: "web",
          }),
        );
        yield* harness.emitRun(nextRun, "run.updated", "second-completed");
        yield* Deferred.await(secondStarted);

        assert.strictEqual(
          harness.generateCalls.filter((call) => !call.conversation.includes("Now verify lint"))
            .length,
          1,
        );
        assert.strictEqual(harness.generateCalls.length, 2);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "skips OpenKodo on native harnesses and falls back when OpenKodo uses the opencode harness",
    () =>
      Effect.gen(function* () {
        const defaultPiState = baseFixture("openkodo");
        const defaultPiHarness = yield* makeHarness({ state: defaultPiState });
        yield* defaultPiHarness.emitRun(defaultPiState.runs[0]!);
        assert.strictEqual(defaultPiHarness.generateCalls.length, 0);

        const explicitPiState = baseFixture("openkodo");
        const explicitPiHarness = yield* makeHarness({
          state: explicitPiState,
          settings: {
            providerInstances: {
              [ProviderInstanceId.make("openkodo")]: {
                driver: ProviderDriverKind.make("openkodo"),
                enabled: true,
                config: { harness: "pi" },
              },
            },
          },
        });
        yield* explicitPiHarness.emitRun(explicitPiState.runs[0]!);
        assert.strictEqual(explicitPiHarness.generateCalls.length, 0);

        const published = yield* Deferred.make<void>();
        const openCodeState = baseFixture("openkodo");
        const openCodeHarness = yield* makeHarness({
          state: openCodeState,
          settings: {
            providerInstances: {
              [ProviderInstanceId.make("openkodo")]: {
                driver: ProviderDriverKind.make("openkodo"),
                enabled: true,
                config: { harness: "opencode" },
              },
            },
          },
          onPublish: () => Deferred.succeed(published, undefined).pipe(Effect.asVoid),
        });
        yield* openCodeHarness.emitRun(openCodeState.runs[0]!);
        yield* Deferred.await(published);
        assert.strictEqual(openCodeHarness.generateCalls.length, 1);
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
        assert.strictEqual(harness.generateCalls.length, 0);
      }
    }).pipe(Effect.scoped),
  );
});
