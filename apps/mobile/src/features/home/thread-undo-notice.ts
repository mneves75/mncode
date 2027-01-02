import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { useSyncExternalStore } from "react";

export interface ThreadUndoClaim {
  readonly isCurrent: () => boolean;
  readonly finish: () => void;
}

type UndoNotice = {
  readonly action: "Settled" | "Snoozed" | "Unpinned" | "MovedToCaptain" | "RemovedFromCaptain";
  readonly count?: number;
  readonly sequence?: number;
  readonly claim: ThreadUndoClaim;
  readonly undo: () => Promise<void>;
};

type Interaction = "pointer" | "focus";
let notice:
  | (UndoNotice & {
      readonly hold: (reason: Interaction, active: boolean) => void;
    })
  | null = null;
let latestPublishedSequence = 0;
let expiry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function readThreadUndoNotice() {
  return notice;
}

export function dismissThreadUndoNotice() {
  const previous = notice;
  notice = null;
  clearTimeout(expiry);
  previous?.claim.finish();
  notify();
}

ThreadUndo.subscribe(() => {
  if (notice !== null && !notice.claim.isCurrent()) dismissThreadUndoNotice();
});

export function showThreadUndoNotice(options: UndoNotice) {
  const sequence = options.sequence ?? ThreadUndo.nextSequence();
  if (!options.claim.isCurrent() || sequence < latestPublishedSequence) {
    options.claim.finish();
    return;
  }
  latestPublishedSequence = sequence;
  dismissThreadUndoNotice();
  const holds = new Set<Interaction>();
  notice = {
    ...options,
    sequence,
    hold: (reason, active) => {
      if (notice?.claim !== options.claim) return;
      if (active) {
        holds.add(reason);
        clearTimeout(expiry);
      } else if (holds.delete(reason) && holds.size === 0) {
        expiry = setTimeout(dismissThreadUndoNotice, 5_000);
      }
    },
    undo: async () => {
      if (notice?.claim !== options.claim || !options.claim.isCurrent()) return;
      dismissThreadUndoNotice();
      await options.undo();
    },
  };
  notify();
  expiry = setTimeout(dismissThreadUndoNotice, 5_000);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useThreadUndoNotice() {
  return useSyncExternalStore(subscribe, readThreadUndoNotice);
}

let visibleLists = 0;

/** Counts a thread list that shows the notice itself. Returns its removal. */
export function registerUndoNoticeList() {
  visibleLists += 1;
  notify();
  return () => {
    visibleLists -= 1;
    notify();
  };
}

/** Whether a thread list on screen shows the notice, so nothing beside it has to. */
export function useUndoNoticeInList() {
  return useSyncExternalStore(subscribe, () => visibleLists > 0);
}
