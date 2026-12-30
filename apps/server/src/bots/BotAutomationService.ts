import {
  BotId,
  BotInboxItemId,
  CommandId,
  MessageId,
  RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  BotAutomationDelivery,
  BotAutomationSendInput,
  BotAutomationSendResult,
} from "@t3tools/contracts/botAutomation";
import { BotOperationError } from "@t3tools/contracts/bots";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { sha256Hex } from "./BotAutomationPolicy.ts";
import * as BotAutomationStore from "./BotAutomationStore.ts";
import { redactBotSummaryText } from "./BotMemoryService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";

const encodeCanonicalJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const MAX_RECEIPT_CHARS = 500;
const RESTART_ERROR_MESSAGE =
  "Server restarted before dispatch completed; inspect the target thread or retry with a new idempotency key.";
const CONFLICT_ERROR_MESSAGE =
  "Delivery already reached a different conversation; inspect the bot's threads or retry with a new idempotency key.";
const MAX_COMMAND_ATTEMPTS = 100;
const isRejectedCommand = Schema.is(Orchestrator.OrchestratorCommandPreviouslyRejectedError);
const isCommandIdConflict = Schema.is(Orchestrator.OrchestratorCommandIdConflictError);

/**
 * Runs a command under an id its sender can repeat. A rejected command keeps its id for good, so
 * this counts on to a free one; one that did go out answers again instead of running twice.
 */
const dispatchPastRejections = <A, E, R>(
  commandId: string,
  dispatch: (commandId: CommandId) => Effect.Effect<A, E, R>,
  attempt = 1,
): Effect.Effect<A, E, R> =>
  dispatch(CommandId.make(attempt === 1 ? commandId : `${commandId}_${attempt}`)).pipe(
    Effect.catchIf(
      (error) => attempt < MAX_COMMAND_ATTEMPTS && isRejectedCommand(error),
      () => dispatchPastRejections(commandId, dispatch, attempt + 1),
    ),
  );

export class BotAutomationService extends Context.Service<
  BotAutomationService,
  {
    readonly sendDelivery: (
      input: BotAutomationSendInput,
    ) => Effect.Effect<BotAutomationSendResult, BotOperationError>;
    readonly getDelivery: (
      deliveryId: string,
    ) => Effect.Effect<BotAutomationDelivery, BotOperationError>;
    readonly waitForDelivery: (
      deliveryId: string,
      timeoutMs?: number,
    ) => Effect.Effect<BotAutomationDelivery, BotOperationError>;
    readonly recordRunTerminal: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly status: "completed" | "failed";
      readonly summary?: string | null | undefined;
    }) => Effect.Effect<number, BotOperationError>;
    readonly reconcileStaleDeliveries: () => Effect.Effect<number, BotOperationError>;
  }
>()("t3/bots/BotAutomationService") {}

const mapStoreError = (cause: BotAutomationStore.BotAutomationStoreError) =>
  new BotOperationError({ code: "io_error", message: cause.message });

function redactDelivery(delivery: BotAutomationDelivery): BotAutomationDelivery {
  return {
    ...delivery,
    receiptSummary:
      delivery.receiptSummary === null
        ? null
        : redactBotSummaryText(delivery.receiptSummary).slice(0, MAX_RECEIPT_CHARS),
    errorMessage:
      delivery.errorMessage === null
        ? null
        : redactBotSummaryText(delivery.errorMessage).slice(0, MAX_RECEIPT_CHARS),
  };
}

const make = Effect.gen(function* () {
  const automationStore = yield* BotAutomationStore.BotAutomationStore;
  const botStore = yield* BotStore.BotStore;
  const botService = yield* BotService.BotService;
  const random = yield* SecureRandom.SecureRandom;
  const orchestratorOpt = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
  const projectionStoreOpt = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
  const recentTerminalByRun = new Map<
    string,
    {
      readonly runId: RunId;
      readonly status: "completed" | "failed";
      readonly summary: string | null;
    }
  >();
  const recentTerminalByThread = new Map<
    string,
    {
      readonly runId: RunId;
      readonly status: "completed" | "failed";
      readonly summary: string | null;
    }
  >();
  const rememberTerminal = (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly status: "completed" | "failed";
    readonly summary?: string | null | undefined;
  }) => {
    const entry = { runId: input.runId, status: input.status, summary: input.summary ?? null };
    const runKey = `${input.threadId}\u0000${input.runId}`;
    recentTerminalByRun.delete(runKey);
    recentTerminalByRun.set(runKey, entry);
    if (recentTerminalByRun.size > 200) {
      const oldest = recentTerminalByRun.keys().next().value;
      if (oldest !== undefined) recentTerminalByRun.delete(oldest);
    }
    recentTerminalByThread.delete(input.threadId);
    recentTerminalByThread.set(input.threadId, entry);
    if (recentTerminalByThread.size > 200) {
      const oldest = recentTerminalByThread.keys().next().value;
      if (oldest !== undefined) recentTerminalByThread.delete(oldest);
    }
  };

  const resolveBot = Effect.fn("BotAutomationService.resolveBot")(function* (raw: string) {
    const cleaned = raw.trim().replace(/^@+/, "");
    if (cleaned.length === 0) {
      return yield* new BotOperationError({
        code: "invalid_request",
        message: "Bot handle or id is required.",
      });
    }
    const byId = yield* botStore
      .getBot(BotId.make(cleaned))
      .pipe(
        Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
      );
    const record =
      byId ??
      (yield* botStore
        .getBotByHandle(cleaned)
        .pipe(
          Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
        ));
    if (record === null || record.archivedAt !== null || botService.isDeleting(record.id)) {
      return yield* new BotOperationError({
        code: "not_found",
        message: `Bot "${raw}" was not found or is archived.`,
      });
    }
    return record;
  });

  const dispatchToThread = Effect.fn("BotAutomationService.dispatchToThread")(function* (
    botId: BotId,
    targetThreadId: ThreadId,
    message: string,
    idempotencyKey: string,
  ) {
    if (Option.isNone(orchestratorOpt)) {
      return yield* new BotOperationError({
        code: "internal_error",
        message: "OrchestratorV2 is unavailable.",
      });
    }
    const orchestrator = orchestratorOpt.value;
    const commandId = `bot_auto_${sha256Hex(`${botId}:${idempotencyKey}`).slice(0, 24)}`;
    const messageId = MessageId.make(`msg_auto_${yield* random.uuidV4()}`);
    const dispatched = yield* dispatchPastRejections(commandId, (attemptId) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: attemptId,
        threadId: targetThreadId,
        messageId,
        text: message,
        attachments: [],
        createdBy: "system",
        creationSource: "server",
        explicitQueue: true,
        dispatchMode: { type: "start_immediately" },
      }),
    ).pipe(
      Effect.mapError((err) =>
        isCommandIdConflict(err)
          ? new BotOperationError({
              code: "conflict",
              message: CONFLICT_ERROR_MESSAGE,
            })
          : new BotOperationError({
              code: "io_error",
              message: err.message || "Failed to dispatch message to bot thread.",
            }),
      ),
    );
    const runCreated = dispatched.storedEvents.find((entry) => entry.event.type === "run.created");
    if (runCreated === undefined || runCreated.event.type !== "run.created") {
      return { threadId: targetThreadId, runId: null };
    }
    return {
      threadId: runCreated.event.threadId,
      runId: RunId.make(runCreated.event.payload.id),
    };
  });

  const dispatchToMainThread = Effect.fn("BotAutomationService.dispatchToMainThread")(function* (
    botId: BotId,
    message: string,
    idempotencyKey: string,
  ) {
    const ensured = yield* botService.ensureMainThread({ botId });
    return yield* dispatchToThread(botId, ensured.threadId, message, idempotencyKey);
  });

  const getDelivery: BotAutomationService["Service"]["getDelivery"] = Effect.fn(
    "BotAutomationService.getDelivery",
  )(function* (deliveryId) {
    const row = yield* automationStore.getDelivery(deliveryId).pipe(Effect.mapError(mapStoreError));
    if (row === null) {
      return yield* new BotOperationError({
        code: "not_found",
        message: `Delivery "${deliveryId}" was not found.`,
      });
    }
    return redactDelivery(row);
  });

  const waitForDelivery: BotAutomationService["Service"]["waitForDelivery"] = Effect.fn(
    "BotAutomationService.waitForDelivery",
  )(function* (deliveryId, timeoutMs = 30_000) {
    const initial = yield* getDelivery(deliveryId);
    if (initial.status === "completed" || initial.status === "failed") {
      return initial;
    }
    const settled = yield* Stream.unwrap(
      botStore.subscribeChanges.pipe(
        // Checked once more after subscribing: it may have settled in between.
        Effect.map((changes) => Stream.concat(Stream.succeed(undefined), changes)),
      ),
    ).pipe(
      Stream.mapEffect(() => getDelivery(deliveryId)),
      Stream.filter((d) => d.status === "completed" || d.status === "failed"),
      Stream.take(1),
      Stream.runHead,
      Effect.timeout(Duration.millis(Math.max(500, timeoutMs))),
      Effect.orElseSucceed(() => Option.none<BotAutomationDelivery>()),
    );
    return Option.isSome(settled) ? settled.value : yield* getDelivery(deliveryId);
  });

  const claimAndDispatch = Effect.fn("BotAutomationService.claimAndDispatch")(function* (
    input: BotAutomationSendInput,
  ) {
    const bot = yield* resolveBot(input.botHandleOrId);
    const threadMode = input.threadMode ?? "main";
    const source = input.source ?? "cli";
    const notificationMode = input.notificationMode ?? bot.notificationMode ?? "inbox_only";
    // Hash the unmodified inbound message and every dispatch-affecting field.
    const payloadSha256 = sha256Hex(
      encodeCanonicalJson({
        botId: bot.id,
        message: input.message,
        threadMode,
        targetThreadId: input.targetThreadId ?? null,
        notificationMode,
        source,
      }),
    );
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const deliveryId = `bd_${yield* random.uuidV4()}`;

    const { delivery, inserted } = yield* automationStore
      .insertOrGetDelivery({
        id: deliveryId,
        botId: bot.id,
        idempotencyKey: input.idempotencyKey,
        payloadSha256,
        source,
        notificationMode,
        nowIso,
      })
      .pipe(Effect.mapError(mapStoreError));

    if (!inserted) {
      if (delivery.payloadSha256 !== payloadSha256) {
        return yield* new BotOperationError({
          code: "conflict",
          message: `Idempotency key "${input.idempotencyKey}" was already used with a different payload.`,
        });
      }
      // A launch can fail after its thread already has the message, and its command id is random,
      // so only a message to an existing conversation is safe to send again.
      const opensThread = input.targetThreadId === undefined && threadMode === "new";
      const reopened =
        !opensThread &&
        (yield* automationStore
          .reopenUnsentDelivery({
            id: delivery.id,
            keepErrorMessage: RESTART_ERROR_MESSAGE,
            keepConflictErrorMessage: CONFLICT_ERROR_MESSAGE,
            nowIso,
          })
          .pipe(Effect.mapError(mapStoreError)));
      // Read again: another retry may have reopened it first.
      if (!reopened) return { delivery: yield* getDelivery(delivery.id), deduplicated: true };
    }

    const dispatchResult = yield* (
      input.targetThreadId !== undefined
        ? botStore.getThreadLink(input.targetThreadId).pipe(
            Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
            Effect.flatMap((link) =>
              link !== null && link.botId === bot.id
                ? dispatchToThread(
                    bot.id,
                    input.targetThreadId!,
                    input.message,
                    input.idempotencyKey,
                  )
                : Effect.fail(
                    new BotOperationError({
                      code: "policy_denied",
                      message: "Target thread does not belong to this bot.",
                    }),
                  ),
            ),
          )
        : threadMode === "new"
          ? botService
              .launchThread(
                { botId: bot.id, kind: "managed", prompt: input.message },
                { createdBy: "system" },
              )
              .pipe(Effect.map((launched) => ({ threadId: launched.threadId, runId: null })))
          : dispatchToMainThread(bot.id, input.message, input.idempotencyKey)
    ).pipe(
      Effect.tapError((err) =>
        DateTime.now.pipe(
          Effect.flatMap((now) => {
            const failedAt = DateTime.formatIso(now);
            return automationStore.updateDelivery({
              id: delivery.id,
              status: "failed",
              errorMessage: redactBotSummaryText(err.message).slice(0, MAX_RECEIPT_CHARS),
              completedAt: failedAt,
              nowIso: failedAt,
            });
          }),
          Effect.andThen(botStore.notifyChanged()),
          Effect.ignore,
        ),
      ),
    );

    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    yield* automationStore
      .updateDelivery({
        id: delivery.id,
        status: "queued",
        threadId: dispatchResult.threadId,
        runId: dispatchResult.runId,
        nowIso: updatedAt,
      })
      .pipe(Effect.mapError(mapStoreError));
    // Settle immediately if the run's terminal event arrived before updateDelivery persisted correlation.
    let earlyTerminal =
      dispatchResult.runId !== null
        ? recentTerminalByRun.get(`${dispatchResult.threadId}\u0000${dispatchResult.runId}`)
        : recentTerminalByThread.get(dispatchResult.threadId);
    if (
      earlyTerminal === undefined &&
      dispatchResult.runId !== null &&
      Option.isSome(projectionStoreOpt)
    ) {
      const persistedRun = yield* projectionStoreOpt.value
        .getRun(dispatchResult.threadId, dispatchResult.runId)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (
        persistedRun !== undefined &&
        (persistedRun.status === "completed" ||
          persistedRun.status === "failed" ||
          persistedRun.status === "interrupted" ||
          persistedRun.status === "cancelled" ||
          persistedRun.status === "rolled_back")
      ) {
        const inboxItem = yield* botStore
          .getInboxItem(BotInboxItemId.make(`bi_run_${bot.id}_${persistedRun.id}`))
          .pipe(Effect.orElseSucceed(() => null));
        earlyTerminal = {
          runId: persistedRun.id,
          status: persistedRun.status === "completed" ? "completed" : "failed",
          summary:
            inboxItem?.summary ??
            (persistedRun.status === "completed" ? null : `Run ${persistedRun.status}.`),
        };
      }
    }
    if (earlyTerminal !== undefined) {
      const safeSummary =
        earlyTerminal.summary === null
          ? null
          : redactBotSummaryText(earlyTerminal.summary).slice(0, MAX_RECEIPT_CHARS);
      yield* automationStore
        .settleDelivery({
          id: delivery.id,
          status: earlyTerminal.status,
          ...(dispatchResult.runId === null ? { runId: earlyTerminal.runId } : {}),
          ...(earlyTerminal.status === "completed"
            ? { receiptSummary: safeSummary }
            : { errorMessage: safeSummary ?? "Run failed." }),
          completedAt: updatedAt,
          nowIso: updatedAt,
        })
        .pipe(Effect.mapError(mapStoreError));
    }
    yield* botStore.notifyChanged();

    return { delivery: yield* getDelivery(delivery.id), deduplicated: false };
  });

  const sendDelivery: BotAutomationService["Service"]["sendDelivery"] = Effect.fn(
    "BotAutomationService.sendDelivery",
  )(function* (input) {
    // On its own fiber: a sender that goes away would leave a claimed delivery nobody sends.
    const sent = yield* Effect.flatMap(Effect.forkDetach(claimAndDispatch(input)), Fiber.join);
    return input.wait === true
      ? { ...sent, delivery: yield* waitForDelivery(sent.delivery.id) }
      : sent;
  });

  const recordRunTerminal: BotAutomationService["Service"]["recordRunTerminal"] = Effect.fn(
    "BotAutomationService.recordRunTerminal",
  )(function* (input) {
    rememberTerminal(input);
    const deliveries = yield* automationStore
      .findDeliveriesByThreadRun({ threadId: input.threadId, runId: input.runId })
      .pipe(Effect.mapError(mapStoreError));
    if (deliveries.length === 0) return 0;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const safeSummary =
      input.summary !== undefined && input.summary !== null && input.summary.trim().length > 0
        ? redactBotSummaryText(input.summary).slice(0, MAX_RECEIPT_CHARS)
        : null;
    let settledCount = 0;
    for (const row of deliveries) {
      if (row.status === "completed" || row.status === "failed") continue;
      const settled = yield* automationStore
        .settleDelivery({
          id: row.id,
          status: input.status,
          receiptSummary: input.status === "completed" ? (safeSummary ?? "Completed.") : null,
          errorMessage: input.status === "failed" ? (safeSummary ?? "Run failed.") : null,
          completedAt: nowIso,
          nowIso,
        })
        .pipe(Effect.mapError(mapStoreError));
      if (settled) settledCount += 1;
    }
    if (settledCount > 0) yield* botStore.notifyChanged();
    return settledCount;
  });

  const reconcileStaleDeliveries: BotAutomationService["Service"]["reconcileStaleDeliveries"] =
    Effect.fn("BotAutomationService.reconcileStaleDeliveries")(function* () {
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      return yield* automationStore
        .reconcileStaleDeliveries({
          cutoffIso: null,
          nowIso,
          errorMessage: RESTART_ERROR_MESSAGE,
        })
        .pipe(Effect.mapError(mapStoreError));
    });

  return BotAutomationService.of({
    sendDelivery,
    getDelivery,
    waitForDelivery,
    recordRunTerminal,
    reconcileStaleDeliveries,
  });
});

export const layer = Layer.effect(BotAutomationService, make);
