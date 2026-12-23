import type { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";

const DEFAULT_REPEAT_TOOL_LOOP_THRESHOLD = 5;
const MAX_TRACKED_RUNS = 256;
const MAX_SIGNATURE_INPUT_CHARS = 256;

export interface ToolLoopObservation {
  readonly runId: RunId;
  readonly itemId: TurnItemId;
  readonly itemType: "command_execution" | "dynamic_tool";
  readonly signature: string;
}

export interface ToolLoopDetection {
  readonly runId: RunId;
  readonly itemType: "command_execution" | "dynamic_tool";
  readonly signature: string;
  readonly repeatCount: number;
}

interface RunLoopTrack {
  lastItemId: TurnItemId | null;
  lastSignature: string | null;
  repeatCount: number;
  reportedSignature: string | null;
}

export interface ToolLoopTrackerState {
  readonly runs: Map<RunId, RunLoopTrack>;
}

export function createToolLoopTrackerState(): ToolLoopTrackerState {
  return { runs: new Map() };
}

function stableNormalizeValue(value: unknown, depth = 0): string {
  if (depth > 3) return "[nested]";
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return value.trim().slice(0, MAX_SIGNATURE_INPUT_CHARS);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return `[${value
      .slice(0, 12)
      .map((entry) => stableNormalizeValue(entry, depth + 1))
      .join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .slice(0, 16)
      .map(([key, entry]) => `${key}:${stableNormalizeValue(entry, depth + 1)}`);
    return `{${entries.join(",")}}`;
  }
  return "";
}

export function extractToolCallObservation(
  item: OrchestrationV2TurnItem,
): ToolLoopObservation | null {
  if (item.runId === null) return null;
  if (item.status !== "completed" && item.status !== "failed") return null;
  if (item.type === "command_execution") {
    if (item.monitor === true) return null;
    const normalized = item.input.replace(/\s+/g, " ").trim().slice(0, MAX_SIGNATURE_INPUT_CHARS);
    if (normalized.length === 0) return null;
    return {
      runId: item.runId,
      itemId: item.id,
      itemType: "command_execution",
      signature: `cmd:${normalized}`,
    };
  }
  if (item.type === "dynamic_tool") {
    const toolName = (item.toolName ?? "unknown").trim();
    const normalizedInput = stableNormalizeValue(item.input).slice(0, MAX_SIGNATURE_INPUT_CHARS);
    return {
      runId: item.runId,
      itemId: item.id,
      itemType: "dynamic_tool",
      signature: `tool:${toolName}:${normalizedInput}`,
    };
  }
  return null;
}

/**
 * Tracks consecutive identical tool-call signatures per run and returns a diagnostic alert once per
 * streak when `repeatCount >= threshold`. Repeated updates for the same `itemId` are ignored.
 */
export function recordToolCallObservation(
  state: ToolLoopTrackerState,
  observation: ToolLoopObservation,
  threshold = DEFAULT_REPEAT_TOOL_LOOP_THRESHOLD,
): ToolLoopDetection | null {
  let track = state.runs.get(observation.runId);
  if (track === undefined) {
    if (state.runs.size >= MAX_TRACKED_RUNS) {
      const oldest = state.runs.keys().next().value;
      if (oldest !== undefined) state.runs.delete(oldest);
    }
    track = {
      lastItemId: null,
      lastSignature: null,
      repeatCount: 0,
      reportedSignature: null,
    };
    state.runs.set(observation.runId, track);
  }

  if (track.lastItemId === observation.itemId) {
    return null;
  }
  track.lastItemId = observation.itemId;

  if (track.lastSignature === observation.signature) {
    track.repeatCount += 1;
  } else {
    track.lastSignature = observation.signature;
    track.repeatCount = 1;
    track.reportedSignature = null;
  }

  if (track.repeatCount >= threshold && track.reportedSignature !== observation.signature) {
    track.reportedSignature = observation.signature;
    return {
      runId: observation.runId,
      itemType: observation.itemType,
      signature: observation.signature,
      repeatCount: track.repeatCount,
    };
  }
  return null;
}

export function clearTrackedRun(state: ToolLoopTrackerState, runId: RunId): void {
  state.runs.delete(runId);
}

const isTerminalRunStatus = (status: string): boolean =>
  status === "completed" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "interrupted" ||
  status === "rolled_back";

/**
 * Diagnostic-only (shadow) tool-loop detector honoring `AgentSafetyConfig.stuckDetectorShadowMode`.
 * Logs structured warnings without interrupting runs or altering approvals.
 */
export const layerDiagnosticReactor = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const settings = yield* ServerSettings.ServerSettingsService;
    const tracker = createToolLoopTrackerState();

    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        if (event.type === "run.updated" && isTerminalRunStatus(event.payload.status)) {
          clearTrackedRun(tracker, event.payload.id);
          return Effect.void;
        }
        if (event.type !== "turn-item.updated") {
          return Effect.void;
        }
        const observation = extractToolCallObservation(event.payload);
        if (observation === null) {
          return Effect.void;
        }
        const detection = recordToolCallObservation(tracker, observation);
        if (detection === null) {
          return Effect.void;
        }
        return settings.getSettings.pipe(
          Effect.flatMap((currentSettings) =>
            Effect.logWarning("StuckRunDetector observed repeated identical tool-call loop.", {
              threadId: event.threadId as ThreadId,
              runId: detection.runId,
              itemType: detection.itemType,
              repeatCount: detection.repeatCount,
              shadowMode: currentSettings.agentSafety.stuckDetectorShadowMode,
            }),
          ),
          Effect.ignore,
        );
      }),
    );
  }),
);
