import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  executionControlModeFromValue,
  executionControlValueFromMode,
  formatNotificationModeLabel,
  formatQuietHoursSummary,
  isValidTelegramPairingCode,
  normalizeTelegramPairingCode,
  type BotExecutionControlMode,
} from "@t3tools/client-runtime/state/bots";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { botEnvironment, runBotCommand, useBotQuery } from "../../state/bots.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";

type DetailSection = "inbox" | "threads" | "routines" | "handoffs" | "channels" | "settings";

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
  const [pairingCodes, setPairingCodes] = useState<Record<string, string>>({});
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
  const routinesQuery = useBotQuery(
    botEnvironment.routinesList({ environmentId, input: { botId } }),
  );
  const handoffsQuery = useBotQuery(
    botEnvironment.handoffsList({ environmentId, input: { botId, limit: 25 } }),
  );
  const channelsQuery = useBotQuery(
    botEnvironment.channelsList({ environmentId, input: { botId } }),
  );
  const settingsQuery = useBotQuery(botEnvironment.settingsGet({ environmentId, input: {} }));

  const canEnsureMain = useAtomValue(botEnvironment.ensureMainThread.permissionAtom(environmentId));
  const canUpdate = useAtomValue(botEnvironment.update.permissionAtom(environmentId));
  const canRespond = useAtomValue(botEnvironment.inboxRespond.permissionAtom(environmentId));
  const canDismiss = useAtomValue(botEnvironment.inboxDismiss.permissionAtom(environmentId));
  const canResolveProposal = useAtomValue(
    botEnvironment.proposalsResolve.permissionAtom(environmentId),
  );
  const canConfigureChannels = useAtomValue(
    botEnvironment.channelsUpsert.permissionAtom(environmentId),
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
  const routines = routinesQuery.data?.routines ?? [];
  const handoffs = handoffsQuery.data?.handoffs ?? [];
  const bindings = channelsQuery.data?.bindings ?? [];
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
            { value: "routines" as const, label: m(msg("Routines")) },
          ]}
          selected={
            section === "inbox" || section === "threads" || section === "routines"
              ? section
              : undefined
          }
          onSelect={setSection}
        />
        <SegmentedControl
          compact
          options={[
            { value: "handoffs" as const, label: m(msg("Handoffs")) },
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

      {section === "routines" ? (
        <GroupedSection key="routines" separated title={m(msg("Routines"))}>
          {routines.length === 0 ? (
            <GroupedRow title={m(msg("No routines configured"))} />
          ) : (
            routines.map((routine) => (
              <GroupedRow
                key={routine.scheduledTaskId}
                title={routine.task.title}
                subtitle={`${routine.deliveryMode ?? "alongside"} · ${routine.notificationMode ?? "inbox_only"}`}
                detail={routine.task.enabled ? m(msg("On")) : m(msg("Off"))}
              />
            ))
          )}
        </GroupedSection>
      ) : null}

      {section === "handoffs" ? (
        <GroupedSection key="handoffs" separated title={m(msg("Handoffs"))}>
          {handoffs.length === 0 ? (
            <GroupedRow title={m(msg("No handoffs yet"))} />
          ) : (
            handoffs.map((handoff) => (
              <GroupedRow
                key={handoff.id}
                title={handoff.status}
                subtitle={handoff.summary ?? handoff.prompt}
              />
            ))
          )}
        </GroupedSection>
      ) : null}

      {section === "channels" ? (
        <GroupedSection
          key="channels"
          separated
          title={m(msg("Telegram channel"))}
          footer={
            channelsQuery.data?.configured
              ? m(
                  msg(
                    "Webhook and bot token configured. Enter the code sent to Telegram to approve a pending peer.",
                  ),
                )
              : m(
                  msg(
                    "Configure Telegram bot token and webhook secret on web or desktop settings.",
                  ),
                )
          }
        >
          {bindings.length === 0 ? (
            <GroupedRow title={m(msg("No paired peers"))} />
          ) : (
            bindings.map((binding) => {
              const codeValue = pairingCodes[binding.id] ?? "";
              const isPending = binding.pairingStatus === "pending";
              const isBusy = busyId === binding.id;
              return (
                <View
                  key={binding.id}
                  layout={{
                    flexDirection: "column",
                    gap: 8,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 10,
                    paddingBottom: 10,
                  }}
                >
                  <View layout={{ flex: 1 }}>
                    <Text
                      fontSize={14}
                      fontWeight="medium"
                      color={theme.foreground}
                      numberOfLines={1}
                    >
                      {binding.displayName ?? binding.externalPeerId}
                    </Text>
                    <Text fontSize={12} color={theme.muted} numberOfLines={2}>
                      {`${binding.externalPeerId} · ${binding.externalChatId} · `}
                      {binding.pairingStatus === "approved"
                        ? m(msg("Approved"))
                        : binding.pairingStatus === "revoked"
                          ? m(msg("Revoked"))
                          : m(msg("Pending"))}
                      {binding.pairingCodeHint ? ` · **${binding.pairingCodeHint}` : ""}
                    </Text>
                  </View>
                  {isPending ? (
                    <TextInput
                      key={`${binding.id}:${section}`}
                      placeholder={m(msg("Pairing code"))}
                      defaultValue={codeValue}
                      onTextChanged={(change) =>
                        setPairingCodes((prev) => ({ ...prev, [binding.id]: change.text }))
                      }
                      onBeforeTextChange={(edit) =>
                        canConfigureChannels && !isBusy && edit.proposedText.length <= 8
                          ? edit.proposedText
                          : edit.text
                      }
                      layout={{
                        height: 44,
                        paddingLeft: 12,
                        paddingRight: 12,
                        borderWidth: 1,
                      }}
                      style={{
                        background: theme.inputBackground,
                        cornerRadius: 10,
                        borderColor: theme.inputBorder,
                      }}
                    />
                  ) : null}
                  <View layout={{ flexDirection: "row", gap: 6 }}>
                    {isPending ? (
                      <Button
                        compact
                        tone="primary"
                        label={m(msg("Approve"))}
                        disabled={
                          !canConfigureChannels || isBusy || !isValidTelegramPairingCode(codeValue)
                        }
                        onPress={async () => {
                          const code = normalizeTelegramPairingCode(codeValue);
                          if (!isValidTelegramPairingCode(code)) return;
                          setBusyId(binding.id);
                          setActionError(null);
                          const result = await runBotCommand(
                            botEnvironment.channelsApprovePairing,
                            {
                              environmentId,
                              input: { bindingId: binding.id, pairingCode: code },
                            },
                          );
                          setBusyId(null);
                          if (result._tag === "Failure") {
                            setActionError(m(msg("Could not approve Telegram pairing.")));
                            return;
                          }
                          setPairingCodes((prev) => {
                            const next = { ...prev };
                            delete next[binding.id];
                            return next;
                          });
                        }}
                      />
                    ) : null}
                    {binding.pairingStatus !== "revoked" ? (
                      <Button
                        compact
                        tone="secondary"
                        label={m(msg("Revoke"))}
                        disabled={!canConfigureChannels || isBusy}
                        onPress={async () => {
                          setBusyId(binding.id);
                          setActionError(null);
                          const result = await runBotCommand(botEnvironment.channelsRevoke, {
                            environmentId,
                            input: { bindingId: binding.id },
                          });
                          setBusyId(null);
                          if (result._tag === "Failure") {
                            setActionError(m(msg("Could not revoke Telegram pairing.")));
                          }
                        }}
                      />
                    ) : null}
                  </View>
                </View>
              );
            })
          )}
        </GroupedSection>
      ) : null}

      {section === "settings"
        ? (() => {
            const serverSettings = settingsQuery.data?.settings ?? null;
            const defaultWorkers = serverSettings?.defaultUseWorkerAgents ?? true;
            const defaultTrackTasks = serverSettings?.defaultTrackTasksAndQuestions ?? true;
            const workersMode = executionControlModeFromValue(bot.useWorkerAgents);
            const trackMode = executionControlModeFromValue(bot.trackTasksAndQuestions);
            const cycleMode = (mode: BotExecutionControlMode): BotExecutionControlMode =>
              mode === "inherit" ? "on" : mode === "on" ? "off" : "inherit";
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
              if (!canUpdate || busyId !== null) return;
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
                  failure instanceof Error
                    ? failure.message
                    : m(msg("Could not update bot settings.")),
                );
              }
            };
            const toggleGlobal = async (
              field: "defaultUseWorkerAgents" | "defaultTrackTasksAndQuestions",
              nextValue: boolean,
            ) => {
              if (!canUpdateSettings || busyId !== null) return;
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
                    msg(
                      "Security approvals and blocking prompts remain active even when tracking is off.",
                    ),
                  )}
                >
                  <GroupedRow
                    title={m(msg("Use worker agents"))}
                    detail={modeText(workersMode, defaultWorkers)}
                    onPress={
                      canUpdate && busyId === null
                        ? () => void updateControl("useWorkerAgents", cycleMode(workersMode))
                        : undefined
                    }
                  />
                  <GroupedRow
                    title={m(msg("Track tasks and questions"))}
                    detail={modeText(trackMode, defaultTrackTasks)}
                    onPress={
                      canUpdate && busyId === null
                        ? () => void updateControl("trackTasksAndQuestions", cycleMode(trackMode))
                        : undefined
                    }
                  />
                  <GroupedRow
                    title={m(msg("Workers by default"))}
                    detail={defaultWorkers ? m(msg("On")) : m(msg("Off"))}
                    onPress={
                      canUpdateSettings && busyId === null
                        ? () => void toggleGlobal("defaultUseWorkerAgents", !defaultWorkers)
                        : undefined
                    }
                  />
                  <GroupedRow
                    title={m(msg("Track tasks by default"))}
                    detail={defaultTrackTasks ? m(msg("On")) : m(msg("Off"))}
                    onPress={
                      canUpdateSettings && busyId === null
                        ? () =>
                            void toggleGlobal("defaultTrackTasksAndQuestions", !defaultTrackTasks)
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
                    detail={typeof quietLabel === "string" ? quietLabel : m(quietLabel)}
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
          })()
        : null}
    </ScrollPage>
  );
}
