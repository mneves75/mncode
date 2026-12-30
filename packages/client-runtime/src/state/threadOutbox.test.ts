import { describe, expect, it } from "@effect/vitest";

import { isRepeatSafeReplyError, resolveReplyOutboxDeliveryAction } from "./threadOutbox.ts";

describe("reply outbox helpers", () => {
  it("resolves wait, send, and remove transitions for mid-thread replies", () => {
    expect(
      resolveReplyOutboxDeliveryAction({
        threadExists: true,
        shellStatus: "live",
        environmentConnected: false,
      }),
    ).toBe("wait");

    expect(
      resolveReplyOutboxDeliveryAction({
        threadExists: true,
        shellStatus: "live",
        environmentConnected: true,
      }),
    ).toBe("send");

    expect(
      resolveReplyOutboxDeliveryAction({
        threadExists: false,
        shellStatus: "synchronizing",
        environmentConnected: true,
      }),
    ).toBe("wait");

    expect(
      resolveReplyOutboxDeliveryAction({
        threadExists: false,
        shellStatus: "live",
        environmentConnected: true,
      }),
    ).toBe("remove");
  });

  it("retries transient transport errors and stops on dispatch or auth rejections", () => {
    expect(isRepeatSafeReplyError({ _tag: "ConnectionTransientError", message: "offline" })).toBe(
      true,
    );
    expect(isRepeatSafeReplyError({ _tag: "RpcClientError", message: "dropped" })).toBe(true);
    expect(
      isRepeatSafeReplyError({
        _tag: "OrchestrationDispatchCommandError",
        message: "invalid command",
      }),
    ).toBe(false);
    expect(
      isRepeatSafeReplyError({ _tag: "EnvironmentAuthorizationError", message: "forbidden" }),
    ).toBe(false);
  });
});
