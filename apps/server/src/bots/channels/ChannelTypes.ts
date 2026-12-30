import { BotInboxItemId } from "@t3tools/contracts/baseSchemas";
import type { BotChannelKind } from "@t3tools/contracts/botAutomation";
import type { BotInboxItem } from "@t3tools/contracts/bots";
import * as Schema from "effect/Schema";

export type ChannelChatType = "private" | "group" | "supergroup" | "channel";

export interface InboundChannelMessage {
  readonly channelKind: BotChannelKind;
  readonly updateId: string;
  readonly externalPeerId: string;
  readonly externalChatId: string;
  readonly displayName: string | null;
  readonly text: string;
  readonly chatType: ChannelChatType;
  readonly replyToMessageId?: string | undefined;
  readonly isMentionOrReply?: boolean | undefined;
}

export interface InboundCallbackAction {
  readonly channelKind: BotChannelKind;
  readonly updateId: string;
  readonly callbackId: string;
  readonly externalPeerId: string;
  readonly externalChatId: string;
  readonly action: "approve" | "decline" | "option";
  readonly inboxItemId: BotInboxItemId;
  readonly optionIndex?: number | undefined;
}

export interface ChannelInteractiveButton {
  readonly label: string;
  readonly callbackData: string;
}

export interface ChannelWebhookResult {
  readonly ok: boolean;
  readonly status: "accepted" | "deduplicated" | "pairing_required" | "ignored" | "pong";
  readonly pairingCodeHint?: string | undefined;
  readonly challenge?: string | undefined;
  readonly type?: number | undefined;
}

const CALLBACK_PREFIX = "mncode";
const MAX_CALLBACK_BYTES = 64;

export function encodeChannelCallbackData(
  action: "approve" | "decline" | "option",
  inboxItemId: BotInboxItemId,
  optionIndex?: number,
): string | null {
  const raw =
    action === "option" && optionIndex !== undefined
      ? `${CALLBACK_PREFIX}:opt:${inboxItemId}:${optionIndex}`
      : `${CALLBACK_PREFIX}:${action}:${inboxItemId}`;
  return new TextEncoder().encode(raw).byteLength <= MAX_CALLBACK_BYTES ? raw : null;
}

export function decodeChannelCallbackData(raw: string | undefined):
  | { readonly action: "approve" | "decline"; readonly inboxItemId: BotInboxItemId }
  | {
      readonly action: "option";
      readonly inboxItemId: BotInboxItemId;
      readonly optionIndex: number;
    }
  | null {
  if (!raw || new TextEncoder().encode(raw).byteLength > MAX_CALLBACK_BYTES) return null;
  const parts = raw.split(":");
  if (parts[0] !== CALLBACK_PREFIX) return null;
  if ((parts[1] === "approve" || parts[1] === "decline") && parts.length === 3 && parts[2]) {
    return { action: parts[1], inboxItemId: BotInboxItemId.make(parts[2]) };
  }
  if (parts[1] === "opt" && parts.length === 4 && parts[2] && parts[3] !== undefined) {
    const optionIndex = Number.parseInt(parts[3], 10);
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex > 99) return null;
    return { action: "option", inboxItemId: BotInboxItemId.make(parts[2]), optionIndex };
  }
  return null;
}

export function chunkChannelText(text: string, maxChars: number): ReadonlyArray<string> {
  const trimmed = text.trim();
  if (trimmed.length === 0) return [];
  if (trimmed.length <= maxChars) return [trimmed];
  const chunks: Array<string> = [];
  let remaining = trimmed;
  while (remaining.length > maxChars) {
    const slice = remaining.slice(0, maxChars);
    const splitAt = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf(" "));
    const cut = splitAt > maxChars * 0.4 ? splitAt : maxChars;
    chunks.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

const InboxQuestionsJson = Schema.fromJsonString(
  Schema.Struct({
    questions: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          options: Schema.optional(Schema.Array(Schema.Struct({ label: Schema.String }))),
        }),
      ),
    ),
  }),
);
const decodeInboxQuestionsJson = Schema.decodeUnknownOption(InboxQuestionsJson);

export function buildInboxButtons(item: BotInboxItem): ReadonlyArray<ChannelInteractiveButton> {
  if (item.kind === "permission_approval") {
    const approve = encodeChannelCallbackData("approve", item.id);
    const decline = encodeChannelCallbackData("decline", item.id);
    const buttons: Array<ChannelInteractiveButton> = [];
    if (approve !== null) buttons.push({ label: "Approve", callbackData: approve });
    if (decline !== null) buttons.push({ label: "Decline", callbackData: decline });
    return buttons;
  }
  if (item.kind === "user_question" && item.payloadJson !== null) {
    const parsed = decodeInboxQuestionsJson(item.payloadJson);
    const first = parsed._tag === "Some" ? parsed.value.questions?.[0] : undefined;
    const options = first?.options ?? [];
    const buttons: Array<ChannelInteractiveButton> = [];
    for (let i = 0; i < Math.min(options.length, 4); i++) {
      const data = encodeChannelCallbackData("option", item.id, i);
      const label = options[i]?.label.trim().slice(0, 32);
      if (data !== null && label) buttons.push({ label, callbackData: data });
    }
    return buttons;
  }
  return [];
}

export function resolveOptionAnswersFromInboxItem(
  item: BotInboxItem,
  optionIndex: number,
): Record<string, string> | undefined {
  if (item.payloadJson === null) return undefined;
  const parsed = decodeInboxQuestionsJson(item.payloadJson);
  const first = parsed._tag === "Some" ? parsed.value.questions?.[0] : undefined;
  const option = first?.options?.[optionIndex];
  if (!first || !option) return undefined;
  return { [first.id]: option.label };
}

export function consumeChannelSlidingWindow(
  buckets: Map<string, Array<number>>,
  key: string,
  nowMs: number,
  limit: number,
  windowMs = 60 * 60 * 1000,
): boolean {
  const cutoff = nowMs - windowMs;
  const existing = buckets.get(key);
  const active = existing === undefined ? [] : existing.filter((ts) => ts > cutoff);
  if (active.length >= limit) {
    buckets.set(key, active);
    return false;
  }
  active.push(nowMs);
  buckets.delete(key);
  buckets.set(key, active);
  if (buckets.size > 500) {
    const oldest = buckets.keys().next().value;
    if (oldest !== undefined) buckets.delete(oldest);
  }
  return true;
}
