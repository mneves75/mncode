import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2Command,
  OrchestrationV2LimitRecovery,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  isRefusedContinuationRetry,
  REFUSED_CONTINUATION_BACKOFF_MINUTES,
} from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import {
  explicitlyRequested,
  LIMIT_RECOVERY_ARM_ID_PREFIX,
  LIMIT_RECOVERY_RESUME_ID_PREFIX,
} from "./LimitRecoveryRequest.ts";
import type * as ProjectionStore from "./ProjectionStore.ts";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;
export const LIMIT_FAILOVER_WINDOW_MS = 10 * 60 * 1000;

export function usageLimitFailoverChainState(
  runs: ReadonlyArray<
    Pick<
      OrchestrationV2Run,
      "id" | "providerInstanceId" | "usageLimitContinuationOfRunId" | "completedAt"
    >
  >,
  failedRunId: RunId,
  cutoffs?: ReadonlyMap<ProviderInstanceId, number>,
): {
  readonly switchCount: number;
  readonly attemptedInstanceIds: ReadonlySet<ProviderInstanceId>;
} {
  const byId = new Map(runs.map((run) => [run.id, run]));
  const attemptedInstanceIds = new Set<ProviderInstanceId>();
  const visited = new Set<RunId>();
  let switchCount = 0;
  let current = byId.get(failedRunId);
  while (current !== undefined && !visited.has(current.id)) {
    visited.add(current.id);
    const cutoff = cutoffs?.get(current.providerInstanceId);
    if (
      current.id === failedRunId ||
      cutoff === undefined ||
      current.completedAt === null ||
      DateTime.toEpochMillis(current.completedAt) > cutoff
    ) {
      attemptedInstanceIds.add(current.providerInstanceId);
    }
    const parentId = current.usageLimitContinuationOfRunId;
    if (parentId === undefined) break;
    const parent = byId.get(parentId);
    if (parent !== undefined && parent.providerInstanceId !== current.providerInstanceId) {
      switchCount += 1;
    }
    current = parent;
  }
  return { switchCount, attemptedInstanceIds };
}

export function limitFailoverCommand(input: {
  readonly threadId: ThreadId;
  readonly failedRunId: RunId;
  readonly targetSelection: ModelSelection;
  readonly fromLabel: string;
  readonly toLabel: string;
  readonly hadSideEffects: boolean;
  readonly attempt?: number;
  readonly nonce?: number;
}): OrchestrationV2Command {
  const text = input.hadSideEffects
    ? `The previous provider account (${input.fromLabel}) reached its usage limit mid-turn. You are continuing on ${input.toLabel} via context handoff. Some commands, edits, or tool calls may have already executed before the limit hit: inspect current workspace and git state before repeating any side-effecting action, then continue where you left off.`
    : `The previous provider account (${input.fromLabel}) reached its usage limit. Continue where you left off.`;
  const identity = `${input.threadId}:${input.failedRunId}`;
  const commandKey =
    input.nonce !== undefined
      ? `limit-failover:${identity}:${input.nonce}:${input.attempt ?? 0}`
      : input.attempt !== undefined && input.attempt > 0
        ? `limit-failover:${identity}:${input.attempt}`
        : `limit-failover:${identity}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(commandKey),
    messageId: MessageId.make(commandKey),
    threadId: input.threadId,
    usageLimitContinuationOfRunId: input.failedRunId,
    modelSelection: input.targetSelection,
    text,
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

export function isAutoArmedSnoozeOnlyRecovery(
  recovery: ProjectionStore.ProjectionLimitRecoveryCandidate["limitRecovery"],
  runId: RunId,
  resetAt: string,
): boolean {
  return (
    recovery?.runId === runId &&
    recovery.resetAt === resetAt &&
    recovery.autoResume === false &&
    recovery.snooze === true &&
    recovery.requestId?.startsWith("limit-arm:") === true
  );
}

const resumeIdentity = (threadId: string, runId: string) => `${threadId}:${runId}:`;

/** Whether the user chose the resume `recovery` holds. */
export function explicitLimitResume(
  recovery: OrchestrationV2LimitRecovery,
  runs: ReadonlyArray<OrchestrationV2Run>,
): boolean {
  if (recovery.explicitResume !== undefined) return recovery.explicitResume;
  // Older servers re-armed a refused resume under their own ID, whoever asked for it. The message
  // that started the refused run still names the request before it.
  let { runId, resetAt, requestId } = recovery;
  for (let refusals = 0; refusals <= REFUSED_CONTINUATION_BACKOFF_MINUTES.length; refusals++) {
    if (explicitlyRequested({ requestId })) return true;
    const run = runs.find((candidate) => candidate.id === runId);
    const sourceRunId = run?.usageLimitContinuationOfRunId;
    if (!run || !sourceRunId || !isRefusedContinuationRetry(run, resetAt)) return false;
    const prefix = LIMIT_RECOVERY_RESUME_ID_PREFIX + resumeIdentity(run.threadId, sourceRunId);
    const request = run.userMessageId.startsWith(prefix)
      ? /^(\d+):(.+)$/.exec(run.userMessageId.slice(prefix.length))
      : null;
    if (!request) return false;
    runId = sourceRunId;
    resetAt = DateTime.formatIso(DateTime.makeUnsafe(Number(request[1])));
    requestId = CommandId.make(request[2]!);
  }
  return false;
}

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <=
      DateTime.toEpochMillis(
        thread.latestRunCompletedAt ?? thread.latestRunRequestedAt ?? thread.updatedAt,
      )
  )
    return null;
  const identity = `${resumeIdentity(thread.id, thread.latestRunId)}${resetMs}`;
  const recovery = thread.limitRecovery;
  const upgradeAutoSnooze =
    autoResume &&
    isAutoArmedSnoozeOnlyRecovery(recovery, thread.latestRunId, thread.usageLimitResetAt);
  if (
    recovery?.runId !== thread.latestRunId ||
    recovery.resetAt !== thread.usageLimitResetAt ||
    upgradeAutoSnooze
  ) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    // A per-thread resume of the run a refused continuation retries still applies.
    const resumes =
      (autoResume && !thread.lineage.workflowStep) ||
      (recovery?.autoResume === true && recovery.runId === thread.refusedContinuationOfRunId);
    if (!resumes && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(
        upgradeAutoSnooze
          ? `limit-arm-resume:${identity}`
          : `${LIMIT_RECOVERY_ARM_ID_PREFIX}${identity}`,
      ),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume: resumes,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (recovery.autoResume && recovery.explicitResume === undefined && thread.lineage.workflowStep) {
    // Older servers armed workflow steps too. Arming again keeps only a resume the user chose.
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`${LIMIT_RECOVERY_ARM_ID_PREFIX}${identity}`),
      threadId: thread.id,
      limitRecovery: { runId: recovery.runId, resetAt: recovery.resetAt, autoResume: true },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`${LIMIT_RECOVERY_RESUME_ID_PREFIX}${deliveryIdentity}`),
    messageId: MessageId.make(`${LIMIT_RECOVERY_RESUME_ID_PREFIX}${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}
