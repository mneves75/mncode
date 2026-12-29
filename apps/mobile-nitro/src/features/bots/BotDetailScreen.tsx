import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  cycleExecutionControlMode,
  executionControlModeFromValue,
  executionControlValueFromMode,
  formatNotificationModeLabel,
  formatQuietHoursSummary,
  type BotExecutionControlMode,
} from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotSummary } from "@t3tools/contracts/bots";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { botEnvironment, runBotCommand, useBotQuery } from "../../state/bots.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import {
  BotAppsSection,
  BotMemorySection,
  BotMultiChannelSection,
  BotPlaybooksSection,
  BotRoutinesWritableSection,
  BotWorkAndHandoffsSection,
} from "./BotDetailSections.tsx";

type DetailSection =
  | "inbox"
  | "threads"
  | "memory"
  | "playbooks"
  | "routines"
  | "apps"
  | "handoffs"
  | "channels"
  | "settings";

export function BotDetailScreen() {
  const m = useMessages();
  const theme = useTheme();
  const route = useRoute<{
    readonly key: string;
    readonly name: "BotDetail";
    readonly params: DetailRoutes["BotDetail"];
  }>();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, botId } = route.params;

  const [section, setSection] = useState<DetailSection>("inbox");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const botQuery = useBotQuery(botEnvironment.get({ environmentId, input: { botId } }));
  const inboxQuery = useBotQuery(
    botEnvironment.inboxList({ environmentId, input: { botId, status: "pending", limit: 25 } }),
  );
  const proposalsQuery = useBotQuery(
    botEnvironment.proposalsList({ environmentId, input: { botId, status: "pending" } }),
  );
  const threadsQuery = useBotQuery(
    botEnvironment.threadsList({ environmentId, input: { botId, limit: 25 } }),
  );
  const settingsQuery = useBotQuery(botEnvironment.settingsGet({ environmentId, input: {} }));

  const canEnsureMain = useAtomValue(botEnvironment.ensureMainThread.permissionAtom(environmentId));
  const canUpdate = useAtomValue(botEnvironment.update.permissionAtom(environmentId));
  const canRespond = useAtomValue(botEnvironment.inboxRespond.permissionAtom(environmentId));
  const canDismiss = useAtomValue(botEnvironment.inboxDismiss.permissionAtom(environmentId));
  const canResolveProposal = useAtomValue(
    botEnvironment.proposalsResolve.permissionAtom(environmentId),
  );
  const canUpdateSettings = useAtomValue(
    botEnvironment.settingsUpdate.permissionAtom(environmentId),
  );

  const bot = botQuery.data?.bot ?? null;
  const openThread = (threadId: ThreadId, title: string) => {
    navigation.push("Thread", {
      environmentId,
      threadId,
      title,
      subtitle: bot ? `@${bot.handle}` : "",
    });
  };

  const handleOpenMain = async () => {
    if (!bot) return;
    if (bot.mainThreadId !== null) {
      openThread(bot.mainThreadId, bot.name);
      return;
    }
    if (!canEnsureMain) return;
    setActionError(null);
    const result = await runBotCommand(botEnvironment.ensureMainThread, {
      environmentId,
      input: { botId: bot.id },
    });
    if (result._tag === "Success") {
      openThread(result.value.threadId, bot.name);
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setActionError(
      failure instanceof Error && failure.message.trim().length > 0
        ? failure.message
        : m(msg("Could not start the bot conversation.")),
    );
  };

  if (botQuery.isPending && !bot) {
    return (
      <ScrollPage gap={12} paddingHorizontal={16} paddingTop={24}>
        <View key="loading" layout={{ alignItems: "center", paddingTop: 32 }}>
          <ActivityIndicator />
        </View>
      </ScrollPage>
    );
  }

  if (!bot) {
    return (
      <ScrollPage gap={12} paddingHorizontal={16} paddingTop={24}>
        <GroupedSection key="missing">
          <GroupedRow title={m(msg("Bot unavailable"))} />
        </GroupedSection>
      </ScrollPage>
    );
  }

  const inboxItems = inboxQuery.data?.items ?? [];
  const proposals = proposalsQuery.data?.proposals ?? [];
  const threads = threadsQuery.data?.threads ?? [];
  const quietLabel = formatQuietHoursSummary(bot.quietHours);

  return (
    <ScrollPage gap={12} paddingHorizontal={16} paddingTop={12} paddingBottom={32}>
      <View
        key="hero"
        style={{ background: theme.groupedCard, cornerRadius: 16 }}
        layout={{ gap: 10, paddingLeft: 14, paddingRight: 14, paddingTop: 14, paddingBottom: 14 }}
      >
        <Text fontSize={18} fontWeight="bold" color={theme.foreground}>
          {bot.name}
        </Text>
        <Text fontSize={13} color={theme.muted}>
          {`@${bot.handle} · ${bot.activity.replaceAll("_", " ")}`}
        </Text>
        {bot.description ? (
          <Text fontSize={13} color={theme.secondary}>
            {bot.description}
          </Text>
        ) : null}
        <View layout={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Button
            compact
            tone="primary"
            icon="text.bubble"
            label={m(msg("Main thread"))}
            disabled={bot.mainThreadId === null && !canEnsureMain}
            onPress={() => void handleOpenMain()}
          />
          <Button
            compact
            tone="secondary"
            icon="pencil"
            label={m(msg("Edit"))}
            disabled={!canUpdate}
            onPress={() => navigation.push("BotEditor", { environmentId, botId: bot.id })}
          />
        </View>
      </View>

      <View key="tabs" layout={{ gap: 6 }}>
        <SegmentedControl
          compact
          options={[
            { value: "inbox" as const, label: m(msg("Inbox")) },
            { value: "threads" as const, label: m(msg("Threads")) },
            { value: "memory" as const, label: m(msg("Memory")) },
          ]}
          selected={
            section === "inbox" || section === "threads" || section === "memory"
              ? section
              : undefined
          }
          onSelect={setSection}
        />
        <SegmentedControl
          compact
          options={[
            { value: "playbooks" as const, label: m(msg("Playbooks")) },
            { value: "routines" as const, label: m(msg("Routines")) },
            { value: "apps" as const, label: m(msg("Apps")) },
          ]}
          selected={
            section === "playbooks" || section === "routines" || section === "apps"
              ? section
              : undefined
          }
          onSelect={setSection}
        />
        <SegmentedControl
          compact
          options={[
            { value: "handoffs" as const, label: m(msg("Work")) },
            { value: "channels" as const, label: m(msg("Channels")) },
            { value: "settings" as const, label: m(msg("Settings")) },
          ]}
          selected={
            section === "handoffs" || section === "channels" || section === "settings"
              ? section
              : undefined
          }
          onSelect={setSection}
        />
      </View>

      {actionError ? (
        <Text key="action-error" fontSize={13} color={theme.danger}>
          {actionError}
        </Text>
      ) : null}

      {section === "inbox" ? (
        <>
          {proposals.length > 0 ? (
            <GroupedSection key="proposals" separated title={m(msg("Pending proposals"))}>
              {proposals.map((proposal) => (
                <View
                  key={proposal.id}
                  layout={{
                    gap: 8,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 12,
                    paddingBottom: 12,
                  }}
                >
                  <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
                    {proposal.title}
                  </Text>
                  <Text fontSize={12} color={theme.muted}>
                    {proposal.targetPath}
                  </Text>
                  <Text fontSize={12} color={theme.secondary} numberOfLines={6}>
                    {proposal.proposedContent}
                  </Text>
                  <View layout={{ flexDirection: "row", gap: 8 }}>
                    <Button
                      compact
                      tone="primary"
                      label={m(msg("Apply"))}
                      disabled={!canResolveProposal || busyId === proposal.id}
                      onPress={async () => {
                        setBusyId(proposal.id);
                        setActionError(null);
                        const result = await runBotCommand(botEnvironment.proposalsResolve, {
                          environmentId,
                          input: { proposalId: proposal.id, decision: "apply" },
                        });
                        setBusyId(null);
                        if (result._tag === "Failure") {
                          setActionError(m(msg("Could not apply proposal.")));
                        }
                      }}
                    />
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Reject"))}
                      disabled={!canResolveProposal || busyId === proposal.id}
                      onPress={async () => {
                        setBusyId(proposal.id);
                        setActionError(null);
                        const result = await runBotCommand(botEnvironment.proposalsResolve, {
                          environmentId,
                          input: { proposalId: proposal.id, decision: "reject" },
                        });
                        setBusyId(null);
                        if (result._tag === "Failure") {
                          setActionError(m(msg("Could not reject proposal.")));
                        }
                      }}
                    />
                  </View>
                </View>
              ))}
            </GroupedSection>
          ) : null}

          <GroupedSection key="inbox" separated title={m(msg("Pending inbox"))}>
            {inboxItems.length === 0 ? (
              <GroupedRow title={m(msg("Nothing pending"))} />
            ) : (
              inboxItems.map((item) => (
                <View
                  key={item.id}
                  layout={{
                    gap: 8,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 12,
                    paddingBottom: 12,
                  }}
                >
                  <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
                    {item.title}
                  </Text>
                  {item.summary ? (
                    <Text fontSize={13} color={theme.muted}>
                      {item.summary}
                    </Text>
                  ) : null}
                  <View layout={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                    {item.kind === "permission_approval" ? (
                      <>
                        <Button
                          compact
                          tone="primary"
                          label={m(msg("Approve"))}
                          disabled={!canRespond || busyId === item.id}
                          onPress={async () => {
                            setBusyId(item.id);
                            setActionError(null);
                            const result = await runBotCommand(botEnvironment.inboxRespond, {
                              environmentId,
                              input: { botId: bot.id, itemId: item.id, decision: "accept" },
                            });
                            setBusyId(null);
                            if (result._tag === "Failure") {
                              setActionError(m(msg("Could not approve inbox item.")));
                            }
                          }}
                        />
                        <Button
                          compact
                          tone="danger"
                          label={m(msg("Decline"))}
                          disabled={!canRespond || busyId === item.id}
                          onPress={async () => {
                            setBusyId(item.id);
                            setActionError(null);
                            const result = await runBotCommand(botEnvironment.inboxRespond, {
                              environmentId,
                              input: { botId: bot.id, itemId: item.id, decision: "decline" },
                            });
                            setBusyId(null);
                            if (result._tag === "Failure") {
                              setActionError(m(msg("Could not decline inbox item.")));
                            }
                          }}
                        />
                      </>
                    ) : null}
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Open"))}
                      onPress={() => openThread(item.threadId, item.title)}
                    />
                    <Button
                      compact
                      tone="text"
                      label={m(msg("Dismiss"))}
                      disabled={!canDismiss || busyId === item.id}
                      onPress={async () => {
                        setBusyId(item.id);
                        setActionError(null);
                        const result = await runBotCommand(botEnvironment.inboxDismiss, {
                          environmentId,
                          input: { botId: bot.id, itemId: item.id },
                        });
                        setBusyId(null);
                        if (result._tag === "Failure") {
                          setActionError(m(msg("Could not dismiss inbox item.")));
                        }
                      }}
                    />
                  </View>
                </View>
              ))
            )}
          </GroupedSection>
        </>
      ) : null}

      {section === "threads" ? (
        <GroupedSection key="threads" separated title={m(msg("Threads"))}>
          {threads.length === 0 ? (
            <GroupedRow title={m(msg("No threads yet"))} />
          ) : (
            threads.map((link) => (
              <GroupedRow
                key={link.threadId}
                title={link.kind}
                subtitle={String(link.threadId)}
                chevron
                onPress={() => openThread(link.threadId, bot.name)}
              />
            ))
          )}
        </GroupedSection>
      ) : null}

      {section === "memory" ? (
        <BotMemorySection environmentId={environmentId} botId={bot.id} />
      ) : null}

      {section === "playbooks" ? (
        <BotPlaybooksSection environmentId={environmentId} botId={bot.id} />
      ) : null}

      {section === "routines" ? (
        <BotRoutinesWritableSection environmentId={environmentId} bot={bot} />
      ) : null}

      {section === "apps" ? <BotAppsSection environmentId={environmentId} /> : null}

      {section === "handoffs" ? (
        <BotWorkAndHandoffsSection
          environmentId={environmentId}
          bot={bot}
          onOpenThread={openThread}
        />
      ) : null}

      {section === "channels" ? (
        <BotMultiChannelSection environmentId={environmentId} botId={bot.id} />
      ) : null}

      {section === "settings" ? (
        <BotSettingsSections
          environmentId={environmentId}
          bot={bot}
          defaultWorkers={settingsQuery.data?.settings?.defaultUseWorkerAgents ?? true}
          defaultTrackTasks={settingsQuery.data?.settings?.defaultTrackTasksAndQuestions ?? true}
          quietLabel={quietLabel}
          canUpdate={canUpdate}
          canUpdateSettings={canUpdateSettings}
          busyId={busyId}
          setBusyId={setBusyId}
          setActionError={setActionError}
        />
      ) : null}
    </ScrollPage>
  );
}

function BotSettingsSections(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotSummary;
  readonly defaultWorkers: boolean;
  readonly defaultTrackTasks: boolean;
  readonly quietLabel: ReturnType<typeof formatQuietHoursSummary>;
  readonly canUpdate: boolean;
  readonly canUpdateSettings: boolean;
  readonly busyId: string | null;
  readonly setBusyId: (id: string | null) => void;
  readonly setActionError: (error: string | null) => void;
}) {
  const m = useMessages();
  const {
    environmentId,
    bot,
    defaultWorkers,
    defaultTrackTasks,
    busyId,
    setBusyId,
    setActionError,
  } = props;
  const workersMode = executionControlModeFromValue(bot.useWorkerAgents);
  const trackMode = executionControlModeFromValue(bot.trackTasksAndQuestions);
  const modeText = (mode: BotExecutionControlMode, fallback: boolean) =>
    mode === "on"
      ? m(msg("On"))
      : mode === "off"
        ? m(msg("Off"))
        : fallback
          ? m(msg("Default (On)"))
          : m(msg("Default (Off)"));
  const updateControl = async (
    field: "useWorkerAgents" | "trackTasksAndQuestions",
    mode: BotExecutionControlMode,
  ) => {
    if (!props.canUpdate || busyId !== null) return;
    setBusyId(field);
    setActionError(null);
    const value = executionControlValueFromMode(mode);
    const result = await runBotCommand(botEnvironment.update, {
      environmentId,
      input:
        field === "useWorkerAgents"
          ? { botId: bot.id, useWorkerAgents: value }
          : { botId: bot.id, trackTasksAndQuestions: value },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      setActionError(
        failure instanceof Error ? failure.message : m(msg("Could not update bot settings.")),
      );
    }
  };
  const toggleGlobal = async (
    field: "defaultUseWorkerAgents" | "defaultTrackTasksAndQuestions",
    nextValue: boolean,
  ) => {
    if (!props.canUpdateSettings || busyId !== null) return;
    setBusyId(field);
    setActionError(null);
    const result = await runBotCommand(botEnvironment.settingsUpdate, {
      environmentId,
      input:
        field === "defaultUseWorkerAgents"
          ? { defaultUseWorkerAgents: nextValue }
          : { defaultTrackTasksAndQuestions: nextValue },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      setActionError(
        failure instanceof Error
          ? failure.message
          : m(msg("Could not update environment bot settings.")),
      );
    }
  };

  return (
    <>
      <GroupedSection
        key="execution-settings"
        separated
        title={m(msg("Execution mode"))}
        footer={m(
          msg("Security approvals and blocking prompts remain active even when tracking is off."),
        )}
      >
        <GroupedRow
          title={m(msg("Use worker agents"))}
          detail={modeText(workersMode, defaultWorkers)}
          onPress={
            props.canUpdate && busyId === null
              ? () => void updateControl("useWorkerAgents", cycleExecutionControlMode(workersMode))
              : undefined
          }
        />
        <GroupedRow
          title={m(msg("Track tasks and questions"))}
          detail={modeText(trackMode, defaultTrackTasks)}
          onPress={
            props.canUpdate && busyId === null
              ? () =>
                  void updateControl("trackTasksAndQuestions", cycleExecutionControlMode(trackMode))
              : undefined
          }
        />
        <GroupedRow
          title={m(msg("Workers by default"))}
          detail={defaultWorkers ? m(msg("On")) : m(msg("Off"))}
          onPress={
            props.canUpdateSettings && busyId === null
              ? () => void toggleGlobal("defaultUseWorkerAgents", !defaultWorkers)
              : undefined
          }
        />
        <GroupedRow
          title={m(msg("Track tasks by default"))}
          detail={defaultTrackTasks ? m(msg("On")) : m(msg("Off"))}
          onPress={
            props.canUpdateSettings && busyId === null
              ? () => void toggleGlobal("defaultTrackTasksAndQuestions", !defaultTrackTasks)
              : undefined
          }
        />
      </GroupedSection>
      <GroupedSection key="settings" separated title={m(msg("Delivery & routing"))}>
        <GroupedRow
          title={m(msg("Notification mode"))}
          detail={m(formatNotificationModeLabel(bot.notificationMode))}
        />
        <GroupedRow
          title={m(msg("Quiet hours"))}
          detail={typeof props.quietLabel === "string" ? props.quietLabel : m(props.quietLabel)}
        />
        <GroupedRow
          title={m(msg("Smart routing"))}
          detail={bot.allowSmartRouting ? m(msg("On")) : m(msg("Off"))}
        />
        <GroupedRow
          title={m(msg("Freeze prompt prefix"))}
          detail={bot.freezePromptPrefix ? m(msg("On")) : m(msg("Off"))}
        />
      </GroupedSection>
    </>
  );
}
