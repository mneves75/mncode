import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { BotOperationError } from "@t3tools/contracts/bots";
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
import * as BotService from "./BotService.ts";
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
    const automation = yield* BotAutomationService.BotAutomationService;
    const telegram = yield* TelegramChannelService.TelegramChannelService;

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
