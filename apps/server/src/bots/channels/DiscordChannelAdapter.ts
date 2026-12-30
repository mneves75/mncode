// oxlint-disable-next-line effecttsgo/node-builtin-import -- Discord Interactions verification uses Ed25519.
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

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const MAX_PENDING_BINDINGS_PER_BOT = 50;
const MAX_PAIRING_ATTEMPTS = 5;
const PAIRING_CODE_LENGTH = 8;
const MAX_MESSAGES_PER_BINDING_PER_HOUR = 20;
const MAX_MESSAGES_PER_BOT_PER_HOUR = 60;
const PAIRING_CODE_PATTERN = /^[0-9A-F]{8}$/;
const SEND_TIMEOUT_MS = 10_000;

export class DiscordOutboundTransport extends Context.Service<
  DiscordOutboundTransport,
  {
    readonly sendMessage: (input: {
      readonly botToken: string;
      readonly channelId: string;
      readonly text: string;
      readonly buttons?: ReadonlyArray<ChannelInteractiveButton> | undefined;
    }) => Effect.Effect<void, BotOperationError>;
  }
>()("t3/bots/channels/DiscordChannelAdapter/DiscordOutboundTransport") {}

export const defaultDiscordOutboundTransport: DiscordOutboundTransport["Service"] = {
  sendMessage: Effect.fn("DiscordOutboundTransport.sendMessage")(
    function* (input) {
      const client = yield* HttpClient.HttpClient;
      const components =
        input.buttons && input.buttons.length > 0
          ? [
              {
                type: 1,
                components: input.buttons.slice(0, 5).map((b, idx) => ({
                  type: 2,
                  style: idx === 0 ? 3 : idx === 1 ? 4 : 1,
                  label: b.label.slice(0, 80),
                  custom_id: b.callbackData,
                })),
              },
            ]
          : undefined;
      const request = yield* HttpClientRequest.post(
        `https://discord.com/api/v10/channels/${encodeURIComponent(input.channelId)}/messages`,
      ).pipe(
        HttpClientRequest.setHeader("Authorization", `Bot ${input.botToken}`),
        HttpClientRequest.bodyJson({
          content: input.text.slice(0, 2000),
          ...(components !== undefined ? { components } : {}),
        }),
      );
      const response = yield* client
        .execute(request)
        .pipe(Effect.timeout(Duration.millis(SEND_TIMEOUT_MS)));
      if (response.status < 200 || response.status >= 300) {
        return yield* new BotOperationError({
          code: "io_error",
          message: "Failed to deliver Discord message.",
        });
      }
    },
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.mapError(
      () =>
        // oxlint-disable-next-line t3code/require-error-cause -- Omit raw cause to keep Discord botToken out of logs.
        new BotOperationError({
          code: "io_error",
          message: "Failed to deliver Discord message.",
        }),
    ),
  ),
};

function verifyDiscordEd25519Signature(input: {
  readonly rawBody: Uint8Array;
  readonly timestampHeader: string | undefined;
  readonly signatureHeader: string | undefined;
  readonly publicKeyHex: string | undefined;
}): boolean {
  if (!input.timestampHeader || !input.signatureHeader || !input.publicKeyHex) return false;
  if (!/^[0-9a-fA-F]{64}$/.test(input.publicKeyHex)) return false;
  if (!/^[0-9a-fA-F]{128}$/.test(input.signatureHeader)) return false;
  try {
    const keyDer = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(input.publicKeyHex, "hex")]);
    const key = NodeCrypto.createPublicKey({ key: keyDer, format: "der", type: "spki" });
    const message = Buffer.concat([Buffer.from(input.timestampHeader, "utf8"), input.rawBody]);
    return NodeCrypto.verify(null, message, key, Buffer.from(input.signatureHeader, "hex"));
  } catch {
    return false;
  }
}

function stripHash(binding: BotAutomationStore.StoredChannelBinding): BotChannelBinding {
  const { pairingCodeHash: _hash, ...publicBinding } = binding;
  return publicBinding;
}

export class DiscordChannelService extends Context.Service<
  DiscordChannelService,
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
      readonly applicationPublicKey?: string | null | undefined;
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
>()("t3/bots/channels/DiscordChannelAdapter/DiscordChannelService") {}

const make = Effect.gen(function* () {
  const automationStore = yield* BotAutomationStore.BotAutomationStore;
  const automationService = yield* BotAutomationService.BotAutomationService;
  const botStore = yield* BotStore.BotStore;
  const secretStoreOpt = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
  const routerOpt = yield* Effect.serviceOption(BotEventRouter.BotEventRouter);
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const outboundOpt = yield* Effect.serviceOption(DiscordOutboundTransport);
  const outbound = Option.isSome(outboundOpt) ? outboundOpt.value : defaultDiscordOutboundTransport;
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

  const isConfiguredFor = Effect.fn("DiscordChannelService.isConfiguredFor")(function* (
    botId: BotId,
  ) {
    const [botToken, publicKey] = yield* Effect.all([
      getSecret(channelSecretKeyFor(botId, "discord", "botToken")),
      getSecret(channelSecretKeyFor(botId, "discord", "applicationPublicKey")),
    ]);
    return Boolean(botToken && publicKey);
  });

  const listBindings: DiscordChannelService["Service"]["listBindings"] = Effect.fn(
    "DiscordChannelService.listBindings",
  )(function* (botId) {
    const [bindings, configured] = yield* Effect.all([
      automationStore
        .listChannelBindings(botId, "discord")
        .pipe(
          Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
        ),
      isConfiguredFor(botId),
    ]);
    return { bindings: bindings.map(stripHash), configured };
  });

  const configure: DiscordChannelService["Service"]["configure"] = Effect.fn(
    "DiscordChannelService.configure",
  )(function* (input) {
    if (Option.isNone(secretStoreOpt)) {
      return yield* new BotOperationError({
        code: "internal_error",
        message: "ServerSecretStore is unavailable.",
      });
    }
    if (input.clearSecrets === true) {
      yield* Effect.all([
        secretStoreOpt.value.remove(channelSecretKeyFor(input.botId, "discord", "botToken")),
        secretStoreOpt.value.remove(
          channelSecretKeyFor(input.botId, "discord", "applicationPublicKey"),
        ),
      ]).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Failed clearing Discord secrets", { botId: input.botId, cause }),
        ),
        Effect.mapError(
          () =>
            new BotOperationError({
              code: "io_error",
              message: "Failed to clear Discord credentials.",
            }),
        ),
      );
      return { configured: false };
    }
    if (typeof input.botToken === "string" && input.botToken.trim().length > 0) {
      yield* secretStoreOpt.value
        .set(
          channelSecretKeyFor(input.botId, "discord", "botToken"),
          new TextEncoder().encode(input.botToken.trim()),
        )
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Failed saving Discord bot token", { botId: input.botId, cause }),
          ),
          Effect.mapError(
            () =>
              new BotOperationError({
                code: "io_error",
                message: "Failed to save Discord bot token.",
              }),
          ),
        );
    }
    if (
      typeof input.applicationPublicKey === "string" &&
      input.applicationPublicKey.trim().length > 0
    ) {
      yield* secretStoreOpt.value
        .set(
          channelSecretKeyFor(input.botId, "discord", "applicationPublicKey"),
          new TextEncoder().encode(input.applicationPublicKey.trim()),
        )
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Failed saving Discord application public key", {
              botId: input.botId,
              cause,
            }),
          ),
          Effect.mapError(
            () =>
              new BotOperationError({
                code: "io_error",
                message: "Failed to save Discord application public key.",
              }),
          ),
        );
    }
    return { configured: yield* isConfiguredFor(input.botId) };
  });

  const approvePairing: DiscordChannelService["Service"]["approvePairing"] = Effect.fn(
    "DiscordChannelService.approvePairing",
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

  const revokeBinding: DiscordChannelService["Service"]["revokeBinding"] = Effect.fn(
    "DiscordChannelService.revokeBinding",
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

  const handleWebhook: DiscordChannelService["Service"]["handleWebhook"] = Effect.fn(
    "DiscordChannelService.handleWebhook",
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
        message: "Invalid Discord interaction signature.",
      });
    }
    const publicKeyHex = yield* getSecret(
      channelSecretKeyFor(botId, "discord", "applicationPublicKey"),
    );
    if (
      !verifyDiscordEd25519Signature({
        rawBody: input.rawBody,
        timestampHeader: input.timestampHeader,
        signatureHeader: input.signatureHeader,
        publicKeyHex,
      })
    ) {
      return yield* new BotOperationError({
        code: "policy_denied",
        message: "Invalid Discord interaction signature.",
      });
    }

    const body = input.parsedBody as Record<string, unknown> | null;
    if (body?.type === 1) {
      return { ok: true, status: "pong", type: 1 };
    }

    const scope = `discord:${botId}`;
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
        Effect.logWarning("Discord webhook replay check failed", { botId, cause }),
      ),
      Effect.mapError(
        () => new BotOperationError({ code: "io_error", message: "Webhook replay check failed." }),
      ),
    );
    if (replay.acceptedBy !== null || replay.stale) {
      return { ok: true, status: "deduplicated" };
    }

    const memberUser = (
      body?.member as
        | { readonly user?: { readonly id?: string; readonly username?: string } }
        | undefined
    )?.user;
    const directUser = body?.user as
      | { readonly id?: string; readonly username?: string }
      | undefined;
    const user = memberUser ?? directUser;
    const channelId = typeof body?.channel_id === "string" ? body.channel_id : undefined;
    if (!user?.id || !channelId) {
      yield* acceptWebhookBody(scope, bodyHash, `ignored:${nowMs}`).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.ignore,
      );
      return { ok: true, status: "ignored" };
    }

    const binding = yield* automationStore
      .findChannelBinding({
        botId,
        channelKind: "discord",
        externalPeerId: user.id,
        externalChatId: channelId,
      })
      .pipe(
        Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
      );

    if (body?.type === 3) {
      const customId = (body.data as { readonly custom_id?: string } | undefined)?.custom_id;
      const decoded = decodeChannelCallbackData(customId);
      if (binding?.pairingStatus === "approved" && decoded !== null && Option.isSome(routerOpt)) {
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
          return { ok: true, status: "accepted", type: 6 };
        }
      }
      return { ok: true, status: "ignored" };
    }

    if (body?.type !== 2) {
      return { ok: true, status: "ignored" };
    }

    const options = (
      body.data as { readonly options?: ReadonlyArray<{ readonly value?: unknown }> } | undefined
    )?.options;
    const text = typeof options?.[0]?.value === "string" ? options[0].value.trim() : "";
    if (!text) return { ok: true, status: "ignored" };

    if (binding === null || binding.pairingStatus !== "approved") {
      if (binding?.pairingStatus === "revoked") return { ok: true, status: "ignored" };
      if (binding?.pairingStatus === "pending") {
        return {
          ok: true,
          status: "pairing_required",
          ...(binding.pairingCodeHint ? { pairingCodeHint: binding.pairingCodeHint } : {}),
        };
      }
      const botToken = yield* getSecret(channelSecretKeyFor(botId, "discord", "botToken"));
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
            channelKind: "discord",
            externalPeerId: user.id,
            externalChatId: channelId,
            displayName: user.username ?? user.id,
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
          channelId,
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

    const interactionId = typeof body.id === "string" ? body.id : bodyHash;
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
            message: "Discord message rate limit exceeded for this bot.",
          });
        }
        const dispatched = yield* automationService.sendDelivery({
          botHandleOrId: botId,
          idempotencyKey: `dc:${interactionId}`,
          message: text,
          source: "discord",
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
    return { ok: true, status: "accepted", type: 5 };
  });

  return DiscordChannelService.of({
    listBindings,
    configure,
    approvePairing,
    revokeBinding,
    handleWebhook,
  });
});

export const layer = Layer.effect(DiscordChannelService, make);
