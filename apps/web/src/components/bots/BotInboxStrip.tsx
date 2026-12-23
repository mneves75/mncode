import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { BotId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotInboxItem } from "@t3tools/contracts/bots";
import type {
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
} from "@t3tools/contracts/providerPolicy";
import { T, useGT } from "gt-react";
import { CheckIcon, ExternalLinkIcon, SendIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { isImeComposingEnter } from "../../lib/modernWeb";
import { botsEnvironment } from "../../state/bots";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { toastManager } from "../ui/toast";
import { parseBotInboxQuestions, type BotInboxQuestion } from "./botUiHelpers";

type QuestionDraftMap = Readonly<Record<string, string | ReadonlyArray<string>>>;

function buildSubmittedAnswers(
  questions: ReadonlyArray<BotInboxQuestion>,
  draft: QuestionDraftMap | undefined,
  legacyText: string,
): ProviderUserInputAnswers | null {
  if (questions.length === 0) {
    const trimmed = legacyText.trim();
    return trimmed.length > 0 ? { answer: trimmed } : null;
  }
  const answers: Record<string, string | ReadonlyArray<string>> = {};
  for (const question of questions) {
    const raw = draft?.[question.id];
    if (question.multiSelect) {
      const selected = Array.isArray(raw) ? raw.filter((v) => v.trim().length > 0) : [];
      if (question.required && selected.length === 0) return null;
      answers[question.id] = selected;
    } else {
      const text = typeof raw === "string" ? raw.trim() : "";
      if (question.required && text.length === 0) return null;
      if (text.length > 0) {
        answers[question.id] = text;
      }
    }
  }
  return Object.keys(answers).length > 0 ? answers : null;
}

export function BotInboxStrip({
  environmentId,
  botId,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const inboxQuery = useEnvironmentQuery(
    botsEnvironment.inboxList({
      environmentId,
      input: { botId, status: "pending", limit: 20 },
    }),
  );
  const respond = useAtomCommand(botsEnvironment.inboxRespond, { reportFailure: false });
  const dismiss = useAtomCommand(botsEnvironment.inboxDismiss, { reportFailure: false });
  const canRespond = useAtomValue(botsEnvironment.inboxRespond.permissionAtom(environmentId));
  const canDismiss = useAtomValue(botsEnvironment.inboxDismiss.permissionAtom(environmentId));
  const [busyId, setBusyId] = useState<string | null>(null);
  const [answersByItemId, setAnswersByItemId] = useState<Readonly<Record<string, string>>>({});
  const [questionDraftsByItemId, setQuestionDraftsByItemId] = useState<
    Readonly<Record<string, QuestionDraftMap>>
  >({});

  const items = inboxQuery.data?.items ?? [];
  if (items.length === 0) {
    return null;
  }

  const updateQuestionAnswer = (
    itemId: string,
    questionId: string,
    value: string | ReadonlyArray<string>,
  ) => {
    setQuestionDraftsByItemId((current) => ({
      ...current,
      [itemId]: {
        ...current[itemId],
        [questionId]: value,
      },
    }));
  };

  const toggleMultiOption = (itemId: string, questionId: string, label: string) => {
    const current = questionDraftsByItemId[itemId]?.[questionId];
    const list = Array.isArray(current) ? current : [];
    const next = list.includes(label) ? list.filter((entry) => entry !== label) : [...list, label];
    updateQuestionAnswer(itemId, questionId, next);
  };

  const handleDecision = async (item: BotInboxItem, decision: ProviderApprovalDecision) => {
    setBusyId(item.id);
    const result = await respond({
      environmentId,
      input: { botId, itemId: item.id, decision },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Failed to respond to inbox item`,
        description: failure instanceof Error ? failure.message : gt`Request failed.`,
      });
    }
  };

  const handleAnswer = async (item: BotInboxItem, questions: ReadonlyArray<BotInboxQuestion>) => {
    const submitted = buildSubmittedAnswers(
      questions,
      questionDraftsByItemId[item.id],
      answersByItemId[item.id] ?? "",
    );
    if (submitted === null) return;
    setBusyId(item.id);
    const result = await respond({
      environmentId,
      input: {
        botId,
        itemId: item.id,
        answers: submitted,
      },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Failed to submit answer`,
        description: failure instanceof Error ? failure.message : gt`Request failed.`,
      });
      return;
    }
    setAnswersByItemId((current) => {
      const next = { ...current };
      delete next[item.id];
      return next;
    });
    setQuestionDraftsByItemId((current) => {
      const next = { ...current };
      delete next[item.id];
      return next;
    });
  };

  const handleDismiss = async (item: BotInboxItem) => {
    setBusyId(item.id);
    const result = await dismiss({
      environmentId,
      input: { botId, itemId: item.id },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Failed to dismiss inbox item`,
        description: failure instanceof Error ? failure.message : gt`Request failed.`,
      });
    }
  };

  const handleAnswerKeyDown = (
    event: KeyboardEvent<HTMLInputElement>,
    item: BotInboxItem,
    questions: ReadonlyArray<BotInboxQuestion>,
  ) => {
    if (isImeComposingEnter(event)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void handleAnswer(item, questions);
    }
  };

  return (
    <section
      aria-label={gt`Bot inbox`}
      aria-live="polite"
      className="shrink-0 border-b bg-muted/35 px-4 py-2.5"
    >
      <div className="mb-1.5 flex items-center gap-2 text-xs font-medium text-foreground">
        <ShieldAlertIcon className="size-3.5 text-warning-foreground" aria-hidden="true" />
        <T>Needs you</T>
        <Badge size="sm" variant="warning">
          <span className="tabular-nums">{items.length}</span>
        </Badge>
      </div>
      <ul className="space-y-2">
        {items.map((item) => {
          const isBusy = busyId === item.id;
          const answerValue = answersByItemId[item.id] ?? "";
          const questions =
            item.kind === "user_question" ? parseBotInboxQuestions(item.payloadJson) : [];
          const canSubmitAnswers =
            buildSubmittedAnswers(questions, questionDraftsByItemId[item.id], answerValue) !== null;

          return (
            <li
              key={item.id}
              className="flex flex-col gap-2 rounded-lg border bg-background px-3 py-2 text-xs"
            >
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <Badge
                      size="sm"
                      variant={
                        item.kind === "run_failed"
                          ? "error"
                          : item.kind === "permission_approval" || item.kind === "user_question"
                            ? "warning"
                            : "secondary"
                      }
                    >
                      {item.kind === "permission_approval" ? (
                        <T>Approval</T>
                      ) : item.kind === "user_question" ? (
                        <T>Question</T>
                      ) : item.kind === "run_failed" ? (
                        <T>Failed</T>
                      ) : (
                        <T>Completed</T>
                      )}
                    </Badge>
                    <span className="truncate font-medium text-foreground">{item.title}</span>
                  </div>
                  {item.summary && questions.length === 0 ? (
                    <p className="line-clamp-2 text-muted-foreground">{item.summary}</p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {item.kind === "permission_approval" ? (
                    <>
                      <Button
                        type="button"
                        size="xs"
                        disabled={isBusy || !canRespond}
                        onClick={() => void handleDecision(item, "accept")}
                      >
                        <CheckIcon />
                        <T>Approve</T>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={isBusy || !canRespond}
                        onClick={() => void handleDecision(item, "decline")}
                      >
                        <XIcon />
                        <T>Decline</T>
                      </Button>
                    </>
                  ) : null}

                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={gt`Open thread`}
                    onClick={() => onOpenThread(item.threadId)}
                  >
                    <ExternalLinkIcon />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    disabled={isBusy || !canDismiss}
                    aria-label={gt`Dismiss`}
                    onClick={() => void handleDismiss(item)}
                  >
                    <XIcon />
                  </Button>
                </div>
              </div>

              {item.kind === "user_question" ? (
                <form
                  className="space-y-2 border-t border-border/60 pt-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleAnswer(item, questions);
                  }}
                >
                  {questions.length > 0 ? (
                    questions.map((question) => {
                      const draftVal = questionDraftsByItemId[item.id]?.[question.id];
                      const selectedList = Array.isArray(draftVal) ? draftVal : [];
                      const textVal = typeof draftVal === "string" ? draftVal : "";
                      const inputId = `bot-inbox-${item.id}-${question.id}`;
                      return (
                        <fieldset key={question.id} className="space-y-1.5">
                          <legend className="font-medium text-foreground">
                            {question.header ? `${question.header}: ` : ""}
                            {question.question}
                          </legend>
                          {question.options.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {question.options.map((opt, optIndex) => {
                                const optionValue = opt.id?.startsWith("\u001fopt:")
                                  ? opt.id
                                  : opt.label;
                                const isSelected = question.multiSelect
                                  ? selectedList.includes(optionValue)
                                  : textVal === optionValue;
                                return (
                                  <Button
                                    key={opt.id ?? `${opt.label}-${optIndex}`}
                                    type="button"
                                    size="xs"
                                    variant={isSelected ? "default" : "outline"}
                                    aria-pressed={isSelected}
                                    disabled={isBusy || !canRespond}
                                    onClick={() =>
                                      question.multiSelect
                                        ? toggleMultiOption(item.id, question.id, optionValue)
                                        : updateQuestionAnswer(item.id, question.id, optionValue)
                                    }
                                  >
                                    {opt.label}
                                  </Button>
                                );
                              })}
                            </div>
                          ) : null}
                          {!question.multiSelect ? (
                            <div className="space-y-1">
                              <Label htmlFor={inputId} className="sr-only">
                                {question.question}
                              </Label>
                              <Input
                                id={inputId}
                                size="sm"
                                value={
                                  question.options.find((opt) => opt.id === textVal)?.label ??
                                  textVal
                                }
                                disabled={isBusy || !canRespond}
                                placeholder={
                                  question.options.length > 0
                                    ? gt`Or type a custom answer...`
                                    : gt`Type an answer...`
                                }
                                onChange={(event) =>
                                  updateQuestionAnswer(
                                    item.id,
                                    question.id,
                                    event.target.value.replaceAll("\u001f", ""),
                                  )
                                }
                                onKeyDown={(event) => handleAnswerKeyDown(event, item, questions)}
                              />
                            </div>
                          ) : null}
                        </fieldset>
                      );
                    })
                  ) : (
                    <div className="w-full max-w-sm">
                      <Input
                        size="sm"
                        value={answerValue}
                        disabled={isBusy || !canRespond}
                        placeholder={gt`Type an answer...`}
                        aria-label={item.title}
                        onChange={(event) =>
                          setAnswersByItemId((current) => ({
                            ...current,
                            [item.id]: event.target.value,
                          }))
                        }
                        onKeyDown={(event) => handleAnswerKeyDown(event, item, questions)}
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="submit"
                      size="xs"
                      disabled={isBusy || !canRespond || !canSubmitAnswers}
                    >
                      <SendIcon />
                      <T>Send</T>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={isBusy || !canRespond}
                      onClick={() => void handleDecision(item, "decline")}
                    >
                      <XIcon />
                      <T>Decline</T>
                    </Button>
                  </div>
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
