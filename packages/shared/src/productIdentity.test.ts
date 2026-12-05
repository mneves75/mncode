import { describe, expect, it } from "vite-plus/test";

import { applyMncodeEnvAliases } from "./productIdentity.ts";

describe("applyMncodeEnvAliases", () => {
  it("fills upstream names from mncode ones without overriding explicit values", () => {
    const env: Record<string, string | undefined> = {
      MNCODE_HOME: "/srv/mncode",
      MNCODE_PORT: "4000",
      T3CODE_PORT: "3773",
      MNCODE_UNSET: undefined,
      PATH: "/usr/bin",
    };
    applyMncodeEnvAliases(env);
    expect(env).toEqual({
      MNCODE_HOME: "/srv/mncode",
      T3CODE_HOME: "/srv/mncode",
      MNCODE_PORT: "4000",
      T3CODE_PORT: "3773",
      MNCODE_UNSET: undefined,
      PATH: "/usr/bin",
    });
  });
});
