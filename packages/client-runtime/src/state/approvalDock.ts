import type { ThreadPendingApproval, ThreadPendingUserInput } from "./threadRequests.ts";

export type StickyApprovalDockState =
  | {
      readonly kind: "approval";
      readonly approval: ThreadPendingApproval;
      readonly totalCount: number;
      readonly deferredByTyping: boolean;
      readonly retained: boolean;
    }
  | {
      readonly kind: "user_input";
      readonly request: ThreadPendingUserInput;
      readonly totalCount: number;
      readonly deferredByTyping: boolean;
    };

export function resolveStickyApprovalDock(input: {
  readonly approvals: ReadonlyArray<ThreadPendingApproval>;
  readonly userInputs: ReadonlyArray<ThreadPendingUserInput>;
  readonly composerFocused: boolean;
  readonly retainedApproval: ThreadPendingApproval | null;
  readonly connectionPhase: string | undefined;
}): StickyApprovalDockState | null {
  const firstApproval = input.approvals[0];
  if (firstApproval !== undefined) {
    return {
      kind: "approval",
      approval: firstApproval,
      totalCount: input.approvals.length,
      deferredByTyping: input.composerFocused,
      retained: false,
    };
  }
  if (input.retainedApproval !== null && input.connectionPhase !== "connected") {
    return {
      kind: "approval",
      approval: input.retainedApproval,
      totalCount: 1,
      deferredByTyping: input.composerFocused,
      retained: true,
    };
  }
  const firstInput = input.userInputs[0];
  if (firstInput !== undefined) {
    return {
      kind: "user_input",
      request: firstInput,
      totalCount: input.userInputs.length,
      deferredByTyping: input.composerFocused,
    };
  }
  return null;
}
