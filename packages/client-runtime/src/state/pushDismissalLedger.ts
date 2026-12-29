import type { RelayPushDismissalRecord } from "@t3tools/contracts/relay";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { RelayPushDismissalRecord as RelayPushDismissalRecordSchema } from "@t3tools/contracts/relay";

export const PUSH_DISMISSAL_TTL_MS = 24 * 60 * 60 * 1_000;

const LedgerSchema = Schema.fromJsonString(Schema.Array(RelayPushDismissalRecordSchema));
const decodeLedgerOption = Schema.decodeUnknownOption(LedgerSchema);
const encodeLedgerSync = Schema.encodeSync(LedgerSchema);

function recordKey(
  record: Pick<RelayPushDismissalRecord, "environmentId" | "notificationId">,
): string {
  return `${record.environmentId}\u0000${record.notificationId}`;
}

function compareWatermark(
  left: Pick<RelayPushDismissalRecord, "notificationEpoch" | "notificationSeq">,
  right: Pick<RelayPushDismissalRecord, "notificationEpoch" | "notificationSeq">,
): number {
  if (left.notificationEpoch !== right.notificationEpoch) {
    return left.notificationEpoch - right.notificationEpoch;
  }
  return left.notificationSeq - right.notificationSeq;
}

function isFresh(record: RelayPushDismissalRecord, nowMs: number): boolean {
  const parsed = Date.parse(record.dismissedAt);
  if (!Number.isFinite(parsed)) return false;
  return nowMs - parsed < PUSH_DISMISSAL_TTL_MS;
}

function pickNewer(
  current: RelayPushDismissalRecord,
  candidate: RelayPushDismissalRecord,
): RelayPushDismissalRecord {
  const order = compareWatermark(candidate, current);
  if (order > 0) return candidate;
  if (order < 0) return current;
  const candidateMs = Date.parse(candidate.dismissedAt);
  const currentMs = Date.parse(current.dismissedAt);
  return candidateMs > currentMs ? candidate : current;
}

/**
 * Retains all dismissal records within the 24-hour TTL without count-based eviction so bursts
 * cannot push out earlier watermarks and resurrect already-dismissed pushes.
 */
export function pruneExpiredPushDismissals(
  records: ReadonlyArray<RelayPushDismissalRecord>,
  nowMs: number,
): ReadonlyArray<RelayPushDismissalRecord> {
  const byKey = new Map<string, RelayPushDismissalRecord>();
  for (const record of records) {
    if (!isFresh(record, nowMs)) continue;
    const key = recordKey(record);
    const existing = byKey.get(key);
    byKey.set(key, existing === undefined ? record : pickNewer(existing, record));
  }
  return [...byKey.values()];
}

export function mergePushDismissals(
  local: ReadonlyArray<RelayPushDismissalRecord>,
  remote: ReadonlyArray<RelayPushDismissalRecord>,
  nowMs: number,
): ReadonlyArray<RelayPushDismissalRecord> {
  return pruneExpiredPushDismissals([...local, ...remote], nowMs);
}

export function recordPushDismissal(
  records: ReadonlyArray<RelayPushDismissalRecord>,
  record: RelayPushDismissalRecord,
  nowMs: number,
): ReadonlyArray<RelayPushDismissalRecord> {
  return pruneExpiredPushDismissals([...records, record], nowMs);
}

export function isPushNotificationDismissed(
  records: ReadonlyArray<RelayPushDismissalRecord>,
  candidate: {
    readonly environmentId: string;
    readonly notificationId: string;
    readonly notificationEpoch: number;
    readonly notificationSeq: number;
  },
  nowMs: number,
): boolean {
  const key = `${candidate.environmentId}\u0000${candidate.notificationId}`;
  for (const record of records) {
    if (!isFresh(record, nowMs)) continue;
    if (recordKey(record) !== key) continue;
    if (compareWatermark(record, candidate) >= 0) return true;
  }
  return false;
}

export function decodePushDismissalLedger(json: string): ReadonlyArray<RelayPushDismissalRecord> {
  if (!json.trim()) return [];
  return Option.getOrElse(decodeLedgerOption(json), () => []);
}

export function encodePushDismissalLedger(
  records: ReadonlyArray<RelayPushDismissalRecord>,
): string {
  return encodeLedgerSync(records);
}
