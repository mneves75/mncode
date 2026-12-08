import { describe, expect, it } from "@effect/vitest";

import { newerRelease, releasesFromFeed } from "./environmentUpdate.logic.ts";

describe("releasesFromFeed", () => {
  it("reads release tags from GitHub's Atom feed in order", () => {
    const feed = [
      "<entry><id>tag:github.com,2008:Repository/123/v0.0.30-nightly.20261126.1</id></entry>",
      "<entry><id>tag:github.com,2008:Repository/123/v0.0.29</id></entry>",
    ].join("");
    expect(releasesFromFeed(feed)).toEqual([
      { tag_name: "v0.0.30-nightly.20261126.1" },
      { tag_name: "v0.0.29" },
    ]);
  });
});

describe("newerRelease", () => {
  it("offers a newer release on the same channel", () => {
    expect(newerRelease("0.0.28", [{ tag_name: "v0.0.29" }])).toBe("0.0.29");
  });

  it("is null when the environment already runs the newest release", () => {
    expect(newerRelease("0.0.29", [{ tag_name: "v0.0.29" }])).toBeNull();
  });

  it("is undefined when no release on the channel is listed", () => {
    expect(newerRelease("0.0.28", [{ tag_name: "v0.0.30-nightly.20261126.1" }])).toBeUndefined();
    expect(newerRelease("0.0.28", [{ tag_name: "v0.0.29", draft: true }])).toBeUndefined();
  });

  it("offers newer mncode releases with marcus-v or v tags", () => {
    expect(newerRelease("0.1.13-pr.16076.43", [{ tag_name: "marcus-v0.1.14-pr.16076.47" }])).toBe(
      "0.1.14-pr.16076.47",
    );
    expect(newerRelease("0.1.13-pr.16076.43", [{ tag_name: "v0.1.15-pr.16076.50" }])).toBe(
      "0.1.15-pr.16076.50",
    );
    expect(newerRelease("0.1.15-pr.16076.50", [{ tag_name: "v0.1.15-pr.16076.50" }])).toBeNull();
  });
});
