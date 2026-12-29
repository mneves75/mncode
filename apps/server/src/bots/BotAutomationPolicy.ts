// oxlint-disable-next-line effecttsgo/node-builtin-import -- constant-time HMAC/secret verification requires timingSafeEqual and sha256.
import * as NodeCrypto from "node:crypto";

import type { BotId } from "@t3tools/contracts/baseSchemas";
import type {
  BotChannelKind,
  BotNotificationMode,
  BotQuietHours,
} from "@t3tools/contracts/botAutomation";

const WORD_SPLIT_RE = /[\s,.;:!?/\\()[\]{}"'`~@#$%^&*+=|<>-]+/u;
const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "have",
  "your",
  "are",
  "not",
  "but",
  "can",
  "will",
  "into",
  "about",
  "como",
  "para",
  "com",
  "que",
  "uma",
  "por",
]);

export interface PushNotificationEvaluationInput {
  readonly bot: {
    readonly notificationMode?: BotNotificationMode | undefined;
    readonly quietHours?: BotQuietHours | null | undefined;
  };
  readonly routineMode: BotNotificationMode | undefined;
  readonly isUrgentApproval: boolean;
  readonly now: Date;
}

function localHourInTimezone(date: Date, timeZone: string): number {
  try {
    const formatted = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      hour12: false,
    }).format(date);
    const parsed = Number.parseInt(formatted, 10);
    return Number.isFinite(parsed) ? parsed % 24 : date.getUTCHours();
  } catch {
    return date.getUTCHours();
  }
}

function isWithinQuietHours(quietHours: BotQuietHours, now: Date): boolean {
  if (!quietHours.enabled || quietHours.startHour === quietHours.endHour) return false;
  const hour = localHourInTimezone(now, quietHours.timezone);
  if (quietHours.startHour < quietHours.endHour) {
    return hour >= quietHours.startHour && hour < quietHours.endHour;
  }
  return hour >= quietHours.startHour || hour < quietHours.endHour;
}

export function shouldSendPushNotification(input: PushNotificationEvaluationInput): boolean {
  const botMode = input.bot.notificationMode ?? "inbox_only";
  if (botMode === "silent" || input.routineMode === "silent") return false;
  const effectiveMode = input.routineMode ?? botMode;
  if (effectiveMode !== "push") return false;
  if (input.isUrgentApproval) return true;
  if (input.bot.quietHours && isWithinQuietHours(input.bot.quietHours, input.now)) {
    return false;
  }
  return true;
}

export interface SmartRouteCandidate {
  readonly id: BotId;
  readonly handle: string;
  readonly name: string;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly rolePrompt: string;
  readonly archivedAt: string | null;
}

function tokenizeKeywords(text: string): ReadonlySet<string> {
  const tokens = new Set<string>();
  for (const part of text.toLowerCase().split(WORD_SPLIT_RE)) {
    if (part.length >= 3 && !STOP_WORDS.has(part)) tokens.add(part);
  }
  return tokens;
}

export function selectSmartRouteTarget(input: {
  readonly text: string;
  readonly sourceBotId: BotId;
  readonly allowlistHandles: ReadonlyArray<string>;
  readonly candidates: ReadonlyArray<SmartRouteCandidate>;
}): SmartRouteCandidate | null {
  if (input.allowlistHandles.length === 0) return null;
  const allowed = new Set(
    input.allowlistHandles.map((h) => h.trim().replace(/^@+/, "").toLowerCase()),
  );
  const messageTokens = tokenizeKeywords(input.text);
  if (messageTokens.size === 0) return null;

  let best: { readonly candidate: SmartRouteCandidate; readonly score: number } | null = null;
  for (const candidate of input.candidates) {
    if (candidate.archivedAt !== null || candidate.id === input.sourceBotId) continue;
    if (!allowed.has(candidate.handle.toLowerCase())) continue;
    const corpus = `${candidate.handle} ${candidate.name} ${candidate.title ?? ""} ${candidate.description ?? ""} ${candidate.rolePrompt}`;
    const candidateTokens = tokenizeKeywords(corpus);
    let score = 0;
    for (const token of messageTokens) {
      if (candidateTokens.has(token)) score += 1;
    }
    if (score < 2) continue;
    if (
      best === null ||
      score > best.score ||
      (score === best.score && candidate.handle.localeCompare(best.candidate.handle) < 0)
    ) {
      best = { candidate, score };
    }
  }
  return best?.candidate ?? null;
}

export function sha256Hex(value: string): string {
  return NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export const telegramSecretKeyFor = (botId: BotId, field: "botToken" | "webhookSecret") =>
  `bot:channel:telegram:${botId}:${field}`;

export const telegramSecretKeysForBot = (botId: BotId): readonly [string, string] => [
  telegramSecretKeyFor(botId, "botToken"),
  telegramSecretKeyFor(botId, "webhookSecret"),
];

export type ChannelSecretField =
  | "botToken"
  | "webhookSecret"
  | "signingSecret"
  | "phoneNumberId"
  | "verifyToken"
  | "applicationPublicKey"
  | "webhookUrl";

export const channelSecretKeyFor = (
  botId: BotId,
  channelKind: BotChannelKind,
  field: ChannelSecretField,
) => `bot:channel:${channelKind}:${botId}:${field}`;

const ALL_CHANNEL_SECRET_FIELDS: ReadonlyArray<ChannelSecretField> = [
  "botToken",
  "webhookSecret",
  "signingSecret",
  "phoneNumberId",
  "verifyToken",
  "applicationPublicKey",
  "webhookUrl",
];

const ALL_CHANNEL_KINDS: ReadonlyArray<BotChannelKind> = [
  "telegram",
  "whatsapp",
  "slack",
  "discord",
];

export const allChannelSecretKeysForBot = (botId: BotId): ReadonlyArray<string> =>
  ALL_CHANNEL_KINDS.flatMap((kind) =>
    ALL_CHANNEL_SECRET_FIELDS.map((field) => channelSecretKeyFor(botId, kind, field)),
  );

export function verifySharedSecretConstantTime(
  provided: string | undefined,
  expected: string | undefined,
): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return NodeCrypto.timingSafeEqual(a, b);
}
