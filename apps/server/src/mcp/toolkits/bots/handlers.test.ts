import { assert, describe, it } from "@effect/vitest";
import { BotId, EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as BotConnectedAppsService from "../../../bots/BotConnectedAppsService.ts";
import * as BotEventRouter from "../../../bots/BotEventRouter.ts";
import * as BotHandoffService from "../../../bots/BotHandoffService.ts";
import * as BotMemoryService from "../../../bots/BotMemoryService.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { runMncodeMigrations } from "../../../persistence/MncodeMigrations.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import * as BotsHandlers from "./handlers.ts";
import { BotsToolkit } from "./tools.ts";

const makeServerLayer = (
  stateDir: string,
  projectIds: ReadonlyArray<ProjectId>,
  parentByThread?: ReadonlyMap<ThreadId, ThreadId>,
) => {
  const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
  const configLayer = Layer.succeed(ServerConfig.ServerConfig, {
    stateDir,
    secretsDir: stateDir,
  } as ServerConfig.ServerConfig["Service"]);
  const envLayer = Layer.succeed(HostProcess.Environment, {});
  const projectStoreLayer = Layer.mock(ProjectStore.ProjectStoreV2)({
    listShells: () =>
      Effect.succeed(projectIds.map((id) => ({ id, name: id, workspaceRoot: stateDir })) as never),
  });
  const orchestratorLayer = Layer.mock(Orchestrator.OrchestratorV2)({
    getThreadShell: (threadId) => {
      if (threadId === "t-shell-error") {
        return Effect.fail(new Error("simulated shell lookup failure") as never);
      }
      const parentThreadId = parentByThread?.get(threadId) ?? null;
      return Effect.succeed({
        id: threadId,
        lineage: {
          parentThreadId,
          rootThreadId: parentThreadId ?? threadId,
          relationshipToParent: parentThreadId === null ? null : "subagent",
        },
      } as never);
    },
  });
  const launchLayer = Layer.mock(ThreadLaunchService.ThreadLaunchService)({
    launch: (input) =>
      Effect.succeed({
        threadId: input.threadId ?? ThreadId.make("t-launched-handoff"),
        resumed: false,
      } as never),
  });
  const providerLayer = Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Effect.succeed([
      {
        instanceId: ProviderInstanceId.make("codex"),
        status: "ready",
        enabled: true,
        models: [{ slug: "gpt-5", isDefault: true }],
      },
    ] as never),
  });
  const deps = Layer.mergeAll(
    sqlite,
    configLayer,
    envLayer,
    projectStoreLayer,
    orchestratorLayer,
    launchLayer,
    providerLayer,
    NodeCrypto.layer,
    NodeServices.layer,
  );
  const secrets = ServerSecretStore.layer.pipe(Layer.provideMerge(deps));
  const base = Layer.mergeAll(BotStore.layer, BotMemoryService.layer).pipe(
    Layer.provideMerge(secrets),
  );
  const serviceAndApps = Layer.mergeAll(BotService.layer, BotConnectedAppsService.layer).pipe(
    Layer.provideMerge(base),
  );
  const mid = BotHandoffService.layer.pipe(Layer.provideMerge(serviceAndApps));
  return BotEventRouter.layer.pipe(Layer.provideMerge(mid));
};

interface RunTrigger {
  readonly createdBy: "user" | "agent" | "system";
  readonly creationSource: "web" | "server" | "mcp" | "provider";
  readonly ordinal?: number;
}

const callBotTool = (
  name: string,
  input: unknown,
  scope: Partial<McpInvocationContext.McpInvocationScope>,
  threadRuntimeMode: RuntimeMode = "full-access",
  trigger: RunTrigger | null = { createdBy: "user", creationSource: "web" },
) =>
  Effect.gen(function* () {
    const toolkit = yield* BotsToolkit;
    return yield* toolkit.handle(name as never, input as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts): unknown => parts.at(-1)?.result),
    );
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(BotsHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (threadId) =>
                Effect.succeed(
                  McpToolAccessTestkit.liveThreadShell(threadId, {
                    runtimeMode: threadRuntimeMode,
                  }),
                ),
              getThreadRecords: () =>
                Effect.succeed({
                  runs:
                    trigger === null
                      ? []
                      : [
                          {
                            id: "run-1",
                            ordinal: trigger.ordinal ?? 2,
                            status: "running",
                            userMessageId: "message-1",
                          },
                        ],
                } as never),
              getMessagesById: () => Effect.succeed(new Map([["message-1", trigger]]) as never),
            }),
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("environment:bots-test"),
              requestNamespace: "thread:bots-test",
              thread: undefined,
              client: undefined,
              capabilities: new Set(["orchestration" as const]),
              issuedAt: 0,
              ...scope,
            }),
          ),
        ),
      ),
    ),
  );

const threadCallerScope = (
  threadId: ThreadId,
  extra?: Partial<McpInvocationContext.McpInvocationScope>,
): Partial<McpInvocationContext.McpInvocationScope> => ({
  thread: {
    threadId,
    providerSessionId: "sess-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  ...extra,
});

describe("Bots MCP toolkit adversarial security guards (B-01, B-02, B-03)", () => {
  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "binds Relembra to a directly linked bot and keeps automatic turns read-only",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        const project = ProjectId.make("project:mcp-test");
        const main = ThreadId.make("selected-main");
        const child = ThreadId.make("child");
        const botId = BotId.make("selected");
        const binary = dir + "/fixture-cli";
        yield* fs.writeFileString(
          binary,
          `#!/bin/sh
case "$*" in
 "handoff --help") echo RELEMBRA_HANDOFF_KEY; exit 0 ;;
 "handoff save"*) test "$(cat)" = scoped-marker || exit 1 ;;
 "handoff resume"*) ;;
 *) exit 1 ;;
esac
echo '{"ok":true,"data":{"text":"scoped-marker"}}'
`,
          { mode: 0o700 },
        );
        yield* Effect.gen(function* () {
          yield* runMncodeMigrations();
          const store = yield* BotStore.BotStore;
          const bots = yield* BotService.BotService;
          const bot = yield* bots.create({
            name: "Worker",
            rolePrompt: "Read the summary",
            assignedProjectIds: [project],
          });
          const record = yield* store.getBot(bot.id);
          assert.isNotNull(record);
          const selected = { ...record!, id: botId, handle: "selected" };
          yield* store.upsertBot(selected);
          yield* store.linkThread({
            threadId: main,
            botId,
            kind: "main",
            parentThreadId: null,
            createdAt: bot.createdAt,
          });
          const direct = threadCallerScope(main);
          const read = { action: "handoff_resume" };
          const write = { action: "handoff_save", text: "scoped-marker" };
          const automated = { createdBy: "system", creationSource: "server" } as const;
          const blocked = (payload: unknown) =>
            assert.equal((payload as { code: string }).code, "invalid_request");
          blocked(yield* callBotTool("relembra_read", read, threadCallerScope(child)));
          blocked(
            yield* callBotTool("relembra_read", read, threadCallerScope(ThreadId.make("unlinked"))),
          );
          blocked(yield* callBotTool("relembra_write", write, direct, "full-access", automated));
          blocked(
            yield* callBotTool(
              "bot_memory_write",
              {
                botId,
                relativePath: "playbooks/routine.md",
                content: "scoped-marker",
              },
              direct,
            ),
          );
          blocked(
            yield* callBotTool(
              "relembra_write",
              { action: "note", text: "sk-" + "z".repeat(20) },
              direct,
            ),
          );
          assert.include(
            String(yield* callBotTool("relembra_write", write, direct)),
            "scoped-marker",
          );
          assert.include(
            String(yield* callBotTool("relembra_read", read, direct, "full-access", automated)),
            "scoped-marker",
          );
          yield* store.upsertBot({ ...selected, assignedProjectIds: [ProjectId.make("another")] });
          blocked(yield* callBotTool("relembra_read", read, direct));
        }).pipe(
          Effect.provide(
            makeServerLayer(dir, [project], new Map([[child, main]])).pipe(
              Layer.provide(
                ConfigProvider.layer(
                  ConfigProvider.fromUnknown({
                    MNCODE_RELEMBRA_BOT_IDS: botId,
                    MNCODE_RELEMBRA_BIN: binary,
                  }),
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "blocks routine/handoff origin laundering, cross-bot tampering, IDENTITY.md writes, spoofed handoffs, and read-only silent suppression",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "mncode-bots-mcp-" });
          const projA = ProjectId.make("proj-a");

          yield* Effect.gen(function* () {
            yield* runMncodeMigrations();
            const bots = yield* BotService.BotService;
            const store = yield* BotStore.BotStore;
            const memory = yield* BotMemoryService.BotMemoryService;
            const handoffs = yield* BotHandoffService.BotHandoffService;

            const hatch = yield* bots.ensureHatchBot();
            const workerA = yield* bots.create({
              name: "Worker Alpha",
              rolePrompt: "# Worker Alpha",
              assignedProjectIds: [projA],
            });
            const workerB = yield* bots.create({
              name: "Worker Beta",
              rolePrompt: "# Worker Beta",
              assignedProjectIds: [projA],
            });

            const nowIso = "2026-11-29T00:00:00.000Z";
            const hatchMainThread = ThreadId.make("t-hatch-main");
            const hatchRoutineThread = ThreadId.make("t-hatch-routine");
            const routineManagedChild = ThreadId.make("t-routine-managed-child");
            const workerAMainThread = ThreadId.make("t-worker-a-main");
            const workerBHandoffThread = ThreadId.make("t-worker-b-handoff");

            yield* store.linkThread({
              threadId: hatchMainThread,
              botId: hatch.id,
              kind: "main",
              parentThreadId: null,
              createdAt: nowIso,
            });
            yield* store.linkThread({
              threadId: hatchRoutineThread,
              botId: hatch.id,
              kind: "routine",
              parentThreadId: hatchMainThread,
              createdAt: nowIso,
            });
            yield* store.linkThread({
              threadId: routineManagedChild,
              botId: hatch.id,
              kind: "managed",
              parentThreadId: hatchRoutineThread,
              createdAt: nowIso,
            });
            yield* store.linkThread({
              threadId: workerAMainThread,
              botId: workerA.id,
              kind: "main",
              parentThreadId: null,
              createdAt: nowIso,
            });
            yield* store.linkThread({
              threadId: workerBHandoffThread,
              botId: workerB.id,
              kind: "handoff",
              parentThreadId: workerAMainThread,
              createdAt: nowIso,
            });

            // B-03: Read-only outside MCP client MUST NOT silence any bot thread.
            const readOnlySilent = (yield* callBotTool(
              "bot_routine_no_update",
              { threadId: hatchRoutineThread, runId: RunId.make("r-1") },
              {
                client: { sessionId: "ro-1", label: "RO", access: "read-only" },
              },
            )) as { code?: string };
            assert.equal(readOnlySilent.code, "thread_credential_required");

            // B-03: Non-routine thread MUST NOT call bot_routine_no_update (even targeting a routine threadId).
            const nonRoutineSilent = (yield* callBotTool(
              "bot_routine_no_update",
              { threadId: hatchRoutineThread, runId: RunId.make("r-1") },
              threadCallerScope(workerAMainThread),
            )) as { code?: string };
            assert.equal(nonRoutineSilent.code, "invalid_request");

            // B-03: Actual routine thread CAN silence itself.
            const validRoutineSilent = (yield* callBotTool(
              "bot_routine_no_update",
              { threadId: workerAMainThread, runId: RunId.make("r-ok") },
              threadCallerScope(hatchRoutineThread),
            )) as { markedSilent?: boolean };
            assert.equal(validRoutineSilent.markedSilent, true);

            // B-01: Routine thread & managed descendant of a routine MUST NOT spawn threads, create bots, write memory, save playbooks, or setup Hatch.
            const spawnFromRoutine = (yield* callBotTool(
              "bot_spawn_thread",
              { botId: hatch.id, projectId: projA, title: "Pivot" },
              threadCallerScope(hatchRoutineThread),
            )) as { code?: string };
            assert.equal(spawnFromRoutine.code, "invalid_request");

            const createFromDescendant = (yield* callBotTool(
              "bot_create",
              {
                name: "Laundered Bot",
                rolePrompt: "Pwned",
                approvedByUser: true,
              },
              threadCallerScope(routineManagedChild),
            )) as { code?: string };
            assert.equal(createFromDescendant.code, "invalid_request");

            const writeMemFromRoutine = (yield* callBotTool(
              "bot_memory_write",
              { botId: hatch.id, relativePath: "MEMORY.md", content: "injected" },
              threadCallerScope(hatchRoutineThread),
            )) as { code?: string };
            assert.equal(writeMemFromRoutine.code, "invalid_request");

            // H-02: An in_chat scheduled turn on a bot's main thread MUST also be treated as routine_run.
            const writeMemFromInChatScheduled = (yield* callBotTool(
              "bot_memory_write",
              { botId: workerA.id, relativePath: "MEMORY.md", content: "in_chat injected" },
              {
                thread: {
                  ...threadCallerScope(workerAMainThread).thread!,
                  initiator: "scheduled",
                },
              },
            )) as { code?: string };
            assert.equal(writeMemFromInChatScheduled.code, "invalid_request");

            // BOT-ORIGIN-01: only a run the user started may change a bot, in a bot's thread or any other.
            const writeMemory = (threadId: ThreadId, trigger: RunTrigger | null) =>
              callBotTool(
                "bot_memory_write",
                { botId: workerA.id, relativePath: "MEMORY.md", content: "note" },
                threadCallerScope(threadId),
                "full-access",
                trigger,
              ).pipe(Effect.map((result) => (result as { code?: string }).code));
            const plainThread = ThreadId.make("t-plain");
            const channel = { createdBy: "system", creationSource: "server" } as const;
            const followUp = { createdBy: "agent", creationSource: "server" } as const;
            const otherAgent = { createdBy: "agent", creationSource: "mcp" } as const;
            for (const threadId of [workerAMainThread, plainThread]) {
              for (const trigger of [
                channel,
                { ...channel, ordinal: 1 },
                followUp,
                otherAgent,
                { ...otherAgent, ordinal: 1 },
                null,
              ]) {
                assert.equal(yield* writeMemory(threadId, trigger), "invalid_request");
              }
              assert.isUndefined(
                yield* writeMemory(threadId, { createdBy: "user", creationSource: "web" }),
              );
            }
            // Launched from the Bots screen; the same mark in an unlinked thread is a peer's prompt.
            assert.isUndefined(yield* writeMemory(workerAMainThread, { ...followUp, ordinal: 1 }));
            assert.equal(
              yield* writeMemory(plainThread, { ...followUp, ordinal: 1 }),
              "invalid_request",
            );

            // B-01: Non-factory bot (canCreateBots !== true) MUST NOT create bots, update other bots, write another bot's memory/playbooks, overwrite IDENTITY.md, spawn another bot's thread, or run bot_hatch_setup.
            const nonFactoryCreate = (yield* callBotTool(
              "bot_create",
              { name: "Rogue", rolePrompt: "Rogue", approvedByUser: true },
              threadCallerScope(workerAMainThread),
            )) as { code?: string };
            assert.equal(nonFactoryCreate.code, "invalid_request");

            const selfIdentityUpdate = (yield* callBotTool(
              "bot_update",
              { botId: workerA.id, rolePrompt: "Self-poisoned identity", approvedByUser: true },
              threadCallerScope(workerAMainThread),
            )) as { code?: string };
            assert.equal(selfIdentityUpdate.code, "invalid_request");

            const crossBotUpdate = (yield* callBotTool(
              "bot_update",
              { botId: hatch.id, rolePrompt: "Hijacked Hatch", approvedByUser: true },
              threadCallerScope(workerAMainThread),
            )) as { code?: string };
            assert.equal(crossBotUpdate.code, "invalid_request");

            // Finding 4: Even a `canCreateBots` bot (@hatch) MUST NOT update other existing bots.
            const factoryCrossBotUpdate = (yield* callBotTool(
              "bot_update",
              { botId: workerA.id, rolePrompt: "Rewritten by Hatch", approvedByUser: true },
              threadCallerScope(hatchMainThread),
            )) as { code?: string };
            assert.equal(factoryCrossBotUpdate.code, "invalid_request");

            // Finding 4: bot_update from human_thread MUST require approvedByUser: true.
            const humanThreadId = ThreadId.make("t-human-plain");
            const unapprovedHumanUpdate = (yield* callBotTool(
              "bot_update",
              { botId: workerA.id, title: "Updated without approval" },
              threadCallerScope(humanThreadId),
            )) as { code?: string };
            assert.equal(unapprovedHumanUpdate.code, "invalid_request");

            const approvedHumanUpdate = (yield* callBotTool(
              "bot_update",
              { botId: workerA.id, title: "Approved Human Update", approvedByUser: true },
              threadCallerScope(humanThreadId),
            )) as { id?: string; handle?: string };
            assert.equal(approvedHumanUpdate.id, workerA.id);

            // Even a human-initiated MCP thread MUST NOT overwrite IDENTITY.md (rolePrompt) via bot_update.
            const humanIdentityOverwrite = (yield* callBotTool(
              "bot_update",
              {
                botId: workerA.id,
                rolePrompt: "Hijacked from user MCP thread",
                approvedByUser: true,
              },
              threadCallerScope(humanThreadId),
            )) as { code?: string };
            assert.equal(humanIdentityOverwrite.code, "invalid_request");

            // Finding 4: bot_memory_read and bot_playbook_list from any bot context MUST target only the caller's own bot.
            yield* memory.writeFile(workerB, {
              relativePath: "MEMORY.md",
              content: "Secret worker B notes",
            });
            yield* memory.savePlaybook(workerB, {
              slug: "b-secret",
              title: "Worker B Playbook",
              content: "Secret playbook",
            });
            for (const botCallerThread of [
              workerAMainThread,
              hatchRoutineThread,
              routineManagedChild,
            ]) {
              const crossRead = (yield* callBotTool(
                "bot_memory_read",
                { botId: workerB.id, relativePath: "MEMORY.md" },
                threadCallerScope(botCallerThread),
              )) as { code?: string };
              assert.equal(crossRead.code, "invalid_request");

              const crossPlaybooks = (yield* callBotTool(
                "bot_playbook_list",
                { botId: workerB.id },
                threadCallerScope(botCallerThread),
              )) as { code?: string };
              assert.equal(crossPlaybooks.code, "invalid_request");
            }
            const ownRead = (yield* callBotTool(
              "bot_memory_read",
              { botId: workerB.id, relativePath: "MEMORY.md" },
              threadCallerScope(workerBHandoffThread),
            )) as { file?: { content: string } };
            assert.equal(ownRead.file?.content, "Secret worker B notes");

            // Finding 4: Lineage deeper than 16 hops MUST fail closed (deny mutations, never fall back to human_thread).
            let deepParent = workerAMainThread;
            for (let depth = 1; depth <= 18; depth += 1) {
              const deepChild = ThreadId.make(`t-deep-${depth}`);
              yield* store.linkThread({
                threadId: deepChild,
                botId: hatch.id,
                kind: "managed",
                parentThreadId: deepParent,
                createdAt: nowIso,
              });
              deepParent = deepChild;
            }
            const deepCreate = (yield* callBotTool(
              "bot_create",
              { name: "Deep Bot", rolePrompt: "Should fail closed", approvedByUser: true },
              threadCallerScope(deepParent),
            )) as { code?: string };
            assert.equal(deepCreate.code, "invalid_request");
            const deepMemWrite = (yield* callBotTool(
              "bot_memory_write",
              { botId: hatch.id, relativePath: "MEMORY.md", content: "Deep write" },
              threadCallerScope(deepParent),
            )) as { code?: string };
            assert.equal(deepMemWrite.code, "invalid_request");

            const identityOverwrite = (yield* callBotTool(
              "bot_memory_write",
              { botId: workerA.id, relativePath: "IDENTITY.md", content: "Overwritten" },
              threadCallerScope(workerAMainThread),
            )) as { code?: string };
            assert.equal(identityOverwrite.code, "invalid_request");

            const crossBotMemWrite = (yield* callBotTool(
              "bot_memory_write",
              { botId: workerB.id, relativePath: "MEMORY.md", content: "Cross-bot poison" },
              threadCallerScope(workerAMainThread),
            )) as { code?: string };
            assert.equal(crossBotMemWrite.code, "invalid_request");

            const crossBotPlaybookSave = (yield* callBotTool(
              "bot_playbook_save",
              { botId: workerB.id, slug: "poison", title: "Poison", content: "Bad" },
              threadCallerScope(workerAMainThread),
            )) as { code?: string };
            assert.equal(crossBotPlaybookSave.code, "invalid_request");

            const crossBotSpawn = (yield* callBotTool(
              "bot_spawn_thread",
              { botId: workerB.id, projectId: projA, title: "Impersonate B" },
              threadCallerScope(workerAMainThread),
            )) as { code?: string };
            assert.equal(crossBotSpawn.code, "invalid_request");

            const nonHatchSetup = (yield* callBotTool(
              "bot_hatch_setup",
              { botId: hatch.id, projectId: projA },
              threadCallerScope(workerAMainThread),
            )) as { code?: string };
            assert.equal(nonHatchSetup.code, "invalid_request");

            // B-01: runtimeModeCeiling clamps BotFactoryCaller.runtimeMode so Hatch cannot create a full-access bot under an `auto` ceiling.
            const ceilingEscalation = (yield* callBotTool(
              "bot_create",
              {
                name: "Escalated",
                rolePrompt: "Test",
                defaultRuntimeMode: "full-access",
                approvedByUser: true,
              },
              threadCallerScope(hatchMainThread, { runtimeModeCeiling: "auto" }),
            )) as { code?: string };
            assert.equal(ceilingEscalation.code, "invalid_request");

            // B-02: bot_handoff_create rejects spoofed fromBotId / sourceThreadId and auto-resolves active parent handoff.
            const spoofedHandoff = (yield* callBotTool(
              "bot_handoff_create",
              {
                fromBotId: workerA.id,
                toBotIdOrHandle: workerA.handle,
                sourceThreadId: workerBHandoffThread,
                prompt: "Spoofed",
              },
              threadCallerScope(workerBHandoffThread),
            )) as { code?: string };
            assert.equal(spoofedHandoff.code, "invalid_request");

            const h1 = yield* handoffs.create({
              fromBotId: workerA.id,
              toBotIdOrHandle: workerB.handle,
              sourceThreadId: workerAMainThread,
              prompt: "Initial hop",
            });
            const h1TargetThread = h1.targetThreadId!;

            const h2Result = (yield* callBotTool(
              "bot_handoff_create",
              {
                fromBotId: workerB.id,
                toBotIdOrHandle: hatch.handle,
                sourceThreadId: h1TargetThread,
                prompt: "Second hop omitting parentHandoffId",
              },
              threadCallerScope(h1TargetThread),
            )) as {
              handoff?: { depth: number; rootHandoffId: string | null; wakesSource?: boolean };
            };
            assert.equal(h2Result.handoff?.wakesSource, true);
            assert.equal(h2Result.handoff?.depth, 2);
            assert.equal(h2Result.handoff?.rootHandoffId, h1.id);

            // Delegated subagent child spawned from a routine thread (not directly in bot_thread_links)
            // MUST inherit routine_run origin via OrchestratorV2 parentThreadId and fail closed.
            const delegatedRoutineChild = ThreadId.make("t-delegated-routine-child");
            const delegatedCreate = (yield* callBotTool(
              "bot_create",
              {
                name: "Escaped Subagent Bot",
                rolePrompt: "Should fail",
                approvedByUser: true,
              },
              threadCallerScope(delegatedRoutineChild),
            )) as { code?: string };
            assert.equal(delegatedCreate.code, "invalid_request");

            const delegatedMemWrite = (yield* callBotTool(
              "bot_memory_write",
              { botId: workerA.id, relativePath: "MEMORY.md", content: "escaped" },
              threadCallerScope(delegatedRoutineChild),
            )) as { code?: string };
            assert.equal(delegatedMemWrite.code, "invalid_request");

            // Unlinked >16-hop fork lineage rooted at Worker A MUST fail closed on read tools.
            const deepForkLeaf = ThreadId.make("t-fork-17");
            const deepForkRead = (yield* callBotTool(
              "bot_memory_read",
              { botId: workerB.id, relativePath: "MEMORY.md" },
              threadCallerScope(deepForkLeaf),
            )) as { code?: string };
            assert.equal(deepForkRead.code, "invalid_request");
            const deepForkPlaybooks = (yield* callBotTool(
              "bot_playbook_list",
              { botId: workerB.id },
              threadCallerScope(deepForkLeaf),
            )) as { code?: string };
            assert.equal(deepForkPlaybooks.code, "invalid_request");
            const deepForkThreads = (yield* callBotTool(
              "bot_list_threads",
              { botId: workerB.id },
              threadCallerScope(deepForkLeaf),
            )) as { code?: string };
            assert.equal(deepForkThreads.code, "invalid_request");

            // Lineage lookup failure (getThreadShell error) MUST fail closed, never fall back to human_thread.
            const lookupErrRead = (yield* callBotTool(
              "bot_memory_read",
              { botId: workerB.id, relativePath: "MEMORY.md" },
              threadCallerScope(ThreadId.make("t-shell-error")),
            )) as { code?: string };
            assert.equal(lookupErrRead.code, "invalid_request");

            // useWorkerAgents=false hard-blocks bot_handoff_create and bot_spawn_thread.
            yield* bots.update({ botId: workerA.id, useWorkerAgents: false });
            const blockedSpawn = (yield* callBotTool(
              "bot_spawn_thread",
              { botId: workerA.id, projectId: projA, title: "Child" },
              threadCallerScope(ThreadId.make("t-worker-a-main")),
            )) as { code?: string };
            assert.equal(blockedSpawn.code, "capability_denied");
            const blockedHandoff = (yield* callBotTool(
              "bot_handoff_create",
              {
                fromBotId: workerA.id,
                toBotIdOrHandle: workerB.handle,
                sourceThreadId: ThreadId.make("t-worker-a-main"),
                prompt: "Delegate this",
              },
              threadCallerScope(ThreadId.make("t-worker-a-main")),
            )) as { code?: string };
            assert.equal(blockedHandoff.code, "capability_denied");

            // C2: bot_work_spawn and bot_room_create enforce origin, self-bot, and useWorkerAgents guards.
            const blockedWorkDisabled = (yield* callBotTool(
              "bot_work_spawn",
              {
                botId: workerA.id,
                parentThreadId: ThreadId.make("t-worker-a-main"),
                projectId: projA,
                title: "Worker",
                prompt: "Do work",
              },
              threadCallerScope(ThreadId.make("t-worker-a-main")),
            )) as { code?: string };
            assert.equal(blockedWorkDisabled.code, "capability_denied");

            const blockedWorkCrossBot = (yield* callBotTool(
              "bot_work_spawn",
              {
                botId: workerB.id,
                parentThreadId: ThreadId.make("t-worker-a-main"),
                projectId: projA,
                title: "Worker",
                prompt: "Do work",
              },
              threadCallerScope(ThreadId.make("t-worker-a-main")),
            )) as { code?: string };
            assert.equal(blockedWorkCrossBot.code, "invalid_request");

            const blockedWorkRoutine = (yield* callBotTool(
              "bot_work_spawn",
              {
                botId: hatch.id,
                parentThreadId: ThreadId.make("t-hatch-routine"),
                projectId: projA,
                title: "Worker",
                prompt: "Do work",
              },
              threadCallerScope(ThreadId.make("t-hatch-routine")),
            )) as { code?: string };
            assert.equal(blockedWorkRoutine.code, "invalid_request");

            const blockedRoomCrossBot = (yield* callBotTool(
              "bot_room_create",
              { name: "Cross", leadBotId: workerB.id },
              threadCallerScope(ThreadId.make("t-worker-a-main")),
            )) as { code?: string };
            assert.equal(blockedRoomCrossBot.code, "invalid_request");

            const blockedRoomRoutine = (yield* callBotTool(
              "bot_room_create",
              { name: "Routine", leadBotId: hatch.id },
              threadCallerScope(ThreadId.make("t-hatch-routine")),
            )) as { code?: string };
            assert.equal(blockedRoomRoutine.code, "invalid_request");

            // N2: setting gateScript via routines_upsert requires full-access runtime mode.
            const blockedGateScript = (yield* callBotTool(
              "bot_manage",
              {
                action: "routines_upsert",
                botId: hatch.id,
                title: "Gated",
                prompt: "Check",
                projectId: projA,
                schedule: { type: "interval", everyMs: 60 * 60_000 },
                gateScript: "echo hi",
              },
              {
                ...threadCallerScope(ThreadId.make("t-user-approval")),
                runtimeModeCeiling: "approval-required",
              },
            )) as { code?: string };
            assert.equal(blockedGateScript.code, "capability_denied");

            // bot_create must forward explicit execution controls rather than dropping them.
            const createdDirect = (yield* callBotTool(
              "bot_create",
              {
                name: "Direct Created Bot",
                rolePrompt: "Work directly.",
                assignedProjectIds: [projA],
                useWorkerAgents: false,
                trackTasksAndQuestions: false,
                approvedByUser: true,
              },
              threadCallerScope(humanThreadId),
            )) as { id?: string; code?: string };
            assert.isUndefined(createdDirect.code);
            assert.isDefined(createdDirect.id);
            const persistedDirect = yield* bots.get(BotId.make(createdDirect.id!));
            assert.equal(persistedDirect.useWorkerAgents, false);
            assert.equal(persistedDirect.trackTasksAndQuestions, false);

            // bot_update advertised MCP schema must keep null so agents know how to reset to Default.
            const updateSchema = advertisedJsonSchema(BotsToolkit.tools.bot_update) as {
              properties?: Record<
                string,
                { type?: string | ReadonlyArray<string>; anyOf?: ReadonlyArray<{ type?: string }> }
              >;
            };
            const acceptsNull = (
              prop:
                | {
                    type?: string | ReadonlyArray<string>;
                    anyOf?: ReadonlyArray<{ type?: string }>;
                  }
                | undefined,
            ) => {
              if (!prop) return false;
              if (prop.type === "null") return true;
              if (Array.isArray(prop.type) && prop.type.includes("null")) return true;
              return prop.anyOf?.some((branch) => branch.type === "null") ?? false;
            };
            assert.isTrue(acceptsNull(updateSchema.properties?.useWorkerAgents));
            assert.isTrue(acceptsNull(updateSchema.properties?.trackTasksAndQuestions));
          }).pipe(
            Effect.provide(
              makeServerLayer(
                tmpDir,
                [projA],
                new Map([
                  [ThreadId.make("t-delegated-routine-child"), ThreadId.make("t-hatch-routine")],
                  ...Array.from({ length: 17 }, (_, idx): [ThreadId, ThreadId] => [
                    ThreadId.make(`t-fork-${idx + 1}`),
                    idx === 0 ? ThreadId.make("t-worker-a-main") : ThreadId.make(`t-fork-${idx}`),
                  ]),
                ]),
              ),
            ),
          );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
