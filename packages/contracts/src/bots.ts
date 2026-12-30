import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  BotHandoffId,
  BotId,
  BotInboxItemId,
  BotPlaybookId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import {
  BotChannelBinding,
  BotChannelKind,
  BotInstructionProposal,
  BotInstructionProposalStatus,
  BotInstructionProposalTarget,
  BotNotificationMode,
  BotQuietHours,
  BotRoom,
  BotRoutineDeliveryMode,
  BotTodayDigestResult,
  BotTodayOverrideState,
  BotTodayTopic,
  BotWorkItem,
} from "./botAutomation.ts";
import { ModelSelection } from "./modelSelection.ts";
import { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "./orchestrationV2.ts";
import {
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  RuntimeMode,
} from "./providerPolicy.ts";
import { ScheduledTask, ScheduledTaskUpsertSchedule } from "./scheduledTask.ts";

export const BOT_MENTION_KIND = "mncode-bot";
export const BOT_MAX_HANDOFF_DEPTH = 4;
export const BOT_DEFAULT_MAX_AUTONOMOUS_RUNS_PER_HOUR = 30;
export const BOT_MAX_MEMORY_FILE_BYTES = 131_072;
export const BOT_MAX_LIST_LIMIT = 500;

export const BOT_HANDLE_PATTERN = /^[a-z0-9][a-z0-9-_]{0,31}$/;
export const BotHandle = TrimmedNonEmptyString.check(Schema.isPattern(BOT_HANDLE_PATTERN));
export type BotHandle = typeof BotHandle.Type;

const BOT_SLUG_PATTERN = /^[a-z0-9][a-z0-9-_]{0,63}$/;
export const BotSlug = TrimmedNonEmptyString.check(Schema.isPattern(BOT_SLUG_PATTERN));
export type BotSlug = typeof BotSlug.Type;

const Sha256Hex = TrimmedNonEmptyString.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const BotName = TrimmedNonEmptyString.check(Schema.isMaxLength(100));
const BotTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(160));
const BotDescription = Schema.String.check(Schema.isMaxLength(2_000));
const BotRolePrompt = Schema.String.check(Schema.isMaxLength(BOT_MAX_MEMORY_FILE_BYTES));
const BotMemoryContent = Schema.String.check(Schema.isMaxLength(BOT_MAX_MEMORY_FILE_BYTES));
const BotPromptText = TrimmedNonEmptyString.check(Schema.isMaxLength(65_536));
const BotIdentifierItem = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const BotBrowserProfile = Schema.String.check(Schema.isMaxLength(128));
const BotListLimit = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: BOT_MAX_LIST_LIMIT }),
);

export const BotAvatar = Schema.Struct({
  kind: Schema.Literals(["icon", "emoji", "monogram"]),
  value: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  color: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type BotAvatar = typeof BotAvatar.Type;

export const BotLifecycleStatus = Schema.Literals(["active", "archived"]);
export type BotLifecycleStatus = typeof BotLifecycleStatus.Type;

export const BotActivityStatus = Schema.Literals([
  "idle",
  "working",
  "needs_approval",
  "needs_input",
  "error",
]);
export type BotActivityStatus = typeof BotActivityStatus.Type;

export const BotProvenance = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("user"),
    createdAt: IsoDateTime,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread"),
    threadId: ThreadId,
    threadTitle: Schema.String,
    createdAt: IsoDateTime,
  }),
  Schema.Struct({
    kind: Schema.Literal("bot"),
    botId: BotId,
    handle: BotHandle,
    threadId: ThreadId,
    threadTitle: Schema.String,
    createdAt: IsoDateTime,
  }),
]);
export type BotProvenance = typeof BotProvenance.Type;

export const BotTemplate = Schema.Literal("hatch");
export type BotTemplate = typeof BotTemplate.Type;

export const BotRecord = Schema.Struct({
  id: BotId,
  name: BotName,
  handle: BotHandle,
  title: Schema.optional(BotTitle),
  description: Schema.optional(Schema.String),
  rolePrompt: Schema.String,
  identityHash: Sha256Hex,
  avatar: BotAvatar,
  preferredModelSelection: Schema.NullOr(ModelSelection),
  defaultRuntimeMode: Schema.NullOr(RuntimeMode),
  assignedProjectIds: Schema.Array(ProjectId),
  skillNames: Schema.Array(TrimmedNonEmptyString),
  connectedAppIds: Schema.Array(TrimmedNonEmptyString),
  browserProfileId: Schema.NullOr(Schema.String),
  mainThreadId: Schema.NullOr(ThreadId),
  memoryRoot: Schema.String,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
  provenance: Schema.optional(BotProvenance),
  canCreateBots: Schema.optional(Schema.Boolean),
  template: Schema.optional(BotTemplate),
  notificationMode: Schema.optional(BotNotificationMode),
  quietHours: Schema.optional(Schema.NullOr(BotQuietHours)),
  allowSmartRouting: Schema.optional(Schema.Boolean),
  smartRouteParticipants: Schema.optional(Schema.Array(BotHandle)),
  freezePromptPrefix: Schema.optional(Schema.Boolean),
  useWorkerAgents: Schema.optional(Schema.NullOr(Schema.Boolean)),
  trackTasksAndQuestions: Schema.optional(Schema.NullOr(Schema.Boolean)),
});
export type BotRecord = typeof BotRecord.Type;

export const BotLiveState = Schema.Struct({
  activity: BotActivityStatus,
  pendingApprovalsCount: NonNegativeInt,
  pendingQuestionsCount: NonNegativeInt,
  activeThreadsCount: NonNegativeInt,
  unreadCount: NonNegativeInt,
  identityDrift: Schema.Boolean,
});
export type BotLiveState = typeof BotLiveState.Type;

/** Compact wire projection streamed by `bots.subscribe` to keep shell transfer budgets small. */
export const BotSummary = Schema.Struct({
  id: BotId,
  name: BotName,
  handle: BotHandle,
  title: Schema.optional(BotTitle),
  description: Schema.optional(Schema.String),
  avatar: BotAvatar,
  preferredModelSelection: Schema.NullOr(ModelSelection),
  defaultRuntimeMode: Schema.NullOr(RuntimeMode),
  assignedProjectIds: Schema.Array(ProjectId),
  skillNames: Schema.Array(TrimmedNonEmptyString),
  connectedAppIds: Schema.Array(TrimmedNonEmptyString),
  browserProfileId: Schema.NullOr(Schema.String),
  mainThreadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
  canCreateBots: Schema.optional(Schema.Boolean),
  template: Schema.optional(BotTemplate),
  notificationMode: Schema.optional(BotNotificationMode),
  quietHours: Schema.optional(Schema.NullOr(BotQuietHours)),
  allowSmartRouting: Schema.optional(Schema.Boolean),
  smartRouteParticipants: Schema.optional(Schema.Array(BotHandle)),
  freezePromptPrefix: Schema.optional(Schema.Boolean),
  useWorkerAgents: Schema.optional(Schema.NullOr(Schema.Boolean)),
  trackTasksAndQuestions: Schema.optional(Schema.NullOr(Schema.Boolean)),
  handoffRevision: Schema.optional(NonNegativeInt),
  ...BotLiveState.fields,
});
export type BotSummary = typeof BotSummary.Type;

export const BotWithLiveState = Schema.Struct({
  ...BotRecord.fields,
  ...BotLiveState.fields,
});
export type BotWithLiveState = typeof BotWithLiveState.Type;

export const BotInboxItemKind = Schema.Literals([
  "permission_approval",
  "user_question",
  "pr_update",
  "run_completed",
  "run_failed",
  "handoff",
  "mention",
]);
export type BotInboxItemKind = typeof BotInboxItemKind.Type;

export const BotInboxItemStatus = Schema.Literals(["pending", "resolved", "dismissed", "expired"]);
export type BotInboxItemStatus = typeof BotInboxItemStatus.Type;

export const BotInboxItem = Schema.Struct({
  id: BotInboxItemId,
  botId: BotId,
  kind: BotInboxItemKind,
  status: BotInboxItemStatus,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  runtimeRequestId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  turnItemId: Schema.NullOr(Schema.String),
  handoffId: Schema.NullOr(BotHandoffId),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
  summary: Schema.NullOr(Schema.String),
  payloadJson: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type BotInboxItem = typeof BotInboxItem.Type;

export const BotHandoffStatus = Schema.Literals([
  "pending",
  "working",
  "completed",
  "failed",
  "cancelled",
]);
export type BotHandoffStatus = typeof BotHandoffStatus.Type;

export const BotHandoff = Schema.Struct({
  id: BotHandoffId,
  fromBotId: BotId,
  toBotId: BotId,
  sourceThreadId: ThreadId,
  targetThreadId: Schema.NullOr(ThreadId),
  rootHandoffId: Schema.NullOr(BotHandoffId),
  status: BotHandoffStatus,
  depth: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: BOT_MAX_HANDOFF_DEPTH })),
  prompt: TrimmedNonEmptyString,
  summary: Schema.NullOr(Schema.String),
  targetMessageId: Schema.NullOr(MessageId),
  targetRunId: Schema.NullOr(RunId),
  /** A bot asked for it itself and still waits for the result in `sourceThreadId`. */
  wakesSource: Schema.optional(Schema.Literal(true)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
});
export type BotHandoff = typeof BotHandoff.Type;

export const BotMemoryFileKind = Schema.Literals(["identity", "memory", "topic", "playbook"]);
export type BotMemoryFileKind = typeof BotMemoryFileKind.Type;

export const BotMemoryFile = Schema.Struct({
  relativePath: TrimmedNonEmptyString,
  kind: BotMemoryFileKind,
  content: Schema.String,
  sha256: Sha256Hex,
  byteLength: NonNegativeInt,
  updatedAt: IsoDateTime,
});
export type BotMemoryFile = typeof BotMemoryFile.Type;

export const BotPlaybook = Schema.Struct({
  id: BotPlaybookId,
  slug: BotSlug,
  relativePath: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  description: Schema.NullOr(Schema.String),
  content: Schema.String,
  sha256: Sha256Hex,
  updatedAt: IsoDateTime,
});
export type BotPlaybook = typeof BotPlaybook.Type;

export const BotThreadKind = Schema.Literals(["main", "managed", "routine", "handoff"]);
export type BotThreadKind = typeof BotThreadKind.Type;

export const BotManagedThreadLink = Schema.Struct({
  threadId: ThreadId,
  botId: BotId,
  kind: BotThreadKind,
  parentThreadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
});
export type BotManagedThreadLink = typeof BotManagedThreadLink.Type;

export const BotConnectedAppCategory = Schema.Literals([
  "email",
  "messaging",
  "developer",
  "documents",
  "project_management",
  "calendar",
  "integration",
  "custom",
]);
export type BotConnectedAppCategory = typeof BotConnectedAppCategory.Type;

export const BotConnectedAppAuthKind = Schema.Literals(["builtin", "mcp", "composio"]);
export type BotConnectedAppAuthKind = typeof BotConnectedAppAuthKind.Type;

export const BotConnectedAppStatus = Schema.Literals(["connected", "available", "needs_config"]);
export type BotConnectedAppStatus = typeof BotConnectedAppStatus.Type;

export const BotConnectedAppScope = Schema.Literals(["read", "write"]);
export type BotConnectedAppScope = typeof BotConnectedAppScope.Type;

export const BotConnectedAppCatalogEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  category: BotConnectedAppCategory,
  description: Schema.String,
  icon: TrimmedNonEmptyString,
  authKind: BotConnectedAppAuthKind,
  status: BotConnectedAppStatus,
  defaultScope: BotConnectedAppScope,
  setupHint: Schema.String,
  mcpUrl: Schema.NullOr(Schema.String),
  hasSecret: Schema.Boolean,
});
export type BotConnectedAppCatalogEntry = typeof BotConnectedAppCatalogEntry.Type;

export const BotConnectedAppSetupEnvVar = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.String,
  required: Schema.Boolean,
  secret: Schema.Boolean,
});
export type BotConnectedAppSetupEnvVar = typeof BotConnectedAppSetupEnvVar.Type;

export const BotConnectedAppSetupRecipe = Schema.Struct({
  appId: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  authKind: BotConnectedAppAuthKind,
  summary: Schema.String,
  steps: Schema.Array(Schema.String),
  envVars: Schema.Array(BotConnectedAppSetupEnvVar),
  docsUrl: Schema.optional(Schema.String),
});
export type BotConnectedAppSetupRecipe = typeof BotConnectedAppSetupRecipe.Type;

export const BotGlobalSettings = Schema.Struct({
  maxAutonomousRunsPerHour: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
  silentNoUpdateEnabled: Schema.Boolean,
  defaultUseWorkerAgents: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  defaultTrackTasksAndQuestions: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
});
export type BotGlobalSettings = typeof BotGlobalSettings.Type;

export interface ResolvedBotExecutionControls {
  readonly useWorkerAgents: boolean;
  readonly trackTasksAndQuestions: boolean;
  readonly useWorkerAgentsSource: "bot" | "global";
  readonly trackTasksAndQuestionsSource: "bot" | "global";
}

export function resolveBotExecutionControls(
  bot: Pick<BotRecord, "useWorkerAgents" | "trackTasksAndQuestions">,
  settings?: Pick<
    BotGlobalSettings,
    "defaultUseWorkerAgents" | "defaultTrackTasksAndQuestions"
  > | null,
): ResolvedBotExecutionControls {
  const globalWorkers = settings?.defaultUseWorkerAgents ?? true;
  const globalTasks = settings?.defaultTrackTasksAndQuestions ?? true;
  const hasBotWorkers = typeof bot.useWorkerAgents === "boolean";
  const hasBotTasks = typeof bot.trackTasksAndQuestions === "boolean";
  return {
    useWorkerAgents: hasBotWorkers ? bot.useWorkerAgents! : globalWorkers,
    trackTasksAndQuestions: hasBotTasks ? bot.trackTasksAndQuestions! : globalTasks,
    useWorkerAgentsSource: hasBotWorkers ? "bot" : "global",
    trackTasksAndQuestionsSource: hasBotTasks ? "bot" : "global",
  };
}

export const BotOperationErrorCode = Schema.Literals([
  "not_found",
  "conflict",
  "invalid_request",
  "policy_denied",
  "rate_limited",
  "io_error",
  "internal_error",
]);
export type BotOperationErrorCode = typeof BotOperationErrorCode.Type;

export class BotOperationError extends Schema.TaggedError<BotOperationError>()(
  "BotOperationError",
  {
    code: Schema.optional(BotOperationErrorCode),
    message: TrimmedNonEmptyString,
  },
) {}

export const BotListInput = Schema.Struct({
  includeArchived: Schema.optional(Schema.Boolean),
});
export type BotListInput = typeof BotListInput.Type;

export const BotListResult = Schema.Struct({
  bots: Schema.Array(BotSummary),
});
export type BotListResult = typeof BotListResult.Type;

export const BotGetInput = Schema.Struct({
  botId: BotId,
});
export type BotGetInput = typeof BotGetInput.Type;

export const BotGetResult = Schema.Struct({
  bot: BotWithLiveState,
});
export type BotGetResult = typeof BotGetResult.Type;

export const BotCreateInput = Schema.Struct({
  name: BotName,
  handle: Schema.optional(BotHandle),
  title: Schema.optional(BotTitle),
  description: Schema.optional(BotDescription),
  rolePrompt: BotRolePrompt,
  avatar: Schema.optional(BotAvatar),
  preferredModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  defaultRuntimeMode: Schema.optional(Schema.NullOr(RuntimeMode)),
  assignedProjectIds: Schema.optional(
    Schema.Array(ProjectId).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  skillNames: Schema.optional(
    Schema.Array(BotIdentifierItem).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  connectedAppIds: Schema.optional(
    Schema.Array(BotIdentifierItem).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  browserProfileId: Schema.optional(Schema.NullOr(BotBrowserProfile)),
  canCreateBots: Schema.optional(Schema.Boolean),
  template: Schema.optional(BotTemplate),
  notificationMode: Schema.optional(BotNotificationMode),
  quietHours: Schema.optional(Schema.NullOr(BotQuietHours)),
  allowSmartRouting: Schema.optional(Schema.Boolean),
  smartRouteParticipants: Schema.optional(
    Schema.Array(BotHandle).pipe(Schema.check(Schema.isMaxLength(20))),
  ),
  freezePromptPrefix: Schema.optional(Schema.Boolean),
  useWorkerAgents: Schema.optional(Schema.NullOr(Schema.Boolean)),
  trackTasksAndQuestions: Schema.optional(Schema.NullOr(Schema.Boolean)),
});
export type BotCreateInput = typeof BotCreateInput.Type;

export const BotUpdateInput = Schema.Struct({
  botId: BotId,
  name: Schema.optional(BotName),
  handle: Schema.optional(BotHandle),
  title: Schema.optional(Schema.NullOr(BotTitle)),
  description: Schema.optional(Schema.NullOr(BotDescription)),
  rolePrompt: Schema.optional(BotRolePrompt),
  avatar: Schema.optional(BotAvatar),
  preferredModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  defaultRuntimeMode: Schema.optional(Schema.NullOr(RuntimeMode)),
  assignedProjectIds: Schema.optional(
    Schema.Array(ProjectId).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  skillNames: Schema.optional(
    Schema.Array(BotIdentifierItem).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  connectedAppIds: Schema.optional(
    Schema.Array(BotIdentifierItem).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  browserProfileId: Schema.optional(Schema.NullOr(BotBrowserProfile)),
  archived: Schema.optional(Schema.Boolean),
  canCreateBots: Schema.optional(Schema.Boolean),
  notificationMode: Schema.optional(BotNotificationMode),
  quietHours: Schema.optional(Schema.NullOr(BotQuietHours)),
  allowSmartRouting: Schema.optional(Schema.Boolean),
  smartRouteParticipants: Schema.optional(
    Schema.Array(BotHandle).pipe(Schema.check(Schema.isMaxLength(20))),
  ),
  freezePromptPrefix: Schema.optional(Schema.Boolean),
  useWorkerAgents: Schema.optional(Schema.NullOr(Schema.Boolean)),
  trackTasksAndQuestions: Schema.optional(Schema.NullOr(Schema.Boolean)),
});
export type BotUpdateInput = typeof BotUpdateInput.Type;

export const BotMutationResult = Schema.Struct({
  bot: BotWithLiveState,
});
export type BotMutationResult = typeof BotMutationResult.Type;

export const BotDeleteInput = Schema.Struct({
  botId: BotId,
});
export type BotDeleteInput = typeof BotDeleteInput.Type;

export const BotDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type BotDeleteResult = typeof BotDeleteResult.Type;

export const BotEnsureMainThreadInput = Schema.Struct({
  botId: BotId,
  projectId: Schema.optional(ProjectId),
});
export type BotEnsureMainThreadInput = typeof BotEnsureMainThreadInput.Type;

export const BotEnsureMainThreadResult = Schema.Struct({
  bot: BotWithLiveState,
  threadId: ThreadId,
});
export type BotEnsureMainThreadResult = typeof BotEnsureMainThreadResult.Type;

export const BotInboxListInput = Schema.Struct({
  botId: BotId,
  status: Schema.optional(BotInboxItemStatus),
  limit: Schema.optional(BotListLimit),
});
export type BotInboxListInput = typeof BotInboxListInput.Type;

export const BotInboxListResult = Schema.Struct({
  items: Schema.Array(BotInboxItem),
});
export type BotInboxListResult = typeof BotInboxListResult.Type;

export const BotInboxRespondInput = Schema.Struct({
  botId: BotId,
  itemId: BotInboxItemId,
  decision: Schema.optional(ProviderApprovalDecision),
  answers: Schema.optional(ProviderUserInputAnswers),
});
export type BotInboxRespondInput = typeof BotInboxRespondInput.Type;

export const BotInboxDismissInput = Schema.Struct({
  botId: BotId,
  itemId: BotInboxItemId,
});
export type BotInboxDismissInput = typeof BotInboxDismissInput.Type;

export const BotInboxRespondResult = Schema.Struct({
  item: BotInboxItem,
});
export type BotInboxRespondResult = typeof BotInboxRespondResult.Type;

export const BotThreadsListInput = Schema.Struct({
  botId: BotId,
  limit: Schema.optional(BotListLimit),
});
export type BotThreadsListInput = typeof BotThreadsListInput.Type;

export const BotThreadsListResult = Schema.Struct({
  threads: Schema.Array(BotManagedThreadLink),
});
export type BotThreadsListResult = typeof BotThreadsListResult.Type;

export const BotThreadsLaunchInput = Schema.Struct({
  botId: BotId,
  projectId: Schema.optional(ProjectId),
  title: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  prompt: Schema.optional(BotPromptText),
  kind: Schema.optional(Schema.Literals(["managed", "routine", "handoff"])),
  playbookSlug: Schema.optional(BotSlug),
  parentThreadId: Schema.optional(ThreadId),
  workspaceStrategy: Schema.optional(OrchestrationV2ThreadLaunchWorkspaceStrategy),
});
export type BotThreadsLaunchInput = typeof BotThreadsLaunchInput.Type;

export const BotThreadsLaunchResult = Schema.Struct({
  threadId: ThreadId,
  link: BotManagedThreadLink,
});
export type BotThreadsLaunchResult = typeof BotThreadsLaunchResult.Type;

export const BotMemoryListInput = Schema.Struct({
  botId: BotId,
});
export type BotMemoryListInput = typeof BotMemoryListInput.Type;

export const BotMemoryListResult = Schema.Struct({
  files: Schema.Array(BotMemoryFile),
});
export type BotMemoryListResult = typeof BotMemoryListResult.Type;

export const BotMemoryReadInput = Schema.Struct({
  botId: BotId,
  relativePath: TrimmedNonEmptyString,
});
export type BotMemoryReadInput = typeof BotMemoryReadInput.Type;

export const BotMemoryReadResult = Schema.Struct({
  file: Schema.NullOr(BotMemoryFile),
});
export type BotMemoryReadResult = typeof BotMemoryReadResult.Type;

export const BotMemoryWriteInput = Schema.Struct({
  botId: BotId,
  relativePath: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  content: BotMemoryContent,
  expectedSha256: Schema.optional(Schema.NullOr(Sha256Hex)),
});
export type BotMemoryWriteInput = typeof BotMemoryWriteInput.Type;

export const BotMemoryWriteResult = Schema.Struct({
  file: BotMemoryFile,
});
export type BotMemoryWriteResult = typeof BotMemoryWriteResult.Type;

export const BotMemoryDeleteInput = Schema.Struct({
  botId: BotId,
  relativePath: TrimmedNonEmptyString,
});
export type BotMemoryDeleteInput = typeof BotMemoryDeleteInput.Type;

export const BotMemoryDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type BotMemoryDeleteResult = typeof BotMemoryDeleteResult.Type;

export const BotPlaybookListInput = Schema.Struct({
  botId: BotId,
});
export type BotPlaybookListInput = typeof BotPlaybookListInput.Type;

export const BotPlaybookListResult = Schema.Struct({
  playbooks: Schema.Array(BotPlaybook),
});
export type BotPlaybookListResult = typeof BotPlaybookListResult.Type;

export const BotPlaybookSaveInput = Schema.Struct({
  botId: BotId,
  slug: BotSlug,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  description: Schema.optional(Schema.NullOr(BotDescription)),
  content: BotMemoryContent,
  expectedSha256: Schema.optional(Schema.NullOr(Sha256Hex)),
});
export type BotPlaybookSaveInput = typeof BotPlaybookSaveInput.Type;

export const BotPlaybookSaveResult = Schema.Struct({
  playbook: BotPlaybook,
});
export type BotPlaybookSaveResult = typeof BotPlaybookSaveResult.Type;

export const BotPlaybookDeleteInput = Schema.Struct({
  botId: BotId,
  slug: BotSlug,
});
export type BotPlaybookDeleteInput = typeof BotPlaybookDeleteInput.Type;

export const BotPlaybookDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type BotPlaybookDeleteResult = typeof BotPlaybookDeleteResult.Type;

export const BotRoutineSummary = Schema.Struct({
  botId: BotId,
  scheduledTaskId: ScheduledTaskId,
  playbookSlug: Schema.NullOr(BotSlug),
  task: ScheduledTask,
  deliveryMode: Schema.optional(BotRoutineDeliveryMode),
  notificationMode: Schema.optional(BotNotificationMode),
  endsAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  escalateAfterSeconds: Schema.optional(
    Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 86_400 }))),
  ),
  gateScript: Schema.optional(Schema.NullOr(Schema.String)),
});
export type BotRoutineSummary = typeof BotRoutineSummary.Type;

export const BotRoutineListInput = Schema.Struct({
  botId: BotId,
});
export type BotRoutineListInput = typeof BotRoutineListInput.Type;

export const BotRoutineListResult = Schema.Struct({
  routines: Schema.Array(BotRoutineSummary),
});
export type BotRoutineListResult = typeof BotRoutineListResult.Type;

export const BotRoutineUpsertInput = Schema.Struct({
  botId: BotId,
  scheduledTaskId: Schema.optional(ScheduledTaskId),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  prompt: BotPromptText,
  projectId: ProjectId,
  schedule: ScheduledTaskUpsertSchedule,
  enabled: Schema.optional(Schema.Boolean),
  playbookSlug: Schema.optional(Schema.NullOr(BotSlug)),
  deliveryMode: Schema.optional(BotRoutineDeliveryMode),
  notificationMode: Schema.optional(BotNotificationMode),
  endsAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  escalateAfterSeconds: Schema.optional(
    Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 86_400 }))),
  ),
  gateScript: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type BotRoutineUpsertInput = typeof BotRoutineUpsertInput.Type;

export const BotRoutineUpsertResult = Schema.Struct({
  routine: BotRoutineSummary,
});
export type BotRoutineUpsertResult = typeof BotRoutineUpsertResult.Type;

export const BotRoutineDeleteInput = Schema.Struct({
  botId: BotId,
  scheduledTaskId: ScheduledTaskId,
});
export type BotRoutineDeleteInput = typeof BotRoutineDeleteInput.Type;

export const BotRoutineDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type BotRoutineDeleteResult = typeof BotRoutineDeleteResult.Type;

export const BotRoutineRunTestInput = Schema.Struct({
  botId: BotId,
  scheduledTaskId: ScheduledTaskId,
});
export type BotRoutineRunTestInput = typeof BotRoutineRunTestInput.Type;

export const BotRoutineRunTestResult = Schema.Struct({
  threadId: Schema.NullOr(ThreadId),
  dispatched: Schema.Boolean,
});
export type BotRoutineRunTestResult = typeof BotRoutineRunTestResult.Type;

export const BotHandoffListInput = Schema.Struct({
  botId: BotId,
  limit: Schema.optional(BotListLimit),
});
export type BotHandoffListInput = typeof BotHandoffListInput.Type;

export const BotHandoffListResult = Schema.Struct({
  handoffs: Schema.Array(BotHandoff),
});
export type BotHandoffListResult = typeof BotHandoffListResult.Type;

export const BotHandoffCreateInput = Schema.Struct({
  fromBotId: BotId,
  toBotIdOrHandle: BotIdentifierItem,
  sourceThreadId: ThreadId,
  prompt: BotPromptText,
  parentHandoffId: Schema.optional(BotHandoffId),
});
export type BotHandoffCreateInput = typeof BotHandoffCreateInput.Type;

export const BotHandoffCancelInput = Schema.Struct({
  handoffId: BotHandoffId,
  reason: Schema.optional(BotDescription),
});
export type BotHandoffCancelInput = typeof BotHandoffCancelInput.Type;

export const BotHandoffMutationResult = Schema.Struct({
  handoff: BotHandoff,
});
export type BotHandoffMutationResult = typeof BotHandoffMutationResult.Type;

export const BotConnectedAppsCatalogInput = Schema.Struct({});
export type BotConnectedAppsCatalogInput = typeof BotConnectedAppsCatalogInput.Type;

export const BotConnectedAppsCatalogResult = Schema.Struct({
  apps: Schema.Array(BotConnectedAppCatalogEntry),
});
export type BotConnectedAppsCatalogResult = typeof BotConnectedAppsCatalogResult.Type;

export const BotConnectedAppSetupRecipeInput = Schema.Struct({
  appId: TrimmedNonEmptyString,
});
export type BotConnectedAppSetupRecipeInput = typeof BotConnectedAppSetupRecipeInput.Type;

export const BotConnectedAppSetupRecipeResult = Schema.Struct({
  recipe: BotConnectedAppSetupRecipe,
});
export type BotConnectedAppSetupRecipeResult = typeof BotConnectedAppSetupRecipeResult.Type;

export const BotConnectedAppConfigureInput = Schema.Struct({
  appId: BotIdentifierItem,
  mcpUrl: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(2_048)))),
  secret: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(8_192)))),
  clearSecret: Schema.optional(Schema.Boolean),
  scope: Schema.optional(BotConnectedAppScope),
});
export type BotConnectedAppConfigureInput = typeof BotConnectedAppConfigureInput.Type;

export const BotConnectedAppConfigureResult = Schema.Struct({
  app: BotConnectedAppCatalogEntry,
});
export type BotConnectedAppConfigureResult = typeof BotConnectedAppConfigureResult.Type;

export const BotSettingsGetInput = Schema.Struct({});
export type BotSettingsGetInput = typeof BotSettingsGetInput.Type;

export const BotSettingsUpdateInput = Schema.Struct({
  maxAutonomousRunsPerHour: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
  ),
  silentNoUpdateEnabled: Schema.optional(Schema.Boolean),
  defaultUseWorkerAgents: Schema.optional(Schema.Boolean),
  defaultTrackTasksAndQuestions: Schema.optional(Schema.Boolean),
});
export type BotSettingsUpdateInput = typeof BotSettingsUpdateInput.Type;

export const BotSettingsResult = Schema.Struct({
  settings: BotGlobalSettings,
});
export type BotSettingsResult = typeof BotSettingsResult.Type;

export const BotFactoryRoutineSpec = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  projectId: ProjectId,
  schedule: ScheduledTaskUpsertSchedule,
  enabled: Schema.optional(Schema.Boolean),
});
export type BotFactoryRoutineSpec = typeof BotFactoryRoutineSpec.Type;

export const BotFactoryPlaybook = Schema.Struct({
  slug: BotSlug,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  description: Schema.optional(BotDescription),
  content: BotMemoryContent,
  routines: Schema.optional(
    Schema.Array(BotFactoryRoutineSpec).pipe(Schema.check(Schema.isMaxLength(20))),
  ),
});
export type BotFactoryPlaybook = typeof BotFactoryPlaybook.Type;

export const BotFactoryCreateInput = Schema.Struct({
  name: BotName,
  handle: Schema.optional(BotHandle),
  title: Schema.optional(BotTitle),
  description: Schema.optional(BotDescription),
  rolePrompt: BotRolePrompt,
  avatar: Schema.optional(BotAvatar),
  defaultRuntimeMode: Schema.optional(Schema.NullOr(RuntimeMode)),
  assignedProjectIds: Schema.optional(
    Schema.Array(ProjectId).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  skillNames: Schema.optional(
    Schema.Array(BotIdentifierItem).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  connectedAppIds: Schema.optional(
    Schema.Array(BotIdentifierItem).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  browserProfileId: Schema.optional(Schema.NullOr(BotBrowserProfile)),
  playbooks: Schema.optional(
    Schema.Array(BotFactoryPlaybook).pipe(Schema.check(Schema.isMaxLength(20))),
  ),
  notificationMode: Schema.optional(BotNotificationMode),
  quietHours: Schema.optional(Schema.NullOr(BotQuietHours)),
  allowSmartRouting: Schema.optional(Schema.Boolean),
  smartRouteParticipants: Schema.optional(
    Schema.Array(BotHandle).pipe(Schema.check(Schema.isMaxLength(32))),
  ),
  useWorkerAgents: Schema.optional(Schema.NullOr(Schema.Boolean)),
  trackTasksAndQuestions: Schema.optional(Schema.NullOr(Schema.Boolean)),
  approvedByUser: Schema.optional(Schema.Boolean),
});
export type BotFactoryCreateInput = typeof BotFactoryCreateInput.Type;

export const BotFactoryUpdateInput = Schema.Struct({
  botId: BotId,
  name: Schema.optional(BotName),
  title: Schema.optional(Schema.NullOr(BotTitle)),
  description: Schema.optional(Schema.NullOr(BotDescription)),
  rolePrompt: Schema.optional(BotRolePrompt),
  defaultRuntimeMode: Schema.optional(Schema.NullOr(RuntimeMode)),
  assignedProjectIds: Schema.optional(
    Schema.Array(ProjectId).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  skillNames: Schema.optional(
    Schema.Array(BotIdentifierItem).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  connectedAppIds: Schema.optional(
    Schema.Array(BotIdentifierItem).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  browserProfileId: Schema.optional(Schema.NullOr(BotBrowserProfile)),
  notificationMode: Schema.optional(BotNotificationMode),
  quietHours: Schema.optional(Schema.NullOr(BotQuietHours)),
  allowSmartRouting: Schema.optional(Schema.Boolean),
  smartRouteParticipants: Schema.optional(
    Schema.Array(BotHandle).pipe(Schema.check(Schema.isMaxLength(32))),
  ),
  useWorkerAgents: Schema.optional(Schema.NullOr(Schema.Boolean)).annotateKey({
    advertiseNull: true,
  }),
  trackTasksAndQuestions: Schema.optional(Schema.NullOr(Schema.Boolean)).annotateKey({
    advertiseNull: true,
  }),
  archived: Schema.optional(Schema.Boolean),
});
export type BotFactoryUpdateInput = typeof BotFactoryUpdateInput.Type;

export const BotTodayGetInput = Schema.Struct({
  topic: Schema.optional(Schema.NullOr(BotTodayTopic)),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
  includeSnoozed: Schema.optional(Schema.Boolean),
});
export type BotTodayGetInput = typeof BotTodayGetInput.Type;

export const BotTodaySetOverrideInput = Schema.Struct({
  itemId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  state: Schema.NullOr(BotTodayOverrideState),
  snoozeMinutes: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 10_080 })),
  ),
});
export type BotTodaySetOverrideInput = typeof BotTodaySetOverrideInput.Type;

export const BotTodaySetOverrideResult = Schema.Struct({
  ok: Schema.Boolean,
  digest: BotTodayDigestResult,
});
export type BotTodaySetOverrideResult = typeof BotTodaySetOverrideResult.Type;

export const BotProposalsListInput = Schema.Struct({
  botId: BotId,
  status: Schema.optional(BotInstructionProposalStatus),
});
export type BotProposalsListInput = typeof BotProposalsListInput.Type;

export const BotProposalsListResult = Schema.Struct({
  proposals: Schema.Array(BotInstructionProposal),
});
export type BotProposalsListResult = typeof BotProposalsListResult.Type;

export const BotProposalsCreateInput = Schema.Struct({
  botId: BotId,
  targetKind: BotInstructionProposalTarget,
  targetPath: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  rationale: Schema.String.check(Schema.isMaxLength(2_000)),
  proposedContent: BotMemoryContent,
  baseSha256: Schema.optional(Schema.NullOr(Sha256Hex)),
});
export type BotProposalsCreateInput = typeof BotProposalsCreateInput.Type;

export const BotProposalsResolveInput = Schema.Struct({
  proposalId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  decision: Schema.Literals(["apply", "reject"]),
});
export type BotProposalsResolveInput = typeof BotProposalsResolveInput.Type;

export const BotProposalMutationResult = Schema.Struct({
  proposal: BotInstructionProposal,
});
export type BotProposalMutationResult = typeof BotProposalMutationResult.Type;

export const BotChannelsListInput = Schema.Struct({
  botId: BotId,
  channelKind: Schema.optional(BotChannelKind),
});
export type BotChannelsListInput = typeof BotChannelsListInput.Type;

export const BotChannelsListResult = Schema.Struct({
  bindings: Schema.Array(BotChannelBinding),
  configured: Schema.Boolean,
});
export type BotChannelsListResult = typeof BotChannelsListResult.Type;

export const BotChannelsUpsertInput = Schema.Struct({
  botId: BotId,
  channelKind: BotChannelKind,
  botToken: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(512)))),
  webhookSecret: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(256)))),
  signingSecret: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(256)))),
  phoneNumberId: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(128)))),
  verifyToken: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(256)))),
  applicationPublicKey: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
  ),
  webhookUrl: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(1024)))),
  clearSecrets: Schema.optional(Schema.Boolean),
});
export type BotChannelsUpsertInput = typeof BotChannelsUpsertInput.Type;

export const BotChannelsUpsertResult = Schema.Struct({
  configured: Schema.Boolean,
});
export type BotChannelsUpsertResult = typeof BotChannelsUpsertResult.Type;

export const BotChannelsApprovePairingInput = Schema.Struct({
  bindingId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  pairingCode: TrimmedNonEmptyString.check(Schema.isPattern(/^[0-9a-fA-F]{8}$/)),
});
export type BotChannelsApprovePairingInput = typeof BotChannelsApprovePairingInput.Type;

export const BotChannelsRevokeInput = Schema.Struct({
  bindingId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type BotChannelsRevokeInput = typeof BotChannelsRevokeInput.Type;

export const BotChannelMutationResult = Schema.Struct({
  binding: BotChannelBinding,
});
export type BotChannelMutationResult = typeof BotChannelMutationResult.Type;

export const BotRoomsListResult = Schema.Struct({
  rooms: Schema.Array(BotRoom),
});
export type BotRoomsListResult = typeof BotRoomsListResult.Type;

export const BotRoomMutationResult = Schema.Struct({
  room: BotRoom,
});
export type BotRoomMutationResult = typeof BotRoomMutationResult.Type;

export const BotRoomSendResult = Schema.Struct({
  roomId: TrimmedNonEmptyString,
  dispatchedToLead: Schema.Boolean,
  dispatchedBotIds: Schema.Array(BotId),
});
export type BotRoomSendResult = typeof BotRoomSendResult.Type;

export const BotWorkListResult = Schema.Struct({
  items: Schema.Array(BotWorkItem),
});
export type BotWorkListResult = typeof BotWorkListResult.Type;

export const BotWorkMutationResult = Schema.Struct({
  item: BotWorkItem,
});
export type BotWorkMutationResult = typeof BotWorkMutationResult.Type;
