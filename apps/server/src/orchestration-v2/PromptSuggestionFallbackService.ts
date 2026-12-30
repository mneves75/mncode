import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import {
  canSuggestPrompt,
  formatPromptSuggestionContext,
  makeLatestPromptSampler,
  offerablePromptSuggestion,
} from "@t3tools/provider-core/server/promptSuggestion";
import { latestExecutedRun, runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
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
const MAX_HANDLED_RUNS = 512;
const MAX_CONTEXT_RUNS = 20;
const RECENT_MESSAGE_LIMIT = 40;

const isNativePromptSuggestionDriver = (
  driver: string,
  settings: ServerSettingsValue,
  run: OrchestrationV2Run,
) => {
  if (NATIVE_PROMPT_SUGGESTION_DRIVERS.has(driver)) return true;
  if (driver !== "openkodo") return false;
  const instance =
    settings.providerInstances[run.providerInstanceId] ??
    settings.providerInstances[run.modelSelection.instanceId];
  const config = instance?.config;
  const harness =
    config !== null && typeof config === "object" && !Array.isArray(config)
      ? (config as { readonly harness?: unknown }).harness
      : undefined;
  return NATIVE_PROMPT_SUGGESTION_DRIVERS.has(
    typeof harness === "string" && harness.length > 0 ? harness : "pi",
  );
};

const isActiveRunStatus = (status: OrchestrationV2Run["status"]) =>
  status === "preparing" || status === "starting" || status === "running" || status === "waiting";

const latestExecutedKeptRun = (runs: ReadonlyArray<OrchestrationV2Run>) =>
  latestExecutedRun(runs.filter((candidate) => candidate.status !== "rolled_back"));

const isExecutedKeptRun = (run: OrchestrationV2Run) =>
  run.status !== "queued" &&
  run.status !== "rolled_back" &&
  !(run.status === "cancelled" && run.startedAt === null);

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
  const handledRuns = new Set<string>();
  const markRunHandled = (threadId: ThreadId, runId: OrchestrationV2Run["id"]) => {
    const key = `${threadId}\0${runId}`;
    if (handledRuns.has(key)) return false;
    handledRuns.add(key);
    for (const existing of handledRuns) {
      if (handledRuns.size <= MAX_HANDLED_RUNS) break;
      handledRuns.delete(existing);
    }
    return true;
  };
  const clearHandledRunsForThread = (threadId: ThreadId) => {
    const prefix = `${threadId}\0`;
    for (const existing of handledRuns) {
      if (existing.startsWith(prefix)) handledRuns.delete(existing);
    }
  };

  const resolveRegistryDriver = Effect.fnUntraced(function* (run: OrchestrationV2Run) {
    if (adapterRegistry.getMetadata === undefined) return undefined;
    const primary = yield* adapterRegistry.getMetadata(run.providerInstanceId).pipe(
      Effect.map((metadata) => metadata.driver),
      Effect.orElseSucceed(() => undefined),
    );
    if (primary !== undefined || run.modelSelection.instanceId === run.providerInstanceId) {
      return primary;
    }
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

    const currentSettings = yield* serverSettings.getSettings;
    const registryDriver = yield* resolveRegistryDriver(run);
    if (
      registryDriver !== undefined &&
      isNativePromptSuggestionDriver(registryDriver, currentSettings, run)
    ) {
      return;
    }

    let thread;
    let runs;
    let fallbackDriver = registryDriver;
    if (registryDriver === undefined) {
      const projectionWithDriver = yield* projectionStore.getThreadRecords(
        threadId,
        ["runs", "providerThreads"],
        run.providerThreadId === null ? undefined : { providerThreadIds: [run.providerThreadId] },
      );
      thread = projectionWithDriver.thread;
      runs = projectionWithDriver.runs;
      fallbackDriver = projectionWithDriver.providerThreads.find(
        (candidate) => candidate.id === run.providerThreadId,
      )?.driver;
    } else {
      const projectionWithoutDriver = yield* projectionStore.getThreadRecords(threadId, ["runs"]);
      thread = projectionWithoutDriver.thread;
      runs = projectionWithoutDriver.runs;
    }
    if (thread.deletedAt !== null || thread.archivedAt !== null) return;

    const latest = latestExecutedKeptRun(runs);
    if (latest === null || latest.id !== run.id || latest.status !== "completed") return;

    if (
      fallbackDriver !== undefined &&
      isNativePromptSuggestionDriver(fallbackDriver, currentSettings, run)
    ) {
      return;
    }

    const contextRuns = runs
      .filter(
        (candidate) =>
          isExecutedKeptRun(candidate) && (candidate.id === run.id || !runRanAfter(candidate, run)),
      )
      .toSorted((a, b) => (a.id === b.id ? 0 : runRanAfter(b, a) ? -1 : 1))
      .slice(-MAX_CONTEXT_RUNS);
    const keptRunIds = new Set(contextRuns.map((candidate) => candidate.id));
    if (!keptRunIds.has(run.id)) return;

    const messageRecords =
      thread.historyOrigin === "v1_import" && contextRuns.length < MAX_CONTEXT_RUNS
        ? yield* projectionStore.getThreadRecords(threadId, ["messages"], {
            messageRoles: ["user", "assistant"],
            recentMessageLimit: RECENT_MESSAGE_LIMIT,
          })
        : yield* projectionStore.getThreadRecords(threadId, ["messages"], {
            messageRoles: ["user", "assistant"],
            messageRunIds: contextRuns.map((candidate) => candidate.id),
            recentMessageLimit: RECENT_MESSAGE_LIMIT,
          });
    const settledMessages = messageRecords.messages.filter(
      (message) =>
        !message.streaming &&
        (message.role === "user" || message.role === "assistant") &&
        (message.runId === null
          ? thread.historyOrigin === "v1_import"
          : keptRunIds.has(message.runId)),
    );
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
        appThread: thread,
        message: turnMessage,
        restartContinuationOfRunId: run.restartContinuationOfRunId,
      })
    ) {
      return;
    }

    const conversation = formatPromptSuggestionContext(settledMessages);
    if (!conversation) return;

    const project = yield* projects.get(thread.projectId);
    if (Option.isNone(project)) return;

    const resolvedSettings = resolveProjectSettings(
      yield* serverSettings.getSettings,
      thread.projectId,
    ).settings;
    if (!resolvedSettings.promptSuggestionsEnabled) return;

    const worktreePath = thread.worktreePath;
    const worktreeExists =
      worktreePath !== null &&
      (yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));
    const cwd = worktreeExists ? worktreePath : project.value.workspaceRoot;

    const result = yield* textGeneration.generatePromptSuggestion({
      cwd,
      conversation,
      projectTitle: project.value.title,
      modelSelection: resolvedSettings.textGenerationModelSelection,
      projectId: thread.projectId,
      responseTimeout: FALLBACK_PROMPT_SUGGESTION_TIMEOUT,
    });

    const latestSettings = resolveProjectSettings(
      yield* serverSettings.getSettings,
      thread.projectId,
    ).settings;
    if (!latestSettings.promptSuggestionsEnabled) return;
    if (yield* providerSessions.hasNativePromptSuggestion(threadId, run.id)) return;

    const latestProjection = yield* projectionStore.getThreadRecords(threadId, ["runs"]);
    if (latestProjection.thread.deletedAt !== null || latestProjection.thread.archivedAt !== null) {
      return;
    }
    const latestAfter = latestExecutedKeptRun(latestProjection.runs);
    if (latestAfter === null || latestAfter.id !== run.id || latestAfter.status !== "completed") {
      return;
    }

    const suggestion = offerablePromptSuggestion(
      {
        appThread: latestProjection.thread,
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
      // Retain bounded deduplication across archive so reopen + delayed checkpoint capture never re-bills.
      if (event.type === "thread.deleted") clearHandledRunsForThread(event.threadId);
      yield* runPromptSampler(event.threadId, null);
      yield* providerSessions.clearPromptSuggestion(event.threadId);
      return;
    }
    if (event.type === "checkpoint.rollback-requested") {
      yield* runPromptSampler(event.threadId, null);
      return;
    }
    if (event.type === "run.created") {
      if (isActiveRunStatus(event.payload.status)) {
        yield* runPromptSampler(event.threadId, null);
      }
      return;
    }
    if (event.type !== "run.updated") return;

    const run = event.payload;
    if (
      isActiveRunStatus(run.status) ||
      run.status === "rolled_back" ||
      run.status === "interrupted" ||
      run.status === "failed"
    ) {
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
    // Turn finalization and checkpoint capture both emit run.updated(completed) for the same run.
    if (!markRunHandled(event.threadId, run.id)) return;
    yield* runPromptSampler(event.threadId, sampleRun(event.threadId, run));
  });

  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), handleDomainEvent),
  );
});

export const layerReactor = Layer.effectDiscard(makeReactor);
