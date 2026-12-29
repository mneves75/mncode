// oxlint-disable-next-line effecttsgo/node-builtin-import -- Slack webhook verification uses HMAC-SHA256.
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
const MAX_SLACK_TIMESTAMP_SKEW_SECONDS = 300;
const PAIRING_CODE_PATTERN = /^[0-9A-F]{8}$/;
const SEND_TIMEOUT_MS = 10_000;

export class SlackOutboundTransport extends Context.Service<
  SlackOutboundTransport,
  {
    readonly sendMessage: (input: {
      readonly botToken: string;
      readonly channel: string;
      readonly text: string;
      readonly buttons?: ReadonlyArray<ChannelInteractiveButton> | undefined;
    }) => Effect.Effect<void, BotOperationError>;
  }
>()("t3/bots/channels/SlackChannelAdapter/SlackOutboundTransport") {}

export const defaultSlackOutboundTransport: SlackOutboundTransport["Service"] = {
  sendMessage: Effect.fn("SlackOutboundTransport.sendMessage")(
    function* (input) {
      const client = yield* HttpClient.HttpClient;
      const blocks =
        input.buttons && input.buttons.length > 0
          ? [
              { type: "section", text: { type: "mrkdwn", text: input.text } },
              {
                type: "actions",
                elements: input.buttons.slice(0, 5).map((b) => ({
                  type: "button",
                  text: { type: "plain_text", text: b.label.slice(0, 75) },
                  action_id: b.callbackData,
                  value: b.callbackData,
                })),
              },
            ]
          : undefined;
      const request = yield* HttpClientRequest.post("https://slack.com/api/chat.postMessage").pipe(
        HttpClientRequest.setHeader("Authorization", `Bearer ${input.botToken}`),
        HttpClientRequest.bodyJson({
          channel: input.channel,
          text: input.text,
          ...(blocks !== undefined ? { blocks } : {}),
        }),
      );
      const response = yield* client
        .execute(request)
        .pipe(Effect.timeout(Duration.millis(SEND_TIMEOUT_MS)));
      if (response.status < 200 || response.status >= 300) {
        return yield* new BotOperationError({
          code: "io_error",
          message: "Failed to deliver Slack message.",
        });
      }
    },
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.mapError(
      () =>
        // oxlint-disable-next-line t3code/require-error-cause -- Omit raw cause to keep Slack botToken out of logs.
        new BotOperationError({
          code: "io_error",
          message: "Failed to deliver Slack message.",
        }),
    ),
  ),
};

function verifySlackSignature(input: {
  readonly rawBody: Uint8Array;
  readonly timestampHeader: string | undefined;
  readonly signatureHeader: string | undefined;
  readonly signingSecret: string | undefined;
  readonly nowSeconds: number;
}): boolean {
  if (
    !input.timestampHeader ||
    !input.signatureHeader ||
    !input.signingSecret ||
    !input.signatureHeader.startsWith("v0=")
  ) {
    return false;
  }
  const ts = Number.parseInt(input.timestampHeader, 10);
  if (!Number.isFinite(ts) || Math.abs(input.nowSeconds - ts) > MAX_SLACK_TIMESTAMP_SKEW_SECONDS) {
    return false;
  }
  const base = Buffer.concat([Buffer.from(`v0:${ts}:`, "utf8"), input.rawBody]);
  const expectedHex = NodeCrypto.createHmac("sha256", input.signingSecret)
    .update(base)
    .digest("hex");
  return verifySharedSecretConstantTime(input.signatureHeader.slice(3), expectedHex);
}

function stripHash(binding: BotAutomationStore.StoredChannelBinding): BotChannelBinding {
  const { pairingCodeHash: _hash, ...publicBinding } = binding;
  return publicBinding;
}

export class SlackChannelService extends Context.Service<
  SlackChannelService,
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
      readonly signingSecret?: string | null | undefined;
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
      readonly timestampHeader: string | undefined;
      readonly signatureHeader: string | undefined;
      readonly rawBody: Uint8Array;
      readonly parsedBody: unknown;
    }) => Effect.Effect<ChannelWebhookResult, BotOperationError>;
  }
>()("t3/bots/channels/SlackChannelAdapter/SlackChannelService") {}

const make = Effect.gen(function* () {
  const automationStore = yield* BotAutomationStore.BotAutomationStore;
  const automationService = yield* BotAutomationService.BotAutomationService;
  const botStore = yield* BotStore.BotStore;
  const secretStoreOpt = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
  const routerOpt = yield* Effect.serviceOption(BotEventRouter.BotEventRouter);
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const outboundOpt = yield* Effect.serviceOption(SlackOutboundTransport);
  const outbound = Option.isSome(outboundOpt) ? outboundOpt.value : defaultSlackOutboundTransport;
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

  const isConfiguredFor = Effect.fn("SlackChannelService.isConfiguredFor")(function* (
    botId: BotId,
  ) {
    const [botToken, signingSecret] = yield* Effect.all([
      getSecret(channelSecretKeyFor(botId, "slack", "botToken")),
      getSecret(channelSecretKeyFor(botId, "slack", "signingSecret")),
    ]);
    return Boolean(botToken && signingSecret);
  });

  const listBindings: SlackChannelService["Service"]["listBindings"] = Effect.fn(
    "SlackChannelService.listBindings",
  )(function* (botId) {
    const [bindings, configured] = yield* Effect.all([
      automationStore
        .listChannelBindings(botId, "slack")
        .pipe(
          Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
        ),
      isConfiguredFor(botId),
    ]);
    return { bindings: bindings.map(stripHash), configured };
  });

  const configure: SlackChannelService["Service"]["configure"] = Effect.fn(
    "SlackChannelService.configure",
  )(function* (input) {
    if (Option.isNone(secretStoreOpt)) {
      return yield* new BotOperationError({
        code: "internal_error",
        message: "ServerSecretStore is unavailable.",
      });
    }
    if (input.clearSecrets === true) {
      yield* Effect.all([
        secretStoreOpt.value.remove(channelSecretKeyFor(input.botId, "slack", "botToken")),
        secretStoreOpt.value.remove(channelSecretKeyFor(input.botId, "slack", "signingSecret")),
      ]).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Failed clearing Slack secrets", { botId: input.botId, cause }),
        ),
        Effect.mapError(
          () =>
            new BotOperationError({
              code: "io_error",
              message: "Failed to clear Slack credentials.",
            }),
        ),
      );
      return { configured: false };
    }
    if (typeof input.botToken === "string" && input.botToken.trim().length > 0) {
      yield* secretStoreOpt.value
        .set(
          channelSecretKeyFor(input.botId, "slack", "botToken"),
          new TextEncoder().encode(input.botToken.trim()),
        )
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Failed saving Slack bot token", { botId: input.botId, cause }),
          ),
          Effect.mapError(
            () =>
              new BotOperationError({
                code: "io_error",
                message: "Failed to save Slack bot token.",
              }),
          ),
        );
    }
    if (typeof input.signingSecret === "string" && input.signingSecret.trim().length > 0) {
      yield* secretStoreOpt.value
        .set(
          channelSecretKeyFor(input.botId, "slack", "signingSecret"),
          new TextEncoder().encode(input.signingSecret.trim()),
        )
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Failed saving Slack signing secret", { botId: input.botId, cause }),
          ),
          Effect.mapError(
            () =>
              new BotOperationError({
                code: "io_error",
                message: "Failed to save Slack signing secret.",
              }),
          ),
        );
    }
    return { configured: yield* isConfiguredFor(input.botId) };
  });

  const approvePairing: SlackChannelService["Service"]["approvePairing"] = Effect.fn(
    "SlackChannelService.approvePairing",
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

  const revokeBinding: SlackChannelService["Service"]["revokeBinding"] = Effect.fn(
    "SlackChannelService.revokeBinding",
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

  const handleWebhook: SlackChannelService["Service"]["handleWebhook"] = Effect.fn(
    "SlackChannelService.handleWebhook",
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
        message: "Invalid Slack webhook signature.",
      });
    }
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const signingSecret = yield* getSecret(channelSecretKeyFor(botId, "slack", "signingSecret"));
    if (
      !verifySlackSignature({
        rawBody: input.rawBody,
        timestampHeader: input.timestampHeader,
        signatureHeader: input.signatureHeader,
        signingSecret,
        nowSeconds: Math.floor(nowMs / 1_000),
      })
    ) {
      return yield* new BotOperationError({
        code: "policy_denied",
        message: "Invalid Slack webhook signature.",
      });
    }

    const body = input.parsedBody as Record<string, unknown> | null;
    if (body && body.type === "url_verification" && typeof body.challenge === "string") {
      return { ok: true, status: "accepted", challenge: body.challenge };
    }

    const scope = `slack:${botId}`;
    const bodyHash = webhookBodyHash(input.rawBody);
    const replay = yield* rememberWebhookBody({
      scope,
      bodyHash,
      now: nowMs,
      acceptedBy: null,
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.tapError((cause) =>
        Effect.logWarning("Slack webhook replay check failed", { botId, cause }),
      ),
      Effect.mapError(
        () => new BotOperationError({ code: "io_error", message: "Webhook replay check failed." }),
      ),
    );
    if (replay.acceptedBy !== null || replay.stale) {
      return { ok: true, status: "deduplicated" };
    }

    if (body && body.type === "block_actions") {
      const userId = (body.user as { readonly id?: string } | undefined)?.id;
      const channelId = (body.channel as { readonly id?: string } | undefined)?.id;
      const action = (
        body.actions as
          | ReadonlyArray<{ readonly action_id?: string; readonly value?: string }>
          | undefined
      )?.[0];
      const decoded = decodeChannelCallbackData(action?.value ?? action?.action_id);
      if (userId && channelId && decoded && Option.isSome(routerOpt)) {
        const binding = yield* automationStore
          .findChannelBinding({
            botId,
            channelKind: "slack",
            externalPeerId: userId,
            externalChatId: channelId,
          })
          .pipe(Effect.orElseSucceed(() => null));
        if (binding?.pairingStatus === "approved") {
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
            yield* acceptWebhookBody(scope, bodyHash, `callback:${nowMs}`).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.ignore,
            );
            return { ok: true, status: "accepted" };
          }
        }
      }
      return { ok: true, status: "ignored" };
    }

    const event =
      body && body.type === "event_callback"
        ? (body.event as Record<string, unknown> | undefined)
        : undefined;
    if (
      !event ||
      (event.type !== "message" && event.type !== "app_mention") ||
      event.bot_id !== undefined ||
      event.subtype !== undefined ||
      typeof event.user !== "string" ||
      typeof event.channel !== "string" ||
      typeof event.text !== "string" ||
      event.text.trim().length === 0
    ) {
      yield* acceptWebhookBody(scope, bodyHash, `ignored:${nowMs}`).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.ignore,
      );
      return { ok: true, status: "ignored" };
    }
    if (event.type === "message" && event.channel_type !== "im") {
      yield* acceptWebhookBody(scope, bodyHash, `ignored:${nowMs}`).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.ignore,
      );
      return { ok: true, status: "ignored" };
    }

    const peerId = event.user;
    const channelId = event.channel;
    const eventText = event.text;
    const cleanText = eventText.replace(/^<@[A-Z0-9]+>\s*/u, "").trim();
    const binding = yield* automationStore
      .findChannelBinding({
        botId,
        channelKind: "slack",
        externalPeerId: peerId,
        externalChatId: channelId,
      })
      .pipe(
        Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
      );

    if (binding === null || binding.pairingStatus !== "approved") {
      if (binding?.pairingStatus === "revoked") {
        return { ok: true, status: "ignored" };
      }
      if (binding?.pairingStatus === "pending") {
        return {
          ok: true,
          status: "pairing_required",
          ...(binding.pairingCodeHint ? { pairingCodeHint: binding.pairingCodeHint } : {}),
        };
      }
      const botToken = yield* getSecret(channelSecretKeyFor(botId, "slack", "botToken"));
      if (!botToken) return { ok: true, status: "ignored" };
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
            channelKind: "slack",
            externalPeerId: peerId,
            externalChatId: channelId,
            displayName: peerId,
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
      if (!reserved) return { ok: true, status: "ignored" };
      const delivered = yield* outbound
        .sendMessage({
          botToken,
          channel: channelId,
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
        return { ok: true, status: "ignored" };
      }
      yield* botStore.notifyChanged();
      yield* acceptWebhookBody(scope, bodyHash, `pairing:${nowMs}`).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.ignore,
      );
      return { ok: true, status: "pairing_required", pairingCodeHint: hint };
    }

    const eventId = typeof body?.event_id === "string" ? body.event_id : bodyHash;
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
          return yield* new BotOperationError({
            code: "rate_limited",
            message: "Slack message rate limit exceeded for this bot.",
          });
        }
        const dispatched = yield* automationService.sendDelivery({
          botHandleOrId: botId,
          idempotencyKey: `sl:${eventId}`,
          message: cleanText || eventText,
          source: "slack",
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
      }),
    );

    yield* acceptWebhookBody(scope, bodyHash, `accepted:${nowMs}`).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.ignore,
    );
    return { ok: true, status: "accepted" };
  });

  return SlackChannelService.of({
    listBindings,
    configure,
    approvePairing,
    revokeBinding,
    handleWebhook,
  });
});

export const layer = Layer.effect(SlackChannelService, make);
