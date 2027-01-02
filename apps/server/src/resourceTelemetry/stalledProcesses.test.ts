import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  STALLED_RSS_MIN_BYTES,
  sanitizeProcessLabel,
  updateStalledProcessTracker,
  type StalledProcessSample,
} from "./stalledProcesses.ts";

const baseSample = (overrides: Partial<StalledProcessSample> = {}): StalledProcessSample => ({
  pid: 4812,
  ppid: 1000,
  startTimeMs: 1_000,
  depth: 2,
  name: "vitest",
  command: "node /tmp/secret-token=abc123 vitest --run",
  residentBytes: 1_200 * 1024 * 1024,
  cpuTimeMs: 5_000,
  runTimeMs: 11 * 60_000,
  category: "server-child",
  threadId: ThreadId.make("thread-1"),
  ...overrides,
});

const round = (bytes: number) => bytes;

describe("sanitizeProcessLabel", () => {
  it("keeps only the executable basename and strips arguments", () => {
    expect(sanitizeProcessLabel("", "/usr/bin/node --token=supersecret script.js")).toBe("node");
    expect(sanitizeProcessLabel("  /opt/bin/python3  ", "ignored args")).toBe("python3");
    expect(sanitizeProcessLabel("C:\\Tools\\vitest.exe", "")).toBe("vitest.exe");
  });
});

describe("updateStalledProcessTracker", () => {
  it("flags an old high-RSS low-CPU descendant after a flat 5s confirmation sample", () => {
    const first = updateStalledProcessTracker({
      previous: new Map(),
      samples: [baseSample()],
      nowMs: 100_000,
      serverPid: 1,
      roundMemoryBytes: round,
    });
    expect(first.stalled).toEqual([]);

    const second = updateStalledProcessTracker({
      previous: first.next,
      samples: [baseSample({ cpuTimeMs: 5_050, runTimeMs: 11 * 60_000 + 6_000 })],
      nowMs: 106_000,
      serverPid: 1,
      roundMemoryBytes: round,
    });
    expect(second.stalled).toEqual([
      {
        pid: 4812,
        startTimeMs: 1_000,
        threadId: "thread-1",
        command: "vitest",
        rssBytes: 1_200 * 1024 * 1024,
        stalledMinutes: 10,
      },
    ]);
  });

  it("excludes server, monitor, electron, and active CPU burners", () => {
    const samples: ReadonlyArray<StalledProcessSample> = [
      baseSample({ pid: 1, category: "server" }),
      baseSample({ pid: 2, category: "resource-monitor" }),
      baseSample({ pid: 3, category: "electron-renderer" }),
      baseSample({ pid: 4, category: "provider-root", depth: 1 }),
      baseSample({ pid: 5, residentBytes: STALLED_RSS_MIN_BYTES - 1 }),
      baseSample({ pid: 6, cpuTimeMs: 5_000 }),
    ];
    const first = updateStalledProcessTracker({
      previous: new Map(),
      samples,
      nowMs: 0,
      serverPid: 1,
      roundMemoryBytes: round,
    });
    const second = updateStalledProcessTracker({
      previous: first.next,
      samples: samples.map((s) => (s.pid === 6 ? { ...s, cpuTimeMs: 8_000 } : s)),
      nowMs: 10_000,
      serverPid: 1,
      roundMemoryBytes: round,
    });
    expect(second.stalled).toEqual([]);
  });

  it("flags a younger high-RSS process after staying flat for 5 minutes", () => {
    const first = updateStalledProcessTracker({
      previous: new Map(),
      samples: [baseSample({ runTimeMs: 10_000, cpuTimeMs: 5_000 })],
      nowMs: 0,
      serverPid: 1,
      roundMemoryBytes: round,
    });
    const tooEarly = updateStalledProcessTracker({
      previous: first.next,
      samples: [baseSample({ runTimeMs: 10_000 + 240_000, cpuTimeMs: 5_100 })],
      nowMs: 240_000,
      serverPid: 1,
      roundMemoryBytes: round,
    });
    expect(tooEarly.stalled).toEqual([]);

    const stalled = updateStalledProcessTracker({
      previous: tooEarly.next,
      samples: [baseSample({ runTimeMs: 10_000 + 305_000, cpuTimeMs: 5_120 })],
      nowMs: 305_000,
      serverPid: 1,
      roundMemoryBytes: round,
    });
    expect(stalled.stalled).toHaveLength(1);
    expect(stalled.stalled[0]?.stalledMinutes).toBe(5);
  });
});
