import type { BotId } from "@t3tools/contracts/baseSchemas";
import type { BotChannelBinding, BotChannelKind } from "@t3tools/contracts/botAutomation";
import { BotOperationError, type BotChannelsUpsertInput } from "@t3tools/contracts/bots";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BotAutomationStore from "../BotAutomationStore.ts";
import type { ChannelWebhookResult } from "./ChannelTypes.ts";
import * as DiscordChannelService from "./DiscordChannelAdapter.ts";
import * as SlackChannelService from "./SlackChannelAdapter.ts";
import * as TelegramChannelService from "./TelegramChannelAdapter.ts";
import * as WhatsAppChannelService from "./WhatsAppChannelAdapter.ts";

export class BotChannelRouter extends Context.Service<
  BotChannelRouter,
  {
    readonly listBindings: (
      botId: BotId,
      channelKind?: BotChannelKind,
    ) => Effect.Effect<
      { readonly bindings: ReadonlyArray<BotChannelBinding>; readonly configured: boolean },
      BotOperationError
    >;
    readonly configure: (
      input: BotChannelsUpsertInput,
    ) => Effect.Effect<{ readonly configured: boolean }, BotOperationError>;
    readonly approvePairing: (input: {
      readonly bindingId: string;
      readonly pairingCode: string;
    }) => Effect.Effect<BotChannelBinding, BotOperationError>;
    readonly revokeBinding: (
      bindingId: string,
    ) => Effect.Effect<BotChannelBinding, BotOperationError>;
    readonly handleTelegramWebhook: TelegramChannelService.TelegramChannelService["Service"]["handleWebhook"];
    readonly handleWhatsAppChallenge: WhatsAppChannelService.WhatsAppChannelService["Service"]["verifyChallenge"];
    readonly handleWhatsAppWebhook: (input: {
      readonly botId: string;
      readonly signatureHeader: string | undefined;
      readonly rawBody: Uint8Array;
      readonly parsedBody: unknown;
    }) => Effect.Effect<ChannelWebhookResult, BotOperationError>;
    readonly handleSlackWebhook: SlackChannelService.SlackChannelService["Service"]["handleWebhook"];
    readonly handleDiscordWebhook: DiscordChannelService.DiscordChannelService["Service"]["handleWebhook"];
  }
>()("t3/bots/channels/BotChannelRouter") {}

const make = Effect.gen(function* () {
  const automationStore = yield* BotAutomationStore.BotAutomationStore;
  const telegram = yield* TelegramChannelService.TelegramChannelService;
  const whatsapp = yield* WhatsAppChannelService.WhatsAppChannelService;
  const slack = yield* SlackChannelService.SlackChannelService;
  const discord = yield* DiscordChannelService.DiscordChannelService;

  const adapterForBinding = Effect.fn("BotChannelRouter.adapterForBinding")(function* (
    bindingId: string,
  ) {
    const binding = yield* automationStore
      .getChannelBinding(bindingId)
      .pipe(
        Effect.mapError((e) => new BotOperationError({ code: "io_error", message: e.message })),
      );
    if (binding === null) {
      return yield* new BotOperationError({
        code: "not_found",
        message: "Channel binding not found.",
      });
    }
    switch (binding.channelKind) {
      case "telegram":
        return telegram;
      case "whatsapp":
        return whatsapp;
      case "slack":
        return slack;
      case "discord":
        return discord;
    }
  });

  const listBindings: BotChannelRouter["Service"]["listBindings"] = Effect.fn(
    "BotChannelRouter.listBindings",
  )(function* (botId, channelKind) {
    if (channelKind === "telegram" || channelKind === undefined) {
      const tg = yield* telegram.listBindings(botId);
      if (channelKind === "telegram") return tg;
      const [wa, sl, dc] = yield* Effect.all([
        whatsapp.listBindings(botId),
        slack.listBindings(botId),
        discord.listBindings(botId),
      ]);
      return {
        bindings: [...tg.bindings, ...wa.bindings, ...sl.bindings, ...dc.bindings],
        configured: tg.configured || wa.configured || sl.configured || dc.configured,
      };
    }
    if (channelKind === "whatsapp") return yield* whatsapp.listBindings(botId);
    if (channelKind === "slack") return yield* slack.listBindings(botId);
    return yield* discord.listBindings(botId);
  });

  const configure: BotChannelRouter["Service"]["configure"] = Effect.fn(
    "BotChannelRouter.configure",
  )(function* (input) {
    switch (input.channelKind) {
      case "telegram":
        return yield* telegram.configure(input);
      case "whatsapp":
        return yield* whatsapp.configure(input);
      case "slack":
        return yield* slack.configure(input);
      case "discord":
        return yield* discord.configure(input);
    }
  });

  const approvePairing: BotChannelRouter["Service"]["approvePairing"] = Effect.fn(
    "BotChannelRouter.approvePairing",
  )(function* (input) {
    const adapter = yield* adapterForBinding(input.bindingId);
    return yield* adapter.approvePairing(input);
  });

  const revokeBinding: BotChannelRouter["Service"]["revokeBinding"] = Effect.fn(
    "BotChannelRouter.revokeBinding",
  )(function* (bindingId) {
    const adapter = yield* adapterForBinding(bindingId);
    return yield* adapter.revokeBinding(bindingId);
  });

  return BotChannelRouter.of({
    listBindings,
    configure,
    approvePairing,
    revokeBinding,
    handleTelegramWebhook: telegram.handleWebhook,
    handleWhatsAppChallenge: whatsapp.verifyChallenge,
    handleWhatsAppWebhook: whatsapp.handleWebhook,
    handleSlackWebhook: slack.handleWebhook,
    handleDiscordWebhook: discord.handleWebhook,
  });
});

export const layer = Layer.effect(BotChannelRouter, make);
