import { describe, expect, it } from "vite-plus/test";
import { ProviderInstanceId, RunId } from "@t3tools/contracts";

import { threadCanChangeProjectNow } from "./models.ts";
import {
  canTurnThreadIntoProject,
  inferProjectTitleFromPath,
  resolveProjectPathForDispatch,
} from "./projects.ts";

describe("resolveProjectPathForDispatch", () => {
  it("collapses dot segments in a typed absolute path so the project is not named ..", () => {
    const path = resolveProjectPathForDispatch("/home/me/code/app/..", null, "Linux");
    expect(path).toBe("/home/me/code");
    expect(inferProjectTitleFromPath(path)).toBe("code");
    expect(resolveProjectPathForDispatch("/home/me/./code/../app/", "/workspace", "Linux")).toBe(
      "/home/me/app",
    );
    expect(resolveProjectPathForDispatch("C:\\Users\\me\\app\\..", null, "Win32")).toBe(
      "C:\\Users\\me",
    );
    expect(resolveProjectPathForDispatch("//server/share/app/..", null, "win32")).toBe(
      "//server/share",
    );
    expect(inferProjectTitleFromPath("//server/share")).toBe("share");
    expect(resolveProjectPathForDispatch("///home/me/../other", null, "Linux")).toBe("/home/other");
  });
});

describe("canTurnThreadIntoProject", () => {
  const scratchProject = { workspaceRoot: "/Users/me/.t3/scratch", isScratch: true as const };
  const capabilities = { threadProjectFromScratch: true };

  it("allows direct child folders of scratchWorkspaceRoot and normalizes trailing slashes", () => {
    expect(
      canTurnThreadIntoProject({
        thread: { worktreePath: "/Users/me/.t3/scratch/t3-abc", lineage: {} },
        project: scratchProject,
        capabilities,
        scratchWorkspaceRoot: "/Users/me/.t3/scratch/",
      }),
    ).toBe(true);
  });

  it("rejects delegated worktrees outside scratchWorkspaceRoot, side chats, missing capability, and non-scratch projects", () => {
    expect(
      canTurnThreadIntoProject({
        thread: { worktreePath: "/Users/me/.t3/worktrees/scratch/t3-abc", lineage: {} },
        project: scratchProject,
        capabilities,
        scratchWorkspaceRoot: "/Users/me/.t3/scratch",
      }),
    ).toBe(false);
    expect(
      canTurnThreadIntoProject({
        thread: { worktreePath: "/Users/me/.t3/scratch/t3-abc", lineage: { sideChat: true } },
        project: scratchProject,
        capabilities,
        scratchWorkspaceRoot: "/Users/me/.t3/scratch",
      }),
    ).toBe(false);
    expect(
      canTurnThreadIntoProject({
        thread: { worktreePath: "/Users/me/.t3/scratch/t3-abc", lineage: {} },
        project: scratchProject,
        capabilities: { threadProjectFromScratch: false },
        scratchWorkspaceRoot: "/Users/me/.t3/scratch",
      }),
    ).toBe(false);
    expect(
      canTurnThreadIntoProject({
        thread: { worktreePath: "/Users/me/.t3/scratch/t3-abc", lineage: {} },
        project: { workspaceRoot: "/Users/me/code/repo" },
        capabilities,
        scratchWorkspaceRoot: "/Users/me/.t3/scratch",
      }),
    ).toBe(false);
  });
});

describe("threadCanChangeProjectNow", () => {
  const runtime = (status: "idle" | "running" | "waiting" | "queued") => ({
    status,
    activeRunId: status === "queued" ? null : RunId.make("run-1"),
    providerInstanceId: ProviderInstanceId.make("prov-1"),
    providerName: null,
    lastError: null,
    updatedAt: "2026-12-22T00:00:00.000Z",
  });

  it("allows idle threads without pending approvals or user input and blocks active or pending states", () => {
    expect(
      threadCanChangeProjectNow({
        runtime: runtime("idle"),
        hasPendingApprovals: false,
        hasPendingUserInput: false,
      }),
    ).toBe(true);
    expect(
      threadCanChangeProjectNow({
        runtime: runtime("running"),
        hasPendingApprovals: false,
        hasPendingUserInput: false,
      }),
    ).toBe(false);
    expect(
      threadCanChangeProjectNow({
        runtime: runtime("waiting"),
        hasPendingApprovals: false,
        hasPendingUserInput: false,
      }),
    ).toBe(false);
    expect(
      threadCanChangeProjectNow({
        runtime: runtime("queued"),
        hasPendingApprovals: false,
        hasPendingUserInput: false,
      }),
    ).toBe(false);
    expect(
      threadCanChangeProjectNow({
        runtime: runtime("idle"),
        hasPendingApprovals: true,
        hasPendingUserInput: false,
      }),
    ).toBe(false);
    expect(
      threadCanChangeProjectNow({
        runtime: runtime("idle"),
        hasPendingApprovals: false,
        hasPendingUserInput: true,
      }),
    ).toBe(false);
  });
});
