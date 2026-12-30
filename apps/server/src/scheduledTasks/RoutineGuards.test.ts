import { describe, expect, it } from "@effect/vitest";
import { formatScheduledTaskError } from "@t3tools/shared/scheduledTaskError";
import { evaluateRoutineFailureFatigue, validateRoutineCreationGuard } from "./RoutineGuards.ts";

describe("RoutineGuards", () => {
  it("rejects agent-created interval schedules faster than 15 minutes", () => {
    const v = validateRoutineCreationGuard({
      createdBy: "agent",
      schedule: { type: "interval", everyMs: 60_000 },
      enabled: true,
      currentEnabledCount: 0,
    });
    expect(v).toEqual({
      code: "agent_interval_below_floor",
      minIntervalMs: 15 * 60_000,
      requestedMs: 60_000,
    });
  });

  it("allows human-created 60s schedules while still enforcing the max enabled cap", () => {
    expect(
      validateRoutineCreationGuard({
        createdBy: "user",
        schedule: { type: "interval", everyMs: 60_000 },
        enabled: true,
        currentEnabledCount: 5,
      }),
    ).toBeNull();

    expect(
      validateRoutineCreationGuard({
        createdBy: "user",
        schedule: { type: "interval", everyMs: 60_000 },
        enabled: true,
        currentEnabledCount: 20,
      }),
    ).toEqual({ code: "max_enabled_reached", maxEnabled: 20, currentEnabled: 20 });
  });

  it("auto-disables after 10 consecutive failures and resets streak on success", () => {
    const ninth = evaluateRoutineFailureFatigue({ priorConsecutiveFailures: 8, status: "failed" });
    expect(ninth.shouldAutoDisable).toBe(false);
    expect(ninth.nextConsecutiveFailures).toBe(9);

    const tenth = evaluateRoutineFailureFatigue({
      priorConsecutiveFailures: 9,
      status: "failed",
      lastError: "stream disconnected before completion",
    });
    expect(tenth.shouldAutoDisable).toBe(true);
    expect(tenth.disabledReason).toBe(
      "Paused after 10 consecutive failures. Last error: stream disconnected before completion",
    );

    const longTenth = evaluateRoutineFailureFatigue({
      priorConsecutiveFailures: 9,
      status: "failed",
      lastError: "x".repeat(300),
    });
    expect(longTenth.disabledReason).toMatch(
      /^Paused after 10 consecutive failures\. Last error: x{239}…$/,
    );

    expect(
      formatScheduledTaskError(
        "[auto-disabled] Auto-disabled after 10 consecutive failures (limit: 10).",
      ),
    ).toBe("Paused after 10 consecutive failures.");
    expect(
      formatScheduledTaskError(
        "Thread 2d4b6521-d625-4f92-a76f-1273468c82fb is archived and cannot receive messages.",
      ),
    ).toBe("That thread is archived. Unarchive it or pick another destination.");

    const reset = evaluateRoutineFailureFatigue({
      priorConsecutiveFailures: 7,
      status: "succeeded",
    });
    expect(reset.nextConsecutiveFailures).toBe(0);
    expect(reset.shouldAutoDisable).toBe(false);
  });
});
