import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BotAutomationService from "./BotAutomationService.ts";
import * as BotAutomationStore from "./BotAutomationStore.ts";
import * as BotConnectedAppsService from "./BotConnectedAppsService.ts";
import * as BotEventRouter from "./BotEventRouter.ts";
import * as BotHandoffService from "./BotHandoffService.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotProposalsService from "./BotProposalsService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTodayService from "./BotTodayService.ts";
import * as TelegramChannelService from "./channels/TelegramChannelAdapter.ts";

export * as BotAutomationService from "./BotAutomationService.ts";
export * as BotAutomationStore from "./BotAutomationStore.ts";
export * as BotConnectedAppsService from "./BotConnectedAppsService.ts";
export * as BotEventRouter from "./BotEventRouter.ts";
export * as BotHandoffService from "./BotHandoffService.ts";
export * as BotMemoryService from "./BotMemoryService.ts";
export * as BotProposalsService from "./BotProposalsService.ts";
export * as BotService from "./BotService.ts";
export * as BotStore from "./BotStore.ts";
export * as BotTodayService from "./BotTodayService.ts";
export * as TelegramChannelService from "./channels/TelegramChannelAdapter.ts";

const baseLayer = Layer.mergeAll(BotStore.layer, BotAutomationStore.layer, BotMemoryService.layer);

const serviceAndAppsLayer = Layer.mergeAll(
  BotConnectedAppsService.layer,
  BotService.layer,
  BotProposalsService.layer,
  BotTodayService.layer,
).pipe(Layer.provideMerge(baseLayer));

const handoffAndAppsLayer = Layer.mergeAll(
  BotHandoffService.layer,
  BotAutomationService.layer,
).pipe(Layer.provideMerge(serviceAndAppsLayer));

const channelsLayer = TelegramChannelService.layer.pipe(Layer.provideMerge(handoffAndAppsLayer));

const routerLayer = BotEventRouter.layer.pipe(Layer.provideMerge(channelsLayer));

const startRouterLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const automation = yield* BotAutomationService.BotAutomationService;
    yield* automation.reconcileStaleDeliveries().pipe(Effect.ignore({ log: true }));
    const router = yield* BotEventRouter.BotEventRouter;
    yield* router.start();
  }),
).pipe(Layer.provideMerge(routerLayer));

export const BotsLayer = startRouterLayer;
