import type { BotId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotInboxItem } from "@t3tools/contracts/bots";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { channelSecretKeyFor, telegramSecretKeyFor } from "../BotAutomationPolicy.ts";
import * as BotAutomationStore from "../BotAutomationStore.ts";
import {
  buildInboxButtons,
  chunkChannelText,
  type ChannelInteractiveButton,
} from "./ChannelTypes.ts";
import {
  defaultDiscordOutboundTransport,
  DiscordOutboundTransport,
} from "./DiscordChannelAdapter.ts";
import { defaultSlackOutboundTransport, SlackOutboundTransport } from "./SlackChannelAdapter.ts";
import {
  defaultTelegramOutboundTransport,
  TelegramOutboundTransport,
} from "./TelegramChannelAdapter.ts";
import {
  defaultWhatsAppOutboundTransport,
  WhatsAppOutboundTransport,
} from "./WhatsAppChannelAdapter.ts";

const TELEGRAM_MAX_CHARS = 4000;
const WHATSAPP_MAX_CHARS = 4000;
const SLACK_MAX_CHARS = 3500;
const DISCORD_MAX_CHARS = 1950;

export class ChannelOutboundService extends Context.Service<
  ChannelOutboundService,
  {
    readonly deliverThreadReply: (input: {
      readonly botId: BotId;
      readonly threadId: ThreadId;
      readonly text: string;
    }) => Effect.Effect<number>;
    readonly deliverInboxPrompt: (input: {
      readonly botId: BotId;
      readonly threadId: ThreadId;
      readonly item: BotInboxItem;
    }) => Effect.Effect<number>;
  }
>()("t3/bots/channels/ChannelOutboundService") {}

const make = Effect.gen(function* () {
  const automationStore = yield* BotAutomationStore.BotAutomationStore;
  const secretStoreOpt = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
  const telegramOpt = yield* Effect.serviceOption(TelegramOutboundTransport);
  const whatsappOpt = yield* Effect.serviceOption(WhatsAppOutboundTransport);
  const slackOpt = yield* Effect.serviceOption(SlackOutboundTransport);
  const discordOpt = yield* Effect.serviceOption(DiscordOutboundTransport);

  const telegram = Option.isSome(telegramOpt)
    ? telegramOpt.value
    : defaultTelegramOutboundTransport;
  const whatsapp = Option.isSome(whatsappOpt)
    ? whatsappOpt.value
    : defaultWhatsAppOutboundTransport;
  const slack = Option.isSome(slackOpt) ? slackOpt.value : defaultSlackOutboundTransport;
  const discord = Option.isSome(discordOpt) ? discordOpt.value : defaultDiscordOutboundTransport;

  const getSecret = (key: string) =>
    Option.isNone(secretStoreOpt)
      ? Effect.undefined
      : secretStoreOpt.value.get(key).pipe(
          Effect.map((val) =>
            Option.isSome(val) ? new TextDecoder().decode(val.value) : undefined,
          ),
          Effect.orElseSucceed(() => undefined),
        );

  const sendToBinding = Effect.fn("ChannelOutboundService.sendToBinding")(function* (input: {
    readonly binding: BotAutomationStore.StoredChannelBinding;
    readonly text: string;
    readonly buttons?: ReadonlyArray<ChannelInteractiveButton> | undefined;
  }) {
    const { binding } = input;
    const buttons = input.buttons && input.buttons.length > 0 ? input.buttons : undefined;

    if (binding.channelKind === "telegram") {
      const botToken = yield* getSecret(telegramSecretKeyFor(binding.botId, "botToken"));
      if (!botToken) return false;
      const chunks = chunkChannelText(input.text, TELEGRAM_MAX_CHARS);
      for (let i = 0; i < chunks.length; i++) {
        const isLast = i === chunks.length - 1;
        const replyMarkup =
          isLast && buttons !== undefined
            ? {
                inline_keyboard: [
                  buttons
                    .slice(0, 4)
                    .map((b) => ({ text: b.label, callback_data: b.callbackData })),
                ],
              }
            : undefined;
        const ok = yield* telegram
          .sendMessage({
            botToken,
            chatId: binding.externalChatId,
            text: chunks[i]!,
            ...(replyMarkup !== undefined ? { replyMarkup } : {}),
          })
          .pipe(
            Effect.as(true),
            Effect.catch((err) =>
              Effect.logWarning("Failed delivering outbound Telegram message", {
                botId: binding.botId,
                bindingId: binding.id,
                code: err.code,
              }).pipe(Effect.as(false)),
            ),
          );
        if (!ok) return false;
      }
      return chunks.length > 0;
    }

    if (binding.channelKind === "whatsapp") {
      const [accessToken, phoneNumberId] = yield* Effect.all([
        getSecret(channelSecretKeyFor(binding.botId, "whatsapp", "botToken")),
        getSecret(channelSecretKeyFor(binding.botId, "whatsapp", "phoneNumberId")),
      ]);
      if (!accessToken || !phoneNumberId) return false;
      const chunks = chunkChannelText(input.text, WHATSAPP_MAX_CHARS);
      for (let i = 0; i < chunks.length; i++) {
        const isLast = i === chunks.length - 1;
        const ok = yield* whatsapp
          .sendMessage({
            accessToken,
            phoneNumberId,
            to: binding.externalChatId,
            text: chunks[i]!,
            ...(isLast && buttons !== undefined ? { buttons } : {}),
          })
          .pipe(
            Effect.as(true),
            Effect.catch((err) =>
              Effect.logWarning("Failed delivering outbound WhatsApp message", {
                botId: binding.botId,
                bindingId: binding.id,
                code: err.code,
              }).pipe(Effect.as(false)),
            ),
          );
        if (!ok) return false;
      }
      return chunks.length > 0;
    }

    if (binding.channelKind === "slack") {
      const botToken = yield* getSecret(channelSecretKeyFor(binding.botId, "slack", "botToken"));
      if (!botToken) return false;
      const chunks = chunkChannelText(input.text, SLACK_MAX_CHARS);
      for (let i = 0; i < chunks.length; i++) {
        const isLast = i === chunks.length - 1;
        const ok = yield* slack
          .sendMessage({
            botToken,
            channel: binding.externalChatId,
            text: chunks[i]!,
            ...(isLast && buttons !== undefined ? { buttons } : {}),
          })
          .pipe(
            Effect.as(true),
            Effect.catch((err) =>
              Effect.logWarning("Failed delivering outbound Slack message", {
                botId: binding.botId,
                bindingId: binding.id,
                code: err.code,
              }).pipe(Effect.as(false)),
            ),
          );
        if (!ok) return false;
      }
      return chunks.length > 0;
    }

    const botToken = yield* getSecret(channelSecretKeyFor(binding.botId, "discord", "botToken"));
    if (!botToken) return false;
    const chunks = chunkChannelText(input.text, DISCORD_MAX_CHARS);
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      const ok = yield* discord
        .sendMessage({
          botToken,
          channelId: binding.externalChatId,
          text: chunks[i]!,
          ...(isLast && buttons !== undefined ? { buttons } : {}),
        })
        .pipe(
          Effect.as(true),
          Effect.catch((err) =>
            Effect.logWarning("Failed delivering outbound Discord message", {
              botId: binding.botId,
              bindingId: binding.id,
              code: err.code,
            }).pipe(Effect.as(false)),
          ),
        );
      if (!ok) return false;
    }
    return chunks.length > 0;
  });

  const deliverThreadReply: ChannelOutboundService["Service"]["deliverThreadReply"] = Effect.fn(
    "ChannelOutboundService.deliverThreadReply",
  )(function* (input) {
    const trimmed = input.text.trim();
    if (trimmed.length === 0) return 0;
    const bindings = yield* automationStore
      .findApprovedBindingsByThread(input.threadId)
      .pipe(Effect.orElseSucceed(() => []));
    let delivered = 0;
    for (const binding of bindings) {
      if (binding.botId !== input.botId) continue;
      if (yield* sendToBinding({ binding, text: trimmed })) delivered += 1;
    }
    return delivered;
  });

  const deliverInboxPrompt: ChannelOutboundService["Service"]["deliverInboxPrompt"] = Effect.fn(
    "ChannelOutboundService.deliverInboxPrompt",
  )(function* (input) {
    const bindings = yield* automationStore
      .findApprovedBindingsByThread(input.threadId)
      .pipe(Effect.orElseSucceed(() => []));
    if (bindings.length === 0) return 0;
    const buttons = buildInboxButtons(input.item);
    const text = input.item.summary
      ? `${input.item.title}\n${input.item.summary}`
      : input.item.title;
    let delivered = 0;
    for (const binding of bindings) {
      if (binding.botId !== input.botId) continue;
      if (yield* sendToBinding({ binding, text, buttons })) delivered += 1;
    }
    return delivered;
  });

  return ChannelOutboundService.of({
    deliverThreadReply,
    deliverInboxPrompt,
  });
});

export const layer = Layer.effect(ChannelOutboundService, make);
