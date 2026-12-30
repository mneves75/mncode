import { describe, expect, it } from "@effect/vitest";

import { filterCommandPaletteItems, type CommandPaletteItem } from "./commandPaletteItems.ts";
import {
  dispatchHardwareKeyboardCommand,
  nextEnvironmentId,
  registerHardwareKeyboardCommand,
} from "./hardwareKeyboardCommands.logic.ts";
import { pickTriageEnvironment } from "@t3tools/client-runtime/state/triage-target";

describe("commandPaletteItems & hardwareKeyboardCommands & triageTarget", () => {
  const noop = () => {};
  const items: CommandPaletteItem[] = [
    { key: "settings", kind: "action", title: "Open settings", searchTerms: ["prefs"], run: noop },
    { key: "project:1", kind: "project", title: "t3code", searchTerms: ["/repo"], run: noop },
    { key: "thread:1", kind: "thread", title: "Fix voice input", searchTerms: [], run: noop },
  ];

  it("filters actions-only with > prefix and hides projects on empty query", () => {
    expect(filterCommandPaletteItems(items, "", []).map((item) => item.key)).toEqual([
      "settings",
      "thread:1",
    ]);
    expect(filterCommandPaletteItems(items, ">set", []).map((item) => item.key)).toEqual([
      "settings",
    ]);
    expect(filterCommandPaletteItems(items, "t3code", []).map((item) => item.key)).toEqual([
      "project:1",
    ]);
  });

  it("cycles hosts and picks triage environments", () => {
    const envs = [{ environmentId: "a" }, { environmentId: "b" }];
    expect(nextEnvironmentId(envs, "a")).toBe("b");
    expect(nextEnvironmentId(envs, "b")).toBe("a");
    expect(nextEnvironmentId([{ environmentId: "a" }], "a")).toBeNull();

    expect(
      pickTriageEnvironment({
        onScreen: null,
        connected: ["env-1", "env-2"],
        supportsTriage: (id) => id === "env-2",
      }),
    ).toBe("env-2");
    expect(
      pickTriageEnvironment({
        onScreen: "env-1",
        connected: ["env-1", "env-2"],
        supportsTriage: () => true,
      }),
    ).toBe("env-1");

    const seen: string[] = [];
    const unregister = registerHardwareKeyboardCommand(["cycleHost"], (cmd) => {
      seen.push(cmd);
      return true;
    });
    expect(dispatchHardwareKeyboardCommand("cycleHost")).toBe(true);
    expect(seen).toEqual(["cycleHost"]);
    unregister();
    expect(dispatchHardwareKeyboardCommand("cycleHost")).toBe(false);
  });

  it("filters by status, browses on empty query, and retains archived message hits", () => {
    const statusItems: CommandPaletteItem[] = [
      { key: "settings", kind: "action", title: "Open settings", searchTerms: [], run: noop },
      {
        key: "active:1",
        kind: "thread",
        status: "active",
        title: "Alpha active",
        searchTerms: [],
        run: noop,
      },
      {
        key: "settled:1",
        kind: "thread",
        status: "settled",
        title: "Alpha settled",
        searchTerms: [],
        run: noop,
      },
    ];
    const archivedTitle = {
      key: "archived:title",
      kind: "thread" as const,
      status: "archived" as const,
      archived: true,
      title: "Alpha archived",
      searchTerms: [],
      run: noop,
    };
    const archivedMessage = {
      key: "archived:msg",
      kind: "thread" as const,
      status: "archived" as const,
      archived: true,
      fromMessages: true,
      title: "Older chat",
      searchTerms: [],
      run: noop,
    };

    expect(
      filterCommandPaletteItems(
        statusItems,
        "",
        [],
        0,
        undefined,
        null,
        [],
        20,
        undefined,
        "active",
      ).map((entry) => entry.key),
    ).toEqual(["active:1"]);
    expect(
      filterCommandPaletteItems(
        statusItems,
        "",
        [],
        0,
        undefined,
        null,
        [],
        20,
        undefined,
        "settled",
      ).map((entry) => entry.key),
    ).toEqual(["settled:1"]);
    expect(
      filterCommandPaletteItems(
        statusItems,
        "alpha",
        [],
        0,
        undefined,
        null,
        [archivedTitle, archivedMessage],
        20,
        undefined,
        "archived",
      ).map((entry) => entry.key),
    ).toEqual(["archived:title", "archived:msg"]);
    const archivedBranch = {
      key: "archived:branch",
      kind: "thread" as const,
      status: "archived" as const,
      archived: true,
      title: "Release prep",
      threadSearch: { title: "Release prep", branch: "feat/search-status", activityAt: 0 },
      searchTerms: [],
      run: noop,
    };
    const archivedServer = {
      key: "archived:server",
      kind: "thread" as const,
      status: "archived" as const,
      archived: true,
      serverMatched: true,
      title: "Opaque title",
      searchTerms: [],
      run: noop,
    };
    const branchResults = filterCommandPaletteItems(
      statusItems,
      "search-status",
      [],
      0,
      undefined,
      null,
      [archivedBranch, archivedServer, archivedTitle],
      20,
      undefined,
      "archived",
    );
    expect(branchResults.map((entry) => entry.key)).toEqual(["archived:branch", "archived:server"]);
    expect(branchResults[0]?.matchHint?.field).toBe("branch");

    const manyArchived = Array.from({ length: 201 }, (_, index) => ({
      key: `archived:${index}`,
      kind: "thread" as const,
      status: "archived" as const,
      archived: true,
      title: index === 200 ? "Needle unique oldest" : `Archived row ${index}`,
      threadSearch: {
        title: index === 200 ? "Needle unique oldest" : `Archived row ${index}`,
        activityAt: 201 - index,
      },
      searchTerms: [],
      run: noop,
    }));
    const remainder = {
      item: {
        key: "showMoreResults",
        kind: "action" as const,
        title: "Show more results",
        searchTerms: [],
        run: noop,
      },
      threadsCut: false,
    };
    expect(
      filterCommandPaletteItems(
        statusItems,
        "needle unique",
        [],
        201,
        undefined,
        null,
        manyArchived,
        20,
        remainder,
        "archived",
      ).map((entry) => entry.key),
    ).toEqual(["archived:200"]);
    expect(
      filterCommandPaletteItems(
        statusItems,
        "zzznomatch",
        [],
        201,
        undefined,
        null,
        manyArchived,
        20,
        remainder,
        "archived",
      ).map((entry) => entry.key),
    ).toEqual([]);
  });
});
