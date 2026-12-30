// oxlint-disable-next-line effecttsgo/node-builtin-import -- Meta webhook verification uses HMAC-SHA256.
import * as NodeCrypto from "node:crypto";

import { BotId, IsoDateTime } from "@t3tools/contracts/baseSchemas";
import {
  BOT_CHANNEL_PAIRING_CODE_HINT_LEN,
  type BotChannelBinding,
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
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import {
  acceptWebhookBody,
  rememberWebhookBody,
  webhookBodyHash,
} from "../../scheduledTasks/webhookReplay.ts";
import {
  channelSecretKeyFor,
  sha256Hex,
  verifySharedSecretConstantTime,
} from "../BotAutomationPolicy.ts";
import * as BotAutomationService from "../BotAutomationService.ts";
import * as BotAutomationStore from "../BotAutomationStore.ts";
import * as BotEventRouter from "../BotEventRouter.ts";
import * as BotStore from "../BotStore.ts";
import {
  type ChannelInteractiveButton,
  type ChannelWebhookResult,
  consumeChannelSlidingWindow,
  decodeChannelCallbackData,
  resolveOptionAnswersFromInboxItem,
} from "./ChannelTypes.ts";

const MAX_PENDING_BINDINGS_PER_BOT = 50;
const MAX_PAIRING_ATTEMPTS = 5;
const PAIRING_CODE_LENGTH = 8;
const MAX_MESSAGES_PER_BINDING_PER_HOUR = 20;
const MAX_MESSAGES_PER_BOT_PER_HOUR = 60;
const PAIRING_CODE_PATTERN = /^[0-9A-F]{8}$/;
const SEND_TIMEOUT_MS = 10_000;

export class WhatsAppOutboundTransport extends Context.Service<
  WhatsAppOutboundTransport,
  {
    readonly sendMessage: (input: {
      readonly accessToken: string;
      readonly phoneNumberId: string;
      readonly to: string;
      readonly text: string;
      readonly buttons?: ReadonlyArray<ChannelInteractiveButton> | undefined;
    }) => Effect.Effect<void, BotOperationError>;
  }
>()("t3/bots/channels/WhatsAppChannelAdapter/WhatsAppOutboundTransport") {}

export const defaultWhatsAppOutboundTransport: WhatsAppOutboundTransport["Service"] = {
  sendMessage: Effect.fn("WhatsAppOutboundTransport.sendMessage")(
    function* (input) {
      const client = yield* HttpClient.HttpClient;
      const body =
        input.buttons && input.buttons.length > 0 && input.buttons.length <= 3
          ? {
              messaging_product: "whatsapp",
              to: input.to,
              type: "interactive",
              interactive: {
                type: "button",
                body: { text: input.text.slice(0, 1024) },
                action: {
                  buttons: input.buttons.map((b) => ({
                    type: "reply",
                    reply: { id: b.callbackData, title: b.label.slice(0, 20) },
                  })),
                },
              },
            }
          : {
              messaging_product: "whatsapp",
              to: input.to,
              type: "text",
              text: { body: input.text },
            };
      const request = yield* HttpClientRequest.post(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(input.phoneNumberId)}/messages`,
      ).pipe(
        HttpClientRequest.setHeader("Authorization", `Bearer ${input.accessToken}`),
        HttpClientRequest.bodyJson(body),
      );
      const response = yield* client
        .execute(request)
        .pipe(Effect.timeout(Duration.millis(SEND_TIMEOUT_MS)));
      if (response.status < 200 || response.status >= 300) {
        return yield* new BotOperationError({
          code: "io_error",
          message: "Failed to deliver WhatsApp message.",
        });
      }
    },
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.mapError(
      () =>
        // oxlint-disable-next-line t3code/require-error-cause -- Omit raw error to keep Meta access token out of logs.
        new BotOperationError({
          code: "io_error",
          message: "Failed to deliver WhatsApp message.",
        }),
    ),
  ),
};

function stripHash(binding: BotAutomationStore.StoredChannelBinding): BotChannelBinding {
  const { pairingCodeHash: _hash, ...publicBinding } = binding;
  return publicBinding;
}

function verifyMetaSignature(
  rawBody: Uint8Array,
  signatureHeader: string | undefined,
  appSecret: string | undefined,
): boolean {
  if (!signatureHeader || !appSecret || !signatureHeader.startsWith("sha256=")) return false;
  const expectedHex = NodeCrypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  return verifySharedSecretConstantTime(signatureHeader.slice("sha256=".length), expectedHex);
}

interface ParsedWhatsAppEvent {
  readonly kind: "text" | "callback";
  readonly messageId: string;
  readonly from: string;
  readonly displayName: string | null;
  readonly text?: string | undefined;
  readonly callbackData?: string | undefined;
}

function parseWhatsAppPayload(payload: unknown): ReadonlyArray<ParsedWhatsAppEvent> {
  if (typeof payload !== "object" || payload === null) return [];
  const entries = (payload as { readonly entry?: unknown }).entry;
  if (!Array.isArray(entries)) return [];
  const out: Array<ParsedWhatsAppEvent> = [];
  for (const entry of entries) {
    const changes = (entry as { readonly changes?: unknown })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const value = (change as { readonly value?: unknown })?.value as
        | {
            readonly contacts?: ReadonlyArray<{
              readonly wa_id?: string;
              readonly profile?: { readonly name?: string };
            }>;
            readonly messages?: ReadonlyArray<{
              readonly id?: string;
              readonly from?: string;
              readonly type?: string;
              readonly text?: { readonly body?: string };
              readonly interactive?: {
                readonly button_reply?: { readonly id?: string };
                readonly list_reply?: { readonly id?: string };
              };
            }>;
          }
        | undefined;
      if (!value || !Array.isArray(value.messages)) continue;
      const names = new Map<string, string>();
      for (const contact of value.contacts ?? []) {
        if (contact.wa_id && contact.profile?.name) names.set(contact.wa_id, contact.profile.name);
      }
      for (const msg of value.messages) {
        if (!msg.id || !msg.from) continue;
        const displayName = names.get(msg.from) ?? null;
        if (msg.type === "text" && typeof msg.text?.body === "string" && msg.text.body.trim()) {
          out.push({
            kind: "text",
            messageId: msg.id,
            from: msg.from,
            displayName,
            text: msg.text.body,
          });
        } else if (msg.type === "interactive") {
          const callbackData =
            msg.interactive?.button_reply?.id ?? msg.interactive?.list_reply?.id ?? undefined;
          if (callbackData) {
            out.push({
              kind: "callback",
              messageId: msg.id,
              from: msg.from,
              displayName,
              callbackData,
            });
          }
        }
      }
    }
  }
  return out;
}

export class WhatsAppChannelService extends Context.Service<
  WhatsAppChannelService,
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
      readonly phoneNumberId?: string | null | undefined;
      readonly verifyToken?: string | null | undefined;
      readonly clearSecrets?: boolean | undefined;
    }) => Effect.Effect<{ readonly configured: boolean }, BotOperationError>;
    readonly approvePairing: (input: {
      readonly bindingId: string;
      readonly pairingCode: string;
    }) => Effect.Effect<BotChannelBinding, BotOperationError>;
    readonly revokeBinding: (
      bindingId: string,
    ) => Effect.Effect<BotChannelBinding, BotOperationError>;
    readonly verifyChallenge: (input: {
      readonly botId: string;
      readonly mode: string | undefined;
      readonly verifyToken: string | undefined;
      readonly challenge: string | undefined;
    }) => Effect.Effect<string, BotOperationError>;
    readonly handleWebhook: (input: {
      readonly botId: string;
      readonly signatureHeader: string | undefined;
      readonly rawBody: Uint8Array;
      readonly parsedBody: unknown;
    }) => Effect.Effect<ChannelWebhookResult, BotOperationError>;
  }
>()("t3/bots/channels/WhatsAppChannelAdapter/WhatsAppChannelService") {}

const make = Effect.gen(function* () {
  const automationStore = yield* BotAutomationStore.BotAutomationStore;
  const automationService = yield* BotAutomationService.BotAutomationService;
  const botStore = yield* BotStore.BotStore;
  const secretStoreOpt = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
  const routerOpt = yield* Effect.serviceOption(BotEventRouter.BotEventRouter);
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const outboundOpt = yield* Effect.serviceOption(WhatsAppOutboundTransport);
  const outbound = Option.isSome(outboundOpt)
    ? outboundOpt.value
    : defaultWhatsAppOutboundTransport;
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

  const isConfiguredFor = Effect.fn("WhatsAppChannelService.isConfiguredFor")(function* (
    botId: BotId,
  ) {
    const [token, secret, phoneNumberId] = yield* Effect.all([
      getSecret(channelSecretKeyFor(botId, "whatsapp", "botToken")),
      getSecret(channelSecretKeyFor(botId, "whatsapp", "webhookSecret")),
      getSecret(channelSecretKeyFor(botId, "whatsapp", "phoneNumberId")),
    ]);
    return Boolean(token && secret && phoneNumberId);
  });

  const listBindings: WhatsAppChannelService["Service"]["listBindings"] = Effect.fn(
    "WhatsAppChannelService.listBindings",
  )(function* (botId) {
    const [bindings, configured] = yield* Effect.all([
      automationStore
        .listChannelBindings(botId, "whatsapp")
        .pipe(
          Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
        ),
      isConfiguredFor(botId),
    ]);
    return { bindings: bindings.map(stripHash), configured };
  });

  const configure: WhatsAppChannelService["Service"]["configure"] = Effect.fn(
    "WhatsAppChannelService.configure",
  )(function* (input) {
    if (Option.isNone(secretStoreOpt)) {
      return yield* new BotOperationError({
        code: "internal_error",
        message: "ServerSecretStore is unavailable.",
      });
    }
    const keys = [
      ["botToken", input.botToken],
      ["webhookSecret", input.webhookSecret],
      ["phoneNumberId", input.phoneNumberId],
      ["verifyToken", input.verifyToken],
    ] as const;
    if (input.clearSecrets === true) {
      yield* Effect.forEach(
        keys,
        ([field]) =>
          secretStoreOpt.value.remove(channelSecretKeyFor(input.botId, "whatsapp", field)),
        { discard: true },
      ).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Failed clearing WhatsApp secrets", { botId: input.botId, cause }),
        ),
        Effect.mapError(
          () =>
            new BotOperationError({
              code: "io_error",
              message: "Failed to clear WhatsApp credentials.",
            }),
        ),
      );
      return { configured: false };
    }
    for (const [field, value] of keys) {
      if (typeof value === "string" && value.trim().length > 0) {
        yield* secretStoreOpt.value
          .set(
            channelSecretKeyFor(input.botId, "whatsapp", field),
            new TextEncoder().encode(value.trim()),
          )
          .pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("Failed saving WhatsApp credential", {
                botId: input.botId,
                field,
                cause,
              }),
            ),
            Effect.mapError(
              () =>
                new BotOperationError({
                  code: "io_error",
                  message: `Failed to save WhatsApp ${field}.`,
                }),
            ),
          );
      }
    }
    return { configured: yield* isConfiguredFor(input.botId) };
  });

  const approvePairing: WhatsAppChannelService["Service"]["approvePairing"] = Effect.fn(
    "WhatsAppChannelService.approvePairing",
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
    const normalized = input.pairingCode.trim().toUpperCase();
    if (!PAIRING_CODE_PATTERN.test(normalized)) {
      return yield* new BotOperationError({
        code: "invalid_request",
        message: "Pairing code must be 8 hexadecimal characters.",
      });
    }
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    if (!verifySharedSecretConstantTime(sha256Hex(normalized), binding.pairingCodeHash)) {
      const attempts = (pairingAttempts.get(binding.id) ?? 0) + 1;
      if (attempts >= MAX_PAIRING_ATTEMPTS) {
        yield* automationStore
          .updateChannelBindingStatus({
            id: binding.id,
            status: "revoked",
            expectedStatus: "pending",
            expectedPairingCodeHash: binding.pairingCodeHash,
            nowIso,
          })
          .pipe(Effect.ignore);
        pairingAttempts.delete(binding.id);
        yield* botStore.notifyChanged();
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
    const updated = yield* automationStore
      .updateChannelBindingStatus({
        id: binding.id,
        status: "approved",
        expectedStatus: "pending",
        expectedPairingCodeHash: binding.pairingCodeHash,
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

  const revokeBinding: WhatsAppChannelService["Service"]["revokeBinding"] = Effect.fn(
    "WhatsAppChannelService.revokeBinding",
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

  const verifyChallenge: WhatsAppChannelService["Service"]["verifyChallenge"] = Effect.fn(
    "WhatsAppChannelService.verifyChallenge",
  )(function* (input) {
    const botId = BotId.make(input.botId);
    const expected = yield* getSecret(channelSecretKeyFor(botId, "whatsapp", "verifyToken"));
    if (
      input.mode !== "subscribe" ||
      !input.challenge ||
      !verifySharedSecretConstantTime(input.verifyToken, expected)
    ) {
      return yield* new BotOperationError({
        code: "policy_denied",
        message: "Invalid WhatsApp webhook verification token.",
      });
    }
    return input.challenge;
  });

  const handleWebhook: WhatsAppChannelService["Service"]["handleWebhook"] = Effect.fn(
    "WhatsAppChannelService.handleWebhook",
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
        message: "Invalid WhatsApp webhook signature.",
      });
    }
    const appSecret = yield* getSecret(channelSecretKeyFor(botId, "whatsapp", "webhookSecret"));
    if (!verifyMetaSignature(input.rawBody, input.signatureHeader, appSecret)) {
      return yield* new BotOperationError({
        code: "policy_denied",
        message: "Invalid WhatsApp webhook signature.",
      });
    }

    const scope = `whatsapp:${botId}`;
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
        Effect.logWarning("WhatsApp webhook replay check failed", { botId, cause }),
      ),
      Effect.mapError(
        () => new BotOperationError({ code: "io_error", message: "Webhook replay check failed." }),
      ),
    );
    if (replay.acceptedBy !== null || replay.stale) {
      return { ok: true, status: "deduplicated" };
    }

    const events = parseWhatsAppPayload(input.parsedBody);
    if (events.length === 0) {
      yield* acceptWebhookBody(scope, bodyHash, `ignored:${nowMs}`).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.ignore,
      );
      return { ok: true, status: "ignored" };
    }

    let lastStatus: ChannelWebhookResult = { ok: true, status: "ignored" };
    for (const evt of events) {
      const binding = yield* automationStore
        .findChannelBinding({
          botId,
          channelKind: "whatsapp",
          externalPeerId: evt.from,
          externalChatId: evt.from,
        })
        .pipe(
          Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
        );

      if (binding === null || binding.pairingStatus !== "approved") {
        if (binding?.pairingStatus === "revoked") continue;
        if (binding?.pairingStatus === "pending") {
          lastStatus = {
            ok: true,
            status: "pairing_required",
            ...(binding.pairingCodeHint ? { pairingCodeHint: binding.pairingCodeHint } : {}),
          };
          continue;
        }
        const accessToken = yield* getSecret(channelSecretKeyFor(botId, "whatsapp", "botToken"));
        const phoneNumberId = yield* getSecret(
          channelSecretKeyFor(botId, "whatsapp", "phoneNumberId"),
        );
        if (!accessToken || !phoneNumberId) continue;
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
              channelKind: "whatsapp",
              externalPeerId: evt.from,
              externalChatId: evt.from,
              displayName: evt.displayName,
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
        if (!reserved) continue;
        const delivered = yield* outbound
          .sendMessage({
            accessToken,
            phoneNumberId,
            to: evt.from,
            text: `mncode pairing code: ${codeRaw}\nEnter this code in mncode to approve this chat.`,
          })
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
        if (!delivered) {
          yield* automationStore
            .deleteChannelBindingIfPendingWithHash({
              id: bindingId,
              expectedPairingCodeHash: pairingCodeHash,
            })
            .pipe(Effect.ignore);
          continue;
        }
        yield* botStore.notifyChanged();
        lastStatus = { ok: true, status: "pairing_required", pairingCodeHint: hint };
        continue;
      }

      if (evt.kind === "callback") {
        const decoded = decodeChannelCallbackData(evt.callbackData);
        if (decoded !== null && Option.isSome(routerOpt)) {
          const item = yield* botStore
            .getInboxItem(decoded.inboxItemId)
            .pipe(Effect.orElseSucceed(() => null));
          if (item !== null && item.botId === botId) {
            const answers =
              decoded.action === "option"
                ? resolveOptionAnswersFromInboxItem(item, decoded.optionIndex)
                : undefined;
            yield* routerOpt.value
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
              .pipe(Effect.ignore);
            lastStatus = { ok: true, status: "accepted" };
          }
        }
        continue;
      }

      if (!evt.text) continue;
      yield* getBindingLock(binding.id).withPermits(1)(
        Effect.gen(function* () {
          if (
            !consumeChannelSlidingWindow(
              bindingWindow,
              binding.id,
              nowMs,
              MAX_MESSAGES_PER_BINDING_PER_HOUR,
            ) ||
            !consumeChannelSlidingWindow(botWindow, botId, nowMs, MAX_MESSAGES_PER_BOT_PER_HOUR)
          ) {
            return;
          }
          const dispatched = yield* automationService.sendDelivery({
            botHandleOrId: botId,
            idempotencyKey: `wa:${evt.messageId}`,
            message: evt.text!,
            source: "whatsapp",
            ...(binding.threadId === null
              ? { threadMode: "new" as const }
              : { targetThreadId: binding.threadId }),
          });
          if (binding.threadId === null && dispatched.delivery.threadId !== null) {
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            yield* automationStore
              .setChannelBindingThreadIfApproved({
                id: binding.id,
                threadId: dispatched.delivery.threadId,
                nowIso,
              })
              .pipe(Effect.ignore);
          }
          lastStatus = { ok: true, status: "accepted" };
        }),
      );
    }

    yield* acceptWebhookBody(scope, bodyHash, `${lastStatus.status}:${nowMs}`).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.ignore,
    );
    return lastStatus;
  });

  return WhatsAppChannelService.of({
    listBindings,
    configure,
    approvePairing,
    revokeBinding,
    verifyChallenge,
    handleWebhook,
  });
});

export const layer = Layer.effect(WhatsAppChannelService, make);
