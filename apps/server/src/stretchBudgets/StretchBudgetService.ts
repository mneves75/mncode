import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import {
  StretchBudgetSnapshot,
  type AgentSafetyConfig,
  type PeerDelegationEnvelope,
  type StretchInitiator,
  type ThreadId,
} from "@t3tools/contracts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";

export class StretchBudgetError extends Schema.TaggedError<StretchBudgetError>()(
  "StretchBudgetError",
  {
    operation: Schema.String,
    stretchId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.stretchId === undefined
      ? `Stretch budget error during ${this.operation}.`
      : `Stretch budget error during ${this.operation} for stretch ${this.stretchId}.`;
  }
}

export interface ResolveStretchRootInput {
  readonly createdBy: "user" | "agent" | "system";
  readonly creationSource: string;
  readonly isCompletionWake: boolean;
  readonly hasRestartContinuation: boolean;
  readonly hasUsageLimitContinuation: boolean;
  readonly hasNotification: boolean;
  readonly existingStretchId: string | null;
  readonly generateId: () => string;
}

export interface ResolveStretchRootResult {
  readonly stretchId: string;
  readonly mintedNew: boolean;
  readonly initiator: StretchInitiator;
}

export interface ClampPeerEnvelopeResult {
  readonly allowed: boolean;
  readonly effectiveMaxDepth: number;
  readonly effectiveMaxTotal: number;
  readonly reason?: string;
}

export interface EnsureStretchInput {
  readonly stretchId: string;
  readonly rootThreadId: ThreadId;
  readonly initiator: StretchInitiator;
}

export interface AcquireDelegateLeaseInput {
  readonly stretchId: string;
  readonly rootThreadId: ThreadId;
  readonly initiator: StretchInitiator;
  readonly depth: number;
  readonly limits: Pick<
    AgentSafetyConfig,
    "maxDepth" | "maxLiveDelegatesPerStretch" | "maxTotalDelegatesPerStretch"
  >;
}

export type AcquireLeaseResult =
  | {
      readonly status: "acquired";
      readonly snapshot: StretchBudgetSnapshot;
    }
  | {
      readonly status: "paused";
      readonly snapshot: StretchBudgetSnapshot;
    }
  | {
      readonly status: "refused";
      readonly reason: "max_depth";
      readonly depth: number;
      readonly maxDepth: number;
    }
  | {
      readonly status: "refused";
      readonly reason: "max_live_delegates";
      readonly snapshot: StretchBudgetSnapshot;
    };

export interface RecordTurnUsageInput {
  readonly stretchId: string;
  readonly runId?: string;
  readonly uncachedTokens: number;
  readonly estimatedCostMicroUsd: number;
  readonly limits: Pick<AgentSafetyConfig, "maxRunsPerStretch"> &
    Partial<Pick<AgentSafetyConfig, "maxUnattendedRunsPerStretch" | "stretchUncachedTokenBudget">>;
}

export interface RecordTurnUsageResult {
  readonly paused: boolean;
  readonly snapshot: StretchBudgetSnapshot;
}

export interface ContinuePausedStretchInput {
  readonly stretchId: string;
  readonly pauseToken: string;
  readonly newStretchId: string;
}

export interface ContinuePausedStretchResult {
  readonly continued: boolean;
  readonly newStretchId: string | null;
}

export interface ReconcileLiveDelegatesResult {
  readonly reconciledRows: number;
  readonly releasedSlots: number;
}

function deriveNonUserInitiator(creationSource: string): Exclude<StretchInitiator, "user"> {
  const normalized = creationSource.trim().toLowerCase();
  if (normalized === "scheduled" || normalized.includes("schedule")) return "scheduled";
  if (normalized === "workflow" || normalized.includes("workflow")) return "workflow";
  if (normalized === "peer" || normalized.includes("peer")) return "peer";
  if (
    normalized === "outside_client" ||
    normalized.includes("outside") ||
    normalized.includes("external")
  ) {
    return "outside_client";
  }
  return "delegated";
}

export function resolveStretchRoot(input: ResolveStretchRootInput): ResolveStretchRootResult {
  // Only an unprompted direct human turn resets the stretch budget; wakes and continuations inherit.
  const isDirectHumanAction =
    input.createdBy === "user" &&
    !input.isCompletionWake &&
    !input.hasRestartContinuation &&
    !input.hasUsageLimitContinuation &&
    !input.hasNotification;

  if (isDirectHumanAction) {
    return {
      stretchId: input.generateId(),
      mintedNew: true,
      initiator: "user",
    };
  }

  const initiator = deriveNonUserInitiator(input.creationSource);
  if (input.existingStretchId !== null && input.existingStretchId.trim().length > 0) {
    return {
      stretchId: input.existingStretchId,
      mintedNew: false,
      initiator,
    };
  }

  return {
    stretchId: input.generateId(),
    mintedNew: true,
    initiator,
  };
}

export function clampPeerEnvelope(
  envelope: PeerDelegationEnvelope,
  localSafety: AgentSafetyConfig,
): ClampPeerEnvelopeResult {
  if (envelope.remainingDepth <= 0) {
    return {
      allowed: false,
      effectiveMaxDepth: 0,
      effectiveMaxTotal: 0,
      reason: "remaining_depth_exhausted",
    };
  }
  if (envelope.remainingTotalDelegates <= 0) {
    return {
      allowed: false,
      effectiveMaxDepth: 0,
      effectiveMaxTotal: 0,
      reason: "remaining_total_delegates_exhausted",
    };
  }

  return {
    allowed: true,
    effectiveMaxDepth: Math.min(envelope.remainingDepth - 1, localSafety.maxDepth),
    effectiveMaxTotal: Math.min(
      envelope.remainingTotalDelegates,
      localSafety.maxTotalDelegatesPerStretch,
    ),
  };
}

export class StretchBudgetService extends Context.Service<
  StretchBudgetService,
  {
    readonly ensureStretch: (input: EnsureStretchInput) => Effect.Effect<void, StretchBudgetError>;
    readonly acquireDelegateLease: (
      input: AcquireDelegateLeaseInput,
    ) => Effect.Effect<AcquireLeaseResult, StretchBudgetError>;
    readonly releaseDelegateLease: (stretchId: string) => Effect.Effect<void, StretchBudgetError>;
    readonly bindDelegateLease: (
      taskId: string,
      stretchId: string,
    ) => Effect.Effect<void, StretchBudgetError>;
    readonly releaseDelegateLeaseByTask: (
      taskId: string,
    ) => Effect.Effect<boolean, StretchBudgetError>;
    readonly recordTurnUsage: (
      input: RecordTurnUsageInput,
    ) => Effect.Effect<RecordTurnUsageResult, StretchBudgetError>;
    readonly continuePausedStretch: (
      input: ContinuePausedStretchInput,
    ) => Effect.Effect<ContinuePausedStretchResult, StretchBudgetError>;
    readonly listPausedStretches: () => Effect.Effect<
      ReadonlyArray<StretchBudgetSnapshot>,
      StretchBudgetError
    >;
    readonly resolveActiveStretchId: (
      rootThreadId: ThreadId,
    ) => Effect.Effect<string, StretchBudgetError>;
    readonly reconcileLiveDelegates: () => Effect.Effect<
      ReconcileLiveDelegatesResult,
      StretchBudgetError
    >;
  }
>()("t3/stretchBudgets/StretchBudgetService") {}

interface StretchBudgetRow {
  readonly stretch_id: string;
  readonly root_thread_id: string;
  readonly initiator: string;
  readonly live_delegates: number;
  readonly total_delegates: number;
  readonly runs_count: number;
  readonly uncached_tokens_used: number;
  readonly estimated_cost_micro_usd: number;
  readonly paused_at: string | null;
  readonly pause_reason: string | null;
  readonly pause_token: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const decodeSnapshotSchema = Schema.decodeUnknownEffect(StretchBudgetSnapshot);
const isStretchBudgetError = Schema.is(StretchBudgetError);

function toBudgetError(operation: string, stretchId?: string) {
  return (cause: unknown): StretchBudgetError =>
    isStretchBudgetError(cause)
      ? cause
      : new StretchBudgetError({
          operation,
          ...(stretchId === undefined ? {} : { stretchId }),
          cause,
        });
}

function decodeRow(
  row: StretchBudgetRow,
  operation: string,
): Effect.Effect<StretchBudgetSnapshot, StretchBudgetError> {
  return decodeSnapshotSchema({
    stretchId: row.stretch_id,
    rootThreadId: row.root_thread_id,
    initiator: row.initiator,
    liveDelegates: row.live_delegates,
    totalDelegates: row.total_delegates,
    uncachedTokensUsed: row.uncached_tokens_used,
    estimatedCostMicroUsd: row.estimated_cost_micro_usd,
    pausedAt: row.paused_at,
    pauseReason: row.pause_reason,
    pauseToken: row.pause_token,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }).pipe(Effect.mapError(toBudgetError(operation, row.stretch_id)));
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const randomOption = yield* Effect.serviceOption(SecureRandom.SecureRandom);

  // Shared helpers run inside the caller's service span.
  const nowIso = Effect.fnUntraced(function* () {
    return DateTime.formatIso(yield* DateTime.now);
  });
  const nextPauseToken = Effect.fnUntraced(function* (stretchId: string) {
    if (Option.isSome(randomOption)) {
      return yield* randomOption.value
        .uuidV4()
        .pipe(Effect.mapError(toBudgetError("pauseToken", stretchId)));
    }
    return `pause:${stretchId}:${DateTime.toEpochMillis(yield* DateTime.now)}`;
  });

  const insertStretchIfAbsent = Effect.fnUntraced(function* (
    input: EnsureStretchInput,
    now: string,
    operation: string,
  ) {
    yield* sql`
      INSERT OR IGNORE INTO orchestration_v2_stretch_budgets (
        stretch_id,
        root_thread_id,
        initiator,
        live_delegates,
        total_delegates,
        runs_count,
        uncached_tokens_used,
        reserved_uncached_tokens,
        estimated_cost_micro_usd,
        paused_at,
        pause_reason,
        pause_token,
        created_at,
        updated_at
      )
      VALUES (
        ${input.stretchId},
        ${input.rootThreadId},
        ${input.initiator},
        0,
        0,
        0,
        0,
        0,
        0,
        NULL,
        NULL,
        NULL,
        ${now},
        ${now}
      )
    `.pipe(Effect.mapError(toBudgetError(operation, input.stretchId)));
  });

  const readStretchRow = Effect.fnUntraced(function* (stretchId: string, operation: string) {
    const rows = yield* sql<StretchBudgetRow>`
      SELECT
        stretch_id,
        root_thread_id,
        initiator,
        live_delegates,
        total_delegates,
        runs_count,
        uncached_tokens_used,
        estimated_cost_micro_usd,
        paused_at,
        pause_reason,
        pause_token,
        created_at,
        updated_at
      FROM orchestration_v2_stretch_budgets
      WHERE stretch_id = ${stretchId}
    `.pipe(Effect.mapError(toBudgetError(operation, stretchId)));

    const row = rows[0];
    if (row === undefined) {
      return yield* new StretchBudgetError({
        operation,
        stretchId,
        cause: new Error("Stretch budget row not found"),
      });
    }
    return row;
  });

  const pauseStretchCas = Effect.fnUntraced(function* (
    stretchId: string,
    pauseReason: string,
    now: string,
    operation: string,
  ) {
    const pauseToken = yield* nextPauseToken(stretchId);
    const pausedRows = yield* sql<StretchBudgetRow>`
      UPDATE orchestration_v2_stretch_budgets
      SET
        paused_at = ${now},
        pause_reason = ${pauseReason},
        pause_token = ${pauseToken},
        updated_at = ${now}
      WHERE stretch_id = ${stretchId}
        AND paused_at IS NULL
      RETURNING
        stretch_id,
        root_thread_id,
        initiator,
        live_delegates,
        total_delegates,
        runs_count,
        uncached_tokens_used,
        estimated_cost_micro_usd,
        paused_at,
        pause_reason,
        pause_token,
        created_at,
        updated_at
    `.pipe(Effect.mapError(toBudgetError(operation, stretchId)));

    const winner = pausedRows[0] ?? (yield* readStretchRow(stretchId, operation));
    return yield* decodeRow(winner, operation);
  });

  const ensureStretch = Effect.fn("StretchBudgetService.ensureStretch")(function* (
    input: EnsureStretchInput,
  ) {
    const now = yield* nowIso();
    yield* insertStretchIfAbsent(input, now, "ensureStretch");
  });

  const acquireDelegateLease = Effect.fn("StretchBudgetService.acquireDelegateLease")(function* (
    input: AcquireDelegateLeaseInput,
  ): Effect.fn.Return<AcquireLeaseResult, StretchBudgetError> {
    if (input.depth >= input.limits.maxDepth) {
      return {
        status: "refused",
        reason: "max_depth",
        depth: input.depth,
        maxDepth: input.limits.maxDepth,
      };
    }

    const now = yield* nowIso();
    yield* insertStretchIfAbsent(
      {
        stretchId: input.stretchId,
        rootThreadId: input.rootThreadId,
        initiator: input.initiator,
      },
      now,
      "acquireDelegateLease",
    );

    const updatedRows = yield* sql<StretchBudgetRow>`
      UPDATE orchestration_v2_stretch_budgets
      SET
        live_delegates = live_delegates + 1,
        total_delegates = total_delegates + 1,
        updated_at = ${now}
      WHERE stretch_id = ${input.stretchId}
        AND paused_at IS NULL
        AND live_delegates < ${input.limits.maxLiveDelegatesPerStretch}
        AND total_delegates < ${input.limits.maxTotalDelegatesPerStretch}
      RETURNING
        stretch_id,
        root_thread_id,
        initiator,
        live_delegates,
        total_delegates,
        runs_count,
        uncached_tokens_used,
        estimated_cost_micro_usd,
        paused_at,
        pause_reason,
        pause_token,
        created_at,
        updated_at
    `.pipe(Effect.mapError(toBudgetError("acquireDelegateLease", input.stretchId)));

    if (updatedRows[0] !== undefined) {
      const snapshot = yield* decodeRow(updatedRows[0], "acquireDelegateLease");
      return { status: "acquired", snapshot };
    }

    const current = yield* readStretchRow(input.stretchId, "acquireDelegateLease");
    if (current.paused_at !== null) {
      const snapshot = yield* decodeRow(current, "acquireDelegateLease");
      return { status: "paused", snapshot };
    }

    if (current.total_delegates >= input.limits.maxTotalDelegatesPerStretch) {
      const snapshot = yield* pauseStretchCas(
        input.stretchId,
        "max_total_delegates",
        now,
        "acquireDelegateLease",
      );
      return { status: "paused", snapshot };
    }

    const snapshot = yield* decodeRow(current, "acquireDelegateLease");
    return { status: "refused", reason: "max_live_delegates", snapshot };
  });

  const releaseDelegateLease = Effect.fn("StretchBudgetService.releaseDelegateLease")(function* (
    stretchId: string,
  ) {
    const now = yield* nowIso();
    yield* sql`
      UPDATE orchestration_v2_stretch_budgets
      SET
        live_delegates = MAX(0, live_delegates - 1),
        updated_at = ${now}
      WHERE stretch_id = ${stretchId}
    `.pipe(Effect.mapError(toBudgetError("releaseDelegateLease", stretchId)));
  });

  const bindDelegateLease = Effect.fn("StretchBudgetService.bindDelegateLease")(function* (
    taskId: string,
    stretchId: string,
  ) {
    const now = yield* nowIso();
    yield* sql`
      INSERT OR IGNORE INTO orchestration_v2_stretch_delegate_leases (
        task_id,
        stretch_id,
        acquired_at
      )
      VALUES (${taskId}, ${stretchId}, ${now})
    `.pipe(Effect.mapError(toBudgetError("bindDelegateLease", stretchId)));
  });

  const releaseDelegateLeaseByTask = Effect.fn("StretchBudgetService.releaseDelegateLeaseByTask")(
    function* (taskId: string): Effect.fn.Return<boolean, StretchBudgetError> {
      const now = yield* nowIso();
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const released = yield* sql<{ readonly stretch_id: string }>`
              UPDATE orchestration_v2_stretch_delegate_leases
              SET released_at = ${now}
              WHERE task_id = ${taskId}
                AND released_at IS NULL
              RETURNING stretch_id
            `.pipe(Effect.mapError(toBudgetError("releaseDelegateLeaseByTask", taskId)));
            const row = released[0];
            if (row === undefined) {
              return false;
            }
            yield* sql`
              UPDATE orchestration_v2_stretch_budgets
              SET
                live_delegates = MAX(0, live_delegates - 1),
                updated_at = ${now}
              WHERE stretch_id = ${row.stretch_id}
            `.pipe(Effect.mapError(toBudgetError("releaseDelegateLeaseByTask", row.stretch_id)));
            return true;
          }),
        )
        .pipe(Effect.mapError(toBudgetError("releaseDelegateLeaseByTask", taskId)));
    },
  );

  // Durable per-run usage receipts: a redelivered terminal event must not count the same run twice,
  // even across restarts or against a successor stretch.
  const recordTurnUsage = Effect.fn("StretchBudgetService.recordTurnUsage")(function* (
    input: RecordTurnUsageInput,
  ): Effect.fn.Return<RecordTurnUsageResult, StretchBudgetError> {
    const now = yield* nowIso();
    const uncachedDelta = Math.max(0, Math.trunc(input.uncachedTokens));
    const costDelta = Math.max(0, Math.trunc(input.estimatedCostMicroUsd));

    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (input.runId !== undefined) {
            const claimed = yield* sql<{ readonly run_id: string }>`
              INSERT INTO orchestration_v2_stretch_run_usage (run_id, stretch_id, recorded_at)
              VALUES (${input.runId}, ${input.stretchId}, ${now})
              ON CONFLICT (run_id) DO NOTHING
              RETURNING run_id
            `.pipe(Effect.mapError(toBudgetError("recordTurnUsage", input.stretchId)));
            if (claimed.length === 0) {
              const existing = yield* readStretchRow(input.stretchId, "recordTurnUsage");
              const snapshot = yield* decodeRow(existing, "recordTurnUsage");
              return { paused: snapshot.pausedAt !== null, snapshot };
            }
          }

          const updatedRows = yield* sql<StretchBudgetRow>`
          UPDATE orchestration_v2_stretch_budgets
          SET
            runs_count = runs_count + 1,
            uncached_tokens_used = uncached_tokens_used + ${uncachedDelta},
            estimated_cost_micro_usd = estimated_cost_micro_usd + ${costDelta},
            updated_at = ${now}
          WHERE stretch_id = ${input.stretchId}
          RETURNING
            stretch_id,
            root_thread_id,
            initiator,
            live_delegates,
            total_delegates,
            runs_count,
            uncached_tokens_used,
            estimated_cost_micro_usd,
            paused_at,
            pause_reason,
            pause_token,
            created_at,
            updated_at
        `.pipe(Effect.mapError(toBudgetError("recordTurnUsage", input.stretchId)));

          const row = updatedRows[0];
          if (row === undefined) {
            return yield* new StretchBudgetError({
              operation: "recordTurnUsage",
              stretchId: input.stretchId,
              cause: new Error("Stretch budget row not found"),
            });
          }

          if (row.paused_at !== null) {
            const snapshot = yield* decodeRow(row, "recordTurnUsage");
            return { paused: true, snapshot };
          }

          const maxRuns =
            row.initiator === "user"
              ? input.limits.maxRunsPerStretch
              : Math.min(
                  input.limits.maxRunsPerStretch,
                  input.limits.maxUnattendedRunsPerStretch ?? input.limits.maxRunsPerStretch,
                );

          const tokenBudgetExceeded =
            input.limits.stretchUncachedTokenBudget !== undefined &&
            row.uncached_tokens_used >= input.limits.stretchUncachedTokenBudget;
          const runsLimitExceeded = row.runs_count >= maxRuns;

          if (tokenBudgetExceeded || runsLimitExceeded) {
            const pauseReason = tokenBudgetExceeded ? "stretch_uncached_token_budget" : "max_runs";
            const snapshot = yield* pauseStretchCas(
              input.stretchId,
              pauseReason,
              now,
              "recordTurnUsage",
            );
            return { paused: true, snapshot };
          }

          const snapshot = yield* decodeRow(row, "recordTurnUsage");
          return { paused: false, snapshot };
        }),
      )
      .pipe(Effect.mapError(toBudgetError("recordTurnUsage", input.stretchId)));
  });

  const continuePausedStretch = Effect.fn("StretchBudgetService.continuePausedStretch")(function* (
    input: ContinuePausedStretchInput,
  ): Effect.fn.Return<ContinuePausedStretchResult, StretchBudgetError> {
    if (input.pauseToken.trim().length === 0) {
      return { continued: false, newStretchId: null };
    }

    const now = yield* nowIso();

    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const existingNew = yield* sql<{ readonly stretch_id: string }>`
            SELECT stretch_id
            FROM orchestration_v2_stretch_budgets
            WHERE stretch_id = ${input.newStretchId}
            LIMIT 1
          `;
          if (existingNew.length > 0) {
            return { continued: false, newStretchId: null };
          }

          const consumedRows = yield* sql<{
            readonly root_thread_id: string;
            readonly initiator: string;
          }>`
            UPDATE orchestration_v2_stretch_budgets
            SET
              pause_token = NULL,
              updated_at = ${now}
            WHERE stretch_id = ${input.stretchId}
              AND pause_token = ${input.pauseToken}
              AND paused_at IS NOT NULL
            RETURNING root_thread_id, initiator
          `;

          const consumed = consumedRows[0];
          if (consumed === undefined) {
            return { continued: false, newStretchId: null };
          }

          yield* sql`
            INSERT INTO orchestration_v2_stretch_budgets (
              stretch_id,
              root_thread_id,
              initiator,
              live_delegates,
              total_delegates,
              runs_count,
              uncached_tokens_used,
              reserved_uncached_tokens,
              estimated_cost_micro_usd,
              paused_at,
              pause_reason,
              pause_token,
              created_at,
              updated_at
            )
            VALUES (
              ${input.newStretchId},
              ${consumed.root_thread_id},
              ${consumed.initiator},
              0,
              0,
              0,
              0,
              0,
              0,
              NULL,
              NULL,
              NULL,
              ${now},
              ${now}
            )
          `;

          return { continued: true, newStretchId: input.newStretchId };
        }),
      )
      .pipe(Effect.mapError(toBudgetError("continuePausedStretch", input.stretchId)));
  });

  const listPausedStretches = Effect.fn("StretchBudgetService.listPausedStretches")(function* () {
    const rows = yield* sql<StretchBudgetRow>`
      SELECT
        stretch_id,
        root_thread_id,
        initiator,
        live_delegates,
        total_delegates,
        runs_count,
        uncached_tokens_used,
        estimated_cost_micro_usd,
        paused_at,
        pause_reason,
        pause_token,
        created_at,
        updated_at
      FROM orchestration_v2_stretch_budgets
      WHERE paused_at IS NOT NULL
        AND pause_token IS NOT NULL
      ORDER BY paused_at DESC, stretch_id ASC
    `.pipe(NodeSqliteClient.readOnly, Effect.mapError(toBudgetError("listPausedStretches")));

    return yield* Effect.forEach(rows, (row) => decodeRow(row, "listPausedStretches"));
  });

  const resolveActiveStretchId = Effect.fn("StretchBudgetService.resolveActiveStretchId")(
    function* (rootThreadId: ThreadId): Effect.fn.Return<string, StretchBudgetError> {
      const rows = yield* sql<{ readonly stretch_id: string }>`
        SELECT stretch_id
        FROM orchestration_v2_stretch_budgets
        WHERE root_thread_id = ${rootThreadId}
        ORDER BY created_at DESC, rowid DESC
        LIMIT 1
      `.pipe(NodeSqliteClient.readOnly, Effect.mapError(toBudgetError("resolveActiveStretchId")));
      return rows[0]?.stretch_id ?? `stretch:${rootThreadId}`;
    },
  );

  // Startup recovery reconciles leaked in-memory live_delegates leases against actual
  // non-terminal app-owned subagents (covering both local children and remote tasks).
  const reconcileLiveDelegates = Effect.fn("StretchBudgetService.reconcileLiveDelegates")(
    function* (): Effect.fn.Return<ReconcileLiveDelegatesResult, StretchBudgetError> {
      const now = yield* nowIso();
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const existingTables = yield* sql<{ readonly name: string }>`
              SELECT name
              FROM sqlite_master
              WHERE type = 'table'
                AND name IN (
                  'orchestration_v2_projection_subagents',
                  'orchestration_v2_projection_threads',
                  'orchestration_v2_stretch_delegate_leases'
                )
            `.pipe(Effect.mapError(toBudgetError("reconcileLiveDelegates")));
            const tableNames = new Set(existingTables.map((row) => row.name));
            if (
              !tableNames.has("orchestration_v2_projection_subagents") ||
              !tableNames.has("orchestration_v2_projection_threads")
            ) {
              return { reconciledRows: 0, releasedSlots: 0 };
            }

            const hasLeaseTable = tableNames.has("orchestration_v2_stretch_delegate_leases");
            const openLeasesByStretch = new Map<string, number>();
            if (hasLeaseTable) {
              yield* sql`
                UPDATE orchestration_v2_stretch_delegate_leases
                SET released_at = ${now}
                WHERE released_at IS NULL
                  AND NOT EXISTS (
                    SELECT 1
                    FROM orchestration_v2_projection_subagents AS s
                    WHERE s.subagent_id = orchestration_v2_stretch_delegate_leases.task_id
                      AND s.origin = 'app_owned'
                      AND s.status NOT IN ('completed', 'failed', 'cancelled', 'interrupted')
                  )
              `.pipe(Effect.mapError(toBudgetError("reconcileLiveDelegates")));

              const boundOpenRows = yield* sql<{
                readonly stretch_id: string;
                readonly open_count: number;
              }>`
                SELECT
                  stretch_id,
                  COUNT(*) AS open_count
                FROM orchestration_v2_stretch_delegate_leases
                WHERE released_at IS NULL
                GROUP BY stretch_id
              `.pipe(Effect.mapError(toBudgetError("reconcileLiveDelegates")));
              for (const row of boundOpenRows) {
                openLeasesByStretch.set(row.stretch_id, Math.max(0, Number(row.open_count) || 0));
              }
            }

            const nonZeroStretches = yield* sql<{
              readonly stretch_id: string;
              readonly root_thread_id: string;
              readonly live_delegates: number;
            }>`
              SELECT stretch_id, root_thread_id, live_delegates
              FROM orchestration_v2_stretch_budgets
              WHERE live_delegates > 0
              ORDER BY root_thread_id ASC, created_at DESC, rowid DESC
            `.pipe(Effect.mapError(toBudgetError("reconcileLiveDelegates")));
            if (nonZeroStretches.length === 0) {
              return { reconciledRows: 0, releasedSlots: 0 };
            }

            const latestStretchRowByRoot = new Map<
              string,
              { readonly stretch_id: string; readonly live_delegates: number }
            >();
            for (const row of nonZeroStretches) {
              if (!latestStretchRowByRoot.has(row.root_thread_id)) {
                latestStretchRowByRoot.set(row.root_thread_id, {
                  stretch_id: row.stretch_id,
                  live_delegates: row.live_delegates,
                });
              }
            }

            if (hasLeaseTable) {
              // Backfill any live app-owned subagents that survived a crash before bindDelegateLease
              // (or pre-date migration 9) onto their root's latest non-zero stretch so terminal
              // settlement can always release every preserved slot idempotently.
              const unboundLiveSubagents = yield* sql<{
                readonly subagent_id: string;
                readonly root_thread_id: string;
              }>`
                SELECT
                  s.subagent_id,
                  COALESCE(json_extract(t.payload_json, '$.lineage.rootThreadId'), s.thread_id) AS root_thread_id
                FROM orchestration_v2_projection_subagents AS s
                LEFT JOIN orchestration_v2_projection_threads AS t
                  ON t.thread_id = s.thread_id
                WHERE s.origin = 'app_owned'
                  AND s.status NOT IN ('completed', 'failed', 'cancelled', 'interrupted')
                  AND NOT EXISTS (
                    SELECT 1
                    FROM orchestration_v2_stretch_delegate_leases AS l
                    WHERE l.task_id = s.subagent_id
                  )
                ORDER BY COALESCE(s.started_at, s.updated_at) ASC, s.subagent_id ASC
              `.pipe(Effect.mapError(toBudgetError("reconcileLiveDelegates")));

              for (const subagent of unboundLiveSubagents) {
                const targetStretch = latestStretchRowByRoot.get(subagent.root_thread_id);
                if (targetStretch === undefined) continue;
                const currentBound = openLeasesByStretch.get(targetStretch.stretch_id) ?? 0;
                if (currentBound >= targetStretch.live_delegates) continue;
                yield* sql`
                  INSERT OR IGNORE INTO orchestration_v2_stretch_delegate_leases (
                    task_id,
                    stretch_id,
                    acquired_at
                  )
                  VALUES (${subagent.subagent_id}, ${targetStretch.stretch_id}, ${now})
                `.pipe(
                  Effect.mapError(
                    toBudgetError("reconcileLiveDelegates", targetStretch.stretch_id),
                  ),
                );
                openLeasesByStretch.set(targetStretch.stretch_id, currentBound + 1);
              }
            }

            const liveByRoot = new Map<string, number>();
            if (!hasLeaseTable) {
              const liveCounts = yield* sql<{
                readonly root_thread_id: string;
                readonly live_count: number;
              }>`
                SELECT
                  COALESCE(json_extract(t.payload_json, '$.lineage.rootThreadId'), s.thread_id) AS root_thread_id,
                  COUNT(*) AS live_count
                FROM orchestration_v2_projection_subagents AS s
                LEFT JOIN orchestration_v2_projection_threads AS t
                  ON t.thread_id = s.thread_id
                WHERE s.origin = 'app_owned'
                  AND s.status NOT IN ('completed', 'failed', 'cancelled', 'interrupted')
                GROUP BY root_thread_id
              `.pipe(Effect.mapError(toBudgetError("reconcileLiveDelegates")));
              for (const row of liveCounts) {
                liveByRoot.set(row.root_thread_id, Math.max(0, Number(row.live_count) || 0));
              }
            }

            let reconciledRows = 0;
            let releasedSlots = 0;
            for (const row of nonZeroStretches) {
              const isLatestForRoot =
                latestStretchRowByRoot.get(row.root_thread_id)?.stretch_id === row.stretch_id;
              const activeForStretch = hasLeaseTable
                ? (openLeasesByStretch.get(row.stretch_id) ?? 0)
                : isLatestForRoot
                  ? (liveByRoot.get(row.root_thread_id) ?? 0)
                  : 0;
              const targetLive = Math.min(row.live_delegates, activeForStretch);
              if (targetLive >= row.live_delegates) continue;
              yield* sql`
                UPDATE orchestration_v2_stretch_budgets
                SET
                  live_delegates = ${targetLive},
                  updated_at = ${now}
                WHERE stretch_id = ${row.stretch_id}
              `.pipe(Effect.mapError(toBudgetError("reconcileLiveDelegates", row.stretch_id)));
              reconciledRows += 1;
              releasedSlots += row.live_delegates - targetLive;
            }
            return { reconciledRows, releasedSlots };
          }),
        )
        .pipe(Effect.mapError(toBudgetError("reconcileLiveDelegates")));
    },
  );

  return StretchBudgetService.of({
    ensureStretch,
    acquireDelegateLease,
    releaseDelegateLease,
    bindDelegateLease,
    releaseDelegateLeaseByTask,
    recordTurnUsage,
    continuePausedStretch,
    listPausedStretches,
    resolveActiveStretchId,
    reconcileLiveDelegates,
  });
});

export const layer = Layer.effect(StretchBudgetService, make);

export const layerUsageReactor = Layer.effectDiscard(
  Effect.gen(function* () {
    const stretchBudgetsOption = yield* Effect.serviceOption(StretchBudgetService);
    if (Option.isNone(stretchBudgetsOption)) return;
    const stretchBudgets = stretchBudgetsOption.value;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        if (
          event.type === "subagent.updated" &&
          event.payload.origin === "app_owned" &&
          (event.payload.status === "completed" ||
            event.payload.status === "failed" ||
            event.payload.status === "cancelled" ||
            event.payload.status === "interrupted")
        ) {
          return stretchBudgets
            .releaseDelegateLeaseByTask(event.payload.id)
            .pipe(Effect.asVoid, Effect.ignore);
        }
        if (
          event.type !== "run.updated" ||
          (event.payload.status !== "completed" && event.payload.status !== "failed")
        ) {
          return Effect.void;
        }
        return Effect.gen(function* () {
          const thread = yield* projections.getThread(event.threadId);
          const records = yield* projections.getThreadRecords(event.threadId, [
            "providerTurns",
            "attempts",
          ]);
          const messages = yield* projections.getMessagesById(event.threadId, [
            event.payload.userMessageId,
          ]);
          const isScheduled =
            messages.get(event.payload.userMessageId)?.scheduledTaskId !== undefined;
          const isWorkflow = thread.workflowRun != null || thread.lineage.workflowStep === true;
          const isSubagent =
            thread.lineage.relationshipToParent === "subagent" || thread.delegatedFrom != null;
          const initiator: StretchInitiator = isScheduled
            ? "scheduled"
            : isWorkflow
              ? "workflow"
              : isSubagent
                ? "delegated"
                : thread.linkOrigin != null
                  ? "peer"
                  : "user";
          const rootThreadId = thread.lineage.rootThreadId ?? thread.id;
          // Provider turns bind to attempts, not runs; attribute through this run's attempts.
          const runAttemptIds = new Set(
            records.attempts
              .filter((attempt) => attempt.runId === event.payload.id)
              .map((attempt) => attempt.id),
          );
          const uncachedTokens = records.providerTurns
            .filter((turn) => turn.runAttemptId !== null && runAttemptIds.has(turn.runAttemptId))
            .reduce((sum, turn) => sum + Math.max(0, turn.tokenUsage?.usedTokens ?? 0), 0);
          const currentSettings = yield* settings.getSettings;
          const stretchId = yield* stretchBudgets.resolveActiveStretchId(rootThreadId);
          yield* stretchBudgets.ensureStretch({ stretchId, rootThreadId, initiator });
          yield* stretchBudgets.recordTurnUsage({
            stretchId,
            runId: event.payload.id,
            uncachedTokens,
            estimatedCostMicroUsd: 0,
            limits: currentSettings.agentSafety,
          });
        }).pipe(Effect.ignore);
      }),
    );
  }),
);
