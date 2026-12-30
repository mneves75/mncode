import {
  BotId,
  IsoDateTime,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  BotAutomationDelivery,
  BotAutomationDeliveryStatus,
  BotChannelBinding,
  BotChannelKind,
  BotChannelPairingStatus,
  BotInstructionProposal,
  BotInstructionProposalStatus,
  BotInstructionProposalTarget,
  BotNotificationMode,
  BotRoom,
  BotRoutineDeliveryMode,
  BotRoutineMetadata,
  BotTodayOverrideState,
  BotWorkItem,
  BotWorkStatus,
} from "@t3tools/contracts/botAutomation";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export class BotAutomationStoreError extends Schema.TaggedError<BotAutomationStoreError>()(
  "BotAutomationStoreError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Bot automation store operation "${this.operation}" failed.`;
  }
}

interface DeliveryRow {
  readonly id: string;
  readonly bot_id: string;
  readonly idempotency_key: string;
  readonly payload_sha256: string;
  readonly status: BotAutomationDeliveryStatus;
  readonly source: string;
  readonly notification_mode: BotNotificationMode;
  readonly thread_id: string | null;
  readonly run_id: string | null;
  readonly receipt_summary: string | null;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
}

interface ChannelBindingRow {
  readonly id: string;
  readonly bot_id: string;
  readonly channel_kind: BotChannelKind;
  readonly external_peer_id: string;
  readonly external_chat_id: string;
  readonly display_name: string | null;
  readonly thread_id: string | null;
  readonly pairing_status: BotChannelPairingStatus;
  readonly pairing_code_hash: string | null;
  readonly pairing_code_hint: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ProposalRow {
  readonly id: string;
  readonly bot_id: string;
  readonly target_kind: BotInstructionProposalTarget;
  readonly target_path: string;
  readonly title: string;
  readonly rationale: string;
  readonly proposed_content: string;
  readonly base_sha256: string | null;
  readonly status: BotInstructionProposalStatus;
  readonly created_at: string;
  readonly resolved_at: string | null;
}

interface OverrideRow {
  readonly item_id: string;
  readonly state: BotTodayOverrideState;
  readonly snooze_until: string | null;
  readonly updated_at: string;
}

interface RoutineMetadataRow {
  readonly scheduled_task_id: string;
  readonly delivery_mode: BotRoutineDeliveryMode;
  readonly notification_mode: BotNotificationMode;
  readonly ends_at: string | null;
  readonly escalate_after_seconds: number | null;
  readonly updated_at: string;
}

interface BotRoomRow {
  readonly id: string;
  readonly name: string;
  readonly lead_bot_id: string;
  readonly thread_id: string | null;
  readonly participant_bot_ids_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly archived_at: string | null;
}

interface BotWorkItemRow {
  readonly id: string;
  readonly bot_id: string;
  readonly parent_thread_id: string;
  readonly worker_thread_id: string;
  readonly project_id: string;
  readonly branch_name: string | null;
  readonly worktree_path: string | null;
  readonly status: BotWorkStatus;
  readonly title: string;
  readonly summary: string | null;
  readonly pr_url: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
}

const BotIdArrayJson = Schema.fromJsonString(Schema.Array(BotId));
const decodeBotIdArrayJson = Schema.decodeUnknownOption(BotIdArrayJson);
const encodeBotIdArrayJson = Schema.encodeSync(BotIdArrayJson);

export interface StoredChannelBinding extends BotChannelBinding {
  readonly pairingCodeHash: string | null;
}

export interface AttentionOverrideRecord {
  readonly itemId: string;
  readonly state: BotTodayOverrideState;
  readonly snoozeUntil: IsoDateTime | null;
  readonly updatedAt: IsoDateTime;
}

const mapError = (operation: string) => (cause: unknown) =>
  new BotAutomationStoreError({ operation, cause });

const toDelivery = (row: DeliveryRow): BotAutomationDelivery => ({
  id: row.id,
  botId: BotId.make(row.bot_id),
  idempotencyKey: row.idempotency_key,
  payloadSha256: row.payload_sha256,
  status: row.status,
  source: row.source,
  notificationMode: row.notification_mode,
  threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
  runId: row.run_id === null ? null : RunId.make(row.run_id),
  receiptSummary: row.receipt_summary,
  errorMessage: row.error_message,
  createdAt: row.created_at as IsoDateTime,
  updatedAt: row.updated_at as IsoDateTime,
  completedAt: row.completed_at === null ? null : (row.completed_at as IsoDateTime),
});

const toBinding = (row: ChannelBindingRow): StoredChannelBinding => ({
  id: row.id,
  botId: BotId.make(row.bot_id),
  channelKind: row.channel_kind,
  externalPeerId: row.external_peer_id,
  externalChatId: row.external_chat_id,
  displayName: row.display_name,
  threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
  pairingStatus: row.pairing_status,
  pairingCodeHash: row.pairing_code_hash,
  pairingCodeHint: row.pairing_code_hint,
  createdAt: row.created_at as IsoDateTime,
  updatedAt: row.updated_at as IsoDateTime,
});

const toProposal = (row: ProposalRow): BotInstructionProposal => ({
  id: row.id,
  botId: BotId.make(row.bot_id),
  targetKind: row.target_kind,
  targetPath: row.target_path,
  title: row.title,
  rationale: row.rationale,
  proposedContent: row.proposed_content,
  baseSha256: row.base_sha256,
  status: row.status,
  createdAt: row.created_at as IsoDateTime,
  resolvedAt: row.resolved_at === null ? null : (row.resolved_at as IsoDateTime),
});

const toRoutineMetadata = (row: RoutineMetadataRow): BotRoutineMetadata => ({
  deliveryMode: row.delivery_mode,
  notificationMode: row.notification_mode,
  endsAt: row.ends_at === null ? null : (row.ends_at as IsoDateTime),
  escalateAfterSeconds: row.escalate_after_seconds,
});

const toRoom = (row: BotRoomRow): BotRoom => ({
  id: row.id,
  name: row.name,
  leadBotId: BotId.make(row.lead_bot_id),
  threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
  participantBotIds: decodeBotIdArrayJson(row.participant_bot_ids_json).pipe((opt) =>
    opt._tag === "Some" ? opt.value : [],
  ),
  createdAt: row.created_at as IsoDateTime,
  updatedAt: row.updated_at as IsoDateTime,
  archivedAt: row.archived_at === null ? null : (row.archived_at as IsoDateTime),
});

const toWorkItem = (row: BotWorkItemRow): BotWorkItem => ({
  id: row.id,
  botId: BotId.make(row.bot_id),
  parentThreadId: ThreadId.make(row.parent_thread_id),
  workerThreadId: ThreadId.make(row.worker_thread_id),
  projectId: row.project_id,
  branchName: row.branch_name,
  worktreePath: row.worktree_path,
  status: row.status,
  title: row.title,
  summary: row.summary,
  prUrl: row.pr_url,
  createdAt: row.created_at as IsoDateTime,
  updatedAt: row.updated_at as IsoDateTime,
  completedAt: row.completed_at === null ? null : (row.completed_at as IsoDateTime),
});

export class BotAutomationStore extends Context.Service<
  BotAutomationStore,
  {
    readonly insertOrGetDelivery: (input: {
      readonly id: string;
      readonly botId: BotId;
      readonly idempotencyKey: string;
      readonly payloadSha256: string;
      readonly source: string;
      readonly notificationMode: BotNotificationMode;
      readonly nowIso: string;
    }) => Effect.Effect<
      { readonly delivery: BotAutomationDelivery; readonly inserted: boolean },
      BotAutomationStoreError
    >;
    readonly getDelivery: (
      deliveryId: string,
    ) => Effect.Effect<BotAutomationDelivery | null, BotAutomationStoreError>;
    readonly updateDelivery: (input: {
      readonly id: string;
      readonly status: BotAutomationDeliveryStatus;
      readonly threadId?: ThreadId | null | undefined;
      readonly runId?: RunId | null | undefined;
      readonly receiptSummary?: string | null | undefined;
      readonly errorMessage?: string | null | undefined;
      readonly completedAt?: string | null | undefined;
      readonly nowIso: string;
    }) => Effect.Effect<void, BotAutomationStoreError>;
    /**
     * Atomically settles a delivery only if it has not already reached a terminal state.
     * Returns true when this call transitioned the row.
     */
    readonly settleDelivery: (input: {
      readonly id: string;
      readonly status: "completed" | "failed";
      readonly runId?: RunId | null | undefined;
      readonly receiptSummary?: string | null | undefined;
      readonly errorMessage?: string | null | undefined;
      readonly completedAt: string;
      readonly nowIso: string;
    }) => Effect.Effect<boolean, BotAutomationStoreError>;
    /**
     * Claims a delivery that failed before it reached a thread, so its sender can try again.
     * False when it reached one, failed with either kept error, or another retry claimed it.
     */
    readonly reopenUnsentDelivery: (input: {
      readonly id: string;
      readonly keepErrorMessage: string;
      readonly keepConflictErrorMessage: string;
      readonly nowIso: string;
    }) => Effect.Effect<boolean, BotAutomationStoreError>;
    readonly findDeliveriesByThreadRun: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
    }) => Effect.Effect<ReadonlyArray<BotAutomationDelivery>, BotAutomationStoreError>;
    readonly reconcileStaleDeliveries: (input: {
      readonly cutoffIso: string | null;
      readonly nowIso: string;
      readonly errorMessage: string;
    }) => Effect.Effect<number, BotAutomationStoreError>;

    readonly getRoutineMetadata: (
      scheduledTaskId: ScheduledTaskId,
    ) => Effect.Effect<BotRoutineMetadata | null, BotAutomationStoreError>;
    readonly listRoutineMetadata: (
      taskIds: ReadonlyArray<ScheduledTaskId>,
    ) => Effect.Effect<ReadonlyMap<ScheduledTaskId, BotRoutineMetadata>, BotAutomationStoreError>;
    readonly upsertRoutineMetadata: (
      scheduledTaskId: ScheduledTaskId,
      meta: BotRoutineMetadata,
    ) => Effect.Effect<void, BotAutomationStoreError>;
    readonly deleteRoutineMetadata: (
      scheduledTaskId: ScheduledTaskId,
    ) => Effect.Effect<void, BotAutomationStoreError>;

    readonly listAttentionOverrides: () => Effect.Effect<
      ReadonlyMap<string, AttentionOverrideRecord>,
      BotAutomationStoreError
    >;
    readonly setAttentionOverride: (input: {
      readonly itemId: string;
      readonly state: BotTodayOverrideState | null;
      readonly snoozeUntil: string | null;
    }) => Effect.Effect<void, BotAutomationStoreError>;

    readonly listProposals: (input: {
      readonly botId: BotId;
      readonly status?: BotInstructionProposalStatus | undefined;
    }) => Effect.Effect<ReadonlyArray<BotInstructionProposal>, BotAutomationStoreError>;
    readonly getProposal: (
      proposalId: string,
    ) => Effect.Effect<BotInstructionProposal | null, BotAutomationStoreError>;
    readonly createProposal: (
      proposal: BotInstructionProposal,
    ) => Effect.Effect<void, BotAutomationStoreError>;
    readonly updateProposalStatus: (input: {
      readonly id: string;
      readonly status: BotInstructionProposalStatus;
      readonly resolvedAt: string;
    }) => Effect.Effect<boolean, BotAutomationStoreError>;

    readonly listChannelBindings: (
      botId: BotId,
      channelKind?: BotChannelKind,
    ) => Effect.Effect<ReadonlyArray<StoredChannelBinding>, BotAutomationStoreError>;
    readonly findApprovedBindingsByThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<StoredChannelBinding>, BotAutomationStoreError>;
    readonly countPendingChannelBindings: (
      botId: BotId,
    ) => Effect.Effect<number, BotAutomationStoreError>;
    readonly findChannelBinding: (input: {
      readonly botId: BotId;
      readonly channelKind: BotChannelKind;
      readonly externalPeerId: string;
      readonly externalChatId: string;
    }) => Effect.Effect<StoredChannelBinding | null, BotAutomationStoreError>;
    readonly getChannelBinding: (
      bindingId: string,
    ) => Effect.Effect<StoredChannelBinding | null, BotAutomationStoreError>;
    readonly upsertChannelBinding: (
      binding: StoredChannelBinding,
    ) => Effect.Effect<void, BotAutomationStoreError>;
    readonly reservePendingChannelBinding: (input: {
      readonly binding: StoredChannelBinding;
      readonly maxPending: number;
    }) => Effect.Effect<boolean, BotAutomationStoreError>;
    readonly deleteChannelBindingIfPendingWithHash: (input: {
      readonly id: string;
      readonly expectedPairingCodeHash: string;
    }) => Effect.Effect<boolean, BotAutomationStoreError>;
    readonly setChannelBindingThreadIfApproved: (input: {
      readonly id: string;
      readonly threadId: ThreadId;
      readonly nowIso: string;
    }) => Effect.Effect<boolean, BotAutomationStoreError>;
    readonly updateChannelBindingStatus: (input: {
      readonly id: string;
      readonly status: BotChannelPairingStatus;
      readonly expectedStatus?: BotChannelPairingStatus | undefined;
      readonly expectedPairingCodeHash?: string | undefined;
      readonly nowIso: string;
    }) => Effect.Effect<boolean, BotAutomationStoreError>;

    readonly listRooms: (input?: {
      readonly includeArchived?: boolean | undefined;
      readonly leadBotId?: BotId | undefined;
    }) => Effect.Effect<ReadonlyArray<BotRoom>, BotAutomationStoreError>;
    readonly getRoom: (roomId: string) => Effect.Effect<BotRoom | null, BotAutomationStoreError>;
    readonly upsertRoom: (room: BotRoom) => Effect.Effect<void, BotAutomationStoreError>;

    readonly listWorkItems: (input?: {
      readonly botId?: BotId | undefined;
      readonly parentThreadId?: ThreadId | undefined;
      readonly status?: BotWorkStatus | undefined;
      readonly limit?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<BotWorkItem>, BotAutomationStoreError>;
    readonly getWorkItem: (
      workId: string,
    ) => Effect.Effect<BotWorkItem | null, BotAutomationStoreError>;
    readonly findWorkItemByWorkerThread: (
      workerThreadId: ThreadId,
    ) => Effect.Effect<BotWorkItem | null, BotAutomationStoreError>;
    readonly upsertWorkItem: (item: BotWorkItem) => Effect.Effect<void, BotAutomationStoreError>;
  }
>()("t3/bots/BotAutomationStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const insertOrGetDelivery: BotAutomationStore["Service"]["insertOrGetDelivery"] = Effect.fn(
    "BotAutomationStore.insertOrGetDelivery",
  )(function* (input) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO bot_automation_deliveries (
              id, bot_id, idempotency_key, payload_sha256, status, source,
              notification_mode, thread_id, run_id, receipt_summary, error_message,
              created_at, updated_at, completed_at
            ) VALUES (
              ${input.id}, ${input.botId}, ${input.idempotencyKey}, ${input.payloadSha256},
              'accepted', ${input.source}, ${input.notificationMode}, NULL, NULL, NULL, NULL,
              ${input.nowIso}, ${input.nowIso}, NULL
            )
            ON CONFLICT(bot_id, idempotency_key) DO NOTHING
          `;
          const rows = yield* sql<DeliveryRow>`
            SELECT * FROM bot_automation_deliveries
            WHERE bot_id = ${input.botId} AND idempotency_key = ${input.idempotencyKey}
            LIMIT 1
          `;
          const row = rows[0]!;
          return { delivery: toDelivery(row), inserted: row.id === input.id };
        }),
      )
      .pipe(Effect.mapError(mapError("insertOrGetDelivery")));
  });

  const getDelivery: BotAutomationStore["Service"]["getDelivery"] = Effect.fn(
    "BotAutomationStore.getDelivery",
  )(function* (deliveryId) {
    const rows = yield* sql<DeliveryRow>`
      SELECT * FROM bot_automation_deliveries WHERE id = ${deliveryId} LIMIT 1
    `.pipe(Effect.mapError(mapError("getDelivery")));
    return rows[0] === undefined ? null : toDelivery(rows[0]);
  });

  const updateDelivery: BotAutomationStore["Service"]["updateDelivery"] = Effect.fn(
    "BotAutomationStore.updateDelivery",
  )(function* (input) {
    yield* sql`
      UPDATE bot_automation_deliveries
      SET
        status = ${input.status},
        thread_id = COALESCE(${input.threadId ?? null}, thread_id),
        run_id = COALESCE(${input.runId ?? null}, run_id),
        receipt_summary = COALESCE(${input.receiptSummary ?? null}, receipt_summary),
        error_message = COALESCE(${input.errorMessage ?? null}, error_message),
        completed_at = COALESCE(${input.completedAt ?? null}, completed_at),
        updated_at = ${input.nowIso}
      WHERE id = ${input.id}
    `.pipe(Effect.mapError(mapError("updateDelivery")));
  });

  const settleDelivery: BotAutomationStore["Service"]["settleDelivery"] = Effect.fn(
    "BotAutomationStore.settleDelivery",
  )(function* (input) {
    const settled = yield* sql<{ readonly id: string }>`
      UPDATE bot_automation_deliveries
      SET
        status = ${input.status},
        run_id = COALESCE(${input.runId ?? null}, run_id),
        receipt_summary = COALESCE(${input.receiptSummary ?? null}, receipt_summary),
        error_message = COALESCE(${input.errorMessage ?? null}, error_message),
        completed_at = COALESCE(${input.completedAt}, completed_at),
        updated_at = ${input.nowIso}
      WHERE id = ${input.id}
        AND status NOT IN ('completed', 'failed')
      RETURNING id
    `.pipe(Effect.mapError(mapError("settleDelivery")));
    return settled.length > 0;
  });

  const reopenUnsentDelivery: BotAutomationStore["Service"]["reopenUnsentDelivery"] = Effect.fn(
    "BotAutomationStore.reopenUnsentDelivery",
  )(function* (input) {
    const reopened = yield* sql<{ readonly id: string }>`
      UPDATE bot_automation_deliveries
      SET status = 'accepted', error_message = NULL, completed_at = NULL, updated_at = ${input.nowIso}
      WHERE id = ${input.id} AND status = 'failed' AND thread_id IS NULL AND run_id IS NULL
        AND error_message IS NOT ${input.keepErrorMessage}
        AND error_message IS NOT ${input.keepConflictErrorMessage}
      RETURNING id
    `.pipe(Effect.mapError(mapError("reopenUnsentDelivery")));
    return reopened.length > 0;
  });

  const findDeliveriesByThreadRun: BotAutomationStore["Service"]["findDeliveriesByThreadRun"] =
    Effect.fn("BotAutomationStore.findDeliveriesByThreadRun")(function* (input) {
      const exact = yield* sql<DeliveryRow>`
        SELECT * FROM bot_automation_deliveries
        WHERE thread_id = ${input.threadId} AND run_id = ${input.runId}
      `.pipe(Effect.mapError(mapError("findDeliveriesByThreadRun.exact")));
      if (exact.length > 0) return exact.map(toDelivery);
      const fallback = yield* sql<DeliveryRow>`
        SELECT * FROM bot_automation_deliveries
        WHERE thread_id = ${input.threadId} AND run_id IS NULL AND status = 'queued'
        ORDER BY created_at ASC
        LIMIT 1
      `.pipe(Effect.mapError(mapError("findDeliveriesByThreadRun.fallback")));
      return fallback.map(toDelivery);
    });

  const reconcileStaleDeliveries: BotAutomationStore["Service"]["reconcileStaleDeliveries"] =
    Effect.fn("BotAutomationStore.reconcileStaleDeliveries")(function* (input) {
      const stale =
        input.cutoffIso === null
          ? yield* sql<{ readonly id: string }>`
              SELECT id FROM bot_automation_deliveries
              WHERE status = 'accepted' AND run_id IS NULL
            `.pipe(Effect.mapError(mapError("reconcileStaleDeliveries.select")))
          : yield* sql<{ readonly id: string }>`
              SELECT id FROM bot_automation_deliveries
              WHERE status = 'accepted' AND run_id IS NULL AND created_at < ${input.cutoffIso}
            `.pipe(Effect.mapError(mapError("reconcileStaleDeliveries.select")));
      if (stale.length === 0) return 0;
      if (input.cutoffIso === null) {
        yield* sql`
          UPDATE bot_automation_deliveries
          SET status = 'failed',
              error_message = ${input.errorMessage},
              completed_at = ${input.nowIso},
              updated_at = ${input.nowIso}
          WHERE status = 'accepted' AND run_id IS NULL
        `.pipe(Effect.mapError(mapError("reconcileStaleDeliveries.update")));
      } else {
        yield* sql`
          UPDATE bot_automation_deliveries
          SET status = 'failed',
              error_message = ${input.errorMessage},
              completed_at = ${input.nowIso},
              updated_at = ${input.nowIso}
          WHERE status = 'accepted' AND run_id IS NULL AND created_at < ${input.cutoffIso}
        `.pipe(Effect.mapError(mapError("reconcileStaleDeliveries.update")));
      }
      return stale.length;
    });

  const getRoutineMetadata: BotAutomationStore["Service"]["getRoutineMetadata"] = Effect.fn(
    "BotAutomationStore.getRoutineMetadata",
  )(function* (scheduledTaskId) {
    const rows = yield* sql<RoutineMetadataRow>`
      SELECT * FROM bot_routine_metadata WHERE scheduled_task_id = ${scheduledTaskId} LIMIT 1
    `.pipe(Effect.mapError(mapError("getRoutineMetadata")));
    return rows[0] === undefined ? null : toRoutineMetadata(rows[0]);
  });

  const listRoutineMetadata: BotAutomationStore["Service"]["listRoutineMetadata"] = Effect.fn(
    "BotAutomationStore.listRoutineMetadata",
  )(function* (taskIds) {
    const map = new Map<ScheduledTaskId, BotRoutineMetadata>();
    if (taskIds.length === 0) return map;
    const rows = yield* sql<RoutineMetadataRow>`
      SELECT * FROM bot_routine_metadata
    `.pipe(Effect.mapError(mapError("listRoutineMetadata")));
    const allowed = new Set<string>(taskIds);
    for (const row of rows) {
      if (allowed.has(row.scheduled_task_id)) {
        map.set(ScheduledTaskId.make(row.scheduled_task_id), toRoutineMetadata(row));
      }
    }
    return map;
  });

  const upsertRoutineMetadata: BotAutomationStore["Service"]["upsertRoutineMetadata"] = Effect.fn(
    "BotAutomationStore.upsertRoutineMetadata",
  )(function* (scheduledTaskId, meta) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO bot_routine_metadata (
        scheduled_task_id, delivery_mode, notification_mode, ends_at, escalate_after_seconds, updated_at
      ) VALUES (
        ${scheduledTaskId}, ${meta.deliveryMode}, ${meta.notificationMode},
        ${meta.endsAt}, ${meta.escalateAfterSeconds}, ${nowIso}
      )
      ON CONFLICT(scheduled_task_id) DO UPDATE SET
        delivery_mode = excluded.delivery_mode,
        notification_mode = excluded.notification_mode,
        ends_at = excluded.ends_at,
        escalate_after_seconds = excluded.escalate_after_seconds,
        updated_at = excluded.updated_at
    `.pipe(Effect.mapError(mapError("upsertRoutineMetadata")));
  });

  const deleteRoutineMetadata: BotAutomationStore["Service"]["deleteRoutineMetadata"] = Effect.fn(
    "BotAutomationStore.deleteRoutineMetadata",
  )(function* (scheduledTaskId) {
    yield* sql`DELETE FROM bot_routine_metadata WHERE scheduled_task_id = ${scheduledTaskId}`.pipe(
      Effect.mapError(mapError("deleteRoutineMetadata")),
    );
  });

  const listAttentionOverrides: BotAutomationStore["Service"]["listAttentionOverrides"] = Effect.fn(
    "BotAutomationStore.listAttentionOverrides",
  )(function* () {
    const rows = yield* sql<OverrideRow>`
        SELECT * FROM bot_attention_overrides
      `.pipe(Effect.mapError(mapError("listAttentionOverrides")));
    const map = new Map<string, AttentionOverrideRecord>();
    for (const row of rows) {
      map.set(row.item_id, {
        itemId: row.item_id,
        state: row.state,
        snoozeUntil: row.snooze_until === null ? null : (row.snooze_until as IsoDateTime),
        updatedAt: row.updated_at as IsoDateTime,
      });
    }
    return map;
  });

  const setAttentionOverride: BotAutomationStore["Service"]["setAttentionOverride"] = Effect.fn(
    "BotAutomationStore.setAttentionOverride",
  )(function* (input) {
    if (input.state === null) {
      yield* sql`DELETE FROM bot_attention_overrides WHERE item_id = ${input.itemId}`.pipe(
        Effect.mapError(mapError("setAttentionOverride.delete")),
      );
      return;
    }
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO bot_attention_overrides (item_id, state, snooze_until, updated_at)
      VALUES (${input.itemId}, ${input.state}, ${input.snoozeUntil}, ${nowIso})
      ON CONFLICT(item_id) DO UPDATE SET
        state = excluded.state,
        snooze_until = excluded.snooze_until,
        updated_at = excluded.updated_at
    `.pipe(Effect.mapError(mapError("setAttentionOverride.upsert")));
  });

  const listProposals: BotAutomationStore["Service"]["listProposals"] = Effect.fn(
    "BotAutomationStore.listProposals",
  )(function* (input) {
    const rows = yield* (
      input.status === undefined
        ? sql<ProposalRow>`
            SELECT * FROM bot_instruction_proposals
            WHERE bot_id = ${input.botId}
            ORDER BY created_at DESC
            LIMIT 100
          `
        : sql<ProposalRow>`
            SELECT * FROM bot_instruction_proposals
            WHERE bot_id = ${input.botId} AND status = ${input.status}
            ORDER BY created_at DESC
            LIMIT 100
          `
    ).pipe(Effect.mapError(mapError("listProposals")));
    return rows.map(toProposal);
  });

  const getProposal: BotAutomationStore["Service"]["getProposal"] = Effect.fn(
    "BotAutomationStore.getProposal",
  )(function* (proposalId) {
    const rows = yield* sql<ProposalRow>`
      SELECT * FROM bot_instruction_proposals WHERE id = ${proposalId} LIMIT 1
    `.pipe(Effect.mapError(mapError("getProposal")));
    return rows[0] === undefined ? null : toProposal(rows[0]);
  });

  const createProposal: BotAutomationStore["Service"]["createProposal"] = Effect.fn(
    "BotAutomationStore.createProposal",
  )(function* (proposal) {
    yield* sql`
      INSERT INTO bot_instruction_proposals (
        id, bot_id, target_kind, target_path, title, rationale,
        proposed_content, base_sha256, status, created_at, resolved_at
      ) VALUES (
        ${proposal.id}, ${proposal.botId}, ${proposal.targetKind}, ${proposal.targetPath},
        ${proposal.title}, ${proposal.rationale}, ${proposal.proposedContent},
        ${proposal.baseSha256}, ${proposal.status}, ${proposal.createdAt}, ${proposal.resolvedAt}
      )
    `.pipe(Effect.mapError(mapError("createProposal")));
  });

  const updateProposalStatus: BotAutomationStore["Service"]["updateProposalStatus"] = Effect.fn(
    "BotAutomationStore.updateProposalStatus",
  )(function* (input) {
    const updated = yield* sql<{ readonly id: string }>`
      UPDATE bot_instruction_proposals
      SET status = ${input.status}, resolved_at = ${input.resolvedAt}
      WHERE id = ${input.id} AND status = 'pending'
      RETURNING id
    `.pipe(Effect.mapError(mapError("updateProposalStatus")));
    return updated.length > 0;
  });

  const listChannelBindings: BotAutomationStore["Service"]["listChannelBindings"] = Effect.fn(
    "BotAutomationStore.listChannelBindings",
  )(function* (botId, channelKind) {
    const rows = yield* (
      channelKind !== undefined
        ? sql<ChannelBindingRow>`
            SELECT * FROM bot_channel_bindings
            WHERE bot_id = ${botId} AND channel_kind = ${channelKind}
            ORDER BY updated_at DESC
            LIMIT 100
          `
        : sql<ChannelBindingRow>`
            SELECT * FROM bot_channel_bindings
            WHERE bot_id = ${botId}
            ORDER BY updated_at DESC
            LIMIT 100
          `
    ).pipe(Effect.mapError(mapError("listChannelBindings")));
    return rows.map(toBinding);
  });

  const findApprovedBindingsByThread: BotAutomationStore["Service"]["findApprovedBindingsByThread"] =
    Effect.fn("BotAutomationStore.findApprovedBindingsByThread")(function* (threadId) {
      const rows = yield* sql<ChannelBindingRow>`
        SELECT * FROM bot_channel_bindings
        WHERE thread_id = ${threadId} AND pairing_status = 'approved'
        ORDER BY updated_at DESC
        LIMIT 50
      `.pipe(Effect.mapError(mapError("findApprovedBindingsByThread")));
      return rows.map(toBinding);
    });

  const countPendingChannelBindings: BotAutomationStore["Service"]["countPendingChannelBindings"] =
    Effect.fn("BotAutomationStore.countPendingChannelBindings")(function* (botId) {
      const rows = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count
        FROM bot_channel_bindings
        WHERE bot_id = ${botId} AND pairing_status = 'pending'
      `.pipe(Effect.mapError(mapError("countPendingChannelBindings")));
      return Number(rows[0]?.count ?? 0);
    });

  const findChannelBinding: BotAutomationStore["Service"]["findChannelBinding"] = Effect.fn(
    "BotAutomationStore.findChannelBinding",
  )(function* (input) {
    const rows = yield* sql<ChannelBindingRow>`
      SELECT * FROM bot_channel_bindings
      WHERE bot_id = ${input.botId}
        AND channel_kind = ${input.channelKind}
        AND external_peer_id = ${input.externalPeerId}
        AND external_chat_id = ${input.externalChatId}
      LIMIT 1
    `.pipe(Effect.mapError(mapError("findChannelBinding")));
    return rows[0] === undefined ? null : toBinding(rows[0]);
  });

  const getChannelBinding: BotAutomationStore["Service"]["getChannelBinding"] = Effect.fn(
    "BotAutomationStore.getChannelBinding",
  )(function* (bindingId) {
    const rows = yield* sql<ChannelBindingRow>`
      SELECT * FROM bot_channel_bindings WHERE id = ${bindingId} LIMIT 1
    `.pipe(Effect.mapError(mapError("getChannelBinding")));
    return rows[0] === undefined ? null : toBinding(rows[0]);
  });

  const upsertChannelBinding: BotAutomationStore["Service"]["upsertChannelBinding"] = Effect.fn(
    "BotAutomationStore.upsertChannelBinding",
  )(function* (binding) {
    yield* sql`
      INSERT INTO bot_channel_bindings (
        id, bot_id, channel_kind, external_peer_id, external_chat_id,
        display_name, thread_id, pairing_status, pairing_code_hash, pairing_code_hint,
        created_at, updated_at
      ) VALUES (
        ${binding.id}, ${binding.botId}, ${binding.channelKind}, ${binding.externalPeerId},
        ${binding.externalChatId}, ${binding.displayName}, ${binding.threadId},
        ${binding.pairingStatus}, ${binding.pairingCodeHash}, ${binding.pairingCodeHint},
        ${binding.createdAt}, ${binding.updatedAt}
      )
      ON CONFLICT(bot_id, channel_kind, external_peer_id, external_chat_id) DO UPDATE SET
        display_name = excluded.display_name,
        thread_id = excluded.thread_id,
        pairing_status = excluded.pairing_status,
        pairing_code_hash = excluded.pairing_code_hash,
        pairing_code_hint = excluded.pairing_code_hint,
        updated_at = excluded.updated_at
    `.pipe(Effect.mapError(mapError("upsertChannelBinding")));
  });

  const reservePendingChannelBinding: BotAutomationStore["Service"]["reservePendingChannelBinding"] =
    Effect.fn("BotAutomationStore.reservePendingChannelBinding")(function* ({
      binding,
      maxPending,
    }) {
      const inserted = yield* sql<{ readonly id: string }>`
        INSERT INTO bot_channel_bindings (
          id, bot_id, channel_kind, external_peer_id, external_chat_id,
          display_name, thread_id, pairing_status, pairing_code_hash, pairing_code_hint,
          created_at, updated_at
        )
        SELECT
          ${binding.id}, ${binding.botId}, ${binding.channelKind}, ${binding.externalPeerId},
          ${binding.externalChatId}, ${binding.displayName}, ${binding.threadId},
          'pending', ${binding.pairingCodeHash}, ${binding.pairingCodeHint},
          ${binding.createdAt}, ${binding.updatedAt}
        WHERE (
          SELECT COUNT(*) FROM bot_channel_bindings
          WHERE bot_id = ${binding.botId} AND pairing_status = 'pending'
        ) < ${maxPending}
        ON CONFLICT(bot_id, channel_kind, external_peer_id, external_chat_id) DO NOTHING
        RETURNING id
      `.pipe(Effect.mapError(mapError("reservePendingChannelBinding")));
      return inserted.length > 0;
    });

  const deleteChannelBindingIfPendingWithHash: BotAutomationStore["Service"]["deleteChannelBindingIfPendingWithHash"] =
    Effect.fn("BotAutomationStore.deleteChannelBindingIfPendingWithHash")(function* ({
      id,
      expectedPairingCodeHash,
    }) {
      const deleted = yield* sql<{ readonly id: string }>`
        DELETE FROM bot_channel_bindings
        WHERE id = ${id}
          AND pairing_status = 'pending'
          AND pairing_code_hash = ${expectedPairingCodeHash}
        RETURNING id
      `.pipe(Effect.mapError(mapError("deleteChannelBindingIfPendingWithHash")));
      return deleted.length > 0;
    });

  const setChannelBindingThreadIfApproved: BotAutomationStore["Service"]["setChannelBindingThreadIfApproved"] =
    Effect.fn("BotAutomationStore.setChannelBindingThreadIfApproved")(function* (input) {
      const updated = yield* sql<{ readonly id: string }>`
        UPDATE bot_channel_bindings
        SET thread_id = ${input.threadId},
            updated_at = ${input.nowIso}
        WHERE id = ${input.id} AND pairing_status = 'approved' AND thread_id IS NULL
        RETURNING id
      `.pipe(Effect.mapError(mapError("setChannelBindingThreadIfApproved")));
      return updated.length > 0;
    });

  const updateChannelBindingStatus: BotAutomationStore["Service"]["updateChannelBindingStatus"] =
    Effect.fn("BotAutomationStore.updateChannelBindingStatus")(function* (input) {
      const updated = yield* (
        input.expectedStatus !== undefined && input.expectedPairingCodeHash !== undefined
          ? sql<{ readonly id: string }>`
              UPDATE bot_channel_bindings
              SET pairing_status = ${input.status},
                  pairing_code_hash = NULL,
                  updated_at = ${input.nowIso}
              WHERE id = ${input.id}
                AND pairing_status = ${input.expectedStatus}
                AND pairing_code_hash = ${input.expectedPairingCodeHash}
              RETURNING id
            `
          : input.expectedStatus !== undefined
            ? sql<{ readonly id: string }>`
                UPDATE bot_channel_bindings
                SET pairing_status = ${input.status},
                    pairing_code_hash = NULL,
                    updated_at = ${input.nowIso}
                WHERE id = ${input.id} AND pairing_status = ${input.expectedStatus}
                RETURNING id
              `
            : sql<{ readonly id: string }>`
                UPDATE bot_channel_bindings
                SET pairing_status = ${input.status},
                    pairing_code_hash = NULL,
                    updated_at = ${input.nowIso}
                WHERE id = ${input.id}
                RETURNING id
              `
      ).pipe(Effect.mapError(mapError("updateChannelBindingStatus")));
      return updated.length > 0;
    });

  const listRooms: BotAutomationStore["Service"]["listRooms"] = Effect.fn(
    "BotAutomationStore.listRooms",
  )(function* (input) {
    const includeArchived = input?.includeArchived === true;
    const leadBotId = input?.leadBotId;
    const rows = yield* (
      leadBotId !== undefined && !includeArchived
        ? sql<BotRoomRow>`
            SELECT * FROM bot_rooms
            WHERE lead_bot_id = ${leadBotId} AND archived_at IS NULL
            ORDER BY updated_at DESC
            LIMIT 200
          `
        : leadBotId !== undefined
          ? sql<BotRoomRow>`
              SELECT * FROM bot_rooms
              WHERE lead_bot_id = ${leadBotId}
              ORDER BY updated_at DESC
              LIMIT 200
            `
          : !includeArchived
            ? sql<BotRoomRow>`
                SELECT * FROM bot_rooms
                WHERE archived_at IS NULL
                ORDER BY updated_at DESC
                LIMIT 200
              `
            : sql<BotRoomRow>`
                SELECT * FROM bot_rooms
                ORDER BY updated_at DESC
                LIMIT 200
              `
    ).pipe(Effect.mapError(mapError("listRooms")));
    return rows.map(toRoom);
  });

  const getRoom: BotAutomationStore["Service"]["getRoom"] = Effect.fn("BotAutomationStore.getRoom")(
    function* (roomId) {
      const rows = yield* sql<BotRoomRow>`
        SELECT * FROM bot_rooms WHERE id = ${roomId} LIMIT 1
      `.pipe(Effect.mapError(mapError("getRoom")));
      return rows[0] === undefined ? null : toRoom(rows[0]);
    },
  );

  const upsertRoom: BotAutomationStore["Service"]["upsertRoom"] = Effect.fn(
    "BotAutomationStore.upsertRoom",
  )(function* (room) {
    const participantsJson = encodeBotIdArrayJson([...room.participantBotIds]);
    yield* sql`
      INSERT INTO bot_rooms (
        id, name, lead_bot_id, thread_id, participant_bot_ids_json,
        created_at, updated_at, archived_at
      ) VALUES (
        ${room.id}, ${room.name}, ${room.leadBotId}, ${room.threadId}, ${participantsJson},
        ${room.createdAt}, ${room.updatedAt}, ${room.archivedAt}
      )
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        lead_bot_id = excluded.lead_bot_id,
        thread_id = excluded.thread_id,
        participant_bot_ids_json = excluded.participant_bot_ids_json,
        updated_at = excluded.updated_at,
        archived_at = excluded.archived_at
    `.pipe(Effect.mapError(mapError("upsertRoom")));
  });

  const listWorkItems: BotAutomationStore["Service"]["listWorkItems"] = Effect.fn(
    "BotAutomationStore.listWorkItems",
  )(function* (input) {
    const limit = Math.min(Math.max(input?.limit ?? 100, 1), 500);
    const rows = yield* sql<BotWorkItemRow>`
      SELECT * FROM bot_work_items
      WHERE (${input?.botId ?? null} IS NULL OR bot_id = ${input?.botId ?? null})
        AND (${input?.parentThreadId ?? null} IS NULL OR parent_thread_id = ${input?.parentThreadId ?? null})
        AND (${input?.status ?? null} IS NULL OR status = ${input?.status ?? null})
      ORDER BY updated_at DESC
      LIMIT ${limit}
    `.pipe(Effect.mapError(mapError("listWorkItems")));
    return rows.map(toWorkItem);
  });

  const getWorkItem: BotAutomationStore["Service"]["getWorkItem"] = Effect.fn(
    "BotAutomationStore.getWorkItem",
  )(function* (workId) {
    const rows = yield* sql<BotWorkItemRow>`
      SELECT * FROM bot_work_items WHERE id = ${workId} LIMIT 1
    `.pipe(Effect.mapError(mapError("getWorkItem")));
    return rows[0] === undefined ? null : toWorkItem(rows[0]);
  });

  const findWorkItemByWorkerThread: BotAutomationStore["Service"]["findWorkItemByWorkerThread"] =
    Effect.fn("BotAutomationStore.findWorkItemByWorkerThread")(function* (workerThreadId) {
      const rows = yield* sql<BotWorkItemRow>`
        SELECT * FROM bot_work_items WHERE worker_thread_id = ${workerThreadId} LIMIT 1
      `.pipe(Effect.mapError(mapError("findWorkItemByWorkerThread")));
      return rows[0] === undefined ? null : toWorkItem(rows[0]);
    });

  const upsertWorkItem: BotAutomationStore["Service"]["upsertWorkItem"] = Effect.fn(
    "BotAutomationStore.upsertWorkItem",
  )(function* (item) {
    yield* sql`
      INSERT INTO bot_work_items (
        id, bot_id, parent_thread_id, worker_thread_id, project_id,
        branch_name, worktree_path, status, title, summary, pr_url,
        created_at, updated_at, completed_at
      ) VALUES (
        ${item.id}, ${item.botId}, ${item.parentThreadId}, ${item.workerThreadId}, ${item.projectId},
        ${item.branchName}, ${item.worktreePath}, ${item.status}, ${item.title}, ${item.summary}, ${item.prUrl},
        ${item.createdAt}, ${item.updatedAt}, ${item.completedAt}
      )
      ON CONFLICT(id) DO UPDATE SET
        branch_name = excluded.branch_name,
        worktree_path = excluded.worktree_path,
        status = excluded.status,
        title = excluded.title,
        summary = excluded.summary,
        pr_url = excluded.pr_url,
        updated_at = excluded.updated_at,
        completed_at = excluded.completed_at
    `.pipe(Effect.mapError(mapError("upsertWorkItem")));
  });

  return BotAutomationStore.of({
    insertOrGetDelivery,
    getDelivery,
    updateDelivery,
    settleDelivery,
    reopenUnsentDelivery,
    findDeliveriesByThreadRun,
    reconcileStaleDeliveries,
    getRoutineMetadata,
    listRoutineMetadata,
    upsertRoutineMetadata,
    deleteRoutineMetadata,
    listAttentionOverrides,
    setAttentionOverride,
    listProposals,
    getProposal,
    createProposal,
    updateProposalStatus,
    listChannelBindings,
    findApprovedBindingsByThread,
    countPendingChannelBindings,
    findChannelBinding,
    getChannelBinding,
    upsertChannelBinding,
    reservePendingChannelBinding,
    deleteChannelBindingIfPendingWithHash,
    setChannelBindingThreadIfApproved,
    updateChannelBindingStatus,
    listRooms,
    getRoom,
    upsertRoom,
    listWorkItems,
    getWorkItem,
    findWorkItemByWorkerThread,
    upsertWorkItem,
  });
});

export const layer = Layer.effect(BotAutomationStore, make);
