import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { ProviderAdapter } from "@t3tools/provider-core/server/ProviderAdapter";

import { OPENKODO_DRIVER_KIND } from "../client.ts";
import { rewriteEventOut, toInnerModelSelection, wrapOpenKodoAdapter } from "./adapterProxy.ts";

const instanceId = ProviderInstanceId.make("openkodo");
const piDriver = ProviderDriverKind.make("pi");

describe("adapterProxy slug and option mapping", () => {
  it("remaps reasoningEffort options for all four harnesses and prefixes slashed model IDs", () => {
    const base = {
      instanceId,
      model: "subquadratic/subq-savant-1.5",
      options: [{ id: "reasoningEffort", value: "none" }],
    };
    expect(toInnerModelSelection(base, "pi", "t3-openkodo/")).toEqual({
      instanceId,
      model: "t3-openkodo/subquadratic/subq-savant-1.5",
      options: [{ id: "thinking", value: "off" }],
    });
    expect(toInnerModelSelection(base, "opencode", "t3-openkodo/")).toEqual({
      instanceId,
      model: "t3-openkodo/subquadratic/subq-savant-1.5",
      options: [{ id: "variant", value: "none" }],
    });
    expect(toInnerModelSelection(base, "claudeAgent", "")).toEqual({
      instanceId,
      model: "subquadratic/subq-savant-1.5",
      options: [],
    });
    expect(
      toInnerModelSelection(
        { ...base, options: [{ id: "reasoningEffort", value: "high" }] },
        "claudeAgent",
        "",
      ),
    ).toEqual({
      instanceId,
      model: "subquadratic/subq-savant-1.5",
      options: [{ id: "effort", value: "high" }],
    });
    expect(toInnerModelSelection(base, "codex", "")).toEqual({
      instanceId,
      model: "subquadratic/subq-savant-1.5",
      options: [{ id: "reasoningEffort", value: "none" }],
    });
  });

  it("rewrites drivers and model selection changes on outgoing events", () => {
    const rewritten = rewriteEventOut(
      {
        type: "thread_model_selection.updated",
        driver: piDriver,
        threadId: ThreadId.make("t1"),
        instanceId,
        modelChange: {
          from: "t3-openkodo/meta-llama/muse-glimmer-1.5",
          to: "t3-openkodo/glm-5.3",
        },
        changes: [{ id: "thinking", from: "off", to: "medium" }],
      },
      piDriver,
      "pi",
      "t3-openkodo/",
    );
    expect(rewritten).toEqual({
      type: "thread_model_selection.updated",
      driver: OPENKODO_DRIVER_KIND,
      threadId: ThreadId.make("t1"),
      instanceId,
      modelChange: {
        from: "meta-llama/muse-glimmer-1.5",
        to: "glm-5.3",
      },
      changes: [{ id: "reasoningEffort", from: "none", to: "medium" }],
    });
  });

  it("rewrites nested provider refs on provider_thread.updated and preserves null session model", () => {
    const now = DateTime.makeUnsafe("2026-12-29T18:00:00.000Z");
    const threadEvent = rewriteEventOut(
      {
        type: "provider_thread.updated",
        driver: piDriver,
        providerThread: {
          id: ProviderThreadId.make("pt1"),
          driver: piDriver,
          providerInstanceId: instanceId,
          providerSessionId: ProviderSessionId.make("s1"),
          appThreadId: ThreadId.make("t1"),
          ownerNodeId: null,
          nativeThreadRef: {
            driver: piDriver,
            nativeId: TrimmedNonEmptyString.make("native-thread"),
            strength: "strong",
          },
          nativeConversationHeadRef: {
            driver: piDriver,
            nativeId: TrimmedNonEmptyString.make("native-head"),
            strength: "weak",
          },
          status: "idle",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          contextUsage: null,
          createdAt: now,
          updatedAt: now,
        },
      },
      piDriver,
      "pi",
      "t3-openkodo/",
    );
    expect(threadEvent.driver).toBe(OPENKODO_DRIVER_KIND);
    if (threadEvent.type === "provider_thread.updated") {
      expect(threadEvent.providerThread.driver).toBe(OPENKODO_DRIVER_KIND);
      expect(threadEvent.providerThread.nativeThreadRef?.driver).toBe(OPENKODO_DRIVER_KIND);
      expect(threadEvent.providerThread.nativeConversationHeadRef?.driver).toBe(
        OPENKODO_DRIVER_KIND,
      );
    }

    const sessionEvent = rewriteEventOut(
      {
        type: "provider_session.updated",
        driver: piDriver,
        providerSession: {
          id: ProviderSessionId.make("s1"),
          driver: piDriver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: TrimmedNonEmptyString.make("/tmp"),
          model: null,
          lastError: null,
          capabilities: {
            runtimePolicy: { enforcement: "client-boundary" },
            sessions: {
              supportsMultipleProviderThreadsPerSession: false,
              supportsModelSwitchInSession: true,
              supportsProviderSwitchingViaHandoff: true,
              supportsRuntimeModeSwitchInSession: false,
              pendingRequestsSurviveRestart: false,
            },
            threads: {
              canCreateEmptyThread: true,
              canReadThreadSnapshot: true,
              canRollbackThread: true,
              canForkThread: true,
              canForkFromTurn: true,
              canForkFromSubagentThread: false,
              exposesNativeThreadId: true,
            },
            turns: {
              exposesNativeTurnId: false,
              emitsTurnStarted: true,
              emitsTurnCompleted: true,
              supportsInterrupt: true,
              supportsNativeResume: false,
              supportsActiveSteering: true,
              supportsSteeringByInterruptRestart: false,
              supportsQueuedMessages: true,
              terminalStatusQuality: "strong",
            },
            streaming: {
              streamsAssistantText: true,
              streamsReasoning: true,
              streamsToolOutput: true,
              streamsPlanText: false,
              emitsMessageCompleted: true,
            },
            tools: {
              exposesToolItemIds: true,
              emitsToolStarted: true,
              emitsToolCompleted: true,
              emitsToolOutput: true,
              supportsMcpTools: true,
              supportsDynamicToolCallbacks: false,
            },
            approvals: {
              supportsCommandApproval: true,
              supportsFileReadApproval: false,
              supportsFileChangeApproval: true,
              supportsApplyPatchApproval: false,
              approvalsHaveNativeRequestIds: true,
              approvalCallbacksAreLiveOnly: true,
              approvalsCanOriginateFromSubagents: false,
            },
            planning: {
              emitsPlanUpdated: false,
              emitsTodoList: false,
              emitsProposedPlan: false,
              supportsStructuredQuestions: true,
              planDeltasHaveItemIds: false,
            },
            subagents: {
              supportsSubagents: true,
              exposesSubagentThreadIds: false,
              emitsSubagentLifecycle: true,
              canWaitForSubagents: false,
              canCloseSubagents: false,
              canForkSubagentThread: false,
            },
            context: {
              acceptsSystemContext: false,
              acceptsDeveloperContext: false,
              acceptsSyntheticUserContext: true,
              canGenerateSummaries: false,
              canConsumeHandoffSummaries: true,
              supportsDeltaHandoff: true,
              supportsFullThreadHandoff: true,
              maxRecommendedHandoffChars: null,
            },
            checkpointing: {
              appCanCheckpointFilesystem: true,
              supportsNestedCheckpointScopes: false,
              providerCanRollbackConversation: true,
              providerRollbackReturnsSnapshot: true,
              providerCanReadConversationSnapshot: true,
            },
            identity: {
              nativeThreadIds: "strong",
              nativeTurnIds: "weak",
              nativeItemIds: "strong",
              nativeRequestIds: "strong",
            },
          },
          createdAt: now,
          updatedAt: now,
        },
      },
      piDriver,
      "pi",
      "t3-openkodo/",
    );
    expect(sessionEvent.driver).toBe(OPENKODO_DRIVER_KIND);
    if (sessionEvent.type === "provider_session.updated") {
      expect(sessionEvent.providerSession.driver).toBe(OPENKODO_DRIVER_KIND);
      expect(sessionEvent.providerSession.model).toBeNull();
    }
  });

  effectIt.effect("fails openSession with requiresSignIn when unconfigured", () => {
    const inner = {
      instanceId,
      driver: piDriver,
      getCapabilities: () => Effect.die("unused"),
      planSelectionTransition: () => Effect.die("unused"),
      openSession: () => Effect.die("must not launch"),
    } as unknown as ProviderAdapter["Service"];
    const wrapped = wrapOpenKodoAdapter({
      inner,
      innerDriver: piDriver,
      harness: "pi",
      modelSlugPrefix: "t3-openkodo/",
      ensureConfigured: Effect.fail("Add your OpenKodo API key."),
    });
    return wrapped
      .openSession({
        threadId: ThreadId.make("t1"),
        providerSessionId: ProviderSessionId.make("s1"),
        modelSelection: { instanceId, model: "glm-5.3" },
        runtimePolicy: {
          runtimeMode: "approval-required",
          interactionMode: "default",
          cwd: "/tmp",
        },
      })
      .pipe(
        Effect.flip,
        Effect.tap((error) =>
          Effect.sync(() => {
            expect(error._tag).toBe("ProviderAdapterOpenSessionError");
            if (error._tag === "ProviderAdapterOpenSessionError") {
              expect(error.driver).toBe(OPENKODO_DRIVER_KIND);
              expect(error.requiresSignIn).toBe(true);
            }
          }),
        ),
      );
  });
});
