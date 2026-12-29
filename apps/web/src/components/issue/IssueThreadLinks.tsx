import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { formatIssueForBotPrompt } from "@t3tools/client-runtime/state/bots";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { visibleLinkedThreads } from "@t3tools/client-runtime/state/threads";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotSummary } from "@t3tools/contracts/bots";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { threadIssueKeysEqual, type IssueDetail, type IssueRef } from "@t3tools/contracts/issue";
import { BotIcon, Link2Icon, Link2OffIcon, MessageSquareIcon } from "lucide-react";
import { useMessages, msg, T, useGT, plural, part } from "gt-react";
import { useRef, useState } from "react";

import { openCommandPalette } from "~/commandPaletteBus";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { botsEnvironment, useBotSummaries } from "~/state/bots";
import { buildThreadRouteParams } from "~/threadRoutes";
import {
  useAnyEnvironmentHiding,
  useEnvironmentThreadRefs,
  useQuietThreadShellSelector,
} from "~/state/entities";
import { issueEnvironment } from "~/state/issues";
import { environmentPresentations } from "~/state/presentation";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadShells, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

import { readableFailure } from "../pullRequest/pullRequestDetail.logic";
import { ThreadLinkPicker } from "../ThreadLinkPicker";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/**
 * The threads an issue is linked to, and the control that links it to one more: the thread it is
 * shown beside, or one picked from the environment when it is shown on its own.
 */
export function IssueThreadLinks({
  environmentId,
  reference,
  issue,
  threadRef,
}: {
  environmentId: EnvironmentId;
  reference: IssueRef & { readonly host: string };
  issue: Pick<IssueDetail, "url" | "displayKey" | "title"> & {
    readonly state?: IssueDetail["state"];
    readonly labels?: IssueDetail["labels"];
    readonly body?: IssueDetail["body"];
  };
  threadRef: ScopedThreadRef | null;
}) {
  const m = useMessages();
  const gt = useGT();
  const navigate = useNavigate();
  const key = {
    tracker: reference.tracker,
    host: reference.host,
    scope: reference.scope,
    key: reference.key,
  };
  const sameEnvThreadRef = threadRef?.environmentId === environmentId ? threadRef : null;
  const linkState = useQuietThreadShellSelector(sameEnvThreadRef, (shell) => {
    if (shell === null) return "missing" as const;
    return (shell.issues ?? []).some((existing) => threadIssueKeysEqual(existing, key))
      ? ("linked" as const)
      : ("unlinked" as const);
  });
  const threadExists = linkState !== "missing";
  const linkedHere = linkState === "linked";
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const listsThreads = useAtomValue(
    environmentPresentations.serverConfigsAtom,
    (configs) => configs.get(environmentId)?.environment.capabilities.issueLinkedThreads === true,
  );
  const link = useAtomCommand(threadEnvironment.linkIssue, { reportFailure: false });
  const unlink = useAtomCommand(threadEnvironment.unlinkIssue, { reportFailure: false });
  const launchBotThread = useAtomCommand(botsEnvironment.threadsLaunch, { reportFailure: false });
  const canLaunchBot = useAtomValue(botsEnvironment.threadsLaunch.permissionAtom(environmentId));
  const activeBots = useBotSummaries(environmentId).filter((bot) => bot.archivedAt === null);
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const hidingAnywhere = useAnyEnvironmentHiding();
  const loadedThreadRefs = useEnvironmentThreadRefs(environmentId);
  const relationsAtom = issueEnvironment.linkedThreads({ environmentId, input: key });
  const relations = useEnvironmentQuery(listsThreads ? relationsAtom : null);
  // Retain the last count while refresh temporarily clears query data.
  const [lastRelations, setLastRelations] = useState(relations.data);
  if (relations.data !== null && relations.data !== lastRelations) {
    setLastRelations(relations.data);
  }
  const [pending, setPending] = useState(false);
  const [sendingToBot, setSendingToBot] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const sendToBot = async (bot: BotSummary) => {
    if (sendingToBot) return;
    setSendingToBot(true);
    const projectAllowed =
      reference.projectId !== undefined &&
      (bot.assignedProjectIds.length === 0 || bot.assignedProjectIds.includes(reference.projectId));
    const result = await launchBotThread({
      environmentId,
      input: {
        botId: bot.id,
        ...(projectAllowed ? { projectId: reference.projectId } : {}),
        title: `${issue.displayKey}: ${issue.title}`.slice(0, 120),
        prompt: formatIssueForBotPrompt({
          displayKey: issue.displayKey,
          title: issue.title,
          url: issue.url,
          state: issue.state?.name ?? null,
          labels: issue.labels,
          body: issue.body,
        }),
        ...(bot.mainThreadId !== null ? { parentThreadId: bot.mainThreadId } : {}),
      },
    });
    setSendingToBot(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: m(msg("Could not send issue to bot")),
        description: readableFailure(
          squashAtomCommandFailure(result),
          m(msg("The server refused it.")),
        ),
      });
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({ environmentId, threadId: result.value.threadId }),
    });
  };

  const changeLink = async (threadId: ThreadId, remove: boolean) => {
    if (pending) return;
    setPending(true);
    const result = await (remove
      ? unlink({ environmentId, input: { threadId, ...key } })
      : link({
          environmentId,
          input: {
            threadId,
            ...key,
            projectId: reference.projectId,
            url: issue.url,
            displayKey: issue.displayKey,
            title: issue.title,
            source: "manual",
          },
        }));
    setPending(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: remove ? m(msg("Could not unlink the issue")) : m(msg("Could not link the issue")),
        description: readableFailure(
          squashAtomCommandFailure(result),
          m(msg("The server refused it.")),
        ),
      });
      return;
    }
    if (listsThreads) appAtomRegistry.refresh(relationsAtom);
    setPickerOpen(false);
  };

  const linkedThreads = visibleLinkedThreads(
    (relations.data ?? lastRelations)?.threads ?? [],
    environmentId,
    loadedThreadRefs,
    hiddenKeys,
    hidingAnywhere,
  );
  const linkedThreadsLabel =
    linkedThreads.length > 0
      ? gt`${plural(
          { count: linkedThreads.length },
          {
            one: part`Linked from ${{ count: linkedThreads.length }} thread`,
            other: part`Linked from ${{ count: linkedThreads.length }} threads`,
          },
        )}`
      : gt`Linked threads`;
  // A failed read shows "?" and falls back to searching threads for the issue's link.
  const relationsKnown = (relations.data ?? lastRelations) !== null;
  return (
    <>
      {linkedThreads.length > 0 || (!relationsKnown && relations.error !== null) ? (
        <SharedTooltipTrigger
          render={
            <Button
              size="xs"
              variant="ghost"
              aria-label={linkedThreadsLabel}
              onClick={() =>
                openCommandPalette({
                  query: issue.url,
                  ...(relationsKnown
                    ? { linkedThreads: { environmentId, threads: linkedThreads } }
                    : {}),
                })
              }
            >
              <MessageSquareIcon aria-hidden className="size-3.5" />
              <span aria-hidden>{linkedThreads.length || "?"}</span>
            </Button>
          }
          label={gt`${{ label: linkedThreadsLabel }}. Search in the command palette.`}
        />
      ) : null}
      {canLaunchBot && activeBots.length > 0 ? (
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="xs"
                variant="ghost"
                disabled={sendingToBot}
                aria-label={gt`Send to bot`}
              />
            }
          >
            <BotIcon aria-hidden className="size-3.5" />
            <span className="hidden sm:inline">
              <T>Send to bot</T>
            </span>
          </MenuTrigger>
          <MenuPopup align="end">
            {activeBots.map((bot) => (
              <MenuItem key={bot.id} onClick={() => void sendToBot(bot)}>
                <span className="min-w-0 truncate">{bot.name}</span>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
      {canOperate ? (
        <SharedTooltipTrigger
          render={
            <Button
              ref={triggerRef}
              size="icon-xs"
              variant="ghost"
              aria-label={linkedHere ? gt`Unlink from thread` : gt`Link to thread`}
              aria-pressed={!threadExists ? undefined : linkedHere}
              disabled={pending}
              onClick={() => {
                if (!threadExists || sameEnvThreadRef === null) setPickerOpen(true);
                else void changeLink(sameEnvThreadRef.threadId, linkedHere);
              }}
            />
          }
          label={
            linkedHere ? (
              <T>Unlink from this thread</T>
            ) : !threadExists ? (
              gt`Link to thread`
            ) : (
              <T>Link to this thread</T>
            )
          }
        >
          {linkedHere ? (
            <Link2OffIcon aria-hidden className="size-3.5" />
          ) : (
            <Link2Icon aria-hidden className="size-3.5" />
          )}
        </SharedTooltipTrigger>
      ) : null}
      {pickerOpen ? (
        <Dialog open onOpenChange={setPickerOpen}>
          <DialogPopup className="max-w-md" finalFocus={triggerRef} showCloseButton={false}>
            <DialogTitle className="sr-only">
              <T>Link issue to a thread</T>
            </DialogTitle>
            <ThreadLinkPicker
              environmentId={environmentId}
              pending={pending}
              isLinked={(candidate) =>
                (candidate.issues ?? []).some((existing) => threadIssueKeysEqual(existing, key))
              }
              onSelect={(threadId) => void changeLink(threadId, false)}
            />
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}
