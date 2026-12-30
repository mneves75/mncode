export function shouldRequireBiometricUnlock(input: {
  readonly enabled: boolean;
  readonly graceSeconds: number;
  readonly backgroundedUptimeMs: number | null;
  readonly currentUptimeMs: number;
  readonly hasUnlockedThisSession: boolean;
}): boolean {
  if (!input.enabled) return false;
  if (!input.hasUnlockedThisSession) return true;
  if (input.backgroundedUptimeMs === null) return false;
  // Monotonic clock moving backwards indicates reboot or wrap; fail closed.
  if (input.currentUptimeMs < input.backgroundedUptimeMs) return true;
  return (
    input.currentUptimeMs - input.backgroundedUptimeMs >= Math.max(0, input.graceSeconds) * 1_000
  );
}
