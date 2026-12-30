import { useAtomValue } from "@effect/atom-react";
import {
  botAvatarInitials,
  botAvatarTintHex,
  buildUnifiedMobileFeed,
  findHatchBot,
  type UnifiedFeedEnvironmentInput,
} from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { ActionSheetIOS, Alert, Platform, Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import {
  botEnvironment,
  unifiedBotsByEnvironmentAtom,
  unifiedDigestsByEnvironmentAtom,
} from "../../state/bots";
import { useAtomCommand } from "../../state/use-atom-command";

export function UnifiedFeedHeader(props: {
  readonly environments: ReadonlyArray<UnifiedFeedEnvironmentInput>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly onSelectEnvironment: (environmentId: EnvironmentId | null) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId, title: string) => void;
  readonly onOpenNewBot: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const botsByEnvironment = useAtomValue(unifiedBotsByEnvironmentAtom);
  const digestsByEnvironment = useAtomValue(unifiedDigestsByEnvironmentAtom);
  const ensureMainThread = useAtomCommand(botEnvironment.ensureMainThread);
  const setOverride = useAtomCommand(botEnvironment.todaySetOverride);

  const feed = buildUnifiedMobileFeed({
    environments: props.environments,
    botsByEnvironment,
    digestsByEnvironment,
    threads: [],
    selectedEnvironmentId: props.selectedEnvironmentId,
  });

  if (feed.servers.length === 0) return null;

  const totalPending = feed.servers.reduce((sum, server) => sum + server.pendingCount, 0);
  const connectedCount = feed.servers.filter(
    (server) => server.connectionState === "connected",
  ).length;
  const activeServer =
    props.selectedEnvironmentId === null
      ? null
      : (feed.servers.find((server) => server.environmentId === props.selectedEnvironmentId) ??
        null);
  const defaultBotEnvId =
    props.selectedEnvironmentId ??
    feed.servers.find((server) => server.connectionState === "connected")?.environmentId ??
    null;
  const hatchMatch = feed.botsStrip.find((entry) => findHatchBot([entry.bot]) !== null) ?? null;

  const openServerSwitcher = () => {
    const labels = [
      totalPending > 0 ? gt`All servers (${{ count: totalPending }})` : gt`All servers`,
      ...feed.servers.map((server) =>
        server.pendingCount > 0 ? `${server.name} · ${server.pendingCount}` : server.name,
      ),
    ];
    const apply = (index: number) => {
      if (index === 0) props.onSelectEnvironment(null);
      else {
        const picked = feed.servers[index - 1];
        if (picked) props.onSelectEnvironment(picked.environmentId);
      }
    };
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: gt`Switch server`,
          options: [...labels, gt`Cancel`],
          cancelButtonIndex: labels.length,
        },
        (buttonIndex) => {
          if (buttonIndex < labels.length) apply(buttonIndex);
        },
      );
      return;
    }
    Alert.alert(gt`Switch server`, undefined, [
      ...labels.map((label, index) => ({ text: label, onPress: () => apply(index) })),
      { text: gt`Cancel`, style: "cancel" },
    ]);
  };

  const openBotChat = async (
    environmentId: EnvironmentId,
    botId: (typeof feed.botsStrip)[number]["bot"]["id"],
    mainThreadId: ThreadId | null,
    name: string,
  ) => {
    if (mainThreadId !== null) {
      props.onOpenThread(environmentId, mainThreadId, name);
      return;
    }
    const result = await ensureMainThread({ environmentId, input: { botId } });
    if (result._tag === "Success") {
      props.onOpenThread(environmentId, result.value.threadId, name);
    }
  };

  return (
    <View className="gap-2.5 px-3 pb-2 pt-1">
      <View className="flex-row items-center justify-between">
        <Pressable
          onPress={openServerSwitcher}
          className="min-h-[44px] max-w-full shrink flex-row items-center gap-2 rounded-xl bg-surface-elevated px-3"
        >
          <View
            className={
              activeServer !== null
                ? activeServer.connectionState === "connected"
                  ? "h-2 w-2 rounded-full bg-primary"
                  : "h-2 w-2 rounded-full bg-danger"
                : connectedCount > 0
                  ? "h-2 w-2 rounded-full bg-primary"
                  : "h-2 w-2 rounded-full bg-foreground-muted"
            }
          />
          <Text className="shrink text-[13px] font-semibold text-foreground" numberOfLines={1}>
            {activeServer !== null ? activeServer.name : gt`All servers`}
          </Text>
          {totalPending > 0 ? (
            <Text className="min-w-[16px] text-right text-[12px] font-semibold tabular-nums text-warning">
              {totalPending > 99 ? "99+" : totalPending}
            </Text>
          ) : null}
          <SymbolView name="chevron.down" size={12} tintColor="#8E8E93" />
        </Pressable>
      </View>

      {feed.botsStrip.length > 0 || defaultBotEnvId !== null ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View className="flex-row items-center gap-2.5">
            {feed.botsStrip.map((entry) => (
              <Pressable
                key={`${entry.environmentId}:${entry.bot.id}`}
                onPress={() =>
                  void openBotChat(
                    entry.environmentId,
                    entry.bot.id,
                    entry.bot.mainThreadId,
                    entry.bot.name,
                  )
                }
                className="w-[58px] items-center gap-1"
              >
                <View
                  className="h-[42px] w-[42px] items-center justify-center rounded-full"
                  style={{ backgroundColor: botAvatarTintHex(entry.bot) }}
                >
                  <Text className="text-[13px] font-bold text-white">
                    {botAvatarInitials(entry.bot)}
                  </Text>
                </View>
                <Text className="text-[11px] text-foreground" numberOfLines={1}>
                  {entry.bot.unreadCount > 0
                    ? `${entry.bot.name} (${entry.bot.unreadCount > 99 ? "99+" : entry.bot.unreadCount})`
                    : entry.bot.name}
                </Text>
              </Pressable>
            ))}
            {defaultBotEnvId !== null ? (
              <Pressable
                onPress={() => {
                  if (hatchMatch !== null) {
                    void openBotChat(
                      hatchMatch.environmentId,
                      hatchMatch.bot.id,
                      hatchMatch.bot.mainThreadId,
                      hatchMatch.bot.name,
                    );
                  } else {
                    props.onOpenNewBot(defaultBotEnvId);
                  }
                }}
                className="w-[58px] items-center gap-1"
              >
                <View className="h-[42px] w-[42px] items-center justify-center rounded-full bg-surface-elevated">
                  <SymbolView name="plus" size={18} tintColor="#8E8E93" />
                </View>
                <Text className="text-[11px] text-foreground-muted" numberOfLines={1}>
                  {hatchMatch !== null ? gt`Hatch` : gt`New bot`}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </ScrollView>
      ) : null}

      {feed.needsYou.length > 0 ? (
        <View className="gap-2 rounded-2xl bg-surface-elevated px-3 py-2.5">
          <Text className="text-[12px] font-semibold text-warning">
            {gt`Needs you (${{ count: feed.needsYou.length }})`}
          </Text>
          {feed.needsYou.slice(0, 3).map(({ environmentId, environmentName, item }) => (
            <View
              key={`${environmentId}:${item.id}`}
              className="flex-row items-center justify-between gap-2"
            >
              <Pressable
                disabled={item.threadId === null}
                onPress={() =>
                  item.threadId !== null &&
                  props.onOpenThread(environmentId, item.threadId, item.title)
                }
                className="min-w-0 flex-1 gap-0.5"
              >
                <Text className="text-[13px] font-medium text-foreground" numberOfLines={1}>
                  {item.title}
                </Text>
                <Text className="text-[11px] text-foreground-muted" numberOfLines={1}>
                  {item.detail ? `${environmentName} · ${item.detail}` : environmentName}
                </Text>
              </Pressable>
              <View className="flex-row gap-1.5">
                <Button
                  size="compact"
                  tone="secondary"
                  label={item.pinned ? gt`Unpin` : gt`Pin`}
                  onPress={() =>
                    void setOverride({
                      environmentId,
                      input: { itemId: item.id, state: item.pinned ? null : "pinned" },
                    })
                  }
                />
                <Button
                  size="compact"
                  tone="secondary"
                  label={gt`1h`}
                  onPress={() =>
                    void setOverride({
                      environmentId,
                      input: { itemId: item.id, state: "snoozed", snoozeMinutes: 60 },
                    })
                  }
                />
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
