import { useAtomValue } from "@effect/atom-react";
import {
  formatNotificationModeLabel,
  isValidTelegramPairingCode,
  normalizeTelegramPairingCode,
  parseQuietHourRange,
  parseSmartRouteParticipants,
} from "@t3tools/client-runtime/state/bots";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { BotId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotNotificationMode } from "@t3tools/contracts/botAutomation";
import type { BotWithLiveState } from "@t3tools/contracts/bots";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, SaveIcon, SendIcon, ShieldCheckIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { botsEnvironment } from "../../state/bots";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Separator } from "../ui/separator";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

function defaultTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function BotProposalsStrip({
  environmentId,
  botId,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    botsEnvironment.proposalsList({ environmentId, input: { botId, status: "pending" } }),
  );
  const resolveProposal = useAtomCommand(botsEnvironment.proposalsResolve, {
    reportFailure: false,
  });
  const canResolve = useAtomValue(botsEnvironment.proposalsResolve.permissionAtom(environmentId));
  const [busyId, setBusyId] = useState<string | null>(null);

  const proposals = query.data?.proposals ?? [];
  if (proposals.length === 0) return null;

  const handleDecision = async (proposalId: string, decision: "apply" | "reject") => {
    if (busyId !== null || !canResolve) return;
    setBusyId(proposalId);
    const result = await resolveProposal({
      environmentId,
      input: { proposalId, decision },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Failed to resolve proposal`,
        description: failure instanceof Error ? failure.message : gt`Operation failed.`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: decision === "apply" ? gt`Proposal applied` : gt`Proposal rejected`,
    });
  };

  return (
    <div className="border-b bg-muted/30 px-4 py-2.5">
      <div className="space-y-2">
        {proposals.map((proposal) => (
          <div key={proposal.id} className="rounded-md border bg-card p-2.5 text-xs">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex min-w-0 flex-nowrap items-center gap-1.5">
                  <Badge size="sm" variant="secondary" className="shrink-0 whitespace-nowrap">
                    {proposal.targetKind === "identity" ? (
                      <T>Identity</T>
                    ) : proposal.targetKind === "memory" ? (
                      <T>Memory</T>
                    ) : (
                      <T>Playbook</T>
                    )}
                  </Badge>
                  <span dir="auto" className="min-w-0 truncate font-semibold text-foreground">
                    {proposal.title}
                  </span>
                </div>
                <p className="[overflow-wrap:anywhere] font-mono text-2xs text-muted-foreground">
                  {proposal.targetPath}
                </p>
                {proposal.rationale ? (
                  <p className="[overflow-wrap:anywhere] text-muted-foreground">
                    {proposal.rationale}
                  </p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="xs"
                  disabled={!canResolve || busyId === proposal.id}
                  onClick={() => void handleDecision(proposal.id, "apply")}
                >
                  <CheckIcon />
                  <T>Apply</T>
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canResolve || busyId === proposal.id}
                  onClick={() => void handleDecision(proposal.id, "reject")}
                >
                  <XIcon />
                  <T>Reject</T>
                </Button>
              </div>
            </div>
            <pre className="mt-2 max-h-32 overflow-auto overscroll-contain rounded border bg-background p-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground">
              {proposal.proposedContent}
            </pre>
          </div>
        ))}
      </div>
    </div>
  );
}

export function BotAutonomyControls({
  environmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotWithLiveState;
}) {
  const gt = useGT();
  const messages = useMessages();
  const updateBot = useAtomCommand(botsEnvironment.update, { reportFailure: false });
  const canUpdate = useAtomValue(botsEnvironment.update.permissionAtom(environmentId));

  const [notificationMode, setNotificationMode] = useState<BotNotificationMode>(
    bot.notificationMode ?? "inbox_only",
  );
  const [quietEnabled, setQuietEnabled] = useState(bot.quietHours?.enabled ?? false);
  const [quietStart, setQuietStart] = useState(String(bot.quietHours?.startHour ?? 22));
  const [quietEnd, setQuietEnd] = useState(String(bot.quietHours?.endHour ?? 7));
  const [quietTimezone, setQuietTimezone] = useState(
    () => bot.quietHours?.timezone ?? defaultTimeZone(),
  );
  const [smartRouting, setSmartRouting] = useState(bot.allowSmartRouting ?? false);
  const [participantsText, setParticipantsText] = useState(
    (bot.smartRouteParticipants ?? []).join(", "),
  );
  const [freezePrefix, setFreezePrefix] = useState(bot.freezePromptPrefix ?? false);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    const hours = parseQuietHourRange(quietStart, quietEnd);
    if (hours === null) {
      toastManager.add({ type: "error", title: gt`Quiet hours must be between 0 and 23` });
      return;
    }
    const { startHour, endHour } = hours;
    const participants = parseSmartRouteParticipants(participantsText);
    setSaving(true);
    const result = await updateBot({
      environmentId,
      input: {
        botId: bot.id,
        notificationMode,
        quietHours: {
          enabled: quietEnabled,
          startHour,
          endHour,
          timezone: quietTimezone.trim() || "UTC",
        },
        allowSmartRouting: smartRouting,
        smartRouteParticipants: participants,
        freezePromptPrefix: freezePrefix,
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Failed to save delivery preferences`,
        description: failure instanceof Error ? failure.message : gt`Save failed.`,
      });
      return;
    }
    toastManager.add({ type: "success", title: gt`Delivery preferences saved` });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-foreground">
          <T>Delivery & Routing</T>
        </span>
      </div>

      <div className="space-y-1">
        <Label>
          <T>Notification mode</T>
        </Label>
        <Select
          value={notificationMode}
          disabled={!canUpdate}
          onValueChange={(value) => {
            if (value !== null) setNotificationMode(value as BotNotificationMode);
          }}
        >
          <SelectTrigger size="sm">
            <SelectValue>{messages(formatNotificationModeLabel(notificationMode))}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="push">
              <T>Push</T>
            </SelectItem>
            <SelectItem value="inbox_only">
              <T>Inbox only</T>
            </SelectItem>
            <SelectItem value="silent">
              <T>Silent</T>
            </SelectItem>
          </SelectPopup>
        </Select>
      </div>

      <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border px-3 py-2">
        <span className="font-medium text-foreground">
          <T>Quiet hours</T>
        </span>
        <Switch
          size="sm"
          checked={quietEnabled}
          disabled={!canUpdate}
          onCheckedChange={setQuietEnabled}
        />
      </label>

      {quietEnabled ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div className="min-w-0 space-y-1">
            <Label>
              <T>Start</T>
            </Label>
            <Input
              size="sm"
              font="mono"
              type="number"
              inputMode="numeric"
              min={0}
              max={23}
              disabled={!canUpdate}
              value={quietStart}
              onChange={(event) => setQuietStart(event.target.value)}
            />
          </div>
          <div className="min-w-0 space-y-1">
            <Label>
              <T>End</T>
            </Label>
            <Input
              size="sm"
              font="mono"
              type="number"
              inputMode="numeric"
              min={0}
              max={23}
              disabled={!canUpdate}
              value={quietEnd}
              onChange={(event) => setQuietEnd(event.target.value)}
            />
          </div>
          <div className="col-span-2 min-w-0 space-y-1 sm:col-span-1">
            <Label>
              <T>Timezone</T>
            </Label>
            <Input
              size="sm"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={!canUpdate}
              value={quietTimezone}
              onChange={(event) => setQuietTimezone(event.target.value)}
            />
          </div>
        </div>
      ) : null}

      <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border px-3 py-2">
        <span className="font-medium text-foreground">
          <T>Opt-in smart routing</T>
        </span>
        <Switch
          size="sm"
          checked={smartRouting}
          disabled={!canUpdate}
          onCheckedChange={setSmartRouting}
        />
      </label>

      {smartRouting ? (
        <div className="space-y-1">
          <Label>
            <T>Allowed handles (comma separated)</T>
          </Label>
          <Input
            size="sm"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            disabled={!canUpdate}
            value={participantsText}
            placeholder="deploy-bot, research-bot"
            onChange={(event) => setParticipantsText(event.target.value)}
          />
        </div>
      ) : null}

      <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border px-3 py-2">
        <span className="font-medium text-foreground">
          <T>Freeze prompt prefix for cache</T>
        </span>
        <Switch
          size="sm"
          checked={freezePrefix}
          disabled={!canUpdate}
          onCheckedChange={setFreezePrefix}
        />
      </label>

      <Button
        size="xs"
        className="min-w-[10.5rem]"
        aria-busy={saving}
        disabled={saving || !canUpdate}
        onClick={() => void handleSave()}
      >
        <SaveIcon />
        {saving ? <T>Saving...</T> : <T>Save delivery preferences</T>}
      </Button>
    </div>
  );
}

export function BotTelegramChannelSection({
  environmentId,
  botId,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}) {
  const gt = useGT();
  const channelsQuery = useEnvironmentQuery(
    botsEnvironment.channelsList({ environmentId, input: { botId } }),
  );
  const upsertChannel = useAtomCommand(botsEnvironment.channelsUpsert, { reportFailure: false });
  const approvePairing = useAtomCommand(botsEnvironment.channelsApprovePairing, {
    reportFailure: false,
  });
  const revokeBinding = useAtomCommand(botsEnvironment.channelsRevoke, { reportFailure: false });
  const canConfigure = useAtomValue(botsEnvironment.channelsUpsert.permissionAtom(environmentId));

  const [botToken, setBotToken] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [pairingCodes, setPairingCodes] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [busyBindingId, setBusyBindingId] = useState<string | null>(null);

  const bindings = channelsQuery.data?.bindings ?? [];
  const configured = channelsQuery.data?.configured ?? false;

  const handleApproveBinding = async (bindingId: string) => {
    const code = normalizeTelegramPairingCode(pairingCodes[bindingId] ?? "");
    if (!canConfigure || busyBindingId !== null || !isValidTelegramPairingCode(code)) return;
    setBusyBindingId(bindingId);
    const result = await approvePairing({
      environmentId,
      input: { bindingId, pairingCode: code },
    });
    setBusyBindingId(null);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: failure instanceof Error ? failure.message : gt`Failed to approve Telegram pairing`,
      });
      return;
    }
    setPairingCodes((prev) => {
      const next = { ...prev };
      delete next[bindingId];
      return next;
    });
  };

  const handleRevokeBinding = async (bindingId: string) => {
    if (!canConfigure || busyBindingId !== null) return;
    setBusyBindingId(bindingId);
    const result = await revokeBinding({
      environmentId,
      input: { bindingId },
    });
    setBusyBindingId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Failed to revoke Telegram pairing` });
    }
  };

  const handleSave = async () => {
    if (saving || !canConfigure) return;
    setSaving(true);
    const result = await upsertChannel({
      environmentId,
      input: {
        botId,
        channelKind: "telegram",
        ...(botToken.trim().length > 0 ? { botToken: botToken.trim() } : {}),
        ...(webhookSecret.trim().length > 0 ? { webhookSecret: webhookSecret.trim() } : {}),
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Failed to save Telegram configuration` });
      return;
    }
    setBotToken("");
    setWebhookSecret("");
    toastManager.add({ type: "success", title: gt`Telegram configuration saved` });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-foreground">
          <T>Telegram Channel</T>
        </span>
        <Badge size="sm" variant={configured ? "success" : "outline"}>
          {configured ? <T>Configured</T> : <T>Not set</T>}
        </Badge>
      </div>

      <div className="space-y-2">
        <Input
          size="sm"
          type="password"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-label={gt`Telegram bot token`}
          placeholder={gt`Bot token (leave blank to keep)`}
          disabled={!canConfigure}
          value={botToken}
          onChange={(event) => setBotToken(event.target.value)}
        />
        <Input
          size="sm"
          type="password"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-label={gt`Telegram webhook secret`}
          placeholder={gt`Webhook secret token`}
          disabled={!canConfigure}
          value={webhookSecret}
          onChange={(event) => setWebhookSecret(event.target.value)}
        />
        <Button size="xs" disabled={saving || !canConfigure} onClick={() => void handleSave()}>
          <SendIcon />
          <T>Save Telegram credentials</T>
        </Button>
        <p className="text-muted-foreground">
          <T>Both bot token and webhook secret are required to send pairing codes to Telegram.</T>
        </p>
      </div>

      {bindings.length > 0 ? (
        <>
          <Separator />
          <div className="space-y-1.5">
            {bindings.map((binding) => {
              const displayLabel = binding.displayName ?? binding.externalPeerId;
              const codeValue = pairingCodes[binding.id] ?? "";
              const isPending = binding.pairingStatus === "pending";
              const isBusy = busyBindingId === binding.id;
              return (
                <div
                  key={binding.id}
                  className={
                    isPending
                      ? "flex flex-col gap-2 rounded-md border px-2.5 py-2"
                      : "flex items-start justify-between gap-2 rounded-md border px-2.5 py-2"
                  }
                >
                  <div className="min-w-0 flex-1">
                    <div dir="auto" className="truncate font-medium text-foreground">
                      {displayLabel}
                    </div>
                    <div className="truncate [overflow-wrap:anywhere] text-2xs text-muted-foreground tabular-nums">
                      {`${binding.externalPeerId} · ${binding.externalChatId} · `}
                      {binding.pairingStatus === "approved" ? (
                        <T>Approved</T>
                      ) : binding.pairingStatus === "revoked" ? (
                        <T>Revoked</T>
                      ) : (
                        <T>Pending</T>
                      )}
                      {binding.pairingCodeHint ? ` · **${binding.pairingCodeHint}` : ""}
                    </div>
                  </div>
                  <div
                    className={
                      isPending
                        ? "flex flex-wrap items-center gap-1.5"
                        : "flex shrink-0 items-center gap-1"
                    }
                  >
                    {isPending ? (
                      <>
                        <div className="min-w-32 flex-1">
                          <Input
                            size="sm"
                            font="mono"
                            autoComplete="off"
                            autoCapitalize="characters"
                            autoCorrect="off"
                            spellCheck={false}
                            maxLength={8}
                            aria-label={gt`Telegram pairing code`}
                            placeholder={gt`Pairing code`}
                            disabled={!canConfigure || isBusy}
                            value={codeValue}
                            onChange={(event) =>
                              setPairingCodes((prev) => ({
                                ...prev,
                                [binding.id]: event.target.value,
                              }))
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Enter" && isValidTelegramPairingCode(codeValue)) {
                                void handleApproveBinding(binding.id);
                              }
                            }}
                          />
                        </div>
                        <Button
                          size="xs"
                          disabled={
                            !canConfigure || isBusy || !isValidTelegramPairingCode(codeValue)
                          }
                          onClick={() => void handleApproveBinding(binding.id)}
                        >
                          <ShieldCheckIcon />
                          <T>Approve</T>
                        </Button>
                      </>
                    ) : null}
                    {binding.pairingStatus !== "revoked" ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!canConfigure || isBusy}
                        onClick={() => void handleRevokeBinding(binding.id)}
                      >
                        <T>Revoke</T>
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : configured ? (
        <p className="text-muted-foreground">
          <T>No paired Telegram chats yet. Send a message to your bot to request pairing.</T>
        </p>
      ) : null}
    </div>
  );
}
