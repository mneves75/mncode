import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { openThreadSearchMatch } from "./chat/threadFindStore";
import {
  archivedSnapshotEnvironmentIds,
  archivedSnapshotThreads,
  filterThreadsBySearchStatus,
  hasPartialArchivedSearchFailure,
  leadFor,
  mergeArchivedSearchThreads,
  nextShownOrder,
  resolveArchivedSearchLoadState,
  sortArchivedThreadsForSearch,
  threadSearchMatchThread,
  threadSearchRemainder,
  threadSearchSubject,
  type EnvironmentThreadSearchMatch,
  type ShownOrder,
  type ThreadSearchStatusFilter,
} from "@t3tools/client-runtime/state/thread-search";
import {
  foldSearchQuery,
  isMessageWordMatch,
  PALETTE_MESSAGE_LIMIT,
  PALETTE_THREAD_LIMIT,
  pickedQuery,
  rankMessageMatches,
  scoreThreadSearch,
} from "@t3tools/shared/paletteSearch";
import * as Atom from "effect/reactivity/Atom";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { THREAD_SEARCH_EXPANDED_LIMIT } from "@t3tools/contracts/threadSearch";
import { useNavigate } from "@tanstack/react-router";
import { ArchiveIcon, ChevronDownIcon, MessageSquareIcon } from "lucide-react";
import { createContext, use, useState } from "react";
import { useGT, useMessages } from "gt-react";

import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "../providerInstances";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { readThreadShell, useHiddenThreadKeys, usePaletteThreadShells } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { useThreadSearch } from "../state/queries";
import { primaryServerProvidersAtom } from "../state/server";
import { threadEnvironment } from "../state/threads";
import { useStableCallback } from "../hooks/useStableCallback";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { SidebarThreadSummary } from "../types";
import {
  buildThreadActionItems,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
} from "./CommandPalette.logic";
import { useEnvironmentLookups, useProjectLookups } from "./CommandPaletteLookups";
import { ThreadCommandSubtitle } from "./ThreadCommandSubtitle";
import { useArchivedThreadSnapshots } from "../lib/archivedThreadsState";
import { Badge } from "./ui/badge";
import {
  ThreadRowLeadingStatus,
  ThreadRowTrailingStatus,
  ThreadSearchPullRequestNumber,
} from "./ThreadStatusIndicators";
import { threadOpens } from "~/state/threadOpens";

type PaletteProviderEntry = Pick<
  ProviderInstanceEntry,
  "driverKind" | "displayName" | "acpRegistryAgentId" | "acpRegistryIconUrl"
>;

function sameProviderEntries(
  left: ReadonlyMap<string, PaletteProviderEntry>,
  right: ReadonlyMap<string, PaletteProviderEntry>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, entry] of left) {
    const other = right.get(key);
    if (
      other === undefined ||
      other.driverKind !== entry.driverKind ||
      other.displayName !== entry.displayName ||
      other.acpRegistryAgentId !== entry.acpRegistryAgentId ||
      other.acpRegistryIconUrl !== entry.acpRegistryIconUrl
    ) {
      return false;
    }
  }
  return true;
}

// Only what a thread row shows of its provider, so a status push that leaves those alone
// does not rebuild every row.
const providerEntryByEnvironmentAndInstanceIdAtom = Atom.make((get) => {
  const primaryEnvironmentId = get(primaryEnvironmentIdAtom);
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  const entries = new Map<string, PaletteProviderEntry>();
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    const derived = deriveProviderInstanceEntries(
      providersByEnvironment.get(environmentId) ??
        (environmentId === primaryEnvironmentId ? get(primaryServerProvidersAtom) : []),
    );
    const serverConfig = presentation.serverConfig;
    for (const entry of serverConfig
      ? applyProviderInstanceSettings(derived, serverConfig.settings, null)
      : derived) {
      entries.set(`${environmentId}:${entry.instanceId}`, {
        driverKind: entry.driverKind,
        displayName: entry.displayName,
        acpRegistryAgentId: entry.acpRegistryAgentId,
        acpRegistryIconUrl: entry.acpRegistryIconUrl,
      });
    }
  }
  return entries;
}).pipe(Atom.withEquality(sameProviderEntries), Atom.withLabel("command-palette:provider-entries"));

/**
 * The query thread rows match a pull request number against. A context, so typing re-renders
 * only the number, not every thread row.
 */
export const CommandPaletteThreadQueryContext = createContext("");

function PaletteThreadPullRequestNumber({ thread }: { thread: SidebarThreadSummary }) {
  return (
    <ThreadSearchPullRequestNumber
      thread={thread}
      query={use(CommandPaletteThreadQueryContext)}
      settled={thread.settledOverride === "settled"}
    />
  );
}

function useConnectedThreadSearch(query: string, statusFilter: ThreadSearchStatusFilter) {
  const { environments } = useEnvironments();
  const { projectEnvironmentLocationById } = useEnvironmentLookups();
  const environmentIds: ReadonlyArray<EnvironmentId> = environments
    .filter((environment) => environment.connection.phase === "connected")
    .map((environment) => environment.environmentId);
  // The palette matches environment names when there are several; older rows must match the same.
  const environmentLabels =
    environments.length > 1
      ? Object.fromEntries(
          environmentIds.flatMap((environmentId) => {
            const label = projectEnvironmentLocationById.get(environmentId)?.label;
            return label === undefined || label === null ? [] : [[environmentId, label]];
          }),
        )
      : undefined;
  return useThreadSearch(environmentIds, query, {
    status: statusFilter,
    ...(statusFilter === "all" || statusFilter === "archived" ? { includeArchived: true } : {}),
    ...(environmentLabels === undefined ? {} : { environmentLabels }),
  });
}

type PaletteActiveThread = {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
};

/**
 * Every visible thread as a palette item. Its own hook, so the rows are cached on the
 * threads alone and keep their identity while the query changes.
 */
function useThreadActionItems(input: {
  readonly activeThread: PaletteActiveThread | null;
  readonly statusFilter: ThreadSearchStatusFilter;
  readonly runThread: (thread: SidebarThreadSummary) => Promise<void>;
}) {
  const { activeThread, statusFilter, runThread } = input;
  const messages = useMessages();
  const gt = useGT();
  const allThreads = usePaletteThreadShells();
  const threads =
    statusFilter === "archived" ? [] : filterThreadsBySearchStatus(allThreads, statusFilter);
  const { projectEnvironmentLocationById } = useEnvironmentLookups();
  const providerEntryByEnvironmentAndInstanceId = useAtomValue(
    providerEntryByEnvironmentAndInstanceIdAtom,
  );
  const { projectByKey, projectIconFallbacksByKey } = useProjectLookups();
  return buildThreadActionItems(
    {
      threads,
      ...(projectEnvironmentLocationById.size > 1
        ? {
            environmentLabelOf: (thread: (typeof threads)[number]) =>
              projectEnvironmentLocationById.get(thread.environmentId)?.label ?? null,
          }
        : {}),
      ...(activeThread ? { activeThread } : {}),
      projectByKey,
      icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
      renderLeadingContent: (thread) => <ThreadRowLeadingStatus thread={thread} />,
      renderTrailingContent: (thread) => (
        <>
          <PaletteThreadPullRequestNumber thread={thread} />
          {statusFilter === "all" && thread.settledOverride === "settled" ? (
            <Badge variant="secondary" size="sm">
              {gt({ context: "thread status badge" })`Settled`}
            </Badge>
          ) : null}
          <ThreadRowTrailingStatus thread={thread} />
        </>
      ),
      renderDescription: (thread, { projectTitle }) => {
        const projectKey = `${thread.environmentId}:${thread.projectId}`;
        const modelInstanceId =
          thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
        const providerEntry =
          providerEntryByEnvironmentAndInstanceId.get(
            `${thread.environmentId}:${modelInstanceId}`,
          ) ?? null;
        return (
          <ThreadCommandSubtitle
            project={projectByKey.get(projectKey) ?? null}
            projectIconFallbacks={projectIconFallbacksByKey.get(projectKey) ?? []}
            projectTitle={projectTitle ?? null}
            environmentLabel={
              projectEnvironmentLocationById.get(thread.environmentId)?.label ??
              gt({ context: "machine location" })`Remote`
            }
            branch={thread.branch}
            worktreePath={thread.worktreePath}
            isCurrent={
              thread.id === activeThread?.id && thread.environmentId === activeThread.environmentId
            }
            driverKind={providerEntry?.driverKind ?? null}
            providerDisplayName={
              thread.runtime?.providerName ?? providerEntry?.displayName ?? modelInstanceId
            }
            acpRegistryAgentId={providerEntry?.acpRegistryAgentId}
            acpRegistryIconUrl={providerEntry?.acpRegistryIconUrl}
          />
        );
      },
      runThread,
    },
    messages,
  );
}

/**
 * Every visible thread as a palette item, plus, for a non-empty
 * `threadSearchQuery`, the threads whose messages match, best first.
 */
export function useCommandPaletteThreadItems(input: {
  readonly activeThread: PaletteActiveThread | null;
  readonly threadSearchQuery: string;
  readonly statusFilter?: ThreadSearchStatusFilter;
  readonly hasInteractedWithResults?: boolean;
}) {
  const {
    activeThread,
    threadSearchQuery,
    statusFilter = "all",
    hasInteractedWithResults = false,
  } = input;
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const messageSearch = useConnectedThreadSearch(threadSearchQuery, statusFilter);
  const hiddenKeys = useHiddenThreadKeys();
  const { environments } = useEnvironments();
  const connectedEnvironmentIds = environments
    .filter((environment) => environment.connection.phase === "connected")
    .map((environment) => environment.environmentId);
  const serverConfigs = useAtomValue(environmentPresentations.serverConfigsAtom);
  const archivedSnapshotEnvIds = archivedSnapshotEnvironmentIds(
    connectedEnvironmentIds,
    threadSearchQuery,
    statusFilter,
    (environmentId) => serverConfigs.get(environmentId)?.archivedThreadSearch === true,
  );
  const browsingArchived = statusFilter === "archived" && threadSearchQuery.trim().length < 2;
  const hasLegacyArchivedSearch =
    statusFilter === "archived" &&
    threadSearchQuery.trim().length >= 2 &&
    archivedSnapshotEnvIds.length > 0;
  const archivedSnapshots = useArchivedThreadSnapshots(archivedSnapshotEnvIds);
  const { projectEnvironmentLocationById } = useEnvironmentLookups();
  const { projectByKey, projectIconFallbacksByKey } = useProjectLookups();
  const providerEntryByEnvironmentAndInstanceId = useAtomValue(
    providerEntryByEnvironmentAndInstanceIdAtom,
  );
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  // Ranking is relative to when the palette opened, so rows do not reorder as time passes.
  const [now] = useState(() => Date.now());
  // Rows already shown keep their places when a slower environment answers.
  const [shownOrder, setShownOrder] = useState<ShownOrder | null>(null);
  // Reads the query when picked, so the rows need not be rebuilt on every keystroke.
  const runThread = useStableCallback(
    async (thread: SidebarThreadSummary, target?: ScopedThreadRef) => {
      // A pick sends its open with the query, always, so the server records
      // it; the thread view then skips its own open. The open thread is no pick.
      const isOpen =
        activeThread?.environmentId === thread.environmentId && activeThread.id === thread.id;
      if (threadSearchQuery.trim().length > 0 && !threadSearchQuery.startsWith(">") && !isOpen) {
        threadOpens.claim(thread.environmentId, thread.id, Date.now());
      }
      if (
        threadSearchQuery.trim().length > 0 &&
        !threadSearchQuery.startsWith(">") &&
        thread.lastVisitedAt !== undefined &&
        !isOpen
      ) {
        void visitThread({
          environmentId: thread.environmentId,
          input: {
            threadId: thread.id,
            // The palette's rows hold `updatedAt` through streaming ticks.
            visitedAt:
              readThreadShell(scopeThreadRef(thread.environmentId, thread.id))?.updatedAt ??
              thread.updatedAt,
            opened: true,
            searchQuery: pickedQuery(threadSearchQuery),
          },
        });
      }
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(target ?? scopeThreadRef(thread.environmentId, thread.id)),
      });
    },
  );
  const threadItems = useThreadActionItems({ activeThread, statusFilter, runThread });

  const itemByValue = new Map(threadItems.map((item) => [item.value, item]));
  const itemForMatch = (match: EnvironmentThreadSearchMatch) =>
    itemByValue.get(`thread:${match.environmentId}:${match.threadId}`);
  const rankedMessageItems = rankMessageMatches(
    messageSearch.matches,
    (match) => itemForMatch(match)?.threadSearch,
    foldSearchQuery(threadSearchQuery),
    now,
    { withoutTitleMatches: true },
  ).flatMap((match) => {
    const item = itemForMatch(match);
    if (!item) return [];
    // The snippet replaces the project line, so a message row is as tall as a title row.
    const { description: _description, ...rest } = item;
    const target = threadSearchMatchThread(match);
    return [
      {
        ...rest,
        // When the matching message was written, not when the thread last moved.
        ...(match.messageCreatedAt
          ? { timestamp: formatRelativeTimeLabel(match.messageCreatedAt, messages) }
          : {}),
        threadContentMatch: {
          source: match.source,
          snippet: match.snippet,
          query: messageSearch.query,
          quality: match.quality,
          subagentThreadId: match.subagentThreadId,
        },
        // Opens the thread with the match in view.
        run: async () => {
          const listed = readThreadShell(scopeThreadRef(match.environmentId, match.threadId));
          await (listed === null ? item.run() : runThread(listed, target));
          openThreadSearchMatch(scopedThreadKey(target), match, messageSearch.query);
        },
      },
    ];
  });

  const { isExpanded } = messageSearch;
  const messageLimit = isExpanded ? THREAD_SEARCH_EXPANDED_LIMIT : PALETTE_MESSAGE_LIMIT;
  const messageItemByValue = new Map(rankedMessageItems.map((item) => [item.value, item]));
  const order = nextShownOrder(
    shownOrder,
    messageSearch.query,
    rankedMessageItems.map((item) => item.value),
    messageLimit,
    {
      locked: hasInteractedWithResults || messageSearch.isSettled,
      canLead: (value) => {
        const item = messageItemByValue.get(value);
        return !item?.secondary && isMessageWordMatch(item?.threadContentMatch.quality);
      },
    },
  );
  if (order !== shownOrder) setShownOrder(order);
  const threadMessageItems = order.keys
    .slice(0, order.shown)
    .flatMap((value) => messageItemByValue.get(value) ?? []);

  const archivedMatchByKey = new Map(
    messageSearch.archivedMatches.map((match) => [
      `${match.environmentId}:${match.threadId}`,
      match,
    ]),
  );
  const normalizedArchivedQuery = foldSearchQuery(threadSearchQuery);
  const snapshotArchivedThreads =
    archivedSnapshotEnvIds.length > 0
      ? sortArchivedThreadsForSearch(archivedSnapshotThreads(archivedSnapshots.snapshots)).filter(
          (thread) => {
            if (normalizedArchivedQuery.length === 0) return true;
            const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
            const environmentLabel =
              projectEnvironmentLocationById.get(thread.environmentId)?.label ??
              gt({ context: "machine location" })`Remote`;
            return (
              scoreThreadSearch(
                normalizedArchivedQuery,
                threadSearchSubject(
                  thread,
                  project?.isScratch ? null : project?.title,
                  environments.length > 1 ? environmentLabel : null,
                ),
                now,
              ) !== null
            );
          },
        )
      : [];
  const archivedSourceThreads =
    archivedSnapshotEnvIds.length > 0
      ? mergeArchivedSearchThreads(
          browsingArchived ? [] : messageSearch.archivedThreads,
          snapshotArchivedThreads,
        )
      : messageSearch.archivedThreads;
  const seenArchivedKeys = new Set<string>();
  const archivedItems: CommandPaletteActionItem[] =
    statusFilter === "active" || statusFilter === "settled"
      ? []
      : archivedSourceThreads.flatMap((thread) => {
          const value = `thread:${thread.environmentId}:${thread.id}`;
          const key = `${thread.environmentId}:${thread.id}`;
          const ref = scopeThreadRef(thread.environmentId, thread.id);
          if (
            itemByValue.has(value) ||
            hiddenKeys.has(threadKey(ref)) ||
            seenArchivedKeys.has(value) ||
            thread.archivedAt === null
          ) {
            return [];
          }
          seenArchivedKeys.add(value);
          const projectKey = `${thread.environmentId}:${thread.projectId}`;
          const project = projectByKey.get(projectKey) ?? null;
          const projectTitle = project?.title;
          const modelInstanceId =
            thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
          const providerEntry =
            providerEntryByEnvironmentAndInstanceId.get(
              `${thread.environmentId}:${modelInstanceId}`,
            ) ?? null;
          const match = archivedMatchByKey.get(key);
          const environmentLabel =
            projectEnvironmentLocationById.get(thread.environmentId)?.label ??
            gt({ context: "machine location" })`Remote`;
          const baseItem: CommandPaletteActionItem = {
            kind: "action",
            value,
            threadRef: ref,
            searchTerms: [thread.title],
            threadSearch: threadSearchSubject(
              thread,
              project?.isScratch ? null : projectTitle,
              environments.length > 1 ? environmentLabel : null,
            ),
            title: thread.title,
            timestamp: formatRelativeTimeLabel(
              match?.messageCreatedAt ?? thread.archivedAt ?? thread.updatedAt ?? thread.createdAt,
              messages,
            ),
            icon: <ArchiveIcon className={ITEM_ICON_CLASS} />,
            ...(match
              ? {
                  threadContentMatch: {
                    source: match.source,
                    snippet: match.snippet,
                    query: messageSearch.query,
                    quality: match.quality,
                    subagentThreadId: match.subagentThreadId,
                  },
                }
              : {
                  description: (
                    <ThreadCommandSubtitle
                      project={project}
                      projectIconFallbacks={projectIconFallbacksByKey.get(projectKey) ?? []}
                      projectTitle={projectTitle ?? null}
                      environmentLabel={environmentLabel}
                      branch={thread.branch}
                      worktreePath={thread.worktreePath}
                      isCurrent={false}
                      driverKind={providerEntry?.driverKind ?? null}
                      providerDisplayName={
                        thread.runtime?.providerName ??
                        providerEntry?.displayName ??
                        modelInstanceId
                      }
                      acpRegistryAgentId={providerEntry?.acpRegistryAgentId}
                      acpRegistryIconUrl={providerEntry?.acpRegistryIconUrl}
                    />
                  ),
                  descriptionBelow: true,
                }),
            run: async () => {
              const target = match ? threadSearchMatchThread(match) : ref;
              await navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(target),
              });
              if (match) {
                openThreadSearchMatch(scopedThreadKey(target), match, messageSearch.query);
              }
            },
          };
          return [baseItem];
        });
  const remainderItem: CommandPaletteActionItem = {
    kind: "action",
    value: "thread-search:remainder",
    searchTerms: [],
    title: isExpanded
      ? gt`Too many results to show them all. Add a word to narrow the search.`
      : gt`Show more results`,
    icon: <ChevronDownIcon className={ITEM_ICON_CLASS} />,
    disabled: isExpanded,
    keepOpen: true,
    run: async () => messageSearch.showMore(),
  };
  const remainder = threadSearchRemainder(
    messageSearch,
    order.keys.length > order.shown || archivedItems.length > messageLimit,
  );

  const archivedLoadState =
    statusFilter === "archived"
      ? resolveArchivedSearchLoadState({
          browsingArchived,
          totalEnvCount: connectedEnvironmentIds.length,
          snapshotEnvCount: archivedSnapshotEnvIds.length,
          snapshotsLoading: archivedSnapshots.isLoading,
          snapshotsError: archivedSnapshots.error !== null,
          searchPending: messageSearch.isPending,
          searchFailed: messageSearch.failed,
          hasResults: archivedItems.length > 0,
        })
      : "idle";
  const partialArchivedFailure =
    statusFilter === "archived" &&
    hasPartialArchivedSearchFailure({
      browsingArchived,
      totalEnvCount: connectedEnvironmentIds.length,
      snapshotEnvCount: archivedSnapshotEnvIds.length,
      snapshotsError: archivedSnapshots.error !== null,
      searchFailed: messageSearch.failed,
      hasResults: archivedItems.length > 0,
    });
  return {
    threadItems,
    threadMessageItems,
    archivedThreadItems: archivedItems.slice(0, messageLimit),
    threadLimit: isExpanded ? THREAD_SEARCH_EXPANDED_LIMIT : PALETTE_THREAD_LIMIT,
    remainder: {
      item: remainderItem,
      threadsCut: remainder === "more" || remainder === "narrow",
    },
    leadingMessageValue: leadFor(order, threadSearchQuery),
    now,
    holdSearchOrder: messageSearch.holdOrder,
    hasLegacyArchivedSearch,
    archivedSearchFailure: partialArchivedFailure
      ? archivedSnapshots.error !== null
        ? "snapshots"
        : "search"
      : archivedLoadState === "failed-snapshots"
        ? "snapshots"
        : archivedLoadState === "failed-search"
          ? "search"
          : null,
    isSearchPending:
      statusFilter === "archived"
        ? archivedLoadState === "loading-snapshots" ||
          (!browsingArchived &&
            connectedEnvironmentIds.length > archivedSnapshotEnvIds.length &&
            messageSearch.isPending)
        : messageSearch.isPending,
    isSearchFailed:
      statusFilter === "archived"
        ? archivedLoadState === "failed-snapshots" || archivedLoadState === "failed-search"
        : messageSearch.failed,
  };
}
