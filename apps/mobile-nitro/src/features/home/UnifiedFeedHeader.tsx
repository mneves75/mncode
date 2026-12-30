import { useAtomValue } from "@effect/atom-react";
import {
  botAvatarInitials,
  botAvatarTintHex,
  buildUnifiedMobileFeed,
  findHatchBot,
  type UnifiedFeedEnvironmentInput,
} from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import {
  botEnvironment,
  runBotCommand,
  unifiedBotsByEnvironmentAtom,
  unifiedDigestsByEnvironmentAtom,
} from "../../state/bots.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { chooseOption } from "../../ui/uikit.ts";

export interface UnifiedFeedHeaderProps {
  readonly environments: ReadonlyArray<UnifiedFeedEnvironmentInput>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly onSelectEnvironment: (environmentId: EnvironmentId | null) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId, title: string) => void;
  readonly onOpenNewBot: (environmentId: EnvironmentId) => void;
}

/** Wraps `UnifiedFeedHeader` with top/side safe-area insets when rendered outside a List. */
export function SafeUnifiedFeedHeader(props: UnifiedFeedHeaderProps) {
  const insets = useSafeArea("top", "left", "right");
  return (
    <View
      layout={{
        paddingTop: insets.top,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <UnifiedFeedHeader {...props} />
    </View>
  );
}

export function UnifiedFeedHeader(props: UnifiedFeedHeaderProps) {
  const m = useMessages();
  const theme = useTheme();
  const botsByEnvironment = useAtomValue(unifiedBotsByEnvironmentAtom);
  const digestsByEnvironment = useAtomValue(unifiedDigestsByEnvironmentAtom);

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

  const openServerSwitcher = async () => {
    const options = [
      {
        title:
          totalPending > 0
            ? m(msg`All servers (${{ count: totalPending }})`)
            : m(msg("All servers")),
        selected: props.selectedEnvironmentId === null,
      },
      ...feed.servers.map((server) => ({
        title:
          server.pendingCount > 0
            ? `${server.name} · ${server.pendingCount}`
            : server.connectionState === "connected"
              ? server.name
              : m(msg`${{ name: server.name }} (offline)`),
        selected: props.selectedEnvironmentId === server.environmentId,
      })),
    ];
    const picked = await chooseOption(m(msg("Switch server")), options);
    if (picked < 0) return;
    if (picked === 0) {
      props.onSelectEnvironment(null);
      return;
    }
    const target = feed.servers[picked - 1];
    if (target) props.onSelectEnvironment(target.environmentId);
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
    const result = await runBotCommand(botEnvironment.ensureMainThread, {
      environmentId,
      input: { botId },
    });
    if (result._tag === "Success") {
      props.onOpenThread(environmentId, result.value.threadId, name);
    }
  };

  const statusColor = (status: (typeof feed.botsStrip)[number]["displayStatus"]) => {
    switch (status) {
      case "needs_approval":
      case "needs_input":
        return theme.warning;
      case "error":
        return theme.danger;
      case "working":
        return theme.working;
      default:
        return theme.muted;
    }
  };

  return (
    <View
      layout={{
        gap: 10,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 6,
        paddingBottom: 8,
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Pressable
          onPress={() => void openServerSwitcher()}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            minHeight: 44,
            paddingLeft: 12,
            paddingRight: 12,
            flexShrink: 1,
          }}
          style={{ background: theme.groupedCard, cornerRadius: 12 }}
        >
          <View
            layout={{ width: 8, height: 8 }}
            style={{
              background:
                activeServer !== null
                  ? activeServer.connectionState === "connected"
                    ? theme.done
                    : theme.danger
                  : connectedCount > 0
                    ? theme.done
                    : theme.muted,
              cornerRadius: 4,
            }}
          />
          <Text
            fontSize={13}
            fontWeight="semibold"
            color={theme.foreground}
            numberOfLines={1}
            layout={{ flexShrink: 1 }}
          >
            {activeServer !== null ? activeServer.name : m(msg("All servers"))}
          </Text>
          {totalPending > 0 ? (
            <Text
              fontSize={12}
              fontWeight="semibold"
              color={theme.warning}
              textAlign="end"
              layout={{ minWidth: 16 }}
            >
              {totalPending > 99 ? "99+" : String(totalPending)}
            </Text>
          ) : null}
          <Icon name="chevron.down" size={12} color={theme.muted} />
        </Pressable>
      </View>

      {feed.botsStrip.length > 0 || defaultBotEnvId !== null ? (
        <ScrollView layout={{ flex: undefined, flexDirection: "row" }}>
          <ScrollViewContent layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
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
                layout={{ alignItems: "center", gap: 4, width: 58 }}
              >
                <View
                  layout={{ width: 42, height: 42, alignItems: "center", justifyContent: "center" }}
                  style={{ background: botAvatarTintHex(entry.bot), cornerRadius: 21 }}
                >
                  <Text fontSize={13} fontWeight="bold" color="#FFFFFF">
                    {botAvatarInitials(entry.bot)}
                  </Text>
                  <View
                    layout={{
                      width: 10,
                      height: 10,
                      position: "absolute",
                      right: 0,
                      bottom: 0,
                    }}
                    style={{ background: statusColor(entry.displayStatus), cornerRadius: 5 }}
                  />
                </View>
                <Text fontSize={11} color={theme.foreground} numberOfLines={1}>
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
                layout={{ alignItems: "center", gap: 4, width: 58 }}
              >
                <View
                  layout={{ width: 42, height: 42, alignItems: "center", justifyContent: "center" }}
                  style={{ background: theme.groupedCard, cornerRadius: 21 }}
                >
                  <Icon
                    name={hatchMatch !== null ? "person.crop.circle" : "plus"}
                    size={18}
                    color={theme.foreground}
                  />
                </View>
                <Text fontSize={11} color={theme.muted} numberOfLines={1}>
                  {hatchMatch !== null ? m(msg("Hatch")) : m(msg("New bot"))}
                </Text>
              </Pressable>
            ) : null}
          </ScrollViewContent>
        </ScrollView>
      ) : null}

      {feed.needsYou.length > 0 ? (
        <View
          layout={{
            gap: 8,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 10,
            paddingBottom: 10,
          }}
          style={{ background: theme.groupedCard, cornerRadius: 14 }}
        >
          <Text fontSize={12} fontWeight="semibold" color={theme.warning}>
            {m(msg`Needs you (${{ count: feed.needsYou.length }})`)}
          </Text>
          {feed.needsYou.slice(0, 3).map(({ environmentId, environmentName, item }) => (
            <View
              key={`${environmentId}:${item.id}`}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <Pressable
                disabled={item.threadId === null}
                onPress={() =>
                  item.threadId !== null &&
                  props.onOpenThread(environmentId, item.threadId, item.title)
                }
                layout={{ flex: 1, minWidth: 0, gap: 1 }}
              >
                <Text fontSize={13} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
                  {item.title}
                </Text>
                <Text fontSize={11} color={theme.muted} numberOfLines={1}>
                  {item.detail ? `${environmentName} · ${item.detail}` : environmentName}
                </Text>
              </Pressable>
              <View layout={{ flexDirection: "row", gap: 6 }}>
                <Pressable
                  onPress={() =>
                    void runBotCommand(botEnvironment.todaySetOverride, {
                      environmentId,
                      input: { itemId: item.id, state: item.pinned ? null : "pinned" },
                    })
                  }
                  layout={{
                    minHeight: 44,
                    minWidth: 48,
                    justifyContent: "center",
                    alignItems: "center",
                    paddingLeft: 12,
                    paddingRight: 12,
                  }}
                  style={{ background: theme.secondaryButton, cornerRadius: 12 }}
                >
                  <Text fontSize={13} fontWeight="medium" color={theme.secondaryButtonForeground}>
                    {item.pinned ? m(msg("Unpin")) : m(msg("Pin"))}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() =>
                    void runBotCommand(botEnvironment.todaySetOverride, {
                      environmentId,
                      input: { itemId: item.id, state: "snoozed", snoozeMinutes: 60 },
                    })
                  }
                  layout={{
                    minHeight: 44,
                    minWidth: 44,
                    justifyContent: "center",
                    alignItems: "center",
                    paddingLeft: 12,
                    paddingRight: 12,
                  }}
                  style={{ background: theme.secondaryButton, cornerRadius: 12 }}
                >
                  <Text fontSize={13} fontWeight="medium" color={theme.secondaryButtonForeground}>
                    {m(msg("1h"))}
                  </Text>
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
