import { describe, expect, it } from "@effect/vitest";
import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";

import { resolveStickyApprovalDock } from "./approvalDock.ts";
import type { ThreadPendingApproval, ThreadPendingUserInput } from "./threadRequests.ts";

const approval1: ThreadPendingApproval = {
  requestId: RuntimeRequestId.make("req-1"),
  requestKind: "command",
  createdAt: "2026-12-29T12:00:00.000Z",
  responseCapability: "live",
};

const approval2: ThreadPendingApproval = {
  requestId: RuntimeRequestId.make("req-2"),
  requestKind: "file-change",
  createdAt: "2026-12-29T12:00:01.000Z",
  responseCapability: "live",
};

const userInput1: ThreadPendingUserInput = {
  requestId: RuntimeRequestId.make("req-input-1"),
  createdAt: "2026-12-29T12:00:02.000Z",
  questions: [],
  responseCapability: "live",
  dismissible: true,
};

describe("resolveStickyApprovalDock", () => {
  it("prioritizes a single approval card and flags typing deferral", () => {
    expect(
      resolveStickyApprovalDock({
        approvals: [approval1, approval2],
        userInputs: [userInput1],
        composerFocused: true,
        retainedApproval: null,
        connectionPhase: "connected",
      }),
    ).toEqual({
      kind: "approval",
      approval: approval1,
      totalCount: 2,
      deferredByTyping: true,
      retained: false,
    });
  });

  it("retains waiting approval across disconnect and clears once connected with no pending approval", () => {
    expect(
      resolveStickyApprovalDock({
        approvals: [],
        userInputs: [userInput1],
        composerFocused: false,
        retainedApproval: approval1,
        connectionPhase: "reconnecting",
      }),
    ).toEqual({
      kind: "approval",
      approval: approval1,
      totalCount: 1,
      deferredByTyping: false,
      retained: true,
    });

    expect(
      resolveStickyApprovalDock({
        approvals: [],
        userInputs: [],
        composerFocused: false,
        retainedApproval: approval1,
        connectionPhase: "connected",
      }),
    ).toBeNull();
  });

  it("falls back to user input when no approval is pending or retained", () => {
    expect(
      resolveStickyApprovalDock({
        approvals: [],
        userInputs: [userInput1],
        composerFocused: false,
        retainedApproval: null,
        connectionPhase: "connected",
      }),
    ).toEqual({
      kind: "user_input",
      request: userInput1,
      totalCount: 1,
      deferredByTyping: false,
    });
  });
});
