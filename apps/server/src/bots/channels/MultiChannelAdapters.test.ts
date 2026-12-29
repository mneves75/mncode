// oxlint-disable-next-line effecttsgo/node-builtin-import -- Test constructs HMAC and Ed25519 signatures with node:crypto.
import * as NodeCrypto from "node:crypto";

import { assert, describe, it } from "@effect/vitest";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { BotInboxItemId, IsoDateTime, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import { runMncodeMigrations } from "../../persistence/MncodeMigrations.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as BotAutomationService from "../BotAutomationService.ts";
import * as BotAutomationStore from "../BotAutomationStore.ts";
import * as BotEventRouter from "../BotEventRouter.ts";
import * as BotMemoryService from "../BotMemoryService.ts";
import * as BotService from "../BotService.ts";
import * as BotStore from "../BotStore.ts";
import * as BotChannelRouter from "./BotChannelRouter.ts";
import * as ChannelOutboundService from "./ChannelOutboundService.ts";
import {
  chunkChannelText,
  decodeChannelCallbackData,
  encodeChannelCallbackData,
} from "./ChannelTypes.ts";
import * as DiscordChannelService from "./DiscordChannelAdapter.ts";
import * as SlackChannelService from "./SlackChannelAdapter.ts";
import * as TelegramChannelService from "./TelegramChannelAdapter.ts";
import * as WhatsAppChannelService from "./WhatsAppChannelAdapter.ts";

const makeMultiChannelEnv = (stateDir: string) => {
  const secrets = new Map<string, Uint8Array>();
  const sentTelegram: Array<{ chatId: string; text: string; hasMarkup: boolean; ackId?: string }> =
    [];
  const sentWhatsApp: Array<{ to: string; text: string; buttons: number }> = [];
  const sentSlack: Array<{ channel: string; text: string; buttons: number }> = [];
  const sentDiscord: Array<{ channelId: string; text: string; buttons: number }> = [];
  const respondedInbox: Array<{ itemId: string; decision?: string | undefined }> = [];
  const launched: Array<string> = [];

  const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
  const configLayer = Layer.succeed(ServerConfig.ServerConfig, {
    stateDir,
    secretsDir: stateDir,
  } as ServerConfig.ServerConfig["Service"]);
  const secretStoreLayer = Layer.succeed(
    ServerSecretStore.ServerSecretStore,
    ServerSecretStore.ServerSecretStore.of({
      get: (k: string) => Effect.succeed(Option.fromUndefinedOr(secrets.get(k))),
      set: (k: string, v: Uint8Array) =>
        Effect.sync(() => {
          secrets.set(k, v);
        }),
      remove: (k: string) =>
        Effect.sync(() => {
          secrets.delete(k);
        }),
    } as unknown as ServerSecretStore.ServerSecretStore["Service"]),
  );
  const providerLayer = Layer.succeed(
    ProviderRegistry.ProviderRegistry,
    ProviderRegistry.ProviderRegistry.of({
      getProviders: Effect.succeed([
        {
          instanceId: ProviderInstanceId.make("codex"),
          status: "ready",
          enabled: true,
          models: [{ slug: "gpt-5", isDefault: true }],
        },
      ] as never),
    } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
  );
  const threadLaunchLayer = Layer.succeed(
    ThreadLaunchService.ThreadLaunchService,
    ThreadLaunchService.ThreadLaunchService.of({
      launch: (
        input: Parameters<ThreadLaunchService.ThreadLaunchService["Service"]["launch"]>[0],
      ) => {
        launched.push(input.initialMessage?.text ?? "");
        return Effect.succeed({ threadId: ThreadId.make(`mc-thread-${launched.length}`) } as never);
      },
    } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]),
  );
  const orchestratorLayer = Layer.succeed(
    Orchestrator.OrchestratorV2,
    Orchestrator.OrchestratorV2.of({
      dispatch: () => Effect.succeed({ storedEvents: [] } as never),
      getThreadShell: () => Effect.succeed(null as never),
    } as unknown as Orchestrator.OrchestratorV2["Service"]),
  );

  const transportsLayer = Layer.mergeAll(
    Layer.succeed(
      TelegramChannelService.TelegramOutboundTransport,
      TelegramChannelService.TelegramOutboundTransport.of({
        sendMessage: (input) =>
          Effect.sync(() => {
            sentTelegram.push({
              chatId: input.chatId,
              text: input.text,
              hasMarkup: input.replyMarkup !== undefined,
            });
          }),
        answerCallbackQuery: (input) =>
          Effect.sync(() => {
            sentTelegram.push({
              chatId: "",
              text: input.text ?? "",
              hasMarkup: false,
              ackId: input.callbackQueryId,
            });
          }),
      }),
    ),
    Layer.succeed(
      WhatsAppChannelService.WhatsAppOutboundTransport,
      WhatsAppChannelService.WhatsAppOutboundTransport.of({
        sendMessage: (input) =>
          Effect.sync(() => {
            sentWhatsApp.push({
              to: input.to,
              text: input.text,
              buttons: input.buttons?.length ?? 0,
            });
          }),
      }),
    ),
    Layer.succeed(
      SlackChannelService.SlackOutboundTransport,
      SlackChannelService.SlackOutboundTransport.of({
        sendMessage: (input) =>
          Effect.sync(() => {
            sentSlack.push({
              channel: input.channel,
              text: input.text,
              buttons: input.buttons?.length ?? 0,
            });
          }),
      }),
    ),
    Layer.succeed(
      DiscordChannelService.DiscordOutboundTransport,
      DiscordChannelService.DiscordOutboundTransport.of({
        sendMessage: (input) =>
          Effect.sync(() => {
            sentDiscord.push({
              channelId: input.channelId,
              text: input.text,
              buttons: input.buttons?.length ?? 0,
            });
          }),
      }),
    ),
  );

  const routerMockLayer = Layer.succeed(
    BotEventRouter.BotEventRouter,
    BotEventRouter.BotEventRouter.of({
      respondToInboxItem: (
        input: Parameters<BotEventRouter.BotEventRouter["Service"]["respondToInboxItem"]>[0],
      ) =>
        Effect.sync(() => {
          respondedInbox.push({ itemId: input.itemId, decision: input.decision });
          return { id: input.itemId, status: "resolved" } as never;
        }),
    } as unknown as BotEventRouter.BotEventRouter["Service"]),
  );

  const base = Layer.mergeAll(
    BotStore.layer,
    BotAutomationStore.layer,
    BotMemoryService.layer,
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        sqlite,
        configLayer,
        secretStoreLayer,
        NodeCryptoLayer.layer,
        NodeServices.layer,
      ),
    ),
  );
  const outbound = ChannelOutboundService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(base, transportsLayer)),
  );
  const services = BotService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(outbound, providerLayer, threadLaunchLayer)),
  );
  const automation = BotAutomationService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(services, orchestratorLayer)),
  );
  const channels = Layer.mergeAll(
    TelegramChannelService.layer,
    WhatsAppChannelService.layer,
    SlackChannelService.layer,
    DiscordChannelService.layer,
  ).pipe(Layer.provideMerge(Layer.mergeAll(automation, routerMockLayer)));
  const router = BotChannelRouter.layer.pipe(Layer.provideMerge(channels));

  return {
    layer: router,
    sentTelegram,
    sentWhatsApp,
    sentSlack,
    sentDiscord,
    respondedInbox,
    launched,
  };
};

describe("MultiChannelAdapters & ChannelOutboundService", () => {
  it("roundtrips callback data and chunks long messages cleanly", () => {
    const itemId = BotInboxItemId.make("bi_1234");
    const approveData = encodeChannelCallbackData("approve", itemId);
    assert.isNotNull(approveData);
    assert.deepStrictEqual(decodeChannelCallbackData(approveData!), {
      action: "approve",
      inboxItemId: itemId,
    });
    const optData = encodeChannelCallbackData("option", itemId, 2);
    assert.deepStrictEqual(decodeChannelCallbackData(optData!), {
      action: "option",
      inboxItemId: itemId,
      optionIndex: 2,
    });
    assert.isNull(decodeChannelCallbackData("bad:payload"));
    const chunks = chunkChannelText("word ".repeat(300), 200);
    assert.isTrue(chunks.length > 5);
    assert.isTrue(chunks.every((c) => c.length <= 200));
  });

  it.effect("handles Telegram group mention gate + callback_query zero-turn approval", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "mncode-tg-multi-" });
        const env = makeMultiChannelEnv(dir);
        yield* Effect.gen(function* () {
          yield* runMncodeMigrations();
          const botService = yield* BotService.BotService;
          const botStore = yield* BotStore.BotStore;
          const automationStore = yield* BotAutomationStore.BotAutomationStore;
          const channelRouter = yield* BotChannelRouter.BotChannelRouter;

          const bot = yield* botService.create({
            name: "Atlas",
            handle: "atlas",
            rolePrompt: "Helper",
            assignedProjectIds: [ProjectId.make("p1")],
          });
          yield* channelRouter.configure({
            botId: bot.id,
            channelKind: "telegram",
            botToken: "tg-token",
            webhookSecret: "tg-secret",
          });
          const nowIso = DateTime.formatIso(yield* DateTime.now) as IsoDateTime;
          const threadId = ThreadId.make("tg-approved-thread");
          yield* botStore.linkThread({
            threadId,
            botId: bot.id,
            kind: "managed",
            parentThreadId: null,
            createdAt: nowIso,
          });
          yield* automationStore.upsertChannelBinding({
            id: "cb_tg_1",
            botId: bot.id,
            channelKind: "telegram",
            externalPeerId: "42",
            externalChatId: "-100999",
            displayName: "@alice",
            threadId,
            pairingStatus: "approved",
            pairingCodeHash: null,
            pairingCodeHint: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          });

          // Group message without @atlas mention is ignored.
          const ignoredBody = {
            update_id: 1,
            message: {
              from: { id: 42, username: "alice", is_bot: false },
              chat: { id: -100999, type: "supergroup" },
              text: "random chatter",
            },
          };
          const resIgnored = yield* channelRouter.handleTelegramWebhook({
            botId: bot.id,
            secretHeader: "tg-secret",
            rawBody: new TextEncoder().encode(JSON.stringify(ignoredBody)),
            parsedBody: ignoredBody,
          });
          assert.strictEqual(resIgnored.status, "ignored");

          // Group message with @atlas mention is accepted.
          const mentionBody = {
            update_id: 2,
            message: {
              from: { id: 42, username: "alice", is_bot: false },
              chat: { id: -100999, type: "supergroup" },
              text: "@atlas check build",
            },
          };
          const resAccepted = yield* channelRouter.handleTelegramWebhook({
            botId: bot.id,
            secretHeader: "tg-secret",
            rawBody: new TextEncoder().encode(JSON.stringify(mentionBody)),
            parsedBody: mentionBody,
          });
          assert.strictEqual(resAccepted.status, "accepted");

          // Callback query resolves inbox item directly without LLM turn.
          const itemId = BotInboxItemId.make("bi_cb_1");
          yield* botStore.upsertInboxItem({
            id: itemId,
            botId: bot.id,
            kind: "permission_approval",
            status: "pending",
            threadId,
            projectId: null,
            runtimeRequestId: null,
            runId: null,
            turnItemId: null,
            handoffId: null,
            title: "Run tests?",
            summary: "vp test",
            payloadJson: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            resolvedAt: null,
          });
          const cbBody = {
            update_id: 3,
            callback_query: {
              id: "cbq-1",
              from: { id: 42, is_bot: false },
              message: { chat: { id: -100999 } },
              data: encodeChannelCallbackData("approve", itemId),
            },
          };
          const cbRes = yield* channelRouter.handleTelegramWebhook({
            botId: bot.id,
            secretHeader: "tg-secret",
            rawBody: new TextEncoder().encode(JSON.stringify(cbBody)),
            parsedBody: cbBody,
          });
          assert.strictEqual(cbRes.status, "accepted");
          assert.deepStrictEqual(env.respondedInbox, [{ itemId, decision: "accept" }]);
          assert.isTrue(env.sentTelegram.some((m) => m.ackId === "cbq-1"));
        }).pipe(Effect.provide(env.layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("verifies WhatsApp, Slack, and Discord webhooks and fans out outbound prompts", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "mncode-multi-ch-" });
        const env = makeMultiChannelEnv(dir);
        yield* Effect.gen(function* () {
          yield* runMncodeMigrations();
          const botService = yield* BotService.BotService;
          const automationStore = yield* BotAutomationStore.BotAutomationStore;
          const channelRouter = yield* BotChannelRouter.BotChannelRouter;
          const outbound = yield* ChannelOutboundService.ChannelOutboundService;

          const bot = yield* botService.create({
            name: "Nova",
            handle: "nova",
            rolePrompt: "Helper",
            assignedProjectIds: [ProjectId.make("p1")],
          });
          const nowIso = DateTime.formatIso(yield* DateTime.now) as IsoDateTime;
          const nowSeconds = Math.floor(DateTime.toEpochMillis(yield* DateTime.now) / 1_000);
          const threadId = ThreadId.make("fanout-thread");

          // Configure WhatsApp, Slack, Discord.
          yield* channelRouter.configure({
            botId: bot.id,
            channelKind: "whatsapp",
            botToken: "wa-tok",
            webhookSecret: "wa-secret",
            phoneNumberId: "12345",
            verifyToken: "wa-verify",
          });
          const challenge = yield* channelRouter.handleWhatsAppChallenge({
            botId: bot.id,
            mode: "subscribe",
            verifyToken: "wa-verify",
            challenge: "chall-99",
          });
          assert.strictEqual(challenge, "chall-99");

          yield* channelRouter.configure({
            botId: bot.id,
            channelKind: "slack",
            botToken: "xoxb-tok",
            signingSecret: "sl-secret",
          });

          const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
          const pubSpki = publicKey.export({ type: "spki", format: "der" });
          const rawEd25519Hex = pubSpki.subarray(pubSpki.length - 32).toString("hex");
          yield* channelRouter.configure({
            botId: bot.id,
            channelKind: "discord",
            botToken: "dc-tok",
            applicationPublicKey: rawEd25519Hex,
          });

          // WhatsApp HMAC check.
          const waPayload = { entry: [{ changes: [{ value: { messages: [] } }] }] };
          const waBytes = new TextEncoder().encode(JSON.stringify(waPayload));
          const waSig = `sha256=${NodeCrypto.createHmac("sha256", "wa-secret").update(waBytes).digest("hex")}`;
          const waRes = yield* channelRouter.handleWhatsAppWebhook({
            botId: bot.id,
            signatureHeader: waSig,
            rawBody: waBytes,
            parsedBody: waPayload,
          });
          assert.strictEqual(waRes.status, "ignored");

          // Slack url_verification + stale timestamp rejection.
          const slPayload = { type: "url_verification", challenge: "sl-ok" };
          const slBytes = new TextEncoder().encode(JSON.stringify(slPayload));
          const slSig = `v0=${NodeCrypto.createHmac("sha256", "sl-secret")
            .update(Buffer.concat([Buffer.from(`v0:${nowSeconds}:`, "utf8"), slBytes]))
            .digest("hex")}`;
          const slRes = yield* channelRouter.handleSlackWebhook({
            botId: bot.id,
            timestampHeader: String(nowSeconds),
            signatureHeader: slSig,
            rawBody: slBytes,
            parsedBody: slPayload,
          });
          assert.strictEqual(slRes.challenge, "sl-ok");

          const staleExit = yield* Effect.exit(
            channelRouter.handleSlackWebhook({
              botId: bot.id,
              timestampHeader: String(nowSeconds - 600),
              signatureHeader: slSig,
              rawBody: slBytes,
              parsedBody: slPayload,
            }),
          );
          assert.strictEqual(staleExit._tag, "Failure");

          // Discord Ed25519 PING verification.
          const dcPayload = { type: 1 };
          const dcBytes = new TextEncoder().encode(JSON.stringify(dcPayload));
          const dcTs = String(nowSeconds);
          const dcSig = NodeCrypto.sign(
            null,
            Buffer.concat([Buffer.from(dcTs, "utf8"), dcBytes]),
            privateKey,
          ).toString("hex");
          const dcRes = yield* channelRouter.handleDiscordWebhook({
            botId: bot.id,
            timestampHeader: dcTs,
            signatureHeader: dcSig,
            rawBody: dcBytes,
            parsedBody: dcPayload,
          });
          assert.strictEqual(dcRes.status, "pong");
          assert.strictEqual(dcRes.type, 1);

          // Seed approved bindings on all 3 channels and verify outbound inbox prompt fan-out.
          for (const [id, kind, chatId] of [
            ["cb_wa", "whatsapp", "55119999"],
            ["cb_sl", "slack", "C123"],
            ["cb_dc", "discord", "987654"],
          ] as const) {
            yield* automationStore.upsertChannelBinding({
              id,
              botId: bot.id,
              channelKind: kind,
              externalPeerId: "u1",
              externalChatId: chatId,
              displayName: "user",
              threadId,
              pairingStatus: "approved",
              pairingCodeHash: null,
              pairingCodeHint: null,
              createdAt: nowIso,
              updatedAt: nowIso,
            });
          }
          const delivered = yield* outbound.deliverInboxPrompt({
            botId: bot.id,
            threadId,
            item: {
              id: BotInboxItemId.make("bi_fanout"),
              botId: bot.id,
              kind: "permission_approval",
              status: "pending",
              threadId,
              projectId: null,
              runtimeRequestId: null,
              runId: null,
              turnItemId: null,
              handoffId: null,
              title: "Approve deploy",
              summary: "Staging rollout",
              payloadJson: null,
              createdAt: nowIso,
              updatedAt: nowIso,
              resolvedAt: null,
            },
          });
          assert.strictEqual(delivered, 3);
          assert.strictEqual(env.sentWhatsApp[0]?.buttons, 2);
          assert.strictEqual(env.sentSlack[0]?.buttons, 2);
          assert.strictEqual(env.sentDiscord[0]?.buttons, 2);
        }).pipe(Effect.provide(env.layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
