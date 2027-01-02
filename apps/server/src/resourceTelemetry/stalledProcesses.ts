import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  HostPressureStalledProcess,
  ResourceTelemetryProcessCategory,
} from "@t3tools/contracts/resourceTelemetry";

export const STALLED_RSS_MIN_BYTES = 512 * 1024 * 1024;
const STALLED_MIN_DURATION_MS = 5 * 60_000;
const STALLED_MAX_CPU_RATIO = 0.02;
const STALLED_FLAT_DELTA_MAX_RATIO = 0.02;
const STALLED_CONFIRM_MIN_ELAPSED_MS = 5_000;
const STALLED_MAX_REPORTED = 3;
const STALLED_MAX_LABEL_LENGTH = 80;

export interface StalledProcessSample {
  readonly pid: number;
  readonly ppid: number;
  readonly startTimeMs: number;
  readonly depth: number;
  readonly name: string;
  readonly command: string;
  readonly residentBytes: number;
  readonly cpuTimeMs: number;
  readonly runTimeMs: number;
  readonly category: ResourceTelemetryProcessCategory;
  readonly threadId: ThreadId | null;
}

export interface StalledProcessTrackEntry {
  readonly firstLowCpuAtMs: number;
  readonly lastCpuTimeMs: number;
  readonly lastSampleAtMs: number;
}

export type StalledProcessTrackerState = ReadonlyMap<string, StalledProcessTrackEntry>;

/** Sanitized executable basename only — never raw command arguments that could leak flags or tokens. */
export function sanitizeProcessLabel(name: string, command: string): string {
  const trimmedName = name.trim();
  const source =
    trimmedName.length > 0
      ? trimmedName
      : (command.trim().split(/\s+/)[0] ?? command.trim()).replace(/^['"]|['"]$/g, "");
  const segments = source.split(/[\\/]/);
  let base = source;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i]?.trim();
    if (seg !== undefined && seg.length > 0) {
      base = seg;
      break;
    }
  }
  const clean = base.replace(/\s+/g, " ").trim().slice(0, STALLED_MAX_LABEL_LENGTH);
  return clean.length > 0 ? clean : "process";
}

function isSignalableDescendant(sample: StalledProcessSample, serverPid: number): boolean {
  if (sample.pid <= 0 || sample.pid === serverPid) return false;
  if (sample.category === "server-child" || sample.category === "terminal-root") {
    return true;
  }
  return sample.category === "provider-root" && sample.depth >= 2;
}

function quantizeStalledMinutes(stalledMs: number): number {
  const rawMinutes = Math.max(5, Math.floor(stalledMs / 60_000));
  if (rawMinutes <= 10) return rawMinutes;
  return Math.floor(rawMinutes / 5) * 5;
}

/**
 * Tracks high-RSS backend descendants whose CPU usage stays flat across samples.
 * Quantizes `stalledMinutes` (whole minutes through 10m, 5m buckets after) so
 * `HostResources`'s `Stream.changesWith(JSON.stringify)` does not churn every tick.
 */
export function updateStalledProcessTracker(input: {
  readonly previous: StalledProcessTrackerState;
  readonly samples: ReadonlyArray<StalledProcessSample>;
  readonly nowMs: number;
  readonly serverPid: number;
  readonly roundMemoryBytes: (bytes: number) => number;
}): {
  readonly next: StalledProcessTrackerState;
  readonly stalled: ReadonlyArray<HostPressureStalledProcess>;
} {
  const next = new Map<string, StalledProcessTrackEntry>();
  const candidates: Array<{
    readonly rssBytes: number;
    readonly entry: HostPressureStalledProcess;
  }> = [];

  for (const sample of input.samples) {
    if (!isSignalableDescendant(sample, input.serverPid)) continue;
    if (!Number.isFinite(sample.residentBytes) || sample.residentBytes < STALLED_RSS_MIN_BYTES) {
      continue;
    }
    const key = `${sample.pid}:${sample.startTimeMs}`;
    const prev = input.previous.get(key);

    if (prev === undefined) {
      next.set(key, {
        firstLowCpuAtMs: input.nowMs,
        lastCpuTimeMs: sample.cpuTimeMs,
        lastSampleAtMs: input.nowMs,
      });
      continue;
    }

    const elapsedMs = input.nowMs - prev.lastSampleAtMs;
    if (elapsedMs <= 0) {
      next.set(key, prev);
      continue;
    }

    const cpuDeltaMs = Math.max(0, sample.cpuTimeMs - prev.lastCpuTimeMs);
    const deltaRatio = cpuDeltaMs / elapsedMs;
    if (deltaRatio > STALLED_FLAT_DELTA_MAX_RATIO) {
      // Process is actively burning CPU again; reset its low-CPU observation window.
      next.set(key, {
        firstLowCpuAtMs: input.nowMs,
        lastCpuTimeMs: sample.cpuTimeMs,
        lastSampleAtMs: input.nowMs,
      });
      continue;
    }

    const entry: StalledProcessTrackEntry = {
      firstLowCpuAtMs: prev.firstLowCpuAtMs,
      lastCpuTimeMs: sample.cpuTimeMs,
      lastSampleAtMs: input.nowMs,
    };
    next.set(key, entry);

    const observedLowMs = input.nowMs - entry.firstLowCpuAtMs;
    const oldLowCpuLifetime =
      sample.runTimeMs >= STALLED_MIN_DURATION_MS &&
      sample.runTimeMs > 0 &&
      sample.cpuTimeMs / sample.runTimeMs <= STALLED_MAX_CPU_RATIO &&
      elapsedMs >= STALLED_CONFIRM_MIN_ELAPSED_MS;

    const qualifiesByObservation = observedLowMs >= STALLED_MIN_DURATION_MS;
    if (!qualifiesByObservation && !oldLowCpuLifetime) continue;

    const stalledMs = oldLowCpuLifetime ? Math.max(sample.runTimeMs, observedLowMs) : observedLowMs;
    candidates.push({
      rssBytes: sample.residentBytes,
      entry: {
        pid: sample.pid,
        startTimeMs: sample.startTimeMs,
        threadId: sample.threadId,
        command: sanitizeProcessLabel(sample.name, sample.command),
        rssBytes: input.roundMemoryBytes(sample.residentBytes),
        stalledMinutes: quantizeStalledMinutes(stalledMs),
      },
    });
  }

  candidates.sort((left, right) => right.rssBytes - left.rssBytes);
  return {
    next,
    stalled: candidates.slice(0, STALLED_MAX_REPORTED).map((item) => item.entry),
  };
}
