import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { BotOperationError } from "@t3tools/contracts/bots";
import {
  EnvironmentHttpInternalServerError,
  EnvironmentHttpUnauthorizedError,
} from "@t3tools/contracts/environmentConnectHttp";
import {
  BotAutomationBadRequestError,
  BotAutomationConflictError,
  BotAutomationNotFoundError,
  EnvironmentHttpApi,
} from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { traceLocalHandlerWork } from "../cloud/traceRelayRequest.ts";
import * as BotAutomationService from "./BotAutomationService.ts";
import * as BotEventRouter from "./BotEventRouter.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotProposalsService from "./BotProposalsService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTodayService from "./BotTodayService.ts";
import * as TelegramChannelService from "./channels/TelegramChannelAdapter.ts";

const traceId = "bot-http";
const decodeJsonUnknown = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const handleBotOperationError = Effect.fn("BotsHttp.handleBotOperationError")(function* (
  err: BotOperationError,
) {
  if (err.code === "conflict") {
    return yield* new BotAutomationConflictError({
      code: "conflict",
      message: err.message,
      traceId,
    });
  }
  if (err.code === "not_found") {
    return yield* new BotAutomationNotFoundError({
      code: "not_found",
      message: err.message,
      traceId,
    });
  }
  if (err.code === "io_error" || err.code === "internal_error") {
    return yield* failEnvironmentInternal("internal_error", err);
  }
  return yield* new BotAutomationBadRequestError({
    code: "invalid_request",
    message: err.message,
    traceId,
  });
});

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "bots",
  Effect.fnUntraced(function* (handlers) {
    const botService = yield* BotService.BotService;
    const botStore = yield* BotStore.BotStore;
    const botEventRouter = yield* BotEventRouter.BotEventRouter;
    const botToday = yield* BotTodayService.BotTodayService;
    const botProposals = yield* BotProposalsService.BotProposalsService;
    const botMemory = yield* BotMemoryService.BotMemoryService;
    const automation = yield* BotAutomationService.BotAutomationService;
    const telegram = yield* TelegramChannelService.TelegramChannelService;

    const mapMemoryError = (cause: BotMemoryService.BotMemoryError) =>
      new BotOperationError({
        code:
          cause._tag === "BotMemoryConflictError"
            ? "conflict"
            : cause._tag === "BotMemoryPathError" ||
                cause._tag === "BotMemoryLimitError" ||
                cause._tag === "BotMemorySecretRejectedError"
              ? "invalid_request"
              : "io_error",
        message: cause.message,
      });

    const requireBot = (botId: Parameters<typeof botStore.getBot>[0]) =>
      botStore.getBot(botId).pipe(
        Effect.mapError(
          (cause) => new BotOperationError({ code: "io_error", message: cause.message }),
        ),
        Effect.filterOrFail(
          (bot): bot is NonNullable<typeof bot> => bot !== null,
          () => new BotOperationError({ code: "not_found", message: "Bot not found." }),
        ),
      );

    return handlers
      .handle(
        "list",
        Effect.fn("environment.bots.list")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* botService.list({ includeArchived: false }).pipe(
            traceLocalHandlerWork,
            Effect.catch((cause) => failEnvironmentInternal("internal_error", cause)),
          );
        }),
      )
      .handle(
        "create",
        Effect.fn("environment.bots.create")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botService.create(args.payload).pipe(
            Effect.map((bot) => ({ bot })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "update",
        Effect.fn("environment.bots.update")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botService.update(args.payload).pipe(
            Effect.map((bot) => ({ bot })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "delete",
        Effect.fn("environment.bots.delete")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botService.delete(args.payload.botId).pipe(
            Effect.map((deleted) => ({ deleted })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "today",
        Effect.fn("environment.bots.today")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* botToday
            .getDigest(args.payload)
            .pipe(traceLocalHandlerWork, Effect.catch(handleBotOperationError));
        }),
      )
      .handle(
        "inboxList",
        Effect.fn("environment.bots.inboxList")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* botStore
            .listInboxItems({
              botId: args.payload.botId,
              status: args.payload.status,
              limit: args.payload.limit,
            })
            .pipe(
              Effect.mapError(
                (cause) => new BotOperationError({ code: "io_error", message: cause.message }),
              ),
              Effect.map((items) => ({ items })),
              traceLocalHandlerWork,
              Effect.catch(handleBotOperationError),
            );
        }),
      )
      .handle(
        "inboxRespond",
        Effect.fn("environment.bots.inboxRespond")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botEventRouter.respondToInboxItem(args.payload).pipe(
            Effect.map((item) => ({ item })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "inboxDismiss",
        Effect.fn("environment.bots.inboxDismiss")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botEventRouter.dismissInboxItem(args.payload).pipe(
            Effect.map((item) => ({ item })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "proposalsList",
        Effect.fn("environment.bots.proposalsList")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* botProposals.list(args.payload).pipe(
            Effect.map((proposals) => ({ proposals })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "proposalsResolve",
        Effect.fn("environment.bots.proposalsResolve")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botProposals.resolve(args.payload).pipe(
            Effect.map((proposal) => ({ proposal })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "routinesList",
        Effect.fn("environment.bots.routinesList")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* botService.listRoutines(args.payload.botId).pipe(
            Effect.map((routines) => ({ routines })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "routineRunTest",
        Effect.fn("environment.bots.routineRunTest")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botService
            .runRoutineTest(args.payload)
            .pipe(traceLocalHandlerWork, Effect.catch(handleBotOperationError));
        }),
      )
      .handle(
        "memoryList",
        Effect.fn("environment.bots.memoryList")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* requireBot(args.payload.botId).pipe(
            Effect.flatMap((bot) => botMemory.listFiles(bot).pipe(Effect.mapError(mapMemoryError))),
            Effect.map((files) => ({ files })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "memoryRead",
        Effect.fn("environment.bots.memoryRead")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* requireBot(args.payload.botId).pipe(
            Effect.flatMap((bot) =>
              botMemory
                .readFile(bot, args.payload.relativePath)
                .pipe(Effect.mapError(mapMemoryError)),
            ),
            Effect.map((file) => ({ file })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "memoryWrite",
        Effect.fn("environment.bots.memoryWrite")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* requireBot(args.payload.botId).pipe(
            Effect.flatMap((bot) =>
              botMemory
                .writeFile(bot, {
                  relativePath: args.payload.relativePath,
                  content: args.payload.content,
                  expectedSha256: args.payload.expectedSha256,
                })
                .pipe(Effect.mapError(mapMemoryError)),
            ),
            Effect.map((file) => ({ file })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "channelsList",
        Effect.fn("environment.bots.channelsList")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* telegram
            .listBindings(args.payload.botId)
            .pipe(traceLocalHandlerWork, Effect.catch(handleBotOperationError));
        }),
      )
      .handle(
        "channelsUpsert",
        Effect.fn("environment.bots.channelsUpsert")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* telegram
            .configure(args.payload)
            .pipe(traceLocalHandlerWork, Effect.catch(handleBotOperationError));
        }),
      )
      .handle(
        "channelsApprovePairing",
        Effect.fn("environment.bots.channelsApprovePairing")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* telegram.approvePairing(args.payload).pipe(
            Effect.map((binding) => ({ binding })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "channelsRevoke",
        Effect.fn("environment.bots.channelsRevoke")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* telegram.revokeBinding(args.payload.bindingId).pipe(
            Effect.map((binding) => ({ binding })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "automationSend",
        Effect.fn("environment.bots.automationSend")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* automation
            .sendDelivery(args.payload)
            .pipe(traceLocalHandlerWork, Effect.catch(handleBotOperationError));
        }),
      )
      .handle(
        "automationDelivery",
        Effect.fn("environment.bots.automationDelivery")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* automation.getDelivery(args.params.deliveryId).pipe(
            traceLocalHandlerWork,
            Effect.catch((err) =>
              Effect.gen(function* () {
                if (err.code === "not_found") {
                  return yield* new BotAutomationNotFoundError({
                    code: "not_found",
                    message: err.message,
                    traceId,
                  });
                }
                return yield* failEnvironmentInternal("internal_error", err);
              }),
            ),
          );
        }),
      )
      .handle(
        "telegramWebhook",
        Effect.fn("environment.bots.telegramWebhook")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          const request = yield* HttpServerRequest.HttpServerRequest;
          const secretHeader = request.headers["x-telegram-bot-api-secret-token"];
          const rawBuffer = yield* request.arrayBuffer.pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("Failed reading Telegram webhook body", {
                errorTag: cause._tag,
              }),
            ),
            Effect.mapError(
              () =>
                new EnvironmentHttpInternalServerError({
                  message: "Failed to read webhook request body.",
                }),
            ),
          );
          const rawBody = new Uint8Array(rawBuffer);
          const parsedBody = yield* decodeJsonUnknown(new TextDecoder().decode(rawBody)).pipe(
            Effect.mapError(
              () =>
                // oxlint-disable-next-line t3code/require-error-cause -- invalid client JSON returns 400 without internal parser details.
                new BotAutomationBadRequestError({
                  code: "invalid_request",
                  message: "Invalid JSON payload.",
                  traceId,
                }),
            ),
          );
          return yield* telegram
            .handleWebhook({
              botId: args.params.botId,
              secretHeader: typeof secretHeader === "string" ? secretHeader : undefined,
              rawBody,
              parsedBody,
            })
            .pipe(
              Effect.tapError((cause) =>
                cause.code === "policy_denied" || cause.code === "not_found"
                  ? Effect.void
                  : Effect.logWarning("Telegram webhook handling failed", {
                      botId: args.params.botId,
                      code: cause.code,
                    }),
              ),
              Effect.mapError((err) => {
                if (err.code === "policy_denied") {
                  return new EnvironmentHttpUnauthorizedError({
                    message: "Unauthorized Telegram webhook request.",
                  });
                }
                if (err.code === "not_found") {
                  return new BotAutomationNotFoundError({
                    code: "not_found",
                    message: err.message,
                    traceId,
                  });
                }
                return new EnvironmentHttpInternalServerError({
                  message: "Webhook processing failed.",
                });
              }),
            );
        }),
      );
  }),
);
