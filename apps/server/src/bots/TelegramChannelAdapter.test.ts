import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import { runMncodeMigrations } from "../persistence/MncodeMigrations.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as BotAutomationService from "./BotAutomationService.ts";
import * as BotAutomationStore from "./BotAutomationStore.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotProposalsService from "./BotProposalsService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTodayService from "./BotTodayService.ts";
import * as TelegramChannelService from "./channels/TelegramChannelAdapter.ts";

const makeLayer = (stateDir: string) => {
  const secrets = new Map<string, Uint8Array>();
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
        return Effect.succeed({ threadId: ThreadId.make(`tg-thread-${launched.length}`) } as never);
      },
    } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]),
  );
  const dispatched: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
  const orchestratorLayer = Layer.succeed(
    Orchestrator.OrchestratorV2,
    Orchestrator.OrchestratorV2.of({
      dispatch: (command: Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0]) => {
        if (command.type === "message.dispatch") {
          dispatched.push({ threadId: command.threadId, text: command.text });
        }
        return Effect.succeed({ storedEvents: [] } as never);
      },
      getThreadShell: () => Effect.succeed(null as never),
    } as unknown as Orchestrator.OrchestratorV2["Service"]),
  );

  const base = Layer.mergeAll(
    BotStore.layer,
    BotAutomationStore.layer,
    BotMemoryService.layer,
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(sqlite, configLayer, secretStoreLayer, NodeCrypto.layer, NodeServices.layer),
    ),
  );
  const serviceLayer = Layer.mergeAll(
    BotService.layer,
    BotProposalsService.layer,
    BotTodayService.layer,
  ).pipe(Layer.provideMerge(Layer.mergeAll(base, providerLayer, threadLaunchLayer)));
  const automationLayer = BotAutomationService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(serviceLayer, orchestratorLayer)),
  );
  const telegramLayer = TelegramChannelService.layer.pipe(Layer.provideMerge(automationLayer));

  return { layer: telegramLayer, launched, dispatched };
};

describe("TelegramChannelService & BotProposalsService (Phase 2 vertical slice)", () => {
  it.effect(
    "enforces secret verification, pairing isolation, replay protection, and proposal path/secret checks",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-tg-" });
          const { layer, launched, dispatched } = makeLayer(dir);

          yield* Effect.gen(function* () {
            yield* runMncodeMigrations();
            const botService = yield* BotService.BotService;
            const tg = yield* TelegramChannelService.TelegramChannelService;
            const proposals = yield* BotProposalsService.BotProposalsService;

            const bot = yield* botService.create({
              name: "Concierge",
              handle: "concierge",
              rolePrompt: "Personal concierge.",
              assignedProjectIds: [ProjectId.make("proj-1")],
            });
            yield* tg.configure({
              botId: bot.id,
              webhookSecret: "tg-secret-123",
              botToken: "123456:ABC-DEF",
            });

            const body1 = new TextEncoder().encode(
              JSON.stringify({
                update_id: 1001,
                message: {
                  text: "Hello bot",
                  from: { id: 42, username: "marcus" },
                  chat: { id: 77 },
                },
              }),
            );

            // 1. Wrong secret rejected (never runs a turn).
            const badSecret = yield* Effect.exit(
              tg.handleWebhook({
                botId: bot.id,
                secretHeader: "wrong",
                rawBody: body1,
                parsedBody: JSON.parse(new TextDecoder().decode(body1)),
              }),
            );
            assert.isTrue(Exit.isFailure(badSecret));
            assert.equal(launched.length, 0);

            // 2. Unpaired peer gets pairing_required and never dispatches.
            const unpaired = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-123",
              rawBody: body1,
              parsedBody: JSON.parse(new TextDecoder().decode(body1)),
            });
            assert.equal(unpaired.status, "pairing_required");
            assert.isDefined(unpaired.pairingCodeHint);
            assert.equal(launched.length, 0);

            // 3. Replayed body is deduplicated.
            const replay = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-123",
              rawBody: body1,
              parsedBody: JSON.parse(new TextDecoder().decode(body1)),
            });
            assert.equal(replay.status, "deduplicated");
            assert.equal(launched.length, 0);

            // 3b. A distinct update while still pending preserves the original pairing code hint.
            const body1b = new TextEncoder().encode(
              JSON.stringify({
                update_id: 10011,
                message: {
                  text: "Still waiting",
                  from: { id: 42, username: "marcus" },
                  chat: { id: 77 },
                },
              }),
            );
            const unpaired2 = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-123",
              rawBody: body1b,
              parsedBody: JSON.parse(new TextDecoder().decode(body1b)),
            });
            assert.equal(unpaired2.status, "pairing_required");
            assert.equal(unpaired2.pairingCodeHint, unpaired.pairingCodeHint);

            // 4. Approve pairing, send a new update -> dispatches once and isolates thread!
            const { bindings } = yield* tg.listBindings(bot.id);
            assert.equal(bindings.length, 1);
            yield* tg.approvePairing({ bindingId: bindings[0]!.id });

            const body2 = new TextEncoder().encode(
              JSON.stringify({
                update_id: 1002,
                message: {
                  text: "Run daily brief",
                  from: { id: 42, username: "marcus" },
                  chat: { id: 77 },
                },
              }),
            );
            const accepted = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-123",
              rawBody: body2,
              parsedBody: JSON.parse(new TextDecoder().decode(body2)),
            });
            assert.equal(accepted.status, "accepted");
            assert.equal(launched.length, 1);
            const afterFirst = yield* tg.listBindings(bot.id);
            assert.isNotNull(afterFirst.bindings[0]!.threadId);

            // 4b. Subsequent message from the same (peer, chat) reuses its isolated thread.
            const body2b = new TextEncoder().encode(
              JSON.stringify({
                update_id: 10021,
                message: {
                  text: "Follow up",
                  from: { id: 42, username: "marcus" },
                  chat: { id: 77 },
                },
              }),
            );
            const accepted2 = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-123",
              rawBody: body2b,
              parsedBody: JSON.parse(new TextDecoder().decode(body2b)),
            });
            assert.equal(accepted2.status, "accepted");
            assert.equal(launched.length, 1);
            assert.equal(dispatched.length, 1);
            assert.equal(dispatched[0]!.threadId, afterFirst.bindings[0]!.threadId);

            // 4c. Same (peer, chat) talking to a DIFFERENT bot must pair independently (no cross-bot leak).
            const otherBot = yield* botService.create({
              name: "Other Bot",
              handle: "other-bot",
              rolePrompt: "Separate bot.",
              assignedProjectIds: [ProjectId.make("proj-1")],
            });
            yield* tg.configure({
              botId: otherBot.id,
              webhookSecret: "tg-other-secret",
              botToken: "654321:OTHER",
            });
            const otherUpdate = new TextEncoder().encode(
              JSON.stringify({
                update_id: 2001,
                message: {
                  text: "Hi other bot",
                  from: { id: 42, username: "marcus" },
                  chat: { id: 77 },
                },
              }),
            );
            const otherRes = yield* tg.handleWebhook({
              botId: otherBot.id,
              secretHeader: "tg-other-secret",
              rawBody: otherUpdate,
              parsedBody: JSON.parse(new TextDecoder().decode(otherUpdate)),
            });
            assert.equal(otherRes.status, "pairing_required");

            // 4d. Delegated sender_chat / synthetic Telegram user IDs are rejected even for approved chats (H-01).
            const senderChatUpdate = new TextEncoder().encode(
              JSON.stringify({
                update_id: 2002,
                message: {
                  text: "Spoofed via channel",
                  from: { id: 42, username: "marcus" },
                  sender_chat: { id: -100123456, title: "Channel" },
                  chat: { id: 77 },
                },
              }),
            );
            const senderChatRes = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-123",
              rawBody: senderChatUpdate,
              parsedBody: JSON.parse(new TextDecoder().decode(senderChatUpdate)),
            });
            assert.equal(senderChatRes.status, "ignored");
            assert.equal(dispatched.length, 1);

            const syntheticUpdate = new TextEncoder().encode(
              JSON.stringify({
                update_id: 2003,
                message: {
                  text: "Channel_Bot synthetic sender",
                  from: { id: 136817688, username: "Channel_Bot" },
                  chat: { id: 77 },
                },
              }),
            );
            const syntheticRes = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-123",
              rawBody: syntheticUpdate,
              parsedBody: JSON.parse(new TextDecoder().decode(syntheticUpdate)),
            });
            assert.equal(syntheticRes.status, "ignored");
            assert.equal(dispatched.length, 1);

            // 5. Revoke stops future messages.
            yield* tg.revokeBinding(bindings[0]!.id);
            const body3 = new TextEncoder().encode(
              JSON.stringify({
                update_id: 1003,
                message: {
                  text: "After revoke",
                  from: { id: 42, username: "marcus" },
                  chat: { id: 77 },
                },
              }),
            );
            const afterRevoke = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-123",
              rawBody: body3,
              parsedBody: JSON.parse(new TextDecoder().decode(body3)),
            });
            assert.equal(afterRevoke.status, "ignored");
            assert.equal(launched.length, 1);

            // 6. Proposals reject path traversal and secret tokens, and apply valid playbook proposal.
            const traversal = yield* Effect.exit(
              proposals.create({
                botId: bot.id,
                targetKind: "playbook",
                targetPath: "../../etc/passwd",
                title: "Bad",
                rationale: "test",
                proposedContent: "nope",
              }),
            );
            assert.isTrue(Exit.isFailure(traversal));

            const secretProp = yield* Effect.exit(
              proposals.create({
                botId: bot.id,
                targetKind: "playbook",
                targetPath: "playbooks/safe.md",
                title: "Bad secret",
                rationale: "test",
                proposedContent: "token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890",
              }),
            );
            assert.isTrue(Exit.isFailure(secretProp));

            const okProp = yield* proposals.create({
              botId: bot.id,
              targetKind: "playbook",
              targetPath: "playbooks/daily-brief.md",
              title: "Daily brief playbook",
              rationale: "Standardize brief format",
              proposedContent: "# Daily Brief\nSummarize top 3 items.",
            });
            const applied = yield* proposals.resolve({ proposalId: okProp.id, decision: "apply" });
            assert.equal(applied.status, "applied");
            const secondResolve = yield* Effect.exit(
              proposals.resolve({ proposalId: okProp.id, decision: "reject" }),
            );
            assert.isTrue(Exit.isFailure(secondResolve));

            const mismatchedPath = yield* Effect.exit(
              proposals.create({
                botId: bot.id,
                targetKind: "memory",
                targetPath: "playbooks/wrong.md",
                title: "Mismatch",
                rationale: "test",
                proposedContent: "nope",
              }),
            );
            assert.isTrue(Exit.isFailure(mismatchedPath));
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
