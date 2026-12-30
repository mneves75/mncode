import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EventId,
  ProjectId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import { runMncodeMigrations } from "../persistence/MncodeMigrations.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as LocalPushDispatcher from "../relay/LocalPushDispatcher.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as BotAutomationStore from "./BotAutomationStore.ts";
import * as BotEventRouter from "./BotEventRouter.ts";
import * as BotHandoffService from "./BotHandoffService.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotRoomService from "./BotRoomService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";
import * as BotWorkService from "./BotWorkService.ts";

const makeEnv = (stateDir: string) => {
  const launchedInputs: Array<
    Parameters<ThreadLaunchService.ThreadLaunchService["Service"]["launch"]>[0]
  > = [];
  const dispatchedCommands: Array<
    Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0]
  > = [];
  const upsertedTasks: Array<
    Parameters<ScheduledTaskService.ScheduledTaskService["Service"]["upsert"]>[0]
  > = [];
  const escalatedPushes: Array<RelayAgentActivityState> = [];
  const secrets = new Map<string, Uint8Array>();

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
        launchedInputs.push(input);
        return Effect.succeed({
          threadId: input.threadId ?? ThreadId.make(`wk-${launchedInputs.length}`),
        } as never);
      },
    } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]),
  );
  const orchestratorLayer = Layer.succeed(
    Orchestrator.OrchestratorV2,
    Orchestrator.OrchestratorV2.of({
      dispatch: (command: Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0]) => {
        dispatchedCommands.push(command);
        return Effect.succeed({ storedEvents: [] } as never);
      },
      getThreadShell: (threadId: ThreadId) =>
        Effect.succeed({
          id: threadId,
          branch: "feat/bot-worker",
          worktreePath: "/tmp/wt-worker",
          archivedAt: null,
        } as never),
    } as unknown as Orchestrator.OrchestratorV2["Service"]),
  );
  const scheduledTasksLayer = Layer.succeed(
    ScheduledTaskService.ScheduledTaskService,
    ScheduledTaskService.ScheduledTaskService.of({
      upsert: (
        input: Parameters<ScheduledTaskService.ScheduledTaskService["Service"]["upsert"]>[0],
      ) => {
        upsertedTasks.push(input);
        return Effect.succeed({
          task: {
            id: input.id ?? ScheduledTaskId.make("task-1"),
            title: input.title,
            prompt: input.prompt,
            enabled: input.enabled ?? true,
            schedule: input.schedule,
            projectId: input.projectId,
            threadId: input.threadId ?? null,
            threadMode: input.threadMode ?? "new_thread",
            workspaceStrategy: input.workspaceStrategy,
            modelSelection: input.modelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: input.interactionMode,
            gateScript: input.gateScript ?? undefined,
          },
        } as never);
      },
      setEnabled: ({
        id,
        enabled,
      }: Parameters<ScheduledTaskService.ScheduledTaskService["Service"]["setEnabled"]>[0]) => {
        const last = upsertedTasks.at(-1);
        return Effect.succeed({
          task: {
            id,
            title: last?.title ?? "t",
            prompt: last?.prompt ?? "p",
            enabled,
            gateScript: last?.gateScript ?? undefined,
          },
        } as never);
      },
      list: () => Effect.succeed({ tasks: [] } as never),
    } as unknown as ScheduledTaskService.ScheduledTaskService["Service"]),
  );
  const localPushLayer = Layer.succeed(
    LocalPushDispatcher.LocalPushDispatcher,
    LocalPushDispatcher.LocalPushDispatcher.of({
      isConfigured: true,
      alsoWhenLinked: false,
      dispatch: (state) =>
        Effect.sync(() => {
          escalatedPushes.push(state);
        }),
    }),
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
  const services = BotService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(base, providerLayer, threadLaunchLayer, scheduledTasksLayer)),
  );
  const handoffsAndWork = Layer.mergeAll(BotHandoffService.layer, BotWorkService.layer).pipe(
    Layer.provideMerge(Layer.mergeAll(services, orchestratorLayer)),
  );
  const rooms = BotRoomService.layer.pipe(Layer.provideMerge(handoffsAndWork));
  const router = BotEventRouter.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(rooms, localPushLayer)),
  );

  return {
    layer: router,
    launchedInputs,
    dispatchedCommands,
    upsertedTasks,
    escalatedPushes,
  };
};

describe("BotRoomService, BotWorkService, gateScript & routine escalation", () => {
  it.effect(
    "routes room mentions only to allowlisted participants and passes gateScript + worktree strategy",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "mncode-room-work-" });
          const env = makeEnv(dir);
          yield* Effect.gen(function* () {
            yield* runMncodeMigrations();
            const botService = yield* BotService.BotService;
            const botStore = yield* BotStore.BotStore;
            const botRooms = yield* BotRoomService.BotRoomService;
            const botWork = yield* BotWorkService.BotWorkService;
            const router = yield* BotEventRouter.BotEventRouter;

            const projectId = ProjectId.make("proj-1");
            const lead = yield* botService.create({
              name: "Lead",
              handle: "lead",
              rolePrompt: "Lead",
              assignedProjectIds: [projectId],
            });
            const allowed = yield* botService.create({
              name: "Worker",
              handle: "worker",
              rolePrompt: "Worker",
              assignedProjectIds: [projectId],
            });
            const outsider = yield* botService.create({
              name: "Outsider",
              handle: "outsider",
              rolePrompt: "Outsider",
              assignedProjectIds: [projectId],
            });

            // 1. Multi-bot room allowlist routing.
            const room = yield* botRooms.createRoom({
              name: "Launch Room",
              leadBotId: lead.id,
              participantBotIds: [allowed.id],
              projectId,
            });
            assert.strictEqual(room.participantBotIds.length, 2);

            const sentOutsider = yield* botRooms.sendRoomMessage({
              roomId: room.id,
              message: "@outsider do this",
            });
            assert.strictEqual(sentOutsider.dispatchedToLead, true);
            assert.deepStrictEqual(sentOutsider.dispatchedBotIds, [lead.id]);
            assert.isFalse(sentOutsider.dispatchedBotIds.includes(outsider.id));

            const sentAllowed = yield* botRooms.sendRoomMessage({
              roomId: room.id,
              message: "@worker run check",
            });
            assert.strictEqual(sentAllowed.dispatchedToLead, false);
            assert.deepStrictEqual(sentAllowed.dispatchedBotIds, [allowed.id]);

            // Reject option-like git refs before launching a worktree worker (N3).
            const badRefExit = yield* Effect.exit(
              botWork.spawnWorktreeWorker({
                botId: lead.id,
                parentThreadId: room.threadId!,
                projectId,
                title: "Bad ref",
                prompt: "Nope",
                baseRef: "--exec=id",
              }),
            );
            assert.strictEqual(badRefExit._tag, "Failure");

            // 2. Worktree worker spawn + event router reconciliation.
            const work = yield* botWork.spawnWorktreeWorker({
              botId: lead.id,
              parentThreadId: room.threadId!,
              projectId,
              title: "Fix flaky test",
              prompt: "Please fix",
              baseRef: "main",
              branch: "fix/flaky",
            });
            assert.strictEqual(work.status, "running");
            const workerLaunch = env.launchedInputs.at(-1);
            assert.deepStrictEqual(workerLaunch?.workspaceStrategy, {
              type: "worktree",
              baseRef: "main",
              branch: "fix/flaky",
            });

            const now = DateTime.makeUnsafe("2026-12-29T12:00:00.000Z");
            yield* router.handleEvent({
              id: EventId.make("ev-req"),
              type: "runtime-request.updated",
              threadId: work.workerThreadId,
              occurredAt: now,
              payload: {
                id: RuntimeRequestId.make("req-wt"),
                threadId: work.workerThreadId,
                kind: "command",
                status: "pending",
                responseCapability: { type: "approval" },
                createdAt: now,
                updatedAt: now,
              },
            } as never);
            assert.strictEqual((yield* botWork.getWork(work.id)).status, "waiting_approval");

            // 3. Routine gateScript passthrough + escalateAfterSeconds firing.
            const routine = yield* botService.upsertRoutine({
              botId: lead.id,
              title: "Nightly check",
              prompt: "Check CI",
              projectId,
              schedule: { type: "interval", everyMs: 60 * 60_000 },
              gateScript: "git status --porcelain | grep -q .",
              escalateAfterSeconds: 30,
            });
            assert.strictEqual(
              env.upsertedTasks.at(-1)?.gateScript,
              "git status --porcelain | grep -q .",
            );
            assert.strictEqual(routine.gateScript, "git status --porcelain | grep -q .");

            const routineThreadId = ThreadId.make("routine-esc-thread");
            yield* botStore.linkThread({
              threadId: routineThreadId,
              botId: lead.id,
              kind: "routine",
              parentThreadId: null,
              createdAt: DateTime.formatIso(now),
            });
            yield* router.handleEvent({
              id: EventId.make("ev-r-req"),
              type: "runtime-request.updated",
              threadId: routineThreadId,
              occurredAt: now,
              payload: {
                id: RuntimeRequestId.make("req-r-1"),
                threadId: routineThreadId,
                kind: "command",
                status: "pending",
                responseCapability: { type: "approval" },
                createdAt: now,
                updatedAt: now,
              },
            } as never);
            assert.strictEqual(env.escalatedPushes.length, 0);
            yield* TestClock.adjust("31 seconds");
            assert.strictEqual(env.escalatedPushes.length, 1);
            assert.isTrue(env.escalatedPushes[0]!.headline.startsWith("Escalated:"));
          }).pipe(Effect.provide(env.layer));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
