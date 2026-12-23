import * as Schema from "effect/Schema";

import {
  BotId,
  BotInboxItemId,
  IsoDateTime,
  NonNegativeInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const BotNotificationMode = Schema.Literals(["push", "inbox_only", "silent"]);
export type BotNotificationMode = typeof BotNotificationMode.Type;

export const BotRoutineDeliveryMode = Schema.Literals(["alongside", "in_chat"]);
export type BotRoutineDeliveryMode = typeof BotRoutineDeliveryMode.Type;

export const BotQuietHours = Schema.Struct({
  enabled: Schema.Boolean,
  startHour: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
  endHour: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
  timezone: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type BotQuietHours = typeof BotQuietHours.Type;

export const BotAutomationDeliveryStatus = Schema.Literals([
  "accepted",
  "queued",
  "running",
  "completed",
  "failed",
]);
export type BotAutomationDeliveryStatus = typeof BotAutomationDeliveryStatus.Type;

export const BotAutomationThreadMode = Schema.Literals(["main", "new"]);
export type BotAutomationThreadMode = typeof BotAutomationThreadMode.Type;

export const BotAutomationDelivery = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  botId: BotId,
  idempotencyKey: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  payloadSha256: TrimmedNonEmptyString.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  status: BotAutomationDeliveryStatus,
  source: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  notificationMode: BotNotificationMode,
  threadId: Schema.NullOr(ThreadId),
  runId: Schema.NullOr(RunId),
  receiptSummary: Schema.NullOr(Schema.String),
  errorMessage: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
});
export type BotAutomationDelivery = typeof BotAutomationDelivery.Type;

const NonBlankRawString = Schema.String.check(
  Schema.isMaxLength(65_536),
  Schema.makeFilter((value) => value.trim().length > 0 || "Expected a non-empty message."),
);

export const BotAutomationSendInput = Schema.Struct({
  botHandleOrId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  idempotencyKey: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  message: NonBlankRawString,
  source: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  notificationMode: Schema.optional(BotNotificationMode),
  threadMode: Schema.optional(BotAutomationThreadMode),
  targetThreadId: Schema.optional(ThreadId),
  wait: Schema.optional(Schema.Boolean),
});
export type BotAutomationSendInput = typeof BotAutomationSendInput.Type;

export const BotAutomationSendResult = Schema.Struct({
  delivery: BotAutomationDelivery,
  deduplicated: Schema.Boolean,
});
export type BotAutomationSendResult = typeof BotAutomationSendResult.Type;

export const BotChannelKind = Schema.Literals(["telegram"]);
export type BotChannelKind = typeof BotChannelKind.Type;

export const BotChannelPairingStatus = Schema.Literals(["pending", "approved", "revoked"]);
export type BotChannelPairingStatus = typeof BotChannelPairingStatus.Type;

export const BotChannelBinding = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  botId: BotId,
  channelKind: BotChannelKind,
  externalPeerId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  externalChatId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  displayName: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  pairingStatus: BotChannelPairingStatus,
  pairingCodeHint: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotChannelBinding = typeof BotChannelBinding.Type;

export const BotInstructionProposalTarget = Schema.Literals(["identity", "memory", "playbook"]);
export type BotInstructionProposalTarget = typeof BotInstructionProposalTarget.Type;

export const BotInstructionProposalStatus = Schema.Literals(["pending", "applied", "rejected"]);
export type BotInstructionProposalStatus = typeof BotInstructionProposalStatus.Type;

export const BotInstructionProposal = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  botId: BotId,
  targetKind: BotInstructionProposalTarget,
  targetPath: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  rationale: Schema.String.check(Schema.isMaxLength(2_000)),
  proposedContent: Schema.String.check(Schema.isMaxLength(131_072)),
  baseSha256: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
  status: BotInstructionProposalStatus,
  createdAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type BotInstructionProposal = typeof BotInstructionProposal.Type;

export const BotTodayTopic = Schema.Literals(["approvals", "bots", "prs", "routines"]);
export type BotTodayTopic = typeof BotTodayTopic.Type;

export const BotTodayOverrideState = Schema.Literals(["pinned", "snoozed"]);
export type BotTodayOverrideState = typeof BotTodayOverrideState.Type;

export const BotTodayItem = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  topic: BotTodayTopic,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
  detail: Schema.NullOr(Schema.String),
  botId: Schema.NullOr(BotId),
  threadId: Schema.NullOr(ThreadId),
  inboxItemId: Schema.NullOr(BotInboxItemId),
  priorityScore: Schema.Number,
  pinned: Schema.Boolean,
  snoozedUntil: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
});
export type BotTodayItem = typeof BotTodayItem.Type;

export const BotTodayDigestResult = Schema.Struct({
  items: Schema.Array(BotTodayItem),
  snoozedItems: Schema.optional(Schema.Array(BotTodayItem)),
  totalPendingCount: NonNegativeInt,
  snoozedCount: NonNegativeInt,
});
export type BotTodayDigestResult = typeof BotTodayDigestResult.Type;

export const BotRoutineMetadata = Schema.Struct({
  deliveryMode: BotRoutineDeliveryMode,
  notificationMode: BotNotificationMode,
  endsAt: Schema.NullOr(IsoDateTime),
  escalateAfterSeconds: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 86_400 })),
  ),
});
export type BotRoutineMetadata = typeof BotRoutineMetadata.Type;

export const BOT_CHANNEL_PAIRING_CODE_HINT_LEN = 2;
export const BOT_TODAY_TOP_LIMIT = 3;
export const BOT_MAX_SMART_ROUTES_PER_HOUR = 3;
