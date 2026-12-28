// oxlint-disable effecttsgo/global-date -- Clients call this from React handlers and store snapshots, outside an Effect runtime.
import type { MessageId, RunId, TurnItemId } from "@t3tools/contracts/baseSchemas";

import { scopedThreadKey } from "./environment/scoped.ts";
import {
  type EnvironmentThreadSearchMatch,
  threadSearchMatchThread,
} from "./state/threadSearch.ts";
import {
  messageFoldRunId,
  threadFeedEntryMatchesSource,
  type ThreadFeedEntry,
  type ThreadFeedFoldDisplay,
  type ThreadFeedLatestRun,
} from "./work-log/threadFeed.ts";

export interface ThreadMessageJumpCommand {
  readonly id: TurnItemId;
  readonly runId: RunId | null;
}

export interface ThreadMessageJump {
  readonly messageId: MessageId;
  readonly command: ThreadMessageJumpCommand | null;
}

// A palette message result opens its thread at that message. The thread
// screen reads the request while it shows that thread, and finishes it once
// the feed is there or the message cannot be found. A request whose thread
// never showed lapses, so a later plain open does not jump, as on web.
const PENDING_JUMP_MS = 30_000;
let pending: {
  readonly threadKey: string;
  readonly messageId: MessageId;
  readonly command: ThreadMessageJumpCommand | null;
  readonly at: number;
} | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function requestThreadMessageJump(
  threadKey: string,
  messageId: MessageId,
  command: ThreadMessageJumpCommand | null = null,
): void {
  pending = { threadKey, messageId, command, at: Date.now() };
  notify();
}

/** Fork wrapper for palette search results targeting messages or tool commands. */
export function requestThreadSearchMatchJump(match: EnvironmentThreadSearchMatch): void {
  const messageId = match.messageId ?? match.turnItemId;
  if (!messageId) return;
  requestThreadMessageJump(
    scopedThreadKey(threadSearchMatchThread(match)),
    messageId as MessageId,
    match.turnItemId ? { id: match.turnItemId, runId: match.runId ?? null } : null,
  );
}

/** The message this thread should open at, if a palette pick asked for one. */
export function pendingThreadMessageJump(threadKey: string): MessageId | null {
  return pending?.threadKey === threadKey && Date.now() - pending.at < PENDING_JUMP_MS
    ? pending.messageId
    : null;
}

/** Full jump request including optional command target for mobile search jumps. */
export function pendingThreadJump(threadKey: string): ThreadMessageJump | null {
  return pending?.threadKey === threadKey && Date.now() - pending.at < PENDING_JUMP_MS
    ? { messageId: pending.messageId, command: pending.command }
    : null;
}

/** The jump's command cannot load, so the thread opens at the message before it, if any. */
export function dropThreadJumpCommand(threadKey: string): void {
  if (pending?.threadKey !== threadKey) return;
  pending =
    String(pending.messageId) === String(pending.command?.id)
      ? null
      : { ...pending, command: null };
  notify();
}

export function finishThreadMessageJump(threadKey: string): void {
  if (pending?.threadKey !== threadKey) return;
  pending = null;
  notify();
}

export function subscribeThreadMessageJump(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What a timeline does next to show the message or tool item a jump names. */
export function threadMessageJumpStep(input: {
  readonly sourceId: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly presented: ReadonlyArray<ThreadFeedEntry>;
  readonly latestRun: ThreadFeedLatestRun | null;
  /** The settings `presented` was built with. */
  readonly display: ThreadFeedFoldDisplay;
}) {
  const { sourceId, feed, presented, latestRun, display } = input;
  const entry = presented.find((row) => threadFeedEntryMatchesSource(row, sourceId));
  if (entry) return { _tag: "show", entry } as const;
  if (!feed.some((row) => threadFeedEntryMatchesSource(row, sourceId))) {
    return { _tag: "load" } as const;
  }
  const runId = messageFoldRunId(feed, sourceId, presented, latestRun, display);
  const fold = presented.find(
    (row): row is Extract<ThreadFeedEntry, { type: "run-fold" }> =>
      row.type === "run-fold" && row.runId === runId && !row.expanded,
  );
  return fold ? ({ _tag: "unfold", fold } as const) : ({ _tag: "hidden" } as const);
}
