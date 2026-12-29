import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  type AuthSessionState,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import {
  BotHandoffId,
  BotId,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { BotListResult, BotManagedThreadLink, BotSummary } from "@t3tools/contracts/bots";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  botAvatarInitials,
  botAvatarTintHex,
  buildIssueBotLaunchInput,
  buildUnifiedMobileFeed,
  collectBotOwnedThreadIds,
  createBotEnvironmentAtoms,
  filterBotsForIssue,
  filterOutBotOwnedSidebarThreads,
  findHatchBot,
  formatComposerBotMention,
  groupBotNestedThreads,
  isBotsCapabilityEnabled,
  isProtectedBotMemoryFile,
  isValidBotHandle,
  isValidBotRoutineTime,
  normalizePlaybookSlug,
  normalizeTopicFilePath,
  rankComposerBotMentions,
  suggestBotHandle,
  summarizeBotEnvironment,
} from "./bots.ts";

vi.mock("./session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: sessions }),
}));

const sessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState, string>>(AsyncResult.initial()),
);

const ENV_ID = EnvironmentId.make("env-bots");

function makeSessionState(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "test",
    },
    scopes: [...scopes],
    permissions: [...scopes],
  };
}

function makeBotSummary(
  overrides: Omit<Partial<BotSummary>, "id" | "handle" | "name"> & {
    readonly id: string;
    readonly handle: string;
    readonly name: string;
  },
): BotSummary {
  const { id, handle, name, ...rest } = overrides;
  return {
    id: BotId.make(id),
    handle: handle as BotSummary["handle"],
    name: name as BotSummary["name"],
    avatar: { kind: "emoji", value: "🤖", color: "#4f46e5" },
    preferredModelSelection: null,
    defaultRuntimeMode: null,
    assignedProjectIds: [],
    skillNames: [],
    connectedAppIds: [],
    browserProfileId: null,
    mainThreadId: null,
    createdAt: IsoDateTime.make("2026-11-01T00:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-11-01T00:00:00.000Z"),
    archivedAt: null,
    activity: "idle",
    pendingApprovalsCount: 0,
    pendingQuestionsCount: 0,
    activeThreadsCount: 0,
    unreadCount: 0,
    identityDrift: false,
    ...rest,
  };
}

function makeLink(
  botId: string,
  threadId: string,
  kind: BotManagedThreadLink["kind"],
  parentThreadId: string | null = null,
  createdAt = "2026-11-01T00:00:00.000Z",
): BotManagedThreadLink {
  return {
    botId: BotId.make(botId),
    threadId: ThreadId.make(threadId),
    kind,
    parentThreadId: parentThreadId === null ? null : ThreadId.make(parentThreadId),
    createdAt: IsoDateTime.make(createdAt),
  };
}

describe("bots pure UI projections", () => {
  it("detects capability flag and summarizes bot environment counts", () => {
    expect(isBotsCapabilityEnabled(null)).toBe(false);
    expect(isBotsCapabilityEnabled(undefined)).toBe(false);
    expect(isBotsCapabilityEnabled({})).toBe(false);
    expect(isBotsCapabilityEnabled({ bots: false })).toBe(false);
    expect(isBotsCapabilityEnabled({ bots: true })).toBe(true);

    const overview = summarizeBotEnvironment([
      makeBotSummary({
        id: "b1",
        handle: "hatch",
        name: "Hatch",
        template: "hatch",
        mainThreadId: ThreadId.make("t-hatch"),
        activity: "working",
        unreadCount: 2,
      }),
      makeBotSummary({
        id: "b2",
        handle: "ops",
        name: "Ops Bot",
        mainThreadId: ThreadId.make("t-ops"),
        activity: "needs_approval",
        pendingApprovalsCount: 1,
        pendingQuestionsCount: 3,
        unreadCount: 4,
      }),
      makeBotSummary({
        id: "b3",
        handle: "old",
        name: "Archived Bot",
        archivedAt: IsoDateTime.make("2026-11-02T00:00:00.000Z"),
        activity: "error",
      }),
    ]);

    expect(overview.totalCount).toBe(3);
    expect(overview.activeCount).toBe(2);
    expect(overview.archivedCount).toBe(1);
    expect(overview.workingCount).toBe(1);
    expect(overview.needsAttentionCount).toBe(1);
    expect(overview.errorCount).toBe(1);
    expect(overview.unreadCount).toBe(6);
    expect(overview.pendingApprovalsCount).toBe(1);
    expect(overview.pendingQuestionsCount).toBe(3);
    expect([...overview.mainThreadIds]).toEqual([ThreadId.make("t-hatch"), ThreadId.make("t-ops")]);
  });

  it("filters bot-owned threads and descendants safely even under parent cycles", () => {
    const tUser = { id: "t-user", parentThreadId: null };
    const tMain = { id: "t-main", parentThreadId: null };
    const tChild = { id: "t-child", parentThreadId: "t-main" };
    const tGrand = { id: "t-grand", parentThreadId: "t-child" };
    const tSelfLoop = { id: "t-self", parentThreadId: "t-self" };
    const tCycleA = { id: "t-cyc-a", parentThreadId: "t-cyc-b" };
    const tCycleB = { id: "t-cyc-b", parentThreadId: "t-cyc-a" };

    const all = [tUser, tMain, tChild, tGrand, tSelfLoop, tCycleA, tCycleB];
    const owned = collectBotOwnedThreadIds(
      [
        makeBotSummary({
          id: "b1",
          handle: "ops",
          name: "Ops",
          mainThreadId: ThreadId.make("t-main"),
        }),
      ],
      [],
    );

    const visible = filterOutBotOwnedSidebarThreads(all, owned);
    expect(visible.map((t) => t.id)).toEqual(["t-user", "t-self", "t-cyc-a", "t-cyc-b"]);

    // Preserves input array reference when nothing is filtered out.
    const unchanged = [tUser, tSelfLoop];
    expect(filterOutBotOwnedSidebarThreads(unchanged, owned)).toBe(unchanged);
  });

  it("ranks @bot mentions deterministically and excludes archived bots by default", () => {
    const bots = [
      makeBotSummary({
        id: "b-hatch",
        handle: "hatch",
        name: "Hatch",
        template: "hatch",
        description: "Creates new bots",
      }),
      makeBotSummary({
        id: "b-rev",
        handle: "rev",
        name: "Code Reviewer",
        title: "PR review specialist",
      }),
      makeBotSummary({
        id: "b-revops",
        handle: "rev-ops",
        name: "Revenue Ops",
        description: "Billing triage",
      }),
      makeBotSummary({
        id: "b-pr",
        handle: "pr-bot",
        name: "Release Manager",
        description: "Automates code review notes",
      }),
      makeBotSummary({
        id: "b-arch",
        handle: "rev-archived",
        name: "Rev Archived",
        archivedAt: IsoDateTime.make("2026-11-02T00:00:00.000Z"),
      }),
    ];

    expect(formatComposerBotMention("  @@Rev-Ops ")).toBe("@rev-ops");

    // Empty query puts user bots ahead of built-in template, alphabetically by handle, no archived.
    expect(rankComposerBotMentions(bots, "").map((b) => b.handle)).toEqual([
      "pr-bot",
      "rev",
      "rev-ops",
      "hatch",
    ]);

    // Exact handle > handle prefix > word-boundary/substring > description match.
    expect(rankComposerBotMentions(bots, "@rev").map((b) => b.handle)).toEqual([
      "rev",
      "rev-ops",
      "pr-bot",
    ]);

    // Archived bots included only when requested.
    expect(
      rankComposerBotMentions(bots, "rev", { includeArchived: true }).map((b) => b.handle),
    ).toEqual(["rev", "rev-ops", "rev-archived", "pr-bot"]);

    // Limit respected.
    expect(rankComposerBotMentions(bots, "rev", { limit: 2 }).map((b) => b.handle)).toEqual([
      "rev",
      "rev-ops",
    ]);
  });

  it("groups nested bot threads deterministically, preserves unloaded links, and handles cycles", () => {
    const bot = makeBotSummary({
      id: "b1",
      handle: "ops",
      name: "Ops",
      mainThreadId: ThreadId.make("t-main"),
    });
    const links: ReadonlyArray<BotManagedThreadLink> = [
      makeLink("b1", "t-routine", "routine", "t-main", "2026-11-05T10:00:00.000Z"),
      makeLink("b1", "t-handoff", "handoff", "t-routine", "2026-11-05T11:00:00.000Z"),
      makeLink("b1", "t-unloaded", "managed", "t-main", "2026-11-04T09:00:00.000Z"),
      makeLink("b1", "t-cyc-1", "managed", "t-cyc-2", "2026-11-03T08:00:00.000Z"),
      makeLink("b1", "t-cyc-2", "managed", "t-cyc-1", "2026-11-03T07:00:00.000Z"),
      // Foreign bot link must be ignored.
      makeLink("b-other", "t-foreign", "routine", null, "2026-11-06T00:00:00.000Z"),
    ];
    const threads = [
      { id: ThreadId.make("t-main"), parentThreadId: null, updatedAt: "2026-11-05T12:00:00.000Z" },
      {
        id: ThreadId.make("t-routine"),
        parentThreadId: ThreadId.make("t-main"),
        updatedAt: "2026-11-05T10:30:00.000Z",
      },
      {
        id: ThreadId.make("t-handoff"),
        parentThreadId: ThreadId.make("t-routine"),
        updatedAt: "2026-11-05T11:00:00.000Z",
      },
      {
        id: ThreadId.make("t-descendant"),
        parentThreadId: ThreadId.make("t-handoff"),
        updatedAt: "2026-11-05T11:30:00.000Z",
      },
      { id: ThreadId.make("t-user"), parentThreadId: null, updatedAt: "2026-11-06T00:00:00.000Z" },
    ];

    const grouped = groupBotNestedThreads(bot, links, threads);

    expect(grouped.mainThread?.id).toBe(ThreadId.make("t-main"));
    expect(grouped.totalThreadCount).toBe(7);
    expect(grouped.allBotThreadIds.has(ThreadId.make("t-foreign"))).toBe(false);
    expect(grouped.allBotThreadIds.has(ThreadId.make("t-user"))).toBe(false);
    expect(grouped.allBotThreadIds.has(ThreadId.make("t-descendant"))).toBe(true);

    // Pre-order flat list contains t-routine (depth 1) -> t-handoff (depth 2) -> t-descendant (depth 3),
    // then t-unloaded (depth 1, thread: null), then cycle nodes broken deterministically.
    expect(
      grouped.flatNestedThreads.map((entry) => [entry.threadId, entry.depth, entry.origin]),
    ).toEqual([
      [ThreadId.make("t-routine"), 1, "routine"],
      [ThreadId.make("t-handoff"), 2, "handoff"],
      [ThreadId.make("t-descendant"), 3, "descendant"],
      [ThreadId.make("t-unloaded"), 1, "managed"],
      [ThreadId.make("t-cyc-1"), 1, "managed"],
      [ThreadId.make("t-cyc-2"), 2, "managed"],
    ]);
    expect(
      grouped.flatNestedThreads.find((e) => e.threadId === ThreadId.make("t-unloaded"))?.thread,
    ).toBeNull();

    // Feeding allBotThreadIds into sidebar filter leaves only t-user.
    const sidebar = filterOutBotOwnedSidebarThreads(threads, grouped.allBotThreadIds);
    expect(sidebar.map((t) => t.id)).toEqual([ThreadId.make("t-user")]);
  });
});

function makeBotsHarness(client: RpcSession["client"]) {
  return Effect.gen(function* () {
    const sessionRef = yield* SubscriptionRef.make(Option.some({ client } as RpcSession));
    const stateRef = yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      phase: "connected",
      lastFailure: null,
    });
    const supervisor = EnvironmentSupervisor.of({
      target: { environmentId: ENV_ID, label: "Local" },
      session: sessionRef,
      state: stateRef,
    } as unknown as EnvironmentSupervisor["Service"]);
    const envRegistry = EnvironmentRegistry.of({
      run: (_id, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
      followStream: (_id, stream) =>
        Stream.provideService(stream, EnvironmentSupervisor, supervisor),
    } as Pick<
      EnvironmentRegistry["Service"],
      "run" | "followStream"
    > as unknown as EnvironmentRegistry["Service"]);
    const serverConfigAtom = Atom.make<Pick<ServerConfig, "bots"> | null>({ bots: true });
    const bots = createBotEnvironmentAtoms(
      Atom.runtime(Layer.succeed(EnvironmentRegistry, envRegistry)),
      { serverConfigValueAtom: () => serverConfigAtom },
    );
    const registry = yield* Effect.acquireRelease(
      Effect.sync(() => AtomRegistry.make()),
      (reg) => Effect.sync(() => reg.dispose()),
    );
    registry.mount(sessions(ENV_ID));
    registry.set(
      sessions(ENV_ID),
      AsyncResult.success(makeSessionState([AuthOrchestrationReadScope])),
    );
    return { bots, registry };
  });
}

describe("createBotEnvironmentAtoms live state sharing", () => {
  it.effect("refreshes open handoff queries for participants when handoff history changes", () =>
    Effect.gen(function* () {
      const liveQueue = yield* Queue.unbounded<BotListResult>();
      const reads: string[] = [];
      const client = {
        [WS_METHODS.botsSubscribe]: () => Stream.fromQueue(liveQueue),
        [WS_METHODS.botsHandoffsCancel]: () => Effect.succeed({ handoff: {} }),
        [WS_METHODS.botsHandoffsList]: (input: { botId: string }) =>
          Effect.sync(() => {
            reads.push(input.botId);
            return { handoffs: [] };
          }),
      } as unknown as RpcSession["client"];
      const { bots, registry } = yield* makeBotsHarness(client);
      const summaries = yield* Queue.unbounded<ReadonlyArray<BotSummary>>();
      const stopSummaries = registry.subscribe(
        bots.summariesAtom(ENV_ID, { includeArchived: true }),
        (list) => {
          if (list.length > 0) Queue.offerUnsafe(summaries, list);
        },
      );
      const legacy = [
        makeBotSummary({ id: "b1", handle: "sender", name: "Sender", activity: "working" }),
        makeBotSummary({ id: "b2", handle: "recipient", name: "Recipient", activity: "working" }),
        makeBotSummary({ id: "b3", handle: "other", name: "Other" }),
      ];
      yield* Queue.offer(liveQueue, { bots: legacy });
      yield* Queue.take(summaries);
      const loaded = yield* Queue.unbounded<string>();
      const stops = ["b1", "b2", "b3"].map((botId) =>
        registry.subscribe(
          bots.handoffsList({ environmentId: ENV_ID, input: { botId: BotId.make(botId) } }),
          (result) => {
            if (AsyncResult.isSuccess(result) && !result.waiting) Queue.offerUnsafe(loaded, botId);
          },
        ),
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const stop of stops) stop();
          stopSummaries();
        }),
      );
      expect((yield* Queue.takeN(loaded, 3)).toSorted()).toEqual(["b1", "b2", "b3"]);

      // A server without revisions still needs the local mutation to invalidate the lists.
      registry.set(
        sessions(ENV_ID),
        AsyncResult.success(
          makeSessionState([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
        ),
      );
      yield* bots.handoffsCancel.run(registry, {
        environmentId: ENV_ID,
        input: { handoffId: BotHandoffId.make("old-handoff") },
      });
      expect((yield* Queue.takeN(loaded, 3)).toSorted()).toEqual(["b1", "b2", "b3"]);

      for (const handoffRevision of [1, 2]) {
        reads.length = 0;
        yield* Queue.offer(liveQueue, {
          bots: legacy.map((bot) => (bot.id === "b3" ? bot : { ...bot, handoffRevision })),
        });
        yield* Queue.take(summaries);
        expect((yield* Queue.takeN(loaded, 2)).toSorted()).toEqual(["b1", "b2"]);
        expect(reads.toSorted()).toEqual(["b1", "b2"]);
      }
    }),
  );

  it.effect("serves active and archived views from one includeArchived subscription", () =>
    Effect.gen(function* () {
      const liveQueue = yield* Queue.unbounded<BotListResult>();
      const subscribeInputs: Array<unknown> = [];
      const client = {
        [WS_METHODS.botsSubscribe]: (input: unknown) => {
          subscribeInputs.push(input);
          return Stream.fromQueue(liveQueue);
        },
      } as unknown as RpcSession["client"];
      const { bots, registry } = yield* makeBotsHarness(client);

      const active = yield* Queue.unbounded<ReadonlyArray<BotSummary>>();
      const all = yield* Queue.unbounded<ReadonlyArray<BotSummary>>();
      const stopActive = registry.subscribe(
        bots.summariesAtom(ENV_ID, { includeArchived: false }),
        (list) => {
          if (list.length > 0) Queue.offerUnsafe(active, list);
        },
      );
      const stopAll = registry.subscribe(
        bots.summariesAtom(ENV_ID, { includeArchived: true }),
        (list) => {
          if (list.length > 0) Queue.offerUnsafe(all, list);
        },
      );
      const stopMainIds = registry.subscribe(bots.botMainThreadIdsAtom(ENV_ID), () => {});
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          stopActive();
          stopAll();
          stopMainIds();
        }),
      );

      yield* Queue.offer(liveQueue, {
        bots: [
          makeBotSummary({ id: "b1", handle: "ops", name: "Ops" }),
          makeBotSummary({
            id: "b2",
            handle: "old",
            name: "Old",
            archivedAt: IsoDateTime.make("2026-11-02T00:00:00.000Z"),
          }),
        ],
      });
      expect((yield* Queue.take(all)).map((bot) => bot.id)).toEqual(["b1", "b2"]);
      expect((yield* Queue.take(active)).map((bot) => bot.id)).toEqual(["b1"]);
      expect(subscribeInputs).toEqual([{ includeArchived: true }]);
    }),
  );

  it.effect("refetches a bot's tab queries when the live stream reports that bot changed", () =>
    Effect.gen(function* () {
      const liveQueue = yield* Queue.unbounded<BotListResult>();
      const inboxReads: Array<unknown> = [];
      const client = {
        [WS_METHODS.botsSubscribe]: () => Stream.fromQueue(liveQueue),
        [WS_METHODS.botsInboxList]: (input: unknown) =>
          Effect.sync(() => {
            inboxReads.push(input);
            return { items: [] };
          }),
      } as unknown as RpcSession["client"];
      const { bots, registry } = yield* makeBotsHarness(client);

      const summaries = yield* Queue.unbounded<ReadonlyArray<BotSummary>>();
      const stopSummaries = registry.subscribe(
        bots.summariesAtom(ENV_ID, { includeArchived: true }),
        (list) => {
          if (list.length > 0) Queue.offerUnsafe(summaries, list);
        },
      );
      const working = [
        makeBotSummary({ id: "b1", handle: "ops", name: "Ops", activity: "working" }),
        makeBotSummary({ id: "b2", handle: "qa", name: "QA" }),
      ];
      yield* Queue.offer(liveQueue, { bots: working });
      yield* Queue.take(summaries);

      const loads = yield* Queue.unbounded<number>();
      const stopInbox = registry.subscribe(
        bots.inboxList({ environmentId: ENV_ID, input: { botId: BotId.make("b1") } }),
        (result) => {
          if (AsyncResult.isSuccess(result) && !result.waiting) {
            Queue.offerUnsafe(loads, inboxReads.length);
          }
        },
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          stopInbox();
          stopSummaries();
        }),
      );
      expect(yield* Queue.take(loads)).toBe(1);

      // Another bot changing leaves b1's inbox alone.
      yield* Queue.offer(liveQueue, {
        bots: [working[0]!, { ...working[1]!, unreadCount: 2 }],
      });
      yield* Queue.take(summaries);
      expect(inboxReads).toHaveLength(1);

      // b1 finishing its run server-side refetches its inbox.
      yield* Queue.offer(liveQueue, {
        bots: [{ ...working[0]!, activity: "idle", unreadCount: 1 }, working[1]!],
      });
      yield* Queue.take(summaries);
      expect(yield* Queue.take(loads)).toBe(2);
    }),
  );
});

describe("createBotEnvironmentAtoms reactive streams, permissions & commands", () => {
  it.effect(
    "streams live BotSummary updates, enforces client RPC permission scopes (incl. F-06), and refreshes queries on mutations",
    () =>
      Effect.gen(function* () {
        const liveQueue = yield* Queue.unbounded<BotListResult>();
        let memoryListReads = 0;
        const calls: Array<{ readonly method: string; readonly input: unknown }> = [];

        const client = {
          [WS_METHODS.botsSubscribe]: () => Stream.fromQueue(liveQueue),
          [WS_METHODS.botsMemoryList]: (input: unknown) =>
            Effect.sync(() => {
              memoryListReads += 1;
              calls.push({ method: WS_METHODS.botsMemoryList, input });
              return { files: [] };
            }),
          [WS_METHODS.botsMemoryWrite]: (input: unknown) =>
            Effect.sync(() => {
              calls.push({ method: WS_METHODS.botsMemoryWrite, input });
              return {
                file: {
                  relativePath: "MEMORY.md",
                  kind: "memory" as const,
                  content: "updated",
                  sha256: "abc",
                  byteLength: 7,
                  updatedAt: IsoDateTime.make("2026-11-05T00:00:00.000Z"),
                },
                rolledOverBytes: 0,
              };
            }),
          [WS_METHODS.botsUpdate]: (input: unknown) =>
            Effect.sync(() => {
              calls.push({ method: WS_METHODS.botsUpdate, input });
              return { bot: makeBotSummary({ id: "b1", handle: "ops", name: "Ops" }) };
            }),
          [WS_METHODS.botsConnectedAppsConfigure]: (input: unknown) =>
            Effect.sync(() => {
              calls.push({ method: WS_METHODS.botsConnectedAppsConfigure, input });
              return { apps: [] };
            }),
          [WS_METHODS.botsSettingsUpdate]: (input: unknown) =>
            Effect.sync(() => {
              calls.push({ method: WS_METHODS.botsSettingsUpdate, input });
              return { settings: { maxAutonomousRunsPerHour: 20, hatchSetupDismissed: false } };
            }),
        } as unknown as RpcSession["client"];

        const sessionRef = yield* SubscriptionRef.make(Option.some({ client } as RpcSession));
        const connectionState: SupervisorConnectionState = {
          ...AVAILABLE_CONNECTION_STATE,
          phase: "connected",
          lastFailure: null,
        };
        const stateRef = yield* SubscriptionRef.make(connectionState);
        const supervisor = EnvironmentSupervisor.of({
          target: { environmentId: ENV_ID, label: "Local" },
          session: sessionRef,
          state: stateRef,
        } as unknown as EnvironmentSupervisor["Service"]);

        const envRegistry = EnvironmentRegistry.of({
          run: (_id, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
          followStream: (_id, stream) =>
            Stream.provideService(stream, EnvironmentSupervisor, supervisor),
        } as Pick<
          EnvironmentRegistry["Service"],
          "run" | "followStream"
        > as unknown as EnvironmentRegistry["Service"]);

        const serverConfigAtom = Atom.make<Pick<ServerConfig, "bots"> | null>({ bots: true });
        const bots = createBotEnvironmentAtoms(
          Atom.runtime(Layer.succeed(EnvironmentRegistry, envRegistry)),
          { serverConfigValueAtom: () => serverConfigAtom },
        );

        const registry = yield* Effect.acquireRelease(
          Effect.sync(() => AtomRegistry.make()),
          (reg) => Effect.sync(() => reg.dispose()),
        );
        registry.mount(sessions(ENV_ID));

        // Capability flag reflects serverConfig.bots reactively.
        expect(registry.get(bots.botsEnabledAtom(ENV_ID))).toBe(true);
        registry.set(serverConfigAtom, { bots: false });
        expect(registry.get(bots.botsEnabledAtom(ENV_ID))).toBe(false);
        registry.set(serverConfigAtom, { bots: true });
        expect(registry.get(bots.botsEnabledAtom(ENV_ID))).toBe(true);

        // Live subscription drives summariesAtom and overviewAtom.
        const received = yield* Queue.unbounded<ReadonlyArray<BotSummary>>();
        const unsubscribe = registry.subscribe(bots.summariesAtom(ENV_ID), (list) => {
          if (list.length > 0) Queue.offerUnsafe(received, list);
        });
        yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));

        yield* Queue.offer(liveQueue, {
          bots: [
            makeBotSummary({
              id: "b1",
              handle: "ops",
              name: "Ops",
              activity: "working",
              unreadCount: 3,
              mainThreadId: ThreadId.make("t-ops"),
            }),
          ],
        });
        const firstBatch = yield* Queue.take(received);
        expect(firstBatch).toHaveLength(1);
        expect(registry.get(bots.overviewAtom(ENV_ID)).unreadCount).toBe(3);
        expect(registry.get(bots.overviewAtom(ENV_ID)).workingCount).toBe(1);

        // Read-only session: read queries allowed, operate/settings/connectedApps denied.
        registry.set(
          sessions(ENV_ID),
          AsyncResult.success(makeSessionState([AuthOrchestrationReadScope])),
        );
        expect(registry.get(bots.subscribePermissionAtom(ENV_ID))).toBe(true);
        expect(registry.get(bots.memoryList.permissionAtom(ENV_ID))).toBe(true);
        expect(registry.get(bots.memoryWrite.permissionAtom(ENV_ID))).toBe(false);
        expect(registry.get(bots.settingsUpdate.permissionAtom(ENV_ID))).toBe(false);
        expect(registry.get(bots.connectedAppsConfigure.permissionAtom(ENV_ID))).toBe(false);

        const writeDenied = yield* bots.memoryWrite
          .run(registry, {
            environmentId: ENV_ID,
            input: { botId: BotId.make("b1"), relativePath: "MEMORY.md", content: "hello" },
          })
          .pipe(Effect.flip);
        expect(writeDenied._tag).toBe("EnvironmentAuthorizationError");

        // Operate session: archive & memoryWrite succeed; settingsUpdate & connectedAppsConfigure denied.
        registry.set(
          sessions(ENV_ID),
          AsyncResult.success(
            makeSessionState([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
          ),
        );
        expect(registry.get(bots.archive.permissionAtom(ENV_ID))).toBe(true);
        expect(registry.get(bots.connectedAppsConfigure.permissionAtom(ENV_ID))).toBe(false);

        // Mount memoryList query, then run memoryWrite and verify it refreshes the query.
        const memQuery = bots.memoryList({
          environmentId: ENV_ID,
          input: { botId: BotId.make("b1") },
        });
        const memResults = yield* Queue.unbounded<number>();
        const unmountMem = registry.subscribe(memQuery, (res) => {
          if (AsyncResult.isSuccess(res)) Queue.offerUnsafe(memResults, memoryListReads);
        });
        yield* Effect.addFinalizer(() => Effect.sync(unmountMem));
        expect(yield* Queue.take(memResults)).toBe(1);

        yield* bots.memoryWrite.run(registry, {
          environmentId: ENV_ID,
          input: { botId: BotId.make("b1"), relativePath: "MEMORY.md", content: "updated" },
        });
        expect(yield* Queue.take(memResults)).toBe(2);

        // Archive & restore send exact archived flag via bots.update.
        yield* bots.archive.run(registry, {
          environmentId: ENV_ID,
          input: { botId: BotId.make("b1") },
        });
        yield* bots.restore.run(registry, {
          environmentId: ENV_ID,
          input: { botId: BotId.make("b1") },
        });
        expect(calls.filter((c) => c.method === WS_METHODS.botsUpdate).map((c) => c.input)).toEqual(
          [
            { botId: BotId.make("b1"), archived: true },
            { botId: BotId.make("b1"), archived: false },
          ],
        );

        // F-06: AuthSettingsWriteScope alone allows settingsUpdate but STILL denies connectedAppsConfigure!
        registry.set(
          sessions(ENV_ID),
          AsyncResult.success(makeSessionState([AuthSettingsWriteScope])),
        );
        expect(registry.get(bots.settingsUpdate.permissionAtom(ENV_ID))).toBe(true);
        expect(registry.get(bots.connectedAppsConfigure.permissionAtom(ENV_ID))).toBe(false);
        const appDenied = yield* bots.connectedAppsConfigure
          .run(registry, {
            environmentId: ENV_ID,
            input: { appId: "custom_mcp", mcpUrl: "https://mcp.example.com" },
          })
          .pipe(Effect.flip);
        expect(appDenied._tag).toBe("EnvironmentAuthorizationError");

        // Granting BOTH AuthSettingsWriteScope + AuthProvidersManageScope allows connectedAppsConfigure.
        registry.set(
          sessions(ENV_ID),
          AsyncResult.success(makeSessionState([AuthSettingsWriteScope, AuthProvidersManageScope])),
        );
        expect(registry.get(bots.connectedAppsConfigure.permissionAtom(ENV_ID))).toBe(true);
        yield* bots.connectedAppsConfigure.run(registry, {
          environmentId: ENV_ID,
          input: { appId: "custom_mcp", mcpUrl: "https://mcp.example.com" },
        });
        expect(calls.some((c) => c.method === WS_METHODS.botsConnectedAppsConfigure)).toBe(true);
      }),
  );

  it("filters issue recipients to compatible active bots and omits disallowed projectId", () => {
    const projA = ProjectId.make("proj-a");
    const projB = ProjectId.make("proj-b");
    const scratchBot = makeBotSummary({
      id: "b-scratch",
      handle: "scratch",
      name: "Scratch",
      assignedProjectIds: [],
      mainThreadId: ThreadId.make("t-scratch"),
    });
    const projABot = makeBotSummary({
      id: "b-a",
      handle: "alpha",
      name: "Alpha",
      assignedProjectIds: [projA],
    });
    const projBBot = makeBotSummary({
      id: "b-b",
      handle: "beta",
      name: "Beta",
      assignedProjectIds: [projB],
    });
    const archivedABot = makeBotSummary({
      id: "b-arch",
      handle: "old",
      name: "Old",
      assignedProjectIds: [projA],
      archivedAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
    });
    const allBots = [scratchBot, projABot, projBBot, archivedABot];

    expect(filterBotsForIssue(allBots, projA).map((bot) => bot.id)).toEqual([
      scratchBot.id,
      projABot.id,
    ]);
    expect(filterBotsForIssue(allBots, undefined).map((bot) => bot.id)).toEqual([scratchBot.id]);

    const issue = {
      displayKey: "#42",
      title: "Fix reset",
      url: "https://example.com/42",
      state: "open",
      labels: [{ name: "bug" }],
      body: "Details",
    };
    const matched = buildIssueBotLaunchInput({ bot: scratchBot, issue, projectId: projA });
    expect(matched.projectId).toBe(projA);
    expect(matched.parentThreadId).toBe(scratchBot.mainThreadId);
    expect(matched.title).toBe("#42: Fix reset");
    expect(matched.prompt).toContain("Issue #42: Fix reset");

    const crossProject = buildIssueBotLaunchInput({ bot: projBBot, issue, projectId: projA });
    expect("projectId" in crossProject).toBe(false);
  });

  it("exposes shared bot helpers and builds a deterministic unified mobile feed", () => {
    expect(isValidBotRoutineTime("09:30")).toBe(true);
    expect(isValidBotRoutineTime("25:00")).toBe(false);
    expect(suggestBotHandle("Release Shepherd!")).toBe("release-shepherd");
    expect(isValidBotHandle("release-shepherd")).toBe(true);
    expect(isProtectedBotMemoryFile("identity.md")).toBe(true);
    expect(normalizeTopicFilePath("topics/CI Alerts.md")).toBe("topics/ci-alerts.md");
    expect(normalizePlaybookSlug("Deploy v2!")).toBe("deploy-v2");

    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const hatch = makeBotSummary({
      id: "b-hatch",
      handle: "hatch",
      name: "Hatch Bot",
      template: "hatch",
      activity: "idle",
      mainThreadId: ThreadId.make("t-hatch-main"),
    });
    const urgent = makeBotSummary({
      id: "b-urgent",
      handle: "ops",
      name: "Ops",
      activity: "needs_approval",
      pendingApprovalsCount: 2,
      unreadCount: 3,
      mainThreadId: ThreadId.make("t-ops-main"),
    });
    expect(findHatchBot([urgent, hatch])?.id).toBe(hatch.id);
    expect(botAvatarInitials(hatch)).toBe("HB");
    expect(botAvatarTintHex(hatch)).toMatch(/^#[0-9a-fA-F]{6}$/);

    const feed = buildUnifiedMobileFeed({
      environments: [
        { environmentId: envA, name: "Mac mini", connectionState: "connected" },
        { environmentId: envB, name: "Homelab", connectionState: "connected" },
      ],
      botsByEnvironment: new Map([
        [envA, [hatch]],
        [envB, [urgent]],
      ]),
      digestsByEnvironment: new Map([
        [
          envA,
          {
            items: [
              {
                id: "item-low",
                topic: "bots",
                title: "Routine report",
                detail: null,
                botId: hatch.id,
                threadId: hatch.mainThreadId,
                inboxItemId: null,
                priorityScore: 1,
                pinned: false,
                snoozedUntil: null,
                createdAt: IsoDateTime.make("2026-12-29T10:00:00.000Z"),
              },
            ],
            totalPendingCount: 1,
            snoozedCount: 0,
          },
        ],
        [
          envB,
          {
            items: [
              {
                id: "item-high",
                topic: "approvals",
                title: "Approve deploy",
                detail: "prod",
                botId: urgent.id,
                threadId: urgent.mainThreadId,
                inboxItemId: null,
                priorityScore: 10,
                pinned: true,
                snoozedUntil: null,
                createdAt: IsoDateTime.make("2026-12-29T09:00:00.000Z"),
              },
            ],
            totalPendingCount: 1,
            snoozedCount: 0,
          },
        ],
      ]),
      threads: [
        { environmentId: envA, id: ThreadId.make("t-hatch-main") },
        { environmentId: envA, id: ThreadId.make("t-human-a") },
        { environmentId: envB, id: ThreadId.make("t-human-b") },
      ],
      selectedEnvironmentId: null,
    });

    expect(feed.botsStrip.map((entry) => entry.bot.id)).toEqual([urgent.id, hatch.id]);
    expect(feed.needsYou.map((entry) => entry.item.id)).toEqual(["item-high", "item-low"]);
    expect(feed.activeThreads.map((thread) => thread.id)).toEqual([
      ThreadId.make("t-human-a"),
      ThreadId.make("t-human-b"),
    ]);

    const scoped = buildUnifiedMobileFeed({
      environments: [
        { environmentId: envA, name: "Mac mini", connectionState: "connected" },
        { environmentId: envB, name: "Homelab", connectionState: "connected" },
      ],
      botsByEnvironment: new Map([
        [envA, [hatch]],
        [envB, [urgent]],
      ]),
      digestsByEnvironment: new Map(),
      threads: [
        { environmentId: envA, id: ThreadId.make("t-human-a") },
        { environmentId: envB, id: ThreadId.make("t-human-b") },
      ],
      selectedEnvironmentId: envB,
    });
    expect(scoped.servers).toHaveLength(2);
    expect(scoped.botsStrip.map((entry) => entry.bot.id)).toEqual([urgent.id]);
    expect(scoped.activeThreads.map((thread) => thread.id)).toEqual([ThreadId.make("t-human-b")]);
  });
});
