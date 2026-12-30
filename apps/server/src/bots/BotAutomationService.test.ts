import { assert, describe, it } from "@effect/vitest";
import { BotId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import { runMncodeMigrations } from "../persistence/MncodeMigrations.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as BotAutomationService from "./BotAutomationService.ts";
import * as BotAutomationStore from "./BotAutomationStore.ts";
import { selectSmartRouteTarget, shouldSendPushNotification } from "./BotAutomationPolicy.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotProposalsService from "./BotProposalsService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";

const makeTestLayer = (stateDir: string) => {
  const dispatchedMessages: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
  const launchedMessages: Array<{ readonly text: string }> = [];
  const outage = { launch: false, dispatch: false };
  const hooks: {
    beforeDispatch: Effect.Effect<void>;
    onSubscribeChanges: Effect.Effect<void>;
    beforeReopenUnsentDelivery: Effect.Effect<void>;
  } = {
    beforeDispatch: Effect.void,
    onSubscribeChanges: Effect.void,
    beforeReopenUnsentDelivery: Effect.void,
  };
  const rejectedCommandIds = new Set<string>();
  const acceptedReceipts = new Map<
    string,
    { readonly threadId: ThreadId; readonly runId: string }
  >();
  let runSeq = 0;
  const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
  const configLayer = Layer.succeed(ServerConfig.ServerConfig, {
    stateDir,
    secretsDir: stateDir,
  } as ServerConfig.ServerConfig["Service"]);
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
  let threadSeq = 0;
  const threadLaunchLayer = Layer.succeed(
    ThreadLaunchService.ThreadLaunchService,
    ThreadLaunchService.ThreadLaunchService.of({
      launch: (
        input: Parameters<ThreadLaunchService.ThreadLaunchService["Service"]["launch"]>[0],
      ) => {
        if (outage.launch) return Effect.fail(new Error("Provider is not ready.") as never);
        threadSeq += 1;
        if (input.initialMessage !== undefined) {
          launchedMessages.push({ text: input.initialMessage.text });
        }
        return Effect.succeed({
          threadId: ThreadId.make(`thread-auto-${threadSeq}`),
        } as never);
      },
    } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]),
  );
  const orchestratorLayer = Layer.succeed(
    Orchestrator.OrchestratorV2,
    Orchestrator.OrchestratorV2.of({
      dispatch: (command: Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0]) => {
        // A rejected command keeps its receipt, so its id is refused from then on.
        if (rejectedCommandIds.has(command.commandId)) {
          return Effect.fail(
            new Orchestrator.OrchestratorCommandPreviouslyRejectedError({
              commandId: command.commandId,
              commandType: command.type,
              detail: "Thread is archived.",
            }),
          );
        }
        const dispatchThreadId =
          "threadId" in command ? command.threadId : ThreadId.make("thread-auto-1");
        const existingReceipt = acceptedReceipts.get(command.commandId);
        if (existingReceipt !== undefined) {
          if (existingReceipt.threadId !== dispatchThreadId) {
            return Effect.fail(
              new Orchestrator.OrchestratorCommandIdConflictError({
                commandId: command.commandId,
                commandType: command.type,
                receiptThreadId: existingReceipt.threadId,
                commandThreadId: dispatchThreadId,
              }),
            );
          }
          return Effect.succeed({
            storedEvents: [
              {
                event: {
                  type: "run.created",
                  threadId: existingReceipt.threadId,
                  payload: { id: existingReceipt.runId },
                },
              },
            ],
          } as never);
        }
        return hooks.beforeDispatch.pipe(
          Effect.flatMap(() => {
            if (outage.dispatch) {
              rejectedCommandIds.add(command.commandId);
              return Effect.fail(new Error("Thread is archived.") as never);
            }
            if (command.type === "message.dispatch") {
              dispatchedMessages.push({ threadId: command.threadId, text: command.text });
            }
            runSeq += 1;
            const runId = `run-auto-${runSeq}`;
            acceptedReceipts.set(command.commandId, { threadId: dispatchThreadId, runId });
            return Effect.succeed({
              storedEvents: [
                {
                  event: {
                    type: "run.created",
                    threadId: dispatchThreadId,
                    payload: { id: runId },
                  },
                },
              ],
            } as never);
          }),
        );
      },
      getThreadShell: () => Effect.succeed(null as never),
    } as unknown as Orchestrator.OrchestratorV2["Service"]),
  );

  const botStoreLayer = Layer.effect(
    BotStore.BotStore,
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      return BotStore.BotStore.of({
        ...store,
        subscribeChanges: Effect.tap(store.subscribeChanges, () => hooks.onSubscribeChanges),
      });
    }),
  ).pipe(Layer.provide(BotStore.layer));

  const botAutomationStoreLayer = Layer.effect(
    BotAutomationStore.BotAutomationStore,
    Effect.gen(function* () {
      const store = yield* BotAutomationStore.BotAutomationStore;
      return BotAutomationStore.BotAutomationStore.of({
        ...store,
        reopenUnsentDelivery: (input) =>
          hooks.beforeReopenUnsentDelivery.pipe(Effect.andThen(store.reopenUnsentDelivery(input))),
      });
    }),
  ).pipe(Layer.provide(BotAutomationStore.layer));

  const base = Layer.mergeAll(botStoreLayer, botAutomationStoreLayer, BotMemoryService.layer).pipe(
    Layer.provideMerge(Layer.mergeAll(sqlite, configLayer, NodeCrypto.layer, NodeServices.layer)),
  );

  const botServiceLayer = BotService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(base, providerLayer, threadLaunchLayer)),
  );

  const automationLayer = Layer.mergeAll(
    BotAutomationService.layer,
    BotProposalsService.layer,
  ).pipe(Layer.provideMerge(Layer.mergeAll(botServiceLayer, orchestratorLayer)));

  return { layer: automationLayer, dispatchedMessages, launchedMessages, outage, hooks };
};

describe("BotAutomationService (Phase 0 vertical slice)", () => {
  it.effect(
    "deduplicates identical idempotency keys, rejects payload conflicts, preserves inbound secret tokens, and redacts receipts",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-auto-" });
          const { layer, dispatchedMessages, launchedMessages } = makeTestLayer(dir);

          yield* Effect.gen(function* () {
            yield* runMncodeMigrations();
            const botService = yield* BotService.BotService;
            const automation = yield* BotAutomationService.BotAutomationService;
            const bot = yield* botService.create({
              name: "Ops Assistant",
              handle: "ops",
              rolePrompt: "Assist with ops.",
              assignedProjectIds: [ProjectId.make("proj-1")],
              notificationMode: "inbox_only",
            });

            const inboundSecret = "sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890";
            const message = `Rotate key ${inboundSecret} carefully`;
            const first = yield* automation.sendDelivery({
              botHandleOrId: "@ops",
              idempotencyKey: "req-1",
              message,
              source: "cli",
              threadMode: "main",
            });
            assert.isFalse(first.deduplicated);
            assert.equal(first.delivery.botId, bot.id);
            assert.equal(first.delivery.status, "queued");
            assert.equal(dispatchedMessages.length, 1);
            assert.include(dispatchedMessages[0]!.text, inboundSecret);
            assert.equal(launchedMessages.length, 0);

            const dup = yield* automation.sendDelivery({
              botHandleOrId: "ops",
              idempotencyKey: "req-1",
              message,
              source: "cli",
              threadMode: "main",
            });
            assert.isTrue(dup.deduplicated);
            assert.equal(dup.delivery.id, first.delivery.id);
            assert.equal(dispatchedMessages.length, 1);

            const conflictExit = yield* Effect.exit(
              automation.sendDelivery({
                botHandleOrId: "ops",
                idempotencyKey: "req-1",
                message,
                source: "cli",
                notificationMode: "push",
                threadMode: "main",
              }),
            );
            assert.isTrue(Exit.isFailure(conflictExit));

            // New-thread delivery has runId: null initially and still settles via thread_id fallback.
            const newThread = yield* automation.sendDelivery({
              botHandleOrId: "ops",
              idempotencyKey: "req-new-1",
              message: "Run in new thread",
              source: "cli",
              threadMode: "new",
            });
            assert.isNull(newThread.delivery.runId);
            yield* automation.recordRunTerminal({
              threadId: newThread.delivery.threadId!,
              runId: "run-late-1" as never,
              status: "completed",
              summary: "New thread finished",
            });
            const newThreadDone = yield* automation.getDelivery(newThread.delivery.id);
            assert.equal(newThreadDone.status, "completed");
            assert.equal(newThreadDone.receiptSummary, "New thread finished");

            yield* automation.recordRunTerminal({
              threadId: first.delivery.threadId!,
              runId: first.delivery.runId!,
              status: "completed",
              summary: `Done rotating ${inboundSecret}`,
            });
            const done = yield* automation.getDelivery(first.delivery.id);
            assert.equal(done.status, "completed");
            assert.isNotNull(done.receiptSummary);
            assert.notInclude(done.receiptSummary!, inboundSecret);
            assert.include(done.receiptSummary!, "REDACTED");
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("sends a message again only while it has not reached the bot", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-auto-retry-" });
        const { layer, dispatchedMessages, launchedMessages, outage } = makeTestLayer(dir);

        yield* Effect.gen(function* () {
          yield* runMncodeMigrations();
          const sql = yield* SqlClient.SqlClient;
          const botService = yield* BotService.BotService;
          const automation = yield* BotAutomationService.BotAutomationService;
          yield* botService.create({
            name: "Ops Assistant",
            handle: "ops",
            rolePrompt: "Assist with ops.",
            assignedProjectIds: [ProjectId.make("proj-1")],
          });
          const send = automation.sendDelivery({
            botHandleOrId: "ops",
            idempotencyKey: "req-outage",
            message: "Are you there?",
          });

          outage.launch = true;
          assert.isTrue(Exit.isFailure(yield* Effect.exit(send)));
          outage.launch = false;
          outage.dispatch = true;
          assert.isTrue(Exit.isFailure(yield* Effect.exit(send)));
          outage.dispatch = false;

          const delivered = yield* send;
          assert.isFalse(delivered.deduplicated);
          assert.equal(delivered.delivery.status, "queued");
          assert.isNull(delivered.delivery.errorMessage);
          assert.equal(dispatchedMessages.length, 1);

          yield* automation.recordRunTerminal({
            threadId: delivered.delivery.threadId!,
            runId: delivered.delivery.runId!,
            status: "failed",
            summary: "Usage limit reached.",
          });
          const afterRunFailed = yield* send;
          assert.isTrue(afterRunFailed.deduplicated);
          assert.equal(afterRunFailed.delivery.status, "failed");

          // A restart cannot tell whether the message went out, so sending again could repeat it.
          yield* sql`
            UPDATE bot_automation_deliveries
            SET status = 'accepted', thread_id = NULL, run_id = NULL, error_message = NULL
          `;
          yield* automation.reconcileStaleDeliveries();
          assert.isTrue((yield* send).deduplicated);
          assert.equal(dispatchedMessages.length, 1);

          // A launch can fail after its thread already has the message.
          const sendToNewThread = automation.sendDelivery({
            botHandleOrId: "ops",
            idempotencyKey: "req-new-thread",
            message: "Start here.",
            threadMode: "new",
          });
          outage.launch = true;
          assert.isTrue(Exit.isFailure(yield* Effect.exit(sendToNewThread)));
          outage.launch = false;
          const launchedOnce = yield* sendToNewThread;
          assert.isTrue(launchedOnce.deduplicated);
          assert.equal(launchedOnce.delivery.status, "failed");
          assert.equal(launchedMessages.length, 0);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("finishes sending when the sender disconnects halfway", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-auto-disconnect-" });
        const { layer, hooks } = makeTestLayer(dir);

        yield* Effect.gen(function* () {
          yield* runMncodeMigrations();
          const botService = yield* BotService.BotService;
          const automation = yield* BotAutomationService.BotAutomationService;
          yield* botService.create({
            name: "Ops Assistant",
            handle: "ops",
            rolePrompt: "Assist with ops.",
            assignedProjectIds: [ProjectId.make("proj-1")],
          });
          const send = automation.sendDelivery({
            botHandleOrId: "ops",
            idempotencyKey: "req-disconnect",
            message: "Are you there?",
          });
          const sending = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          // Some steps of a send can be interrupted even when their caller cannot.
          hooks.beforeDispatch = Effect.andThen(
            Deferred.succeed(sending, undefined),
            Effect.interruptible(Deferred.await(release)),
          );
          const changes = yield* (yield* BotStore.BotStore).subscribeChanges;

          const sender = yield* Effect.forkChild(send);
          yield* Deferred.await(sending);
          yield* Fiber.interrupt(sender);
          yield* Deferred.succeed(release, undefined);
          yield* changes.pipe(Stream.take(1), Stream.runDrain);

          const again = yield* send;
          assert.isTrue(again.deduplicated);
          assert.equal(again.delivery.status, "queued");
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "replays same-thread receipts and surfaces conflict without resending when the main thread changed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-auto-receipt-" });
          const { layer, dispatchedMessages } = makeTestLayer(dir);

          yield* Effect.gen(function* () {
            yield* runMncodeMigrations();
            const sql = yield* SqlClient.SqlClient;
            const botService = yield* BotService.BotService;
            const botStore = yield* BotStore.BotStore;
            const automation = yield* BotAutomationService.BotAutomationService;
            const bot = yield* botService.create({
              name: "Ops Assistant",
              handle: "ops",
              rolePrompt: "Assist with ops.",
              assignedProjectIds: [ProjectId.make("proj-1")],
            });
            const send = automation.sendDelivery({
              botHandleOrId: "ops",
              idempotencyKey: "req-receipt",
              message: "Check deployment",
            });

            const first = yield* send;
            assert.equal(first.delivery.status, "queued");
            assert.equal(dispatchedMessages.length, 1);

            yield* sql`
              UPDATE bot_automation_deliveries
              SET status = 'failed', thread_id = NULL, run_id = NULL, error_message = 'transient'
              WHERE id = ${first.delivery.id}
            `;
            const sameThreadReplay = yield* send;
            assert.isFalse(sameThreadReplay.deduplicated);
            assert.equal(sameThreadReplay.delivery.threadId, first.delivery.threadId);
            assert.equal(sameThreadReplay.delivery.runId, first.delivery.runId);
            assert.equal(dispatchedMessages.length, 1);

            const storedBot = yield* botStore.getBot(bot.id);
            assert.isNotNull(storedBot);
            yield* botStore.upsertBot({
              ...storedBot!,
              mainThreadId: ThreadId.make("thread-auto-replaced"),
            });
            yield* sql`
              UPDATE bot_automation_deliveries
              SET status = 'failed', thread_id = NULL, run_id = NULL, error_message = 'transient'
              WHERE id = ${first.delivery.id}
            `;
            const conflictErr = yield* Effect.flip(send);
            assert.equal(conflictErr.code, "conflict");
            assert.equal(dispatchedMessages.length, 1);

            const afterConflict = yield* send;
            assert.isTrue(afterConflict.deduplicated);
            assert.equal(afterConflict.delivery.status, "failed");
            assert.include(afterConflict.delivery.errorMessage ?? "", "different conversation");
            assert.equal(dispatchedMessages.length, 1);
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "does not reopen a conflict delivery for a concurrent retry that read a stale transient error",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-auto-r201-" });
          const { layer, dispatchedMessages, hooks } = makeTestLayer(dir);

          yield* Effect.gen(function* () {
            yield* runMncodeMigrations();
            const sql = yield* SqlClient.SqlClient;
            const botService = yield* BotService.BotService;
            const botStore = yield* BotStore.BotStore;
            const automation = yield* BotAutomationService.BotAutomationService;
            const bot = yield* botService.create({
              name: "Ops Assistant",
              handle: "ops",
              rolePrompt: "Assist with ops.",
              assignedProjectIds: [ProjectId.make("proj-1")],
            });
            const send = automation.sendDelivery({
              botHandleOrId: "ops",
              idempotencyKey: "req-r201",
              message: "Check deployment",
            });

            const first = yield* send;
            assert.equal(dispatchedMessages.length, 1);
            const storedBot = yield* botStore.getBot(bot.id);
            assert.isNotNull(storedBot);
            yield* botStore.upsertBot({
              ...storedBot!,
              mainThreadId: ThreadId.make("thread-auto-replaced"),
            });
            yield* sql`
              UPDATE bot_automation_deliveries
              SET status = 'failed', thread_id = NULL, run_id = NULL, error_message = 'transient'
              WHERE id = ${first.delivery.id}
            `;

            const staleCallerEntered = yield* Deferred.make<void>();
            const conflictPersisted = yield* Deferred.make<void>();
            let reopenCalls = 0;
            hooks.beforeReopenUnsentDelivery = Effect.suspend(() => {
              reopenCalls += 1;
              return reopenCalls === 1
                ? Effect.andThen(
                    Deferred.succeed(staleCallerEntered, undefined),
                    Deferred.await(conflictPersisted),
                  )
                : Effect.void;
            });

            const staleCaller = yield* Effect.forkChild(send);
            yield* Deferred.await(staleCallerEntered);

            const conflictErr = yield* Effect.flip(send);
            assert.equal(conflictErr.code, "conflict");
            yield* Deferred.succeed(conflictPersisted, undefined);

            const staleResult = yield* Fiber.join(staleCaller);
            assert.isTrue(staleResult.deduplicated);
            assert.equal(staleResult.delivery.status, "failed");
            assert.include(staleResult.delivery.errorMessage ?? "", "different conversation");
            assert.equal(dispatchedMessages.length, 1);
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("wakes a concurrent waiting caller immediately when dispatch fails", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-auto-wait-fail-" });
        const { layer, outage, hooks } = makeTestLayer(dir);

        yield* Effect.gen(function* () {
          yield* runMncodeMigrations();
          const botService = yield* BotService.BotService;
          const automation = yield* BotAutomationService.BotAutomationService;
          yield* botService.create({
            name: "Ops Assistant",
            handle: "ops",
            rolePrompt: "Assist with ops.",
            assignedProjectIds: [ProjectId.make("proj-1")],
          });
          const dispatching = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const subscribed = yield* Deferred.make<void>();
          hooks.beforeDispatch = Effect.andThen(
            Deferred.succeed(dispatching, undefined),
            Deferred.await(release),
          );
          hooks.onSubscribeChanges = Effect.asVoid(Deferred.succeed(subscribed, undefined));
          outage.dispatch = true;

          const firstSender = yield* Effect.forkChild(
            Effect.exit(
              automation.sendDelivery({
                botHandleOrId: "ops",
                idempotencyKey: "req-wait-fail",
                message: "Ping",
              }),
            ),
          );
          yield* Deferred.await(dispatching);

          const waiter = yield* Effect.forkChild(
            automation.sendDelivery({
              botHandleOrId: "ops",
              idempotencyKey: "req-wait-fail",
              message: "Ping",
              wait: true,
            }),
          );
          yield* Deferred.await(subscribed);
          yield* Effect.yieldNow;
          assert.isUndefined(waiter.pollUnsafe());
          yield* Deferred.succeed(release, undefined);

          const firstExit = yield* Fiber.join(firstSender);
          assert.isTrue(Exit.isFailure(firstExit));
          const waited = yield* Fiber.join(waiter);
          assert.isTrue(waited.deduplicated);
          assert.equal(waited.delivery.status, "failed");
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reconciles all orphaned accepted deliveries immediately on startup", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-auto-reconcile-" });
        const { layer } = makeTestLayer(dir);

        yield* Effect.gen(function* () {
          yield* runMncodeMigrations();
          const sql = yield* SqlClient.SqlClient;
          const automation = yield* BotAutomationService.BotAutomationService;
          const freshIso = "2026-12-23T12:00:00.000Z";
          yield* sql`
            INSERT INTO bots (id, handle, payload_json, archived_at, created_at, updated_at)
            VALUES ('bot_1', 'ops-reconcile', '{}', NULL, ${freshIso}, ${freshIso})
          `;
          yield* sql`
            INSERT INTO bot_automation_deliveries (
              id, bot_id, idempotency_key, payload_sha256, status, source,
              notification_mode, thread_id, run_id, receipt_summary, error_message,
              created_at, updated_at, completed_at
            ) VALUES (
              'bd_stale', 'bot_1', 'k1', ${"a".repeat(64)}, 'accepted', 'cli',
              'inbox_only', NULL, NULL, NULL, NULL, ${freshIso}, ${freshIso}, NULL
            )
          `;
          const count = yield* automation.reconcileStaleDeliveries();
          assert.equal(count, 1);
          const reconciled = yield* automation.getDelivery("bd_stale");
          assert.equal(reconciled.status, "failed");
          assert.include(reconciled.errorMessage ?? "", "restarted");
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it("evaluates quiet hours, smart routing ACL, and outage-only failover rules", () => {
    const quietBot = {
      id: BotId.make("bot-1"),
      handle: "ops",
      notificationMode: "push" as const,
      quietHours: { enabled: true, startHour: 22, endHour: 7, timezone: "UTC" },
    };
    assert.isFalse(
      shouldSendPushNotification({
        bot: quietBot,
        routineMode: undefined,
        isUrgentApproval: false,
        now: DateTime.toDateUtc(DateTime.makeUnsafe("2026-12-23T23:30:00.000Z")),
      }),
    );
    assert.isTrue(
      shouldSendPushNotification({
        bot: quietBot,
        routineMode: undefined,
        isUrgentApproval: true,
        now: DateTime.toDateUtc(DateTime.makeUnsafe("2026-12-23T23:30:00.000Z")),
      }),
    );
    assert.isFalse(
      shouldSendPushNotification({
        bot: { ...quietBot, notificationMode: "silent" },
        routineMode: "push",
        isUrgentApproval: true,
        now: DateTime.toDateUtc(DateTime.makeUnsafe("2026-12-23T12:00:00.000Z")),
      }),
    );

    const picked = selectSmartRouteTarget({
      text: "Check the production deploy logs and kubernetes pod crash",
      sourceBotId: BotId.make("bot-coord"),
      allowlistHandles: ["deploy-bot"],
      candidates: [
        {
          id: BotId.make("bot-coord"),
          handle: "coord",
          name: "Coordinator",
          rolePrompt: "deploy kubernetes",
          archivedAt: null,
        },
        {
          id: BotId.make("bot-deploy"),
          handle: "deploy-bot",
          name: "Deploy Ops",
          rolePrompt: "Handles production deploy, kubernetes, pod crashes",
          archivedAt: null,
        },
        {
          id: BotId.make("bot-unlisted"),
          handle: "unlisted",
          name: "Unlisted Deploy",
          rolePrompt: "production deploy kubernetes pod crash logs",
          archivedAt: null,
        },
      ],
    });
    assert.equal(picked?.handle, "deploy-bot");
  });

  it.effect(
    "settles a replayed delivery from the persisted run outcome when the terminal cache misses",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-auto-replay-run-" });
          const { layer, dispatchedMessages } = makeTestLayer(dir);
          const persistedStatuses = new Map<string, "completed" | "failed">([
            ["run-auto-1", "completed"],
          ]);
          const projectionLayer = Layer.succeed(
            ProjectionStore.ProjectionStoreV2,
            ProjectionStore.ProjectionStoreV2.of({
              getRun: (_threadId: ThreadId, runId: string) => {
                const status = persistedStatuses.get(runId);
                return Effect.succeed(
                  status === undefined ? undefined : ({ id: runId, status } as never),
                );
              },
            } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          );

          yield* Effect.gen(function* () {
            yield* runMncodeMigrations();
            const botService = yield* BotService.BotService;
            const automation = yield* BotAutomationService.BotAutomationService;
            yield* botService.create({
              name: "Ops Assistant",
              handle: "ops",
              rolePrompt: "Assist with ops.",
              assignedProjectIds: [ProjectId.make("proj-1")],
            });

            // Never call recordRunTerminal (simulating restart or LRU eviction).
            const completed = yield* automation.sendDelivery({
              botHandleOrId: "ops",
              idempotencyKey: "req-replay-completed",
              message: "Check health",
              source: "cli",
              threadMode: "main",
            });
            assert.isFalse(completed.deduplicated);
            assert.equal(completed.delivery.status, "completed");
            assert.isNotNull(completed.delivery.completedAt);
            assert.equal(dispatchedMessages.length, 1);

            const replay = yield* automation.sendDelivery({
              botHandleOrId: "ops",
              idempotencyKey: "req-replay-completed",
              message: "Check health",
              source: "cli",
              threadMode: "main",
            });
            assert.isTrue(replay.deduplicated);
            assert.equal(replay.delivery.status, "completed");
            assert.equal(dispatchedMessages.length, 1);

            persistedStatuses.set("run-auto-2", "failed");
            const failed = yield* automation.sendDelivery({
              botHandleOrId: "ops",
              idempotencyKey: "req-replay-failed",
              message: "Check failing run",
              source: "cli",
              threadMode: "main",
            });
            assert.isFalse(failed.deduplicated);
            assert.equal(failed.delivery.status, "failed");
            assert.equal(failed.delivery.errorMessage, "Run failed.");
            assert.isNotNull(failed.delivery.completedAt);
          }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(projectionLayer))));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "preserves the first terminal settlement when recordRunTerminal races the persisted fallback",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-auto-concurrent-settle-" });
          const { layer } = makeTestLayer(dir);
          const enteredGetRun = yield* Deferred.make<void>();
          const releaseGetRun = yield* Deferred.make<void>();
          const projectionLayer = Layer.succeed(
            ProjectionStore.ProjectionStoreV2,
            ProjectionStore.ProjectionStoreV2.of({
              getRun: (_threadId: ThreadId, runId: string) =>
                Deferred.succeed(enteredGetRun, undefined).pipe(
                  Effect.andThen(Deferred.await(releaseGetRun)),
                  Effect.as({ id: runId, status: "failed" } as never),
                ),
            } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          );

          yield* Effect.gen(function* () {
            yield* runMncodeMigrations();
            const botService = yield* BotService.BotService;
            const botStore = yield* BotStore.BotStore;
            const automation = yield* BotAutomationService.BotAutomationService;
            const automationStore = yield* BotAutomationStore.BotAutomationStore;
            const bot = yield* botService.create({
              name: "Ops Assistant",
              handle: "ops",
              rolePrompt: "Assist with ops.",
              assignedProjectIds: [ProjectId.make("proj-1")],
            });
            const mainThread = yield* botService.ensureMainThread({ botId: bot.id });

            const sending = yield* Effect.forkChild(
              automation.sendDelivery({
                botHandleOrId: "ops",
                idempotencyKey: "req-concurrent-settle",
                message: "Concurrent check",
                source: "cli",
                threadMode: "main",
              }),
            );
            yield* Deferred.await(enteredGetRun);

            const settledCount = yield* automation.recordRunTerminal({
              threadId: mainThread.threadId,
              runId: "run-auto-1" as never,
              status: "completed",
              summary: "Authoritative summary",
            });
            assert.equal(settledCount, 1);

            const deliveries = yield* automationStore.findDeliveriesByThreadRun({
              threadId: mainThread.threadId,
              runId: "run-auto-1" as never,
            });
            const authoritativeDelivery = deliveries[0]!;
            assert.equal(authoritativeDelivery.status, "completed");
            assert.equal(authoritativeDelivery.receiptSummary, "Authoritative summary");
            assert.isNotNull(authoritativeDelivery.completedAt);

            yield* Deferred.succeed(releaseGetRun, undefined);
            const result = yield* Fiber.join(sending);
            assert.equal(result.delivery.status, "completed");
            assert.equal(result.delivery.receiptSummary, "Authoritative summary");
            assert.isNull(result.delivery.errorMessage);
            assert.equal(result.delivery.completedAt, authoritativeDelivery.completedAt);

            const secondSettle = yield* automation.recordRunTerminal({
              threadId: mainThread.threadId,
              runId: "run-auto-1" as never,
              status: "failed",
              summary: "Late competing failure",
            });
            assert.equal(secondSettle, 0);
            const unchanged = yield* automation.getDelivery(result.delivery.id);
            assert.equal(unchanged.status, "completed");
            assert.equal(unchanged.receiptSummary, "Authoritative summary");
            assert.isNull(unchanged.errorMessage);
            assert.equal(unchanged.completedAt, authoritativeDelivery.completedAt);
            assert.isNotNull(yield* botStore.getBot(bot.id));
          }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(projectionLayer))));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
