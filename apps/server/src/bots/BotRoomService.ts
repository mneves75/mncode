import type { BotId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  BotRoom,
  BotRoomArchiveInput,
  BotRoomCreateInput,
  BotRoomListInput,
  BotRoomSendInput,
  BotRoomUpdateInput,
} from "@t3tools/contracts/botAutomation";
import { BotOperationError } from "@t3tools/contracts/bots";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as BotAutomationStore from "./BotAutomationStore.ts";
import * as BotHandoffService from "./BotHandoffService.ts";
import { extractBotMentions } from "./BotMentionParser.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";

const mapStoreError = (
  cause: BotAutomationStore.BotAutomationStoreError | BotStore.BotStoreError,
) => new BotOperationError({ code: "io_error", message: cause.message });

export class BotRoomService extends Context.Service<
  BotRoomService,
  {
    readonly listRooms: (
      input?: BotRoomListInput,
    ) => Effect.Effect<ReadonlyArray<BotRoom>, BotOperationError>;
    readonly getRoom: (roomId: string) => Effect.Effect<BotRoom, BotOperationError>;
    readonly createRoom: (input: BotRoomCreateInput) => Effect.Effect<BotRoom, BotOperationError>;
    readonly updateRoom: (input: BotRoomUpdateInput) => Effect.Effect<BotRoom, BotOperationError>;
    readonly archiveRoom: (input: BotRoomArchiveInput) => Effect.Effect<BotRoom, BotOperationError>;
    readonly sendRoomMessage: (input: BotRoomSendInput) => Effect.Effect<
      {
        readonly roomId: string;
        readonly dispatchedToLead: boolean;
        readonly dispatchedBotIds: ReadonlyArray<BotId>;
      },
      BotOperationError
    >;
  }
>()("t3/bots/BotRoomService") {}

const make = Effect.gen(function* () {
  const automationStore = yield* BotAutomationStore.BotAutomationStore;
  const botStore = yield* BotStore.BotStore;
  const botService = yield* BotService.BotService;
  const handoffs = yield* BotHandoffService.BotHandoffService;
  const random = yield* SecureRandom.SecureRandom;
  const orchestratorOpt = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);

  const requireActiveBot = Effect.fn("BotRoomService.requireActiveBot")(function* (botId: BotId) {
    const bot = yield* botStore.getBot(botId).pipe(Effect.mapError(mapStoreError));
    if (bot === null || bot.archivedAt !== null) {
      return yield* new BotOperationError({
        code: "not_found",
        message: `Bot "${botId}" was not found or is archived.`,
      });
    }
    return bot;
  });

  const listRooms: BotRoomService["Service"]["listRooms"] = Effect.fn("BotRoomService.listRooms")(
    function* (input) {
      return yield* automationStore.listRooms(input).pipe(Effect.mapError(mapStoreError));
    },
  );

  const getRoom: BotRoomService["Service"]["getRoom"] = Effect.fn("BotRoomService.getRoom")(
    function* (roomId) {
      const room = yield* automationStore.getRoom(roomId).pipe(Effect.mapError(mapStoreError));
      if (room === null) {
        return yield* new BotOperationError({ code: "not_found", message: "Bot room not found." });
      }
      return room;
    },
  );

  const createRoom: BotRoomService["Service"]["createRoom"] = Effect.fn(
    "BotRoomService.createRoom",
  )(function* (input) {
    const leadBot = yield* requireActiveBot(input.leadBotId);
    const uniqueParticipants = new Set<BotId>([leadBot.id]);
    for (const participantId of input.participantBotIds ?? []) {
      const bot = yield* requireActiveBot(participantId);
      uniqueParticipants.add(bot.id);
    }

    let threadId: ThreadId | null = input.threadId ?? null;
    if (threadId === null) {
      const projectId = (input.projectId ?? leadBot.assignedProjectIds[0]) as ProjectId | undefined;
      if (projectId !== undefined) {
        const launched = yield* botService
          .launchThread({
            botId: leadBot.id,
            projectId,
            kind: "managed",
            title: input.name,
          })
          .pipe(
            Effect.map((result) => result.threadId),
            Effect.catch(() =>
              botService.ensureMainThread({ botId: leadBot.id }).pipe(
                Effect.map((res) => res.threadId),
                Effect.orElseSucceed(() => null),
              ),
            ),
          );
        threadId = launched;
      }
    }

    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const room: BotRoom = {
      id: `room_${yield* random.uuidV4()}`,
      name: input.name,
      leadBotId: leadBot.id,
      threadId,
      participantBotIds: [...uniqueParticipants],
      createdAt: nowIso,
      updatedAt: nowIso,
      archivedAt: null,
    };
    yield* automationStore.upsertRoom(room).pipe(Effect.mapError(mapStoreError));
    yield* botStore.notifyChanged();
    return room;
  });

  const updateRoom: BotRoomService["Service"]["updateRoom"] = Effect.fn(
    "BotRoomService.updateRoom",
  )(function* (input) {
    const existing = yield* getRoom(input.roomId);
    let participants = existing.participantBotIds;
    if (input.participantBotIds !== undefined) {
      const unique = new Set<BotId>([existing.leadBotId]);
      for (const participantId of input.participantBotIds) {
        yield* requireActiveBot(participantId);
        unique.add(participantId);
      }
      participants = [...unique];
    }
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const updated: BotRoom = {
      ...existing,
      name: input.name ?? existing.name,
      participantBotIds: participants,
      updatedAt: nowIso,
    };
    yield* automationStore.upsertRoom(updated).pipe(Effect.mapError(mapStoreError));
    yield* botStore.notifyChanged();
    return updated;
  });

  const archiveRoom: BotRoomService["Service"]["archiveRoom"] = Effect.fn(
    "BotRoomService.archiveRoom",
  )(function* (input) {
    const existing = yield* getRoom(input.roomId);
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const archived: BotRoom = {
      ...existing,
      archivedAt: nowIso,
      updatedAt: nowIso,
    };
    yield* automationStore.upsertRoom(archived).pipe(Effect.mapError(mapStoreError));
    yield* botStore.notifyChanged();
    return archived;
  });

  const sendRoomMessage: BotRoomService["Service"]["sendRoomMessage"] = Effect.fn(
    "BotRoomService.sendRoomMessage",
  )(function* (input) {
    const room = yield* getRoom(input.roomId);
    if (room.archivedAt !== null) {
      return yield* new BotOperationError({
        code: "conflict",
        message: "Cannot send messages to an archived room.",
      });
    }
    const leadBot = yield* requireActiveBot(room.leadBotId);
    const roomThreadId =
      room.threadId ??
      (yield* botService
        .ensureMainThread({ botId: leadBot.id })
        .pipe(Effect.map((r) => r.threadId)));
    const allowedParticipantIds = new Set(room.participantBotIds);
    const mentionedHandles = extractBotMentions(input.message);

    const dispatchedBotIds: Array<BotId> = [];
    let dispatchedToLead = false;
    for (const handle of mentionedHandles) {
      const target = yield* botStore.getBotByHandle(handle).pipe(Effect.mapError(mapStoreError));
      if (target === null || target.archivedAt !== null) continue;
      if (!allowedParticipantIds.has(target.id)) continue;
      if (target.id === leadBot.id) {
        dispatchedToLead = true;
        continue;
      }
      yield* handoffs
        .create({
          fromBotId: leadBot.id,
          toBotIdOrHandle: target.handle,
          sourceThreadId: roomThreadId,
          prompt: input.message,
        })
        .pipe(
          Effect.tap(() => Effect.sync(() => dispatchedBotIds.push(target.id))),
          Effect.catch((cause) =>
            Effect.logWarning("Failed to dispatch room mention handoff.", {
              roomId: room.id,
              targetBotId: target.id,
              cause,
            }),
          ),
        );
    }

    if (dispatchedBotIds.length === 0 || dispatchedToLead) {
      dispatchedToLead = true;
      if (Option.isSome(orchestratorOpt)) {
        yield* orchestratorOpt.value
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`bot_room_${yield* random.uuidV4()}`),
            messageId: MessageId.make(`msg_room_${yield* random.uuidV4()}`),
            threadId: roomThreadId,
            text: input.message,
            attachments: [],
            createdBy: "user",
            creationSource: "server",
            explicitQueue: true,
            dispatchMode: { type: "start_immediately" },
          })
          .pipe(
            Effect.mapError(
              (err) => new BotOperationError({ code: "io_error", message: err.message }),
            ),
          );
      }
    }

    if (room.threadId === null) {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      yield* automationStore
        .upsertRoom({ ...room, threadId: roomThreadId, updatedAt: nowIso })
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Failed to persist room thread link.", {
              roomId: room.id,
              roomThreadId,
              cause,
            }),
          ),
          Effect.ignore,
        );
    }

    return {
      roomId: room.id,
      dispatchedToLead,
      dispatchedBotIds: dispatchedToLead ? [leadBot.id, ...dispatchedBotIds] : dispatchedBotIds,
    };
  });

  return BotRoomService.of({
    listRooms,
    getRoom,
    createRoom,
    updateRoom,
    archiveRoom,
    sendRoomMessage,
  });
});

export const layer = Layer.effect(BotRoomService, make);
