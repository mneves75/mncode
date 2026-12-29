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
import * as BotRoomService from "./BotRoomService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTodayService from "./BotTodayService.ts";
import * as BotWorkService from "./BotWorkService.ts";
import * as BotChannelRouter from "./channels/BotChannelRouter.ts";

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
    const channelRouter = yield* BotChannelRouter.BotChannelRouter;
    const botRooms = yield* BotRoomService.BotRoomService;
    const botWork = yield* BotWorkService.BotWorkService;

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
          return yield* channelRouter
            .listBindings(args.payload.botId, args.payload.channelKind)
            .pipe(traceLocalHandlerWork, Effect.catch(handleBotOperationError));
        }),
      )
      .handle(
        "channelsUpsert",
        Effect.fn("environment.bots.channelsUpsert")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* channelRouter
            .configure(args.payload)
            .pipe(traceLocalHandlerWork, Effect.catch(handleBotOperationError));
        }),
      )
      .handle(
        "channelsApprovePairing",
        Effect.fn("environment.bots.channelsApprovePairing")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* channelRouter.approvePairing(args.payload).pipe(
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
          return yield* channelRouter.revokeBinding(args.payload.bindingId).pipe(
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
          return yield* channelRouter
            .handleTelegramWebhook({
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
      )
      .handle(
        "whatsappVerify",
        Effect.fn("environment.bots.whatsappVerify")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          return yield* channelRouter
            .handleWhatsAppChallenge({
              botId: args.params.botId,
              mode: args.query["hub.mode"],
              verifyToken: args.query["hub.verify_token"],
              challenge: args.query["hub.challenge"],
            })
            .pipe(
              Effect.mapError((err) =>
                err.code === "policy_denied"
                  ? new EnvironmentHttpUnauthorizedError({
                      message: "Unauthorized WhatsApp webhook verification.",
                    })
                  : new EnvironmentHttpInternalServerError({
                      message: "Webhook verification failed.",
                    }),
              ),
            );
        }),
      )
      .handle(
        "whatsappWebhook",
        Effect.fn("environment.bots.whatsappWebhook")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          const request = yield* HttpServerRequest.HttpServerRequest;
          const signatureHeader = request.headers["x-hub-signature-256"];
          const rawBuffer = yield* request.arrayBuffer.pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("Failed reading webhook body", {
                botId: args.params.botId,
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
                // oxlint-disable-next-line t3code/require-error-cause -- invalid client JSON returns 400.
                new BotAutomationBadRequestError({
                  code: "invalid_request",
                  message: "Invalid JSON payload.",
                  traceId,
                }),
            ),
          );
          return yield* channelRouter
            .handleWhatsAppWebhook({
              botId: args.params.botId,
              signatureHeader: typeof signatureHeader === "string" ? signatureHeader : undefined,
              rawBody,
              parsedBody,
            })
            .pipe(
              Effect.mapError((err) =>
                err.code === "policy_denied"
                  ? new EnvironmentHttpUnauthorizedError({
                      message: "Unauthorized WhatsApp webhook request.",
                    })
                  : err.code === "not_found"
                    ? new BotAutomationNotFoundError({
                        code: "not_found",
                        message: err.message,
                        traceId,
                      })
                    : new EnvironmentHttpInternalServerError({
                        message: "Webhook processing failed.",
                      }),
              ),
            );
        }),
      )
      .handle(
        "slackWebhook",
        Effect.fn("environment.bots.slackWebhook")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          const request = yield* HttpServerRequest.HttpServerRequest;
          const timestampHeader = request.headers["x-slack-request-timestamp"];
          const signatureHeader = request.headers["x-slack-signature"];
          const rawBuffer = yield* request.arrayBuffer.pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("Failed reading webhook body", {
                botId: args.params.botId,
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
                // oxlint-disable-next-line t3code/require-error-cause -- invalid client JSON returns 400.
                new BotAutomationBadRequestError({
                  code: "invalid_request",
                  message: "Invalid JSON payload.",
                  traceId,
                }),
            ),
          );
          return yield* channelRouter
            .handleSlackWebhook({
              botId: args.params.botId,
              timestampHeader: typeof timestampHeader === "string" ? timestampHeader : undefined,
              signatureHeader: typeof signatureHeader === "string" ? signatureHeader : undefined,
              rawBody,
              parsedBody,
            })
            .pipe(
              Effect.mapError((err) =>
                err.code === "policy_denied"
                  ? new EnvironmentHttpUnauthorizedError({
                      message: "Unauthorized Slack webhook request.",
                    })
                  : err.code === "not_found"
                    ? new BotAutomationNotFoundError({
                        code: "not_found",
                        message: err.message,
                        traceId,
                      })
                    : new EnvironmentHttpInternalServerError({
                        message: "Webhook processing failed.",
                      }),
              ),
            );
        }),
      )
      .handle(
        "discordWebhook",
        Effect.fn("environment.bots.discordWebhook")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          const request = yield* HttpServerRequest.HttpServerRequest;
          const timestampHeader = request.headers["x-signature-timestamp"];
          const signatureHeader = request.headers["x-signature-ed25519"];
          const rawBuffer = yield* request.arrayBuffer.pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("Failed reading webhook body", {
                botId: args.params.botId,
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
                // oxlint-disable-next-line t3code/require-error-cause -- invalid client JSON returns 400.
                new BotAutomationBadRequestError({
                  code: "invalid_request",
                  message: "Invalid JSON payload.",
                  traceId,
                }),
            ),
          );
          return yield* channelRouter
            .handleDiscordWebhook({
              botId: args.params.botId,
              timestampHeader: typeof timestampHeader === "string" ? timestampHeader : undefined,
              signatureHeader: typeof signatureHeader === "string" ? signatureHeader : undefined,
              rawBody,
              parsedBody,
            })
            .pipe(
              Effect.mapError((err) =>
                err.code === "policy_denied"
                  ? new EnvironmentHttpUnauthorizedError({
                      message: "Unauthorized Discord webhook request.",
                    })
                  : err.code === "not_found"
                    ? new BotAutomationNotFoundError({
                        code: "not_found",
                        message: err.message,
                        traceId,
                      })
                    : new EnvironmentHttpInternalServerError({
                        message: "Webhook processing failed.",
                      }),
              ),
            );
        }),
      )
      .handle(
        "roomsList",
        Effect.fn("environment.bots.roomsList")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* botRooms.listRooms(args.payload).pipe(
            Effect.map((rooms) => ({ rooms })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "roomsCreate",
        Effect.fn("environment.bots.roomsCreate")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botRooms.createRoom(args.payload).pipe(
            Effect.map((room) => ({ room })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "roomsUpdate",
        Effect.fn("environment.bots.roomsUpdate")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botRooms.updateRoom(args.payload).pipe(
            Effect.map((room) => ({ room })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "roomsArchive",
        Effect.fn("environment.bots.roomsArchive")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botRooms.archiveRoom(args.payload).pipe(
            Effect.map((room) => ({ room })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "roomsSend",
        Effect.fn("environment.bots.roomsSend")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botRooms
            .sendRoomMessage(args.payload)
            .pipe(traceLocalHandlerWork, Effect.catch(handleBotOperationError));
        }),
      )
      .handle(
        "workList",
        Effect.fn("environment.bots.workList")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* botWork.listWork(args.payload).pipe(
            Effect.map((items) => ({ items })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "workSpawn",
        Effect.fn("environment.bots.workSpawn")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botWork.spawnWorktreeWorker(args.payload).pipe(
            Effect.map((item) => ({ item })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      )
      .handle(
        "workCancel",
        Effect.fn("environment.bots.workCancel")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* botWork.cancelWork(args.payload).pipe(
            Effect.map((item) => ({ item })),
            traceLocalHandlerWork,
            Effect.catch(handleBotOperationError),
          );
        }),
      );
  }),
);
