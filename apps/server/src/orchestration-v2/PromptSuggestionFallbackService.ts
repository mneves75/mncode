import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import {
  canSuggestPrompt,
  formatPromptSuggestionContext,
  makeLatestPromptSampler,
  offerablePromptSuggestion,
} from "@t3tools/provider-core/server/promptSuggestion";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

const NATIVE_PROMPT_SUGGESTION_DRIVERS: ReadonlySet<string> = new Set([
  "codex",
  "claudeAgent",
  "pi",
]);

const FALLBACK_PROMPT_SUGGESTION_TIMEOUT = "30 seconds" as const;

const isActiveRunStatus = (status: OrchestrationV2Run["status"]) =>
  status === "preparing" || status === "starting" || status === "running" || status === "waiting";

const hasNewerBlockingRun = (
  runs: ReadonlyArray<OrchestrationV2Run>,
  completed: OrchestrationV2Run,
) =>
  runs.some(
    (candidate) =>
      candidate.id !== completed.id &&
      candidate.ordinal > completed.ordinal &&
      (isActiveRunStatus(candidate.status) || candidate.status === "completed"),
  );

const isIneligibleRun = (run: OrchestrationV2Run) =>
  run.restartContinuationOfRunId !== undefined ||
  run.usageLimitContinuationOfRunId !== undefined ||
  run.continuityContinuationOfRunId !== undefined ||
  run.delegatedTaskId !== undefined ||
  run.delegatedCompletion !== undefined;

export const makeReactor = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;
  const adapterRegistry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const scope = yield* Effect.scope;
  const runPromptSampler = makeLatestPromptSampler(
    scope,
    "orchestration-v2.fallback-prompt-suggestion-failed",
  );

  const resolveDriver = Effect.fnUntraced(function* (
    run: OrchestrationV2Run,
    providerThreads: ReadonlyArray<{ readonly id: string; readonly driver: string }>,
  ) {
    const providerThread = providerThreads.find(
      (candidate) => candidate.id === run.providerThreadId,
    );
    if (providerThread !== undefined) return providerThread.driver;
    if (adapterRegistry.getMetadata === undefined) return undefined;
    return yield* adapterRegistry.getMetadata(run.modelSelection.instanceId).pipe(
      Effect.map((metadata) => metadata.driver),
      Effect.orElseSucceed(() => undefined),
    );
  });

  const sampleRun = Effect.fn("PromptSuggestionFallbackService.sampleRun")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    if (isIneligibleRun(run)) return;
    if (yield* providerSessions.hasNativePromptSuggestion(threadId, run.id)) return;

    const projection = yield* projectionStore.getThreadRecords(threadId, [
      "messages",
      "runs",
      "providerThreads",
    ]);
    if (projection.thread.deletedAt !== null) return;
    if (hasNewerBlockingRun(projection.runs, run)) return;

    const driver = yield* resolveDriver(run, projection.providerThreads);
    if (driver !== undefined && NATIVE_PROMPT_SUGGESTION_DRIVERS.has(driver)) return;

    const settledMessages = projection.messages.filter((message) => !message.streaming);
    const steerMessage = settledMessages.findLast(
      (message) => message.role === "user" && message.runId === run.id,
    );
    const sourceMessage =
      steerMessage ??
      settledMessages.find(
        (message) => message.id === run.userMessageId && message.role === "user",
      );
    if (sourceMessage === undefined) return;

    const turnMessage = {
      messageId: sourceMessage.id,
      text: sourceMessage.text,
      attachments: sourceMessage.attachments,
      createdBy: sourceMessage.createdBy,
      creationSource: sourceMessage.creationSource,
      ...(sourceMessage.scheduledTaskId === undefined
        ? {}
        : { scheduledTaskId: sourceMessage.scheduledTaskId }),
    };
    if (
      !canSuggestPrompt({
        appThread: projection.thread,
        message: turnMessage,
        restartContinuationOfRunId: run.restartContinuationOfRunId,
      })
    ) {
      return;
    }

    const conversation = formatPromptSuggestionContext(settledMessages);
    if (!conversation) return;

    const project = yield* projects.get(projection.thread.projectId);
    if (Option.isNone(project)) return;

    const resolvedSettings = resolveProjectSettings(
      yield* serverSettings.getSettings,
      projection.thread.projectId,
    ).settings;
    if (!resolvedSettings.promptSuggestionsEnabled) return;

    const worktreePath = projection.thread.worktreePath;
    const worktreeExists =
      worktreePath !== null &&
      (yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));
    const cwd = worktreeExists ? worktreePath : project.value.workspaceRoot;

    const result = yield* textGeneration.generatePromptSuggestion({
      cwd,
      conversation,
      projectTitle: project.value.title,
      modelSelection: resolvedSettings.textGenerationModelSelection,
      projectId: projection.thread.projectId,
      responseTimeout: FALLBACK_PROMPT_SUGGESTION_TIMEOUT,
    });

    const latestSettings = resolveProjectSettings(
      yield* serverSettings.getSettings,
      projection.thread.projectId,
    ).settings;
    if (!latestSettings.promptSuggestionsEnabled) return;
    if (yield* providerSessions.hasNativePromptSuggestion(threadId, run.id)) return;

    const suggestion = offerablePromptSuggestion(
      {
        appThread: projection.thread,
        message: turnMessage,
      },
      result.suggestion,
    );
    if (suggestion === null) return;
    yield* providerSessions.publishPromptSuggestion({
      threadId,
      runId: run.id,
      text: suggestion,
      onlyIfMissing: true,
    });
  });

  const handleDomainEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    if (event.type === "thread.deleted" || event.type === "thread.archived") {
      yield* runPromptSampler(event.threadId, null);
      return;
    }
    if (event.type !== "run.updated") return;

    const run = event.payload;
    if (isActiveRunStatus(run.status)) {
      yield* runPromptSampler(event.threadId, null);
      return;
    }
    if (run.status !== "completed") return;

    const enabled = yield* serverSettings.getSettings.pipe(
      Effect.map((settings) => settings.promptSuggestionsEnabled),
      Effect.orElseSucceed(() => false),
    );
    if (!enabled) {
      yield* runPromptSampler(event.threadId, null);
      return;
    }
    yield* runPromptSampler(event.threadId, sampleRun(event.threadId, run));
  });

  yield* forkParked(Stream.runForEach(orchestrator.streamDomainEvents, handleDomainEvent));
});

export const layerReactor = Layer.effectDiscard(makeReactor);
