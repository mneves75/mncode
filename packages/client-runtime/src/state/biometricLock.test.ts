import { describe, expect, it } from "@effect/vitest";

import { shouldRequireBiometricUnlock } from "./biometricLock.ts";

describe("shouldRequireBiometricUnlock", () => {
  it("disables lock when feature is off", () => {
    expect(
      shouldRequireBiometricUnlock({
        enabled: false,
        graceSeconds: 60,
        backgroundedUptimeMs: 0,
        currentUptimeMs: 999_999,
        hasUnlockedThisSession: false,
      }),
    ).toBe(false);
  });

  it("locks on cold start, honors grace period, and supports graceSeconds = 0", () => {
    expect(
      shouldRequireBiometricUnlock({
        enabled: true,
        graceSeconds: 60,
        backgroundedUptimeMs: null,
        currentUptimeMs: 10_000,
        hasUnlockedThisSession: false,
      }),
    ).toBe(true);

    expect(
      shouldRequireBiometricUnlock({
        enabled: true,
        graceSeconds: 60,
        backgroundedUptimeMs: 10_000,
        currentUptimeMs: 69_999,
        hasUnlockedThisSession: true,
      }),
    ).toBe(false);

    expect(
      shouldRequireBiometricUnlock({
        enabled: true,
        graceSeconds: 60,
        backgroundedUptimeMs: 10_000,
        currentUptimeMs: 70_000,
        hasUnlockedThisSession: true,
      }),
    ).toBe(true);

    expect(
      shouldRequireBiometricUnlock({
        enabled: true,
        graceSeconds: 0,
        backgroundedUptimeMs: 10_000,
        currentUptimeMs: 10_000,
        hasUnlockedThisSession: true,
      }),
    ).toBe(true);
  });

  it("fails closed when monotonic clock moves backwards", () => {
    expect(
      shouldRequireBiometricUnlock({
        enabled: true,
        graceSeconds: 300,
        backgroundedUptimeMs: 50_000,
        currentUptimeMs: 1_000,
        hasUnlockedThisSession: true,
      }),
    ).toBe(true);
  });
});
