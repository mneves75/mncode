import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BotAutomationService from "./BotAutomationService.ts";
import * as BotAutomationStore from "./BotAutomationStore.ts";
import * as BotConnectedAppsService from "./BotConnectedAppsService.ts";
import * as BotEventRouter from "./BotEventRouter.ts";
import * as BotHandoffService from "./BotHandoffService.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotProposalsService from "./BotProposalsService.ts";
import * as BotRoomService from "./BotRoomService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTodayService from "./BotTodayService.ts";
import * as BotWorkService from "./BotWorkService.ts";
import * as BotChannelRouter from "./channels/BotChannelRouter.ts";
import * as ChannelOutboundService from "./channels/ChannelOutboundService.ts";
import * as DiscordChannelService from "./channels/DiscordChannelAdapter.ts";
import * as SlackChannelService from "./channels/SlackChannelAdapter.ts";
import * as TelegramChannelService from "./channels/TelegramChannelAdapter.ts";
import * as WhatsAppChannelService from "./channels/WhatsAppChannelAdapter.ts";

export * as BotAutomationService from "./BotAutomationService.ts";
export * as BotAutomationStore from "./BotAutomationStore.ts";
export * as BotConnectedAppsService from "./BotConnectedAppsService.ts";
export * as BotEventRouter from "./BotEventRouter.ts";
export * as BotHandoffService from "./BotHandoffService.ts";
export * as BotMemoryService from "./BotMemoryService.ts";
export * as BotProposalsService from "./BotProposalsService.ts";
export * as BotRoomService from "./BotRoomService.ts";
export * as BotService from "./BotService.ts";
export * as BotStore from "./BotStore.ts";
export * as BotTodayService from "./BotTodayService.ts";
export * as BotWorkService from "./BotWorkService.ts";
export * as BotChannelRouter from "./channels/BotChannelRouter.ts";
export * as ChannelOutboundService from "./channels/ChannelOutboundService.ts";
export * as DiscordChannelService from "./channels/DiscordChannelAdapter.ts";
export * as SlackChannelService from "./channels/SlackChannelAdapter.ts";
export * as TelegramChannelService from "./channels/TelegramChannelAdapter.ts";
export * as WhatsAppChannelService from "./channels/WhatsAppChannelAdapter.ts";

const baseLayer = Layer.mergeAll(BotStore.layer, BotAutomationStore.layer, BotMemoryService.layer);

const outboundLayer = ChannelOutboundService.layer.pipe(Layer.provideMerge(baseLayer));

const serviceAndAppsLayer = Layer.mergeAll(
  BotConnectedAppsService.layer,
  BotService.layer,
  BotProposalsService.layer,
  BotTodayService.layer,
).pipe(Layer.provideMerge(outboundLayer));

const handoffAndAppsLayer = Layer.mergeAll(
  BotHandoffService.layer,
  BotAutomationService.layer,
  BotWorkService.layer,
).pipe(Layer.provideMerge(serviceAndAppsLayer));

const roomsLayer = BotRoomService.layer.pipe(Layer.provideMerge(handoffAndAppsLayer));

const routerLayer = BotEventRouter.layer.pipe(Layer.provideMerge(roomsLayer));

const channelsLayer = Layer.mergeAll(
  TelegramChannelService.layer,
  WhatsAppChannelService.layer,
  SlackChannelService.layer,
  DiscordChannelService.layer,
).pipe(Layer.provideMerge(routerLayer));

const channelRouterLayer = BotChannelRouter.layer.pipe(Layer.provideMerge(channelsLayer));

const startRouterLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const automation = yield* BotAutomationService.BotAutomationService;
    yield* automation.reconcileStaleDeliveries().pipe(Effect.ignore({ log: true }));
    const router = yield* BotEventRouter.BotEventRouter;
    yield* router.start();
  }),
).pipe(Layer.provideMerge(channelRouterLayer));

export const BotsLayer = startRouterLayer;
