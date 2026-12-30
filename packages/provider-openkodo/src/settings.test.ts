import { describe, expect, it } from "vite-plus/test";

import { OPENKODO_DEFAULT_BASE_URL, parseOpenKodoBaseUrl } from "./settings.ts";

describe("parseOpenKodoBaseUrl", () => {
  it("normalizes blank, trailing slashes, and /v1 suffixes", () => {
    expect(parseOpenKodoBaseUrl("")).toEqual({
      ok: true,
      baseUrl: OPENKODO_DEFAULT_BASE_URL,
      apiV1Url: `${OPENKODO_DEFAULT_BASE_URL}/v1`,
    });
    expect(parseOpenKodoBaseUrl("https://api.openkodo.ai/v1/")).toEqual({
      ok: true,
      baseUrl: "https://api.openkodo.ai",
      apiV1Url: "https://api.openkodo.ai/v1",
    });
    expect(parseOpenKodoBaseUrl("https://proxy.example.com/openkodo/v1")).toEqual({
      ok: true,
      baseUrl: "https://proxy.example.com/openkodo",
      apiV1Url: "https://proxy.example.com/openkodo/v1",
    });
  });

  it("rejects non-http protocols, userinfo, query strings, and hashes", () => {
    expect(parseOpenKodoBaseUrl("ftp://api.openkodo.ai").ok).toBe(false);
    expect(parseOpenKodoBaseUrl("https://user:pass@api.openkodo.ai").ok).toBe(false);
    expect(parseOpenKodoBaseUrl("https://api.openkodo.ai?key=secret").ok).toBe(false);
    expect(parseOpenKodoBaseUrl("https://api.openkodo.ai#frag").ok).toBe(false);
    expect(parseOpenKodoBaseUrl("not-a-url").ok).toBe(false);
  });
});
