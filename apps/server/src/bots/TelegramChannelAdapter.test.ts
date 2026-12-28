import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { BotOperationError } from "@t3tools/contracts/bots";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Tracer from "effect/Tracer";
import { IsoDateTime } from "@t3tools/contracts/baseSchemas";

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

const makeLayer = (stateDir: string, options?: { readonly useDefaultTransport?: boolean }) => {
  const secrets = new Map<string, Uint8Array>();
  const launched: Array<string> = [];
  const outage = { launch: false };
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
        if (outage.launch) return Effect.fail(new Error("Provider is not ready.") as never);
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
  const sentMessages: Array<{ readonly chatId: string; readonly text: string }> = [];
  let failNextSend = false;
  const outboundLayer = Layer.succeed(
    TelegramChannelService.TelegramOutboundTransport,
    TelegramChannelService.TelegramOutboundTransport.of({
      sendMessage: (input) =>
        failNextSend
          ? Effect.fail(new BotOperationError({ code: "io_error", message: "simulated outage" }))
          : Effect.sync(() => {
              sentMessages.push({ chatId: input.chatId, text: input.text });
            }),
    }),
  );
  const telegramLayer =
    options?.useDefaultTransport === true
      ? TelegramChannelService.layer.pipe(Layer.provideMerge(automationLayer))
      : TelegramChannelService.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(automationLayer, outboundLayer)),
        );

  return {
    layer: telegramLayer,
    launched,
    dispatched,
    outage,
    sentMessages,
    setFailNextSend: (next: boolean) => {
      failNextSend = next;
    },
  };
};

describe("TelegramChannelService & BotProposalsService (Phase 2 vertical slice)", () => {
  const makeDifferentCode = (code: string, offset = 1): string => {
    const first = Number.parseInt(code[0]!, 16);
    const replacement = ((first + offset) % 16).toString(16).toUpperCase();
    return `${replacement}${code.slice(1)}`;
  };

  const privateChat = (id: number) => ({ id, type: "private" as const });

  it.effect(
    "enforces secret verification, pairing isolation, replay protection, and proposal path/secret checks",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-tg-" });
          const { layer, launched, dispatched, sentMessages } = makeLayer(dir);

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
                  chat: privateChat(77),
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
                  chat: privateChat(77),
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

            // 4. Approve pairing: blank/wrong code must fail closed, then delivered code approves.
            assert.equal(sentMessages.length, 1);
            assert.equal(sentMessages[0]!.chatId, "77");
            const codeMatch = /([A-F0-9]{8})/.exec(sentMessages[0]!.text);
            assert.isNotNull(codeMatch);
            const deliveredCode = codeMatch![1]!;
            const { bindings } = yield* tg.listBindings(bot.id);
            assert.equal(bindings.length, 1);
            const missingCode = yield* Effect.exit(
              tg.approvePairing({ bindingId: bindings[0]!.id } as never),
            );
            assert.isTrue(Exit.isFailure(missingCode));
            const blankCode = yield* Effect.exit(
              tg.approvePairing({ bindingId: bindings[0]!.id, pairingCode: "   " }),
            );
            assert.isTrue(Exit.isFailure(blankCode));
            const wrongCode = yield* Effect.exit(
              tg.approvePairing({
                bindingId: bindings[0]!.id,
                pairingCode: makeDifferentCode(deliveredCode),
              }),
            );
            assert.isTrue(Exit.isFailure(wrongCode));
            // Group chats must be ignored and never receive pairing codes (M-04).
            const groupUpdate = new TextEncoder().encode(
              JSON.stringify({
                update_id: 10012,
                message: {
                  text: "Hi in group",
                  from: { id: 42, username: "marcus" },
                  chat: { id: -10077, type: "group" },
                },
              }),
            );
            const groupRes = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-123",
              rawBody: groupUpdate,
              parsedBody: JSON.parse(new TextDecoder().decode(groupUpdate)),
            });
            assert.equal(groupRes.status, "ignored");
            assert.equal(sentMessages.length, 1);
            const stillPending = yield* tg.listBindings(bot.id);
            assert.equal(stillPending.bindings[0]!.pairingStatus, "pending");
            // Case-insensitive and whitespace-trimmed delivered code approves.
            yield* tg.approvePairing({
              bindingId: bindings[0]!.id,
              pairingCode: `  ${deliveredCode.toLowerCase()} `,
            });

            const body2 = new TextEncoder().encode(
              JSON.stringify({
                update_id: 1002,
                message: {
                  text: "Run daily brief",
                  from: { id: 42, username: "marcus" },
                  chat: privateChat(77),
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
                  chat: privateChat(77),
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
                  chat: privateChat(77),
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
                  chat: privateChat(77),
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

  it.effect("delivers messages that could not start when Telegram sends them again", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-tg-outage-" });
        const { layer, launched, dispatched, outage, sentMessages } = makeLayer(dir);

        yield* Effect.gen(function* () {
          yield* runMncodeMigrations();
          const botService = yield* BotService.BotService;
          const tg = yield* TelegramChannelService.TelegramChannelService;
          const bot = yield* botService.create({
            name: "Outage Bot",
            handle: "outage-bot",
            rolePrompt: "Answers on Telegram.",
            assignedProjectIds: [ProjectId.make("proj-1")],
          });
          yield* tg.configure({
            botId: bot.id,
            webhookSecret: "tg-secret-outage",
            botToken: "777777:OUTAGE-TOKEN",
          });
          const update = (updateId: number, text: string) => {
            const parsedBody = {
              update_id: updateId,
              message: { text, from: { id: 42, username: "dana" }, chat: privateChat(77) },
            };
            return tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-outage",
              rawBody: new TextEncoder().encode(JSON.stringify(parsedBody)),
              parsedBody,
            });
          };
          yield* update(1, "Hi");
          yield* tg.approvePairing({
            bindingId: (yield* tg.listBindings(bot.id)).bindings[0]!.id,
            pairingCode: /([A-F0-9]{8})/.exec(sentMessages[0]!.text)![1]!,
          });

          outage.launch = true;
          assert.isTrue(Exit.isFailure(yield* Effect.exit(update(2, "First question"))));
          assert.isTrue(Exit.isFailure(yield* Effect.exit(update(3, "Second question"))));
          outage.launch = false;

          // The first one opens the chat's thread, so the second is routed differently this time.
          assert.equal((yield* update(2, "First question")).status, "accepted");
          assert.equal((yield* update(3, "Second question")).status, "accepted");
          assert.equal((yield* update(2, "First question")).status, "deduplicated");
          assert.equal(launched.length, 1);
          assert.include(launched[0]!, "First question");
          assert.deepEqual(
            dispatched.map((entry) => entry.text),
            ["Second question"],
          );
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "fails closed without botToken or on outbound send failure, and revokes binding after 5 wrong attempts",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-tg-lockout-" });
          const { layer, sentMessages, setFailNextSend } = makeLayer(dir);

          yield* Effect.gen(function* () {
            yield* runMncodeMigrations();
            const botService = yield* BotService.BotService;
            const tg = yield* TelegramChannelService.TelegramChannelService;

            const bot = yield* botService.create({
              name: "Lockout Bot",
              handle: "lockout-bot",
              rolePrompt: "Security test bot.",
              assignedProjectIds: [ProjectId.make("proj-1")],
            });
            const cfgNoToken = yield* tg.configure({
              botId: bot.id,
              webhookSecret: "tg-secret-lockout",
            });
            assert.equal(cfgNoToken.configured, false);

            const bodyMissingToken = new TextEncoder().encode(
              JSON.stringify({
                update_id: 5001,
                message: {
                  text: "Hi without token",
                  from: { id: 99, username: "alice" },
                  chat: privateChat(100),
                },
              }),
            );
            const noTokenRes = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-lockout",
              rawBody: bodyMissingToken,
              parsedBody: JSON.parse(new TextDecoder().decode(bodyMissingToken)),
            });
            assert.equal(noTokenRes.status, "ignored");
            assert.equal((yield* tg.listBindings(bot.id)).bindings.length, 0);

            const cfgReady = yield* tg.configure({
              botId: bot.id,
              botToken: "999999:LOCKOUT-TOKEN",
            });
            assert.equal(cfgReady.configured, true);

            setFailNextSend(true);
            const bodySendFail = new TextEncoder().encode(
              JSON.stringify({
                update_id: 5002,
                message: {
                  text: "Hi during outage",
                  from: { id: 99, username: "alice" },
                  chat: privateChat(100),
                },
              }),
            );
            const outageRes = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-lockout",
              rawBody: bodySendFail,
              parsedBody: JSON.parse(new TextDecoder().decode(bodySendFail)),
            });
            assert.equal(outageRes.status, "ignored");
            assert.equal((yield* tg.listBindings(bot.id)).bindings.length, 0);

            // Retrying with a NEW update after recovery delivers the code and creates the pending binding.
            // Replaying the earlier failed body must stay deduplicated (M-03).
            setFailNextSend(false);
            const replayedFail = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-lockout",
              rawBody: bodySendFail,
              parsedBody: JSON.parse(new TextDecoder().decode(bodySendFail)),
            });
            assert.equal(replayedFail.status, "deduplicated");
            const bodyRecovery = new TextEncoder().encode(
              JSON.stringify({
                update_id: 5003,
                message: {
                  text: "Hi after recovery",
                  from: { id: 99, username: "alice" },
                  chat: privateChat(100),
                },
              }),
            );
            const retryRes = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-lockout",
              rawBody: bodyRecovery,
              parsedBody: JSON.parse(new TextDecoder().decode(bodyRecovery)),
            });
            assert.equal(retryRes.status, "pairing_required");
            assert.equal(sentMessages.length, 1);
            const deliveredCode = /([A-F0-9]{8})/.exec(sentMessages[0]!.text)![1]!;
            const bindingId = (yield* tg.listBindings(bot.id)).bindings[0]!.id;

            // Malformed non-hex input fails with invalid_request without consuming lockout attempts (P-03).
            const malformed = yield* Effect.exit(
              tg.approvePairing({ bindingId, pairingCode: "ZZZZ!!!!" }),
            );
            assert.isTrue(Exit.isFailure(malformed));

            for (let i = 1; i <= 4; i++) {
              const bad = yield* Effect.exit(
                tg.approvePairing({ bindingId, pairingCode: makeDifferentCode(deliveredCode, i) }),
              );
              assert.isTrue(Exit.isFailure(bad));
            }
            assert.equal((yield* tg.listBindings(bot.id)).bindings[0]!.pairingStatus, "pending");
            const fifthBad = yield* Effect.exit(
              tg.approvePairing({ bindingId, pairingCode: makeDifferentCode(deliveredCode, 5) }),
            );
            assert.isTrue(Exit.isFailure(fifthBad));
            const afterLockout = (yield* tg.listBindings(bot.id)).bindings[0]!;
            assert.equal(afterLockout.pairingStatus, "revoked");
            const afterLockoutValid = yield* Effect.exit(
              tg.approvePairing({ bindingId, pairingCode: deliveredCode }),
            );
            assert.isTrue(Exit.isFailure(afterLockoutValid));
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces atomic pending cap under concurrency and suppresses botToken in HTTP traces (H-01, H-02, P-01)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-tg-atomic-" });
          const { layer } = makeLayer(dir);

          // H-02: 49 existing pending bindings + 2 concurrent admissions => max 50 persisted.
          yield* Effect.gen(function* () {
            yield* runMncodeMigrations();
            const botService = yield* BotService.BotService;
            const store = yield* BotAutomationStore.BotAutomationStore;
            const tg = yield* TelegramChannelService.TelegramChannelService;

            const bot = yield* botService.create({
              name: "Cap Bot",
              handle: "cap-bot",
              rolePrompt: "Cap test.",
              assignedProjectIds: [ProjectId.make("proj-1")],
            });
            yield* tg.configure({
              botId: bot.id,
              webhookSecret: "tg-secret-cap",
              botToken: "111111:CAP-TOKEN",
            });
            const nowIso = "2026-12-23T00:00:00.000Z" as IsoDateTime;
            for (let i = 0; i < 49; i++) {
              yield* store.reservePendingChannelBinding({
                binding: {
                  id: `cb_seed_${i}`,
                  botId: bot.id,
                  channelKind: "telegram",
                  externalPeerId: String(1000 + i),
                  externalChatId: String(1000 + i),
                  displayName: `Peer ${i}`,
                  threadId: null,
                  pairingStatus: "pending",
                  pairingCodeHash: "a".repeat(64),
                  pairingCodeHint: "AA",
                  createdAt: nowIso,
                  updatedAt: nowIso,
                },
                maxPending: 50,
              });
            }
            const req = (peerId: number, updateId: number) => {
              const raw = new TextEncoder().encode(
                JSON.stringify({
                  update_id: updateId,
                  message: {
                    text: "Join",
                    from: { id: peerId, username: `u${peerId}` },
                    chat: privateChat(peerId),
                  },
                }),
              );
              return tg.handleWebhook({
                botId: bot.id,
                secretHeader: "tg-secret-cap",
                rawBody: raw,
                parsedBody: JSON.parse(new TextDecoder().decode(raw)),
              });
            };
            yield* Effect.all([req(2001, 7001), req(2002, 7002)], { concurrency: 2 });
            assert.equal(yield* store.countPendingChannelBindings(bot.id), 50);

            // Stale challenge hash must never approve a binding with a different hash.
            const updatedStale = yield* store.updateChannelBindingStatus({
              id: "cb_seed_0",
              status: "approved",
              expectedStatus: "pending",
              expectedPairingCodeHash: "b".repeat(64),
              nowIso,
            });
            assert.equal(updatedStale, false);
          }).pipe(Effect.provide(layer));

          // H-01 & P-01: Real default transport suppresses botToken from spans and rejects ok:false 200s.
          const recordedSpans: Array<Tracer.NativeSpan> = [];
          const tokenMarker = "777777:SYNTHETIC_TRACE_SECRET_MARKER";
          const capturedRedirectModes: Array<string | undefined> = [];
          let responseBody = { ok: false };
          const mockFetch: typeof fetch = async (_input, init) => {
            capturedRedirectModes.push(init?.redirect);
            return new Response(JSON.stringify(responseBody), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          };
          const tracerLayer = Layer.succeed(
            Tracer.Tracer,
            Tracer.make({
              span: (options) => {
                const span = new Tracer.NativeSpan(options);
                recordedSpans.push(span);
                return span;
              },
            }),
          );
          const { layer: realTransportLayer } = makeLayer(dir, { useDefaultTransport: true });
          const fetchLayer = Layer.succeed(FetchHttpClient.Fetch, mockFetch);
          yield* Effect.gen(function* () {
            yield* runMncodeMigrations();
            const botService = yield* BotService.BotService;
            const tg = yield* TelegramChannelService.TelegramChannelService;
            const bot = yield* botService.create({
              name: "Real Transport Bot",
              handle: "real-tg",
              rolePrompt: "Transport test.",
              assignedProjectIds: [ProjectId.make("proj-1")],
            });
            yield* tg.configure({
              botId: bot.id,
              webhookSecret: "tg-secret-real",
              botToken: tokenMarker,
            });
            const makeRaw = (updateId: number) =>
              new TextEncoder().encode(
                JSON.stringify({
                  update_id: updateId,
                  message: {
                    text: "Ping",
                    from: { id: 55, username: "bob" },
                    chat: privateChat(55),
                  },
                }),
              );
            // ok:false on HTTP 200 must release reservation (P-01).
            const badOkRaw = makeRaw(8001);
            const badOkRes = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-real",
              rawBody: badOkRaw,
              parsedBody: JSON.parse(new TextDecoder().decode(badOkRaw)),
            });
            assert.equal(badOkRes.status, "ignored");
            assert.equal((yield* tg.listBindings(bot.id)).bindings.length, 0);

            // ok:true succeeds with redirect:"error" and zero token leakage in spans.
            responseBody = { ok: true };
            const okRaw = makeRaw(8002);
            const okRes = yield* tg.handleWebhook({
              botId: bot.id,
              secretHeader: "tg-secret-real",
              rawBody: okRaw,
              parsedBody: JSON.parse(new TextDecoder().decode(okRaw)),
            });
            assert.equal(okRes.status, "pairing_required");
            assert.isTrue(capturedRedirectModes.every((mode) => mode === "error"));
            assert.isAbove(recordedSpans.length, 0);
            const serialized = JSON.stringify(
              recordedSpans.map((span) => Object.fromEntries(span.attributes)),
            );
            assert.isFalse(serialized.includes(tokenMarker));
            assert.isFalse(serialized.includes(encodeURIComponent(tokenMarker)));
          }).pipe(Effect.provide(Layer.mergeAll(realTransportLayer, tracerLayer, fetchLayer)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
