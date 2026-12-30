import {
  CommandId,
  type GitRefName,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  BotWorkCancelInput,
  BotWorkItem,
  BotWorkListInput,
  BotWorkSpawnInput,
  BotWorkStatus,
} from "@t3tools/contracts/botAutomation";
import { BotOperationError } from "@t3tools/contracts/bots";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as BotAutomationStore from "./BotAutomationStore.ts";
import { redactBotSummaryText } from "./BotMemoryService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";

const mapStoreError = (
  cause: BotAutomationStore.BotAutomationStoreError | BotStore.BotStoreError,
) => new BotOperationError({ code: "io_error", message: cause.message });

export class BotWorkService extends Context.Service<
  BotWorkService,
  {
    readonly spawnWorktreeWorker: (
      input: BotWorkSpawnInput,
    ) => Effect.Effect<BotWorkItem, BotOperationError>;
    readonly listWork: (
      input?: BotWorkListInput,
    ) => Effect.Effect<ReadonlyArray<BotWorkItem>, BotOperationError>;
    readonly getWork: (workId: string) => Effect.Effect<BotWorkItem, BotOperationError>;
    readonly cancelWork: (
      input: BotWorkCancelInput,
    ) => Effect.Effect<BotWorkItem, BotOperationError>;
    readonly reconcileThreadStatus: (input: {
      readonly workerThreadId: ThreadId;
      readonly status: BotWorkStatus;
      readonly summary?: string | null | undefined;
      readonly prUrl?: string | null | undefined;
    }) => Effect.Effect<BotWorkItem | null, BotOperationError>;
  }
>()("t3/bots/BotWorkService") {}

const make = Effect.gen(function* () {
  const automationStore = yield* BotAutomationStore.BotAutomationStore;
  const botStore = yield* BotStore.BotStore;
  const botService = yield* BotService.BotService;
  const random = yield* SecureRandom.SecureRandom;
  const orchestratorOpt = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);

  const getWork: BotWorkService["Service"]["getWork"] = Effect.fn("BotWorkService.getWork")(
    function* (workId) {
      const item = yield* automationStore.getWorkItem(workId).pipe(Effect.mapError(mapStoreError));
      if (item === null) {
        return yield* new BotOperationError({
          code: "not_found",
          message: "Bot work item not found.",
        });
      }
      return item;
    },
  );

  const listWork: BotWorkService["Service"]["listWork"] = Effect.fn("BotWorkService.listWork")(
    function* (input) {
      return yield* automationStore.listWorkItems(input).pipe(Effect.mapError(mapStoreError));
    },
  );

  const spawnWorktreeWorker: BotWorkService["Service"]["spawnWorktreeWorker"] = Effect.fn(
    "BotWorkService.spawnWorktreeWorker",
  )(function* (input) {
    if (input.baseRef !== undefined && input.baseRef.trim().startsWith("-")) {
      return yield* new BotOperationError({
        code: "invalid_request",
        message: "baseRef must not start with '-'.",
      });
    }
    if (input.branch !== undefined && input.branch.trim().startsWith("-")) {
      return yield* new BotOperationError({
        code: "invalid_request",
        message: "branch must not start with '-'.",
      });
    }
    const bot = yield* botStore.getBot(input.botId).pipe(Effect.mapError(mapStoreError));
    if (bot === null || bot.archivedAt !== null) {
      return yield* new BotOperationError({
        code: "not_found",
        message: "Bot not found or archived.",
      });
    }
    const launched = yield* botService.launchThread(
      {
        botId: bot.id,
        projectId: input.projectId as ProjectId,
        kind: "managed",
        parentThreadId: input.parentThreadId,
        title: input.title,
        prompt: input.prompt,
        workspaceStrategy: {
          type: "worktree",
          baseRef: (input.baseRef ?? "HEAD") as typeof GitRefName.Type,
          ...(input.branch !== undefined ? { branch: input.branch as typeof GitRefName.Type } : {}),
        },
      },
      { enforceRateLimit: true, autonomousSource: "routine" },
    );
    const shell = Option.isSome(orchestratorOpt)
      ? yield* orchestratorOpt.value
          .getThreadShell(launched.threadId)
          .pipe(Effect.orElseSucceed(() => null))
      : null;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const item: BotWorkItem = {
      id: `bw_${yield* random.uuidV4()}`,
      botId: bot.id,
      parentThreadId: input.parentThreadId,
      workerThreadId: launched.threadId,
      projectId: input.projectId,
      branchName: shell?.branch ?? input.branch ?? null,
      worktreePath: shell?.worktreePath ?? null,
      status: "running",
      title: input.title,
      summary: null,
      prUrl: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
    };
    yield* automationStore.upsertWorkItem(item).pipe(Effect.mapError(mapStoreError));
    yield* botStore.notifyChanged();
    return item;
  });

  const cancelWork: BotWorkService["Service"]["cancelWork"] = Effect.fn(
    "BotWorkService.cancelWork",
  )(function* (input) {
    const existing = yield* getWork(input.workId);
    if (
      existing.status === "completed" ||
      existing.status === "failed" ||
      existing.status === "cancelled"
    ) {
      return existing;
    }
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const updated: BotWorkItem = {
      ...existing,
      status: "cancelled",
      updatedAt: nowIso,
      completedAt: nowIso,
    };
    yield* automationStore.upsertWorkItem(updated).pipe(Effect.mapError(mapStoreError));
    if (Option.isSome(orchestratorOpt) && Option.isSome(threadsOpt)) {
      const records = yield* threadsOpt.value
        .getThreadRecords(existing.workerThreadId, ["runs"])
        .pipe(Effect.orElseSucceed(() => null));
      const activeRun =
        records === null ? undefined : ThreadManagementService.latestActiveRun(records);
      if (activeRun !== undefined) {
        yield* orchestratorOpt.value
          .dispatch({
            type: "run.interrupt",
            commandId: CommandId.make(`bot_work_cancel_${yield* random.uuidV4()}`),
            threadId: existing.workerThreadId,
            runId: activeRun.id,
            reason: "Bot work item cancelled",
          })
          .pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("Failed to interrupt cancelled bot work run.", {
                workId: existing.id,
                workerThreadId: existing.workerThreadId,
                cause,
              }),
            ),
            Effect.orElseSucceed(() => undefined),
          );
      }
    }
    yield* botStore.notifyChanged();
    return updated;
  });

  const reconcileThreadStatus: BotWorkService["Service"]["reconcileThreadStatus"] = Effect.fn(
    "BotWorkService.reconcileThreadStatus",
  )(function* (input) {
    const existing = yield* automationStore
      .findWorkItemByWorkerThread(input.workerThreadId)
      .pipe(Effect.mapError(mapStoreError));
    if (existing === null) return null;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const isTerminal =
      input.status === "completed" || input.status === "failed" || input.status === "cancelled";
    const safeSummary =
      input.summary !== undefined && input.summary !== null
        ? redactBotSummaryText(input.summary).slice(0, 500)
        : existing.summary;
    const updated: BotWorkItem = {
      ...existing,
      status: input.status,
      summary: safeSummary,
      prUrl: input.prUrl ?? existing.prUrl,
      updatedAt: nowIso,
      completedAt: isTerminal ? nowIso : existing.completedAt,
    };
    yield* automationStore.upsertWorkItem(updated).pipe(Effect.mapError(mapStoreError));
    yield* botStore.notifyChanged();
    return updated;
  });

  return BotWorkService.of({
    spawnWorktreeWorker,
    listWork,
    getWork,
    cancelWork,
    reconcileThreadStatus,
  });
});

export const layer = Layer.effect(BotWorkService, make);
