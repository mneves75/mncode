import { msg, type Msg } from "gt-i18n";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { BotId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  BotNotificationMode,
  BotQuietHours,
  BotTodayDigestResult,
  BotTodayItem,
} from "@t3tools/contracts/botAutomation";
import {
  BOT_HANDLE_PATTERN,
  type BotActivityStatus,
  type BotListInput,
  type BotManagedThreadLink,
  type BotSummary,
  type BotThreadKind,
} from "@t3tools/contracts/bots";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { requestGuarded } from "../rpc/client.ts";
import { createCommandPermissions } from "./commandPermissions.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  createGuardedEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";

const COMPOSER_BOT_MENTION_DEFAULT_LIMIT = 8;

export interface BotEnvironmentOverview {
  readonly bots: ReadonlyArray<BotSummary>;
  readonly totalCount: number;
  readonly activeCount: number;
  readonly archivedCount: number;
  readonly workingCount: number;
  readonly needsAttentionCount: number;
  readonly errorCount: number;
  readonly unreadCount: number;
  readonly pendingApprovalsCount: number;
  readonly pendingQuestionsCount: number;
  readonly mainThreadIds: ReadonlySet<ThreadId>;
}

const EMPTY_MAIN_THREAD_IDS: ReadonlySet<ThreadId> = new Set();

export const EMPTY_BOT_ENVIRONMENT_OVERVIEW: BotEnvironmentOverview = {
  bots: [],
  totalCount: 0,
  activeCount: 0,
  archivedCount: 0,
  workingCount: 0,
  needsAttentionCount: 0,
  errorCount: 0,
  unreadCount: 0,
  pendingApprovalsCount: 0,
  pendingQuestionsCount: 0,
  mainThreadIds: EMPTY_MAIN_THREAD_IDS,
};

export function formatNotificationModeLabel(mode: BotNotificationMode | undefined): string | Msg {
  switch (mode ?? "inbox_only") {
    case "push":
      return msg("Push");
    case "silent":
      return msg("Silent");
    default:
      return msg("Inbox only");
  }
}

export function formatQuietHoursSummary(
  quietHours: BotQuietHours | null | undefined,
): string | Msg {
  if (!quietHours || !quietHours.enabled) return msg("Off");
  const pad = (hour: number) => String(hour).padStart(2, "0");
  return `${pad(quietHours.startHour)}:00–${pad(quietHours.endHour)}:00 ${quietHours.timezone}`;
}

export function isBotsCapabilityEnabled(
  config: Pick<ServerConfig, "bots"> | null | undefined,
): boolean {
  return config?.bots === true;
}

export function summarizeBotEnvironment(bots: ReadonlyArray<BotSummary>): BotEnvironmentOverview {
  if (bots.length === 0) return EMPTY_BOT_ENVIRONMENT_OVERVIEW;
  let activeCount = 0;
  let archivedCount = 0;
  let workingCount = 0;
  let needsAttentionCount = 0;
  let errorCount = 0;
  let unreadCount = 0;
  let pendingApprovalsCount = 0;
  let pendingQuestionsCount = 0;
  const mainThreadIds = new Set<ThreadId>();

  for (const bot of bots) {
    if (bot.archivedAt === null) {
      activeCount += 1;
    } else {
      archivedCount += 1;
    }
    if (bot.activity === "working") {
      workingCount += 1;
    } else if (bot.activity === "needs_approval" || bot.activity === "needs_input") {
      needsAttentionCount += 1;
    } else if (bot.activity === "error") {
      errorCount += 1;
    }
    unreadCount += bot.unreadCount;
    pendingApprovalsCount += bot.pendingApprovalsCount;
    pendingQuestionsCount += bot.pendingQuestionsCount;
    if (bot.mainThreadId !== null) {
      mainThreadIds.add(bot.mainThreadId);
    }
  }

  return {
    bots,
    totalCount: bots.length,
    activeCount,
    archivedCount,
    workingCount,
    needsAttentionCount,
    errorCount,
    unreadCount,
    pendingApprovalsCount,
    pendingQuestionsCount,
    mainThreadIds,
  };
}

/** Threads Bot Mode nests under an active bot; an archived bot's threads go back to Projects Mode. */
export function collectBotOwnedThreadIds(
  bots: ReadonlyArray<Pick<BotSummary, "id" | "mainThreadId" | "archivedAt">>,
  managedLinks: ReadonlyArray<Pick<BotManagedThreadLink, "threadId" | "botId">> = [],
): ReadonlySet<ThreadId> {
  const ids = new Set<ThreadId>();
  const activeBotIds = new Set<BotId>();
  for (const bot of bots) {
    if (bot.archivedAt !== null) continue;
    activeBotIds.add(bot.id);
    if (bot.mainThreadId !== null) {
      ids.add(bot.mainThreadId);
    }
  }
  for (const link of managedLinks) {
    if (activeBotIds.has(link.botId)) ids.add(link.threadId);
  }
  return ids;
}

export interface BotSidebarThreadCandidate {
  readonly id: string;
  readonly parentThreadId?: string | null | undefined;
}

/**
 * Hides bot-owned threads and any cycle-safe descendants from the regular project sidebar
 * so they appear nested under their owning bot in Bot Mode.
 */
export function filterOutBotOwnedSidebarThreads<T extends BotSidebarThreadCandidate>(
  threads: ReadonlyArray<T>,
  botThreadIds: ReadonlySet<string>,
): ReadonlyArray<T> {
  if (threads.length === 0 || botThreadIds.size === 0) return threads;

  let hasParentLinks = false;
  for (const thread of threads) {
    if (thread.parentThreadId !== undefined && thread.parentThreadId !== null) {
      hasParentLinks = true;
      break;
    }
  }

  const byId = hasParentLinks ? new Map<string, T>(threads.map((t) => [t.id, t])) : null;
  const memo = new Map<string, boolean>();

  const isBotOwned = (thread: T): boolean => {
    const cached = memo.get(thread.id);
    if (cached !== undefined) return cached;
    if (botThreadIds.has(thread.id)) {
      memo.set(thread.id, true);
      return true;
    }
    if (byId === null) {
      memo.set(thread.id, false);
      return false;
    }

    const visited = new Set<string>([thread.id]);
    let parentId = thread.parentThreadId ?? null;
    let owned = false;
    while (parentId !== null) {
      if (botThreadIds.has(parentId)) {
        owned = true;
        break;
      }
      const parentCached = memo.get(parentId);
      if (parentCached !== undefined) {
        owned = parentCached;
        break;
      }
      if (visited.has(parentId)) break;
      visited.add(parentId);
      const parent = byId.get(parentId);
      parentId = parent?.parentThreadId ?? null;
    }

    for (const id of visited) {
      memo.set(id, owned);
    }
    return owned;
  };

  let filteredCount = 0;
  const kept: T[] = [];
  for (const thread of threads) {
    if (isBotOwned(thread)) {
      filteredCount += 1;
    } else {
      kept.push(thread);
    }
  }
  return filteredCount === 0 ? threads : kept;
}

export interface BotMentionCandidate {
  readonly id: BotId;
  readonly handle: string;
  readonly name: string;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly archivedAt: string | null;
  readonly template?: string | undefined;
}

export interface RankComposerBotMentionsOptions {
  readonly includeArchived?: boolean;
  readonly limit?: number;
}

function splitWords(value: string): ReadonlyArray<string> {
  return value
    .toLowerCase()
    .split(/[\s\-_/.:]+/u)
    .filter((segment) => segment.length > 0);
}

function scoreBotMentionCandidate(
  bot: BotMentionCandidate,
  normalizedQuery: string,
): number | null {
  const handle = bot.handle.toLowerCase();
  const name = bot.name.toLowerCase();

  if (normalizedQuery.length === 0) {
    // Surface user-created bots ahead of built-in templates when browsing bare `@`.
    return bot.template === undefined ? 0 : 1;
  }

  if (handle === normalizedQuery) return 0;
  if (handle.startsWith(normalizedQuery)) return 1;
  if (name.startsWith(normalizedQuery)) return 2;

  const handleWords = splitWords(handle);
  if (handleWords.some((word) => word.startsWith(normalizedQuery))) return 3;

  const nameWords = splitWords(name);
  if (nameWords.some((word) => word.startsWith(normalizedQuery))) return 4;

  if (handle.includes(normalizedQuery) || name.includes(normalizedQuery)) return 5;

  const title = bot.title?.toLowerCase() ?? "";
  const description = bot.description?.toLowerCase() ?? "";
  if (title.includes(normalizedQuery) || description.includes(normalizedQuery)) return 6;

  return null;
}

export function formatComposerBotMention(handle: string): string {
  return `@${handle.trim().replace(/^@+/, "").toLowerCase()}`;
}

export function rankComposerBotMentions<T extends BotMentionCandidate>(
  bots: ReadonlyArray<T>,
  query: string,
  options?: RankComposerBotMentionsOptions,
): ReadonlyArray<T> {
  const includeArchived = options?.includeArchived ?? false;
  const limit = Math.max(0, options?.limit ?? COMPOSER_BOT_MENTION_DEFAULT_LIMIT);
  if (limit === 0 || bots.length === 0) return [];

  const normalizedQuery = query.trim().replace(/^@+/, "").toLowerCase();
  const scored: Array<{ readonly bot: T; readonly score: number }> = [];

  for (const bot of bots) {
    if (!includeArchived && bot.archivedAt !== null) continue;
    const score = scoreBotMentionCandidate(bot, normalizedQuery);
    if (score !== null) {
      scored.push({ bot, score });
    }
  }

  scored.sort((left, right) => {
    if (left.score !== right.score) return left.score - right.score;
    const leftArchived = left.bot.archivedAt === null ? 0 : 1;
    const rightArchived = right.bot.archivedAt === null ? 0 : 1;
    if (leftArchived !== rightArchived) return leftArchived - rightArchived;
    if (normalizedQuery.length > 0 && left.bot.handle.length !== right.bot.handle.length) {
      return left.bot.handle.length - right.bot.handle.length;
    }
    return left.bot.handle.localeCompare(right.bot.handle);
  });

  return scored.slice(0, limit).map((entry) => entry.bot);
}

export interface BotNestedThreadCandidate {
  readonly id: ThreadId;
  readonly parentThreadId?: ThreadId | null | undefined;
  readonly updatedAt?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
}

export type BotNestedThreadOrigin = BotThreadKind | "descendant";

export interface BotNestedThreadEntry<T extends BotNestedThreadCandidate> {
  readonly threadId: ThreadId;
  readonly thread: T | null;
  readonly link: BotManagedThreadLink | null;
  readonly origin: BotNestedThreadOrigin;
  readonly depth: number;
  readonly parentThreadId: ThreadId | null;
  readonly children: ReadonlyArray<BotNestedThreadEntry<T>>;
}

export interface BotNestedThreadGroup<T extends BotNestedThreadCandidate> {
  readonly botId: BotId;
  readonly mainThreadId: ThreadId | null;
  readonly mainThread: T | null;
  readonly nestedThreads: ReadonlyArray<BotNestedThreadEntry<T>>;
  readonly flatNestedThreads: ReadonlyArray<BotNestedThreadEntry<T>>;
  readonly totalThreadCount: number;
  readonly allBotThreadIds: ReadonlySet<ThreadId>;
}

function threadSortTimestamp<T extends BotNestedThreadCandidate>(
  thread: T | null,
  link: BotManagedThreadLink | null,
): string {
  return thread?.updatedAt ?? thread?.createdAt ?? link?.createdAt ?? "";
}

function compareNestedNode<T extends BotNestedThreadCandidate>(
  leftId: ThreadId,
  rightId: ThreadId,
  threadsById: ReadonlyMap<ThreadId, T>,
  linksById: ReadonlyMap<ThreadId, BotManagedThreadLink>,
): number {
  const leftTs = threadSortTimestamp(
    threadsById.get(leftId) ?? null,
    linksById.get(leftId) ?? null,
  );
  const rightTs = threadSortTimestamp(
    threadsById.get(rightId) ?? null,
    linksById.get(rightId) ?? null,
  );
  if (leftTs !== rightTs) return rightTs.localeCompare(leftTs);
  return leftId.localeCompare(rightId);
}

/**
 * Builds a deterministic, cycle-safe nested thread hierarchy for a single bot from its
 * `mainThreadId`, `bot_thread_links`, and the loaded thread list.
 */
export function groupBotNestedThreads<T extends BotNestedThreadCandidate>(
  bot: Pick<BotSummary, "id" | "mainThreadId">,
  managedLinks: ReadonlyArray<BotManagedThreadLink>,
  threads: ReadonlyArray<T>,
): BotNestedThreadGroup<T> {
  const threadsById = new Map<ThreadId, T>();
  for (const thread of threads) {
    threadsById.set(thread.id, thread);
  }

  const linksById = new Map<ThreadId, BotManagedThreadLink>();
  for (const link of managedLinks) {
    if (link.botId !== bot.id) continue;
    linksById.set(link.threadId, link);
  }

  const allBotThreadIds = new Set<ThreadId>();
  if (bot.mainThreadId !== null) {
    allBotThreadIds.add(bot.mainThreadId);
  }
  for (const threadId of linksById.keys()) {
    allBotThreadIds.add(threadId);
  }

  // Include any thread whose parent chain reaches a thread already owned by this bot.
  const resolvesToBot = (startId: ThreadId): boolean => {
    const visited = new Set<ThreadId>();
    let current: ThreadId | null = startId;
    while (current !== null) {
      if (allBotThreadIds.has(current)) return true;
      if (visited.has(current)) return false;
      visited.add(current);
      const candidate = threadsById.get(current);
      current = candidate?.parentThreadId ?? null;
    }
    return false;
  };

  for (const thread of threads) {
    if (allBotThreadIds.has(thread.id)) continue;
    if (thread.parentThreadId !== undefined && thread.parentThreadId !== null) {
      if (resolvesToBot(thread.parentThreadId)) {
        allBotThreadIds.add(thread.id);
      }
    }
  }

  const nestedIds = new Set<ThreadId>();
  for (const id of allBotThreadIds) {
    if (id !== bot.mainThreadId) {
      nestedIds.add(id);
    }
  }

  const rawParentOf = (id: ThreadId): ThreadId | null => {
    const linkParent = linksById.get(id)?.parentThreadId ?? null;
    const threadParent = threadsById.get(id)?.parentThreadId ?? null;
    const candidate = linkParent ?? threadParent;
    if (candidate === null || candidate === id) return null;
    if (candidate === bot.mainThreadId || nestedIds.has(candidate)) {
      return candidate;
    }
    return null;
  };

  const parentOf = new Map<ThreadId, ThreadId | null>();
  const childrenOf = new Map<ThreadId, Array<ThreadId>>();
  const topLevelIds: Array<ThreadId> = [];

  for (const id of nestedIds) {
    const parent = rawParentOf(id);
    if (parent === null || parent === bot.mainThreadId) {
      parentOf.set(id, parent);
      topLevelIds.push(id);
    } else {
      parentOf.set(id, parent);
      const list = childrenOf.get(parent);
      if (list === undefined) {
        childrenOf.set(parent, [id]);
      } else {
        list.push(id);
      }
    }
  }

  const sortIds = (ids: Array<ThreadId>) =>
    ids.sort((left, right) => compareNestedNode(left, right, threadsById, linksById));

  sortIds(topLevelIds);
  for (const list of childrenOf.values()) {
    sortIds(list);
  }

  const placed = new Set<ThreadId>();
  const flatNestedThreads: Array<BotNestedThreadEntry<T>> = [];

  const buildEntry = (
    threadId: ThreadId,
    depth: number,
    activeAncestors: Set<ThreadId>,
  ): BotNestedThreadEntry<T> => {
    placed.add(threadId);
    activeAncestors.add(threadId);

    const thread = threadsById.get(threadId) ?? null;
    const link = linksById.get(threadId) ?? null;
    const origin: BotNestedThreadOrigin = link?.kind ?? "descendant";
    const childIds = childrenOf.get(threadId) ?? [];
    const children: Array<BotNestedThreadEntry<T>> = [];

    const entryPlaceholderIndex = flatNestedThreads.length;
    // Reserve pre-order slot before recursing into children.
    const provisional: BotNestedThreadEntry<T> = {
      threadId,
      thread,
      link,
      origin,
      depth,
      parentThreadId: parentOf.get(threadId) ?? null,
      children,
    };
    flatNestedThreads.push(provisional);

    for (const childId of childIds) {
      if (placed.has(childId) || activeAncestors.has(childId)) continue;
      children.push(buildEntry(childId, depth + 1, activeAncestors));
    }

    activeAncestors.delete(threadId);
    const finalized: BotNestedThreadEntry<T> = {
      threadId,
      thread,
      link,
      origin,
      depth,
      parentThreadId: parentOf.get(threadId) ?? null,
      children,
    };
    flatNestedThreads[entryPlaceholderIndex] = finalized;
    return finalized;
  };

  const nestedThreads: Array<BotNestedThreadEntry<T>> = [];
  for (const id of topLevelIds) {
    if (placed.has(id)) continue;
    nestedThreads.push(buildEntry(id, 1, new Set()));
  }

  // Any remaining nodes belong to a detached cycle (e.g. A <-> B with neither pointing to mainThread).
  const cyclicOrphans = sortIds([...nestedIds].filter((id) => !placed.has(id)));
  for (const id of cyclicOrphans) {
    if (placed.has(id)) continue;
    nestedThreads.push(buildEntry(id, 1, new Set()));
  }

  const mainThread = bot.mainThreadId === null ? null : (threadsById.get(bot.mainThreadId) ?? null);
  const totalThreadCount = (bot.mainThreadId === null ? 0 : 1) + flatNestedThreads.length;

  return {
    botId: bot.id,
    mainThreadId: bot.mainThreadId,
    mainThread,
    nestedThreads,
    flatNestedThreads,
    totalThreadCount,
    allBotThreadIds,
  };
}

export interface CreateBotEnvironmentAtomsOptions {
  readonly serverConfigValueAtom?: (
    environmentId: EnvironmentId | null,
  ) => Atom.Atom<Pick<ServerConfig, "bots"> | null>;
}

const DEFAULT_BOT_LIST_INPUT: BotListInput = {};
const ALL_BOTS_LIVE_INPUT: BotListInput = { includeArchived: true };

export function createBotEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options?: CreateBotEnvironmentAtomsOptions,
) {
  const botsRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:bots:${environmentId}`)),
  );
  const inboxRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:inbox:${environmentId}`)),
  );
  const threadsRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:threads:${environmentId}`)),
  );
  const memoryRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:memory:${environmentId}`)),
  );
  const playbooksRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:playbooks:${environmentId}`)),
  );
  const routinesRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:routines:${environmentId}`)),
  );
  const handoffsRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:handoffs:${environmentId}`)),
  );
  const connectedAppsRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:connected-apps:${environmentId}`)),
  );
  const settingsRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:settings:${environmentId}`)),
  );
  const todayRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:today:${environmentId}`)),
  );
  const proposalsRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:proposals:${environmentId}`)),
  );
  const channelsRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:channels:${environmentId}`)),
  );
  const roomsRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:rooms:${environmentId}`)),
  );
  const workRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:bots:rev:work:${environmentId}`)),
  );

  const revisionAtoms = {
    bots: botsRevisionAtom,
    inbox: inboxRevisionAtom,
    threads: threadsRevisionAtom,
    memory: memoryRevisionAtom,
    playbooks: playbooksRevisionAtom,
    routines: routinesRevisionAtom,
    handoffs: handoffsRevisionAtom,
    proposals: proposalsRevisionAtom,
    channels: channelsRevisionAtom,
    rooms: roomsRevisionAtom,
    work: workRevisionAtom,
  };

  const bump = (
    registry: AtomRegistry.AtomRegistry,
    atom: Atom.Writable<number, number>,
  ): Effect.Effect<void> =>
    Effect.sync(() => {
      registry.set(atom, registry.get(atom) + 1);
    });

  const bumpAll = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    atoms: ReadonlyArray<(id: EnvironmentId) => Atom.Writable<number, number>>,
  ): Effect.Effect<void> =>
    Effect.sync(() => {
      for (const factory of atoms) {
        const atom = factory(environmentId);
        registry.set(atom, registry.get(atom) + 1);
      }
    });

  const subscribePermissions = createCommandPermissions(runtime, WS_METHODS.botsSubscribe);

  const live = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:bots:live",
    tag: WS_METHODS.botsSubscribe,
  });

  const disabledAtom = Atom.make(false).pipe(Atom.withLabel("environment-data:bots:enabled:false"));
  const botsEnabledAtom = Atom.family((environmentId: EnvironmentId | null) => {
    const configAtomFactory = options?.serverConfigValueAtom;
    if (environmentId === null || configAtomFactory === undefined) {
      return disabledAtom;
    }
    return Atom.make((get) => isBotsCapabilityEnabled(get(configAtomFactory(environmentId)))).pipe(
      Atom.withLabel(`environment-data:bots:enabled:${environmentId}`),
    );
  });

  const emptySummariesAtom = Atom.make<ReadonlyArray<BotSummary>>([]).pipe(
    Atom.withLabel("environment-data:bots:summaries:empty"),
  );
  // One stream per environment carries archived bots too; narrower views filter it locally.
  const allSummariesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<BotSummary>>((get) => {
      const result = get(live({ environmentId, input: ALL_BOTS_LIVE_INPUT }));
      return AsyncResult.isSuccess(result) ? result.value.bots : [];
    }).pipe(Atom.withLabel(`environment-data:bots:summaries:all:${environmentId}`)),
  );
  // An empty list means "no bots" only once the stream has answered.
  const summariesPendingAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.isInitial(get(live({ environmentId, input: ALL_BOTS_LIVE_INPUT }))),
    ).pipe(Atom.withLabel(`environment-data:bots:summaries-pending:${environmentId}`)),
  );
  const summariesAtom = Atom.family((key: string) => {
    const { environmentId, input } = JSON.parse(key) as {
      readonly environmentId: EnvironmentId;
      readonly input: BotListInput;
    };
    const all = allSummariesAtom(environmentId);
    if (input.includeArchived === true) return all;
    return Atom.make<ReadonlyArray<BotSummary>>((get) => {
      const bots = get(all);
      const active = bots.filter((bot) => bot.archivedAt === null);
      return active.length === bots.length ? bots : active;
    }).pipe(Atom.withLabel(`environment-data:bots:summaries:${key}`));
  });

  // Changes whenever the live stream reports new activity for a bot, so per-bot queries refetch
  // work the bot did server-side without polling or another stream.
  const botLiveSignatureAtom = Atom.family((key: string) => {
    const { environmentId, botId } = JSON.parse(key) as {
      readonly environmentId: EnvironmentId;
      readonly botId: BotId;
    };
    return Atom.make((get) => {
      const bot = get(allSummariesAtom(environmentId)).find((entry) => entry.id === botId);
      return bot === undefined
        ? null
        : [
            bot.updatedAt,
            bot.archivedAt,
            bot.activity,
            bot.activeThreadsCount,
            bot.unreadCount,
            bot.pendingApprovalsCount,
            bot.pendingQuestionsCount,
          ].join("|");
    }).pipe(Atom.withLabel(`environment-data:bots:live-signature:${key}`));
  });
  const perBotRefreshTrigger = Atom.family((key: string) => {
    const { environmentId, botId, revision } = JSON.parse(key) as {
      readonly environmentId: EnvironmentId;
      readonly botId: BotId;
      readonly revision: keyof typeof revisionAtoms;
    };
    const revisionAtom = revisionAtoms[revision](environmentId);
    const signature = botLiveSignatureAtom(JSON.stringify({ environmentId, botId }));
    return Atom.make((get) => {
      const base = `${get(revisionAtom)}#${get(signature) ?? ""}`;
      if (revision !== "handoffs") return base;
      const bot = get(allSummariesAtom(environmentId)).find((entry) => entry.id === botId);
      return `${base}#${bot?.handoffRevision ?? ""}`;
    }).pipe(Atom.withLabel(`environment-data:bots:refresh:${key}`));
  });
  const perBotTrigger =
    (revision: keyof typeof revisionAtoms) =>
    (target: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly botId: BotId };
    }) =>
      perBotRefreshTrigger(
        JSON.stringify({
          environmentId: target.environmentId,
          botId: target.input.botId,
          revision,
        }),
      );

  const emptyOverviewAtom = Atom.make<BotEnvironmentOverview>(EMPTY_BOT_ENVIRONMENT_OVERVIEW).pipe(
    Atom.withLabel("environment-data:bots:overview:empty"),
  );
  const overviewAtom = Atom.family((key: string) => {
    const { environmentId, input } = JSON.parse(key) as {
      readonly environmentId: EnvironmentId;
      readonly input: BotListInput;
    };
    const summaries = summariesAtom(JSON.stringify({ environmentId, input }));
    return Atom.make<BotEnvironmentOverview>((get) => summarizeBotEnvironment(get(summaries))).pipe(
      Atom.withLabel(`environment-data:bots:overview:${key}`),
    );
  });

  const emptyMainThreadIdsAtom = Atom.make<ReadonlySet<ThreadId>>(EMPTY_MAIN_THREAD_IDS).pipe(
    Atom.withLabel("environment-data:bots:main-thread-ids:empty"),
  );
  const botMainThreadIdsAtom = Atom.family((environmentId: EnvironmentId | null) => {
    if (environmentId === null) return emptyMainThreadIdsAtom;
    const overview = overviewAtom(JSON.stringify({ environmentId, input: ALL_BOTS_LIVE_INPUT }));
    return Atom.make<ReadonlySet<ThreadId>>((get) => get(overview).mainThreadIds).pipe(
      Atom.withLabel(`environment-data:bots:main-thread-ids:${environmentId}`),
    );
  });

  const list = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:list",
    tag: WS_METHODS.botsList,
    refreshTrigger: ({ environmentId }) => botsRevisionAtom(environmentId),
  });

  const get = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:get",
    tag: WS_METHODS.botsGet,
    refreshTrigger: perBotTrigger("bots"),
  });

  const inboxList = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:inbox:list",
    tag: WS_METHODS.botsInboxList,
    refreshTrigger: perBotTrigger("inbox"),
  });

  const threadsList = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:threads:list",
    tag: WS_METHODS.botsThreadsList,
    refreshTrigger: perBotTrigger("threads"),
  });

  const memoryList = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:memory:list",
    tag: WS_METHODS.botsMemoryList,
    refreshTrigger: perBotTrigger("memory"),
  });

  const memoryRead = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:memory:read",
    tag: WS_METHODS.botsMemoryRead,
    refreshTrigger: perBotTrigger("memory"),
  });

  const playbooksList = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:playbooks:list",
    tag: WS_METHODS.botsPlaybooksList,
    refreshTrigger: perBotTrigger("playbooks"),
  });

  const routinesList = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:routines:list",
    tag: WS_METHODS.botsRoutinesList,
    refreshTrigger: perBotTrigger("routines"),
  });

  const handoffsList = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:handoffs:list",
    tag: WS_METHODS.botsHandoffsList,
    refreshTrigger: perBotTrigger("handoffs"),
  });

  const connectedAppsCatalog = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:connected-apps:catalog",
    tag: WS_METHODS.botsConnectedAppsCatalog,
    refreshTrigger: ({ environmentId }) => connectedAppsRevisionAtom(environmentId),
  });

  const connectedAppsSetupRecipe = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:connected-apps:setup-recipe",
    tag: WS_METHODS.botsConnectedAppsSetupRecipe,
    refreshTrigger: ({ environmentId }) => connectedAppsRevisionAtom(environmentId),
  });

  const settingsGet = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:settings:get",
    tag: WS_METHODS.botsSettingsGet,
    refreshTrigger: ({ environmentId }) => settingsRevisionAtom(environmentId),
  });

  const todayRefreshTrigger = Atom.family((environmentId: EnvironmentId) => {
    const rev = todayRevisionAtom(environmentId);
    const all = allSummariesAtom(environmentId);
    return Atom.make((get) => {
      const summaries = get(all);
      const sig = summaries.map((bot) => `${bot.id}:${bot.updatedAt}:${bot.unreadCount}`).join(",");
      return `${get(rev)}#${sig}`;
    }).pipe(Atom.withLabel(`environment-data:bots:today:refresh:${environmentId}`));
  });

  const todayGet = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:today:get",
    tag: WS_METHODS.botsTodayGet,
    refreshTrigger: ({ environmentId }) => todayRefreshTrigger(environmentId),
  });

  const proposalsList = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:proposals:list",
    tag: WS_METHODS.botsProposalsList,
    refreshTrigger: perBotTrigger("proposals"),
  });

  const channelsList = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:channels:list",
    tag: WS_METHODS.botsChannelsList,
    refreshTrigger: perBotTrigger("channels"),
  });

  const roomsList = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:rooms:list",
    tag: WS_METHODS.botsRoomsList,
    refreshTrigger: ({ environmentId }) => roomsRevisionAtom(environmentId),
  });

  const workList = createGuardedEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:work:list",
    tag: WS_METHODS.botsWorkList,
    refreshTrigger: ({ environmentId }) => workRevisionAtom(environmentId),
  });

  const create = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:create",
    tag: WS_METHODS.botsCreate,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [botsRevisionAtom, threadsRevisionAtom]),
  });

  const update = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:update",
    tag: WS_METHODS.botsUpdate,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [botsRevisionAtom, memoryRevisionAtom]),
  });

  const archive = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:archive",
    tag: WS_METHODS.botsUpdate,
    execute: (input: { readonly botId: BotId }) =>
      requestGuarded(WS_METHODS.botsUpdate, { botId: input.botId, archived: true }),
    onSuccess: ({ environmentId }, registry) => bump(registry, botsRevisionAtom(environmentId)),
  });

  const restore = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:restore",
    tag: WS_METHODS.botsUpdate,
    execute: (input: { readonly botId: BotId }) =>
      requestGuarded(WS_METHODS.botsUpdate, { botId: input.botId, archived: false }),
    onSuccess: ({ environmentId }, registry) => bump(registry, botsRevisionAtom(environmentId)),
  });

  const deleteBot = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:delete",
    tag: WS_METHODS.botsDelete,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [
        botsRevisionAtom,
        inboxRevisionAtom,
        threadsRevisionAtom,
        routinesRevisionAtom,
        handoffsRevisionAtom,
      ]),
  });

  const ensureMainThread = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:ensure-main-thread",
    tag: WS_METHODS.botsEnsureMainThread,
    concurrency: {
      mode: "singleFlight",
      key: ({ environmentId, input }) => JSON.stringify([environmentId, input.botId]),
    },
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [botsRevisionAtom, threadsRevisionAtom]),
  });

  const inboxRespond = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:inbox:respond",
    tag: WS_METHODS.botsInboxRespond,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [botsRevisionAtom, inboxRevisionAtom]),
  });

  const inboxDismiss = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:inbox:dismiss",
    tag: WS_METHODS.botsInboxDismiss,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [botsRevisionAtom, inboxRevisionAtom]),
  });

  const threadsLaunch = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:threads:launch",
    tag: WS_METHODS.botsThreadsLaunch,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [botsRevisionAtom, threadsRevisionAtom]),
  });

  const memoryWrite = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:memory:write",
    tag: WS_METHODS.botsMemoryWrite,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [botsRevisionAtom, memoryRevisionAtom]),
  });

  const memoryDelete = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:memory:delete",
    tag: WS_METHODS.botsMemoryDelete,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [botsRevisionAtom, memoryRevisionAtom]),
  });

  const playbooksSave = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:playbooks:save",
    tag: WS_METHODS.botsPlaybooksSave,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [playbooksRevisionAtom, memoryRevisionAtom]),
  });

  const playbooksDelete = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:playbooks:delete",
    tag: WS_METHODS.botsPlaybooksDelete,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [playbooksRevisionAtom, memoryRevisionAtom]),
  });

  const routinesUpsert = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:routines:upsert",
    tag: WS_METHODS.botsRoutinesUpsert,
    onSuccess: ({ environmentId }, registry) => bump(registry, routinesRevisionAtom(environmentId)),
  });

  const routinesDelete = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:routines:delete",
    tag: WS_METHODS.botsRoutinesDelete,
    onSuccess: ({ environmentId }, registry) => bump(registry, routinesRevisionAtom(environmentId)),
  });

  const routinesRunTest = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:routines:run-test",
    tag: WS_METHODS.botsRoutinesRunTest,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [routinesRevisionAtom, threadsRevisionAtom]),
  });

  const refreshLegacyHandoffs = (
    environmentId: EnvironmentId,
    registry: AtomRegistry.AtomRegistry,
  ) => {
    const summaries = registry.get(allSummariesAtom(environmentId));
    return summaries.some((bot) => bot.handoffRevision !== undefined)
      ? Effect.void
      : bump(registry, handoffsRevisionAtom(environmentId));
  };

  const handoffsCreate = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:handoffs:create",
    tag: WS_METHODS.botsHandoffsCreate,
    onSuccess: ({ environmentId }, registry) =>
      bump(registry, threadsRevisionAtom(environmentId)).pipe(
        Effect.andThen(refreshLegacyHandoffs(environmentId, registry)),
      ),
  });

  const handoffsCancel = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:handoffs:cancel",
    tag: WS_METHODS.botsHandoffsCancel,
    onSuccess: ({ environmentId }, registry) => refreshLegacyHandoffs(environmentId, registry),
  });

  const connectedAppsConfigure = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:connected-apps:configure",
    tag: WS_METHODS.botsConnectedAppsConfigure,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [connectedAppsRevisionAtom, botsRevisionAtom]),
  });

  const settingsUpdate = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:settings:update",
    tag: WS_METHODS.botsSettingsUpdate,
    onSuccess: ({ environmentId }, registry) => bump(registry, settingsRevisionAtom(environmentId)),
  });

  const todaySetOverride = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:today:set-override",
    tag: WS_METHODS.botsTodaySetOverride,
    onSuccess: ({ environmentId }, registry) => bump(registry, todayRevisionAtom(environmentId)),
  });

  const proposalsCreate = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:proposals:create",
    tag: WS_METHODS.botsProposalsCreate,
    onSuccess: ({ environmentId }, registry) =>
      bump(registry, proposalsRevisionAtom(environmentId)),
  });

  const proposalsResolve = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:proposals:resolve",
    tag: WS_METHODS.botsProposalsResolve,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [
        proposalsRevisionAtom,
        memoryRevisionAtom,
        playbooksRevisionAtom,
        botsRevisionAtom,
      ]),
  });

  const channelsUpsert = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:channels:upsert",
    tag: WS_METHODS.botsChannelsUpsert,
    onSuccess: ({ environmentId }, registry) => bump(registry, channelsRevisionAtom(environmentId)),
  });

  const channelsApprovePairing = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:channels:approve-pairing",
    tag: WS_METHODS.botsChannelsApprovePairing,
    // Refresh even on failure so a lockout-triggered revocation reaches mounted views immediately.
    onSettled: ({ environmentId }, registry) => bump(registry, channelsRevisionAtom(environmentId)),
  });

  const channelsRevoke = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:channels:revoke",
    tag: WS_METHODS.botsChannelsRevoke,
    onSuccess: ({ environmentId }, registry) => bump(registry, channelsRevisionAtom(environmentId)),
  });

  const roomsCreate = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:rooms:create",
    tag: WS_METHODS.botsRoomsCreate,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [roomsRevisionAtom, threadsRevisionAtom]),
  });

  const roomsUpdate = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:rooms:update",
    tag: WS_METHODS.botsRoomsUpdate,
    onSuccess: ({ environmentId }, registry) => bump(registry, roomsRevisionAtom(environmentId)),
  });

  const roomsArchive = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:rooms:archive",
    tag: WS_METHODS.botsRoomsArchive,
    onSuccess: ({ environmentId }, registry) => bump(registry, roomsRevisionAtom(environmentId)),
  });

  const roomsSend = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:rooms:send",
    tag: WS_METHODS.botsRoomsSend,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [roomsRevisionAtom, handoffsRevisionAtom]),
  });

  const workSpawn = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:work:spawn",
    tag: WS_METHODS.botsWorkSpawn,
    onSuccess: ({ environmentId }, registry) =>
      bumpAll(registry, environmentId, [workRevisionAtom, threadsRevisionAtom]),
  });

  const workCancel = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:bots:work:cancel",
    tag: WS_METHODS.botsWorkCancel,
    onSuccess: ({ environmentId }, registry) => bump(registry, workRevisionAtom(environmentId)),
  });

  return {
    live,
    subscribePermissionAtom: subscribePermissions.permissionAtom,
    subscribeRequiredScopes: subscribePermissions.requiredScopes,
    botsEnabledAtom,
    summariesPendingAtom: (environmentId: EnvironmentId | null) =>
      environmentId === null ? disabledAtom : summariesPendingAtom(environmentId),
    summariesAtom: (
      environmentId: EnvironmentId | null,
      input: BotListInput = DEFAULT_BOT_LIST_INPUT,
    ) =>
      environmentId === null
        ? emptySummariesAtom
        : summariesAtom(JSON.stringify({ environmentId, input })),
    overviewAtom: (
      environmentId: EnvironmentId | null,
      input: BotListInput = DEFAULT_BOT_LIST_INPUT,
    ) =>
      environmentId === null
        ? emptyOverviewAtom
        : overviewAtom(JSON.stringify({ environmentId, input })),
    botMainThreadIdsAtom,
    list,
    get,
    inboxList,
    threadsList,
    memoryList,
    memoryRead,
    playbooksList,
    routinesList,
    handoffsList,
    connectedAppsCatalog,
    connectedAppsSetupRecipe,
    settingsGet,
    todayGet,
    proposalsList,
    channelsList,
    roomsList,
    workList,
    create,
    update,
    archive,
    restore,
    delete: deleteBot,
    ensureMainThread,
    inboxRespond,
    inboxDismiss,
    threadsLaunch,
    memoryWrite,
    memoryDelete,
    playbooksSave,
    playbooksDelete,
    routinesUpsert,
    routinesDelete,
    routinesRunTest,
    handoffsCreate,
    handoffsCancel,
    connectedAppsConfigure,
    settingsUpdate,
    todaySetOverride,
    proposalsCreate,
    proposalsResolve,
    channelsUpsert,
    channelsApprovePairing,
    channelsRevoke,
    roomsCreate,
    roomsUpdate,
    roomsArchive,
    roomsSend,
    workSpawn,
    workCancel,
    refresh: (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) =>
      bumpAll(registry, environmentId, [
        botsRevisionAtom,
        inboxRevisionAtom,
        threadsRevisionAtom,
        memoryRevisionAtom,
        playbooksRevisionAtom,
        routinesRevisionAtom,
        handoffsRevisionAtom,
        connectedAppsRevisionAtom,
        settingsRevisionAtom,
        todayRevisionAtom,
        proposalsRevisionAtom,
        channelsRevisionAtom,
        roomsRevisionAtom,
        workRevisionAtom,
      ]),
  };
}

export type BotEnvironmentAtoms<R = never, E = never> = ReturnType<
  typeof createBotEnvironmentAtoms<R, E>
>;

const TELEGRAM_PAIRING_CODE_PATTERN = /^[0-9A-F]{8}$/;

export function normalizeTelegramPairingCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidTelegramPairingCode(raw: string): boolean {
  return TELEGRAM_PAIRING_CODE_PATTERN.test(normalizeTelegramPairingCode(raw));
}

export function parseSmartRouteParticipants(raw: string): ReadonlyArray<string> {
  return Array.from(
    new Set(
      raw
        .split(",")
        .map((entry) => entry.trim().replace(/^@+/, "").toLowerCase())
        .filter((entry) => /^[a-z0-9][a-z0-9-_]{0,31}$/.test(entry)),
    ),
  );
}

export function parseQuietHourRange(
  startRaw: string,
  endRaw: string,
): { readonly startHour: number; readonly endHour: number } | null {
  const startText = startRaw.trim();
  const endText = endRaw.trim();
  if (!/^\d{1,2}$/.test(startText) || !/^\d{1,2}$/.test(endText)) return null;
  const startHour = Number.parseInt(startText, 10);
  const endHour = Number.parseInt(endText, 10);
  if (
    !Number.isInteger(startHour) ||
    startHour < 0 ||
    startHour > 23 ||
    !Number.isInteger(endHour) ||
    endHour < 0 ||
    endHour > 23
  ) {
    return null;
  }
  return { startHour, endHour };
}

export type BotExecutionControlMode = "inherit" | "on" | "off";

export function executionControlModeFromValue(
  value: boolean | null | undefined,
): BotExecutionControlMode {
  if (value === true) return "on";
  if (value === false) return "off";
  return "inherit";
}

export function executionControlValueFromMode(mode: BotExecutionControlMode): boolean | null {
  if (mode === "on") return true;
  if (mode === "off") return false;
  return null;
}

export function cycleExecutionControlMode(mode: BotExecutionControlMode): BotExecutionControlMode {
  if (mode === "inherit") return "on";
  if (mode === "on") return "off";
  return "inherit";
}

/** Excludes archived bots and bots restricted to a different project so issue dispatch never silently reroutes. */
export function filterBotsForIssue(
  bots: ReadonlyArray<BotSummary>,
  projectId: ProjectId | undefined,
): ReadonlyArray<BotSummary> {
  return bots.filter(
    (bot) =>
      bot.archivedAt === null &&
      (bot.assignedProjectIds.length === 0 ||
        (projectId !== undefined && bot.assignedProjectIds.includes(projectId))),
  );
}

export function buildIssueBotLaunchInput(args: {
  readonly bot: BotSummary;
  readonly issue: Parameters<typeof formatIssueForBotPrompt>[0];
  readonly projectId?: ProjectId | undefined;
}) {
  const projectAllowed =
    args.projectId !== undefined &&
    (args.bot.assignedProjectIds.length === 0 ||
      args.bot.assignedProjectIds.includes(args.projectId));
  return {
    botId: args.bot.id,
    ...(projectAllowed ? { projectId: args.projectId } : {}),
    title: `${args.issue.displayKey}: ${args.issue.title}`.slice(0, 120),
    prompt: formatIssueForBotPrompt(args.issue),
    ...(args.bot.mainThreadId !== null ? { parentThreadId: args.bot.mainThreadId } : {}),
  };
}

const MAX_ISSUE_BOT_PROMPT_BODY_CHARS = 8_000;

export function formatIssueForBotPrompt(issue: {
  readonly displayKey: string;
  readonly title: string;
  readonly url: string;
  readonly state?: string | null | undefined;
  readonly labels?: ReadonlyArray<{ readonly name: string }> | undefined;
  readonly body?: string | null | undefined;
}): string {
  const header = [`Issue ${issue.displayKey}: ${issue.title}`, `URL: ${issue.url}`];
  if (issue.state) {
    header.push(`State: ${issue.state}`);
  }
  if (issue.labels && issue.labels.length > 0) {
    header.push(`Labels: ${issue.labels.map((label) => label.name).join(", ")}`);
  }
  const rawBody = (issue.body ?? "").trim();
  const body =
    rawBody.length > MAX_ISSUE_BOT_PROMPT_BODY_CHARS
      ? `${rawBody.slice(0, MAX_ISSUE_BOT_PROMPT_BODY_CHARS)}\n\n[Description truncated]`
      : rawBody;
  const promptInstruction = "Review this issue and propose or implement the smallest correct fix.";
  return body.length > 0
    ? `${header.join("\n")}\n\n${body}\n\n${promptInstruction}`
    : `${header.join("\n")}\n\n${promptInstruction}`;
}

export function filterBotSummaries(
  bots: ReadonlyArray<BotSummary>,
  options: { readonly archived: boolean; readonly query: string },
): ReadonlyArray<BotSummary> {
  const q = options.query.trim().toLowerCase().replace(/^@+/, "");
  return bots.filter((bot) => {
    const isArchived = bot.archivedAt !== null;
    if (options.archived !== isArchived) return false;
    if (q.length === 0) return true;
    return (
      bot.name.toLowerCase().includes(q) ||
      bot.handle.toLowerCase().includes(q) ||
      (bot.title?.toLowerCase().includes(q) ?? false) ||
      (bot.description?.toLowerCase().includes(q) ?? false)
    );
  });
}

const BOT_ROUTINE_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidBotRoutineTime(value: string): boolean {
  return BOT_ROUTINE_TIME_PATTERN.test(value.trim());
}

export type BotDisplayStatus = BotActivityStatus | "archived";

export function resolveBotDisplayStatus(
  bot: Pick<BotSummary, "activity" | "archivedAt">,
): BotDisplayStatus {
  return bot.archivedAt !== null ? "archived" : bot.activity;
}

export function findHatchBot(bots: ReadonlyArray<BotSummary>): BotSummary | null {
  return (
    bots.find(
      (bot) =>
        bot.archivedAt === null &&
        (bot.template === "hatch" || bot.handle.toLowerCase() === "hatch"),
    ) ?? null
  );
}

export function suggestBotHandle(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  if (slug.length === 0) return "";
  return /^[a-z0-9]/.test(slug) ? slug : `b-${slug}`.slice(0, 32);
}

export function isValidBotHandle(handle: string): boolean {
  return BOT_HANDLE_PATTERN.test(handle.trim().toLowerCase());
}

export function isProtectedBotMemoryFile(relativePath: string): boolean {
  const normalized = relativePath.trim().toUpperCase();
  return normalized === "IDENTITY.MD" || normalized === "MEMORY.MD";
}

export function normalizeTopicFilePath(rawName: string): string {
  const trimmed = rawName
    .trim()
    .toLowerCase()
    .replace(/^topics\//, "")
    .replace(/\.md$/i, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return trimmed.length > 0 ? `topics/${trimmed}.md` : "";
}

export function normalizePlaybookSlug(rawSlug: string): string {
  return rawSlug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function botAvatarInitials(bot: Pick<BotSummary, "name" | "handle" | "avatar">): string {
  if (bot.avatar.kind === "monogram" && bot.avatar.value.trim().length > 0) {
    return bot.avatar.value.trim().slice(0, 2).toUpperCase();
  }
  const words = bot.name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase();
  }
  const source = bot.name.trim() || bot.handle.trim();
  return source.slice(0, 2).toUpperCase() || "B";
}

const AVATAR_COLOR_SWATCHES = [
  "#3B82F6",
  "#10B981",
  "#F59E0B",
  "#EF4444",
  "#06B6D4",
  "#EC4899",
  "#14B8A6",
] as const;

export function botAvatarTintHex(bot: Pick<BotSummary, "id" | "handle" | "avatar">): string {
  const explicit = bot.avatar.color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(explicit)) return explicit;
  let hash = 0;
  const seed = `${bot.handle}:${bot.id}`;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_COLOR_SWATCHES[Math.abs(hash) % AVATAR_COLOR_SWATCHES.length]!;
}

export function isBotConflictError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("code" in error && (error as { readonly code?: unknown }).code === "conflict") return true;
  if (error instanceof Error && error.message.toLowerCase().includes("conflict")) {
    return true;
  }
  return false;
}

export function filterSidebarThreadsExcludingBots<
  T extends {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly parentThreadId?: ThreadId | null;
  },
>(
  threads: ReadonlyArray<T>,
  botThreadIdsByEnvironment: ReadonlyMap<EnvironmentId, ReadonlySet<ThreadId>>,
): ReadonlyArray<T> {
  if (threads.length === 0 || botThreadIdsByEnvironment.size === 0) return threads;
  const byEnvironment = new Map<EnvironmentId, T[]>();
  for (const thread of threads) {
    const botThreadIds = botThreadIdsByEnvironment.get(thread.environmentId);
    if (!botThreadIds || botThreadIds.size === 0) continue;
    const bucket = byEnvironment.get(thread.environmentId);
    if (bucket) {
      bucket.push(thread);
    } else {
      byEnvironment.set(thread.environmentId, [thread]);
    }
  }
  if (byEnvironment.size === 0) return threads;

  const excludedByEnvironment = new Map<EnvironmentId, ReadonlySet<ThreadId>>();
  let excludedCount = 0;
  for (const [environmentId, envThreads] of byEnvironment) {
    const botThreadIds = botThreadIdsByEnvironment.get(environmentId);
    if (!botThreadIds || botThreadIds.size === 0) continue;
    const kept = filterOutBotOwnedSidebarThreads(envThreads, botThreadIds);
    if (kept.length === envThreads.length) continue;
    const keptIds = new Set(kept.map((thread) => thread.id));
    const excluded = new Set<ThreadId>();
    for (const thread of envThreads) {
      if (!keptIds.has(thread.id)) {
        excluded.add(thread.id);
        excludedCount += 1;
      }
    }
    if (excluded.size > 0) {
      excludedByEnvironment.set(environmentId, excluded);
    }
  }
  if (excludedCount === 0) return threads;

  return threads.filter(
    (thread) => !excludedByEnvironment.get(thread.environmentId)?.has(thread.id),
  );
}

export interface UnifiedFeedEnvironmentInput {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly connectionState: string;
}

export interface UnifiedServerSummary {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly connectionState: string;
  readonly pendingCount: number;
  readonly botCount: number;
  readonly approvalCount: number;
}

export interface UnifiedBotStripItem {
  readonly environmentId: EnvironmentId;
  readonly environmentName: string;
  readonly bot: BotSummary;
  readonly displayStatus: BotDisplayStatus;
  readonly attentionRank: number;
}

export interface UnifiedNeedsYouItem {
  readonly environmentId: EnvironmentId;
  readonly environmentName: string;
  readonly item: BotTodayItem;
}

function botAttentionRank(bot: BotSummary): number {
  if (bot.activity === "needs_approval") return 0;
  if (bot.activity === "needs_input") return 1;
  if (bot.activity === "error") return 2;
  if (bot.pendingApprovalsCount > 0 || bot.pendingQuestionsCount > 0) return 3;
  if (bot.unreadCount > 0) return 4;
  if (bot.activity === "working") return 5;
  return 6;
}

export function buildUnifiedMobileFeed<
  T extends {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly parentThreadId?: ThreadId | null;
  },
>(input: {
  readonly environments: ReadonlyArray<UnifiedFeedEnvironmentInput>;
  readonly botsByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<BotSummary>>;
  readonly digestsByEnvironment: ReadonlyMap<EnvironmentId, BotTodayDigestResult>;
  readonly threads: ReadonlyArray<T>;
  readonly selectedEnvironmentId: EnvironmentId | null;
}): {
  readonly servers: ReadonlyArray<UnifiedServerSummary>;
  readonly botsStrip: ReadonlyArray<UnifiedBotStripItem>;
  readonly needsYou: ReadonlyArray<UnifiedNeedsYouItem>;
  readonly activeThreads: ReadonlyArray<T>;
} {
  const envNameById = new Map<EnvironmentId, string>();
  const servers: UnifiedServerSummary[] = [];
  const botThreadIdsByEnvironment = new Map<EnvironmentId, ReadonlySet<ThreadId>>();

  for (const env of input.environments) {
    envNameById.set(env.environmentId, env.name);
    const activeBots = (input.botsByEnvironment.get(env.environmentId) ?? []).filter(
      (bot) => bot.archivedAt === null,
    );
    const mainIds = new Set<ThreadId>();
    let approvalCount = 0;
    for (const bot of activeBots) {
      if (bot.mainThreadId !== null) mainIds.add(bot.mainThreadId);
      approvalCount += bot.pendingApprovalsCount + bot.pendingQuestionsCount;
    }
    if (mainIds.size > 0) {
      botThreadIdsByEnvironment.set(env.environmentId, mainIds);
    }
    const digest = input.digestsByEnvironment.get(env.environmentId);
    const pendingCount = digest?.totalPendingCount ?? approvalCount;
    servers.push({
      environmentId: env.environmentId,
      name: env.name,
      connectionState: env.connectionState,
      pendingCount,
      botCount: activeBots.length,
      approvalCount,
    });
  }

  const matchesScope = (envId: EnvironmentId) =>
    input.selectedEnvironmentId === null || input.selectedEnvironmentId === envId;

  const botsStrip: UnifiedBotStripItem[] = [];
  const needsYou: UnifiedNeedsYouItem[] = [];
  for (const env of input.environments) {
    if (!matchesScope(env.environmentId)) continue;
    const environmentName = envNameById.get(env.environmentId) ?? env.name;
    for (const bot of input.botsByEnvironment.get(env.environmentId) ?? []) {
      if (bot.archivedAt !== null) continue;
      botsStrip.push({
        environmentId: env.environmentId,
        environmentName,
        bot,
        displayStatus: resolveBotDisplayStatus(bot),
        attentionRank: botAttentionRank(bot),
      });
    }
    const digest = input.digestsByEnvironment.get(env.environmentId);
    for (const item of digest?.items ?? []) {
      needsYou.push({
        environmentId: env.environmentId,
        environmentName,
        item,
      });
    }
  }

  botsStrip.sort((left, right) => {
    if (left.attentionRank !== right.attentionRank) return left.attentionRank - right.attentionRank;
    if (left.bot.unreadCount !== right.bot.unreadCount) {
      return right.bot.unreadCount - left.bot.unreadCount;
    }
    return right.bot.updatedAt.localeCompare(left.bot.updatedAt);
  });

  needsYou.sort((left, right) => {
    if (left.item.pinned !== right.item.pinned) return left.item.pinned ? -1 : 1;
    if (left.item.priorityScore !== right.item.priorityScore) {
      return right.item.priorityScore - left.item.priorityScore;
    }
    return right.item.createdAt.localeCompare(left.item.createdAt);
  });

  const scopedThreads = input.threads.filter((thread) => matchesScope(thread.environmentId));
  const activeThreads = filterSidebarThreadsExcludingBots(scopedThreads, botThreadIdsByEnvironment);

  return { servers, botsStrip, needsYou, activeThreads };
}
