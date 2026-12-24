import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createReviewPrompt, mobileAppUpdate, type ReviewPromptHistory } from "./appStore.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-20T00:00:00Z");

describe("mobileAppUpdate", () => {
  const release = { version: "2.10.0", minimumOsVersion: "18.0" };
  const file = { "app.example": release, "app.other": { ...release, version: "1.0.0" } };
  const device = { appId: "app.example", appVersion: "2.9.1", osVersion: "18.0" };

  it.each([
    ["an older version", file, device, "2.10.0"],
    ["the same version", file, { ...device, appVersion: "2.10" }, null],
    ["a version ahead of the site", file, { ...device, appVersion: "3.0.0" }, null],
    ["a system too old for the release", file, { ...device, osVersion: "17.6.1" }, null],
    ["a build with another id", file, { ...device, appId: "app.example.dev" }, null],
    [
      "another client's version",
      file,
      { ...device, appId: "app.other", appVersion: "1.0.0" },
      null,
    ],
    ["another client's broken entry", { ...file, "app.other": { version: 3 } }, device, "2.10.0"],
    ["a prerelease", { "app.example": { ...release, version: "3.0.0-beta.1" } }, device, null],
    [
      "a broken system version",
      { "app.example": { ...release, minimumOsVersion: "x" } },
      device,
      null,
    ],
  ])("on %s", (_case, response, on, expected) => {
    expect(mobileAppUpdate(response, on)).toBe(expected);
  });
});

describe("createReviewPrompt", () => {
  const runIds = (count: number) => Array.from({ length: count }, (_, index) => `run-${index}`);
  beforeEach(() => void vi.useFakeTimers({ now: NOW }));
  afterEach(() => void vi.useRealTimers());

  function setup(saved: Partial<ReviewPromptHistory>) {
    let history: ReviewPromptHistory = {
      startedAt: NOW - 30 * DAY,
      finishedRunIds: runIds(9),
      askedAt: null,
      ...saved,
    };
    const requestReview = vi.fn(async () => {});
    const prompt = createReviewPrompt({
      enabled: true,
      load: () => history,
      save: (next) => {
        history = next;
      },
      requestReview,
    });
    const readRun = (runId: string, status = "completed") => {
      prompt.threadShown({ runId, status });
      return prompt.threadListShown();
    };
    return { prompt, readRun, requestReview, history: () => history };
  }

  it("asks once after enough finished runs, then waits months", () => {
    const { readRun, requestReview } = setup({ finishedRunIds: runIds(8) });
    readRun("a");
    vi.advanceTimersByTime(DAY);
    expect(requestReview).not.toHaveBeenCalled();
    readRun("b");
    vi.advanceTimersByTime(DAY);
    expect(requestReview).toHaveBeenCalledTimes(1);
    readRun("c");
    vi.advanceTimersByTime(DAY);
    expect(requestReview).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(120 * DAY);
    readRun("d");
    vi.advanceTimersByTime(DAY);
    expect(requestReview).toHaveBeenCalledTimes(2);
  });

  it("counts each finished run once, in any order", () => {
    const { prompt, history } = setup({ finishedRunIds: [] });
    prompt.threadShown({ runId: "newer", status: "completed" });
    prompt.threadShown({ runId: "older", status: "running" });
    prompt.threadShown({ runId: "older", status: "completed" });
    prompt.threadShown({ runId: "newer", status: "completed" });
    expect(history().finishedRunIds).toEqual(["newer", "older"]);
  });

  it("does not ask a new user, after a failed run, or once the list is covered", () => {
    const fresh = setup({ startedAt: NOW - DAY });
    fresh.readRun("a");
    const failed = setup({ finishedRunIds: runIds(10) });
    failed.readRun("a", "failed");
    const covered = setup({});
    covered.readRun("a")?.();
    vi.advanceTimersByTime(DAY);
    for (const { requestReview } of [fresh, failed, covered]) {
      expect(requestReview).not.toHaveBeenCalled();
    }
    expect(covered.history().askedAt).toBeNull();
  });
});
