import { describe, expect, it } from "vite-plus/test";

import { OPENKODO_DASHBOARD_URL } from "../settings.ts";
import { parseOpenKodoUsagePayload } from "./usageLimits.ts";

describe("parseOpenKodoUsagePayload", () => {
  it("maps 5h, 7d, and monthly plan windows in order and clamps percentages", () => {
    const result = parseOpenKodoUsagePayload(
      {
        email: "dev@example.com",
        plan: "Pro",
        window_5h_used_pct: 120,
        resets_5h_at: "2026-12-29T20:00:00Z",
        window_7d_used_pct: 37.8,
        resets_7d_at: "2027-01-03T12:00:00Z",
        plan_used_pct: -4,
        period_end: "2027-01-18T00:00:00Z",
      },
      "2026-12-29T18:00:00.000Z",
    );
    expect(result.email).toBe("dev@example.com");
    expect(result.plan).toBe("Pro");
    expect(result.usageLimits.externalUsage).toEqual({
      label: "OpenKodo dashboard",
      url: OPENKODO_DASHBOARD_URL,
    });
    expect(result.usageLimits.windows).toEqual([
      {
        id: "five_hour",
        kind: "session",
        label: "5 hours",
        usedPercent: 100,
        resetsAt: "2026-12-29T20:00:00.000Z",
        windowDurationMins: 300,
      },
      {
        id: "seven_day",
        kind: "weekly",
        label: "7 days",
        usedPercent: 37.8,
        resetsAt: "2027-01-03T12:00:00.000Z",
        windowDurationMins: 10_080,
      },
      {
        id: "monthly_plan",
        kind: "monthly",
        label: "Pro plan",
        usedPercent: 0,
        resetsAt: "2027-01-18T00:00:00.000Z",
      },
    ]);
  });
});
