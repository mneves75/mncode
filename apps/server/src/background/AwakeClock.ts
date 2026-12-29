import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as HostPowerMonitor from "./HostPowerMonitor.ts";

/**
 * Monotonic awake-only clock built on `HostPowerMonitor` so sleep/dark-wake intervals do not
 * prematurely expire routine or turn timeouts.
 */
export class AwakeClock extends Context.Service<
  AwakeClock,
  {
    readonly awakeNowMs: Effect.Effect<number>;
    readonly awakeElapsedSince: (startAwakeMs: number) => Effect.Effect<number>;
  }
>()("t3/background/AwakeClock") {}

interface AwakeClockState {
  readonly accumulatedAwakeMs: number;
  readonly lastSampleWallMs: number;
  readonly suspended: boolean;
}

function advanceState(
  state: AwakeClockState,
  nowWallMs: number,
  nextSuspended: boolean,
): AwakeClockState {
  const delta = state.suspended ? 0 : Math.max(0, nowWallMs - state.lastSampleWallMs);
  return {
    accumulatedAwakeMs: state.accumulatedAwakeMs + delta,
    lastSampleWallMs: Math.max(state.lastSampleWallMs, nowWallMs),
    suspended: nextSuspended,
  };
}

export const make = Effect.fn("background.awakeClock.make")(function* () {
  const power = yield* HostPowerMonitor.HostPowerMonitor;
  const initialSnapshot = yield* power.snapshot;
  const initialWallMs = yield* Clock.currentTimeMillis;
  const stateRef = yield* Ref.make<AwakeClockState>({
    accumulatedAwakeMs: 0,
    lastSampleWallMs: initialWallMs,
    suspended: initialSnapshot.suspended,
  });

  yield* power.streamChanges.pipe(
    Stream.runForEach((snapshot) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((nowWallMs) =>
          Ref.update(stateRef, (state) => advanceState(state, nowWallMs, snapshot.suspended)),
        ),
      ),
    ),
    Effect.forkScoped,
  );

  const awakeNowMs = Effect.gen(function* () {
    const nowWallMs = yield* Clock.currentTimeMillis;
    const updated = yield* Ref.updateAndGet(stateRef, (state) =>
      advanceState(state, nowWallMs, state.suspended),
    );
    return updated.accumulatedAwakeMs;
  });

  const awakeElapsedSince: AwakeClock["Service"]["awakeElapsedSince"] = (startAwakeMs) =>
    awakeNowMs.pipe(Effect.map((now) => Math.max(0, now - startAwakeMs)));

  return AwakeClock.of({ awakeNowMs, awakeElapsedSince });
});

export const layer = Layer.effect(AwakeClock, make());
