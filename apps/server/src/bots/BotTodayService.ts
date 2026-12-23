import type {
  BotTodayDigestResult,
  BotTodayItem,
  BotTodayTopic,
} from "@t3tools/contracts/botAutomation";
import { BOT_TODAY_TOP_LIMIT } from "@t3tools/contracts/botAutomation";
import {
  BotOperationError,
  type BotTodayGetInput,
  type BotTodaySetOverrideInput,
} from "@t3tools/contracts/bots";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as AttentionProjectionService from "../attention/AttentionProjectionService.ts";
import * as BotAutomationStore from "./BotAutomationStore.ts";
import { redactBotSummaryText } from "./BotMemoryService.ts";
import * as BotStore from "./BotStore.ts";

export class BotTodayService extends Context.Service<
  BotTodayService,
  {
    readonly getDigest: (
      input?: BotTodayGetInput,
    ) => Effect.Effect<BotTodayDigestResult, BotOperationError>;
    readonly setOverride: (
      input: BotTodaySetOverrideInput,
    ) => Effect.Effect<BotTodayDigestResult, BotOperationError>;
  }
>()("t3/bots/BotTodayService") {}

const INBOX_META: Readonly<
  Record<string, { readonly topic: BotTodayTopic; readonly priority: number }>
> = {
  permission_approval: { topic: "approvals", priority: 100 },
  user_question: { topic: "approvals", priority: 90 },
  run_failed: { topic: "bots", priority: 80 },
  pr_update: { topic: "prs", priority: 70 },
  handoff: { topic: "bots", priority: 60 },
};

const ATTENTION_META: Readonly<
  Record<string, { readonly topic: BotTodayTopic; readonly priority: number }>
> = {
  pending_mcp_approval: { topic: "approvals", priority: 95 },
  pending_user_input: { topic: "approvals", priority: 92 },
  stretch_paused: { topic: "bots", priority: 75 },
  schedule_auto_disabled: { topic: "routines", priority: 68 },
};

const make = Effect.gen(function* () {
  const botStore = yield* BotStore.BotStore;
  const automationStore = yield* BotAutomationStore.BotAutomationStore;
  const attentionOpt = yield* Effect.serviceOption(
    AttentionProjectionService.AttentionProjectionService,
  );

  const getDigest: BotTodayService["Service"]["getDigest"] = Effect.fn("BotTodayService.getDigest")(
    function* (input) {
      const now = yield* DateTime.now;
      const nowMs = DateTime.toEpochMillis(now);
      const limit = input?.limit ?? BOT_TODAY_TOP_LIMIT;
      const [inboxItems, overrides, attentionItems] = yield* Effect.all([
        botStore
          .listInboxItems({ status: "pending", limit: 50 })
          .pipe(
            Effect.mapError(
              (cause) => new BotOperationError({ code: "io_error", message: cause.message }),
            ),
          ),
        automationStore
          .listAttentionOverrides()
          .pipe(
            Effect.mapError(
              (cause) => new BotOperationError({ code: "io_error", message: cause.message }),
            ),
          ),
        Option.isSome(attentionOpt)
          ? attentionOpt.value
              .listAttentionItems({ limit: 30 })
              .pipe(Effect.orElseSucceed(() => []))
          : Effect.succeed([]),
      ]);

      const raw: Array<BotTodayItem> = [];
      const seenRuntimeRequests = new Set<string>();
      for (const item of inboxItems) {
        if (item.runtimeRequestId !== null) {
          seenRuntimeRequests.add(item.runtimeRequestId);
        }
        const meta = INBOX_META[item.kind] ?? { topic: "bots" as const, priority: 50 };
        raw.push({
          id: `inbox:${item.id}`,
          topic: meta.topic,
          title: redactBotSummaryText(item.title).slice(0, 300),
          detail: item.summary === null ? null : redactBotSummaryText(item.summary).slice(0, 300),
          botId: item.botId,
          threadId: item.threadId,
          inboxItemId: item.id,
          priorityScore: meta.priority,
          pinned: false,
          snoozedUntil: null,
          createdAt: item.createdAt,
        });
      }
      for (const item of attentionItems) {
        const normalizedId = item.id.replace(/^runtime-request:/, "");
        if (
          (item.kind === "pending_mcp_approval" || item.kind === "pending_user_input") &&
          seenRuntimeRequests.has(normalizedId)
        ) {
          continue;
        }
        const meta = ATTENTION_META[item.kind] ?? { topic: "bots" as const, priority: 55 };
        raw.push({
          id: `attn:${item.id}`,
          topic: meta.topic,
          title: redactBotSummaryText(item.title).slice(0, 300),
          detail: redactBotSummaryText(item.detail).slice(0, 300),
          botId: null,
          threadId: item.threadId,
          inboxItemId: null,
          priorityScore: meta.priority,
          pinned: false,
          snoozedUntil: null,
          createdAt: item.createdAt,
        });
      }

      const visible: Array<BotTodayItem> = [];
      const snoozedItems: Array<BotTodayItem> = [];
      for (const item of raw) {
        if (input?.topic !== undefined && input.topic !== null && item.topic !== input.topic) {
          continue;
        }
        const override = overrides.get(item.id);
        if (
          override?.state === "snoozed" &&
          override.snoozeUntil !== null &&
          Date.parse(override.snoozeUntil) > nowMs
        ) {
          snoozedItems.push({ ...item, snoozedUntil: override.snoozeUntil });
          continue;
        }
        const pinned = override?.state === "pinned";
        visible.push({
          ...item,
          pinned,
          snoozedUntil: override?.snoozeUntil ?? null,
          priorityScore: pinned ? item.priorityScore + 1000 : item.priorityScore,
        });
      }

      visible.sort((a, b) => {
        if (a.priorityScore !== b.priorityScore) return b.priorityScore - a.priorityScore;
        return Date.parse(b.createdAt) - Date.parse(a.createdAt);
      });
      snoozedItems.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

      return {
        items: visible.slice(0, limit),
        ...(input?.includeSnoozed === true ? { snoozedItems: snoozedItems.slice(0, limit) } : {}),
        totalPendingCount: visible.length,
        snoozedCount: snoozedItems.length,
      };
    },
  );

  const setOverride: BotTodayService["Service"]["setOverride"] = Effect.fn(
    "BotTodayService.setOverride",
  )(function* (input) {
    const now = yield* DateTime.now;
    const snoozeUntil =
      input.state === "snoozed"
        ? DateTime.formatIso(DateTime.add(now, { minutes: input.snoozeMinutes ?? 60 }))
        : null;
    yield* automationStore
      .setAttentionOverride({
        itemId: input.itemId,
        state: input.state,
        snoozeUntil,
      })
      .pipe(
        Effect.mapError(
          (cause) => new BotOperationError({ code: "io_error", message: cause.message }),
        ),
      );
    yield* botStore.notifyChanged();
    return yield* getDigest({ includeSnoozed: true });
  });

  return BotTodayService.of({ getDigest, setOverride });
});

export const layer = Layer.effect(BotTodayService, make);
