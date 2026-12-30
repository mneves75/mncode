import {
  botAvatarInitials,
  botAvatarTintHex,
  filterSidebarThreadsExcludingBots,
  findHatchBot,
  isBotConflictError,
  isProtectedBotMemoryFile,
  isValidBotHandle,
  isValidBotRoutineTime,
  normalizePlaybookSlug,
  normalizeTopicFilePath,
  resolveBotDisplayStatus,
  suggestBotHandle,
  type BotDisplayStatus,
} from "@t3tools/client-runtime/state/bots";
import { BotId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotRoutineSummary, BotSummary } from "@t3tools/contracts/bots";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { msg, type Msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export {
  botAvatarInitials,
  botAvatarTintHex,
  filterSidebarThreadsExcludingBots,
  findHatchBot,
  isBotConflictError,
  isProtectedBotMemoryFile,
  isValidBotHandle,
  isValidBotRoutineTime,
  normalizePlaybookSlug,
  normalizeTopicFilePath,
  resolveBotDisplayStatus,
  suggestBotHandle,
  type BotDisplayStatus,
};

export interface BotDetailRouteParams {
  readonly environmentId?: string | ReadonlyArray<string>;
  readonly botId?: string | ReadonlyArray<string>;
}

export interface BotEditorRouteParams {
  readonly environmentId?: string | ReadonlyArray<string>;
  readonly botId?: string | ReadonlyArray<string>;
}

function firstRouteParam(value: string | ReadonlyArray<string> | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseBotDetailRouteParams(params: BotDetailRouteParams | undefined): {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
} | null {
  const environmentId = firstRouteParam(params?.environmentId);
  const botId = firstRouteParam(params?.botId);
  if (environmentId === null || botId === null) return null;
  return {
    environmentId: EnvironmentId.make(environmentId),
    botId: BotId.make(botId),
  };
}

export function parseBotEditorRouteParams(params: BotEditorRouteParams | undefined): {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId | null;
  readonly hasInvalidBotId: boolean;
} | null {
  const environmentId = firstRouteParam(params?.environmentId);
  if (environmentId === null) return null;
  const hasBotIdParam = params?.botId !== undefined;
  const botId = firstRouteParam(params?.botId);
  if (hasBotIdParam && botId === null) {
    return {
      environmentId: EnvironmentId.make(environmentId),
      botId: null,
      hasInvalidBotId: true,
    };
  }
  return {
    environmentId: EnvironmentId.make(environmentId),
    botId: botId !== null ? BotId.make(botId) : null,
    hasInvalidBotId: false,
  };
}

export type BotListFilter = "active" | "archived";

export type BotDetailSection =
  | "threads"
  | "memory"
  | "playbooks"
  | "routines"
  | "apps"
  | "handoffs"
  | "settings";

export const BOT_DETAIL_SECTIONS: ReadonlyArray<{
  readonly id: BotDetailSection;
  readonly label: string;
}> = [
  { id: "threads", label: msg("Threads") },
  { id: "memory", label: msg("Memory") },
  { id: "playbooks", label: msg("Playbooks") },
  { id: "routines", label: msg("Routines") },
  { id: "apps", label: msg("Apps") },
  { id: "handoffs", label: msg("Handoffs") },
  { id: "settings", label: msg("Settings") },
];

export const BOT_STATUS_LABELS: Readonly<Record<BotDisplayStatus, string | Msg>> = {
  idle: msg({ context: "bot status when waiting" })`Idle`,
  working: msg({ context: "bot status when running a turn" })`Working`,
  needs_approval: msg({ context: "bot status awaiting approval" })`Needs approval`,
  needs_input: msg({ context: "bot status awaiting user input" })`Needs input`,
  error: msg({ context: "bot status after an error" })`Error`,
  archived: msg({ context: "bot status when archived" })`Archived`,
};

export const BOT_STATUS_DOT_CLASSES: Readonly<Record<BotDisplayStatus, string>> = {
  idle: "bg-foreground-muted",
  working: "bg-primary",
  needs_approval: "bg-warning",
  needs_input: "bg-warning",
  error: "bg-danger",
  archived: "bg-foreground-tertiary",
};

export const BOT_RUNTIME_MODE_OPTIONS: ReadonlyArray<{
  readonly value: "default" | RuntimeMode;
  readonly label: string;
}> = [
  { value: "default", label: msg("Server default") },
  { value: "full-access", label: msg("Full access") },
  { value: "approval-required", label: msg("Approval") },
];

export function scopedBotKey(environmentId: EnvironmentId | string, botId: BotId | string): string {
  return `${String(environmentId)}:${String(botId)}`;
}

export function selectedBotKey(state: {
  readonly routes: ReadonlyArray<{ readonly name: string; readonly params?: object }>;
  readonly index: number;
}): string | null {
  const active = state.routes[state.index];
  if (!active || active.name !== "BotDetail") return null;
  const parsed = parseBotDetailRouteParams(active.params as BotDetailRouteParams | undefined);
  return parsed ? scopedBotKey(parsed.environmentId, parsed.botId) : null;
}

export function filterBotsList(
  bots: ReadonlyArray<BotSummary>,
  options: {
    readonly filter: BotListFilter;
    readonly query: string;
  },
): ReadonlyArray<BotSummary> {
  const normalizedQuery = options.query.trim().toLowerCase().replace(/^@+/, "");
  return bots.filter((bot) => {
    const isArchived = bot.archivedAt !== null;
    if (options.filter === "active" && isArchived) return false;
    if (options.filter === "archived" && !isArchived) return false;
    if (normalizedQuery.length === 0) return true;
    return (
      bot.name.toLowerCase().includes(normalizedQuery) ||
      bot.handle.toLowerCase().includes(normalizedQuery) ||
      (bot.title?.toLowerCase().includes(normalizedQuery) ?? false) ||
      (bot.description?.toLowerCase().includes(normalizedQuery) ?? false)
    );
  });
}

export function formatBotRoutineSchedule(
  routine: BotRoutineSummary,
  resolve: MessageResolver,
): string {
  const { schedule } = routine.task;
  switch (schedule.type) {
    case "webhook":
      return resolve(msg("On webhook"));
    case "once": {
      const date = new Date(schedule.runAt);
      return Number.isNaN(date.getTime())
        ? resolve(msg("Once"))
        : resolve(
            msg`Once · ${{
              when: date.toLocaleString([], {
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              }),
            }}`,
          );
    }
    case "interval": {
      const minutes = Math.max(1, Math.round(schedule.everyMs / 60_000));
      if (minutes < 60) {
        return resolve(msg`Every ${{ minutes: String(minutes) }}m`);
      }
      const hours = Math.round(minutes / 60);
      return resolve(msg`Every ${{ hours: String(hours) }}h`);
    }
    case "fixed_time":
      return resolve(msg`Daily at ${{ time: schedule.timeOfDay }}`);
  }
}
