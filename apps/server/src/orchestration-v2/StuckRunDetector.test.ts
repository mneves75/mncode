import { assert, describe, it } from "@effect/vitest";
import { NodeId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import {
  clearTrackedRun,
  createToolLoopTrackerState,
  extractToolCallObservation,
  recordToolCallObservation,
} from "./StuckRunDetector.ts";

const makeCommandItem = (
  id: string,
  input: string,
  overrides?: {
    readonly monitor?: boolean;
    readonly status?: "completed" | "failed" | "running";
  },
): Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }> => ({
  id: TurnItemId.make(id),
  threadId: ThreadId.make("thread-loop"),
  runId: RunId.make("run-loop"),
  nodeId: NodeId.make("node-loop"),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  type: "command_execution",
  title: input,
  status: overrides?.status ?? "completed",
  input,
  ...(overrides?.monitor !== undefined ? { monitor: overrides.monitor } : {}),
  startedAt: DateTime.makeUnsafe("2026-12-07T00:00:00.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-12-07T00:00:01.000Z"),
  completedAt: DateTime.makeUnsafe("2026-12-07T00:00:01.000Z"),
});

describe("StuckRunDetector", () => {
  it("flags 5 consecutive identical tool calls once, ignores same item updates and monitors, and resets on progress", () => {
    const state = createToolLoopTrackerState();

    // Monitor commands and in-progress items are ignored.
    assert.isNull(
      extractToolCallObservation(makeCommandItem("mon-1", "tail -f log", { monitor: true })),
    );
    assert.isNull(extractToolCallObservation(makeCommandItem("ip-1", "ls", { status: "running" })));

    // 4 identical calls + duplicate update on same itemId must not trigger.
    for (let i = 1; i <= 4; i += 1) {
      const obs = extractToolCallObservation(makeCommandItem(`cmd-${i}`, "git  status  --short"));
      assert.isNotNull(obs);
      assert.isNull(recordToolCallObservation(state, obs!));
    }
    const duplicateUpdate = extractToolCallObservation(
      makeCommandItem("cmd-4", "git status --short"),
    );
    assert.isNull(recordToolCallObservation(state, duplicateUpdate!));

    // 5th distinct identical call triggers diagnostic alert once.
    const fifth = extractToolCallObservation(makeCommandItem("cmd-5", "git status --short"));
    const detection = recordToolCallObservation(state, fifth!);
    assert.isNotNull(detection);
    assert.equal(detection?.repeatCount, 5);
    assert.equal(detection?.itemType, "command_execution");

    // 6th call in the same streak does not spam duplicate warnings.
    const sixth = extractToolCallObservation(makeCommandItem("cmd-6", "git status --short"));
    assert.isNull(recordToolCallObservation(state, sixth!));

    // A distinct command resets the streak; clearing run drops state.
    const progress = extractToolCallObservation(makeCommandItem("cmd-7", "pnpm test"));
    assert.isNull(recordToolCallObservation(state, progress!));
    clearTrackedRun(state, RunId.make("run-loop"));
    assert.equal(state.runs.size, 0);
  });
});
