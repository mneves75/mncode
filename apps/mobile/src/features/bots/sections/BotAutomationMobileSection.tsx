import { useAtomValue } from "@effect/atom-react";
import {
  formatNotificationModeLabel,
  isValidTelegramPairingCode,
  normalizeTelegramPairingCode,
  parseQuietHourRange,
  parseSmartRouteParticipants,
} from "@t3tools/client-runtime/state/bots";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { BotId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotNotificationMode, BotTodayTopic } from "@t3tools/contracts/botAutomation";
import type { BotWithLiveState } from "@t3tools/contracts/bots";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ErrorBanner } from "../../../components/ui/ErrorBanner";
import { ListSection } from "../../../components/ui/ListSection";
import { SecretTextInput } from "../../../components/ui/SecretTextInput";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { botEnvironment } from "../../../state/bots";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";

type TopicFilter = BotTodayTopic | "all";

export function BotTodayMobileStrip(props: {
  readonly environmentId: EnvironmentId;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const [topic, setTopic] = useState<TopicFilter>("all");
  const [showSnoozed, setShowSnoozed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const query = useEnvironmentQuery(
    botEnvironment.todayGet({
      environmentId: props.environmentId,
      input: {
        limit: 3,
        includeSnoozed: true,
        ...(topic === "all" ? {} : { topic }),
      },
    }),
  );
  const setOverride = useAtomCommand(botEnvironment.todaySetOverride);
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
    await setOverride({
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
    <View className="gap-2 rounded-2xl border border-border bg-grouped-card p-3">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-sm font-t3-semibold text-foreground">{gt`Today`}</Text>
        <View className="flex-row items-center gap-2">
          <Text textRole="caption" className="text-foreground-muted tabular-nums">
            {gt`${{ count: new Intl.NumberFormat().format(digest.totalPendingCount) }} pending`}
          </Text>
          {digest.snoozedCount > 0 ? (
            <Button
              label={
                showSnoozed
                  ? gt`Pending`
                  : gt`${{ count: new Intl.NumberFormat().format(digest.snoozedCount) }} snoozed`
              }
              tone="secondary"
              size="compact"
              onPress={() => setShowSnoozed((current) => !current)}
            />
          ) : null}
        </View>
      </View>
      <SegmentedControl
        options={[
          { value: "all", label: gt`All` },
          { value: "approvals", label: gt`Approvals` },
          { value: "bots", label: gt`Bots` },
          { value: "prs", label: gt`PRs` },
          { value: "routines", label: gt`Routines` },
        ]}
        selected={topic}
        onSelect={(next) => {
          setShowSnoozed(false);
          setTopic(next);
        }}
        size="compact"
      />
      {visible.length === 0 ? (
        <Text textRole="caption" className="py-2 text-foreground-muted">
          {showSnoozed
            ? gt`No snoozed items right now.`
            : gt`Nothing pending for this topic right now.`}
        </Text>
      ) : (
        visible.map((item) => (
          <View
            key={item.id}
            className="flex-row items-start justify-between gap-2 rounded-xl border border-border bg-screen px-3 py-2"
          >
            <Pressable
              accessibilityRole="button"
              disabled={!item.threadId}
              onPress={() => item.threadId && props.onOpenThread(item.threadId)}
              className="min-w-0 flex-1 active:opacity-70"
            >
              <Text className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
                {item.title}
              </Text>
              {item.detail ? (
                <Text textRole="caption" className="text-foreground-muted" numberOfLines={1}>
                  {item.detail}
                </Text>
              ) : null}
            </Pressable>
            <View className="shrink-0 flex-row items-center gap-1.5">
              {showSnoozed ? (
                <Button
                  label={gt`Unsnooze`}
                  tone="secondary"
                  size="compact"
                  disabled={!canOverride || busyId === item.id}
                  onPress={() => void handleOverride(item.id, null)}
                />
              ) : (
                <>
                  <Button
                    label={item.pinned ? gt`Unpin` : gt`Pin`}
                    tone="secondary"
                    size="compact"
                    disabled={!canOverride || busyId === item.id}
                    onPress={() => void handleOverride(item.id, item.pinned ? null : "pinned")}
                  />
                  <Button
                    label={gt`1h`}
                    tone="secondary"
                    size="compact"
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

export function BotProposalsMobileSection(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    botEnvironment.proposalsList({
      environmentId: props.environmentId,
      input: { botId: props.botId, status: "pending" },
    }),
  );
  const resolveProposal = useAtomCommand(botEnvironment.proposalsResolve);
  const canResolve = useAtomValue(
    botEnvironment.proposalsResolve.permissionAtom(props.environmentId),
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const proposals = query.data?.proposals ?? [];
  if (proposals.length === 0) return null;

  const decide = async (proposalId: string, decision: "apply" | "reject") => {
    if (!canResolve || busyId !== null) return;
    setBusyId(proposalId);
    setErrorMessage(null);
    const result = await resolveProposal({
      environmentId: props.environmentId,
      input: { proposalId, decision },
    });
    setBusyId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setErrorMessage(failure instanceof Error ? failure.message : gt`Operation failed.`);
    }
  };

  return (
    <ListSection title={gt`Pending proposals`}>
      <View className="gap-2.5 p-3">
        {errorMessage ? <ErrorBanner message={errorMessage} /> : null}
        {proposals.map((proposal) => (
          <View key={proposal.id} className="gap-2 rounded-xl border border-border bg-screen p-3">
            <Text className="text-sm font-t3-semibold text-foreground">{proposal.title}</Text>
            <Text textRole="caption" className="text-foreground-muted" numberOfLines={2}>
              {proposal.targetPath}
            </Text>
            <Text
              textRole="caption"
              className="rounded-lg border border-border bg-grouped-card p-2 font-mono text-foreground"
              numberOfLines={6}
            >
              {proposal.proposedContent}
            </Text>
            <View className="flex-row gap-2">
              <Button
                label={gt`Apply`}
                tone="primary"
                size="compact"
                disabled={!canResolve || busyId === proposal.id}
                onPress={() => void decide(proposal.id, "apply")}
              />
              <Button
                label={gt`Reject`}
                tone="secondary"
                size="compact"
                disabled={!canResolve || busyId === proposal.id}
                onPress={() => void decide(proposal.id, "reject")}
              />
            </View>
          </View>
        ))}
      </View>
    </ListSection>
  );
}

export function BotAutonomyMobileSection(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotWithLiveState;
}) {
  const gt = useGT();
  const messages = useMessages();
  const updateBot = useAtomCommand(botEnvironment.update);
  const canUpdate = useAtomValue(botEnvironment.update.permissionAtom(props.environmentId));
  const channelsQuery = useEnvironmentQuery(
    botEnvironment.channelsList({
      environmentId: props.environmentId,
      input: { botId: props.bot.id },
    }),
  );
  const upsertChannel = useAtomCommand(botEnvironment.channelsUpsert);
  const approvePairing = useAtomCommand(botEnvironment.channelsApprovePairing);
  const revokeBinding = useAtomCommand(botEnvironment.channelsRevoke);
  const canConfigureChannels = useAtomValue(
    botEnvironment.channelsUpsert.permissionAtom(props.environmentId),
  );

  const [notificationMode, setNotificationMode] = useState<BotNotificationMode>(
    props.bot.notificationMode ?? "inbox_only",
  );
  const [quietEnabled, setQuietEnabled] = useState(props.bot.quietHours?.enabled ?? false);
  const [quietStart, setQuietStart] = useState(String(props.bot.quietHours?.startHour ?? 22));
  const [quietEnd, setQuietEnd] = useState(String(props.bot.quietHours?.endHour ?? 7));
  const [smartRouting, setSmartRouting] = useState(props.bot.allowSmartRouting ?? false);
  const [participantsText, setParticipantsText] = useState(
    (props.bot.smartRouteParticipants ?? []).join(", "),
  );
  const [freezePrefix, setFreezePrefix] = useState(props.bot.freezePromptPrefix ?? false);
  const [tgToken, setTgToken] = useState("");
  const [tgSecret, setTgSecret] = useState("");
  const [pairingCodes, setPairingCodes] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [busyBindingId, setBusyBindingId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [tgError, setTgError] = useState<string | null>(null);

  const handleSave = async () => {
    const hours = parseQuietHourRange(quietStart, quietEnd);
    if (hours === null) {
      setErrorMessage(gt`Quiet hours must be between 0 and 23.`);
      return;
    }
    const { startHour, endHour } = hours;
    const smartRouteParticipants = parseSmartRouteParticipants(participantsText);
    setSaving(true);
    setErrorMessage(null);
    const result = await updateBot({
      environmentId: props.environmentId,
      input: {
        botId: props.bot.id,
        notificationMode,
        quietHours: {
          enabled: quietEnabled,
          startHour,
          endHour,
          timezone: props.bot.quietHours?.timezone ?? "UTC",
        },
        allowSmartRouting: smartRouting,
        smartRouteParticipants,
        freezePromptPrefix: freezePrefix,
      },
    });
    setSaving(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setErrorMessage(failure instanceof Error ? failure.message : gt`Save failed.`);
    }
  };

  const handleSaveTelegram = async () => {
    if (!canConfigureChannels || saving) return;
    setSaving(true);
    setTgError(null);
    const result = await upsertChannel({
      environmentId: props.environmentId,
      input: {
        botId: props.bot.id,
        channelKind: "telegram",
        ...(tgToken.trim().length > 0 ? { botToken: tgToken.trim() } : {}),
        ...(tgSecret.trim().length > 0 ? { webhookSecret: tgSecret.trim() } : {}),
      },
    });
    setSaving(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setTgError(
        failure instanceof Error ? failure.message : gt`Failed to save Telegram configuration.`,
      );
      return;
    }
    setTgToken("");
    setTgSecret("");
  };

  const handleApproveBinding = async (bindingId: string) => {
    const code = normalizeTelegramPairingCode(pairingCodes[bindingId] ?? "");
    if (!canConfigureChannels || busyBindingId !== null || !isValidTelegramPairingCode(code))
      return;
    setBusyBindingId(bindingId);
    setTgError(null);
    const result = await approvePairing({
      environmentId: props.environmentId,
      input: { bindingId, pairingCode: code },
    });
    setBusyBindingId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setTgError(
        failure instanceof Error ? failure.message : gt`Failed to approve Telegram pairing.`,
      );
      return;
    }
    if (result._tag === "Success") {
      setPairingCodes((prev) => {
        const next = { ...prev };
        delete next[bindingId];
        return next;
      });
    }
  };

  const handleRevokeBinding = async (bindingId: string) => {
    if (!canConfigureChannels || busyBindingId !== null) return;
    setBusyBindingId(bindingId);
    setTgError(null);
    const result = await revokeBinding({
      environmentId: props.environmentId,
      input: { bindingId },
    });
    setBusyBindingId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setTgError(
        failure instanceof Error ? failure.message : gt`Failed to revoke Telegram pairing.`,
      );
    }
  };

  const bindings = channelsQuery.data?.bindings ?? [];

  return (
    <>
      <ListSection title={gt`Delivery & routing`}>
        <View className="gap-3 p-4">
          {errorMessage ? <ErrorBanner message={errorMessage} /> : null}
          <SegmentedControl
            options={[
              { value: "push", label: messages(formatNotificationModeLabel("push")) },
              { value: "inbox_only", label: messages(formatNotificationModeLabel("inbox_only")) },
              { value: "silent", label: messages(formatNotificationModeLabel("silent")) },
            ]}
            selected={notificationMode}
            onSelect={setNotificationMode}
            size="compact"
          />
          <View className="flex-row items-center justify-between gap-3">
            <Text className="text-base font-t3-medium text-foreground">{gt`Quiet hours`}</Text>
            <ThemedSwitch
              value={quietEnabled}
              disabled={!canUpdate || saving}
              onValueChange={setQuietEnabled}
            />
          </View>
          {quietEnabled ? (
            <View className="flex-row gap-2">
              <View className="min-w-0 flex-1 gap-1">
                <Text textRole="caption" className="text-foreground-muted">
                  {gt`Start hour (0–23)`}
                </Text>
                <TextInput
                  value={quietStart}
                  onChangeText={setQuietStart}
                  keyboardType="number-pad"
                  accessibilityLabel={gt`Quiet hours start hour`}
                  placeholder="22"
                  className="rounded-xl border border-border bg-screen px-3 py-2 text-base text-foreground tabular-nums"
                />
              </View>
              <View className="min-w-0 flex-1 gap-1">
                <Text textRole="caption" className="text-foreground-muted">
                  {gt`End hour (0–23)`}
                </Text>
                <TextInput
                  value={quietEnd}
                  onChangeText={setQuietEnd}
                  keyboardType="number-pad"
                  accessibilityLabel={gt`Quiet hours end hour`}
                  placeholder="7"
                  className="rounded-xl border border-border bg-screen px-3 py-2 text-base text-foreground tabular-nums"
                />
              </View>
            </View>
          ) : null}
          <View className="flex-row items-center justify-between gap-3">
            <Text className="text-base font-t3-medium text-foreground">
              {gt`Opt-in smart routing`}
            </Text>
            <ThemedSwitch
              value={smartRouting}
              disabled={!canUpdate || saving}
              onValueChange={setSmartRouting}
            />
          </View>
          {smartRouting ? (
            <TextInput
              value={participantsText}
              onChangeText={setParticipantsText}
              placeholder="deploy-bot, research-bot"
              autoCapitalize="none"
              className="rounded-xl border border-border bg-screen px-3 py-2 text-base text-foreground"
            />
          ) : null}
          <View className="flex-row items-center justify-between gap-3">
            <Text className="text-base font-t3-medium text-foreground">
              {gt`Freeze prompt prefix`}
            </Text>
            <ThemedSwitch
              value={freezePrefix}
              disabled={!canUpdate || saving}
              onValueChange={setFreezePrefix}
            />
          </View>
          <Button
            label={gt`Save delivery preferences`}
            tone="primary"
            size="compact"
            loading={saving}
            disabled={!canUpdate || saving}
            onPress={() => void handleSave()}
          />
        </View>
      </ListSection>

      <ListSection title={gt`Telegram channel`}>
        <View className="gap-2.5 p-4">
          {tgError ? <ErrorBanner message={tgError} /> : null}
          <SecretTextInput
            value={tgToken}
            onChangeText={setTgToken}
            placeholder={gt`Bot token`}
            accessibilityLabel={gt`Telegram bot token`}
            onSubmitEditing={() => {}}
            editable={canConfigureChannels && !saving}
          />
          <SecretTextInput
            value={tgSecret}
            onChangeText={setTgSecret}
            placeholder={gt`Webhook secret token`}
            accessibilityLabel={gt`Telegram webhook secret`}
            onSubmitEditing={() => void handleSaveTelegram()}
            editable={canConfigureChannels && !saving}
          />
          <Button
            label={gt`Save Telegram credentials`}
            tone="secondary"
            size="compact"
            loading={saving}
            disabled={!canConfigureChannels || saving}
            onPress={() => void handleSaveTelegram()}
          />
          <Text textRole="caption" className="text-foreground-muted">
            {gt`Both bot token and webhook secret are required to send pairing codes to Telegram.`}
          </Text>
          {bindings.map((binding) => {
            const codeValue = pairingCodes[binding.id] ?? "";
            const isPending = binding.pairingStatus === "pending";
            const isBusy = busyBindingId === binding.id;
            return (
              <View
                key={binding.id}
                className="gap-2.5 rounded-xl border border-border bg-screen p-3"
              >
                <View className="min-w-0">
                  <Text className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
                    {binding.displayName ?? binding.externalPeerId}
                  </Text>
                  <Text
                    textRole="caption"
                    className="text-foreground-muted tabular-nums"
                    numberOfLines={2}
                  >
                    {`${binding.externalPeerId} · ${binding.externalChatId} · `}
                    {binding.pairingStatus === "approved"
                      ? gt`Approved`
                      : binding.pairingStatus === "revoked"
                        ? gt`Revoked`
                        : gt`Pending`}
                    {binding.pairingCodeHint ? ` · **${binding.pairingCodeHint}` : ""}
                  </Text>
                </View>
                {isPending ? (
                  <TextInput
                    value={codeValue}
                    onChangeText={(text) =>
                      setPairingCodes((prev) => ({ ...prev, [binding.id]: text }))
                    }
                    autoCapitalize="characters"
                    autoCorrect={false}
                    spellCheck={false}
                    maxLength={8}
                    returnKeyType="done"
                    editable={canConfigureChannels && !isBusy}
                    accessibilityLabel={gt`Telegram pairing code`}
                    placeholder={gt`Pairing code`}
                    onSubmitEditing={() => void handleApproveBinding(binding.id)}
                    className="min-h-[44px] rounded-xl border border-border bg-screen px-3 py-2 text-base text-foreground tabular-nums"
                  />
                ) : null}
                <View className="flex-row flex-wrap gap-2">
                  {isPending ? (
                    <Button
                      label={gt`Approve`}
                      tone="primary"
                      size="compact"
                      disabled={
                        !canConfigureChannels || isBusy || !isValidTelegramPairingCode(codeValue)
                      }
                      onPress={() => void handleApproveBinding(binding.id)}
                    />
                  ) : null}
                  {binding.pairingStatus !== "revoked" ? (
                    <Button
                      label={gt`Revoke`}
                      tone="secondary"
                      size="compact"
                      disabled={!canConfigureChannels || isBusy}
                      onPress={() => void handleRevokeBinding(binding.id)}
                    />
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      </ListSection>
    </>
  );
}
