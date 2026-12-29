import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  BotChannelsApprovePairingInput,
  BotChannelsListInput,
  BotChannelsListResult,
  BotChannelsRevokeInput,
  BotChannelsUpsertInput,
  BotChannelsUpsertResult,
  BotChannelMutationResult,
  BotConnectedAppConfigureInput,
  BotConnectedAppConfigureResult,
  BotConnectedAppsCatalogInput,
  BotConnectedAppsCatalogResult,
  BotConnectedAppSetupRecipeInput,
  BotConnectedAppSetupRecipeResult,
  BotCreateInput,
  BotDeleteInput,
  BotDeleteResult,
  BotEnsureMainThreadInput,
  BotEnsureMainThreadResult,
  BotGetInput,
  BotGetResult,
  BotHandoffCancelInput,
  BotHandoffCreateInput,
  BotHandoffListInput,
  BotHandoffListResult,
  BotHandoffMutationResult,
  BotInboxDismissInput,
  BotInboxListInput,
  BotInboxListResult,
  BotInboxRespondInput,
  BotInboxRespondResult,
  BotListInput,
  BotListResult,
  BotMemoryDeleteInput,
  BotMemoryDeleteResult,
  BotMemoryListInput,
  BotMemoryListResult,
  BotMemoryReadInput,
  BotMemoryReadResult,
  BotMemoryWriteInput,
  BotMemoryWriteResult,
  BotMutationResult,
  BotOperationError,
  BotPlaybookDeleteInput,
  BotPlaybookDeleteResult,
  BotPlaybookListInput,
  BotPlaybookListResult,
  BotPlaybookSaveInput,
  BotPlaybookSaveResult,
  BotProposalMutationResult,
  BotProposalsCreateInput,
  BotProposalsListInput,
  BotProposalsListResult,
  BotProposalsResolveInput,
  BotRoomMutationResult,
  BotRoomSendResult,
  BotRoomsListResult,
  BotRoutineDeleteInput,
  BotRoutineDeleteResult,
  BotRoutineListInput,
  BotRoutineListResult,
  BotRoutineRunTestInput,
  BotRoutineRunTestResult,
  BotRoutineUpsertInput,
  BotRoutineUpsertResult,
  BotSettingsGetInput,
  BotSettingsResult,
  BotSettingsUpdateInput,
  BotThreadsLaunchInput,
  BotThreadsLaunchResult,
  BotThreadsListInput,
  BotThreadsListResult,
  BotTodayGetInput,
  BotTodaySetOverrideInput,
  BotTodaySetOverrideResult,
  BotUpdateInput,
  BotWorkListResult,
  BotWorkMutationResult,
} from "./bots.ts";
import {
  BotRoomArchiveInput,
  BotRoomCreateInput,
  BotRoomListInput,
  BotRoomSendInput,
  BotRoomUpdateInput,
  BotTodayDigestResult,
  BotWorkCancelInput,
  BotWorkListInput,
  BotWorkSpawnInput,
} from "./botAutomation.ts";

export const BOT_WS_METHODS = {
  botsSubscribe: "bots.subscribe",
  botsList: "bots.list",
  botsGet: "bots.get",
  botsCreate: "bots.create",
  botsUpdate: "bots.update",
  botsDelete: "bots.delete",
  botsEnsureMainThread: "bots.ensureMainThread",
  botsInboxList: "bots.inbox.list",
  botsInboxRespond: "bots.inbox.respond",
  botsInboxDismiss: "bots.inbox.dismiss",
  botsThreadsList: "bots.threads.list",
  botsThreadsLaunch: "bots.threads.launch",
  botsMemoryList: "bots.memory.list",
  botsMemoryRead: "bots.memory.read",
  botsMemoryWrite: "bots.memory.write",
  botsMemoryDelete: "bots.memory.delete",
  botsPlaybooksList: "bots.playbooks.list",
  botsPlaybooksSave: "bots.playbooks.save",
  botsPlaybooksDelete: "bots.playbooks.delete",
  botsRoutinesList: "bots.routines.list",
  botsRoutinesUpsert: "bots.routines.upsert",
  botsRoutinesDelete: "bots.routines.delete",
  botsRoutinesRunTest: "bots.routines.runTest",
  botsHandoffsList: "bots.handoffs.list",
  botsHandoffsCreate: "bots.handoffs.create",
  botsHandoffsCancel: "bots.handoffs.cancel",
  botsConnectedAppsCatalog: "bots.connectedApps.catalog",
  botsConnectedAppsSetupRecipe: "bots.connectedApps.setupRecipe",
  botsConnectedAppsConfigure: "bots.connectedApps.configure",
  botsSettingsGet: "bots.settings.get",
  botsSettingsUpdate: "bots.settings.update",
  botsTodayGet: "bots.today.get",
  botsTodaySetOverride: "bots.today.setOverride",
  botsProposalsList: "bots.proposals.list",
  botsProposalsCreate: "bots.proposals.create",
  botsProposalsResolve: "bots.proposals.resolve",
  botsChannelsList: "bots.channels.list",
  botsChannelsUpsert: "bots.channels.upsert",
  botsChannelsApprovePairing: "bots.channels.approvePairing",
  botsChannelsRevoke: "bots.channels.revoke",
  botsRoomsList: "bots.rooms.list",
  botsRoomsCreate: "bots.rooms.create",
  botsRoomsUpdate: "bots.rooms.update",
  botsRoomsArchive: "bots.rooms.archive",
  botsRoomsSend: "bots.rooms.send",
  botsWorkList: "bots.work.list",
  botsWorkSpawn: "bots.work.spawn",
  botsWorkCancel: "bots.work.cancel",
} as const;

const BotRpcError = Schema.Union([BotOperationError, EnvironmentAuthorizationError]);

const WsBotsSubscribeRpc = Rpc.make(BOT_WS_METHODS.botsSubscribe, {
  payload: BotListInput,
  success: BotListResult,
  error: BotRpcError,
  stream: true,
});

const WsBotsListRpc = Rpc.make(BOT_WS_METHODS.botsList, {
  payload: BotListInput,
  success: BotListResult,
  error: BotRpcError,
});

const WsBotsGetRpc = Rpc.make(BOT_WS_METHODS.botsGet, {
  payload: BotGetInput,
  success: BotGetResult,
  error: BotRpcError,
});

const WsBotsCreateRpc = Rpc.make(BOT_WS_METHODS.botsCreate, {
  payload: BotCreateInput,
  success: BotMutationResult,
  error: BotRpcError,
});

const WsBotsUpdateRpc = Rpc.make(BOT_WS_METHODS.botsUpdate, {
  payload: BotUpdateInput,
  success: BotMutationResult,
  error: BotRpcError,
});

const WsBotsDeleteRpc = Rpc.make(BOT_WS_METHODS.botsDelete, {
  payload: BotDeleteInput,
  success: BotDeleteResult,
  error: BotRpcError,
});

const WsBotsEnsureMainThreadRpc = Rpc.make(BOT_WS_METHODS.botsEnsureMainThread, {
  payload: BotEnsureMainThreadInput,
  success: BotEnsureMainThreadResult,
  error: BotRpcError,
});

const WsBotsInboxListRpc = Rpc.make(BOT_WS_METHODS.botsInboxList, {
  payload: BotInboxListInput,
  success: BotInboxListResult,
  error: BotRpcError,
});

const WsBotsInboxRespondRpc = Rpc.make(BOT_WS_METHODS.botsInboxRespond, {
  payload: BotInboxRespondInput,
  success: BotInboxRespondResult,
  error: BotRpcError,
});

const WsBotsInboxDismissRpc = Rpc.make(BOT_WS_METHODS.botsInboxDismiss, {
  payload: BotInboxDismissInput,
  success: BotInboxRespondResult,
  error: BotRpcError,
});

const WsBotsThreadsListRpc = Rpc.make(BOT_WS_METHODS.botsThreadsList, {
  payload: BotThreadsListInput,
  success: BotThreadsListResult,
  error: BotRpcError,
});

const WsBotsThreadsLaunchRpc = Rpc.make(BOT_WS_METHODS.botsThreadsLaunch, {
  payload: BotThreadsLaunchInput,
  success: BotThreadsLaunchResult,
  error: BotRpcError,
});

const WsBotsMemoryListRpc = Rpc.make(BOT_WS_METHODS.botsMemoryList, {
  payload: BotMemoryListInput,
  success: BotMemoryListResult,
  error: BotRpcError,
});

const WsBotsMemoryReadRpc = Rpc.make(BOT_WS_METHODS.botsMemoryRead, {
  payload: BotMemoryReadInput,
  success: BotMemoryReadResult,
  error: BotRpcError,
});

const WsBotsMemoryWriteRpc = Rpc.make(BOT_WS_METHODS.botsMemoryWrite, {
  payload: BotMemoryWriteInput,
  success: BotMemoryWriteResult,
  error: BotRpcError,
});

const WsBotsMemoryDeleteRpc = Rpc.make(BOT_WS_METHODS.botsMemoryDelete, {
  payload: BotMemoryDeleteInput,
  success: BotMemoryDeleteResult,
  error: BotRpcError,
});

const WsBotsPlaybooksListRpc = Rpc.make(BOT_WS_METHODS.botsPlaybooksList, {
  payload: BotPlaybookListInput,
  success: BotPlaybookListResult,
  error: BotRpcError,
});

const WsBotsPlaybooksSaveRpc = Rpc.make(BOT_WS_METHODS.botsPlaybooksSave, {
  payload: BotPlaybookSaveInput,
  success: BotPlaybookSaveResult,
  error: BotRpcError,
});

const WsBotsPlaybooksDeleteRpc = Rpc.make(BOT_WS_METHODS.botsPlaybooksDelete, {
  payload: BotPlaybookDeleteInput,
  success: BotPlaybookDeleteResult,
  error: BotRpcError,
});

const WsBotsRoutinesListRpc = Rpc.make(BOT_WS_METHODS.botsRoutinesList, {
  payload: BotRoutineListInput,
  success: BotRoutineListResult,
  error: BotRpcError,
});

const WsBotsRoutinesUpsertRpc = Rpc.make(BOT_WS_METHODS.botsRoutinesUpsert, {
  payload: BotRoutineUpsertInput,
  success: BotRoutineUpsertResult,
  error: BotRpcError,
});

const WsBotsRoutinesDeleteRpc = Rpc.make(BOT_WS_METHODS.botsRoutinesDelete, {
  payload: BotRoutineDeleteInput,
  success: BotRoutineDeleteResult,
  error: BotRpcError,
});

const WsBotsRoutinesRunTestRpc = Rpc.make(BOT_WS_METHODS.botsRoutinesRunTest, {
  payload: BotRoutineRunTestInput,
  success: BotRoutineRunTestResult,
  error: BotRpcError,
});

const WsBotsHandoffsListRpc = Rpc.make(BOT_WS_METHODS.botsHandoffsList, {
  payload: BotHandoffListInput,
  success: BotHandoffListResult,
  error: BotRpcError,
});

const WsBotsHandoffsCreateRpc = Rpc.make(BOT_WS_METHODS.botsHandoffsCreate, {
  payload: BotHandoffCreateInput,
  success: BotHandoffMutationResult,
  error: BotRpcError,
});

const WsBotsHandoffsCancelRpc = Rpc.make(BOT_WS_METHODS.botsHandoffsCancel, {
  payload: BotHandoffCancelInput,
  success: BotHandoffMutationResult,
  error: BotRpcError,
});

const WsBotsConnectedAppsCatalogRpc = Rpc.make(BOT_WS_METHODS.botsConnectedAppsCatalog, {
  payload: BotConnectedAppsCatalogInput,
  success: BotConnectedAppsCatalogResult,
  error: BotRpcError,
});

const WsBotsConnectedAppsSetupRecipeRpc = Rpc.make(BOT_WS_METHODS.botsConnectedAppsSetupRecipe, {
  payload: BotConnectedAppSetupRecipeInput,
  success: BotConnectedAppSetupRecipeResult,
  error: BotRpcError,
});

const WsBotsConnectedAppsConfigureRpc = Rpc.make(BOT_WS_METHODS.botsConnectedAppsConfigure, {
  payload: BotConnectedAppConfigureInput,
  success: BotConnectedAppConfigureResult,
  error: BotRpcError,
});

const WsBotsSettingsGetRpc = Rpc.make(BOT_WS_METHODS.botsSettingsGet, {
  payload: BotSettingsGetInput,
  success: BotSettingsResult,
  error: BotRpcError,
});

const WsBotsSettingsUpdateRpc = Rpc.make(BOT_WS_METHODS.botsSettingsUpdate, {
  payload: BotSettingsUpdateInput,
  success: BotSettingsResult,
  error: BotRpcError,
});

const WsBotsTodayGetRpc = Rpc.make(BOT_WS_METHODS.botsTodayGet, {
  payload: BotTodayGetInput,
  success: BotTodayDigestResult,
  error: BotRpcError,
});

const WsBotsTodaySetOverrideRpc = Rpc.make(BOT_WS_METHODS.botsTodaySetOverride, {
  payload: BotTodaySetOverrideInput,
  success: BotTodaySetOverrideResult,
  error: BotRpcError,
});

const WsBotsProposalsListRpc = Rpc.make(BOT_WS_METHODS.botsProposalsList, {
  payload: BotProposalsListInput,
  success: BotProposalsListResult,
  error: BotRpcError,
});

const WsBotsProposalsCreateRpc = Rpc.make(BOT_WS_METHODS.botsProposalsCreate, {
  payload: BotProposalsCreateInput,
  success: BotProposalMutationResult,
  error: BotRpcError,
});

const WsBotsProposalsResolveRpc = Rpc.make(BOT_WS_METHODS.botsProposalsResolve, {
  payload: BotProposalsResolveInput,
  success: BotProposalMutationResult,
  error: BotRpcError,
});

const WsBotsChannelsListRpc = Rpc.make(BOT_WS_METHODS.botsChannelsList, {
  payload: BotChannelsListInput,
  success: BotChannelsListResult,
  error: BotRpcError,
});

const WsBotsChannelsUpsertRpc = Rpc.make(BOT_WS_METHODS.botsChannelsUpsert, {
  payload: BotChannelsUpsertInput,
  success: BotChannelsUpsertResult,
  error: BotRpcError,
});

const WsBotsChannelsApprovePairingRpc = Rpc.make(BOT_WS_METHODS.botsChannelsApprovePairing, {
  payload: BotChannelsApprovePairingInput,
  success: BotChannelMutationResult,
  error: BotRpcError,
});

const WsBotsChannelsRevokeRpc = Rpc.make(BOT_WS_METHODS.botsChannelsRevoke, {
  payload: BotChannelsRevokeInput,
  success: BotChannelMutationResult,
  error: BotRpcError,
});

const WsBotsRoomsListRpc = Rpc.make(BOT_WS_METHODS.botsRoomsList, {
  payload: BotRoomListInput,
  success: BotRoomsListResult,
  error: BotRpcError,
});

const WsBotsRoomsCreateRpc = Rpc.make(BOT_WS_METHODS.botsRoomsCreate, {
  payload: BotRoomCreateInput,
  success: BotRoomMutationResult,
  error: BotRpcError,
});

const WsBotsRoomsUpdateRpc = Rpc.make(BOT_WS_METHODS.botsRoomsUpdate, {
  payload: BotRoomUpdateInput,
  success: BotRoomMutationResult,
  error: BotRpcError,
});

const WsBotsRoomsArchiveRpc = Rpc.make(BOT_WS_METHODS.botsRoomsArchive, {
  payload: BotRoomArchiveInput,
  success: BotRoomMutationResult,
  error: BotRpcError,
});

const WsBotsRoomsSendRpc = Rpc.make(BOT_WS_METHODS.botsRoomsSend, {
  payload: BotRoomSendInput,
  success: BotRoomSendResult,
  error: BotRpcError,
});

const WsBotsWorkListRpc = Rpc.make(BOT_WS_METHODS.botsWorkList, {
  payload: BotWorkListInput,
  success: BotWorkListResult,
  error: BotRpcError,
});

const WsBotsWorkSpawnRpc = Rpc.make(BOT_WS_METHODS.botsWorkSpawn, {
  payload: BotWorkSpawnInput,
  success: BotWorkMutationResult,
  error: BotRpcError,
});

const WsBotsWorkCancelRpc = Rpc.make(BOT_WS_METHODS.botsWorkCancel, {
  payload: BotWorkCancelInput,
  success: BotWorkMutationResult,
  error: BotRpcError,
});

export const BotWsRpcs = [
  WsBotsSubscribeRpc,
  WsBotsListRpc,
  WsBotsGetRpc,
  WsBotsCreateRpc,
  WsBotsUpdateRpc,
  WsBotsDeleteRpc,
  WsBotsEnsureMainThreadRpc,
  WsBotsInboxListRpc,
  WsBotsInboxRespondRpc,
  WsBotsInboxDismissRpc,
  WsBotsThreadsListRpc,
  WsBotsThreadsLaunchRpc,
  WsBotsMemoryListRpc,
  WsBotsMemoryReadRpc,
  WsBotsMemoryWriteRpc,
  WsBotsMemoryDeleteRpc,
  WsBotsPlaybooksListRpc,
  WsBotsPlaybooksSaveRpc,
  WsBotsPlaybooksDeleteRpc,
  WsBotsRoutinesListRpc,
  WsBotsRoutinesUpsertRpc,
  WsBotsRoutinesDeleteRpc,
  WsBotsRoutinesRunTestRpc,
  WsBotsHandoffsListRpc,
  WsBotsHandoffsCreateRpc,
  WsBotsHandoffsCancelRpc,
  WsBotsConnectedAppsCatalogRpc,
  WsBotsConnectedAppsSetupRecipeRpc,
  WsBotsConnectedAppsConfigureRpc,
  WsBotsSettingsGetRpc,
  WsBotsSettingsUpdateRpc,
  WsBotsTodayGetRpc,
  WsBotsTodaySetOverrideRpc,
  WsBotsProposalsListRpc,
  WsBotsProposalsCreateRpc,
  WsBotsProposalsResolveRpc,
  WsBotsChannelsListRpc,
  WsBotsChannelsUpsertRpc,
  WsBotsChannelsApprovePairingRpc,
  WsBotsChannelsRevokeRpc,
  WsBotsRoomsListRpc,
  WsBotsRoomsCreateRpc,
  WsBotsRoomsUpdateRpc,
  WsBotsRoomsArchiveRpc,
  WsBotsRoomsSendRpc,
  WsBotsWorkListRpc,
  WsBotsWorkSpawnRpc,
  WsBotsWorkCancelRpc,
] as const;
