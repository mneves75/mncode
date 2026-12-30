import { BotId, IsoDateTime } from "@t3tools/contracts/baseSchemas";
import {
  BOT_CHANNEL_PAIRING_CODE_HINT_LEN,
  type BotChannelBinding,
  type BotChannelKind,
} from "@t3tools/contracts/botAutomation";
import { BotOperationError } from "@t3tools/contracts/bots";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import {
  acceptWebhookBody,
  rememberWebhookBody,
  webhookBodyHash,
} from "../../scheduledTasks/webhookReplay.ts";
import {
  sha256Hex,
  telegramSecretKeyFor,
  verifySharedSecretConstantTime,
} from "../BotAutomationPolicy.ts";
import * as BotAutomationService from "../BotAutomationService.ts";
import * as BotAutomationStore from "../BotAutomationStore.ts";
import * as BotEventRouter from "../BotEventRouter.ts";
import * as BotStore from "../BotStore.ts";
import { decodeChannelCallbackData, resolveOptionAnswersFromInboxItem } from "./ChannelTypes.ts";

export interface InboundChannelMessage {
  readonly channelKind: BotChannelKind;
  readonly updateId: string;
  readonly externalPeerId: string;
  readonly externalChatId: string;
  readonly displayName: string | null;
  readonly text: string;
}

export interface ChannelAdapter {
  readonly kind: BotChannelKind;
  readonly parseInbound: (payload: unknown) => InboundChannelMessage | null;
}

export interface TelegramWebhookResult {
  readonly ok: boolean;
  readonly status: "accepted" | "deduplicated" | "pairing_required" | "ignored";
  readonly pairingCodeHint?: string | undefined;
}

const secretKeyFor = telegramSecretKeyFor;

const SYNTHETIC_TELEGRAM_SENDER_IDS = new Set(["1087968824", "136817688", "777000"]);
const MAX_PENDING_BINDINGS_PER_BOT = 50;
const MAX_PAIRING_ATTEMPTS = 5;
const PAIRING_CODE_LENGTH = 8;
const MAX_TELEGRAM_MESSAGES_PER_BINDING_PER_HOUR = 20;
const MAX_TELEGRAM_MESSAGES_PER_BOT_PER_HOUR = 60;
const HOUR_MS = 60 * 60 * 1000;
const TELEGRAM_SEND_TIMEOUT_MS = 10_000;

export interface TelegramInlineKeyboardMarkup {
  readonly inline_keyboard: ReadonlyArray<
    ReadonlyArray<{ readonly text: string; readonly callback_data: string }>
  >;
}

export class TelegramOutboundTransport extends Context.Service<
  TelegramOutboundTransport,
  {
    readonly sendMessage: (input: {
      readonly botToken: string;
      readonly chatId: string;
      readonly text: string;
      readonly replyMarkup?: TelegramInlineKeyboardMarkup | undefined;
      readonly replyToMessageId?: string | number | undefined;
    }) => Effect.Effect<void, BotOperationError>;
    readonly answerCallbackQuery?: (input: {
      readonly botToken: string;
      readonly callbackQueryId: string;
      readonly text?: string | undefined;
    }) => Effect.Effect<void, BotOperationError>;
  }
>()("t3/bots/channels/TelegramChannelAdapter/TelegramOutboundTransport") {}

const PAIRING_CODE_PATTERN = /^[0-9A-F]{8}$/;
const TelegramSendMessageResponse = Schema.Struct({
  ok: Schema.Boolean,
});
const decodeTelegramSendMessageResponse = Schema.decodeUnknownEffect(TelegramSendMessageResponse);

export const defaultTelegramOutboundTransport: TelegramOutboundTransport["Service"] = {
  sendMessage: Effect.fn("TelegramOutboundTransport.sendMessage")(
    function* (input) {
      const client = yield* HttpClient.HttpClient;
      const request = yield* HttpClientRequest.post(
        `https://api.telegram.org/bot${encodeURIComponent(input.botToken)}/sendMessage`,
      ).pipe(
        HttpClientRequest.bodyJson({
          chat_id: input.chatId,
          text: input.text,
          ...(input.replyMarkup !== undefined ? { reply_markup: input.replyMarkup } : {}),
          ...(input.replyToMessageId !== undefined
            ? { reply_to_message_id: input.replyToMessageId }
            : {}),
        }),
      );
      const response = yield* client
        .execute(request)
        .pipe(Effect.timeout(Duration.millis(TELEGRAM_SEND_TIMEOUT_MS)));
      if (response.status < 200 || response.status >= 300) {
        return yield* new BotOperationError({
          code: "io_error",
          message: "Failed to deliver Telegram message.",
        });
      }
      const payload = yield* response.json;
      const decoded = yield* decodeTelegramSendMessageResponse(payload);
      if (!decoded.ok) {
        return yield* new BotOperationError({
          code: "io_error",
          message: "Failed to deliver Telegram message.",
        });
      }
    },
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.mapError(
      () =>
        // oxlint-disable-next-line t3code/require-error-cause -- Telegram request URL embeds botToken; omit raw cause to prevent secret leakage.
        new BotOperationError({
          code: "io_error",
          message: "Failed to deliver Telegram message.",
        }),
    ),
  ),
  answerCallbackQuery: Effect.fn("TelegramOutboundTransport.answerCallbackQuery")(
    function* (input) {
      const client = yield* HttpClient.HttpClient;
      const request = yield* HttpClientRequest.post(
        `https://api.telegram.org/bot${encodeURIComponent(input.botToken)}/answerCallbackQuery`,
      ).pipe(
        HttpClientRequest.bodyJson({
          callback_query_id: input.callbackQueryId,
          ...(input.text !== undefined ? { text: input.text } : {}),
        }),
      );
      yield* client
        .execute(request)
        .pipe(Effect.timeout(Duration.millis(TELEGRAM_SEND_TIMEOUT_MS)));
    },
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.mapError(
      () =>
        // oxlint-disable-next-line t3code/require-error-cause -- Telegram request URL embeds botToken; omit raw cause to prevent secret leakage.
        new BotOperationError({
          code: "io_error",
          message: "Failed to answer Telegram callback query.",
        }),
    ),
  ),
};
const defaultOutboundTransport = defaultTelegramOutboundTransport;

function consumeSlidingWindow(
  buckets: Map<string, Array<number>>,
  key: string,
  nowMs: number,
  limit: number,
): boolean {
  const cutoff = nowMs - HOUR_MS;
  const existing = buckets.get(key);
  const active = existing === undefined ? [] : existing.filter((ts) => ts > cutoff);
  if (active.length >= limit) {
    buckets.set(key, active);
    return false;
  }
  active.push(nowMs);
  buckets.delete(key);
  buckets.set(key, active);
  if (buckets.size > 500) {
    const oldest = buckets.keys().next().value;
    if (oldest !== undefined) buckets.delete(oldest);
  }
  return true;
}

function parseTelegramUpdate(payload: unknown, botHandle?: string): InboundChannelMessage | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as Record<string, unknown>;
  const updateId = record.update_id;
  const message = record.message as Record<string, unknown> | undefined;
  if (typeof updateId !== "number" && typeof updateId !== "string") return null;
  if (!message || typeof message.text !== "string" || message.text.trim().length === 0) {
    return null;
  }
  // Reject delegated channel/anonymous senders because Telegram assigns shared compatibility `from.id` values.
  if (message.sender_chat !== undefined && message.sender_chat !== null) return null;
  const from = message.from as Record<string, unknown> | undefined;
  const chat = message.chat as Record<string, unknown> | undefined;
  if (from?.id === undefined || chat?.id === undefined || from.is_bot === true) return null;
  const chatType = chat.type;
  if (chatType !== "private" && chatType !== "group" && chatType !== "supergroup") return null;
  let text = message.text;
  if (chatType !== "private") {
    const replyFrom = (
      message.reply_to_message as { readonly from?: { readonly is_bot?: boolean } } | undefined
    )?.from;
    const isReplyToBot = replyFrom?.is_bot === true;
    const isCommand = text.trimStart().startsWith("/");
    const handleLower = botHandle?.toLowerCase();
    const mentionMatch = handleLower
      ? new RegExp(
          `(^|\\s)@${handleLower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\b|\\s|$)`,
          "iu",
        ).exec(text)
      : null;
    if (!isReplyToBot && !isCommand && mentionMatch === null) {
      return null;
    }
    if (mentionMatch !== null) {
      text = text.replace(mentionMatch[0], mentionMatch[1] ?? "").trim();
      if (text.length === 0) return null;
    }
  }
  const externalPeerId = String(from.id);
  if (SYNTHETIC_TELEGRAM_SENDER_IDS.has(externalPeerId)) return null;
  const displayName =
    typeof from.username === "string"
      ? `@${from.username}`
      : typeof from.first_name === "string"
        ? from.first_name
        : null;
  return {
    channelKind: "telegram",
    updateId: String(updateId),
    externalPeerId,
    externalChatId: String(chat.id),
    displayName,
    text,
  };
}

interface ParsedTelegramCallbackQuery {
  readonly updateId: string;
  readonly callbackQueryId: string;
  readonly externalPeerId: string;
  readonly externalChatId: string;
  readonly data: string;
}

function parseTelegramCallbackQuery(payload: unknown): ParsedTelegramCallbackQuery | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as Record<string, unknown>;
  const updateId = record.update_id;
  const cb = record.callback_query as Record<string, unknown> | undefined;
  if (typeof updateId !== "number" && typeof updateId !== "string") return null;
  if (!cb || typeof cb.id !== "string" || typeof cb.data !== "string") return null;
  const from = cb.from as Record<string, unknown> | undefined;
  const msg = cb.message as Record<string, unknown> | undefined;
  const chat = msg?.chat as Record<string, unknown> | undefined;
  if (from?.id === undefined || chat?.id === undefined || from.is_bot === true) return null;
  const externalPeerId = String(from.id);
  if (SYNTHETIC_TELEGRAM_SENDER_IDS.has(externalPeerId)) return null;
  return {
    updateId: String(updateId),
    callbackQueryId: cb.id,
    externalPeerId,
    externalChatId: String(chat.id),
    data: cb.data,
  };
}

function stripHash(binding: BotAutomationStore.StoredChannelBinding): BotChannelBinding {
  const { pairingCodeHash: _hash, ...publicBinding } = binding;
  return publicBinding;
}

export class TelegramChannelService extends Context.Service<
  TelegramChannelService,
  {
    readonly listBindings: (
      botId: BotId,
    ) => Effect.Effect<
      { readonly bindings: ReadonlyArray<BotChannelBinding>; readonly configured: boolean },
      BotOperationError
    >;
    readonly configure: (input: {
      readonly botId: BotId;
      readonly botToken?: string | null | undefined;
      readonly webhookSecret?: string | null | undefined;
      readonly clearSecrets?: boolean | undefined;
    }) => Effect.Effect<{ readonly configured: boolean }, BotOperationError>;
    readonly approvePairing: (input: {
      readonly bindingId: string;
      readonly pairingCode: string;
    }) => Effect.Effect<BotChannelBinding, BotOperationError>;
    readonly revokeBinding: (
      bindingId: string,
    ) => Effect.Effect<BotChannelBinding, BotOperationError>;
    readonly handleWebhook: (input: {
      readonly botId: string;
      readonly secretHeader: string | undefined;
      readonly rawBody: Uint8Array;
      readonly parsedBody: unknown;
    }) => Effect.Effect<TelegramWebhookResult, BotOperationError>;
  }
>()("t3/bots/channels/TelegramChannelAdapter/TelegramChannelService") {}

const make = Effect.gen(function* () {
  const automationStore = yield* BotAutomationStore.BotAutomationStore;
  const automationService = yield* BotAutomationService.BotAutomationService;
  const botStore = yield* BotStore.BotStore;
  const secretStoreOpt = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
  const routerOpt = yield* Effect.serviceOption(BotEventRouter.BotEventRouter);
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const outboundOpt = yield* Effect.serviceOption(TelegramOutboundTransport);
  const outbound = Option.isSome(outboundOpt) ? outboundOpt.value : defaultOutboundTransport;
  const bindingLocks = new Map<string, Semaphore.Semaphore>();
  const pairingAttempts = new Map<string, number>();
  const bindingWindow = new Map<string, Array<number>>();
  const botWindow = new Map<string, Array<number>>();
  const getBindingLock = (bindingId: string): Semaphore.Semaphore => {
    let lock = bindingLocks.get(bindingId);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      bindingLocks.set(bindingId, lock);
    }
    return lock;
  };

  const getSecret = (key: string) =>
    Option.isNone(secretStoreOpt)
      ? Effect.undefined
      : secretStoreOpt.value.get(key).pipe(
          Effect.map((val) =>
            Option.isSome(val) ? new TextDecoder().decode(val.value) : undefined,
          ),
          Effect.orElseSucceed(() => undefined),
        );

  const listBindings: TelegramChannelService["Service"]["listBindings"] = Effect.fn(
    "TelegramChannelService.listBindings",
  )(function* (botId) {
    const [bindings, webhookSecret, botToken] = yield* Effect.all([
      automationStore
        .listChannelBindings(botId)
        .pipe(
          Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
        ),
      getSecret(secretKeyFor(botId, "webhookSecret")),
      getSecret(secretKeyFor(botId, "botToken")),
    ]);
    return {
      bindings: bindings.map(stripHash),
      configured:
        typeof webhookSecret === "string" &&
        webhookSecret.length > 0 &&
        typeof botToken === "string" &&
        botToken.length > 0,
    };
  });

  const configure: TelegramChannelService["Service"]["configure"] = Effect.fn(
    "TelegramChannelService.configure",
  )(function* (input) {
    if (Option.isNone(secretStoreOpt)) {
      return yield* new BotOperationError({
        code: "internal_error",
        message: "ServerSecretStore is unavailable.",
      });
    }
    const tokenKey = secretKeyFor(input.botId, "botToken");
    const secretKey = secretKeyFor(input.botId, "webhookSecret");
    if (input.clearSecrets === true) {
      yield* Effect.all([
        secretStoreOpt.value.remove(tokenKey),
        secretStoreOpt.value.remove(secretKey),
      ]).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Failed to clear Telegram channel secrets", {
            botId: input.botId,
            cause,
          }),
        ),
        Effect.mapError(
          () =>
            new BotOperationError({
              code: "io_error",
              message: "Failed to clear Telegram credentials.",
            }),
        ),
      );
      return { configured: false };
    }
    if (
      input.botToken !== undefined &&
      input.botToken !== null &&
      input.botToken.trim().length > 0
    ) {
      yield* secretStoreOpt.value
        .set(tokenKey, new TextEncoder().encode(input.botToken.trim()))
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Failed to save Telegram bot token", { botId: input.botId, cause }),
          ),
          Effect.mapError(
            () =>
              new BotOperationError({
                code: "io_error",
                message: "Failed to save Telegram bot token.",
              }),
          ),
        );
    }
    if (
      input.webhookSecret !== undefined &&
      input.webhookSecret !== null &&
      input.webhookSecret.trim().length > 0
    ) {
      yield* secretStoreOpt.value
        .set(secretKey, new TextEncoder().encode(input.webhookSecret.trim()))
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Failed to save Telegram webhook secret", {
              botId: input.botId,
              cause,
            }),
          ),
          Effect.mapError(
            () =>
              new BotOperationError({
                code: "io_error",
                message: "Failed to save Telegram webhook secret.",
              }),
          ),
        );
    }
    const [currentSecret, currentToken] = yield* Effect.all([
      getSecret(secretKey),
      getSecret(tokenKey),
    ]);
    return {
      configured:
        typeof currentSecret === "string" &&
        currentSecret.length > 0 &&
        typeof currentToken === "string" &&
        currentToken.length > 0,
    };
  });

  const approvePairing: TelegramChannelService["Service"]["approvePairing"] = Effect.fn(
    "TelegramChannelService.approvePairing",
  )(function* (input) {
    const binding = yield* automationStore
      .getChannelBinding(input.bindingId)
      .pipe(
        Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
      );
    if (binding === null) {
      return yield* new BotOperationError({
        code: "not_found",
        message: "Channel binding not found.",
      });
    }
    if (binding.pairingStatus !== "pending" || binding.pairingCodeHash === null) {
      return yield* new BotOperationError({
        code: "conflict",
        message: "Channel pairing is no longer pending.",
      });
    }
    const normalizedCode =
      typeof input.pairingCode === "string" ? input.pairingCode.trim().toUpperCase() : "";
    if (!PAIRING_CODE_PATTERN.test(normalizedCode)) {
      return yield* new BotOperationError({
        code: "invalid_request",
        message: "Pairing code must be 8 hexadecimal characters.",
      });
    }
    const expectedHash = binding.pairingCodeHash;
    const codeMatches = verifySharedSecretConstantTime(sha256Hex(normalizedCode), expectedHash);
    if (!codeMatches) {
      const attempts = (pairingAttempts.get(binding.id) ?? 0) + 1;
      if (attempts >= MAX_PAIRING_ATTEMPTS) {
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const revoked = yield* automationStore
          .updateChannelBindingStatus({
            id: binding.id,
            status: "revoked",
            expectedStatus: "pending",
            expectedPairingCodeHash: expectedHash,
            nowIso,
          })
          .pipe(
            Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
          );
        if (revoked) {
          pairingAttempts.delete(binding.id);
          yield* botStore.notifyChanged();
        }
        return yield* new BotOperationError({
          code: "policy_denied",
          message: "Too many invalid pairing attempts; this chat has been revoked.",
        });
      }
      pairingAttempts.set(binding.id, attempts);
      return yield* new BotOperationError({
        code: "policy_denied",
        message: "Pairing code does not match.",
      });
    }
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const updated = yield* automationStore
      .updateChannelBindingStatus({
        id: binding.id,
        status: "approved",
        expectedStatus: "pending",
        expectedPairingCodeHash: expectedHash,
        nowIso,
      })
      .pipe(
        Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
      );
    if (!updated) {
      return yield* new BotOperationError({
        code: "conflict",
        message: "Channel pairing is no longer pending.",
      });
    }
    pairingAttempts.delete(binding.id);
    yield* botStore.notifyChanged();
    return stripHash({
      ...binding,
      pairingStatus: "approved",
      pairingCodeHash: null,
      updatedAt: nowIso as IsoDateTime,
    });
  });

  const revokeBinding: TelegramChannelService["Service"]["revokeBinding"] = Effect.fn(
    "TelegramChannelService.revokeBinding",
  )(function* (bindingId) {
    const binding = yield* automationStore
      .getChannelBinding(bindingId)
      .pipe(
        Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
      );
    if (binding === null) {
      return yield* new BotOperationError({
        code: "not_found",
        message: "Channel binding not found.",
      });
    }
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    yield* automationStore
      .updateChannelBindingStatus({ id: binding.id, status: "revoked", nowIso })
      .pipe(
        Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
      );
    pairingAttempts.delete(bindingId);
    yield* botStore.notifyChanged();
    return stripHash({
      ...binding,
      pairingStatus: "revoked",
      pairingCodeHash: null,
      updatedAt: nowIso as IsoDateTime,
    });
  });

  const handleWebhook: TelegramChannelService["Service"]["handleWebhook"] = Effect.fn(
    "TelegramChannelService.handleWebhook",
  )(function* (input) {
    const botId = BotId.make(input.botId);
    const bot = yield* botStore
      .getBot(botId)
      .pipe(
        Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
      );
    if (bot === null || bot.archivedAt !== null) {
      return yield* new BotOperationError({
        code: "policy_denied",
        message: "Invalid Telegram webhook secret token.",
      });
    }
    const expectedSecret = yield* getSecret(secretKeyFor(botId, "webhookSecret"));
    if (!verifySharedSecretConstantTime(input.secretHeader, expectedSecret)) {
      return yield* new BotOperationError({
        code: "policy_denied",
        message: "Invalid Telegram webhook secret token.",
      });
    }

    const scope = `telegram:${botId}`;
    const bodyHash = webhookBodyHash(input.rawBody);
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const replay = yield* rememberWebhookBody({
      scope,
      bodyHash,
      now: nowMs,
      acceptedBy: null,
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.tapError((cause) =>
        Effect.logWarning("Webhook replay check failed", { botId, cause }),
      ),
      Effect.mapError(
        () => new BotOperationError({ code: "io_error", message: "Webhook replay check failed." }),
      ),
    );
    if (replay.acceptedBy !== null || replay.stale) {
      return { ok: true, status: "deduplicated" };
    }

    const callbackQuery = parseTelegramCallbackQuery(input.parsedBody);
    if (callbackQuery !== null) {
      const decoded = decodeChannelCallbackData(callbackQuery.data);
      const binding = yield* automationStore
        .findChannelBinding({
          botId,
          channelKind: "telegram",
          externalPeerId: callbackQuery.externalPeerId,
          externalChatId: callbackQuery.externalChatId,
        })
        .pipe(Effect.orElseSucceed(() => null));
      let ackText = "Ignored";
      let status: TelegramWebhookResult["status"] = "ignored";
      if (binding?.pairingStatus === "approved" && decoded !== null && Option.isSome(routerOpt)) {
        const item = yield* botStore
          .getInboxItem(decoded.inboxItemId)
          .pipe(Effect.orElseSucceed(() => null));
        if (item !== null && item.botId === botId) {
          const answers =
            decoded.action === "option"
              ? resolveOptionAnswersFromInboxItem(item, decoded.optionIndex)
              : undefined;
          const responded = yield* routerOpt.value
            .respondToInboxItem({
              botId,
              itemId: decoded.inboxItemId,
              ...(decoded.action === "approve"
                ? { decision: "accept" as const }
                : decoded.action === "decline"
                  ? { decision: "decline" as const }
                  : answers !== undefined
                    ? { answers }
                    : {}),
            })
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
          if (responded) {
            ackText = decoded.action === "decline" ? "Declined" : "Recorded";
            status = "accepted";
          }
        }
      }
      const botToken = yield* getSecret(secretKeyFor(botId, "botToken"));
      if (botToken && outbound.answerCallbackQuery) {
        yield* outbound
          .answerCallbackQuery({
            botToken,
            callbackQueryId: callbackQuery.callbackQueryId,
            text: ackText,
          })
          .pipe(Effect.ignore);
      }
      yield* acceptWebhookBody(scope, bodyHash, `callback:${nowMs}`).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.ignore,
      );
      return { ok: true, status };
    }

    const inbound = parseTelegramUpdate(input.parsedBody, bot.handle);
    if (inbound === null) {
      yield* acceptWebhookBody(scope, bodyHash, `ignored:${nowMs}`).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.ignore,
      );
      return { ok: true, status: "ignored" };
    }

    const binding = yield* automationStore
      .findChannelBinding({
        botId,
        channelKind: "telegram",
        externalPeerId: inbound.externalPeerId,
        externalChatId: inbound.externalChatId,
      })
      .pipe(
        Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
      );

    if (binding === null || binding.pairingStatus !== "approved") {
      if (binding?.pairingStatus === "revoked") {
        yield* acceptWebhookBody(scope, bodyHash, `revoked:${nowMs}`).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.ignore,
        );
        return { ok: true, status: "ignored" };
      }
      if (binding !== null && binding.pairingStatus === "pending") {
        yield* acceptWebhookBody(scope, bodyHash, `pairing:${nowMs}`).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.ignore,
        );
        return {
          ok: true,
          status: "pairing_required",
          ...(binding.pairingCodeHint === null ? {} : { pairingCodeHint: binding.pairingCodeHint }),
        };
      }
      const botToken = yield* getSecret(secretKeyFor(botId, "botToken"));
      if (typeof botToken !== "string" || botToken.trim().length === 0) {
        yield* Effect.logWarning(
          "Telegram bot token missing; ignoring unpaired chat without creating binding",
          { botId },
        );
        yield* acceptWebhookBody(scope, bodyHash, `pairing_unconfigured:${nowMs}`).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.ignore,
        );
        return { ok: true, status: "ignored" };
      }
      const codeRaw = (yield* random.uuidV4())
        .replaceAll("-", "")
        .slice(0, PAIRING_CODE_LENGTH)
        .toUpperCase();
      const pairingCodeHash = sha256Hex(codeRaw);
      const hint = codeRaw.slice(-BOT_CHANNEL_PAIRING_CODE_HINT_LEN);
      const bindingId = `cb_${yield* random.uuidV4()}`;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const reserved = yield* automationStore
        .reservePendingChannelBinding({
          binding: {
            id: bindingId,
            botId,
            channelKind: "telegram",
            externalPeerId: inbound.externalPeerId,
            externalChatId: inbound.externalChatId,
            displayName: inbound.displayName,
            threadId: null,
            pairingStatus: "pending",
            pairingCodeHash,
            pairingCodeHint: hint,
            createdAt: nowIso as IsoDateTime,
            updatedAt: nowIso as IsoDateTime,
          },
          maxPending: MAX_PENDING_BINDINGS_PER_BOT,
        })
        .pipe(
          Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
        );
      if (!reserved) {
        yield* acceptWebhookBody(scope, bodyHash, `pairing_rejected:${nowMs}`).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.ignore,
        );
        return { ok: true, status: "ignored" };
      }
      const delivered = yield* outbound
        .sendMessage({
          botToken,
          chatId: inbound.externalChatId,
          text: `mncode pairing code: ${codeRaw}\nEnter this code in mncode to approve this chat.`,
        })
        .pipe(
          Effect.as(true),
          Effect.catch((err) =>
            Effect.logWarning("Failed to send Telegram pairing code; releasing reservation", {
              botId,
              code: err.code,
            }).pipe(Effect.as(false)),
          ),
        );
      if (!delivered) {
        yield* automationStore
          .deleteChannelBindingIfPendingWithHash({
            id: bindingId,
            expectedPairingCodeHash: pairingCodeHash,
          })
          .pipe(Effect.ignore);
        yield* acceptWebhookBody(scope, bodyHash, `pairing_failed:${nowMs}`).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.ignore,
        );
        return { ok: true, status: "ignored" };
      }
      yield* botStore.notifyChanged();
      yield* acceptWebhookBody(scope, bodyHash, `pairing:${nowMs}`).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.ignore,
      );
      return { ok: true, status: "pairing_required", pairingCodeHint: hint };
    }

    const sent = yield* getBindingLock(binding.id).withPermits(1)(
      Effect.gen(function* () {
        const freshBinding = yield* automationStore
          .getChannelBinding(binding.id)
          .pipe(
            Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
          );
        if (freshBinding === null || freshBinding.pairingStatus !== "approved") {
          return null;
        }
        if (
          !consumeSlidingWindow(
            bindingWindow,
            freshBinding.id,
            nowMs,
            MAX_TELEGRAM_MESSAGES_PER_BINDING_PER_HOUR,
          ) ||
          !consumeSlidingWindow(botWindow, botId, nowMs, MAX_TELEGRAM_MESSAGES_PER_BOT_PER_HOUR)
        ) {
          return yield* new BotOperationError({
            code: "rate_limited",
            message: "Telegram message rate limit exceeded for this bot.",
          });
        }
        const dispatched = yield* automationService.sendDelivery({
          botHandleOrId: botId,
          idempotencyKey: `tg:${inbound.updateId}`,
          message: inbound.text,
          source: "telegram",
          ...(freshBinding.threadId === null
            ? { threadMode: "new" as const }
            : { targetThreadId: freshBinding.threadId }),
        });
        if (freshBinding.threadId === null && dispatched.delivery.threadId !== null) {
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* automationStore
            .setChannelBindingThreadIfApproved({
              id: freshBinding.id,
              threadId: dispatched.delivery.threadId,
              nowIso,
            })
            .pipe(
              Effect.tapError((cause) =>
                Effect.logWarning("Failed persisting Telegram binding threadId", {
                  bindingId: freshBinding.id,
                  cause,
                }),
              ),
              Effect.ignore,
            );
        }
        return dispatched;
      }),
    );
    if (sent === null) {
      yield* acceptWebhookBody(scope, bodyHash, `revoked:${nowMs}`).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.ignore,
      );
      return { ok: true, status: "ignored" };
    }
    yield* acceptWebhookBody(scope, bodyHash, sent.delivery.id).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.ignore,
    );
    return {
      ok: true,
      status: sent.deduplicated ? "deduplicated" : "accepted",
    };
  });

  return TelegramChannelService.of({
    listBindings,
    configure,
    approvePairing,
    revokeBinding,
    handleWebhook,
  });
});

export const layer = Layer.effect(TelegramChannelService, make);
