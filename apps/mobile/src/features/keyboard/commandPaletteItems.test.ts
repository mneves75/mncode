import { describe, expect, it } from "vite-plus/test";

import { filterCommandPaletteItems, type CommandPaletteItem } from "./commandPaletteItems";

const NOW = Date.UTC(2026, 9, 23);

function item(
  key: string,
  title: string,
  kind: CommandPaletteItem["kind"],
  searchTerms: string[] = [],
): CommandPaletteItem {
  return {
    key,
    title,
    kind,
    searchTerms,
    ...(kind === "thread" ? { threadSearch: { title, activityAt: NOW } } : {}),
    run: () => {},
  };
}

const items = [
  item("new", "New thread in…", "action", ["project", "create"]),
  item("settings", "Open settings", "action", ["preferences"]),
  item("project", "Mobile app", "project", ["/workspaces/mobile", "new thread"]),
  item("siva:one", "Keyboard shortcuts", "thread"),
  item("mac:one", "Mobile app layout", "thread"),
];
const keys = (results: ReadonlyArray<{ readonly key: string }>) =>
  results.map((entry) => entry.key);

describe("filterCommandPaletteItems", () => {
  it("ranks like the web palette, whole words first, with every token required", () => {
    // A thread active today outranks a project that matches as well, but not
    // one whose whole name was typed.
    expect(keys(filterCommandPaletteItems(items, "mobile", [], NOW))).toEqual([
      "mac:one",
      "project",
    ]);
    expect(keys(filterCommandPaletteItems(items, " MOBILE app ", [], NOW))).toEqual([
      "project",
      "mac:one",
    ]);
    expect(keys(filterCommandPaletteItems(items, "keyboard short", [], NOW))).toEqual(["siva:one"]);
  });

  it("filters by status, browses on empty query, and retains archived message hits", () => {
    const statusItems: CommandPaletteItem[] = [
      item("new", "New thread in…", "action", ["create"]),
      { ...item("active:1", "Alpha active", "thread"), status: "active" },
      { ...item("settled:1", "Alpha settled", "thread"), status: "settled" },
    ];
    const archivedTitle = {
      ...item("archived:title", "Alpha archived", "thread"),
      archived: true,
      status: "archived" as const,
    };
    const archivedMessage = {
      ...item("archived:msg", "Older chat", "thread"),
      archived: true,
      status: "archived" as const,
      fromMessages: true,
    };

    expect(
      keys(
        filterCommandPaletteItems(
          statusItems,
          "",
          [],
          NOW,
          undefined,
          null,
          [],
          20,
          undefined,
          "active",
        ),
      ),
    ).toEqual(["active:1"]);
    expect(
      keys(
        filterCommandPaletteItems(
          statusItems,
          "",
          [],
          NOW,
          undefined,
          null,
          [],
          20,
          undefined,
          "settled",
        ),
      ),
    ).toEqual(["settled:1"]);
    expect(
      keys(
        filterCommandPaletteItems(
          statusItems,
          "",
          [],
          NOW,
          undefined,
          null,
          [archivedTitle, archivedMessage],
          20,
          undefined,
          "archived",
        ),
      ),
    ).toEqual(["archived:title", "archived:msg"]);
    expect(
      keys(
        filterCommandPaletteItems(
          statusItems,
          "alpha",
          [],
          NOW,
          undefined,
          null,
          [archivedTitle, archivedMessage],
          20,
          undefined,
          "archived",
        ),
      ),
    ).toEqual(["archived:title", "archived:msg"]);
    const archivedBranch = {
      key: "archived:branch",
      kind: "thread" as const,
      status: "archived" as const,
      archived: true,
      title: "Release prep",
      threadSearch: { title: "Release prep", branch: "feat/search-status", activityAt: NOW },
      searchTerms: [],
      run: () => {},
    };
    const archivedServer = {
      key: "archived:server",
      kind: "thread" as const,
      status: "archived" as const,
      archived: true,
      serverMatched: true,
      title: "Opaque title",
      searchTerms: [],
      run: () => {},
    };
    const branchResults = filterCommandPaletteItems(
      statusItems,
      "search-status",
      [],
      NOW,
      undefined,
      null,
      [archivedBranch, archivedServer, archivedTitle],
      20,
      undefined,
      "archived",
    );
    expect(keys(branchResults)).toEqual(["archived:branch", "archived:server"]);
    expect(branchResults[0]?.matchHint?.field).toBe("branch");

    const manyArchived = Array.from({ length: 201 }, (_, index) => ({
      key: `archived:${index}`,
      kind: "thread" as const,
      status: "archived" as const,
      archived: true,
      title: index === 200 ? "Needle unique oldest" : `Archived row ${index}`,
      threadSearch: {
        title: index === 200 ? "Needle unique oldest" : `Archived row ${index}`,
        activityAt: NOW - index,
      },
      searchTerms: [],
      run: () => {},
    }));
    const remainder = {
      item: {
        key: "showMoreResults",
        kind: "action" as const,
        title: "Show more results",
        searchTerms: [],
        run: () => {},
      },
      threadsCut: false,
    };
    expect(
      keys(
        filterCommandPaletteItems(
          statusItems,
          "needle unique",
          [],
          NOW,
          undefined,
          null,
          manyArchived,
          20,
          remainder,
          "archived",
        ),
      ),
    ).toEqual(["archived:200"]);
    expect(
      keys(
        filterCommandPaletteItems(
          statusItems,
          "zzznomatch",
          [],
          NOW,
          undefined,
          null,
          manyArchived,
          20,
          remainder,
          "archived",
        ),
      ),
    ).toEqual([]);
  });
});
