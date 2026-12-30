import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProviderRef,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  ProviderAdapter,
  ProviderAdapterCapabilitiesError,
  ProviderAdapterCloseSessionError,
  ProviderAdapterEnsureThreadError,
  ProviderAdapterEventStreamError,
  ProviderAdapterForkThreadError,
  ProviderAdapterInterruptError,
  ProviderAdapterInterruptTimeoutError,
  ProviderAdapterOpenSessionError,
  ProviderAdapterProtocolError,
  ProviderAdapterReadThreadSnapshotError,
  ProviderAdapterResumeThreadError,
  ProviderAdapterRollbackThreadError,
  ProviderAdapterRuntimeRequestResponseError,
  ProviderAdapterSessionStoppedError,
  ProviderAdapterSteerDeclinedError,
  ProviderAdapterSteerRunError,
  ProviderAdapterSteerRunUnsupportedError,
  ProviderAdapterThreadInUseError,
  ProviderAdapterTurnStartError,
  ProviderResumeUnsupportedError,
  type ProviderAdapterError,
  type ProviderAdapterEvent,
  type ProviderAdapterEventSubscription,
  type ProviderAdapterSessionRuntime,
  type ProviderAdapterThreadSnapshot,
} from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { OPENKODO_DRIVER_KIND } from "../client.ts";
import type { OpenKodoHarness } from "../settings.ts";

const CLAUDE_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

const optionIdForHarness = (harness: OpenKodoHarness): string => {
  switch (harness) {
    case "pi":
      return "thinking";
    case "opencode":
      return "variant";
    case "claudeAgent":
      return "effort";
    case "codex":
      return "reasoningEffort";
  }
};

function toInnerModelSlug(model: string, modelSlugPrefix: string): string {
  if (modelSlugPrefix === "" || model.startsWith(modelSlugPrefix)) return model;
  return `${modelSlugPrefix}${model}`;
}

function fromInnerModelSlug(model: string, modelSlugPrefix: string): string {
  if (modelSlugPrefix !== "" && model.startsWith(modelSlugPrefix)) {
    return model.slice(modelSlugPrefix.length);
  }
  return model;
}

export function toInnerModelSelection(
  selection: ModelSelection,
  harness: OpenKodoHarness,
  modelSlugPrefix: string,
): ModelSelection {
  const targetOptionId = optionIdForHarness(harness);
  const options = selection.options?.flatMap((option) => {
    if (option.id !== "reasoningEffort") return [option];
    const value = typeof option.value === "string" ? option.value : undefined;
    if (value === undefined) return [];
    if (harness === "pi") {
      return [{ id: targetOptionId, value: value === "none" ? "off" : value }];
    }
    if (harness === "claudeAgent") {
      return CLAUDE_EFFORTS.has(value) ? [{ id: targetOptionId, value }] : [];
    }
    return [{ id: targetOptionId, value }];
  });
  return {
    ...selection,
    model: toInnerModelSlug(selection.model, modelSlugPrefix),
    ...(options === undefined ? {} : { options }),
  };
}

function fromInnerOptionChange(
  change: { readonly id: string; readonly from: string; readonly to: string },
  harness: OpenKodoHarness,
): { readonly id: string; readonly from: string; readonly to: string } {
  const sourceOptionId = optionIdForHarness(harness);
  if (change.id !== sourceOptionId) return change;
  const remap = (value: string) => (harness === "pi" && value === "off" ? "none" : value);
  return {
    id: "reasoningEffort",
    from: remap(change.from),
    to: remap(change.to),
  };
}

function rewriteDriver<T extends { readonly driver: ProviderDriverKind }>(
  record: T,
  fromDriver: ProviderDriverKind,
  toDriver: ProviderDriverKind,
): T {
  return record.driver === fromDriver ? { ...record, driver: toDriver } : record;
}

function rewriteProviderRef(
  ref: OrchestrationV2ProviderRef | null,
  fromDriver: ProviderDriverKind,
  toDriver: ProviderDriverKind,
): OrchestrationV2ProviderRef | null {
  return ref === null ? null : rewriteDriver(ref, fromDriver, toDriver);
}

function rewriteProviderThread(
  thread: OrchestrationV2ProviderThread,
  fromDriver: ProviderDriverKind,
  toDriver: ProviderDriverKind,
): OrchestrationV2ProviderThread {
  return {
    ...rewriteDriver(thread, fromDriver, toDriver),
    nativeThreadRef: rewriteProviderRef(thread.nativeThreadRef, fromDriver, toDriver),
    nativeConversationHeadRef: rewriteProviderRef(
      thread.nativeConversationHeadRef,
      fromDriver,
      toDriver,
    ),
  };
}

function rewriteSubagent(
  subagent: OrchestrationV2Subagent,
  fromDriver: ProviderDriverKind,
  toDriver: ProviderDriverKind,
  modelSlugPrefix: string,
): OrchestrationV2Subagent {
  return {
    ...rewriteDriver(subagent, fromDriver, toDriver),
    nativeTaskRef: rewriteProviderRef(subagent.nativeTaskRef, fromDriver, toDriver),
    model: subagent.model === null ? null : fromInnerModelSlug(subagent.model, modelSlugPrefix),
    ...(subagent.modelSelection === undefined
      ? {}
      : {
          modelSelection: {
            ...subagent.modelSelection,
            model: fromInnerModelSlug(subagent.modelSelection.model, modelSlugPrefix),
          },
        }),
  };
}

function rewriteTurnItem(
  turnItem: OrchestrationV2TurnItem,
  fromDriver: ProviderDriverKind,
  toDriver: ProviderDriverKind,
): OrchestrationV2TurnItem {
  if (turnItem.type === "compaction" || turnItem.type === "subagent") {
    return turnItem.driver === fromDriver ? { ...turnItem, driver: toDriver } : turnItem;
  }
  return turnItem;
}

function rewriteProviderError(
  error: ProviderAdapterError,
  innerDriver: ProviderDriverKind,
  outerDriver: ProviderDriverKind,
): ProviderAdapterError {
  if (error.driver !== innerDriver) return error;
  switch (error._tag) {
    case "ProviderAdapterCapabilitiesError":
      return new ProviderAdapterCapabilitiesError({ ...error, driver: outerDriver });
    case "ProviderAdapterOpenSessionError":
      return new ProviderAdapterOpenSessionError({ ...error, driver: outerDriver });
    case "ProviderAdapterCloseSessionError":
      return new ProviderAdapterCloseSessionError({ ...error, driver: outerDriver });
    case "ProviderAdapterResumeThreadError":
      return new ProviderAdapterResumeThreadError({ ...error, driver: outerDriver });
    case "ProviderAdapterThreadInUseError":
      return new ProviderAdapterThreadInUseError({ ...error, driver: outerDriver });
    case "ProviderResumeUnsupportedError":
      return new ProviderResumeUnsupportedError({ ...error, driver: outerDriver });
    case "ProviderAdapterEnsureThreadError":
      return new ProviderAdapterEnsureThreadError({ ...error, driver: outerDriver });
    case "ProviderAdapterReadThreadSnapshotError":
      return new ProviderAdapterReadThreadSnapshotError({ ...error, driver: outerDriver });
    case "ProviderAdapterRollbackThreadError":
      return new ProviderAdapterRollbackThreadError({ ...error, driver: outerDriver });
    case "ProviderAdapterForkThreadError":
      return new ProviderAdapterForkThreadError({ ...error, driver: outerDriver });
    case "ProviderAdapterTurnStartError":
      return new ProviderAdapterTurnStartError({ ...error, driver: outerDriver });
    case "ProviderAdapterSteerRunUnsupportedError":
      return new ProviderAdapterSteerRunUnsupportedError({ ...error, driver: outerDriver });
    case "ProviderAdapterSteerDeclinedError":
      return new ProviderAdapterSteerDeclinedError({ ...error, driver: outerDriver });
    case "ProviderAdapterSteerRunError":
      return new ProviderAdapterSteerRunError({ ...error, driver: outerDriver });
    case "ProviderAdapterInterruptError":
      return new ProviderAdapterInterruptError({ ...error, driver: outerDriver });
    case "ProviderAdapterInterruptTimeoutError":
      return new ProviderAdapterInterruptTimeoutError({ ...error, driver: outerDriver });
    case "ProviderAdapterRuntimeRequestResponseError":
      return new ProviderAdapterRuntimeRequestResponseError({ ...error, driver: outerDriver });
    case "ProviderAdapterEventStreamError":
      return new ProviderAdapterEventStreamError({ ...error, driver: outerDriver });
    case "ProviderAdapterProtocolError":
      return new ProviderAdapterProtocolError({ ...error, driver: outerDriver });
    case "ProviderAdapterSessionStoppedError":
      return new ProviderAdapterSessionStoppedError({ ...error, driver: outerDriver });
  }
}

export function rewriteEventOut(
  event: ProviderAdapterEvent,
  innerDriver: ProviderDriverKind,
  harness: OpenKodoHarness,
  modelSlugPrefix: string,
): ProviderAdapterEvent {
  const outer = OPENKODO_DRIVER_KIND;
  const driver = event.driver === innerDriver ? outer : event.driver;
  switch (event.type) {
    case "provider_session.updated": {
      const nextSession = rewriteDriver(event.providerSession, innerDriver, outer);
      return {
        ...event,
        driver,
        providerSession: {
          ...nextSession,
          model:
            nextSession.model === null
              ? null
              : fromInnerModelSlug(nextSession.model, modelSlugPrefix),
        },
      };
    }
    case "provider_thread.updated":
      return {
        ...event,
        driver,
        providerThread: rewriteProviderThread(event.providerThread, innerDriver, outer),
      };
    case "thread_model_selection.updated":
      return {
        ...event,
        driver,
        ...(event.modelChange === undefined
          ? {}
          : {
              modelChange: {
                from: fromInnerModelSlug(event.modelChange.from, modelSlugPrefix),
                to: fromInnerModelSlug(event.modelChange.to, modelSlugPrefix),
              },
            }),
        changes: event.changes.map((change) => fromInnerOptionChange(change, harness)),
      };
    case "subagent.updated":
      return {
        ...event,
        driver,
        subagent: rewriteSubagent(event.subagent, innerDriver, outer, modelSlugPrefix),
      };
    case "turn_item.updated":
      return {
        ...event,
        driver,
        turnItem: rewriteTurnItem(event.turnItem, innerDriver, outer),
      };
    case "provider_turn.updated":
    case "node.updated":
    case "runtime_request.updated":
    case "plan.updated":
    case "app_thread.created":
    case "message.updated":
    case "steer.updated":
    case "background_work.updated":
    case "background_work.lost":
    case "command_output.delta":
    case "prompt_suggestion.updated":
    case "turn.terminal":
      return { ...event, driver };
  }
}

function rewriteSnapshotOut(
  snapshot: ProviderAdapterThreadSnapshot,
  innerDriver: ProviderDriverKind,
): ProviderAdapterThreadSnapshot {
  return {
    ...snapshot,
    providerThread: rewriteProviderThread(
      snapshot.providerThread,
      innerDriver,
      OPENKODO_DRIVER_KIND,
    ),
  };
}

export interface WrapOpenKodoAdapterInput {
  readonly inner: ProviderAdapter["Service"];
  readonly innerDriver: ProviderDriverKind;
  readonly harness: OpenKodoHarness;
  readonly modelSlugPrefix: string;
  readonly getContextWindow?: (model: string) => number | undefined;
  readonly ensureConfigured?: Effect.Effect<void, string>;
}

export function wrapOpenKodoAdapter(input: WrapOpenKodoAdapterInput): ProviderAdapter["Service"] {
  const { inner, innerDriver, harness, modelSlugPrefix, getContextWindow, ensureConfigured } =
    input;
  const outer = OPENKODO_DRIVER_KIND;
  const mapSelection = (selection: ModelSelection) =>
    toInnerModelSelection(selection, harness, modelSlugPrefix);
  const mapThreadIn = (thread: OrchestrationV2ProviderThread) =>
    rewriteProviderThread(thread, outer, innerDriver);
  const mapThreadOut = (thread: OrchestrationV2ProviderThread) =>
    rewriteProviderThread(thread, innerDriver, outer);
  const mapSessionIn = (session: OrchestrationV2ProviderSession) => ({
    ...rewriteDriver(session, outer, innerDriver),
    model: session.model === null ? null : toInnerModelSlug(session.model, modelSlugPrefix),
  });
  const mapError = (error: ProviderAdapterError) => rewriteProviderError(error, innerDriver, outer);
  const mapEffect = <A, R>(
    effect: Effect.Effect<A, ProviderAdapterError, R>,
  ): Effect.Effect<A, ProviderAdapterError, R> => Effect.mapError(effect, mapError);
  const mapEventStream = (
    events: Stream.Stream<ProviderAdapterEvent, ProviderAdapterError>,
  ): Stream.Stream<ProviderAdapterEvent, ProviderAdapterError> =>
    events.pipe(
      Stream.map((event) => rewriteEventOut(event, innerDriver, harness, modelSlugPrefix)),
      Stream.mapError(mapError),
    );

  const wrapRuntime = (runtime: ProviderAdapterSessionRuntime): ProviderAdapterSessionRuntime => {
    const baseSession = rewriteDriver(runtime.providerSession, innerDriver, outer);
    const wrapped: ProviderAdapterSessionRuntime = {
      ...runtime,
      driver: outer,
      providerSession: {
        ...baseSession,
        model:
          baseSession.model === null
            ? null
            : fromInnerModelSlug(baseSession.model, modelSlugPrefix),
      },
      events: mapEventStream(runtime.events),
      ...(runtime.subscribeEvents
        ? {
            subscribeEvents: (accept) =>
              runtime.subscribeEvents!(
                accept === undefined
                  ? undefined
                  : (event) =>
                      accept(rewriteEventOut(event, innerDriver, harness, modelSlugPrefix)),
              ).pipe(
                Effect.map((subscription): ProviderAdapterEventSubscription => ({
                  events: mapEventStream(subscription.events),
                  close: subscription.close,
                })),
              ),
          }
        : {}),
      ...(runtime.hasPendingBackgroundWorkForThread
        ? {
            hasPendingBackgroundWorkForThread: (thread, options) =>
              runtime.hasPendingBackgroundWorkForThread!(mapThreadIn(thread), options),
          }
        : {}),
      ...(runtime.backgroundTaskProbeAfterStop
        ? {
            backgroundTaskProbeAfterStop: (thread) =>
              runtime.backgroundTaskProbeAfterStop!(mapThreadIn(thread)),
          }
        : {}),
      ...(runtime.owesBackgroundWake
        ? {
            owesBackgroundWake: (thread) => runtime.owesBackgroundWake!(mapThreadIn(thread)),
          }
        : {}),
      getModelContextWindow: (selection, cwd) => {
        const direct = getContextWindow?.(fromInnerModelSlug(selection.model, modelSlugPrefix));
        if (direct !== undefined) return direct;
        return runtime.getModelContextWindow?.(mapSelection(selection), cwd);
      },
      ...(runtime.canReuseContextUsage
        ? {
            canReuseContextUsage: (previous, next) =>
              runtime.canReuseContextUsage!(mapSelection(previous), mapSelection(next)),
          }
        : {}),
      ...(runtime.nativeTurnKept
        ? {
            nativeTurnKept: (turnInput) =>
              mapEffect(
                runtime.nativeTurnKept!({
                  ...turnInput,
                  providerThread: mapThreadIn(turnInput.providerThread),
                }),
              ),
          }
        : {}),
      ...(runtime.normalizeThreadLoadModelSelection
        ? {
            normalizeThreadLoadModelSelection: (selection) => {
              const normalized = runtime.normalizeThreadLoadModelSelection!(
                mapSelection(selection),
              );
              return {
                ...normalized,
                model: fromInnerModelSlug(normalized.model, modelSlugPrefix),
              };
            },
          }
        : {}),
      ensureThread: (ensureInput) =>
        mapEffect(
          runtime
            .ensureThread({
              ...ensureInput,
              modelSelection: mapSelection(ensureInput.modelSelection),
              ...(ensureInput.existingProviderThread === undefined
                ? {}
                : { existingProviderThread: mapThreadIn(ensureInput.existingProviderThread) }),
            })
            .pipe(Effect.map(mapThreadOut)),
        ),
      resumeThread: (resumeInput) =>
        mapEffect(
          runtime
            .resumeThread({
              ...resumeInput,
              providerThread: mapThreadIn(resumeInput.providerThread),
              ...(resumeInput.modelSelection === undefined
                ? {}
                : { modelSelection: mapSelection(resumeInput.modelSelection) }),
            })
            .pipe(Effect.map(mapThreadOut)),
        ),
      ...(runtime.subagentOutcome
        ? {
            subagentOutcome: (subagentInput) =>
              mapEffect(
                runtime.subagentOutcome!({
                  ...subagentInput,
                  providerThread: mapThreadIn(subagentInput.providerThread),
                }),
              ),
          }
        : {}),
      ...(runtime.endRestartLoad
        ? {
            endRestartLoad: (restartInput) =>
              runtime.endRestartLoad!({
                ...restartInput,
                providerThread: mapThreadIn(restartInput.providerThread),
              }),
          }
        : {}),
      ...(runtime.retryRestartLoad
        ? {
            retryRestartLoad: (restartInput) =>
              runtime.retryRestartLoad!({
                ...restartInput,
                providerThread: mapThreadIn(restartInput.providerThread),
              }),
          }
        : {}),
      ...(runtime.injectHistory
        ? {
            injectHistory: (historyInput) =>
              mapEffect(
                runtime.injectHistory!({
                  ...historyInput,
                  providerThread: mapThreadIn(historyInput.providerThread),
                }),
              ),
          }
        : {}),
      startTurn: (turnInput) =>
        mapEffect(
          runtime.startTurn({
            ...turnInput,
            providerThread: mapThreadIn(turnInput.providerThread),
            modelSelection: mapSelection(turnInput.modelSelection),
            ...(turnInput.temporaryModel === undefined
              ? {}
              : { temporaryModel: toInnerModelSlug(turnInput.temporaryModel, modelSlugPrefix) }),
          }),
        ),
      ...(runtime.resumeTurn
        ? {
            resumeTurn: (turnInput) =>
              mapEffect(
                runtime.resumeTurn!({
                  ...turnInput,
                  providerThread: mapThreadIn(turnInput.providerThread),
                  modelSelection: mapSelection(turnInput.modelSelection),
                }),
              ),
          }
        : {}),
      ...(runtime.compactThread
        ? {
            compactThread: (turnInput) =>
              mapEffect(
                runtime.compactThread!({
                  ...turnInput,
                  providerThread: mapThreadIn(turnInput.providerThread),
                  modelSelection: mapSelection(turnInput.modelSelection),
                }),
              ),
          }
        : {}),
      ...(runtime.prepareCompaction
        ? {
            prepareCompaction: (compactInput) =>
              mapEffect(
                runtime.prepareCompaction!({
                  providerThread: mapThreadIn(compactInput.providerThread),
                  modelSelection: mapSelection(compactInput.modelSelection),
                }),
              ),
          }
        : {}),
      ...(runtime.preparedCompactionBlocked
        ? {
            preparedCompactionBlocked: (thread) =>
              runtime.preparedCompactionBlocked!(mapThreadIn(thread)),
          }
        : {}),
      ...(runtime.applyPreparedCompaction
        ? {
            applyPreparedCompaction: (applyInput) =>
              mapEffect(
                runtime.applyPreparedCompaction!({
                  ...applyInput,
                  providerThread: mapThreadIn(applyInput.providerThread),
                  modelSelection: mapSelection(applyInput.modelSelection),
                }).pipe(Effect.map((thread) => (thread === null ? null : mapThreadOut(thread)))),
              ),
          }
        : {}),
      steerTurn: (steerInput) =>
        mapEffect(
          runtime.steerTurn({
            ...steerInput,
            providerThread: mapThreadIn(steerInput.providerThread),
            ...(steerInput.modelSelection === undefined
              ? {}
              : { modelSelection: mapSelection(steerInput.modelSelection) }),
          }),
        ),
      ...(runtime.applyModelSelection
        ? {
            applyModelSelection: (applyInput) =>
              mapEffect(
                runtime.applyModelSelection!({
                  providerThread: mapThreadIn(applyInput.providerThread),
                  modelSelection: mapSelection(applyInput.modelSelection),
                }),
              ),
          }
        : {}),
      ...(runtime.applyThreadTitle
        ? {
            applyThreadTitle: (titleInput) =>
              mapEffect(
                runtime.applyThreadTitle!({
                  ...titleInput,
                  providerThread: mapThreadIn(titleInput.providerThread),
                }),
              ),
          }
        : {}),
      ...(runtime.stopTask
        ? {
            stopTask: (taskInput) =>
              mapEffect(
                runtime.stopTask!({
                  ...taskInput,
                  providerThread: mapThreadIn(taskInput.providerThread),
                }),
              ),
          }
        : {}),
      ...(runtime.awaitBackgroundTasks
        ? {
            awaitBackgroundTasks: (waitInput) =>
              mapEffect(
                runtime.awaitBackgroundTasks!({
                  ...waitInput,
                  providerThread: mapThreadIn(waitInput.providerThread),
                }),
              ),
          }
        : {}),
      interruptTurn: (interruptInput) =>
        mapEffect(
          runtime.interruptTurn({
            ...interruptInput,
            providerThread: mapThreadIn(interruptInput.providerThread),
          }),
        ),
      ...(runtime.stopSubagent
        ? {
            stopSubagent: (stopInput) =>
              mapEffect(
                runtime.stopSubagent!({
                  ...stopInput,
                  providerThread: mapThreadIn(stopInput.providerThread),
                }),
              ),
          }
        : {}),
      ...(runtime.unloadThread
        ? {
            unloadThread: (unloadInput) =>
              mapEffect(
                runtime.unloadThread!({
                  ...unloadInput,
                  providerThread: mapThreadIn(unloadInput.providerThread),
                }),
              ),
          }
        : {}),
      ...(runtime.isThreadArchived
        ? { isThreadArchived: (thread) => runtime.isThreadArchived!(mapThreadIn(thread)) }
        : {}),
      respondToRuntimeRequest: (responseInput) =>
        mapEffect(runtime.respondToRuntimeRequest(responseInput)),
      readThreadSnapshot: (readInput) =>
        mapEffect(
          runtime
            .readThreadSnapshot({
              providerThread: mapThreadIn(readInput.providerThread),
            })
            .pipe(Effect.map((snapshot) => rewriteSnapshotOut(snapshot, innerDriver))),
        ),
      ...(runtime.uploadFeedback
        ? {
            uploadFeedback: (feedbackInput) =>
              mapEffect(
                runtime.uploadFeedback!({
                  ...feedbackInput,
                  providerThread: mapThreadIn(feedbackInput.providerThread),
                }),
              ),
          }
        : {}),
      ...(runtime.mcpApps
        ? {
            mcpApps: {
              listTools: (mcpInput) =>
                mapEffect(
                  runtime.mcpApps!.listTools({
                    ...mcpInput,
                    providerThread: mapThreadIn(mcpInput.providerThread),
                  }),
                ),
              callTool: (mcpInput) =>
                mapEffect(
                  runtime.mcpApps!.callTool({
                    ...mcpInput,
                    providerThread: mapThreadIn(mcpInput.providerThread),
                  }),
                ),
              readResource: (mcpInput) =>
                mapEffect(
                  runtime.mcpApps!.readResource({
                    ...mcpInput,
                    providerThread: mapThreadIn(mcpInput.providerThread),
                  }),
                ),
            },
          }
        : {}),
      ...(runtime.mcpSignIn
        ? {
            mcpSignIn: {
              start: (signInInput) =>
                Effect.mapError(
                  runtime.mcpSignIn!.start({
                    ...signInInput,
                    providerThread: mapThreadIn(signInInput.providerThread),
                  }),
                  (error) => (error._tag === "ProviderMcpSignInError" ? error : mapError(error)),
                ),
              complete: (signInInput) =>
                Effect.mapError(
                  runtime.mcpSignIn!.complete({
                    ...signInInput,
                    providerThread: mapThreadIn(signInInput.providerThread),
                  }),
                  (error) => (error._tag === "ProviderMcpSignInError" ? error : mapError(error)),
                ),
              ...(runtime.mcpSignIn.reconnect
                ? {
                    reconnect: (signInInput) =>
                      Effect.mapError(
                        runtime.mcpSignIn!.reconnect!({
                          ...signInInput,
                          providerThread: mapThreadIn(signInInput.providerThread),
                        }),
                        (error) =>
                          error._tag === "ProviderMcpSignInError" ? error : mapError(error),
                      ),
                  }
                : {}),
            },
          }
        : {}),
      rollbackThread: (rollbackInput) =>
        mapEffect(
          runtime
            .rollbackThread({
              ...rollbackInput,
              providerThread: mapThreadIn(rollbackInput.providerThread),
            })
            .pipe(Effect.map((snapshot) => rewriteSnapshotOut(snapshot, innerDriver))),
        ),
      forkThread: (forkInput) =>
        mapEffect(
          runtime
            .forkThread({
              ...forkInput,
              sourceProviderThread: mapThreadIn(forkInput.sourceProviderThread),
              ...(forkInput.modelSelection === undefined
                ? {}
                : { modelSelection: mapSelection(forkInput.modelSelection) }),
            })
            .pipe(Effect.map(mapThreadOut)),
        ),
    };
    return wrapped;
  };

  return {
    ...inner,
    instanceId: inner.instanceId,
    driver: outer,
    getCapabilities: () => mapEffect(inner.getCapabilities()),
    planSelectionTransition: (transitionInput) =>
      mapEffect(
        inner.planSelectionTransition({
          ...transitionInput,
          current: mapSelection(transitionInput.current),
          target: mapSelection(transitionInput.target),
        }),
      ),
    openSession: Effect.fn("OpenKodoAdapter.openSession")(function* (openInput) {
      if (ensureConfigured !== undefined) {
        yield* ensureConfigured.pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapterOpenSessionError({
                driver: outer,
                providerSessionId: openInput.providerSessionId,
                requiresSignIn: true,
                cause,
              }),
          ),
        );
      }
      const runtime = yield* mapEffect(
        inner.openSession({
          ...openInput,
          modelSelection: mapSelection(openInput.modelSelection),
          ...(openInput.resumeFromSession === undefined
            ? {}
            : { resumeFromSession: mapSessionIn(openInput.resumeFromSession) }),
        }),
      );
      return wrapRuntime(runtime);
    }),
  };
}
