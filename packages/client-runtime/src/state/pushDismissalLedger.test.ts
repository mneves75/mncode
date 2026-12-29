import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayPushDismissalRecord } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";

import {
  PUSH_DISMISSAL_TTL_MS,
  decodePushDismissalLedger,
  encodePushDismissalLedger,
  isPushNotificationDismissed,
  mergePushDismissals,
  pruneExpiredPushDismissals,
  recordPushDismissal,
} from "./pushDismissalLedger.ts";

const envA = EnvironmentId.make("env-a");

const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

function makeRecord(overrides: Partial<RelayPushDismissalRecord> = {}): RelayPushDismissalRecord {
  return {
    environmentId: envA,
    notificationId: "notif-1",
    notificationEpoch: 1,
    notificationSeq: 1,
    dismissedAt: isoAt(1_000_000),
    ...overrides,
  };
}

describe("pushDismissalLedger", () => {
  it("expires records older than the 24h TTL while retaining 500 fresh records without count eviction", () => {
    const baseMs = Date.parse("2026-12-29T12:00:00.000Z");
    const stale = makeRecord({
      notificationId: "stale",
      dismissedAt: isoAt(baseMs - PUSH_DISMISSAL_TTL_MS),
    });
    const freshBatch = Array.from({ length: 500 }, (_, i) =>
      makeRecord({
        notificationId: `notif-${i}`,
        dismissedAt: isoAt(baseMs - i * 1_000),
      }),
    );

    const pruned = pruneExpiredPushDismissals([stale, ...freshBatch], baseMs);
    expect(pruned).toHaveLength(500);
    expect(
      isPushNotificationDismissed(
        pruned,
        {
          environmentId: envA,
          notificationId: "stale",
          notificationEpoch: 1,
          notificationSeq: 1,
        },
        baseMs,
      ),
    ).toBe(false);
    expect(
      isPushNotificationDismissed(
        pruned,
        {
          environmentId: envA,
          notificationId: "notif-499",
          notificationEpoch: 1,
          notificationSeq: 1,
        },
        baseMs,
      ),
    ).toBe(true);
  });

  it("compares (epoch, seq) watermarks and merges local with remote keeping highest watermark", () => {
    const nowMs = Date.parse("2026-12-29T12:00:00.000Z");
    const local = [
      makeRecord({
        notificationId: "n1",
        notificationEpoch: 1,
        notificationSeq: 5,
        dismissedAt: isoAt(nowMs - 10_000),
      }),
    ];
    const remote = [
      makeRecord({
        notificationId: "n1",
        notificationEpoch: 2,
        notificationSeq: 1,
        dismissedAt: isoAt(nowMs - 5_000),
      }),
    ];
    const merged = mergePushDismissals(local, remote, nowMs);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.notificationEpoch).toBe(2);
    expect(merged[0]?.notificationSeq).toBe(1);

    expect(
      isPushNotificationDismissed(
        merged,
        {
          environmentId: envA,
          notificationId: "n1",
          notificationEpoch: 1,
          notificationSeq: 99,
        },
        nowMs,
      ),
    ).toBe(true);
    expect(
      isPushNotificationDismissed(
        merged,
        {
          environmentId: envA,
          notificationId: "n1",
          notificationEpoch: 2,
          notificationSeq: 2,
        },
        nowMs,
      ),
    ).toBe(false);

    const updated = recordPushDismissal(
      merged,
      makeRecord({
        notificationId: "n1",
        notificationEpoch: 2,
        notificationSeq: 3,
        dismissedAt: isoAt(nowMs),
      }),
      nowMs,
    );
    expect(decodePushDismissalLedger(encodePushDismissalLedger(updated))).toEqual(updated);
    expect(decodePushDismissalLedger("not-json")).toEqual([]);
  });
});
