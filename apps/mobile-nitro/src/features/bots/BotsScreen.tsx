import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  filterBotSummaries,
  findHatchBot,
  groupBotNestedThreads,
} from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotTodayTopic } from "@t3tools/contracts/botAutomation";
import type { BotSummary } from "@t3tools/contracts/bots";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import {
  botEnvironment,
  runBotCommand,
  useBotQuery,
  useBotsEnabledEnvironmentIds,
  useEnvironmentBots,
  useEnvironmentBotsPending,
} from "../../state/bots.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";

type BotListFilter = "active" | "archived";
type TopicFilter = BotTodayTopic | "all";

function BotTodayStripNitro(props: {
  readonly environmentId: EnvironmentId;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [topic, setTopic] = useState<TopicFilter>("all");
  const [showSnoozed, setShowSnoozed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const query = useBotQuery(
    botEnvironment.todayGet({
      environmentId: props.environmentId,
      input: {
        limit: 3,
        includeSnoozed: true,
        ...(topic === "all" ? {} : { topic }),
      },
    }),
  );
  const canOverride = useAtomValue(
    botEnvironment.todaySetOverride.permissionAtom(props.environmentId),
  );
  const digest = query.data;
  if (
    !digest ||
    (topic === "all" && !showSnoozed && digest.totalPendingCount === 0 && digest.snoozedCount === 0)
  )
    return null;

  const visible = showSnoozed ? (digest.snoozedItems ?? []) : digest.items;

  const handleOverride = async (
    itemId: string,
    state: "pinned" | "snoozed" | null,
    snoozeMinutes?: number,
  ) => {
    if (!canOverride || busyId !== null) return;
    setBusyId(itemId);
    await runBotCommand(botEnvironment.todaySetOverride, {
      environmentId: props.environmentId,
      input: {
        itemId,
        state,
        ...(snoozeMinutes === undefined ? {} : { snoozeMinutes }),
      },
    });
    setBusyId(null);
  };

  return (
    <View
      layout={{ gap: 10, paddingLeft: 12, paddingRight: 12, paddingTop: 12, paddingBottom: 12 }}
      style={{ background: theme.groupedCard, cornerRadius: 16 }}
    >
      <View
        layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
      >
        <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
          {m(msg("Today"))}
        </Text>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text fontSize={12} color={theme.muted}>
            {m(msg`${{ count: digest.totalPendingCount }} pending`)}
          </Text>
          {digest.snoozedCount > 0 ? (
            <Button
              compact
              tone="secondary"
              label={
                showSnoozed ? m(msg("Pending")) : m(msg`${{ count: digest.snoozedCount }} snoozed`)
              }
              onPress={() => setShowSnoozed((current) => !current)}
            />
          ) : null}
        </View>
      </View>
      <SegmentedControl
        compact
        options={[
          { value: "all" as const, label: m(msg("All")) },
          { value: "approvals" as const, label: m(msg("Approvals")) },
          { value: "bots" as const, label: m(msg("Bots")) },
          { value: "prs" as const, label: m(msg("PRs")) },
          { value: "routines" as const, label: m(msg("Routines")) },
        ]}
        selected={topic}
        onSelect={(next) => {
          setShowSnoozed(false);
          setTopic(next);
        }}
      />
      {visible.length === 0 ? (
        <Text fontSize={13} color={theme.muted}>
          {showSnoozed
            ? m(msg("No snoozed items right now."))
            : m(msg("Nothing pending for this topic."))}
        </Text>
      ) : (
        visible.map((item) => (
          <View
            key={item.id}
            layout={{
              flexDirection: "row",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: 8,
              paddingTop: 6,
              paddingBottom: 6,
            }}
          >
            <Pressable
              disabled={item.threadId === null}
              onPress={() => item.threadId !== null && props.onOpenThread(item.threadId)}
              layout={{ flex: 1, gap: 2 }}
            >
              <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
                {item.title}
              </Text>
              {item.detail ? (
                <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                  {item.detail}
                </Text>
              ) : null}
            </Pressable>
            <View layout={{ flexDirection: "row", gap: 6 }}>
              {showSnoozed ? (
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Unsnooze"))}
                  disabled={!canOverride || busyId === item.id}
                  onPress={() => void handleOverride(item.id, null)}
                />
              ) : (
                <>
                  <Button
                    compact
                    tone="secondary"
                    label={item.pinned ? m(msg("Unpin")) : m(msg("Pin"))}
                    disabled={!canOverride || busyId === item.id}
                    onPress={() => void handleOverride(item.id, item.pinned ? null : "pinned")}
                  />
                  <Button
                    compact
                    tone="secondary"
                    label={m(msg("1h"))}
                    disabled={!canOverride || busyId === item.id}
                    onPress={() => void handleOverride(item.id, "snoozed", 60)}
                  />
                </>
              )}
            </View>
          </View>
        ))
      )}
    </View>
  );
}

export function BotsScreen() {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const enabledEnvIds = useBotsEnabledEnvironmentIds();
  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(null);
  const [filter, setFilter] = useState<BotListFilter>("active");
  const [query, setQuery] = useState("");
  const activeEnvironmentId =
    selectedEnvId !== null && enabledEnvIds.includes(selectedEnvId)
      ? selectedEnvId
      : (enabledEnvIds[0] ?? null);

  const allBots = useEnvironmentBots(activeEnvironmentId);
  const pending = useEnvironmentBotsPending(activeEnvironmentId);
  const canCreate = useAtomValue(botEnvironment.create.permissionAtom(activeEnvironmentId));
  const canCreateRoom = useAtomValue(
    botEnvironment.roomsCreate.permissionAtom(activeEnvironmentId),
  );
  const roomsQuery = useBotQuery(
    activeEnvironmentId === null
      ? null
      : botEnvironment.roomsList({ environmentId: activeEnvironmentId, input: {} }),
  );
  const [expandedBotIds, setExpandedBotIds] = useState<ReadonlySet<string>>(() => new Set());
  const [roomName, setRoomName] = useState("");
  const [roomError, setRoomError] = useState<string | null>(null);
  const hatchBot = findHatchBot(allBots);
  const visibleBots = filterBotSummaries(allBots, {
    archived: filter === "archived",
    query,
  });
  const rooms = roomsQuery.data?.rooms ?? [];

  const openThread = (environmentId: EnvironmentId, threadId: ThreadId, title?: string) => {
    navigation.push("Thread", {
      environmentId,
      threadId,
      title: title ?? m(msg("Bot")),
      subtitle: "",
    });
  };

  const openBotMainThread = async (environmentId: EnvironmentId, bot: BotSummary) => {
    if (bot.mainThreadId !== null) {
      openThread(environmentId, bot.mainThreadId, bot.name);
      return;
    }
    const result = await runBotCommand(botEnvironment.ensureMainThread, {
      environmentId,
      input: { botId: bot.id },
    });
    if (result._tag === "Success") {
      openThread(environmentId, result.value.threadId, bot.name);
    }
  };

  return (
    <ScrollPage gap={12} lazy paddingHorizontal={16} paddingTop={12} paddingBottom={32}>
      {activeEnvironmentId === null ? (
        <GroupedSection
          key="empty-env"
          title={m(msg("Bots"))}
          footer={m(msg("Connect to an environment with Bots enabled to create and manage bots."))}
        >
          <GroupedRow title={m(msg("No bots-enabled environment connected"))} />
        </GroupedSection>
      ) : (
        <>
          {enabledEnvIds.length > 1 ? (
            <SegmentedControl
              key="env-picker"
              compact
              options={enabledEnvIds.map((id) => ({ value: id, label: String(id).slice(0, 10) }))}
              selected={activeEnvironmentId}
              onSelect={setSelectedEnvId}
            />
          ) : null}

          <View key="actions" layout={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Button
              compact
              tone="primary"
              icon="plus"
              label={m(msg("New bot"))}
              disabled={!canCreate}
              onPress={() =>
                navigation.push("BotEditor", {
                  environmentId: activeEnvironmentId,
                })
              }
            />
            <Button
              compact
              tone="secondary"
              icon="sparkles"
              label={hatchBot !== null ? m(msg("Open Hatch")) : m(msg("Set up Hatch"))}
              onPress={() => {
                if (hatchBot !== null) {
                  void openBotMainThread(activeEnvironmentId, hatchBot);
                } else {
                  navigation.push("BotEditor", { environmentId: activeEnvironmentId });
                }
              }}
            />
          </View>

          <View
            key="search"
            style={{ background: theme.groupedCard, cornerRadius: 12 }}
            layout={{ paddingLeft: 12, paddingRight: 12 }}
          >
            <TextInput
              defaultValue={query}
              placeholder={m(msg("Search bots..."))}
              onTextChanged={(change) => setQuery(change.text)}
              layout={{ minHeight: 44 }}
            />
          </View>

          <SegmentedControl
            key="filter"
            compact
            options={[
              { value: "active" as const, label: m(msg("Active")) },
              { value: "archived" as const, label: m(msg("Archived")) },
            ]}
            selected={filter}
            onSelect={setFilter}
          />

          <BotTodayStripNitro
            key="today"
            environmentId={activeEnvironmentId}
            onOpenThread={(threadId) => openThread(activeEnvironmentId, threadId)}
          />

          {pending ? (
            <View
              key="loading"
              layout={{ alignItems: "center", paddingTop: 24, paddingBottom: 24 }}
            >
              <ActivityIndicator />
            </View>
          ) : visibleBots.length === 0 ? (
            <GroupedSection
              key="empty"
              footer={
                filter === "archived"
                  ? m(msg("Archived bots appear here and can be restored anytime."))
                  : m(msg("Create a bot to start delegating tasks and routines."))
              }
            >
              <GroupedRow
                title={filter === "archived" ? m(msg("No archived bots")) : m(msg("No bots yet"))}
              />
            </GroupedSection>
          ) : (
            <GroupedSection key="list" separated title={m(msg("Bots"))}>
              {visibleBots.map((bot) => {
                const expanded = expandedBotIds.has(bot.id);
                return (
                  <View key={bot.id}>
                    <GroupedRow
                      icon="sparkles"
                      title={bot.name}
                      subtitle={`@${bot.handle} · ${bot.activity.replaceAll("_", " ")}`}
                      detail={bot.unreadCount > 0 ? String(bot.unreadCount) : undefined}
                      chevron
                      onPress={() =>
                        navigation.push("BotDetail", {
                          environmentId: activeEnvironmentId,
                          botId: bot.id,
                          title: bot.name,
                        })
                      }
                    />
                    <View
                      layout={{
                        flexDirection: "row",
                        gap: 8,
                        paddingLeft: 16,
                        paddingRight: 16,
                        paddingBottom: 8,
                      }}
                    >
                      <Button
                        compact
                        tone="secondary"
                        icon="text.bubble"
                        label={m(msg("Chat"))}
                        onPress={() => void openBotMainThread(activeEnvironmentId, bot)}
                      />
                      <Button
                        compact
                        tone="secondary"
                        label={expanded ? m(msg("Hide threads")) : m(msg("Threads"))}
                        onPress={() =>
                          setExpandedBotIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(bot.id)) next.delete(bot.id);
                            else next.add(bot.id);
                            return next;
                          })
                        }
                      />
                    </View>
                    {expanded ? (
                      <BotRowNestedThreadsNitro
                        environmentId={activeEnvironmentId}
                        bot={bot}
                        onOpenThread={(threadId, title) =>
                          openThread(activeEnvironmentId, threadId, title)
                        }
                      />
                    ) : null}
                  </View>
                );
              })}
            </GroupedSection>
          )}
          <GroupedSection key="rooms" separated title={m(msg("Rooms"))}>
            {rooms.length === 0 ? (
              <GroupedRow title={m(msg("No rooms yet"))} />
            ) : (
              rooms.map((room) => (
                <GroupedRow
                  key={room.id}
                  title={room.name}
                  subtitle={
                    room.participantBotIds.length === 1
                      ? m(msg("1 bot"))
                      : m(msg`${{ count: room.participantBotIds.length }} bots`)
                  }
                  chevron
                  onPress={() =>
                    room.threadId !== null &&
                    openThread(activeEnvironmentId, room.threadId, room.name)
                  }
                />
              ))
            )}
          </GroupedSection>
          {allBots.some((b) => b.archivedAt === null) ? (
            <View
              key="room-create"
              style={{ background: theme.groupedCard, cornerRadius: 14 }}
              layout={{
                gap: 8,
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 12,
                paddingBottom: 12,
              }}
            >
              <View
                style={{ background: theme.screen, cornerRadius: 10 }}
                layout={{ paddingLeft: 10, paddingRight: 10 }}
              >
                <TextInput
                  defaultValue={roomName}
                  placeholder={m(msg("New room name..."))}
                  onTextChanged={(c) => setRoomName(c.text)}
                  layout={{ minHeight: 44 }}
                />
              </View>
              <Button
                compact
                tone="secondary"
                label={m(msg("Create room"))}
                disabled={!canCreateRoom || !roomName.trim()}
                onPress={async () => {
                  const lead = allBots.find((b) => b.archivedAt === null);
                  if (!lead) return;
                  setRoomError(null);
                  const res = await runBotCommand(botEnvironment.roomsCreate, {
                    environmentId: activeEnvironmentId,
                    input: {
                      name: roomName.trim(),
                      leadBotId: lead.id,
                      participantBotIds: allBots
                        .filter((b) => b.archivedAt === null)
                        .slice(0, 6)
                        .map((b) => b.id),
                    },
                  });
                  if (res._tag === "Success") {
                    setRoomName("");
                    return;
                  }
                  const failure = squashAtomCommandFailure(res);
                  setRoomError(
                    failure instanceof Error ? failure.message : m(msg("Could not create room.")),
                  );
                }}
              />
              {roomError ? (
                <Text fontSize={12} color={theme.danger} numberOfLines={3}>
                  {roomError}
                </Text>
              ) : null}
            </View>
          ) : null}
        </>
      )}
    </ScrollPage>
  );
}

function BotRowNestedThreadsNitro(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotSummary;
  readonly onOpenThread: (threadId: ThreadId, title: string) => void;
}) {
  const m = useMessages();
  const threadsQuery = useBotQuery(
    botEnvironment.threadsList({
      environmentId: props.environmentId,
      input: { botId: props.bot.id, limit: 25 },
    }),
  );
  const shells = useAtomValue(environmentThreadShells.threadShellsAtom);
  const envShells = shells.filter((shell) => shell.environmentId === props.environmentId);
  const entries = groupBotNestedThreads(
    props.bot,
    threadsQuery.data?.threads ?? [],
    envShells,
  ).flatNestedThreads.slice(0, 5);
  if (entries.length === 0) {
    return <GroupedRow title={m(msg("No nested threads"))} />;
  }
  return (
    <>
      {entries.map((entry) => (
        <GroupedRow
          key={entry.threadId}
          title={entry.thread?.title ?? String(entry.threadId)}
          subtitle={entry.origin}
          chevron
          onPress={() => props.onOpenThread(entry.threadId, entry.thread?.title ?? props.bot.name)}
        />
      ))}
    </>
  );
}
