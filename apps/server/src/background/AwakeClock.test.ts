import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { probeProcessLiveness } from "../process/processLiveness.ts";
import * as AwakeClock from "./AwakeClock.ts";
import * as HostPowerMonitor from "./HostPowerMonitor.ts";

describe("AwakeClock and probeProcessLiveness", () => {
  it.effect("excludes suspended sleep duration from awake elapsed time", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const power = yield* HostPowerMonitor.make();
        const awakeClock = yield* AwakeClock.make().pipe(
          Effect.provideService(HostPowerMonitor.HostPowerMonitor, power),
        );

        const start = yield* awakeClock.awakeNowMs;
        yield* TestClock.adjust("5 seconds");
        const afterAwake = yield* awakeClock.awakeElapsedSince(start);
        expect(afterAwake).toBe(5_000);

        yield* power.report({
          source: "node-macos-native",
          idle: "unknown",
          idleSeconds: null,
          locked: "unknown",
          suspended: true,
          onBattery: "unknown",
          lowPowerMode: "unknown",
          thermalState: "unknown",
          stale: false,
          updatedAt: DateTime.makeUnsafe(10_000),
        });
        yield* Effect.yieldNow;
        yield* TestClock.adjust("30 seconds");

        yield* power.report({
          source: "node-macos-native",
          idle: "unknown",
          idleSeconds: null,
          locked: "unknown",
          suspended: false,
          onBattery: "unknown",
          lowPowerMode: "unknown",
          thermalState: "unknown",
          stale: false,
          updatedAt: DateTime.makeUnsafe(45_000),
        });
        yield* Effect.yieldNow;
        yield* TestClock.adjust("2 seconds");

        const elapsed = yield* awakeClock.awakeElapsedSince(start);
        expect(elapsed).toBe(7_000);
      }),
    ),
  );

  it("classifies process liveness into live, exited, and unverifiable", () => {
    expect(probeProcessLiveness(process.pid)).toBe("live");
    expect(probeProcessLiveness(0)).toBe("unverifiable");
    expect(probeProcessLiveness(-5)).toBe("unverifiable");
    expect(probeProcessLiveness(2_147_483_000)).toBe("exited");
  });
});
