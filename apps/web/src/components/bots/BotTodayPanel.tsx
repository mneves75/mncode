import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotTodayTopic } from "@t3tools/contracts/botAutomation";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ClockIcon, PinIcon, PinOffIcon, RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import { botsEnvironment } from "../../state/bots";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

type TopicFilter = BotTodayTopic | "all";

const TOPIC_FILTERS: ReadonlyArray<TopicFilter> = ["all", "approvals", "bots", "prs", "routines"];

export function BotTodayPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const [topic, setTopic] = useState<TopicFilter>("all");
  const [showSnoozed, setShowSnoozed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const digestQuery = useEnvironmentQuery(
    botsEnvironment.todayGet({
      environmentId,
      input: {
        limit: 3,
        includeSnoozed: true,
        ...(topic === "all" ? {} : { topic }),
      },
    }),
  );
  const setOverride = useAtomCommand(botsEnvironment.todaySetOverride, { reportFailure: false });
  const canOverride = useAtomValue(botsEnvironment.todaySetOverride.permissionAtom(environmentId));

  const digest = digestQuery.data;
  const visibleItems = showSnoozed ? (digest?.snoozedItems ?? []) : (digest?.items ?? []);
  if (digestQuery.isPending) {
    return (
      <section
        aria-label={gt`Today`}
        className="mx-auto mb-5 flex min-h-10 max-w-5xl items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2"
      >
        <div className="h-4 w-24 rounded bg-muted" />
        <div className="h-4 w-32 rounded bg-muted/60" />
      </section>
    );
  }
  if (
    !digest ||
    (topic === "all" && !showSnoozed && digest.totalPendingCount === 0 && digest.snoozedCount === 0)
  ) {
    return (
      <section
        aria-label={gt`Today`}
        className="mx-auto mb-5 flex min-h-10 max-w-5xl items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2"
      >
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-xs font-semibold tracking-tight text-foreground">
            <T>Today</T>
          </h2>
          <Badge size="sm" variant="secondary" className="shrink-0 whitespace-nowrap">
            <span className="tabular-nums">0</span>
          </Badge>
        </div>
        <span className="text-xs text-muted-foreground">
          <T>All caught up</T>
        </span>
      </section>
    );
  }

  const handleOverride = async (
    itemId: string,
    state: "pinned" | "snoozed" | null,
    snoozeMinutes?: number,
  ) => {
    if (busyId !== null || !canOverride) return;
    setBusyId(itemId);
    const result = await setOverride({
      environmentId,
      input: {
        itemId,
        state,
        ...(snoozeMinutes === undefined ? {} : { snoozeMinutes }),
      },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Failed to update item state` });
    }
  };

  return (
    <section
      aria-label={gt`Today`}
      className="mx-auto mb-5 max-w-5xl rounded-lg border bg-card px-3 py-2.5"
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-xs font-semibold tracking-tight text-foreground">
            <T>Today</T>
          </h2>
          <Badge size="sm" variant="secondary" className="shrink-0 whitespace-nowrap">
            <span className="tabular-nums">
              {new Intl.NumberFormat().format(digest.totalPendingCount)}
            </span>
          </Badge>
          {digest.snoozedCount > 0 ? (
            <Button
              type="button"
              size="xs"
              variant={showSnoozed ? "secondary" : "ghost-muted"}
              onClick={() => setShowSnoozed((current) => !current)}
            >
              <span className="tabular-nums">
                {gt`${{ count: new Intl.NumberFormat().format(digest.snoozedCount) }} snoozed`}
              </span>
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label={gt`Topics`}>
          {TOPIC_FILTERS.map((entry) => (
            <Button
              key={entry}
              type="button"
              role="tab"
              aria-selected={!showSnoozed && topic === entry}
              size="xs"
              variant={!showSnoozed && topic === entry ? "secondary" : "ghost-muted"}
              onClick={() => {
                setShowSnoozed(false);
                setTopic(entry);
              }}
            >
              {entry === "all" ? (
                <T>All</T>
              ) : entry === "approvals" ? (
                <T>Approvals</T>
              ) : entry === "bots" ? (
                <T>Bots</T>
              ) : entry === "prs" ? (
                <T>PRs</T>
              ) : (
                <T>Routines</T>
              )}
            </Button>
          ))}
        </div>
      </div>

      {visibleItems.length === 0 ? (
        <p className="py-3 text-xs text-muted-foreground">
          {showSnoozed ? (
            <T>No snoozed items right now.</T>
          ) : (
            <T>Nothing pending for this topic right now.</T>
          )}
        </p>
      ) : (
        <div className="divide-y rounded-md border bg-background">
          {visibleItems.map((item) => (
            <div key={item.id} className="flex items-start justify-between gap-2 p-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-nowrap items-center gap-1.5">
                  <Badge
                    size="sm"
                    variant={item.pinned ? "default" : "outline"}
                    className="shrink-0 whitespace-nowrap"
                  >
                    {item.topic === "approvals" ? (
                      <T>Approval</T>
                    ) : item.topic === "prs" ? (
                      <T>PR</T>
                    ) : item.topic === "routines" ? (
                      <T>Routine</T>
                    ) : (
                      <T>Bot</T>
                    )}
                  </Badge>
                  {item.threadId !== null ? (
                    <Link
                      to="/$environmentId/$threadId"
                      params={buildThreadRouteParams({ environmentId, threadId: item.threadId })}
                      dir="auto"
                      className="min-w-0 truncate text-xs font-medium text-foreground hover:underline"
                    >
                      {item.title}
                    </Link>
                  ) : (
                    <span
                      dir="auto"
                      className="min-w-0 truncate text-xs font-medium text-foreground"
                    >
                      {item.title}
                    </span>
                  )}
                </div>
                {item.detail ? (
                  <p
                    dir="auto"
                    className="mt-0.5 line-clamp-1 [overflow-wrap:anywhere] text-xs text-muted-foreground"
                  >
                    {item.detail}
                  </p>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {showSnoozed ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={!canOverride || busyId === item.id}
                    onClick={() => void handleOverride(item.id, null)}
                  >
                    <RotateCcwIcon />
                    <T>Unsnooze</T>
                  </Button>
                ) : (
                  <>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant={item.pinned ? "secondary" : "ghost-muted"}
                      disabled={!canOverride || busyId === item.id}
                      aria-label={item.pinned ? gt`Unpin item` : gt`Pin item`}
                      onClick={() => void handleOverride(item.id, item.pinned ? null : "pinned")}
                    >
                      {item.pinned ? <PinOffIcon /> : <PinIcon />}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-muted"
                      disabled={!canOverride || busyId === item.id}
                      aria-label={gt`Snooze for 1 hour`}
                      onClick={() => void handleOverride(item.id, "snoozed", 60)}
                    >
                      <ClockIcon />
                      <span className="max-sm:sr-only tabular-nums">
                        <T>1h</T>
                      </span>
                    </Button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
